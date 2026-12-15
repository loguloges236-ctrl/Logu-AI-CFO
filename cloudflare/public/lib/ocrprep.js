// Clean up a phone photo before OCR (runs on this phone; works on iPhone Safari — no ctx.filter needed)
// 1) resize so text is big enough  2) grayscale  3) remove shadows (adaptive threshold)  4) light border
export async function prepImage(file, { mode = 'bw', target = 2200, rotate = 0 } = {}) {
  const img = await createImageBitmap(file);
  const k = Math.min(2.5, target / Math.max(img.width, img.height)); // small photos are upscaled too
  const iw = Math.round(img.width * k), ih = Math.round(img.height * k); const side = rotate % 180 !== 0;
  const w = side ? ih : iw, h = side ? iw : ih;
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingQuality = 'high'; g.translate(w / 2, h / 2); g.rotate((rotate * Math.PI) / 180); g.drawImage(img, -iw / 2, -ih / 2, iw, ih); g.setTransform(1, 0, 0, 1, 0, 0);
  const id = g.getImageData(0, 0, w, h); const d = id.data; const n = w * h;
  const gray = new Uint8ClampedArray(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) gray[i] = (d[j] * 0.299 + d[j + 1] * 0.587 + d[j + 2] * 0.114) | 0;
  let out = gray;
  if (mode === 'bw') {
    // Bradley adaptive threshold with an integral image: each pixel is compared to its neighbourhood, so shadows vanish
    const S = new Float64Array((w + 1) * (h + 1));
    for (let y = 1; y <= h; y++) { let row = 0; for (let x = 1; x <= w; x++) { row += gray[(y - 1) * w + x - 1]; S[y * (w + 1) + x] = S[(y - 1) * (w + 1) + x] + row; } }
    const r = Math.max(8, Math.round(Math.max(w, h) / 32)); const T = 0.12; out = new Uint8ClampedArray(n);
    for (let y = 0; y < h; y++) {
      const y1 = Math.max(0, y - r), y2 = Math.min(h, y + r + 1);
      for (let x = 0; x < w; x++) {
        const x1 = Math.max(0, x - r), x2 = Math.min(w, x + r + 1);
        const sum = S[y2 * (w + 1) + x2] - S[y1 * (w + 1) + x2] - S[y2 * (w + 1) + x1] + S[y1 * (w + 1) + x1];
        const mean = sum / ((x2 - x1) * (y2 - y1));
        out[y * w + x] = gray[y * w + x] < mean * (1 - T) ? 0 : 255;
      }
    }
  } else {
    // contrast stretch (keeps grey levels — better for faint thermal prints)
    const hist = new Uint32Array(256); for (let i = 0; i < n; i++) hist[gray[i]]++;
    let lo = 0, hi = 255, acc = 0; for (; lo < 255 && (acc += hist[lo]) < n * 0.01; lo++); acc = 0; for (; hi > 0 && (acc += hist[hi]) < n * 0.01; hi--);
    const span = Math.max(1, hi - lo); out = new Uint8ClampedArray(n); for (let i = 0; i < n; i++) out[i] = ((gray[i] - lo) * 255) / span;
  }
  for (let i = 0, j = 0; i < n; i++, j += 4) { d[j] = d[j + 1] = d[j + 2] = out[i]; d[j + 3] = 255; }
  g.putImageData(id, 0, 0);
  return new Promise((res) => c.toBlob(res, 'image/png'));
}
