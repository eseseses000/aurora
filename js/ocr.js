// 文字認識（PaddleOCR PP-OCRv5 の認識モデルを ONNX Runtime Web で実行）
import { segmentCells } from './analyze.js';
// 行の位置は analyze.js で求めた文字の形（res.G）と行（res.lines）を使う
let session = null;
let labels = null;
let allowed = null;
let loading = null;

function abs(p) { return new URL(p, location.href).href; }

async function init(onProgress) {
  if (session) return;
  if (!loading) {
    loading = (async () => {
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.wasmPaths = abs('vendor/ort/');
      if (onProgress) onProgress('認識モデルを読み込み中…');
      const [buf, dict] = await Promise.all([
        fetch(abs('models/ppocrv5_rec.onnx')).then((r) => { if (!r.ok) throw new Error('モデルを読み込めない'); return r.arrayBuffer(); }),
        fetch(abs('models/ppocrv5_dict.txt')).then((r) => r.text()),
      ]);
      const chars = dict.split('\n').map((l) => l.replace(/\r$/, ''));
      while (chars.length && chars[chars.length - 1] === '') chars.pop();
      // 出力の0番は空白記号（blank）。辞書の先頭行は使われない
      labels = ['', ...chars.slice(1), ' '];
      // 日本語の文章で使う文字だけを候補にする（絵文字や他言語の文字を除く）
      const ok = /^[\u0020-\u007E\u3000-\u30FF\u3400-\u9FFF\uF900-\uFAFF\uFF01-\uFF9F\u2010-\u2027\u2030-\u203B\u2190-\u21FF\u2460-\u24FF\u25A0-\u27BF\u00A0-\u00FF]$/u;
      allowed = labels.map((l, i) => i === 0 || ok.test(l));
      session = await ort.InferenceSession.create(buf, { executionProviders: ['wasm'], graphOptimizationLevel: 'all' });
    })();
  }
  try { await loading; } catch (e) { loading = null; throw e; }
}

// 1行分の画像（canvas）を認識
async function recLine(src) {
  const H = 48;
  const W = Math.max(16, Math.min(3200, Math.round(src.width * H / src.height)));
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, W, H);
  const d = ctx.getImageData(0, 0, W, H).data;
  const x = new Float32Array(3 * H * W);
  const plane = H * W;
  for (let i = 0; i < plane; i++) {
    x[i] = (d[i * 4] / 255 - 0.5) / 0.5;
    x[plane + i] = (d[i * 4 + 1] / 255 - 0.5) / 0.5;
    x[2 * plane + i] = (d[i * 4 + 2] / 255 - 0.5) / 0.5;
  }
  const input = new ort.Tensor('float32', x, [1, 3, H, W]);
  const out = await session.run({ [session.inputNames[0]]: input });
  const t = out[session.outputNames[0]];
  const [, T, C] = t.dims;
  const p = t.data;
  let text = '', prev = -1, cs = 0, n = 0;
  for (let k = 0; k < T; k++) {
    let bi = 0, bv = -Infinity;
    const o = k * C;
    for (let j = 0; j < C; j++) if (p[o + j] > bv && (!allowed || allowed[j])) { bv = p[o + j]; bi = j; }
    if (bi !== prev && bi !== 0) { text += labels[bi] || ''; cs += bv; n++; }
    prev = bi;
  }
  return { text, conf: n ? cs / n : 0 };
}

// 文字の形のマスクから、白地に黒の画像を切り出す
function maskCanvas(res, x0, y0, x1, y1, pad) {
  const { w, G } = res;
  const cw = x1 - x0, ch = y1 - y0;
  const c = document.createElement('canvas');
  c.width = cw + pad * 2; c.height = ch + pad * 2;
  const ctx = c.getContext('2d');
  const id = ctx.createImageData(c.width, c.height);
  id.data.fill(255);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    if (G[(y0 + y) * w + x0 + x]) {
      const i = ((y + pad) * c.width + x + pad) * 4;
      id.data[i] = id.data[i + 1] = id.data[i + 2] = 0;
    }
  }
  ctx.putImageData(id, 0, 0);
  return c;
}

// 元画像の画素をそのまま切り出す
function photoCanvas(res, x0, y0, x1, y1, pad) {
  const { w, h, img } = res;
  const ax = Math.max(0, x0 - pad), ay = Math.max(0, y0 - pad);
  const bx = Math.min(w, x1 + pad), by = Math.min(h, y1 + pad);
  const c = document.createElement('canvas');
  c.width = bx - ax; c.height = by - ay;
  const ctx = c.getContext('2d');
  const id = ctx.createImageData(c.width, c.height);
  for (let y = 0; y < c.height; y++) {
    const s0 = ((ay + y) * w + ax) * 4;
    id.data.set(img.data.subarray(s0, s0 + c.width * 4), y * c.width * 4);
  }
  ctx.putImageData(id, 0, 0);
  return c;
}

// 行（列）の幅方向で文字が集中している範囲を求める（周りの小さな点を除くため）
function mainBand(res, line, vertical) {
  const { w, G } = res;
  const n = line.c1 - line.c0;
  const proj = new Int32Array(n);
  for (let a = line.a0; a < line.a1; a++) for (let c = line.c0; c < line.c1; c++) {
    const i = vertical ? a * w + c : c * w + a;
    if (G[i]) proj[c - line.c0]++;
  }
  let mx = 0; for (let k = 0; k < n; k++) mx = Math.max(mx, proj[k]);
  const th = mx * 0.08;
  // しきい値以上の区間のうち最も画素が多いもの（3画素以下のすき間はつなぐ）
  let best = null, cur = null, gap = 0;
  for (let k = 0; k <= n; k++) {
    const on = k < n && proj[k] > th;
    if (on) { if (!cur) cur = { s: k, e: k, sum: 0 }; cur.e = k; cur.sum += proj[k]; gap = 0; }
    else if (cur) { gap++; if (gap > 3 || k === n) { if (!best || cur.sum > best.sum) best = cur; cur = null; gap = 0; } }
  }
  if (!best) return { c0: line.c0, c1: line.c1 };
  const m = Math.round((best.e - best.s) * 0.04) + 1;
  return { c0: Math.max(line.c0, line.c0 + best.s - m), c1: Math.min(line.c1, line.c0 + best.e + 1 + m) };
}

// 縦書きの1列を、元画像のまま左に90度回して横長にする
function rotatedColumn(res, line) {
  const pad = Math.round((line.c1 - line.c0) * 0.15);
  const src = photoCanvas(res, line.c0, line.a0, line.c1, line.a1, pad);
  const c = document.createElement('canvas');
  c.width = src.height; c.height = src.width;
  const ctx = c.getContext('2d');
  ctx.translate(0, c.height);
  ctx.rotate(-Math.PI / 2);
  ctx.drawImage(src, 0, 0);
  return c;
}

// 縦書きの1列を、1文字ずつ横に並べた画像にする
// 文字の大きさが列の途中で変わっても対応できるよう、文字ごとの幅を見て区切り、近くの文字の大きさで拡大縮小する
function stackColumn(res, line0, photo, mf = 1.15) {
  const { w, G } = res;
  const line = { ...line0, ...mainBand(res, line0, true) };
  const runs = [];
  let s = -1, rx0 = Infinity, rx1 = -1;
  // 列の幅の5%未満しか文字の画素がない行は、背景の細い線などとみなして文字の区切りに使う
  const minInk = Math.max(2, (line.c1 - line.c0) * 0.05);
  for (let y = line.a0; y <= line.a1; y++) {
    let on = false;
    if (y < line.a1) {
      let cnt = 0, lx0 = Infinity, lx1 = -1;
      for (let x = line.c0; x < line.c1; x++) if (G[y * w + x]) { cnt++; if (x < lx0) lx0 = x; if (x > lx1) lx1 = x; }
      if (cnt >= minInk) { on = true; if (lx0 < rx0) rx0 = lx0; if (lx1 > rx1) rx1 = lx1; }
    }
    if (on && s < 0) s = y;
    if (!on && s >= 0) { runs.push({ y0: s, y1: y, x0: rx0, x1: rx1 + 1 }); s = -1; rx0 = Infinity; rx1 = -1; }
  }
  let cells = [];
  if (mf === 'dp') {
    cells = segmentCells({ ...res, dir: 'v' }, line).map((c) => ({ y0: c.a0, y1: c.a1, x0: c.c0, x1: c.c1 }));
  } else {
    // 正方形に近い大きさになるまで、上下に分かれた部品をまとめる
    for (const r of runs) {
      const last = cells[cells.length - 1];
      if (last) {
        const nx0 = Math.min(last.x0, r.x0), nx1 = Math.max(last.x1, r.x1);
        if (r.y1 - last.y0 <= (nx1 - nx0) * mf) { last.y1 = r.y1; last.x0 = nx0; last.x1 = nx1; continue; }
      }
      cells.push({ ...r });
    }
  }
  if (!cells.length) return document.createElement('canvas');
  // 近くの文字の幅（前後2文字の最大）を基準の大きさにする
  const S = 64, pad = 10;
  const base = cells.map((c, i) => {
    let m = 0;
    for (let j = Math.max(0, i - 2); j <= Math.min(cells.length - 1, i + 2); j++) m = Math.max(m, cells[j].x1 - cells[j].x0, cells[j].y1 - cells[j].y0);
    return m || 1;
  });
  const H = S + pad * 2;
  const widths = cells.map((c, i) => Math.max(4, Math.round((c.x1 - c.x0) * S / base[i])));
  const out = document.createElement('canvas');
  out.width = widths.reduce((a, b) => a + b + pad, pad);
  out.height = H;
  const ctx = out.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, out.width, out.height);
  let cx = pad;
  cells.forEach((c, i) => {
    const k = S / base[i];
    const g = photo ? photoCanvas(res, c.x0, c.y0, c.x1, c.y1, 0) : maskCanvas(res, c.x0, c.y0, c.x1, c.y1, 0);
    const dw = widths[i], dh = Math.max(2, Math.round((c.y1 - c.y0) * k));
    ctx.drawImage(g, cx, Math.round(pad + (S - dh) / 2), dw, dh);
    cx += dw + pad;
  });
  return out;
}

export async function recognize(res, dir, onProgress) {
  await init(onProgress);
  if (onProgress) onProgress('文字を認識中…');
  const out = [];
  let conf = 0;
  for (const l0 of res.lines) {
    const l = dir === 'v' ? l0 : { ...l0, ...mainBand(res, l0, false) };
    const thick = l.c1 - l.c0;
    const pad = Math.round(thick * 0.15);
    // 文字の形だけを白黒にした画像と、元画像の両方で認識し、確信度の高いほうを使う
    const imgs = dir === 'v'
      ? [stackColumn(res, l, false, 'dp'), stackColumn(res, l, true, 'dp'), stackColumn(res, l, false), stackColumn(res, l, true), rotatedColumn(res, l)]
      : [maskCanvas(res, l.a0, l.c0, l.a1, l.c1, pad), photoCanvas(res, l.a0, l.c0 - pad, l.a1, l.c1 + pad, pad)];
    let r = { text: '', conf: 0 };
    for (const img of imgs) {
      if (img.width < 4 || img.height < 4) continue;
      const q = await recLine(img);
      if (q.text.trim() && q.conf > r.conf) r = q;
    }
    // 先頭と末尾の、ノイズから出やすい記号を除く
    const t = r.text.trim().replace(/^[.\-·・:;,'`_~]+|[.\-·・:;,'`_~]+$/g, '').replace(/[.]{2,}/g, '');
    if (t) { out.push(t); conf += r.conf; }
  }
  return { text: out.join('\n'), conf: out.length ? conf / out.length : 0 };
}

// オフライン用に先読みしておく
export async function warmUp() { await init(); }

// 動作確認用：認識に渡す画像
export function debugImages(res, dir) {
  return res.lines.map((l) => (dir === 'v' ? [stackColumn(res, l, false, 'dp'), stackColumn(res, l, false)] : [maskCanvas(res, l.a0, l.c0, l.a1, l.c1, 10)]).map((c) => c.toDataURL()));
}

// ---------- 文字の位置の検出（PP-OCRv5 検出モデル） ----------
let detSession = null;
async function initDet(onProgress) {
  await init(onProgress);
  if (!detSession) {
    const buf = await fetch(abs('models/ppocrv5_det.ort')).then((r) => { if (!r.ok) throw new Error('検出モデルを読み込めない'); return r.arrayBuffer(); });
    detSession = await ort.InferenceSession.create(buf, { executionProviders: ['wasm'] });
  }
}

// 範囲選択した画像（ImageData）から、文字の列・行の矩形を返す
export async function detect(img, onProgress) {
  await initDet(onProgress);
  const { width: w, height: h } = img;
  const sc = Math.min(1.5, 960 / Math.max(w, h));
  const nw = Math.max(32, Math.round((w * sc) / 32) * 32), nh = Math.max(32, Math.round((h * sc) / 32) * 32);
  const src = document.createElement('canvas');
  src.width = w; src.height = h;
  src.getContext('2d').putImageData(img, 0, 0);
  const c = document.createElement('canvas');
  c.width = nw; c.height = nh;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(src, 0, 0, nw, nh);
  const d = ctx.getImageData(0, 0, nw, nh).data;
  const P = nw * nh;
  const x = new Float32Array(3 * P);
  const mean = [0.485, 0.456, 0.406], std = [0.229, 0.224, 0.225];
  for (let i = 0; i < P; i++) for (let ch = 0; ch < 3; ch++) x[ch * P + i] = (d[i * 4 + ch] / 255 - mean[ch]) / std[ch];
  const out = await detSession.run({ [detSession.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, nh, nw]) });
  const p = out[detSession.outputNames[0]].data;
  // しきい値0.3で二値化し、つながった塊ごとに矩形を求める
  const seen = new Uint8Array(P), q = new Int32Array(P);
  const boxes = [];
  for (let st = 0; st < P; st++) {
    if (seen[st] || p[st] <= 0.3) continue;
    let qh = 0, qt = 0, x0 = nw, y0 = nh, x1 = 0, y1 = 0, sum = 0;
    seen[st] = 1; q[qt++] = st;
    while (qh < qt) {
      const i = q[qh++], xx = i % nw, yy = (i / nw) | 0;
      sum += p[i];
      if (xx < x0) x0 = xx; if (xx > x1) x1 = xx; if (yy < y0) y0 = yy; if (yy > y1) y1 = yy;
      const nb = [xx > 0 ? i - 1 : -1, xx < nw - 1 ? i + 1 : -1, yy > 0 ? i - nw : -1, yy < nh - 1 ? i + nw : -1];
      for (const j of nb) if (j >= 0 && !seen[j] && p[j] > 0.3) { seen[j] = 1; q[qt++] = j; }
    }
    if (qt < 12 || sum / qt < 0.5) continue;
    // 検出結果は文字の中心付近に縮んでいるので、広げる（PaddleOCR の unclip と同じ考え方）
    const fx = w / nw, fy = h / nh;
    let bx0 = x0 * fx, by0 = y0 * fy, bx1 = (x1 + 1) * fx, by1 = (y1 + 1) * fy;
    const bw = bx1 - bx0, bh = by1 - by0;
    const dd = (bw * bh * 1.5) / (2 * (bw + bh));
    // 長い方向には、端の細い字画（「一」など）が切れないよう少し余分に広げる
    const sh = Math.min(bw, bh) + dd * 2;
    const ex = bw >= bh ? sh * 0.1 : 0, ey = bw >= bh ? 0 : sh * 0.1;
    boxes.push({
      x0: Math.max(0, Math.floor(bx0 - dd - ex)), y0: Math.max(0, Math.floor(by0 - dd - ey)),
      x1: Math.min(w, Math.ceil(bx1 + dd + ex)), y1: Math.min(h, Math.ceil(by1 + dd + ey)), area: qt,
    });
  }
  return boxes;
}
