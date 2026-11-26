// Genera src/assets/brand/curvas-nivel.svg: las curvas de nivel de la portada
// (buxci.com) como un dibujo fijo, para el fondo de las pantallas de acceso.
// Mismo campo de ondas que landing/js/pista.js, dibujado una sola vez.
// Uso: node scripts/curvas-nivel.mjs
import { writeFileSync } from 'node:fs';

const W = 600, H = 900, COLS = 40, NIVELES = 3, ESCALA = 3.2, T = 4;
const filas = Math.round(COLS * H / W);
const dx = W / COLS, dy = H / filas, asp = W / H;
const v = [];
for (let j = 0; j <= filas; j++) for (let i = 0; i <= COLS; i++) {
  const x = ((i / COLS) * 2 - 1) * asp * ESCALA, y = ((j / filas) * 2 - 1) * ESCALA;
  const qx = x + Math.sin(y * 0.7 + T * 0.6) * 0.35, qy = y + Math.cos(x * 0.6 - T * 0.5) * 0.35;
  v.push(((Math.sin(qx * 0.9 + T * 0.5) * 0.5 + Math.sin(qy * 1.1 - T * 0.38) * 0.42 +
    Math.sin(qx * 0.7 + qy * 0.6 + T * 0.27) * 0.33 + Math.cos(qx * 0.5 - qy * 1.2 - T * 0.44) * 0.22) * 0.5 + 0.5) * NIVELES);
}
const n = COLS + 1, r = (z) => Math.round(z * 10) / 10;
let d = '';
for (let lvl = 0.5; lvl < NIVELES; lvl += 1) {
  for (let j = 0; j < filas; j++) for (let i = 0; i < COLS; i++) {
    const a = v[j * n + i], b = v[j * n + i + 1], c = v[(j + 1) * n + i + 1], e = v[(j + 1) * n + i];
    const k = (a > lvl ? 8 : 0) | (b > lvl ? 4 : 0) | (c > lvl ? 2 : 0) | (e > lvl ? 1 : 0);
    if (k === 0 || k === 15) continue;
    const x0 = i * dx, y0 = j * dy, x1 = x0 + dx, y1 = y0 + dy;
    const arr = [x0 + dx * (lvl - a) / (b - a), y0], der = [x1, y0 + dy * (lvl - b) / (c - b)];
    const aba = [x0 + dx * (lvl - e) / (c - e), y1], izq = [x0, y0 + dy * (lvl - a) / (e - a)];
    const s = (p, q) => { d += `M${r(p[0])} ${r(p[1])}L${r(q[0])} ${r(q[1])}`; };
    switch (k) {
      case 1: case 14: s(izq, aba); break;
      case 2: case 13: s(aba, der); break;
      case 3: case 12: s(izq, der); break;
      case 4: case 11: s(arr, der); break;
      case 6: case 9: s(arr, aba); break;
      case 7: case 8: s(izq, arr); break;
      case 5: s(izq, arr); s(aba, der); break;
      case 10: s(izq, aba); s(arr, der); break;
    }
  }
}
const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="xMidYMid slice"><path d="${d}" fill="none" stroke="#a8c4dc" stroke-width="1" stroke-linecap="round" vector-effect="non-scaling-stroke"/></svg>\n`;
writeFileSync(new URL('../src/assets/brand/curvas-nivel.svg', import.meta.url), svg);
console.log('curvas-nivel.svg', svg.length, 'bytes');
