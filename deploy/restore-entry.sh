#!/bin/sh
# Entry service "restore": jalankan restore.sh lalu kembalikan kepemilikan folder file privat ke user aplikasi.
set -eu
sh /scripts/restore.sh "$@"
chown -R "${APP_UID:-1000}:${APP_UID:-1000}" "$STORAGE_DIR"
