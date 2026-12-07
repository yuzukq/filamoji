import { SCALE, bounds, circle, difference, intersection, offset, outersOnly, rect, sanitize, union } from './clip';
import type { IntPaths } from './clip';
import type { PlacedGlyph } from './layout';

export type BaseShape = 'outline' | 'rounded-rect';

export interface PlateParams {
  baseShape: BaseShape;
  /** 縁取りの幅 (mm)。角丸長方形のときは文字からの余白 */
  border: number;
  /** 角丸長方形の角の半径 (mm) */
  cornerRadius: number;
  /** 文字の内側の穴を埋めるか（縁取り形状のとき） */
  fillHoles: boolean;
  baseThickness: number;
  textHeight: number;
  /** 下地に文字の形の溝を掘る（色ごとに印刷して貼り合わせる用） */
  groove: boolean;
  grooveDepth: number;
  /** 溝と文字パーツの片側すき間 (mm) */
  grooveClearance: number;
  keyring: boolean;
  /** キーホルダー穴の直径 (mm) */
  keyringHole: number;
  /** キーホルダー穴まわりの壁の厚さ (mm) */
  keyringWall: number;
}

export interface Plate2D {
  /** 下地の外形 */
  base: IntPaths;
  /** 下地の上面（溝がある場合は溝を抜いた形）。溝なしなら base と同じ */
  baseTop: IntPaths;
  /** 溝の底面 */
  pocket: IntPaths;
  /** 文字全体（色をまとめたもの） */
  text: IntPaths;
  /** 文字色ごとのパーツ。互いに重ならない */
  layers: { color: number; paths: IntPaths }[];
}

export function validatePlate(p: PlateParams): string[] {
  const errors: string[] = [];
  if (p.groove && p.grooveDepth >= p.baseThickness) errors.push('溝の深さは下地の厚さより小さくしてください');
  if (p.groove && p.baseShape === 'outline' && p.grooveClearance >= p.border)
    errors.push('溝のすき間は縁取りの幅より小さくしてください');
  if (p.groove && p.grooveClearance < 0) errors.push('溝のすき間は0以上にしてください');
  return errors;
}

/**
 * 色の違う文字が重なったら、文字列の後ろにある文字を優先する
 * （後から書いた文字が上に重なって見えるのと同じ）。
 */
export function splitColorLayers(glyphs: PlacedGlyph[]): { color: number; paths: IntPaths }[] {
  const colors = [...new Set(glyphs.map((g) => g.color))].sort((a, b) => a - b);
  const result = new Map<number, IntPaths[]>(colors.map((c) => [c, []]));
  // 後ろから見ていき、「自分より後ろにある他の色の文字」で削る
  const laterByColor = new Map<number, IntPaths>(colors.map((c) => [c, []]));
  for (let i = glyphs.length - 1; i >= 0; i--) {
    const g = glyphs[i];
    const own = union(g.contours);
    if (own.length === 0) continue;
    const others = colors.filter((c) => c !== g.color).flatMap((c) => laterByColor.get(c)!);
    const visible = others.length ? difference(own, others) : own;
    result.get(g.color)!.push(visible);
    laterByColor.set(g.color, [...laterByColor.get(g.color)!, ...own]);
  }
  return colors
    .map((color) => ({ color, paths: sanitize(union(result.get(color)!.flat())) }))
    .filter((l) => l.paths.length > 0);
}

export function buildPlate2D(glyphs: PlacedGlyph[], p: PlateParams): Plate2D {
  let layers = splitColorLayers(glyphs);
  const text = sanitize(union(glyphs.flatMap((g) => g.contours)));
  if (text.length === 0) return { base: [], baseTop: [], pocket: [], text: [], layers: [] };

  let base: IntPaths;
  if (p.baseShape === 'rounded-rect') {
    const b = bounds(text);
    const pad = p.border * SCALE;
    const r = Math.min(p.cornerRadius * SCALE, (b.maxX - b.minX) / 2 + pad, (b.maxY - b.minY) / 2 + pad);
    const inner = rect(b.minX - pad + r, b.minY - pad + r, b.maxX + pad - r, b.maxY + pad - r);
    base = r > 0 ? offset([inner], r) : [rect(b.minX - pad, b.minY - pad, b.maxX + pad, b.maxY + pad)];
  } else {
    base = offset(text, p.border * SCALE);
    if (p.fillHoles) base = outersOnly(base);
  }

  if (p.keyring) base = addKeyring(base, text, p);
  base = sanitize(base);

  if (!p.groove) return { base, baseTop: base, pocket: [], text, layers };

  const gap = p.grooveClearance * SCALE;
  const pocket = sanitize(intersection(offset(text, gap), base));
  const baseTop = difference(base, pocket);
  // 色ごとに別々に印刷して溝にはめるので、色の境目にもすき間（片側 gap/2 ずつ）を空ける
  if (layers.length > 1 && gap > 0) {
    layers = layers
      .map((l) => {
        const others = layers.filter((o) => o !== l).flatMap((o) => o.paths);
        return { color: l.color, paths: sanitize(difference(l.paths, offset(others, gap / 2))) };
      })
      .filter((l) => l.paths.length > 0);
  }
  return { base, baseTop, pocket, text, layers };
}

/** 左端にキーホルダー用の輪を付ける */
function addKeyring(base: IntPaths, text: IntPaths, p: PlateParams): IntPaths {
  const b = bounds(base);
  const t = bounds(text);
  const cy = Math.round((t.minY + t.maxY) / 2);
  const holeR = (p.keyringHole / 2) * SCALE;
  const outerR = holeR + p.keyringWall * SCALE;

  // 輪の高さの帯にある文字の左端まで橋を伸ばす（縁取りが細くても確実につながるように）
  let textLeft = Infinity;
  for (const path of text) for (const pt of path) if (Math.abs(pt.Y - cy) <= outerR && pt.X < textLeft) textLeft = pt.X;
  if (!Number.isFinite(textLeft)) textLeft = t.minX;

  const cx = b.minX - holeR;
  const bridge = rect(Math.round(cx), Math.round(cy - outerR), Math.round(textLeft + p.border * SCALE * 0.5), Math.round(cy + outerR));
  const withRing = union([...base, circle(cx, cy, outerR), bridge]);
  return difference(withRing, [circle(cx, cy, holeR).reverse()]);
}
