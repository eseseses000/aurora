// オフライン用：アプリ本体と文字認識データをすべて端末に保存する
const VERSION = 'aurora-v10';
const FILES = [
  './',
  'index.html',
  'manifest.webmanifest',
  'icons/icon-180.png',
  'icons/icon-192.png',
  'icons/icon-512.png',
  'js/app.js',
  'js/analyze.js',
  'js/fonts.js',
  'js/ocr.js',
  'js/render.js',
  'vendor/ort/ort.wasm.min.js',
  'vendor/ort/ort-wasm-simd-threaded.mjs',
  'vendor/ort/ort-wasm-simd-threaded.wasm',
  'models/ppocrv5_rec.onnx',
  'models/ppocrv5_dict.txt',
  'models/ppocrv5_det.ort',
  'fonts/DelaGothicOne-Regular.woff2',
  'fonts/HachiMaruPop-Regular.woff2',
  'fonts/KaiseiDecol-Bold.woff2',
  'fonts/KiwiMaru-Medium.woff2',
  'fonts/KleeOne-SemiBold.woff2',
  'fonts/MPLUS1p-Black.woff2',
  'fonts/MPLUSRounded1c-ExtraBold.woff2',
  'fonts/MochiyPopOne-Regular.woff2',
  'fonts/PottaOne-Regular.woff2',
  'fonts/RampartOne-Regular.woff2',
  'fonts/ReggaeOne-Regular.woff2',
  'fonts/RocknRollOne-Regular.woff2',
  'fonts/ShipporiMinchoB1-ExtraBold.woff2',
  'fonts/YuseiMagic-Regular.woff2',
  'fonts/ZenKakuGothicNew-Black.woff2',
  'fonts/ZenMaruGothic-Black.woff2',
  'fonts/ZenOldMincho-Black.woff2',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  e.respondWith(
    caches.open(VERSION).then(async (c) => {
      const hit = await c.match(e.request, { ignoreSearch: true });
      if (hit) return hit;
      try {
        const res = await fetch(e.request);
        if (res.ok && new URL(e.request.url).origin === location.origin) c.put(e.request, res.clone());
        return res;
      } catch (err) {
        if (e.request.mode === 'navigate') return (await c.match('index.html')) || Response.error();
        return Response.error();
      }
    }),
  );
});
