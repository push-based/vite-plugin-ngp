#!/usr/bin/env bash
# Builds full-send's binding as fast as the compiler can make it, from unchanged source: mimalloc, link-time
# optimization, and a profile of real compiles (PGO).
#
#   build-tuned.sh <app folder> [name]
#
# The app is what the profile comes from. The engine goes to toolchain/out/engines/<name> (default fullsend-tuned).
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
toolchain="$here/../../toolchain"
toolchain="$(cd "$toolchain" && pwd)"
app="$1"
name="${2:-fullsend-tuned}"
manifest="${FULLSEND_MANIFEST:-$toolchain/fullsend-napi/Cargo.toml}"
export RUSTUP_HOME="$toolchain/.cache/rust/rustup" CARGO_HOME="$toolchain/.cache/rust/cargo"
export CARGO_TARGET_DIR="${FULLSEND_TARGET:-$toolchain/.cache/target-tuned}" PATH="$CARGO_HOME/bin:$PATH"
# Stripping leaves a library that macOS can't load.
export CARGO_PROFILE_RELEASE_STRIP=false CARGO_PROFILE_RELEASE_LTO=fat CARGO_PROFILE_RELEASE_CODEGEN_UNITS=1
host="$(rustc -vV | sed -n 's/^host: //p')"
library=libng_fullsend.so
if [[ "$(uname)" == Darwin ]]; then
  library=libng_fullsend.dylib
  # On macOS every copy of mimalloc keeps its heap in the same thread-local slot, and Rolldown has a copy: two that
  # share the slot crash. This gives ours a slot of its own, for about 5% more instructions.
  export CFLAGS="-DMI_HAS_TLS_SLOT=0"
fi
rustup component add llvm-tools
profdata="$(find "$RUSTUP_HOME/toolchains" -name llvm-profdata -type f | head -1)"
profile="$(mktemp -d "${TMPDIR:-/tmp}/fullsend-profile.XXXXXX")"
build() {
  RUSTFLAGS="$1" cargo build --manifest-path "$manifest" --release --lib --features mimalloc --target "$host" -j "${JOBS:-6}"
  mkdir -p "$toolchain/out/engines/$2"
  cp "$CARGO_TARGET_DIR/$host/release/$library" "$toolchain/out/engines/$2/ng_fullsend.node"
}
build "-Cprofile-generate=$profile" "$name-instrumented"
NGP_FULLSEND_THREADS=1 node "$here/train.mjs" "$toolchain/out/engines/$name-instrumented/ng_fullsend.node" "$app"
"$profdata" merge -o "$profile/merged.profdata" "$profile"/*.profraw
build "-Cprofile-use=$profile/merged.profdata" "$name"
