'use strict';
const BUILD = '7';
const SRC_MAX = 4000;   // lado mayor de la foto guardada (resolución completa de la cámara)
const OUT_MAX = 3000;   // lado mayor de la página procesada
const FILTERS = ['bw', 'doc', 'red', 'orig'];
const lastFilter = () => FILTERS.includes(localStorage.getItem('filtro')) ? localStorage.getItem('filtro') : 'bw';
const $ = s => document.querySelector(s);

/* ---------- build check + service worker ---------- */
(async () => {
  if (!('serviceWorker' in navigator)) return;
  const reg = await navigator.serviceWorker.register('sw.js').catch(() => null);
  try {
    const r = await fetch('version.json?t=' + Date.now(), { cache: 'no-store' });
    const v = (await r.json()).build;
    if (v !== BUILD && sessionStorage.getItem('reloadedFor') !== v) {
      sessionStorage.setItem('reloadedFor', v);
      if (reg) await reg.update().catch(() => {});
      const nw = reg && (reg.installing || reg.waiting);
      if (nw) await new Promise(ok => { nw.addEventListener('statechange', () => nw.state === 'activated' && ok()); setTimeout(ok, 4000); });
      location.reload();
    }
  } catch (e) { /* sin red: seguimos con lo cacheado */ }
})();

/* ---------- IndexedDB ---------- */
const dbp = new Promise((ok, err) => {
  const r = indexedDB.open('escaner', 1);
  r.onupgradeneeded = () => {
    r.result.createObjectStore('pages', { keyPath: 'id' });
    r.result.createObjectStore('docs', { keyPath: 'id' });
  };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => err(r.error);
});
async function tx(store, mode, fn) {
  const db = await dbp;
  return new Promise((ok, err) => {
    const t = db.transaction(store, mode), s = t.objectStore(store);
    const res = fn(s);
    t.oncomplete = () => ok(res && 'result' in res ? res.result : res);
    t.onerror = () => err(t.error);
  });
}
const dbAll = st => tx(st, 'readonly', s => s.getAll());
const dbPut = (st, v) => tx(st, 'readwrite', s => s.put(v));
const dbDel = (st, id) => tx(st, 'readwrite', s => s.delete(id));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

/* ---------- utilidades de imagen ---------- */
function loadImg(blob) {
  return new Promise((ok, err) => {
    const u = URL.createObjectURL(blob), im = new Image();
    im.onload = () => { URL.revokeObjectURL(u); ok(im); };
    im.onerror = () => { URL.revokeObjectURL(u); err(new Error('No pude abrir la imagen')); };
    im.src = u;
  });
}
function canvasOf(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
function scaled(img, max) {
  const w0 = img.naturalWidth || img.width, h0 = img.naturalHeight || img.height;
  const k = Math.min(1, max / Math.max(w0, h0));
  const c = canvasOf(Math.round(w0 * k), Math.round(h0 * k));
  const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(img, 0, 0, c.width, c.height);
  return c;
}
const toBlob = (c, q = 0.85) => new Promise(ok => c.toBlob(ok, 'image/jpeg', q));

/* ---------- OpenCV (detección de la hoja) ---------- */
let cvReady = null;
function loadCV() {
  if (cvReady) return cvReady;
  cvReady = new Promise(ok => {
    const s = document.createElement('script');
    s.src = 'vendor/opencv.js'; s.async = true;
    s.onload = async () => {
      try {
        const c = window.cv;
        // ojo: el Module de OpenCV es "thenable" y se resuelve a sí mismo → nunca usar await directo
        const done = m => { try { delete m.then; } catch (e) {} window.cv = m; ok(m); };
        if (c && c.Mat && c.imread) return done(c);
        if (c instanceof Promise) return c.then(done, () => ok(null));
        if (c && typeof c.then === 'function') return c.then(m => done(m || c));
        c.onRuntimeInitialized = () => done(c);
      } catch (e) { ok(null); }
    };
    s.onerror = () => ok(null);
    document.head.appendChild(s);
  });
  return cvReady;
}
const withTimeout = (p, ms) => Promise.race([p, new Promise(ok => setTimeout(() => ok(null), ms))]);

function orderQuad(pts) {
  const s = pts.map(p => p[0] + p[1]), d = pts.map(p => p[1] - p[0]);
  return [pts[s.indexOf(Math.min(...s))], pts[d.indexOf(Math.min(...d))], pts[s.indexOf(Math.max(...s))], pts[d.indexOf(Math.max(...d))]];
}
function defaultQuad(w, h) { const m = 0.04; return [[w * m, h * m], [w * (1 - m), h * m], [w * (1 - m), h * (1 - m)], [w * m, h * (1 - m)]]; }
function fullQuad(w, h) { return [[0, 0], [w, 0], [w, h], [0, h]]; }

async function detectQuad(srcCanvas) {
  const cv = await withTimeout(loadCV(), 15000);
  const W = srcCanvas.width, H = srcCanvas.height;
  if (!cv) return null;
  const small = scaled(srcCanvas, 600), k = W / small.width;
  const mats = [];
  const M = m => (mats.push(m), m);
  try {
    const src = M(cv.imread(small)), gray = M(new cv.Mat());
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    const ker = M(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(9, 9)));
    cv.morphologyEx(gray, gray, cv.MORPH_CLOSE, ker, new cv.Point(-1, -1), 2); // borra el texto
    cv.GaussianBlur(gray, gray, new cv.Size(5, 5), 0);
    const edges = M(new cv.Mat());
    cv.Canny(gray, edges, 30, 110);
    const k3 = M(cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(3, 3)));
    cv.dilate(edges, edges, k3);
    const contours = M(new cv.MatVector()), hier = M(new cv.Mat());
    cv.findContours(edges, contours, hier, cv.RETR_LIST, cv.CHAIN_APPROX_SIMPLE);
    const area = small.width * small.height, list = [];
    for (let i = 0; i < contours.size(); i++) { const c = contours.get(i); list.push({ c, a: cv.contourArea(c) }); }
    list.sort((a, b) => b.a - a.a);
    let quad = null;
    for (const { c, a } of list.slice(0, 12)) {
      if (a < area * 0.12) break;
      const ap = new cv.Mat();
      cv.approxPolyDP(c, ap, 0.02 * cv.arcLength(c, true), true);
      if (ap.rows === 4 && cv.isContourConvex(ap)) {
        quad = []; for (let j = 0; j < 4; j++) quad.push([ap.data32S[j * 2] * k, ap.data32S[j * 2 + 1] * k]);
        ap.delete(); break;
      }
      ap.delete();
    }
    if (!quad && list.length && list[0].a > area * 0.2) {
      const r = cv.minAreaRect(list[0].c), p = cv.RotatedRect.points(r);
      quad = p.map(q => [q.x * k, q.y * k]);
    }
    list.forEach(o => o.c.delete());
    if (!quad) return null;
    return orderQuad(quad.map(([x, y]) => [Math.max(0, Math.min(W, x)), Math.max(0, Math.min(H, y))]));
  } catch (e) { console.warn(e); return null; }
  finally { mats.forEach(m => m.delete()); }
}

/* ---------- enderezar (homografía propia) ---------- */
function solve(A, b) { // Gauss
  const n = b.length;
  for (let i = 0; i < n; i++) {
    let p = i; for (let r = i + 1; r < n; r++) if (Math.abs(A[r][i]) > Math.abs(A[p][i])) p = r;
    [A[i], A[p]] = [A[p], A[i]]; [b[i], b[p]] = [b[p], b[i]];
    for (let r = i + 1; r < n; r++) { const f = A[r][i] / A[i][i]; for (let c = i; c < n; c++) A[r][c] -= f * A[i][c]; b[r] -= f * b[i]; }
  }
  const x = new Array(n);
  for (let i = n - 1; i >= 0; i--) { let s = b[i]; for (let c = i + 1; c < n; c++) s -= A[i][c] * x[c]; x[i] = s / A[i][i]; }
  return x;
}
function homography(from, to) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = from[i], [u, v] = to[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  return [...solve(A, b), 1];
}
const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
function warp(srcCanvas, q) {
  let w = Math.max(dist(q[0], q[1]), dist(q[3], q[2])), h = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
  const k = Math.min(1, OUT_MAX / Math.max(w, h)); w = Math.max(1, Math.round(w * k)); h = Math.max(1, Math.round(h * k));
  const Hm = homography([[0, 0], [w, 0], [w, h], [0, h]], q);
  const SW = srcCanvas.width, SH = srcCanvas.height;
  const sd = srcCanvas.getContext('2d').getImageData(0, 0, SW, SH).data;
  const out = canvasOf(w, h), ox = out.getContext('2d'), od = ox.createImageData(w, h), o = od.data;
  let i = 0;
  for (let y = 0; y < h; y++) {
    const yy = y + 0.5;
    for (let x = 0; x < w; x++, i += 4) {
      const xx = x + 0.5, z = Hm[6] * xx + Hm[7] * yy + 1;
      let sx = (Hm[0] * xx + Hm[1] * yy + Hm[2]) / z - 0.5, sy = (Hm[3] * xx + Hm[4] * yy + Hm[5]) / z - 0.5;
      if (sx < 0) sx = 0; else if (sx > SW - 1.001) sx = SW - 1.001;
      if (sy < 0) sy = 0; else if (sy > SH - 1.001) sy = SH - 1.001;
      const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0;
      const p = (y0 * SW + x0) * 4, p2 = p + SW * 4;
      for (let c = 0; c < 3; c++) {
        const t = sd[p + c] + (sd[p + 4 + c] - sd[p + c]) * fx, bt = sd[p2 + c] + (sd[p2 + 4 + c] - sd[p2 + c]) * fx;
        o[i + c] = t + (bt - t) * fy;
      }
      o[i + 3] = 255;
    }
  }
  ox.putImageData(od, 0, 0);
  return out;
}

/* ---------- filtros ---------- */
function background(c) { // luz/papel estimado: reducir, máximo local, suavizar, volver a agrandar
  let cur = c;
  while (cur.width > 128) { const n = canvasOf(Math.ceil(cur.width / 2), Math.ceil(cur.height / 2)); n.getContext('2d').drawImage(cur, 0, 0, n.width, n.height); cur = n; }
  const sw = cur.width, sh = cur.height, x = cur.getContext('2d'), id = x.getImageData(0, 0, sw, sh), d = id.data;
  const pass = (fn, r) => {
    const src = new Uint8ClampedArray(d);
    for (let y = 0; y < sh; y++) for (let xx = 0; xx < sw; xx++) for (let ch = 0; ch < 3; ch++) {
      let acc = fn === 'max' ? 0 : 0, n = 0;
      for (let dy = -r; dy <= r; dy++) { const yy = Math.min(sh - 1, Math.max(0, y + dy));
        for (let dx = -r; dx <= r; dx++) { const x2 = Math.min(sw - 1, Math.max(0, xx + dx)), v = src[(yy * sw + x2) * 4 + ch];
          if (fn === 'max') { if (v > acc) acc = v; } else { acc += v; n++; } } }
      d[(y * sw + xx) * 4 + ch] = fn === 'max' ? acc : acc / n;
    }
  };
  pass('max', 2); pass('avg', 2);
  x.putImageData(id, 0, 0);
  const big = canvasOf(c.width, c.height), bx = big.getContext('2d');
  bx.imageSmoothingQuality = 'high'; bx.drawImage(cur, 0, 0, big.width, big.height);
  return bx.getImageData(0, 0, big.width, big.height).data;
}
function boxBlur(src, w, h, r) { // desenfoque de caja separable (2 pasadas ≈ gaussiano)
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length), d = 2 * r + 1;
  for (let pass = 0; pass < 2; pass++) {
    const a = pass ? out : src;
    for (let y = 0; y < h; y++) { const o = y * w; let s = 0;
      for (let x = -r; x <= r; x++) s += a[o + Math.min(w - 1, Math.max(0, x))];
      for (let x = 0; x < w; x++) { tmp[o + x] = s / d; s += a[o + Math.min(w - 1, x + r + 1)] - a[o + Math.max(0, x - r)]; } }
    for (let x = 0; x < w; x++) { let s = 0;
      for (let y = -r; y <= r; y++) s += tmp[Math.min(h - 1, Math.max(0, y)) * w + x];
      for (let y = 0; y < h; y++) { out[y * w + x] = s / d; s += tmp[Math.min(h - 1, y + r + 1) * w + x] - tmp[Math.max(0, y - r) * w + x]; } }
  }
  return out;
}
// curva de tono: todo lo que esté sobre "hi" (papel, marcas de agua tenues) queda blanco; la tinta se va a negro
function toneLUT(lo, hi, g) {
  const lut = new Uint8ClampedArray(256);
  for (let v = 0; v < 256; v++) { const t = Math.min(1, Math.max(0, (v - lo) / (hi - lo))); lut[v] = 255 * Math.pow(t, g); }
  return lut;
}
function applyFilter(c, f) {
  if (f === 'orig') return c;
  const W = c.width, H = c.height, n = W * H;
  const x = c.getContext('2d'), id = x.getImageData(0, 0, W, H), d = id.data, bg = background(c);
  // 1) quitar sombra y color del papel: cada canal dividido por la luz estimada
  const Y = new Float32Array(n);
  for (let i = 0, p = 0; p < n; p++, i += 4) {
    const r = Math.min(255, d[i] * 255 / Math.max(1, bg[i])), g = Math.min(255, d[i + 1] * 255 / Math.max(1, bg[i + 1])), b = Math.min(255, d[i + 2] * 255 / Math.max(1, bg[i + 2]));
    d[i] = r; d[i + 1] = g; d[i + 2] = b;
    Y[p] = 0.299 * r + 0.587 * g + 0.114 * b;
  }
  // 2) nitidez (máscara de enfoque) proporcional a la resolución
  const rad = Math.max(1, Math.round(Math.max(W, H) / 1400)), bl = boxBlur(Y, W, H, rad), amt = 0.9;
  const S = new Float32Array(n);
  for (let p = 0; p < n; p++) S[p] = Y[p] + amt * (Y[p] - bl[p]);
  // 3) tono
  if (f === 'doc') { // color: papel blanco, colores vivos
    const lut = toneLUT(45, 222, 1.1);
    for (let i = 0, p = 0; p < n; p++, i += 4) {
      const k = S[p] - Y[p];
      d[i] = lut[Math.max(0, Math.min(255, d[i] + k)) | 0]; d[i + 1] = lut[Math.max(0, Math.min(255, d[i + 1] + k)) | 0]; d[i + 2] = lut[Math.max(0, Math.min(255, d[i + 2] + k)) | 0];
    }
  } else { // bw y red: gris limpio, fondo blanco
    const lut = toneLUT(70, 205, 1.35);
    for (let i = 0, p = 0; p < n; p++, i += 4) {
      const v = lut[Math.max(0, Math.min(255, S[p])) | 0];
      if (f === 'red') {
        const r = d[i], g = d[i + 1], b = d[i + 2], m = Math.max(g, b), sat = r - m;
        // solo tonos rojos/rosados/naranjo-rojizo (no café ni amarillo): rojo bien sobre verde y azul
        const w = Math.min(1, Math.max(0, (sat - 28) / 40)) * (r > 70 ? 1 : 0) * (g < r * 0.78 ? 1 : 0);
        if (w > 0) {
          const k = 255 / Math.max(r, 1); // rojo saturado y limpio
          const rr = 255 * Math.min(1, r / 200), gg = Math.min(255, g * k * 0.55), bb = Math.min(255, b * k * 0.55);
          d[i] = v + (rr - v) * w; d[i + 1] = v + (gg - v) * w; d[i + 2] = v + (bb - v) * w;
          continue;
        }
      }
      d[i] = d[i + 1] = d[i + 2] = v;
    }
  }
  x.putImageData(id, 0, 0);
  return c;
}
function rotate(c, r) {
  if (!r) return c;
  const sw = r % 2 === 1, o = canvasOf(sw ? c.height : c.width, sw ? c.width : c.height), x = o.getContext('2d');
  x.translate(o.width / 2, o.height / 2); x.rotate(r * Math.PI / 2); x.drawImage(c, -c.width / 2, -c.height / 2);
  return o;
}
function copyCanvas(c) { const o = canvasOf(c.width, c.height); o.getContext('2d').drawImage(c, 0, 0); return o; }
const warpCache = { src: null, key: '', c: null };
function warped(srcCanvas, quad) { // al cambiar solo el filtro o el giro no se vuelve a enderezar
  const key = JSON.stringify(quad);
  if (warpCache.src !== srcCanvas || warpCache.key !== key) Object.assign(warpCache, { src: srcCanvas, key, c: warp(srcCanvas, quad) });
  return copyCanvas(warpCache.c);
}
async function render(srcCanvas, page) {
  const c = rotate(applyFilter(warped(srcCanvas, page.quad), page.filter), page.rot);
  const out = await toBlob(c, 0.9);
  const th = await toBlob(scaled(c, 360), 0.7);
  return { out, thumb: th, ow: c.width, oh: c.height };
}

/* ---------- PDF propio (JPEG por página) ---------- */
async function makePDF(pages) {
  const enc = new TextEncoder(), parts = [], offs = [];
  let pos = 0;
  const push = p => { const b = typeof p === 'string' ? enc.encode(p) : p; parts.push(b); pos += b.length; };
  const obj = (n, body) => { offs[n] = pos; push(`${n} 0 obj\n`); body(); push('\nendobj\n'); };
  push('%PDF-1.4\n'); push(new Uint8Array([37, 226, 227, 207, 211, 10]));
  const n = pages.length, kids = [];
  for (let i = 0; i < n; i++) kids.push(`${3 + i * 3} 0 R`);
  obj(1, () => push('<< /Type /Catalog /Pages 2 0 R >>'));
  obj(2, () => push(`<< /Type /Pages /Count ${n} /Kids [${kids.join(' ')}] >>`));
  for (let i = 0; i < n; i++) {
    const p = pages[i], jpg = new Uint8Array(await p.out.arrayBuffer());
    const W = 595.28, H = +(W * p.oh / p.ow).toFixed(2);
    const pn = 3 + i * 3, cn = pn + 1, im = pn + 2;
    const cs = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`;
    obj(pn, () => push(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 ${im} 0 R >> >> /Contents ${cn} 0 R >>`));
    obj(cn, () => push(`<< /Length ${cs.length} >>\nstream\n${cs}\nendstream`));
    obj(im, () => { push(`<< /Type /XObject /Subtype /Image /Width ${p.ow} /Height ${p.oh} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`); push(jpg); push('\nendstream'); });
  }
  const total = 3 + n * 3, xref = pos;
  let x = `xref\n0 ${total}\n0000000000 65535 f \n`;
  for (let i = 1; i < total; i++) x += String(offs[i]).padStart(10, '0') + ' 00000 n \n';
  push(x + `trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(parts, { type: 'application/pdf' });
}

/* ---------- UI general ---------- */
const sleep = ms => new Promise(r => setTimeout(r, ms));
const t0 = performance.now();
const minSkeleton = () => sleep(Math.max(0, 500 - (performance.now() - t0)));
let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 2600); }
const urls = new Set();
function blobURL(b) { const u = URL.createObjectURL(b); urls.add(u); return u; }
function freeURLs() { urls.forEach(u => URL.revokeObjectURL(u)); urls.clear(); }
const icon = id => `<svg><use href="#${id}"/></svg>`;
const esc = s => s.replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));

document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => showTab(b.dataset.tab));
function showTab(t) {
  document.querySelectorAll('.tabs button').forEach(b => b.classList.toggle('on', b.dataset.tab === t));
  $('#v-scan').hidden = t !== 'scan'; $('#v-docs').hidden = t !== 'docs';
  $('#title').textContent = t === 'scan' ? 'Escanear' : 'Documentos';
  if (t === 'scan') renderPages(); else renderDocs();
}

/* ---------- páginas en curso ---------- */
let pages = [];
async function loadPages() { pages = (await dbAll('pages')).sort((a, b) => a.order - b.order); }
async function renderPages() {
  await loadPages(); await minSkeleton();
  const box = $('#pages'); freeURLs();
  if (!pages.length) {
    box.innerHTML = `<div class="empty fade">${icon('i-scan')}<b>Sin páginas todavía</b>Saca una foto a la factura o documento. Puedes agregar varias hojas antes de crear el PDF.</div>`;
  } else {
    box.innerHTML = pages.map((p, i) => `
      <div class="tile fade" style="animation-delay:${Math.min(i, 8) * 50}ms">
        <div class="thumb"><img src="${blobURL(p.thumb)}" alt=""><span class="num">${i + 1}</span></div>
        <div class="row">
          <button data-a="left" data-i="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Mover antes">${icon('i-left')}</button>
          <button data-a="edit" data-i="${i}" aria-label="Editar">${icon('i-edit')}</button>
          <button data-a="del" data-i="${i}" class="del" aria-label="Borrar">${icon('i-trash')}</button>
          <button data-a="right" data-i="${i}" ${i === pages.length - 1 ? 'disabled' : ''} aria-label="Mover después">${icon('i-right')}</button>
        </div>
      </div>`).join('');
  }
  $('#make-bar').hidden = !pages.length;
  $('#btn-pdf').innerHTML = `${icon('i-pdf')}Crear PDF (${pages.length})`;
}
$('#pages').onclick = async e => {
  const b = e.target.closest('button[data-a]'); if (!b) return;
  const i = +b.dataset.i, a = b.dataset.a;
  if (a === 'del') { if (!confirm(`¿Borrar la página ${i + 1}?`)) return; await dbDel('pages', pages[i].id); }
  if (a === 'left' || a === 'right') {
    const j = a === 'left' ? i - 1 : i + 1;
    [pages[i].order, pages[j].order] = [pages[j].order, pages[i].order];
    await dbPut('pages', pages[i]); await dbPut('pages', pages[j]);
  }
  if (a === 'edit') return openEditor(pages[i], false);
  renderPages();
};
$('#btn-clear').onclick = async () => {
  if (!confirm('¿Borrar todas las páginas en curso? (los PDF guardados no se tocan)')) return;
  for (const p of pages) await dbDel('pages', p.id);
  renderPages();
};

async function newPageFrom(file) {
  const img = await loadImg(file);
  const c = scaled(img, SRC_MAX);
  const src = await toBlob(c, 0.92);
  const quad = (await detectQuad(c)) || defaultQuad(c.width, c.height);
  const order = (pages.length ? Math.max(...pages.map(p => p.order)) : 0) + 1;
  return { page: { id: uid(), order, src, w: c.width, h: c.height, quad, rot: 0, filter: lastFilter() }, canvas: c };
}
$('#in-cam').onchange = async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  busy(true, 'Buscando la hoja…'); $('#editor').hidden = false;
  try { const { page, canvas } = await newPageFrom(f); openEditor(page, true, canvas); }
  catch (er) { closeEditor(); toast(er.message); }
};
$('#in-gal').onchange = async e => {
  const fs = [...e.target.files]; e.target.value = ''; if (!fs.length) return;
  if (fs.length === 1) { busy(true, 'Buscando la hoja…'); $('#editor').hidden = false;
    try { const { page, canvas } = await newPageFrom(fs[0]); return openEditor(page, true, canvas); } catch (er) { closeEditor(); return toast(er.message); } }
  busy(true, `Procesando 0 de ${fs.length}…`); $('#editor').hidden = false;
  let ok = 0;
  for (const f of fs) {
    try {
      await loadPages();
      const { page, canvas } = await newPageFrom(f);
      Object.assign(page, await render(canvas, page));
      await dbPut('pages', page); ok++;
      busy(true, `Procesando ${ok} de ${fs.length}…`);
    } catch (er) { console.warn(er); }
  }
  closeEditor(); renderPages();
  toast(`${ok} ${ok === 1 ? 'página agregada' : 'páginas agregadas'}. Toca el lápiz para ajustar alguna.`);
};

/* ---------- editor ---------- */
const ed = { page: null, isNew: false, canvas: null, scale: 1, ox: 0, oy: 0, drag: -1, step: 'crop' };
function busy(on, msg) { $('#ed-busy').hidden = !on; if (msg) $('#ed-busy span').textContent = msg; }
function closeEditor() { warpCache.src = warpCache.c = null; $('#editor').hidden = true; busy(false); ed.page = null; ed.canvas = null; if (ed.prevURL) URL.revokeObjectURL(ed.prevURL); ed.prevURL = null; }

async function openEditor(page, isNew, canvas) {
  $('#editor').hidden = false;
  ed.page = structuredClone({ ...page, src: undefined, out: undefined, thumb: undefined });
  ed.page.src = page.src; ed.isNew = isNew; ed.rendered = null;
  if (!canvas) { busy(true, 'Abriendo…'); canvas = scaled(await loadImg(page.src), SRC_MAX); }
  ed.canvas = canvas; busy(false);
  setStep('crop');
}
function setStep(s) {
  ed.step = s;
  $('#ed-crop-tools').hidden = s !== 'crop'; $('#ed-filter-tools').hidden = $('#ed-filter-tools2').hidden = s !== 'filter';
  $('#ed-canvas').hidden = $('#ed-overlay').hidden = s !== 'crop'; $('#ed-preview').hidden = s !== 'filter';
  $('#ed-step').textContent = s === 'crop' ? 'Ajusta las esquinas' : 'Elige el filtro';
  if (s === 'crop') layout(); else preview();
}
function layout() {
  const st = $('#ed-stage'), pad = 24, W = st.clientWidth - pad * 2, H = st.clientHeight - pad * 2;
  const c = ed.canvas, k = Math.min(W / c.width, H / c.height);
  const dc = $('#ed-canvas'), dw = Math.round(c.width * k), dh = Math.round(c.height * k);
  dc.width = dw * devicePixelRatio; dc.height = dh * devicePixelRatio; dc.style.width = dw + 'px'; dc.style.height = dh + 'px';
  ed.scale = k; ed.ox = (st.clientWidth - dw) / 2; ed.oy = (st.clientHeight - dh) / 2;
  dc.style.left = ed.ox + 'px'; dc.style.top = ed.oy + 'px';
  const x = dc.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(c, 0, 0, dc.width, dc.height);
  drawOverlay();
}
function drawOverlay() {
  const q = ed.page.quad.map(([x, y]) => [ed.ox + x * ed.scale, ed.oy + y * ed.scale]);
  $('#ed-overlay').innerHTML = `<polygon points="${q.map(p => p.join(',')).join(' ')}"/>` +
    q.map(([x, y]) => `<circle class="h" cx="${x}" cy="${y}" r="11"/>`).join('');
}
const stage = $('#ed-stage');
stage.addEventListener('pointerdown', e => {
  if (ed.step !== 'crop') return;
  const r = stage.getBoundingClientRect(), px = e.clientX - r.left, py = e.clientY - r.top;
  let best = -1, bd = 48;
  ed.page.quad.forEach(([x, y], i) => { const d = Math.hypot(ed.ox + x * ed.scale - px, ed.oy + y * ed.scale - py); if (d < bd) { bd = d; best = i; } });
  if (best < 0) return;
  ed.drag = best; ed.grab = [px - (ed.ox + ed.page.quad[best][0] * ed.scale), py - (ed.oy + ed.page.quad[best][1] * ed.scale)];
  stage.setPointerCapture(e.pointerId); moveHandle(px, py);
});
stage.addEventListener('pointermove', e => {
  if (ed.drag < 0) return;
  const r = stage.getBoundingClientRect(); moveHandle(e.clientX - r.left, e.clientY - r.top);
});
const endDrag = () => { ed.drag = -1; $('#ed-loupe').hidden = true; };
stage.addEventListener('pointerup', endDrag); stage.addEventListener('pointercancel', endDrag);
function moveHandle(px, py) {
  const c = ed.canvas;
  const x = Math.max(0, Math.min(c.width, (px - ed.grab[0] - ed.ox) / ed.scale));
  const y = Math.max(0, Math.min(c.height, (py - ed.grab[1] - ed.oy) / ed.scale));
  ed.page.quad[ed.drag] = [x, y]; drawOverlay();
  // lupa
  const L = $('#ed-loupe'), lx = L.getContext('2d'); // 2.5x sobre la vista
  L.hidden = false;
  const sx = ed.ox + x * ed.scale, sy = ed.oy + y * ed.scale;
  L.style.left = Math.min(stage.clientWidth - 130, Math.max(10, sx - 60)) + 'px';
  L.style.top = (sy > 170 ? sy - 170 : sy + 50) + 'px';
  const half = 60 / 2.5 / ed.scale;
  lx.fillStyle = '#000'; lx.fillRect(0, 0, 120, 120);
  lx.drawImage(c, x - half, y - half, half * 2, half * 2, 0, 0, 120, 120);
  lx.strokeStyle = '#60a5fa'; lx.lineWidth = 2; lx.beginPath(); lx.moveTo(60, 48); lx.lineTo(60, 72); lx.moveTo(48, 60); lx.lineTo(72, 60); lx.stroke();
}
addEventListener('resize', () => { if (!$('#editor').hidden && ed.step === 'crop') layout(); });

$('#ed-full').onclick = () => { ed.page.quad = fullQuad(ed.canvas.width, ed.canvas.height); drawOverlay(); };
$('#ed-auto').onclick = async () => {
  busy(true, 'Buscando la hoja…');
  const q = await detectQuad(ed.canvas); busy(false);
  if (q) { ed.page.quad = q; drawOverlay(); } else toast('No encontré los bordes. Ajusta las esquinas a mano.');
};
$('#ed-next').onclick = () => setStep('filter');
$('#ed-back').onclick = () => setStep('crop');
$('#ed-rot').onclick = () => { ed.page.rot = (ed.page.rot + 1) % 4; preview(); };
document.querySelectorAll('#ed-filter-tools [data-f]').forEach(b => b.onclick = () => { ed.page.filter = b.dataset.f; localStorage.setItem('filtro', b.dataset.f); preview(); });

let prevSeq = 0;
function preview() { ed.prevP = doPreview(); return ed.prevP; }
async function doPreview() {
  document.querySelectorAll('#ed-filter-tools [data-f]').forEach(b => b.classList.toggle('on', b.dataset.f === ed.page.filter));
  const seq = ++prevSeq; busy(true, 'Procesando…');
  await sleep(30);
  const r = await render(ed.canvas, ed.page);
  if (seq !== prevSeq) return;
  ed.rendered = r;
  if (ed.prevURL) URL.revokeObjectURL(ed.prevURL);
  ed.prevURL = URL.createObjectURL(r.out); $('#ed-preview').src = ed.prevURL; busy(false);
}
$('#ed-ok').onclick = async () => {
  if (ed.step === 'crop' || !ed.rendered) await preview(); else await ed.prevP;
  const p = { ...ed.page, ...ed.rendered };
  await dbPut('pages', p);
  closeEditor(); ed.rendered = null; showTab('scan');
};
$('#ed-cancel').onclick = () => { ed.rendered = null; closeEditor(); };

/* ---------- crear PDF ---------- */
function ask(title, value, okText = 'Guardar') {
  return new Promise(ok => {
    $('#dlg-title').textContent = title; $('#dlg-ok').textContent = okText;
    const inp = $('#dlg-input'); inp.value = value; $('#dlg').hidden = false;
    setTimeout(() => { inp.focus(); inp.select(); }, 50);
    const done = v => { $('#dlg').hidden = true; $('#dlg-form').onsubmit = null; $('#dlg-cancel').onclick = null; ok(v); };
    $('#dlg-form').onsubmit = e => { e.preventDefault(); done(inp.value.trim() || value); };
    $('#dlg-cancel').onclick = () => done(null);
  });
}
const pad2 = n => String(n).padStart(2, '0');
function stamp() { const d = new Date(); return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}.${pad2(d.getMinutes())}`; }
const safeName = n => n.replace(/[\\/:*?"<>|]+/g, '-').trim() || 'Escaneo';

/* ---------- guardar como JPG en la galería ---------- */
const isIOS = /iP(hone|ad|od)/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
function downloadBlob(b, name) {
  const u = URL.createObjectURL(b), a = document.createElement('a');
  a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 10000);
}
async function saveJPGs(blobs, base) {
  const files = blobs.map((b, i) => new File([b], blobs.length > 1 ? `${base} (${i + 1}).jpg` : `${base}.jpg`, { type: 'image/jpeg' }));
  // iPhone: el menú Compartir trae «Guardar imagen», que la deja en Fotos
  if (isIOS && navigator.canShare && navigator.canShare({ files })) {
    try { await navigator.share({ files }); } catch (e) { /* cancelado */ }
    return;
  }
  // Android: la descarga queda en la galería (álbum Descargas / Download)
  for (const f of files) { downloadBlob(f, f.name); await sleep(350); }
  toast(files.length === 1 ? 'Imagen guardada (Galería › Descargas)' : `${files.length} imágenes guardadas (Galería › Descargas)`);
}
$('#btn-jpg').onclick = async () => {
  await loadPages(); if (!pages.length) return;
  await saveJPGs(pages.map(p => p.out), `Escaneo ${stamp()}`);
};

$('#btn-pdf').onclick = async () => {
  await loadPages(); if (!pages.length) return;
  const name = await ask('Nombre del PDF', `Escaneo ${stamp()}`); if (!name) return;
  const pdf = await makePDF(pages);
  const doc = { id: uid(), name: safeName(name), created: Date.now(), pages: pages.length, size: pdf.size, pdf, thumb: pages[0].thumb, imgs: pages.map(p => p.out) };
  await dbPut('docs', doc);
  for (const p of pages) await dbDel('pages', p.id);
  showTab('docs');
  share(doc, true);
};

/* ---------- documentos ---------- */
let docs = [];
const kb = n => n > 1048576 ? (n / 1048576).toFixed(1).replace('.', ',') + ' MB' : Math.max(1, Math.round(n / 1024)) + ' KB';
const fdate = t => new Date(t).toLocaleString('es-CL', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
async function renderDocs() {
  docs = (await dbAll('docs')).sort((a, b) => b.created - a.created); await minSkeleton();
  const box = $('#docs'); freeURLs();
  if (!docs.length) { box.innerHTML = `<div class="empty fade">${icon('i-docs')}<b>No hay PDF guardados</b>Los que crees aparecerán aquí, guardados solo en este celular.</div>`; return; }
  box.innerHTML = docs.map((d, i) => `
    <div class="doc fade" style="animation-delay:${Math.min(i, 8) * 50}ms">
      <img src="${blobURL(d.thumb)}" alt="">
      <div class="info">
        <div class="name">${esc(d.name)}</div>
        <div class="meta">${d.pages} ${d.pages === 1 ? 'página' : 'páginas'} · ${kb(d.size)} · ${fdate(d.created)}</div>
        <div class="btns">
          <button data-a="share" data-i="${i}" class="share" aria-label="Compartir">${icon('i-share')}</button>
          <button data-a="down" data-i="${i}" aria-label="Descargar PDF">${icon('i-down')}</button>
          ${d.imgs ? `<button data-a="jpg" data-i="${i}" aria-label="Guardar en galería como JPG">${icon('i-img')}</button>` : ''}
          <button data-a="ren" data-i="${i}" aria-label="Renombrar">${icon('i-edit')}</button>
          <button data-a="del" data-i="${i}" class="del" aria-label="Borrar">${icon('i-trash')}</button>
        </div>
      </div>
    </div>`).join('');
}
$('#docs').onclick = async e => {
  const b = e.target.closest('button[data-a]'); if (!b) return;
  const d = docs[+b.dataset.i], a = b.dataset.a;
  if (a === 'share') return share(d);
  if (a === 'down') return download(d);
  if (a === 'jpg') return saveJPGs(d.imgs, d.name);
  if (a === 'ren') { const n = await ask('Cambiar nombre', d.name); if (!n) return; d.name = safeName(n); await dbPut('docs', d); }
  if (a === 'del') { if (!confirm(`¿Borrar «${d.name}»?`)) return; await dbDel('docs', d.id); }
  renderDocs();
};
function download(d) { downloadBlob(d.pdf, d.name + '.pdf'); }
async function share(d, quiet) {
  const file = new File([d.pdf], d.name + '.pdf', { type: 'application/pdf' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: d.name }); } catch (e) { /* cancelado */ }
  } else if (!quiet) download(d);
  else toast('PDF guardado en Documentos');
}

/* ---------- inicio ---------- */
renderPages();
if ('requestIdleCallback' in window) requestIdleCallback(() => loadCV(), { timeout: 3000 }); else setTimeout(loadCV, 1500);
if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
