set -e
export PORT="${PORT:-8080}"

case "$APP_ROLE" in
  api)
    pnpm --filter api exec prisma migrate deploy
    pnpm --filter api run bootstrap:owner
    cd apps/api
    exec node dist/server.js
    ;;
  web)
    cd apps/web
    exec node_modules/.bin/next start -p "$PORT" -H 0.0.0.0
    ;;
  *)
    echo "APP_ROLE must be 'web' or 'api', got '${APP_ROLE:-}'" >&2
    exit 1
    ;;
esac
