#!/usr/bin/env bash
# Fetch the preprocessor sources from angular/angular at ANGULAR_SHA.
# A sparse, blobless fetch: about 1,500 files instead of the whole monorepo.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/versions.env"
dest="$here/.cache/angular"

# Patterns go on stdin: Git Bash on Windows rewrites an argument that starts with / into a Windows
# path, so `/LICENSE` would reach git as `C:/Program Files/Git/LICENSE` and match nothing.
# A checkout at the right commit without Cargo.toml is one those patterns emptied: fetch again.
if [[ -d "$dest/.git" ]] && [[ "$(git -C "$dest" rev-parse HEAD)" == "$ANGULAR_SHA" ]] && [[ -f "$dest/Cargo.toml" ]]; then
  # Checkouts from before the bundled build lack the LICENSE that toolchain/bundle.mjs ships.
  [[ -f "$dest/LICENSE" ]] || echo '/LICENSE' | git -C "$dest" sparse-checkout add --stdin
  echo "angular already at $ANGULAR_SHA"
  exit 0
fi

rm -rf "$dest"
mkdir -p "$dest"
git -C "$dest" init -q
git -C "$dest" remote add origin "${ANGULAR_REPO:-https://github.com/angular/angular.git}"
git -C "$dest" sparse-checkout set --no-cone --stdin <<'EOF'
/Cargo.toml
/Cargo.lock
/LICENSE
/packages/compiler-cli/preprocessor/
EOF
git -C "$dest" fetch -q --depth 1 --filter=blob:none origin "$ANGULAR_SHA"
git -C "$dest" -c advice.detachedHead=false checkout -q FETCH_HEAD
echo "angular checked out at $(git -C "$dest" rev-parse HEAD)"
