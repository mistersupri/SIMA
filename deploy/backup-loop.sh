#!/bin/sh
# Menjalankan backup.sh setiap BACKUP_INTERVAL_HOURS jam (0 = nonaktif). Dipakai service "backup" pada compose.
# Kegagalan dicatat dan dicoba lagi pada putaran berikutnya; container tetap hidup.
hours="${BACKUP_INTERVAL_HOURS:-24}"
if [ "$hours" -le 0 ]; then echo "[backup] dinonaktifkan (BACKUP_INTERVAL_HOURS=0)"; exec sleep infinity; fi
sleep "${BACKUP_INITIAL_DELAY_SECONDS:-300}"
while true; do
  sh /scripts/backup.sh || echo "[backup] PERINGATAN: backup gagal, periksa log di atas" >&2
  sleep $((hours * 3600))
done
