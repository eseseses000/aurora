import { analyzeRegion, inpaint, findLines, gradientEndpoints, localContrastMasks, refineWithMask, splitBySize, subResult } from './analyze.js';
import { detectFonts, rankFonts, fitLayer, BUNDLED, registerBundled, loadBundled, bundledLoaded } from './fonts.js';

const APP_VERSION = 'v6'; // sw.js の VERSION と合わせる
import { recognize, warmUp } from './ocr.js';
import { drawLayer, hitLayer, layerCorners, textLines, layoutGlyphs } from './render.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const MAX_SIDE = 2560;
const state = {
  orig: null, base: null, comp: null, w: 0, h: 0,
  layers: [], cur: null, mode: 'pan', zoom: 1, sel: null, dir: 'h', dirty: true,
};
let fonts = [];
let nextId = 1;

const view = $('#view');
const vctx = view.getContext('2d');
const stage = $('#stage');
const wrapEl = $('#wrap');
const PAD = 28; // 画像の周りの余白（CSS px）

function setStatus(msg, err = false) {
  const el = $('#status');
  el.textContent = msg || '';
  el.classList.toggle('err', !!err);
}
const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

// ---------- 画像の読み込み ----------
async function loadImageFile(f) {
  const url = URL.createObjectURL(f);
  try {
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    await img.decode();
    let w = img.naturalWidth, h = img.naturalHeight;
    const s = Math.min(1, MAX_SIDE / Math.max(w, h));
    w = Math.round(w * s); h = Math.round(h * s);
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    c.getContext('2d').drawImage(img, 0, 0, w, h);
    return c;
  } finally {
    URL.revokeObjectURL(url);
  }
}
function setImage(c) {
  const w = c.width, h = c.height;
  state.orig = c;
  state.base = document.createElement('canvas'); state.base.width = w; state.base.height = h;
  state.comp = document.createElement('canvas'); state.comp.width = w; state.comp.height = h;
  state.w = w; state.h = h;
  state.sel = null; state.zoom = 1;
  view.width = w; view.height = h;
  $('#placeholder').hidden = true;
  $('#btnSave').disabled = false;
  $('#selbar').hidden = true;
}

$('#file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f) return;
  try {
    const c = await loadImageFile(f);
    state.layers = []; state.cur = null;
    setImage(c);
    rebuildBase();
    applyZoom();
    setMode('select');
    renderLayerList();
    showEditor();
    setStatus('');
  } catch (err) {
    console.error(err);
    setStatus('画像を読み込めなかった', true);
  }
});

// 文字レイヤーを別の画像に移す
$('#fileB').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  e.target.value = '';
  if (!f || !state.layers.length) return;
  try {
    const c = await loadImageFile(f);
    const aw = state.w, ah = state.h;
    const k = Math.min(c.width / aw, c.height / ah);
    const moved = state.layers.map((l) => {
      const b = layoutGlyphs(l).bounds;
      const cx = l.x + (b.x0 + b.x1) / 2, cy = l.y + (b.y0 + b.y1) / 2;
      const n = scaleLayer(l, k);
      const nb = layoutGlyphs(n).bounds;
      n.x = Math.round((cx / aw * c.width - (nb.x0 + nb.x1) / 2) * 2) / 2;
      n.y = Math.round((cy / ah * c.height - (nb.y0 + nb.y1) / 2) * 2) / 2;
      n.erase = false; n.patch = null; n.res = null; n.rect = null;
      return n;
    });
    setImage(c);
    state.layers = moved;
    state.cur = moved[moved.length - 1] || null;
    rebuildBase();
    applyZoom();
    setMode('move');
    renderLayerList();
    showEditor();
    setStatus('');
  } catch (err) {
    console.error(err);
    setStatus('画像を読み込めなかった', true);
  }
});

const r2 = (v) => Math.round(v * 2) / 2;
function scaleLayer(l, k) {
  const n = JSON.parse(JSON.stringify({ ...l, res: null, patch: null }));
  n.id = l.id;
  n.size = Math.round(l.size * k * 10) / 10;
  n.spacing = Math.round(l.spacing * k * 10) / 10;
  n.strokes = l.strokes.map((s) => ({ ...s, width: r2(s.width * k) }));
  n.shadow = { ...l.shadow, dx: r2(l.shadow.dx * k), dy: r2(l.shadow.dy * k), blur: r2(l.shadow.blur * k) };
  return n;
}

function rebuildBase() {
  const b = state.base.getContext('2d');
  b.drawImage(state.orig, 0, 0);
  const done = new Set();
  for (const l of state.layers) {
    if (!l.erase || !l.patch || done.has(l.patch)) continue;
    done.add(l.patch);
    if (l.patch.canvas) b.drawImage(l.patch.canvas, l.patch.x, l.patch.y);
    else if (l.patch.data) b.putImageData(l.patch.data, l.patch.x, l.patch.y);
  }
  state.dirty = true;
  requestRender();
}

// ---------- 表示 ----------
function fitScale() {
  const sw = stage.clientWidth - 2 - PAD * 2, sh = stage.clientHeight - 2 - PAD * 2;
  return Math.max(0.01, Math.min(sw / state.w, sh / state.h));
}
function scale() { return fitScale() * state.zoom; }
function applyZoom() {
  if (!state.orig) return;
  const s = scale();
  view.style.width = `${Math.round(state.w * s)}px`;
  view.style.height = `${Math.round(state.h * s)}px`;
  $('#zoomLabel').textContent = `${Math.round(state.zoom * 100)}%`;
  requestRender();
}
$('#zoomIn').onclick = () => zoomBy(1.5);
$('#zoomOut').onclick = () => zoomBy(1 / 1.5);
function zoomBy(f) {
  if (!state.orig) return;
  const cx = (stage.scrollLeft + stage.clientWidth / 2) / scale();
  const cy = (stage.scrollTop + stage.clientHeight / 2) / scale();
  state.zoom = Math.max(1, Math.min(12, state.zoom * f));
  applyZoom();
  stage.scrollLeft = cx * scale() - stage.clientWidth / 2;
  stage.scrollTop = cy * scale() - stage.clientHeight / 2;
}
window.addEventListener('resize', applyZoom);
if (window.ResizeObserver) new ResizeObserver(() => applyZoom()).observe(stage);

let rafPending = false;
function requestRender() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => { rafPending = false; render(); });
}
function render() {
  if (!state.orig) return;
  if (state.dirty) {
    const c = state.comp.getContext('2d');
    c.clearRect(0, 0, state.w, state.h);
    c.drawImage(state.base, 0, 0);
    for (const l of state.layers) {
      try { drawLayer(c, l); } catch (e) { console.error(e); }
    }
    state.dirty = false;
  }
  vctx.clearRect(0, 0, view.width, view.height);
  vctx.drawImage(state.comp, 0, 0);
  const lw = Math.max(1, 2 / scale());
  if (state.sel) {
    const r = normRect(state.sel);
    vctx.save();
    vctx.lineWidth = lw;
    vctx.strokeStyle = '#6fb3ff';
    vctx.setLineDash([6 * lw, 4 * lw]);
    vctx.fillStyle = 'rgba(111,179,255,0.12)';
    vctx.fillRect(r.x, r.y, r.w, r.h);
    vctx.strokeRect(r.x, r.y, r.w, r.h);
    if (!drag) {
      vctx.setLineDash([]);
      vctx.fillStyle = '#6fb3ff';
      const hr = 9 / scale();
      [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]].forEach(([x, y]) => {
        vctx.beginPath(); vctx.arc(x, y, hr, 0, Math.PI * 2); vctx.fill();
      });
    }
    vctx.restore();
  }
  if (state.cur && state.mode !== 'select') {
    const p = layerCorners(state.cur);
    vctx.save();
    vctx.lineWidth = lw;
    vctx.strokeStyle = '#ffcc4d';
    vctx.setLineDash([4 * lw, 3 * lw]);
    vctx.beginPath();
    p.forEach(([x, y], i) => (i ? vctx.lineTo(x, y) : vctx.moveTo(x, y)));
    vctx.closePath();
    vctx.stroke();
    vctx.restore();
  }
}
function markDirty() { state.dirty = true; requestRender(); }

// ---------- 操作モード ----------
function setMode(m) {
  state.mode = m;
  $$('#modes button').forEach((b) => b.classList.toggle('on', b.dataset.mode === m));
  stage.classList.toggle('capture', m !== 'pan');
  if (m !== 'select') { state.sel = null; $('#selbar').hidden = true; }
  requestRender();
}
$$('#modes button').forEach((b) => (b.onclick = () => setMode(b.dataset.mode)));
$$('#dirSel button').forEach((b) => (b.onclick = () => {
  state.dir = b.dataset.dir;
  $$('#dirSel button').forEach((x) => x.classList.toggle('on', x === b));
}));

function toImage(e, clamp = false) {
  const r = view.getBoundingClientRect();
  let x = (e.clientX - r.left) * (state.w / r.width), y = (e.clientY - r.top) * (state.h / r.height);
  if (clamp) { x = Math.max(0, Math.min(state.w, x)); y = Math.max(0, Math.min(state.h, y)); }
  return { x, y };
}
function normRect(s) {
  const x0 = Math.max(0, Math.min(s.x0, s.x1)), y0 = Math.max(0, Math.min(s.y0, s.y1));
  const x1 = Math.min(state.w, Math.max(s.x0, s.x1)), y1 = Math.min(state.h, Math.max(s.y0, s.y1));
  return { x: Math.round(x0), y: Math.round(y0), w: Math.round(x1 - x0), h: Math.round(y1 - y0) };
}

let drag = null;
const pts = new Map();
function pinchInfo() {
  const [a, b] = [...pts.values()];
  return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1 };
}
wrapEl.addEventListener('pointerdown', (e) => {
  if (!state.orig || state.mode === 'pan') return;
  e.preventDefault();
  try { wrapEl.setPointerCapture(e.pointerId); } catch (_) { /* 無視 */ }
  pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  const p = toImage(e);
  if (state.mode === 'move' && pts.size === 2 && state.cur) {
    // 2本指：拡大縮小
    const l = state.cur;
    const b = layoutGlyphs(l).bounds;
    drag = { type: 'pinch', d0: pinchInfo().d, src: JSON.parse(JSON.stringify({ ...l, res: null, patch: null })),
      cx: l.x + (b.x0 + b.x1) / 2, cy: l.y + (b.y0 + b.y1) / 2 };
    return;
  }
  if (pts.size > 1) return;
  if (state.mode === 'select') {
    const q = toImage(e, true);
    const tol = 26 / scale();
    if (state.sel) {
      const r = normRect(state.sel);
      const corners = [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.h], [r.x, r.y + r.h]];
      const ci = corners.findIndex(([cx, cy]) => Math.hypot(p.x - cx, p.y - cy) <= tol);
      if (ci >= 0) {
        // 四隅のハンドル：反対側の角を固定して大きさを変える
        const [fx, fy] = corners[(ci + 2) % 4];
        state.sel = { x0: fx, y0: fy, x1: q.x, y1: q.y };
        drag = { type: 'select' };
        $('#selbar').hidden = true;
        requestRender();
        return;
      }
      if (p.x > r.x && p.x < r.x + r.w && p.y > r.y && p.y < r.y + r.h) {
        drag = { type: 'moveSel', sx: p.x, sy: p.y, r };
        return;
      }
    }
    state.sel = { x0: q.x, y0: q.y, x1: q.x, y1: q.y };
    $('#selbar').hidden = true;
    drag = { type: 'select' };
  } else if (state.mode === 'move') {
    const hit = [...state.layers].reverse().find((l) => hitLayer(l, p.x, p.y));
    if (hit) {
      selectLayer(hit);
      drag = { type: 'move', sx: p.x, sy: p.y, lx: hit.x, ly: hit.y };
    }
  }
  requestRender();
});
wrapEl.addEventListener('pointermove', (e) => {
  if (pts.has(e.pointerId)) pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (!drag) return;
  if (drag.type === 'pinch') {
    if (pts.size < 2 || !state.cur) return;
    const k = Math.max(0.05, pinchInfo().d / drag.d0);
    const n = scaleLayer(drag.src, k);
    const nb = layoutGlyphs(n).bounds;
    const l = state.cur;
    Object.assign(l, { size: n.size, spacing: n.spacing, strokes: n.strokes, shadow: n.shadow });
    l.x = r2(drag.cx - (nb.x0 + nb.x1) / 2);
    l.y = r2(drag.cy - (nb.y0 + nb.y1) / 2);
    syncEditor();
    markDirty();
    return;
  }
  const p = toImage(e);
  if (drag.type === 'select') { const q = toImage(e, true); state.sel.x1 = q.x; state.sel.y1 = q.y; requestRender(); }
  else if (drag.type === 'moveSel') {
    const r = drag.r;
    const dx = Math.max(-r.x, Math.min(state.w - r.x - r.w, p.x - drag.sx));
    const dy = Math.max(-r.y, Math.min(state.h - r.y - r.h, p.y - drag.sy));
    state.sel = { x0: r.x + dx, y0: r.y + dy, x1: r.x + r.w + dx, y1: r.y + r.h + dy };
    requestRender();
  }
  else if (drag.type === 'move' && state.cur) {
    state.cur.x = r2(drag.lx + p.x - drag.sx);
    state.cur.y = r2(drag.ly + p.y - drag.sy);
    syncEditor(['x', 'y']);
    markDirty();
  }
});
const endDrag = (e) => {
  pts.delete(e.pointerId);
  if (drag && (drag.type === 'select' || drag.type === 'moveSel')) {
    const r = normRect(state.sel);
    if (r.w >= 8 && r.h >= 8) $('#selbar').hidden = false;
    else state.sel = null;
    drag = null;
    requestRender();
  }
  if (drag && drag.type === 'pinch' && pts.size > 0) { drag = null; return; }
  drag = null;
};
wrapEl.addEventListener('pointerup', endDrag);
wrapEl.addEventListener('pointercancel', endDrag);
document.addEventListener('gesturestart', (e) => { if (state.mode !== 'pan') e.preventDefault(); });

$('#btnCancelSel').onclick = () => { state.sel = null; $('#selbar').hidden = true; requestRender(); };

// ---------- 解析 ----------
$('#btnAnalyze').onclick = analyze;
async function analyze() {
  if (!state.sel) return;
  const r = normRect(state.sel);
  const dir = state.dir;
  $('#btnAnalyze').disabled = true;
  try {
    setStatus('解析中…');
    await frame();
    const crop = state.orig.getContext('2d').getImageData(r.x, r.y, r.w, r.h);
    let res;
    try { res = analyzeRegion(crop, { dir }); }
    catch (e) { setStatus(e.message, true); return; }

    setStatus('文字を認識中…');
    await frame();
    let text = '';
    try {
      // 色の解析で得た文字の形と、明暗から求めた2つの形で認識し、確信度の最も高いものを採用する
      const cands = [res.G, ...localContrastMasks(crop, dir)];
      let best = null, bi = 0;
      for (let k = 0; k < cands.length; k++) {
        const G = cands[k];
        let any = false; for (let i = 0; i < G.length; i++) if (G[i]) { any = true; break; }
        if (!any) continue;
        const rc = k === 0 ? res : { ...res, G, lines: findLines(G, res.w, res.h, dir) };
        const r0 = await recognize(rc, dir, (m) => setStatus(m));
        // 確信度に、読めた文字数（記号のノイズを除く）を掛けて比べる
        const n = [...r0.text].filter((ch) => !/[\s\-‐‑–—―:;・·…‥_~|｜'"`,.。、]/.test(ch)).length;
        r0.n = n;
        const score = r0.conf * n - (k === 0 ? 0 : 0.03);
        if (globalThis.DEBUG) console.log('cand', k, r0.text, r0.conf);
        if (r0.text && (!best || score > best.score)) { best = { ...r0, score }; bi = k; }
      }
      // 文字数の最大値で割って、確信度の尺度にそろえる
      if (best) {
        text = best.text;
        if (bi > 0) res = refineWithMask(res, cands[bi]);
      }
    } catch (e) { console.error(e); }
    let ocrFailed = false;
    const tl = textLines(text).filter((s) => s.trim());
    if (tl.length) res.lines = findLines(res.G, res.w, res.h, dir, tl.length);
    else { ocrFailed = true; text = res.lines.map(() => 'テキスト').join('\n') || 'テキスト'; }

    // 文字の大きさが途中で変わる場合は、変わるところでレイヤーを分ける
    let units = [{ res, text }];
    const parts = tl.length ? splitBySize(res) : [];
    if (parts.length > res.lines.length) {
      units = [];
      // 部分ごとに認識する。文字数がセルの数と大きく違う場合は、全体の認識結果から文字数で切り分けて使う
      const whole = [...tl.join('')];
      let pos = 0;
      for (const p of parts) {
        const sub = subResult(res, p.line);
        let t = '';
        try { t = (await recognize(sub, dir)).text.replace(/\n/g, ''); } catch (e) { console.error(e); }
        const n = p.cells.length;
        const slice = whole.slice(pos, pos + n).join('');
        pos += n;
        if (!t || Math.abs([...t].length - n) > 1) t = slice || t;
        units.push({ res: sub, text: t || 'テキスト' });
      }
    }

    if (!bundledLoaded()) {
      await loadBundled(null, (n, t) => setStatus(`フォントを読み込み中… ${n}/${t}`));
    }
    setStatus('フォントを判定中…');
    await frame();
    const grow = 3;
    const patch = erasePatch(r, res.erase, grow);
    const made = [];
    for (const u of units) {
      const rank = fonts.length ? rankFonts(u.res, u.text, fonts) : [];
      const def = rank.length ? rank[0].def : { id: 'generic', label: '標準', family: 'sans-serif', weight: 400, cat: '' };
      const fit = fitLayer(u.res, u.text, def, { x: r.x, y: r.y });
      const layer = {
        id: nextId++,
        ...fit,
        fontId: def.id,
        fill: JSON.parse(JSON.stringify(u.res.fill)),
        strokes: JSON.parse(JSON.stringify(u.res.strokes)),
        shadow: { strength: 1, ...(u.res.shadow || { enabled: false, color: '#000000', dx: 3, dy: 3, blur: 0 }) },
        erase: $('#optErase').checked,
        rect: r,
        res: u.res,
        patch,
        rank: rank.slice(0, 6).map((x) => ({ id: x.def.id, label: x.def.label, cat: x.def.cat, score: x.score })),
      };
      if (u.res.fill.model) layer.fill.model = u.res.fill.model;
      adjustGradient(layer);
      state.layers.push(layer);
      made.push({ layer, def });
    }
    state.sel = null;
    $('#selbar').hidden = true;
    rebuildBase();
    selectLayer(made[0].layer);
    renderLayerList();
    const layer = made[0].layer, def = made[0].def;
    const nStroke = layer.strokes.filter((s) => s.enabled).length;
    const info = [
      layer.fill.type === 'linear' ? 'グラデ' : '単色',
      nStroke ? `縁${nStroke}層` : '縁なし',
      layer.shadow.enabled ? (layer.shadow.blur ? '影（ぼかし）' : '影') : '影なし',
      def.label,
    ];
    setStatus(info.join('／') + (made.length > 1 ? `／大きさ別に${made.length}レイヤー` : '') + (ocrFailed ? '\n文言を認識できなかった' : ''));
  } catch (e) {
    console.error(e);
    setStatus('エラー：' + e.message, true);
  } finally {
    $('#btnAnalyze').disabled = false;
  }
}
// 元の文字を消した画像片を作る。範囲の外側も少し含めて、周りの色から埋める
function erasePatch(r, mask, grow) {
  const m = 24;
  const ex = Math.max(0, r.x - m), ey = Math.max(0, r.y - m);
  const ew = Math.min(state.w, r.x + r.w + m) - ex, eh = Math.min(state.h, r.y + r.h + m) - ey;
  const big = state.orig.getContext('2d').getImageData(ex, ey, ew, eh);
  const M = new Uint8Array(ew * eh);
  for (let y = 0; y < r.h; y++) for (let x = 0; x < r.w; x++) {
    if (mask[y * r.w + x]) M[(y + r.y - ey) * ew + x + r.x - ex] = 1;
  }
  // 外周2画素は必ず元の色を使う
  for (let y = 0; y < eh; y++) for (let x = 0; x < ew; x++) {
    if (x < 2 || y < 2 || x >= ew - 2 || y >= eh - 2) M[y * ew + x] = 0;
  }
  const filled = inpaint(big, M, grow);
  // 消した部分だけを残し、境目をぼかす（ほかのレイヤーの消去結果を上書きしないため）
  const Md = dilateMask(M, ew, eh, grow);
  const soft = featherMask(Md, ew, eh, 4);
  for (let i = 0; i < ew * eh; i++) filled.data[i * 4 + 3] = soft[i];
  const c = document.createElement('canvas');
  c.width = ew; c.height = eh;
  c.getContext('2d').putImageData(filled, 0, 0);
  return { x: ex, y: ey, canvas: c };
}
function dilateMask(M, w, h, r) {
  const out = M.slice();
  if (r <= 0) return out;
  for (let it = 0; it < r; it++) {
    const src = out.slice();
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (src[i]) continue;
      if ((x > 0 && src[i - 1]) || (x < w - 1 && src[i + 1]) || (y > 0 && src[i - w]) || (y < h - 1 && src[i + w])) out[i] = 1;
    }
  }
  return out;
}
// マスクの外側へ r 画素かけて透明にしていく
function featherMask(M, w, h, r) {
  const a = new Uint8ClampedArray(w * h);
  let cur = M.slice();
  for (let i = 0; i < w * h; i++) a[i] = M[i] ? 255 : 0;
  for (let k = 1; k <= r; k++) {
    const nx = dilateMask(cur, w, h, 1);
    for (let i = 0; i < w * h; i++) if (nx[i] && !cur[i]) a[i] = Math.round(255 * (1 - k / (r + 1)));
    cur = nx;
  }
  return a;
}

// グラデーションの端の色を、実際の描画範囲に合わせて計算し直す
function adjustGradient(layer) {
  const f = layer.fill;
  if (!f || f.type !== 'linear' || !f.model || !layer.rect) return;
  const lay = layoutGlyphs(layer);
  const ox = layer.x - layer.rect.x, oy = layer.y - layer.rect.y;
  let box;
  if (f.scope === 'line') {
    const lb = lay.lineBoxes[0];
    const S = layer.size, t = f.model.lineThick || S, e = (S - t) / 2;
    box = layer.dir === 'v'
      ? { x0: -e, x1: t + e, y0: lb.y0 + oy, y1: lb.y1 + oy }
      : { x0: lb.x0 + ox, x1: lb.x1 + ox, y0: -e, y1: t + e };
  } else {
    const b = lay.bounds;
    box = { x0: b.x0 + ox, x1: b.x1 + ox, y0: b.y0 + oy, y1: b.y1 + oy };
  }
  [f.color, f.color2] = gradientEndpoints(f.model, box);
}

function statusLabel(s) {
  if (/load/i.test(s) && /core/i.test(s)) return 'エンジン読み込み';
  if (/language|traineddata/i.test(s)) return '日本語データ読み込み';
  if (/initializ/i.test(s)) return '準備';
  if (/recogniz/i.test(s)) return '認識';
  return '';
}

// ---------- レイヤー一覧 ----------
function renderLayerList() {
  $('#lblB').setAttribute('aria-disabled', state.layers.length ? 'false' : 'true');
  const box = $('#layers');
  box.innerHTML = '';
  state.layers.forEach((l) => {
    const b = document.createElement('button');
    b.textContent = (l.text || '').replace(/\n/g, ' ') || '（空）';
    b.classList.toggle('on', l === state.cur);
    b.onclick = () => selectLayer(l);
    box.appendChild(b);
  });
}
function selectLayer(l) {
  state.cur = l;
  renderLayerList();
  showEditor();
  requestRender();
}

// ---------- 編集欄 ----------
function getPath(o, k) { return k.split('.').reduce((a, p) => (a == null ? a : a[p]), o); }
function setPath(o, k, v) {
  const ps = k.split('.');
  const last = ps.pop();
  const t = ps.reduce((a, p) => a[p], o);
  t[last] = v;
}

function showEditor() {
  const l = state.cur;
  $('#editor').hidden = !l;
  if (!l) return;
  $('#f-text').value = l.text;
  const sel = $('#f-font');
  sel.innerHTML = '';
  const list = fonts.length ? fonts : [{ id: 'generic', label: '標準', family: 'sans-serif', weight: 400 }];
  // 系統ごとにまとめて並べる
  const groups = new Map();
  list.forEach((f) => {
    const key = (f.bundled ? '同梱：' : '') + (f.cat || 'その他');
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(f);
  });
  for (const [key, fs] of groups) {
    const og = document.createElement('optgroup');
    og.label = key;
    fs.forEach((f) => {
      const o = document.createElement('option');
      o.value = f.id; o.textContent = f.label;
      og.appendChild(o);
    });
    sel.appendChild(og);
  }
  sel.value = l.fontId;
  renderRank();
  $$('#editor [data-needres]').forEach((el) => (el.hidden = !l.res));
  syncEditor();
}
function renderRank() {
  const l = state.cur;
  const el = $('#rank');
  if (!l || !l.rank || !l.rank.length) { el.innerHTML = ''; return; }
  const top = l.rank[0];
  el.innerHTML = `<b>${top.cat}</b>　` + l.rank.slice(0, 3)
    .map((r, i) => `${i + 1}. ${r.label}`).join('　');
}
function syncEditor(keys) {
  const l = state.cur;
  if (!l) return;
  $$('#editor [data-k]').forEach((el) => {
    const k = el.dataset.k;
    if (keys && !keys.includes(k)) return;
    if (el === document.activeElement && el.type !== 'range') return;
    const v = getPath(l, k);
    if (el.type === 'checkbox') el.checked = !!v;
    else if (v !== undefined && v !== null) el.value = v;
  });
  const grad = l.fill && l.fill.type === 'linear';
  $$('#editor [data-grad]').forEach((el) => (el.hidden = !grad));
}
$$('#editor [data-k]').forEach((el) => {
  el.addEventListener('input', () => {
    const l = state.cur;
    if (!l) return;
    const k = el.dataset.k;
    let v;
    if (el.type === 'checkbox') v = el.checked;
    else if (el.type === 'number' || el.type === 'range') { v = parseFloat(el.value); if (!isFinite(v)) return; }
    else v = el.value;
    setPath(l, k, v);
    if (k === 'erase') rebuildBase();
    syncEditor(); // 範囲とテキスト欄の同期
    if (k === 'dir') renderLayerList();
    markDirty();
  });
});
$('#f-text').addEventListener('input', (e) => {
  if (!state.cur) return;
  state.cur.text = e.target.value;
  renderLayerList();
  markDirty();
});
$('#f-font').addEventListener('change', (e) => {
  const l = state.cur;
  const f = fonts.find((x) => x.id === e.target.value);
  if (!l || !f) return;
  l.fontId = f.id; l.family = f.family; l.weight = f.weight;
  markDirty();
  if (f.bundled) loadBundled(f.id).then(markDirtyAll);
});
// フォントの読み込みが終わったら、すべてのレイヤーを描き直す
function markDirtyAll() {
  state.layers.forEach((l) => { l._v = (l._v || 0) + 1; });
  markDirty();
}

function resFor(l) {
  // 方向や行数が変わった場合に合わせて行を検出し直す
  const res = { ...l.res, dir: l.dir };
  const n = textLines(l.text).filter((s) => s.trim()).length;
  res.lines = findLines(res.G, res.w, res.h, l.dir, n || undefined);
  return res;
}
$('#btnRejudge').onclick = () => {
  const l = state.cur;
  if (!l || !l.res || !fonts.length) return;
  const res = resFor(l);
  const rank = rankFonts(res, l.text, fonts);
  l.rank = rank.slice(0, 6).map((x) => ({ id: x.def.id, label: x.def.label, cat: x.def.cat, score: x.score }));
  const def = rank[0].def;
  Object.assign(l, pickFit(fitLayer(res, l.text, def, { x: l.rect.x, y: l.rect.y })));
  l.fontId = def.id; l.family = def.family; l.weight = def.weight;
  showEditor();
  markDirty();
  setStatus(`${def.label}（${def.cat}）`);
};
$('#btnRefit').onclick = () => {
  const l = state.cur;
  if (!l || !l.res) return;
  const def = fonts.find((f) => f.id === l.fontId) || { family: l.family, weight: l.weight };
  Object.assign(l, pickFit(fitLayer(resFor(l), l.text, def, { x: l.rect.x, y: l.rect.y })));
  syncEditor();
  markDirty();
  setStatus('');
};
function pickFit(f) {
  return { size: f.size, spacing: f.spacing, lineHeight: f.lineHeight, x: f.x, y: f.y };
}
$('#btnDelete').onclick = () => {
  const l = state.cur;
  if (!l) return;
  state.layers = state.layers.filter((x) => x !== l);
  state.cur = null;
  rebuildBase();
  renderLayerList();
  showEditor();
};

// ---------- 保存 ----------
$('#btnSave').onclick = async () => {
  if (!state.orig) return;
  state.dirty = true;
  render();
  const blob = await new Promise((r) => state.comp.toBlob(r, 'image/png'));
  const file = new File([blob], `aurora-${Date.now()}.png`, { type: 'image/png' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file] }); return; }
    catch (e) { if (e.name === 'AbortError') return; }
  }
  const url = URL.createObjectURL(blob);
  if (/iPhone|iPad|iPod/.test(navigator.userAgent)) {
    $('#saveImg').src = url;
    $('#saveDlg').hidden = false;
  } else {
    const a = document.createElement('a');
    a.href = url; a.download = file.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }
};
$('#saveClose').onclick = () => { $('#saveDlg').hidden = true; };

// ---------- 起動時 ----------
function initFonts() {
  fonts = detectFonts();
  const ios = fonts.filter((f) => !f.pc);
  if (ios.length) fonts = ios; // iPhone／Mac では PC 用候補を使わない
  registerBundled();
  fonts = fonts.concat(BUNDLED);
  $('#fontInfo').textContent = 'フォント：' + (fonts.map((f) => f.label).join('、') || 'なし');
}
initFonts();
$('#ver').textContent = APP_VERSION;

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).then(() => {
    $('#swInfo').textContent = 'オフライン：準備済み';
    warmUp().catch((e) => console.error(e));
  }).catch((e) => {
    $('#swInfo').textContent = 'オフライン：失敗（' + e.message + '）';
  });
}

// テスト用に公開
window.__aurora = { state, analyze, setMode, get fonts() { return fonts; } };
