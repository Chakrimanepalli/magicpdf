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
// Two ways of finding the page are tried, and the outline that best follows real edges wins:
// 1) the paper as the largest bright (or dark) area, 2) the four straightest strong edge lines.
export function detectCorners(img) {
  const maxSide = 400;
  const s = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
  const w = Math.max(8, Math.round(img.naturalWidth * s));
  const h = Math.max(8, Math.round(img.naturalHeight * s));
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  const { data } = ctx.getImageData(0, 0, w, h);
  c.width = c.height = 0;
  const g = blur3(toGray(data, w * h), w, h);
  const edges = sobel(g, w, h);
  const cands = [...regionQuads(g, w, h), ...lineQuads(edges, w, h)];
  let best = null, bestScore = 0;
  for (const q of cands) {
    const area = quadArea(q.map(([x, y]) => [x / (w - 1), y / (h - 1)]));
    if (area < 0.12 || area > 0.995 || !convex(q)) continue;
    const sc = sideContrast(q, g, w, h) * (0.55 + 0.45 * Math.sqrt(area));
    if (sc > bestScore) { bestScore = sc; best = q; }
  }
  if (!best || bestScore < 0.3) return [[0.05, 0.05], [0.95, 0.05], [0.95, 0.95], [0.05, 0.95]];
  const quad = best.map(([x, y]) => [Math.min(1, Math.max(0, x / (w - 1))), Math.min(1, Math.max(0, y / (h - 1)))]);
  // Pull corners in slightly so the table edge doesn't show as a line.
  const cx = quad.reduce((a, q) => a + q[0], 0) / 4, cy = quad.reduce((a, q) => a + q[1], 0) / 4;
  return quad.map(([x, y]) => [x + (cx - x) * 0.008, y + (cy - y) * 0.008]);
}

// Gradient strength, 0..255-ish, per pixel.
function sobel(g, w, h) {
  const e = new Float32Array(w * h);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx = g[i - w + 1] + 2 * g[i + 1] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - 1] - g[i + w - 1];
      const gy = g[i + w - 1] + 2 * g[i + w] + g[i + w + 1] - g[i - w - 1] - 2 * g[i - w] - g[i - w + 1];
      e[i] = Math.hypot(gx, gy) / 4;
    }
  }
  return e;
}

// Share of the outline where the inside is clearly brighter (or, for dark paper, darker) than the
// outside, sampled just across each side. A page edge passes all the way round; a line of text does not.
function sideContrast(q, g, w, h) {
  let brighter = 0, darker = 0, n = 0;
  const cx = q.reduce((a, p) => a + p[0], 0) / 4, cy = q.reduce((a, p) => a + p[1], 0) / 4;
  const at = (x, y) => g[Math.min(h - 1, Math.max(0, Math.round(y))) * w + Math.min(w - 1, Math.max(0, Math.round(x)))];
  for (let k = 0; k < 4; k++) {
    const [x1, y1] = q[k], [x2, y2] = q[(k + 1) % 4];
    const len = Math.hypot(x2 - x1, y2 - y1);
    if (len < 4) return 0;
    let nx = -(y2 - y1) / len, ny = (x2 - x1) / len; // normal, pointed inwards
    if ((cx - (x1 + x2) / 2) * nx + (cy - (y1 + y2) / 2) * ny < 0) { nx = -nx; ny = -ny; }
    const steps = Math.max(8, Math.round(len / 3));
    for (let i = 1; i < steps; i++) {
      const x = x1 + ((x2 - x1) * i) / steps, y = y1 + ((y2 - y1) * i) / steps;
      const ox = x - nx * 4, oy = y - ny * 4;
      n++;
      if (ox < 0 || oy < 0 || ox > w - 1 || oy > h - 1) continue; // side on the photo's border: no outside to compare
      const d = at(x + nx * 4, y + ny * 4) - at(ox, oy);
      if (d > 5) brighter++; else if (d < -5) darker++;
    }
  }
  return Math.max(brighter, darker) / n;
}

function convex(q) {
  let sign = 0;
  for (let i = 0; i < 4; i++) {
    const [ax, ay] = q[i], [bx, by] = q[(i + 1) % 4], [cx, cy] = q[(i + 2) % 4];
    const z = (bx - ax) * (cy - by) - (by - ay) * (cx - bx);
    if (Math.abs(z) < 1e-9) return false;
    if (sign && Math.sign(z) !== sign) return false;
    sign = Math.sign(z);
  }
  return true;
}

function regionQuads(g, w, h) {
  const thr = otsu(g);
  const out = [];
  // Try bright-on-dark first (white paper on a table), then the reverse.
  for (const bright of [true, false]) {
    const mask = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) mask[i] = bright ? g[i] > thr : g[i] <= thr;
    const { label, bestLabel, bestSize } = largestRegion(mask, w, h);
    const frac = bestSize / (w * h);
    if (frac < 0.12 || frac > 0.97) continue;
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
    out.push([tl, tr, br, bl]);
  }
  return out;
}

// Straight-line finder (Hough transform) over strong edges; pairs of near-horizontal
// and near-vertical lines give candidate page outlines.
function lineQuads(e, w, h) {
  const vals = [];
  for (let i = 0; i < e.length; i += 7) vals.push(e[i]);
  vals.sort((a, b) => a - b);
  const thr = Math.max(8, vals[Math.floor(vals.length * 0.85)] || 0);
  const T = 180, diag = Math.ceil(Math.hypot(w, h)), R = diag * 2 + 1;
  const cos = new Float32Array(T), sin = new Float32Array(T);
  for (let t = 0; t < T; t++) { cos[t] = Math.cos((t * Math.PI) / T); sin[t] = Math.sin((t * Math.PI) / T); }
  const acc = new Uint32Array(T * R);
  for (let y = 2; y < h - 2; y++) {
    for (let x = 2; x < w - 2; x++) {
      if (e[y * w + x] < thr) continue;
      for (let t = 0; t < T; t++) acc[t * R + Math.round(x * cos[t] + y * sin[t]) + diag]++;
    }
  }
  // Strongest lines, keeping only one per neighbourhood.
  const peaks = [];
  const minVotes = Math.min(w, h) * 0.2;
  for (let n = 0; n < 24; n++) {
    let bi = -1, bv = minVotes;
    for (let i = 0; i < acc.length; i++) if (acc[i] > bv) { bv = acc[i]; bi = i; }
    if (bi < 0) break;
    const t = Math.floor(bi / R), r = (bi % R) - diag;
    peaks.push({ t, r });
    for (let dt = -8; dt <= 8; dt++) {
      const tt = (t + dt + T) % T, flip = t + dt < 0 || t + dt >= T;
      for (let dr = -12; dr <= 12; dr++) {
        const rr = (flip ? -r : r) + dr + diag;
        if (rr >= 0 && rr < R) acc[tt * R + rr] = 0;
      }
    }
  }
  const horiz = peaks.filter((p) => Math.abs(p.t - 90) < 40).slice(0, 8);
  const vert = peaks.filter((p) => Math.abs(p.t - 90) >= 40).slice(0, 8);
  const cross = (a, b) => {
    const a1 = cos[a.t], b1 = sin[a.t], a2 = cos[b.t], b2 = sin[b.t];
    const det = a1 * b2 - a2 * b1;
    if (Math.abs(det) < 1e-6) return null;
    return [(a.r * b2 - b.r * b1) / det, (a1 * b.r - a2 * a.r) / det];
  };
  const out = [];
  const inside = ([x, y]) => x > -w * 0.04 && y > -h * 0.04 && x < w * 1.04 && y < h * 1.04;
  for (let i = 0; i < horiz.length; i++) for (let j = i + 1; j < horiz.length; j++) {
    for (let k = 0; k < vert.length; k++) for (let l = k + 1; l < vert.length; l++) {
      const pts = [cross(horiz[i], vert[k]), cross(horiz[i], vert[l]), cross(horiz[j], vert[l]), cross(horiz[j], vert[k])];
      if (pts.some((p) => !p || !inside(p))) continue;
      out.push(orderCorners(pts));
    }
  }
  return out;
}

// tl, tr, br, bl
function orderCorners(pts) {
  const cx = pts.reduce((a, p) => a + p[0], 0) / 4, cy = pts.reduce((a, p) => a + p[1], 0) / 4;
  const sorted = [...pts].sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  // atan2 order runs from the left (-180°) clockwise on screen: find top-left as smallest x+y
  let start = 0;
  sorted.forEach((p, i) => { if (p[0] + p[1] < sorted[start][0] + sorted[start][1]) start = i; });
  return [0, 1, 2, 3].map((k) => sorted[(start + k) % 4]);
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

// Even out light across the page: estimates the paper's brightness everywhere (text removed by
// taking the brightest values in small blocks), then divides it out. Removes hand and phone shadows.
function flattenLight(d, w, h) {
  const B = Math.max(8, Math.round(Math.max(w, h) / 40));
  const bw = Math.ceil(w / B), bh = Math.ceil(h / B);
  const bg = [new Float32Array(bw * bh), new Float32Array(bw * bh), new Float32Array(bw * bh)];
  for (let by = 0; by < bh; by++) {
    for (let bx = 0; bx < bw; bx++) {
      // A high value (about the 90th percentile of 2x2 averages) rather than the very brightest, so specks don't count.
      const vals = [[], [], []];
      const x0 = bx * B, y0 = by * B, x1 = Math.min(w - 1, x0 + B), y1 = Math.min(h - 1, y0 + B);
      for (let y = y0; y < y1; y += 2) for (let x = x0; x < x1; x += 2) {
        const i = (y * w + x) * 4, j = i + w * 4;
        for (let ch = 0; ch < 3; ch++) vals[ch].push((d[i + ch] + d[i + 4 + ch] + d[j + ch] + d[j + 4 + ch]) / 4);
      }
      for (let ch = 0; ch < 3; ch++) {
        const v = vals[ch];
        if (!v.length) { bg[ch][by * bw + bx] = 255; continue; }
        v.sort((a, b) => a - b);
        bg[ch][by * bw + bx] = v[Math.floor(v.length * 0.9)];
      }
    }
  }
  // Text-heavy blocks read too dark: lift each block to its brighter neighbours, then smooth.
  for (const m of bg) {
    const t = Float32Array.from(m);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      let mx = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < bw && yy < bh) mx = Math.max(mx, t[yy * bw + xx]);
      }
      m[y * bw + x] = mx;
    }
    for (let pass = 0; pass < 2; pass++) {
      const u = Float32Array.from(m);
      for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
        let sum = 0, c = 0;
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy;
          if (xx >= 0 && yy >= 0 && xx < bw && yy < bh) { sum += u[yy * bw + xx]; c++; }
        }
        m[y * bw + x] = sum / c;
      }
    }
  }
  // Divide by the smoothly upsampled background.
  for (let y = 0; y < h; y++) {
    const fy = Math.min(bh - 1, Math.max(0, (y + 0.5) / B - 0.5)), y0 = Math.floor(fy), y1 = Math.min(bh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = Math.min(bw - 1, Math.max(0, (x + 0.5) / B - 0.5)), x0 = Math.floor(fx), x1 = Math.min(bw - 1, x0 + 1), tx = fx - x0;
      const i = (y * w + x) * 4;
      for (let ch = 0; ch < 3; ch++) {
        const m = bg[ch];
        const top = m[y0 * bw + x0] + (m[y0 * bw + x1] - m[y0 * bw + x0]) * tx;
        const bot = m[y1 * bw + x0] + (m[y1 * bw + x1] - m[y1 * bw + x0]) * tx;
        const b = Math.max(24, top + (bot - top) * ty);
        d[i + ch] = Math.min(255, (d[i + ch] / b) * 255);
      }
    }
  }
}

// filter: 'color' (as photographed) | 'enhance' (shadows removed, colour kept) | 'gray' | 'bw'
export function applyFilter(srcCanvas, filter) {
  const w = srcCanvas.width, h = srcCanvas.height;
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(srcCanvas, 0, 0);
  if (filter === 'color') return c;
  const id = ctx.getImageData(0, 0, w, h);
  const d = id.data, n = w * h;
  flattenLight(d, w, h);
  if (filter === 'enhance') {
    // Paper to white, ink a little deeper, colours kept.
    for (let i = 0; i < d.length; i += 4) {
      for (let ch = 0; ch < 3; ch++) {
        const v = d[i + ch];
        d[i + ch] = v > 232 ? 255 : Math.max(0, (v - 20) * 1.1);
      }
    }
  } else {
    const g = toGray(d, n);
    if (filter === 'gray') {
      for (let i = 0, j = 0; i < n; i++, j += 4) { const v = g[i] > 232 ? 255 : Math.max(0, (g[i] - 20) * 1.1); d[j] = d[j + 1] = d[j + 2] = v; }
    } else {
      // Clean black and white: with the light evened out, a local threshold keeps thin strokes,
      // anything close to paper white stays white (no grain), and lone specks are dropped.
      const integ = new Float64Array((w + 1) * (h + 1));
      for (let y = 1; y <= h; y++) {
        let row = 0;
        for (let x = 1; x <= w; x++) {
          row += g[(y - 1) * w + (x - 1)];
          integ[y * (w + 1) + x] = integ[(y - 1) * (w + 1) + x] + row;
        }
      }
      const r = Math.max(8, Math.round(Math.max(w, h) / 50));
      const ink = new Uint8Array(n);
      for (let y = 0; y < h; y++) {
        const y1 = Math.max(0, y - r), y2 = Math.min(h, y + r + 1);
        for (let x = 0; x < w; x++) {
          const x1 = Math.max(0, x - r), x2 = Math.min(w, x + r + 1);
          const area = (x2 - x1) * (y2 - y1);
          const sum = integ[y2 * (w + 1) + x2] - integ[y1 * (w + 1) + x2] - integ[y2 * (w + 1) + x1] + integ[y1 * (w + 1) + x1];
          const v = g[y * w + x];
          ink[y * w + x] = v < 200 && (v < (sum / area) * 0.88 || v < 110) ? 1 : 0;
        }
      }
      for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
        const i = y * w + x;
        let on = ink[i];
        if (on && x > 0 && y > 0 && x < w - 1 && y < h - 1 &&
          !(ink[i - 1] || ink[i + 1] || ink[i - w] || ink[i + w] || ink[i - w - 1] || ink[i - w + 1] || ink[i + w - 1] || ink[i + w + 1])) on = 0;
        const j = i * 4;
        d[j] = d[j + 1] = d[j + 2] = on ? 0 : 255;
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
