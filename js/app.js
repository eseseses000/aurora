import { analyzeRegion, makeOcrCanvas, inpaint, findLines, gradientEndpoints } from './analyze.js';
import { detectFonts, rankFonts, fitLayer } from './fonts.js';
import { recognize } from './ocr.js';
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

function setStatus(msg, err = false) {
  const el = $('#status');
  el.textContent = msg || '';
  el.classList.toggle('err', !!err);
}
const frame = () => new Promise((r) => requestAnimationFrame(() => setTimeout(r, 0)));

// ---------- 画像の読み込み ----------
$('#file').addEventListener('change', async (e) => {
  const f = e.target.files[0];
  if (!f) return;
  try {
    const url = URL.createObjectURL(f);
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
    URL.revokeObjectURL(url);
    state.orig = c;
    state.base = document.createElement('canvas'); state.base.width = w; state.base.height = h;
    state.comp = document.createElement('canvas'); state.comp.width = w; state.comp.height = h;
    state.w = w; state.h = h;
    state.layers = []; state.cur = null; state.sel = null; state.zoom = 1;
    view.width = w; view.height = h;
    $('#placeholder').hidden = true;
    $('#btnSave').disabled = false;
    rebuildBase();
    applyZoom();
    setMode('select');
    renderLayerList();
    showEditor();
    setStatus(s < 1 ? `画像を ${w}×${h} に縮小して読み込んだ。` : '');
  } catch (err) {
    console.error(err);
    setStatus('画像を読み込めなかった。', true);
  }
  e.target.value = '';
});

function rebuildBase() {
  const b = state.base.getContext('2d');
  b.drawImage(state.orig, 0, 0);
  for (const l of state.layers) if (l.erase && l.patch) b.putImageData(l.patch.data, l.patch.x, l.patch.y);
  state.dirty = true;
  requestRender();
}

// ---------- 表示 ----------
function fitScale() {
  const sw = stage.clientWidth - 2, maxH = window.innerHeight * 0.58;
  return Math.min(sw / state.w, maxH / state.h);
}
function scale() { return fitScale() * state.zoom; }
function applyZoom() {
  if (!state.orig) return;
  stage.style.height = `${Math.round(state.h * fitScale()) + 2}px`;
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

function toImage(e) {
  const r = view.getBoundingClientRect();
  return { x: (e.clientX - r.left) * (state.w / r.width), y: (e.clientY - r.top) * (state.h / r.height) };
}
function normRect(s) {
  const x0 = Math.max(0, Math.min(s.x0, s.x1)), y0 = Math.max(0, Math.min(s.y0, s.y1));
  const x1 = Math.min(state.w, Math.max(s.x0, s.x1)), y1 = Math.min(state.h, Math.max(s.y0, s.y1));
  return { x: Math.round(x0), y: Math.round(y0), w: Math.round(x1 - x0), h: Math.round(y1 - y0) };
}

let drag = null;
view.addEventListener('pointerdown', (e) => {
  if (!state.orig || state.mode === 'pan') return;
  e.preventDefault();
  view.setPointerCapture(e.pointerId);
  const p = toImage(e);
  if (state.mode === 'select') {
    state.sel = { x0: p.x, y0: p.y, x1: p.x, y1: p.y };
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
view.addEventListener('pointermove', (e) => {
  if (!drag) return;
  const p = toImage(e);
  if (drag.type === 'select') { state.sel.x1 = p.x; state.sel.y1 = p.y; requestRender(); }
  else if (drag.type === 'move' && state.cur) {
    state.cur.x = Math.round((drag.lx + p.x - drag.sx) * 2) / 2;
    state.cur.y = Math.round((drag.ly + p.y - drag.sy) * 2) / 2;
    syncEditor(['x', 'y']);
    markDirty();
  }
});
const endDrag = () => {
  if (drag && drag.type === 'select') {
    const r = normRect(state.sel);
    if (r.w >= 8 && r.h >= 8) $('#selbar').hidden = false;
    else state.sel = null;
    requestRender();
  }
  drag = null;
};
view.addEventListener('pointerup', endDrag);
view.addEventListener('pointercancel', endDrag);

$('#btnCancelSel').onclick = () => { state.sel = null; $('#selbar').hidden = true; requestRender(); };

// ---------- 解析 ----------
$('#btnAnalyze').onclick = analyze;
async function analyze() {
  if (!state.sel) return;
  const r = normRect(state.sel);
  const dir = state.dir;
  $('#btnAnalyze').disabled = true;
  try {
    setStatus('色と形を解析中…');
    await frame();
    const crop = state.orig.getContext('2d').getImageData(r.x, r.y, r.w, r.h);
    let res;
    try { res = analyzeRegion(crop, { dir }); }
    catch (e) { setStatus(e.message, true); return; }

    setStatus('文字を認識中…（初回は数秒～数十秒かかる）');
    await frame();
    let text = '';
    try {
      // 2通りの大きさで認識して、確信度の高いほうを採用する
      const prog = (m) => {
        if (m.status && typeof m.progress === 'number') setStatus(`文字を認識中… ${statusLabel(m.status)} ${Math.round(m.progress * 100)}%`);
      };
      const a = await recognize(makeOcrCanvas(res, 56), dir, prog);
      const b = await recognize(makeOcrCanvas(res, 84), dir, prog);
      text = (b.conf > a.conf ? b : a).text;
    } catch (e) { console.error(e); }
    let ocrFailed = false;
    const tl = textLines(text).filter((s) => s.trim());
    if (tl.length) res.lines = findLines(res.G, res.w, res.h, dir, tl.length);
    else { ocrFailed = true; text = res.lines.map(() => 'テキスト').join('\n') || 'テキスト'; }

    setStatus('フォントを判定中…');
    await frame();
    const rank = fonts.length ? rankFonts(res, text, fonts) : [];
    const def = rank.length ? rank[0].def : { id: 'generic', label: '標準', family: 'sans-serif', weight: 400, cat: '' };
    const fit = fitLayer(res, text, def, { x: r.x, y: r.y });
    const layer = {
      id: nextId++,
      ...fit,
      fontId: def.id,
      fill: res.fill,
      strokes: res.strokes,
      shadow: res.shadow || { enabled: false, color: '#000000', dx: 3, dy: 3, blur: 0 },
      erase: $('#optErase').checked,
      rect: r,
      res,
      rank: rank.slice(0, 6).map((x) => ({ id: x.def.id, label: x.def.label, cat: x.def.cat, score: x.score })),
    };
    adjustGradient(layer);
    const grow = 2 + Math.ceil(layer.shadow.enabled ? layer.shadow.blur : 0);
    layer.patch = { x: r.x, y: r.y, data: inpaint(crop, res.erase, grow) };
    state.layers.push(layer);
    state.sel = null;
    $('#selbar').hidden = true;
    rebuildBase();
    selectLayer(layer);
    renderLayerList();
    const nStroke = layer.strokes.filter((s) => s.enabled).length;
    const parts = [
      `塗り：${layer.fill.type === 'linear' ? 'グラデーション' : '単色'}`,
      `縁取り：${nStroke ? nStroke + '層' : 'なし'}`,
      `影：${layer.shadow.enabled ? 'あり' : 'なし'}`,
      `フォント：${def.label}${def.cat ? '（' + def.cat + '）' : ''}`,
    ];
    setStatus('解析した。' + parts.join('／') + (ocrFailed ? '\n文言を認識できなかったので仮の文字を入れた。下の欄で書き換えて「サイズ・位置を再計算」を押して。' : ''));
  } catch (e) {
    console.error(e);
    setStatus('解析中にエラーが起きた：' + e.message, true);
  } finally {
    $('#btnAnalyze').disabled = false;
  }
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
  list.forEach((f) => {
    const o = document.createElement('option');
    o.value = f.id; o.textContent = f.label;
    sel.appendChild(o);
  });
  sel.value = l.fontId;
  renderRank();
  syncEditor();
}
function renderRank() {
  const l = state.cur;
  const el = $('#rank');
  if (!l || !l.rank || !l.rank.length) { el.innerHTML = ''; return; }
  const top = l.rank[0];
  el.innerHTML = `判定：<b>${top.cat}</b>　近い順：` + l.rank.slice(0, 5)
    .map((r, i) => `${i + 1}. ${r.label}（${Math.round(Math.max(0, r.score) * 100)}）`).join('　');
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
});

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
  setStatus(`フォントを判定し直した：${def.label}（${def.cat}）`);
};
$('#btnRefit').onclick = () => {
  const l = state.cur;
  if (!l || !l.res) return;
  const def = fonts.find((f) => f.id === l.fontId) || { family: l.family, weight: l.weight };
  Object.assign(l, pickFit(fitLayer(resFor(l), l.text, def, { x: l.rect.x, y: l.rect.y })));
  syncEditor();
  markDirty();
  setStatus('サイズ・字間・行間・位置を計算し直した。');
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
  $('#fontInfo').textContent = '使えるフォント：' + (fonts.map((f) => f.label).join('、') || 'なし');
}
initFonts();

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  navigator.serviceWorker.register('sw.js').then(() => navigator.serviceWorker.ready).then(() => {
    $('#swInfo').textContent = 'オフライン用のデータは保存済み。';
  }).catch((e) => {
    $('#swInfo').textContent = 'オフライン用データの保存に失敗した：' + e.message;
  });
}

// テスト用に公開
window.__aurora = { state, analyze, setMode, get fonts() { return fonts; } };
