// The diagram viewer around the figures of a document: opening size, zoom by button, key and Ctrl with the wheel, a plain
// wheel that still scrolls the page, dragging that is not a click, full screen with its Esc order, a small figure left
// alone, both themes, and the helpers that clean and save a drawing, tried with hostile input. Relies on the sample
// project built by 02-pipeline.
import { test, expect, type Page } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { api, E2E, getJson, KEY, stateFile } from './helpers.ts';

test.use({ storageState: stateFile('author') });

interface Doc { blocks: { t: string }[] }
/** Open a document and wait until each of its figures sits in a measured viewer. Returns how many there are. */
async function openDoc(page: Page, type: string): Promise<number> {
  const doc = await getJson<Doc>(await api('author'), `/api/projects/${KEY}/documents/${type}`);
  const n = doc.blocks.filter((b) => b.t === 'mermaid').length;
  await page.goto(`/#/p/${KEY}/documents/${type}`);
  await expect(page.locator('.doc-figure .dv[data-layout-ready]')).toHaveCount(n, { timeout: 30_000 });
  return n;
}
const pose = (page: Page, i: number) => page.locator('.dv').nth(i).evaluate((el) => {
  const v = el.querySelector<HTMLElement>('.dv-view')!, s = el.querySelector<HTMLElement>('.dv-stage')!;
  return {
    scale: Number((el as HTMLElement).dataset.scale), exact: Number(v.style.getPropertyValue('--dv-scale')), x: parseFloat(v.style.getPropertyValue('--dv-x')), y: parseFloat(v.style.getPropertyValue('--dv-y')),
    w: v.clientWidth, h: v.clientHeight, cw: s.offsetWidth, ch: s.offsetHeight, scrolled: v.scrollTop + v.scrollLeft,
  };
});
/** The first figure whose drawing is taller than its view. */
async function tallOne(page: Page, n: number): Promise<number> {
  for (let i = 0; i < n; i++) { const p = await pose(page, i); if (p.ch * p.scale > p.h + 200) return i; }
  return -1;
}
const scrollTop = (page: Page) => page.locator('.work-scroll').evaluate((e) => e.scrollTop);

for (const width of [1024, 1440, 2500]) {
  test(`every figure opens at a readable size at ${width} wide`, async ({ page }) => {
    await page.setViewportSize({ width, height: 900 });
    const n = await openDoc(page, 'process-flows');
    expect(n).toBeGreaterThan(3);
    for (let i = 0; i < n; i++) {
      const p = await pose(page, i);
      expect(p.scale).toBeGreaterThanOrEqual(0.75);
      expect(p.scale).toBeLessThanOrEqual(1);
      expect(p.h).toBeLessThanOrEqual(520);
      expect(p.y).toBe(8); // the top of the drawing
      const words = page.locator('.dv').nth(i).locator('.dv-words');
      const all = p.cw * p.exact <= p.w + 1 && p.ch * p.exact + 16 <= p.h + 1;
      await expect(words).toHaveText(all ? '' : 'Part of the diagram is shown');
    }
    // documents have their own exports, and a compact viewer has no minimap
    await expect(page.locator('.dv').getByRole('button', { name: /download/i })).toHaveCount(0);
    await expect(page.locator('.dv-minimap')).toHaveCount(0);
  });
}

test('zoom, pan and the page wheel', async ({ page }) => {
  const i = await tallOne(page, await openDoc(page, 'process-flows'));
  test.skip(i < 0, 'The sample has no figure taller than its view.');
  const dv = page.locator('.dv').nth(i), view = dv.locator('.dv-view');
  await view.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  const start = await pose(page, i);

  // buttons
  await dv.getByRole('button', { name: 'Zoom in' }).click();
  await expect.poll(async () => (await pose(page, i)).scale).toBeCloseTo(start.scale * 1.25, 1);
  await dv.getByRole('button', { name: 'Whole' }).click();
  await expect.poll(async () => { const p = await pose(page, i); return p.ch * p.scale + 16 <= p.h + 12 && p.cw * p.scale <= p.w + 12; }).toBe(true);
  await dv.getByRole('button', { name: 'Fit' }).click();
  await expect.poll(async () => (await pose(page, i)).scale).toBe(start.scale);
  await expect.poll(async () => (await pose(page, i)).y).toBe(start.y);

  // a plain wheel scrolls the page and leaves the drawing alone
  const box = (await view.boundingBox())!;
  const cx = Math.round(box.x + box.width / 2), cy = Math.round(box.y + box.height / 2);
  await page.mouse.move(cx, cy);
  const top = await scrollTop(page);
  await page.mouse.wheel(0, 120);
  await expect.poll(() => scrollTop(page)).toBeGreaterThan(top + 60);
  expect(await pose(page, i)).toEqual(start);

  // Ctrl and the wheel zooms, around the pointer, and the page stays
  await view.evaluate((e) => e.scrollIntoView({ block: 'center' }));
  const held = await scrollTop(page);
  const b2 = (await view.boundingBox())!;
  const px = b2.width / 2, py = b2.height / 2;
  await page.mouse.move(b2.x + px, b2.y + py);
  await page.keyboard.down('Control');
  await page.mouse.wheel(0, -100);
  await page.keyboard.up('Control');
  await expect.poll(async () => (await pose(page, i)).scale).toBeGreaterThan(start.scale * 1.2);
  const z = await pose(page, i);
  expect(Math.abs((py - z.y) / z.scale - (py - start.y) / start.scale)).toBeLessThan(8);
  expect(await scrollTop(page)).toBe(held);

  // dragging moves the drawing and is not a click: nothing is selected and no trace opens
  const selected = await page.locator('.blk-selected').count();
  await page.mouse.down();
  await page.mouse.move(b2.x + px, b2.y + py - 90, { steps: 6 });
  await page.mouse.up();
  await expect.poll(async () => Math.round((await pose(page, i)).y - z.y)).toBe(-90);
  expect(await page.locator('.blk-selected').count()).toBe(selected);
  await expect(page.locator('.lineage')).toHaveCount(0);
  // a click still reaches the document
  await page.waitForTimeout(80);
  await page.mouse.click(b2.x + px, b2.y + py);
  await expect(page.locator('.blk-selected .dv')).toHaveCount(1);
});

test('the keyboard moves and zooms the drawing, and full screen gives it back', async ({ page }) => {
  const i = await tallOne(page, await openDoc(page, 'process-flows'));
  test.skip(i < 0, 'The sample has no figure taller than its view.');
  const dv = page.locator('.dv').nth(i), view = dv.locator('.dv-view');
  await page.evaluate(() => { const w = window as unknown as { leaked: string[] }; w.leaked = []; window.addEventListener('keydown', (e) => w.leaked.push(e.key)); });
  // reached by Tab from the toolbar, so the hint shows
  await dv.getByRole('button', { name: 'Full screen' }).focus();
  await page.keyboard.press('Tab');
  await expect(view).toBeFocused();
  expect((await dv.locator('.dv-hint').boundingBox())!.width).toBeGreaterThan(100);
  const start = await pose(page, i);
  const keys = async (k: string) => { await page.keyboard.press(k); await page.waitForTimeout(220); return pose(page, i); };
  await page.evaluate(() => { (window as unknown as { leaked: string[] }).leaked = []; });
  expect((await keys('+')).scale).toBeCloseTo(start.scale * 1.25, 1);
  expect((await keys('-')).scale).toBe(start.scale);
  const down = await keys('ArrowDown');
  expect(Math.abs(down.y - (start.y - 60))).toBeLessThan(12);
  const end = await keys('End');
  expect(Math.round(end.y + end.ch * end.scale)).toBeGreaterThan(end.h - 12);
  expect((await keys('Home')).y).toBe(8);
  expect((await keys('Shift+Digit0')).scale).toBeLessThan(start.scale);
  expect((await keys('0')).scale).toBe(start.scale);
  expect(await page.evaluate(() => (window as unknown as { leaked: string[] }).leaked.filter((k) => k !== 'Shift'))).toEqual([]);

  // full screen: over everything, focus inside, page shortcuts asleep, Tab stays in, Esc leaves and the page is where it was
  const place = () => dv.evaluate((e) => [document.querySelector('.work-scroll')!.scrollTop, Math.round(e.getBoundingClientRect().top)]);
  const before = await place();
  await page.keyboard.press('f');
  const full = page.getByRole('dialog', { name: /^Figure \d+/ });
  await expect(full).toBeVisible();
  await expect(full).toContainText(/Figure \d+\./);
  expect(await full.boundingBox()).toEqual({ x: 0, y: 0, width: 1440, height: 900 });
  expect(await page.evaluate(() => [[5, 5], [1435, 5], [5, 895], [1435, 895]].every(([x, y]) => !!document.elementFromPoint(x, y)?.closest('.dv-full')))).toBe(true);
  await expect(view).toBeFocused();
  await page.keyboard.press('[');
  await expect(page.locator('.app.rail-collapsed')).toHaveCount(0);
  for (let k = 0; k < 12; k++) { await page.keyboard.press('Tab'); expect(await page.evaluate(() => !!document.activeElement?.closest('.dv-full'))).toBe(true); }
  // the palette opens above it and takes the first Esc
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog')).toHaveCount(2);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(1);
  await expect(full).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.dv-full')).toHaveCount(0);
  await expect(dv.getByRole('button', { name: 'Full screen' })).toBeFocused();
  expect(await place()).toEqual(before);
});

test('a trace stays open behind full screen and the last Esc clears it', async ({ page }) => {
  await openDoc(page, 'process-flows');
  await page.locator('.paper .trace-target').first().click();
  await expect(page.locator('.lineage')).toBeVisible();
  await page.locator('.dv').last().getByRole('button', { name: 'Full screen' }).click();
  // an item off the trace is dimmed; the layer inside it must not be
  expect(await page.locator('.dv-full').evaluate((e) => { for (let p: Element | null = e; p; p = p.parentElement) if (getComputedStyle(p).opacity !== '1') return false; return true; })).toBe(true);
  await page.locator('.dv-full .dv-view').click({ position: { x: 700, y: 400 } });
  await expect(page.locator('.dv-full')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.dv-full')).toHaveCount(0);
  await expect(page.locator('.lineage')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.lineage')).toHaveCount(0);
});

test('a change of theme draws again and keeps the zoom', async ({ page }) => {
  await openDoc(page, 'hld');
  const dv = page.locator('.dv').first();
  await dv.getByRole('button', { name: 'Zoom in' }).click();
  await page.waitForTimeout(250);
  const before = await pose(page, 0);
  const svg = await dv.locator('.mermaid-box').innerHTML();
  await page.evaluate(() => document.querySelector<HTMLButtonElement>('.topbar button[aria-label*="theme" i]')?.click());
  await expect.poll(async () => (await dv.locator('.mermaid-box').innerHTML()) !== svg).toBe(true);
  expect((await pose(page, 0)).scale).toBe(before.scale);
});

test('a drawing is cleaned and saved safely', async ({ page }) => {
  // No screen here saves a drawing yet, so the helper file is built in memory and served to the page under the app's own
  // address and content policy.
  const vite = await import(pathToFileURL(join(E2E.root, 'web', 'node_modules', 'vite', 'dist', 'node', 'index.js')).href);
  const built = await vite.build({
    configFile: false, root: join(E2E.root, 'web'), base: '/__viewer/', logLevel: 'error', cacheDir: join(process.env.FORGE_E2E_DATA ?? tmpdir(), 'vite'),
    resolve: { alias: { '@shared': join(E2E.root, 'shared') } },
    build: { write: false, outDir: join(process.env.FORGE_E2E_DATA ?? tmpdir(), 'viewer-build'), emptyOutDir: false, minify: false, chunkSizeWarningLimit: 9000, rollupOptions: { input: { x: join(E2E.root, 'web', 'src', 'components', 'viewer', 'export.ts') }, preserveEntrySignatures: 'strict', output: { entryFileNames: '[name].js' } } },
  });
  const files = new Map<string, string | Uint8Array>();
  for (const f of (Array.isArray(built) ? built[0] : built).output) files.set(f.fileName, f.type === 'chunk' ? f.code : f.source);
  await page.route('**/__viewer/**', (r) => {
    const name = new URL(r.request().url()).pathname.replace('/__viewer/', '');
    const body = files.get(name);
    if (body === undefined) return r.fulfill({ status: 404 });
    return r.fulfill({ body: typeof body === 'string' ? body : Buffer.from(body), contentType: name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'font/woff2' });
  });
  const outside: string[] = [];
  page.on('request', (r) => { if (!r.url().startsWith('http://localhost:') && !/^(blob|data):/.test(r.url())) outside.push(r.url()); });
  await page.goto(`/#/p/${KEY}/documents`);

  const r = await page.evaluate(async () => {
    const path = '/__viewer/x.js';
    const ex = await import(path);
    const w = window as unknown as { hit: number };
    w.hit = 0;
    const evil = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 100" onload="hit=1"><script>hit=1</script>
      <foreignObject width="50" height="50"><body xmlns="http://www.w3.org/1999/xhtml"><img src="x" onerror="hit=1"/></body></foreignObject>
      <a href="javascript:hit=1"><text>linked</text></a><a xlink:href="http://evil.test"><text>linked</text></a>
      <g onclick="hit=1" onMouseOver="hit=1"><rect width="9" height="9" style="fill:url(http://evil.test/p)"/><rect width="9" height="9" fill="u\\72l(http://evil.test/q)"/><rect id="ok" width="9" height="9" fill="url(#g)"/></g>
      <style>@import "http://evil.test/b.css";</style><style>.a{background:url(http://evil.test/c)}</style><style>.fine{fill:#fff}</style>
      <use href="http://evil.test/u.svg#x"/><use xlink:href="#ok"/><image href="http://evil.test/i.png"/><image xlink:href="data:image/png;base64,AA"/>
      <animate attributeName="href" to="javascript:hit=1"/><set attributeName="onclick" to="hit=1"/><iframe src="http://evil.test"/>
      <defs><linearGradient id="g"><stop offset="0" stop-color="red"/></linearGradient></defs><text>kept &lt;script&gt; words</text></svg>`;
    const show = async (svg: string) => { const d = document.createElement('div'); d.innerHTML = svg; document.body.append(d); await new Promise((ok) => setTimeout(ok, 200)); d.remove(); };
    const clean: string = ex.sanitizeSvg(evil);
    await show(clean);
    const flow = 'flowchart TB\n a(["Start"]) --> b{{"Is <b>the file</b> complete? javascript:alert(1)"}}\n b -- Yes --> c["Load <img src=x onerror=hit=1> it"]\n c --> c\n click a href "http://evil.test/"';
    const m: { svg: string; width: number; height: number } = await ex.mermaidExportSvg(flow, ['Project Demo (DEMO)', 'For internal use <only> & "marked"']);
    await show(m.svg);
    const png: Blob = await ex.svgToPng(m.svg, m.width, m.height);
    const head = Array.from(new Uint8Array(await png.slice(0, 8).arrayBuffer()));
    const bmp = await createImageBitmap(png);
    const words = async (f: () => Promise<unknown>) => { try { await f(); return ''; } catch (e) { return (e as Error).message; } };
    const doc = new DOMParser().parseFromString(m.svg, 'image/svg+xml');
    return {
      // control characters, written out or as a reference in a text only the forgiving reader takes
      control: ['<text id="a\u0007b">be\u0007ll</text>', '<text id="a&#7;b">be&#7;ll</text>', '<text id="ab">be&#xFFFF;ll<br></text>'].map((t) => {
        const out: string = ex.sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg">${t}</svg>`);
        const x = new DOMParser().parseFromString(out, 'image/svg+xml');
        return [x.getElementsByTagName('parsererror').length, x.querySelector('text')?.id, x.querySelector('text')?.textContent];
      }),
      unsound: await words(async () => ex.checkSvg('<svg xmlns="http://www.w3.org/2000/svg"><text>\u0007</text></svg>')),
      sound: await words(async () => ex.checkSvg(m.svg)),
      long: await words(() => ex.mermaidExportSvg(`flowchart TB\n a["${'long words '.repeat(5000)}"]`, [])),
      clean, hit: w.hit, svg: m.svg.replace(/base64,[A-Za-z0-9+/=]+/g, 'base64,'), w: m.width, h: m.height, head, size: png.size, bmp: [bmp.width, bmp.height],
      names: [...new Set(Array.from(doc.querySelectorAll('*'), (e) => e.localName))], text: Array.from(doc.querySelectorAll('text'), (e) => e.textContent).join(' | '),
      big: await words(() => ex.svgToPng(m.svg, 17_000, 100)), broken: await words(() => ex.svgToPng('<svg', 100, 100)), nonsense: await words(async () => ex.sanitizeSvg('no drawing')),
    };
  });
  const bad = /<script|foreignObject|<a[\s>]|<image|<use|<iframe|<animate|<set|evil\.test|\son\w+=|href=|@import/i;
  expect(r.clean).not.toMatch(bad);
  expect(r.clean).not.toContain('linked');
  expect(r.clean).toContain('kept &lt;script&gt; words');
  expect(r.clean).toContain('url(#g)');
  expect(r.clean).toContain('.fine{fill:#fff}');
  expect(r.svg).not.toMatch(bad);
  expect(r.hit).toBe(0);
  expect(outside).toEqual([]);

  // the drawing is whole: every step (also the one that had a link), the answer and the footer lines, with the font inside
  for (const t of ['Start', 'complete?', 'Yes', 'Load', 'Project Demo (DEMO)', 'For internal use <only> & "marked"']) expect(r.text).toContain(t);
  expect(r.names).not.toContain('foreignObject');
  expect(r.svg.match(/@font-face/g)).toHaveLength(3);
  expect(r.head).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  expect(r.size).toBeGreaterThan(5_000);
  expect(r.bmp).toEqual([r.w * 2, r.h * 2]);
  expect(r.big).toContain('too large to save as one PNG');
  expect(r.broken).toContain('could not be turned into a PNG');
  expect(r.nonsense).toContain('could not be read');
  expect(r.control).toEqual([[0, 'ab', 'bell'], [0, 'ab', 'bell'], [0, 'ab', 'bell']]);
  expect(r.unsound).toBe('The picture could not be written as a sound SVG file, so nothing was downloaded.');
  expect(r.sound).toBe('');
  expect(r.long).toBe('This drawing is too large to be made, so nothing was downloaded.');
});
