//! A `NativeFs` that remembers the folders it has listed. Resolving imports asks for the real path
//! and the kind of the same few folders' files over and over, and on macOS each real path is a
//! system call for every folder above the file.
//!
//! It only answers from a listing what the listing proves: that an entry with exactly this name is
//! there, and that it's a file or folder rather than a link. Anything else goes to the disk, so a
//! file that appears later is found. `clear` forgets everything, when the plugin reports an edit.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::Result;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, RwLock};

use oxc_resolver::FileMetadata;
use ng_analyze::physical_fs::{DirEntry, NativeFs, PhysicalFs};

#[derive(Clone, Copy, PartialEq)]
enum Kind {
    File,
    Dir,
    Other,
}

struct Folder {
    real: PathBuf,
    entries: HashMap<OsString, Kind>,
}

#[derive(Default)]
pub struct CachedFs {
    folders: RwLock<HashMap<PathBuf, Option<Arc<Folder>>>>,
}

impl CachedFs {
    pub fn clear(&self) {
        self.folders.write().unwrap().clear();
    }

    fn folder(&self, path: &Path) -> Option<Arc<Folder>> {
        if let Some(folder) = self.folders.read().unwrap().get(path) {
            return folder.clone();
        }
        let list = || -> Result<Folder> {
            let mut entries = HashMap::new();
            for entry in std::fs::read_dir(path)? {
                let entry = entry?;
                let kind = entry.file_type()?;
                let kind = if kind.is_file() {
                    Kind::File
                } else if kind.is_dir() {
                    Kind::Dir
                } else {
                    Kind::Other
                };
                entries.insert(entry.file_name(), kind);
            }
            Ok(Folder { real: self.real_folder(path)?, entries })
        };
        let folder = list().ok().map(Arc::new);
        self.folders.write().unwrap().insert(path.to_path_buf(), folder.clone());
        folder
    }

    /// A folder's real path: its name in its parent's, unless it's a link. A system call finds the
    /// real path of every folder above it again.
    fn real_folder(&self, path: &Path) -> Result<PathBuf> {
        match (self.entry(path), path.file_name()) {
            (Some((parent, Kind::Dir)), Some(name)) => Ok(parent.real.join(name)),
            _ => std::fs::canonicalize(path),
        }
    }

    /// The folder of `path` and what `path` is in it, when that's a plain file or folder.
    fn entry(&self, path: &Path) -> Option<(Arc<Folder>, Kind)> {
        // `file_name` looks past a trailing `/.`, and a `..` depends on where links lead.
        if !path.is_absolute() || path.components().any(|part| part == Component::ParentDir) {
            return None;
        }
        let name = path.file_name()?;
        if !path.as_os_str().as_encoded_bytes().ends_with(name.as_encoded_bytes()) {
            return None;
        }
        let folder = self.folder(path.parent()?)?;
        let kind = *folder.entries.get(name)?;
        (kind != Kind::Other).then_some((folder, kind))
    }
}

impl PhysicalFs for CachedFs {
    fn read(&self, path: &Path) -> Result<Vec<u8>> {
        NativeFs.read(path)
    }

    fn read_to_string(&self, path: &Path) -> Result<String> {
        NativeFs.read_to_string(path)
    }

    fn metadata(&self, path: &Path) -> Result<FileMetadata> {
        match self.entry(path) {
            Some((_, kind)) => Ok(FileMetadata::new(kind == Kind::File, kind == Kind::Dir, false)),
            None => NativeFs.metadata(path),
        }
    }

    fn symlink_metadata(&self, path: &Path) -> Result<FileMetadata> {
        match self.entry(path) {
            Some((_, kind)) => Ok(FileMetadata::new(kind == Kind::File, kind == Kind::Dir, false)),
            None => NativeFs.symlink_metadata(path),
        }
    }

    fn read_link(&self, path: &Path) -> Result<PathBuf> {
        NativeFs.read_link(path)
    }

    fn canonicalize(&self, path: &Path) -> Result<PathBuf> {
        match (self.entry(path), path.file_name()) {
            (Some((folder, _)), Some(name)) => Ok(folder.real.join(name)),
            _ => NativeFs.canonicalize(path),
        }
    }

    fn read_dir(&self, path: &Path) -> Result<Vec<DirEntry>> {
        NativeFs.read_dir(path)
    }
}
