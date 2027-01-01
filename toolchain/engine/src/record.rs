//! What the last run read from the disk, and where each import led, so that the next one only looks
//! whether it's still true. Following the imports of 29,000 files takes a second of processor time,
//! and looking at when the files and folders changed takes a quarter of that.
//!
//! Each source and folder is kept with its `Stamp`, taken before it was read. A stamp isn't kept for a
//! change in the last two seconds, which another change could leave the same.
//!
//! Where imports lead depends on more than the sources: on what each folder was asked for, whether or
//! not it was there, on folders that weren't there, on tsconfigs and package.jsons, and on links. All
//! of them are kept, and `changes` holds the whole program back when one is different. Only a source's
//! own text can change without that, and then only its own imports are followed again. A folder gets
//! and loses files all the time that no import could name, such as a log, and those don't count.
//!
//! It's read all at once and searched as it is, so what a dev server holds in the end was made in
//! one piece.
//!
//! Numbers are 32-bit and little-endian, and a text is its length and its bytes.
//! - `MAGIC`, and the record's length.
//! - Five lists: a count, and the position of each.
//!   - Folders, sorted by path: the path, the stamp, the names it was asked for in one text, and the
//!     entries: a count, the position of each, sorted by name, and at each the name and its `Kind`.
//!   - Sources, sorted by path: the path, the stamp, a hash of its text and one of its outline, 1 if it
//!     names NgModule, 1 if an NgModule may declare a class in it, 1 if only Vite can scan it, its imports and its
//!     templates, both preceded by their count. An import is a `Name`, and
//!     the place of the source it leads to in this list, or `NONE`. A template is its URL.
//!   - Names: every specifier once.
//!   - Folders that weren't there: the path.
//!   - What only the disk could answer: an `Ask`, the path, and the answer.
//! - The text it's only good for (`Program::read_disk`), and the program's roots: their count, and
//!   their places in the sources.

use std::cmp::Ordering;
use std::collections::HashSet;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed};
use std::sync::{Arc, Mutex};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use ng_analyze::physical_fs::{NativeFs, PhysicalFs};
use oxc_resolver::FileMetadata;

use crate::closures::hash;

/// Ends in a number that goes up when the layout, what an entry says, or how it's found changes.
const MAGIC: &[u8] = b"ngp-program-6\n";

/// In place of a source an import leads to.
pub const NONE: u32 = u32::MAX;

#[derive(Clone, Copy, PartialEq)]
pub struct Stamp(/** The inode, the length, and when it was last modified and changed. */ [u64; 4]);

impl Stamp {
    /// For what has none that can be kept. No file has it.
    const UNKNOWN: Self = Self([0; 4]);

    pub fn to_bytes(self) -> Vec<u8> {
        self.0.iter().flat_map(|part| part.to_le_bytes()).collect()
    }

    pub fn of(path: &Path) -> Option<Self> {
        #[cfg(windows)]
        let stamp = crate::windows::stamp(path)?;
        #[cfg(not(windows))]
        let stamp = {
            use std::os::unix::fs::MetadataExt;
            let metadata = std::fs::metadata(path).ok()?;
            let modified = metadata.modified().ok()?.duration_since(UNIX_EPOCH).map_or(0, |time| time.as_nanos() as u64);
            let changed = (metadata.ctime() as u64).wrapping_mul(1_000_000_000).wrapping_add(metadata.ctime_nsec() as u64);
            [metadata.ino(), metadata.len(), modified, changed]
        };
        Some(Self(stamp))
    }

    /// Whether a change after `now` is sure to give another stamp.
    pub fn is_settled(&self, now: SystemTime) -> bool {
        now.checked_sub(Duration::from_secs(2)).is_some_and(|before| self.is_older_than(before))
    }

    /// Whether the last change was before `time`.
    pub fn is_older_than(&self, time: SystemTime) -> bool {
        time.duration_since(UNIX_EPOCH).is_ok_and(|time| self.0[2].max(self.0[3]) < time.as_nanos() as u64)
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

/// The place of a specifier in the names, in the top two bits how a source loads it, and in the one
/// below whether it's only in `import()` calls.
#[derive(Clone, Copy, PartialEq)]
pub struct Name(u32);

impl Name {
    const LOAD: u32 = 30;
    const LAZY: u32 = 1 << 29;

    pub fn new(place: u32, load: Load, is_lazy: bool) -> Self {
        debug_assert!(place < Self::LAZY);
        Self(place | (load as u32) << Self::LOAD | if is_lazy { Self::LAZY } else { 0 })
    }

    pub fn place(self) -> u32 {
        self.0 & (Self::LAZY - 1)
    }

    pub fn is_lazy(self) -> bool {
        self.0 & Self::LAZY != 0
    }

    pub fn load(self) -> Load {
        match self.0 >> Self::LOAD {
            0 => Load::Never,
            1 => Load::IfVerbatim,
            _ => Load::Always,
        }
    }
}

/// What a source names (program.rs).
#[derive(Default)]
pub struct Source {
    /// Every module it names, once, in the order the analyzer follows them: value imports and
    /// re-exports, then type-only ones, then `import()` calls and import types. The flag is whether
    /// it's only in `import()` calls.
    pub specifiers: Vec<(Arc<str>, Load, bool)>,
    /// Of its text.
    pub hash: u128,
    /// Of what other files can see of it (outline.rs).
    pub outline: u128,
    pub names_ng_module: bool,
    /// An NgModule may declare a class in it: it says `standalone`, and not only `true`.
    pub may_be_declared: bool,
    /// It loads modules in a way that `specifiers` doesn't show, but Vite's own scan does.
    pub is_for_vite: bool,
    /// Its `templateUrl`s, as written.
    pub templates: Vec<Box<str>>,
}

/// A record as it is on disk. Whatever can't be read from it is as if it weren't there.
#[derive(Default)]
pub struct Record {
    bytes: Vec<u8>,
    folders: Positions,
    sources: Positions,
    names: Positions,
    absent: Positions,
    asks: Positions,
    /// Where the rest starts.
    rest: usize,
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

    fn str(&mut self) -> Option<&'a str> {
        std::str::from_utf8(self.text()?).ok()
    }

    #[cfg(unix)]
    fn path(&mut self) -> Option<&'a Path> {
        // Any bytes are a path here, and damage only names one that isn't there.
        self.text().map(|bytes| Path::new(<OsStr as std::os::unix::ffi::OsStrExt>::from_bytes(bytes)))
    }

    /// A path that isn't Unicode isn't read, and then there's no record.
    #[cfg(not(unix))]
    fn path(&mut self) -> Option<&'a Path> {
        self.str().map(Path::new)
    }

    /// What follows a source's stamp.
    fn linked(&mut self) -> Option<Linked> {
        let hash = u128::from_le_bytes(self.take(16)?.try_into().ok()?);
        let outline = u128::from_le_bytes(self.take(16)?.try_into().ok()?);
        let names_ng_module = self.take(1)? == [1];
        let may_be_declared = self.take(1)? == [1];
        let is_for_vite = self.take(1)? == [1];
        let links = (0..self.number()?).map(|_| Some((Name(self.number()? as u32), self.number()? as u32))).collect::<Option<_>>()?;
        let templates = (0..self.number()?).map(|_| Some(self.str()?.into())).collect::<Option<_>>()?;
        Some(Linked { hash, outline, names_ng_module, may_be_declared, is_for_vite, links, templates })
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
}

impl Record {
    /// An empty record when there's none, or not one this version wrote.
    pub fn load(path: &Path) -> Self {
        let read = || {
            let bytes = std::fs::read(path).ok().filter(|bytes| bytes.starts_with(MAGIC))?;
            let mut reader = Reader { bytes: &bytes, at: MAGIC.len() };
            if reader.number()? != bytes.len() {
                return None;
            }
            let mut positions = || reader.positions();
            let (folders, sources, names, absent, asks) = (positions()?, positions()?, positions()?, positions()?, positions()?);
            let rest = reader.at;
            Some(Self { bytes, folders, sources, names, absent, asks, rest })
        };
        read().unwrap_or_default()
    }

    /// The `nth` of `list`.
    fn nth(&self, list: Positions, nth: usize) -> Option<Reader<'_>> {
        if nth >= list.count {
            return None;
        }
        let at = Reader { bytes: &self.bytes, at: list.at + nth * 4 }.number()?;
        Some(Reader { bytes: &self.bytes, at })
    }

    /// What follows the name in the one of `list` that's called `name`.
    fn find(&self, list: Positions, name: &OsStr) -> Option<Reader<'_>> {
        let (mut from, mut to) = (0, list.count);
        while from < to {
            let middle = (from + to) / 2;
            let mut found = self.nth(list, middle)?;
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
        let stamp = found.stamp()?;
        found.text()?;
        Some((stamp, Listing(found.positions()?)))
    }

    pub fn kind(&self, folder: Listing, name: &OsStr) -> Option<Kind> {
        kind(self.find(folder.0, name)?.take(1)?)
    }

    /// A folder's entries, sorted by name.
    pub fn entries(&self, folder: Listing) -> impl Iterator<Item = (&[u8], Kind)> {
        (0..folder.0.count).filter_map(move |entry| {
            let mut entry = self.nth(folder.0, entry)?;
            Some((entry.text()?, kind(entry.take(1)?)?))
        })
    }

    pub fn source(&self, path: &Path) -> Option<(Stamp, Source)> {
        let mut found = self.find(self.sources, path.as_os_str())?;
        let stamp = found.stamp()?;
        let Linked { hash, outline, names_ng_module, may_be_declared, is_for_vite, links, templates } = found.linked()?;
        let specifiers =
            links.iter().map(|&(name, _)| Some((self.nth(self.names, name.place() as usize)?.str()?.into(), name.load(), name.is_lazy())));
        let specifiers = specifiers.collect::<Option<_>>()?;
        Some((stamp, Source { specifiers, hash, outline, names_ng_module, may_be_declared, is_for_vite, templates }))
    }

    /// The program as it was, if the record is good for `key`: the roots, the names, and each source
    /// in order.
    pub fn program(&self, key: &str) -> Option<(Vec<u32>, Vec<&str>, Vec<(&str, Linked)>)> {
        let mut rest = Reader { bytes: &self.bytes, at: self.rest };
        if self.bytes.is_empty() || rest.str()? != key {
            return None;
        }
        let known = |place: u32, list: Positions| ((place as usize) < list.count).then_some(place);
        let roots = (0..rest.number()?).map(|_| known(rest.number()? as u32, self.sources)).collect::<Option<_>>()?;
        let names = (0..self.names.count).map(|nth| self.nth(self.names, nth)?.str()).collect::<Option<_>>()?;
        let sources = (0..self.sources.count).map(|nth| {
            let mut source = self.nth(self.sources, nth)?;
            let path = source.str()?;
            source.stamp()?;
            let linked = source.linked()?;
            let is_known = |&(name, target): &(Name, u32)| {
                known(name.place(), self.names).is_some() && (target == NONE || known(target, self.sources).is_some())
            };
            linked.links.iter().all(is_known).then_some((path, linked))
        });
        Some((roots, names, sources.collect::<Option<_>>()?))
    }

    /// The sources whose text may be another, by their place. None when there are more than `most`, or
    /// when an import could lead elsewhere.
    pub fn changes(&self, most: usize) -> Option<Vec<u32>> {
        const AT_ONCE: usize = 256;
        let lists = [self.folders, self.sources, self.absent, self.asks];
        let total: usize = lists.iter().map(|list| list.count).sum();
        let (next, failed) = (AtomicUsize::new(0), AtomicBool::new(false));
        let changed = Mutex::new(Vec::new());
        // None when it holds the program back.
        let look = |mut place: usize| -> Option<()> {
            let list = lists.iter().position(|list| {
                let is_here = place < list.count;
                place -= if is_here { 0 } else { list.count };
                is_here
            })?;
            let mut item = self.nth(lists[list], place)?;
            let holds = match list {
                0 => {
                    let path = item.path()?;
                    let stamp = item.stamp()?;
                    let asked = item.text()?;
                    Stamp::of(path) == Some(stamp) || self.answers_as(Listing(item.positions()?), asked, &list_folder(path).ok()?)?
                }
                1 => {
                    let path = item.path()?;
                    if Stamp::of(path) != Some(item.stamp()?) {
                        let mut changed = changed.lock().unwrap();
                        changed.push(place as u32);
                        changed.len() <= most
                    } else {
                        true
                    }
                }
                2 => !item.path()?.is_dir(),
                _ => {
                    let ask = Ask::from_byte(*item.take(1)?.first()?)?;
                    ask.answer(item.path()?) == item.text()?
                }
            };
            holds.then_some(())
        };
        let work = || {
            while !failed.load(Relaxed) {
                let from = next.fetch_add(AT_ONCE, Relaxed);
                if from >= total {
                    return;
                }
                if (from..total.min(from + AT_ONCE)).any(|place| look(place).is_none()) {
                    failed.store(true, Relaxed);
                }
            }
        };
        std::thread::scope(|scope| {
            for _ in 1..std::thread::available_parallelism().map_or(1, |n| n.get()).min(8) {
                scope.spawn(work);
            }
            work();
        });
        (!failed.into_inner()).then(|| changed.into_inner().unwrap())
    }

    /// Whether a folder with these entries has the same answer to every name in `asked`.
    fn answers_as(&self, listing: Listing, asked: &[u8], entries: &foldhash::HashMap<OsString, Kind>) -> Option<bool> {
        // As `Folder::lacks`: another name could be meant by one that isn't there.
        let is_plain = entries.keys().all(|name| name.is_ascii());
        let similar: HashSet<_> = entries.keys().map(|name| name.to_ascii_lowercase()).collect();
        let mut asked = Reader { bytes: asked, at: 0 };
        while asked.at < asked.bytes.len() {
            let name = asked.path()?.as_os_str();
            let is_same = match self.kind(listing, name) {
                Some(kind) => entries.get(name) == Some(&kind),
                None => is_plain && !similar.contains(&name.to_ascii_lowercase()),
            };
            if !is_same {
                return Some(false);
            }
        }
        Some(true)
    }
}

/// A source as the record has it.
pub struct Linked {
    pub hash: u128,
    pub outline: u128,
    pub names_ng_module: bool,
    pub may_be_declared: bool,
    pub is_for_vite: bool,
    /// Each specifier, and the place in the sources of what it leads to.
    pub links: Vec<(Name, u32)>,
    pub templates: Vec<Box<str>>,
}

pub fn list_folder(path: &Path) -> std::io::Result<foldhash::HashMap<OsString, Kind>> {
    let mut entries = foldhash::HashMap::default();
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
    Ok(entries)
}

/// A question that a folder's listing can't answer.
#[derive(Clone, Copy, PartialEq, Eq, Hash)]
pub enum Ask {
    Metadata,
    LinkMetadata,
    RealPath,
    LinkTarget,
    /// Of a file that isn't one of the program's: a tsconfig or a package.json.
    Content,
    /// The same for one that was written just before, whose stamp can't be kept: its text tells. The
    /// plugin writes the tsconfig it has the program read from right before the first read.
    Text,
}

impl Ask {
    fn from_byte(byte: u8) -> Option<Self> {
        [Self::Metadata, Self::LinkMetadata, Self::RealPath, Self::LinkTarget, Self::Content, Self::Text]
            .into_iter()
            .find(|ask| *ask as u8 == byte)
    }

    fn answer(self, path: &Path) -> Vec<u8> {
        match self {
            Self::Metadata => metadata_answer(&NativeFs.metadata(path)),
            Self::LinkMetadata => metadata_answer(&NativeFs.symlink_metadata(path)),
            Self::RealPath => path_answer(&NativeFs.canonicalize(path)),
            Self::LinkTarget => path_answer(&NativeFs.read_link(path)),
            Self::Content => content_answer(Stamp::of(path)),
            Self::Text => text_answer(&NativeFs.read(path)),
        }
    }
}

/// Answers to compare. An empty one is that there's nothing there.
pub fn metadata_answer(found: &std::io::Result<FileMetadata>) -> Vec<u8> {
    found.as_ref().map_or_else(|_| Vec::new(), |found| vec![found.is_file().into(), found.is_dir().into(), found.is_symlink().into()])
}

pub fn path_answer(found: &std::io::Result<PathBuf>) -> Vec<u8> {
    found.as_ref().map_or_else(|_| Vec::new(), |found| found.as_os_str().as_encoded_bytes().to_vec())
}

pub fn content_answer(stamp: Option<Stamp>) -> Vec<u8> {
    stamp.map_or_else(Vec::new, Stamp::to_bytes)
}

pub fn text_answer<T: AsRef<[u8]>>(found: &std::io::Result<T>) -> Vec<u8> {
    found.as_ref().map_or_else(|_| Vec::new(), |text| hash(text.as_ref()).to_le_bytes().to_vec())
}

/// For a question that got two answers while the program was read. No question has it.
pub fn no_answer() -> Vec<u8> {
    vec![0]
}

fn kind(byte: &[u8]) -> Option<Kind> {
    [Kind::File, Kind::Dir, Kind::Other].into_iter().find(|kind| byte == [*kind as u8])
}

/// A folder's entries, to be written.
pub enum Entries<'a> {
    Listed(&'a foldhash::HashMap<OsString, Kind>),
    Recorded(&'a Record, Listing),
}

/// What a record says.
pub struct Contents<'a> {
    pub key: &'a str,
    /// With the names each was asked for.
    pub folders: Vec<(&'a Path, Option<Stamp>, Vec<OsString>, Entries<'a>)>,
    pub absent: Vec<&'a Path>,
    pub asks: Vec<(Ask, &'a Path, &'a [u8])>,
    pub names: Vec<&'a str>,
    /// Links lead to places in this list, as `roots` do.
    pub sources: Vec<(&'a str, Option<Stamp>, Linked)>,
    pub roots: &'a [u32],
}

/// Replaces the record. Another process may be reading the old one, or writing its own.
pub fn save(path: &Path, mut contents: Contents) -> std::io::Result<()> {
    contents.folders.sort_unstable_by_key(|(path, ..)| path.as_os_str().as_encoded_bytes());
    let sources = &contents.sources;
    let mut order: Vec<u32> = (0..sources.len() as u32).collect();
    order.sort_unstable_by_key(|&nth| sources[nth as usize].0);
    let mut places = vec![NONE; sources.len()];
    order.iter().zip(0..).for_each(|(&nth, place)| places[nth as usize] = place);
    let place = |nth: u32| places.get(nth as usize).copied().unwrap_or(NONE) as usize;

    let mut written = Writer { bytes: MAGIC.to_vec(), is_full: false };
    written.number(0);
    let folder_list = written.reserve(contents.folders.len());
    let source_list = written.reserve(sources.len());
    let name_list = written.reserve(contents.names.len());
    let absent_list = written.reserve(contents.absent.len());
    let ask_list = written.reserve(contents.asks.len());
    written.text(contents.key.as_bytes());
    written.number(contents.roots.len());
    contents.roots.iter().for_each(|&root| written.number(place(root)));
    for (nth, (path, stamp, asked, entries)) in contents.folders.into_iter().enumerate() {
        written.place(folder_list, nth);
        written.text(path.as_os_str().as_encoded_bytes());
        written.stamp(stamp);
        let mut names = Writer { bytes: Vec::new(), is_full: false };
        asked.iter().for_each(|name| names.text(name.as_encoded_bytes()));
        written.is_full |= names.is_full;
        written.text(&names.bytes);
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
    for (nth, &source) in order.iter().enumerate() {
        let (path, stamp, Linked { hash, outline, names_ng_module, may_be_declared, is_for_vite, links, templates }) = &sources[source as usize];
        written.place(source_list, nth);
        written.text(path.as_bytes());
        written.stamp(*stamp);
        written.bytes.extend(hash.to_le_bytes());
        written.bytes.extend(outline.to_le_bytes());
        written.bytes.push((*names_ng_module).into());
        written.bytes.push((*may_be_declared).into());
        written.bytes.push((*is_for_vite).into());
        written.number(links.len());
        for &(name, target) in links {
            written.number(name.0 as usize);
            written.number(place(target));
        }
        written.number(templates.len());
        templates.iter().for_each(|template| written.text(template.as_bytes()));
    }
    for (nth, name) in contents.names.into_iter().enumerate() {
        written.place(name_list, nth);
        written.text(name.as_bytes());
    }
    for (nth, path) in contents.absent.into_iter().enumerate() {
        written.place(absent_list, nth);
        written.text(path.as_os_str().as_encoded_bytes());
    }
    for (nth, (ask, path, answer)) in contents.asks.into_iter().enumerate() {
        written.place(ask_list, nth);
        written.bytes.push(ask as u8);
        written.text(path.as_os_str().as_encoded_bytes());
        written.text(answer);
    }
    let length = written.bytes.len();
    let length = written.encode(length);
    written.bytes[MAGIC.len()..][..4].copy_from_slice(&length);
    if written.is_full {
        return Err(std::io::ErrorKind::FileTooLarge.into());
    }
    if let Some(folder) = path.parent() {
        std::fs::create_dir_all(folder)?;
    }
    // A dev server that renders pages has two compilers, which may save at the same time.
    static SAVES: AtomicUsize = AtomicUsize::new(0);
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

    fn stamp(&mut self, stamp: Option<Stamp>) {
        stamp.unwrap_or(Stamp::UNKNOWN).0.iter().for_each(|part| self.bytes.extend(part.to_le_bytes()));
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
