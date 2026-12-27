#!/usr/bin/env bash
set -euo pipefail
umask 077
cd "$(dirname "$0")/.."

image=shop-smoke:local
network=shop-smoke
db=shop-smoke-db
web=shop-smoke-web
# The web build proxies to this exact name.
api=minirail-shop-api-worker

docker version >/dev/null
for name in "$db" "$web" "$api"; do
  if docker container inspect "$name" >/dev/null 2>&1; then
    echo "FAIL: container $name already exists"
    exit 1
  fi
done
if docker network inspect "$network" >/dev/null 2>&1; then
  echo "FAIL: network $network already exists"
  exit 1
fi

check="set-up"
workDir=""
cleanUp() {
  local exitCode=$?
  trap - EXIT
  if [ "$exitCode" -ne 0 ]; then
    for name in "$api" "$web"; do
      echo "--- last log lines of $name"
      docker logs --tail 40 "$name" 2>&1 || true
    done
  fi
  for name in "$api" "$web" "$db"; do
    docker rm -fv "$name" >/dev/null 2>&1 || true
  done
  docker network rm "$network" >/dev/null 2>&1 || true
  if [ -n "$workDir" ]; then rm -rf "$workDir" || true; fi
  if [ "$exitCode" -eq 0 ]; then echo PASS; else echo "FAIL: $check"; fi
  exit "$exitCode"
}
trap cleanUp EXIT
trap 'exit 130' INT TERM
workDir=$(mktemp -d)

ok() { echo "ok: $check"; }

waitFor() {
  local deadline=$((SECONDS + $1))
  shift
  until "$@" >/dev/null 2>&1; do
    if [ "$SECONDS" -ge "$deadline" ]; then return 1; fi
    sleep 1
  done
}

apiHealthy() {
  docker exec "$web" node -e '
    fetch(process.argv[1])
      .then((response) => response.text())
      .then((body) => process.exit(body === "{\"status\":\"ok\"}" ? 0 : 1))
      .catch(() => process.exit(1));
  ' "http://$api:8080/health"
}

loginPageAnswers() { [ "$(request GET /login)" = 200 ]; }

request() {
  local method=$1 path=$2
  shift 2
  curl -s --max-time 20 -X "$method" -D "$workDir/headers" -o "$workDir/body" \
    -w '%{http_code}' "$@" "$webUrl$path"
}

sendJson() {
  local method=$1 path=$2 bodyFile=$3
  shift 3
  request "$method" "$path" -H 'Content-Type: application/json' --data-binary "@$workDir/$bodyFile" "$@"
}

query() { docker exec "$db" psql -U shop -d shop -tAc "$1"; }

readId() { sed -nE "s/.*\"$1\":([0-9]+).*/\1/p" "$workDir/body"; }

check="image builds for arm64 with no build arguments"
docker build --platform linux/arm64 -t "$image" . >"$workDir/build.log" 2>&1 \
  || { tail -n 40 "$workDir/build.log"; exit 1; }
docker image inspect "$image" | grep -q '"Architecture": "arm64"'
ok

check="a missing or misspelled APP_ROLE exits 1"
for role in "" API; do
  roleExit=0
  docker run --rm -e APP_ROLE="$role" "$image" >/dev/null 2>&1 || roleExit=$?
  [ "$roleExit" -eq 1 ]
done
ok

check="browser files do not contain localhost:4000"
docker run --rm "$image" sh -c '
  cd apps/web/.next/static || exit 2
  find . -name "*.js" | grep -q . || exit 2
  grep -r "localhost:4000" .
  [ $? -eq 1 ]
'
ok

check="Postgres starts"
export POSTGRES_PASSWORD JWT_SECRET BOOTSTRAP_OWNER_PASSWORD DATABASE_URL
POSTGRES_PASSWORD=$(openssl rand -hex 32)
JWT_SECRET=$(openssl rand -hex 32)
BOOTSTRAP_OWNER_PASSWORD=$(openssl rand -hex 32)
newOwnerPassword=$(openssl rand -hex 32)
DATABASE_URL="postgresql://shop:$POSTGRES_PASSWORD@$db:5432/shop"
docker network create "$network" >/dev/null
docker run -d --name "$db" --network "$network" \
  -e POSTGRES_USER=shop -e POSTGRES_DB=shop -e POSTGRES_PASSWORD postgres:17 >/dev/null
waitFor 60 docker exec "$db" pg_isready -h 127.0.0.1 -U shop -d shop
ok

check="api is healthy at its baked address"
docker run -d --name "$api" --network "$network" -e APP_ROLE=api -e PORT=8080 \
  -e DATABASE_URL -e JWT_SECRET -e BOOTSTRAP_OWNER_USERNAME=smoke-owner \
  -e BOOTSTRAP_OWNER_PASSWORD "$image" >/dev/null
docker run -d --name "$web" --network "$network" -e APP_ROLE=web \
  -p 127.0.0.1::8080 "$image" >/dev/null
webUrl="http://$(docker port "$web" 8080 | head -n 1)"
waitFor 90 apiHealthy
ok

check="login page answers through the web port"
waitFor 60 loginPageAnswers
ok

check="every migration is applied"
migrationCount=$(find apps/api/prisma/migrations -mindepth 1 -maxdepth 1 -type d | wc -l | tr -d ' ')
[ "$(query 'select count(*) from _prisma_migrations where finished_at is not null')" = "$migrationCount" ]
ok

printf '{"username":"smoke-owner","password":"%s"}' "$BOOTSTRAP_OWNER_PASSWORD" >"$workDir/oldLogin"
printf '{"username":"smoke-owner","password":"%s"}' "$newOwnerPassword" >"$workDir/newLogin"
printf '{"password":"%s"}' "$newOwnerPassword" >"$workDir/passwordChange"
printf '{"shopName":"Second Shop","ownerName":"Second Owner","username":"second-owner","password":"%s"}' \
  "$newOwnerPassword" >"$workDir/register"

check="the first owner can log in through the web port"
[ "$(sendJson POST /api/v1/auth/login oldLogin)" = 200 ]
sessionToken=$(sed -nE 's/^[Ss]et-[Cc]ookie: shop_session=([^;]+);.*/\1/p' "$workDir/headers")
[ -n "$sessionToken" ]
printf 'Authorization: Bearer %s' "$sessionToken" >"$workDir/session"
userId=$(readId id)
shopId=$(readId shopId)
ok

check="registering a second shop is refused"
[ "$(sendJson POST /api/v1/auth/register register)" = 403 ]
grep -q 'New shops are closed' "$workDir/body"
[ "$(query 'select count(*) from shop')" = 1 ]
ok

check="the owner password can be changed"
[ "$(sendJson PATCH "/api/v1/shops/$shopId/users/$userId" passwordChange -H "@$workDir/session")" = 200 ]
ok

check="the api is healthy after a restart and leaves the owner alone"
docker restart "$api" >/dev/null
waitFor 90 apiHealthy
docker logs "$api" 2>&1 | grep 'already exist' >/dev/null
ok

check="after the restart the new password works and the old one does not"
[ "$(sendJson POST /api/v1/auth/login newLogin)" = 200 ]
[ "$(sendJson POST /api/v1/auth/login oldLogin)" = 401 ]
ok
