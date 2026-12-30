//! Times Angular's crate, the Rust twin and the Blood port on the same stylesheets, in turns.
//!
//!     cargo run --release --features blood --bin bench -- <corpus> [threads] [rounds]
//!
//! `corpus` is a folder that `corpus.mjs` wrote. With more threads, each compiles the whole corpus. It checks first
//! that all three give the same output.

use ng_shadow_css as s;
use std::time::{Duration, Instant};

type Shim = fn(&str, &str, &str) -> String;
const SCOPE: (&str, &str) = ("_ngcontent-%COMP%", "_nghost-%COMP%");

/// The time for one pass over the corpus, from as many as fit in about 60 ms.
fn time(shim: Shim, corpus: &[String], threads: usize) -> f64 {
    let run = |passes: u32| {
        let start = Instant::now();
        std::thread::scope(|scope| {
            for _ in 0..threads {
                std::thread::Builder::new()
                    .stack_size(8 << 20)
                    .spawn_scoped(scope, move || {
                        for css in (0..passes).flat_map(|_| corpus) {
                            std::hint::black_box(shim(css, SCOPE.0, SCOPE.1));
                        }
                    })
                    .unwrap();
            }
        });
        start.elapsed()
    };
    let one = run(1).max(Duration::from_micros(1));
    let passes = (Duration::from_millis(60).as_secs_f64() / one.as_secs_f64()).ceil().max(1.0) as u32;
    run(passes).as_secs_f64() * 1e6 / f64::from(passes)
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let mut files: Vec<_> = std::fs::read_dir(&args[1]).unwrap().map(|f| f.unwrap().path()).collect();
    files.sort();
    let corpus: Vec<String> = files.iter().map(|f| std::fs::read_to_string(f).unwrap()).collect();
    let threads = args.get(2).map_or(1, |n| n.parse().unwrap());
    let rounds = args.get(3).map_or(31, |n| n.parse().unwrap());
    let bytes: usize = corpus.iter().map(String::len).sum();
    let engines: &[(&str, Shim)] = &[
        ("angular", s::shim_angular),
        ("twin", s::shim_twin),
        #[cfg(feature = "blood")]
        ("blood", s::shim_blood),
    ];
    for css in &corpus {
        for (name, shim) in engines {
            assert_eq!(shim(css, SCOPE.0, SCOPE.1), s::shim_angular(css, SCOPE.0, SCOPE.1), "{name}");
        }
    }
    let mut times = vec![Vec::new(); engines.len()];
    for round in 0..rounds {
        for i in 0..engines.len() {
            let i = (i + round) % engines.len();
            times[i].push(time(engines[i].1, &corpus, threads));
        }
    }
    let allocator = if cfg!(feature = "mimalloc") { "mimalloc" } else { "system" };
    println!("{} stylesheets, {bytes} bytes, {threads} threads, {rounds} rounds, Rust on {allocator}", corpus.len());
    for ((name, _), times) in engines.iter().zip(&mut times) {
        times.sort_by(f64::total_cmp);
        let median = times[times.len() / 2];
        println!(
            "  {name:8} median {median:9.1} us  fastest {:9.1} us  {:7.1} MB/s",
            times[0],
            (bytes * threads) as f64 / median
        );
    }
}
