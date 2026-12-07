import ClipperLib from 'clipper-lib';

/** 1 mm = 1000 単位（μm）の整数座標で Clipper に渡す */
export const SCALE = 1000;

export type IntPoint = { X: number; Y: number };
export type IntPath = IntPoint[];
export type IntPaths = IntPath[];

/** 穴を持つ1つの面。outer は反時計回り、holes は時計回り */
export interface Region {
  outer: IntPath;
  holes: IntPath[];
}

const { Clipper, ClipperOffset, ClipType, PolyType, PolyFillType, JoinType, EndType, PolyTree } = ClipperLib;

function execute(type: number, subject: IntPaths, clip: IntPaths, subjectFill = PolyFillType.pftNonZero): IntPaths {
  const c = new Clipper();
  c.StrictlySimple = true;
  c.AddPaths(subject, PolyType.ptSubject, true);
  if (clip.length) c.AddPaths(clip, PolyType.ptClip, true);
  const out: IntPaths = [];
  c.Execute(type, out, subjectFill, PolyFillType.pftNonZero);
  return out;
}

/** 重なり・巻き方向の混在した輪郭を NonZero で合成する */
export function union(paths: IntPaths): IntPaths {
  return execute(ClipType.ctUnion, paths, []);
}

export function difference(a: IntPaths, b: IntPaths): IntPaths {
  return execute(ClipType.ctDifference, a, b);
}

export function intersection(a: IntPaths, b: IntPaths): IntPaths {
  return execute(ClipType.ctIntersection, a, b);
}

/** 角を丸めたオフセット。delta は μm */
export function offset(paths: IntPaths, delta: number): IntPaths {
  if (delta === 0) return paths.map((p) => p.map((pt) => ({ ...pt })));
  const co = new ClipperOffset(2, 10);
  co.AddPaths(paths, JoinType.jtRound, EndType.etClosedPolygon);
  const out: IntPaths = [];
  co.Execute(out, delta);
  return union(out);
}

/**
 * 幅ゼロの細い部分（穴の辺が外周の辺に重なっている所など）を取り除く。
 * そのまま立体にすると側面が重なり、閉じた立体にならないため。
 */
export function sanitize(paths: IntPaths, eps = 2): IntPaths {
  const miter = (input: IntPaths, delta: number) => {
    const co = new ClipperOffset(2, 10);
    co.AddPaths(input, JoinType.jtMiter, EndType.etClosedPolygon);
    const out: IntPaths = [];
    co.Execute(out, delta);
    return out;
  };
  return union(miter(miter(paths, -eps), eps));
}

/** 穴を除いた外周だけを残す（文字の内側や文字間の隙間を埋める） */
export function outersOnly(paths: IntPaths): IntPaths {
  return paths.filter((p) => Clipper.Orientation(p));
}

export function bounds(paths: IntPaths) {
  let minX = Infinity;
  let minY = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  for (const p of paths)
    for (const pt of p) {
      if (pt.X < minX) minX = pt.X;
      if (pt.X > maxX) maxX = pt.X;
      if (pt.Y < minY) minY = pt.Y;
      if (pt.Y > maxY) maxY = pt.Y;
    }
  return { minX, minY, maxX, maxY, empty: !Number.isFinite(minX) };
}

export function circle(cx: number, cy: number, r: number, segments = 64): IntPath {
  const pts: IntPath = [];
  for (let i = 0; i < segments; i++) {
    const a = (i / segments) * Math.PI * 2;
    pts.push({ X: Math.round(cx + Math.cos(a) * r), Y: Math.round(cy + Math.sin(a) * r) });
  }
  return pts;
}

export function rect(minX: number, minY: number, maxX: number, maxY: number): IntPath {
  return [
    { X: minX, Y: minY },
    { X: maxX, Y: minY },
    { X: maxX, Y: maxY },
    { X: minX, Y: maxY },
  ];
}

/** 面の集合を、外周と穴の組に分解する（島の中の島も別の面として扱う） */
export function toRegions(paths: IntPaths): Region[] {
  const c = new Clipper();
  c.StrictlySimple = true;
  c.AddPaths(paths, PolyType.ptSubject, true);
  const tree = new PolyTree();
  c.Execute(ClipType.ctUnion, tree, PolyFillType.pftNonZero, PolyFillType.pftNonZero);
  const regions: Region[] = [];
  const visitOuter = (node: ClipperLib.PolyNode) => {
    const outer = node.Contour();
    if (!Clipper.Orientation(outer)) outer.reverse();
    const holes: IntPath[] = [];
    for (const holeNode of node.Childs()) {
      const hole = holeNode.Contour();
      if (Clipper.Orientation(hole)) hole.reverse();
      holes.push(hole);
      for (const island of holeNode.Childs()) visitOuter(island);
    }
    regions.push({ outer, holes });
  };
  for (const node of tree.Childs()) visitOuter(node);
  return regions;
}
