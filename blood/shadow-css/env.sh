# The Rust that the toolchain installed, and Blood. Source it.
_root="$(git rev-parse --show-toplevel)"
export RUSTUP_HOME="$_root/toolchain/.cache/rust/rustup" CARGO_HOME="$_root/toolchain/.cache/rust/cargo"
export CARGO_TARGET_DIR="$_root/toolchain/.cache/blood-target"
export PATH="$HOME/.blood/bin:$CARGO_HOME/bin:$PATH"
