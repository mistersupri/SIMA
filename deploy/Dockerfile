# syntax=docker/dockerfile:1
# Image aplikasi SIMA (web + API). Database PostgreSQL berjalan sebagai service terpisah (lihat docker-compose.prod.yml).
# Build dari root repo:  docker build -f deploy/Dockerfile -t sima .

# Image dasar runtime (ubah hanya untuk keperluan build khusus).
ARG BASE=node:22-bookworm-slim

FROM node:22-bookworm AS build
RUN corepack enable
WORKDIR /repo
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json tsconfig.base.json ./
COPY packages/shared/package.json packages/shared/
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN pnpm install --frozen-lockfile
COPY packages/shared packages/shared
COPY apps/api apps/api
COPY apps/web apps/web
RUN pnpm --filter @sima/api exec prisma generate \
 && pnpm --filter @sima/shared build \
 && pnpm --filter @sima/api build \
 && pnpm --filter @sima/web build \
 && pnpm --filter @sima/api deploy --legacy --prod /out \
 && cp -r apps/api/dist /out/dist \
 && cp -r apps/web/dist /out/web \
 && cd /out && ./node_modules/.bin/prisma generate

# Prisma membutuhkan libssl; image slim tidak memilikinya, jadi dipasang bila belum ada.
FROM ${BASE} AS runtime
RUN ldconfig -p | grep -q libssl || (apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/*)
ENV NODE_ENV=production \
    API_PORT=8080 \
    WEB_DIST=/app/web \
    STORAGE_DIR=/data/storage \
    COOKIE_SECURE=true \
    TZ=Asia/Jakarta
WORKDIR /app
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/dist ./dist
COPY --from=build /out/prisma ./prisma
COPY --from=build /out/web ./web
COPY --from=build /out/package.json ./package.json
COPY deploy/app-entrypoint.sh /app/entrypoint.sh
# Folder file privat dibuat di image agar volume bernama baru mewarisi pemilik "node".
RUN chmod +x /app/entrypoint.sh && mkdir -p /data/storage && chown -R node:node /data
USER node
EXPOSE 8080
VOLUME ["/data/storage"]
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.API_PORT+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/app/entrypoint.sh"]
