#!/usr/bin/env bash
# Keep local analyzer fixes explicit and fail when an Angular update no longer accepts one.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
dest="$here/.cache/angular"

for patch in "$here"/patches/*.patch; do
  if git -C "$dest" apply --reverse --check "$patch" 2>/dev/null; then
    echo "already applied: $(basename "$patch")"
  else
    git -C "$dest" apply --check "$patch"
    git -C "$dest" apply "$patch"
    echo "applied: $(basename "$patch")"
  fi
done
