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
//! For the next record it notes what it asked the disk.

use std::collections::{HashMap, HashSet};
use std::ffi::{OsStr, OsString};
use std::io::{ErrorKind, Result};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::SystemTime;

use oxc_resolver::FileMetadata;
use ng_analyze::physical_fs::{DirEntry, NativeFs, PhysicalFs};

use crate::record::{
    content_answer, list_folder, metadata_answer, path_answer, unknown_content, Ask, Entries, Kind, Listing, Record, Stamp,
};

const PACKAGE_FOLDERS: [&str; 3] = ["node_modules", "bower_components", "jspm_packages"];

pub struct Folder {
    real: PathBuf,
    /// Taken before the folder was listed. None if a change since could have the same one.
    stamp: Option<Stamp>,
    names: Names,
    /// The names it was asked for, while they're noted.
    asked: Option<Mutex<HashSet<OsString>>>,
}

enum Names {
    Listed(HashMap<OsString, Kind>),
    Recorded(Arc<Record>, Listing),
}

impl Folder {
    fn note(&self, name: &OsStr) {
        if let Some(asked) = &self.asked {
            let mut asked = asked.lock().unwrap();
            if !asked.contains(name) {
                asked.insert(name.to_os_string());
            }
        }
    }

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

    /// What a record keeps.
    pub fn recorded(&self) -> (Option<Stamp>, Vec<OsString>, Entries<'_>) {
        let entries = match &self.names {
            Names::Listed(entries) => Entries::Listed(entries),
            Names::Recorded(record, listing) => Entries::Recorded(record, *listing),
        };
        let asked = self.asked.iter().flat_map(|asked| asked.lock().unwrap().iter().cloned().collect::<Vec<_>>());
        (self.stamp, asked.collect(), entries)
    }
}

pub type Folders = HashMap<PathBuf, Option<Arc<Folder>>>;

#[derive(Default)]
pub struct CachedFs {
    folders: RwLock<Folders>,
    recorded: RwLock<Arc<Record>>,
    /// The disk's answers, while they're noted: from `noting` to `take`, unless `clear` came between.
    asked: Mutex<Option<Asked>>,
}

pub type Asked = HashMap<(Ask, PathBuf), Vec<u8>>;

impl CachedFs {
    /// One that notes what it asks the disk from the start: a resolver reads tsconfigs when it's made.
    pub fn noting() -> Self {
        Self { asked: Mutex::new(Some(Asked::new())), ..Self::default() }
    }

    pub fn clear(&self) {
        *self.asked.lock().unwrap() = None;
        self.folders.write().unwrap().clear();
    }

    /// Takes an earlier run's listings.
    pub fn trust(&self, recorded: Arc<Record>) {
        *self.recorded.write().unwrap() = recorded;
    }

    /// Ends the use of `trust`'s listings and forgets everything. Returns the folders it knew, None
    /// for one that isn't there, and what it asked the disk, if that's all it ever knew and asked.
    pub fn take(&self) -> Option<(Folders, Asked)> {
        *self.recorded.write().unwrap() = Arc::default();
        let folders = std::mem::take(&mut *self.folders.write().unwrap());
        Some((folders, self.asked.lock().unwrap().take()?))
    }

    fn note(&self, ask: Ask, path: &Path, answer: impl FnOnce() -> Vec<u8>) {
        if let Some(asked) = &mut *self.asked.lock().unwrap() {
            asked.insert((ask, path.to_path_buf()), answer());
        }
    }

    fn ask_metadata(&self, path: &Path) -> Result<FileMetadata> {
        let found = NativeFs.metadata(path);
        self.note(Ask::Metadata, path, || metadata_answer(&found));
        found
    }

    fn ask_real_path(&self, path: &Path) -> Result<PathBuf> {
        let found = NativeFs.canonicalize(path);
        self.note(Ask::RealPath, path, || path_answer(&found));
        found
    }

    fn ask_content<T>(&self, path: &Path, read: impl FnOnce() -> Result<T>) -> Result<T> {
        let (now, stamp) = (SystemTime::now(), Stamp::of(path));
        let content = read();
        self.note(Ask::Content, path, || match stamp {
            Some(stamp) if !stamp.is_settled(now) => unknown_content(),
            stamp => content_answer(stamp),
        });
        content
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
        let asked = self.asked.lock().unwrap().is_some().then(Mutex::default);
        let list = || -> Result<Folder> {
            let now = SystemTime::now();
            let stamp = Stamp::of(path);
            if let Some(names) = self.recorded(path, stamp) {
                return Ok(Folder { real: self.real_folder(path)?, stamp, names, asked });
            }
            let entries = list_folder(path)?;
            let stamp = stamp.filter(|stamp| stamp.is_settled(now));
            Ok(Folder { real: self.real_folder(path)?, stamp, names: Names::Listed(entries), asked })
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
            _ => self.ask_real_path(path),
        }
    }

    /// The folder of `path` and what `path` is in it, when that's a plain file or folder.
    fn entry(&self, path: &Path) -> Option<(Arc<Folder>, Kind)> {
        self.look_up(path).ok()?
    }

    /// The same, None when only the disk can tell, and an error when `path` isn't there.
    fn look_up(&self, path: &Path) -> Result<Option<(Arc<Folder>, Kind)>> {
        let Some((folder, name)) = self.named(path) else { return Ok(None) };
        folder.note(name);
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
        self.ask_content(path, || NativeFs.read(path))
    }

    fn read_to_string(&self, path: &Path) -> Result<String> {
        self.look_up(path)?;
        self.ask_content(path, || NativeFs.read_to_string(path))
    }

    fn metadata(&self, path: &Path) -> Result<FileMetadata> {
        match self.look_up(path)? {
            Some((_, kind)) => Ok(FileMetadata::new(kind == Kind::File, kind == Kind::Dir, false)),
            None => self.ask_metadata(path),
        }
    }

    fn symlink_metadata(&self, path: &Path) -> Result<FileMetadata> {
        match self.look_up(path)? {
            Some((_, kind)) => Ok(FileMetadata::new(kind == Kind::File, kind == Kind::Dir, false)),
            None => {
                let found = NativeFs.symlink_metadata(path);
                self.note(Ask::LinkMetadata, path, || metadata_answer(&found));
                found
            }
        }
    }

    fn read_link(&self, path: &Path) -> Result<PathBuf> {
        let found = NativeFs.read_link(path);
        self.note(Ask::LinkTarget, path, || path_answer(&found));
        found
    }

    fn canonicalize(&self, path: &Path) -> Result<PathBuf> {
        match (self.look_up(path)?, path.file_name()) {
            (Some((folder, _)), Some(name)) => Ok(folder.real.join(name)),
            _ => self.ask_real_path(path),
        }
    }

    /// Only asked to expand a tsconfig's `include`, a folder at a time. As in TypeScript, a wildcard
    /// doesn't lead into the folders packages are installed in; ng-analyze goes there when the
    /// tsconfig has an `exclude` of its own.
    fn read_dir(&self, path: &Path) -> Result<Vec<DirEntry>> {
        let Some(folder) = self.folder(path).filter(|_| path.is_absolute()) else { return NativeFs.read_dir(path) };
        let entry = |(name, kind): (&[u8], Kind)| DirEntry {
            name: String::from_utf8_lossy(name).into_owned(),
            is_file: kind == Kind::File,
            is_dir: kind == Kind::Dir,
            is_symlink: kind == Kind::Other,
        };
        let entries = match &folder.names {
            Names::Listed(entries) => entries.iter().map(|(name, kind)| entry((name.as_encoded_bytes(), *kind))).collect(),
            Names::Recorded(record, listing) => record.entries(*listing).map(entry).collect::<Vec<_>>(),
        };
        Ok(entries.into_iter().filter(|entry| !(entry.is_dir && PACKAGE_FOLDERS.contains(&&*entry.name))).collect())
    }
}
