// 文字レイヤーの配置計算と描画
// layer の主な項目
//   text, dir('h'|'v'), family, weight, size, spacing(px), lineHeight(倍率), x, y, rotation(度)
//   fill {type:'solid'|'linear', color, color2, angle, scope:'block'|'line'}
//   strokes [{enabled,color,width}(内側), {enabled,color,width}(外側)]
//   shadow {enabled,color,dx,dy,blur}
// 原点：横書き＝文字ブロックの左上、縦書き＝文字ブロックの右上

const ROTATE_V = new Set([...'ー－―‐…‥〜～（）「」『』【】〔〕［］｛｝〈〉《》＝→←↑↓(){}[]<>=-_~:;：；|｜']);
const PUNCT_V = new Set([...'、。，．']);
const SMALL_KANA = new Set([...'ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ']);

let measureCtx = null;
function mctx() {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
  return measureCtx;
}

export function fontString(family, weight, size) {
  return `${weight} ${size}px "${family}", sans-serif`;
}

export function textLines(text) {
  return String(text || '').replace(/\r/g, '').split('\n');
}

// 各文字の中心位置（ローカル座標）を計算
export function layoutGlyphs(layer) {
  const ctx = mctx();
  const S = Math.max(1, layer.size);
  const sp = layer.spacing || 0;
  const lh = layer.lineHeight || 1.2;
  ctx.font = fontString(layer.family, layer.weight, S);
  const lines = textLines(layer.text);
  const glyphs = [];
  const lineBoxes = [];
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  if (layer.dir === 'v') {
    lines.forEach((line, i) => {
      const cx = -(S / 2 + i * S * lh);
      let cur = 0;
      const chars = [...line];
      chars.forEach((ch) => {
        const g = { ch, x: cx, y: cur + S / 2, line: i, rot: ROTATE_V.has(ch), dx: 0, dy: 0 };
        if (PUNCT_V.has(ch)) { g.dx = S * 0.6; g.dy = -S * 0.6; }
        else if (SMALL_KANA.has(ch)) { g.dx = S * 0.1; g.dy = -S * 0.1; }
        glyphs.push(g);
        cur += S + sp;
      });
      const len = chars.length ? cur - sp : S;
      const box = { x0: cx - S / 2, x1: cx + S / 2, y0: 0, y1: len };
      lineBoxes.push(box);
      x0 = Math.min(x0, box.x0); x1 = Math.max(x1, box.x1); y0 = Math.min(y0, box.y0); y1 = Math.max(y1, box.y1);
    });
  } else {
    lines.forEach((line, i) => {
      const cy = S / 2 + i * S * lh;
      let cur = 0;
      const chars = [...line];
      chars.forEach((ch) => {
        const w = ctx.measureText(ch).width;
        glyphs.push({ ch, x: cur + w / 2, y: cy, line: i, rot: false, dx: 0, dy: 0 });
        cur += w + sp;
      });
      const len = chars.length ? cur - sp : S;
      const box = { x0: 0, x1: len, y0: cy - S / 2, y1: cy + S / 2 };
      lineBoxes.push(box);
      x0 = Math.min(x0, box.x0); x1 = Math.max(x1, box.x1); y0 = Math.min(y0, box.y0); y1 = Math.max(y1, box.y1);
    });
  }
  if (!isFinite(x0)) { x0 = 0; y0 = 0; x1 = S; y1 = S; }
  return { glyphs, lineBoxes, bounds: { x0, y0, x1, y1 } };
}

function gradientFor(ctx, box, fill) {
  const th = (fill.angle || 0) * Math.PI / 180;
  const ux = Math.cos(th), uy = Math.sin(th);
  const w = box.x1 - box.x0, h = box.y1 - box.y0;
  const cx = (box.x0 + box.x1) / 2, cy = (box.y0 + box.y1) / 2;
  const L = (Math.abs(w * ux) + Math.abs(h * uy)) / 2 || 1;
  const g = ctx.createLinearGradient(cx - L * ux, cy - L * uy, cx + L * ux, cy + L * uy);
  g.addColorStop(0, fill.color);
  g.addColorStop(1, fill.color2 || fill.color);
  return g;
}

function drawGlyph(ctx, g, mode) {
  ctx.save();
  ctx.translate(g.x + g.dx, g.y + g.dy);
  if (g.rot) ctx.rotate(Math.PI / 2);
  if (mode === 'stroke') ctx.strokeText(g.ch, 0, 0);
  else ctx.fillText(g.ch, 0, 0);
  ctx.restore();
}

function activeStrokes(layer) {
  const s = layer.strokes || [];
  const inner = s[0] && s[0].enabled && s[0].width > 0 ? s[0] : null;
  const outer = s[1] && s[1].enabled && s[1].width > 0 ? s[1] : null;
  return { inner, outer };
}

// 文字レイヤーをオフスクリーンに描画する
// opts.fillOnly: 縁取り・影なしで塗りだけ描く（解析時の寸法合わせ用）
export function renderLayer(layer, opts = {}) {
  const lay = layoutGlyphs(layer);
  const { inner, outer } = opts.fillOnly ? { inner: null, outer: null } : activeStrokes(layer);
  const wIn = inner ? inner.width : 0;
  const wOut = outer ? outer.width : 0;
  const sh = !opts.fillOnly && layer.shadow && layer.shadow.enabled ? layer.shadow : null;
  const pad = Math.ceil(wIn + wOut + 4 + (sh ? Math.abs(sh.dx) + Math.abs(sh.dy) + sh.blur * 2 : 0) + layer.size * 0.15);
  const b = lay.bounds;
  const W = Math.max(1, Math.ceil(b.x1 - b.x0 + pad * 2));
  const H = Math.max(1, Math.ceil(b.y1 - b.y0 + pad * 2));
  const ox = b.x0 - pad, oy = b.y0 - pad;

  const T = document.createElement('canvas');
  T.width = W; T.height = H;
  const t = T.getContext('2d');
  t.translate(-ox, -oy);
  t.font = fontString(layer.family, layer.weight, layer.size);
  t.textAlign = 'center';
  t.textBaseline = 'middle';
  t.lineJoin = 'round';
  t.lineCap = 'round';
  t.miterLimit = 2;

  if (outer) {
    t.strokeStyle = outer.color;
    t.lineWidth = 2 * (wIn + wOut);
    lay.glyphs.forEach((g) => drawGlyph(t, g, 'stroke'));
  }
  if (inner) {
    t.strokeStyle = inner.color;
    t.lineWidth = 2 * wIn;
    lay.glyphs.forEach((g) => drawGlyph(t, g, 'stroke'));
  }
  const fill = layer.fill || { type: 'solid', color: '#000000' };
  if (fill.type === 'linear') {
    // 文字ごとの座標変換の影響を受けないよう、文字の形を別に描いてからグラデーションで塗る
    const groups = fill.scope === 'line'
      ? lay.lineBoxes.map((lb, i) => ({ box: lb, glyphs: lay.glyphs.filter((g) => g.line === i) }))
      : [{ box: lay.bounds, glyphs: lay.glyphs }];
    const F = document.createElement('canvas');
    F.width = W; F.height = H;
    const f = F.getContext('2d');
    groups.forEach((gr) => {
      f.setTransform(1, 0, 0, 1, 0, 0);
      f.globalCompositeOperation = 'source-over';
      f.clearRect(0, 0, W, H);
      f.translate(-ox, -oy);
      f.font = t.font; f.textAlign = 'center'; f.textBaseline = 'middle';
      f.fillStyle = '#000';
      gr.glyphs.forEach((g) => drawGlyph(f, g, 'fill'));
      f.globalCompositeOperation = 'source-in';
      f.fillStyle = gradientFor(f, gr.box, fill);
      f.fillRect(ox, oy, W, H);
      t.save();
      t.setTransform(1, 0, 0, 1, 0, 0);
      t.drawImage(F, 0, 0);
      t.restore();
    });
  } else {
    t.fillStyle = fill.color;
    lay.glyphs.forEach((g) => drawGlyph(t, g, 'fill'));
  }

  if (!sh) return { canvas: T, ox, oy, layout: lay };

  const C = document.createElement('canvas');
  C.width = W; C.height = H;
  const c = C.getContext('2d');
  const BIG = W + 200;
  c.save();
  c.shadowColor = sh.color;
  c.shadowBlur = Math.max(0, sh.blur);
  c.shadowOffsetX = sh.dx + BIG;
  c.shadowOffsetY = sh.dy;
  // 強さ：影を重ねて描く回数（光彩を濃くするため）
  const times = Math.max(1, Math.min(8, Math.round(sh.strength || 1)));
  for (let k = 0; k < times; k++) c.drawImage(T, -BIG, 0);
  c.restore();
  c.drawImage(T, 0, 0);
  return { canvas: C, ox, oy, layout: lay };
}

const cache = new WeakMap();
function cacheKey(layer) {
  return JSON.stringify([layer._v, layer.text, layer.dir, layer.family, layer.weight, layer.size, layer.spacing,
    layer.lineHeight, layer.fill, layer.strokes, layer.shadow]);
}

export function drawLayer(ctx, layer) {
  const key = cacheKey(layer);
  let r = cache.get(layer);
  if (!r || r.key !== key) {
    r = { key, ...renderLayer(layer) };
    cache.set(layer, r);
  }
  const b = r.layout.bounds;
  const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
  ctx.save();
  ctx.translate(layer.x, layer.y);
  if (layer.rotation) {
    ctx.translate(cx, cy);
    ctx.rotate(layer.rotation * Math.PI / 180);
    ctx.translate(-cx, -cy);
  }
  ctx.drawImage(r.canvas, r.ox, r.oy);
  ctx.restore();
  return r;
}

// 画像座標の点がレイヤー内にあるか
export function hitLayer(layer, px, py) {
  const b = layoutGlyphs(layer).bounds;
  const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
  let lx = px - layer.x - cx, ly = py - layer.y - cy;
  const th = -(layer.rotation || 0) * Math.PI / 180;
  const rx = lx * Math.cos(th) - ly * Math.sin(th);
  const ry = lx * Math.sin(th) + ly * Math.cos(th);
  const m = layer.size * 0.2;
  return Math.abs(rx) <= (b.x1 - b.x0) / 2 + m && Math.abs(ry) <= (b.y1 - b.y0) / 2 + m;
}

// 画像座標でのレイヤー外枠（回転込みの4隅）
export function layerCorners(layer) {
  const b = layoutGlyphs(layer).bounds;
  const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
  const th = (layer.rotation || 0) * Math.PI / 180;
  return [[b.x0, b.y0], [b.x1, b.y0], [b.x1, b.y1], [b.x0, b.y1]].map(([x, y]) => {
    const dx = x - cx, dy = y - cy;
    return [layer.x + cx + dx * Math.cos(th) - dy * Math.sin(th), layer.y + cy + dx * Math.sin(th) + dy * Math.cos(th)];
  });
}

// アルファ値からインクの外接矩形を求める
export function inkBBox(canvas, thr = 128) {
  const { width: w, height: h } = canvas;
  const d = canvas.getContext('2d').getImageData(0, 0, w, h).data;
  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      if (d[(y * w + x) * 4 + 3] >= thr) {
        if (x < x0) x0 = x; if (x > x1) x1 = x;
        if (y < y0) y0 = y; if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < 0) return null;
  return { x0, y0, x1: x1 + 1, y1: y1 + 1 };
}
