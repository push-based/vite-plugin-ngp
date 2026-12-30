#!/usr/bin/env bash
# Build ngp's Rust analyzer, from Angular's Cargo.lock:
#   native   N-API addon, loaded in-process. The plugin's default. Built from toolchain/engine, which
#            exports the analyzer (its Cargo feature `napi`) and the plugin's `ProgramFiles`.
#   wasm     wasm-bindgen build for Node, single-threaded. Runs anywhere, up to 2x slower.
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
[[ ${#engines[@]} -eq 0 ]] && engines=(native wasm)

case "$(uname -s)" in
  Darwin) dylib=libngp_engine.dylib ;;
  Linux) dylib=libngp_engine.so ;;
  # Git Bash on Windows. The MSVC toolchain names the library without the lib prefix.
  MINGW* | MSYS*) dylib=ngp_engine.dll ;;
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
      # A package beside Angular's workspace. It starts from Angular's lock: Cargo adds the package
      # and drops what it doesn't use. A crate it had to look up would show as a new checksum.
      lock="$here/engine/Cargo.lock"
      cp "$here/.cache/angular/Cargo.lock" "$lock"
      cargo build --manifest-path "$here/engine/Cargo.toml" --release --lib
      if grep '^checksum' "$lock" | grep -vxFf "$here/.cache/angular/Cargo.lock"; then
        echo "toolchain/engine uses a crate version that isn't in Angular's Cargo.lock" >&2
        exit 1
      fi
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
    *) echo "unknown engine $engine (expected native or wasm)" >&2; exit 1 ;;
  esac
done
ls -la "$out"/*
