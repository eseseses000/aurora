// 画像内の文字領域を解析する
// 入力：範囲選択した部分の ImageData
// 出力：背景色・塗り（単色／グラデーション）・縁取り（最大2層）・影・文字の形（マスク）・行の位置

// ---------- 色変換 ----------
const LIN = new Float32Array(256);
for (let i = 0; i < 256; i++) {
  const c = i / 255;
  LIN[i] = c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}
function fLab(t) { return t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116; }
export function rgb2lab(r, g, b) {
  const R = LIN[r], G = LIN[g], B = LIN[b];
  const x = (R * 0.4124 + G * 0.3576 + B * 0.1805) / 0.95047;
  const y = R * 0.2126 + G * 0.7152 + B * 0.0722;
  const z = (R * 0.0193 + G * 0.1192 + B * 0.9505) / 1.08883;
  const fx = fLab(x), fy = fLab(y), fz = fLab(z);
  return [116 * fy - 16, 500 * (fx - fy), 200 * (fy - fz)];
}
export function lab2rgb(L, a, b) {
  const fy = (L + 16) / 116, fx = fy + a / 500, fz = fy - b / 200;
  const inv = (t) => (t * t * t > 0.008856 ? t * t * t : (t - 16 / 116) / 7.787);
  const x = inv(fx) * 0.95047, y = inv(fy), z = inv(fz) * 1.08883;
  const R = 3.2406 * x - 1.5372 * y - 0.4986 * z;
  const G = -0.9689 * x + 1.8758 * y + 0.0415 * z;
  const B = 0.0557 * x - 0.2040 * y + 1.0570 * z;
  const gam = (c) => {
    c = Math.max(0, Math.min(1, c));
    return Math.round(255 * (c <= 0.0031308 ? 12.92 * c : 1.055 * Math.pow(c, 1 / 2.4) - 0.055));
  };
  return [gam(R), gam(G), gam(B)];
}
export function labHex(l) {
  const [r, g, b] = lab2rgb(l[0], l[1], l[2]);
  return '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
}
function dE(a, b) { return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]); }
function distToSeg(p, a, b) {
  const ab = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const ap = [p[0] - a[0], p[1] - a[1], p[2] - a[2]];
  const L2 = ab[0] ** 2 + ab[1] ** 2 + ab[2] ** 2 || 1;
  const t = Math.max(0, Math.min(1, (ap[0] * ab[0] + ap[1] * ab[1] + ap[2] * ab[2]) / L2));
  return { d: Math.hypot(ap[0] - t * ab[0], ap[1] - t * ab[1], ap[2] - t * ab[2]), t, len: Math.sqrt(L2) };
}

function mulberry32(a) {
  return function () {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- k-means ----------
function kmeans(lab, N, K) {
  const rnd = mulberry32(12345);
  const step = Math.max(1, Math.floor(N / 30000));
  const idx = [];
  for (let i = 0; i < N; i += step) idx.push(i);
  const M = idx.length;
  const C = new Float32Array(K * 3);
  const setC = (k, i) => { C[k * 3] = lab[i * 3]; C[k * 3 + 1] = lab[i * 3 + 1]; C[k * 3 + 2] = lab[i * 3 + 2]; };
  setC(0, idx[Math.floor(rnd() * M)]);
  const d2 = new Float32Array(M).fill(Infinity);
  for (let k = 1; k < K; k++) {
    let sum = 0;
    for (let m = 0; m < M; m++) {
      const i = idx[m];
      const dd = (lab[i * 3] - C[(k - 1) * 3]) ** 2 + (lab[i * 3 + 1] - C[(k - 1) * 3 + 1]) ** 2 + (lab[i * 3 + 2] - C[(k - 1) * 3 + 2]) ** 2;
      if (dd < d2[m]) d2[m] = dd;
      sum += d2[m];
    }
    let r = rnd() * sum, m = 0;
    for (; m < M - 1; m++) { r -= d2[m]; if (r <= 0) break; }
    setC(k, idx[m]);
  }
  const lbl = new Uint8Array(M);
  for (let it = 0; it < 15; it++) {
    const S = new Float64Array(K * 3), cnt = new Float64Array(K);
    for (let m = 0; m < M; m++) {
      const i = idx[m];
      let best = 0, bd = Infinity;
      for (let k = 0; k < K; k++) {
        const dd = (lab[i * 3] - C[k * 3]) ** 2 + (lab[i * 3 + 1] - C[k * 3 + 1]) ** 2 + (lab[i * 3 + 2] - C[k * 3 + 2]) ** 2;
        if (dd < bd) { bd = dd; best = k; }
      }
      lbl[m] = best; cnt[best]++;
      S[best * 3] += lab[i * 3]; S[best * 3 + 1] += lab[i * 3 + 1]; S[best * 3 + 2] += lab[i * 3 + 2];
    }
    for (let k = 0; k < K; k++) if (cnt[k]) { C[k * 3] = S[k * 3] / cnt[k]; C[k * 3 + 1] = S[k * 3 + 1] / cnt[k]; C[k * 3 + 2] = S[k * 3 + 2] / cnt[k]; }
  }
  // 近い色のクラスタを統合
  const centers = [];
  for (let k = 0; k < K; k++) centers.push([C[k * 3], C[k * 3 + 1], C[k * 3 + 2]]);
  const map = centers.map((_, k) => k);
  for (let a = 0; a < K; a++) for (let b = a + 1; b < K; b++) {
    if (map[b] === b && dE(centers[a], centers[b]) < 7) map[b] = map[a];
  }
  const uniq = [...new Set(map)];
  const remap = map.map((m) => uniq.indexOf(m));
  const cs = uniq.map((u) => centers[u]);
  const labels = new Uint8Array(N);
  for (let i = 0; i < N; i++) {
    let best = 0, bd = Infinity;
    for (let k = 0; k < K; k++) {
      const dd = (lab[i * 3] - centers[k][0]) ** 2 + (lab[i * 3 + 1] - centers[k][1]) ** 2 + (lab[i * 3 + 2] - centers[k][2]) ** 2;
      if (dd < bd) { bd = dd; best = k; }
    }
    labels[i] = remap[best];
  }
  return { centers: cs, labels };
}

// ---------- 距離変換（Felzenszwalb） ----------
function edt1d(f, n, d, v, z) {
  let k = 0;
  v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
  for (let q = 1; q < n; q++) {
    let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
    while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
    k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
  }
  k = 0;
  for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; d[q] = (q - v[k]) * (q - v[k]) + f[v[k]]; }
}
// mask=1 の画素から最も近い mask=0 画素までの距離の二乗
export function edt(mask, w, h) {
  const INF = 1e20, n = Math.max(w, h);
  const f = new Float64Array(n), d = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
  const out = new Float64Array(w * h);
  for (let i = 0; i < w * h; i++) out[i] = mask[i] ? INF : 0;
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) f[y] = out[y * w + x];
    edt1d(f, h, d, v, z);
    for (let y = 0; y < h; y++) out[y * w + x] = d[y];
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) f[x] = out[y * w + x];
    edt1d(f, w, d, v, z);
    for (let x = 0; x < w; x++) out[y * w + x] = d[x];
  }
  return out;
}

export function dilate(mask, w, h, r) {
  if (r <= 0) return mask.slice();
  const inv = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) inv[i] = mask[i] ? 0 : 1;
  const d = edt(inv, w, h);
  const out = new Uint8Array(w * h);
  const r2 = r * r;
  for (let i = 0; i < w * h; i++) out[i] = d[i] <= r2 ? 1 : 0;
  return out;
}

function floodFromBorder(mask, w, h) {
  const seen = new Uint8Array(w * h);
  const q = new Int32Array(w * h);
  let qh = 0, qt = 0;
  const push = (i) => { if (mask[i] && !seen[i]) { seen[i] = 1; q[qt++] = i; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (qh < qt) {
    const i = q[qh++], x = i % w, y = (i / w) | 0;
    if (x > 0) push(i - 1); if (x < w - 1) push(i + 1);
    if (y > 0) push(i - w); if (y < h - 1) push(i + w);
  }
  return seen;
}

function median(arr) {
  if (!arr.length) return 0;
  const a = Float32Array.from(arr).sort();
  return a[a.length >> 1];
}

// ---------- 影の検出 ----------
// 影＝「文字（縁取り込み）の形をずらしたもののうち、元の形からはみ出た部分」に一致する色の塊
function downsample(mask, w, h, f) {
  const dw = Math.ceil(w / f), dh = Math.ceil(h / f);
  const out = new Uint8Array(dw * dh);
  const cnt = new Uint16Array(dw * dh);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (mask[y * w + x]) cnt[((y / f) | 0) * dw + ((x / f) | 0)]++;
  const th = Math.max(1, (f * f) / 2);
  for (let i = 0; i < dw * dh; i++) out[i] = cnt[i] >= th ? 1 : 0;
  return { m: out, w: dw, h: dh };
}
function shiftScore(Mc, R, w, h, dx, dy) {
  let inter = 0, tgt = 0, mc = 0;
  for (let y = 0; y < h; y++) {
    const sy = y - dy;
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const sx = x - dx;
      const sh = sx >= 0 && sx < w && sy >= 0 && sy < h ? R[sy * w + sx] : 0;
      const t = sh && !R[i];
      if (t) tgt++;
      if (Mc[i]) { mc++; if (t) inter++; }
    }
  }
  return { prec: mc ? inter / mc : 0, rec: tgt ? inter / tgt : 0 };
}
function detectShadow(labels, fgClusters, fg, conn, w, h) {
  const fgCount = fg.reduce((s, v) => s + v, 0);
  const f = Math.max(1, Math.ceil(Math.max(w, h) / 220));
  let best = null;
  for (const c of fgClusters) {
    if (c.count < fgCount * 0.04) continue;
    const Mc = new Uint8Array(w * h), R = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) { if (labels[i] === c.k && fg[i]) Mc[i] = 1; else if (fg[i]) R[i] = 1; }
    // 影は外側の背景に接しているはず
    let edge = 0, touch = 0;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!Mc[i]) continue;
      if (!Mc[i - 1] || !Mc[i + 1] || !Mc[i - w] || !Mc[i + w]) {
        edge++;
        if (conn[i - 1] || conn[i + 1] || conn[i - w] || conn[i + w]) touch++;
      }
    }
    if (!edge || touch / edge < 0.3) continue;
    const md = downsample(Mc, w, h, f), rd = downsample(R, w, h, f);
    const S = Math.max(2, Math.min(18, Math.round(Math.min(md.w, md.h) * 0.3)));
    let cb = null;
    for (let dy = -S; dy <= S; dy++) for (let dx = -S; dx <= S; dx++) {
      if (!dx && !dy) continue;
      const s = shiftScore(md.m, rd.m, md.w, md.h, dx, dy);
      const sc = s.prec * s.rec;
      if (!cb || sc > cb.sc) cb = { sc, dx, dy, ...s };
    }
    if (!cb) continue;
    // 元の解像度で精密化
    let fine = { dx: cb.dx * f, dy: cb.dy * f, prec: cb.prec, rec: cb.rec, sc: cb.sc };
    if (f > 1) {
      fine = { sc: -1 };
      for (let dy = cb.dy * f - f; dy <= cb.dy * f + f; dy++) for (let dx = cb.dx * f - f; dx <= cb.dx * f + f; dx++) {
        if (!dx && !dy) continue;
        const s = shiftScore(Mc, R, w, h, dx, dy);
        const sc = s.prec * s.rec;
        if (sc > fine.sc) fine = { sc, dx, dy, ...s };
      }
    }
    if (fine.prec >= 0.7 && fine.rec >= 0.4 && Math.hypot(fine.dx, fine.dy) >= 1.5) {
      if (!best || fine.sc > best.sc) {
        // ずらした形で説明できる画素だけを影とする（文字内部の中間色を除くため）
        // 縁と縁の間の1画素幅の中間色で R が途切れないよう、閉じ処理をしておく
        const Rd = dilate(R, w, h, 2);
        const inv = Rd.map((v) => (v ? 0 : 1));
        const Rc = dilate(inv, w, h, 2).map((v) => (v ? 0 : 1));
        const T = new Uint8Array(w * h);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
          const sx = x - fine.dx, sy = y - fine.dy;
          const i = y * w + x;
          if (sx >= 0 && sx < w && sy >= 0 && sy < h && Rc[sy * w + sx] && !Rc[i]) T[i] = 1;
        }
        const Td = dilate(T, w, h, 1.5);
        const M2 = new Uint8Array(w * h);
        for (let i = 0; i < w * h; i++) M2[i] = Mc[i] && Td[i] ? 1 : 0;
        best = { ...fine, k: c.k, Mc: M2 };
      }
    }
  }
  return best;
}

// 影の色が縁取りと同じ場合の検出：
// 最も内側の色（塗り）を縁取りの太さだけ広げた形からはみ出た部分を、ずらした形と照合する
function detectShadowExcess(labels, fgClusters, A, conn, w, h) {
  const N = w * h;
  let aN = 0; for (let i = 0; i < N; i++) aN += A[i];
  const dA = edt(A, w, h);
  const md = [];
  for (const c of fgClusters) {
    if (c.count < aN * 0.03) continue;
    let sd = 0, n = 0;
    for (let i = 0; i < N; i++) if (labels[i] === c.k && A[i]) { sd += Math.sqrt(dA[i]); n++; }
    if (n) md.push([c.k, sd / n]);
  }
  if (!md.length) return null;
  const best = Math.max(...md.map((m) => m[1]));
  if (globalThis.DEBUG) console.log('md', JSON.stringify(md));
  // 内側の色（グラデーションで複数に分かれた塗りを含む）
  const inner = new Set(md.filter((m) => m[1] === best).map((m) => m[0]));
  const inv = new Uint8Array(N);
  let gN = 0, bx0 = w, by0 = h, bx1 = 0, by1 = 0;
  for (let i = 0; i < N; i++) {
    const g = inner.has(labels[i]) && A[i]; inv[i] = g ? 0 : 1; gN += g ? 1 : 0;
    if (A[i]) { const x = i % w, y = (i / w) | 0; if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y; }
  }
  const maxShift = Math.max(3, 0.3 * Math.min(bx1 - bx0, by1 - by0));
  if (gN < 20) return null;
  const dG = edt(inv, w, h);
  const cd = [];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    if (A[i] && (conn[i - 1] || conn[i + 1] || conn[i - w] || conn[i + w])) cd.push(Math.sqrt(dG[i]));
  }
  if (!cd.length) return null;
  cd.sort((a, b) => a - b);
  const s = cd[Math.floor(cd.length * 0.25)];
  const D = new Uint8Array(N), X = new Uint8Array(N);
  let xN = 0;
  const lim = (s + 1.5) ** 2;
  for (let i = 0; i < N; i++) { D[i] = dG[i] <= lim ? 1 : 0; if (A[i] && !D[i]) { X[i] = 1; xN++; } }
  if (xN < aN * 0.04) return null;
  // はみ出た部分が外側にあること（塗りの一部が別の色に分かれただけの場合を除く）
  const xd0 = [];
  for (let i = 0; i < N; i++) if (X[i]) xd0.push(Math.sqrt(dA[i]));
  if (median(xd0) >= Math.max(1.5, s)) return null;
  const f = Math.max(1, Math.ceil(Math.max(w, h) / 220));
  const xd = downsample(X, w, h, f), dd = downsample(D, w, h, f);
  const S = Math.max(2, Math.min(18, Math.round(Math.min(xd.w, xd.h) * 0.3)));
  let cb = null;
  for (let dy = -S; dy <= S; dy++) for (let dx = -S; dx <= S; dx++) {
    if (!dx && !dy) continue;
    const r = shiftScore(xd.m, dd.m, xd.w, xd.h, dx, dy);
    const sc = r.prec * r.rec;
    if (!cb || sc > cb.sc) cb = { sc, dx, dy, ...r };
  }
  if (!cb) return null;
  let fine = { sc: -1 };
  for (let dy = cb.dy * f - f; dy <= cb.dy * f + f; dy++) for (let dx = cb.dx * f - f; dx <= cb.dx * f + f; dx++) {
    if (!dx && !dy) continue;
    const r = shiftScore(X, D, w, h, dx, dy);
    const sc = r.prec * r.rec;
    if (sc > fine.sc) fine = { sc, dx, dy, ...r };
  }
  if (globalThis.DEBUG) console.log('excess', { s, xN, aN, fine });
  const mag = Math.hypot(fine.dx, fine.dy);
  if (fine.prec >= 0.55 && fine.rec >= 0.4 && mag >= 1.5 && mag <= maxShift) return { ...fine, Mc: X, excess: true };
  return null;
}

// 背景に溶け込んだ淡い影・光彩の検出：
// 文字の周囲の背景を、離れた背景から推定した色と比べ、近いほど色が変わっているかを調べる
function detectSoftShadow(img, lab, A, w, h) {
  const N = w * h;
  const invA = A.map((v) => (v ? 0 : 1));
  const dA = edt(A, w, h);
  const ds = [];
  for (let i = 0; i < N; i += 2) if (A[i]) ds.push(Math.sqrt(dA[i]));
  const thick = Math.max(2, median(ds) * 2);
  const R = Math.max(8, Math.min(30, Math.round(thick * 1.6)));
  const dOut = edt(invA, w, h); // 文字からの距離の二乗
  const near = new Uint8Array(N);
  for (let i = 0; i < N; i++) near[i] = dOut[i] <= R * R ? 1 : 0;
  const est = inpaint(img, near, 0); // 文字の周囲を遠くの背景で埋めた推定背景
  const W = new Float32Array(N);
  const halo = [];
  for (let i = 0; i < N; i++) {
    if (A[i] || !near[i]) continue;
    const e = rgb2lab(est.data[i * 4], est.data[i * 4 + 1], est.data[i * 4 + 2]);
    W[i] = dE([lab[i * 3], lab[i * 3 + 1], lab[i * 3 + 2]], e);
    halo.push(i);
  }
  if (halo.length < 50) return null;
  // 文字のすぐ外側（アンチエイリアスを除く）と、離れた位置の色の変化量
  let sIn = 0, nIn = 0, sOut = 0, nOut = 0;
  for (const i of halo) {
    const d = Math.sqrt(dOut[i]);
    if (d >= 2 && d <= 4) { sIn += W[i]; nIn++; }
    else if (d >= R * 0.75) { sOut += W[i]; nOut++; }
  }
  const mIn = nIn ? sIn / nIn : 0, mOut = nOut ? sOut / nOut : 0;
  if (globalThis.DEBUG) console.log('soft', { R, mIn, mOut });
  if (mIn < 7 || mIn < mOut * 3 + 2) return null;
  // 影の方向：変化量で重み付けした重心のずれ
  let cx = 0, cy = 0, sw = 0, ux0 = 0, uy0 = 0;
  for (const i of halo) { const x = i % w, y = (i / w) | 0; cx += x * W[i]; cy += y * W[i]; sw += W[i]; ux0 += x; uy0 += y; }
  cx /= sw; cy /= sw; ux0 /= halo.length; uy0 /= halo.length;
  let vx = cx - ux0, vy = cy - uy0;
  const vl = Math.hypot(vx, vy);
  const cand = [{ dx: 0, dy: 0 }];
  if (vl > 0.3) {
    vx /= vl; vy /= vl;
    for (let t = 1; t <= Math.round(R * 0.7); t++) cand.push({ dx: Math.round(vx * t), dy: Math.round(vy * t) });
  }
  // 各候補で、ずらした文字からの距離に応じて変化量が減るかを相関で評価
  let best = null;
  const Wm = halo.map((i) => W[i]);
  const mw = Wm.reduce((a, b) => a + b, 0) / Wm.length;
  for (const c of cand) {
    const S = new Uint8Array(N);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const sx = x - c.dx, sy = y - c.dy;
      if (sx >= 0 && sx < w && sy >= 0 && sy < h && A[sy * w + sx]) S[y * w + x] = 1;
    }
    const dS = edt(S.map((v) => (v ? 0 : 1)), w, h);
    const m = halo.map((i) => Math.exp(-Math.sqrt(dS[i]) / (R / 3)));
    const mm = m.reduce((a, b) => a + b, 0) / m.length;
    let num = 0, da = 0, db = 0;
    for (let j = 0; j < m.length; j++) { num += (Wm[j] - mw) * (m[j] - mm); da += (Wm[j] - mw) ** 2; db += (m[j] - mm) ** 2; }
    const corr = num / Math.sqrt(da * db || 1);
    if (!best || corr > best.corr) best = { ...c, corr, dS };
  }
  if (globalThis.DEBUG) console.log('soft best', { dx: best.dx, dy: best.dy, corr: best.corr });
  if (best.corr < 0.45) return null;
  // ぼかし幅：変化量が半分になる距離
  const prof = new Float64Array(R + 2), pn = new Float64Array(R + 2);
  for (const i of halo) {
    const d = Math.round(Math.sqrt(best.dS[i]));
    if (d >= 1 && d <= R) { prof[d] += W[i]; pn[d]++; }
  }
  let w1 = 0;
  for (let d = 1; d <= 3; d++) if (pn[d]) w1 = Math.max(w1, prof[d] / pn[d]);
  let d50 = R;
  for (let d = 1; d <= R; d++) if (pn[d] && prof[d] / pn[d] < w1 * 0.5) { d50 = d; break; }
  // 影の色：文字に最も近い部分の色を、推定背景から2倍の方向へ外挿する
  const L = [], a = [], b = [];
  for (const i of halo) {
    if (best.dS[i] <= 4) {
      const e = rgb2lab(est.data[i * 4], est.data[i * 4 + 1], est.data[i * 4 + 2]);
      L.push(e[0] + 2 * (lab[i * 3] - e[0])); a.push(e[1] + 2 * (lab[i * 3 + 1] - e[1])); b.push(e[2] + 2 * (lab[i * 3 + 2] - e[2]));
    }
  }
  if (!L.length) return null;
  const col = [Math.max(0, Math.min(100, median(L))), median(a), median(b)];
  const haloMask = new Uint8Array(N);
  const lim = (best.dx ** 2 + best.dy ** 2) ** 0.5 + d50 * 2 + 2;
  for (let i = 0; i < N; i++) if (!A[i] && dOut[i] <= lim * lim) haloMask[i] = 1;
  return {
    shadow: { enabled: true, color: labHex(col), dx: best.dx, dy: best.dy, blur: Math.max(1, Math.round(d50 * 2 * 2) / 2) },
    halo: haloMask,
  };
}

// ---------- 行の検出 ----------
// G：文字の形のマスク（縁取りを除いた塗りの部分）
export function findLines(G, w, h, dir, nHint) {
  const horiz = dir !== 'v';
  const L = horiz ? h : w;
  const proj = new Int32Array(L);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (G[y * w + x]) proj[horiz ? y : x]++;
  let mx = 0; for (let i = 0; i < L; i++) mx = Math.max(mx, proj[i]);
  if (!mx) return [];
  const th = Math.max(0, mx * 0.015);
  let runs = [];
  let s = -1;
  for (let i = 0; i <= L; i++) {
    const on = i < L && proj[i] > th;
    if (on && s < 0) s = i;
    if (!on && s >= 0) { runs.push([s, i]); s = -1; }
  }
  // 行の間隔で統合
  if (nHint && runs.length > nHint) {
    while (runs.length > nHint) {
      let gi = 0, gmin = Infinity;
      for (let i = 0; i < runs.length - 1; i++) { const g = runs[i + 1][0] - runs[i][1]; if (g < gmin) { gmin = g; gi = i; } }
      runs.splice(gi, 2, [runs[gi][0], runs[gi + 1][1]]);
    }
  } else if (!nHint) {
    const thick = runs.map((r) => r[1] - r[0]);
    const mt = Math.max(...thick);
    let merged = true;
    while (merged && runs.length > 1) {
      merged = false;
      for (let i = 0; i < runs.length - 1; i++) {
        const g = runs[i + 1][0] - runs[i][1];
        const a = runs[i][1] - runs[i][0], b = runs[i + 1][1] - runs[i + 1][0];
        if (g < mt * 0.25 || Math.min(a, b) < mt * 0.35) { runs.splice(i, 2, [runs[i][0], runs[i + 1][1]]); merged = true; break; }
      }
    }
  }
  const lines = runs.map(([c0, c1]) => {
    let a0 = Infinity, a1 = -Infinity;
    for (let c = c0; c < c1; c++) {
      const n = horiz ? w : h;
      for (let a = 0; a < n; a++) {
        const i = horiz ? c * w + a : a * w + c;
        if (G[i]) { if (a < a0) a0 = a; if (a > a1) a1 = a; }
      }
    }
    return { c0, c1, a0, a1: a1 + 1 };
  }).filter((l) => isFinite(l.a0));
  if (!horiz) lines.reverse(); // 縦書きは右の列から
  return lines;
}

// ---------- グラデーション推定 ----------
function solve3(A, b) {
  // ガウス消去
  const M = [[...A[0], b[0]], [...A[1], b[1]], [...A[2], b[2]]];
  for (let i = 0; i < 3; i++) {
    let p = i;
    for (let r = i + 1; r < 3; r++) if (Math.abs(M[r][i]) > Math.abs(M[p][i])) p = r;
    [M[i], M[p]] = [M[p], M[i]];
    if (Math.abs(M[i][i]) < 1e-12) return null;
    for (let r = 0; r < 3; r++) if (r !== i) {
      const f = M[r][i] / M[i][i];
      for (let c = i; c < 4; c++) M[r][c] -= f * M[i][c];
    }
  }
  return [M[0][3] / M[0][0], M[1][3] / M[1][1], M[2][3] / M[2][2]];
}
// 外れ値（境界の中間色など）を除いて2回当てはめる
function regress(px, py, s) {
  let g = regress0(px, py, s);
  for (let it = 0; it < 2 && g; it++) {
    const res = Array.from(s, (v, i) => Math.abs(v - (g.a + g.b * px[i] + g.c * py[i])));
    const cut = Float64Array.from(res).sort()[Math.floor(res.length * 0.8)];
    const keep = res.map((r, i) => (r <= cut ? i : -1)).filter((i) => i >= 0);
    if (keep.length < 20) break;
    g = regress0(keep.map((i) => px[i]), keep.map((i) => py[i]), keep.map((i) => s[i]));
  }
  return g;
}
function regress0(px, py, s) {
  const n = s.length;
  const A = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], b = [0, 0, 0];
  let ms = 0;
  for (let i = 0; i < n; i++) {
    const r = [1, px[i], py[i]];
    for (let a = 0; a < 3; a++) { b[a] += r[a] * s[i]; for (let c = 0; c < 3; c++) A[a][c] += r[a] * r[c]; }
    ms += s[i];
  }
  ms /= n;
  const sol = solve3(A, b);
  if (!sol) return null;
  let ssr = 0, sst = 0;
  for (let i = 0; i < n; i++) {
    const p = sol[0] + sol[1] * px[i] + sol[2] * py[i];
    ssr += (s[i] - p) ** 2; sst += (s[i] - ms) ** 2;
  }
  return { a: sol[0], b: sol[1], c: sol[2], r2: sst ? 1 - ssr / sst : 0 };
}
function analyzeFill(samples, lines, dir, gbox) {
  // samples: [{x,y,lab}]
  const n = samples.length;
  const mean = [0, 0, 0];
  samples.forEach((s) => { mean[0] += s.lab[0]; mean[1] += s.lab[1]; mean[2] += s.lab[2]; });
  mean[0] /= n; mean[1] /= n; mean[2] /= n;
  const cov = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  samples.forEach((s) => {
    const d = [s.lab[0] - mean[0], s.lab[1] - mean[1], s.lab[2] - mean[2]];
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) cov[a][b] += d[a] * d[b] / n;
  });
  let v = [0.58, 0.58, 0.58];
  for (let it = 0; it < 40; it++) {
    const nv = [0, 1, 2].map((a) => cov[a][0] * v[0] + cov[a][1] * v[1] + cov[a][2] * v[2]);
    const L = Math.hypot(...nv) || 1;
    v = nv.map((x) => x / L);
  }
  const s = new Float64Array(n);
  let vs = 0;
  samples.forEach((p, i) => {
    s[i] = (p.lab[0] - mean[0]) * v[0] + (p.lab[1] - mean[1]) * v[1] + (p.lab[2] - mean[2]) * v[2];
    vs += s[i] * s[i];
  });
  const sd = Math.sqrt(vs / n);
  const solidHex = labHex([median(samples.map((p) => p.lab[0])), median(samples.map((p) => p.lab[1])), median(samples.map((p) => p.lab[2]))]);
  if (sd < 3.5) return { type: 'solid', color: solidHex, color2: solidHex, angle: 90, scope: 'block' };

  const horiz = dir !== 'v';
  const lineOf = (p) => {
    const c = horiz ? p.y : p.x;
    for (const l of lines) if (c >= l.c0 - 2 && c < l.c1 + 2) return l;
    return lines[0];
  };
  const px = new Float64Array(n), py = new Float64Array(n), px2 = new Float64Array(n), py2 = new Float64Array(n);
  samples.forEach((p, i) => {
    px[i] = p.x; py[i] = p.y;
    const l = lineOf(p);
    if (horiz) { px2[i] = p.x; py2[i] = p.y - (l ? l.c0 : 0); } else { px2[i] = p.x - (l ? l.c0 : 0); py2[i] = p.y; }
  });
  const gA = regress(px, py, s);
  if (globalThis.DEBUG) {
    const ys = {}; samples.forEach((p, i) => { const k = Math.round(p.y / 10); (ys[k] ||= []).push(s[i]); });
    console.log('grad', { n, sd, gA, v, byY: Object.entries(ys).map(([k, a]) => [k * 10, a.length, (a.reduce((x, y) => x + y, 0) / a.length).toFixed(1)]) });
  }
  const gB = lines.length > 1 ? regress(px2, py2, s) : null;
  let g = gA, scope = 'block';
  if (gB && (!gA || gB.r2 > gA.r2 + 0.05)) { g = gB; scope = 'line'; }
  if (!g || g.r2 < 0.5) return { type: 'solid', color: solidHex, color2: solidHex, angle: 90, scope: 'block' };
  const gm = Math.hypot(g.b, g.c);
  const ux = g.b / gm, uy = g.c / gm;
  // グラデーションをかける箱
  let box;
  if (scope === 'line') {
    const l = lines[0];
    box = horiz ? { x0: l.a0, x1: l.a1, y0: 0, y1: l.c1 - l.c0 } : { x0: 0, x1: l.c1 - l.c0, y0: l.a0, y1: l.a1 };
  } else box = gbox;
  const cx = (box.x0 + box.x1) / 2, cy = (box.y0 + box.y1) / 2;
  const L = (Math.abs((box.x1 - box.x0) * ux) + Math.abs((box.y1 - box.y0) * uy)) / 2;
  const sc = g.a + g.b * cx + g.c * cy;
  const s0 = sc - gm * L, s1 = sc + gm * L;
  if (Math.abs(s1 - s0) < 10) return { type: 'solid', color: solidHex, color2: solidHex, angle: 90, scope: 'block' };
  // 色はRGBの各チャンネルを位置に対して直線で当てはめる（canvas のグラデーションはRGBで補間されるため）
  const P = samples.map((p, i) => (scope === 'line' ? px2[i] : px[i]) * ux + (scope === 'line' ? py2[i] : py[i]) * uy);
  const pc = cx * ux + cy * uy;
  const rgbAt = [[], []];
  for (let ch = 0; ch < 3; ch++) {
    const val = samples.map((p) => p.rgb[ch]);
    // 1次元の当てはめ（外れ値を除いて2回）
    let idx = val.map((_, i) => i);
    let k = 0, m = 0;
    for (let it = 0; it < 3; it++) {
      let sp = 0, sv = 0, spp = 0, spv = 0;
      idx.forEach((i) => { sp += P[i]; sv += val[i]; spp += P[i] * P[i]; spv += P[i] * val[i]; });
      const n2 = idx.length;
      k = (n2 * spv - sp * sv) / (n2 * spp - sp * sp || 1);
      m = (sv - k * sp) / n2;
      const res = idx.map((i) => Math.abs(val[i] - (m + k * P[i])));
      const cut = Float64Array.from(res).sort()[Math.floor(res.length * 0.8)];
      idx = idx.filter((_, j) => res[j] <= cut);
    }
    rgbAt[0].push(Math.max(0, Math.min(255, Math.round(m + k * (pc - L)))));
    rgbAt[1].push(Math.max(0, Math.min(255, Math.round(m + k * (pc + L)))));
  }
  const toHex = (c) => '#' + c.map((v) => v.toString(16).padStart(2, '0')).join('');
  const model = { ux, uy, m: [], k: [], lineThick: lines[0] ? lines[0].c1 - lines[0].c0 : 0 };
  // 色の直線モデル（描画範囲が決まってから端の色を計算し直すため）
  for (let ch = 0; ch < 3; ch++) {
    const val = samples.map((p) => p.rgb[ch]);
    let idx = val.map((_, i) => i), k = 0, m = 0;
    for (let it = 0; it < 3; it++) {
      let sp = 0, sv = 0, spp = 0, spv = 0;
      idx.forEach((i) => { sp += P[i]; sv += val[i]; spp += P[i] * P[i]; spv += P[i] * val[i]; });
      const n2 = idx.length;
      k = (n2 * spv - sp * sv) / (n2 * spp - sp * sp || 1);
      m = (sv - k * sp) / n2;
      const res = idx.map((i) => Math.abs(val[i] - (m + k * P[i])));
      const cut = Float64Array.from(res).sort()[Math.floor(res.length * 0.8)];
      idx = idx.filter((_, j) => res[j] <= cut);
    }
    model.m.push(m); model.k.push(k);
  }
  return {
    model,
    type: 'linear', color: toHex(rgbAt[0]), color2: toHex(rgbAt[1]),
    angle: Math.round(Math.atan2(uy, ux) * 180 / Math.PI), scope, r2: g.r2,
  };
}

// ---------- メイン ----------
export function analyzeRegion(img, opts = {}) {
  const { width: w, height: h, data } = img;
  const N = w * h;
  const dir = opts.dir || 'h';
  const lab = new Float32Array(N * 3);
  for (let i = 0; i < N; i++) {
    const l = rgb2lab(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
    lab[i * 3] = l[0]; lab[i * 3 + 1] = l[1]; lab[i * 3 + 2] = l[2];
  }
  const { centers, labels } = kmeans(lab, N, 6);
  const K = centers.length;

  // 外周の色＝背景
  const ring = Math.max(2, Math.round(Math.min(w, h) * 0.03));
  const ringCnt = new Float64Array(K), allCnt = new Float64Array(K);
  const side = [0, 1, 2, 3].map(() => new Float64Array(K)), sideTot = [0, 0, 0, 0];
  let ringTotal = 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const k = labels[y * w + x];
    allCnt[k]++;
    if (x < ring || y < ring || x >= w - ring || y >= h - ring) { ringCnt[k]++; ringTotal++; }
    const sd = [y < ring, x >= w - ring, y >= h - ring, x < ring];
    for (let j = 0; j < 4; j++) if (sd[j]) { side[j][k]++; sideTot[j]++; }
  }
  // 外周に現れる色を背景とする。ただし外周の1辺だけに偏って現れる少量の色は、
  // 範囲の端にかかった隣の文字とみなして背景にしない
  const isBg = centers.map((_, k) => {
    const share = ringCnt[k] / ringTotal;
    if (share < 0.06) return false;
    const maxSide = Math.max(...[0, 1, 2, 3].map((j) => side[j][k]));
    const oneSided = ringCnt[k] && maxSide / ringCnt[k] >= 0.9;
    return !(oneSided && share < 0.15 && allCnt[k] < N * 0.12);
  });
  if (globalThis.DEBUG) console.log('clusters', JSON.stringify(centers.map((c, k) => [labHex(c), allCnt[k], (ringCnt[k] / ringTotal).toFixed(3), isBg[k], [0, 1, 2, 3].map((j) => side[j][k])])));
  if (isBg.every((b) => b)) {
    // すべて背景扱いになった場合は外周比率が最も低いものを文字とみなす
    let mi = 0; for (let k = 1; k < K; k++) if (ringCnt[k] / allCnt[k] < ringCnt[mi] / allCnt[mi]) mi = k;
    isBg[mi] = false;
  }
  const bgMask = new Uint8Array(N);
  for (let i = 0; i < N; i++) bgMask[i] = isBg[labels[i]] ? 1 : 0;
  const conn = floodFromBorder(bgMask, w, h);
  const fg = new Uint8Array(N);
  let areaFg = 0, areaE = 0;
  for (let i = 0; i < N; i++) { if (!bgMask[i]) { fg[i] = 1; areaFg++; } else if (!conn[i]) areaE++; }
  if (areaFg < 10) throw new Error('文字を検出できなかった。範囲を文字より少し広めに取って、もう一度試して。');

  // 背景色（Lab）
  const bgLab = [0, 0, 0]; let bgN = 0;
  for (let k = 0; k < K; k++) if (isBg[k]) { bgLab[0] += centers[k][0] * ringCnt[k]; bgLab[1] += centers[k][1] * ringCnt[k]; bgLab[2] += centers[k][2] * ringCnt[k]; bgN += ringCnt[k]; }
  bgLab[0] /= bgN; bgLab[1] /= bgN; bgLab[2] /= bgN;

  const Emask = new Uint8Array(N);
  for (let i = 0; i < N; i++) Emask[i] = bgMask[i] && !conn[i] ? 1 : 0;

  // 文字側のクラスタ
  const fgClusters = [];
  for (let k = 0; k < K; k++) if (!isBg[k]) fgClusters.push({ k, count: allCnt[k], lab: centers[k] });

  // 影
  const fgAll = fg.map((v, i) => v || Emask[i]);
  const shadowHit = detectShadow(labels, fgClusters, fgAll, conn, w, h) || detectShadowExcess(labels, fgClusters, fgAll, conn, w, h);
  const shadowMask = new Uint8Array(N);
  let shadow = null;
  if (shadowHit) {
    for (let i = 0; i < N; i++) shadowMask[i] = shadowHit.Mc[i];
    const Ls = [], As = [], Bs = [];
    for (let i = 0; i < N; i += 1) if (shadowMask[i]) { Ls.push(lab[i * 3]); As.push(lab[i * 3 + 1]); Bs.push(lab[i * 3 + 2]); }
    let sLab = [median(Ls), median(As), median(Bs)];
    if (shadowHit.excess) {
      // ぼかしで薄くなった部分を除き、背景から最も離れた色を影の色とする
      const ds = [];
      for (let i = 0; i < N; i++) if (shadowMask[i]) ds.push([dE([lab[i * 3], lab[i * 3 + 1], lab[i * 3 + 2]], bgLab), i]);
      ds.sort((a, b) => b[0] - a[0]);
      const top = ds.slice(0, Math.max(1, Math.floor(ds.length * 0.2)));
      sLab = [0, 1, 2].map((c) => median(top.map(([, i]) => lab[i * 3 + c])));
    }
    // ぼかし量：影の色と背景色の中間色の帯の幅（外側の輪郭の長さあたり）
    const near = dilate(shadowMask, w, h, 10);
    let band = 0, perim = 0;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (shadowMask[i] && (conn[i - 1] || conn[i + 1] || conn[i - w] || conn[i + w])) perim++;
      if (near[i] && (shadowMask[i] || !fgAll[i])) {
        const p = [lab[i * 3], lab[i * 3 + 1], lab[i * 3 + 2]];
        const r = distToSeg(p, bgLab, sLab);
        if (r.t > 0.12 && r.t < 0.88 && r.d < r.len * 0.35 + 3) band++;
      }
    }
    const bw = perim ? band / perim : 0;
    const blur = bw > 1.5 ? Math.round(bw * 0.85 * 2) / 2 : 0;
    // ぼかしがある影は、見えている部分が背景と混ざって薄くなっているので、色を濃い側へ補正する
    if (blur) { sLab = [0, 1, 2].map((c) => bgLab[c] + 1.4 * (sLab[c] - bgLab[c])); sLab[0] = Math.max(0, Math.min(100, sLab[0])); }
    shadow = { enabled: true, color: labHex(sLab), dx: shadowHit.dx, dy: shadowHit.dy, blur };
  }
  let softHalo = null;
  if (!shadow) {
    const soft = detectSoftShadow(img, lab, fgAll, w, h);
    if (soft) { shadow = soft.shadow; softHalo = soft.halo; }
  }

  // 背景と同じ色の塗り・縁取りの判定（例：白地に「白文字＋黒縁」）
  // 外側の輪郭のほぼ全周が、囲まれた背景色の領域のすぐ近くにあれば、その領域は文字の一部とみなす
  let fillIsBg = false;
  if (areaE > areaFg * 0.2) {
    const fgNS = fg.map((v, i) => (v && !shadowMask[i] ? 1 : 0));
    const dFg = edt(fgNS, w, h);
    const ds = [];
    for (let i = 0; i < N; i += 3) if (fgNS[i]) ds.push(Math.sqrt(dFg[i]));
    const thick = median(ds) * 2;
    const invE = new Uint8Array(N);
    for (let i = 0; i < N; i++) invE[i] = Emask[i] ? 0 : 1;
    const dE2 = edt(invE, w, h);
    const T2 = (thick * 1.5 + 2) ** 2;
    let tot = 0, near = 0;
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!fgNS[i]) continue;
      if (conn[i - 1] || conn[i + 1] || conn[i - w] || conn[i + w]) { tot++; if (dE2[i] <= T2) near++; }
    }
    const frac = tot ? near / tot : 0;
    if (globalThis.DEBUG) console.log('enclosed', { areaE, areaFg, thick, frac });
    fillIsBg = frac >= 0.7;
  }
  if (fillIsBg) for (let i = 0; i < N; i++) if (Emask[i]) { fg[i] = 1; }
  if (globalThis.DEBUG) { let wc = 0, we = 0; for (let i = 0; i < N; i++) if (data[i * 4] > 250 && data[i * 4 + 1] > 250) { if (conn[i]) wc++; else we++; } console.log('white conn/enclosed', wc, we); }

  // 文字本体（影を除く）
  const core = new Uint8Array(N);
  let coreN = 0;
  for (let i = 0; i < N; i++) {
    if (fg[i] && !shadowMask[i]) { core[i] = 1; coreN++; }
  }
  const dist = edt(core, w, h);

  // 外側からの距離ごとの色（中央値）
  const bins = [];
  for (let i = 0; i < N; i++) {
    if (!core[i]) continue;
    const b = Math.max(1, Math.round(Math.sqrt(dist[i])));
    (bins[b] ||= { L: [], a: [], b: [], n: 0 });
    const B = bins[b];
    B.n++;
    if (B.L.length < 6000 || (B.n % 3 === 0)) { B.L.push(lab[i * 3]); B.a.push(lab[i * 3 + 1]); B.b.push(lab[i * 3 + 2]); }
  }
  const minCnt = Math.max(3, coreN * 0.003);
  const prof = [];
  for (let b = 1; b < bins.length; b++) {
    if (!bins[b] || bins[b].n < minCnt) break;
    prof.push({ b, n: bins[b].n, col: [median(bins[b].L), median(bins[b].a), median(bins[b].b)] });
  }
  if (globalThis.DEBUG) console.log('prof', prof.map((p) => [p.b, p.n, labHex(p.col)]).join(' | '));
  if (!prof.length) throw new Error('文字の形をうまく取れなかった。範囲を調整して、もう一度試して。');

  let bands = [];
  for (const p of prof) {
    const cur = bands[bands.length - 1];
    if (!cur || dE(p.col, cur.col) > 16) bands.push({ from: p.b, to: p.b, col: p.col.slice(), n: p.n, extra: 0 });
    else {
      const t = cur.n + p.n;
      cur.col = cur.col.map((v, j) => (v * cur.n + p.col[j] * p.n) / t);
      cur.n = t; cur.to = p.b;
    }
  }
  // 幅1の中間色の帯（アンチエイリアス）を除く
  for (let i = 0; i < bands.length - 1; i++) {
    const bd = bands[i];
    if (bd.to !== bd.from) continue;
    const prev = i === 0 ? bgLab : bands[i - 1].col;
    const r = distToSeg(bd.col, prev, bands[i + 1].col);
    if (r.d < r.len * 0.35 + 4 && r.t > 0.05 && r.t < 0.95) {
      if (i > 0) bands[i - 1].extra += 0.5;
      bands[i + 1].extra += i > 0 ? 0.5 : 0.5;
      bands.splice(i, 1); i--;
    }
  }
  // 内側で既出の色が再び出てきたら、そこから先は打ち切る
  // （太い文字で小さな字画の穴が縁取りで埋まると、内部にも縁の色が現れるため）
  for (let i = 2; i < bands.length; i++) {
    if (bands.slice(0, i - 1).some((b) => b.to - b.from >= 1 && dE(b.col, bands[i].col) < 16)) {
      const rep = bands[i].col;
      bands = bands.slice(0, i);
      // 打ち切り位置の手前にある中間色の細い帯も除く
      while (bands.length > 1) {
        const last = bands[bands.length - 1];
        if (last.to - last.from + 1 > 2) break;
        const r = distToSeg(last.col, bands[bands.length - 2].col, rep);
        if (r.d > r.len * 0.35 + 6 && r.len > 10) break;
        bands.pop();
      }
      break;
    }
  }
  // 末尾の帯が、それより外側の2つの帯の中間色なら除く（JPEGの色にじみなど）
  while (bands.length >= 3) {
    const last = bands[bands.length - 1];
    const prev = bands.slice(0, -1);
    let blend = false;
    for (let i = 0; i < prev.length && !blend; i++) for (let j = i + 1; j < prev.length && !blend; j++) {
      const r = distToSeg(last.col, prev[i].col, prev[j].col);
      if (r.len > 20 && r.t > 0.1 && r.t < 0.9 && r.d < r.len * 0.2 + 6) blend = true;
    }
    if (!blend) break;
    bands.pop();
  }
  // 塗りの帯が極端に小さい場合は1つ前に統合
  while (bands.length > 1 && bands[bands.length - 1].n < coreN * 0.01) {
    const last = bands.pop();
    bands[bands.length - 1].to = last.to;
  }
  if (globalThis.DEBUG) console.log('bands', bands.map((b) => [b.from, b.to, labHex(b.col), b.n]));
  const fillBand = bands[bands.length - 1];
  let strokeBands = bands.slice(0, -1);
  const width = (b) => b.to - b.from + 1 + b.extra;
  if (strokeBands.length > 2) {
    const outerW = strokeBands.slice(0, -1).reduce((s, b) => s + width(b), 0);
    const outerCol = strokeBands[strokeBands.length - 2].col;
    strokeBands = [{ from: 1, to: 1, extra: outerW - 1, col: outerCol }, strokeBands[strokeBands.length - 1]];
  }
  const strokes = [{ enabled: false, color: '#ffffff', width: 4 }, { enabled: false, color: '#000000', width: 4 }];
  let strokeTotal = 0;
  if (strokeBands.length === 1) {
    const w0 = width(strokeBands[0]);
    strokes[0] = { enabled: true, color: labHex(strokeBands[0].col), width: Math.round(w0 * 2) / 2 };
    strokeTotal = w0;
  } else if (strokeBands.length === 2) {
    const wo = width(strokeBands[0]), wi = width(strokeBands[1]);
    strokes[0] = { enabled: true, color: labHex(strokeBands[1].col), width: Math.round(wi * 2) / 2 };
    strokes[1] = { enabled: true, color: labHex(strokeBands[0].col), width: Math.round(wo * 2) / 2 };
    strokeTotal = wo + wi;
  }
  // 縁取りに見えるものが、外へ向かって背景色に近づいていく場合は「ぼかした光彩（ずれ0の影）」とみなす
  if (!shadow && strokeBands.length) {
    const binCol = (b) => { const p = prof.find((q) => q.b === b); return p ? p.col : null; };
    let glow = false, core = null;
    if (strokeBands.length === 2) {
      const inner = strokeBands[1].col, outer = strokeBands[0].col;
      const r = distToSeg(outer, inner, bgLab);
      if (r.t > 0.15 && r.t < 0.85 && r.d < r.len * 0.25 + 5) { glow = true; core = inner; }
    } else {
      const bd = strokeBands[0];
      const cOut = binCol(bd.from), cIn = binCol(bd.to);
      if (cOut && cIn && bd.to - bd.from >= 3 && dE(cOut, cIn) > 20 && dE(cOut, bgLab) < dE(cIn, bgLab) - 15) { glow = true; core = cIn; }
    }
    if (glow) {
      const col = [0, 1, 2].map((c) => bgLab[c] + 2.2 * (core[c] - bgLab[c]));
      col[0] = Math.max(0, Math.min(100, col[0]));
      shadow = { enabled: true, color: labHex(col), dx: 0, dy: 0, blur: Math.round(strokeTotal * 2) / 2 };
      strokes[0].enabled = false; strokes[1].enabled = false;
    }
  }

  // 光彩の救済：輪郭がくっきりした色の塊が別にあり、帯の解析で選んだ塗りの輪郭がぼやけている場合は、
  // くっきりした塊を文字、その周りのぼやけた色を光彩（ずれ0の影）とみなす
  let glowK = -1;
  {
    const grad = new Float32Array(N);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = (lab[(i - w + 1) * 3] + 2 * lab[(i + 1) * 3] + lab[(i + w + 1) * 3]) - (lab[(i - w - 1) * 3] + 2 * lab[(i - 1) * 3] + lab[(i + w - 1) * 3]);
      const gy = (lab[(i + w - 1) * 3] + 2 * lab[(i + w) * 3] + lab[(i + w + 1) * 3]) - (lab[(i - w - 1) * 3] + 2 * lab[(i - w) * 3] + lab[(i - w + 1) * 3]);
      grad[i] = Math.hypot(gx, gy) / 8;
    }
    // 背景側の色に分類された文字（光彩に囲まれた部分）も候補に含める
    const inside = new Uint8Array(N);
    let fgN = 0; for (let i = 0; i < N; i++) { inside[i] = fg[i] || Emask[i] ? 1 : 0; fgN += inside[i]; }
    const cnt = new Float64Array(K);
    for (let i = 0; i < N; i++) if (inside[i]) cnt[labels[i]]++;
    const sharp = [];
    for (let k = 0; k < K; k++) {
      const c = { k, count: cnt[k], lab: centers[k] };
      if (c.count < fgN * 0.02) continue;
      let sg = 0, n = 0;
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
        const i = y * w + x;
        if (labels[i] !== c.k || !inside[i]) continue;
        if (labels[i - 1] !== c.k || labels[i + 1] !== c.k || labels[i - w] !== c.k || labels[i + w] !== c.k) {
          // 境界の外側1画素の勾配も見る（アンチエイリアスの画素が別の塊になるため）
          sg += Math.max(grad[i], grad[i - 1], grad[i + 1], grad[i - w], grad[i + w]); n++;
        }
      }
      if (n) sharp.push({ k: c.k, s: sg / n, lab: c.lab, n: c.count });
    }
    // 外側からの深さ（光彩の内側にある文字は深い）
    const dIn = edt(inside, w, h);
    for (const c of sharp) {
      let sd = 0, n = 0;
      for (let i = 0; i < N; i++) if (inside[i] && labels[i] === c.k) { sd += Math.sqrt(dIn[i]); n++; }
      c.depth = n ? sd / n : 0;
    }
    sharp.sort((a, b) => b.s - a.s);
    const near = (col) => sharp.reduce((b, c) => (!b || dE(c.lab, col) < dE(b.lab, col) ? c : b), null);
    const fb = near(fillBand.col);
    if (globalThis.DEBUG) console.log('sharp', JSON.stringify(sharp.map((x) => [labHex(x.lab), x.s.toFixed(1), x.n, x.depth.toFixed(1)])), fb && labHex(fb.lab));
    if ((!shadow || softHalo) && sharp.length >= 2 && fb && sharp[0].k !== fb.k && sharp[0].s > fb.s * 1.25
      && (strokeBands.length === 0 || sharp[0].depth > fb.depth * 1.2)) {
      glowK = sharp[0].k;
      var glowCols = sharp.filter((c) => c.k !== sharp[0].k && !isBg[c.k] && dE(c.lab, sharp[0].lab) > 20).map((c) => c.lab);
    }
  }

  // 文字の形（縁取りの内側）
  const G = new Uint8Array(N);
  const thr2 = (strokeTotal + (strokeTotal > 0 ? 0.5 : 0)) ** 2;
  let gx0 = w, gy0 = h, gx1 = -1, gy1 = -1;
  // 縁取りや背景の色に近い画素（字画の穴など）は文字の形から除く
  const excl = [...strokeBands.map((b) => b.col), bgLab].filter((c) => dE(c, fillBand.col) > 25);
  for (let i = 0; i < N; i++) {
    if (glowK >= 0 ? labels[i] === glowK && fg[i] : core[i] && dist[i] > thr2) {
      const p = [lab[i * 3], lab[i * 3 + 1], lab[i * 3 + 2]];
      if (glowK < 0 && excl.some((c) => dE(p, c) < 18)) continue;
      G[i] = 1;
      const x = i % w, y = (i / w) | 0;
      if (x < gx0) gx0 = x; if (x > gx1) gx1 = x; if (y < gy0) gy0 = y; if (y > gy1) gy1 = y;
    }
  }
  if (glowK >= 0) {
    // 光彩の内側にある、光彩の色から離れた色の画素を文字とする（背景と同じ系統の色の文字も含める）
    G.fill(0);
    const cand = new Uint8Array(N);
    for (let i = 0; i < N; i++) {
      if (conn[i] && !fg[i]) continue;
      const p = [lab[i * 3], lab[i * 3 + 1], lab[i * 3 + 2]];
      if (glowCols.every((c) => dE(p, c) > 24)) cand[i] = 1;
    }
    // 外側の背景に接している塊は背景の一部なので除く
    const seen = new Uint8Array(N), q = new Int32Array(N);
    for (let st = 0; st < N; st++) {
      if (!cand[st] || seen[st]) continue;
      let qt = 0, qh = 0, touch = 0;
      seen[st] = 1; q[qt++] = st;
      while (qh < qt) {
        const i = q[qh++], x = i % w, y = (i / w) | 0;
        const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
        if (x === 0 || y === 0 || x === w - 1 || y === h - 1) touch++;
        for (const j of nb) {
          if (j < 0) continue;
          if (conn[j] && !fg[j] && !cand[j]) touch++;
          if (cand[j] && !seen[j]) { seen[j] = 1; q[qt++] = j; }
        }
      }
      if (touch <= Math.max(2, qt * 0.02)) for (let k = 0; k < qt; k++) G[q[k]] = 1;
    }
    gx0 = w; gy0 = h; gx1 = -1; gy1 = -1;
    for (let i = 0; i < N; i++) if (G[i]) {
      const x = i % w, y = (i / w) | 0;
      if (x < gx0) gx0 = x; if (x > gx1) gx1 = x; if (y < gy0) gy0 = y; if (y > gy1) gy1 = y;
    }
  }
  if (gx1 < 0) throw new Error('文字の形をうまく取れなかった。範囲を調整して、もう一度試して。');
  const gbox = { x0: gx0, y0: gy0, x1: gx1 + 1, y1: gy1 + 1 };
  const lines = findLines(G, w, h, dir);

  // 塗り
  const fillFrom = fillBand.from + (width(fillBand) >= 3 ? 1 : 0);
  const samples = [];
  const f2 = fillFrom * fillFrom;
  const fillIdx = [];
  const fTo2 = (fillBand.to + 0.5) ** 2;
  if (glowK >= 0) for (let i = 0; i < N; i++) { if (G[i]) fillIdx.push(i); }
  else for (let i = 0; i < N; i++) if (core[i] && dist[i] >= f2 - 0.01 && dist[i] <= fTo2 && G[i]) fillIdx.push(i);
  if (glowK >= 0) {
    // 光彩の色と広がり：文字のすぐ外側の色と、外側の輪郭までの距離
    const invG = G.map((v) => (v ? 0 : 1));
    const dG = edt(invG, w, h);
    const Ls = [], As = [], Bs = [], ext = [];
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      if (!fg[i] || G[i]) continue;
      const d = Math.sqrt(dG[i]);
      if (d >= 2 && d <= 4) { Ls.push(lab[i * 3]); As.push(lab[i * 3 + 1]); Bs.push(lab[i * 3 + 2]); }
      if (conn[i - 1] || conn[i + 1] || conn[i - w] || conn[i + w]) ext.push(d);
    }
    if (Ls.length) {
      const e = Math.max(2, median(ext));
      shadow = { enabled: true, color: labHex([median(Ls), median(As), median(Bs)]), dx: 0, dy: 0, blur: Math.round(e * 3) / 2, strength: 5 };
      strokes[0].enabled = false; strokes[1].enabled = false;
    }
  }
  const stp = Math.max(1, Math.floor(fillIdx.length / 20000));
  for (let j = 0; j < fillIdx.length; j += stp) {
    const i = fillIdx[j];
    samples.push({ x: i % w, y: (i / w) | 0, lab: [lab[i * 3], lab[i * 3 + 1], lab[i * 3 + 2]], rgb: [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]] });
  }
  const fill = samples.length ? analyzeFill(samples, lines, dir, gbox) : { type: 'solid', color: labHex(fillBand.col), color2: labHex(fillBand.col), angle: 90, scope: 'block' };

  // 消去用マスク：外周につながる背景以外すべて
  const erase = new Uint8Array(N);
  for (let i = 0; i < N; i++) erase[i] = conn[i] && !(softHalo && softHalo[i]) ? 0 : 1;
  if (glowK >= 0 && shadow) {
    // 光彩のときは、文字の形を光彩の広がりだけ広げた範囲を消す
    const e2 = dilate(G, w, h, shadow.blur / 2 + 4);
    for (let i = 0; i < N; i++) erase[i] = e2[i];
  }

  return {
    // 縁取りやはっきりした影が見つかった＝色の解析が文字の構造をとらえている
    structured: strokes.some((t) => t.enabled) || (!!shadowHit && glowK < 0),
    img, w, h, dir, G, gbox, lines, fill, strokes, shadow, fillIsBg,
    bg: labHex(bgLab), strokeTotal, erase,
  };
}

// ---------- 文字認識用の画像 ----------
export function makeOcrCanvas(res, target = 56) {
  const { w, h, G, lines, dir } = res;
  const thick = lines.length ? median(lines.map((l) => l.c1 - l.c0)) : Math.min(w, h);
  const scale = Math.max(0.3, Math.min(5, target / Math.max(1, thick)));
  const pad = 30;
  const src = document.createElement('canvas');
  src.width = w; src.height = h;
  const sctx = src.getContext('2d');
  const id = sctx.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    const v = G[i] ? 0 : 255;
    id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = v; id.data[i * 4 + 3] = 255;
  }
  sctx.putImageData(id, 0, 0);
  const c = document.createElement('canvas');
  c.width = Math.round(w * scale) + pad * 2;
  c.height = Math.round(h * scale) + pad * 2;
  const ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(src, pad, pad, Math.round(w * scale), Math.round(h * scale));
  return c;
}

// ---------- 元の文字を消す（Push-Pull 法による穴埋め） ----------
export function inpaint(img, mask, grow = 2) {
  const { width: w, height: h, data } = img;
  const m = dilate(mask, w, h, grow);
  let levels = [];
  let cw = w, ch = h;
  let col = new Float32Array(w * h * 3), wt = new Float32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (!m[i]) { wt[i] = 1; col[i * 3] = data[i * 4]; col[i * 3 + 1] = data[i * 4 + 1]; col[i * 3 + 2] = data[i * 4 + 2]; }
  }
  levels.push({ w: cw, h: ch, col, wt });
  while (cw > 1 || ch > 1) {
    const nw = Math.max(1, Math.ceil(cw / 2)), nh = Math.max(1, Math.ceil(ch / 2));
    const ncol = new Float32Array(nw * nh * 3), nwt = new Float32Array(nw * nh);
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
      const i = y * cw + x, j = (y >> 1) * nw + (x >> 1);
      const a = wt[i];
      if (!a) continue;
      nwt[j] += a;
      ncol[j * 3] += col[i * 3] * a; ncol[j * 3 + 1] += col[i * 3 + 1] * a; ncol[j * 3 + 2] += col[i * 3 + 2] * a;
    }
    for (let j = 0; j < nw * nh; j++) {
      if (nwt[j] > 0) { ncol[j * 3] /= nwt[j]; ncol[j * 3 + 1] /= nwt[j]; ncol[j * 3 + 2] /= nwt[j]; nwt[j] = Math.min(1, nwt[j]); }
    }
    cw = nw; ch = nh; col = ncol; wt = nwt;
    levels.push({ w: cw, h: ch, col, wt });
  }
  for (let l = levels.length - 2; l >= 0; l--) {
    const F = levels[l], C = levels[l + 1];
    for (let y = 0; y < F.h; y++) for (let x = 0; x < F.w; x++) {
      const i = y * F.w + x;
      const a = F.wt[i];
      if (a >= 1) continue;
      // 双線形補間で粗い段から色を取る
      const fx = Math.min(C.w - 1, Math.max(0, (x + 0.5) / 2 - 0.5)), fy = Math.min(C.h - 1, Math.max(0, (y + 0.5) / 2 - 0.5));
      const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(C.w - 1, x0 + 1), y1 = Math.min(C.h - 1, y0 + 1);
      const tx = fx - x0, ty = fy - y0;
      for (let c = 0; c < 3; c++) {
        const v = (C.col[(y0 * C.w + x0) * 3 + c] * (1 - tx) + C.col[(y0 * C.w + x1) * 3 + c] * tx) * (1 - ty)
          + (C.col[(y1 * C.w + x0) * 3 + c] * (1 - tx) + C.col[(y1 * C.w + x1) * 3 + c] * tx) * ty;
        F.col[i * 3 + c] = F.col[i * 3 + c] * a + v * (1 - a);
      }
      F.wt[i] = 1;
    }
  }
  const out = new ImageData(w, h);
  const L0 = levels[0];
  for (let i = 0; i < w * h; i++) {
    if (m[i]) {
      out.data[i * 4] = L0.col[i * 3]; out.data[i * 4 + 1] = L0.col[i * 3 + 1]; out.data[i * 4 + 2] = L0.col[i * 3 + 2];
    } else {
      out.data[i * 4] = data[i * 4]; out.data[i * 4 + 1] = data[i * 4 + 1]; out.data[i * 4 + 2] = data[i * 4 + 2];
    }
    out.data[i * 4 + 3] = 255;
  }
  return out;
}

// 描画範囲 box（解析時と同じ座標系）の両端の色
export function gradientEndpoints(model, box) {
  const { ux, uy } = model;
  const cx = (box.x0 + box.x1) / 2, cy = (box.y0 + box.y1) / 2;
  const L = (Math.abs((box.x1 - box.x0) * ux) + Math.abs((box.y1 - box.y0) * uy)) / 2;
  const pc = cx * ux + cy * uy;
  const at = (p) => '#' + [0, 1, 2].map((c) => Math.max(0, Math.min(255, Math.round(model.m[c] + model.k[c] * p))).toString(16).padStart(2, '0')).join('');
  return [at(pc - L), at(pc + L)];
}

// ---------- 局所的な明暗による文字の形（色の解析が崩れた場合の候補） ----------
// 周囲より明るい画素（明るい文字）と、周囲より暗い画素（暗い文字）の2つのマスクを返す
export function localContrastMasks(img, dir = 'h') {
  const { width: w, height: h, data } = img;
  const N = w * h;
  const L = new Float64Array(N);
  for (let i = 0; i < N; i++) L[i] = rgb2lab(data[i * 4], data[i * 4 + 1], data[i * 4 + 2])[0];
  // 積分画像で局所平均と標準偏差を求める
  const S = new Float64Array((w + 1) * (h + 1)), S2 = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let rs = 0, rs2 = 0;
    for (let x = 0; x < w; x++) {
      const v = L[y * w + x];
      rs += v; rs2 += v * v;
      S[(y + 1) * (w + 1) + x + 1] = S[y * (w + 1) + x + 1] + rs;
      S2[(y + 1) * (w + 1) + x + 1] = S2[y * (w + 1) + x + 1] + rs2;
    }
  }
  const r = Math.max(7, Math.min(40, Math.round(Math.min(w, h) * 0.18)));
  const bright = new Uint8Array(N), dark = new Uint8Array(N);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1), y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    const n = (x1 - x0) * (y1 - y0);
    const s = S[y1 * (w + 1) + x1] - S[y0 * (w + 1) + x1] - S[y1 * (w + 1) + x0] + S[y0 * (w + 1) + x0];
    const s2 = S2[y1 * (w + 1) + x1] - S2[y0 * (w + 1) + x1] - S2[y1 * (w + 1) + x0] + S2[y0 * (w + 1) + x0];
    const m = s / n, sd = Math.sqrt(Math.max(0, s2 / n - m * m));
    const t = Math.max(6, sd * 0.5);
    const v = L[y * w + x];
    if (v > m + t) bright[y * w + x] = 1;
    else if (v < m - t) dark[y * w + x] = 1;
  }
  return [cleanMask(bright, w, h, dir), cleanMask(dark, w, h, dir)];
}

// 小さな点と、範囲の端に接する塊を除く
function cleanMask(M, w, h, dir) {
  const N = w * h;
  const seen = new Uint8Array(N), q = new Int32Array(N);
  let total = 0; for (let i = 0; i < N; i++) total += M[i];
  const minA = Math.max(6, total * 0.002);
  const comps = [];
  for (let st = 0; st < N; st++) {
    if (!M[st] || seen[st]) continue;
    let qh = 0, qt = 0, edge = false, x0 = w, x1 = 0, y0 = h, y1 = 0;
    seen[st] = 1; q[qt++] = st;
    while (qh < qt) {
      const i = q[qh++], x = i % w, y = (i / w) | 0;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) edge = true;
      const nb = [x > 0 ? i - 1 : -1, x < w - 1 ? i + 1 : -1, y > 0 ? i - w : -1, y < h - 1 ? i + w : -1];
      for (const j of nb) if (j >= 0 && M[j] && !seen[j]) { seen[j] = 1; q[qt++] = j; }
    }
    if (!edge && qt >= minA) comps.push({ px: q.slice(0, qt), n: qt, x0, x1, y0, y1 });
  }
  // 大きな塊が並ぶ帯（縦書きなら列の左右、横書きなら行の上下）から外れた小さな塊は、背景の点とみなして除く
  const out = new Uint8Array(N);
  if (!comps.length) return out;
  const big = Math.max(...comps.map((c) => c.n));
  const main = comps.filter((c) => c.n >= big * 0.12);
  const v = dir === 'v';
  const b0 = Math.min(...main.map((c) => (v ? c.x0 : c.y0))), b1 = Math.max(...main.map((c) => (v ? c.x1 : c.y1)));
  const m = (b1 - b0) * 0.08;
  for (const c of comps) {
    const c0 = v ? c.x0 : c.y0, c1 = v ? c.x1 : c.y1;
    const inside = c0 >= b0 - m && c1 <= b1 + m;
    if (c.n >= big * 0.12 || (inside && c.n >= big * 0.01)) for (const i of c.px) out[i] = 1;
  }
  return out;
}

// 別の文字の形 G で、行・外接矩形・塗り・光彩を計算し直す
export function refineWithMask(res, G) {
  const { w, h, img, dir } = res;
  const N = w * h, data = img.data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  const samples = [];
  const idx = [];
  for (let i = 0; i < N; i++) if (G[i]) idx.push(i);
  const stp = Math.max(1, Math.floor(idx.length / 20000));
  for (const i of idx) { const x = i % w, y = (i / w) | 0; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  // 塗り：文字の内側（輪郭から1画素以上内側）の画素
  const dIn = edt(G, w, h);
  for (let j = 0; j < idx.length; j += stp) {
    const i = idx[j];
    if (dIn[i] < 2 && idx.length > 400) continue;
    samples.push({ x: i % w, y: (i / w) | 0, lab: rgb2lab(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]), rgb: [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]] });
  }
  const gbox = { x0, y0, x1: x1 + 1, y1: y1 + 1 };
  const lines = findLines(G, w, h, dir);
  const fill = samples.length ? analyzeFill(samples, lines, dir, gbox) : res.fill;
  // 光彩：文字のすぐ外側と、離れた位置の色の差
  const inv = G.map((v) => (v ? 0 : 1));
  const dOut = edt(inv, w, h);
  const thick = Math.max(2, median(Array.from(idx.filter((_, k) => k % 3 === 0), (i) => Math.sqrt(dIn[i]))) * 2);
  const R = Math.max(8, Math.min(80, Math.round(thick * 4)));
  const nearC = [[], [], []], farC = [[], [], []];
  // 離れた位置の色：範囲選択の外周（文字から十分離れた画素）
  const ringW = 3;
  for (let i = 0; i < N; i++) {
    if (G[i]) continue;
    const d = Math.sqrt(dOut[i]);
    const x = i % w, y = (i / w) | 0;
    const l = rgb2lab(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]);
    if (d >= 3 && d <= 6) for (let c = 0; c < 3; c++) nearC[c].push(l[c]);
    else if ((x < ringW || y < ringW || x >= w - ringW || y >= h - ringW) && d > thick) for (let c = 0; c < 3; c++) farC[c].push(l[c]);
  }
  let shadow = res.shadow;
  if (nearC[0].length && farC[0].length) {
    const nc = nearC.map(median), fc = farC.map(median);
    if (dE(nc, fc) > 18) {
      // 光彩の広がり：近い色が続く距離
      let reach = R;
      for (let d = 3; d <= R; d++) {
        const ring = [[], [], []];
        for (let i = 0; i < N; i += 2) if (!G[i] && Math.round(Math.sqrt(dOut[i])) === d) { const l = rgb2lab(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]); for (let c = 0; c < 3; c++) ring[c].push(l[c]); }
        if (ring[0].length && dE(ring.map(median), fc) < dE(nc, fc) * 0.5) { reach = d; break; }
      }
      shadow = { enabled: true, color: labHex(nc), dx: 0, dy: 0, blur: Math.max(2, reach * 3), strength: 5, reach };
    }
  }
  const strokes = res.strokes.map((s) => ({ ...s, enabled: false }));
  // 消す範囲：光彩がはっきり見える距離まで
  const erase = dilate(G, w, h, (shadow && shadow.enabled ? (shadow.reach || shadow.blur / 2) : 0) + 4);
  return { ...res, G, gbox, lines, fill, shadow, strokes, strokeTotal: 0, erase };
}


// ---------- 文字単位の区切り（縦書き・横書き共通） ----------
// 列（行）を文字ごとのセルに分ける。各セルは {a0, a1, c0, c1}（a：文字の並ぶ方向、c：幅方向）
export function segmentCells(res, line) {
  const { w, G } = res;
  const v = res.dir === 'v';
  const at = (a, c) => G[v ? a * w + c : c * w + a];
  const minInk = Math.max(2, (line.c1 - line.c0) * 0.05);
  const runs = [];
  let s = -1, r0 = Infinity, r1 = -1;
  for (let a = line.a0; a <= line.a1; a++) {
    let on = false;
    if (a < line.a1) {
      let cnt = 0, l0 = Infinity, l1 = -1;
      for (let c = line.c0; c < line.c1; c++) if (at(a, c)) { cnt++; if (c < l0) l0 = c; if (c > l1) l1 = c; }
      if (cnt >= minInk) { on = true; if (l0 < r0) r0 = l0; if (l1 > r1) r1 = l1; }
    }
    if (on && s < 0) s = a;
    if (!on && s >= 0) { runs.push({ a0: s, a1: a, c0: r0, c1: r1 + 1 }); s = -1; r0 = Infinity; r1 = -1; }
  }
  const n = runs.length;
  if (!n) return [];
  // 動的計画法：各文字が正方形に近く、文字の中に大きなすき間がない区切り方を選ぶ
  const best = new Float64Array(n + 1).fill(Infinity), from = new Int32Array(n + 1);
  best[0] = 0;
  for (let j = 1; j <= n; j++) {
    let c0 = Infinity, c1 = -1, maxGap = 0;
    for (let i = j - 1; i >= 0; i--) {
      c0 = Math.min(c0, runs[i].c0); c1 = Math.max(c1, runs[i].c1);
      if (i < j - 1) maxGap = Math.max(maxGap, runs[i + 1].a0 - runs[i].a1);
      const len = runs[j - 1].a1 - runs[i].a0, wid = Math.max(1, c1 - c0);
      if (len > wid * 1.6) break;
      const cost = Math.log(Math.max(len, 1) / wid) ** 2 + (maxGap > wid * 0.4 ? 2 : 0) + 0.02;
      if (best[i] + cost < best[j]) { best[j] = best[i] + cost; from[j] = i; }
    }
    if (!isFinite(best[j])) { best[j] = best[j - 1] + 1; from[j] = j - 1; }
  }
  const cells = [];
  for (let j = n; j > 0; j = from[j]) {
    const seg = runs.slice(from[j], j);
    cells.unshift({ a0: seg[0].a0, a1: seg[seg.length - 1].a1, c0: Math.min(...seg.map((r) => r.c0)), c1: Math.max(...seg.map((r) => r.c1)) });
  }
  return cells;
}

// 文字の大きさが変わるところで、列（行）を分ける
export function splitBySize(res) {
  const out = [];
  for (const line of res.lines) {
    const cells = segmentCells(res, line);
    if (cells.length < 2) { out.push({ line, cells }); continue; }
    const size = cells.map((c) => Math.max(c.a1 - c.a0, c.c1 - c.c0));
    const med = (arr) => { const a = [...arr].sort((x, y) => x - y); return a[a.length >> 1]; };
    // 小さい文字（っ・、など）は前後の文字の大きさに合わせる
    const normal = size.map((sz, i) => {
      const nb = size.slice(Math.max(0, i - 2), i + 3);
      return sz >= med(nb) * 0.65;
    });
    // 境界の前後それぞれ3文字（通常の大きさの文字）の大きさの中央値を比べ、1.45倍以上違う所で分ける
    const groups = [];
    const nIdx = size.map((_, i) => i).filter((i) => normal[i]);
    const cuts = [];
    for (let k = 3; k <= nIdx.length - 3; k++) {
      const before = nIdx.slice(Math.max(0, k - 3), k).map((i) => size[i]);
      const after = nIdx.slice(k, k + 3).map((i) => size[i]);
      const r = med(after) / med(before);
      const q = Math.max(r, 1 / r);
      if (q >= 1.5) cuts.push({ k, q });
    }
    // 近い候補のうち最も差が大きいものだけを残す
    const keep = [];
    for (const c of cuts) {
      const last = keep[keep.length - 1];
      if (last && c.k - last.k < 3) { if (c.q > last.q) keep[keep.length - 1] = c; }
      else keep.push(c);
    }
    let start = 0;
    for (const c of keep) {
      const at = nIdx[c.k]; // この通常の文字から新しい部分
      groups.push({ idx: Array.from({ length: at - start }, (_, j) => start + j) });
      start = at;
    }
    groups.push({ idx: Array.from({ length: cells.length - start }, (_, j) => start + j) });
    for (const g of groups) {
      const cs = g.idx.map((k) => cells[k]);
      out.push({
        line: { a0: cs[0].a0, a1: cs[cs.length - 1].a1, c0: Math.min(...cs.map((c) => c.c0)), c1: Math.max(...cs.map((c) => c.c1)) },
        cells: cs,
      });
    }
  }
  return out;
}

// 部分（1つの列・行）だけを対象にした解析結果を作る（塗りもその部分で読み直す）
export function subResult(res, line) {
  const { w, img, G, dir } = res;
  const v = dir === 'v';
  const box = v ? { x0: line.c0, x1: line.c1, y0: line.a0, y1: line.a1 } : { x0: line.a0, x1: line.a1, y0: line.c0, y1: line.c1 };
  const data = img.data;
  const samples = [];
  const dIn = edt(G, w, res.h);
  const idx = [];
  for (let y = box.y0; y < box.y1; y++) for (let x = box.x0; x < box.x1; x++) { const i = y * w + x; if (G[i]) idx.push(i); }
  const stp = Math.max(1, Math.floor(idx.length / 20000));
  for (let j = 0; j < idx.length; j += stp) {
    const i = idx[j];
    if (dIn[i] < 2 && idx.length > 400) continue;
    samples.push({ x: i % w, y: (i / w) | 0, lab: rgb2lab(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]), rgb: [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]] });
  }
  const fill = samples.length > 20 && !res.strokeTotal ? analyzeFill(samples, [line], dir, box) : res.fill;
  return { ...res, lines: [line], gbox: box, fill };
}

// 文字の形 G の内側の画素から塗りを読み直す
export function maskFill(res, G) {
  const { w, h, img, dir } = res;
  const data = img.data, N = w * h;
  const dIn = edt(G, w, h);
  const idx = [];
  for (let i = 0; i < N; i++) if (G[i]) idx.push(i);
  if (idx.length < 20) return res.fill;
  const deep = idx.filter((i) => dIn[i] >= 4);
  const use = deep.length > 50 ? deep : idx;
  const stp = Math.max(1, Math.floor(use.length / 20000));
  const samples = [];
  let x0 = w, y0 = h, x1 = 0, y1 = 0;
  for (let j = 0; j < use.length; j += stp) {
    const i = use[j], x = i % w, y = (i / w) | 0;
    if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    samples.push({ x, y, lab: rgb2lab(data[i * 4], data[i * 4 + 1], data[i * 4 + 2]), rgb: [data[i * 4], data[i * 4 + 1], data[i * 4 + 2]] });
  }
  return analyzeFill(samples, findLines(G, w, h, dir), dir, { x0, y0, x1: x1 + 1, y1: y1 + 1 });
}

// 文字の形 G の輪郭のくっきり具合（輪郭上の明るさの勾配の平均）
export function edgeSharpness(res, G) {
  const { w, h, img } = res;
  const d = img.data;
  const L = (i) => 0.299 * d[i * 4] + 0.587 * d[i * 4 + 1] + 0.114 * d[i * 4 + 2];
  let s = 0, n = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    if (!G[i] || (G[i - 1] && G[i + 1] && G[i - w] && G[i + w])) continue;
    s += Math.hypot(L(i + 1) - L(i - 1), L(i + w) - L(i - w)); n++;
  }
  return n ? s / n : 0;
}
