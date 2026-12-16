# Backup dan restore

Semuanya dilakukan dari aplikasi: **Pengaturan → Backup dan Pemulihan** (hanya Super Admin, izin `settings.manage`). Tidak ada perintah Docker manual.

Satu backup = satu folder `sima-AAAAMMDD-JJMMDD` di `BACKUP_DIR` (`/backups` pada Docker) berisi `db.dump` (`pg_dump` format custom), `storage.tar.gz` (foto dan lampiran privat), `SHA256SUMS`, dan `MANIFEST`.

## Backup

- **Otomatis**: tiap `BACKUP_INTERVAL_HOURS` jam (default 24; pertama kali 5 menit setelah server menyala). `0` mematikannya. Retensi: `KEEP_DAILY` (7) terbaru ditambah `KEEP_WEEKLY` (4) backup yang dibuat hari Minggu.
- **Manual**: tombol **Buat backup sekarang** (mis. sebelum update).
- Setiap backup diverifikasi (`pg_restore --list`, `tar -t`, checksum) dan baru muncul setelah lolos; backup yang gagal tidak meninggalkan folder setengah jadi dan tidak menyentuh backup yang ada. Kegagalan terjadwal tampil di log server.
- **Unduh** (`.tar`) dan simpan di tempat lain: backup di server yang sama tidak melindungi dari kerusakan server.

## Restore

1. Pilih backup lalu **Pulihkan** dan ketik `PULIHKAN`. Untuk server baru atau backup yang tersimpan di luar, pakai **Unggah backup** (arsip `.tar` hasil unduhan; diverifikasi penuh sebelum diterima) lebih dulu.
2. Sistem memverifikasi checksum dan keterbacaan, **membuat backup pengaman kondisi saat ini**, lalu menjalankan pemulihan database dalam satu transaksi (gagal di tengah = database tidak berubah) dan mengganti isi folder file.
3. Selama proses, API menolak permintaan lain (503). Setelahnya aplikasi **memulai ulang sendiri** (di produksi; Docker `restart: unless-stopped` menyalakannya kembali sehingga migrasi dari backup versi lama ikut diterapkan) dan Anda diarahkan ke halaman login. Akun dan sesi ikut kembali ke kondisi backup.

Memulihkan ke server baru: pasang compose, jalankan `up -d`, login dengan Super Admin awal, **Unggah backup**, lalu **Pulihkan**.

Catatan: Super Admin awal dari `BOOTSTRAP_ADMIN_*` hanya dipakai bila belum ada; setelah restore, akun yang berlaku adalah akun di dalam backup.

## Keamanan

- Hanya `settings.manage` (Super Admin) yang dapat melihat, membuat, mengunduh, mengunggah, menghapus, dan memulihkan; seluruh aksi tercatat di audit log (`BACKUP`, `DOWNLOAD`, `UPLOAD`, `DELETE`, `RESTORE`).
- Nama backup divalidasi ketat (tanpa path traversal); arsip unggahan ditolak bila memuat berkas di luar struktur backup atau checksum tidak cocok.
- Backup memuat seluruh data, termasuk hash sandi dan foto; perlakukan sebagai rahasia.

## Tanpa Docker

Aplikasi memanggil `pg_dump`/`pg_restore` versi 16 dan `tar` dari PATH (atau folder `PG_BIN_DIR`), dan membaca `BACKUP_DIR`, `STORAGE_DIR`, `DATABASE_URL`. Halaman backup menampilkan peringatan bila `pg_dump` tidak ditemukan.

## Yang sudah diuji

- Tes otomatis `apps/api/tests/backup.test.ts` (PostgreSQL asli): hak akses (401/403), pembuatan backup lengkap + audit, nama tidak valid, restore memulihkan database **dan** file (data yang berubah kembali, file baru hilang), konfirmasi salah ditolak, backup pengaman terbentuk, trigger append-only tetap aktif, backup rusak ditolak tanpa mengubah data, unduh lalu unggah ulang (duplikat 409, arsip tidak sah 422), retensi.
- Di container sungguhan (image slim + `postgres:16-alpine`): backup, restore salah konfirmasi, restore sukses dengan restart otomatis, data kembali, backup tetap ada di volume, login berhasil. Antarmuka (halaman) diuji dengan browser, lihat `STATUS.md`.
