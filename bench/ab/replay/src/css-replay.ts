// @ts-nocheck
// THROWAWAY upper bound, unsafe: replays each component stylesheet's module of the last build.
import fs from 'node:fs';
import path from 'node:path';
export function cssReplay(): any[] {
  const IS = /\.(?:scss|sass|css|less)\?.*\binline\b/;
  const made = {};
  let file, kept, hits = 0;
  return [
    {name: 'cc:pre', enforce: 'pre', apply: 'build', configResolved(config) { file = path.join(config.cacheDir, 'cc.json'); kept = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : null; }, resolveId: {order: 'pre', filter: {id: IS}, handler(id) { if (kept?.[id]) { hits++; return '\0cc:' + encodeURIComponent(id) + '.js'; } }}, load: {filter: {id: /^\0cc:/}, handler: (id) => ({code: kept[decodeURIComponent(id.slice(4, -3))], moduleSideEffects: false})}},
    {name: 'cc:post', enforce: 'post', apply: 'build', transform: {order: 'post', filter: {id: IS}, handler(code, id) { made[id] = code; }}, closeBundle() { if (!kept) { fs.mkdirSync(path.dirname(file), {recursive: true}); fs.writeFileSync(file, JSON.stringify(made)); } console.log('CC modules', Object.keys(made).length, 'replayed', hits); }},
  ];
}
