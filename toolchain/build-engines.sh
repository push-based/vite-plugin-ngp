#!/usr/bin/env bash
# Build ngp's Rust analyzer, from Angular's Cargo.lock:
#   native   N-API addon (Cargo feature `napi`), loaded in-process. The plugin's default.
#   wasm     wasm-bindgen build for Node, single-threaded. Runs anywhere, up to 2x slower.
#   fullsend-wasm  bench/full-send only: ng-transform, the pure-Rust compiler, as Alan's wasm binding.
#            The crate declares no cdylib, so `cargo rustc --crate-type cdylib` makes one.
# Usage: build-engines.sh [native|wasm ...]   (default: both)
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
source "$here/versions.env"
export RUSTUP_HOME="$here/.cache/rust/rustup"
export CARGO_HOME="$here/.cache/rust/cargo"
export PATH="$CARGO_HOME/bin:$PATH"
export CARGO_TARGET_DIR="$here/.cache/target"
manifest="$here/.cache/angular/Cargo.toml"
out="$here/out/engines"

engines=("$@")
[[ ${#engines[@]} -eq 0 ]] && engines=(native wasm fullsend-wasm)

case "$(uname -s)" in
  Darwin) dylib=libng_analyze.dylib ;;
  Linux) dylib=libng_analyze.so ;;
  # Git Bash on Windows. The MSVC toolchain names the library without the lib prefix.
  MINGW* | MSYS*) dylib=ng_analyze.dll ;;
  *) echo "unsupported OS $(uname -s)" >&2; exit 1 ;;
esac

# The wasm build's JS glue is CommonJS; the native addon is loaded with require().
write_cjs_marker() { printf '{"type": "commonjs"}\n' > "$1/package.json"; }

for engine in "${engines[@]}"; do
  echo "== $engine"
  rm -rf "${out:?}/$engine"
  mkdir -p "$out/$engine"
  case "$engine" in
    native)
      cargo build --manifest-path "$manifest" --locked --release -p ng-analyze --lib --features napi
      cp "$CARGO_TARGET_DIR/release/$dylib" "$out/native/ng_analyze.node"
      write_cjs_marker "$out/native"
      ;;
    wasm)
      cargo build --manifest-path "$manifest" --locked --release -p ng-analyze --lib \
        --target wasm32-unknown-unknown
      wasm-bindgen --target nodejs --out-dir "$out/wasm" --out-name ng_analyze \
        "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/ng_analyze.wasm"
      write_cjs_marker "$out/wasm"
      ;;
    fullsend-wasm)
      cargo rustc --manifest-path "$manifest" --locked --release -p ng-transform --lib \
        --target wasm32-unknown-unknown --crate-type cdylib
      wasm-bindgen --target nodejs --out-dir "$out/fullsend-wasm" --out-name ng_transform_wasm \
        "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/ng_transform.wasm"
      write_cjs_marker "$out/fullsend-wasm"
      ;;
    *) echo "unknown engine $engine (expected native, wasm or fullsend-wasm)" >&2; exit 1 ;;
  esac
done
ls -la "$out"/*
