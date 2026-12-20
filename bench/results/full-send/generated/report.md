### Dev server: cold start to first contentful paint

Process start to the first paint of the rendered app, with every cache deleted first. Median.

| Tool | 1,000 | 5,000 |
|---|---:|---:|
| vite-plugin-ngp | 1.36 s | 4.24 s |
| vite-plugin-ngp, `typeCheck: false` | 1.37 s | 4.22 s |
| Angular CLI | 12.5 s | 62.3 s |
| Analog | 3.68 s | 14.4 s |
| @oxc-angular/vite | 1.01 s | 3.80 s |
| vite-plugin-ngp, full-send compiler | 1.35 s | 4.18 s |
| vite-plugin-ngp, full-send compiler, typeCheck off | 1.33 s | 4.19 s |

### Dev server: restart to first contentful paint

The same, keeping the caches the previous start wrote.

| Tool | 1,000 | 5,000 |
|---|---:|---:|
| vite-plugin-ngp | 831 ms | 1.87 s |
| vite-plugin-ngp, `typeCheck: false` | 848 ms | 1.89 s |
| Angular CLI | 12.5 s | 62.6 s |
| Analog | 3.28 s | 11.9 s |
| @oxc-angular/vite | 560 ms | 1.43 s |
| vite-plugin-ngp, full-send compiler | 802 ms | 1.83 s |
| vite-plugin-ngp, full-send compiler, typeCheck off | 813 ms | 1.87 s |

### Template edit to DOM

Writing an external template until the new element is in the page. "reload" means the page reloaded to show it; otherwise the component updated in place. Median, and the fastest edit in brackets.

| Tool | 1,000 | 5,000 |
|---|---:|---:|
| vite-plugin-ngp | 60 ms (59 ms) | 78 ms ±5% (72 ms) |
| vite-plugin-ngp, `typeCheck: false` | 61 ms (60 ms) | 70 ms (67 ms) |
| Angular CLI | 829 ms (816 ms) | 4.52 s (4.37 s) |
| Analog | 1.02 s (996 ms), reload | 6.19 s ±5% (5.36 s), reload |
| @oxc-angular/vite | 8 ms (7 ms) | 13 ms ±8% (11 ms) |
| vite-plugin-ngp, full-send compiler | 67 ms (65 ms) | 97 ms ±26% (72 ms) |
| vite-plugin-ngp, full-send compiler, typeCheck off | 61 ms (60 ms) | 75 ms (73 ms) |

### .ts edit to DOM

Changing a string in a page component's class (a signal's initial value in the generated apps, a testimonial in Ghostfolio) until the new text is in the page. Every tool reloads the page for this. Median, and the fastest edit in brackets.

| Tool | 1,000 | 5,000 |
|---|---:|---:|
| vite-plugin-ngp | 122 ms (114 ms), reload | 453 ms ±13% (297 ms), reload |
| vite-plugin-ngp, `typeCheck: false` | 117 ms (112 ms), reload | 213 ms (197 ms), reload |
| Angular CLI | 952 ms (929 ms), reload | 4.79 s (4.71 s), reload |
| Analog | 1.02 s (982 ms), reload | 6.08 s (5.30 s), reload |
| @oxc-angular/vite | 100 ms (96 ms), reload | 179 ms ±6% (167 ms), reload |
| vite-plugin-ngp, full-send compiler | 120 ms (116 ms), reload | 360 ms ±19% (226 ms), reload |
| vite-plugin-ngp, full-send compiler, typeCheck off | 114 ms (110 ms), reload | 206 ms ±6% (191 ms), reload |

### Production build

Process start to exit, caches deleted first.

| Tool | 1,000 | 5,000 |
|---|---:|---:|
| vite-plugin-ngp | 9.69 s | 52.7 s |
| vite-plugin-ngp, `typeCheck: false` | 8.23 s | 44.9 s |
| Angular CLI | 12.5 s | 64.7 s |
| Analog | 8.53 s | 40.5 s |
| @oxc-angular/vite | 1.17 s | 5.55 s |
| vite-plugin-ngp, full-send compiler | 7.02 s | 38.2 s |
| vite-plugin-ngp, full-send compiler, typeCheck off | 6.08 s | 34.3 s |

### Type error reported in the dev server

Planting a template type error until the dev server's terminal names it. Only the tools that type-check in dev.

| Tool | 1,000 | 5,000 |
|---|---:|---:|
| vite-plugin-ngp | 492 ms | 1.12 s |
| Angular CLI | 737 ms | 4.18 s |
| vite-plugin-ngp, full-send compiler | 487 ms | 1.14 s |

### Type error cleared in the dev server

Removing it until the dev server reports the app clean again.

| Tool | 1,000 | 5,000 |
|---|---:|---:|
| vite-plugin-ngp | 488 ms | 1.12 s |
| Angular CLI | 767 ms | 4.36 s |
| vite-plugin-ngp, full-send compiler | 483 ms | 1.14 s |

### Dev server memory, cold start

Resident memory of the dev server's whole process tree, sampled every 100 ms: the peak between process start and the rendered page, and in brackets what it held once the page had rendered and settled. Median. Includes esbuild, tsgo, Sass and worker processes; shared pages count once per process.

| Tool | 1,000 | 5,000 |
|---|---:|---:|
| vite-plugin-ngp | 900 MB (900 MB settled) | 1.52 GB (1.52 GB settled) |
| vite-plugin-ngp, `typeCheck: false` | 741 MB (741 MB settled) | 1.49 GB (1.49 GB settled) |
| Angular CLI | 1.83 GB (1.75 GB settled) | 5.45 GB (5.38 GB settled) |
| Analog | 954 MB (954 MB settled) | 2.11 GB (2.10 GB settled) |
| @oxc-angular/vite | 602 MB (601 MB settled) | 1.04 GB (1.03 GB settled) |
| vite-plugin-ngp, full-send compiler | 932 MB (821 MB settled) | 1.57 GB (1.57 GB settled) |
| vite-plugin-ngp, full-send compiler, typeCheck off | 760 MB (760 MB settled) | 1.48 GB (1.48 GB settled) |

### Dev server memory, restart

The same for a restart with the caches kept.

| Tool | 1,000 | 5,000 |
|---|---:|---:|
| vite-plugin-ngp | 609 MB (609 MB settled) | 945 MB (945 MB settled) |
| vite-plugin-ngp, `typeCheck: false` | 458 MB (458 MB settled) | 820 MB (820 MB settled) |
| Angular CLI | 1.67 GB (1.66 GB settled) | 5.39 GB (5.39 GB settled) |
| Analog | 639 MB (639 MB settled) | 1.40 GB (1.38 GB settled) |
| @oxc-angular/vite | 297 MB (297 MB settled) | 383 MB (383 MB settled) |
| vite-plugin-ngp, full-send compiler | 599 MB (522 MB settled) | 903 MB (903 MB settled) |
| vite-plugin-ngp, full-send compiler, typeCheck off | 463 MB (458 MB settled) | 823 MB (823 MB settled) |

### Dev server memory after edits

What the dev server held after the edit series (the warm-up and measured template and `.ts` edits, in one session), and in brackets its peak during that session.

| Tool | 1,000 | 5,000 |
|---|---:|---:|
| vite-plugin-ngp | 646 MB (767 MB peak) | 1.99 GB (2.21 GB peak) |
| vite-plugin-ngp, `typeCheck: false` | 419 MB (458 MB peak) | 790 MB (825 MB peak) |
| Angular CLI | 2.23 GB (2.23 GB peak) | 5.67 GB (6.36 GB peak) |
| Analog | 1.75 GB (1.84 GB peak) | 2.58 GB (3.22 GB peak) |
| @oxc-angular/vite | 300 MB (315 MB peak) | 361 MB (388 MB peak) |
| vite-plugin-ngp, full-send compiler | 521 MB (636 MB peak) | 1.46 GB (1.51 GB peak) |
| vite-plugin-ngp, full-send compiler, typeCheck off | 429 MB (468 MB peak) | 795 MB (828 MB peak) |

### Production build memory

Peak resident memory of the build's whole process tree, sampled every 100 ms. Median.

| Tool | 1,000 | 5,000 |
|---|---:|---:|
| vite-plugin-ngp | 1.60 GB | 5.01 GB |
| vite-plugin-ngp, `typeCheck: false` | 1.33 GB | 4.22 GB |
| Angular CLI | 1.30 GB | 4.25 GB |
| Analog | 1.26 GB | 3.51 GB |
| @oxc-angular/vite | 698 MB | 1.62 GB |
| vite-plugin-ngp, full-send compiler | 1.30 GB | 3.52 GB |
| vite-plugin-ngp, full-send compiler, typeCheck off | 1.17 GB | 3.10 GB |

### Production build memory, by process

The lowest, middle and highest peak of each series, and the programs the middle one was made of when it peaked. Resident sizes, so memory two processes share counts in both.

| App | Tool | Lowest | Middle | Highest | Made of |
|---|---|---:|---:|---:|---|
| 1,000 | vite-plugin-ngp | 1.57 GB | 1.60 GB | 1.63 GB | node 1.49 GB, tsrs 117 MB |
| 1,000 | vite-plugin-ngp, `typeCheck: false` | 1.23 GB | 1.33 GB | 1.37 GB | node 1.33 GB |
| 1,000 | Angular CLI | 1.26 GB | 1.30 GB | 1.34 GB | ng 1.05 GB, esbuild 253 MB |
| 1,000 | Analog | 1.22 GB | 1.26 GB | 1.27 GB | node 1.26 GB |
| 1,000 | @oxc-angular/vite | 691 MB | 698 MB | 713 MB | node 698 MB |
| 1,000 | vite-plugin-ngp, full-send compiler | 1.28 GB | 1.30 GB | 1.31 GB | node 1.20 GB, tsrs 96 MB |
| 1,000 | vite-plugin-ngp, full-send compiler, typeCheck off | 1.15 GB | 1.17 GB | 1.18 GB | node 1.17 GB |
| 5,000 | vite-plugin-ngp | 4.68 GB | 5.01 GB | 5.15 GB | node 4.60 GB, tsrs 414 MB |
| 5,000 | vite-plugin-ngp, `typeCheck: false` | 4.12 GB | 4.22 GB | 4.26 GB | node 4.22 GB |
| 5,000 | Angular CLI | 4.11 GB | 4.25 GB | 4.59 GB | ng 3.19 GB, esbuild 1.06 GB |
| 5,000 | Analog | 3.49 GB | 3.51 GB | 3.54 GB | node 3.51 GB |
| 5,000 | @oxc-angular/vite | 1.59 GB | 1.62 GB | 1.65 GB | node 1.62 GB |
| 5,000 | vite-plugin-ngp, full-send compiler | 3.39 GB | 3.52 GB | 3.54 GB | node 3.12 GB, tsrs 409 MB |
| 5,000 | vite-plugin-ngp, full-send compiler, typeCheck off | 3.09 GB | 3.10 GB | 3.14 GB | node 3.10 GB |

### Bundle size

All JavaScript in the build, and the initial part: what index.html loads plus everything it imports statically, before any lazy route. Gzip at level 9, per file.

| App | Tool | JS | JS gzip | Initial JS | Initial gzip | CSS |
|---|---|---:|---:|---:|---:|---:|
| 1,000 | vite-plugin-ngp | 2,023 kB | 527 kB | 252 kB | 77 kB | 0.0 kB |
| 1,000 | vite-plugin-ngp, `typeCheck: false` | 2,023 kB | 527 kB | 252 kB | 77 kB | 0.0 kB |
| 1,000 | Angular CLI | 1,999 kB | 525 kB | 256 kB | 79 kB | 0.0 kB |
| 1,000 | Analog | 2,011 kB | 523 kB | 252 kB | 77 kB | 0.0 kB |
| 1,000 | @oxc-angular/vite | 1,968 kB | 383 kB | 363 kB | 111 kB | 0.0 kB |
| 1,000 | vite-plugin-ngp, full-send compiler | 2,023 kB | 527 kB | 252 kB | 77 kB | 0.0 kB |
| 1,000 | vite-plugin-ngp, full-send compiler, typeCheck off | 2,023 kB | 527 kB | 252 kB | 77 kB | 0.0 kB |
| 5,000 | vite-plugin-ngp | 9,302 kB | 2,342 kB | 319 kB | 98 kB | 0.0 kB |
| 5,000 | vite-plugin-ngp, `typeCheck: false` | 9,302 kB | 2,342 kB | 319 kB | 98 kB | 0.0 kB |
| 5,000 | Angular CLI | 9,085 kB | 2,276 kB | 274 kB | 82 kB | 0.0 kB |
| 5,000 | Analog | 9,242 kB | 2,324 kB | 319 kB | 98 kB | 0.0 kB |
| 5,000 | @oxc-angular/vite | 8,577 kB | 1,508 kB | 428 kB | 130 kB | 0.0 kB |
| 5,000 | vite-plugin-ngp, full-send compiler | 9,302 kB | 2,342 kB | 319 kB | 98 kB | 0.0 kB |
| 5,000 | vite-plugin-ngp, full-send compiler, typeCheck off | 9,302 kB | 2,342 kB | 319 kB | 98 kB | 0.0 kB |

### Environment

- `ci-standalone-1000-s1.json`: 2026-12-20 08:57 UTC, plugin at `9f47017`, repo at `9f47017`, GitHub Actions [run](https://github.com/push-based/vite-plugin-ngp/actions/runs/50604308899) on ubuntu26 20261214.36.1, AMD EPYC 9V74 80-Core Processor, 4 cores, 16 GB, Linux 7.0.0-1024-azure x64, . Node v26.12.0, Chrome Chrome/159.0.8154.58. 1 warm-up and 5 measured runs per start or build, 2 warm-up and 10 measured edits. 1-minute load average during samples: 0.8–2.8.
  Versions: @angular/core 22.4.0-next.1, @angular/compiler-cli 22.4.0-next.1, @angular/build 22.4.0-next.1, @angular/cli 22.4.0-next.1, @analogjs/vite-plugin-angular 2.8.2-beta.1, @oxc-angular/vite 0.0.41, vite 8.3.4, rolldown 1.4.0, typescript 6.0.3, puppeteer-core 25.14.0. Patches: @analogjs__vite-plugin-angular@2.8.2-beta.1.patch, real/bitwarden.patch, real/dspace.patch, real/ever-gauzy.patch, real/ghostfolio.patch, real/kavita.patch, real/openproject.patch, real/paperless-ngx.patch, real/squidex.patch, real/super-productivity.patch.
- `ci-standalone-5000-s1.json`: 2026-12-20 08:58 UTC, plugin at `9f47017`, repo at `9f47017`, GitHub Actions [run](https://github.com/push-based/vite-plugin-ngp/actions/runs/50604308899) on ubuntu26 20261214.36.1, AMD EPYC 7763 64-Core Processor, 4 cores, 16 GB, Linux 7.0.0-1024-azure x64, . Node v26.12.0, Chrome Chrome/159.0.8154.58. 1 warm-up and 5 measured runs per start or build, 2 warm-up and 10 measured edits. 1-minute load average during samples: 1.3–4.2.
  Versions: @angular/core 22.4.0-next.1, @angular/compiler-cli 22.4.0-next.1, @angular/build 22.4.0-next.1, @angular/cli 22.4.0-next.1, @analogjs/vite-plugin-angular 2.8.2-beta.1, @oxc-angular/vite 0.0.41, vite 8.3.4, rolldown 1.4.0, typescript 6.0.3, puppeteer-core 25.14.0. Patches: @analogjs__vite-plugin-angular@2.8.2-beta.1.patch, real/bitwarden.patch, real/dspace.patch, real/ever-gauzy.patch, real/ghostfolio.patch, real/kavita.patch, real/openproject.patch, real/paperless-ngx.patch, real/squidex.patch, real/super-productivity.patch.
