//! A hash of everything the analyzer knows about a file, for the output cache's key. The plugin
//! gets a small part of the analysis (metadata.rs), and a cache entry depends on the whole of it.
//!
//! It leaves out what `stableJson` in output-cache.ts leaves out: the ids the analyzer hands out in
//! the order it meets files and symbols, and every span, which follows from the module's own code.

use std::cell::Cell;
use std::hash::Hasher;
use std::io::{self, Write};

use serde::Serialize;
use serde_json::ser::{Formatter, Serializer};
use siphasher::sip128::{Hasher128, SipHasher13};

/// The JSON of `value` goes into the hash as it's written, so it's never whole in memory.
pub fn fingerprint(value: &impl Serialize) -> serde_json::Result<String> {
    let skipping = Cell::new(false);
    let mut hash = Hash { hasher: SipHasher13::new(), buffer: Vec::with_capacity(BUFFER), skipping: &skipping };
    let formatter = Skip { skipping: &skipping, in_key: false, key: String::new(), depth: 0, skipped_at: 0 };
    value.serialize(&mut Serializer::with_formatter(&mut hash, formatter))?;
    hash.empty();
    let hash = hash.hasher.finish128();
    Ok(format!("{:016x}{:016x}", hash.h1, hash.h2))
}

/// JSON arrives a few bytes at a time, and hashes faster in blocks.
const BUFFER: usize = 8 * 1024;

struct Hash<'a> {
    hasher: SipHasher13,
    buffer: Vec<u8>,
    skipping: &'a Cell<bool>,
}

impl Hash<'_> {
    fn empty(&mut self) {
        self.hasher.write(&self.buffer);
        self.buffer.clear();
    }
}

impl Write for Hash<'_> {
    fn write(&mut self, bytes: &[u8]) -> io::Result<usize> {
        if !self.skipping.get() {
            if self.buffer.len() + bytes.len() > BUFFER {
                self.empty();
            }
            self.buffer.extend_from_slice(bytes);
        }
        Ok(bytes.len())
    }

    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

/// Compact JSON that tells the writer to skip the value of each key left out.
struct Skip<'a> {
    skipping: &'a Cell<bool>,
    in_key: bool,
    key: String,
    /// How many objects the writer is in, and in how many the skipped value started.
    depth: usize,
    skipped_at: usize,
}

fn left_out(key: &str) -> bool {
    key == "fileId" || key == "symbolId" || key.to_ascii_lowercase().contains("span")
}

impl Formatter for Skip<'_> {
    fn begin_object<W: ?Sized + Write>(&mut self, writer: &mut W) -> io::Result<()> {
        self.depth += 1;
        writer.write_all(b"{")
    }

    fn end_object<W: ?Sized + Write>(&mut self, writer: &mut W) -> io::Result<()> {
        self.depth -= 1;
        writer.write_all(b"}")
    }

    fn begin_object_key<W: ?Sized + Write>(&mut self, writer: &mut W, first: bool) -> io::Result<()> {
        self.in_key = true;
        self.key.clear();
        if first { Ok(()) } else { writer.write_all(b",") }
    }

    fn write_string_fragment<W: ?Sized + Write>(&mut self, writer: &mut W, fragment: &str) -> io::Result<()> {
        if self.in_key {
            self.key.push_str(fragment);
        }
        writer.write_all(fragment.as_bytes())
    }

    fn end_object_key<W: ?Sized + Write>(&mut self, _: &mut W) -> io::Result<()> {
        self.in_key = false;
        Ok(())
    }

    fn begin_object_value<W: ?Sized + Write>(&mut self, writer: &mut W) -> io::Result<()> {
        writer.write_all(b":")?;
        if !self.skipping.get() && left_out(&self.key) {
            self.skipping.set(true);
            self.skipped_at = self.depth;
        }
        Ok(())
    }

    fn end_object_value<W: ?Sized + Write>(&mut self, _: &mut W) -> io::Result<()> {
        if self.skipping.get() && self.depth == self.skipped_at {
            self.skipping.set(false);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use serde_json::json;

    use super::fingerprint;

    #[test]
    fn leaves_out_ids_and_spans_only() {
        let of = |value: serde_json::Value| fingerprint(&value).unwrap();
        let file = |id: u32, start: u32, name: &str, after: &str| {
            json!({"a": {"fileId": id, "name": name}, "b": [{"templateSpan": {"start": start, "in": {"x": id}}, "z": after}], "symbolId": id})
        };
        let reference = of(file(1, 2, "One", "end"));
        assert_eq!(reference, of(file(7, 9, "One", "end")));
        assert_ne!(reference, of(file(1, 2, "Two", "end")));
        // What follows a skipped object still counts.
        assert_ne!(reference, of(file(1, 2, "One", "END")));
        // Other ids count.
        assert_ne!(of(json!({"id": 1})), of(json!({"id": 2})));
    }

    #[test]
    fn hashes_values_longer_than_the_buffer() {
        let long = |last: char| fingerprint(&json!({"template": format!("{}{last}", "x".repeat(100_000))})).unwrap();
        assert_eq!(long('a'), long('a'));
        assert_ne!(long('a'), long('b'));
    }
}
