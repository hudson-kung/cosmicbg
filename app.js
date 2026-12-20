// CosmicBG — browser-only background remover with an erase/restore brush editor.
// AI cutouts come from @imgly/background-removal (ONNX model, runs locally in the browser).

const LIB_URL = 'https://cdn.jsdelivr.net/npm/@imgly/background-removal@1.7.0/+esm';
const MAX_SIDE = 5000;      // larger images are scaled down to keep the editor responsive
const MAX_HISTORY = 40;

const $ = (id) => document.getElementById(id);
const els = {
  fileInput: $('fileInput'), fileList: $('fileList'), emptyListHint: $('emptyListHint'),
  dropzone: $('dropzone'), viewport: $('viewport'), stage: $('stage'), canvas: $('canvas'),
  brushCursor: $('brushCursor'), overlay: $('overlay'), overlayText: $('overlayText'), overlayBar: $('overlayBar'),
  zoomLabel: $('zoomLabel'), dims: $('dims'), compareBtn: $('compareBtn'),
  sizeInput: $('sizeInput'), sizeOut: $('sizeOut'), hardInput: $('hardInput'), hardOut: $('hardOut'),
  ghostInput: $('ghostInput'), toolSeg: $('toolSeg'),
  undoBtn: $('undoBtn'), redoBtn: $('redoBtn'), resetAiBtn: $('resetAiBtn'), restoreAllBtn: $('restoreAllBtn'),
  qualitySelect: $('qualitySelect'), rerunBtn: $('rerunBtn'), tolInput: $('tolInput'), tolOut: $('tolOut'), colorBtn: $('colorBtn'),
  swatches: $('swatches'), customColor: $('customColor'),
  downloadBtn: $('downloadBtn'), downloadAllBtn: $('downloadAllBtn'), dragShade: $('dragShade'), toasts: $('toasts'),
};
const ctx = els.canvas.getContext('2d');

const state = {
  items: [],
  current: null,
  tool: 'erase',
  size: 40,          // brush diameter in screen pixels
  hardness: 70,
  ghost: false,
  bg: 'transparent',
  view: { scale: 1, x: 0, y: 0 },
  compare: false,
  spaceDown: false,
};
let uid = 0;

// ---------------------------------------------------------------- helpers
function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  return c;
}
const canvasToBlob = (c, type = 'image/png', q) => new Promise((res) => c.toBlob(res, type, q));
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const isReady = (item) => item && (item.status === 'done' || item.status === 'error');

function toast(msg, kind = '') {
  const t = document.createElement('div');
  t.className = `toast ${kind}`;
  t.textContent = msg;
  els.toasts.appendChild(t);
  setTimeout(() => t.remove(), kind === 'error' ? 6000 : 3000);
}

function baseName(name) { return name.replace(/\.[^.]+$/, ''); }

// ---------------------------------------------------------------- adding files
async function addFiles(fileList) {
  const files = [...fileList].filter((f) => f.type.startsWith('image/'));
  if (!files.length) { toast('Those files are not images.', 'error'); return; }
  for (const file of files) {
    let bmp;
    try { bmp = await createImageBitmap(file); }
    catch { toast(`Couldn't read ${file.name}`, 'error'); continue; }

    let w = bmp.width, h = bmp.height;
    const k = Math.min(1, MAX_SIDE / Math.max(w, h));
    if (k < 1) {
      w = Math.round(w * k); h = Math.round(h * k);
      toast(`${file.name} was scaled to ${w}×${h} to keep editing smooth.`);
    }
    const original = makeCanvas(w, h);
    original.getContext('2d').drawImage(bmp, 0, 0, w, h);
    bmp.close?.();

    const mask = makeCanvas(w, h);
    const mctx = mask.getContext('2d');
    mctx.fillStyle = '#000';
    mctx.fillRect(0, 0, w, h);

    const item = {
      id: ++uid, name: file.name, w, h, original, mask, aiMask: null,
      status: 'queued', progress: 0, progressText: 'Waiting in queue…',
      undo: [], redo: [], thumb: '',
    };
    updateThumb(item);
    state.items.push(item);
    if (!state.current) select(item);
    enqueue(item);
  }
  renderList();
}

// ---------------------------------------------------------------- AI queue
let libPromise = null;
function loadLib() {
  if (!libPromise) {
    libPromise = import(LIB_URL).catch((e) => { libPromise = null; throw e; });
  }
  return libPromise;
}

const queue = [];
let busy = false;

function enqueue(item) {
  if (queue.includes(item) || (busy && item.status === 'processing')) return;
  item.status = 'queued';
  item.progress = 0;
  item.progressText = 'Waiting in queue…';
  queue.push(item);
  renderList(); updateUI();
  pump();
}

async function pump() {
  if (busy) return;
  const item = queue.shift();
  if (!item) return;
  busy = true;
  try {
    await runAI(item);
    item.status = 'done';
  } catch (e) {
    console.error(e);
    item.status = 'error';
    toast(`AI removal failed for ${item.name}. You can still erase by hand or use "Remove by edge color".`, 'error');
  }
  busy = false;
  if (state.items.includes(item)) {
    updateThumb(item);
    if (item === state.current) invalidate();
  }
  renderList(); updateUI();
  pump();
}

async function runAI(item) {
  item.status = 'processing';
  item.progress = 0;
  item.progressText = 'Loading AI engine…';
  renderList(); updateUI();

  const { removeBackground } = await loadLib();
  const input = await canvasToBlob(item.original, 'image/png');

  const config = {
    model: els.qualitySelect.value,
    output: { format: 'image/png' },
    progress: (key, current, total) => {
      if (key.startsWith('fetch')) {
        item.progress = total ? current / total : 0;
        item.progressText = `Downloading AI model… ${Math.round(item.progress * 100)}%`;
      } else {
        item.progress = 1;
        item.progressText = 'Removing background…';
      }
      scheduleProgressUI();
    },
  };

  let blob;
  if ('gpu' in navigator) {
    try { blob = await removeBackground(input, { ...config, device: 'gpu' }); }
    catch (e) { console.warn('GPU inference failed, falling back to CPU', e); }
  }
  if (!blob) blob = await removeBackground(input, { ...config, device: 'cpu' });

  const bmp = await createImageBitmap(blob);
  const ai = makeCanvas(item.w, item.h);
  ai.getContext('2d').drawImage(bmp, 0, 0, item.w, item.h);
  bmp.close?.();

  if (!state.items.includes(item)) return; // removed while processing
  item.aiMask = ai;
  replaceMask(item, ai);
}

let progressRaf = 0;
function scheduleProgressUI() {
  if (progressRaf) return;
  progressRaf = requestAnimationFrame(() => { progressRaf = 0; renderList(); updateOverlay(); });
}

// ---------------------------------------------------------------- history
function pushHistory(item, x, y, before, after) {
  item.undo.push({ x, y, before, after });
  if (item.undo.length > MAX_HISTORY) item.undo.shift();
  item.redo.length = 0;
}

// Replace the whole mask (AI result, reset, restore all, color removal) as one undoable step.
function replaceMask(item, source) {
  const mctx = item.mask.getContext('2d');
  const before = mctx.getImageData(0, 0, item.w, item.h);
  mctx.save();
  mctx.globalCompositeOperation = 'copy';
  mctx.drawImage(source, 0, 0);
  mctx.restore();
  const after = mctx.getImageData(0, 0, item.w, item.h);
  pushHistory(item, 0, 0, before, after);
}

function undo() {
  const item = state.current;
  if (!isReady(item) || !item.undo.length) return;
  const step = item.undo.pop();
  item.mask.getContext('2d').putImageData(step.before, step.x, step.y);
  item.redo.push(step);
  afterMaskChange(item, step);
}

function redo() {
  const item = state.current;
  if (!isReady(item) || !item.redo.length) return;
  const step = item.redo.pop();
  item.mask.getContext('2d').putImageData(step.after, step.x, step.y);
  item.undo.push(step);
  afterMaskChange(item, step);
}

function afterMaskChange(item, rect) {
  invalidate(rect && rect.before ? { x: rect.x, y: rect.y, w: rect.before.width, h: rect.before.height } : null);
  updateThumb(item);
  renderList();
  updateUI();
}

// ---------------------------------------------------------------- rendering
let dirty = null;
let renderRaf = 0;

function invalidate(rect) {
  const item = state.current;
  if (!item) return;
  const full = { x: 0, y: 0, w: item.w, h: item.h };
  rect = rect || full;
  if (!dirty) dirty = { ...rect };
  else {
    const x1 = Math.min(dirty.x, rect.x), y1 = Math.min(dirty.y, rect.y);
    const x2 = Math.max(dirty.x + dirty.w, rect.x + rect.w), y2 = Math.max(dirty.y + dirty.h, rect.y + rect.h);
    dirty = { x: x1, y: y1, w: x2 - x1, h: y2 - y1 };
  }
  if (!renderRaf) renderRaf = requestAnimationFrame(flush);
}

function flush() {
  renderRaf = 0;
  const item = state.current;
  if (!item || !dirty) return;
  const x = Math.floor(dirty.x), y = Math.floor(dirty.y);
  const w = Math.ceil(dirty.w) + 1, h = Math.ceil(dirty.h) + 1;
  dirty = null;

  ctx.save();
  ctx.beginPath();
  ctx.rect(x, y, w, h);
  ctx.clip();
  ctx.clearRect(x, y, w, h);
  ctx.globalCompositeOperation = 'source-over';
  ctx.drawImage(item.original, 0, 0);
  if (!state.compare) {
    ctx.globalCompositeOperation = 'destination-in';
    ctx.drawImage(item.mask, 0, 0);
    if (state.ghost) {
      ctx.globalCompositeOperation = 'destination-over';
      ctx.globalAlpha = 0.3;
      ctx.drawImage(item.original, 0, 0);
    }
  }
  ctx.restore();
}

function composite(item, bg) {
  const out = makeCanvas(item.w, item.h);
  const o = out.getContext('2d');
  o.drawImage(item.original, 0, 0);
  o.globalCompositeOperation = 'destination-in';
  o.drawImage(item.mask, 0, 0);
  if (bg && bg !== 'transparent') {
    o.globalCompositeOperation = 'destination-over';
    o.fillStyle = bg;
    o.fillRect(0, 0, item.w, item.h);
  }
  return out;
}

function updateThumb(item) {
  const s = Math.min(1, 104 / Math.max(item.w, item.h));
  const t = makeCanvas(Math.max(1, Math.round(item.w * s)), Math.max(1, Math.round(item.h * s)));
  const tctx = t.getContext('2d');
  // tiny checkerboard so transparency is visible
  const sq = 6;
  for (let y = 0; y < t.height; y += sq) for (let x = 0; x < t.width; x += sq) {
    tctx.fillStyle = ((x + y) / sq) % 2 ? '#d6d6d6' : '#ffffff';
    tctx.fillRect(x, y, sq, sq);
  }
  const src = item.status === 'done' || item.aiMask ? composite(item) : item.original;
  tctx.drawImage(src, 0, 0, t.width, t.height);
  item.thumb = t.toDataURL('image/png');
}

// ---------------------------------------------------------------- view (zoom/pan)
function applyView() {
  const v = state.view;
  els.stage.style.transform = `translate(${v.x}px, ${v.y}px) scale(${v.scale})`;
  els.stage.classList.toggle('pixelated', v.scale >= 2);
  els.zoomLabel.textContent = `${Math.round(v.scale * 100)}%`;
  // keep the checkerboard squares a constant screen size
  const c = 20 / v.scale;
  els.stage.style.backgroundSize = `${c}px ${c}px`;
  els.stage.style.backgroundPosition = `0 0, 0 ${c / 2}px, ${c / 2}px ${-c / 2}px, ${-c / 2}px 0`;
}

function fit() {
  const item = state.current;
  if (!item) return;
  const vw = els.viewport.clientWidth, vh = els.viewport.clientHeight;
  const s = Math.min((vw - 48) / item.w, (vh - 48) / item.h, 1);
  state.view = { scale: s, x: (vw - item.w * s) / 2, y: (vh - item.h * s) / 2 };
  applyView();
}

function zoomAt(factor, cx, cy) {
  const v = state.view;
  const ns = clamp(v.scale * factor, 0.02, 32);
  const k = ns / v.scale;
  v.x = cx - (cx - v.x) * k;
  v.y = cy - (cy - v.y) * k;
  v.scale = ns;
  applyView();
}

function zoomCenter(factor) {
  zoomAt(factor, els.viewport.clientWidth / 2, els.viewport.clientHeight / 2);
}

function actualSize() {
  const item = state.current;
  if (!item) return;
  const vw = els.viewport.clientWidth, vh = els.viewport.clientHeight;
  state.view = { scale: 1, x: (vw - item.w) / 2, y: (vh - item.h) / 2 };
  applyView();
}

// ---------------------------------------------------------------- selection & UI
function select(item) {
  state.current = item;
  els.dropzone.hidden = !!item;
  els.viewport.hidden = !item;
  if (item) {
    els.canvas.width = item.w;
    els.canvas.height = item.h;
    els.stage.style.width = `${item.w}px`;
    els.stage.style.height = `${item.h}px`;
    els.dims.textContent = `${item.name} · ${item.w}×${item.h}`;
    fit();
    invalidate();
  } else {
    els.dims.textContent = '';
  }
  renderList();
  updateUI();
}

function removeItem(item) {
  const qi = queue.indexOf(item);
  if (qi >= 0) queue.splice(qi, 1);
  const i = state.items.indexOf(item);
  state.items.splice(i, 1);
  if (state.current === item) select(state.items[Math.min(i, state.items.length - 1)] || null);
  renderList(); updateUI();
}

function statusText(item) {
  switch (item.status) {
    case 'queued': return 'Queued';
    case 'processing': return item.progressText.startsWith('Downloading')
      ? `Model ${Math.round(item.progress * 100)}%` : 'Removing…';
    case 'done': return 'Done';
    case 'error': return 'AI failed — edit manually';
    default: return '';
  }
}

function renderList() {
  els.emptyListHint.hidden = state.items.length > 0;
  const frag = document.createDocumentFragment();
  for (const item of state.items) {
    const li = document.createElement('li');
    li.className = `file-item${item === state.current ? ' active' : ''}`;
    li.innerHTML = `
      <img class="thumb" alt="">
      <div class="meta"><div class="name"></div><div class="status ${item.status}"></div></div>
      <button class="remove" title="Remove">×</button>`;
    li.querySelector('.thumb').src = item.thumb;
    li.querySelector('.name').textContent = item.name;
    li.querySelector('.name').title = item.name;
    li.querySelector('.status').textContent = statusText(item);
    li.addEventListener('click', (e) => {
      if (e.target.closest('.remove')) removeItem(item);
      else if (item !== state.current) select(item);
    });
    frag.appendChild(li);
  }
  els.fileList.replaceChildren(frag);
  els.downloadAllBtn.disabled = !state.items.some(isReady);
}

function updateOverlay() {
  const item = state.current;
  const show = item && (item.status === 'queued' || item.status === 'processing');
  els.overlay.hidden = !show;
  if (show) {
    els.overlayText.textContent = item.progressText;
    els.overlayBar.style.width = `${Math.round((item.status === 'queued' ? 0 : item.progress) * 100)}%`;
  }
}

function updateUI() {
  const item = state.current;
  const ready = isReady(item);
  els.undoBtn.disabled = !ready || !item.undo.length;
  els.redoBtn.disabled = !ready || !item.redo.length;
  els.resetAiBtn.disabled = !ready || !item.aiMask;
  els.restoreAllBtn.disabled = !ready;
  els.rerunBtn.disabled = !ready;
  els.colorBtn.disabled = !ready;
  els.downloadBtn.disabled = !ready;
  els.compareBtn.disabled = !item;
  updateOverlay();
  updateToolClasses();
}

function setTool(tool) {
  state.tool = tool;
  for (const b of els.toolSeg.querySelectorAll('button')) b.classList.toggle('active', b.dataset.tool === tool);
  if (tool === 'restore' && !state.ghost) setGhost(true);
  updateToolClasses();
}

function setGhost(on) {
  state.ghost = on;
  els.ghostInput.checked = on;
  invalidate();
}

function setSize(px) {
  state.size = clamp(Math.round(px), 2, 300);
  els.sizeInput.value = state.size;
  els.sizeOut.textContent = state.size;
  updateCursorSize();
}

function panMode() { return state.tool === 'pan' || state.spaceDown || panning; }

function updateToolClasses() {
  const vp = els.viewport;
  const pan = panMode();
  vp.classList.toggle('pan', pan && !panning);
  vp.classList.toggle('panning', !!panning);
  vp.classList.toggle('brush', !pan && isReady(state.current));
  els.brushCursor.classList.toggle('erase', state.tool === 'erase');
  els.brushCursor.classList.toggle('restore', state.tool === 'restore');
  if (pan || !isReady(state.current)) els.brushCursor.hidden = true;
}

function updateCursorSize() {
  els.brushCursor.style.width = els.brushCursor.style.height = `${state.size}px`;
}

function setCompare(on) {
  if (state.compare === on) return;
  state.compare = on;
  els.compareBtn.classList.toggle('active', on);
  invalidate();
}

// ---------------------------------------------------------------- painting
const scratch = makeCanvas(1, 1); // copy of the mask from before the current stroke
let stroke = null;
let panning = null;

function toImage(e) {
  const r = els.viewport.getBoundingClientRect();
  const v = state.view;
  return { x: (e.clientX - r.left - v.x) / v.scale, y: (e.clientY - r.top - v.y) / v.scale };
}

function beginStroke(p) {
  const item = state.current;
  scratch.width = item.w;
  scratch.height = item.h;
  scratch.getContext('2d').drawImage(item.mask, 0, 0);
  stroke = { last: p, minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity, carry: 0 };
  dab(p.x, p.y);
}

function strokeTo(p) {
  const r = state.size / 2 / state.view.scale;
  const spacing = Math.max(0.5, r * 0.18);
  const { last } = stroke;
  const dx = p.x - last.x, dy = p.y - last.y;
  const dist = Math.hypot(dx, dy);
  let t = spacing - stroke.carry;
  while (t <= dist) {
    dab(last.x + (dx * t) / dist, last.y + (dy * t) / dist);
    t += spacing;
  }
  stroke.carry = dist - (t - spacing);
  stroke.last = p;
}

function dab(x, y) {
  const item = state.current;
  const r = Math.max(0.5, state.size / 2 / state.view.scale);
  const m = item.mask.getContext('2d');
  m.save();
  m.globalCompositeOperation = state.tool === 'erase' ? 'destination-out' : 'source-over';
  const hard = state.hardness / 100;
  if (hard >= 0.99) {
    m.fillStyle = '#000';
  } else {
    const g = m.createRadialGradient(x, y, r * hard, x, y, r);
    g.addColorStop(0, 'rgba(0,0,0,1)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    m.fillStyle = g;
  }
  m.beginPath();
  m.arc(x, y, r, 0, Math.PI * 2);
  m.fill();
  m.restore();

  stroke.minX = Math.min(stroke.minX, x - r);
  stroke.minY = Math.min(stroke.minY, y - r);
  stroke.maxX = Math.max(stroke.maxX, x + r);
  stroke.maxY = Math.max(stroke.maxY, y + r);
  invalidate({ x: x - r - 1, y: y - r - 1, w: r * 2 + 2, h: r * 2 + 2 });
}

function endStroke() {
  const item = state.current;
  const s = stroke;
  stroke = null;
  if (!item || !s) return;
  const x = clamp(Math.floor(s.minX) - 1, 0, item.w);
  const y = clamp(Math.floor(s.minY) - 1, 0, item.h);
  const x2 = clamp(Math.ceil(s.maxX) + 1, 0, item.w);
  const y2 = clamp(Math.ceil(s.maxY) + 1, 0, item.h);
  const w = x2 - x, h = y2 - y;
  if (w <= 0 || h <= 0) return;
  const before = scratch.getContext('2d').getImageData(x, y, w, h);
  const after = item.mask.getContext('2d').getImageData(x, y, w, h);
  pushHistory(item, x, y, before, after);
  updateThumb(item);
  renderList();
  updateUI();
}

function moveCursor(e) {
  const r = els.viewport.getBoundingClientRect();
  els.brushCursor.style.left = `${e.clientX - r.left}px`;
  els.brushCursor.style.top = `${e.clientY - r.top}px`;
  els.brushCursor.hidden = panMode() || !isReady(state.current);
}

els.viewport.addEventListener('pointerdown', (e) => {
  if (!state.current) return;
  const wantsPan = e.button === 1 || (e.button === 0 && panMode());
  if (wantsPan) {
    e.preventDefault();
    panning = { sx: e.clientX, sy: e.clientY, vx: state.view.x, vy: state.view.y };
    els.viewport.setPointerCapture(e.pointerId);
    updateToolClasses();
    return;
  }
  if (e.button !== 0 || !isReady(state.current)) return;
  els.viewport.setPointerCapture(e.pointerId);
  beginStroke(toImage(e));
});

els.viewport.addEventListener('pointermove', (e) => {
  moveCursor(e);
  if (panning) {
    state.view.x = panning.vx + e.clientX - panning.sx;
    state.view.y = panning.vy + e.clientY - panning.sy;
    applyView();
    return;
  }
  if (stroke) {
    const events = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const ce of (events.length ? events : [e])) strokeTo(toImage(ce));
  }
});

function endPointer() {
  if (panning) { panning = null; updateToolClasses(); }
  if (stroke) endStroke();
}
els.viewport.addEventListener('pointerup', endPointer);
els.viewport.addEventListener('pointercancel', endPointer);
els.viewport.addEventListener('pointerleave', () => { if (!stroke) els.brushCursor.hidden = true; });
els.viewport.addEventListener('auxclick', (e) => e.preventDefault());

els.viewport.addEventListener('wheel', (e) => {
  if (!state.current) return;
  e.preventDefault();
  const r = els.viewport.getBoundingClientRect();
  const factor = Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015));
  zoomAt(factor, e.clientX - r.left, e.clientY - r.top);
}, { passive: false });

// ---------------------------------------------------------------- color-based removal (offline fallback)
function removeByEdgeColor(item, tolerance) {
  const { w, h } = item;
  const src = item.original.getContext('2d').getImageData(0, 0, w, h).data;

  // background colour = per-channel median of the border pixels
  const rs = [], gs = [], bs = [];
  const sample = (i) => { rs.push(src[i * 4]); gs.push(src[i * 4 + 1]); bs.push(src[i * 4 + 2]); };
  for (let x = 0; x < w; x++) { sample(x); sample((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { sample(y * w); sample(y * w + w - 1); }
  const med = (a) => a.sort((p, q) => p - q)[a.length >> 1];
  const br = med(rs), bgc = med(gs), bb = med(bs);

  const tol2 = tolerance * tolerance;
  const near = (i) => {
    const o = i * 4;
    if (src[o + 3] < 8) return true;
    const dr = src[o] - br, dg = src[o + 1] - bgc, db = src[o + 2] - bb;
    return dr * dr + dg * dg + db * db <= tol2;
  };

  // flood fill from the borders
  const seen = new Uint8Array(w * h);
  const stack = new Int32Array(w * h);
  let sp = 0;
  const push = (i) => { if (!seen[i] && near(i)) { seen[i] = 1; stack[sp++] = i; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  let count = 0;
  while (sp) {
    const i = stack[--sp];
    count++;
    const x = i % w;
    if (x > 0) push(i - 1);
    if (x < w - 1) push(i + 1);
    if (i >= w) push(i - w);
    if (i < w * (h - 1)) push(i + w);
  }
  if (!count) return 0;

  const next = makeCanvas(w, h);
  const nctx = next.getContext('2d');
  nctx.drawImage(item.mask, 0, 0);
  const md = nctx.getImageData(0, 0, w, h);
  for (let i = 0; i < w * h; i++) if (seen[i]) md.data[i * 4 + 3] = 0;
  nctx.putImageData(md, 0, 0);
  // soften the cut edge slightly
  const soft = makeCanvas(w, h);
  const sctx = soft.getContext('2d');
  sctx.filter = 'blur(0.7px)';
  sctx.drawImage(next, 0, 0);
  replaceMask(item, soft);
  return count / (w * h);
}

// ---------------------------------------------------------------- export
async function download(item) {
  const blob = await canvasToBlob(composite(item, state.bg), 'image/png');
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${baseName(item.name)}-nobg.png`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// ---------------------------------------------------------------- wiring
els.fileInput.addEventListener('change', () => {
  if (els.fileInput.files.length) addFiles(els.fileInput.files);
  els.fileInput.value = '';
});

let dragDepth = 0;
window.addEventListener('dragenter', (e) => {
  if (![...(e.dataTransfer?.types || [])].includes('Files')) return;
  e.preventDefault();
  dragDepth++;
  els.dragShade.hidden = false;
});
window.addEventListener('dragover', (e) => e.preventDefault());
window.addEventListener('dragleave', () => {
  dragDepth = Math.max(0, dragDepth - 1);
  if (!dragDepth) els.dragShade.hidden = true;
});
window.addEventListener('drop', (e) => {
  e.preventDefault();
  dragDepth = 0;
  els.dragShade.hidden = true;
  if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
});
window.addEventListener('paste', (e) => {
  const files = [...(e.clipboardData?.files || [])];
  if (files.length) addFiles(files);
});

els.toolSeg.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-tool]');
  if (b) setTool(b.dataset.tool);
});
els.sizeInput.addEventListener('input', () => setSize(+els.sizeInput.value));
els.hardInput.addEventListener('input', () => {
  state.hardness = +els.hardInput.value;
  els.hardOut.textContent = state.hardness;
});
els.ghostInput.addEventListener('change', () => setGhost(els.ghostInput.checked));
els.tolInput.addEventListener('input', () => { els.tolOut.textContent = els.tolInput.value; });

els.undoBtn.addEventListener('click', undo);
els.redoBtn.addEventListener('click', redo);
els.resetAiBtn.addEventListener('click', () => {
  const item = state.current;
  if (!isReady(item) || !item.aiMask) return;
  replaceMask(item, item.aiMask);
  afterMaskChange(item);
});
els.restoreAllBtn.addEventListener('click', () => {
  const item = state.current;
  if (!isReady(item)) return;
  const full = makeCanvas(item.w, item.h);
  const f = full.getContext('2d');
  f.fillStyle = '#000';
  f.fillRect(0, 0, item.w, item.h);
  replaceMask(item, full);
  afterMaskChange(item);
});
els.rerunBtn.addEventListener('click', () => { if (isReady(state.current)) enqueue(state.current); });
els.colorBtn.addEventListener('click', () => {
  const item = state.current;
  if (!isReady(item)) return;
  const share = removeByEdgeColor(item, +els.tolInput.value);
  if (!share) toast('No matching edge color found — try a higher tolerance.');
  afterMaskChange(item);
});

els.swatches.addEventListener('click', (e) => {
  const b = e.target.closest('[data-bg]');
  if (b) setBg(b.dataset.bg, b);
});
els.customColor.addEventListener('input', () => setBg(els.customColor.value, els.customColor.parentElement));
function setBg(bg, el) {
  state.bg = bg;
  for (const s of els.swatches.children) s.classList.toggle('active', s === el);
  els.stage.classList.toggle('checker', bg === 'transparent');
  els.stage.style.backgroundColor = bg === 'transparent' ? '' : bg;
  if (bg !== 'transparent') els.stage.style.backgroundImage = 'none';
  else els.stage.style.backgroundImage = '';
}

els.downloadBtn.addEventListener('click', () => { if (isReady(state.current)) download(state.current); });
els.downloadAllBtn.addEventListener('click', async () => {
  for (const item of state.items.filter(isReady)) {
    await download(item);
    await new Promise((r) => setTimeout(r, 250));
  }
});

els.zoomInBtn = $('zoomInBtn');
els.zoomInBtn.addEventListener('click', () => zoomCenter(1.25));
$('zoomOutBtn').addEventListener('click', () => zoomCenter(0.8));
$('fitBtn').addEventListener('click', fit);
$('actualBtn').addEventListener('click', actualSize);

els.compareBtn.addEventListener('pointerdown', () => setCompare(true));
for (const ev of ['pointerup', 'pointerleave', 'pointercancel']) els.compareBtn.addEventListener(ev, () => setCompare(false));

window.addEventListener('keydown', (e) => {
  const tag = e.target.tagName;
  if (tag === 'SELECT' || (tag === 'INPUT' && !['range', 'checkbox'].includes(e.target.type))) return;
  const k = e.key.toLowerCase();
  const mod = e.ctrlKey || e.metaKey;
  if (mod && k === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
  if (mod && k === 'y') { e.preventDefault(); redo(); return; }
  if (mod) return;
  if (k === ' ') {
    e.preventDefault();
    if (!state.spaceDown) { state.spaceDown = true; updateToolClasses(); }
    return;
  }
  if (k === 'e') setTool('erase');
  else if (k === 'r') setTool('restore');
  else if (k === 'h') setTool('pan');
  else if (k === '[') setSize(state.size * 0.85 - 1);
  else if (k === ']') setSize(state.size * 1.18 + 1);
  else if (k === '0') fit();
  else if (k === '1') actualSize();
  else if (k === '+' || k === '=') zoomCenter(1.25);
  else if (k === '-') zoomCenter(0.8);
  else if (k === 'c' && !e.repeat) setCompare(true);
});
window.addEventListener('keyup', (e) => {
  const k = e.key.toLowerCase();
  if (k === ' ') { state.spaceDown = false; updateToolClasses(); }
  if (k === 'c') setCompare(false);
});
window.addEventListener('blur', () => { state.spaceDown = false; setCompare(false); updateToolClasses(); });

new ResizeObserver(() => { if (state.current && els.viewport.clientWidth) applyView(); }).observe(els.viewport);

setSize(state.size);
updateUI();

// desktop app: exports are saved straight to Downloads
window.desktop?.onSaved((filePath) => toast(`Saved to ${filePath}`));
