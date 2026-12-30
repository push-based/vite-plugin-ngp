// Writes the stylesheets that the benchmark compiles, one file for each component:
//
//     node corpus.mjs <out> material=<folder of @angular/material> app=<folder of an app>
//
// Material's are the `styles` of its published components. Nothing here is run: it only reads the strings.
import { globSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const [out, ...sources] = process.argv.slice(2);
for (const source of sources) {
  const [name, folder] = source.split("=");
  const sheets = new Set();
  for (const file of globSync("**/*.{css,mjs}", { cwd: folder, exclude: (path) => String(path).includes("node_modules") })) {
    const text = readFileSync(join(folder, file), "utf8");
    if (file.endsWith(".css") && name !== "material") sheets.add(text);
    if (!file.endsWith(".mjs")) continue;
    for (const [, literal] of text.matchAll(/styles: \[("(?:[^"\\]|\\.)*")/g)) sheets.add(JSON.parse(literal.replaceAll("\\'", "'")));
  }
  sheets.delete("");
  const folderOut = join(out, name);
  rmSync(folderOut, { recursive: true, force: true });
  mkdirSync(folderOut, { recursive: true });
  let i = 0;
  let bytes = 0;
  for (const sheet of sheets) {
    writeFileSync(join(folderOut, `${String(i++).padStart(4, "0")}.css`), sheet);
    bytes += Buffer.byteLength(sheet);
  }
  console.log(`${name}: ${i} stylesheets, ${bytes} bytes`);
}
