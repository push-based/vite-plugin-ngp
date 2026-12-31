//! What the last run read from the disk, so that the next one only looks whether it's still true:
//! looking at when a file or folder changed is far quicker than opening it.
//!
//! An entry holds while the file or folder has the same inode, size and times, as git's index has
//! it. The time of the last status change is one of them: a tool that restores a file's
//! modification time, or keeps its length, still moves that one. An entry read within two seconds of
//! its last change isn't kept, since a second change could then carry the same time.
//!
//! The record is searched where it was read into, one block of memory that goes back to the system in
//! one piece. As many small strings it would lie among the program's own data, and stay.
//!
//! Its layout, with every number a little-endian u32 and every text preceded by its length:
//!
//!   MAGIC, then the folders' positions and the sources' positions, each preceded by their count
//!   and sorted by path. A folder is its path, stamp, and its entries' positions, preceded by their
//!   count and sorted by name; an entry is a name and a kind. A source is its path, stamp, whether
//!   it names NgModule, whether only Vite can scan it, its specifiers and its templates, both
//!   preceded by their count. A specifier is how it loads and its text. A template is 1 and its URL,
//!   or 0 for one that isn't a plain string.

use std::cmp::Ordering;
use std::ffi::OsStr;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering::Relaxed};
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Ends in a number that goes up when the layout, what an entry says, or how it's found changes.
const MAGIC: &[u8] = b"ngp-program-2\n";

#[derive(Clone, Copy, PartialEq)]
pub struct Stamp([u64; 4]);

impl Stamp {
    pub fn of(path: &Path) -> Option<Self> {
        let metadata = std::fs::metadata(path).ok()?;
        let nanos = |time: SystemTime| time.duration_since(UNIX_EPOCH).map_or(0, |time| time.as_nanos() as u64);
        let modified = nanos(metadata.modified().ok()?);
        #[cfg(unix)]
        let (inode, changed) = {
            use std::os::unix::fs::MetadataExt;
            (metadata.ino(), (metadata.ctime() as u64).wrapping_mul(1_000_000_000).wrapping_add(metadata.ctime_nsec() as u64))
        };
        #[cfg(not(unix))]
        let (inode, changed) = (0, metadata.created().map_or(0, nanos));
        Some(Self([inode, metadata.len(), modified, changed]))
    }

    /// Whether a change after `now` is sure to give another stamp.
    pub fn is_settled(&self, now: SystemTime) -> bool {
        let before = now.checked_sub(Duration::from_secs(2)).and_then(|time| time.duration_since(UNIX_EPOCH).ok());
        before.is_some_and(|before| self.0[2].max(self.0[3]) < before.as_nanos() as u64)
    }
}

#[derive(Clone, Copy, PartialEq)]
pub enum Kind {
    File,
    Dir,
    Other,
}

/// Whether the browser loads a module that a source names.
#[derive(Clone, Copy, Debug, PartialEq, PartialOrd)]
pub enum Load {
    /// Only types come from it.
    Never,
    /// With `verbatimModuleSyntax`: what's imported is only ever a type, but not the import itself.
    IfVerbatim,
    Always,
}

pub struct Specifier {
    pub name: Arc<str>,
    pub load: Load,
}

/// What a source names (program.rs).
#[derive(Default)]
pub struct Source {
    /// Every module it names, once, in the order the analyzer follows them: value imports and
    /// re-exports, then type-only ones, then `import()` calls and import types.
    pub specifiers: Vec<Specifier>,
    pub names_ng_module: bool,
    /// It loads modules in a way that `specifiers` doesn't show, but Vite's own scan does.
    pub is_for_vite: bool,
    /// Its `templateUrl`s as written, or None for one that isn't a plain string.
    pub templates: Vec<Option<Arc<str>>>,
}

/// A record as it is on disk. Whatever can't be read from it is as if it weren't there.
#[derive(Default)]
pub struct Record {
    bytes: Vec<u8>,
    folders: Positions,
    sources: Positions,
}

/// A list of positions in the record.
#[derive(Clone, Copy, Default)]
struct Positions {
    at: usize,
    count: usize,
}

/// A folder's entries in the record they came from.
#[derive(Clone, Copy)]
pub struct Listing(Positions);

/// Reads the record from a position on.
struct Reader<'a> {
    bytes: &'a [u8],
    at: usize,
}

impl<'a> Reader<'a> {
    fn take(&mut self, length: usize) -> Option<&'a [u8]> {
        let taken = self.bytes.get(self.at..self.at.checked_add(length)?)?;
        self.at += length;
        Some(taken)
    }

    fn number(&mut self) -> Option<usize> {
        Some(u32::from_le_bytes(self.take(4)?.try_into().ok()?) as usize)
    }

    fn text(&mut self) -> Option<&'a [u8]> {
        let length = self.number()?;
        self.take(length)
    }

    fn stamp(&mut self) -> Option<Stamp> {
        let mut stamp = [0; 4];
        for part in &mut stamp {
            *part = u64::from_le_bytes(self.take(8)?.try_into().ok()?);
        }
        Some(Stamp(stamp))
    }

    fn positions(&mut self) -> Option<Positions> {
        let count = self.number()?;
        let at = self.at;
        self.take(count.checked_mul(4)?)?;
        Some(Positions { at, count })
    }

    fn string(&mut self) -> Option<Arc<str>> {
        std::str::from_utf8(self.text()?).ok().map(Arc::from)
    }

    fn list<T>(&mut self, mut each: impl FnMut(&mut Self) -> Option<T>) -> Option<Vec<T>> {
        (0..self.number()?).map(|_| each(self)).collect()
    }
}

impl Record {
    /// An empty record when there's none, or not one this version wrote.
    pub fn load(path: &Path) -> Self {
        let read = || {
            let bytes = std::fs::read(path).ok().filter(|bytes| bytes.starts_with(MAGIC))?;
            let mut reader = Reader { bytes: &bytes, at: MAGIC.len() };
            let (folders, sources) = (reader.positions()?, reader.positions()?);
            Some(Self { bytes, folders, sources })
        };
        read().unwrap_or_default()
    }

    /// What follows the name in the one of `list` that's called `name`.
    fn find(&self, list: Positions, name: &OsStr) -> Option<Reader<'_>> {
        let (mut from, mut to) = (0, list.count);
        while from < to {
            let middle = (from + to) / 2;
            let at = Reader { bytes: &self.bytes, at: list.at + middle * 4 }.number()?;
            let mut found = Reader { bytes: &self.bytes, at };
            match found.text()?.cmp(name.as_encoded_bytes()) {
                Ordering::Less => from = middle + 1,
                Ordering::Greater => to = middle,
                Ordering::Equal => return Some(found),
            }
        }
        None
    }

    pub fn folder(&self, path: &Path) -> Option<(Stamp, Listing)> {
        let mut found = self.find(self.folders, path.as_os_str())?;
        Some((found.stamp()?, Listing(found.positions()?)))
    }

    pub fn kind(&self, folder: Listing, name: &OsStr) -> Option<Kind> {
        kind(self.find(folder.0, name)?.take(1)?)
    }

    /// A folder's entries, sorted by name.
    fn entries(&self, folder: Listing) -> impl Iterator<Item = (&[u8], Kind)> {
        (0..folder.0.count).filter_map(move |entry| {
            let at = Reader { bytes: &self.bytes, at: folder.0.at + entry * 4 }.number()?;
            let mut entry = Reader { bytes: &self.bytes, at };
            Some((entry.text()?, kind(entry.take(1)?)?))
        })
    }

    pub fn source(&self, path: &Path) -> Option<(Stamp, Source)> {
        let mut found = self.find(self.sources, path.as_os_str())?;
        let stamp = found.stamp()?;
        let names_ng_module = found.take(1)? == [1];
        let is_for_vite = found.take(1)? == [1];
        let specifiers = found.list(|found| Some(Specifier { load: load(found.take(1)?)?, name: found.string()? }))?;
        let templates = found.list(|found| match found.take(1)? {
            [0] => Some(None),
            _ => found.string().map(Some),
        })?;
        let source = Source { specifiers, names_ng_module, is_for_vite, templates };
        Some((stamp, source))
    }

    pub fn source_count(&self) -> usize {
        self.sources.count
    }
}

fn kind(byte: &[u8]) -> Option<Kind> {
    [Kind::File, Kind::Dir, Kind::Other].into_iter().find(|kind| byte == [*kind as u8])
}

fn load(byte: &[u8]) -> Option<Load> {
    [Load::Never, Load::IfVerbatim, Load::Always].into_iter().find(|load| byte == [*load as u8])
}

/// A folder's entries, to be written.
pub enum Entries<'a> {
    Listed(&'a std::collections::HashMap<std::ffi::OsString, Kind>),
    Recorded(&'a Record, Listing),
}

/// Replaces the record. Another process may be reading the old one, or writing its own.
pub fn save(
    path: &Path,
    mut folders: Vec<(&Path, Stamp, Entries)>,
    mut sources: Vec<(&Path, Stamp, &Source)>,
) -> std::io::Result<()> {
    folders.sort_unstable_by_key(|(path, ..)| path.as_os_str().as_encoded_bytes());
    sources.sort_unstable_by_key(|(path, ..)| path.as_os_str().as_encoded_bytes());
    let mut written = Writer { bytes: MAGIC.to_vec(), is_full: false };
    let folder_list = written.reserve(folders.len());
    let source_list = written.reserve(sources.len());
    for (nth, (path, stamp, entries)) in folders.into_iter().enumerate() {
        written.place(folder_list, nth);
        written.text(path.as_os_str().as_encoded_bytes());
        written.stamp(stamp);
        let entries: Vec<(&[u8], Kind)> = match entries {
            Entries::Recorded(record, listing) => record.entries(listing).collect(),
            Entries::Listed(entries) => {
                let mut entries: Vec<_> = entries.iter().map(|(name, kind)| (name.as_encoded_bytes(), *kind)).collect();
                entries.sort_unstable_by_key(|(name, _)| *name);
                entries
            }
        };
        let list = written.reserve(entries.len());
        for (nth, (name, kind)) in entries.into_iter().enumerate() {
            written.place(list, nth);
            written.text(name);
            written.bytes.push(kind as u8);
        }
    }
    for (nth, (path, stamp, source)) in sources.into_iter().enumerate() {
        written.place(source_list, nth);
        written.text(path.as_os_str().as_encoded_bytes());
        written.stamp(stamp);
        written.bytes.push(source.names_ng_module.into());
        written.bytes.push(source.is_for_vite.into());
        written.number(source.specifiers.len());
        for specifier in &source.specifiers {
            written.bytes.push(specifier.load as u8);
            written.text(specifier.name.as_bytes());
        }
        written.number(source.templates.len());
        for template in &source.templates {
            written.bytes.push(template.is_some().into());
            template.iter().for_each(|url| written.text(url.as_bytes()));
        }
    }
    if written.is_full {
        return Err(std::io::ErrorKind::FileTooLarge.into());
    }
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder)?;
    }
    // A dev server that renders pages has two compilers, which may save at the same time.
    static SAVES: AtomicU64 = AtomicU64::new(0);
    let temporary = path.with_extension(format!("{}-{}.tmp", std::process::id(), SAVES.fetch_add(1, Relaxed)));
    std::fs::write(&temporary, &written.bytes)
        .and_then(|()| std::fs::rename(&temporary, path))
        .inspect_err(|_| drop(std::fs::remove_file(&temporary)))
}

struct Writer {
    bytes: Vec<u8>,
    /// A number didn't fit.
    is_full: bool,
}

impl Writer {
    fn encode(&mut self, number: usize) -> [u8; 4] {
        let encoded = u32::try_from(number);
        self.is_full |= encoded.is_err();
        encoded.unwrap_or_default().to_le_bytes()
    }

    fn number(&mut self, number: usize) {
        let number = self.encode(number);
        self.bytes.extend(number);
    }

    fn text(&mut self, text: &[u8]) {
        self.number(text.len());
        self.bytes.extend(text);
    }

    fn stamp(&mut self, stamp: Stamp) {
        stamp.0.iter().for_each(|part| self.bytes.extend(part.to_le_bytes()));
    }

    /// Room for a list of `count` positions, and where it is.
    fn reserve(&mut self, count: usize) -> usize {
        self.number(count);
        let at = self.bytes.len();
        self.bytes.resize(at + count * 4, 0);
        at
    }

    /// What's written next is the `nth` of `list`.
    fn place(&mut self, list: usize, nth: usize) {
        let position = self.encode(self.bytes.len());
        self.bytes[list + nth * 4..][..4].copy_from_slice(&position);
    }
}
