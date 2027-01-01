//! What Windows says of a file that `std::fs::Metadata` leaves out: its number on the disk, and when
//! anything of it last changed. That one moves with every write, also one that sets the times back, as
//! npm does with the files of a package. The declarations are from Microsoft's fileapi.h and winbase.h.

use std::ffi::c_void;
use std::fs::OpenOptions;
use std::os::windows::fs::OpenOptionsExt;
use std::os::windows::io::AsRawHandle;
use std::path::Path;

const FILE_FLAG_BACKUP_SEMANTICS: u32 = 0x0200_0000;
const FILE_BASIC_INFO: i32 = 0;

#[repr(C)]
#[derive(Default)]
struct BasicInfo {
    created: i64,
    accessed: i64,
    written: i64,
    changed: i64,
    attributes: u32,
}

#[repr(C)]
#[derive(Default)]
struct HandleInfo {
    attributes: u32,
    created: [u32; 2],
    accessed: [u32; 2],
    written: [u32; 2],
    volume: u32,
    size_high: u32,
    size_low: u32,
    links: u32,
    index_high: u32,
    index_low: u32,
}

#[link(name = "kernel32")]
extern "system" {
    fn GetFileInformationByHandle(file: *mut c_void, info: *mut HandleInfo) -> i32;
    fn GetFileInformationByHandleEx(file: *mut c_void, class: i32, info: *mut c_void, size: u32) -> i32;
}

/// See `Stamp`.
pub fn stamp(path: &Path) -> Option<[u64; 4]> {
    // No access to what's in it, which is all its times take. The flag is for folders.
    let file = OpenOptions::new().access_mode(0).custom_flags(FILE_FLAG_BACKUP_SEMANTICS).open(path).ok()?;
    let handle = file.as_raw_handle().cast();
    let (mut of, mut basic) = (HandleInfo::default(), BasicInfo::default());
    // SAFETY: the handle is open, and both are as large and laid out as Windows expects.
    let is_told = unsafe {
        GetFileInformationByHandle(handle, &mut of) != 0
            && GetFileInformationByHandleEx(handle, FILE_BASIC_INFO, (&raw mut basic).cast(), size_of::<BasicInfo>() as u32) != 0
    };
    let whole = |high: u32, low: u32| u64::from(high) << 32 | u64::from(low);
    is_told.then(|| [whole(of.index_high, of.index_low), whole(of.size_high, of.size_low), since_1970(basic.written), since_1970(basic.changed)])
}

/// Windows counts tenths of a microsecond since 1601. In nanoseconds.
fn since_1970(time: i64) -> u64 {
    const FROM_1601: i64 = 116_444_736_000_000_000;
    time.saturating_sub(FROM_1601).max(0) as u64 * 100
}
