// 文字認識（PaddleOCR PP-OCRv5 の認識モデルを ONNX Runtime Web で実行）
// 行の位置は analyze.js で求めた文字の形（res.G）と行（res.lines）を使う
let session = null;
let labels = null;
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
    for (let j = 0; j < C; j++) if (p[o + j] > bv) { bv = p[o + j]; bi = j; }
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

// 縦書きの1列を、1文字ずつ横に並べた画像にする
function stackColumn(res, line, photo) {
  const { w, G } = res;
  const W = line.c1 - line.c0;
  const runs = [];
  let s = -1;
  for (let y = line.a0; y <= line.a1; y++) {
    let on = false;
    if (y < line.a1) for (let x = line.c0; x < line.c1; x++) if (G[y * w + x]) { on = true; break; }
    if (on && s < 0) s = y;
    if (!on && s >= 0) { runs.push([s, y]); s = -1; }
  }
  // 正方形に近い大きさになるまで、上下に分かれた部品をまとめる
  const cells = [];
  for (const r of runs) {
    const last = cells[cells.length - 1];
    if (last && r[1] - last[0] <= W * 1.15) last[1] = r[1];
    else cells.push([r[0], r[1]]);
  }
  const pad = Math.round(W * 0.15);
  const H = W + pad * 2;
  const c = document.createElement('canvas');
  c.width = cells.length * (W + pad) + pad;
  c.height = H;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  cells.forEach(([y0, y1], k) => {
    if (photo) {
      const g = photoCanvas(res, line.c0, y0, line.c1, y1, pad);
      ctx.drawImage(g, k * (W + pad), Math.round((H - (y1 - y0)) / 2) - pad);
    } else {
      const g = maskCanvas(res, line.c0, y0, line.c1, y1, 0);
      ctx.drawImage(g, pad + k * (W + pad), Math.round((H - (y1 - y0)) / 2));
    }
  });
  return c;
}

export async function recognize(res, dir, onProgress) {
  await init(onProgress);
  if (onProgress) onProgress('文字を認識中…');
  const out = [];
  let conf = 0;
  for (const l of res.lines) {
    const thick = l.c1 - l.c0;
    const pad = Math.round(thick * 0.15);
    // 文字の形だけを白黒にした画像と、元画像の両方で認識し、確信度の高いほうを使う
    const imgs = dir === 'v'
      ? [stackColumn(res, l, false), stackColumn(res, l, true)]
      : [maskCanvas(res, l.a0, l.c0, l.a1, l.c1, pad), photoCanvas(res, l.a0, l.c0 - pad, l.a1, l.c1 + pad, pad)];
    let r = { text: '', conf: 0 };
    for (const img of imgs) {
      if (img.width < 4 || img.height < 4) continue;
      const q = await recLine(img);
      if (q.text.trim() && q.conf > r.conf) r = q;
    }
    if (r.text.trim()) { out.push(r.text.trim()); conf += r.conf; }
  }
  return { text: out.join('\n'), conf: out.length ? conf / out.length : 0 };
}

// オフライン用に先読みしておく
export async function warmUp() { await init(); }
