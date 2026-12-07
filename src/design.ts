import { DEFAULT_CHAR_STYLE } from './core/layout';
import type { Align, CharStyle, Direction } from './core/layout';
import type { PlateParams } from './core/plate';

export interface Design {
  text: string;
  /** Array.from(text) と同じ並び */
  styles: CharStyle[];
  font: { family: string; weight: number };
  direction: Direction;
  size: number;
  line2Scale: number;
  lineHeight: number;
  letterSpacing: number;
  align: Align;
  lineShift: [number, number];
  curve: number;
  colors: { base: string; text: string[] };
  plate: PlateParams;
}

export const MAX_TEXT_COLORS = 4;

/** よく使われるフィラメントの色 */
export const FILAMENT_SWATCHES = [
  '#1A1A1A', '#FFFFFF', '#8E9089', '#F7D117', '#F18D1B', '#E8417A', '#F5A3C7', '#D7263D',
  '#9B59B6', '#2F6FD6', '#56B7E6', '#2DB36C', '#A6D785', '#7B4B2A', '#C9A66B', '#3BC9C0',
];

function styled(text: string, colorOf: (i: number, ch: string) => number, scaleOf: (ch: string) => number = () => 1): CharStyle[] {
  return Array.from(text).map((ch, i) => ({ ...DEFAULT_CHAR_STYLE, color: colorOf(i, ch), scale: scaleOf(ch) }));
}

const DEFAULT_TEXT = '★おなまえ♥\nネームプレート';

export function createDefaultDesign(): Design {
  return {
    text: DEFAULT_TEXT,
    styles: styled(
      DEFAULT_TEXT,
      (i, ch) => (ch === '★' ? 0 : ch === '♥' ? 2 : i < 6 ? 1 : 0),
      (ch) => (ch === '★' || ch === '♥' ? 0.75 : 1),
    ),
    font: { family: 'M PLUS Rounded 1c', weight: 800 },
    direction: 'horizontal',
    size: 20,
    line2Scale: 1,
    lineHeight: 1.0,
    letterSpacing: 0,
    align: 'center',
    lineShift: [0, 0],
    curve: 0,
    colors: { base: '#1A1A1A', text: ['#F7D117', '#E8417A', '#D7263D'] },
    plate: {
      baseShape: 'outline',
      border: 3,
      cornerRadius: 4,
      fillHoles: true,
      baseThickness: 2,
      textHeight: 1.2,
      groove: false,
      grooveDepth: 0.8,
      grooveClearance: 0.15,
      keyring: false,
      keyringHole: 4,
      keyringWall: 2,
    },
  };
}

/**
 * テキストを編集したとき、変わっていない前後の文字の設定を引き継ぐ。
 * 新しく入った文字は直前の文字の設定をまねる。
 */
export function remapStyles(oldText: string, newText: string, oldStyles: CharStyle[]): CharStyle[] {
  const a = Array.from(oldText);
  const b = Array.from(newText);
  let pre = 0;
  while (pre < a.length && pre < b.length && a[pre] === b[pre]) pre++;
  let suf = 0;
  while (suf < a.length - pre && suf < b.length - pre && a[a.length - 1 - suf] === b[b.length - 1 - suf]) suf++;
  const get = (i: number) => ({ ...DEFAULT_CHAR_STYLE, ...oldStyles[i] });
  const out: CharStyle[] = [];
  for (let i = 0; i < pre; i++) out.push(get(i));
  const template = pre > 0 && a[pre - 1] !== '\n' ? get(pre - 1) : suf > 0 ? get(a.length - suf) : { ...DEFAULT_CHAR_STYLE };
  for (let i = pre; i < b.length - suf; i++) out.push({ ...template, dx: 0, dy: 0 });
  for (let i = a.length - suf; i < a.length; i++) out.push(get(i));
  return out;
}

const STORAGE_KEY = 'filamoji:design:v1';

export function saveDesign(d: Design) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(d));
  } catch {
    /* 保存できなくても動作には影響しない */
  }
}

export function loadDesign(): Design {
  const base = createDefaultDesign();
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const d = JSON.parse(raw) as Partial<Design>;
    return { ...base, ...d, colors: { ...base.colors, ...d.colors }, plate: { ...base.plate, ...d.plate }, font: { ...base.font, ...d.font } };
  } catch {
    return base;
  }
}
