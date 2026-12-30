//! With `--features blood`, builds the port and links it.

use std::{env, path::PathBuf, process::Command};

fn main() {
    println!("cargo:rerun-if-changed=../src");
    println!("cargo:rerun-if-changed=../capi");
    if env::var_os("CARGO_FEATURE_BLOOD").is_none() {
        return;
    }
    let out = PathBuf::from(env::var_os("OUT_DIR").unwrap());
    let status = Command::new("blood")
        .args(["build", "capi", "--emit", "staticlib", "--release", "--lto", "full", "-o"])
        .arg(out.join("libshadow_css_blood.a"))
        .current_dir("..")
        .status()
        .expect("blood is on the PATH: source env.sh");
    assert!(status.success(), "blood build failed");
    println!("cargo:rustc-link-search=native={}", out.display());
    println!("cargo:rustc-link-lib=static=shadow_css_blood");
}
