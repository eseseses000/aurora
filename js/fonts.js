// フォント候補の検出・判定・寸法合わせ
import { layoutGlyphs, renderLayer, inkBBox, textLines } from './render.js';

// families は上から順に試す（iPhone／Mac の名前、PostScript名など）
export const FONT_DEFS = [
  { id: 'hkg-w3', label: 'ヒラギノ角ゴシック W3', cat: 'ゴシック', families: ['Hiragino Sans', 'HiraginoSans-W3'], weight: 300 },
  { id: 'hkg-w4', label: 'ヒラギノ角ゴシック W4', cat: 'ゴシック', families: ['Hiragino Sans', 'HiraginoSans-W4'], weight: 400 },
  { id: 'hkg-w5', label: 'ヒラギノ角ゴシック W5', cat: 'ゴシック', families: ['Hiragino Sans', 'HiraginoSans-W5'], weight: 500 },
  { id: 'hkg-w6', label: 'ヒラギノ角ゴシック W6', cat: 'ゴシック', families: ['Hiragino Sans', 'HiraginoSans-W6'], weight: 600 },
  { id: 'hkg-w7', label: 'ヒラギノ角ゴシック W7', cat: 'ゴシック', families: ['Hiragino Sans', 'HiraginoSans-W7'], weight: 700 },
  { id: 'hkg-w8', label: 'ヒラギノ角ゴシック W8', cat: 'ゴシック', families: ['Hiragino Sans', 'HiraginoSans-W8'], weight: 800 },
  { id: 'hkg-w9', label: 'ヒラギノ角ゴシック W9', cat: 'ゴシック', families: ['Hiragino Sans', 'HiraginoSans-W9'], weight: 900 },
  { id: 'hmin-w3', label: 'ヒラギノ明朝 ProN W3', cat: '明朝', families: ['Hiragino Mincho ProN', 'HiraMinProN-W3'], weight: 300 },
  { id: 'hmin-w6', label: 'ヒラギノ明朝 ProN W6', cat: '明朝', families: ['Hiragino Mincho ProN', 'HiraMinProN-W6'], weight: 600 },
  { id: 'hmaru-w4', label: 'ヒラギノ丸ゴ ProN W4', cat: '丸ゴシック', families: ['Hiragino Maru Gothic ProN', 'HiraMaruProN-W4'], weight: 400 },
  { id: 'tsukushi-r', label: '筑紫A丸ゴシック レギュラー', cat: '丸ゴシック', families: ['Tsukushi A Round Gothic', 'TsukushiAMaruGothic-Regular'], weight: 400 },
  { id: 'tsukushi-b', label: '筑紫A丸ゴシック ボールド', cat: '丸ゴシック', families: ['Tsukushi A Round Gothic', 'TsukushiAMaruGothic-Bold'], weight: 700 },
  { id: 'toppan-r', label: '凸版文久明朝 レギュラー', cat: '明朝', families: ['Toppan Bunkyu Mincho', 'ToppanBunkyuMincho-Regular'], weight: 400 },
  { id: 'yugo-b', label: '游ゴシック体 ボールド', cat: 'ゴシック', families: ['YuGothic', 'Yu Gothic', 'YuGothic-Bold'], weight: 700 },
  // PC で動作確認するための候補（iPhone では通常見つからない）
  { id: 'pc-yugo-r', label: '游ゴシック レギュラー（PC）', cat: 'ゴシック', families: ['Yu Gothic', 'YuGothic'], weight: 400, pc: true },
  { id: 'pc-yumin', label: '游明朝（PC）', cat: '明朝', families: ['Yu Mincho', 'YuMincho'], weight: 400, pc: true },
  { id: 'pc-meiryo', label: 'メイリオ（PC）', cat: 'ゴシック', families: ['Meiryo'], weight: 400, pc: true },
  { id: 'pc-nsans-r', label: 'Noto Sans JP Regular（PC）', cat: 'ゴシック', families: ['Noto Sans JP', 'Noto Sans CJK JP'], weight: 400, pc: true },
  { id: 'pc-nsans-b', label: 'Noto Sans JP Bold（PC）', cat: 'ゴシック', families: ['Noto Sans JP', 'Noto Sans CJK JP'], weight: 700, pc: true },
  { id: 'pc-nsans-k', label: 'Noto Sans JP Black（PC）', cat: 'ゴシック', families: ['Noto Sans JP', 'Noto Sans CJK JP'], weight: 900, pc: true },
  { id: 'pc-nserif-r', label: 'Noto Serif JP Regular（PC）', cat: '明朝', families: ['Noto Serif JP', 'Noto Serif CJK JP'], weight: 400, pc: true },
  { id: 'pc-nserif-b', label: 'Noto Serif JP Bold（PC）', cat: '明朝', families: ['Noto Serif JP', 'Noto Serif CJK JP'], weight: 700, pc: true },
];

// 欧文を含めておくと、和文のフォールバック先が同じフォントでも判別できる
// アプリに同梱しているフリーフォント（SIL Open Font License）
export const BUNDLED = [
  { file: 'DelaGothicOne-Regular.woff2', name: 'Dela Gothic One', label: 'Dela Gothic One', cat: 'ゴシック' },
  { file: 'MPLUS1p-Black.woff2', name: 'M PLUS 1p Black', label: 'M PLUS 1p Black', cat: 'ゴシック' },
  { file: 'ZenKakuGothicNew-Black.woff2', name: 'Zen Kaku Gothic New Black', label: 'Zen角ゴシックNew Black', cat: 'ゴシック' },
  { file: 'RocknRollOne-Regular.woff2', name: 'RocknRoll One', label: 'ロックンロール One', cat: 'ポップ' },
  { file: 'ShipporiMinchoB1-ExtraBold.woff2', name: 'Shippori Mincho B1 ExtraBold', label: 'しっぽり明朝B1 ExtraBold', cat: '明朝' },
  { file: 'ZenOldMincho-Black.woff2', name: 'Zen Old Mincho Black', label: 'Zenオールド明朝 Black', cat: '明朝' },
  { file: 'KaiseiDecol-Bold.woff2', name: 'Kaisei Decol Bold', label: '解星デコール Bold', cat: '明朝' },
  { file: 'ZenMaruGothic-Black.woff2', name: 'Zen Maru Gothic Black', label: 'Zen丸ゴシック Black', cat: '丸ゴシック' },
  { file: 'MPLUSRounded1c-ExtraBold.woff2', name: 'M PLUS Rounded 1c ExtraBold', label: 'M PLUS Rounded 1c ExtraBold', cat: '丸ゴシック' },
  { file: 'KiwiMaru-Medium.woff2', name: 'Kiwi Maru Medium', label: 'キウイ丸 Medium', cat: '丸ゴシック' },
  { file: 'RampartOne-Regular.woff2', name: 'Rampart One', label: 'ランパート One', cat: 'ポップ' },
  { file: 'MochiyPopOne-Regular.woff2', name: 'Mochiy Pop One', label: 'モッチーポップ One', cat: 'ポップ' },
  { file: 'HachiMaruPop-Regular.woff2', name: 'Hachi Maru Pop', label: 'はちまるポップ', cat: 'ポップ' },
  { file: 'ReggaeOne-Regular.woff2', name: 'Reggae One', label: 'レゲエ One', cat: 'ポップ' },
  { file: 'PottaOne-Regular.woff2', name: 'Potta One', label: 'ポッタ One', cat: 'ポップ' },
  { file: 'YuseiMagic-Regular.woff2', name: 'Yusei Magic', label: 'ユセイマジック', cat: '手書き' },
  { file: 'KleeOne-SemiBold.woff2', name: 'Klee One SemiBold', label: 'クレー One SemiBold', cat: '手書き' },
].map((b) => ({ ...b, id: 'b-' + b.file.replace('.woff2', ''), family: 'Aurora ' + b.name, weight: 400, bundled: true }));

const faces = new Map();
// 同梱フォントを登録する（読み込みはまだしない）
export function registerBundled() {
  if (!('FontFace' in window)) return;
  for (const b of BUNDLED) {
    if (faces.has(b.id)) continue;
    const ff = new FontFace(b.family, `url(${new URL('fonts/' + b.file, location.href).href})`, { weight: '400', style: 'normal' });
    document.fonts.add(ff);
    faces.set(b.id, ff);
  }
}
// 同梱フォントを読み込む（id を指定するとその1つだけ）
export async function loadBundled(id, onProgress) {
  registerBundled();
  const list = id ? [faces.get(id)].filter(Boolean) : [...faces.values()];
  let n = 0;
  await Promise.all(list.map((ff) => ff.load().catch((e) => console.error(e)).then(() => {
    n++; if (onProgress) onProgress(n, list.length);
  })));
}
export function bundledLoaded() {
  return [...faces.values()].every((ff) => ff.status === 'loaded');
}

const PROBE = 'mWwiIg永あア字';

function renderHash(font) {
  const c = document.createElement('canvas');
  c.width = 560; c.height = 64;
  const ctx = c.getContext('2d');
  ctx.font = font;
  ctx.textBaseline = 'middle';
  ctx.fillText(PROBE, 4, 32);
  const d = ctx.getImageData(0, 0, c.width, c.height).data;
  let h = 2166136261;
  for (let i = 3; i < d.length; i += 4) { h ^= d[i]; h = Math.imul(h, 16777619); }
  return (h >>> 0).toString(16);
}

// 端末で使えるフォントを調べる
export function detectFonts() {
  const avail = [];
  const seen = new Set();
  for (const def of FONT_DEFS) {
    const fbMono = renderHash(`${def.weight} 48px monospace`);
    const fbSerif = renderHash(`${def.weight} 48px serif`);
    for (const fam of def.families) {
      const a = renderHash(`${def.weight} 48px "${fam}", monospace`);
      const b = renderHash(`${def.weight} 48px "${fam}", serif`);
      if (a === b && a !== fbMono && a !== fbSerif) {
        if (seen.has(a)) break; // ウエイトが無く別のウエイトで代用された場合
        seen.add(a);
        avail.push({ ...def, family: fam });
        break;
      }
    }
  }
  return avail;
}

// ---------- 文字単位の形の比較 ----------
const NG = 40;
function normalizeMask(get, bw, bh) {
  // get(x,y) -> 0/1, (bw,bh) の範囲を NG×NG に面積平均で縮小
  const out = new Float32Array(NG * NG);
  const sub = 3;
  for (let j = 0; j < NG; j++) for (let i = 0; i < NG; i++) {
    let s = 0;
    for (let v = 0; v < sub; v++) for (let u = 0; u < sub; u++) {
      const x = Math.min(bw - 1, Math.floor(((i + (u + 0.5) / sub) / NG) * bw));
      const y = Math.min(bh - 1, Math.floor(((j + (v + 0.5) / sub) / NG) * bh));
      s += get(x, y);
    }
    out[j * NG + i] = s / (sub * sub);
  }
  // 軽くぼかして位置ずれを許容
  const b = new Float32Array(NG * NG);
  for (let j = 0; j < NG; j++) for (let i = 0; i < NG; i++) {
    let s = 0, n = 0;
    for (let v = -1; v <= 1; v++) for (let u = -1; u <= 1; u++) {
      const x = i + u, y = j + v;
      if (x >= 0 && y >= 0 && x < NG && y < NG) { s += out[y * NG + x]; n++; }
    }
    b[j * NG + i] = s / n;
  }
  return b;
}
function softIoU(a, b) {
  let mn = 0, mx = 0;
  for (let i = 0; i < a.length; i++) { mn += Math.min(a[i], b[i]); mx += Math.max(a[i], b[i]); }
  return mx ? mn / mx : 0;
}

const glyphCanvas = document.createElement('canvas');
glyphCanvas.width = 200; glyphCanvas.height = 200;
function glyphMask(ch, def, rot) {
  const ctx = glyphCanvas.getContext('2d', { willReadFrequently: true });
  ctx.clearRect(0, 0, 200, 200);
  ctx.save();
  ctx.font = `${def.weight} 128px "${def.family}", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.translate(100, 100);
  if (rot) ctx.rotate(Math.PI / 2);
  ctx.fillText(ch, 0, 0);
  ctx.restore();
  const bb = inkBBox(glyphCanvas, 100);
  if (!bb) return null;
  const d = ctx.getImageData(bb.x0, bb.y0, bb.x1 - bb.x0, bb.y1 - bb.y0).data;
  const bw = bb.x1 - bb.x0, bh = bb.y1 - bb.y0;
  return { m: normalizeMask((x, y) => (d[(y * bw + x) * 4 + 3] >= 128 ? 1 : 0), bw, bh), aspect: bw / bh, bw, bh };
}

const SKIP = /[\s、。，．・：；！？!?,.:;'"`ー－―…‥〜～（）「」『』【】〔〕［］｛｝〈〉《》＝=\-_~()[\]{}<>|｜]/;

// 観測した文字の形を1文字ずつに分ける
function cellsForLine(res, line, n) {
  const { w, G, dir } = res;
  const horiz = dir !== 'v';
  const len = line.a1 - line.a0;
  const proj = new Int32Array(len);
  for (let a = line.a0; a < line.a1; a++) for (let c = line.c0; c < line.c1; c++) {
    const i = horiz ? c * w + a : a * w + c;
    if (G[i]) proj[a - line.a0]++;
  }
  let runs = [];
  let s = -1;
  for (let i = 0; i <= len; i++) {
    const on = i < len && proj[i] > 0;
    if (on && s < 0) s = i;
    if (!on && s >= 0) { runs.push([s, i]); s = -1; }
  }
  if (runs.length > n) {
    while (runs.length > n) {
      let gi = 0, gmin = Infinity;
      for (let i = 0; i < runs.length - 1; i++) { const g = runs[i + 1][0] - runs[i][1]; if (g < gmin) { gmin = g; gi = i; } }
      runs.splice(gi, 2, [runs[gi][0], runs[gi + 1][1]]);
    }
  }
  if (runs.length !== n) {
    runs = [];
    for (let k = 0; k < n; k++) runs.push([Math.round((len * k) / n), Math.round((len * (k + 1)) / n)]);
  }
  return runs.map(([a0, a1]) => {
    // セル内のインクの外接矩形
    let x0 = Infinity, y0 = Infinity, x1 = -1, y1 = -1;
    for (let a = line.a0 + a0; a < line.a0 + a1; a++) for (let c = line.c0; c < line.c1; c++) {
      const x = horiz ? a : c, y = horiz ? c : a;
      if (G[y * w + x]) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    }
    if (x1 < 0) return null;
    const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
    return { m: normalizeMask((x, y) => G[(y0 + y) * w + x0 + x], bw, bh), aspect: bw / bh, bw, bh };
  });
}

// フォント候補の順位付け
export function rankFonts(res, text, fonts) {
  const tl = textLines(text).map((s) => s.trim()).filter((s) => s.length);
  const lines = res.lines;
  const pairs = [];
  for (let i = 0; i < Math.min(tl.length, lines.length); i++) {
    const chars = [...tl[i]];
    const cells = cellsForLine(res, lines[i], chars.length);
    chars.forEach((ch, k) => {
      if (SKIP.test(ch) || !cells[k] || cells[k].bw < 4 || cells[k].bh < 4) return;
      pairs.push({ ch, obs: cells[k] });
    });
  }
  const use = pairs.slice(0, 18);
  const scores = fonts.map((def) => {
    if (!use.length) return { def, score: 0 };
    let s = 0;
    use.forEach((p) => {
      const g = glyphMask(p.ch, def, false);
      if (!g) return;
      const iou = softIoU(g.m, p.obs.m);
      const ar = Math.abs(Math.log(g.aspect / p.obs.aspect));
      s += iou - ar * 0.15;
    });
    // 端末のフォントをわずかに優先する（同梱の装飾的なフォントが僅差で選ばれるのを避ける）
    return { def, score: s / use.length + (def.bundled ? 0 : 0.015) };
  });
  scores.sort((a, b) => b.score - a.score);
  return scores;
}

// ---------- 寸法・位置合わせ ----------
export function measureInk(layer) {
  return measure(layer);
}
function measure(layer) {
  const r = renderLayer(layer, { fillOnly: true });
  const bb = inkBBox(r.canvas, 100);
  if (!bb) return null;
  return { x0: bb.x0 + r.ox, y0: bb.y0 + r.oy, x1: bb.x1 + r.ox, y1: bb.y1 + r.oy };
}

// res の座標は選択範囲内、offset で画像座標に変換
export function fitLayer(res, text, def, offset) {
  const horiz = res.dir !== 'v';
  const tl = textLines(text);
  const lines = res.lines;
  const base = { text, dir: res.dir, family: def.family, weight: def.weight, size: 40, spacing: 0, lineHeight: 1.2, x: 0, y: 0, rotation: 0, fill: { type: 'solid', color: '#000' } };
  if (!lines.length || !text.trim()) return { ...base, size: 32 };
  // 基準行：文字数が最も多い行
  let ri = 0;
  for (let i = 0; i < Math.min(tl.length, lines.length); i++) if ([...tl[i]].length > [...tl[ri]].length) ri = i;
  const refText = tl[ri] || tl[0];
  const ref = lines[Math.min(ri, lines.length - 1)];
  const obsThick = ref.c1 - ref.c0, obsLen = ref.a1 - ref.a0;
  let S = obsThick / 0.88;
  for (let it = 0; it < 3; it++) {
    const m = measure({ ...base, text: refText, size: S });
    if (!m) break;
    const t = horiz ? m.y1 - m.y0 : m.x1 - m.x0;
    S = S * obsThick / t;
  }
  S = Math.round(S * 10) / 10;
  let sp = 0;
  const n = [...refText].length;
  if (n > 1) {
    for (let it = 0; it < 2; it++) {
      const m = measure({ ...base, text: refText, size: S, spacing: sp });
      if (!m) break;
      const L = horiz ? m.x1 - m.x0 : m.y1 - m.y0;
      sp += (obsLen - L) / (n - 1);
    }
    sp = Math.max(-0.3 * S, Math.min(1.5 * S, sp));
  }
  sp = Math.round(sp * 10) / 10;
  let lh = 1.2;
  if (lines.length > 1) {
    const centers = lines.map((l) => (l.c0 + l.c1) / 2);
    const diffs = [];
    for (let i = 1; i < centers.length; i++) diffs.push(Math.abs(centers[i] - centers[i - 1]));
    diffs.sort((a, b) => a - b);
    lh = Math.round((diffs[diffs.length >> 1] / S) * 100) / 100;
  }
  const layer = { ...base, size: S, spacing: sp, lineHeight: lh };
  const m = measure(layer);
  const g = res.gbox;
  if (m) {
    layer.x = Math.round((offset.x + (g.x0 + g.x1) / 2 - (m.x0 + m.x1) / 2) * 10) / 10;
    layer.y = Math.round((offset.y + (g.y0 + g.y1) / 2 - (m.y0 + m.y1) / 2) * 10) / 10;
  }
  return layer;
}

export { layoutGlyphs };
