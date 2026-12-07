import type { Font, Glyph, PathCommand } from 'opentype.js';
import type { IntPath } from './clip';
import { SCALE } from './clip';

export type Align = 'start' | 'center' | 'end';
export type Direction = 'horizontal' | 'vertical';

/** 1文字ごとの見た目 */
export interface CharStyle {
  /** 文字色の番号（Design.colors.text の添字） */
  color: number;
  /** 段の文字サイズに対する倍率 */
  scale: number;
  /** 位置の微調整 (mm)。dy は上向きが正 */
  dx: number;
  dy: number;
}

export const DEFAULT_CHAR_STYLE: CharStyle = { color: 0, scale: 1, dx: 0, dy: 0 };

export interface TextLayoutParams {
  /** 改行区切りのテキスト。先頭2段まで使う */
  text: string;
  /** Array.from(text) と同じ並びの文字ごとの設定（改行も1文字として数える） */
  styles: CharStyle[];
  direction: Direction;
  /** 1段目の文字サイズ (em, mm) */
  size: number;
  /** 2段目の文字サイズ倍率 */
  line2Scale: number;
  /** 段の間隔（文字サイズに対する倍率） */
  lineHeight: number;
  /** 字間 (mm) */
  letterSpacing: number;
  align: Align;
  /** 段ごとのずらし量 (mm)。横書きなら左右、縦書きなら上下 */
  lineShift: number[];
  /** 湾曲 (度)。いちばん長い段が描く円弧の角度。正で上に凸 */
  curve: number;
}

export interface PlacedGlyph {
  char: string;
  /** 文字列内の位置（styles の添字） */
  index: number;
  color: number;
  /** 文字の輪郭（μm 単位の整数座標, y-up）。向きは未正規化 */
  contours: IntPath[];
}

export interface TextLayoutResult {
  glyphs: PlacedGlyph[];
  /** どのフォントにも無かった文字 */
  missing: string[];
  /** 代わりのフォントで描いた文字 */
  fallbackUsed: string[];
}

export const MAX_LINES = 2;

/** 縦書きで90度回して置く文字（伸ばし棒や波線など） */
const ROTATE_IN_VERTICAL = new Set(Array.from('ー―－-—〜～…‥()（）=＝→←'));

export function splitLines(text: string): string[] {
  return text.replace(/\r\n?/g, '\n').split('\n').slice(0, MAX_LINES);
}

type Pt = [number, number];

/**
 * テキストを配置して文字ごとの輪郭を返す。fonts[0] が主フォントで、
 * 無い文字は後ろのフォントから順に探す。原点は全体の外接矩形の中心。
 */
export function layoutText(fonts: Font[], p: TextLayoutParams): TextLayoutResult {
  const missing = new Set<string>();
  const fallbackUsed = new Set<string>();
  const glyphs: PlacedGlyph[] = [];
  const chars = Array.from(p.text.replace(/\r\n?/g, '\n'));
  const vertical = p.direction === 'vertical';

  // 段ごとに文字を拾う（文字列内の位置を保ったまま）
  const lines: { char: string; index: number }[][] = [[]];
  chars.forEach((char, index) => {
    if (char === '\n') lines.push([]);
    else lines[lines.length - 1].push({ char, index });
  });
  lines.splice(MAX_LINES);

  const lineSizes = lines.map((_, i) => (i === 0 ? p.size : p.size * p.line2Scale));

  type Item = { char: string; index: number; style: CharStyle; font: Font | null; glyph: Glyph | null; size: number; pos: number; advance: number };
  const placedLines: { items: Item[]; length: number; cross: number; size: number }[] = [];

  let cross = 0;
  lines.forEach((line, li) => {
    const lineSize = lineSizes[li];
    if (li > 0) cross -= (p.lineHeight * (lineSizes[li - 1] + lineSize)) / 2;
    const items: Item[] = [];
    let pos = 0;
    let prev: { glyph: Glyph; font: Font } | null = null;
    for (const { char, index } of line) {
      const style = { ...DEFAULT_CHAR_STYLE, ...p.styles[index] };
      const size = lineSize * style.scale;
      const isSpace = /\s/.test(char);
      let font: Font | null = null;
      let glyph: Glyph | null = null;
      for (const [fi, f] of fonts.entries()) {
        const g = f.charToGlyph(char);
        if (g && (g.index !== 0 || isSpace)) {
          font = f;
          glyph = g;
          if (fi > 0 && !isSpace) fallbackUsed.add(char);
          break;
        }
      }
      if (!font || !glyph) {
        if (!isSpace) missing.add(char);
        if (isSpace) {
          pos += size * 0.3 + p.letterSpacing;
          prev = null;
        }
        continue;
      }
      const scale = size / font.unitsPerEm;
      let advance: number;
      if (vertical) {
        advance = size;
      } else {
        if (prev && prev.font === font) {
          try {
            pos += font.getKerningValue(prev.glyph, glyph) * scale;
          } catch {
            /* カーニング情報を読めないフォントは無視 */
          }
        }
        advance = (glyph.advanceWidth ?? font.unitsPerEm) * scale;
      }
      items.push({ char, index, style, font, glyph, size, pos, advance });
      pos += advance + p.letterSpacing;
      prev = { glyph, font };
    }
    const length = items.length ? pos - p.letterSpacing : 0;
    placedLines.push({ items, length, cross, size: lineSize });
  });

  const maxLength = Math.max(0, ...placedLines.map((l) => l.length));
  const raw: { item: Item; contours: Pt[][] }[] = [];

  placedLines.forEach((line, li) => {
    const free = maxLength - line.length;
    const alignOffset = p.align === 'start' ? 0 : p.align === 'end' ? free : free / 2;
    const shift = p.lineShift[li] ?? 0;
    for (const item of line.items) {
      if (!item.glyph || !item.font) continue;
      const along = alignOffset + item.pos;
      let contours: Pt[][];
      if (vertical) {
        // 縦書き: 段は右から左へ、文字は上から下へ。文字は送り幅 size の正方形の中央に置く
        const scale = item.size / item.font.unitsPerEm;
        const width = (item.glyph.advanceWidth ?? item.font.unitsPerEm) * scale;
        const raw0 = flattenCommands(item.glyph.getPath(0, 0, item.size).commands);
        const asc = item.font.ascender * scale;
        const desc = item.font.descender * scale;
        const emCenterY = (asc + desc) / 2;
        const rotate = ROTATE_IN_VERTICAL.has(item.char);
        const columnX = line.cross; // 段の中心線。2段目は cross が負なので1段目の左に来る
        const cy = -(along + item.size / 2) - shift;
        contours = raw0.map((c) =>
          c.map(([x, y]): Pt => {
            let lx = x - width / 2;
            let ly = y - emCenterY;
            if (rotate) [lx, ly] = [ly, -lx];
            return [columnX + lx, cy + ly];
          }),
        );
      } else {
        const baseline = line.cross;
        contours = flattenCommands(item.glyph.getPath(0, 0, item.size).commands).map((c) =>
          c.map(([x, y]): Pt => [along + shift + x, baseline + y]),
        );
      }
      contours = contours.map((c) => c.map(([x, y]): Pt => [x + item.style.dx, y + item.style.dy]));
      raw.push({ item, contours });
    }
  });

  if (p.curve !== 0) bend(raw.flatMap((r) => r.contours), p.curve, vertical);

  // 中心合わせ
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const r of raw)
    for (const c of r.contours)
      for (const [x, y] of c) {
        minX = Math.min(minX, x);
        maxX = Math.max(maxX, x);
        minY = Math.min(minY, y);
        maxY = Math.max(maxY, y);
      }
  const cx = Number.isFinite(minX) ? (minX + maxX) / 2 : 0;
  const cyy = Number.isFinite(minY) ? (minY + maxY) / 2 : 0;

  for (const { item, contours } of raw) {
    const intContours = contours
      .filter((c) => c.length >= 3)
      .map((c) => c.map(([x, y]) => ({ X: Math.round((x - cx) * SCALE), Y: Math.round((y - cyy) * SCALE) })));
    if (intContours.length) glyphs.push({ char: item.char, index: item.index, color: item.style.color, contours: intContours });
  }

  return { glyphs, missing: [...missing], fallbackUsed: [...fallbackUsed] };
}

/** 文字列全体を円弧に沿って曲げる */
function bend(contours: Pt[][], degrees: number, vertical: boolean) {
  let min = Infinity;
  let max = -Infinity;
  for (const c of contours)
    for (const [x, y] of c) {
      const a = vertical ? -y : x;
      min = Math.min(min, a);
      max = Math.max(max, a);
    }
  const length = max - min;
  if (!(length > 0)) return;
  const theta = (degrees * Math.PI) / 180;
  const R = length / theta;
  const mid = (min + max) / 2;
  for (let ci = 0; ci < contours.length; ci++) {
    const dense = subdivide(contours[ci], 0.5);
    // 呼び出し元の配列を書き換える（contours は文字ごとの配列を平らにした一時配列なので、要素の差し替えでは反映されない）
    const bent = dense.map(([x, y]): Pt => {
      if (vertical) {
        // 縦書きは上下方向の並びを曲げる（右に凸が正）
        const a = (-y - mid) / R;
        const r = R + x;
        return [r * Math.cos(a) - R, -(r * Math.sin(a)) - mid];
      }
      const a = (x - mid) / R;
      const r = R + y;
      return [r * Math.sin(a) + mid, r * Math.cos(a) - R];
    });
    contours[ci].splice(0, contours[ci].length, ...bent);
  }
}

/** 曲げても直線部分が角張らないように、長い辺に点を足す */
function subdivide(c: Pt[], maxLen: number): Pt[] {
  const out: Pt[] = [];
  for (let i = 0; i < c.length; i++) {
    const [ax, ay] = c[i];
    const [bx, by] = c[(i + 1) % c.length];
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, by - ay) / maxLen));
    for (let k = 0; k < n; k++) out.push([ax + ((bx - ax) * k) / n, ay + ((by - ay) * k) / n]);
  }
  return out;
}

/** 曲線を折れ線に変換し、y を反転して y-up にする (mm) */
export function flattenCommands(commands: PathCommand[], stepMm = 0.25): Pt[][] {
  const out: Pt[][] = [];
  let cur: Pt[] = [];
  let px = 0;
  let py = 0;
  const push = (x: number, y: number) => cur.push([x, -y]);
  const close = () => {
    if (cur.length >= 3) out.push(cur);
    cur = [];
  };
  for (const c of commands) {
    switch (c.type) {
      case 'M':
        close();
        px = c.x;
        py = c.y;
        push(px, py);
        break;
      case 'L':
        px = c.x;
        py = c.y;
        push(px, py);
        break;
      case 'Q': {
        const len = Math.hypot(c.x1 - px, c.y1 - py) + Math.hypot(c.x - c.x1, c.y - c.y1);
        const n = clampSegments(len / stepMm);
        for (let i = 1; i <= n; i++) {
          const t = i / n;
          const u = 1 - t;
          push(u * u * px + 2 * u * t * c.x1 + t * t * c.x, u * u * py + 2 * u * t * c.y1 + t * t * c.y);
        }
        px = c.x;
        py = c.y;
        break;
      }
      case 'C': {
        const len =
          Math.hypot(c.x1 - px, c.y1 - py) + Math.hypot(c.x2 - c.x1, c.y2 - c.y1) + Math.hypot(c.x - c.x2, c.y - c.y2);
        const n = clampSegments(len / stepMm);
        for (let i = 1; i <= n; i++) {
          const t = i / n;
          const u = 1 - t;
          const a = u * u * u;
          const b = 3 * u * u * t;
          const d = 3 * u * t * t;
          const e = t * t * t;
          push(a * px + b * c.x1 + d * c.x2 + e * c.x, a * py + b * c.y1 + d * c.y2 + e * c.y);
        }
        px = c.x;
        py = c.y;
        break;
      }
      case 'Z':
        close();
        break;
    }
  }
  close();
  return out;
}

function clampSegments(n: number): number {
  return Math.min(32, Math.max(2, Math.ceil(n)));
}
