import cdt2d from 'cdt2d';
import { SCALE, toRegions } from './clip';
import type { IntPath, IntPaths, Region } from './clip';
import type { Plate2D, PlateParams } from './plate';

/** 三角形の頂点を並べた座標列 (mm, Z-up, 9 floats / 三角形) */
export type Triangles = number[];

export interface PartMesh {
  /** 'base' または文字色の番号 */
  id: 'base' | number;
  positions: Float32Array;
}

/**
 * 下段 lower を z0..zm、上段 upper を zm..z1 に積んだ1つの閉じた立体を作る。
 * upper は lower に含まれている前提。upper が null なら単純な柱体 (z0..z1)。
 */
export function buildStepSolid(lower: IntPaths, upper: IntPaths | null, ledge: IntPaths, z0: number, zm: number, z1: number): Triangles {
  const tris: Triangles = [];
  const lowerRegions = toRegions(lower);
  if (!upper) {
    for (const r of lowerRegions) {
      cap(tris, r, z0, false);
      cap(tris, r, z1, true);
      regionWalls(tris, r, z0, z1);
    }
    return tris;
  }
  for (const r of lowerRegions) {
    cap(tris, r, z0, false);
    regionWalls(tris, r, z0, zm);
  }
  for (const r of toRegions(upper)) {
    cap(tris, r, z1, true);
    regionWalls(tris, r, zm, z1);
  }
  for (const r of toRegions(ledge)) cap(tris, r, zm, true);
  return tris;
}

function regionWalls(tris: Triangles, r: Region, za: number, zb: number) {
  walls(tris, r.outer, za, zb);
  for (const h of r.holes) walls(tris, h, za, zb);
}

/** 材料が進行方向の左側にある輪郭に沿って、外向きの側面を張る */
function walls(tris: Triangles, path: IntPath, za: number, zb: number) {
  const n = path.length;
  for (let i = 0; i < n; i++) {
    const a = path[i];
    const b = path[(i + 1) % n];
    const ax = a.X / SCALE;
    const ay = a.Y / SCALE;
    const bx = b.X / SCALE;
    const by = b.Y / SCALE;
    tris.push(ax, ay, za, bx, by, za, bx, by, zb);
    tris.push(ax, ay, za, bx, by, zb, ax, ay, zb);
  }
}

/**
 * 面を三角形に分割して z の高さに置く。一直線に並んだ頂点があっても
 * つぶれた三角形を作らないよう、制約付きドロネー分割を使う。
 */
function cap(tris: Triangles, r: Region, z: number, up: boolean) {
  const points: [number, number][] = [];
  const edges: [number, number][] = [];
  const index = new Map<string, number>();
  const idOf = (x: number, y: number) => {
    const key = `${x},${y}`;
    let id = index.get(key);
    if (id === undefined) {
      id = points.length;
      index.set(key, id);
      points.push([x, y]);
    }
    return id;
  };
  for (const contour of [r.outer, ...r.holes]) {
    const ids = contour.map((pt) => idOf(pt.X, pt.Y));
    for (let i = 0; i < ids.length; i++) {
      const a = ids[i];
      const b = ids[(i + 1) % ids.length];
      if (a !== b) edges.push([a, b]);
    }
  }
  const faces = cdt2d(points, edges, { exterior: false });
  for (const [i, j, k] of faces) {
    const [ax, ay] = points[i];
    let [bx, by] = points[j];
    let [cx, cy] = points[k];
    const ccw = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax) > 0;
    if (ccw !== up) [bx, by, cx, cy] = [cx, cy, bx, by];
    tris.push(ax / SCALE, ay / SCALE, z, bx / SCALE, by / SCALE, z, cx / SCALE, cy / SCALE, z);
  }
}

export interface PlateMeshes {
  base: PartMesh;
  /** 文字色ごとのパーツ */
  layers: PartMesh[];
  /** 文字パーツの底面の高さ（印刷用に z=0 へ下ろすときに使う） */
  textBottom: number;
}

export function buildPlateMeshes(plate: Plate2D, p: PlateParams): PlateMeshes {
  const T = p.baseThickness;
  const grooveZ = T - p.grooveDepth;
  const base = p.groove
    ? buildStepSolid(plate.base, plate.baseTop, plate.pocket, 0, grooveZ, T)
    : buildStepSolid(plate.base, null, [], 0, 0, T);
  const textBottom = p.groove ? grooveZ : T;
  const layers = plate.layers.map((l) => ({
    id: l.color,
    positions: new Float32Array(buildStepSolid(l.paths, null, [], textBottom, 0, T + p.textHeight)),
  }));
  return { base: { id: 'base', positions: new Float32Array(base) }, layers, textBottom };
}

/** 同じ座標の頂点をまとめて、頂点配列とインデックスにする */
export function weld(positions: Float32Array): { vertices: Float32Array; indices: Uint32Array } {
  const map = new Map<string, number>();
  const verts: number[] = [];
  const indices = new Uint32Array(positions.length / 3);
  for (let i = 0; i < positions.length; i += 3) {
    const key = `${Math.round(positions[i] * 1e4)},${Math.round(positions[i + 1] * 1e4)},${Math.round(positions[i + 2] * 1e4)}`;
    let idx = map.get(key);
    if (idx === undefined) {
      idx = verts.length / 3;
      map.set(key, idx);
      verts.push(positions[i], positions[i + 1], positions[i + 2]);
    }
    indices[i / 3] = idx;
  }
  return { vertices: new Float32Array(verts), indices };
}
