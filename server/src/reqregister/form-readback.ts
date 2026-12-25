// Test support for the feature forms: reads a written .docx back the way a person's Word would hold it, without the
// docx library, so the round trip test does not trust the writer. Unzip, parse word/document.xml with values untrimmed
// and untyped, and take the text runs of each paragraph (a tab element is "\t", a line break element "\n").
import JSZip from 'jszip';
import { XMLParser, XMLValidator } from 'fast-xml-parser';
import { REQUIREMENT_COLUMNS } from './form-model.ts';

type XNode = Record<string, unknown>;
const parser = new XMLParser({
  preserveOrder: true, ignoreAttributes: false, attributeNamePrefix: '', parseAttributeValue: false, parseTagValue: false,
  trimValues: false, processEntities: true, htmlEntities: false,
});
const tagOf = (n: XNode): string | undefined => Object.keys(n).find((k) => k !== ':@' && k !== '#text');
const kids = (n: XNode): XNode[] => { const t = tagOf(n); const v = t ? n[t] : undefined; return Array.isArray(v) ? v as XNode[] : []; };
const attrs = (n: XNode): Record<string, string> => (n[':@'] ?? {}) as Record<string, string>;

export async function documentXml(buf: Uint8Array): Promise<string> {
  const zip = await JSZip.loadAsync(buf);
  const f = zip.file('word/document.xml');
  if (!f) throw new Error('no word/document.xml');
  return f.async('string');
}

/** True when the XML is well formed. */
export function wellFormed(xml: string): boolean {
  return XMLValidator.validate(xml) === true;
}

/** The text of one paragraph from its runs. */
export function paragraphText(p: XNode): string {
  let s = '';
  const walk = (ns: XNode[]) => {
    for (const n of ns) {
      const t = tagOf(n);
      if (t === 'w:pPr' || t === 'w:rPr') continue;
      if (t === 'w:t') { for (const k of kids(n)) if (typeof k['#text'] === 'string') s += k['#text']; continue; }
      if (t === 'w:tab') { s += '\t'; continue; }
      if (t === 'w:br') { s += '\n'; continue; }
      walk(kids(n));
    }
  };
  walk(kids(p));
  return s;
}

export interface ReadParagraph { style: string | null; text: string; shaded: string | null; inTable: boolean }
export interface ReadDoc { paragraphs: ReadParagraph[]; tables: string[][][]; xml: string }

/** Every top-level paragraph (with its style and shading) and every table (rows of cells of joined paragraphs). */
export async function readForm(buf: Uint8Array): Promise<ReadDoc> {
  const xml = await documentXml(buf);
  const tree = parser.parse(xml) as XNode[];
  const paragraphs: ReadParagraph[] = [];
  const tables: string[][][] = [];
  const pInfo = (p: XNode, inTable: boolean): ReadParagraph => {
    const ppr = kids(p).find((k) => tagOf(k) === 'w:pPr');
    const st = ppr ? kids(ppr).find((k) => tagOf(k) === 'w:pStyle') : undefined;
    const shd = ppr ? kids(ppr).find((k) => tagOf(k) === 'w:shd') : undefined;
    return { style: st ? attrs(st)['w:val'] : null, text: paragraphText(p), shaded: shd ? attrs(shd)['w:fill'] ?? null : null, inTable };
  };
  const walk = (ns: XNode[]) => {
    for (const n of ns) {
      const t = tagOf(n);
      if (t === 'w:p') { paragraphs.push(pInfo(n, false)); continue; }
      if (t === 'w:tbl') {
        const rows = kids(n).filter((k) => tagOf(k) === 'w:tr').map((tr) => kids(tr).filter((k) => tagOf(k) === 'w:tc')
          .map((tc) => kids(tc).filter((k) => tagOf(k) === 'w:p').map((p) => paragraphText(p)).join('\n')));
        tables.push(rows);
        continue;
      }
      walk(kids(n));
    }
  };
  walk(tree);
  return { paragraphs, tables, xml };
}

/** The requirement cell of each row of the requirements table, by Register ID (the first line of the first cell). */
export function requirementCells(doc: ReadDoc): Map<string, string> {
  const out = new Map<string, string>();
  const t = doc.tables.find((x) => x[0] && x[0].join('|') === REQUIREMENT_COLUMNS.join('|'));
  if (!t) return out;
  for (const r of t.slice(1)) out.set(r[0].split('\n')[0], r[4]);
  return out;
}

/**
 * Puts a feature straight into reqreg_feature and reqreg_feature_row (the Features builder owns the real writes), for
 * tests that must not depend on its route. Rows already linked elsewhere are moved.
 */
export function insertFeature(db: import('node:sqlite').DatabaseSync, projectId: string, f: {
  anchor: string; seq?: number; name: string; rowIds: string[]; size?: string; wave?: number | null; ownerRole?: string;
  signoff?: string; signoffSetByRole?: string | null; signoffSetAt?: string | null; jiraKey?: string;
}): string {
  const seq = f.seq ?? 1;
  const id = `F-${f.anchor}-${String(seq).padStart(2, '0')}`;
  const at = '2026-12-10T10:00:00.000Z';
  db.prepare(`insert into reqreg_feature (project_id, id, anchor, seq, name, size, wave, day_one, owner_role, signoff, signoff_set_by_role, signoff_set_at, jira_key, created_at, updated_at, rev)
    values (?,?,?,?,?,?,?,null,?,?,?,?,?,?,?,1)`)
    .run(projectId, id, f.anchor, seq, f.name, f.size ?? '', f.wave ?? null, f.ownerRole ?? '', f.signoff ?? 'not-sent', f.signoffSetByRole ?? null, f.signoffSetAt ?? null, f.jiraKey ?? '', at, at);
  const ins = db.prepare('insert or replace into reqreg_feature_row (project_id, row_id, feature_id) values (?,?,?)');
  for (const r of f.rowIds) ins.run(projectId, r, id);
  return id;
}
