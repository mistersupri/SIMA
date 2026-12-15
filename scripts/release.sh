#!/usr/bin/env bash
# Menentukan versi rilis berikutnya dari riwayat git (semver, Conventional Commits).
#
#   scripts/release.sh next     cetak versi berikutnya tanpa awalan "v" (mis. 0.2.0)
#   scripts/release.sh minor    cetak MAJOR.MINOR dari versi berikutnya (mis. 0.2)
#
# Keluar dengan kode 10 (dan pesan di stderr) bila tidak perlu merilis:
#   - HEAD sudah memiliki tag versi
#   - pesan commit HEAD memuat "[skip release]"
#
# Aturan kenaikan sejak tag stabil terakhir (vX.Y.Z):
#   "type!:" atau "BREAKING CHANGE"  -> major
#   "feat:" / "feat(scope):"         -> minor
#   lainnya                          -> patch
# Tanpa tag sebelumnya, rilis pertama memakai "version" di package.json root.
set -euo pipefail

cmd="${1:-next}"
cd "$(git rev-parse --show-toplevel)"

skip() { echo "[release] dilewati: $1" >&2; exit 10; }

if git tag --points-at HEAD | grep -Eq '^v[0-9]+\.[0-9]+\.[0-9]+$'; then skip "HEAD sudah memiliki tag versi"; fi
if git log -1 --format=%B HEAD | grep -qiF '[skip release]'; then skip "commit HEAD memuat [skip release]"; fi

last="$(git tag --list 'v[0-9]*' --sort=-v:refname | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' | head -n 1 || true)"

if [ -z "$last" ]; then
  next="$(node -p "require('./package.json').version" 2>/dev/null || true)"
  [[ "$next" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || { echo "[release] package.json root tidak memiliki version X.Y.Z" >&2; exit 1; }
else
  IFS=. read -r major minor patch <<<"${last#v}"
  subjects="$(git log "$last..HEAD" --format=%s)"
  bodies="$(git log "$last..HEAD" --format=%b)"
  if grep -Eq '^[a-zA-Z]+(\([^)]*\))?!:' <<<"$subjects" || grep -q 'BREAKING CHANGE' <<<"$bodies"; then
    major=$((major + 1)); minor=0; patch=0
  elif grep -Eq '^feat(\([^)]*\))?:' <<<"$subjects"; then
    minor=$((minor + 1)); patch=0
  else
    patch=$((patch + 1))
  fi
  next="$major.$minor.$patch"
fi

case "$cmd" in
  next) echo "$next" ;;
  minor) echo "${next%.*}" ;;
  *) echo "Pemakaian: scripts/release.sh next|minor" >&2; exit 2 ;;
esac
