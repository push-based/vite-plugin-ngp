//! Compares the twin, and the Blood port with `--features blood`, with Angular's crate on random
//! stylesheets: pieces that the regexes look at, put together at random.
//!
//!     cargo run --release --bin fuzz -- [seconds] [seed]
//!
//! It leaves out U+0085, U+FEFF and a lone carriage return, where Angular's Rust and its
//! TypeScript differ, and very deep parentheses, where Angular's regexes take exponential time.

use std::time::{Duration, Instant};

const PIECES: &[&str] = &[
    ":host", ":host", ":host(", ":host(.a)", ":host(.a:hover)", ":host(.a, .b)", ":HOST", ":host-context(", ":host-context(.x)",
    ":host-context(.x, .y)", ":host-context(.x:host)", ":host-context", ":host-context()", "::ng-deep", " ::ng-deep ", ">>>", "/deep/",
    ":is(", ":where(", ":is(.a, .b)", ":where(:host, .c)", ":WHERE(.a .b)", ":not(", ":not(.x > .y)", ":nth-child(2n + 1)", ":nth-child(",
    ":nth-last-child(2 of (a))", "::before", ":hover", ".a", ".b", "div", "p", "*", "&", "#id", "[a]", "[a=\"b c\"]", "[a='x,y'", "[", "]",
    "(", ")", "(", ")", " ", " ", " ", "  ", "\n", "\r\n", "\t", "\u{a0}", "\u{2003}", "\u{2028}", ",", ", ", " , ", " > ", ">", "+", " + ", "~", " ~ ", "~=",
    "{", "}", "{", "}", " { ", " } ", "{color: red}", "{color: red;}", "{ a: b; c: d }", "{}", ";", "; ", ":", "a:b", "é", "ü", "😀",
    "\\", "\\:", "\\é", ".\\fc ber", ".\\31 a", "\\\\", "\\\"", "\\'", "\"", "'", "\"a;b{c}d,e:f\"", "'x'", "\"\"",
    "@media screen", "@media (min-width: 1px)", "@supports (a: b)", "@layer x", "@container (a)", "@font-face", "@page", "@page :left", "@import url(a.css)",
    "@import 'a;b'", "@charset \"x\"", "@scope (.a) to (.b)", "@keyframes foo", "@keyframes \"foo\"", "@-webkit-keyframes 'b\\'r'", "@keyframes  bar ", "@keyframes foo bar",
    "animation: foo 1s", "animation:foo", "animation: \"foo\" 1s, bar 2s", "-webkit-animation: bar ease-in", "animation-name: foo, bar", "animation-name:'foo'",
    "animation : 1s foo", "animation: 'b\\'r'", "animation: \"a\\\"", "xanimation: foo", "foo", "bar", "ease", "0%", "from", "to", "/*", "*/", "/* c */", "/*\n*/", "/* a\r\nb\n */",
    "/*# sourceMappingURL=a */", "/* # sourceURL=b */", "%COMMENT%", "%BLOCK%", "{%BLOCK%}", "__ph-0__", "__esc-ph-1__", "__", "%",
    "var(--x)", "var( --é-1, 2)", "--x: 1", "--global--y : 2", "@property --z", "@property  --global--z", "--", "---", "a--b", "-shadowcsshost", "-shadowcsscontext(",
    "-shadowcsshost-no-combinator", "[contenta]", "contenta", "contenta .x", "-", "_", "1", "#", "!important",
];
const SHAPES: &[&str] = &[
    "{}{} {{ {}: {} }}", "{}, {} {{{}}}", "@media x {{ {} {{ {} }} {} }}", "{} {{ {} {{ {} }} }}", ":host({}) {} {{ {} }}", ":host-context({}) {} {{}}",
    "@keyframes {} {{ {} }} a {{ animation: {} }}", ":is({}, {}) {} {{ a: b }}", "{} :where({}) {{ {} }}", "a {{ animation-name: {}, {}; {} }}", "/* {} */ {} {{ {} }}",
];

struct Random(u64);

impl Random {
    fn below(&mut self, n: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        ((self.0 >> 11) % n as u64) as usize
    }

    fn words(&mut self, most: usize) -> String {
        (0..self.below(most + 1)).map(|_| PIECES[self.below(PIECES.len())]).collect()
    }

    fn sheet(&mut self) -> String {
        let mut css = String::new();
        for _ in 0..1 + self.below(3) {
            if self.below(3) == 0 {
                css += &self.words(14);
                continue;
            }
            let shape = SHAPES[self.below(SHAPES.len())].replace("{{", "\u{1}").replace("}}", "\u{2}");
            let mut parts = shape.split("{}").map(|part| part.replace('\u{1}', "{").replace('\u{2}', "}"));
            css += &parts.next().unwrap();
            for part in parts {
                css += &self.words(5);
                css += &part;
            }
        }
        css
    }
}

fn is_slow(css: &str) -> bool {
    css.matches('(').count() > 9
}

fn main() {
    let mut args = std::env::args().skip(1);
    let seconds: u64 = args.next().map_or(10, |n| n.parse().unwrap());
    let seed: u64 = args.next().map_or(1, |n| n.parse().unwrap());
    type Shim = fn(&str, &str, &str) -> String;
    type Variables = fn(&str) -> String;
    let ports: &[(&str, Shim, Variables)] = &[
        ("twin", ng_shadow_css::shim_twin, ng_shadow_css::variables_twin),
        #[cfg(feature = "blood")]
        ("blood", ng_shadow_css::shim_blood, ng_shadow_css::variables_blood),
    ];
    let threads: Vec<_> = (0..6u64)
        .map(|thread| {
            std::thread::Builder::new().stack_size(64 << 20).spawn(move || {
                let mut random = Random((seed * 1000 + thread + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15));
                let end = Instant::now() + Duration::from_secs(seconds);
                let (mut count, mut failures) = (0u64, 0);
                while Instant::now() < end && failures < 5 {
                    let css = random.sheet();
                    if is_slow(&css) {
                        continue;
                    }
                    let (selector, host) = [("contenta", "hosta"), ("_ngcontent-%COMP%", "_nghost-%COMP%"), ("[is=a]", "h"), ("", "")][random.below(4)];
                    let expected = ng_shadow_css::shim_angular(&css, selector, host);
                    let variables = ng_shadow_css::variables_angular(&css);
                    count += 1;
                    for (name, shim, namespace) in ports {
                        let actual = shim(&css, selector, host);
                        if actual != expected {
                            failures += 1;
                            println!("{name} DIFFERS\n  css      {css:?}\n  scope    {selector:?}\n  expected {expected:?}\n  actual   {actual:?}");
                        }
                        let actual = namespace(&css);
                        if actual != variables {
                            failures += 1;
                            println!("{name} VARIABLES DIFFER\n  css      {css:?}\n  expected {variables:?}\n  actual   {actual:?}");
                        }
                    }
                }
                (count, failures)
            }).unwrap()
        })
        .collect();
    let (count, failures) = threads.into_iter().map(|t| t.join().unwrap()).fold((0, 0), |a, b| (a.0 + b.0, a.1 + b.1));
    println!("{count} stylesheets, {failures} differences");
    std::process::exit(i32::from(failures > 0));
}
