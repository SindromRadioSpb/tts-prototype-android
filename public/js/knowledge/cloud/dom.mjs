export function el(tag, props = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v;
    else if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'text') e.textContent = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...kids.flat().filter(x => x != null && x !== false));
  return e;
}
const SVG = 'http://www.w3.org/2000/svg';
export function icon(d, size = 22) {
  const s = document.createElementNS(SVG, 'svg'), p = document.createElementNS(SVG, 'path');
  for (const [k, v] of Object.entries({ width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 2.2, 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) s.setAttribute(k, v);
  p.setAttribute('d', d); s.append(p);
  return s;
}
export const ICONS = { search: 'M10 17a7 7 0 1 0 0-14 7 7 0 0 0 0 14ZM15.5 15.5 21 21', menu: 'M5 12h.01M12 12h.01M19 12h.01', back: 'M15 5l-7 7 7 7', list: 'M4 6h16M4 12h16M4 18h10', close: 'M6 6l12 12M18 6 6 18', plus: 'M12 5v14M5 12h14',
  star: 'M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z', tag: 'M4 4h8l8 8-8 8-8-8zM8.5 8.5h.01', filter: 'M4 6h16M7 12h10M10 18h4', keep: 'M7 4h10v16l-5-4-5 4z' };
export const button = (label, onclick, cls = 'lib-quiet') => el('button', { type: 'button', class: cls, onclick, text: label });
