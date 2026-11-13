// @ts-nocheck
// 3D Scene Composer -> Weavy : Next.js version (client only)
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { TransformControls } from 'three/examples/jsm/controls/TransformControls.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { GLTFExporter } from 'three/examples/jsm/exporters/GLTFExporter.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';

/** Mounts the editor inside `root` (the <div className="sc-root"> rendered by SceneComposer). Returns a cleanup fn. */
export function createComposer(root: HTMLElement): () => void {
const cleanups = [];
const on = (target, type, fn, opts) => { target.addEventListener(type, fn, opts); cleanups.push(() => target.removeEventListener(type, fn, opts)); };
let rafId = 0;

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */
const $ = (id) => root.querySelector('#' + id);
const EPS = 1e-9;
const UNIT_TO_M = { m: 1, cm: 0.01, mm: 0.001, in: 0.0254 };
const fmt = (v) => String(Number((Math.round(v * 10) / 10).toFixed(1))); // 0.1 mm precision
const accent = () => getComputedStyle(root).getPropertyValue('--accent').trim() || '#ff7a45';
const newId = () => (globalThis.crypto?.randomUUID ? crypto.randomUUID() : `id-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let toastTimer;
function toast(msg, kind = 'info', ms = 4500) {
  const el = $('toast');
  el.textContent = msg;
  el.className = `show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (el.className = ''), ms);
}

function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5000);
}

const blobToDataURL = (blob) =>
  new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = rej;
    r.readAsDataURL(blob);
  });

const cleanFile = (s) => String(s || '').replace(/[\\/:*?"<>|]+/g, '_').trim();
const safeName = () => cleanFile(settings.fileName) || 'scene';

// Ease-in-out for smooth transform / camera transitions
const easeInOutQuad = (t) => (t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2);

/** Runs onUpdate(easedT) every frame for `duration` ms, then calls onDone(). Cancels any previous tween tied to `key`. */
const activeTweens = new Map();
function tween(key, duration, onUpdate, onDone) {
  const prev = activeTweens.get(key);
  if (prev) cancelAnimationFrame(prev);
  if (duration <= 0) { onUpdate(1); activeTweens.delete(key); onDone && onDone(); return; }
  const start = performance.now();
  const step = (now) => {
    const t = Math.min(1, (now - start) / duration);
    onUpdate(easeInOutQuad(t));
    if (t < 1) {
      activeTweens.set(key, requestAnimationFrame(step));
    } else {
      activeTweens.delete(key);
      onDone && onDone();
    }
  };
  activeTweens.set(key, requestAnimationFrame(step));
}
function cancelTween(key) {
  const id = activeTweens.get(key);
  if (id) cancelAnimationFrame(id);
  activeTweens.delete(key);
}

/* ------------------------------------------------------------------ */
/* Tiny ZIP writer / reader (no dependencies)                          */
/* ------------------------------------------------------------------ */
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function dosDateTime(d = new Date()) {
  const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
  const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
  return { time, date };
}

/** files: [{ name, data: Uint8Array }] -> Blob (application/zip, "stored" = no compression, opens everywhere) */
function makeZip(files) {
  const enc = new TextEncoder();
  const { time, date } = dosDateTime();
  const chunks = [];
  const central = [];
  let offset = 0;
  for (const f of files) {
    const nameBytes = enc.encode(f.name);
    const crc = crc32(f.data);
    const size = f.data.length;
    const local = new DataView(new ArrayBuffer(30));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(6, 0x0800, true); // UTF-8 names
    local.setUint16(8, 0, true); // stored
    local.setUint16(10, time, true);
    local.setUint16(12, date, true);
    local.setUint32(14, crc, true);
    local.setUint32(18, size, true);
    local.setUint32(22, size, true);
    local.setUint16(26, nameBytes.length, true);
    local.setUint16(28, 0, true);
    chunks.push(new Uint8Array(local.buffer), nameBytes, f.data);

    const cen = new DataView(new ArrayBuffer(46));
    cen.setUint32(0, 0x02014b50, true);
    cen.setUint16(4, 20, true);
    cen.setUint16(6, 20, true);
    cen.setUint16(8, 0x0800, true);
    cen.setUint16(10, 0, true);
    cen.setUint16(12, time, true);
    cen.setUint16(14, date, true);
    cen.setUint32(16, crc, true);
    cen.setUint32(20, size, true);
    cen.setUint32(24, size, true);
    cen.setUint16(28, nameBytes.length, true);
    cen.setUint32(42, offset, true);
    central.push(new Uint8Array(cen.buffer), nameBytes);
    offset += 30 + nameBytes.length + size;
  }
  const cenSize = central.reduce((s, c) => s + c.length, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, cenSize, true);
  end.setUint32(16, offset, true);
  return new Blob([...chunks, ...central, new Uint8Array(end.buffer)], { type: 'application/zip' });
}

/** Reads a .zip (stored or deflated entries) -> Map(name -> Uint8Array) */
async function readZip(buf) {
  const u8 = new Uint8Array(buf);
  const dv = new DataView(buf);
  let eocd = -1;
  for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a valid .zip file');
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const dec = new TextDecoder();
  const out = new Map();
  for (let i = 0; i < count; i++) {
    if (dv.getUint32(p, true) !== 0x02014b50) throw new Error('Corrupt .zip (central directory)');
    const method = dv.getUint16(p + 10, true);
    const compSize = dv.getUint32(p + 20, true);
    const nameLen = dv.getUint16(p + 28, true);
    const extraLen = dv.getUint16(p + 30, true);
    const commentLen = dv.getUint16(p + 32, true);
    const localOff = dv.getUint32(p + 42, true);
    const name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
    p += 46 + nameLen + extraLen + commentLen;
    if (name.endsWith('/')) continue;
    const lNameLen = dv.getUint16(localOff + 26, true);
    const lExtraLen = dv.getUint16(localOff + 28, true);
    const start = localOff + 30 + lNameLen + lExtraLen;
    const raw = u8.subarray(start, start + compSize);
    let data;
    if (method === 0) data = raw.slice();
    else if (method === 8 && typeof DecompressionStream !== 'undefined') {
      const stream = new Blob([raw]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
      data = new Uint8Array(await new Response(stream).arrayBuffer());
    } else throw new Error(`Unsupported compression in ${name}`);
    out.set(name.split('/').pop(), data);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* Undo / redo                                                         */
/* ------------------------------------------------------------------ */
const undoStack = [];
const redoStack = [];
const MAX_HISTORY = 100;

function updateUndoRedoButtons() {
  const u = $('btnUndo'), r = $('btnRedo');
  if (u) { u.disabled = !undoStack.length; u.title = undoStack.length ? `Undo (Ctrl+Z) · ${undoStack.length} step(s)` : 'Nothing to undo'; }
  if (r) { r.disabled = !redoStack.length; r.title = redoStack.length ? `Redo (Ctrl+Y) · ${redoStack.length} step(s)` : 'Nothing to redo'; }
}

function pushHistory(cmd) {
  undoStack.push(cmd);
  if (undoStack.length > MAX_HISTORY) undoStack.shift();
  redoStack.length = 0;
  updateUndoRedoButtons();
}

function undo() {
  const cmd = undoStack.pop();
  if (!cmd) return;
  cmd.undo();
  redoStack.push(cmd);
  updateUndoRedoButtons();
  if (cmd.label) toast(`Undo: ${cmd.label}`, 'info', 1500);
}

function redo() {
  const cmd = redoStack.pop();
  if (!cmd) return;
  cmd.redo();
  undoStack.push(cmd);
  updateUndoRedoButtons();
  if (cmd.label) toast(`Redo: ${cmd.label}`, 'info', 1500);
}

/* ------------------------------------------------------------------ */
/* Settings (persisted in localStorage)                                */
/* ------------------------------------------------------------------ */
const DEFAULTS = {
  importUnits: 'm', gridMm: '100', snapMm: '0', rotSnap: '0',
  showDims: true, dimsInShot: false,
  shotAspect: 'viewport', customW: 4, customH: 3, showFrame: true,
  shotRes: '2048', transparent: false, gridInShot: false,
  weavyUrl: '', openWeavy: true, fileName: 'scene',
  bg: '#1d1f24', ambient: 0.6, sun: 2.2, sunAz: 35, shadows: true, grid: true,
  sceneSaveVis: true, sceneSaveEnv: false, sceneTransition: 1.2, scenePause: 1.5,
  displayMode: 'shaded', // 'shaded' | 'canny' — same mode is used for viewport + Screenshot + Transfer to Weavy
};
const settings = { ...DEFAULTS };
const BINDINGS = {
  importUnits: 'importUnits', gridMm: 'gridSpacing', snapMm: 'moveSnap', rotSnap: 'rotSnap',
  showDims: 'showDims', dimsInShot: 'dimsInShot',
  shotAspect: 'shotAspect', customW: 'customW', customH: 'customH', showFrame: 'showFrame',
  shotRes: 'shotRes', transparent: 'shotTransparent', gridInShot: 'shotGrid',
  weavyUrl: 'weavyUrl', openWeavy: 'openWeavy', fileName: 'fileName',
  bg: 'bgColor', ambient: 'ambientInt', sun: 'sunInt', sunAz: 'sunAz', shadows: 'shadows', grid: 'showGrid',
  sceneSaveVis: 'sceneSaveVis', sceneSaveEnv: 'sceneSaveEnv', sceneTransition: 'sceneTransition', scenePause: 'scenePause',
};
const NUMERIC_KEYS = new Set(['ambient', 'sun', 'sunAz', 'sceneTransition', 'scenePause', 'customW', 'customH']);

async function loadSettings() {
  try { Object.assign(settings, JSON.parse(localStorage.getItem('sc-settings') || '{}')); } catch (e) { console.warn(e); }
  if (settings.displayMode !== 'canny' && settings.displayMode !== 'shaded') settings.displayMode = 'shaded';
}
function saveSettings() {
  try { localStorage.setItem('sc-settings', JSON.stringify(settings)); } catch (e) { console.warn(e); }
}
/** Copies the settings object into the UI controls (no listeners added). */
function syncSettingsUI() {
  for (const [key, id] of Object.entries(BINDINGS)) {
    const el = $(id);
    if (!el) continue;
    if (el.type === 'checkbox') el.checked = !!settings[key];
    else el.value = settings[key];
  }
  updateExportUI();
}
function bindSettings() {
  syncSettingsUI();
  for (const [key, id] of Object.entries(BINDINGS)) {
    const el = $(id);
    if (!el) continue;
    const evt = el.type === 'checkbox' || el.tagName === 'SELECT' || el.type === 'number' ? 'change' : 'input';
    on(el, evt, () => {
      if (el.type === 'checkbox') settings[key] = el.checked;
      else if (NUMERIC_KEYS.has(key)) {
        const v = parseFloat(el.value);
        settings[key] = Number.isFinite(v) && v > 0 ? v : DEFAULTS[key];
        if (key === 'customW' || key === 'customH') el.value = settings[key];
      } else settings[key] = key === 'weavyUrl' ? el.value.trim() : el.value;
      saveSettings();
      applySettings();
      updateExportUI();
    });
  }
}

/* ------------------------------------------------------------------ */
/* Renderer / scene                                                    */
/* ------------------------------------------------------------------ */
const viewport = $('viewport');
const overlay = $('overlay');
const octx = overlay.getContext('2d');

const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
viewport.insertBefore(renderer.domElement, overlay);

const scene = new THREE.Scene();
const bgColor = new THREE.Color(DEFAULTS.bg);
scene.background = bgColor;

const DEFAULT_FOV = 45;
const camera = new THREE.PerspectiveCamera(DEFAULT_FOV, 1, 0.01, 2000);
camera.position.set(4, 3, 5);

const orbit = new OrbitControls(camera, renderer.domElement);
orbit.enableDamping = true;
orbit.target.set(0, 0.5, 0);

const ambient = new THREE.AmbientLight(0xffffff, DEFAULTS.ambient);
const sun = new THREE.DirectionalLight(0xffffff, DEFAULTS.sun);
sun.castShadow = true;
sun.shadow.mapSize.set(2048, 2048);
sun.shadow.camera.left = sun.shadow.camera.bottom = -15;
sun.shadow.camera.right = sun.shadow.camera.top = 15;
sun.shadow.camera.near = 0.5;
sun.shadow.camera.far = 60;
sun.shadow.bias = -0.0005;
scene.add(ambient, sun, sun.target);

// Invisible floor that only shows shadows (not exported)
const ground = new THREE.Mesh(
  new THREE.PlaneGeometry(200, 200).rotateX(-Math.PI / 2),
  new THREE.ShadowMaterial({ opacity: 0.28 })
);
ground.position.y = -0.001;
ground.receiveShadow = true;
scene.add(ground);

// All user objects live here -> this group is what gets exported
const objectsRoot = new THREE.Group();
objectsRoot.name = 'Scene';
scene.add(objectsRoot);

let grid = null;
let gridMmBuilt = null;
function buildGrid(mm) {
  if (gridMmBuilt === mm && grid) return;
  if (grid) { scene.remove(grid); grid.geometry.dispose(); grid.material.dispose(); }
  const cfg = { 10: [2, 200], 100: [10, 100], 1000: [50, 50] }[mm] || [10, 100];
  grid = new THREE.GridHelper(cfg[0], cfg[1], 0x5a5f6b, 0x34373f);
  grid.renderOrder = -1;
  scene.add(grid);
  gridMmBuilt = mm;
}

const boxHelper = new THREE.BoxHelper(undefined, 0xff7a45);
boxHelper.visible = false;
scene.add(boxHelper);

const tc = new TransformControls(camera, renderer.domElement);
const tcHelper = typeof tc.getHelper === 'function' ? tc.getHelper() : tc; // r169+ vs older
tc.setSize(0.9);
scene.add(tcHelper);
tcHelper.visible = false; // gizmo only appears when something is selected

let dragStart = null;
tc.addEventListener('dragging-changed', (e) => {
  orbit.enabled = !e.value;
  if (e.value) {
    dragStart = selected
      ? { obj: selected, pos: selected.position.clone(), rot: selected.rotation.clone(), scale: selected.scale.clone() }
      : null;
  } else if (dragStart) {
    const { obj, pos, rot, scale } = dragStart;
    dragStart = null;
    const posAfter = obj.position.clone(), rotAfter = obj.rotation.clone(), scaleAfter = obj.scale.clone();
    if (!pos.equals(posAfter) || !rot.equals(rotAfter) || !scale.equals(scaleAfter)) {
      pushHistory({
        label: `transform ${obj.name}`,
        undo: () => { obj.position.copy(pos); obj.rotation.copy(rot); obj.scale.copy(scale); refreshAfter(obj); },
        redo: () => { obj.position.copy(posAfter); obj.rotation.copy(rotAfter); obj.scale.copy(scaleAfter); refreshAfter(obj); },
      });
    }
  }
});
tc.addEventListener('objectChange', () => {
  boxHelper.update();
  updateDimsFields();
});

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);

function setSunAzimuth(deg) {
  const az = THREE.MathUtils.degToRad(deg);
  const el = THREE.MathUtils.degToRad(50);
  const r = 14;
  sun.position.set(Math.cos(az) * Math.cos(el) * r, Math.sin(el) * r, Math.sin(az) * Math.cos(el) * r);
}

function applySettings() {
  bgColor.set(settings.bg);
  ambient.intensity = +settings.ambient;
  sun.intensity = +settings.sun;
  setSunAzimuth(+settings.sunAz);
  sun.castShadow = !!settings.shadows;
  ground.visible = !!settings.shadows && settings.displayMode !== 'canny';
  buildGrid(+settings.gridMm);
  grid.visible = !!settings.grid && settings.displayMode !== 'canny';
  tc.setTranslationSnap(+settings.snapMm > 0 ? +settings.snapMm / 1000 : null);
  tc.setRotationSnap(+settings.rotSnap > 0 ? THREE.MathUtils.degToRad(+settings.rotSnap) : null);
  syncDisplayModeUI();
}

/* ------------------------------------------------------------------ */
/* Display modes (Shaded / Canny) — shared by viewport + PNG + Weavy  */
/* ------------------------------------------------------------------ */
const cannyMatSolid = new THREE.MeshBasicMaterial({ color: 0x000000, side: THREE.DoubleSide });
// Outer contour via back-face expand along normals (classic inverted-hull outline)
const cannyMatEdge = new THREE.MeshBasicMaterial({
  color: 0xffffff,
  side: THREE.BackSide,
  depthWrite: false,
  depthTest: true,
});
cannyMatEdge.onBeforeCompile = (shader) => {
  shader.uniforms.uOutline = { value: 0.014 }; // ~14 mm world expand
  shader.vertexShader = `uniform float uOutline;\n${shader.vertexShader}`.replace(
    '#include <begin_vertex>',
    `#include <begin_vertex>
     transformed += normalize( objectNormal ) * uOutline;`
  );
};
cannyMatEdge.customProgramCacheKey = () => 'canny-outline-v1';

function isCanny() {
  return settings.displayMode === 'canny';
}

function syncDisplayModeUI() {
  root.querySelectorAll('[data-display]').forEach((b) => {
    b.classList.toggle('active', b.dataset.display === settings.displayMode);
  });
}

function setDisplayMode(mode) {
  if (mode !== 'shaded' && mode !== 'canny') return;
  if (settings.displayMode === mode) return;
  settings.displayMode = mode;
  saveSettings();
  applySettings();
  toast(mode === 'canny'
    ? 'Canny mode — black + white outer edges (Screenshot & Weavy use this too)'
    : 'Shaded mode', 'info', 2500);
}

/**
 * Renders the current display mode into the WebGL renderer.
 * options.cleanShot: hide selection gizmo/box (screenshots / Weavy).
 * Both the live viewport and capturePngBlob go through this so modes stay in sync.
 */
function renderDisplay(cam, options = {}) {
  const cleanShot = !!options.cleanShot;
  const prev = {
    bg: scene.background,
    grid: grid ? grid.visible : false,
    ground: ground.visible,
    box: boxHelper.visible,
    tc: tcHelper.visible,
    ambient: ambient.intensity,
    sun: sun.intensity,
    tone: renderer.toneMapping,
    clearColor: new THREE.Color(),
    clearAlpha: renderer.getClearAlpha(),
  };
  renderer.getClearColor(prev.clearColor);

  if (cleanShot) {
    tcHelper.visible = false;
    boxHelper.visible = false;
  }

  if (isCanny()) {
    // Canny / line-art: black field + white outer silhouette only
    scene.background = null;
    renderer.setClearColor(0x000000, 1);
    renderer.toneMapping = THREE.NoToneMapping; // keep pure #fff edges
    if (grid) grid.visible = false;
    ground.visible = false;
    ambient.intensity = 0;
    sun.intensity = 0;
    // Hide selection box in live Canny (gizmo still usable for positioning)
    if (!cleanShot) boxHelper.visible = false;

    const overrides = []; // [mesh, originalMaterial]
    objectsRoot.traverse((o) => {
      if (!o.isMesh || !o.visible) return;
      overrides.push([o, o.material]);
      o.material = cannyMatSolid;
    });

    // Pass 1 — black solid fill (writes depth)
    renderer.autoClear = true;
    renderer.render(scene, cam);

    // Pass 2 — white inverted hull (back faces expanded along normals).
    // Do NOT clear depth: only the rim past the silhouette stays visible.
    overrides.forEach(([o]) => { o.material = cannyMatEdge; });
    renderer.autoClear = false;
    renderer.render(scene, cam);

    overrides.forEach(([o, m]) => { o.material = m; });
    renderer.autoClear = true;
  } else {
    // Shaded
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    if (settings.transparent && cleanShot) {
      scene.background = null;
      renderer.setClearColor(0x000000, 0);
    } else {
      scene.background = bgColor;
      renderer.setClearColor(bgColor, 1);
    }
    if (grid) grid.visible = cleanShot ? (!!settings.grid && !!settings.gridInShot) : (!!settings.grid);
    ground.visible = !!settings.shadows;
    renderer.render(scene, cam);
  }

  // restore non-material scene state (materials already restored above)
  scene.background = prev.bg;
  if (grid) grid.visible = prev.grid;
  ground.visible = prev.ground;
  boxHelper.visible = prev.box;
  tcHelper.visible = prev.tc;
  ambient.intensity = prev.ambient;
  sun.intensity = prev.sun;
  renderer.toneMapping = prev.tone;
  renderer.setClearColor(prev.clearColor, prev.clearAlpha);
}

root.querySelectorAll('[data-display]').forEach((b) => {
  on(b, 'click', () => setDisplayMode(b.dataset.display));
});

/* ------------------------------------------------------------------ */
/* Aspect ratio / screenshot frame                                     */
/* ------------------------------------------------------------------ */
/** Returns the chosen W/H ratio as a number, or null for "viewport". */
function aspectValue() {
  const a = settings.shotAspect;
  if (!a || a === 'viewport') return null;
  if (a === 'custom') {
    const w = +settings.customW, h = +settings.customH;
    return w > 0 && h > 0 ? w / h : null;
  }
  const [w, h] = String(a).split(':').map(Number);
  return w > 0 && h > 0 ? w / h : null;
}
function aspectLabel() {
  const a = settings.shotAspect;
  if (!a || a === 'viewport') return 'Viewport';
  if (a === 'custom') return `${+settings.customW}:${+settings.customH}`;
  return a.replace('1.4142', '√2');
}

/** The part of the viewport (CSS px) that the screenshot will contain. */
function frameRect(vw, vh) {
  const r = aspectValue();
  if (!r) return { x: 0, y: 0, w: vw, h: vh };
  if (vw / vh > r) {
    const w = vh * r;
    return { x: (vw - w) / 2, y: 0, w, h: vh };
  }
  const h = vw / r;
  return { x: 0, y: (vh - h) / 2, w: vw, h };
}

/** Output PNG size in pixels. */
function shotPixelSize() {
  const vw = viewport.clientWidth || 1, vh = viewport.clientHeight || 1;
  const fr = frameRect(vw, vh);
  const ratio = fr.w / fr.h;
  let long;
  if (settings.shotRes === 'viewport') long = Math.round(Math.max(fr.w, fr.h) * renderer.getPixelRatio());
  else long = +settings.shotRes;
  long = Math.min(long, renderer.capabilities.maxTextureSize || 4096);
  return ratio >= 1
    ? { w: long, h: Math.max(1, Math.round(long / ratio)) }
    : { w: Math.max(1, Math.round(long * ratio)), h: long };
}

function updateExportUI() {
  const row = $('ratioCustomRow');
  if (row) row.hidden = settings.shotAspect !== 'custom';
  const sz = $('shotSize');
  if (sz && viewport) {
    const { w, h } = shotPixelSize();
    sz.textContent = `${aspectLabel()} → ${w} × ${h} px`;
  }
  const u = $('weavyUrl');
  if (u) u.classList.toggle('invalid', !!settings.weavyUrl && !isValidUrl(settings.weavyUrl));
}

function drawFrameGuide(ctx, vw, vh) {
  if (!settings.showFrame || !aspectValue()) return;
  const f = frameRect(vw, vh);
  ctx.save();
  ctx.fillStyle = 'rgba(0,0,0,0.45)';
  ctx.beginPath();
  ctx.rect(0, 0, vw, vh);
  ctx.rect(f.x, f.y, f.w, f.h);
  ctx.fill('evenodd');
  ctx.strokeStyle = accent();
  ctx.lineWidth = 1.5;
  ctx.setLineDash([6, 4]);
  ctx.strokeRect(f.x + 0.75, f.y + 0.75, f.w - 1.5, f.h - 1.5);
  ctx.setLineDash([]);
  const { w, h } = shotPixelSize();
  const text = `${aspectLabel()} · ${w}×${h}`;
  ctx.font = '600 11px system-ui, "Segoe UI", sans-serif';
  const tw = ctx.measureText(text).width + 12;
  ctx.fillStyle = accent();
  ctx.beginPath();
  ctx.roundRect(f.x + f.w - tw - 8, f.y + f.h - 26, tw, 18, 4);
  ctx.fill();
  ctx.fillStyle = '#fff';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, f.x + f.w - tw - 2, f.y + f.h - 17);
  ctx.restore();
}

/* ------------------------------------------------------------------ */
/* Objects                                                             */
/* ------------------------------------------------------------------ */
let selected = null;

/** Refresh UI after an object changed (used by undo/redo). */
function refreshAfter(obj) {
  obj.updateMatrixWorld(true);
  if (obj === selected) { boxHelper.update(); updateDimsFields(); updateObjectPanel(); }
  refreshOutliner();
}

function uniqueName(base) {
  const names = new Set(objectsRoot.children.map((o) => o.name));
  if (!names.has(base)) return base;
  let i = 1;
  while (names.has(`${base}.${String(i).padStart(3, '0')}`)) i++;
  return `${base}.${String(i).padStart(3, '0')}`;
}

function getBaseSize(obj) {
  const mn = new THREE.Vector3().fromArray(obj.userData.baseMin);
  return new THREE.Vector3().fromArray(obj.userData.baseMax).sub(mn);
}

// Store the un-scaled local bounding box -> lets us show/edit real size in mm regardless of rotation
function registerObject(obj, name) {
  obj.name = uniqueName(name);
  obj.userData.sid = newId(); // stable id -> used by scenes to remember hidden/visible objects
  obj.position.set(0, 0, 0);
  obj.rotation.set(0, 0, 0);
  obj.scale.set(1, 1, 1);
  obj.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(obj);
  if (box.isEmpty()) box.set(new THREE.Vector3(), new THREE.Vector3());
  obj.userData.baseMin = box.min.toArray();
  obj.userData.baseMax = box.max.toArray();
  obj.traverse((o) => {
    if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; }
  });
  obj.position.set(orbit.target.x, -box.min.y, orbit.target.z); // sit on the ground at view centre
  const prevSelected = selected;
  objectsRoot.add(obj);
  select(obj);
  pushHistory({
    label: `add ${obj.name}`,
    undo: () => { objectsRoot.remove(obj); select(prevSelected && prevSelected.parent ? prevSelected : null); },
    redo: () => { objectsRoot.add(obj); select(obj); },
  });
  return obj;
}

const PRIMS = {
  box: () => new THREE.BoxGeometry(1, 1, 1),
  sphere: () => new THREE.SphereGeometry(0.5, 48, 32),
  cylinder: () => new THREE.CylinderGeometry(0.5, 0.5, 1, 48),
  cone: () => new THREE.ConeGeometry(0.5, 1, 48),
  plane: () => new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2),
};
function addPrimitive(type) {
  if (!PRIMS[type]) return;
  const mat = new THREE.MeshStandardMaterial({
    color: '#c8c8c8', roughness: 0.5, metalness: 0,
    side: type === 'plane' ? THREE.DoubleSide : THREE.FrontSide,
  });
  const mesh = new THREE.Mesh(PRIMS[type](), mat);
  mesh.userData.kind = 'primitive';
  mesh.userData.primType = type;
  registerObject(mesh, type[0].toUpperCase() + type.slice(1));
}

async function importFiles(fileList) {
  for (const file of fileList) {
    const ext = file.name.split('.').pop().toLowerCase();
    if (!['glb', 'gltf'].includes(ext)) { toast(`Unsupported file: ${file.name} (use .glb or .gltf)`, 'warn'); continue; }
    try {
      const glbDataURL = await blobToDataURL(file);
      const gltf = await loader.parseAsync(await file.arrayBuffer(), '');
      const content = gltf.scene || gltf.scenes[0];
      content.scale.multiplyScalar(UNIT_TO_M[settings.importUnits] || 1);
      const wrap = new THREE.Group();
      wrap.userData.kind = 'glb';
      wrap.userData.glbDataURL = glbDataURL;
      wrap.userData.importUnits = settings.importUnits;
      wrap.add(content);
      wrap.updateMatrixWorld(true);
      // pivot = bottom-centre of the model
      const b = new THREE.Box3().setFromObject(wrap);
      if (!b.isEmpty()) {
        const c = b.getCenter(new THREE.Vector3());
        content.position.x -= c.x;
        content.position.z -= c.z;
        content.position.y -= b.min.y;
      }
      const obj = registerObject(wrap, file.name.replace(/\.(glb|gltf)$/i, ''));
      const s = getBaseSize(obj).multiplyScalar(1000);
      const big = Math.max(s.x, s.y, s.z);
      const hint = big > 1e6 || big < 1 ? ' — size looks off, check Import units' : '';
      toast(`Imported ${obj.name}: ${fmt(s.x)} × ${fmt(s.y)} × ${fmt(s.z)} mm${hint}`, hint ? 'warn' : 'ok', 6000);
      focusSelected();
    } catch (e) {
      console.error(e);
      toast(`Import failed for ${file.name}: ${e.message || e}`, 'error', 7000);
    }
  }
}

function duplicateSelected() {
  if (!selected) return;
  const copy = selected.clone(true);
  copy.traverse((o) => {
    if (o.isMesh) o.material = Array.isArray(o.material) ? o.material.map((m) => m.clone()) : o.material.clone();
  });
  copy.userData.sid = newId();
  copy.name = uniqueName(selected.name);
  const w = getBaseSize(selected).x * Math.abs(selected.scale.x);
  copy.position.x += w + 0.1; // next to the original, 100 mm gap
  const prevSelected = selected;
  objectsRoot.add(copy);
  select(copy);
  pushHistory({
    label: `duplicate ${prevSelected.name}`,
    undo: () => { objectsRoot.remove(copy); select(prevSelected && prevSelected.parent ? prevSelected : null); },
    redo: () => { objectsRoot.add(copy); select(copy); },
  });
}

function deleteSelected() {
  if (!selected) return;
  const obj = selected;
  const index = objectsRoot.children.indexOf(obj);
  select(null);
  objectsRoot.remove(obj);
  refreshOutliner();
  pushHistory({
    label: `delete ${obj.name}`,
    undo: () => { objectsRoot.add(obj); moveToIndex(obj, index); select(obj); },
    redo: () => { select(null); objectsRoot.remove(obj); refreshOutliner(); },
  });
}

/** Keeps the outliner order stable when undoing a delete. */
function moveToIndex(obj, index) {
  const arr = objectsRoot.children;
  const cur = arr.indexOf(obj);
  if (cur < 0 || index < 0 || index >= arr.length || cur === index) return;
  arr.splice(cur, 1);
  arr.splice(index, 0, obj);
}

function setVisible(obj, v) {
  obj.visible = v;
  if (obj === selected) select(obj);
  else refreshOutliner();
}
function toggleVisible(obj) {
  const before = obj.visible;
  setVisible(obj, !before);
  pushHistory({
    label: `${before ? 'hide' : 'show'} ${obj.name}`,
    undo: () => setVisible(obj, before),
    redo: () => setVisible(obj, !before),
  });
}

function renameObject(obj, newName) {
  const oldName = obj.name;
  if (!newName || newName === oldName) return;
  const apply = (n) => { obj.name = n; refreshOutliner(); if (obj === selected) updateObjectPanel(); };
  apply(newName);
  pushHistory({ label: `rename ${oldName}`, undo: () => apply(oldName), redo: () => apply(newName) });
}

/** Selecting nothing (or a hidden object) hides the gizmo AND the orange selection box. */
function select(obj) {
  selected = obj || null;
  const show = !!selected && selected.visible;
  if (show) tc.attach(selected);
  else tc.detach();
  tcHelper.visible = show;
  boxHelper.visible = show;
  if (show) boxHelper.setFromObject(selected);
  refreshOutliner();
  updateObjectPanel();
  updateDimsFields();
}

/* ------------------------------------------------------------------ */
/* Outliner                                                            */
/* ------------------------------------------------------------------ */
function refreshOutliner() {
  const ul = $('outliner');
  ul.innerHTML = '';
  $('objCount').textContent = objectsRoot.children.length;
  if (!objectsRoot.children.length) {
    const li = document.createElement('li');
    li.className = 'placeholder';
    li.textContent = 'Add a primitive or import a GLB';
    ul.appendChild(li);
  }
  for (const obj of objectsRoot.children) {
    const li = document.createElement('li');
    if (obj === selected) li.classList.add('selected');
    if (!obj.visible) li.classList.add('hidden-obj');

    const eye = document.createElement('button');
    eye.type = 'button';
    eye.className = 'eye';
    eye.title = obj.visible ? 'Hide (H)' : 'Show (H)';
    eye.textContent = obj.visible ? '●' : '○';
    eye.addEventListener('click', (e) => { e.stopPropagation(); toggleVisible(obj); });

    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = obj.name;
    nm.title = 'Double-click to rename';
    nm.addEventListener('dblclick', (e) => { e.stopPropagation(); startRename(li, nm, obj); });

    li.append(eye, nm);
    li.addEventListener('click', () => select(obj));
    ul.appendChild(li);
  }
  updateSceneBounds();
  $('btnDup').disabled = $('btnDel').disabled = !selected;
}

function startRename(li, nm, obj) {
  const input = document.createElement('input');
  input.value = obj.name;
  nm.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    if (commit && input.value.trim()) renameObject(obj, input.value.trim());
    else refreshOutliner();
  };
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
    e.stopPropagation();
  });
  input.addEventListener('blur', () => finish(true));
  input.addEventListener('click', (e) => e.stopPropagation());
}

/* ------------------------------------------------------------------ */
/* Object (material) panel                                             */
/* ------------------------------------------------------------------ */
function forEachMaterial(obj, fn) {
  obj.traverse((o) => {
    if (o.isMesh) (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m && fn(m));
  });
}
function firstMaterial(obj) {
  let mat = null;
  forEachMaterial(obj, (m) => { if (!mat) mat = m; });
  return mat;
}
function snapMaterials(obj) {
  const out = [];
  forEachMaterial(obj, (m) => out.push({ m, color: m.color ? m.color.getHex() : null, roughness: m.roughness, metalness: m.metalness }));
  return out;
}
function restoreMaterials(snap) {
  for (const s of snap) {
    if (s.color !== null && s.m.color) s.m.color.setHex(s.color);
    if (typeof s.roughness === 'number') s.m.roughness = s.roughness;
    if (typeof s.metalness === 'number') s.m.metalness = s.metalness;
  }
}

function updateObjectPanel() {
  const has = !!selected;
  root.querySelector('#tab-object [data-empty]').hidden = has;
  for (const id of ['objName', 'matColor', 'matRough', 'matMetal']) $(id).disabled = !has;
  if (!has) { $('objName').value = ''; return; }
  setVal($('objName'), selected.name);
  const m = firstMaterial(selected);
  if (m?.color) $('matColor').value = `#${m.color.getHexString()}`;
  if (typeof m?.roughness === 'number') { $('matRough').value = m.roughness; $('matRoughVal').textContent = m.roughness.toFixed(2); }
  if (typeof m?.metalness === 'number') { $('matMetal').value = m.metalness; $('matMetalVal').textContent = m.metalness.toFixed(2); }
}

on($('objName'), 'change', () => {
  if (selected && $('objName').value.trim()) renameObject(selected, $('objName').value.trim());
});

/* Material edits: live preview on 'input', one undo step per slider drag / colour pick on 'change' */
let matBefore = null;
function beginMatEdit() {
  if (!matBefore && selected) matBefore = { obj: selected, snap: snapMaterials(selected) };
}
function commitMatEdit() {
  if (!matBefore) return;
  const { obj, snap: before } = matBefore;
  matBefore = null;
  const after = snapMaterials(obj);
  const changed = before.some((b, i) => b.color !== after[i].color || b.roughness !== after[i].roughness || b.metalness !== after[i].metalness);
  if (!changed) return;
  pushHistory({
    label: `material ${obj.name}`,
    undo: () => { restoreMaterials(before); refreshAfter(obj); },
    redo: () => { restoreMaterials(after); refreshAfter(obj); },
  });
}
on($('matColor'), 'input', () => {
  beginMatEdit();
  if (selected) forEachMaterial(selected, (m) => m.color && m.color.set($('matColor').value));
});
on($('matRough'), 'input', () => {
  beginMatEdit();
  const v = parseFloat($('matRough').value);
  $('matRoughVal').textContent = v.toFixed(2);
  if (selected) forEachMaterial(selected, (m) => { if ('roughness' in m) m.roughness = v; });
});
on($('matMetal'), 'input', () => {
  beginMatEdit();
  const v = parseFloat($('matMetal').value);
  $('matMetalVal').textContent = v.toFixed(2);
  if (selected) forEachMaterial(selected, (m) => { if ('metalness' in m) m.metalness = v; });
});
for (const id of ['matColor', 'matRough', 'matMetal']) on($(id), 'change', commitMatEdit);

/* ------------------------------------------------------------------ */
/* Dimensions tab (mm)                                                 */
/* ------------------------------------------------------------------ */
const SIZE = { x: $('dimW'), y: $('dimH'), z: $('dimD') };
const POS = { x: $('posX'), y: $('posY'), z: $('posZ') };
const ROT = { x: $('rotX'), y: $('rotY'), z: $('rotZ') };
const allDimInputs = [...Object.values(SIZE), ...Object.values(POS), ...Object.values(ROT)];

function setVal(el, v) {
  if (document.activeElement !== el) el.value = v; // don't fight the user while typing
}

function updateDimsFields() {
  const has = !!selected;
  $('dimsEmpty').hidden = has;
  $('btnResetScale').disabled = $('btnGround').disabled = !has;
  if (!has) {
    allDimInputs.forEach((el) => { el.disabled = true; el.value = ''; });
    updateSceneBounds();
    return;
  }
  const base = getBaseSize(selected);
  for (const ax of ['x', 'y', 'z']) {
    const flat = base[ax] < EPS; // e.g. a plane has no height
    SIZE[ax].disabled = flat;
    setVal(SIZE[ax], flat ? '0' : fmt(base[ax] * Math.abs(selected.scale[ax]) * 1000));
    POS[ax].disabled = ROT[ax].disabled = false;
    setVal(POS[ax], fmt(selected.position[ax] * 1000));
    setVal(ROT[ax], fmt(THREE.MathUtils.radToDeg(selected.rotation[ax])));
  }
  updateSceneBounds();
}

function afterEdit() {
  if (!selected) return;
  selected.updateMatrixWorld(true);
  boxHelper.update();
  updateDimsFields();
}

const readNum = (el) => {
  const v = parseFloat(String(el.value).replace(',', '.'));
  return Number.isFinite(v) ? v : null;
};

/** Smoothly tweens an object's position/rotation/scale, then records a single undo step. */
function animateTransform(obj, targets, duration = 280) {
  const before = { pos: obj.position.clone(), rot: obj.rotation.clone(), scale: obj.scale.clone() };
  const { pos: toPos, rot: toRot, scale: toScale } = { ...before, ...targets };
  const fromPos = before.pos.clone(), fromRot = before.rot.clone(), fromScale = before.scale.clone();
  tween(obj, duration, (t) => {
    obj.position.lerpVectors(fromPos, toPos, t);
    obj.scale.lerpVectors(fromScale, toScale, t);
    obj.rotation.set(
      THREE.MathUtils.lerp(fromRot.x, toRot.x, t),
      THREE.MathUtils.lerp(fromRot.y, toRot.y, t),
      THREE.MathUtils.lerp(fromRot.z, toRot.z, t)
    );
    if (obj === selected) afterEdit(); else obj.updateMatrixWorld(true);
  }, () => {
    const after = { pos: toPos.clone(), rot: toRot.clone(), scale: toScale.clone() };
    pushHistory({
      label: `edit ${obj.name}`,
      undo: () => { obj.position.copy(before.pos); obj.rotation.copy(before.rot); obj.scale.copy(before.scale); refreshAfter(obj); },
      redo: () => { obj.position.copy(after.pos); obj.rotation.copy(after.rot); obj.scale.copy(after.scale); refreshAfter(obj); },
    });
  });
}

for (const ax of ['x', 'y', 'z']) {
  on(SIZE[ax], 'change', () => {
    if (!selected) return;
    const mm = readNum(SIZE[ax]);
    const base = getBaseSize(selected)[ax];
    if (mm === null || mm <= 0 || base < EPS) { updateDimsFields(); return; }
    const newAbs = mm / 1000 / base;
    const targetScale = selected.scale.clone();
    if ($('lockRatio').checked) {
      const cur = Math.abs(selected.scale[ax]) || EPS;
      targetScale.multiplyScalar(newAbs / cur);
    } else {
      targetScale[ax] = (Math.sign(selected.scale[ax]) || 1) * newAbs;
    }
    animateTransform(selected, { scale: targetScale });
  });
  on(POS[ax], 'change', () => {
    const mm = readNum(POS[ax]);
    if (!selected || mm === null) return updateDimsFields();
    const targetPos = selected.position.clone();
    targetPos[ax] = mm / 1000;
    animateTransform(selected, { pos: targetPos });
  });
  on(ROT[ax], 'change', () => {
    const deg = readNum(ROT[ax]);
    if (!selected || deg === null) return updateDimsFields();
    const targetRot = selected.rotation.clone();
    targetRot[ax] = THREE.MathUtils.degToRad(deg);
    animateTransform(selected, { rot: targetRot });
  });
}
allDimInputs.forEach((el) => on(el, 'keydown', (e) => { if (e.key === 'Enter') el.blur(); }));

on($('btnResetScale'), 'click', () => {
  if (!selected) return;
  animateTransform(selected, { scale: new THREE.Vector3(1, 1, 1) });
});
on($('btnGround'), 'click', () => {
  if (!selected) return;
  selected.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(selected);
  if (b.isEmpty()) return;
  const targetPos = selected.position.clone();
  targetPos.y -= b.min.y;
  animateTransform(selected, { pos: targetPos });
});

function sceneBox() {
  const box = new THREE.Box3();
  for (const o of objectsRoot.children) if (o.visible) box.union(new THREE.Box3().setFromObject(o));
  return box;
}
function updateSceneBounds() {
  const box = sceneBox();
  if (box.isEmpty()) { $('sceneBounds').textContent = '—'; return; }
  const s = box.getSize(new THREE.Vector3()).multiplyScalar(1000);
  $('sceneBounds').textContent = `${fmt(s.x)} × ${fmt(s.y)} × ${fmt(s.z)} mm`;
}

/* Dimension lines (drawn on a 2D canvas: same code for viewport overlay and screenshots) */
const _p = new THREE.Vector3();
function toScreen(v, cam, w, h) {
  _p.copy(v).project(cam);
  if (_p.z < -1 || _p.z > 1) return null;
  return { x: ((_p.x + 1) / 2) * w, y: ((1 - _p.y) / 2) * h };
}

function drawDimensions(ctx, obj, cam, w, h, k = 1) {
  if (!obj?.userData?.baseMin || !obj.visible) return;
  obj.updateMatrixWorld(true);
  const mn = new THREE.Vector3().fromArray(obj.userData.baseMin);
  const mx = new THREE.Vector3().fromArray(obj.userData.baseMax);
  const base = mx.clone().sub(mn);
  const P = (x, y, z) => new THREE.Vector3(x, y, z).applyMatrix4(obj.matrixWorld);
  const s = obj.scale;
  const items = [
    ['W', P(mn.x, mn.y, mx.z), P(mx.x, mn.y, mx.z), base.x * Math.abs(s.x)],
    ['H', P(mn.x, mn.y, mx.z), P(mn.x, mx.y, mx.z), base.y * Math.abs(s.y)],
    ['D', P(mx.x, mn.y, mx.z), P(mx.x, mn.y, mn.z), base.z * Math.abs(s.z)],
  ];
  const col = accent();
  ctx.save();
  ctx.lineWidth = 2 * k;
  ctx.strokeStyle = col;
  ctx.font = `600 ${12 * k}px system-ui, "Segoe UI", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  for (const [label, a3, b3, len] of items) {
    if (len < 1e-5) continue;
    const a = toScreen(a3, cam, w, h);
    const b = toScreen(b3, cam, w, h);
    if (!a || !b) continue;
    ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke();
    const dx = b.x - a.x, dy = b.y - a.y, L = Math.hypot(dx, dy) || 1;
    const nx = (-dy / L) * 6 * k, ny = (dx / L) * 6 * k;
    for (const p of [a, b]) { ctx.beginPath(); ctx.moveTo(p.x - nx, p.y - ny); ctx.lineTo(p.x + nx, p.y + ny); ctx.stroke(); }
    const text = `${label} ${fmt(len * 1000)} mm`;
    const cx = (a.x + b.x) / 2, cy = (a.y + b.y) / 2;
    const tw = ctx.measureText(text).width + 12 * k, th = 19 * k;
    ctx.fillStyle = col;
    ctx.beginPath(); ctx.roundRect(cx - tw / 2, cy - th / 2, tw, th, 4 * k); ctx.fill();
    ctx.fillStyle = '#fff';
    ctx.fillText(text, cx, cy + 0.5 * k);
  }
  ctx.restore();
}

/* ------------------------------------------------------------------ */
/* View camera                                                         */
/* ------------------------------------------------------------------ */
function viewDistance() {
  const box = sceneBox();
  if (box.isEmpty()) return 6;
  return Math.max(2, box.getSize(new THREE.Vector3()).length() * 1.4);
}

/** Smoothly flies the view + orbit target (and optionally FOV) to new values. */
function animateCamera(targetPos, targetLookAt, duration = 400, targetFov = null, onDone = null) {
  const fromPos = camera.position.clone();
  const fromTarget = orbit.target.clone();
  const fromFov = camera.fov;
  const toFov = targetFov ?? camera.fov;
  tween('camera', duration, (t) => {
    camera.position.lerpVectors(fromPos, targetPos, t);
    orbit.target.lerpVectors(fromTarget, targetLookAt, t);
    if (toFov !== fromFov) {
      camera.fov = THREE.MathUtils.lerp(fromFov, toFov, t);
      camera.updateProjectionMatrix();
    }
    orbit.update();
  }, onDone);
}

function setView(kind) {
  const box = sceneBox();
  const t = box.isEmpty() ? new THREE.Vector3(0, 0.5, 0) : box.getCenter(new THREE.Vector3());
  const d = viewDistance();
  const dir = {
    persp: new THREE.Vector3(0.6, 0.45, 0.75),
    front: new THREE.Vector3(0, 0, 1),
    top: new THREE.Vector3(0, 1, 0.0001),
    right: new THREE.Vector3(1, 0, 0),
  }[kind].normalize();
  const targetPos = t.clone().addScaledVector(dir, d);
  setActiveScene(null);
  animateCamera(targetPos, t, 400, DEFAULT_FOV);
}
function focusSelected() {
  if (!selected) return setView('persp');
  const box = new THREE.Box3().setFromObject(selected);
  if (box.isEmpty()) return;
  const c = box.getCenter(new THREE.Vector3());
  const r = Math.max(0.3, box.getSize(new THREE.Vector3()).length());
  const dir = camera.position.clone().sub(orbit.target).normalize();
  const targetPos = c.clone().addScaledVector(dir, r * 1.6);
  setActiveScene(null);
  animateCamera(targetPos, c);
}

/* ------------------------------------------------------------------ */
/* SCENES (SketchUp-style saved views)                                 */
/* ------------------------------------------------------------------ */
// scene = { id, name, cam: { position, target, fov }, vis?: { [objectSid]: boolean }, env?: { sunAz, sun, ambient, shadows } }
let scenes = [];
let activeSceneId = null;
let menuSceneId = null;
let playing = false;
let playToken = 0;

const cloneScenes = (arr) => JSON.parse(JSON.stringify(arr));
const sceneById = (id) => scenes.find((s) => s.id === id) || null;

function nextSceneName() {
  const names = new Set(scenes.map((s) => s.name));
  let i = scenes.length + 1;
  while (names.has(`Scene ${i}`)) i++;
  return `Scene ${i}`;
}

function captureView() {
  const data = {
    cam: { position: camera.position.toArray(), target: orbit.target.toArray(), fov: camera.fov },
  };
  if (settings.sceneSaveVis) {
    data.vis = {};
    for (const o of objectsRoot.children) if (o.userData.sid) data.vis[o.userData.sid] = o.visible;
  }
  if (settings.sceneSaveEnv) {
    data.env = { sunAz: +settings.sunAz, sun: +settings.sun, ambient: +settings.ambient, shadows: !!settings.shadows };
  }
  return data;
}

/** Replace the whole scene list (used by every scene edit so undo/redo is trivial). */
function setScenes(next, active = activeSceneId) {
  scenes = next;
  activeSceneId = sceneById(active) ? active : null;
  renderSceneTabs();
}

function commitScenes(label, mutate) {
  const before = cloneScenes(scenes), beforeActive = activeSceneId;
  const draft = cloneScenes(scenes);
  const newActive = mutate(draft);
  const afterActive = newActive === undefined ? activeSceneId : newActive;
  const after = cloneScenes(draft);
  setScenes(draft, afterActive);
  pushHistory({
    label,
    undo: () => setScenes(cloneScenes(before), beforeActive),
    redo: () => setScenes(cloneScenes(after), afterActive),
  });
}

function addScene() {
  const s = { id: newId(), name: nextSceneName(), ...captureView() };
  commitScenes(`add ${s.name}`, (d) => { d.push(s); return s.id; });
  toast(`${s.name} saved`, 'ok', 1800);
  requestAnimationFrame(() => {
    const tab = root.querySelector(`.scene-tab[data-id="${s.id}"]`);
    tab?.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'smooth' });
  });
}

function updateScene(id) {
  const s = sceneById(id);
  if (!s) return;
  const view = captureView();
  commitScenes(`update ${s.name}`, (d) => {
    const t = d.find((x) => x.id === id);
    t.cam = view.cam;
    if (view.vis) t.vis = view.vis; else delete t.vis;
    if (view.env) t.env = view.env; else delete t.env;
    return id;
  });
  toast(`${s.name} updated to the current view`, 'ok', 2000);
}

function renameScene(id, name) {
  const s = sceneById(id);
  const n = String(name || '').trim();
  if (!s || !n || n === s.name) { renderSceneTabs(); return; }
  commitScenes(`rename scene ${s.name}`, (d) => { d.find((x) => x.id === id).name = n; });
}

function deleteScene(id) {
  const s = sceneById(id);
  if (!s) return;
  commitScenes(`delete ${s.name}`, (d) => {
    d.splice(d.findIndex((x) => x.id === id), 1);
    return activeSceneId === id ? null : activeSceneId;
  });
}

function moveScene(id, dir) {
  const i = scenes.findIndex((s) => s.id === id);
  const j = i + dir;
  if (i < 0 || j < 0 || j >= scenes.length) return;
  commitScenes(`reorder ${scenes[i].name}`, (d) => { [d[i], d[j]] = [d[j], d[i]]; });
}

function setActiveScene(id) {
  if (activeSceneId === id) return;
  activeSceneId = id;
  root.querySelectorAll('.scene-tab').forEach((t) => {
    const isOn = t.dataset.id === id;
    t.classList.toggle('active', isOn);
    t.setAttribute('aria-selected', isOn ? 'true' : 'false');
  });
}

/** Applies hidden/visible state stored in a scene. */
function applySceneVisibility(s) {
  if (!s.vis) return;
  for (const o of objectsRoot.children) {
    const v = s.vis[o.userData.sid];
    if (typeof v === 'boolean') o.visible = v;
  }
  select(selected && selected.visible ? selected : null);
}

/** Smoothly (or instantly) blends sun/light to the scene values. */
function applySceneEnv(s, duration) {
  if (!s.env) return;
  const from = { sunAz: +settings.sunAz, sun: +settings.sun, ambient: +settings.ambient };
  const to = s.env;
  const dAz = ((to.sunAz - from.sunAz + 540) % 360) - 180; // shortest way round
  tween('env', duration, (t) => {
    settings.sunAz = (from.sunAz + dAz * t + 360) % 360;
    settings.sun = THREE.MathUtils.lerp(from.sun, to.sun, t);
    settings.ambient = THREE.MathUtils.lerp(from.ambient, to.ambient, t);
    ambient.intensity = settings.ambient;
    sun.intensity = settings.sun;
    setSunAzimuth(settings.sunAz);
  }, () => {
    settings.sunAz = to.sunAz;
    settings.sun = to.sun;
    settings.ambient = to.ambient;
    settings.shadows = !!to.shadows;
    applySettings();
    syncSettingsUI();
    saveSettings();
  });
}

function goToScene(id, durationMs = (+settings.sceneTransition || 0) * 1000) {
  const s = sceneById(id);
  if (!s) return Promise.resolve();
  setActiveScene(id);
  applySceneVisibility(s);
  applySceneEnv(s, durationMs);
  return new Promise((resolve) => {
    animateCamera(
      new THREE.Vector3().fromArray(s.cam.position),
      new THREE.Vector3().fromArray(s.cam.target),
      durationMs,
      s.cam.fov ?? DEFAULT_FOV,
      resolve
    );
  });
}

function stepScene(dir) {
  if (!scenes.length) return;
  const i = scenes.findIndex((s) => s.id === activeSceneId);
  const next = i < 0 ? (dir > 0 ? 0 : scenes.length - 1) : (i + dir + scenes.length) % scenes.length;
  goToScene(scenes[next].id);
}

/* Play: cycles through every scene (click ▶ again, Esc, or touch the 3D view to stop) */
function setPlayingUI() {
  const b = $('btnPlayScenes');
  b.textContent = playing ? '■ Stop' : '▶ Play';
  b.classList.toggle('active', playing);
  b.disabled = scenes.length < 2 && !playing;
}
async function playScenes() {
  if (playing) { stopPlaying(); return; }
  if (scenes.length < 2) { toast('Add at least 2 scenes to play', 'warn'); return; }
  playing = true;
  const token = ++playToken;
  setPlayingUI();
  let i = Math.max(0, scenes.findIndex((s) => s.id === activeSceneId));
  while (playing && token === playToken && scenes.length) {
    i = i % scenes.length;
    await goToScene(scenes[i].id);
    if (!playing || token !== playToken) break;
    await sleep(Math.max(0, +settings.scenePause || 0) * 1000);
    i++;
  }
}
function stopPlaying() {
  if (!playing) return;
  playing = false;
  playToken++;
  cancelTween('camera');
  cancelTween('env');
  setPlayingUI();
}

/* Scene tabs UI */
function renderSceneTabs() {
  const wrap = $('sceneTabs');
  wrap.innerHTML = '';
  if (!scenes.length) {
    const hint = document.createElement('span');
    hint.className = 'scene-empty';
    hint.textContent = 'No scenes yet — frame a view and press ＋ Scene';
    wrap.appendChild(hint);
  }
  for (const s of scenes) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'scene-tab' + (s.id === activeSceneId ? ' active' : '');
    b.dataset.id = s.id;
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', s.id === activeSceneId ? 'true' : 'false');
    b.textContent = s.name;
    b.title = `${s.name} — click to go · double-click to rename · right-click for options`;
    b.addEventListener('click', () => { stopPlaying(); goToScene(s.id); });
    b.addEventListener('dblclick', (e) => { e.preventDefault(); startSceneRename(b, s.id); });
    b.addEventListener('contextmenu', (e) => { e.preventDefault(); openSceneMenu(s.id, e.clientX, e.clientY); });
    wrap.appendChild(b);
  }
  setPlayingUI();
  $('btnShotScenes').disabled = !scenes.length;
}

function startSceneRename(tab, id) {
  const s = sceneById(id);
  if (!s) return;
  const input = document.createElement('input');
  input.className = 'scene-rename';
  input.value = s.name;
  tab.replaceWith(input);
  input.focus();
  input.select();
  let done = false;
  const finish = (commit) => {
    if (done) return;
    done = true;
    if (commit) renameScene(id, input.value); else renderSceneTabs();
  };
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') finish(true);
    if (e.key === 'Escape') finish(false);
  });
  input.addEventListener('blur', () => finish(true));
}

function openSceneMenu(id, clientX, clientY) {
  menuSceneId = id;
  const menu = $('sceneMenu');
  const i = scenes.findIndex((s) => s.id === id);
  menu.querySelector('[data-act="left"]').disabled = i <= 0;
  menu.querySelector('[data-act="right"]').disabled = i >= scenes.length - 1;
  menu.hidden = false;
  const vr = viewport.getBoundingClientRect();
  const mw = menu.offsetWidth, mh = menu.offsetHeight;
  const x = Math.min(Math.max(4, clientX - vr.left), vr.width - mw - 4);
  const y = Math.min(Math.max(4, clientY - vr.top), vr.height - mh - 4);
  menu.style.left = `${Math.max(4, x)}px`;
  menu.style.top = `${Math.max(4, y)}px`;
  menu.querySelector('button:not(:disabled)')?.focus();
}
function closeSceneMenu() {
  $('sceneMenu').hidden = true;
  menuSceneId = null;
}
on($('sceneMenu'), 'click', (e) => {
  const btn = e.target.closest('button[data-act]');
  if (!btn || btn.disabled) return;
  const id = menuSceneId;
  const act = btn.dataset.act;
  closeSceneMenu();
  if (!id) return;
  if (act === 'update') updateScene(id);
  else if (act === 'rename') {
    const tab = root.querySelector(`.scene-tab[data-id="${id}"]`);
    if (tab) startSceneRename(tab, id);
  } else if (act === 'left') moveScene(id, -1);
  else if (act === 'right') moveScene(id, 1);
  else if (act === 'delete') deleteScene(id);
});
on(document, 'pointerdown', (e) => {
  if (!$('sceneMenu').hidden && !$('sceneMenu').contains(e.target)) closeSceneMenu();
});

/** Downloads one PNG per scene (uses the Export-tab ratio / resolution). */
async function screenshotAllScenes() {
  if (!scenes.length) return;
  stopPlaying();
  const btn = $('btnShotScenes');
  btn.disabled = true;
  const prev = {
    pos: camera.position.clone(), target: orbit.target.clone(), fov: camera.fov,
    vis: objectsRoot.children.map((o) => [o, o.visible]),
    env: { sunAz: settings.sunAz, sun: settings.sun, ambient: settings.ambient, shadows: settings.shadows },
    active: activeSceneId,
  };
  try {
    for (let i = 0; i < scenes.length; i++) {
      const s = scenes[i];
      cancelTween('camera');
      cancelTween('env');
      camera.position.fromArray(s.cam.position);
      orbit.target.fromArray(s.cam.target);
      camera.fov = s.cam.fov ?? DEFAULT_FOV;
      camera.updateProjectionMatrix();
      orbit.update();
      if (s.vis) for (const o of objectsRoot.children) { const v = s.vis[o.userData.sid]; if (typeof v === 'boolean') o.visible = v; }
      if (s.env) { Object.assign(settings, { sunAz: s.env.sunAz, sun: s.env.sun, ambient: s.env.ambient, shadows: s.env.shadows }); applySettings(); }
      toast(`Capturing ${i + 1} / ${scenes.length}: ${s.name}`, 'info', 1500);
      const blob = await capturePngBlob();
      downloadBlob(blob, `${safeName()}_${String(i + 1).padStart(2, '0')}_${cleanFile(s.name) || 'scene'}.png`);
      await sleep(350); // let the browser start each download
    }
    toast(`Saved ${scenes.length} PNG(s) — allow multiple downloads if the browser asks`, 'ok', 6000);
  } catch (e) {
    console.error(e);
    toast(`Scene screenshots failed: ${e.message || e}`, 'error');
  } finally {
    camera.position.copy(prev.pos);
    orbit.target.copy(prev.target);
    camera.fov = prev.fov;
    camera.updateProjectionMatrix();
    orbit.update();
    prev.vis.forEach(([o, v]) => (o.visible = v));
    Object.assign(settings, prev.env);
    applySettings();
    activeSceneId = null;
    setActiveScene(prev.active);
    select(selected && selected.visible ? selected : null);
    btn.disabled = false;
  }
}

on($('btnAddScene'), 'click', addScene);
on($('btnPlayScenes'), 'click', playScenes);
on($('btnShotScenes'), 'click', screenshotAllScenes);
// touching the 3D view stops playback; orbiting by hand drops the "active" highlight like SketchUp
on(renderer.domElement, 'pointerdown', () => { stopPlaying(); closeSceneMenu(); });
orbit.addEventListener('start', () => { if (!activeTweens.has('camera')) setActiveScene(null); });

/* ------------------------------------------------------------------ */
/* Screenshot / export                                                 */
/* ------------------------------------------------------------------ */
/** Renders exactly the area inside the frame guide at the chosen resolution.
 *  Uses the SAME display mode as the live viewport (Shaded or Canny) so
 *  Screenshot and Transfer to Weavy match what you see. */
async function captureCanvas() {
  const vw = viewport.clientWidth || 1, vh = viewport.clientHeight || 1;
  const fr = frameRect(vw, vh);
  const { w, h } = shotPixelSize();

  const prevPR = renderer.getPixelRatio();
  const prevSize = renderer.getSize(new THREE.Vector2());
  const prevAspect = camera.aspect;

  // crop the view to the frame guide (same framing you see on screen)
  camera.aspect = vw / vh;
  camera.setViewOffset(vw, vh, fr.x, fr.y, fr.w, fr.h);
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(1);
  renderer.setSize(w, h, false);
  // cleanShot hides gizmo/selection; mode (canny/shaded) comes from settings.displayMode
  renderDisplay(camera, { cleanShot: true });

  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d');
  ctx.drawImage(renderer.domElement, 0, 0);
  // Dimension overlays only in shaded shots (they fight the line-art look)
  if (settings.dimsInShot && selected && !isCanny()) {
    drawDimensions(ctx, selected, camera, w, h, w / fr.w);
  }

  // restore viewport size / camera and redraw live view
  camera.clearViewOffset();
  camera.aspect = prevAspect;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(prevPR);
  renderer.setSize(prevSize.x, prevSize.y, false);
  renderDisplay(camera);

  return out;
}

async function capturePngBlob() {
  const c = await captureCanvas();
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('PNG encode failed'))), 'image/png'));
}

async function saveScreenshot() {
  try {
    const blob = await capturePngBlob();
    const s = sceneById(activeSceneId);
    downloadBlob(blob, s ? `${safeName()}_${cleanFile(s.name) || 'scene'}.png` : `${safeName()}.png`);
    toast('Screenshot saved as PNG', 'ok');
  } catch (e) { toast(`Screenshot failed: ${e.message}`, 'error'); }
}

/** Builds the scene GLB (metres) as an ArrayBuffer. */
function buildGLB() {
  return new Promise((resolve, reject) => {
    new GLTFExporter().parse(objectsRoot, resolve, reject, { binary: true, onlyVisible: true });
  });
}

async function exportGLB() {
  if (!objectsRoot.children.some((o) => o.visible)) { toast('Nothing visible to export', 'warn'); return; }
  try {
    downloadBlob(new Blob([await buildGLB()], { type: 'model/gltf-binary' }), `${safeName()}.glb`);
    toast(`Exported ${safeName()}.glb (metres, real scale)`, 'ok');
  } catch (err) {
    toast(`Export failed: ${err?.message || err}`, 'error');
  }
}

/* ------------------------------------------------------------------ */
/* Project save / load  ->  ONE .zip (project.json + scene.glb)        */
/* ------------------------------------------------------------------ */
function serializeObject(obj) {
  const kind = obj.userData.kind || 'primitive';
  const base = {
    kind,
    sid: obj.userData.sid,
    name: obj.name,
    visible: obj.visible,
    position: obj.position.toArray(),
    rotation: [obj.rotation.x, obj.rotation.y, obj.rotation.z],
    scale: obj.scale.toArray(),
  };
  const m = firstMaterial(obj);
  base.material = m && m.color ? { color: `#${m.color.getHexString()}`, roughness: m.roughness, metalness: m.metalness } : null;
  if (kind === 'glb') {
    base.glbDataURL = obj.userData.glbDataURL;
    base.importUnits = obj.userData.importUnits || 'm';
  } else {
    base.primType = obj.userData.primType || 'box';
  }
  return base;
}

function serializeScene() {
  return {
    app: 'scene-composer', version: 3,
    savedAt: new Date().toISOString(),
    units: 'm',
    settings: { ...settings },
    view: { position: camera.position.toArray(), target: orbit.target.toArray(), fov: camera.fov },
    objects: objectsRoot.children.map(serializeObject),
    scenes: cloneScenes(scenes),
    activeScene: activeSceneId,
  };
}

/** Save Project = ONE download: name.zip containing name.json + name.glb */
async function saveProject() {
  if (!objectsRoot.children.length) { toast('Nothing to save', 'warn'); return; }
  const name = safeName();
  try {
    const files = [{ name: `${name}.json`, data: new TextEncoder().encode(JSON.stringify(serializeScene())) }];
    let glbNote = '';
    if (objectsRoot.children.some((o) => o.visible)) {
      try {
        files.push({ name: `${name}.glb`, data: new Uint8Array(await buildGLB()) });
      } catch (e) {
        console.error(e);
        glbNote = ' (GLB export failed — JSON only)';
      }
    } else {
      glbNote = ' (no visible objects — JSON only)';
    }
    downloadBlob(makeZip(files), `${name}.zip`);
    toast(`Saved ${name}.zip → ${files.map((f) => f.name).join(' + ')}${glbNote}`, glbNote ? 'warn' : 'ok', 6000);
  } catch (e) {
    console.error(e);
    toast(`Save failed: ${e.message || e}`, 'error');
  }
}

/** Rebuilds one scene object from its serialized form and adds it to objectsRoot (no history entry). */
async function rebuildObject(od) {
  if (od.kind === 'camera') return; // camera objects were removed from the editor
  let obj;
  if (od.kind === 'glb' && od.glbDataURL) {
    const buf = await (await fetch(od.glbDataURL)).arrayBuffer();
    const gltf = await loader.parseAsync(buf, '');
    const content = gltf.scene || gltf.scenes[0];
    content.scale.multiplyScalar(UNIT_TO_M[od.importUnits] || 1);
    obj = new THREE.Group();
    obj.add(content);
    obj.updateMatrixWorld(true);
    const b = new THREE.Box3().setFromObject(obj);
    if (!b.isEmpty()) {
      const c = b.getCenter(new THREE.Vector3());
      content.position.x -= c.x;
      content.position.z -= c.z;
      content.position.y -= b.min.y;
    }
    obj.userData.kind = 'glb';
    obj.userData.glbDataURL = od.glbDataURL;
    obj.userData.importUnits = od.importUnits || 'm';
    if (od.material) forEachMaterial(obj, (m) => {
      if (m.color) m.color.set(od.material.color);
      if ('roughness' in m && typeof od.material.roughness === 'number') m.roughness = od.material.roughness;
      if ('metalness' in m && typeof od.material.metalness === 'number') m.metalness = od.material.metalness;
    });
  } else {
    const type = PRIMS[od.primType] ? od.primType : 'box';
    const mat = new THREE.MeshStandardMaterial({
      color: od.material?.color || '#c8c8c8',
      roughness: od.material?.roughness ?? 0.5,
      metalness: od.material?.metalness ?? 0,
      side: type === 'plane' ? THREE.DoubleSide : THREE.FrontSide,
    });
    obj = new THREE.Mesh(PRIMS[type](), mat);
    obj.userData.kind = 'primitive';
    obj.userData.primType = type;
  }
  obj.userData.sid = od.sid || newId();
  obj.position.set(0, 0, 0);
  obj.rotation.set(0, 0, 0);
  obj.scale.set(1, 1, 1);
  obj.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(obj);
  if (box.isEmpty()) box.set(new THREE.Vector3(), new THREE.Vector3());
  obj.userData.baseMin = box.min.toArray();
  obj.userData.baseMax = box.max.toArray();
  obj.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
  obj.position.fromArray(od.position || [0, 0, 0]);
  obj.rotation.set(...(od.rotation || [0, 0, 0]));
  obj.scale.fromArray(od.scale || [1, 1, 1]);
  obj.visible = od.visible !== false;
  obj.name = uniqueName(od.name || 'Object');
  objectsRoot.add(obj);
}

/** Opens a project .zip (from Save Project) or an older plain .json. */
async function loadProject(file) {
  try {
    let text;
    const isZip = /\.zip$/i.test(file.name) || file.type.includes('zip');
    if (isZip) {
      const entries = await readZip(await file.arrayBuffer());
      const jsonName = [...entries.keys()].find((n) => /\.json$/i.test(n));
      if (!jsonName) throw new Error('No project .json inside the .zip');
      text = new TextDecoder().decode(entries.get(jsonName));
    } else {
      text = await file.text();
    }
    const data = JSON.parse(text);
    if (!data || !Array.isArray(data.objects)) throw new Error('Not a valid project file');
    stopPlaying();
    closeSceneMenu();
    select(null);
    [...objectsRoot.children].forEach((o) => objectsRoot.remove(o));
    undoStack.length = 0;
    redoStack.length = 0;
    updateUndoRedoButtons();
    if (data.settings) Object.assign(settings, data.settings);
    settings.fileName = file.name.replace(/\.(zip|json)$/i, '');
    saveSettings();
    syncSettingsUI();
    applySettings();
    for (const od of data.objects) await rebuildObject(od);
    refreshOutliner();
    setScenes(Array.isArray(data.scenes) ? data.scenes : [], null);
    const startScene = sceneById(data.activeScene);
    if (startScene) {
      goToScene(startScene.id, 600);
    } else if (data.view?.position && data.view?.target) {
      animateCamera(new THREE.Vector3().fromArray(data.view.position), new THREE.Vector3().fromArray(data.view.target), 400, data.view.fov ?? DEFAULT_FOV);
    } else {
      setView('persp');
    }
    toast(`Project loaded: ${objectsRoot.children.length} object(s), ${scenes.length} scene(s)`, 'ok');
  } catch (e) {
    console.error(e);
    toast(`Open failed: ${e.message || e}`, 'error', 7000);
  }
}

/* ------------------------------------------------------------------ */
/* Transfer to Weavy  (copy PNG -> open YOUR project link)             */
/* ------------------------------------------------------------------ */
function isValidUrl(s) {
  try {
    const u = new URL(s);
    return u.protocol === 'https:' || u.protocol === 'http:';
  } catch { return false; }
}

function transferToWeavy() {
  const url = (settings.weavyUrl || '').trim();
  if (url && !isValidUrl(url)) {
    toast('The Weavy project link is not a valid URL — fix it in the Export tab', 'error', 6000);
    return;
  }
  // ClipboardItem gets a Promise so the write starts inside the click (user gesture) — Chrome/Edge.
  const pngPromise = capturePngBlob();
  navigator.clipboard
    .write([new ClipboardItem({ 'image/png': pngPromise })])
    .then(() => {
      if (url && settings.openWeavy) {
        // same window name every time -> re-uses the Weavy tab this editor opened before
        const tab = window.open(url, 'scene-composer-weavy');
        if (tab) {
          try { tab.focus(); } catch {}
          toast('Image copied ✔ — your Weavy project is open: click the canvas and press Ctrl+V', 'ok', 7000);
        } else {
          toast('Image copied ✔ — the browser blocked the new tab. Allow pop-ups, or switch to Weavy and press Ctrl+V', 'warn', 8000);
        }
      } else if (!url) {
        toast('Image copied ✔ — add your Weavy project link in the Export tab to open it automatically. Paste with Ctrl+V.', 'ok', 8000);
      } else {
        toast('Image copied ✔ — switch to your Weavy tab and press Ctrl+V', 'ok', 7000);
      }
    })
    .catch(async (e) => {
      console.warn('Clipboard failed', e);
      try { downloadBlob(await pngPromise, `${safeName()}.png`); } catch {}
      toast('Clipboard blocked — PNG downloaded instead. Import it in Weavy.', 'warn', 7000);
    });
}

/* ------------------------------------------------------------------ */
/* Input / UI wiring                                                   */
/* ------------------------------------------------------------------ */
root.querySelectorAll('[data-add]').forEach((b) => on(b, 'click', () => addPrimitive(b.dataset.add)));
on($('btnImport'), 'click', () => $('fileInput').click());
on($('fileInput'), 'change', async (e) => {
  await importFiles([...e.target.files]);
  e.target.value = '';
});

function setMode(mode) {
  tc.setMode(mode);
  root.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
}
root.querySelectorAll('[data-mode]').forEach((b) => on(b, 'click', () => setMode(b.dataset.mode)));
on($('btnSpace'), 'click', () => {
  tc.setSpace(tc.space === 'world' ? 'local' : 'world');
  $('btnSpace').textContent = tc.space === 'world' ? 'World' : 'Local';
});
root.querySelectorAll('[data-view]').forEach((b) => on(b, 'click', () => { stopPlaying(); setView(b.dataset.view); }));
on($('btnFocus'), 'click', () => { stopPlaying(); focusSelected(); });
on($('btnDup'), 'click', duplicateSelected);
on($('btnDel'), 'click', deleteSelected);
on($('btnUndo'), 'click', undo);
on($('btnRedo'), 'click', redo);
on($('btnShot'), 'click', saveScreenshot);
on($('btnExport'), 'click', exportGLB);
on($('btnWeavy'), 'click', transferToWeavy);
on($('btnSaveProject'), 'click', saveProject);
on($('btnLoadProject'), 'click', () => $('projectFileInput').click());
on($('projectFileInput'), 'change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (file) await loadProject(file);
});

root.querySelectorAll('.tabs [data-tab]').forEach((b) =>
  on(b, 'click', () => {
    root.querySelectorAll('.tabs [data-tab]').forEach((x) => x.classList.toggle('active', x === b));
    root.querySelectorAll('.tabpanel').forEach((p) => (p.hidden = p.id !== `tab-${b.dataset.tab}`));
  })
);

// Click-to-select; clicking empty space deselects -> gizmo + box disappear
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let downAt = null;
on(renderer.domElement, 'pointerdown', (e) => { downAt = { x: e.clientX, y: e.clientY }; });
on(renderer.domElement, 'pointerup', (e) => {
  if (!downAt || e.button !== 0) return;
  const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y);
  downAt = null;
  if (moved > 4 || tc.dragging || (tcHelper.visible && tc.axis)) return;
  const r = renderer.domElement.getBoundingClientRect();
  ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
  raycaster.setFromCamera(ndc, camera);
  const hits = raycaster.intersectObjects(objectsRoot.children.filter((o) => o.visible), true);
  const hit = hits.find((h) => {
    for (let o = h.object; o; o = o.parent) if (!o.visible) return false;
    return true;
  });
  if (!hit) return select(null);
  let o = hit.object;
  while (o.parent && o.parent !== objectsRoot) o = o.parent;
  select(o);
});

// Drag & drop import
on(viewport, 'dragover', (e) => { e.preventDefault(); viewport.classList.add('dragging'); });
on(viewport, 'dragleave', (e) => { if (e.target === viewport) viewport.classList.remove('dragging'); });
on(viewport, 'drop', (e) => {
  e.preventDefault();
  viewport.classList.remove('dragging');
  if (e.dataTransfer?.files?.length) importFiles([...e.dataTransfer.files]);
});

on(window, 'keydown', (e) => {
  const tag = e.target?.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  const k = e.key.toLowerCase();
  const mod = e.ctrlKey || e.metaKey;
  if (mod && k === 'd') { e.preventDefault(); duplicateSelected(); return; }
  if (mod && k === 's') { e.preventDefault(); saveProject(); return; }
  if (mod && !e.shiftKey && k === 'z') { e.preventDefault(); undo(); return; }
  if (mod && ((e.shiftKey && k === 'z') || k === 'y')) { e.preventDefault(); redo(); return; }
  if (mod || e.altKey) return;
  if (k === 'pageup') { e.preventDefault(); stopPlaying(); stepScene(-1); return; }
  if (k === 'pagedown') { e.preventDefault(); stopPlaying(); stepScene(1); return; }
  if (k === 'escape') {
    if (!$('sceneMenu').hidden) { closeSceneMenu(); return; }
    if (playing) { stopPlaying(); return; }
    select(null);
    return;
  }
  if (k === 'w') setMode('translate');
  else if (k === 'e') setMode('rotate');
  else if (k === 'r') setMode('scale');
  else if (k === 'q') $('btnSpace').click();
  else if (k === 'f') focusSelected();
  else if (k === 'h' && selected) toggleVisible(selected);
  else if (k === 'delete' || k === 'backspace' || k === 'x') deleteSelected();
});

/* ------------------------------------------------------------------ */
/* Resize + render loop                                                */
/* ------------------------------------------------------------------ */
function onResize() {
  const w = Math.max(1, viewport.clientWidth), h = Math.max(1, viewport.clientHeight);
  renderer.setSize(w, h);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  const dpr = window.devicePixelRatio || 1;
  overlay.width = Math.round(w * dpr);
  overlay.height = Math.round(h * dpr);
  overlay.style.width = `${w}px`;
  overlay.style.height = `${h}px`;
  updateExportUI();
}
const ro = new ResizeObserver(onResize);
ro.observe(viewport);
cleanups.push(() => ro.disconnect());

function loop() {
  rafId = requestAnimationFrame(loop);
  orbit.update();
  renderDisplay(camera);

  const vw = viewport.clientWidth, vh = viewport.clientHeight;
  const dpr = window.devicePixelRatio || 1;
  octx.setTransform(1, 0, 0, 1, 0, 0);
  octx.clearRect(0, 0, overlay.width, overlay.height);
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  // Dim lines stay out of Canny so the shot stays pure black/white edges
  if (settings.showDims && selected && selected.visible && !isCanny()) {
    drawDimensions(octx, selected, camera, vw, vh, 1);
  }
  drawFrameGuide(octx, vw, vh);
}

/* ------------------------------------------------------------------ */
/* Boot                                                                */
/* ------------------------------------------------------------------ */
let disposed = false;
(async function init() {
  await loadSettings();
  if (disposed) return;
  bindSettings();
  applySettings();
  onResize();
  renderSceneTabs();
  addPrimitive('box');
  setView('persp');
  undoStack.length = 0; // adding the initial default box shouldn't be undoable
  redoStack.length = 0;
  updateUndoRedoButtons();
  loop();
})();

return function dispose() {
  disposed = true;
  playing = false;
  playToken++;
  cancelAnimationFrame(rafId);
  activeTweens.forEach((id) => cancelAnimationFrame(id));
  activeTweens.clear();
  cleanups.forEach((fn) => fn());
  tc.detach();
  tc.dispose?.();
  orbit.dispose();
  scene.traverse((o) => {
    o.geometry?.dispose?.();
    (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m?.dispose?.());
  });
  cannyMatSolid.dispose();
  cannyMatEdge.dispose();
  renderer.dispose();
  renderer.domElement.remove();
};
}
