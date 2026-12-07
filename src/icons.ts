/** 線画アイコン（24px グリッド, stroke） */
const PATHS: Record<string, string> = {
  undo: 'M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11',
  redo: 'm15 14 5-5-5-5M20 9H9.5a5.5 5.5 0 0 0 0 11H13',
  layers: 'm12 3 9 5-9 5-9-5 9-5ZM3 13l9 5 9-5M3 17.5l9 5 9-5',
  reset: 'M15 3h6v6M9 21H3v-6M21 3l-7 7M3 21l7-7',
  top: 'M12 3v4M12 3 9 6M12 3l3 3M4 11h16v9H4z',
  download: 'M12 3v12m0 0 5-5m-5 5-5-5M4 21h16',
  close: 'M6 6l12 12M18 6 6 18',
  plus: 'M12 5v14M5 12h14',
  chevron: 'm6 9 6 6 6-6',
  horizontal: 'M4 7h16M4 12h16M4 17h10',
  vertical: 'M7 4v16M12 4v16M17 4v10',
  alignStart: 'M4 4v16M8 8h12M8 16h7',
  alignCenter: 'M12 4v16M5 8h14M8 16h8',
  alignEnd: 'M20 4v16M4 8h12M9 16h7',
};

export function icon(name: string, cls = ''): SVGSVGElement {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', `icon ${cls}`.trim());
  const path = document.createElementNS(NS, 'path');
  path.setAttribute('d', PATHS[name] ?? '');
  svg.append(path);
  return svg;
}
