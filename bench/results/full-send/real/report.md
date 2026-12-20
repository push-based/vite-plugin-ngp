### Dev server: cold start to first contentful paint

Process start to the first paint of the rendered app, with every cache deleted first. Median.

| Tool | Super Productivity | Ghostfolio | Kavita | Paperless-ngx | Squidex | OpenProject | DSpace | Ever Gauzy | Bitwarden web vault |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| vite-plugin-ngp | 21.0 s | 5.26 s | 9.06 s | 9.01 s | 4.07 s | 27.8 s | failed ¹ | 31.1 s | 7.79 s |
| the app's own tool | 26.5 s | 17.4 s | 28.3 s | 16.3 s | 14.1 s | 31.6 s | 129.9 s | n/a | 59.5 s |
| vite-plugin-ngp, full-send compiler | 19.2 s | 4.97 s | 8.16 s | 7.81 s | 3.71 s | 27.6 s | 14.1 s | 25.9 s | 7.97 s |

### Dev server: restart to first contentful paint

The same, keeping the caches the previous start wrote.

| Tool | Super Productivity | Ghostfolio | Kavita | Paperless-ngx | Squidex | OpenProject | DSpace | Ever Gauzy | Bitwarden web vault |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| vite-plugin-ngp | 15.0 s | 3.16 s | 5.45 s | 6.61 s | 3.03 s | 24.9 s | 7.36 s | 27.4 s | 6.57 s |
| the app's own tool | 26.2 s | 12.8 s | 26.0 s | 13.5 s | 14.5 s | 30.7 s | 109.8 s | n/a | 37.7 s |
| vite-plugin-ngp, full-send compiler | 13.2 s | 2.74 s | 4.38 s | 5.03 s | 2.28 s | 24.2 s | 6.76 s | 21.4 s | 6.33 s |

### Template edit to DOM

Writing an external template until the new element is in the page. "reload" means the page reloaded to show it; otherwise the component updated in place. Median, and the fastest edit in brackets.

| Tool | Super Productivity | Ghostfolio | Kavita | Paperless-ngx | Squidex | OpenProject | DSpace | Ever Gauzy | Bitwarden web vault |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| vite-plugin-ngp | 114 ms ±5% (106 ms) | 110 ms (107 ms) | 68 ms (66 ms) | 75 ms (71 ms) | 76 ms (71 ms) | 115 ms ±8% (104 ms) | failed ¹ | 2.85 s ±14% (2.39 s), reload | 3.16 s (2.78 s), reload |
| the app's own tool | 3.24 s (2.99 s), reload | 1.10 s (1.05 s) | 3.12 s (3.03 s), reload | 2.89 s (2.77 s) | 1.00 s (947 ms) | 3.66 s (3.57 s) | 8.02 s (7.80 s), reload | n/a | 6.77 s (5.97 s), reload |
| vite-plugin-ngp, full-send compiler | 152 ms (148 ms) | 117 ms (114 ms) | 74 ms (72 ms) | 78 ms (76 ms) | 80 ms (78 ms) | 124 ms (96 ms) | 109 ms (107 ms) | 3.16 s (2.93 s), reload | 3.23 s (3.12 s), reload |

### .ts edit to DOM

Changing a string in a page component's class (a signal's initial value in the generated apps, a testimonial in Ghostfolio) until the new text is in the page. Every tool reloads the page for this. Median, and the fastest edit in brackets.

| Tool | Super Productivity | Ghostfolio | Kavita | Paperless-ngx | Squidex | OpenProject | DSpace | Ever Gauzy | Bitwarden web vault |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| vite-plugin-ngp | n/a | 390 ms ±25% (293 ms), reload | n/a | 752 ms ±7% (686 ms), reload | n/a | 2.90 s (2.56 s), reload | failed ¹ | n/a | n/a |
| the app's own tool | n/a | 1.41 s (1.26 s), reload | n/a | 3.58 s (3.46 s), reload | n/a | 5.31 s (5.10 s), reload | 15.4 s (14.7 s), reload | n/a | n/a |
| vite-plugin-ngp, full-send compiler | n/a | 302 ms ±5% (284 ms), reload | n/a | 771 ms ±7% (673 ms), reload | n/a | 2.61 s ±9% (2.29 s), reload | 1.77 s ±7% (1.57 s), reload | n/a | n/a |

### Production build

Process start to exit, caches deleted first.

| Tool | Super Productivity | Ghostfolio | Kavita | Paperless-ngx | Squidex | OpenProject | DSpace | Ever Gauzy | Bitwarden web vault |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| vite-plugin-ngp | 22.2 s | 12.7 s | 14.8 s | 25.7 s | 7.31 s | 43.5 s | 32.6 s | 65.8 s | 26.0 s |
| the app's own tool | 48.5 s | 21.1 s | 32.0 s | 31.9 s | 16.0 s | 52.6 s | 143.0 s | 204.6 s | 187.7 s |
| vite-plugin-ngp, full-send compiler | 19.8 s | 11.4 s | 11.7 s | 23.4 s | 6.07 s | 32.4 s | 30.0 s | 53.8 s | 22.9 s |

### Specs, cold

The app's spec files that pass under both runners, under its own runner and under Vitest with vite-plugin-ngp: process start to exit, every cache deleted first. Median, and in brackets the tests that passed.

| Tool | Super Productivity | Ghostfolio | Kavita | Paperless-ngx | Squidex | OpenProject | DSpace | Ever Gauzy | Bitwarden web vault |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| vite-plugin-ngp | 311.7 s (16669 tests) | 7.34 s (183 tests) | n/a | 164.0 s (1944 tests) | 8.92 s (1803 tests) | 133.5 s (5754 tests) | 174.0 s (5566 tests) | n/a | 638.1 s (15953 tests) |
| the app's own tool | 197.7 s (16669 tests) | 11.0 s (183 tests) | n/a | 105.1 s (1944 tests) | 16.4 s (1810 tests) | 233.0 s (5754 tests) | 115.6 s (4623 tests) | n/a | 735.6 s (15953 tests) |
| vite-plugin-ngp, full-send compiler | 307.9 s (16669 tests) | 7.30 s (183 tests) | n/a | 162.9 s (1944 tests) | 8.41 s (1824 tests) | 133.3 s (5754 tests) | 169.0 s (5566 tests) | n/a | 629.4 s (15953 tests) |

### Specs, warm

The same, keeping the caches the previous run wrote.

| Tool | Super Productivity | Ghostfolio | Kavita | Paperless-ngx | Squidex | OpenProject | DSpace | Ever Gauzy | Bitwarden web vault |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| vite-plugin-ngp | 302.8 s (16669 tests) | 7.30 s (183 tests) | n/a | failed ¹ | 7.61 s (1899 tests) | 128.4 s (5754 tests) | 162.0 s (5566 tests) | n/a |  |
| the app's own tool | 184.2 s (16669 tests) | 5.68 s (183 tests) | n/a | 95.9 s (1944 tests) | 15.5 s (1789 tests) | 235.4 s (5754 tests) | 49.7 s (4623 tests) | n/a |  |
| vite-plugin-ngp, full-send compiler | 301.8 s (16669 tests) | 7.25 s (183 tests) | n/a | 160.8 s (1944 tests) | 7.65 s (1916 tests) | 127.9 s (5754 tests) | 163.1 s (5566 tests) | n/a |  |

### Type error reported in the dev server

Planting a template type error until the dev server's terminal names it. Only the tools that type-check in dev.

| Tool | Super Productivity | Ghostfolio | Kavita | Paperless-ngx | Squidex | OpenProject | DSpace | Ever Gauzy | Bitwarden web vault |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| vite-plugin-ngp | 1.01 s | 466 ms | 794 ms | 573 ms | 538 ms | 1.02 s | 651 ms | 2.27 s ±5% | 2.55 s |
| the app's own tool | failed ¹ | 837 ms | 2.61 s | 1.81 s | 873 ms | 3.61 s | failed ¹ | n/a | failed ¹ |
| vite-plugin-ngp, full-send compiler | 1.02 s | 460 ms | 800 ms | 570 ms | 538 ms | 1.01 s | 644 ms | 3.09 s | 2.59 s |

### Type error cleared in the dev server

Removing it until the dev server reports the app clean again.

| Tool | Super Productivity | Ghostfolio | Kavita | Paperless-ngx | Squidex | OpenProject | DSpace | Ever Gauzy | Bitwarden web vault |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| vite-plugin-ngp | 1.02 s | 463 ms | 789 ms | 570 ms | 534 ms | 1.04 s | 647 ms | 2.29 s | 2.56 s |
| the app's own tool | failed ¹ | 935 ms | 2.71 s | 1.90 s | 958 ms | 3.63 s | failed ¹ | n/a | failed ¹ |
| vite-plugin-ngp, full-send compiler | 1.02 s | 455 ms | 787 ms | 568 ms | 536 ms | 1.00 s | 644 ms | 2.99 s | 2.54 s |

### Dev server memory, cold start

Resident memory of the dev server's whole process tree, sampled every 100 ms: the peak between process start and the rendered page, and in brackets what it held once the page had rendered and settled. Median. Includes esbuild, tsgo, Sass and worker processes; shared pages count once per process.

| Tool | Super Productivity | Ghostfolio | Kavita | Paperless-ngx | Squidex | OpenProject | DSpace | Ever Gauzy | Bitwarden web vault |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| vite-plugin-ngp | 2.43 GB (2.34 GB settled) | 1.84 GB (1.72 GB settled) | 1.66 GB (1.43 GB settled) | 1.64 GB (1.53 GB settled) | 1.90 GB (1.68 GB settled) | 4.62 GB (4.62 GB settled) | failed ¹ | 3.54 GB (3.54 GB settled) | 2.73 GB (2.73 GB settled) |
| the app's own tool | 3.50 GB (3.20 GB settled) | 2.85 GB (2.54 GB settled) | 2.94 GB (2.66 GB settled) | 2.24 GB (2.11 GB settled) | 2.90 GB (2.54 GB settled) | 4.51 GB (3.74 GB settled) | 3.87 GB (3.87 GB settled) | n/a | 6.03 GB (4.84 GB settled) |
| vite-plugin-ngp, full-send compiler | 2.49 GB (2.13 GB settled) | 1.83 GB (1.53 GB settled) | 1.55 GB (1.55 GB settled) | 1.46 GB (1.35 GB settled) | 1.83 GB (1.61 GB settled) | 2.89 GB (2.89 GB settled) | 2.05 GB ±6% (1.85 GB settled) | 3.11 GB (2.77 GB settled) | 2.74 GB (2.74 GB settled) |

### Dev server memory, restart

The same for a restart with the caches kept.

| Tool | Super Productivity | Ghostfolio | Kavita | Paperless-ngx | Squidex | OpenProject | DSpace | Ever Gauzy | Bitwarden web vault |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| vite-plugin-ngp | 1.76 GB (1.73 GB settled) | 913 MB (833 MB settled) | 950 MB (950 MB settled) | 961 MB (914 MB settled) | 964 MB (840 MB settled) | 4.20 GB (4.14 GB settled) | 1.10 GB (995 MB settled) | 3.30 GB (3.27 GB settled) | 2.14 GB (2.14 GB settled) |
| the app's own tool | 2.93 GB (2.89 GB settled) | 2.19 GB (2.15 GB settled) | 2.46 GB (2.46 GB settled) | 1.61 GB (1.61 GB settled) | 2.48 GB (2.48 GB settled) | 3.81 GB (3.74 GB settled) | 3.76 GB (3.72 GB settled) | n/a | 4.40 GB (3.89 GB settled) |
| vite-plugin-ngp, full-send compiler | 1.67 GB (1.67 GB settled) | 872 MB (817 MB settled) | 880 MB (880 MB settled) | 851 MB (802 MB settled) | 946 MB (809 MB settled) | 2.49 GB (2.49 GB settled) | 1.01 GB (887 MB settled) | 2.25 GB (2.25 GB settled) | 1.94 GB (1.94 GB settled) |

### Dev server memory after edits

What the dev server held after the edit series (the warm-up and measured template and `.ts` edits, in one session), and in brackets its peak during that session.

| Tool | Super Productivity | Ghostfolio | Kavita | Paperless-ngx | Squidex | OpenProject | DSpace | Ever Gauzy | Bitwarden web vault |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| vite-plugin-ngp | 1.73 GB (1.91 GB peak) | 961 MB (1.06 GB peak) | 1.16 GB (1.39 GB peak) | 900 MB (1.03 GB peak) | 843 MB (1.02 GB peak) | 5.10 GB (5.44 GB peak) | failed ¹ | 3.20 GB (3.59 GB peak) | 3.10 GB (3.66 GB peak) |
| the app's own tool | 3.11 GB (3.18 GB peak) | 3.15 GB (3.29 GB peak) | 2.72 GB (2.90 GB peak) | 1.60 GB (2.30 GB peak) | 3.32 GB (3.32 GB peak) | 5.38 GB (5.45 GB peak) | 3.80 GB (4.94 GB peak) | n/a | 5.23 GB (5.66 GB peak) |
| vite-plugin-ngp, full-send compiler | 1.76 GB (1.96 GB peak) | 731 MB (971 MB peak) | 911 MB (1.11 GB peak) | 607 MB (869 MB peak) | 860 MB (1.02 GB peak) | 2.30 GB (2.63 GB peak) | 1.19 GB (1.51 GB peak) | 1.85 GB (2.41 GB peak) | 1.64 GB (2.23 GB peak) |

### Specs memory, cold

Peak resident memory of the test run's whole process tree, browsers included where the runner starts one. Median.

| Tool | Super Productivity | Ghostfolio | Kavita | Paperless-ngx | Squidex | OpenProject | DSpace | Ever Gauzy | Bitwarden web vault |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| vite-plugin-ngp | 7.13 GB | 1.70 GB | n/a | 2.49 GB | 2.44 GB | 5.44 GB | 5.73 GB | n/a | 3.57 GB |
| the app's own tool | 6.77 GB | 1.64 GB | n/a | 2.53 GB | 3.01 GB | 5.79 GB | 5.31 GB | n/a | 13.3 GB |
| vite-plugin-ngp, full-send compiler | 6.98 GB | 1.70 GB | n/a | 2.30 GB | 2.43 GB | 5.24 GB | 5.31 GB | n/a | 3.33 GB |

### Production build memory

Peak resident memory of the build's whole process tree, sampled every 100 ms. Median.

| Tool | Super Productivity | Ghostfolio | Kavita | Paperless-ngx | Squidex | OpenProject | DSpace | Ever Gauzy | Bitwarden web vault |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| vite-plugin-ngp | 3.27 GB | 2.45 GB | 2.39 GB | 2.50 GB | 2.16 GB | 6.62 GB | 2.98 GB ±7% | 8.32 GB | 6.86 GB |
| the app's own tool | 3.65 GB | 3.18 GB | 2.91 GB | 3.01 GB | 2.41 GB | 5.16 GB | 4.70 GB | 7.97 GB ±6% | 10.2 GB |
| vite-plugin-ngp, full-send compiler | 3.11 GB | 1.89 GB | 2.06 GB | 1.95 GB | 2.01 GB | 4.64 GB | 2.44 GB | 5.90 GB | 5.67 GB |

### Production build memory, by process

The lowest, middle and highest peak of each series, and the programs the middle one was made of when it peaked. Resident sizes, so memory two processes share counts in both.

| App | Tool | Lowest | Middle | Highest | Made of |
|---|---|---:|---:|---:|---|
| Super Productivity | vite-plugin-ngp | 3.21 GB | 3.27 GB | 3.30 GB | node 2.85 GB, tsrs 306 MB, esbuild ×2 126 MB |
| Super Productivity | the app's own tool | 3.57 GB | 3.65 GB | 3.71 GB | ng 2.61 GB, esbuild ×2 993 MB, dart 78 MB |
| Super Productivity | vite-plugin-ngp, full-send compiler | 3.09 GB | 3.11 GB | 3.14 GB | node 2.68 GB, tsrs 313 MB, esbuild ×2 132 MB |
| Ghostfolio | vite-plugin-ngp | 2.40 GB | 2.45 GB | 2.46 GB | node 2.37 GB, esbuild 81 MB |
| Ghostfolio | the app's own tool | 3.14 GB | 3.18 GB | 3.24 GB | node ×2 2.67 GB, esbuild 432 MB, dart 86 MB |
| Ghostfolio | vite-plugin-ngp, full-send compiler | 1.85 GB | 1.89 GB | 1.92 GB | node 1.82 GB, esbuild 63 MB |
| Kavita | vite-plugin-ngp | 2.36 GB | 2.39 GB | 2.42 GB | node 2.13 GB, tsrs 216 MB, esbuild ×2 51 MB |
| Kavita | the app's own tool | 2.85 GB | 2.91 GB | 2.95 GB | ng 2.07 GB, esbuild 807 MB, dart 55 MB |
| Kavita | vite-plugin-ngp, full-send compiler | 2.03 GB | 2.06 GB | 2.11 GB | node 1.80 GB, tsrs 220 MB, esbuild ×2 49 MB |
| Paperless-ngx | vite-plugin-ngp | 2.42 GB | 2.50 GB | 2.58 GB | node 2.34 GB, esbuild 166 MB |
| Paperless-ngx | the app's own tool | 2.94 GB | 3.01 GB | 3.23 GB | ng 2.73 GB, esbuild 235 MB, dart 50 MB |
| Paperless-ngx | vite-plugin-ngp, full-send compiler | 1.87 GB | 1.95 GB | 2.00 GB | node 1.78 GB, esbuild 171 MB |
| Squidex | vite-plugin-ngp | 2.13 GB | 2.16 GB | 2.26 GB | node 1.78 GB, tsrs 215 MB, esbuild 171 MB |
| Squidex | the app's own tool | 2.39 GB | 2.41 GB | 2.47 GB | ng 1.96 GB, esbuild 407 MB, dart 59 MB |
| Squidex | vite-plugin-ngp, full-send compiler | 1.97 GB | 2.01 GB | 2.02 GB | node 1.63 GB, tsrs 214 MB, esbuild 172 MB |
| OpenProject | vite-plugin-ngp | 6.53 GB | 6.62 GB | 6.66 GB | node 6.12 GB, esbuild ×2 517 MB |
| OpenProject | the app's own tool | 5.11 GB | 5.16 GB | 5.22 GB | ng 3.25 GB, esbuild 1.84 GB, dart 72 MB |
| OpenProject | vite-plugin-ngp, full-send compiler | 4.50 GB | 4.64 GB | 4.68 GB | node 4.20 GB, esbuild ×2 450 MB |
| DSpace | vite-plugin-ngp | 2.77 GB | 2.98 GB | 3.33 GB | node 2.88 GB, esbuild 111 MB |
| DSpace | the app's own tool | 4.64 GB | 4.70 GB | 4.78 GB | ng 4.35 GB, esbuild ×3 204 MB, dart 108 MB, node 51 MB, [esbuild] 0 MB |
| DSpace | vite-plugin-ngp, full-send compiler | 2.40 GB | 2.44 GB | 2.47 GB | node 2.07 GB, tsrs 269 MB, esbuild 107 MB |
| Ever Gauzy | vite-plugin-ngp | 8.16 GB | 8.32 GB | 8.44 GB | node 7.21 GB, tsrs 744 MB, esbuild ×2 397 MB |
| Ever Gauzy | the app's own tool | 7.44 GB | 7.97 GB | 9.20 GB | node ×3 7.52 GB, esbuild ×4 369 MB, dart 83 MB |
| Ever Gauzy | vite-plugin-ngp, full-send compiler | 5.83 GB | 5.90 GB | 6.16 GB | node 4.81 GB, tsrs 747 MB, esbuild ×2 370 MB |
| Bitwarden web vault | vite-plugin-ngp | 6.67 GB | 6.86 GB | 6.91 GB | node 5.36 GB, tsc 1.19 GB, esbuild 324 MB |
| Bitwarden web vault | the app's own tool | 9.73 GB | 10.2 GB | 11.2 GB | webpack 10.2 GB |
| Bitwarden web vault | vite-plugin-ngp, full-send compiler | 5.58 GB | 5.67 GB | 6.03 GB | node 4.05 GB, tsc 1.35 GB, esbuild 271 MB |

### Bundle size

All JavaScript in the build, and the initial part: what index.html loads plus everything it imports statically, before any lazy route. Gzip at level 9, per file.

| App | Tool | JS | JS gzip | Initial JS | Initial gzip | CSS |
|---|---|---:|---:|---:|---:|---:|
| Super Productivity | vite-plugin-ngp | 8,523 kB | 2,336 kB | 4,591 kB | 1,262 kB | 530 kB |
| Super Productivity | the app's own tool | 9,244 kB | 2,475 kB | 5,087 kB | 1,320 kB | 503 kB |
| Super Productivity | vite-plugin-ngp, full-send compiler | 8,523 kB | 2,336 kB | 4,591 kB | 1,262 kB | 530 kB |
| Ghostfolio | vite-plugin-ngp | 4,714 kB | 1,268 kB | 3,171 kB | 806 kB | 119 kB |
| Ghostfolio | the app's own tool | 4,196 kB | 1,195 kB | 2,421 kB | 662 kB | 124 kB |
| Ghostfolio | vite-plugin-ngp, full-send compiler | 4,714 kB | 1,268 kB | 3,171 kB | 806 kB | 119 kB |
| Kavita | vite-plugin-ngp | 19,454 kB | 4,532 kB | 1,877 kB | 522 kB | 492 kB |
| Kavita | the app's own tool | 19,450 kB | 4,512 kB | 1,907 kB | 503 kB | 484 kB |
| Kavita | vite-plugin-ngp, full-send compiler | 19,454 kB | 4,532 kB | 1,877 kB | 522 kB | 492 kB |
| Paperless-ngx | vite-plugin-ngp | 5,416 kB | 1,506 kB | 3,128 kB | 835 kB | 270 kB |
| Paperless-ngx | the app's own tool | 5,457 kB | 1,518 kB | 3,170 kB | 847 kB | 274 kB |
| Paperless-ngx | vite-plugin-ngp, full-send compiler | 5,416 kB | 1,506 kB | 3,128 kB | 835 kB | 270 kB |
| Squidex | vite-plugin-ngp | 17,906 kB | 4,628 kB | 2,079 kB | 546 kB | 808 kB |
| Squidex | the app's own tool | 17,995 kB | 4,668 kB | 2,096 kB | 559 kB | 816 kB |
| Squidex | vite-plugin-ngp, full-send compiler | 17,906 kB | 4,628 kB | 2,079 kB | 546 kB | 808 kB |
| OpenProject | vite-plugin-ngp | 17,525 kB | 4,798 kB | 6,958 kB | 1,608 kB | 2,122 kB |
| OpenProject | the app's own tool | 18,476 kB | 5,261 kB | 6,785 kB | 1,626 kB | 2,174 kB |
| OpenProject | vite-plugin-ngp, full-send compiler | 17,525 kB | 4,798 kB | 6,958 kB | 1,608 kB | 2,122 kB |
| DSpace | vite-plugin-ngp | 6,378 kB | 2,064 kB | 2,604 kB | 732 kB | 825 kB |
| DSpace | the app's own tool | 6,505 kB | 1,981 kB | 2,689 kB | 754 kB | 1,193 kB |
| DSpace | vite-plugin-ngp, full-send compiler | 6,378 kB | 2,064 kB | 2,604 kB | 732 kB | 825 kB |
| Ever Gauzy | vite-plugin-ngp | 28,699 kB | 7,076 kB | 3,909 kB | 972 kB | 2,860 kB |
| Ever Gauzy | the app's own tool | 30,209 kB | 7,058 kB | 4,787 kB | 1,154 kB | 2,832 kB |
| Ever Gauzy | vite-plugin-ngp, full-send compiler | 28,699 kB | 7,076 kB | 3,909 kB | 972 kB | 2,860 kB |
| Bitwarden web vault | vite-plugin-ngp | 29,480 kB | 8,081 kB | 8,259 kB | 2,541 kB | 301 kB |
| Bitwarden web vault | the app's own tool | 28,836 kB | 7,902 kB | 9,079 kB | 2,640 kB | 280 kB |
| Bitwarden web vault | vite-plugin-ngp, full-send compiler | 29,480 kB | 8,081 kB | 8,259 kB | 2,541 kB | 301 kB |

¹ Failed a correctness gate, so not timed:

- dspace, ngp, dev-cold: gate no longer holds once settled
- dspace, ngp, edit-template: bench-mark-2 never reached the DOM in 120000 ms
- dspace, ngp, edit-ts: bench-mark-2 never reached the DOM in 120000 ms
- dspace, cli, typecheck: no output matching /Application bundle generation complete/ in 300000 ms
- paperless-ngx, ngp, test-warm: tests exited 0, 0 passed, 0 failed
- super-productivity, cli, typecheck: no output matching /benchMissing0/ in 300000 ms
- bitwarden, cli, typecheck: no output matching /Application bundle generation complete/ in 300000 ms

n/a: Nx on Ever Gauzy, not run on CI (dev-cold, dev-warm, edit-template, edit-ts, typecheck): Nx's dev server needs more memory than a GitHub runner's 16 GB: on a laptop it peaks at 21 to 25 GB, with the 24 GB heap the bench gives it (at the repo's own 12 GB it runs out of heap after compiling), and on a runner it took the machine down five minutes into its first start.

n/a: Ever Gauzy, edit-ts: No .ts edit: every string the sign-in page renders comes from the translation files in packages/ui-core/i18n or from a template, so there is nothing a class edit could change that the harness can see.

n/a: vite-plugin-ngp and vite-plugin-ngp, full-send compiler and Nx on Ever Gauzy, not run on CI (test-cold, test-warm): Nx's Jest run over the 580 spec files needs more memory than a GitHub runner's 16 GB: on a laptop it peaks near 30 GB over 116 processes, and on a runner it took the machine down during its first cold run. With no Nx number to compare, the plugin's side isn't run either; on the runner its cold run took 533 s.

n/a: Kavita, edit-ts: No .ts edit: every string the login page renders comes from Transloco's translation files or from a template, so there is nothing a class edit could change that the harness can see. The one string a .ts file puts on the page is the auth guard's toast, and the guard runs only on the redirect to /login, not when the page reloads at /login after the edit.

n/a: Kavita, test-cold, test-warm: No specs to run: the web UI in UI/Web has no spec files at this commit, and Kavita's tests are the .NET projects (Kavita.*.Tests) for its API.

n/a: Super Productivity, edit-ts: No .ts edit: the Today view renders no string literal from a component class (its text comes from translation files), so there is nothing a class edit could change that the harness can see.

n/a: Squidex, edit-ts: No .ts edit: every string the apps page renders comes from the backend's texts (through the sqxTranslate pipe), from the API, or from a template. No component class on the page holds a string that reaches the DOM, so there is nothing a class edit could change that the harness can see.

n/a: Bitwarden web vault, edit-ts: No .ts edit: every string the log-in page renders comes from apps/web/src/locales/en/messages.json, from a template, or from process.env (the version in the footer), so there is no literal in a class the harness could see change.

Retried once: a spec run that failed and passed when run again, which the harness allows once per series and keeps the failure of.

- Paperless-ngx, vite-plugin-ngp, test-cold: 1 retry, first failure "tests exited 0, 0 passed, 0 failed"
- Paperless-ngx, vite-plugin-ngp, full-send compiler, test-cold: 2 retry, first failure "tests exited 0, 0 passed, 0 failed"
- Paperless-ngx, vite-plugin-ngp, full-send compiler, test-warm: 1 retry, first failure "tests exited 0, 0 passed, 0 failed"
- Bitwarden web vault, the app's own tool, test-cold: 1 retry, first failure "tests exited 1, 15952 passed, 1 failed"

### Real apps

| App | Commit | Components | Built with | Angular pinned to | Patch |
|---|---|---:|---|---|---|
| [DSpace](https://github.com/DSpace/dspace-angular) | `bc555df` | 883 | Angular CLI | 22.4.0-next.1 | `real/dspace.patch` |
| [Ever Gauzy](https://github.com/ever-co/ever-gauzy) | `e261a55` | 1162 | Nx 23.3.3 | 22.4.0-next.1 | `real/ever-gauzy.patch` |
| [Ghostfolio](https://github.com/ghostfolio/ghostfolio) | `204f0d8` | 157 | Nx 23.3.3 | 22.4.0-next.1 | `real/ghostfolio.patch` |
| [Kavita](https://github.com/Kareadita/Kavita) | `1f54e77` | 312 | Angular CLI | 22.4.0-next.1 | `real/kavita.patch` |
| [OpenProject](https://github.com/opf/openproject) | `3026e8d` | 340 | Angular CLI | 22.4.0-next.1 | `real/openproject.patch` |
| [Paperless-ngx](https://github.com/paperless-ngx/paperless-ngx) | `1d0211b` | 119 | Angular CLI | 22.4.0-next.1 | `real/paperless-ngx.patch` |
| [Super Productivity](https://github.com/johannesjo/super-productivity) | `65145cd` | 252 | Angular CLI | 22.4.0-next.1 | `real/super-productivity.patch` |
| [Squidex](https://github.com/Squidex/squidex) | `7b840cc` | 304 | Angular CLI | 22.4.0-next.1 | `real/squidex.patch` |
| [Bitwarden web vault](https://github.com/bitwarden/clients) | `9693c4b` | 720 | webpack | 22.4.0-next.1 | `real/bitwarden.patch` |

### Environment

- `ci-dspace.json`: 2026-12-20 08:58 UTC, plugin at `9f47017`, repo at `9f47017`, GitHub Actions [run](https://github.com/push-based/vite-plugin-ngp/actions/runs/50604311222) on ubuntu26 20261214.36.1, Intel(R) Xeon(R) 6973P-C, 4 cores, 16 GB, Linux 7.0.0-1024-azure x64, . Node v26.12.0, Chrome Chrome/159.0.8154.58. 1 warm-up and 5 measured runs per start or build, 2 warm-up and 10 measured edits. 1-minute load average during samples: 1.1–11.2.
  Versions: @angular/core 22.4.0-next.1, @angular/compiler-cli 22.4.0-next.1, @angular/build 22.4.0-next.1, @angular/cli 22.4.0-next.1, @analogjs/vite-plugin-angular 2.8.2-beta.1, @oxc-angular/vite 0.0.41, vite 8.3.4, rolldown 1.4.0, typescript 6.0.3, puppeteer-core 25.14.0. Patches: @analogjs__vite-plugin-angular@2.8.2-beta.1.patch, real/bitwarden.patch, real/dspace.patch, real/ever-gauzy.patch, real/ghostfolio.patch, real/kavita.patch, real/openproject.patch, real/paperless-ngx.patch, real/squidex.patch, real/super-productivity.patch.
- `ci-ever-gauzy.json`: 2026-12-20 09:08 UTC, plugin at `9f47017`, repo at `9f47017`, GitHub Actions [run](https://github.com/push-based/vite-plugin-ngp/actions/runs/50604311222) on ubuntu26 20261214.36.1, AMD EPYC 9V45 96-Core Processor, 4 cores, 16 GB, Linux 7.0.0-1024-azure x64, . Node v26.12.0, Chrome Chrome/159.0.8154.58. 1 warm-up and 5 measured runs per start or build, 2 warm-up and 10 measured edits. 1-minute load average during samples: 2.8–6.2.
  Versions: @angular/core 22.4.0-next.1, @angular/compiler-cli 22.4.0-next.1, @angular/build 22.4.0-next.1, @angular/cli 22.4.0-next.1, @analogjs/vite-plugin-angular 2.8.2-beta.1, @oxc-angular/vite 0.0.41, vite 8.3.4, rolldown 1.4.0, typescript 6.0.3, puppeteer-core 25.14.0. Patches: @analogjs__vite-plugin-angular@2.8.2-beta.1.patch, real/bitwarden.patch, real/dspace.patch, real/ever-gauzy.patch, real/ghostfolio.patch, real/kavita.patch, real/openproject.patch, real/paperless-ngx.patch, real/squidex.patch, real/super-productivity.patch.
- `ci-ghostfolio.json`: 2026-12-20 08:58 UTC, plugin at `9f47017`, repo at `9f47017`, GitHub Actions [run](https://github.com/push-based/vite-plugin-ngp/actions/runs/50604311222) on ubuntu26 20261214.36.1, INTEL(R) XEON(R) PLATINUM 8573C, 4 cores, 16 GB, Linux 7.0.0-1024-azure x64, . Node v26.12.0, Chrome Chrome/159.0.8154.58. 1 warm-up and 5 measured runs per start or build, 2 warm-up and 10 measured edits. 1-minute load average during samples: 2.1–5.4.
  Versions: @angular/core 22.4.0-next.1, @angular/compiler-cli 22.4.0-next.1, @angular/build 22.4.0-next.1, @angular/cli 22.4.0-next.1, @analogjs/vite-plugin-angular 2.8.2-beta.1, @oxc-angular/vite 0.0.41, vite 8.3.4, rolldown 1.4.0, typescript 6.0.3, puppeteer-core 25.14.0. Patches: @analogjs__vite-plugin-angular@2.8.2-beta.1.patch, real/bitwarden.patch, real/dspace.patch, real/ever-gauzy.patch, real/ghostfolio.patch, real/kavita.patch, real/openproject.patch, real/paperless-ngx.patch, real/squidex.patch, real/super-productivity.patch.
- `ci-kavita.json`: 2026-12-20 08:58 UTC, plugin at `9f47017`, repo at `9f47017`, GitHub Actions [run](https://github.com/push-based/vite-plugin-ngp/actions/runs/50604311222) on ubuntu26 20261214.36.1, AMD EPYC 7763 64-Core Processor, 4 cores, 16 GB, Linux 7.0.0-1024-azure x64, . Node v26.12.0, Chrome Chrome/159.0.8154.58. 1 warm-up and 5 measured runs per start or build, 2 warm-up and 10 measured edits. 1-minute load average during samples: 2.3–4.4.
  Versions: @angular/core 22.4.0-next.1, @angular/compiler-cli 22.4.0-next.1, @angular/build 22.4.0-next.1, @angular/cli 22.4.0-next.1, @analogjs/vite-plugin-angular 2.8.2-beta.1, @oxc-angular/vite 0.0.41, vite 8.3.4, rolldown 1.4.0, typescript 6.0.3, puppeteer-core 25.14.0. Patches: @analogjs__vite-plugin-angular@2.8.2-beta.1.patch, real/bitwarden.patch, real/dspace.patch, real/ever-gauzy.patch, real/ghostfolio.patch, real/kavita.patch, real/openproject.patch, real/paperless-ngx.patch, real/squidex.patch, real/super-productivity.patch.
- `ci-openproject.json`: 2026-12-20 08:59 UTC, plugin at `9f47017`, repo at `9f47017`, GitHub Actions [run](https://github.com/push-based/vite-plugin-ngp/actions/runs/50604311222) on ubuntu26 20261214.36.1, AMD EPYC 7763 64-Core Processor, 4 cores, 16 GB, Linux 7.0.0-1024-azure x64, . Node v26.12.0, Chrome Chrome/159.0.8154.58. 1 warm-up and 5 measured runs per start or build, 2 warm-up and 10 measured edits. 1-minute load average during samples: 1.8–10.5.
  Versions: @angular/core 22.4.0-next.1, @angular/compiler-cli 22.4.0-next.1, @angular/build 22.4.0-next.1, @angular/cli 22.4.0-next.1, @analogjs/vite-plugin-angular 2.8.2-beta.1, @oxc-angular/vite 0.0.41, vite 8.3.4, rolldown 1.4.0, typescript 6.0.3, puppeteer-core 25.14.0. Patches: @analogjs__vite-plugin-angular@2.8.2-beta.1.patch, real/bitwarden.patch, real/dspace.patch, real/ever-gauzy.patch, real/ghostfolio.patch, real/kavita.patch, real/openproject.patch, real/paperless-ngx.patch, real/squidex.patch, real/super-productivity.patch.
- `ci-paperless-ngx.json`: 2026-12-20 08:59 UTC, plugin at `9f47017`, repo at `9f47017`, GitHub Actions [run](https://github.com/push-based/vite-plugin-ngp/actions/runs/50604311222) on ubuntu26 20261214.36.1, AMD EPYC 7763 64-Core Processor, 4 cores, 16 GB, Linux 7.0.0-1024-azure x64, . Node v26.12.0, Chrome Chrome/159.0.8154.58. 1 warm-up and 5 measured runs per start or build, 2 warm-up and 10 measured edits. 1-minute load average during samples: 1.8–7.7.
  Versions: @angular/core 22.4.0-next.1, @angular/compiler-cli 22.4.0-next.1, @angular/build 22.4.0-next.1, @angular/cli 22.4.0-next.1, @analogjs/vite-plugin-angular 2.8.2-beta.1, @oxc-angular/vite 0.0.41, vite 8.3.4, rolldown 1.4.0, typescript 6.0.3, puppeteer-core 25.14.0. Patches: @analogjs__vite-plugin-angular@2.8.2-beta.1.patch, real/bitwarden.patch, real/dspace.patch, real/ever-gauzy.patch, real/ghostfolio.patch, real/kavita.patch, real/openproject.patch, real/paperless-ngx.patch, real/squidex.patch, real/super-productivity.patch.
- `ci-super-productivity.json`: 2026-12-20 08:59 UTC, plugin at `9f47017`, repo at `9f47017`, GitHub Actions [run](https://github.com/push-based/vite-plugin-ngp/actions/runs/50604311222) on ubuntu26 20261214.36.1, AMD EPYC 7763 64-Core Processor, 4 cores, 16 GB, Linux 7.0.0-1024-azure x64, . Node v26.12.0, Chrome Chrome/159.0.8154.58. 1 warm-up and 5 measured runs per start or build, 2 warm-up and 10 measured edits. 1-minute load average during samples: 1.7–11.6.
  Versions: @angular/core 22.4.0-next.1, @angular/compiler-cli 22.4.0-next.1, @angular/build 22.4.0-next.1, @angular/cli 22.4.0-next.1, @analogjs/vite-plugin-angular 2.8.2-beta.1, @oxc-angular/vite 0.0.41, vite 8.3.4, rolldown 1.4.0, typescript 6.0.3, puppeteer-core 25.14.0. Patches: @analogjs__vite-plugin-angular@2.8.2-beta.1.patch, real/bitwarden.patch, real/dspace.patch, real/ever-gauzy.patch, real/ghostfolio.patch, real/kavita.patch, real/openproject.patch, real/paperless-ngx.patch, real/squidex.patch, real/super-productivity.patch.
- `ci-squidex.json`: 2026-12-20 10:59 UTC, plugin at `819c8c2`, repo at `819c8c2`, GitHub Actions [run](https://github.com/push-based/vite-plugin-ngp/actions/runs/50615986602) on ubuntu26 20261214.36.1, AMD EPYC 9V45 96-Core Processor, 4 cores, 16 GB, Linux 7.0.0-1024-azure x64, . Node v26.12.0, Chrome Chrome/159.0.8154.58. 1 warm-up and 5 measured runs per start or build, 2 warm-up and 10 measured edits. 1-minute load average during samples: 2.0–5.4.
  Versions: @angular/core 22.4.0-next.1, @angular/compiler-cli 22.4.0-next.1, @angular/build 22.4.0-next.1, @angular/cli 22.4.0-next.1, @analogjs/vite-plugin-angular 2.8.2-beta.1, @oxc-angular/vite 0.0.41, vite 8.3.4, rolldown 1.4.0, typescript 6.0.3, puppeteer-core 25.14.0. Patches: @analogjs__vite-plugin-angular@2.8.2-beta.1.patch, real/bitwarden.patch, real/dspace.patch, real/ever-gauzy.patch, real/ghostfolio.patch, real/kavita.patch, real/openproject.patch, real/paperless-ngx.patch, real/squidex.patch, real/super-productivity.patch.
- `ci-bitwarden.json`: 2026-12-20 08:58 UTC, plugin at `9f47017`, repo at `9f47017`, GitHub Actions [run](https://github.com/push-based/vite-plugin-ngp/actions/runs/50604311222) on ubuntu26 20261214.36.1, Intel(R) Xeon(R) 6975P-C, 4 cores, 15 GB, Linux 7.0.0-1021-aws x64, . Node v26.12.0, Chrome Chrome/159.0.8154.58. 1 warm-up and 5 measured runs per start or build, 2 warm-up and 10 measured edits. 1-minute load average during samples: 1.4–17.9.
  Versions: @angular/core 22.4.0-next.1, @angular/compiler-cli 22.4.0-next.1, @angular/build 22.4.0-next.1, @angular/cli 22.4.0-next.1, @analogjs/vite-plugin-angular 2.8.2-beta.1, @oxc-angular/vite 0.0.41, vite 8.3.4, rolldown 1.4.0, typescript 6.0.3, puppeteer-core 25.14.0. Patches: @analogjs__vite-plugin-angular@2.8.2-beta.1.patch, real/bitwarden.patch, real/dspace.patch, real/ever-gauzy.patch, real/ghostfolio.patch, real/kavita.patch, real/openproject.patch, real/paperless-ngx.patch, real/squidex.patch, real/super-productivity.patch.
- `ci-ever-gauzy.json`: 2026-12-20 13:19 UTC, plugin at `fbe0e43`, repo at `fbe0e43`, GitHub Actions [run](https://github.com/push-based/vite-plugin-ngp/actions/runs/50627971970) on ubuntu26 20261214.36.1, INTEL(R) XEON(R) PLATINUM 8573C, 4 cores, 16 GB, Linux 7.0.0-1024-azure x64, . Node v26.12.0, Chrome Chrome/159.0.8154.58. 1 warm-up and 5 measured runs per start or build, 2 warm-up and 10 measured edits. 1-minute load average during samples: 2.1–6.5.
  Versions: @angular/core 22.4.0-next.1, @angular/compiler-cli 22.4.0-next.1, @angular/build 22.4.0-next.1, @angular/cli 22.4.0-next.1, @analogjs/vite-plugin-angular 2.8.2-beta.1, @oxc-angular/vite 0.0.41, vite 8.3.4, rolldown 1.4.0, typescript 6.0.3, puppeteer-core 25.14.0. Patches: @analogjs__vite-plugin-angular@2.8.2-beta.1.patch, real/bitwarden.patch, real/dspace.patch, real/ever-gauzy.patch, real/ghostfolio.patch, real/kavita.patch, real/openproject.patch, real/paperless-ngx.patch, real/squidex.patch, real/super-productivity.patch.
