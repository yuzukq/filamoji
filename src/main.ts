import './style.css';
import type { Font } from 'opentype.js';
import { DEFAULT_CHAR_STYLE, layoutText } from './core/layout';
import type { CharStyle } from './core/layout';
import { buildPlate2D, validatePlate } from './core/plate';
import { buildPlateMeshes } from './core/mesh';
import type { PlateMeshes } from './core/mesh';
import { to3MF, toSTL, zipFiles } from './core/export';
import { FILAMENT_SWATCHES, MAX_TEXT_COLORS, createDefaultDesign, loadDesign, remapStyles, saveDesign } from './design';
import type { Design } from './design';
import { fetchCatalog, loadFallbackFonts, loadGoogleFont, loadPreviewFace, nearestWeight, parseFontBinary, registerFace } from './fonts';
import type { CatalogFont } from './fonts';
import { Viewer } from './viewer';
import { icon } from './icons';

// ───────────── 状態 ─────────────

let design: Design = loadDesign();
const history: string[] = [JSON.stringify(design)];
let historyIndex = 0;
let lastHistoryAt = 0;
let exportMode: '3mf' | 'stl' = 'stl';
let exploded = false;
const selected = new Set<number>();
let activeColor = 0;
const customFonts = new Map<string, Font>();
/** 読み込んだフォントファイルの、見本表示用の登録名 */
const customFaces = new Map<string, Promise<string | null>>();
const CUSTOM_PREFIX = 'file:';

const syncers: (() => void)[] = [];
const onSync = (fn: () => void) => {
  syncers.push(fn);
  fn();
};
const syncAll = () => syncers.forEach((fn) => fn());

/** 設定を変更する。連続した操作（ステッパー長押しなど）は1つの履歴にまとめる */
function commit(mutate: (d: Design) => void) {
  mutate(design);
  const now = performance.now();
  const snapshot = JSON.stringify(design);
  if (snapshot === history[historyIndex]) {
    syncAll();
    return;
  }
  if (now - lastHistoryAt < 500 && historyIndex === history.length - 1 && historyIndex > 0) {
    history[historyIndex] = snapshot;
  } else {
    history.splice(historyIndex + 1);
    history.push(snapshot);
    if (history.length > 200) history.shift();
    historyIndex = history.length - 1;
  }
  lastHistoryAt = now;
  saveDesign(design);
  syncAll();
  scheduleRebuild();
}

function restore(index: number) {
  if (index < 0 || index >= history.length) return;
  historyIndex = index;
  design = JSON.parse(history[index]);
  lastHistoryAt = 0;
  selected.clear();
  saveDesign(design);
  syncAll();
  scheduleRebuild();
}

// ───────────── DOM 小道具 ─────────────

type Attrs = Record<string, string | number | boolean | ((e: Event) => void)>;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: (Node | string | null)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof v === 'function') el.addEventListener(k.replace(/^on/, ''), v as EventListener);
    else if (k === 'class') el.className = String(v);
    else if (typeof v === 'boolean') {
      if (v) el.setAttribute(k, '');
    } else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c != null) el.append(c);
  return el;
}

function section(title: string, ...children: (Node | null)[]) {
  return h('section', { class: 'section' }, h('h2', {}, title), ...children);
}

function field(label: string, ...children: (Node | null)[]) {
  // ステッパーの単位は、値と重ならないように見出し側に出す
  const unit = children.find((c): c is HTMLElement => c instanceof HTMLElement && !!c.dataset.unit)?.dataset.unit;
  return h('div', { class: 'field' }, h('h3', {}, label, unit ? h('small', { class: 'unit' }, unit) : null), ...children);
}

interface StepperOpts {
  get: () => number;
  set: (v: number) => void;
  step: number;
  min: number;
  max: number;
  digits?: number;
  unit?: string;
}

function stepper(o: StepperOpts) {
  const input = h('input', { type: 'text', inputmode: 'decimal', class: 'stepper-input' });
  const clamp = (v: number) => Math.min(o.max, Math.max(o.min, v));
  const fmt = (v: number) => v.toFixed(o.digits ?? 1);
  const apply = (v: number) => {
    if (!Number.isFinite(v)) return syncInput();
    const r = clamp(Math.round(v / o.step) * o.step);
    commit(() => o.set(Number(r.toFixed(6))));
  };
  const syncInput = () => {
    if (document.activeElement !== input) input.value = fmt(o.get());
  };
  input.addEventListener('change', () => apply(Number(input.value)));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') input.blur();
    if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
      e.preventDefault();
      apply(o.get() + (e.key === 'ArrowUp' ? o.step : -o.step));
      input.value = fmt(o.get());
    }
  });
  input.addEventListener('blur', syncInput);
  const btn = (dir: number, label: string) => {
    let timer = 0;
    const tick = () => apply(o.get() + dir * o.step);
    const stop = () => clearInterval(timer);
    return h(
      'button',
      {
        type: 'button',
        class: 'stepper-btn',
        'aria-label': label,
        onpointerdown: (e: Event) => {
          (e as PointerEvent).preventDefault();
          tick();
          stop();
          timer = window.setTimeout(() => (timer = window.setInterval(tick, 70)), 380);
        },
        onpointerup: stop,
        onpointerleave: stop,
      },
      dir < 0 ? '−' : '+',
    );
  };
  onSync(syncInput);
  const el = h('div', { class: 'stepper' }, btn(-1, '減らす'), input, btn(1, '増やす'));
  if (o.unit) el.dataset.unit = o.unit;
  return el;
}

function segmented<T extends string>(options: { value: T; label: string; icon?: string }[], get: () => T, set: (v: T) => void) {
  const buttons = options.map((opt) => {
    const b = h('button', { type: 'button', class: 'seg-btn', onclick: () => commit(() => set(opt.value)) });
    if (opt.icon) b.append(icon(opt.icon));
    b.append(opt.label);
    return { b, opt };
  });
  onSync(() => buttons.forEach(({ b, opt }) => b.classList.toggle('on', get() === opt.value)));
  return h('div', { class: 'segmented' }, ...buttons.map((x) => x.b));
}

function toggle(label: string, get: () => boolean, set: (v: boolean) => void, hint?: string) {
  const input = h('input', { type: 'checkbox', onchange: () => commit(() => set(input.checked)) });
  onSync(() => (input.checked = get()));
  return h('label', { class: 'toggle' }, input, h('span', { class: 'switch' }), h('span', { class: 'toggle-text' }, label, hint ? h('small', {}, hint) : null));
}

function row(...children: Node[]) {
  return h('div', { class: 'row' }, ...children);
}

function showWhen(el: HTMLElement, cond: () => boolean) {
  onSync(() => (el.hidden = !cond()));
  return el;
}

// ───────────── パネル: テキスト ─────────────

const SYMBOLS = Array.from('★☆♥♡♪♫♂♀✿❀☀☁☂✦✧♠♣♦☺✌✓');

function textSection() {
  const textarea = h('textarea', { rows: 3, placeholder: 'テキストを入力（改行で2段に）', spellcheck: 'false' });
  // 日本語入力の変換中は確定するまで反映しない（途中のローマ字で形状を作り直さない）
  textarea.addEventListener('compositionend', () => textarea.dispatchEvent(new Event('input')));
  textarea.addEventListener('input', (e) => {
    if ((e as InputEvent).isComposing) return;
    let next = textarea.value.replace(/\r\n?/g, '\n');
    const parts = next.split('\n');
    if (parts.length > 2) {
      next = parts[0] + '\n' + parts.slice(1).join('');
      const pos = textarea.selectionStart;
      textarea.value = next;
      textarea.setSelectionRange(pos - 1, pos - 1);
    }
    commit((d) => {
      d.styles = remapStyles(d.text, next, d.styles);
      d.text = next;
    });
  });
  onSync(() => {
    if (textarea.value !== design.text) textarea.value = design.text;
  });

  const symbols = h(
    'div',
    { class: 'symbols' },
    ...SYMBOLS.map((s) =>
      h(
        'button',
        {
          type: 'button',
          class: 'symbol',
          title: `${s} を挿入`,
          onclick: () => {
            const start = textarea.selectionStart ?? textarea.value.length;
            const end = textarea.selectionEnd ?? start;
            textarea.setRangeText(s, start, end, 'end');
            textarea.dispatchEvent(new Event('input'));
            textarea.focus();
          },
        },
        s,
      ),
    ),
  );

  return section(
    'テキスト',
    field('入力', textarea, symbols),
    field(
      '文字の向き',
      segmented(
        [
          { value: 'horizontal', label: '横書き', icon: 'horizontal' },
          { value: 'vertical', label: '縦書き', icon: 'vertical' },
        ],
        () => design.direction,
        (v) => (design.direction = v),
      ),
    ),
    fontField(),
    field('テキストサイズ', stepper({ get: () => design.size, set: (v) => (design.size = v), step: 1, min: 4, max: 120, digits: 0, unit: 'mm' })),
    row(
      field('文字の間隔', stepper({ get: () => design.letterSpacing, set: (v) => (design.letterSpacing = v), step: 0.1, min: -10, max: 30, unit: 'mm' })),
      field('行の間隔', stepper({ get: () => design.lineHeight, set: (v) => (design.lineHeight = v), step: 0.05, min: 0.3, max: 3, digits: 2 })),
    ),
    showWhen(
      h(
        'div',
        {},
        row(
          field('2段目のサイズ', stepper({ get: () => Math.round(design.line2Scale * 100), set: (v) => (design.line2Scale = v / 100), step: 5, min: 20, max: 300, digits: 0, unit: '%' })),
          field(
            '2段目のずらし',
            stepper({
              get: () => design.lineShift[1],
              set: (v) => (design.lineShift = [design.lineShift[0], v]),
              step: 0.5,
              min: -200,
              max: 200,
              unit: 'mm',
            }),
          ),
        ),
      ),
      () => design.text.includes('\n'),
    ),
    field(
      '揃え',
      segmented(
        [
          { value: 'start', label: '先頭', icon: 'alignStart' },
          { value: 'center', label: '中央', icon: 'alignCenter' },
          { value: 'end', label: '末尾', icon: 'alignEnd' },
        ],
        () => design.align,
        (v) => (design.align = v),
      ),
    ),
    field('湾曲', curveControl()),
  );
}

function curveControl() {
  const range = h('input', { type: 'range', min: -180, max: 180, step: 1, class: 'range' });
  range.addEventListener('input', () => commit((d) => (d.curve = Number(range.value))));
  onSync(() => (range.value = String(design.curve)));
  return h('div', { class: 'range-row' }, range, stepper({ get: () => design.curve, set: (v) => (design.curve = v), step: 1, min: -180, max: 180, digits: 0, unit: '°' }));
}

// ───────────── パネル: フォント ─────────────

let catalog: CatalogFont[] = [];

function fontField() {
  const input = h('input', { type: 'text', class: 'font-input', placeholder: 'フォントを検索', autocomplete: 'off', spellcheck: 'false' });
  const list = h('div', { class: 'font-list', role: 'listbox' });
  const jpOnly = h('input', { type: 'checkbox', checked: true });
  const weight = h('select', { class: 'weight-select', 'aria-label': '太さ' });
  const fileInput = h('input', { type: 'file', accept: '.ttf,.otf,.woff,.woff2', hidden: true });

  const displayName = () => (design.font.family.startsWith(CUSTOM_PREFIX) ? design.font.family.slice(CUSTOM_PREFIX.length) : design.font.family);
  const currentEntry = () => catalog.find((f) => f.family === design.font.family);

  /** 見本に使う文字。日本語フォントには入力中の1段目、それ以外は英数字の見本 */
  const sampleFor = (f: CatalogFont) => {
    const first = Array.from(design.text.split('\n')[0].trim()).slice(0, 10).join('');
    if (f.subsets.includes('japanese')) return first || 'あいう漢字';
    const latin = Array.from(first).filter((c) => /[\x21-\x7e]/.test(c)).join('');
    return latin || 'Abc 123';
  };

  // 一覧に見えている行だけフォントを読み込む
  const observer = new IntersectionObserver(
    (entries) => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const el = entry.target as HTMLElement;
        observer.unobserve(el);
        const f = catalog.find((c) => c.family === el.dataset.family);
        if (!f) continue;
        const sample = sampleFor(f);
        loadPreviewFace(f.family, nearestWeight(f.weights, design.font.weight), f.family + sample).then((alias) => {
          if (!alias) return;
          el.style.setProperty('--preview-font', `'${alias}'`);
          el.classList.add('loaded');
        });
      }
    },
    { root: list, rootMargin: '120px 0px' },
  );

  const renderList = () => {
    observer.disconnect();
    const q = input.value.trim().toLowerCase();
    const items = catalog
      .filter((f) => (!jpOnly.checked || f.subsets.includes('japanese')) && (!q || f.family.toLowerCase().includes(q)))
      .slice(0, 80);
    list.replaceChildren(
      ...items.map((f) => {
        const item = h(
          'button',
          {
            type: 'button',
            class: `font-item${f.family === design.font.family ? ' on' : ''}`,
            onmousedown: (e: Event) => e.preventDefault(),
            onclick: () => {
              commit((d) => (d.font = { family: f.family, weight: nearestWeight(f.weights, d.font.weight) }));
              input.blur();
            },
          },
          h('span', { class: 'font-item-head' }, h('span', { class: 'font-name' }, f.family), h('small', {}, f.subsets.includes('japanese') ? '日本語' : f.category)),
          h('span', { class: 'font-sample' }, sampleFor(f)),
        );
        item.dataset.family = f.family;
        observer.observe(item);
        return item;
      }),
    );
    if (!items.length) list.append(h('div', { class: 'font-empty' }, '見つかりませんでした'));
  };

  /** 閉じているときの入力欄も、選んでいるフォントで表示する */
  const syncInputFace = () => {
    const fam = design.font.family;
    const entry = currentEntry();
    const facePromise = fam.startsWith(CUSTOM_PREFIX)
      ? (customFaces.get(fam.slice(CUSTOM_PREFIX.length)) ?? Promise.resolve(null))
      : loadPreviewFace(fam, entry ? nearestWeight(entry.weights, design.font.weight) : design.font.weight, fam);
    facePromise.then((alias) => {
      if (design.font.family !== fam) return;
      input.style.setProperty('--preview-font', alias ? `'${alias}'` : 'inherit');
    });
  };

  input.addEventListener('focus', () => {
    input.value = '';
    list.classList.add('open');
    renderList();
  });
  input.addEventListener('input', renderList);
  input.addEventListener('blur', () => {
    list.classList.remove('open');
    input.value = displayName();
  });
  jpOnly.addEventListener('change', renderList);
  weight.addEventListener('change', () => commit((d) => (d.font.weight = Number(weight.value))));
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    try {
      const font = await parseFontBinary(new Uint8Array(await file.arrayBuffer()));
      const name = file.name.replace(/\.(ttf|otf|woff2?)$/i, '');
      customFonts.set(name, font);
      customFaces.set(name, file.arrayBuffer().then((buf) => registerFace(buf)));
      commit((d) => (d.font = { family: CUSTOM_PREFIX + name, weight: 400 }));
    } catch {
      setStatus('このフォントファイルは読み込めませんでした', 'error');
    }
    fileInput.value = '';
  });

  const WEIGHT_NAMES: Record<number, string> = { 100: '極細', 200: '細', 300: 'やや細', 400: '標準', 500: '中', 600: 'やや太', 700: '太', 800: '極太', 900: '最太' };
  const syncWeights = () => {
    const entry = currentEntry();
    const weights = entry?.weights ?? [400];
    weight.replaceChildren(...weights.map((w) => h('option', { value: w }, `${w} ${WEIGHT_NAMES[w] ?? ''}`)));
    weight.value = String(design.font.weight);
    weight.disabled = weights.length < 2;
  };
  let facedFor = '';
  onSync(() => {
    if (document.activeElement !== input) input.value = displayName();
    syncWeights();
    if (facedFor !== `${design.font.family}|${design.font.weight}`) {
      facedFor = `${design.font.family}|${design.font.weight}`;
      syncInputFace();
    }
  });

  fetchCatalog().then((c) => {
    catalog = c;
    syncWeights();
    syncInputFace();
  });

  return field(
    'フォント選択',
    h('div', { class: 'font-picker' }, input, icon('chevron', 'font-chevron'), list),
    h(
      'div',
      { class: 'font-options' },
      weight,
      h('label', { class: 'check' }, jpOnly, '日本語のみ'),
      h('button', { type: 'button', class: 'link-btn', onclick: () => fileInput.click() }, 'ファイルから'),
      fileInput,
    ),
  );
}

// ───────────── パネル: 文字ごとの色 ─────────────

function charSection() {
  const chips = h('div', { class: 'chips' });
  const colorButtons = h('div', { class: 'char-colors' });
  const controls = h('div', { class: 'char-controls' });
  const hint = h('p', { class: 'hint' }, '文字を選んで、色・大きさ・位置を変えられます');

  const styleOf = (i: number): CharStyle => ({ ...DEFAULT_CHAR_STYLE, ...design.styles[i] });
  const first = () => [...selected][0];
  const updateSelected = (fn: (s: CharStyle) => void) =>
    commit((d) => {
      for (const i of selected) {
        const s = styleOf(i);
        fn(s);
        d.styles[i] = s;
      }
    });

  onSync(() => {
    const chars = Array.from(design.text);
    for (const i of [...selected]) if (i >= chars.length || chars[i] === '\n') selected.delete(i);
    chips.replaceChildren(
      ...chars.map((ch, i) => {
        if (ch === '\n') return h('span', { class: 'chip-break' });
        const s = styleOf(i);
        const chip = h(
          'button',
          {
            type: 'button',
            class: `chip${selected.has(i) ? ' on' : ''}${/\s/.test(ch) ? ' space' : ''}`,
            title: '選択（Shift で範囲選択）',
            onclick: (e: Event) => {
              const me = e as MouseEvent;
              const anchor = first();
              if (me.shiftKey && anchor !== undefined) {
                const [a, b] = [Math.min(anchor, i), Math.max(anchor, i)];
                for (let k = a; k <= b; k++) if (chars[k] !== '\n') selected.add(k);
              } else if (me.metaKey || me.ctrlKey) {
                if (selected.has(i)) selected.delete(i);
                else selected.add(i);
              } else if (selected.size === 1 && selected.has(i)) {
                selected.clear();
              } else {
                selected.clear();
                selected.add(i);
              }
              syncAll();
            },
          },
          /\s/.test(ch) ? '␣' : ch,
        );
        chip.style.setProperty('--chip', design.colors.text[s.color] ?? design.colors.text[0]);
        return chip;
      }),
    );
    const has = selected.size > 0;
    controls.hidden = !has;
    hint.hidden = has;
    colorButtons.replaceChildren(
      ...design.colors.text.map((c, ci) => {
        const b = h(
          'button',
          {
            type: 'button',
            class: `color-dot${has && [...selected].every((i) => styleOf(i).color === ci) ? ' on' : ''}`,
            title: `文字色 ${ci + 1}`,
            onclick: () => updateSelected((s) => (s.color = ci)),
          },
          String(ci + 1),
        );
        b.style.setProperty('--dot', c);
        return b;
      }),
    );
  });

  const selectAll = h(
    'button',
    {
      type: 'button',
      class: 'link-btn',
      onclick: () => {
        Array.from(design.text).forEach((ch, i) => ch !== '\n' && selected.add(i));
        syncAll();
      },
    },
    'すべて選択',
  );

  controls.append(
    field('色', colorButtons),
    field('大きさ', stepper({ get: () => (first() === undefined ? 100 : Math.round(styleOf(first()!).scale * 100)), set: (v) => updateSelected((s) => (s.scale = v / 100)), step: 5, min: 10, max: 400, digits: 0, unit: '%' })),
    row(
      field('左右', stepper({ get: () => (first() === undefined ? 0 : styleOf(first()!).dx), set: (v) => updateSelected((s) => (s.dx = v)), step: 0.5, min: -100, max: 100, unit: 'mm' })),
      field('上下', stepper({ get: () => (first() === undefined ? 0 : styleOf(first()!).dy), set: (v) => updateSelected((s) => (s.dy = v)), step: 0.5, min: -100, max: 100, unit: 'mm' })),
    ),
  );

  return section('文字ごとの色と大きさ', h('div', { class: 'chips-head' }, hint, selectAll), chips, controls);
}

// ───────────── パネル: カラー ─────────────

function colorSection() {
  const list = h('div', { class: 'color-list' });
  const swatches = h('div', { class: 'swatches' });

  const colorRow = (label: string, get: () => string, set: (v: string) => void, key: number, removable: boolean, onRemove?: () => void) => {
    const input = h('input', { type: 'color', class: 'color-input', 'aria-label': label });
    input.value = get().toLowerCase();
    input.addEventListener('input', () => commit(() => set(input.value.toUpperCase())));
    const r = h(
      'div',
      { class: `color-row${activeColor === key ? ' on' : ''}`, onclick: () => ((activeColor = key), syncAll()) },
      h('span', { class: 'color-wrap' }, input),
      h('span', { class: 'color-label' }, label),
      h('code', {}, get()),
      removable ? h('button', { type: 'button', class: 'icon-btn', title: 'この色を削除', onclick: (e: Event) => (e.stopPropagation(), onRemove?.()) }, icon('close')) : null,
    );
    return r;
  };

  onSync(() => {
    if (activeColor >= design.colors.text.length) activeColor = -1;
    list.replaceChildren(
      colorRow('下地（縁取り）', () => design.colors.base, (v) => (design.colors.base = v), -1, false),
      ...design.colors.text.map((_, ci) =>
        colorRow(
          `文字色 ${ci + 1}`,
          () => design.colors.text[ci],
          (v) => (design.colors.text[ci] = v),
          ci,
          design.colors.text.length > 1,
          () =>
            commit((d) => {
              d.colors.text.splice(ci, 1);
              d.styles = d.styles.map((s) => ({ ...s, color: s.color === ci ? 0 : s.color > ci ? s.color - 1 : s.color }));
            }),
        ),
      ),
    );
    if (design.colors.text.length < MAX_TEXT_COLORS)
      list.append(
        h(
          'button',
          {
            type: 'button',
            class: 'add-color',
            onclick: () =>
              commit((d) => {
                d.colors.text.push(FILAMENT_SWATCHES.find((c) => !d.colors.text.includes(c) && c !== d.colors.base) ?? '#FFFFFF');
                activeColor = d.colors.text.length - 1;
              }),
          },
          icon('plus'),
          '文字色を追加',
        ),
      );
    const current = activeColor === -1 ? design.colors.base : design.colors.text[activeColor];
    swatches.replaceChildren(
      ...FILAMENT_SWATCHES.map((c) => {
        const b = h('button', {
          type: 'button',
          class: `swatch${c === current ? ' on' : ''}`,
          title: c,
          onclick: () =>
            commit((d) => {
              if (activeColor === -1) d.colors.base = c;
              else d.colors.text[activeColor] = c;
            }),
        });
        b.style.setProperty('--sw', c);
        return b;
      }),
    );
  });

  return section('カラー（フィラメント）', list, field('よく使う色', swatches));
}

// ───────────── パネル: アウトライン / 印刷 ─────────────

function plateSection() {
  const P = () => design.plate;
  return section(
    'アウトライン',
    field(
      '形',
      segmented(
        [
          { value: 'outline', label: '文字に沿う' },
          { value: 'rounded-rect', label: '角丸の四角' },
        ],
        () => P().baseShape,
        (v) => (P().baseShape = v),
      ),
    ),
    row(
      field('縁取りの幅', stepper({ get: () => P().border, set: (v) => (P().border = v), step: 0.5, min: 0.5, max: 30, unit: 'mm' })),
      showWhen(field('角の丸み', stepper({ get: () => P().cornerRadius, set: (v) => (P().cornerRadius = v), step: 0.5, min: 0, max: 50, unit: 'mm' })), () => P().baseShape === 'rounded-rect'),
    ),
    showWhen(h('div', {}, toggle('文字の内側を埋める', () => P().fillHoles, (v) => (P().fillHoles = v))), () => P().baseShape === 'outline'),
    row(
      field('下地の厚さ', stepper({ get: () => P().baseThickness, set: (v) => (P().baseThickness = v), step: 0.2, min: 0.4, max: 20, unit: 'mm' })),
      field('文字の厚さ', stepper({ get: () => P().textHeight, set: (v) => (P().textHeight = v), step: 0.2, min: 0.2, max: 20, unit: 'mm' })),
    ),
    toggle('キーホルダー穴', () => P().keyring, (v) => (P().keyring = v)),
    showWhen(
      row(
        field('穴の直径', stepper({ get: () => P().keyringHole, set: (v) => (P().keyringHole = v), step: 0.5, min: 1, max: 20, unit: 'mm' })),
        field('穴まわりの幅', stepper({ get: () => P().keyringWall, set: (v) => (P().keyringWall = v), step: 0.5, min: 1, max: 10, unit: 'mm' })),
      ),
      () => P().keyring,
    ),
  );
}

function printSection() {
  const P = () => design.plate;
  return section(
    '色ごとに印刷して貼り合わせる',
    h('p', { class: 'hint' }, 'AMS やツールチェンジャーがないプリンター向け。下地に文字の形の溝を掘り、別々に印刷した文字パーツをはめ込んで接着できます。'),
    toggle('下地に位置合わせの溝を掘る', () => P().groove, (v) => (P().groove = v)),
    showWhen(
      row(
        field('溝の深さ', stepper({ get: () => P().grooveDepth, set: (v) => (P().grooveDepth = v), step: 0.2, min: 0.2, max: 10, unit: 'mm' })),
        field('すき間', stepper({ get: () => P().grooveClearance, set: (v) => (P().grooveClearance = v), step: 0.05, min: 0, max: 1, digits: 2, unit: 'mm' })),
      ),
      () => P().groove,
    ),
  );
}

// ───────────── レイアウト ─────────────

const app = document.querySelector<HTMLDivElement>('#app')!;
const viewport = h('div', { class: 'viewport' });
const status = h('div', { class: 'status', role: 'status' });
const exportBtn = h('button', { type: 'button', class: 'primary', onclick: () => doExport() }, icon('download'), '書き出す');

function toolButton(name: string, label: string, onclick: () => void, extraClass = '') {
  return h('button', { type: 'button', class: `tool ${extraClass}`, onclick, title: label }, icon(name), h('span', {}, label));
}

const undoBtn = toolButton('undo', '元に戻す', () => restore(historyIndex - 1));
const redoBtn = toolButton('redo', 'やり直す', () => restore(historyIndex + 1));
onSync(() => {
  undoBtn.toggleAttribute('disabled', historyIndex <= 0);
  redoBtn.toggleAttribute('disabled', historyIndex >= history.length - 1);
});

let viewer: Viewer;
const explodeBtn = toolButton('layers', '分解表示', () => {
  exploded = !exploded;
  viewer.setExploded(exploded);
  explodeBtn.classList.toggle('on', exploded);
});

const panel = h(
  'aside',
  { class: 'panel' },
  h('div', { class: 'panel-scroll' }, textSection(), charSection(), colorSection(), plateSection(), printSection(), h('p', { class: 'credit' }, 'フォント: Google Fonts（各フォントのライセンスに従います）')),
  h(
    'div',
    { class: 'panel-footer' },
    segmented(
      [
        { value: 'stl', label: '色ごと（STL）' },
        { value: '3mf', label: 'まとめて（3MF）' },
      ],
      () => exportMode,
      (v) => (exportMode = v),
    ),
    exportBtn,
  ),
);

const toolbar = h(
  'header',
  { class: 'toolbar' },
  h('div', { class: 'brand' }, h('span', { class: 'brand-mark' }), 'フィラもじ'),
  h('div', { class: 'tools' }, undoBtn, redoBtn, h('span', { class: 'tool-sep' }), explodeBtn),
  h(
    'button',
    {
      type: 'button',
      class: 'ghost-btn',
      onclick: () => {
        if (confirmReset()) {
          design = createDefaultDesign();
          commit(() => {});
        }
      },
    },
    '最初から作る',
  ),
);

function confirmReset() {
  return design.text === '' || window.confirm('今のデザインを破棄して、最初の状態に戻しますか？');
}

const viewCard = h(
  'div',
  { class: 'view-card' },
  toolButton('reset', 'ズームリセット', () => viewer.resetView(), 'small'),
  toolButton('top', '真上から', () => viewer.topView(), 'small'),
);

app.append(panel, h('main', { class: 'stage' }, toolbar, viewport));
viewport.append(viewCard, status);
viewer = new Viewer(viewport);
// 開発時だけ、スクリーンショット撮影用に視点を操作できるようにする
if (import.meta.env.DEV) (window as unknown as { __viewer: Viewer }).__viewer = viewer;

window.addEventListener('keydown', (e) => {
  const target = e.target as HTMLElement;
  if (target.matches('input, textarea, select')) return;
  if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'z') {
    e.preventDefault();
    restore(historyIndex + (e.shiftKey ? 1 : -1));
  }
});

// ───────────── 形状の生成 ─────────────

let latest: { meshes: PlateMeshes; colors: { base: string; text: string[] }; name: string } | null = null;
let rebuildTimer = 0;
let generation = 0;

function scheduleRebuild() {
  clearTimeout(rebuildTimer);
  rebuildTimer = window.setTimeout(rebuild, 90);
}

function setStatus(message: string, kind: 'info' | 'warn' | 'error' | 'busy' = 'info') {
  status.className = `status ${kind}`;
  status.replaceChildren(...(kind === 'busy' ? [h('span', { class: 'spinner' })] : []), ...message.split('\n').map((m, i) => (i ? h('div', {}, m) : m)));
}

async function rebuild() {
  const gen = ++generation;
  // 書き出しは、今の設定から作り終えた形状だけを対象にする
  latest = null;
  exportBtn.disabled = true;
  const d = structuredClone(design);
  const errors = validatePlate(d.plate);
  if (errors.length) {
    setStatus(errors.join('\n'), 'error');
    return;
  }
  if (!d.text.trim()) {
    viewer.setParts([]);
    latest = null;
    setStatus('テキストを入力してください');
    return;
  }

  let fonts: Font[];
  try {
    const slow = window.setTimeout(() => gen === generation && setStatus('フォントを読み込み中…', 'busy'), 250);
    const primary = d.font.family.startsWith(CUSTOM_PREFIX)
      ? customFonts.get(d.font.family.slice(CUSTOM_PREFIX.length))
      : await loadGoogleFont(d.font.family, d.font.weight, d.text);
    if (!primary) {
      commit((x) => (x.font = createDefaultDesign().font));
      return;
    }
    const fallbacks = await loadFallbackFonts(d.font.weight, d.text);
    clearTimeout(slow);
    fonts = [primary, ...fallbacks];
  } catch (e) {
    if (gen === generation) setStatus(e instanceof Error ? e.message : 'フォントを読み込めませんでした', 'error');
    return;
  }
  if (gen !== generation) return;

  const t0 = performance.now();
  const layout = layoutText(fonts, d);
  const plate2D = buildPlate2D(layout.glyphs, d.plate);
  const meshes = buildPlateMeshes(plate2D, d.plate);
  const ms = performance.now() - t0;

  const firstLine = (d.text.split('\n')[0].match(/[\p{L}\p{N}]+/gu) ?? []).join('').slice(0, 24) || 'filamoji';
  latest = { meshes, colors: d.colors, name: firstLine };
  exportBtn.disabled = false;
  viewer.setParts([
    { key: 'base', color: d.colors.base, positions: meshes.base.positions, lift: 0 },
    ...meshes.layers.map((l) => ({ key: `text-${l.id}`, color: d.colors.text[l.id as number] ?? '#ffffff', positions: l.positions, lift: d.plate.baseThickness + 6 })),
  ]);

  const box = measure(meshes);
  const lines = [`${box.x.toFixed(1)} × ${box.y.toFixed(1)} × ${box.z.toFixed(1)} mm ・ ${meshes.layers.length + 1} 色`];
  if (layout.missing.length) lines.push(`このフォントにない文字: ${layout.missing.join(' ')}`);
  setStatus(lines.join('\n'), layout.missing.length ? 'warn' : 'info');
  if (ms > 400) console.info(`[filamoji] rebuild ${ms.toFixed(0)}ms`);
}

function measure(m: PlateMeshes) {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity, maxZ = 0;
  for (const part of [m.base, ...m.layers]) {
    const p = part.positions;
    for (let i = 0; i < p.length; i += 3) {
      if (p[i] < minX) minX = p[i];
      if (p[i] > maxX) maxX = p[i];
      if (p[i + 1] < minY) minY = p[i + 1];
      if (p[i + 1] > maxY) maxY = p[i + 1];
      if (p[i + 2] > maxZ) maxZ = p[i + 2];
    }
  }
  return { x: maxX - minX, y: maxY - minY, z: maxZ };
}

// ───────────── 書き出し ─────────────

function download(data: Uint8Array, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([data as BlobPart], { type }));
  const a = h('a', { href: url, download: filename });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

function doExport() {
  if (!latest) return;
  const { meshes, colors, name } = latest;
  const hex = (c: string) => c.replace('#', '').toUpperCase();
  if (exportMode === '3mf') {
    const parts = [
      { name: `下地 ${colors.base}`, color: colors.base, positions: meshes.base.positions },
      ...meshes.layers.map((l) => ({ name: `文字色${(l.id as number) + 1} ${colors.text[l.id as number]}`, color: colors.text[l.id as number], positions: l.positions })),
    ];
    download(to3MF(parts), `${name}.3mf`, 'model/3mf');
    return;
  }
  // 色ごとに別々に印刷するので、文字パーツは底面を z=0 に下ろす
  const files: Record<string, Uint8Array> = {
    [`1_base_${hex(colors.base)}.stl`]: toSTL(meshes.base.positions, 'base'),
  };
  meshes.layers.forEach((l, i) => {
    const lowered = l.positions.slice();
    for (let k = 2; k < lowered.length; k += 3) lowered[k] -= meshes.textBottom;
    files[`${i + 2}_text${(l.id as number) + 1}_${hex(colors.text[l.id as number])}.stl`] = toSTL(lowered, `text-${(l.id as number) + 1}`);
  });
  download(zipFiles(files), `${name}_by-color.zip`, 'application/zip');
}

syncAll();
scheduleRebuild();
