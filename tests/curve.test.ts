import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import * as opentype from 'opentype.js';
import { layoutText } from '../src/core/layout';
import type { TextLayoutParams } from '../src/core/layout';
const buf = readFileSync(new URL(`./fixtures/noto-sans-jp-800-subset.ttf`, import.meta.url));
const noto = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const base: TextLayoutParams = { text: 'ゆず回顔', styles: [], direction: 'horizontal', size: 20, line2Scale: 1, lineHeight: 1, letterSpacing: 0, align: 'center', lineShift: [0, 0], curve: 0 };
const centerY = (r: ReturnType<typeof layoutText>, i: number) => { const p = r.glyphs[i].contours.flat(); return p.reduce((s, q) => s + q.Y, 0) / p.length; };
const centerX = (r: ReturnType<typeof layoutText>, i: number) => { const p = r.glyphs[i].contours.flat(); return p.reduce((s, q) => s + q.X, 0) / p.length; };
it('横書きの湾曲が正なら両端が下がる（上に凸）', () => {
  const r = layoutText([noto], { ...base, curve: 60 });
  expect(centerY(r, 0) - centerY(r, 1)).toBeLessThan(-2000);
  expect(centerY(r, 3) - centerY(r, 2)).toBeLessThan(-2000);
});
it('縦書きの湾曲で上下の端が中央からずれる', () => {
  const flat = layoutText([noto], { ...base, direction: 'vertical' });
  const r = layoutText([noto], { ...base, direction: 'vertical', curve: 60 });
  const spread = (x: ReturnType<typeof layoutText>) => Math.abs(centerX(x, 0) - centerX(x, 1));
  expect(spread(flat)).toBeLessThan(500);
  expect(spread(r)).toBeGreaterThan(2000);
});
