// Builds the Document Forge manual: content.mjs + shots/shots.json + shots/FACTS.md -> manual.html -> Document-Forge-Manual.pdf
//   node docs/manual/build.mjs            strict: fails on a missing screenshot, an unresolved fact, or any page that overflows
//   node docs/manual/build.mjs --draft    allows placeholders for screenshots that are not captured yet (listed at the end)
//   node docs/manual/build.mjs --edition scrum   the short guide: content-scrum.mjs -> Document-Forge-Scrum-Master-Guide.pdf
// Other flags: --html-only (skip the PDF), --downscale (force downscaled image copies), --png <dpi> (also render pages to PNG with poppler)
import { readFileSync, writeFileSync, existsSync, statSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { dirname, join, resolve, relative } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { chromium } from 'playwright';

const HERE = dirname(fileURLToPath(import.meta.url));
const SHOTS = join(HERE, 'shots');
const BUILD = join(HERE, 'build');
const POPPLER = 'C:/poppler-24.08.0/Library/bin';
const MAX_MB = 40;

const argv = process.argv.slice(2);
const edArg = argv.indexOf('--edition');
const EDITION = edArg >= 0 ? argv[edArg + 1] : 'full';
const ED = { full: { content: 'content.mjs', html: 'manual.html', pdf: 'Document-Forge-Manual.pdf', png: 'png' }, scrum: { content: 'content-scrum.mjs', html: 'scrum-guide.html', pdf: 'Document-Forge-Scrum-Master-Guide.pdf', png: 'png-scrum' } }[EDITION];
if (!ED) { console.error(`Unknown edition "${EDITION}": use full or scrum`); process.exit(2); }
const HTML_OUT = join(HERE, ED.html);
const PDF_OUT = join(HERE, ED.pdf);
const DRAFT = argv.includes('--draft');
const HTML_ONLY = argv.includes('--html-only');
const JPEG = argv.includes('--jpeg'); // smaller file for sharing: pictures as high-quality JPEG
let DOWNSCALE = argv.includes('--downscale') || JPEG;
const pngArg = argv.indexOf('--png');
const PNG_DPI = pngArg >= 0 ? Number(argv[pngArg + 1] || 60) : 0;

const problems = [];      // fatal in strict mode
const warnings = [];
const placeholders = [];
const fail = (msg) => { console.error(`\n[manual] FAILED: ${msg}\n`); process.exit(1); };

// ---------- inputs ----------
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function loadShots() {
  const f = join(SHOTS, 'shots.json');
  if (!existsSync(f)) { warnings.push('shots/shots.json does not exist yet'); return []; }
  for (let i = 0; i < 6; i++) {
    try { const v = JSON.parse(readFileSync(f, 'utf8')); if (Array.isArray(v)) return v; if (Array.isArray(v.shots)) return v.shots; throw new Error('not an array'); }
    catch (e) { if (i === 5) fail(`shots/shots.json cannot be read: ${e.message}`); await sleep(700); }
  }
  return [];
}

/** Real width and height from the PNG header; null when the file is missing, not a PNG, or not fully written. */
function pngInfo(file) {
  try {
    const b = readFileSync(file);
    if (b.length < 45 || b.readUInt32BE(0) !== 0x89504e47) return null;
    if (b.subarray(b.length - 8, b.length - 4).toString('latin1') !== 'IEND') return null;
    return { w: b.readUInt32BE(16), h: b.readUInt32BE(20), bytes: b.length };
  } catch { return null; }
}

/** FACTS.md: "key: value" lines (optionally bulleted, key in backticks or bold) and "| key | value |" table rows. */
function loadFacts() {
  const f = join(SHOTS, 'FACTS.md');
  const facts = {};
  if (!existsSync(f)) { warnings.push('shots/FACTS.md does not exist yet'); return facts; }
  for (const raw of readFileSync(f, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    let m = /^[-*]?\s*[`*]*([A-Za-z0-9_.-]+)[`*]*\s*[:=]\s*(.+)$/.exec(line);
    if (!m) { const t = /^\|\s*`?([A-Za-z0-9_.-]+)`?\s*\|\s*([^|]+?)\s*\|/.exec(line); if (t && !/^-+$/.test(t[1])) m = t; }
    if (m) facts[m[1].toLowerCase()] = m[2].trim().replace(/^`|`$/g, '');
  }
  return facts;
}

const content = await import(pathToFileURL(join(HERE, ED.content)).href + `?t=${Date.now()}`);
const { CHAPTERS, PARTS, PAGES, STAGES } = content;
const shotList = await loadShots();
const shotMap = new Map(shotList.map((s) => [s.id, s]));
const FACTS = loadFacts();

// ---------- helpers ----------
const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Content strings are trusted HTML with {{fact}} tokens. */
function fill(s) {
  if (s == null) return '';
  return String(s).replace(/\{\{\s*([A-Za-z0-9_.-]+)\s*\}\}/g, (_, k) => {
    const v = FACTS[k.toLowerCase()];
    if (v == null) { problems.push(`fact "${k}" is not in shots/FACTS.md`); return `<span class="amber">[${esc(k)}?]</span>`; }
    return esc(stripSource(v));
  });
}
/** Drop the trailing "(where it was read)" group, which may itself contain brackets. */
function stripSource(v) {
  v = v.trim();
  if (!v.endsWith(')')) return v;
  let depth = 0;
  for (let i = v.length - 1; i >= 0; i--) {
    if (v[i] === ')') depth++;
    else if (v[i] === '(' && --depth === 0) return v.slice(0, i).trim();
  }
  return v;
}
const usedShots = new Set();
const imgSrc = new Map(); // id -> relative src used in html (filled after optional downscale)

function shotData(id) {
  const s = shotMap.get(id);
  const file = s?.file ?? `${id}.png`;
  const info = pngInfo(join(SHOTS, file));
  return { s, file, info };
}

/** A screenshot in its device frame, with pins. opts: { pins: true|false, frame: true, small, label } */
function shotHtml(id, opts = {}) {
  usedShots.add(id);
  const { s, file, info } = shotData(id);
  const w = info?.w ?? s?.w ?? 2880;
  // crop: show only the top part of a tall picture (only for pictures without pins)
  const h = opts.crop ? Math.round(w * opts.crop) : (info?.h ?? s?.h ?? 1800);
  let inner;
  if (!info) {
    placeholders.push(id);
    inner = `<div class="placeholder" style="aspect-ratio:${w}/${h}"><div>PLACEHOLDER · ${esc(id)}<small>${esc(s?.what ?? 'Planned screenshot, not captured yet')}</small></div></div>`;
  } else {
    const pins = opts.pins === false ? '' : (opts.callouts ?? s?.callouts ?? []).map((c) => {
      const x = Number(c.x), y = Number(c.y);
      if (!(x >= 0 && x <= 100 && y >= 0 && y <= 100)) { problems.push(`${id}: callout ${c.n} is outside the picture (${c.x}, ${c.y})`); return ''; }
      return `<span class="pin${opts.small ? ' sm' : ''}" style="left:${x}%;top:${y}%">${esc(opts.renumber ? opts.renumber(c.n) : c.n)}</span>`;
    }).join('');
    inner = `<img data-shot="${esc(id)}" data-file="${esc(file)}" src="@@IMG:${esc(id)}@@" alt="${esc(s?.what ?? id)}"${opts.crop ? ` style="aspect-ratio:${w}/${h};object-fit:cover;object-position:top"` : ''}>${pins}`;
  }
  const shot = `<div class="shot">${inner}</div>`;
  // fit inside maxW x maxH (mm), keeping the picture's own aspect ratio
  let style = '';
  if (opts.maxW || opts.maxH) {
    const bar = opts.frame === false ? 0 : (opts.inset ? 3.6 : 5.4);
    let wmm = opts.maxW ?? 999;
    if (opts.maxH) wmm = Math.min(wmm, (opts.maxH - bar) * w / h);
    style = ` style="width:${wmm.toFixed(1)}mm;max-width:100%;margin:0 auto"`;
  }
  if (opts.frame === false) return `<div${style}>${shot}</div>`;
  return `<div class="frame"${style}><div class="bar"><i></i><i></i><i></i><span>${esc(opts.label ?? 'Document Forge')}</span></div>${shot}</div>`;
}

/** Numbered notes: content notes win, then the shot's callout notes. */
function notesFor(id, override = {}, offset = 0, compact = false) {
  const s = shotMap.get(id);
  const callouts = s?.callouts ?? [];
  const ns = override.list ?? callouts.map((c) => ({ n: c.n, label: c.label, note: c.note }));
  if (!ns.length) {
    if (!DRAFT) problems.push(`${id}: no notes (shot not captured and no notes in content)`);
    return `<p class="muted" style="font-size:8.5pt">Notes arrive with the screenshot.</p>`;
  }
  const skip = new Set(override.skip ?? []);
  return `<ol class="notes${compact ? ' compact' : ''}">${ns.filter((c) => !skip.has(c.n)).map((c) => {
    const ov = override[c.n] ?? {};
    const label = ov.label ?? c.label, note = ov.note ?? c.note;
    return compact
      ? `<li><span class="n">${c.n + offset}</span><p><b>${fill(label)}.</b> ${fill(note)}</p></li>`
      : `<li><span class="n">${c.n + offset}</span><div><b>${fill(label)}</b><p>${fill(note)}</p></div></li>`;
  }).join('')}</ol>`;
}

function tryHtml(steps, title = 'Try it') {
  if (!steps?.length) return '';
  return `<div class="try"><div class="eyebrow">${esc(title)}</div><ol>${steps.map((x) => `<li>${fill(x)}</li>`).join('')}</ol></div>`;
}

// ---------- chapter metadata ----------
const chapterOf = (n) => CHAPTERS.find((c) => c.n === n);
function eyebrowFor(ch) {
  const c = chapterOf(ch);
  if (!c) return '';
  const parts = [`<span>${esc(c.kicker ?? `Chapter ${c.n}`)}</span>`];
  if (c.stage) { const st = STAGES[c.stage - 1]; parts.push(`<span class="t">Stage ${st.n} · ${esc(st.label)}</span>`); }
  else parts.push(`<span class="t">${esc(c.title)}</span>`);
  return `<div class="eyebrow">${parts.join('<span class="sep">/</span>')}</div>`;
}

// ---------- the thread rail ----------
function railHtml(ch) {
  const c = chapterOf(ch);
  const y0 = 24, y1 = 186, step = (y1 - y0) / 10, X = 11;
  const all = c?.allStages;
  const lit = c?.stage;
  let svg = `<svg viewBox="0 0 18 210" preserveAspectRatio="none" xmlns="http://www.w3.org/2000/svg">`;
  svg += `<line x1="${X}" y1="0" x2="${X}" y2="210" stroke="#56C8C1" stroke-width="${all ? 0.5 : 0.3}" stroke-opacity="${all ? 0.95 : 0.55}"/>`;
  let label = '';
  for (let i = 0; i < 11; i++) {
    const y = y0 + i * step, on = all || lit === i + 1;
    if (on) {
      svg += `<circle cx="${X}" cy="${y}" r="${all ? 1.9 : 3.4}" fill="#56C8C1" fill-opacity=".16"/>`;
      svg += `<circle cx="${X}" cy="${y}" r="${all ? 1.25 : 2.3}" fill="#56C8C1"/>`;
      if (!all) svg += `<text x="${X}" y="${y + 0.95}" text-anchor="middle" font-size="2.6" font-weight="600" fill="#0C121B" font-family="IBM Plex Mono">${i + 1}</text>`;
    } else {
      svg += `<circle cx="${X}" cy="${y}" r="0.95" fill="#0C121B" stroke="#56C8C1" stroke-opacity=".6" stroke-width=".3"/>`;
    }
  }
  svg += `</svg>`;
  if (lit) { const y = y0 + (lit - 1) * step; label = `<span class="lbl" style="bottom:${(210 - y + 5).toFixed(1)}mm">${esc(STAGES[lit - 1].n + ' · ' + STAGES[lit - 1].label)}</span>`; }
  else if (c) label = `<span class="lbl${all ? '' : ' quiet'}" style="top:${y0 + 4}mm;transform:none;writing-mode:vertical-rl">${esc(c.rail ?? c.title)}</span>`;
  return `<div class="rail">${svg}${label}</div>`;
}

const folio = (ch, n) => `<footer class="folio"><span>${esc(content.FOLIO ?? 'Document Forge manual')}</span><span class="c">${esc(chapterOf(ch)?.title ?? '')}</span><span class="r">${n}</span></footer>`;

// ---------- page renderers ----------
const R = {};

R.cover = (p) => `<div class="inner">
  <div class="brand">${LOGO(30)}<b>Document Forge</b></div>
  <div class="meta"><div class="eyebrow">${esc(p.kind ?? 'User manual')}</div><div class="eyebrow">${esc(p.date)}</div><div class="eyebrow amber">Synthetic sample data throughout</div></div>
  <h1>${p.h1 ?? 'Document<br>Forge'}</h1>
  <p class="promise">${fill(p.promise)}</p>
</div>
<div class="art">${content.coverArt()}</div>`;

R.back = (p) => `<div class="inner" style="align-items:center;justify-content:center;text-align:center">
  <div style="width:150mm;height:70mm">${content.backArt()}</div>
  <p style="font:400 17pt/1.4 var(--serif);margin-top:8mm;max-width:190mm">${fill(p.line)}</p>
  <p class="eyebrow" style="margin-top:7mm">Open it at</p>
  <p style="font:500 14pt var(--mono);color:var(--teal);margin-top:2mm">${fill(p.address)}</p>
  <div style="position:absolute;left:0;right:0;bottom:0;display:flex;justify-content:space-between;align-items:center" class="eyebrow"><span style="display:flex;gap:2.4mm;align-items:center">${LOGO(18)} Document Forge</span><span>${esc(p.foot)}</span></div>
</div>`;

R.contents = (p, ctx) => {
  const rows = (part) => part.chapters.map((n) => {
    const c = chapterOf(n), pg = ctx.firstPage.get(n);
    if (pg == null) problems.push(`contents: chapter ${n} has no page`);
    const st = c.stage ? `<span class="st">Stage ${c.stage}</span>` : '';
    return `<div class="toc-row"><span class="k">${String(n).padStart(2, '0')}</span><span class="lead"><span>${esc(c.title)}</span>${st}</span><span class="p">${pg ?? '?'}</span></div>`;
  }).join('');
  const blocks = PARTS.map((pt) => `<div class="toc-part"><div class="ph"><span class="k">${esc(pt.k)}</span><b>${esc(pt.title)}</b></div>${rows(pt)}</div>`);
  const half = Math.ceil(blocks.length / 2);
  const split = p.split ?? half;
  return `<div class="inner"><div class="eyebrow"><span class="t">Contents</span></div><h2 class="title">What is in this manual</h2>
  <div class="cols"><div>${blocks.slice(0, split).join('')}</div><div>${blocks.slice(split).join('')}</div></div></div>`;
};

R.opener = (p, ctx) => {
  const pt = PARTS.find((x) => x.k === p.part);
  const list = pt.chapters.map((n) => { const c = chapterOf(n); return `<li><span class="k">${String(n).padStart(2, '0')}</span><span>${esc(c.title)}</span><span class="p">${ctx.firstPage.get(n) ?? '?'}</span></li>`; }).join('');
  return `<div class="inner">
  <div class="top">
    <div class="big">${esc(p.big)}</div>
    <div><div class="eyebrow"><span class="t">${esc(pt.k)}</span></div><h1>${esc(pt.title)}</h1><p class="why">${fill(p.why)}</p></div>
    <div class="inthis"><div class="eyebrow">In this part</div><ol>${list}</ol></div>
  </div>
  <div class="threadbox">${content.openerThread(p.lit ?? [], p.threadNote)}</div>
</div>`;
};

R.screen = (p) => {
  const head = `<div class="head${p.tryit ? '' : ' solo'}"><div>${eyebrowFor(p.chapter)}<h2 class="title">${fill(p.title)}</h2><p class="lede">${fill(p.lede)}</p></div>${tryHtml(p.tryit)}</div>`;
  const inset = p.inset ? `<div class="inset">${shotHtml(p.inset.shot, { pins: false, inset: true, maxW: 70, maxH: p.inset.maxH ?? 46 })}<div class="cap"><b>${fill(p.inset.title)}</b> · ${fill(p.inset.caption)}</div></div>` : '';
  const w = p.shotWidth ? ` style="grid-template-columns:${p.shotWidth}mm 1fr"` : '';
  return `<div class="inner">${head}<div class="body"${w}><div>${shotHtml(p.shot, { maxW: p.shotWidth ?? 188, maxH: p.maxH ?? 134 })}</div><div class="side">${notesFor(p.shot, p.notes, 0, !!p.compact)}${inset}</div></div>${p.after ? fill(p.after) : ''}</div>`;
};

R.pair = (p) => {
  const head = `<div class="head${p.tryit ? '' : ' solo'}"><div>${eyebrowFor(p.chapter)}<h2 class="title">${fill(p.title)}</h2><p class="lede">${fill(p.lede)}</p></div>${tryHtml(p.tryit)}</div>`;
  const cols = p.cols.map((c) => `<div class="col"><div class="sub"><span class="eyebrow">${fill(c.kicker ?? '')}</span>${fill(c.title)}</div>${shotHtml(c.shot, { small: true, maxW: 125, maxH: c.maxH ?? p.maxH ?? 80, crop: c.crop, label: c.label })}${c.text ? `<p class="coltext">${fill(c.text)}</p>` : notesFor(c.shot, c.notes, 0, true)}</div>`).join('');
  return `<div class="inner">${head}<div class="cols">${cols}</div>${p.after ? fill(p.after) : ''}</div>`;
};

R.stack = (p) => {
  const head = `<div class="head" style="display:grid;grid-template-columns:1fr 86mm;gap:10mm;align-items:end"><div>${eyebrowFor(p.chapter)}<h2 class="title">${fill(p.title)}</h2><p class="lede">${fill(p.lede)}</p></div>${tryHtml(p.tryit)}</div>`;
  const items = p.items.map((it) => `<div style="margin-top:4mm"><div class="sub" style="margin-bottom:2mm"><span class="eyebrow">${fill(it.kicker)}</span> ${fill(it.title)}</div>${shotHtml(it.shot, { small: true, maxW: 259, maxH: it.maxH ?? 60 })}<div style="margin-top:3mm">${notesFor(it.shot, it.notes, 0, true).replace('class="notes compact"', 'class="notes compact" style="display:grid;grid-template-columns:repeat(' + (it.noteCols ?? 3) + ',1fr);gap:1.6mm 8mm"')}</div></div>`).join('');
  return `<div class="inner" style="flex-direction:column">${head}${items}</div>`;
};

R.spot = (p) => {
  if (p.wide) {
    const head = `<div class="head" style="display:grid;grid-template-columns:1fr 86mm;gap:10mm;align-items:end"><div>${eyebrowFor(p.chapter)}<h2 class="title">${fill(p.title)}</h2><p class="lede">${fill(p.lede)}</p></div>${tryHtml(p.tryit)}</div>`;
    return `<div class="inner" style="flex-direction:column${p.tight ? ';gap:0' : ''}">${head}<div style="margin-top:7mm">${shotHtml(p.shot, { maxW: 259, maxH: p.maxH ?? 90 })}</div><div style="margin-top:6mm">${notesFor(p.shot, p.notes, 0, true).replace('class="notes compact"', 'class="notes compact" style="display:grid;grid-template-columns:repeat(' + (p.noteCols ?? 2) + ',1fr);gap:2.6mm 9mm"')}</div>${p.after ? fill(p.after) : ''}</div>`;
  }
  const st = `<div class="stage" style="width:${p.width ?? 160}mm">${shotHtml(p.shot, { frame: p.frame, maxW: p.width ?? 160, maxH: p.maxH ?? 176 })}</div>`;
  const text = `<div class="text">${eyebrowFor(p.chapter)}<h2 class="title" style="margin-top:0">${fill(p.title)}</h2><p class="lede">${fill(p.lede)}</p>${notesFor(p.shot, p.notes)}${tryHtml(p.tryit)}${p.after ? fill(p.after) : ''}</div>`;
  return `<div class="inner">${p.textFirst ? text + st : st + text}</div>`;
};

R.gallery = (p) => {
  const items = p.items.length ? p.items : shotList.filter((x) => (p.from ? x.id.startsWith(p.from) : false)).map((x) => ({ shot: x.id, kicker: x.kicker ?? 'Document', title: x.title, caption: x.what }));
  const figs = items.map((it) => {
    usedShots.add(it.shot);
    const { info, s } = shotData(it.shot);
    if (!info) placeholders.push(it.shot);
    const img = info ? `<img data-shot="${esc(it.shot)}" src="@@IMG:${esc(it.shot)}@@" alt="${esc(s?.what ?? it.shot)}">` : `<div class="placeholder" style="height:100%"><div>PLACEHOLDER<small>${esc(it.shot)}</small></div></div>`;
    return `<figure><div class="thumb${p.dark ? ' dark' : ''}">${img}</div><figcaption><span class="id">${fill(it.kicker ?? '')}</span><b>${fill(it.title ?? s?.title ?? it.shot)}</b>${fill(it.caption ?? '')}</figcaption></figure>`;
  }).join('');
  return `<div class="inner"><div style="display:grid;grid-template-columns:1fr 86mm;gap:10mm;align-items:end"><div>${eyebrowFor(p.chapter)}<h2 class="title">${fill(p.title)}</h2><p class="lede">${fill(p.lede)}</p></div>${tryHtml(p.tryit)}</div>
  <div class="grid" style="grid-template-columns:repeat(${p.cols ?? 4},1fr);grid-template-rows:repeat(${p.rows ?? 2},1fr)">${figs}</div></div>`;
};

R.html = (p, ctx) => `<div class="inner">${p.eyebrow === false ? '' : eyebrowFor(p.chapter)}${p.title ? `<h2 class="title">${fill(p.title)}</h2>` : ''}${p.lede ? `<p class="lede">${fill(p.lede)}</p>` : ''}${fill(typeof p.html === 'function' ? p.html({ shotHtml, notesFor, tryHtml, FACTS, pageOf: ctx.pageOf }) : p.html)}</div>`;

function LOGO(px) {
  return `<svg width="${px}" height="${px}" viewBox="0 0 32 32" aria-hidden="true"><rect width="32" height="32" rx="6" fill="#EEF2F7"/><path d="M9 8h14v3H12.5v4H21v3h-8.5v6H9z" fill="#131E2E"/><path d="M21 21.5h3" stroke="#56C8C1" stroke-width="2.5" stroke-linecap="round"/></svg>`;
}

// ---------- assemble ----------
function assemble() {
  problems.length = 0; placeholders.length = 0; usedShots.clear();
  const firstPage = new Map();
  PAGES.forEach((p, i) => { if (p.chapter != null && !firstPage.has(p.chapter) && p.type !== 'opener') firstPage.set(p.chapter, i + 1); });
  const pageOf = (id) => { const i = PAGES.findIndex((p) => p.id === id); if (i < 0) problems.push(`no page with id "${id}"`); return i + 1; };
  const ctx = { firstPage, pageOf };
  const sections = PAGES.map((p, i) => {
    const r = R[p.type];
    if (!r) fail(`page ${i + 1}: unknown page type "${p.type}"`);
    const body = r(p, ctx);
    const covers = p.type === 'cover' || p.type === 'back';
    const ch = p.chapter ?? p.railChapter;
    return `<section class="page ${p.type === 'spot' ? 'spot' : p.type} ${p.cls ?? ''}" data-n="${i + 1}" data-id="${esc(p.id ?? '')}">${covers ? '' : railHtml(ch)}${body}${covers ? '' : folio(ch, i + 1)}</section>`;
  });
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${esc(content.FOLIO ?? 'Document Forge manual')}</title><link rel="stylesheet" href="manual.css"></head><body>\n${sections.join('\n')}\n</body></html>`;
}

let html = assemble();

// content lint: no em dashes anywhere in the manual text
const text = html.replace(/<[^>]+>/g, ' ');
if (/\u2014/.test(text)) problems.push('the manual text contains an em dash');

// cross-check ids
if (EDITION === 'full') for (const s of shotList) if (!usedShots.has(s.id) && s.id !== '05-flow-marks') warnings.push(`shots.json id "${s.id}" is not placed in the manual`);
for (const id of usedShots) if (!shotMap.has(id)) warnings.push(`"${id}" is used in the manual but not in shots.json`);

// ---------- images: originals, or downscaled copies ----------
async function downscale(browser) {
  mkdirSync(join(BUILD, 'img'), { recursive: true });
  const blank = join(BUILD, 'blank.html');
  writeFileSync(blank, '<!doctype html><html><body style="margin:0;background:#0C121B"></body></html>');
  const page = await browser.newPage({ deviceScaleFactor: 1 });
  await page.goto(pathToFileURL(blank).href);
  let made = 0;
  for (const id of usedShots) {
    const { file, info, s } = shotData(id);
    if (!info) continue;
    const target = s?.kind === 'thumb' ? 1200 : JPEG ? 1440 : 1760;
    if (info.w <= target && !JPEG) { imgSrc.set(id, `shots/${file}`); continue; }
    const out = join(BUILD, 'img', JPEG ? file.replace(/\.png$/, '.jpg') : file);
    const src = join(SHOTS, file);
    if (!existsSync(out) || statSync(out).mtimeMs < statSync(src).mtimeMs) {
      const w = Math.min(target, info.w), h = Math.round(info.h * w / info.w);
      await page.setViewportSize({ width: w, height: Math.min(h, 16000) });
      await page.evaluate(({ url, w, h }) => new Promise((res, rej) => {
        document.body.innerHTML = '';
        const im = new Image(); im.style.cssText = `display:block;width:${w}px;height:${h}px`;
        im.onload = () => res(); im.onerror = () => rej(new Error('image did not load')); im.src = url; document.body.appendChild(im);
      }), { url: pathToFileURL(src).href, w, h });
      await page.locator('img').screenshot(JPEG ? { path: out, type: 'jpeg', quality: 60 } : { path: out, type: 'png' });
      made++;
    }
    imgSrc.set(id, relative(HERE, out).replace(/\\/g, '/'));
  }
  await page.close();
  if (made) console.log(`[manual] downscaled ${made} screenshots into build/img`);
}

function withImages(h) {
  return h.replace(/@@IMG:([^@]+)@@/g, (_, id) => imgSrc.get(id) ?? `shots/${shotData(id).file}`);
}

async function render(browser) {
  writeFileSync(HTML_OUT, withImages(html));
  const page = await browser.newPage({ viewport: { width: 1123, height: 794 } });
  await page.goto(pathToFileURL(HTML_OUT).href, { waitUntil: 'load' });
  await page.emulateMedia({ media: 'print' });
  await page.evaluate(async () => { await document.fonts.ready; await Promise.all(Array.from(document.images).map((i) => i.decode().catch(() => {}))); });
  const report = await page.evaluate(() => {
    const out = [];
    const broken = Array.from(document.images).filter((i) => !i.complete || i.naturalWidth === 0).map((i) => i.getAttribute('src'));
    document.querySelectorAll('.page').forEach((pg) => {
      const n = pg.dataset.n;
      if (pg.scrollHeight > pg.clientHeight + 1 || pg.scrollWidth > pg.clientWidth + 1) out.push(`page ${n}: the page box overflows (${pg.scrollHeight} > ${pg.clientHeight})`);
      const inner = pg.querySelector('.inner');
      if (inner && (inner.scrollHeight > inner.clientHeight + 1)) out.push(`page ${n}: content is ${inner.scrollHeight - inner.clientHeight}px taller than its box`);
      if (inner && (inner.scrollWidth > inner.clientWidth + 1)) out.push(`page ${n}: content is ${inner.scrollWidth - inner.clientWidth}px wider than its box`);
      if (inner) {
        const ib = inner.getBoundingClientRect();
        for (const el of inner.querySelectorAll('*')) {
          const r = el.getBoundingClientRect();
          if (r.height === 0 || getComputedStyle(el).position === 'absolute') continue;
          if (r.bottom > ib.bottom + 1.5) { out.push(`page ${n}: <${el.tagName.toLowerCase()} class="${el.className?.baseVal ?? el.className}"> runs ${Math.round(r.bottom - ib.bottom)}px past the content box`); break; }
        }
      }
    });
    return { out, broken, pages: document.querySelectorAll('.page').length };
  });
  if (report.broken.length) problems.push(`images that did not load: ${report.broken.join(', ')}`);
  report.out.forEach((x) => problems.push(x));
  if (HTML_ONLY) { await page.close(); return report.pages; }
  await page.pdf({ path: PDF_OUT, preferCSSPageSize: true, printBackground: true });
  await page.close();
  return report.pages;
}

const browser = await chromium.launch();
try {
  if (DOWNSCALE) await downscale(browser);
  let pages = await render(browser);
  if (!HTML_ONLY) {
    let mb = statSync(PDF_OUT).size / 1048576;
    if (mb > MAX_MB && !DOWNSCALE) {
      console.log(`[manual] PDF is ${mb.toFixed(1)} MB, over ${MAX_MB} MB: rebuilding with downscaled screenshots`);
      DOWNSCALE = true; await downscale(browser); pages = await render(browser); mb = statSync(PDF_OUT).size / 1048576;
    }
    let pdfPages = null;
    try { const info = execFileSync(join(POPPLER, 'pdfinfo.exe'), [PDF_OUT], { encoding: 'utf8' }); pdfPages = Number(/Pages:\s+(\d+)/.exec(info)?.[1]); } catch { warnings.push('pdfinfo not available: page count not checked'); }
    if (pdfPages != null && pdfPages !== pages) problems.push(`the PDF has ${pdfPages} pages but the manual has ${pages} page sections (a page spilled over)`);
    if (mb > MAX_MB) problems.push(`the PDF is ${mb.toFixed(1)} MB, over ${MAX_MB} MB`);
    console.log(`[manual] ${pages} pages, ${mb.toFixed(1)} MB -> ${PDF_OUT}`);
    if (PNG_DPI) {
      const dir = join(BUILD, ED.png); rmSync(dir, { recursive: true, force: true }); mkdirSync(dir, { recursive: true });
      execFileSync(join(POPPLER, 'pdftoppm.exe'), ['-r', String(PNG_DPI), '-png', PDF_OUT, join(dir, 'p')]);
      console.log(`[manual] page images in ${dir}`);
    }
  }
} finally { await browser.close(); }

for (const w of warnings) console.log(`[manual] note: ${w}`);
const uniqPh = [...new Set(placeholders)];
if (uniqPh.length) {
  console.log(`\n[manual] ${uniqPh.length} placeholder${uniqPh.length === 1 ? '' : 's'} (screenshot not captured yet):\n  ${uniqPh.join('\n  ')}`);
  if (!DRAFT) problems.push(`${uniqPh.length} screenshots are missing (run with --draft to build with placeholders)`);
}
const uniqProblems = [...new Set(problems)];
if (uniqProblems.length) {
  console.error(`\n[manual] ${uniqProblems.length} problem${uniqProblems.length === 1 ? '' : 's'}:\n  ${uniqProblems.join('\n  ')}`);
  if (!DRAFT || uniqProblems.some((p) => /overflow|taller|wider|past the content|spilled|MB|em dash|outside the picture|did not load/.test(p))) fail('see the problems above');
}
console.log('[manual] done');
