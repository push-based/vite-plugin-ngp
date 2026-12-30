//! A `NativeFs` that remembers the folders it has listed. Resolving imports asks for the real path
//! and the kind of the same few folders' files over and over, and on macOS each real path is a
//! system call for every folder above the file.
//!
//! It only answers from a listing what the listing proves: that an entry with exactly this name is
//! there, and that it's a file or folder rather than a link, or that nothing has the name. Resolving
//! looks for a package.json in every folder, and nearly none has one. Anything else goes to the disk.
//! `clear` forgets everything, when the plugin reports an edit.
//!
//! With a record of an earlier run's listings (record.rs), a folder that hasn't changed isn't listed.

use std::collections::HashMap;
use std::ffi::{OsStr, OsString};
use std::io::{ErrorKind, Result};
use std::path::{Component, Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, RwLock};
use std::time::SystemTime;

use oxc_resolver::FileMetadata;
use ng_analyze::physical_fs::{DirEntry, NativeFs, PhysicalFs};

use crate::record::{Entries, Kind, Listing, Record, Stamp};

pub struct Folder {
    real: PathBuf,
    /// Taken before the folder was listed. None if a change since could have the same one.
    stamp: Option<Stamp>,
    names: Names,
}

enum Names {
    Listed(HashMap<OsString, Kind>),
    Recorded(Arc<Record>, Listing),
}

impl Folder {
    fn kind(&self, name: &OsStr) -> Option<Kind> {
        match &self.names {
            Names::Listed(entries) => entries.get(name).copied(),
            Names::Recorded(record, listing) => record.kind(*listing, name),
        }
    }

    /// Whether nothing here can be meant by `name`. Many disks take a name in any case, and some in
    /// any Unicode form, so that's only sure where every name is plain and none is like it.
    fn lacks(&self, name: &OsStr) -> bool {
        let name = name.as_encoded_bytes();
        let differs = |entry: &[u8]| entry.is_ascii() && !entry.eq_ignore_ascii_case(name);
        name.is_ascii()
            && match &self.names {
                Names::Listed(entries) => entries.keys().all(|entry| differs(entry.as_encoded_bytes())),
                Names::Recorded(record, listing) => record.entries(*listing).all(|(entry, _)| differs(entry)),
            }
    }

    /// What a record keeps, if it can keep the folder.
    pub fn recorded(&self) -> Option<(Stamp, Entries<'_>)> {
        let entries = match &self.names {
            Names::Listed(entries) => Entries::Listed(entries),
            Names::Recorded(record, listing) => Entries::Recorded(record, *listing),
        };
        Some((self.stamp?, entries))
    }
}

pub type Folders = HashMap<PathBuf, Option<Arc<Folder>>>;

#[derive(Default)]
pub struct CachedFs {
    folders: RwLock<Folders>,
    recorded: RwLock<Arc<Record>>,
    /// Whether a folder had to be listed.
    listed: AtomicBool,
}

impl CachedFs {
    pub fn clear(&self) {
        self.folders.write().unwrap().clear();
    }

    /// Takes an earlier run's listings.
    pub fn trust(&self, recorded: Arc<Record>) {
        *self.recorded.write().unwrap() = recorded;
    }

    /// Ends the use of `trust`'s listings and forgets everything. Returns what it knew, and
    /// whether that includes a folder it had to list.
    pub fn take(&self) -> (Folders, bool) {
        *self.recorded.write().unwrap() = Arc::default();
        (std::mem::take(&mut self.folders.write().unwrap()), self.listed.load(Ordering::Relaxed))
    }

    /// The folder as an earlier run listed it, if it hasn't changed since.
    fn recorded(&self, path: &Path, stamp: Option<Stamp>) -> Option<Names> {
        let recorded = self.recorded.read().unwrap();
        let (then, listing) = recorded.folder(path)?;
        (Some(then) == stamp).then(|| Names::Recorded(recorded.clone(), listing))
    }

    fn folder(&self, path: &Path) -> Option<Arc<Folder>> {
        if let Some(folder) = self.folders.read().unwrap().get(path) {
            return folder.clone();
        }
        let list = || -> Result<Folder> {
            let now = SystemTime::now();
            let stamp = Stamp::of(path);
            if let Some(names) = self.recorded(path, stamp) {
                return Ok(Folder { real: self.real_folder(path)?, stamp, names });
            }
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
            self.listed.store(true, Ordering::Relaxed);
            let stamp = stamp.filter(|stamp| stamp.is_settled(now));
            Ok(Folder { real: self.real_folder(path)?, stamp, names: Names::Listed(entries) })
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
        self.look_up(path).ok()?
    }

    /// The same, None when only the disk can tell, and an error when `path` isn't there.
    fn look_up(&self, path: &Path) -> Result<Option<(Arc<Folder>, Kind)>> {
        let Some((folder, name)) = self.named(path) else { return Ok(None) };
        match folder.kind(name) {
            Some(Kind::Other) => Ok(None),
            Some(kind) => Ok(Some((folder, kind))),
            None if folder.lacks(name) => Err(ErrorKind::NotFound.into()),
            None => Ok(None),
        }
    }

    /// The folder of `path`, and its name there.
    fn named<'a>(&self, path: &'a Path) -> Option<(Arc<Folder>, &'a OsStr)> {
        // `file_name` looks past a trailing `/.`, and a `..` depends on where links lead.
        if !path.is_absolute() || path.components().any(|part| part == Component::ParentDir) {
            return None;
        }
        let name = path.file_name()?;
        if !path.as_os_str().as_encoded_bytes().ends_with(name.as_encoded_bytes()) {
            return None;
        }
        Some((self.folder(path.parent()?)?, name))
    }
}

impl PhysicalFs for CachedFs {
    fn read(&self, path: &Path) -> Result<Vec<u8>> {
        self.look_up(path)?;
        NativeFs.read(path)
    }

    fn read_to_string(&self, path: &Path) -> Result<String> {
        self.look_up(path)?;
        NativeFs.read_to_string(path)
    }

    fn metadata(&self, path: &Path) -> Result<FileMetadata> {
        match self.look_up(path)? {
            Some((_, kind)) => Ok(FileMetadata::new(kind == Kind::File, kind == Kind::Dir, false)),
            None => NativeFs.metadata(path),
        }
    }

    fn symlink_metadata(&self, path: &Path) -> Result<FileMetadata> {
        match self.look_up(path)? {
            Some((_, kind)) => Ok(FileMetadata::new(kind == Kind::File, kind == Kind::Dir, false)),
            None => NativeFs.symlink_metadata(path),
        }
    }

    fn read_link(&self, path: &Path) -> Result<PathBuf> {
        NativeFs.read_link(path)
    }

    fn canonicalize(&self, path: &Path) -> Result<PathBuf> {
        match (self.look_up(path)?, path.file_name()) {
            (Some((folder, _)), Some(name)) => Ok(folder.real.join(name)),
            _ => NativeFs.canonicalize(path),
        }
    }

    fn read_dir(&self, path: &Path) -> Result<Vec<DirEntry>> {
        NativeFs.read_dir(path)
    }
}
