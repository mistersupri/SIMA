# syntax=docker/dockerfile:1
# Image aplikasi SIMA (web + API). Database PostgreSQL berjalan sebagai service terpisah (docker-compose.prod.yml).
# Backup dan pemulihan dijalankan dari dalam aplikasi, sehingga image membawa pg_dump/pg_restore 16.
# Build dari root repo:  docker build -f deploy/Dockerfile -t sima .

# Klien PostgreSQL 16 beserta library yang dibutuhkan (disalin dari image resmi; tanpa apt).
FROM postgres:16-bookworm AS pg
RUN mkdir -p /out/bin /out/lib \
 && cp /usr/lib/postgresql/16/bin/pg_dump /usr/lib/postgresql/16/bin/pg_restore /out/bin/ \
 && for b in /out/bin/*; do ldd "$b" | awk '/=> \//{print $3}'; done | sort -u \
    | grep -Ev '/(libc|libm|libdl|libpthread|librt|libresolv|libnss_[a-z]+)\.so' | xargs -r -I{} cp -L {} /out/lib/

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

FROM node:22-bookworm-slim AS runtime
COPY --from=pg /out/bin/ /opt/pg/bin/
COPY --from=pg /out/lib/ /opt/pg/lib/
# Library klien (termasuk libssl untuk Prisma) didaftarkan ke linker tanpa apt.
RUN echo /opt/pg/lib > /etc/ld.so.conf.d/pg.conf && ldconfig
ENV NODE_ENV=production \
    API_PORT=8080 \
    WEB_DIST=/app/web \
    STORAGE_DIR=/data/storage \
    BACKUP_DIR=/backups \
    PG_BIN_DIR=/opt/pg/bin \
    COOKIE_SECURE=true \
    TZ=Asia/Jakarta
WORKDIR /app
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/dist ./dist
COPY --from=build /out/prisma ./prisma
COPY --from=build /out/web ./web
COPY --from=build /out/package.json ./package.json
COPY deploy/app-entrypoint.sh /app/entrypoint.sh
# Folder data dibuat di image agar volume bernama baru mewarisi pemilik "node".
RUN chmod +x /app/entrypoint.sh && mkdir -p /data/storage /backups && chown -R node:node /data /backups
USER node
EXPOSE 8080
VOLUME ["/data/storage", "/backups"]
HEALTHCHECK --interval=15s --timeout=5s --start-period=60s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.API_PORT+'/api/v1/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/app/entrypoint.sh"]
