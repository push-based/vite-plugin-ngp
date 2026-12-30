# Full-send in Blood: the pilot

Can a rewrite in [Blood](https://github.com/anomalyco/blood) make Angular's pure-Rust compiler ("full-send") faster?
This is the first crate, `ng-shadow-css`, which scopes component styles. It lives on `bench/blood` only.

## Result

The port gives the same output as Angular's crate and is 14 to 65 times as fast. **That is the algorithm, not the
language:** the same algorithm in Rust is as fast.

One thread, median time for all stylesheets, 30 Dec 2026, Apple M4 Max, Blood 0.0.28:

| | Material: 57 sheets, 368 kB | Generated app: 196 sheets, 15 kB |
|---|---:|---:|
| Angular's crate | 47.2 ms | 10.83 ms |
| Angular's crate, mimalloc | 44.7 ms | 8.99 ms |
| Rust twin | 3.81 ms | 0.189 ms |
| Rust twin, mimalloc | 3.33 ms | **0.145 ms** |
| Blood | **3.13–3.19 ms** | 0.165–0.167 ms |

- Angular's crate runs about 35 backtracking regexes. The port and the twin scan the bytes by hand.
- Against the twin on mimalloc, Blood is 4% faster on large stylesheets and 15% slower on small ones. With 4 threads:
  4% faster and 21% slower.
- Blood does beat Rust on the system allocator, by 13–18% with one thread and by up to half with four. mimalloc gives
  Rust most of that.
- Blood took 14–15% less time than the first twin, which built a new substring searcher on every call; keeping them closed the
  gap. Compare tuned code with tuned code.
- Blood's time includes a copy of the output through the C interface, which matters most for small stylesheets.
- Other programs kept the machine at a load of about 9 of 14 cores. The engines ran in turns, so all had the same load.

Scoping these styles is about 1% of what full-send spends on the generated app, so this crate alone won't show there.

## The same output

- Angular's own tests, unchanged: 142 pass and 2 are ignored, as they are upstream. Ten of them need a callback or a
  function that the C interface doesn't have, so they run on the twin there, and are repeated in Blood in
  `shadow-css/src/rules_tests.blood`.
- `conformance/src/bin/fuzz.rs` compares the port, the twin and Angular's crate on random stylesheets: 2.4 million on the
  final code, no differences. It leaves out what its header lists.

## Run it

You need Blood 0.0.28, and Angular's source from `pnpm toolchain`.

```sh
cd blood/shadow-css
. ./env.sh
blood test . --release
cd conformance
cargo test --release --features blood      # or twin
cargo run --release --features blood --bin fuzz -- 20 1
cargo run --release --features blood,mimalloc --bin bench -- <corpus> 1
```

`corpus.mjs` writes the corpus from an unpacked `@angular/material` package and an app of `bench/`.

`bench/compare.mjs` compares whole full-send engines. With mimalloc instead of the system allocator, full-send compiles
the generated app (1,085 modules) in 871 ms instead of 1,084 on one thread, and in 248 ms instead of 345 on four.
