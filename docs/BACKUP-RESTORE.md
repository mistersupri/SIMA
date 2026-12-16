# Backup dan restore

Yang dibackup: database PostgreSQL (`pg_dump` format custom) dan folder file privat (`storage.tar.gz`), lengkap dengan `SHA256SUMS` dan `MANIFEST`, dalam satu folder `sima-AAAAMMDD-JJMMDD`.

## Backup terjadwal

Service `backup` menjalankan backup otomatis tiap `BACKUP_INTERVAL_HOURS` (default 24 jam; pertama kali 5 menit setelah start) ke `/backups` (di compose: folder `BACKUP_DIR`, default `./backups` di host).

- Setiap backup diverifikasi (`pg_restore --list`, `tar -t`, `sha256sum -c`) dan baru dipublikasikan setelah lolos. Backup yang gagal tidak meninggalkan folder setengah jadi dan tidak menyentuh backup yang sudah ada; kegagalan tampil sebagai `PERINGATAN`/`GAGAL` di log container.
- Retensi: `KEEP_DAILY` (7) backup terbaru, ditambah `KEEP_WEEKLY` (4) backup yang dibuat hari Minggu.
- `BACKUP_INTERVAL_HOURS=0` mematikan penjadwalan.

Backup sekarang juga (mis. sebelum update):

```bash
docker compose -f docker-compose.prod.yml exec backup sh /scripts/backup.sh
```

**Salin folder `./backups` ke penyimpanan lain** (server lain, cloud, disk eksternal) secara berkala. Backup di server yang sama tidak melindungi dari kerusakan server.

## Restore

Hentikan aplikasi, lalu jalankan service `restore` (profile `tools`, tidak ikut `up`) pada volume yang sama (atau volume baru/kosong):

```bash
docker compose -f docker-compose.prod.yml stop sima
docker compose -f docker-compose.prod.yml run --rm restore /backups/sima-20261102-020000
# ketik PULIHKAN saat diminta; tambahkan --force bila database tujuan sudah berisi data
docker compose -f docker-compose.prod.yml up -d
```

Service `restore` memakai service `db` yang berjalan, memulihkan database dan file, mengembalikan kepemilikan folder file ke user aplikasi, lalu berhenti. Setelah itu `up -d` menerapkan migrasi yang lebih baru (bila backup berasal dari versi lebih lama).

Memulihkan ke server baru: pasang compose dan environment yang sama, jalankan `up -d db`, taruh folder backup di `./backups`, lalu jalankan `run --rm restore` pada volume kosong. Karena migrasi Prisma ikut terpulihkan, tidak perlu menjalankan `sima` lebih dulu (dan jangan, agar database tetap kosong); tanpa `--force`, restore menolak bila `sima` sudah membuat tabel.

Pengaman `restore`:

- memverifikasi checksum dan keterbacaan dump sebelum menyentuh apa pun (backup rusak ditolak);
- menolak database tujuan yang sudah berisi tabel kecuali `--force`;
- meminta ketik `PULIHKAN` kecuali `--yes`;
- restore database berjalan dalam satu transaksi (gagal di tengah = tidak ada perubahan);
- folder file lama tidak dihapus, tetapi dipindahkan ke `BACKUP_DIR/storage-sebelum-restore-<waktu>`.

## Tanpa Docker

Skrip `deploy/backup.sh` dan `deploy/restore.sh` membaca variabel standar PostgreSQL (`PGHOST`, `PGPORT`, `PGUSER`, `PGPASSWORD`, `PGDATABASE`), `STORAGE_DIR`, dan `BACKUP_DIR`. Perlu `pg_dump`/`pg_restore`/`psql` versi 16.

## Yang sudah diuji

- Tes otomatis `apps/api/tests/backup-restore.test.ts` (PostgreSQL asli): backup → restore ke database baru → jumlah baris **seluruh tabel** identik, isi file identik, trigger append-only dan CHECK tetap aktif pada hasil restore; backup gagal tidak merusak backup lama; restore menolak database berisi data, checksum rusak, dan jawaban konfirmasi salah; retensi menghapus backup lama.
- Pada stack compose sungguhan: backup manual dan loop terjadwal berjalan; `restore` menolak database berisi data tanpa `--force`, berhasil dengan `--force`, lalu `sima` sehat dan login berhasil. (Restore ke volume kosong pada server baru diuji lewat tes otomatis di atas, belum lewat compose.)
