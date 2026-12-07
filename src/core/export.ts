import { strToU8, zipSync } from 'fflate';
import { weld } from './mesh';

export interface ExportPart {
  name: string;
  /** #rrggbb */
  color: string;
  positions: Float32Array;
}

/** バイナリ STL */
export function toSTL(positions: Float32Array, name = 'filamoji'): Uint8Array {
  const triCount = positions.length / 9;
  const buf = new ArrayBuffer(84 + triCount * 50);
  const view = new DataView(buf);
  const header = strToU8(name.slice(0, 79));
  new Uint8Array(buf).set(header, 0);
  view.setUint32(80, triCount, true);
  let o = 84;
  for (let t = 0; t < triCount; t++) {
    const i = t * 9;
    const ax = positions[i + 3] - positions[i];
    const ay = positions[i + 4] - positions[i + 1];
    const az = positions[i + 5] - positions[i + 2];
    const bx = positions[i + 6] - positions[i];
    const by = positions[i + 7] - positions[i + 1];
    const bz = positions[i + 8] - positions[i + 2];
    let nx = ay * bz - az * by;
    let ny = az * bx - ax * bz;
    let nz = ax * by - ay * bx;
    const len = Math.hypot(nx, ny, nz) || 1;
    nx /= len;
    ny /= len;
    nz /= len;
    view.setFloat32(o, nx, true);
    view.setFloat32(o + 4, ny, true);
    view.setFloat32(o + 8, nz, true);
    o += 12;
    for (let k = 0; k < 9; k++, o += 4) view.setFloat32(o, positions[i + k], true);
    o += 2;
  }
  return new Uint8Array(buf);
}

const esc = (s: string) => s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * パーツごとにメッシュを分けた 3MF。1つの親オブジェクトの部品としてまとめるので、
 * スライサーでは1つの造形物として読み込まれ、部品ごとにフィラメントを割り当てられる。
 */
export function to3MF(parts: ExportPart[]): Uint8Array {
  const materials = parts
    .map((p) => `      <base name="${esc(p.name)}" displaycolor="${p.color.toUpperCase()}FF" />`)
    .join('\n');

  const objects = parts.map((p, idx) => {
    const { vertices, indices } = weld(p.positions);
    const vs: string[] = [];
    for (let i = 0; i < vertices.length; i += 3)
      vs.push(`<vertex x="${fmt(vertices[i])}" y="${fmt(vertices[i + 1])}" z="${fmt(vertices[i + 2])}" />`);
    const ts: string[] = [];
    for (let i = 0; i < indices.length; i += 3)
      ts.push(`<triangle v1="${indices[i]}" v2="${indices[i + 1]}" v3="${indices[i + 2]}" />`);
    return `    <object id="${idx + 2}" name="${esc(p.name)}" type="model" pid="1" pindex="${idx}">
      <mesh>
        <vertices>${vs.join('')}</vertices>
        <triangles>${ts.join('')}</triangles>
      </mesh>
    </object>`;
  });
  const parentId = parts.length + 2;
  const components = parts.map((_, idx) => `<component objectid="${idx + 2}" />`).join('');

  const model = `<?xml version="1.0" encoding="UTF-8"?>
<model unit="millimeter" xml:lang="ja-JP" xmlns="http://schemas.microsoft.com/3dmanufacturing/core/2015/02">
  <metadata name="Application">Filamoji</metadata>
  <resources>
    <basematerials id="1">
${materials}
    </basematerials>
${objects.join('\n')}
    <object id="${parentId}" name="filamoji" type="model">
      <components>${components}</components>
    </object>
  </resources>
  <build>
    <item objectid="${parentId}" />
  </build>
</model>
`;
  const contentTypes = `<?xml version="1.0" encoding="UTF-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml" />
  <Default Extension="model" ContentType="application/vnd.ms-package.3dmanufacturing-3dmodel+xml" />
</Types>
`;
  const rels = `<?xml version="1.0" encoding="UTF-8"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Target="/3D/3dmodel.model" Id="rel0" Type="http://schemas.microsoft.com/3dmanufacturing/2013/01/3dmodel" />
</Relationships>
`;
  return zipSync({
    '[Content_Types].xml': strToU8(contentTypes),
    '_rels/.rels': strToU8(rels),
    '3D/3dmodel.model': strToU8(model),
  });
}

function fmt(n: number): string {
  return (Math.round(n * 1e4) / 1e4).toString();
}

export function zipFiles(files: Record<string, Uint8Array>): Uint8Array {
  return zipSync(files);
}
