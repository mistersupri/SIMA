# Rilis otomatis (GitHub Actions)

Satu workflow: `.github/workflows/release.yml`. **Setiap push ke `main`** menghasilkan satu rilis:

1. `scripts/release.sh` menentukan versi berikutnya dari riwayat git.
2. Satu image (`deploy/Dockerfile`: web + API + klien PostgreSQL untuk backup; database adalah service terpisah di compose) dibangun dan dipublikasikan ke GitHub Container Registry: `ghcr.io/<pemilik>/sima` dengan tag `X.Y.Z`, `X.Y`, dan `latest`.
3. Tag `vX.Y.Z` dan GitHub Release (dengan catatan rilis otomatis dan nama image) dibuat **setelah** image berhasil dipublikasikan, sehingga build yang gagal tidak meninggalkan tag.

Tidak ada langkah deploy; jalankan image dengan Docker Compose (lihat `DEPLOYMENT.md`).

## Aturan versi (`scripts/release.sh`)

Versi dihitung dari tag stabil terakhir (`vX.Y.Z`; tag pra-rilis diabaikan) dan pesan commit sejak tag itu ([Conventional Commits](https://www.conventionalcommits.org)):

| Pesan commit | Kenaikan |
|---|---|
| `tipe!:` (mis. `feat!: ...`) atau `BREAKING CHANGE` di isi commit | major |
| `feat:` / `feat(scope):` | minor |
| lainnya (`fix:`, `docs:`, `chore:`, ...) | patch |

Rilis pertama (belum ada tag) memakai `version` di `package.json` root (saat ini `0.1.0`).

Tidak merilis bila pesan commit terakhir memuat `[skip release]`, atau bila `HEAD` sudah memiliki tag versi.

Uji lokal tanpa mengubah apa pun:

```bash
scripts/release.sh next    # versi berikutnya, mis. 0.2.0 (kode keluar 10 bila akan dilewati)
```

## Prasyarat repositori

- Settings → Actions → General → Workflow permissions: izinkan **Read and write** (workflow juga mendeklarasikan `contents: write` dan `packages: write`).
- Bila `main` dilindungi (branch protection), push yang memicu rilis datang dari merge PR; workflow sendiri tidak mendorong commit, hanya membuat tag/Release lewat API.
- Paket GHCR baru bersifat **privat**. Di server: `docker login ghcr.io` dengan Personal Access Token (`read:packages`), atau ubah visibilitas paket ke publik di halaman paket.
- Nama image otomatis huruf kecil dari pemilik repositori; sesuaikan `image:` di `docker-compose.prod.yml` bila pemilik bukan `mistersupri`.

## Memakai hasil rilis di server

Pada compose, tetapkan `image: ghcr.io/<pemilik>/sima:0.1.0` (versi tetap lebih aman daripada `latest`), lalu `docker compose pull && docker compose up -d`.

## Catatan

- Workflow **belum pernah dijalankan di GitHub**. Dockerfile yang sama sudah dibangun dan dijalankan di sandbox pengembangan, dan skrip versi diuji pada repo sementara (tanpa tag, fix, feat, breaking, `[skip release]`, tag pra-rilis); yang belum teruji hanya sisi GitHub (login GHCR, cache, pembuatan Release).
- Workflow **tidak menjalankan tes**: jalankan `pnpm test` dan E2E sebelum menggabungkan ke `main`.
- Build hanya `linux/amd64`. Untuk server ARM tambahkan `platforms: linux/amd64,linux/arm64` dan `docker/setup-qemu-action` (build jauh lebih lama).
- Push ke `main` yang hanya mengubah dokumen tetap dirilis (patch); gunakan `[skip release]` bila tidak diinginkan.
