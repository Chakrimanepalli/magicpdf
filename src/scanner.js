// Document scanner math: find the page in a photo, flatten it, clean it up.
// Pure JS, no OpenCV, so the app stays small and works offline.

function toGray(data, n) {
  const g = new Uint8ClampedArray(n);
  for (let i = 0, j = 0; i < n; i++, j += 4) g[i] = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8;
  return g;
}

function blur3(g, w, h) {
  const out = new Uint8ClampedArray(g.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0, c = 0;
      for (let dy = -2; dy <= 2; dy++) {
        const yy = y + dy;
        if (yy < 0 || yy >= h) continue;
        for (let dx = -2; dx <= 2; dx++) {
          const xx = x + dx;
          if (xx < 0 || xx >= w) continue;
          s += g[yy * w + xx]; c++;
        }
      }
      out[y * w + x] = s / c;
    }
  }
  return out;
}

function otsu(g) {
  const hist = new Array(256).fill(0);
  for (let i = 0; i < g.length; i++) hist[g[i]]++;
  const total = g.length;
  let sum = 0;
  for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sumB = 0, wB = 0, best = 0, thr = 128;
  for (let t = 0; t < 256; t++) {
    wB += hist[t];
    if (!wB) continue;
    const wF = total - wB;
    if (!wF) break;
    sumB += t * hist[t];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const between = wB * wF * (mB - mF) * (mB - mF);
    if (between > best) { best = between; thr = t; }
  }
  return thr;
}

// Largest connected bright region, which is usually the paper.
function largestRegion(mask, w, h) {
  const label = new Int32Array(w * h);
  let bestLabel = 0, bestSize = 0, next = 1;
  const stack = new Int32Array(w * h);
  for (let i = 0; i < w * h; i++) {
    if (!mask[i] || label[i]) continue;
    let sp = 0, size = 0;
    stack[sp++] = i;
    label[i] = next;
    while (sp) {
      const p = stack[--sp];
      size++;
      const x = p % w, y = (p / w) | 0;
      if (x > 0 && mask[p - 1] && !label[p - 1]) { label[p - 1] = next; stack[sp++] = p - 1; }
      if (x < w - 1 && mask[p + 1] && !label[p + 1]) { label[p + 1] = next; stack[sp++] = p + 1; }
      if (y > 0 && mask[p - w] && !label[p - w]) { label[p - w] = next; stack[sp++] = p - w; }
      if (y < h - 1 && mask[p + w] && !label[p + w]) { label[p + w] = next; stack[sp++] = p + w; }
    }
    if (size > bestSize) { bestSize = size; bestLabel = next; }
    next++;
  }
  return { label, bestLabel, bestSize };
}

// Returns 4 corners [tl, tr, br, bl] as fractions (0..1) of the image size.
export function detectCorners(img) {
  const maxSide = 360;
  const s = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(8, Math.round(img.naturalWidth * s));
  const h = Math.max(8, Math.round(img.naturalHeight * s));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  const g = blur3(toGray(data, w * h), w, h);
  const thr = otsu(g);
  const fallback = [[0.05, 0.05], [0.95, 0.05], [0.95, 0.95], [0.05, 0.95]];
  // Try bright-on-dark first (white paper on a table), then the reverse.
  for (const bright of [true, false]) {
    const mask = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) mask[i] = bright ? g[i] > thr : g[i] <= thr;
    const { label, bestLabel, bestSize } = largestRegion(mask, w, h);
    const frac = bestSize / (w * h);
    if (frac < 0.15 || frac > 0.97) continue;
    let tl, tr, br, bl;
    let sMin = Infinity, sMax = -Infinity, dMin = Infinity, dMax = -Infinity;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if (label[y * w + x] !== bestLabel) continue;
        const sm = x + y, df = x - y;
        if (sm < sMin) { sMin = sm; tl = [x, y]; }
        if (sm > sMax) { sMax = sm; br = [x, y]; }
        if (df > dMax) { dMax = df; tr = [x, y]; }
        if (df < dMin) { dMin = df; bl = [x, y]; }
      }
    }
    const quad = [tl, tr, br, bl].map(([x, y]) => [x / (w - 1), y / (h - 1)]);
    if (quadArea(quad) > 0.12) {
      // Pull corners in slightly so the table edge doesn't show as a line.
      const cx = quad.reduce((a, q) => a + q[0], 0) / 4, cy = quad.reduce((a, q) => a + q[1], 0) / 4;
      return quad.map(([x, y]) => [x + (cx - x) * 0.012, y + (cy - y) * 0.012]);
    }
  }
  return fallback;
}

function quadArea(q) {
  let a = 0;
  for (let i = 0; i < 4; i++) {
    const [x1, y1] = q[i], [x2, y2] = q[(i + 1) % 4];
    a += x1 * y2 - x2 * y1;
  }
  return Math.abs(a) / 2;
}

// Solves the 3x3 homography that maps the 4 points src -> dst.
function homography(src, dst) {
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = dst[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const n = 8;
  for (let col = 0; col < n; col++) {
    let piv = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(A[r][col]) > Math.abs(A[piv][col])) piv = r;
    [A[col], A[piv]] = [A[piv], A[col]];
    [b[col], b[piv]] = [b[piv], b[col]];
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = A[r][col] / A[col][col];
      for (let k = col; k < n; k++) A[r][k] -= f * A[col][k];
      b[r] -= f * b[col];
    }
  }
  const hv = b.map((v, i) => v / A[i][i]);
  return [...hv, 1];
}

const dist = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

// Flattens the quad (pixel corners tl,tr,br,bl) out of the image. Returns a canvas.
export function warp(img, corners, maxSide = 2200) {
  const W = img.naturalWidth, H = img.naturalHeight;
  const q = corners.map(([x, y]) => [x * W, y * H]);
  let ow = Math.max(dist(q[0], q[1]), dist(q[3], q[2]));
  let oh = Math.max(dist(q[0], q[3]), dist(q[1], q[2]));
  const k = Math.min(1, maxSide / Math.max(ow, oh));
  ow = Math.max(1, Math.round(ow * k));
  oh = Math.max(1, Math.round(oh * k));

  const sc = document.createElement('canvas');
  sc.width = W; sc.height = H;
  const sctx = sc.getContext('2d', { willReadFrequently: true });
  sctx.drawImage(img, 0, 0);
  const sd = sctx.getImageData(0, 0, W, H).data;

  const m = homography([[0, 0], [ow, 0], [ow, oh], [0, oh]], q);
  const oc = document.createElement('canvas');
  oc.width = ow; oc.height = oh;
  const octx = oc.getContext('2d');
  const od = octx.createImageData(ow, oh);
  const o = od.data;
  for (let y = 0; y < oh; y++) {
    for (let x = 0; x < ow; x++) {
      const den = m[6] * x + m[7] * y + m[8];
      let sx = (m[0] * x + m[1] * y + m[2]) / den;
      let sy = (m[3] * x + m[4] * y + m[5]) / den;
      sx = Math.min(W - 1.001, Math.max(0, sx));
      sy = Math.min(H - 1.001, Math.max(0, sy));
      const x0 = sx | 0, y0 = sy | 0, fx = sx - x0, fy = sy - y0;
      const i00 = (y0 * W + x0) * 4, i10 = i00 + 4, i01 = i00 + W * 4, i11 = i01 + 4;
      const oi = (y * ow + x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const top = sd[i00 + ch] + (sd[i10 + ch] - sd[i00 + ch]) * fx;
        const bot = sd[i01 + ch] + (sd[i11 + ch] - sd[i01 + ch]) * fx;
        o[oi + ch] = top + (bot - top) * fy;
      }
      o[oi + 3] = 255;
    }
  }
  octx.putImageData(od, 0, 0);
  sc.width = sc.height = 0;
  return oc;
}

// filter: 'color' | 'enhance' | 'gray' | 'bw'
export function applyFilter(srcCanvas, filter) {
  const w = srcCanvas.width, h = srcCanvas.height;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(srcCanvas, 0, 0);
  if (filter === 'color') return c;
  const id = ctx.getImageData(0, 0, w, h);
  const d = id.data, n = w * h;
  if (filter === 'enhance') {
    // Stretch each channel between its 2% and 98% points, which whitens paper.
    for (let ch = 0; ch < 3; ch++) {
      const hist = new Array(256).fill(0);
      for (let i = ch; i < d.length; i += 4) hist[d[i]]++;
      let lo = 0, hi = 255, acc = 0;
      while (lo < 255 && (acc += hist[lo]) < n * 0.02) lo++;
      acc = 0;
      while (hi > 0 && (acc += hist[hi]) < n * 0.02) hi--;
      const range = Math.max(1, hi - lo);
      for (let i = ch; i < d.length; i += 4) d[i] = ((d[i] - lo) * 255) / range;
    }
  } else {
    const g = toGray(d, n);
    if (filter === 'gray') {
      for (let i = 0, j = 0; i < n; i++, j += 4) d[j] = d[j + 1] = d[j + 2] = g[i];
    } else {
      // Adaptive threshold with an integral image: clean black text on white.
      const integ = new Float64Array((w + 1) * (h + 1));
      for (let y = 1; y <= h; y++) {
        let row = 0;
        for (let x = 1; x <= w; x++) {
          row += g[(y - 1) * w + (x - 1)];
          integ[y * (w + 1) + x] = integ[(y - 1) * (w + 1) + x] + row;
        }
      }
      const r = Math.max(8, Math.round(Math.max(w, h) / 40));
      for (let y = 0; y < h; y++) {
        const y1 = Math.max(0, y - r), y2 = Math.min(h, y + r + 1);
        for (let x = 0; x < w; x++) {
          const x1 = Math.max(0, x - r), x2 = Math.min(w, x + r + 1);
          const area = (x2 - x1) * (y2 - y1);
          const sum = integ[y2 * (w + 1) + x2] - integ[y1 * (w + 1) + x2] - integ[y2 * (w + 1) + x1] + integ[y1 * (w + 1) + x1];
          const v = g[y * w + x] < (sum / area) * 0.9 ? 0 : 255;
          const j = (y * w + x) * 4;
          d[j] = d[j + 1] = d[j + 2] = v;
        }
      }
    }
  }
  ctx.putImageData(id, 0, 0);
  return c;
}

export function rotateCanvas(src, deg) {
  const c = document.createElement('canvas');
  const swap = deg % 180 !== 0;
  c.width = swap ? src.height : src.width;
  c.height = swap ? src.width : src.height;
  const ctx = c.getContext('2d');
  ctx.translate(c.width / 2, c.height / 2);
  ctx.rotate((deg * Math.PI) / 180);
  ctx.drawImage(src, -src.width / 2, -src.height / 2);
  return c;
}
