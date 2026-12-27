FROM node:22-slim
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*
RUN corepack enable
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile
ARG API_PROXY_TARGET=http://minirail-shop-api-worker:8080
ENV API_PROXY_TARGET=$API_PROXY_TARGET
ENV NEXT_PUBLIC_API_URL=""
RUN pnpm --filter api build
RUN pnpm --filter web build
ENV NODE_ENV=production
EXPOSE 8080
CMD ["sh", "docker/start.sh"]
