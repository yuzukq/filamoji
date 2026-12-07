import { parse } from 'opentype.js';
import type { Font } from 'opentype.js';

export interface CatalogFont {
  family: string;
  weights: number[];
  subsets: string[];
  category: string;
}

/** API が使えないとき用の最低限の一覧 */
const FALLBACK_CATALOG: CatalogFont[] = [
  { family: 'M PLUS Rounded 1c', weights: [100, 300, 400, 500, 700, 800, 900], subsets: ['japanese', 'latin'], category: 'sans-serif' },
  { family: 'Noto Sans JP', weights: [100, 200, 300, 400, 500, 600, 700, 800, 900], subsets: ['japanese', 'latin'], category: 'sans-serif' },
  { family: 'Zen Maru Gothic', weights: [300, 400, 500, 700, 900], subsets: ['japanese', 'latin'], category: 'sans-serif' },
  { family: 'Kosugi Maru', weights: [400], subsets: ['japanese', 'latin'], category: 'sans-serif' },
  { family: 'Dela Gothic One', weights: [400], subsets: ['japanese', 'latin'], category: 'display' },
  { family: 'Mochiy Pop One', weights: [400], subsets: ['japanese', 'latin'], category: 'sans-serif' },
  { family: 'Rampart One', weights: [400], subsets: ['japanese', 'latin'], category: 'display' },
  { family: 'RocknRoll One', weights: [400], subsets: ['japanese', 'latin'], category: 'sans-serif' },
  { family: 'Yusei Magic', weights: [400], subsets: ['japanese', 'latin'], category: 'sans-serif' },
  { family: 'Noto Serif JP', weights: [200, 300, 400, 500, 600, 700, 800, 900], subsets: ['japanese', 'latin'], category: 'serif' },
  { family: 'Pacifico', weights: [400], subsets: ['latin'], category: 'handwriting' },
  { family: 'Lobster', weights: [400], subsets: ['latin'], category: 'display' },
  { family: 'Bungee', weights: [400], subsets: ['latin'], category: 'display' },
  { family: 'Fredoka', weights: [300, 400, 500, 600, 700], subsets: ['latin'], category: 'sans-serif' },
  { family: 'Roboto', weights: [100, 300, 400, 500, 700, 900], subsets: ['latin'], category: 'sans-serif' },
];

let catalogPromise: Promise<CatalogFont[]> | null = null;

/** Google Fonts の一覧（Fontsource の公開 API から取得） */
export function fetchCatalog(): Promise<CatalogFont[]> {
  catalogPromise ??= fetch('https://api.fontsource.org/v1/fonts?type=google')
    .then((r) => {
      if (!r.ok) throw new Error(`font catalog: ${r.status}`);
      return r.json() as Promise<{ family: string; weights: number[]; subsets: string[]; category: string }[]>;
    })
    .then((list) =>
      list
        .filter((f) => f.weights?.length)
        .map((f) => ({ family: f.family, weights: [...f.weights].sort((a, b) => a - b), subsets: f.subsets, category: f.category })),
    )
    .then((list) => {
      // おすすめのフォントを先頭に並べる（検索していないときに見つけやすいように）
      const featured = FALLBACK_CATALOG.map((f) => list.find((x) => x.family === f.family)).filter((f): f is CatalogFont => !!f);
      return [...featured, ...list.filter((f) => !featured.includes(f))];
    })
    .catch(() => FALLBACK_CATALOG);
  return catalogPromise;
}

export function nearestWeight(weights: number[], target: number): number {
  return weights.reduce((best, w) => (Math.abs(w - target) < Math.abs(best - target) ? w : best), weights[0] ?? 400);
}

const fontCache = new Map<string, Promise<Font>>();

/**
 * Google Fonts から、指定した文字だけを含むフォントを取得する。
 * ブラウザには WOFF2 が返ってくるので、展開してから opentype.js で読む。
 */
export function loadGoogleFont(family: string, weight: number, text: string): Promise<Font> {
  const chars = [...new Set(Array.from(text).filter((c) => !/\s/.test(c)))].sort().join('') || 'A';
  const key = `${family}|${weight}|${chars}`;
  let p = fontCache.get(key);
  if (!p) {
    p = (async () => {
      const url = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family)}:wght@${weight}&text=${encodeURIComponent(chars)}`;
      let res = await fetch(url);
      if (!res.ok) {
        // ウェイト指定のできないフォント向けに、指定なしで取り直す
        res = await fetch(`https://fonts.googleapis.com/css2?family=${encodeURIComponent(family)}&text=${encodeURIComponent(chars)}`);
      }
      if (!res.ok) throw new Error(`フォント「${family}」を取得できませんでした`);
      const css = await res.text();
      const src = css.match(/url\((https:[^)]+)\)/)?.[1];
      if (!src) throw new Error(`フォント「${family}」のファイルが見つかりませんでした`);
      const bin = new Uint8Array(await (await fetch(src)).arrayBuffer());
      return parseFontBinary(bin);
    })();
    p.catch(() => fontCache.delete(key));
    fontCache.set(key, p);
  }
  return p;
}

/** TTF / OTF / WOFF / WOFF2 を読み込む */
export async function parseFontBinary(bin: Uint8Array): Promise<Font> {
  const magic = String.fromCharCode(...bin.slice(0, 4));
  let data = bin;
  if (magic === 'wOF2') {
    const { default: decompress } = await import('woff2-encoder/decompress');
    data = await decompress(bin);
  }
  return parse(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength) as ArrayBuffer);
}

/** 主フォントに無い文字を補うフォント（日本語 → 記号 → 絵文字の順） */
export async function loadFallbackFonts(weight: number, text: string): Promise<Font[]> {
  const jobs = [
    loadGoogleFont('Noto Sans JP', nearestWeight([100, 200, 300, 400, 500, 600, 700, 800, 900], weight), text),
    loadGoogleFont('Noto Sans Symbols 2', 400, text),
    loadGoogleFont('Noto Emoji', nearestWeight([300, 400, 500, 600, 700], weight), text),
  ];
  const settled = await Promise.allSettled(jobs);
  return settled.flatMap((s) => (s.status === 'fulfilled' ? [s.value] : []));
}

const previewCache = new Map<string, Promise<string | null>>();
let previewSeq = 0;

/**
 * 一覧の見本表示用に、指定した文字だけを含むフォントをブラウザに登録する。
 * 同じフォント名で文字の違うサブセットを何度も登録すると互いに上書きしてしまうので、
 * 見本ごとに別名（pv-N）で登録し、その名前を返す。取得できなければ null。
 */
export function loadPreviewFace(family: string, weight: number, text: string): Promise<string | null> {
  const chars = [...new Set(Array.from(text).filter((c) => !/\s/.test(c)))].sort().join('');
  const key = `${family}|${weight}|${chars}`;
  let p = previewCache.get(key);
  if (!p) {
    p = (async () => {
      try {
        const url = `https://fonts.googleapis.com/css2?family=${encodeURIComponent(family)}:wght@${weight}&text=${encodeURIComponent(chars)}`;
        const res = await fetch(url);
        if (!res.ok) return null;
        const src = (await res.text()).match(/url\((https:[^)]+)\)/)?.[1];
        if (!src) return null;
        return registerFace(`url(${src})`, weight);
      } catch {
        return null;
      }
    })();
    previewCache.set(key, p);
  }
  return p;
}

/** 読み込んだフォントファイルをそのまま見本表示用に登録する */
export function registerFace(source: string | ArrayBuffer, weight = 400): Promise<string | null> {
  const alias = `pv-${++previewSeq}`;
  const face = new FontFace(alias, source, { weight: String(weight) });
  return face
    .load()
    .then((f) => {
      document.fonts.add(f);
      return alias;
    })
    .catch(() => null);
}
