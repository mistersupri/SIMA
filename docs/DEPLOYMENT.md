# Deployment produksi (Docker Compose)

SIMA berjalan sebagai tiga service Docker Compose: **`db`** (PostgreSQL 16), **`sima`** (web + API, satu image) dan **`backup`** (backup terjadwal). Semua konfigurasi lewat environment variable; satu-satunya yang Anda butuhkan adalah `docker-compose.prod.yml` dan berkas `.env`.

```
Internet ── reverse proxy HTTPS (Anda) ── sima :8080  (web statis + API, Node.js)
                                            │
                                            ├── db :5432      PostgreSQL 16 (tanpa port ke host)
                                            └── backup        pg_dump + arsip file → ./backups
```

## 1. Ambil image

Image dipublikasikan otomatis tiap push ke `main` (`docs/CICD.md`) ke `ghcr.io/<pemilik>/sima:<versi>`. Bila paket bersifat privat, login dulu dengan token yang punya izin `read:packages`:

```bash
echo "$GITHUB_TOKEN" | docker login ghcr.io -u <username-github> --password-stdin
```

Atau bangun sendiri dari kode sumber: `docker build -f deploy/Dockerfile -t sima .` (lalu ganti `image:` di compose menjadi `sima`).

## 2. Compose dan environment

Gunakan `docker-compose.prod.yml` (mandiri: skrip backup/restore sudah tertanam; butuh Docker Compose v2.23+) dan isi environment-nya, langsung di compose atau lewat berkas `.env` (contoh: `.env.production.example`).

| Variabel | Wajib | Keterangan |
|---|---|---|
| `APP_URL` | ya | URL publik `https://...` (masuk ke isi QR Code) |
| `SESSION_SECRET` | ya | Minimal 32 karakter acak (`openssl rand -base64 48`) |
| `POSTGRES_PASSWORD` | ya | Sandi database (dipakai service `db` saat volume pertama kali dibuat) |
| `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD` | ya | Super Admin pertama (dibuat bila belum ada; wajib ganti sandi saat login pertama) |
| `ORG_CODE`, `ORG_NAME` | tidak | Kode (bagian kode inventaris, **jangan diubah** setelah ada aset) dan nama instansi |
| `POSTGRES_USER`, `POSTGRES_DB` | tidak | Default `sima` (huruf kecil, angka, underscore); jangan diubah setelah volume database dibuat |
| `POSTGRES_MAX_CONNECTIONS`, `POSTGRES_SHARED_BUFFERS` | tidak | Penyetelan PostgreSQL (default 100 dan 128MB) |
| `SIMA_IMAGE` | tidak | Image yang dijalankan; tetapkan versi, mis. `ghcr.io/mistersupri/sima:0.1.0` |
| `DB_DATA`, `STORAGE_DATA`, `BACKUP_DIR` | tidak | Lokasi data: nama volume Docker (default) atau path host (mis. `/srv/sima/db`, folder harus ada) |
| `SIMA_BIND`, `SIMA_PORT` | tidak | Alamat/port di host (default `127.0.0.1:8080`) |
| `SESSION_TTL_HOURS`, `LOGIN_MAX_ATTEMPTS`, `LOGIN_LOCK_MINUTES`, `MAX_UPLOAD_MB` | tidak | Lihat `.env.example` |
| `BACKUP_INTERVAL_HOURS`, `KEEP_DAILY`, `KEEP_WEEKLY` | tidak | Backup terjadwal (default 24 jam, 7 harian + 4 mingguan; `0` mematikan) |

Volume:

| Service | Volume | Isi |
|---|---|---|
| `db` | `DB_DATA` → `/var/lib/postgresql/data` | Database (**wajib persisten**) |
| `sima` | `STORAGE_DATA` → `/data/storage` | Foto dan lampiran privat (**wajib persisten**) |
| `backup` | `BACKUP_DIR` → `/backups` | Hasil backup (default folder `./backups`; salin ke luar server) |

`db` tidak membuka port ke host; hanya service `sima` dan `backup` yang menjangkaunya lewat jaringan compose. `sima` menunggu `db` sehat (`pg_isready`) sebelum start. Compose juga mengatur `shm_size` 256 MB, healthcheck, dan rotasi log (10 MB x 5 berkas).

**Mengganti sandi database**: `POSTGRES_PASSWORD` hanya dipakai saat volume database masih kosong. Untuk menggantinya kemudian: `docker compose -f docker-compose.prod.yml exec db psql -U sima -c "ALTER USER sima PASSWORD '<baru>'"`, ubah nilainya di `.env`, lalu `up -d`.

**PostgreSQL eksternal**: hapus service `db` dan `backup` dari compose, isi `DATABASE_URL=postgresql://user:sandi@host:5432/sima?schema=public` pada service `sima`, lalu atur backup database di sisi penyedia.

Jalankan:

```bash
docker compose -f docker-compose.prod.yml up -d
docker compose -f docker-compose.prod.yml logs -f sima
```

Saat start, service `db` membuat user dan database sesuai env (pertama kali), lalu `sima` menerapkan migrasi, menjalankan seed idempoten, dan menyalakan server; `backup` berjalan terjadwal. Aman di-restart dan di-update berulang.

## 3. HTTPS (wajib)

Container hanya berbicara HTTP di port 8080 dan **harus berada di belakang reverse proxy yang menyajikan HTTPS** (Caddy, Nginx, Traefik, Nginx Proxy Manager, Cloudflare Tunnel, dsb.). Alasannya: cookie sesi ditandai `Secure`, kamera pemindai QR dan PWA hanya berfungsi di HTTPS (kecuali `localhost`), dan aplikasi menolak start bila `COOKIE_SECURE` dimatikan pada produksi.

Contoh Caddy di server yang sama:

```
sima.contoh.go.id {
    reverse_proxy 127.0.0.1:8080
}
```

Catatan:
- Compose contoh hanya mengikat `127.0.0.1:8080`. **Jangan** membuka port 8080 langsung ke internet; aplikasi mempercayai header `X-Forwarded-*` dari proxy di depannya.
- Teruskan header `Host` dan `X-Forwarded-For`/`-Proto` apa adanya (default Caddy/Nginx Proxy Manager sudah benar). Batasi ukuran body proxy minimal `MAX_UPLOAD_MB` + 2 MB.

## 4. Login pertama

Buka `https://<domain>`, masuk dengan `BOOTSTRAP_ADMIN_EMAIL`/`BOOTSTRAP_ADMIN_PASSWORD`, ganti sandi, lalu isi identitas instansi di **Pengaturan → Pengaturan Aplikasi**. Setelah itu `BOOTSTRAP_ADMIN_PASSWORD` tidak dipakai lagi (boleh dihapus dari environment).

## 5. Pembaruan versi

```bash
# ubah tag image di compose bila perlu, lalu:
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml exec backup sh /scripts/backup.sh   # backup sebelum update
docker compose -f docker-compose.prod.yml up -d
```

Migrasi database diterapkan otomatis saat start. Rollback ke image lama tidak membatalkan migrasi yang sudah berjalan; bila migrasi baru tidak kompatibel, pulihkan dari backup (`BACKUP-RESTORE.md`).

## 6. Operasi

```bash
docker compose -f docker-compose.prod.yml ps                 # status; kolom health = healthy
docker compose -f docker-compose.prod.yml restart sima
docker compose -f docker-compose.prod.yml logs -f sima db backup
docker compose -f docker-compose.prod.yml down               # hentikan; data aman di volume
```

Jangan `down -v` kecuali ingin menghapus seluruh data. Health: `GET /api/v1/health` (memeriksa koneksi database). `db` diberi 60 detik untuk berhenti rapi sehingga restart tidak memicu crash recovery.

## 7. Batasan

- Satu server, tanpa replikasi/failover database; keandalan bergantung pada backup yang disalin ke luar server.
- Memperbarui versi mayor PostgreSQL (16 → 17) bukan sekadar mengganti tag image `db`; lakukan lewat backup dan restore ke volume baru.
- Skrip backup/restore tertanam di compose (`configs`). Bila Anda mengubah `deploy/*.sh` di repositori, jalankan `pnpm compose:build` (dijaga tes agar tidak menyimpang).

## Status verifikasi

Stack compose dijalankan di sandbox pengembangan dengan image aplikasi hasil build lokal dan `postgres:16-alpine`, hanya dengan environment variable (sandi database memuat karakter khusus): `db` sehat → `sima` migrasi, seed, health `healthy`, login berhasil, backup (manual dan loop terjadwal), restore ditolak tanpa `--force` lalu berhasil dengan `--force`, kepemilikan folder file dikembalikan ke user aplikasi, login tetap berhasil setelahnya. Dibangun dengan basis `node:22-bookworm` karena apt diblokir di sandbox; build produksi memakai `node:22-bookworm-slim` (belum dibangun di sini). Belum diuji: build lewat GitHub Actions dengan Dockerfile baru, E2E ulang terhadap stack baru, dan HTTPS lewat reverse proxy sungguhan.
