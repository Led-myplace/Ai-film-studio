// Tiny software rasterizer (RGB24) used by the CPU animatic renderer. No dependencies.

export function hex(c, fallback = [128, 128, 128]) {
  const m = /^#?([0-9a-f]{6})$/i.exec(String(c ?? ''));
  if (!m) return fallback;
  const n = parseInt(m[1], 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function mix(a, b, t) {
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
}

export function shade(c, f) {
  return [Math.min(255, c[0] * f), Math.min(255, c[1] * f), Math.min(255, c[2] * f)];
}

export class Canvas {
  constructor(w, h) {
    this.w = w;
    this.h = h;
    this.buf = Buffer.alloc(w * h * 3);
  }

  px(x, y, c, a = 1) {
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 3;
    const b = this.buf;
    if (a >= 1) { b[i] = c[0]; b[i + 1] = c[1]; b[i + 2] = c[2]; return; }
    b[i] = b[i] + (c[0] - b[i]) * a; b[i + 1] = b[i + 1] + (c[1] - b[i + 1]) * a; b[i + 2] = b[i + 2] + (c[2] - b[i + 2]) * a;
  }

  span(y, x0, x1, c, a = 1) {
    y = Math.round(y);
    if (y < 0 || y >= this.h) return;
    let a0 = Math.max(0, Math.ceil(x0));
    const a1 = Math.min(this.w - 1, Math.floor(x1));
    if (a >= 1) {
      for (let i = (y * this.w + a0) * 3; a0 <= a1; a0++, i += 3) { this.buf[i] = c[0]; this.buf[i + 1] = c[1]; this.buf[i + 2] = c[2]; }
    } else for (; a0 <= a1; a0++) this.px(a0, y, c, a);
  }

  vgradient(top, bottom) {
    for (let y = 0; y < this.h; y++) this.span(y, 0, this.w - 1, mix(top, bottom, y / (this.h - 1)));
  }

  rect(x, y, w, h, c, a = 1) {
    for (let yy = Math.max(0, Math.round(y)); yy < Math.min(this.h, Math.round(y + h)); yy++) this.span(yy, x, x + w - 1, c, a);
  }

  ellipse(cx, cy, rx, ry, c, a = 1) {
    if (rx <= 0 || ry <= 0) return;
    for (let y = Math.max(0, Math.floor(cy - ry)); y <= Math.min(this.h - 1, Math.ceil(cy + ry)); y++) {
      const dy = (y - cy) / ry;
      if (Math.abs(dy) > 1) continue;
      const dx = rx * Math.sqrt(1 - dy * dy);
      this.span(y, cx - dx, cx + dx, c, a);
    }
  }

  circle(cx, cy, r, c, a = 1) { this.ellipse(cx, cy, r, r, c, a); }

  /** Rounded rectangle (capsule-ish body shapes). */
  rrect(x, y, w, h, r, c, a = 1) {
    r = Math.min(r, w / 2, h / 2);
    for (let yy = Math.max(0, Math.floor(y)); yy < Math.min(this.h, Math.ceil(y + h)); yy++) {
      let inset = 0;
      if (yy < y + r) inset = r - Math.sqrt(Math.max(0, r * r - (y + r - yy) ** 2));
      else if (yy > y + h - r) inset = r - Math.sqrt(Math.max(0, r * r - (yy - (y + h - r)) ** 2));
      this.span(yy, x + inset, x + w - inset, c, a);
    }
  }

  polygon(pts, c, a = 1) {
    if (pts.length < 3) return;
    const ys = pts.map((p) => p[1]);
    const y0 = Math.max(0, Math.floor(Math.min(...ys)));
    const y1 = Math.min(this.h - 1, Math.ceil(Math.max(...ys)));
    for (let y = y0; y <= y1; y++) {
      const xs = [];
      for (let i = 0; i < pts.length; i++) {
        const [ax, ay] = pts[i];
        const [bx, by] = pts[(i + 1) % pts.length];
        if ((ay <= y && by > y) || (by <= y && ay > y)) xs.push(ax + ((y - ay) / (by - ay)) * (bx - ax));
      }
      xs.sort((p, q) => p - q);
      for (let i = 0; i + 1 < xs.length; i += 2) this.span(y, xs[i], xs[i + 1], c, a);
    }
  }

  line(x0, y0, x1, y1, width, c, a = 1) {
    const dx = x1 - x0;
    const dy = y1 - y0;
    const len = Math.hypot(dx, dy) || 1;
    const nx = (-dy / len) * (width / 2);
    const ny = (dx / len) * (width / 2);
    this.polygon([[x0 + nx, y0 + ny], [x1 + nx, y1 + ny], [x1 - nx, y1 - ny], [x0 - nx, y0 - ny]], c, a);
    this.circle(x0, y0, width / 2, c, a);
    this.circle(x1, y1, width / 2, c, a);
  }

  /** Multiply whole frame (night / lighting) and optional desaturate (flashback). */
  grade(mult, desat = 0, tint = [255, 255, 255]) {
    const b = this.buf;
    for (let i = 0; i < b.length; i += 3) {
      let r = b[i] * mult * (tint[0] / 255);
      let g = b[i + 1] * mult * (tint[1] / 255);
      let bl = b[i + 2] * mult * (tint[2] / 255);
      if (desat) { const l = 0.3 * r + 0.59 * g + 0.11 * bl; r += (l - r) * desat; g += (l - g) * desat; bl += (l - bl) * desat; }
      b[i] = Math.min(255, r); b[i + 1] = Math.min(255, g); b[i + 2] = Math.min(255, bl);
    }
  }

  /** Copies a scaled/cropped view of src into this canvas (virtual camera). */
  blitCamera(src, cx, cy, zoom, jx = 0, jy = 0) {
    const w = this.w;
    const h = this.h;
    const viewW = src.w / zoom;
    const viewH = src.h / zoom;
    let x0 = Math.min(Math.max(0, cx - viewW / 2 + jx), src.w - viewW);
    let y0 = Math.min(Math.max(0, cy - viewH / 2 + jy), src.h - viewH);
    const sx = viewW / w;
    const sy = viewH / h;
    const s = src.buf;
    const d = this.buf;
    for (let y = 0; y < h; y++) {
      const syy = Math.min(src.h - 1, Math.floor(y0 + y * sy));
      let di = y * w * 3;
      for (let x = 0; x < w; x++, di += 3) {
        const sxx = Math.min(src.w - 1, Math.floor(x0 + x * sx));
        const si = (syy * src.w + sxx) * 3;
        d[di] = s[si]; d[di + 1] = s[si + 1]; d[di + 2] = s[si + 2];
      }
    }
  }
}
