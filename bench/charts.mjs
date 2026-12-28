// Draws the docs site's benchmark figures from result files: SVG bar charts the site inlines, so
// they take their colors from the site's tokens and follow its dark theme.
//
// Every figure is horizontal bars on one shared scale, one panel per app, the plugin's bar in the
// brand violet and every other tool's in the de-emphasis gray: the row label names the tool, so
// color only has to say which bar is the plugin's. Values sit at the bar tips, so no one has to
// read them off the axis, and every other tool's value is followed by how many times the plugin's
// it is. Under the axis a figure says which direction is better and, from the result files, when
// and on what it was measured. The tables on the same page are the table view.
//
// Usage: node charts.mjs --generated results/a.json[,results/b.json] --real results/ci-*.json
//          [--builds results/c.json] [--out ../site/content/charts]
//
// --builds names a run of matched production builds (the plugin and Analog each with and without
// their type-check, the plugin's output cache off, next to ng build and @oxc-angular/vite). When
// given, the build and build-memory figures and the glance figure's build rows come from it alone,
// so every build bar on them ran on one machine, and the rest from --generated.

import * as fs from 'node:fs';
import * as path from 'node:path';
import {parseArgs} from 'node:util';
import {BENCH} from './lib/apps.mjs';
import {TOOL_LABEL, kb, loadResults, mem, time} from './lib/results.mjs';

const {values: args} = parseArgs({
  options: {generated: {type: 'string'}, real: {type: 'string'}, builds: {type: 'string'}, out: {type: 'string', default: path.join(BENCH, '../site/content/charts')}},
});
if (!args.generated && !args.real) throw new Error('Usage: node charts.mjs --generated <results.json,...> --real <results.json,...>');
fs.mkdirSync(args.out, {recursive: true});

// --- the drawing -----------------------------------------------------------------------------

const FONT = 'var(--font-sans)';
// The docs column is 34.6875rem at every desktop width, so a figure is drawn 552 px wide and the
// site shows it at that size: 13 px text stays 13 px and nothing is cut. On a phone the figure
// scrolls sideways like a table.
const W = 552;
const LABEL_W = 150; // the row labels' column, wider when a figure's labels need it
const VALUE_GAP = 6; // between a bar's tip and its value
const BAR_H = 16;
const ROW_H = 24;
const GROUP_GAP = 8;
const PANEL_GAP = 20;
const PANEL_HEAD = 26;
const LEGEND_H = 22;
const TOP = 6;
const AXIS_H = 22;
const NOTE_H = 16; // a line of the notes under the axis

// A tool whose row label carries a warning triangle, and the tooltip the triangle shows. The pages
// that embed these figures say what the triangle means.
const EXPERIMENTAL = {
  oxc: 'Experimental: VoidZero built it to show Angular could compile in Rust. It misses features and is looking for maintainers.',
};
const WARN = '\u26A0\uFE0E'; // ⚠, drawn as text rather than as an emoji

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/"/g, '&quot;');
const plain = (s) => String(s).replace(/`/g, '');

/**
 * The width a string takes in the site's sans at a font size, estimated from character classes:
 * Node has no font metrics. It errs wide, so a label sized with it has room.
 */
function textWidth(s, size = 13, bold = false) {
  let em = 0;
  for (const ch of String(s)) {
    if (/[0-9]/.test(ch)) em += 0.64;
    else if (/[A-Z@%±×]/.test(ch)) em += 0.72;
    else if (/[mw]/.test(ch)) em += 0.86;
    else if (/[ijlft.,:;'|!()/-]/.test(ch)) em += 0.36;
    else if (ch === ' ') em += 0.3;
    else em += 0.58;
  }
  return em * size * (bold ? 1.06 : 1);
}

/** How many times the plugin's number another tool's is: 17×, 1.3×, 0.87×, 0.07×. */
const times = (r) => `${r >= 9.95 ? Math.round(r) : r >= 0.995 ? r.toFixed(1) : r.toFixed(2)}×`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const day = (iso) => `${+iso.slice(8, 10)} ${MONTHS[+iso.slice(5, 7) - 1]} ${iso.slice(0, 4)}`;
const distinct = (list) => [...new Set(list.filter(Boolean))];
/** A CPU's name as a reader would say it: no "(R)", no "64-Core Processor", no capitals throughout. */
function cpu(env) {
  const name = env.machine?.cpu?.replace(/\((R|TM)\)/gi, '').replace(/\s+\d+-Core Processor$/, '').replace(/\s+CPU.*$/, '').trim();
  return name && name === name.toUpperCase() ? name.replace(/\b[A-Z]{2,}\b/g, (w) => w[0] + w.slice(1).toLowerCase()) : name;
}

/**
 * Where a figure's numbers come from, read off the result files its bars were drawn from: the day
 * or days, the machine, the Angular version and the plugin's commit. A figure that's linked to or
 * screenshotted on its own still says how old it is.
 * @param {object[]} envs the `environment` of each result file behind the figure
 */
function provenance(envs) {
  envs = distinct(envs);
  if (!envs.length) return [];
  const days = distinct(envs.map((e) => e.date?.slice(0, 10))).sort();
  const machines = distinct(envs.map((e) => (e.ci ? `GitHub Actions, ${e.machine.cores} cores` : `${cpu(e)}, ${e.machine.cores} cores`)));
  const angular = distinct(envs.map((e) => e.versions?.['@angular/core']));
  const commits = distinct(envs.map((e) => (e.ngp?.plugin ?? e.commit) && `${e.ngp?.plugin ?? e.commit}${e.pluginDirty ? ' with local changes' : ''}`));
  return [
    days.length && `Measured ${days.length > 1 ? `${day(days[0])} to ${day(days.at(-1))}` : day(days[0])}`,
    machines.length && (machines.length > 2 ? `${machines.length} machines` : machines.join(' and ')),
    angular.length && `Angular ${angular.join(' and ')}`,
    commits.length && (commits.length > 2 ? `the plugin at ${commits.length} commits` : `plugin ${commits.join(' and ')}`),
  ].filter(Boolean);
}

/** Lays parts out as lines no wider than `width`, joined with a middle dot. */
function wrapParts(parts, width, size = 11) {
  const lines = [];
  for (const part of parts) {
    const joined = lines.length ? `${lines.at(-1)} · ${part}` : part;
    if (lines.length && textWidth(joined, size) <= width) lines[lines.length - 1] = joined;
    else lines.push(part);
  }
  return lines;
}

/** Clean tick steps: 1, 2, 5 × 10^k, giving 3 to 6 ticks up to the maximum. */
function ticks(max) {
  if (max <= 0) return [0];
  const raw = max / 4;
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => max / s <= 6) ?? 10 * pow;
  const out = [];
  for (let v = 0; v <= max + 1e-9; v += step) out.push(v);
  return out;
}

/** A bar from x0 to x1: a 4 px rounded data-end, square at the baseline. */
function barPath(x0, x1, top, height) {
  const r = Math.min(4, x1 - x0);
  return `M${x0} ${top}H${(x1 - r).toFixed(1)}a${r} ${r} 0 0 1 ${r} ${r}V${top + height - r}a${r} ${r} 0 0 1 -${r} ${r}H${x0}Z`;
}

/**
 * A figure: panels of groups of bars on one scale.
 * @param {{
 *   title: string, unit: 'time'|'memory'|'size',
 *   series: {id: string, label: string, emphasis?: boolean}[],
 *   panels: {title: string, groups: {label: string, warn?: string, bars: {series: string, value?: number, min?: number, noise?: number, suffix?: string, na?: string, tooltip?: string, env?: object}[]}[]}[],
 *   marker?: string,
 * }} spec
 */
function figure(spec) {
  const fmt = spec.unit === 'memory' ? mem : spec.unit === 'size' ? kb : time;
  const bars = spec.panels.flatMap((p) => p.groups.flatMap((g) => g.bars));
  const max = Math.max(...bars.map((b) => b.value ?? 0), 1);
  const emphasized = (bar) => spec.series.find((s) => s.id === bar.series)?.emphasis;
  const legend = spec.series.length > 1;

  // Every other tool's value is followed by how many times the plugin's it is: the plugin's bar in
  // the same group when the group has one, as on the real apps, and in the same panel otherwise.
  let ratios = false;
  for (const panel of spec.panels) {
    const inPanel = panel.groups.flatMap((g) => g.bars).find((b) => emphasized(b) && b.value);
    for (const group of panel.groups) {
      // A group whose plugin bar failed gets no ratios; only a group without one borrows the panel's.
      const own = group.bars.find(emphasized);
      const ref = own ? (own.value ? own : null) : inPanel;
      for (const bar of group.bars) {
        const noise = bar.noise > 5 ? ` ±${Math.round(bar.noise)}%` : '';
        bar.text = bar.value == null ? '' : `${fmt(bar.value)}${noise}`;
        bar.ratio = ref && bar !== ref && bar.value ? times(bar.value / ref.value) : '';
        ratios ||= !!bar.ratio;
        bar.width = textWidth(bar.text + (bar.suffix ?? '')) + (bar.ratio ? 8 + textWidth(bar.ratio) : 0);
      }
    }
  }

  // The label column fits the longest row label, and the plot takes what the value labels leave:
  // the widest scale on which every bar's value still ends inside the figure.
  const labels = spec.panels.flatMap((p) => p.groups.map((g) => textWidth(plain(g.label)) + (g.warn ? 18 : 0)));
  const plotX = Math.max(LABEL_W, Math.ceil(Math.max(...labels)) + 12);
  const plotW = Math.min(W - plotX - 40, ...bars.filter((b) => b.value).map((b) => (W - plotX - VALUE_GAP - b.width - 4) / (b.value / max)));
  const x = (v) => plotX + (v / max) * plotW;
  // Axis unit: the ticks carry it once, the values carry their own. Ticks are clean steps in the
  // unit the axis shows, so a memory axis reads 0, 1, 2 GB and not 0, 0.9, 1.9 GB.
  const [scale, unit] =
    spec.unit === 'memory'
      ? max >= 2 ** 30
        ? [2 ** 30, 'GB']
        : [2 ** 20, 'MB']
      : spec.unit === 'size'
        ? max >= 2000 * 1024
          ? [2 ** 20, 'MB']
          : [1024, 'kB']
        : max >= 2000
          ? [1000, 's']
          : [1, 'ms'];
  const tickValues = ticks(max / scale).map((v) => v * scale);
  const tickLabel = (v) => `${+(v / scale).toFixed(1)} ${unit}`;

  // Under the axis: how to read the figure, then where its numbers come from.
  const key = ['Shorter is better', ratios && "2× is twice the plugin's"].filter(Boolean);
  const notes = [...wrapParts(key, W), ...wrapParts(provenance(bars.map((b) => b.env)), W)];

  const head = TOP + (legend || spec.marker ? LEGEND_H : 0);
  let y = head;
  const out = [];
  const rows = [];
  for (const panel of spec.panels) {
    rows.push({type: 'panel', title: panel.title, y});
    y += PANEL_HEAD;
    for (const group of panel.groups) {
      const groupTop = y;
      for (const bar of group.bars) {
        rows.push({type: 'bar', group, bar, y, first: y === groupTop});
        y += ROW_H;
      }
      y += GROUP_GAP;
    }
    y += PANEL_GAP - GROUP_GAP;
  }
  const plotBottom = y - PANEL_GAP + GROUP_GAP;
  const notesTop = plotBottom + AXIS_H + 8;
  const H = notesTop + notes.length * NOTE_H;

  // Grid first, so bars sit on it.
  for (const v of tickValues) {
    out.push(`<line class="grid" x1="${x(v).toFixed(1)}" x2="${x(v).toFixed(1)}" y1="${head}" y2="${plotBottom}"/>`);
    out.push(`<text class="tick" x="${x(v).toFixed(1)}" y="${plotBottom + 15}" text-anchor="${v === 0 ? 'start' : 'middle'}">${tickLabel(v)}</text>`);
  }
  notes.forEach((line, i) => out.push(`<text class="note" x="0" y="${notesTop + i * NOTE_H + 10}">${esc(line)}</text>`));

  if (legend || spec.marker) {
    let lx = plotX;
    for (const s of spec.series) {
      if (legend) {
        out.push(`<rect class="bar ${s.emphasis ? 'bar--plugin' : 'bar--other'}" x="${lx}" y="${TOP + 4}" width="12" height="12" rx="2"/>`);
        out.push(`<text class="label" x="${lx + 17}" y="${TOP + 14}">${esc(plain(s.label))}</text>`);
        lx += 17 + Math.ceil(textWidth(plain(s.label))) + 16;
      }
    }
    if (spec.marker) {
      out.push(`<circle class="marker" cx="${lx + 6}" cy="${TOP + 10}" r="3.5"/>`);
      out.push(`<text class="label" x="${lx + 17}" y="${TOP + 14}">${esc(spec.marker)}</text>`);
    }
  }

  for (const row of rows) {
    if (row.type === 'panel') {
      out.push(`<text class="panel" x="0" y="${row.y + 16}">${esc(row.title)}</text>`);
      continue;
    }
    const {group, bar} = row;
    const cy = row.y + ROW_H / 2;
    if (row.first) {
      const warn = group.warn ? ` <tspan class="warn">${WARN}<title>${esc(group.warn)}</title></tspan>` : '';
      out.push(`<text class="label" x="0" y="${cy + 4}">${esc(plain(group.label))}${warn}</text>`);
    }
    if (bar.value == null) {
      // A measurement that's missing reads the same whether the tool can't run the app or the
      // series wasn't run: an empty row looks like a figure that failed to draw.
      out.push(`<text class="na" x="${plotX}" y="${cy + 4}">${esc(bar.na || 'n/a')}</text>`);
      continue;
    }
    const x1 = x(bar.value);
    const top = cy - BAR_H / 2;
    const w = Math.max(x1 - plotX, 1);
    const cls = `bar ${emphasized(bar) ? 'bar--plugin' : 'bar--other'}`;
    const d = barPath(plotX, plotX + w, top, BAR_H);
    const tip = bar.tooltip ? `<title>${esc(bar.tooltip)}</title>` : '';
    out.push(`<path class="${cls}" d="${d}">${tip}</path>`);
    if (bar.min != null) out.push(`<circle class="marker" cx="${x(bar.min).toFixed(1)}" cy="${cy}" r="3.5"><title>fastest: ${esc(fmt(bar.min))}</title></circle>`);
    const suffix = bar.suffix ? `<tspan class="suffix">${esc(bar.suffix)}</tspan>` : '';
    const ratio = bar.ratio ? `<tspan class="times" dx="8">${bar.ratio}<title>${bar.ratio.slice(0, -1)} times the plugin's</title></tspan>` : '';
    out.push(`<text class="value" x="${(x1 + VALUE_GAP).toFixed(1)}" y="${cy + 4}">${esc(bar.text)}${suffix}${ratio}</text>`);
  }

  const style = `
    text{font-family:${FONT};font-size:13px;fill:var(--color-text)}
    .panel{font-weight:600;fill:var(--color-text-heading)}
    .tick{font-size:12px;fill:var(--color-text-muted);font-variant-numeric:tabular-nums}
    .note{font-size:11px;fill:var(--color-text-muted)}
    .value{font-variant-numeric:tabular-nums}
    .suffix,.na,.times{fill:var(--color-text-muted)}
    .warn{fill:var(--color-warning-600)}
    .grid{stroke:var(--color-border);stroke-width:1;shape-rendering:crispEdges}
    .bar--plugin{fill:var(--color-brand)}
    .bar--other{fill:var(--color-neutral-400)}
    .marker{fill:var(--color-surface);stroke:var(--color-text-heading);stroke-width:1.5}
  `.replace(/\s+/g, ' ').trim();
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(spec.title)}"><style>${style}</style>${out.join('')}</svg>\n`;
}

/**
 * The at-a-glance figure that opens a benchmark page: a row per metric, and in it one bar per tool,
 * one under the other from the same left edge, so how much shorter the plugin's is can be seen
 * before a number is read. Each metric has its own scale, so a time and a memory can share the
 * figure, and the longest bar of every metric is the same length. Each bar's median is at its tip,
 * and a last column has how many times the plugin's number is below the baseline tool's. Lower is
 * better on every row.
 *
 * Two tools are told apart by color, with a legend over each panel. With more, gray only says "not
 * the plugin", so every bar has its tool's name in a column of its own.
 * @param {{
 *   title: string,
 *   columns: {id: string, label: string, emphasis?: boolean, warn?: string}[],
 *   ratio: {of: string, to: string, label: string},
 *   panels: {title?: string, labels?: Record<string, string>, rows: {label: string, unit: 'time'|'memory', cells: Record<string, {value?: number, suffix?: string, na?: string, tooltip?: string, env?: object}>}[]}[],
 * }} spec
 */
function glance(spec) {
  const RATIO = 60; // the last column: the factor and the word under it
  const HEAD = 26; // the line over a panel's rows: the legend, and what the factor is against
  const PITCH = 18; // from one bar to the next in a metric
  const BAR = 12;
  const PAD = 5; // over a metric's first bar and under its last
  const rows = spec.panels.flatMap((p) => p.rows);
  const envs = (list) => list.flatMap((r) => Object.values(r.cells).map((c) => c.env));
  const named = spec.columns.length > 2;
  const toolLabel = (panel, c) => plain(panel.labels?.[c.id] ?? c.label);
  const TOOL = named ? Math.ceil(Math.max(...spec.panels.flatMap((p) => spec.columns.map((c) => textWidth(toolLabel(p, c), 13, c.emphasis) + (c.warn ? 18 : 0))))) + 12 : 0;
  // A metric with a named bar per tool is at least three lines tall, so a label that needs it takes
  // two and leaves the width to the bars.
  const widest = (ls) => Math.max(...ls.map((l) => textWidth(l)));
  const halves = (label) => {
    const words = label.split(' ');
    if (words.length < 2) return [label];
    const splits = words.slice(1).map((_, i) => [words.slice(0, i + 1).join(' '), words.slice(i + 1).join(' ')]);
    return splits.reduce((best, s) => (widest(s) < widest(best) ? s : best));
  };
  const LABEL = Math.ceil(Math.max(...rows.map((r) => widest(named ? halves(r.label) : [r.label])))) + 12;
  const lines = (label) => (textWidth(label) + 12 <= LABEL ? [label] : halves(label));
  const plotX = LABEL + TOOL;
  // One length for the longest bar of every metric: the longest at which each bar's value still
  // ends before the last column.
  for (const row of rows) {
    const fmt = row.unit === 'memory' ? mem : time;
    row.max = Math.max(...Object.values(row.cells).map((c) => c.value ?? 0), 1);
    for (const cell of Object.values(row.cells)) {
      cell.text = cell.value == null ? '' : fmt(cell.value);
      cell.width = textWidth(cell.text + (cell.suffix ? `, ${cell.suffix}` : ''));
    }
  }
  const room = W - RATIO - plotX - VALUE_GAP - 4;
  const plotW = Math.min(room - 40, ...rows.flatMap((r) => Object.values(r.cells).filter((c) => c.value).map((c) => (room - c.width) / (c.value / r.max))));
  // Each app ran on its own machine when the panels' CPUs differ, so each panel names its own.
  const cpus = spec.panels.map((p) => distinct(envs(p.rows)).map(cpu));
  const ownCpu = distinct(cpus.flat()).length > 1;
  const out = [];
  let y = 0;
  spec.panels.forEach((panel, p) => {
    if (panel.title) {
      out.push(`<text class="panel" x="0" y="${y + 18}">${esc(panel.title)}</text>`);
      if (ownCpu && cpus[p].length) out.push(`<text class="sub" x="${W}" y="${y + 18}" text-anchor="end">${esc(distinct(cpus[p]).join(' and '))}</text>`);
      y += 28;
    }
    if (!named) {
      let lx = plotX;
      for (const c of spec.columns) {
        out.push(`<rect class="bar ${c.emphasis ? 'bar--plugin' : 'bar--other'}" x="${lx}" y="${y + 5}" width="12" height="12" rx="2"/>`);
        out.push(`<text class="label${c.emphasis ? ' label--plugin' : ''}" x="${lx + 17}" y="${y + 16}">${esc(toolLabel(panel, c))}</text>`);
        lx += 17 + Math.ceil(textWidth(toolLabel(panel, c), 13, c.emphasis)) + 16;
      }
    }
    out.push(`<text class="head" x="${W}" y="${y + 16}" text-anchor="end">${esc(spec.ratio.label)}</text>`);
    y += HEAD;
    for (const row of panel.rows) {
      out.push(`<line class="grid" x1="0" x2="${W}" y1="${y}" y2="${y}"/>`);
      lines(row.label).forEach((line, i) => out.push(`<text class="label" x="0" y="${y + PAD + PITCH / 2 + 4 + i * PITCH}">${esc(line)}</text>`));
      spec.columns.forEach((col, i) => {
        const cy = y + PAD + i * PITCH + PITCH / 2;
        const cell = row.cells[col.id] ?? {};
        if (named) {
          const warn = col.warn ? ` <tspan class="warn">${WARN}<title>${esc(col.warn)}</title></tspan>` : '';
          out.push(`<text class="label${col.emphasis ? ' label--plugin' : ''}" x="${LABEL}" y="${cy + 4}">${esc(toolLabel(panel, col))}${warn}</text>`);
        }
        if (cell.value == null) {
          out.push(`<text class="na" x="${plotX}" y="${cy + 4}">${esc(cell.na || 'n/a')}</text>`);
          return;
        }
        const tip = cell.tooltip ? `<title>${esc(cell.tooltip)}</title>` : '';
        const x1 = plotX + Math.max((cell.value / row.max) * plotW, 2);
        out.push(`<path class="bar ${col.emphasis ? 'bar--plugin' : 'bar--other'}" d="${barPath(plotX, x1, cy - BAR / 2, BAR)}">${tip}</path>`);
        const suffix = cell.suffix ? `<tspan class="suffix">, ${esc(cell.suffix)}</tspan>` : '';
        out.push(`<text class="value${col.emphasis ? ' value--plugin' : ''}" x="${(x1 + VALUE_GAP).toFixed(1)}" y="${cy + 4}">${esc(cell.text)}${suffix}${tip}</text>`);
      });
      // The factor sits beside the two bars it divides: the plugin's and the baseline's.
      const of = row.cells[spec.ratio.of]?.value;
      const to = row.cells[spec.ratio.to]?.value;
      if (of && to) {
        // Below 1 the plugin is behind: say so, as the inverse, rather than "0.6× faster".
        const ahead = to >= of;
        const word = row.unit === 'memory' ? (ahead ? 'less' : 'more') : ahead ? 'faster' : 'slower';
        out.push(`<text class="ratio" x="${W}" y="${y + PAD + 16}" text-anchor="end">${times(ahead ? to / of : of / to)}</text>`);
        out.push(`<text class="sub" x="${W}" y="${y + PAD + 30}" text-anchor="end">${word}</text>`);
      } else {
        out.push(`<text class="na" x="${W}" y="${y + PAD + PITCH / 2 + 4}" text-anchor="end">n/a</text>`);
      }
      y += 2 * PAD + spec.columns.length * PITCH;
    }
    out.push(`<line class="grid" x1="0" x2="${W}" y1="${y}" y2="${y}"/>`);
    y += 20;
  });
  // Under the rows: how to read them, then where their numbers come from.
  const notes = [...wrapParts(['Each metric has its own scale', 'shorter is better'], W), ...wrapParts(provenance(envs(rows)), W)];
  y -= 6;
  notes.forEach((line, i) => out.push(`<text class="sub" x="0" y="${y + i * NOTE_H + 10}">${esc(line)}</text>`));
  const H = y + notes.length * NOTE_H;
  const style = `
    text{font-family:${FONT};font-size:13px;fill:var(--color-text)}
    .panel{font-weight:600;fill:var(--color-text-heading)}
    .head{font-weight:600;fill:var(--color-text-heading)}
    .label--plugin,.value--plugin{font-weight:600;fill:var(--color-text-heading)}
    .value{font-variant-numeric:tabular-nums}
    .sub{font-size:11px;fill:var(--color-text-muted)}
    .suffix,.na{fill:var(--color-text-muted)}
    .warn{fill:var(--color-warning-600)}
    .ratio{font-weight:700;font-size:17px;fill:var(--color-brand);font-variant-numeric:tabular-nums}
    .grid{stroke:var(--color-border);stroke-width:1;shape-rendering:crispEdges}
    .bar--plugin{fill:var(--color-brand)}
    .bar--other{fill:var(--color-neutral-400)}
  `.replace(/\s+/g, ' ').trim();
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${esc(spec.title)}"><style>${style}</style>${out.join('')}</svg>\n`;
}

function write(name, spec, draw = figure) {
  const file = path.join(args.out, `${name}.svg`);
  fs.writeFileSync(file, draw(spec));
  console.log(`wrote ${path.relative(process.cwd(), file)}`);
}

// --- what each figure shows ----------------------------------------------------------------

/** A bar from a start, edit or build record: its median, noise and, for an edit, the fastest. */
function barFrom(r, key, series, {min = false, mode = false} = {}) {
  if (!r) return {series, na: ''};
  if (r.unsupported) return {series, na: 'n/a'};
  if (!r.ok || !r[key]) return {series, na: 'failed'};
  const s = r[key];
  const fmtValue = key.startsWith('memory') ? mem : time;
  return {
    series,
    value: s.median,
    noise: s.madPct,
    min: min ? s.min : undefined,
    suffix: mode && r.mode && r.mode !== 'in-place' ? `, ${r.mode}` : undefined,
    env: r.env,
    tooltip: `${plain(TOOL_LABEL[r.tool] ?? r.toolLabel)}: median ${fmtValue(s.median)} of ${s.n}, fastest ${fmtValue(s.min)}, slowest ${fmtValue(s.max)}`,
  };
}

/** A bar from a build record's output: the gzipped size of all its JavaScript, or of the initial part. */
function sizeBar(r, part, series) {
  if (!r) return {series, na: ''};
  if (r.unsupported) return {series, na: 'n/a'};
  if (!r.ok || !r.sizes) return {series, na: 'failed'};
  const {js} = r.sizes[part];
  return {
    series,
    value: js.gzip,
    env: r.env,
    tooltip: `${plain(TOOL_LABEL[r.tool] ?? r.toolLabel)}: ${kb(js.gzip)} gzipped, ${kb(js.raw)} raw, ${js.files} file${js.files === 1 ? '' : 's'}`,
  };
}

if (args.generated) {
  const R = loadResults(args.generated.split(','));
  const apps = R.apps.filter((a) => R.appLabel[a] !== undefined);
  const panelTitle = (a) => `${R.appLabel[a]} components`;
  const tools = ['ngp', 'cli', 'analog', 'oxc'];
  const series = tools.map((t) => ({id: t, label: TOOL_LABEL[t], emphasis: t === 'ngp'}));
  const byTool = (metric, key, opts, extraTools = []) => ({
    series: [...series, ...extraTools.map((t) => ({id: t, label: TOOL_LABEL[t], emphasis: t === 'ngp'}))],
    panels: apps.map((a) => ({
      title: panelTitle(a),
      groups: [...tools, ...extraTools].map((t) => ({label: TOOL_LABEL[t], warn: EXPERIMENTAL[t], bars: [barFrom(R.get(a, t, metric), key, t, opts)]})),
    })),
  });
  // One bar per tool, so the legend is the row labels: a single series for the renderer.
  const single = (spec) => ({...spec, series: [{id: 'ngp', label: 'vite-plugin-ngp', emphasis: true}]});
  write('dev-cold', {title: 'Dev server cold start to first contentful paint, by tool and app size', unit: 'time', ...single(byTool('dev-cold', 'fcp'))});
  write('dev-warm', {title: 'Dev server restart to first contentful paint, by tool and app size', unit: 'time', ...single(byTool('dev-warm', 'fcp'))});
  write('edit-template', {title: 'Template edit to DOM, by tool and app size', unit: 'time', marker: 'fastest edit', ...single(byTool('edit-template', 'latency', {min: true, mode: true}))});
  write('edit-ts', {title: '.ts edit to DOM, by tool and app size', unit: 'time', marker: 'fastest edit', ...single(byTool('edit-ts', 'latency', {min: true}))});
  const build = byTool('build', 'time', {}, R.tools.includes('ngp-notc') ? ['ngp-notc'] : []);
  // The no-type-check variant sits under the plugin's row, not at the end.
  for (const p of build.panels) {
    const i = p.groups.findIndex((g) => g.bars[0].series === 'ngp-notc');
    if (i > 0) p.groups.splice(1, 0, ...p.groups.splice(i, 1));
  }
  // Matched builds: one panel of type-checked builds and one without, per app the run measured.
  // Every plugin variant's bar is the plugin's color.
  const B = args.builds ? loadResults(args.builds.split(',')) : null;
  const MATCHED = [
    ['Type-checked', ['ngp-tsrs-nocache', 'cli', 'analog-tc']],
    ['Without type-checking', ['ngp-nocache', 'analog', 'oxc']],
  ];
  // The panel's title says whether the build type-checked, and the page says the plugin's cache was
  // off, so the rows only name the tool.
  const MATCHED_LABEL = {'ngp-tsrs-nocache': 'vite-plugin-ngp', 'ngp-nocache': 'vite-plugin-ngp', 'analog-tc': 'Analog'};
  const matched = (metric, key) => ({
    series: [{id: 'ngp', label: 'vite-plugin-ngp', emphasis: true}],
    panels: B.apps.flatMap((a) =>
      MATCHED.map(([title, ts]) => ({
        title: `${title}, ${R.appLabel[a] ?? B.appLabel[a]} components`,
        groups: ts.map((t) => ({label: MATCHED_LABEL[t] ?? TOOL_LABEL[t], warn: EXPERIMENTAL[t], bars: [barFrom(B.get(a, t, metric), key, t.startsWith('ngp') ? 'ngp' : t)]})),
      })),
    ),
  });
  if (B) write('build', {title: 'Production build time: type-checked, and without type-checking', unit: 'time', ...matched('build', 'time')});
  else write('build', {title: 'Production build time, by tool and app size', unit: 'time', ...single(build)});
  const sizes = (part) => ({
    series,
    panels: apps.map((a) => ({title: panelTitle(a), groups: tools.map((t) => ({label: TOOL_LABEL[t], warn: EXPERIMENTAL[t], bars: [sizeBar(R.get(a, t, 'build'), part, t)]}))})),
  });
  write('bundle', {title: 'All the JavaScript a production build writes, gzipped, by tool and app size', unit: 'size', ...single(sizes('total'))});
  write('bundle-initial', {title: 'The initial JavaScript a production build writes, gzipped, by tool and app size', unit: 'size', ...single(sizes('initial'))});
  // The page's opening table: the largest app, where the differences are largest and most
  // relevant to the reader deciding, every row the median its section's table lists.
  const big = 'standalone-5000-s1';
  const cell = (t, metric, key, opts, from = R) => {
    const b = barFrom(from.get(big, t, metric), key, t, opts);
    return {value: b.value, suffix: b.suffix?.replace(/^, /, ''), na: b.na || undefined, tooltip: b.tooltip, env: b.env};
  };
  const glanceTools = tools.map((t) => ({id: t, label: t === 'cli' ? 'Angular CLI' : TOOL_LABEL[t], emphasis: t === 'ngp', warn: EXPERIMENTAL[t]}));
  const glanceRow = (label, unit, metric, key, opts) => ({label, unit, cells: Object.fromEntries(tools.map((t) => [t, cell(t, metric, key, opts)]))});
  // A matched build row: which tool fills each column, or why none does.
  const buildRow = (label, columns) => ({
    label,
    unit: 'time',
    cells: Object.fromEntries(tools.map((t) => [t, typeof columns[t] === 'string' ? cell(columns[t], 'build', 'time', {}, B) : columns[t]])),
  });
  const buildRows = B
    ? [
        buildRow('Build, type-checked', {ngp: 'ngp-tsrs-nocache', cli: 'cli', analog: 'analog-tc', oxc: {na: "doesn't type-check"}}),
        buildRow('Build, no type-check', {ngp: 'ngp-nocache', cli: {na: "can't skip it"}, analog: 'analog', oxc: 'oxc'}),
      ]
    : [glanceRow('Production build', 'time', 'build', 'time')];
  write(
    'glance',
    {
      title: `At a glance, ${R.appLabel[big]} components: medians per tool, and how many times lower the plugin's are than the Angular CLI's`,
      columns: glanceTools,
      ratio: {of: 'ngp', to: 'cli', label: 'vs CLI'},
      panels: [
        {
          rows: [
            glanceRow('Cold start', 'time', 'dev-cold', 'fcp'),
            glanceRow('Restart', 'time', 'dev-warm', 'fcp'),
            glanceRow('Template edit', 'time', 'edit-template', 'latency', {mode: true}),
            ...buildRows,
            ...([...R.latest.values()].some((r) => r.memorySettled) ? [glanceRow('Dev server memory', 'memory', 'dev-warm', 'memorySettled')] : []),
          ],
        },
      ],
    },
    glance,
  );
  if ([...R.latest.values()].some((r) => r.memorySettled)) {
    write('memory-dev', {title: 'Dev server memory after a restart, once the page has rendered, by tool and app size', unit: 'memory', ...single(byTool('dev-warm', 'memorySettled'))});
    if (B) write('memory-build', {title: 'Peak memory of a production build: type-checked, and without type-checking', unit: 'memory', ...matched('build', 'memoryPeak')});
    else write('memory-build', {title: 'Peak memory of a production build, by tool and app size', unit: 'memory', ...single(byTool('build', 'memoryPeak'))});
  }
}

if (args.real) {
  const loaded = loadResults(args.real.split(','));
  // Comparisons left out though both sides ran. Bitwarden's template edit ran with the plugin's
  // HMR off over a plugin bug, so it measures a reload against webpack's reload, not the plugin's
  // edit path.
  const LEFT_OUT = new Set(['bitwarden|edit-template']);
  const R = {
    ...loaded,
    get: (a, tool, metric) => (LEFT_OUT.has(`${a}|${metric}`) ? undefined : loaded.get(a, tool, metric)),
    own: (a, metric) => (LEFT_OUT.has(`${a}|${metric}`) ? undefined : loaded.own(a, metric)),
  };
  const series = [
    {id: 'ngp', label: 'vite-plugin-ngp', emphasis: true},
    {id: 'own', label: "the app's own tool"},
  ];
  const pair = (a, metric, key, opts) => [barFrom(R.get(a, 'ngp', metric), key, 'ngp', opts), barFrom(R.own(a, metric), key, 'own', opts)];
  const panels = (groups) => R.apps.map((a) => ({title: R.appLabel[a], groups: groups(a)}));
  const realCell = (r, key, opts) => {
    const b = barFrom(r, key, 'x', opts);
    return {value: b.value, suffix: b.suffix?.replace(/^, /, ''), na: b.na || undefined, tooltip: b.tooltip, env: b.env};
  };
  // A comparison where either side failed or didn't run compares nothing, so the real-app figures
  // leave it out, and an app left with nothing to compare. The Benchmarks page lists what's out.
  const complete = (spec) => ({...spec, panels: spec.panels.map((p) => ({...p, groups: p.groups.filter((g) => g.bars.every((b) => b.value != null))})).filter((p) => p.groups.length)});
  const completeRows = (spec) => ({...spec, panels: spec.panels.map((p) => ({...p, rows: p.rows.filter((r) => Object.values(r.cells).every((c) => c.value != null))})).filter((p) => p.rows.length)});
  const realRow = (a, label, unit, metric, key, opts) => ({
    label,
    unit,
    cells: {ngp: realCell(R.get(a, 'ngp', metric), key, opts), own: realCell(R.own(a, metric), key, opts)},
  });
  write(
    'real-glance',
    completeRows({
      title: "At a glance: medians on each real app, plugin against the app's own tool, and how many times lower the plugin's are",
      columns: [
        {id: 'ngp', label: 'vite-plugin-ngp', emphasis: true},
        {id: 'own', label: "the app's own tool"},
      ],
      ratio: {of: 'ngp', to: 'own', label: 'vs own tool'},
      panels: R.apps.map((a) => ({
        title: R.appLabel[a],
        labels: {own: R.own(a, 'build')?.tool === 'nx' ? 'Nx' : (R.own(a, 'build')?.toolLabel ?? 'Angular CLI')},
        rows: [
          realRow(a, 'Cold start', 'time', 'dev-cold', 'fcp'),
          realRow(a, 'Restart', 'time', 'dev-warm', 'fcp'),
          realRow(a, 'Template edit', 'time', 'edit-template', 'latency', {mode: true}),
          realRow(a, 'Production build', 'time', 'build', 'time'),
          realRow(a, 'Dev server memory', 'memory', 'dev-warm', 'memorySettled'),
          realRow(a, 'Specs, warm', 'time', 'test-warm', 'time'),
        ],
      })),
    }),
    glance,
  );
  write('real-waits', complete({
    title: 'Dev server cold start, restart and production build on the real apps, plugin against the app\'s own tool',
    unit: 'time',
    series,
    panels: panels((a) => [
      {label: 'Cold start', bars: pair(a, 'dev-cold', 'fcp')},
      {label: 'Restart', bars: pair(a, 'dev-warm', 'fcp')},
      {label: 'Production build', bars: pair(a, 'build', 'time')},
    ]),
  }));
  write('real-edits', complete({
    title: 'Template and .ts edit to DOM on the real apps, plugin against the app\'s own tool',
    unit: 'time',
    series,
    marker: 'fastest edit',
    panels: panels((a) => [
      {label: 'Template edit', bars: pair(a, 'edit-template', 'latency', {min: true, mode: true})},
      ...(R.get(a, 'ngp', 'edit-ts')?.unsupported ? [] : [{label: '.ts edit', bars: pair(a, 'edit-ts', 'latency', {min: true, mode: true})}]),
    ]),
  }));
  write('real-bundle', complete({
    title: 'JavaScript a production build writes for the real apps, gzipped: all of it, and the initial part, plugin against the app\'s own tool',
    unit: 'size',
    series,
    panels: panels((a) => [
      {label: 'All JS, gzipped', bars: [sizeBar(R.get(a, 'ngp', 'build'), 'total', 'ngp'), sizeBar(R.own(a, 'build'), 'total', 'own')]},
      {label: 'Initial JS, gzipped', bars: [sizeBar(R.get(a, 'ngp', 'build'), 'initial', 'ngp'), sizeBar(R.own(a, 'build'), 'initial', 'own')]},
    ]),
  }));
  // Only the apps with specs: Kavita's web UI has none.
  const withSpecs = R.apps.filter((a) => !R.get(a, 'ngp', 'test-cold')?.unsupported);
  write('real-specs', complete({
    title: "The app's specs on the real apps: the spec files that pass under both, under the app's own runner and under Vitest with the plugin",
    unit: 'time',
    series: [
      {id: 'ngp', label: 'Vitest with vite-plugin-ngp', emphasis: true},
      {id: 'own', label: "the app's own runner"},
    ],
    panels: withSpecs.map((a) => ({
      title: R.appLabel[a],
      groups: [
        {label: 'All, cold', bars: pair(a, 'test-cold', 'time')},
        {label: 'All, warm', bars: pair(a, 'test-warm', 'time')},
      ],
    })),
  }));
  const editMem = (a, s) => {
    const r = s === 'ngp' ? R.get(a, 'ngp', 'edit-template') : R.own(a, 'edit-template');
    if (!r?.ok || !r.memory) return {series: s, na: r ? 'failed' : ''};
    return {series: s, value: r.memory.afterEdits, tooltip: `${plain(TOOL_LABEL[r.tool] ?? r.toolLabel)}: ${mem(r.memory.afterEdits)} after the edits, peak ${mem(r.memory.peak)} during them`};
  };
  write('real-memory', complete({
    title: 'Resident memory of each tool\'s processes on the real apps: the dev server after a restart and after the edits, and a build\'s peak',
    unit: 'memory',
    series,
    panels: panels((a) => [
      {label: 'Dev server, restarted', bars: pair(a, 'dev-warm', 'memorySettled')},
      {label: 'Dev server, after edits', bars: [editMem(a, 'ngp'), editMem(a, 'own')]},
      {label: 'Production build, peak', bars: pair(a, 'build', 'memoryPeak')},
    ]),
  }));
}
