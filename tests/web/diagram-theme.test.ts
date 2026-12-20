import { describe, expect, test } from 'vitest';
import { diagramForTheme } from '../../web/src/lib/diagramTheme.ts';

describe('document diagrams on the dark theme', () => {
  const code = 'flowchart LR\n  A[One]:::own --> B[Two]\n  classDef own fill:#e0f2fe,stroke:#0369a1,stroke-width:2px\n  classDef ponr fill:#1e293b,stroke:#0f172a,color:#ffffff,stroke-width:2px\n  classDef stub fill:#f1f5f9,stroke:#64748b,stroke-dasharray:4 3,color:#1e293b';
  test('the light theme leaves the diagram as written', () => { expect(diagramForTheme(code, false)).toBe(code); });
  test('pale boxes are deepened and given light label text; dark boxes keep their fill', () => {
    const out = diagramForTheme(code, true);
    expect(out).not.toContain('fill:#e0f2fe');
    expect(out).toMatch(/classDef own fill:#[0-9a-f]{6},stroke:#[0-9a-f]{6},stroke-width:2px,color:#EEF2F7/);
    expect(out).toContain('classDef ponr fill:#1e293b');
    expect(out).toMatch(/classDef stub fill:#[0-9a-f]{6},stroke:#[0-9a-f]{6},stroke-dasharray:4 3,color:#EEF2F7/);
    expect(out).toContain('A[One]:::own --> B[Two]');
  });
});
