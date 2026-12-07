import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as opentype from 'opentype.js';
import { unzipSync, strFromU8 } from 'fflate';
import { layoutText } from '../src/core/layout';
import type { TextLayoutParams } from '../src/core/layout';
import { buildPlate2D, validatePlate } from '../src/core/plate';
import type { PlateParams } from '../src/core/plate';
import { buildPlateMeshes, weld } from '../src/core/mesh';
import { to3MF, toSTL } from '../src/core/export';
import { offset, intersection, difference, union, SCALE } from '../src/core/clip';

const loadFont = (name: string) => {
  const buf = readFileSync(new URL(`./fixtures/${name}`, import.meta.url));
  return opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
};
const noto = loadFont('noto-sans-jp-800-subset.ttf');
const pacifico = loadFont('pacifico-subset.ttf');

const layout: TextLayoutParams = {
  text: 'ゆず回顔\nYuzu Lab 0123',
  styles: [],
  direction: 'horizontal',
  size: 16,
  line2Scale: 0.6,
  lineHeight: 1.1,
  letterSpacing: 0.3,
  align: 'center',
  lineShift: [0, 0],
  curve: 0,
};
/** 「ゆず」を色1、「回顔」を色2 にし、段の間隔を詰めて色の違う文字同士を重ねる */
const multiColor: TextLayoutParams = {
  ...layout,
  lineHeight: 0.7,
  styles: Array.from(layout.text).map((_, i) => ({ color: i < 2 ? 0 : i < 4 ? 1 : 2, scale: 1, dx: 0, dy: 0 })),
};
const plate: PlateParams = {
  baseShape: 'outline',
  border: 3,
  cornerRadius: 3,
  fillHoles: true,
  baseThickness: 3,
  textHeight: 1.2,
  groove: false,
  grooveDepth: 1,
  grooveClearance: 0.15,
  keyring: false,
  keyringHole: 4,
  keyringWall: 2,
};

/** すべての辺がちょうど2つの三角形に、逆向きで共有されていること（閉じた向き付け可能な立体） */
function assertWatertight(positions: Float32Array) {
  const { indices } = weld(positions);
  const edges = new Map<string, number>();
  for (let i = 0; i < indices.length; i += 3) {
    const t = [indices[i], indices[i + 1], indices[i + 2]];
    if (t[0] === t[1] || t[1] === t[2] || t[0] === t[2]) continue;
    for (let k = 0; k < 3; k++) {
      const key = `${t[k]}>${t[(k + 1) % 3]}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
  }
  const bad: string[] = [];
  for (const [key, count] of edges) {
    const [a, b] = key.split('>');
    if (count !== 1 || edges.get(`${b}>${a}`) !== 1) bad.push(key);
  }
  expect(bad.length, `非多様体の辺: ${bad.slice(0, 5).join(', ')}`).toBe(0);
}

/** 符号付き体積（外向き法線なら正） */
function volume(positions: Float32Array) {
  let v = 0;
  for (let i = 0; i < positions.length; i += 9) {
    const [ax, ay, az, bx, by, bz, cx, cy, cz] = positions.slice(i, i + 9);
    v += (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }
  return v;
}

describe('文字の配置', () => {
  it('2段のテキストを中心に配置し、主フォントにない文字はフォールバックで描く', () => {
    const r = layoutText([pacifico, noto], layout);
    expect(r.missing).toEqual([]);
    expect(r.fallbackUsed).toEqual(expect.arrayContaining(['ゆ', 'ず', '0']));
    expect(r.glyphs.length).toBe(15); // 空白を除いた文字数
  });

  it('どちらのフォントにもない文字は missing として報告する', () => {
    const r = layoutText([noto], { ...layout, text: 'ゆ★' });
    expect(r.missing).toEqual(['★']);
  });
});

describe('プレートの立体', () => {
  const glyphs = layoutText([noto], layout).glyphs;
  const multiGlyphs = layoutText([noto], multiColor).glyphs;

  it.each([
    ['縁取り', {}],
    ['縁取り＋溝', { groove: true }],
    ['縁取り（穴を埋めない）＋溝', { groove: true, fillHoles: false }],
    ['角丸長方形＋溝＋キーホルダー穴', { baseShape: 'rounded-rect' as const, groove: true, keyring: true }],
    ['縁取り＋キーホルダー穴', { keyring: true }],
  ])('%s: 下地も文字も閉じた立体になる', (_, over) => {
    const p = { ...plate, ...over };
    expect(validatePlate(p)).toEqual([]);
    for (const g of [glyphs, multiGlyphs]) {
      const meshes = buildPlateMeshes(buildPlate2D(g, p), p);
      for (const part of [meshes.base, ...meshes.layers]) {
      expect(part.positions.length).toBeGreaterThan(0);
      assertWatertight(part.positions);
        expect(volume(part.positions)).toBeGreaterThan(0);
      }
    }
  });

  it('溝ありでは文字パーツが溝の底から立ち上がり、下地の体積は溝の分だけ減る', () => {
    const solid = buildPlateMeshes(buildPlate2D(glyphs, plate), plate);
    const p = { ...plate, groove: true };
    const plate2D = buildPlate2D(glyphs, p);
    const grooved = buildPlateMeshes(plate2D, p);
    expect(grooved.textBottom).toBeCloseTo(plate.baseThickness - plate.grooveDepth);
    expect(volume(grooved.base.positions)).toBeLessThan(volume(solid.base.positions));

    // 文字パーツは溝の中に収まり、片側 grooveClearance のすき間がある
    const text = plate2D.text;
    expect(difference(text, plate2D.pocket)).toEqual([]);
    expect(volume(grooved.layers[0].positions)).toBeGreaterThan(volume(solid.layers[0].positions));
    const shrunkPocket = offset(plate2D.pocket, -(p.grooveClearance - 0.03) * SCALE);
    expect(difference(text, shrunkPocket)).toEqual([]);
    expect(intersection(text, plate2D.baseTop)).toEqual([]);
  });

  it('色の違う文字が重なったら後ろの文字を優先し、色ごとのパーツは重ならない', () => {
    const flat = buildPlate2D(multiGlyphs, plate);
    expect(flat.layers.map((l) => l.color)).toEqual([0, 1, 2]);
    // 1段目「回顔」と2段目の英字が重なっている（テストの前提）
    const line1 = flat.layers.find((l) => l.color === 1)!.paths;
    const rawLine2 = multiGlyphs.filter((g) => g.color === 2).flatMap((g) => g.contours);
    expect(intersection(union(multiGlyphs.filter((g) => g.color === 1).flatMap((g) => g.contours)), union(rawLine2)).length).toBeGreaterThan(0);
    // 後ろにある英字（色2）が優先され、色1から削られている
    expect(intersection(line1, union(rawLine2))).toEqual([]);

    // 溝ありでは色の境目にもすき間が空く
    const p = { ...plate, groove: true };
    const grooved = buildPlate2D(multiGlyphs, p);
    for (const a of grooved.layers)
      for (const b of grooved.layers) {
        if (a === b) continue;
        expect(intersection(offset(a.paths, (p.grooveClearance / 2 - 0.03) * SCALE), offset(b.paths, (p.grooveClearance / 2 - 0.03) * SCALE))).toEqual([]);
        expect(difference(a.paths, grooved.pocket)).toEqual([]);
      }
  });

  it('縦書き・湾曲でも閉じた立体になる', () => {
    for (const over of [{ direction: 'vertical' as const }, { curve: 60 }, { direction: 'vertical' as const, curve: -40 }]) {
      const g = layoutText([noto], { ...layout, ...over }).glyphs;
      const p = { ...plate, groove: true };
      const meshes = buildPlateMeshes(buildPlate2D(g, p), p);
      for (const part of [meshes.base, ...meshes.layers]) assertWatertight(part.positions);
    }
  });

  it('縦書きでは1段目が右、文字は上から下に並ぶ', () => {
    const g = layoutText([noto], { ...layout, direction: 'vertical' }).glyphs;
    const center = (i: number) => {
      const pts = g[i].contours.flat();
      return { x: pts.reduce((s, p) => s + p.X, 0) / pts.length, y: pts.reduce((s, p) => s + p.Y, 0) / pts.length };
    };
    expect(center(0).y).toBeGreaterThan(center(1).y); // ゆ が ず より上
    expect(center(0).x).toBeGreaterThan(center(5).x); // 1段目が2段目より右
  });

  it('溝が下地を貫通する設定はエラーにする', () => {
    expect(validatePlate({ ...plate, groove: true, grooveDepth: 3 })).not.toEqual([]);
  });
});

describe('書き出し', () => {
  const p = { ...plate, groove: true };
  const meshes = buildPlateMeshes(buildPlate2D(layoutText([noto], layout).glyphs, p), p);

  it('STL の三角形数がメッシュと一致する', () => {
    const stl = toSTL(meshes.base.positions);
    const view = new DataView(stl.buffer);
    expect(view.getUint32(80, true)).toBe(meshes.base.positions.length / 9);
    expect(stl.length).toBe(84 + 50 * view.getUint32(80, true));
  });

  it('3MF は部品ごとのオブジェクトを1つの親にまとめる', () => {
    const file = to3MF([
      { name: '下地', color: '#ffffff', positions: meshes.base.positions },
      { name: '文字', color: '#e4007f', positions: meshes.layers[0].positions },
    ]);
    const entries = unzipSync(file);
    expect(Object.keys(entries).sort()).toEqual(['3D/3dmodel.model', '[Content_Types].xml', '_rels/.rels']);
    const model = strFromU8(entries['3D/3dmodel.model']);
    expect(model).toContain('unit="millimeter"');
    expect(model.match(/<component /g)?.length).toBe(2);
    expect(model).toContain('displaycolor="#E4007FFF"');
  });
});
