//! Writes what a build's compile threads produce behind them: the type-check blocks and the output
//! cache's entries. A large app has twenty thousand such files, and JavaScript would wait for the file
//! system with each.

use std::collections::HashSet;
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex};

/// The file system takes turns, so more don't help.
const THREADS: usize = 2;
/// With this many waiting, whoever brings another writes it, so a slow disk doesn't fill the memory.
const WAITING: usize = 512;

struct File {
    path: PathBuf,
    text: String,
    /// Whether the build fails without it.
    is_required: bool,
}

#[derive(Default)]
struct State {
    waiting: Vec<File>,
    /// Those at work, the callers among them. Each thread ends when nothing waits.
    writing: usize,
    threads: usize,
    /// The folders that exist by now.
    folders: HashSet<PathBuf>,
    error: Option<String>,
}

#[derive(Default)]
pub struct Writer {
    state: Mutex<State>,
    idle: Condvar,
}

impl Writer {
    pub fn write(self: &Arc<Self>, path: PathBuf, text: String, is_required: bool) {
        let file = File { path, text, is_required };
        let mut state = self.state.lock().unwrap();
        if state.waiting.len() >= WAITING {
            state.writing += 1;
            drop(state);
            self.put(file);
            return;
        }
        state.waiting.push(file);
        if state.threads < THREADS {
            state.threads += 1;
            let writer = self.clone();
            std::thread::spawn(move || writer.work());
        }
    }

    fn work(&self) {
        loop {
            let mut state = self.state.lock().unwrap();
            let Some(file) = state.waiting.pop() else {
                state.threads -= 1;
                self.idle.notify_all();
                return;
            };
            state.writing += 1;
            drop(state);
            self.put(file);
        }
    }

    fn put(&self, File { path, text, is_required }: File) {
        let folder = path.parent().unwrap_or(Path::new(""));
        let is_new = !self.state.lock().unwrap().folders.contains(folder);
        let made = if is_new { std::fs::create_dir_all(folder) } else { Ok(()) };
        let result = made.and_then(|()| std::fs::write(&path, text));
        let mut state = self.state.lock().unwrap();
        state.writing -= 1;
        if is_new {
            state.folders.insert(folder.to_path_buf());
        }
        if let Err(error) = result {
            state.folders.remove(folder);
            if is_required {
                state.error.get_or_insert_with(|| message(&path, &error));
            } else {
                // A part of an entry isn't one.
                let _ = std::fs::remove_file(&path);
            }
        }
        self.idle.notify_all();
    }

    /// Waits for the last file. The error is that of the first required one that couldn't be written.
    pub fn finish(&self) -> Result<(), String> {
        let is_busy = |state: &mut State| state.threads + state.writing > 0;
        let mut state = self.idle.wait_while(self.state.lock().unwrap(), is_busy).unwrap();
        state.error.take().map_or(Ok(()), Err)
    }
}

fn message(path: &Path, error: &io::Error) -> String {
    format!("Cannot write {}: {error}", path.display())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn writes_everything_and_reports_a_required_file_it_cannot_write() {
        let dir = std::env::temp_dir().join(format!("ngp-writer-{}", std::process::id()));
        let writer = Arc::new(Writer::default());
        for i in 0..2_000 {
            writer.write(dir.join(format!("{}/{i}", i % 7)), i.to_string(), true);
        }
        assert_eq!(writer.finish(), Ok(()));
        for i in 0..2_000 {
            assert_eq!(std::fs::read_to_string(dir.join(format!("{}/{i}", i % 7))).unwrap(), i.to_string());
        }
        // Its folder is a file.
        writer.write(dir.join("0/0/entry"), String::new(), false);
        assert_eq!(writer.finish(), Ok(()));
        writer.write(dir.join("0/0/block"), String::new(), true);
        assert!(writer.finish().unwrap_err().contains("block"));
        std::fs::remove_dir_all(dir).unwrap();
    }
}
