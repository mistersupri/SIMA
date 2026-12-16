# Deployment produksi (Docker Compose)

SIMA berjalan sebagai **dua service**: `db` (PostgreSQL 16) dan `sima` (web + API, satu image). Seluruh konfigurasi ada di `environment` tiap service pada `docker-compose.prod.yml`. Backup dan pemulihan dilakukan dari aplikasi (lihat `BACKUP-RESTORE.md`), tanpa perintah Docker manual.

```
Internet ── reverse proxy HTTPS (Anda) ── sima :8080  (web statis + API + backup/restore, Node.js)
                                            │
                                            └── db :5432   PostgreSQL 16 (tanpa port ke host)
```

## 1. Ambil image

Image dipublikasikan otomatis tiap push ke `main` (`CICD.md`) ke `ghcr.io/<pemilik>/sima:<versi>`. Bila paket bersifat privat, login dulu dengan token berizin `read:packages`:

```bash
echo "$GITHUB_TOKEN" | docker login ghcr.io -u <username-github> --password-stdin
```

Atau bangun sendiri: `docker build -f deploy/Dockerfile -t sima .` lalu ganti `image:` pada service `sima` menjadi `sima`.

## 2. Isi konfigurasi

Buka `docker-compose.prod.yml`. Nilai wajib dibaca dari berkas `.env` di sampingnya (contoh: `.env.production.example`), atau tulis langsung di compose:

| Variabel | Service | Keterangan |
|---|---|---|
| `POSTGRES_PASSWORD` | db, sima | Sandi database; **harus sama** di kedua service. Dipakai `db` saat volume pertama kali dibuat |
| `APP_URL` | sima | URL publik `https://...` (masuk ke isi QR Code) |
| `SESSION_SECRET` | sima | Minimal 32 karakter acak (`openssl rand -base64 48`) |
| `BOOTSTRAP_ADMIN_EMAIL`, `BOOTSTRAP_ADMIN_PASSWORD` | sima | Super Admin pertama (wajib ganti sandi saat login pertama) |
| `ORG_CODE`, `ORG_NAME` | sima | Kode (bagian kode inventaris, **jangan diubah** setelah ada aset) dan nama instansi |
| `BACKUP_INTERVAL_HOURS`, `KEEP_DAILY`, `KEEP_WEEKLY` | sima | Backup otomatis (24 jam, 7 harian + 4 mingguan; `0` mematikan) |
| `SESSION_TTL_HOURS`, `LOGIN_MAX_ATTEMPTS`, `LOGIN_LOCK_MINUTES`, `MAX_UPLOAD_MB`, `BACKUP_UPLOAD_MAX_MB` | sima | Opsional; lihat `.env.example` |

Volume (nama volume Docker; ganti dengan path host bila perlu, folder harus dapat ditulis uid 1000 untuk `sima`):

| Volume | Service | Isi |
|---|---|---|
| `sima_pgdata` | db | Database (**wajib persisten**) |
| `sima_storage` | sima | Foto dan lampiran privat (**wajib persisten**) |
| `sima_backups` | sima | Hasil backup |

Jalankan:

```bash
docker compose -f docker-compose.prod.yml up -d
docker compose -f docker-compose.prod.yml logs -f sima
```

`sima` menunggu `db` sehat, lalu menerapkan migrasi, menjalankan seed idempoten, dan menyalakan server. Aman di-restart dan di-update berulang. Database tidak membuka port ke host.

**Mengganti sandi database**: `POSTGRES_PASSWORD` hanya dipakai saat volume masih kosong. Kemudian: `docker compose -f docker-compose.prod.yml exec db psql -U sima -c "ALTER USER sima PASSWORD '<baru>'"`, ubah nilainya di `.env`, lalu `up -d`.

**PostgreSQL eksternal**: hapus service `db`, isi `DATABASE_URL=postgresql://user:sandi@host:5432/sima?schema=public` pada service `sima` (dan hapus `POSTGRES_*`). Backup dari aplikasi tetap bekerja selama server database versi 16.

## 3. HTTPS (wajib)

Container hanya berbicara HTTP di port 8080 dan **harus berada di belakang reverse proxy HTTPS** (Caddy, Nginx, Traefik, Cloudflare Tunnel, dsb.): cookie sesi ditandai `Secure`, kamera QR dan PWA hanya berfungsi di HTTPS, dan aplikasi menolak start bila `COOKIE_SECURE` dimatikan pada produksi.

```
sima.contoh.go.id {
    reverse_proxy 127.0.0.1:8080
}
```

- Compose hanya mengikat `127.0.0.1:8080`. **Jangan** membuka port 8080 ke internet; aplikasi mempercayai header `X-Forwarded-*` dari proxy.
- Batasi ukuran body proxy minimal `MAX_UPLOAD_MB` + 2 MB; untuk mengunggah backup lewat aplikasi, naikkan batas itu sesuai ukuran backup.

## 4. Login pertama

Buka `https://<domain>`, masuk dengan `BOOTSTRAP_ADMIN_EMAIL`/`BOOTSTRAP_ADMIN_PASSWORD`, ganti sandi, lalu isi identitas instansi di **Pengaturan → Pengaturan Aplikasi**.

## 5. Pembaruan versi

Buat backup dari menu **Pengaturan → Backup dan Pemulihan**, lalu:

```bash
# ubah tag image di compose, lalu:
docker compose -f docker-compose.prod.yml pull
docker compose -f docker-compose.prod.yml up -d
```

Migrasi diterapkan otomatis saat start. Rollback ke image lama tidak membatalkan migrasi; bila migrasi baru tidak kompatibel, pulihkan backup dari aplikasi (setelah memasang kembali image lama).

## 6. Operasi

```bash
docker compose -f docker-compose.prod.yml ps        # kolom health = healthy
docker compose -f docker-compose.prod.yml restart sima
docker compose -f docker-compose.prod.yml down      # hentikan; data aman di volume
```

Jangan `down -v` kecuali ingin menghapus seluruh data (termasuk backup di volume `sima_backups`; unduh salinannya dulu). Health: `GET /api/v1/health`.

## 7. Batasan

- Satu server, tanpa replikasi/failover database; keandalan bergantung pada backup yang diunduh ke luar server.
- Memperbarui versi mayor PostgreSQL (16 → 17) dilakukan lewat backup lalu pemulihan ke volume baru, bukan sekadar mengganti tag image.
- Backup disimpan di volume yang sama server dengan data; unduh dan simpan salinannya di tempat lain.

## Status verifikasi

Image (basis `node:22-bookworm-slim` + klien PostgreSQL 16, tanpa apt) dibangun dan dijalankan bersama `postgres:16-alpine` hanya dengan environment: health `healthy`, ganti sandi, login, **buat backup dan pulihkan lewat API di dalam container** (aplikasi memulai ulang sendiri, data kembali, backup pengaman terbentuk, login berhasil). Belum diuji: build lewat GitHub Actions dengan Dockerfile baru dan HTTPS lewat reverse proxy sungguhan.
