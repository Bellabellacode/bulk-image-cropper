import { maxCropSize, resolveCrop, clamp } from './crop.js';
import { loadModels, detectSubjects, smartCrop } from './detect.js';

// ---------- constants ----------
const WORK_MAX = 1200; // long edge of the downscaled copy used for detection and previews
const THUMB_W = 400; // pixel width of card thumbnails
const MIN_DIM = 16;
const MAX_DIM = 10000;
const STORE_SETTINGS = 'bic.settings.v1';
const STORE_PRESETS = 'bic.presets.v1';

const METHOD_LABEL = {
  face: 'Face',
  faces: 'Faces',
  person: 'Person',
  object: 'Object',
  smart: 'Smart crop',
  center: 'Centre',
  manual: 'Adjusted',
};
const METHOD_HELP = {
  face: 'Centred on the detected face.',
  faces: 'Framed around all detected faces.',
  person: 'Centred on the detected person.',
  object: 'Centred on the main detected object.',
  smart: 'No face or person found; centred on the most eye-catching area.',
  center: 'Nothing detected; centred on the middle of the image.',
  manual: 'You adjusted this crop.',
};

// ---------- state ----------
const state = {
  items: [],
  out: { w: 1200, h: 800 },
  tightFaces: false,
  format: 'image/jpeg',
  quality: 85,
  pattern: '{name}-{w}x{h}',
  presets: [],
  busy: false,
  exporting: false,
};
let nextId = 1;
const queue = [];

// ---------- elements ----------
const $ = (id) => document.getElementById(id);
const el = {
  outW: $('out-w'), outH: $('out-h'), swap: $('swap-dims'), ratioNote: $('ratio-note'),
  presetSelect: $('preset-select'), presetName: $('preset-name'), savePreset: $('save-preset'), deletePreset: $('delete-preset'),
  tightFaces: $('tight-faces'),
  format: $('format'), quality: $('quality'), qualityOut: $('quality-out'), qualityWrap: $('quality-wrap'),
  pattern: $('name-pattern'), download: $('download'),
  dropzone: $('dropzone'), fileInput: $('file-input'), status: $('status'), clearAll: $('clear-all'), grid: $('grid'),
  editor: $('editor'), editorTitle: $('editor-title'), editorCanvas: $('editor-canvas'), editorZoom: $('editor-zoom'),
  editorReset: $('editor-reset'), editorPrev: $('editor-prev'), editorNext: $('editor-next'),
  cardTemplate: $('card-template'),
};

// ---------- persistence ----------
function loadStored() {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_SETTINGS) || '{}');
    if (validDim(s.w) && validDim(s.h)) state.out = { w: s.w, h: s.h };
    if (typeof s.tightFaces === 'boolean') state.tightFaces = s.tightFaces;
    if (['image/jpeg', 'image/webp', 'image/png'].includes(s.format)) state.format = s.format;
    if (Number.isFinite(s.quality)) state.quality = clamp(Math.round(s.quality), 50, 100);
    if (typeof s.pattern === 'string' && s.pattern.trim()) state.pattern = s.pattern;
    const p = JSON.parse(localStorage.getItem(STORE_PRESETS) || '[]');
    if (Array.isArray(p)) state.presets = p.filter((x) => x && typeof x.name === 'string' && validDim(x.w) && validDim(x.h));
  } catch {
    /* ignore corrupt storage */
  }
}
function saveSettings() {
  const { out, tightFaces, format, quality, pattern } = state;
  try {
    localStorage.setItem(STORE_SETTINGS, JSON.stringify({ w: out.w, h: out.h, tightFaces, format, quality, pattern }));
  } catch { /* storage full or disabled */ }
}
function savePresets() {
  try { localStorage.setItem(STORE_PRESETS, JSON.stringify(state.presets)); } catch { /* ignore */ }
}
function validDim(v) {
  return Number.isInteger(v) && v >= MIN_DIM && v <= MAX_DIM;
}

// ---------- settings UI ----------
function syncSettingsUI() {
  el.outW.value = state.out.w;
  el.outH.value = state.out.h;
  el.tightFaces.checked = state.tightFaces;
  el.format.value = state.format;
  el.quality.value = state.quality;
  el.qualityOut.textContent = state.quality;
  el.qualityWrap.hidden = state.format === 'image/png';
  el.pattern.value = state.pattern;
  updateRatioNote();
  renderPresets();
}

function updateRatioNote() {
  const { w, h } = state.out;
  const g = gcd(w, h);
  const [rw, rh] = [w / g, h / g];
  const ratio = rw <= 50 && rh <= 50 ? `${rw}:${rh}` : `${(w / h).toFixed(2)}:1`;
  el.ratioNote.textContent = `Aspect ratio ${ratio}${w === h ? ' (square)' : w > h ? ' (landscape)' : ' (portrait)'}`;
}
function gcd(a, b) { return b ? gcd(b, a % b) : a; }

function renderPresets() {
  const current = matchingPreset();
  el.presetSelect.replaceChildren(new Option(state.presets.length ? 'Choose a saved size…' : 'No saved sizes yet', ''));
  for (const [i, p] of state.presets.entries()) {
    el.presetSelect.add(new Option(`${p.name} (${p.w} × ${p.h})`, String(i)));
  }
  el.presetSelect.value = current >= 0 ? String(current) : '';
  el.deletePreset.disabled = current < 0;
}
function matchingPreset() {
  const sel = el.presetSelect.value;
  const i = sel === '' ? -1 : Number(sel);
  const p = state.presets[i];
  if (p && p.w === state.out.w && p.h === state.out.h) return i;
  return state.presets.findIndex((x) => x.w === state.out.w && x.h === state.out.h);
}

let dimsTimer = 0;
function onDimsInput() {
  clearTimeout(dimsTimer);
  dimsTimer = setTimeout(() => {
    const w = Math.round(Number(el.outW.value));
    const h = Math.round(Number(el.outH.value));
    if (!validDim(w) || !validDim(h)) {
      el.ratioNote.textContent = `Width and height must be between ${MIN_DIM} and ${MAX_DIM} px.`;
      return;
    }
    setDims(w, h);
  }, 250);
}
function setDims(w, h) {
  if (w === state.out.w && h === state.out.h) return;
  state.out = { w, h };
  el.outW.value = w;
  el.outH.value = h;
  saveSettings();
  updateRatioNote();
  renderPresets();
  // Manual adjustments keep their centre and zoom, re-fitted to the new shape.
  for (const item of state.items) {
    if (item.status === 'ready' && needsSmart(item) && !item.smart.has(aspectKey())) enqueue(item, 'smart');
  }
  renderAllCards();
  updateStatus();
}

// ---------- items ----------
function addFiles(fileList) {
  const files = [...fileList].filter((f) => f.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|avif|bmp|heic|heif)$/i.test(f.name));
  if (!files.length) return;
  for (const file of files) {
    const item = {
      id: nextId++,
      file,
      name: file.name.replace(/\.[^.]+$/, ''),
      status: 'loading',
      error: '',
      origW: 0, origH: 0, scale: 1,
      bitmap: null,
      detection: null,
      smart: new Map(),
      override: null,
      card: null,
    };
    state.items.push(item);
    createCard(item);
    enqueue(item, 'analyze');
  }
  loadModels(); // start downloading models right away
  updateStatus();
}

function removeItem(item) {
  item.removed = true;
  item.bitmap?.close?.();
  item.card?.remove();
  state.items = state.items.filter((x) => x !== item);
  updateStatus();
}

function aspectKey() { return `${state.out.w}x${state.out.h}`; }
function needsSmart(item) {
  const d = item.detection;
  return !!d && !d.faces.length && !d.person && !d.object;
}
function analysisFor(item) {
  const d = item.detection || { faces: [], person: null, object: null };
  return { ...d, smart: item.smart.get(aspectKey()) || null };
}
function cropFor(item) {
  return resolveCrop(item.origW, item.origH, state.out.w, state.out.h, analysisFor(item), item.override, { tightFaces: state.tightFaces });
}

// ---------- queue ----------
function enqueue(item, task) {
  if (!queue.some((q) => q.item === item && q.task === task)) queue.push({ item, task });
  if (item.card) item.card.classList.add('pending');
  runQueue();
}

async function runQueue() {
  if (state.busy) return;
  state.busy = true;
  updateStatus();
  while (queue.length) {
    const { item, task } = queue.shift();
    if (item.removed) continue;
    try {
      if (task === 'analyze') await analyze(item);
      else if (task === 'smart') await computeSmart(item);
    } catch (e) {
      console.error(e);
      item.status = 'error';
      item.error = /heic|heif/i.test(item.file.name) || /hei[cf]/i.test(item.file.type)
        ? "Can't open HEIC; convert to JPG first"
        : "Can't open this file";
    }
    if (!queue.some((q) => q.item === item)) item.card?.classList.remove('pending');
    renderCard(item);
    updateStatus();
    await new Promise((r) => setTimeout(r)); // keep the page responsive
  }
  state.busy = false;
  updateStatus();
}

const scratch = document.createElement('canvas');

async function analyze(item) {
  const full = await createImageBitmap(item.file);
  item.origW = full.width;
  item.origH = full.height;
  item.scale = Math.min(1, WORK_MAX / Math.max(full.width, full.height));
  scratch.width = Math.max(1, Math.round(full.width * item.scale));
  scratch.height = Math.max(1, Math.round(full.height * item.scale));
  const ctx = scratch.getContext('2d');
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(full, 0, 0, scratch.width, scratch.height);
  full.close();
  item.bitmap = await createImageBitmap(scratch);
  item.detection = await detectSubjects(scratch, item.scale);
  if (needsSmart(item)) await computeSmart(item, true);
  if (item.removed) { item.bitmap.close(); return; }
  item.status = 'ready';
}

async function computeSmart(item, scratchReady = false) {
  const key = aspectKey();
  if (item.smart.has(key) || !item.bitmap) return;
  if (!scratchReady) {
    scratch.width = item.bitmap.width;
    scratch.height = item.bitmap.height;
    scratch.getContext('2d').drawImage(item.bitmap, 0, 0);
  }
  item.smart.set(key, await smartCrop(scratch, item.scale, state.out.w, state.out.h));
}

// ---------- cards ----------
function createCard(item) {
  const node = el.cardTemplate.content.firstElementChild.cloneNode(true);
  node.querySelector('.card-name').textContent = item.file.name;
  node.querySelector('.card-name').title = item.file.name;
  node.querySelector('.thumb-btn').addEventListener('click', () => item.status === 'ready' && openEditor(item));
  node.querySelector('.remove').addEventListener('click', () => removeItem(item));
  node.querySelector('.remove').setAttribute('aria-label', `Remove ${item.file.name}`);
  item.card = node;
  el.grid.append(node);
  renderCard(item);
}

function renderCard(item) {
  const card = item.card;
  if (!card) return;
  const canvas = card.querySelector('.thumb');
  const badges = card.querySelector('.badges');
  const { w: ow, h: oh } = state.out;
  // Thumbnails keep the output shape, within sensible limits so very tall or wide sizes stay visible.
  const r = clamp(ow / oh, 0.4, 3);
  canvas.width = THUMB_W;
  canvas.height = Math.round(THUMB_W / r);
  const ctx = canvas.getContext('2d');
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  badges.replaceChildren();

  if (item.status === 'error') {
    badges.append(badge(item.error, 'warn'));
    return;
  }
  if (item.status !== 'ready') {
    badges.append(badge('Analysing…', 'neutral'));
    return;
  }

  const { crop, method } = cropFor(item);
  const s = item.scale;
  // Letterbox if the thumbnail ratio was clamped.
  const dr = ow / oh;
  let dw = canvas.width, dh = canvas.height;
  if (dr > r) dh = dw / dr; else if (dr < r) dw = dh * dr;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(item.bitmap, crop.x * s, crop.y * s, crop.w * s, crop.h * s, (canvas.width - dw) / 2, (canvas.height - dh) / 2, dw, dh);

  const label = method === 'faces' ? `Faces (${item.detection.faces.length})` : METHOD_LABEL[method];
  badges.append(badge(label, method === 'center' ? 'neutral' : '', METHOD_HELP[method]));
  const up = ow / crop.w;
  if (up > 1.05) {
    badges.append(badge(`Upscaled ${up.toFixed(1)}×`, 'warn', `The original is smaller than ${ow}×${oh} here, so this image may look soft.`));
  }
}

function badge(text, kind = '', title = '') {
  const b = document.createElement('span');
  b.className = `badge ${kind}`.trim();
  b.textContent = text;
  if (title) b.title = title;
  return b;
}

function renderAllCards() {
  for (const item of state.items) renderCard(item);
}

function updateStatus() {
  const total = state.items.length;
  const ready = state.items.filter((i) => i.status === 'ready').length;
  const errors = state.items.filter((i) => i.status === 'error').length;
  const loading = total - ready - errors;
  el.clearAll.hidden = total === 0;
  el.download.disabled = ready === 0 || state.busy || state.exporting;
  el.download.textContent = ready > 1 ? `Download ${ready} images (.zip)` : 'Download';

  if (state.exporting) return;
  if (!total) { el.status.textContent = 'No images yet.'; return; }
  const parts = [];
  if (loading) parts.push(`Analysing ${ready + errors + 1} of ${total}…`);
  else if (state.busy) parts.push('Updating crops for the new size…');
  else parts.push(`${ready} image${ready === 1 ? '' : 's'} ready. Click any image to adjust its crop.`);
  if (errors) parts.push(`${errors} couldn't be opened.`);
  el.status.textContent = parts.join(' ');
}

// ---------- editor ----------
const ed = { item: null, d: 1, drag: null };

function readyItems() { return state.items.filter((i) => i.status === 'ready'); }

function openEditor(item) {
  ed.item = item;
  el.editorTitle.textContent = `Adjust crop: ${item.file.name}`;
  if (!el.editor.open) el.editor.showModal();
  layoutEditor();
  const list = readyItems();
  const idx = list.indexOf(item);
  el.editorPrev.disabled = idx <= 0;
  el.editorNext.disabled = idx >= list.length - 1;
  el.editorCanvas.focus();
}

function layoutEditor() {
  const item = ed.item;
  if (!item) return;
  const maxW = Math.min(window.innerWidth * 0.94, 1000) - 24;
  const maxH = window.innerHeight * 0.94 - 200;
  const d = Math.min(maxW / item.origW, maxH / item.origH);
  ed.d = d;
  const dpr = window.devicePixelRatio || 1;
  const c = el.editorCanvas;
  c.style.width = `${Math.round(item.origW * d)}px`;
  c.style.height = `${Math.round(item.origH * d)}px`;
  c.width = Math.round(item.origW * d * dpr);
  c.height = Math.round(item.origH * d * dpr);
  drawEditor();
}

function currentZoom(crop) {
  return maxCropSize(ed.item.origW, ed.item.origH, state.out.w, state.out.h).w / crop.w;
}

function drawEditor() {
  const item = ed.item;
  const c = el.editorCanvas;
  const ctx = c.getContext('2d');
  const k = c.width / item.origW; // canvas px per original px
  const { crop } = cropFor(item);
  ctx.clearRect(0, 0, c.width, c.height);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(item.bitmap, 0, 0, c.width, c.height);

  // dim outside the crop
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.55)';
  ctx.beginPath();
  ctx.rect(0, 0, c.width, c.height);
  ctx.rect(crop.x * k, crop.y * k, crop.w * k, crop.h * k);
  ctx.fill('evenodd');
  ctx.restore();

  // detected faces, faint
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.5)';
  const px = window.devicePixelRatio || 1;
  ctx.lineWidth = px;
  ctx.setLineDash([4 * px, 4 * px]);
  for (const f of item.detection?.faces || []) ctx.strokeRect(f.x * k, f.y * k, f.w * k, f.h * k);
  ctx.restore();

  // crop frame + rule of thirds
  const x = crop.x * k, y = crop.y * k, w = crop.w * k, h = crop.h * k;
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  ctx.lineWidth = 1;
  ctx.beginPath();
  for (const t of [1 / 3, 2 / 3]) {
    ctx.moveTo(x + w * t, y); ctx.lineTo(x + w * t, y + h);
    ctx.moveTo(x, y + h * t); ctx.lineTo(x + w, y + h * t);
  }
  ctx.stroke();
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 2 * (window.devicePixelRatio || 1);
  ctx.strokeRect(x, y, w, h);
  ctx.restore();

  el.editorZoom.value = currentZoom(crop).toFixed(2);
}

function setOverrideFromCrop(crop, patch = {}) {
  ed.item.override = { cx: crop.x + crop.w / 2, cy: crop.y + crop.h / 2, zoom: currentZoom(crop), ...patch };
}

el.editorCanvas.addEventListener('pointerdown', (e) => {
  if (!ed.item) return;
  const { crop } = cropFor(ed.item);
  ed.drag = { x: e.clientX, y: e.clientY, cx: crop.x + crop.w / 2, cy: crop.y + crop.h / 2, zoom: currentZoom(crop) };
  el.editorCanvas.setPointerCapture(e.pointerId);
  el.editorCanvas.classList.add('dragging');
});
el.editorCanvas.addEventListener('pointermove', (e) => {
  if (!ed.drag) return;
  const { x, y, cx, cy, zoom } = ed.drag;
  ed.item.override = { cx: cx + (e.clientX - x) / ed.d, cy: cy + (e.clientY - y) / ed.d, zoom };
  drawEditor();
});
const endDrag = () => {
  if (!ed.drag) return;
  ed.drag = null;
  el.editorCanvas.classList.remove('dragging');
  // Store the clamped position so the next drag starts where the box actually is.
  setOverrideFromCrop(cropFor(ed.item).crop);
};
el.editorCanvas.addEventListener('pointerup', endDrag);
el.editorCanvas.addEventListener('pointercancel', endDrag);

el.editorCanvas.tabIndex = 0;
el.editorCanvas.setAttribute('aria-label', 'Crop area. Use arrow keys to move the crop.');
el.editorCanvas.addEventListener('keydown', (e) => {
  const dirs = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
  const dir = dirs[e.key];
  if (!dir) return;
  e.preventDefault();
  const { crop } = cropFor(ed.item);
  const step = crop.w * (e.shiftKey ? 0.1 : 0.01);
  setOverrideFromCrop(crop, { cx: crop.x + crop.w / 2 + dir[0] * step, cy: crop.y + crop.h / 2 + dir[1] * step });
  setOverrideFromCrop(cropFor(ed.item).crop);
  drawEditor();
});

el.editorCanvas.addEventListener('wheel', (e) => {
  e.preventDefault();
  const { crop } = cropFor(ed.item);
  const zoom = clamp(currentZoom(crop) * (e.deltaY < 0 ? 1.06 : 1 / 1.06), 1, 6);
  setOverrideFromCrop(crop, { zoom });
  drawEditor();
}, { passive: false });

el.editorZoom.addEventListener('input', () => {
  const { crop } = cropFor(ed.item);
  setOverrideFromCrop(crop, { zoom: Number(el.editorZoom.value) });
  drawEditor();
});
el.editorReset.addEventListener('click', () => { ed.item.override = null; drawEditor(); });
el.editorPrev.addEventListener('click', () => stepEditor(-1));
el.editorNext.addEventListener('click', () => stepEditor(1));
function stepEditor(delta) {
  const list = readyItems();
  const next = list[list.indexOf(ed.item) + delta];
  if (!next) return;
  renderCard(ed.item);
  openEditor(next);
}
el.editor.addEventListener('close', () => {
  if (ed.item) renderCard(ed.item);
  ed.item = null;
});
window.addEventListener('resize', () => { if (el.editor.open) layoutEditor(); });

// ---------- export ----------
const EXT = { 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/png': 'png' };

function renderOutput(src, crop, outW, outH, opaque) {
  // Halve in steps while the source is much larger than the output, for sharper downscaling.
  let source = src, sx = crop.x, sy = crop.y, sw = crop.w, sh = crop.h;
  while (sw / 2 >= outW && sh / 2 >= outH) {
    const step = document.createElement('canvas');
    step.width = Math.round(sw / 2);
    step.height = Math.round(sh / 2);
    const sctx = step.getContext('2d');
    sctx.imageSmoothingQuality = 'high';
    sctx.drawImage(source, sx, sy, sw, sh, 0, 0, step.width, step.height);
    source = step; sx = 0; sy = 0; sw = step.width; sh = step.height;
  }
  const out = document.createElement('canvas');
  out.width = outW;
  out.height = outH;
  const ctx = out.getContext('2d');
  if (opaque) { ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, outW, outH); }
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, sx, sy, sw, sh, 0, 0, outW, outH);
  return out;
}

function fileNameFor(item, n, used) {
  const { w, h } = state.out;
  const pi = matchingPreset();
  const preset = pi >= 0 ? state.presets[pi].name : `${w}x${h}`;
  let base = (state.pattern || '{name}')
    .replaceAll('{name}', item.name)
    .replaceAll('{w}', w)
    .replaceAll('{h}', h)
    .replaceAll('{n}', String(n).padStart(2, '0'))
    .replaceAll('{preset}', preset)
    .replace(/[\\/:*?"<>|\u0000-\u001f]+/g, '-')
    .trim() || item.name;
  let name = `${base}.${EXT[state.format]}`;
  for (let i = 2; used.has(name.toLowerCase()); i++) name = `${base}-${i}.${EXT[state.format]}`;
  used.add(name.toLowerCase());
  return name;
}

async function exportAll() {
  const list = readyItems();
  if (!list.length) return;
  state.exporting = true;
  updateStatus();
  const used = new Set();
  const files = [];
  try {
    for (const [i, item] of list.entries()) {
      el.status.textContent = `Exporting ${i + 1} of ${list.length}…`;
      const full = await createImageBitmap(item.file);
      const { crop } = cropFor(item);
      const canvas = renderOutput(full, crop, state.out.w, state.out.h, state.format === 'image/jpeg');
      full.close();
      const blob = await new Promise((res, rej) =>
        canvas.toBlob((b) => (b ? res(b) : rej(new Error('Encoding failed'))), state.format, state.quality / 100));
      files.push({ name: fileNameFor(item, i + 1, used), blob });
      await new Promise((r) => setTimeout(r));
    }
    if (files.length === 1) {
      downloadBlob(files[0].blob, files[0].name);
    } else {
      el.status.textContent = 'Building zip…';
      const zip = new window.JSZip();
      for (const f of files) zip.file(f.name, f.blob);
      const blob = await zip.generateAsync({ type: 'blob', compression: 'STORE' });
      const pi = matchingPreset();
      const label = (pi >= 0 ? state.presets[pi].name : `${state.out.w}x${state.out.h}`).replace(/[^\w-]+/g, '-');
      downloadBlob(blob, `cropped-${label}.zip`);
    }
  } catch (e) {
    console.error(e);
    alert(`Export failed: ${e.message}`);
  } finally {
    state.exporting = false;
    updateStatus();
  }
}

function downloadBlob(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}

// ---------- wiring ----------
el.outW.addEventListener('input', onDimsInput);
el.outH.addEventListener('input', onDimsInput);
el.swap.addEventListener('click', () => setDims(state.out.h, state.out.w));

el.presetSelect.addEventListener('change', () => {
  const p = state.presets[Number(el.presetSelect.value)];
  el.deletePreset.disabled = !p;
  if (p) {
    el.presetName.value = p.name;
    setDims(p.w, p.h);
  }
});
el.savePreset.addEventListener('click', () => {
  const name = el.presetName.value.trim() || `${state.out.w} × ${state.out.h}`;
  const existing = state.presets.findIndex((p) => p.name.toLowerCase() === name.toLowerCase());
  const preset = { name, w: state.out.w, h: state.out.h };
  if (existing >= 0) state.presets[existing] = preset; else state.presets.push(preset);
  state.presets.sort((a, b) => a.name.localeCompare(b.name));
  savePresets();
  renderPresets();
  el.presetSelect.value = String(state.presets.findIndex((p) => p.name === name));
  el.deletePreset.disabled = false;
});
el.deletePreset.addEventListener('click', () => {
  const i = Number(el.presetSelect.value);
  const p = state.presets[i];
  if (!p || !confirm(`Delete the saved size "${p.name}"?`)) return;
  state.presets.splice(i, 1);
  savePresets();
  el.presetName.value = '';
  renderPresets();
});

el.tightFaces.addEventListener('change', () => {
  state.tightFaces = el.tightFaces.checked;
  saveSettings();
  renderAllCards();
});
el.format.addEventListener('change', () => {
  state.format = el.format.value;
  el.qualityWrap.hidden = state.format === 'image/png';
  saveSettings();
});
el.quality.addEventListener('input', () => {
  state.quality = Number(el.quality.value);
  el.qualityOut.textContent = state.quality;
  saveSettings();
});
el.pattern.addEventListener('change', () => {
  state.pattern = el.pattern.value.trim() || '{name}-{w}x{h}';
  el.pattern.value = state.pattern;
  saveSettings();
});
el.download.addEventListener('click', exportAll);
el.clearAll.addEventListener('click', () => {
  if (!confirm('Remove all images?')) return;
  queue.length = 0;
  for (const item of [...state.items]) removeItem(item);
});

// file picking and drag-and-drop
el.dropzone.addEventListener('click', () => el.fileInput.click());
el.dropzone.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); el.fileInput.click(); }
});
el.fileInput.addEventListener('change', () => { addFiles(el.fileInput.files); el.fileInput.value = ''; });
['dragenter', 'dragover'].forEach((t) => window.addEventListener(t, (e) => {
  if (!e.dataTransfer?.types.includes('Files')) return;
  e.preventDefault();
  el.dropzone.classList.add('over');
}));
['dragleave', 'drop'].forEach((t) => window.addEventListener(t, (e) => {
  if (t === 'dragleave' && e.relatedTarget) return;
  el.dropzone.classList.remove('over');
}));
window.addEventListener('drop', (e) => {
  if (!e.dataTransfer?.files.length) return;
  e.preventDefault();
  addFiles(e.dataTransfer.files);
});

// ---------- start ----------
loadStored();
syncSettingsUI();
updateStatus();
