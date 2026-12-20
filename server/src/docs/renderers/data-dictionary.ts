// Data dictionary: every data element, grouped by record, with valid values, legacy source field and transformation.
import type { DataElementData, MappingData, GraphNode } from '../../../../shared/types.ts';
import type { Graph } from '../graph.ts';
import type { DocBuilder } from '../builder.ts';
import { plural, listText, sentence } from '../builder.ts';
import { PRODUCED_BY, purpose, elementLayoutTable, nameLastTable } from './common.ts';
import { recordOf, recordShort, mappingsByElement, interfaceFields, noField, plainOpen, elementFills } from '../uploads.ts';

function recordHeading(rec: string): string {
  return rec === 'General' ? 'Data Elements' : /^all$/i.test(rec) ? 'Elements on Every Record' : `${rec} Record`;
}

/** Legacy source field cell: the legacy field (with its system), or a plain statement that there is none. */
function legacyText(maps: GraphNode<MappingData>[]): string {
  const src = maps.filter((m) => !noField(m.data?.sourceField));
  if (src.length) return [...new Set(src.map((m) => `${m.data.sourceSystem}: ${m.data.sourceField}`))].join('; ');
  return maps.length ? 'New field, no legacy source' : 'No mapping recorded';
}

export function render(b: DocBuilder, g: Graph): void {
  const des = g.kind<DataElementData>('data-element');
  const fill = elementFills(g);
  purpose(b, `This data dictionary lists every data element ${g.project.name} receives or produces, grouped by record: its type, length, position, format and valid values, whether it is required or personal data, the legacy field it replaces, how it is transformed and the rule that governs it.`);

  b.h('summary', 1, 'Summary');
  if (!des.length) {
    b.missing('elements', 'No data elements have been identified yet.', PRODUCED_BY['data-element']);
    return;
  }
  const byEl = mappingsByElement(g);
  const pii = des.filter((d) => d.data?.pii);
  const legacy = des.filter((d) => (byEl.get(d.id) ?? []).some((m) => !noField(m.data?.sourceField)));
  b.p('summary', `The dictionary holds ${plural(des.length, 'data element')}, of which ${des.filter((d) => d.data?.required).length} are required and ${pii.length} hold personal data. ${legacy.length} replace a legacy field; the rest are new.`, { nodes: des });

  // which interfaces carry each record
  const carriers = new Map<string, string[]>();
  for (const [id, f] of interfaceFields(g)) for (const l of f.layouts) for (const r of l.records) {
    (carriers.get(r.name) ?? carriers.set(r.name, []).get(r.name)!).push(id);
  }

  const records = new Map<string, typeof des>();
  for (const d of des) {
    const r = recordOf(g, d);
    (records.get(r) ?? records.set(r, []).get(r)!).push(d);
  }
  for (const [rec, list] of records) {
    const short = recordShort(rec);
    b.h(`record:${rec}`, 1, recordHeading(rec));
    const via = [...new Set(carriers.get(rec) ?? [])];
    b.p(`record:${rec}:about`, `${plural(list.length, 'element')}. ${via.length ? `Carried by ${listText(via.map((id) => `${id} ${g.get(id)?.title ?? ''}`.trim()))}.` : 'No interface is linked to this record yet.'}`, { nodes: list });
    b.h(`record:${rec}:layout`, 2, 'Layout');
    elementLayoutTable(b, `record:${rec}`, list, `${short} layout`, fill);
    b.h(`record:${rec}:lineage`, 2, 'Source and Rules');
    b.table(`record:${rec}:lineage`, ['ID', 'Element', 'Legacy source field', 'Transformation', 'Business rule'], list.map((d) => {
      const maps = byEl.get(d.id) ?? [];
      const trans = [...new Set(maps.map((m) => m.data?.transformation).filter(Boolean))].map((t) => sentence(plainOpen(t!))).join(' ');
      return { cells: [d.id, d.data?.name ?? d.title, legacyText(maps), trans || 'None recorded', d.data?.rule ? sentence(plainOpen(d.data.rule)) : 'None'], nodes: [d, ...maps] };
    }));
    nameLastTable(b, `${short} sources`);
  }

  b.h('definitions', 1, 'Element Definitions');
  b.table('definitions', ['ID', 'Element', 'Record', 'Definition'], des.map((d) => ({ cells: [d.id, d.data?.name ?? d.title, recordOf(g, d), d.data?.description], nodes: [d] })));
  nameLastTable(b, 'Definitions');
}
