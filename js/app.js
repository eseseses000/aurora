import { analyzeRegion, inpaint, findLines, gradientEndpoints, localContrastMasks, refineWithMask, maskFill, edgeSharpness } from './analyze.js';
import { detectFonts, rankFonts, fitLayer, measureInk, BUNDLED, registerBundled, loadBundled, bundledLoaded } from './fonts.js';

const APP_VERSION = 'v10'; // sw.js の VERSION と合わせる
import { recognize, warmUp, detect } from './ocr.js';
import { drawLayer, hitLayer, layerCorners, textLines, layoutGlyphs } from './render.js';

const $ = (s) => document.querySelector(s);
const $$ = (s) => [...document.querySelectorAll(s)];

const MAX_SIDE = 2560;
const state = {
  orig: null, base: null, comp: null, w: 0, h: 0,
  layers: [], cur: null, mode: 'pan', zoom: 1, sel: null, dir: 'v', dirty: true,
  placeholder: false, guides: null,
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
    if (state.orig) pushHistory();
    if (tab === 'edit') {
      // 編集：文字レイヤーは残したまま、新しい画像の大きさに合わせて配置し直す
      const moved = state.orig ? remapLayers(state.layers, state.w, state.h, c.width, c.height) : [];
      setImage(c);
      state.layers = moved;
      state.cur = moved.find((l) => state.cur && l.id === state.cur.id) || moved[moved.length - 1] || null;
      state.placeholder = false;
      setMode('move');
    } else {
      state.layers = []; state.cur = null;
      setImage(c);
      setMode('select');
    }
    rebuildBase();
    applyZoom();
    renderLayerList();
    showEditor();
    setStatus('');
  } catch (err) {
    console.error(err);
    setStatus('画像を読み込めなかった', true);
  }
});

const r2 = (v) => Math.round(v * 2) / 2;
// レイヤーを、大きさ (aw, ah) の画像から (bw, bh) の画像へ、相対位置と相対サイズを保って移す
function remapLayers(list, aw, ah, bw, bh) {
  const k = Math.min(bw / aw, bh / ah);
  return list.map((l) => {
    const b = layoutGlyphs(l).bounds;
    const cx = l.x + (b.x0 + b.x1) / 2, cy = l.y + (b.y0 + b.y1) / 2;
    const n = scaleLayer(l, k);
    const nb = layoutGlyphs(n).bounds;
    n.x = r2((cx / aw) * bw - (nb.x0 + nb.x1) / 2);
    n.y = r2((cy / ah) * bh - (nb.y0 + nb.y1) / 2);
    return n;
  });
}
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


// ---------- 元に戻す・やり直す ----------
// 変更の直前に状態を保存する。重い解析結果や消去の画像片は参照のまま共有する
const history = { undo: [], redo: [] };
function cloneLayer(l) {
  const { res, patch, ...rest } = l;
  return { ...JSON.parse(JSON.stringify(rest)), res, patch, fill: { ...JSON.parse(JSON.stringify(l.fill)), model: l.fill && l.fill.model } };
}
function snapshot() {
  return { layers: state.layers.map(cloneLayer), curId: state.cur ? state.cur.id : null, orig: state.orig, placeholder: state.placeholder };
}
function pushHistory() {
  if (!state.orig) return;
  history.undo.push(snapshot());
  if (history.undo.length > 40) history.undo.shift();
  history.redo = [];
  updateUndoButtons();
}
function restore(snap) {
  if (snap.orig !== state.orig) { setImage(snap.orig); state.placeholder = !!snap.placeholder; applyZoom(); }
  state.layers = snap.layers.map(cloneLayer);
  state.cur = state.layers.find((l) => l.id === snap.curId) || null;
  rebuildBase();
  renderLayerList();
  showEditor();
  markDirty();
}
function updateUndoButtons() {
  $('#btnUndo').disabled = !history.undo.length;
  $('#btnRedo').disabled = !history.redo.length;
}
$('#btnUndo').onclick = () => {
  if (!history.undo.length) return;
  history.redo.push(snapshot());
  restore(history.undo.pop());
  updateUndoButtons();
};
$('#btnRedo').onclick = () => {
  if (!history.redo.length) return;
  history.undo.push(snapshot());
  restore(history.redo.pop());
  updateUndoButtons();
};
// 入力欄の連続した変更は、入力を始めた時点で1回だけ保存する
let editBurst = null;
function pushHistoryForEdit() {
  if (!editBurst) pushHistory();
  clearTimeout(editBurst);
  editBurst = setTimeout(() => { editBurst = null; }, 800);
}


// ---------- 抽出／編集の切り替え ----------
// 2つの画面は、それぞれ別の画像・レイヤー・履歴を持つ
const DOC_KEYS = ['orig', 'base', 'comp', 'w', 'h', 'layers', 'cur', 'zoom', 'sel', 'mode', 'placeholder'];
const docs = { extract: null, edit: null };
const histories = { extract: { undo: [], redo: [] }, edit: { undo: [], redo: [] } };
let tab = 'extract';
function blankDoc(t) {
  return { orig: null, base: null, comp: null, w: 0, h: 0, layers: [], cur: null, zoom: 1, sel: null, mode: t === 'edit' ? 'move' : 'pan', placeholder: false };
}
function docFromCanvas(c, t) {
  const d = blankDoc(t);
  d.orig = c; d.w = c.width; d.h = c.height;
  d.base = document.createElement('canvas'); d.base.width = c.width; d.base.height = c.height;
  d.comp = document.createElement('canvas'); d.comp.width = c.width; d.comp.height = c.height;
  return d;
}
function switchTab(t) {
  if (t === tab) return;
  docs[tab] = Object.fromEntries(DOC_KEYS.map((k) => [k, state[k]]));
  histories[tab] = { undo: history.undo, redo: history.redo };
  tab = t;
  history.undo = histories[t].undo; history.redo = histories[t].redo;
  document.body.dataset.tab = t;
  $$('#tabs button').forEach((b) => b.classList.toggle('on', b.dataset.tab === t));
  Object.assign(state, docs[t] || blankDoc(t));
  state.guides = null;
  drag = null; pts.clear();
  $('#placeholder').textContent = t === 'edit' ? '載せる画像を開く' : '画像を開く';
  if (state.orig) {
    view.width = state.w; view.height = state.h;
    $('#placeholder').hidden = true;
    rebuildBase();
  } else {
    view.width = 10; view.height = 10;
    view.style.width = '0px'; view.style.height = '0px';
    $('#placeholder').hidden = false;
  }
  $('#btnSave').disabled = !state.orig;
  $('#selbar').hidden = true;
  setMode(t === 'edit' && state.mode === 'select' ? 'move' : state.mode);
  applyZoom();
  renderLayerList();
  showEditor();
  updateUndoButtons();
  setStatus('');
}
$$('#tabs button').forEach((b) => (b.onclick = () => switchTab(b.dataset.tab)));

// 抽出したレイヤーを編集画面へ送る
function sendToEdit(list) {
  if (!list.length || !state.orig) return;
  let d = docs.edit;
  if (!d || !d.orig) {
    // 載せる画像がまだないときは、抽出元と同じ大きさの透明なキャンバスに置いておく
    const c = document.createElement('canvas');
    c.width = state.w; c.height = state.h;
    d = docFromCanvas(c, 'edit');
    d.placeholder = true;
  }
  const copies = list.map((l) => {
    const n = cloneLayer(l);
    n.id = nextId++;
    n.erase = false; n.patch = null; n.res = null; n.rect = null; n.hidden = false;
    return n;
  });
  const placed = remapLayers(copies, state.w, state.h, d.w, d.h);
  const h = histories.edit;
  h.undo.push({ layers: d.layers.map(cloneLayer), curId: d.cur ? d.cur.id : null, orig: d.orig });
  h.redo = [];
  d.layers = d.layers.concat(placed);
  d.cur = placed[placed.length - 1];
  docs.edit = d;
  setStatus(`編集画面へ${placed.length}件送った`);
}
$('#btnSend').onclick = () => { if (state.cur) sendToEdit([state.cur]); };
$('#btnSendAll').onclick = () => sendToEdit(state.layers);

// ---------- レイヤーの操作（編集画面） ----------
function defaultFont() {
  return fonts.find((f) => /hkg-w6|hkg-w7/.test(f.id)) || fonts.find((f) => !f.bundled) || fonts[0] || { id: 'generic', family: 'sans-serif', weight: 400 };
}
$('#btnAddText').onclick = () => {
  if (!state.orig) {
    // 画像がなければ、縦長の透明なキャンバスを用意する
    const c = document.createElement('canvas');
    c.width = 1080; c.height = 1440;
    setImage(c);
    state.placeholder = true;
    state.layers = [];
    rebuildBase();
    applyZoom();
  }
  pushHistory();
  const f = defaultFont();
  const size = Math.round(Math.min(state.w, state.h) / 10);
  const l = {
    id: nextId++, text: 'テキスト', dir: state.dir, family: f.family, weight: f.weight, fontId: f.id,
    size, spacing: 0, lineHeight: 1.2, x: 0, y: 0, rotation: 0,
    fill: { type: 'solid', color: '#ffffff', color2: '#ffffff', angle: 90, scope: 'block' },
    strokes: [{ enabled: true, color: '#000000', width: Math.max(2, Math.round(size / 12)) }, { enabled: false, color: '#ffffff', width: 4 }],
    shadow: { enabled: false, color: '#000000', dx: 3, dy: 3, blur: 0, strength: 1 },
    erase: false, patch: null, res: null, rect: null,
  };
  if (styleClip) applyStyle(l, styleClip);
  const b = layoutGlyphs(l).bounds;
  l.x = r2(state.w / 2 - (b.x0 + b.x1) / 2);
  l.y = r2(state.h / 2 - (b.y0 + b.y1) / 2);
  state.layers.push(l);
  setMode('move');
  selectLayer(l);
  markDirty();
};
$('#btnDup').onclick = () => {
  const l = state.cur;
  if (!l) return;
  pushHistory();
  const n = cloneLayer(l);
  n.id = nextId++;
  n.x = r2(l.x + 20); n.y = r2(l.y + 20);
  state.layers.splice(state.layers.indexOf(l) + 1, 0, n);
  selectLayer(n);
  markDirty();
};
function moveZ(d) {
  const l = state.cur;
  if (!l) return;
  const i = state.layers.indexOf(l), j = i + d;
  if (j < 0 || j >= state.layers.length) return;
  pushHistory();
  state.layers.splice(i, 1);
  state.layers.splice(j, 0, l);
  renderLayerList();
  markDirty();
}
$('#btnFront').onclick = () => moveZ(1);
$('#btnBack').onclick = () => moveZ(-1);
$('#btnHide').onclick = () => {
  const l = state.cur;
  if (!l) return;
  pushHistory();
  l.hidden = !l.hidden;
  renderLayerList();
  markDirty();
};

// ---------- 装飾のコピー・貼り付け ----------
let styleClip = null;
try { styleClip = JSON.parse(localStorage.getItem('aurora.style') || 'null'); } catch (_) { styleClip = null; }
function applyStyle(l, st) {
  l.fontId = st.fontId; l.family = st.family; l.weight = st.weight;
  l.fill = JSON.parse(JSON.stringify(st.fill));
  l.strokes = JSON.parse(JSON.stringify(st.strokes));
  l.shadow = JSON.parse(JSON.stringify(st.shadow));
  l.lineHeight = st.lineHeight;
}
$('#btnCopyStyle').onclick = () => {
  const l = state.cur;
  if (!l) return;
  const { model, ...fill } = l.fill || {};
  styleClip = { fontId: l.fontId, family: l.family, weight: l.weight, fill, strokes: l.strokes, shadow: l.shadow, lineHeight: l.lineHeight };
  try { localStorage.setItem('aurora.style', JSON.stringify(styleClip)); } catch (_) { /* 保存できなくても続ける */ }
  updateStyleButtons();
  setStatus('装飾をコピーした');
};
$('#btnPasteStyle').onclick = () => {
  const l = state.cur;
  if (!l || !styleClip) return;
  pushHistory();
  applyStyle(l, styleClip);
  const f = fonts.find((x) => x.id === l.fontId);
  if (f && f.bundled) loadBundled(f.id).then(markDirtyAll);
  showEditor();
  markDirty();
  setStatus('装飾を貼り付けた');
};
function updateStyleButtons() { $('#btnPasteStyle').disabled = !styleClip; }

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
// 画像上の点 anchor が、画面上の点 screen（clientX/Y）に来るように拡大率を変える
function zoomAt(z, anchor, screen) {
  if (!state.orig) return;
  state.zoom = Math.max(1, Math.min(12, z));
  applyZoom();
  const r = view.getBoundingClientRect();
  const s = r.width / state.w;
  stage.scrollLeft += r.left + anchor.x * s - screen.x;
  stage.scrollTop += r.top + anchor.y * s - screen.y;
}
// 「表示」モードでは、iPhone の2本指ジェスチャーで拡大縮小する（ページ全体の拡大は止める）
let gest = null;
stage.addEventListener('gesturestart', (e) => {
  e.preventDefault();
  if (state.mode !== 'pan' || !state.orig) return;
  gest = { z0: state.zoom, anchor: toImage(e) };
});
stage.addEventListener('gesturechange', (e) => {
  e.preventDefault();
  if (!gest) return;
  zoomAt(gest.z0 * e.scale, gest.anchor, { x: e.clientX, y: e.clientY });
});
stage.addEventListener('gestureend', (e) => { e.preventDefault(); gest = null; });
window.addEventListener('resize', applyZoom);
if (window.ResizeObserver) new ResizeObserver(() => applyZoom()).observe(stage);

let rafPending = false;
function requestRender() {
  if (rafPending) return;
  rafPending = true;
  requestAnimationFrame(() => { rafPending = false; render(); });
}
function handles(l) {
  const c = layerCorners(l);
  const cx = (c[0][0] + c[2][0]) / 2, cy = (c[0][1] + c[2][1]) / 2;
  const topMid = [(c[0][0] + c[1][0]) / 2, (c[0][1] + c[1][1]) / 2];
  let nx = topMid[0] - cx, ny = topMid[1] - cy;
  const nl = Math.hypot(nx, ny) || 1;
  const off = 34 / scale();
  return { corners: c, topMid, rot: [topMid[0] + (nx / nl) * off, topMid[1] + (ny / nl) * off], center: [cx, cy] };
}
function render() {
  if (!state.orig) return;
  if (state.dirty) {
    const c = state.comp.getContext('2d');
    c.clearRect(0, 0, state.w, state.h);
    c.drawImage(state.base, 0, 0);
    for (const l of state.layers) {
      if (l.hidden) continue;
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
    if (state.mode === 'move') {
      // ハンドル：四隅＝拡大縮小、上の丸＝回転
      const hs = handles(state.cur);
      vctx.setLineDash([]);
      vctx.beginPath(); vctx.moveTo(hs.topMid[0], hs.topMid[1]); vctx.lineTo(hs.rot[0], hs.rot[1]); vctx.stroke();
      const hr = 9 / scale();
      vctx.fillStyle = '#ffcc4d';
      vctx.strokeStyle = '#1c1f24';
      [...hs.corners, hs.rot].forEach(([x, y]) => { vctx.beginPath(); vctx.arc(x, y, hr, 0, Math.PI * 2); vctx.fill(); vctx.stroke(); });
    }
    vctx.restore();
  }
  if (state.guides) {
    vctx.save();
    vctx.strokeStyle = '#ff4fd8';
    vctx.lineWidth = lw;
    if (state.guides.x != null) { vctx.beginPath(); vctx.moveTo(state.guides.x, 0); vctx.lineTo(state.guides.x, state.h); vctx.stroke(); }
    if (state.guides.y != null) { vctx.beginPath(); vctx.moveTo(0, state.guides.y); vctx.lineTo(state.w, state.guides.y); vctx.stroke(); }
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
  if (pts.size === 2) {
    if (state.mode === 'move' && state.cur && drag && drag.type === 'move') {
      // 移動モードで、選択中の文字の上から2本指にしたとき：文字の拡大縮小
      const l = state.cur;
      if (drag.saved) { l.x = drag.lx; l.y = drag.ly; } else pushHistory();
      const b = layoutGlyphs(l).bounds;
      drag = { type: 'pinch', d0: pinchInfo().d, src: JSON.parse(JSON.stringify({ ...l, res: null, patch: null })),
        cx: l.x + (b.x0 + b.x1) / 2, cy: l.y + (b.y0 + b.y1) / 2 };
      return;
    }
    // それ以外：画面の拡大縮小（範囲選択の途中なら、選択を元に戻す）
    if (drag && drag.type === 'select') state.sel = drag.prevSel || null;
    const [a, b] = [...pts.values()];
    const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    drag = { type: 'zoom', d0: pinchInfo().d, z0: state.zoom, anchor: toImage({ clientX: mid.x, clientY: mid.y }) };
    requestRender();
    return;
  }
  if (pts.size > 2) return;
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
    const prevSel = state.sel;
    state.sel = { x0: q.x, y0: q.y, x1: q.x, y1: q.y };
    $('#selbar').hidden = true;
    drag = { type: 'select', prevSel };
  } else if (state.mode === 'move') {
    const tol = 24 / scale();
    if (state.cur) {
      const hs = handles(state.cur);
      const l = state.cur;
      if (Math.hypot(p.x - hs.rot[0], p.y - hs.rot[1]) <= tol) {
        pushHistory();
        drag = { type: 'rotate', c: hs.center, a0: Math.atan2(p.y - hs.center[1], p.x - hs.center[0]), r0: l.rotation || 0 };
        return;
      }
      if (hs.corners.some(([x, y]) => Math.hypot(p.x - x, p.y - y) <= tol)) {
        pushHistory();
        drag = { type: 'scale', c: hs.center, d0: Math.hypot(p.x - hs.center[0], p.y - hs.center[1]) || 1,
          src: JSON.parse(JSON.stringify({ ...l, res: null, patch: null })) };
        return;
      }
    }
    const hit = [...state.layers].reverse().find((l) => !l.hidden && hitLayer(l, p.x, p.y));
    if (hit) {
      selectLayer(hit);
      drag = { type: 'move', sx: p.x, sy: p.y, lx: hit.x, ly: hit.y, saved: false };
    }
  }
  requestRender();
});
wrapEl.addEventListener('pointermove', (e) => {
  if (pts.has(e.pointerId)) pts.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (!drag) return;
  if (drag.type === 'zoom') {
    if (pts.size < 2) return;
    const [a, b] = [...pts.values()];
    zoomAt(drag.z0 * pinchInfo().d / drag.d0, drag.anchor, { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    return;
  }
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
    if (!drag.saved) { pushHistory(); drag.saved = true; }
    const l = state.cur;
    l.x = r2(drag.lx + p.x - drag.sx);
    l.y = r2(drag.ly + p.y - drag.sy);
    // 画像の中央に近づいたら吸着させる
    const b = layoutGlyphs(l).bounds;
    const cx = l.x + (b.x0 + b.x1) / 2, cy = l.y + (b.y0 + b.y1) / 2;
    const snap = 10 / scale();
    state.guides = {};
    if (Math.abs(cx - state.w / 2) < snap) { l.x = r2(l.x + state.w / 2 - cx); state.guides.x = state.w / 2; }
    if (Math.abs(cy - state.h / 2) < snap) { l.y = r2(l.y + state.h / 2 - cy); state.guides.y = state.h / 2; }
    syncEditor(['x', 'y']);
    markDirty();
  } else if (drag.type === 'scale' && state.cur) {
    const k = Math.max(0.05, Math.hypot(p.x - drag.c[0], p.y - drag.c[1]) / drag.d0);
    const n = scaleLayer(drag.src, k);
    const nb = layoutGlyphs(n).bounds;
    const l = state.cur;
    Object.assign(l, { size: n.size, spacing: n.spacing, strokes: n.strokes, shadow: n.shadow });
    l.x = r2(drag.c[0] - (nb.x0 + nb.x1) / 2);
    l.y = r2(drag.c[1] - (nb.y0 + nb.y1) / 2);
    syncEditor();
    markDirty();
  } else if (drag.type === 'rotate' && state.cur) {
    let deg = drag.r0 + ((Math.atan2(p.y - drag.c[1], p.x - drag.c[0]) - drag.a0) * 180) / Math.PI;
    deg = ((deg + 540) % 360) - 180;
    // 0度・90度などの近くでは吸着させる
    const near = Math.round(deg / 90) * 90;
    if (Math.abs(deg - near) < 3) deg = near;
    state.cur.rotation = Math.round(deg * 2) / 2;
    syncEditor(['rotation']);
    markDirty();
  }
});
const endDrag = (e) => {
  pts.delete(e.pointerId);
  if (state.guides) { state.guides = null; requestRender(); }
  if (drag && (drag.type === 'select' || drag.type === 'moveSel') && state.sel) {
    const r = normRect(state.sel);
    if (r.w >= 8 && r.h >= 8) $('#selbar').hidden = false;
    else state.sel = null;
    drag = null;
    requestRender();
  }
  if (drag && (drag.type === 'pinch' || drag.type === 'zoom') && pts.size > 0) { drag = { type: 'idle' }; return; }
  if (drag && drag.type === 'idle' && pts.size > 0) return;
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
    let text = '', ocrFailed = false;
    const masks = [res.G, ...localContrastMasks(crop, dir)];
    // 認識結果の比べ方：確信度に、読めた文字数（記号のノイズを除く）を掛ける
    const scoreOf = (r0, k) => {
      const n = [...r0.text].filter((ch) => !/[\s\-‐‑–—―:;・·…‥_~|｜'"`,.。、]/.test(ch)).length;
      return r0.conf * n - (k === 0 ? 0 : 0.03);
    };
    const W = res.w, H = res.h;
    const bboxOf = (G) => {
      let x0 = W, y0 = H, x1 = -1, y1 = -1;
      for (let i = 0; i < G.length; i++) if (G[i]) { const x = i % W, y = (i / W) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
      return x1 < 0 ? null : { x0, y0, x1: x1 + 1, y1: y1 + 1 };
    };

    // 1. 検出モデルで文字の列・行の位置を求め、列・行ごとに読む（背景のノイズを除くため）
    let parts = null, allParts = null;
    let boxes = [];
    try { boxes = await detect(crop, (m) => setStatus(m)); } catch (e) { console.error(e); }
    if (boxes.length) {
      if (dir === 'v') boxes.sort((p, q) => q.x1 - p.x1 || p.y0 - q.y0); else boxes.sort((p, q) => p.y0 - q.y0 || p.x0 - q.x0);
      parts = [];
      for (const b of boxes) {
        let best = null;
        const cands = [];
        for (let k = 0; k < masks.length; k++) {
          const Gb = new Uint8Array(W * H);
          let any = false;
          for (let y = b.y0; y < b.y1; y++) for (let x = b.x0; x < b.x1; x++) { const i = y * W + x; if (masks[k][i]) { Gb[i] = 1; any = true; } }
          if (!any) continue;
          let rc;
          if (k === 0) {
            const er = new Uint8Array(W * H);
            const m = 6 + Math.round(res.shadow && res.shadow.enabled ? res.shadow.blur : 0);
            for (let y = Math.max(0, b.y0 - m); y < Math.min(H, b.y1 + m); y++) for (let x = Math.max(0, b.x0 - m); x < Math.min(W, b.x1 + m); x++) er[y * W + x] = res.erase[y * W + x];
            rc = { ...res, G: Gb, gbox: bboxOf(Gb), lines: findLines(Gb, W, H, dir), erase: er };
            rc.fill = maskFill(rc, Gb);
          } else rc = refineWithMask(res, Gb);
          if (!rc.lines.length || !rc.gbox) continue;
          const r0 = await recognize(rc, dir, (m) => setStatus(m));
          if (!r0.text) continue;
          cands.push({ k, sc: scoreOf(r0, k), rc, text: r0.text.replace(/\n/g, ''), sharp: edgeSharpness(rc, Gb) });
        }
        // 光彩の形も文字のように読めてしまうので、輪郭のくっきりした候補を優先する
        const ms = Math.max(1e-6, ...cands.map((c) => c.sharp));
        for (const c of cands) {
          // 色の解析による候補（縁取りや影の構造を持つ）は、読めていれば優先する
          const f = c.sc * Math.sqrt(c.sharp / ms) * (c.k === 0 ? (res.structured ? 1.15 : 1.05) : 1);
          if (!best || f > best.f) best = { ...c, f };
        }
        if (!best) continue;
        // 光の粒などから出た、1文字以下の小さな塊は除く
        const n = [...best.text].filter((ch) => !/[\s\-‐‑–—―:;・·…‥_~|｜'"`,.。、「」『』()（）]/.test(ch)).length;
        const g = best.rc.gbox;
        best.area = (g.x1 - g.x0) * (g.y1 - g.y0);
        best.n = n;
        parts.push(best);
      }
      allParts = parts.slice();
      const maxA = Math.max(0, ...parts.map((p) => p.area));
      // 漢字・かなを含むものは1文字でも残す（「一」など）。記号だけの小さな塊は光の粒などとみなして除く
      const cjk = /[\u3040-\u30FF\u3400-\u9FFF\uF900-\uFAFF]/;
      parts = parts.filter((p) => p.n >= 2 || cjk.test(p.text) || (p.n >= 1 && p.area >= maxA * 0.15));
      // 同じ列（横書きなら同じ行）に並ぶ部分は、1つの列・行としてつなげる
      const v = dir === 'v';
      const span = (p) => (v ? [p.rc.gbox.x0, p.rc.gbox.x1] : [p.rc.gbox.y0, p.rc.gbox.y1]);
      const along = (p) => (v ? p.rc.gbox.y0 : p.rc.gbox.x0);
      const lines = [];
      for (const p of parts) {
        const [a0, a1] = span(p);
        const hit = lines.find((L) => {
          const ov = Math.min(a1, L.c1) - Math.max(a0, L.c0);
          return ov > Math.min(a1 - a0, L.c1 - L.c0) * 0.5;
        });
        if (hit) { hit.items.push(p); hit.c0 = Math.min(hit.c0, a0); hit.c1 = Math.max(hit.c1, a1); }
        else lines.push({ c0: a0, c1: a1, items: [p] });
      }
      lines.forEach((L) => L.items.sort((p, q) => along(p) - along(q)));
      if (v) lines.sort((p, q) => q.c1 - p.c1); else lines.sort((p, q) => p.c0 - q.c0);
      if (!parts.length) parts = null;
      else parts.lines = lines;
    }

    // 2. 検出できなかった場合は、範囲全体を1つのレイヤーとして扱う
    let units = null;
    if (!parts) {
      try {
        let best = null, bi = 0;
        for (let k = 0; k < masks.length; k++) {
          const G = masks[k];
          let any = false; for (let i = 0; i < G.length; i++) if (G[i]) { any = true; break; }
          if (!any) continue;
          const rc = k === 0 ? res : { ...res, G, lines: findLines(G, res.w, res.h, dir) };
          const r0 = await recognize(rc, dir, (m) => setStatus(m));
          const score = scoreOf(r0, k);
          if (r0.text && (!best || score > best.score)) { best = { ...r0, score }; bi = k; }
        }
        if (best) {
          text = best.text;
          if (bi > 0) res = refineWithMask(res, masks[bi]);
        }
      } catch (e) { console.error(e); }
      const tl = textLines(text).filter((t) => t.trim());
      if (tl.length) res.lines = findLines(res.G, res.w, res.h, dir, tl.length);
      else { ocrFailed = true; text = res.lines.map(() => 'テキスト').join('\n') || 'テキスト'; }
      units = [{ res, text }];
    }

    // 消す範囲：すべての列・行の範囲を合わせる
    const eraseAll = new Uint8Array(W * H);
    // 文言に入らなかった小さな塊（「一」など）も消しておく。文言を直したときに元の文字と重ならないように
    const srcs = parts ? (allParts || parts).map((p) => p.rc) : [res];
    for (const u of srcs) for (let i = 0; i < eraseAll.length; i++) if (u.erase[i]) eraseAll[i] = 1;

    if (!bundledLoaded()) {
      await loadBundled(null, (n, t) => setStatus(`フォントを読み込み中… ${n}/${t}`));
    }
    setStatus('フォントを判定中…');
    await frame();
    const patch = erasePatch(r, eraseAll, 3);

    // 2. 装飾・フォント・サイズは、一番大きい列・行から1組だけ読み取って全体に使う
    let main, mainText, allText, layerRes;
    if (parts) {
      const big = parts.reduce((p, q) => (q.area > p.area ? q : p));
      main = big.rc; mainText = big.text;
      allText = parts.lines.map((L) => L.items.map((p) => p.text).join('')).join('\n');
    } else {
      main = units[0].res; mainText = units[0].text; allText = units[0].text;
    }
    const rank = fonts.length ? rankFonts(main, mainText, fonts) : [];
    const def = rank.length ? rank[0].def : { id: 'generic', label: '標準', family: 'sans-serif', weight: 400, cat: '' };
    const fitMain = fitLayer(main, mainText, def, { x: r.x, y: r.y });
    let geom = fitMain;
    if (parts && parts.length > 1) {
      // 行間：列・行の中心の間隔の中央値（1列だけなら主な部分の値のまま）
      const cs = parts.lines.map((L) => (L.c0 + L.c1) / 2);
      const d = [];
      for (let i = 1; i < cs.length; i++) d.push(Math.abs(cs[i] - cs[i - 1]));
      d.sort((p, q) => p - q);
      const lh = d.length ? Math.max(0.8, Math.round((d[d.length >> 1] / fitMain.size) * 100) / 100) : fitMain.lineHeight;
      geom = { ...fitMain, text: allText, lineHeight: lh };
      // 大きさの違う文字が混ざっていても全体が元の範囲に収まるよう、各列・行の長さと比べてサイズを縮める
      let k = 1;
      for (const L of parts.lines) {
        const t = L.items.map((p) => p.text).join('');
        const obs = dir === 'v'
          ? Math.max(...L.items.map((p) => p.rc.gbox.y1)) - Math.min(...L.items.map((p) => p.rc.gbox.y0))
          : Math.max(...L.items.map((p) => p.rc.gbox.x1)) - Math.min(...L.items.map((p) => p.rc.gbox.x0));
        const mm = measureInk({ ...geom, text: t, x: 0, y: 0, fill: { type: 'solid', color: '#000' } });
        if (!mm) continue;
        const len = dir === 'v' ? mm.y1 - mm.y0 : mm.x1 - mm.x0;
        if (len > 0) k = Math.min(k, obs / len);
      }
      if (k < 0.98) {
        geom.size = Math.round(geom.size * k * 10) / 10;
        geom.spacing = Math.round(geom.spacing * k * 10) / 10;
        geom.lineHeight = Math.round((geom.lineHeight / k) * 100) / 100;
      }
      // 位置：全体の文字の外接矩形の中心を、元の文字全体の中心に合わせる
      const U = parts.reduce((u, p) => ({ x0: Math.min(u.x0, p.rc.gbox.x0), y0: Math.min(u.y0, p.rc.gbox.y0), x1: Math.max(u.x1, p.rc.gbox.x1), y1: Math.max(u.y1, p.rc.gbox.y1) }), { x0: W, y0: H, x1: 0, y1: 0 });
      const m = measureInk({ ...geom, x: 0, y: 0, fill: { type: 'solid', color: '#000' } });
      if (m) {
        geom.x = Math.round((r.x + (U.x0 + U.x1) / 2 - (m.x0 + m.x1) / 2) * 10) / 10;
        geom.y = Math.round((r.y + (U.y0 + U.y1) / 2 - (m.y0 + m.y1) / 2) * 10) / 10;
      }
    }
    // 再判定・再計算用：すべての列・行の文字の形を合わせたもの
    if (parts && parts.length > 1) {
      const GU = new Uint8Array(W * H);
      for (const p of parts) for (let i = 0; i < GU.length; i++) if (p.rc.G[i]) GU[i] = 1;
      layerRes = { ...main, G: GU, gbox: bboxOf(GU), lines: findLines(GU, W, H, dir, parts.lines.length) };
    } else layerRes = main;
    const layer = {
      id: nextId++,
      ...geom,
      text: allText,
      fontId: def.id,
      fill: JSON.parse(JSON.stringify(main.fill)),
      strokes: JSON.parse(JSON.stringify(main.strokes)),
      shadow: { strength: 1, ...(main.shadow || { enabled: false, color: '#000000', dx: 3, dy: 3, blur: 0 }) },
      erase: $('#optErase').checked,
      rect: r,
      res: layerRes,
      patch,
      rank: rank.slice(0, 6).map((x) => ({ id: x.def.id, label: x.def.label, cat: x.def.cat, score: x.score })),
    };
    if (main.fill.model) layer.fill.model = main.fill.model;
    adjustGradient(layer);
    pushHistory();
    state.layers.push(layer);
    const made = [{ layer, def }];
    state.sel = null;
    $('#selbar').hidden = true;
    rebuildBase();
    selectLayer(made[0].layer);
    renderLayerList();
    // 結果の表示
    const nStroke = layer.strokes.filter((s) => s.enabled).length;
    const info = [
      layer.fill.type === 'linear' ? 'グラデ' : '単色',
      nStroke ? `縁${nStroke}層` : '縁なし',
      layer.shadow.enabled ? (layer.shadow.blur ? '影（ぼかし）' : '影') : '影なし',
      def.label,
    ];
    setStatus(info.join('／') + (ocrFailed ? '\n文言を認識できなかった' : ''));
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
  const has = !!state.cur;
  $('#btnSend').disabled = !has;
  $('#btnSendAll').disabled = !state.layers.length;
  ['#btnDup', '#btnFront', '#btnBack', '#btnHide'].forEach((id) => ($(id).disabled = !has));
  $('#btnHide').textContent = has && state.cur.hidden ? '表示する' : '非表示';
  updateStyleButtons();
  const box = $('#layers');
  box.innerHTML = '';
  // 編集画面では、前面のレイヤーを先頭に並べる
  const list = tab === 'edit' ? [...state.layers].reverse() : state.layers;
  list.forEach((l) => {
    const b = document.createElement('button');
    b.textContent = (l.hidden ? '（非表示）' : '') + ((l.text || '').replace(/\n/g, ' ') || '（空）');
    if (l.hidden) b.style.opacity = '0.5';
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
    pushHistoryForEdit();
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
  pushHistoryForEdit();
  state.cur.text = e.target.value;
  renderLayerList();
  markDirty();
});
$('#f-font').addEventListener('change', (e) => {
  const l = state.cur;
  const f = fonts.find((x) => x.id === e.target.value);
  if (!l || !f) return;
  pushHistory();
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
  pushHistory();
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
  pushHistory();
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
  pushHistory();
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
window.__aurora = { state, analyze, setMode, handles, get fonts() { return fonts; } };
