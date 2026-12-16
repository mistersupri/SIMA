#!/bin/sh
# Entrypoint image aplikasi SIMA: siapkan koneksi database, migrasi, seed, lalu jalankan server.
set -eu
log() { echo "[sima] $*"; }

: "${SESSION_SECRET:?SESSION_SECRET wajib diisi (minimal 32 karakter acak)}"
: "${APP_URL:?APP_URL wajib diisi (mis. https://sima.contoh.go.id)}"

# DATABASE_URL dapat diberikan langsung (mis. PostgreSQL eksternal). Bila tidak, dibentuk dari POSTGRES_*
# dengan encoding karakter khusus pada user, sandi, dan nama database.
if [ -z "${DATABASE_URL:-}" ]; then
  : "${POSTGRES_PASSWORD:?POSTGRES_PASSWORD (atau DATABASE_URL) wajib diisi}"
  DATABASE_URL="$(node -e '
    const e = process.env, enc = encodeURIComponent;
    process.stdout.write(`postgresql://${enc(e.POSTGRES_USER || "sima")}:${enc(e.POSTGRES_PASSWORD)}@${e.DB_HOST || "db"}:${e.DB_PORT || 5432}/${enc(e.POSTGRES_DB || "sima")}?schema=public`);
  ')"
  export DATABASE_URL
fi

# Database mungkin masih menyala (mis. dependensi tidak memakai healthcheck): coba ulang migrasi.
log "menerapkan migrasi database"
tries=0
until ./node_modules/.bin/prisma migrate deploy; do
  tries=$((tries + 1))
  [ "$tries" -lt 30 ] || { log "database tidak dapat dijangkau setelah 30 percobaan" >&2; exit 1; }
  log "database belum siap, coba lagi (${tries}/30)"
  sleep 2
done

log "seed data dasar (idempoten)"
node dist/seed.js

log "menjalankan server pada port ${API_PORT}"
exec node dist/server.js
