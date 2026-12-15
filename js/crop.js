// Pure crop geometry. All coordinates are in original-image pixels.
// A box is { x, y, w, h }. A crop is a box with the output's aspect ratio.

/** Where the face centre sits, as a fraction of the crop height from the top. */
export const FACE_LINE = 0.4;

/** In headshot mode, the share of the crop height the face box should fill. */
export const HEADSHOT_FACE_SHARE = 0.38;

/** Largest crop with the output's aspect ratio that fits inside the image. */
export function maxCropSize(imgW, imgH, outW, outH) {
  const ratio = outW / outH;
  if (imgW / imgH > ratio) return { w: imgH * ratio, h: imgH };
  return { w: imgW, h: imgW / ratio };
}

/** Crop of the given zoom (1 = largest possible) centred on (cx, cy), kept inside the image. */
export function placeCrop(imgW, imgH, outW, outH, cx, cy, zoom = 1) {
  const base = maxCropSize(imgW, imgH, outW, outH);
  const z = Math.max(1, zoom);
  const w = base.w / z;
  const h = base.h / z;
  const x = clamp(cx - w / 2, 0, imgW - w);
  const y = clamp(cy - h / 2, 0, imgH - h);
  return { x, y, w, h };
}

/**
 * Decide the automatic crop centre and zoom from what detection found.
 * analysis: { faces: box[], person: box|null, object: box|null, smart: box|null }
 * Returns { cx, cy, zoom, method }.
 */
export function autoTarget(imgW, imgH, outW, outH, analysis, { tightFaces = false } = {}) {
  const base = maxCropSize(imgW, imgH, outW, outH);
  const ratio = outW / outH;
  const a = analysis || {};

  if (a.faces && a.faces.length) {
    const u = unionBox(a.faces);
    let zoom = 1;
    if (tightFaces) {
      // Face fills HEADSHOT_FACE_SHARE of the height, and the crop stays wide enough for all faces.
      const wantH = Math.max(u.h / HEADSHOT_FACE_SHARE, (u.w * 1.6) / ratio);
      zoom = clamp(base.h / wantH, 1, 8);
    }
    const h = base.h / zoom;
    // Put the face centre on FACE_LINE: crop centre = face centre + (0.5 - FACE_LINE) * h.
    return {
      cx: u.x + u.w / 2,
      cy: u.y + u.h / 2 + (0.5 - FACE_LINE) * h,
      zoom,
      method: a.faces.length > 1 ? 'faces' : 'face',
    };
  }

  if (a.person) {
    const b = a.person;
    const h = base.h;
    // If the person is taller than the crop, keep their head: align near the top of the box.
    const cy = b.h <= h * 0.9 ? b.y + b.h / 2 : b.y - 0.04 * h + h / 2;
    return { cx: b.x + b.w / 2, cy, zoom: 1, method: 'person' };
  }

  if (a.object) {
    const b = a.object;
    return { cx: b.x + b.w / 2, cy: b.y + b.h / 2, zoom: 1, method: 'object' };
  }

  if (a.smart) {
    const b = a.smart;
    return { cx: b.x + b.w / 2, cy: b.y + b.h / 2, zoom: 1, method: 'smart' };
  }

  return { cx: imgW / 2, cy: imgH / 2, zoom: 1, method: 'center' };
}

/** The final crop for an image: the manual override if there is one, otherwise automatic. */
export function resolveCrop(imgW, imgH, outW, outH, analysis, override, opts) {
  if (override) {
    return { crop: placeCrop(imgW, imgH, outW, outH, override.cx, override.cy, override.zoom), method: 'manual' };
  }
  const t = autoTarget(imgW, imgH, outW, outH, analysis, opts);
  return { crop: placeCrop(imgW, imgH, outW, outH, t.cx, t.cy, t.zoom), method: t.method };
}

export function unionBox(boxes) {
  let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
  for (const b of boxes) {
    x1 = Math.min(x1, b.x);
    y1 = Math.min(y1, b.y);
    x2 = Math.max(x2, b.x + b.w);
    y2 = Math.max(y2, b.y + b.h);
  }
  return { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
}

/** Keep the main subjects: boxes at least `share` of the largest box's area (drops background faces). */
export function keepProminent(boxes, share) {
  if (!boxes.length) return boxes;
  const maxArea = Math.max(...boxes.map((b) => b.w * b.h));
  return boxes.filter((b) => b.w * b.h >= share * maxArea);
}

export function clamp(v, lo, hi) {
  if (hi < lo) return lo;
  return Math.min(Math.max(v, lo), hi);
}
