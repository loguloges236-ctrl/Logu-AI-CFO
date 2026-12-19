// Photo / scanned bills: read the words from the picture on this phone (Tesseract, Apache-2.0).
// Nothing leaves the phone; the result has the same shape as pdfLines() so the same bill reader works.

// words: [{ t, x0, y0, x1, y1 }] in picture pixels → lines top to bottom, each [{ x, w, s }] scaled to a 595-wide page
export function wordsToLines(words, width) {
  const ws = words.filter((w) => String(w.t || '').trim() && w.x1 > w.x0 && w.y1 > w.y0).map((w) => ({ ...w, yc: (w.y0 + w.y1) / 2, h: w.y1 - w.y0 }));
  if (!ws.length) return [];
  const hs = ws.map((w) => w.h).sort((a, b) => a - b); const mh = hs[Math.floor(hs.length / 2)] || 10;
  const rows = [];
  for (const w of [...ws].sort((a, b) => a.yc - b.yc)) {
    // same row when the word overlaps a row by half its height (big shop names sit lower than small text beside them)
    const r = rows.find((x) => Math.min(x.y1, w.y1) - Math.max(x.y0, w.y0) >= Math.min(x.h, w.h) * 0.5);
    if (r) { r.ws.push(w); r.y0 = Math.min(r.y0, w.y0); r.y1 = Math.max(r.y1, w.y1); r.h = Math.min(r.h, w.h); r.yc = (r.y0 + r.y1) / 2; } else rows.push({ yc: w.yc, y0: w.y0, y1: w.y1, h: w.h, ws: [w] });
  }
  const k = 595 / (width || 595); const out = [];
  for (const r of rows.sort((a, b) => a.yc - b.yc)) {
    const its = r.ws.sort((a, b) => a.x0 - b.x0); const ph = [];
    for (const w of its) { const last = ph[ph.length - 1]; if (last && w.x0 - last.x1 <= Math.max(mh, Math.min(last.h, w.h)) * 0.9) { last.t += ' ' + w.t; last.x1 = Math.max(last.x1, w.x1); } else ph.push({ t: w.t, x0: w.x0, x1: w.x1, h: w.h }); }
    out.push(ph.map((p) => ({ x: p.x0 * k, w: (p.x1 - p.x0) * k, s: fixText(p.t) })).filter((p) => p.s));
  }
  return out.filter((l) => l.length);
}

// common picture-reading slips on Indian bills: the ₹ sign read as Z / % / F, "1 pc" read as "I pc"
export function fixText(s) {
  return String(s).replace(/(^|\s)[Z₹%F]\s?(?=\d)/g, '$1').replace(/(^|\s)[Il|](?=\s?(pc|pcs|nos|no|box|set|mtr|kg|roll)\b)/gi, (m, a) => a + '1').replace(/\s+/g, ' ').trim();
}

let worker = null;
async function getWorker(onProgress) {
  if (worker) return worker;
  if (!window.Tesseract) await new Promise((ok, bad) => { const s = document.createElement('script'); s.src = '/vendor/ocr/tesseract.min.js'; s.onload = ok; s.onerror = () => bad(new Error('Photo reader load ஆகல — internet சரி பார்த்து மறுபடி முயற்சி பண்ணுங்க')); document.head.appendChild(s); });
  worker = await window.Tesseract.createWorker('eng', 1, {
    workerPath: '/vendor/ocr/worker.min.js', corePath: '/vendor/ocr/', langPath: '/vendor/ocr', workerBlobURL: false,
    logger: (m) => { if (onProgress && m.status === 'recognizing text') onProgress(m.progress); },
  });
  return worker;
}

// canvas (or image) → lines; small pictures are drawn bigger first, which reads much better
export async function ocrCanvas(src, onProgress) {
  const sw = src.width; const sh = src.height; const scale = sw < 1800 ? Math.min(2.5, 1800 / sw) : 1;
  const c = document.createElement('canvas'); c.width = Math.round(sw * scale); c.height = Math.round(sh * scale);
  const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height); g.imageSmoothingQuality = 'high'; g.drawImage(src, 0, 0, c.width, c.height);
  const w = await getWorker(onProgress);
  const { data } = await w.recognize(c, {}, { blocks: true });
  const words = [];
  for (const b of data.blocks || []) for (const p of b.paragraphs || []) for (const l of p.lines || []) for (const wd of l.words || []) if (wd.confidence > 20) words.push({ t: wd.text, ...wd.bbox });
  return wordsToLines(words, c.width);
}

export async function ocrImageFile(file, onProgress) {
  const bmp = await createImageBitmap(file, { imageOrientation: 'from-image' }).catch(async () => { const img = new Image(); img.src = URL.createObjectURL(file); await img.decode(); return img; });
  return ocrCanvas(bmp, onProgress);
}
