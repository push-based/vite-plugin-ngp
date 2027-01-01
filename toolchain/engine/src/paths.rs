//! How a path is spelled on each side. On Windows the analyzer knows a file by what
//! `std::fs::canonicalize` returns, `\\?\D:\app\src\app.ts`, and takes any other spelling for another
//! file. The plugin, like Vite, names it `D:/app/src/app.ts`. Everything this library is given goes
//! through `to_engine`, and every path it hands out through `from_engine`. Elsewhere both are the same.
//!
//! What the analyzer itself hands out, as metadata, is left to windows-paths.ts.

use napi_derive::napi;

#[cfg(windows)]
pub fn to_engine(path: String) -> String {
    use std::path::Path;

    if path.starts_with(r"\\?\") {
        return path;
    }
    let asked = Path::new(&path);
    // A file that's gone is known by where it was, and its folder may be gone too.
    let found = asked.ancestors().find_map(|folder| {
        let real = std::fs::canonicalize(folder).ok()?;
        let rest = asked.strip_prefix(folder).ok()?;
        Some(if rest.as_os_str().is_empty() { real } else { real.join(rest) })
    });
    found.map_or_else(|| path.clone(), |found| found.to_string_lossy().into_owned())
}

#[cfg(windows)]
pub fn from_engine(path: impl AsRef<str> + Into<String>) -> String {
    let name = path.as_ref();
    match (name.strip_prefix(r"\\?\UNC\"), name.strip_prefix(r"\\?\")) {
        (Some(share), _) => format!("//{}", share.replace('\\', "/")),
        (_, Some(path)) => path.replace('\\', "/"),
        _ => path.into(),
    }
}

#[cfg(not(windows))]
pub fn to_engine(path: String) -> String {
    path
}

#[cfg(not(windows))]
pub fn from_engine(path: impl AsRef<str> + Into<String>) -> String {
    path.into()
}

pub fn all_to_engine(paths: Vec<String>) -> Vec<String> {
    paths.into_iter().map(to_engine).collect()
}

pub fn all_from_engine(paths: Vec<String>) -> Vec<String> {
    paths.into_iter().map(from_engine).collect()
}

/// The analyzer's spelling of each path. At once, where its own `canonicalPaths` answers later: an edit
/// has to reach the analyzer before anything else is asked.
#[napi]
pub fn engine_paths(paths: Vec<String>) -> Vec<String> {
    all_to_engine(paths)
}
