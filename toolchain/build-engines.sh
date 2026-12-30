#!/usr/bin/env bash
# Build ngp's Rust analyzer, from Angular's Cargo.lock:
#   native   N-API addon, loaded in-process. The plugin's default. Built from toolchain/engine, which
#            exports the analyzer (its Cargo feature `napi`) and the plugin's `ProgramFiles`.
#   wasm     wasm-bindgen build for Node, single-threaded. Runs anywhere, up to 2x slower.
#   fullsend-wasm  bench/full-send only: ng-transform, the pure-Rust compiler, as Alan's wasm binding.
#            The crate declares no cdylib, so `cargo rustc --crate-type cdylib` makes one.
#   fullsend-native  bench/full-send only: ng-transform as an N-API addon (toolchain/fullsend-napi),
#            which compiles one file at a time, as the plugin calls hybrid's processFile.
# Usage: build-engines.sh [native|wasm|fullsend-wasm|fullsend-native ...]   (default: all)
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
[[ ${#engines[@]} -eq 0 ]] && engines=(native wasm fullsend-wasm fullsend-native)

# The file name the platform gives library `$1`.
dylib_name() {
  case "$(uname -s)" in
    Darwin) echo "lib$1.dylib" ;;
    Linux) echo "lib$1.so" ;;
    # Git Bash on Windows. The MSVC toolchain names the library without the lib prefix.
    MINGW* | MSYS*) echo "$1.dll" ;;
    *) echo "unsupported OS $(uname -s)" >&2; exit 1 ;;
  esac
}
dylib="$(dylib_name ngp_engine)"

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
    fullsend-wasm)
      cargo rustc --manifest-path "$manifest" --locked --release -p ng-transform --lib \
        --target wasm32-unknown-unknown --crate-type cdylib
      wasm-bindgen --target nodejs --out-dir "$out/fullsend-wasm" --out-name ng_transform_wasm \
        "$CARGO_TARGET_DIR/wasm32-unknown-unknown/release/ng_transform.wasm"
      write_cjs_marker "$out/fullsend-wasm"
      ;;
    fullsend-native)
      # A package of its own beside Angular's workspace, so it gets Angular's lock to start
      # from: Cargo adds the crate and napi, and keeps every version Angular pins.
      cp "$here/.cache/angular/Cargo.lock" "$here/fullsend-napi/Cargo.lock"
      # On macOS every copy of mimalloc uses the same thread-local slot, and Rolldown has a copy. This
      # gives ours a slot of its own.
      # On Linux, mimalloc asks for huge pages, 2 MB each, and one that holds a little counts whole:
      # 50 MB in a dev server. MI_NO_THP is its switch for that, for this copy alone.
      case "$(uname -s)" in
        Darwin) export CFLAGS="-DMI_HAS_TLS_SLOT=0" ;;
        Linux) export CFLAGS="-DMI_NO_THP=1" ;;
      esac
      # bench/blood only: mimalloc. FULLSEND_FEATURES= builds with the system's allocator.
      cargo build --manifest-path "$here/fullsend-napi/Cargo.toml" --release --lib --features "${FULLSEND_FEATURES-mimalloc}"
      cp "$CARGO_TARGET_DIR/release/$(dylib_name ng_fullsend)" "$out/fullsend-native/ng_fullsend.node"
      write_cjs_marker "$out/fullsend-native"
      ;;
    *) echo "unknown engine $engine (expected native, wasm, fullsend-wasm or fullsend-native)" >&2; exit 1 ;;
  esac
done
ls -la "$out"/*
