// 文字認識（Tesseract.js、すべて同梱ファイルから読み込む）
const workers = {};
let progressCb = null;

function abs(p) { return new URL(p, location.href).href.replace(/\/$/, ''); }

async function getWorker(lang) {
  if (!workers[lang]) {
    workers[lang] = Tesseract.createWorker(lang, 1, {
      workerPath: abs('vendor/tesseract/worker.min.js'),
      corePath: abs('vendor/core/'),
      langPath: abs('lang'),
      workerBlobURL: false,
      gzip: true,
      logger: (m) => { if (progressCb) progressCb(m); },
    });
  }
  return workers[lang];
}

// 認識結果の整形：和文の間に入る空白を除く
function clean(text) {
  return text.split('\n')
    .map((l) => l.replace(/(?<=[^\x00-\x7F])\s+|\s+(?=[^\x00-\x7F])/g, '').trim())
    .filter((l) => l.length)
    .join('\n');
}

export async function recognize(canvas, dir, onProgress) {
  progressCb = onProgress || null;
  const lang = dir === 'v' ? 'jpn_vert' : 'jpn';
  const w = await getWorker(lang);
  await w.setParameters({ tessedit_pageseg_mode: dir === 'v' ? '5' : '6', preserve_interword_spaces: '1' });
  const { data } = await w.recognize(canvas);
  progressCb = null;
  return { text: clean(data.text || ''), conf: data.confidence || 0 };
}

// オフライン用に両方の言語データを先に読み込んでおく
export async function warmUp(onProgress) {
  progressCb = onProgress || null;
  await getWorker('jpn');
  await getWorker('jpn_vert');
  progressCb = null;
}
