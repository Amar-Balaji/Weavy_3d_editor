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
  // Let the UI shell (uiChrome.ts) react to engine events without the engine
  // having to know about dialogs, notifications or the unsaved-changes marker.
  root.dispatchEvent(new CustomEvent('sc:toast', { detail: { message: msg, kind } }));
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
/* Render on demand                                                    */
/* ------------------------------------------------------------------ */
/**
 * The render loop only draws when something actually changed. A heavy Gaussian
 * splat drawn 60×/s keeps the GPU pegged forever — even when nothing moves — and
 * that is what makes every click, slider and drag feel slow. Any interaction
 * wakes the loop; when it goes quiet the GPU is free again.
 */
let wakeUntil = 0;
function wake(ms = 400) {
  const t = performance.now() + ms;
  if (t > wakeUntil) wakeUntil = t;
}
// Every kind of user interaction keeps the loop alive for a moment (capture phase,
// so it also covers the canvas, the gizmo and anything inside the panels).
on(root, 'pointerdown', () => wake(700), true);
on(window, 'keydown', () => wake(700), true);
on(root, 'input', () => wake(300));
on(root, 'change', () => wake(300));
on(window, 'resize', () => wake(700));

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
  // Every undoable edit lands here, so this is the one place the shell needs to
  // hear about to mark the project dirty (title bar * and the close-tab guard).
  root.dispatchEvent(new CustomEvent('sc:change'));
}

/** Tells the shell which project is open. `saved: true` = just saved or loaded,
 *  so closing the tab no longer needs a warning until the next edit. */
function notifyProject(name, saved = false) {
  root.dispatchEvent(new CustomEvent('sc:project', { detail: { name, saved } }));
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
  importUnits: 'm', splatUp: 'ydown', gridMm: '100', snapMm: '0', rotSnap: '0',
  showDims: true, dimsInShot: false,
  shotAspect: 'viewport', customW: 4, customH: 3, showFrame: true,
  shotRes: '2048', transparent: false, gridInShot: false,
  weavyUrl: '', openWeavy: true, fileName: 'scene',
  bg: '#1d1f24', ambient: 0.6, sun: 2.2, sunAz: 35, shadows: true, grid: true,
  focal: 30, // camera lens in mm (35 mm full-frame equivalent) — drives camera.fov
  nearClip: 10, // near clipping plane in mm — crops meshes + gaussian splats
  sceneSaveVis: true, sceneSaveEnv: false, sceneTransition: 1.2, scenePause: 1.5,
  splatLod: true, // fast preview while the camera moves, full quality when still
  splatStill: 'auto', // idle detail: 'auto' | 'fast' | 'max'
  displayMode: 'shaded', // 'shaded' | 'canny' — same mode is used for viewport + Screenshot + Transfer to Weavy
};
const settings = { ...DEFAULTS };
const BINDINGS = {
  importUnits: 'importUnits', splatUp: 'splatUp', gridMm: 'gridSpacing', snapMm: 'moveSnap', rotSnap: 'rotSnap',
  showDims: 'showDims', dimsInShot: 'dimsInShot',
  shotAspect: 'shotAspect', customW: 'customW', customH: 'customH', showFrame: 'showFrame',
  shotRes: 'shotRes', transparent: 'shotTransparent', gridInShot: 'shotGrid',
  weavyUrl: 'weavyUrl', openWeavy: 'openWeavy', fileName: 'fileName',
  bg: 'bgColor', ambient: 'ambientInt', sun: 'sunInt', sunAz: 'sunAz', shadows: 'shadows', grid: 'showGrid',
  focal: 'focalLength',
  // nearClip is NOT in this map: its slider is logarithmic, so it is bound by hand
  // in bindSettings() next to the typed mm box.
  sceneSaveVis: 'sceneSaveVis', sceneSaveEnv: 'sceneSaveEnv', sceneTransition: 'sceneTransition', scenePause: 'scenePause',
  splatLod: 'splatLod',
  splatStill: 'splatStill',
};
const NUMERIC_KEYS = new Set(['ambient', 'sun', 'sunAz', 'sceneTransition', 'scenePause', 'customW', 'customH', 'focal']);

async function loadSettings() {
  try { Object.assign(settings, JSON.parse(localStorage.getItem('sc-settings') || '{}')); } catch (e) { console.warn(e); }
  // Always boot into live shaded — Canny is an explicit freeze action, not a restore state
  settings.displayMode = 'shaded';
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
  syncFocalUI();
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

  // Near clip: a logarithmic slider plus a typed mm box — same setting, live while dragging/typing
  const nearSlider = $('nearClip');
  if (nearSlider) {
    const commit = () => {
      settings.nearClip = nearSliderToMm(nearSlider.value);
      saveSettings();
      applySettings();
    };
    on(nearSlider, 'input', commit);
    on(nearSlider, 'change', commit);
  }
  const nearNum = $('nearClipNum');
  if (nearNum) {
    const commit = (normalise) => {
      const v = parseFloat(String(nearNum.value).replace(',', '.'));
      settings.nearClip = Number.isFinite(v) && v > 0 ? v : DEFAULTS.nearClip;
      saveSettings();
      applySettings();
      if (normalise) nearNum.value = String(Math.round(settings.nearClip)); // clamped / empty -> show the real value
    };
    on(nearNum, 'input', () => commit(false));
    on(nearNum, 'change', () => commit(true));
    on(nearNum, 'keydown', (e) => { if (e.key === 'Enter') { commit(true); nearNum.blur(); } });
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

// Lens model: camera.fov is the VERTICAL field of view, and focal lengths are
// quoted for a 35 mm full-frame sensor (24 mm high) -> f = 12 / tan(vfov / 2).
const SENSOR_H_MM = 24;
const FOCAL_MIN = 8, FOCAL_MAX = 200;
const clampFocal = (mm) => Math.round(THREE.MathUtils.clamp(+mm || DEFAULTS.focal, FOCAL_MIN, FOCAL_MAX));
const focalToFov = (mm) => THREE.MathUtils.radToDeg(2 * Math.atan(SENSOR_H_MM / 2 / clampFocal(mm)));
const fovToFocal = (fov) => SENSOR_H_MM / 2 / Math.tan(THREE.MathUtils.degToRad(THREE.MathUtils.clamp(+fov || 45, 1, 179)) / 2);

const DEFAULT_FOV = focalToFov(DEFAULTS.focal); // 30 mm ≈ 43.6° vertical
const camera = new THREE.PerspectiveCamera(DEFAULT_FOV, 1, 0.01, 2000);
camera.position.set(4, 3, 5);

const orbit = new OrbitControls(camera, renderer.domElement);
// Blender-style navigation: no damping / inertia. The view stops the instant the
// mouse button is released instead of gliding on for another half second.
orbit.enableDamping = false;
orbit.target.set(0, 0.5, 0);
// The render loop is on-demand, so every orbit change (drag, wheel, pinch) has to
// wake it — with damping off there is no easing tail to keep it alive.
orbit.addEventListener('change', () => wake(200));

/* ------------------------------------------------------------------ */
/* Navigation: Alt + middle mouse = orbit (Blender-style)               */
/* ------------------------------------------------------------------ */
// Left-drag no longer orbits (it is reserved for selection / the gizmo), so the
// camera is driven by Alt + middle-drag, middle-drag (zoom) and right-drag (pan).
const NAV_DEFAULT = { LEFT: null, MIDDLE: THREE.MOUSE.DOLLY, RIGHT: THREE.MOUSE.PAN };
const NAV_ALT = { LEFT: null, MIDDLE: THREE.MOUSE.ROTATE, RIGHT: THREE.MOUSE.PAN };
// Apply the default map now — OrbitControls ships with LEFT: ROTATE.
orbit.mouseButtons = NAV_DEFAULT;
let altOrbit = false;
function setAltOrbit(next) {
  if (next === altOrbit) return;
  altOrbit = next;
  orbit.mouseButtons = next ? NAV_ALT : NAV_DEFAULT;
}
// Read the modifier at press time. This is a window CAPTURE listener, so it runs
// before OrbitControls' own pointerdown handler on the canvas and the remap is
// already in place for this press.
on(window, 'pointerdown', (e) => setAltOrbit(!!e.altKey), true);
on(window, 'keydown', (e) => { if (e.key === 'Alt') setAltOrbit(true); });
on(window, 'keyup', (e) => { if (e.key === 'Alt') setAltOrbit(false); });
on(window, 'blur', () => setAltOrbit(false));
// A middle-button drag must not start Chrome's autoscroll puck.
on(renderer.domElement, 'pointerdown', (e) => { if (e.button === 1) e.preventDefault(); });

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

// Selection highlights (one orange box per selected object)
const selectionHelpers = new Map(); // obj -> BoxHelper
function ensureHelper(obj) {
  let h = selectionHelpers.get(obj);
  if (!h) {
    h = new THREE.BoxHelper(obj, 0xff7a45);
    h.visible = false;
    scene.add(h);
    selectionHelpers.set(obj, h);
  }
  return h;
}
function disposeHelper(obj) {
  const h = selectionHelpers.get(obj);
  if (!h) return;
  scene.remove(h);
  h.geometry?.dispose?.();
  h.material?.dispose?.();
  selectionHelpers.delete(obj);
}
function updateSelectionHelpers() {
  const keep = new Set(selection);
  for (const [obj, h] of [...selectionHelpers]) {
    if (!keep.has(obj) || !obj.parent) {
      disposeHelper(obj);
      continue;
    }
    const show = isVisibleInScene(obj);
    h.visible = show;
    if (show) {
      h.setFromObject(obj);
      h.update();
    }
  }
  for (const obj of selection) {
    if (isVisibleInScene(obj)) {
      const h = ensureHelper(obj);
      h.visible = true;
      h.setFromObject(obj);
      h.update();
    }
  }
}

// Multi-select gizmo pivot (used when 2+ objects are selected)
const selectionPivot = new THREE.Object3D();
selectionPivot.name = '__selectionPivot';
selectionPivot.visible = false;
scene.add(selectionPivot);

const tc = new TransformControls(camera, renderer.domElement);
const tcHelper = typeof tc.getHelper === 'function' ? tc.getHelper() : tc; // r169+ vs older
tc.setSize(0.9);
scene.add(tcHelper);
tcHelper.visible = false; // gizmo only appears when something is selected

/** Objects the gizmo may act on: visible, still in the scene, and not locked. */
function transformTargets() {
  return selection.filter((o) => o && o.parent && isVisibleInScene(o) && !isLocked(o));
}

/** What the gizmo is currently driving (single object, or every target of a multi-select). */
let gizmoTargets = [];

let dragStart = null;
tc.addEventListener('dragging-changed', (e) => {
  orbit.enabled = !e.value;
  if (e.value) {
    const targets = transformTargets();
    if (targets.length > 1) {
      selectionPivot.updateMatrixWorld(true);
      dragStart = {
        mode: 'multi',
        pivotMatrix: selectionPivot.matrixWorld.clone(),
        items: targets.map((obj) => ({
          obj,
          pos: obj.position.clone(),
          rot: obj.rotation.clone(),
          scale: obj.scale.clone(),
          matrix: obj.matrixWorld.clone(),
        })),
      };
    } else if (targets.length === 1) {
      const obj = targets[0];
      dragStart = {
        mode: 'single',
        obj,
        pos: obj.position.clone(),
        rot: obj.rotation.clone(),
        scale: obj.scale.clone(),
      };
    } else {
      dragStart = null;
    }
  } else if (dragStart) {
    const ds = dragStart;
    dragStart = null;
    if (ds.mode === 'single') {
      const { obj, pos, rot, scale } = ds;
      const posAfter = obj.position.clone(), rotAfter = obj.rotation.clone(), scaleAfter = obj.scale.clone();
      if (!pos.equals(posAfter) || !rot.equals(rotAfter) || !scale.equals(scaleAfter)) {
        pushHistory({
          label: `transform ${obj.name}`,
          undo: () => { obj.position.copy(pos); obj.rotation.copy(rot); obj.scale.copy(scale); refreshAfter(obj); },
          redo: () => { obj.position.copy(posAfter); obj.rotation.copy(rotAfter); obj.scale.copy(scaleAfter); refreshAfter(obj); },
        });
      }
    } else if (ds.mode === 'multi') {
      const before = ds.items.map((it) => ({
        obj: it.obj,
        pos: it.pos.clone(),
        rot: it.rot.clone(),
        scale: it.scale.clone(),
      }));
      const after = ds.items.map((it) => ({
        obj: it.obj,
        pos: it.obj.position.clone(),
        rot: it.obj.rotation.clone(),
        scale: it.obj.scale.clone(),
      }));
      const changed = before.some((b, i) =>
        !b.pos.equals(after[i].pos) || !b.rot.equals(after[i].rot) || !b.scale.equals(after[i].scale)
      );
      if (changed) {
        const apply = (list) => {
          for (const it of list) {
            it.obj.position.copy(it.pos);
            it.obj.rotation.copy(it.rot);
            it.obj.scale.copy(it.scale);
            it.obj.updateMatrixWorld(true);
          }
          syncSelectionGizmo();
          updateSelectionHelpers();
          updateDimsFields();
          refreshOutliner();
        };
        pushHistory({
          label: `transform ${before.length} objects`,
          undo: () => apply(before),
          redo: () => apply(after),
        });
      }
      // Re-center pivot after multi transform so next drag is clean
      syncSelectionGizmo();
    }
  }
});
tc.addEventListener('objectChange', () => {
  if (dragStart?.mode === 'multi') {
    // Apply pivot delta (from drag start) to every selected object
    selectionPivot.updateMatrixWorld(true);
    const inv0 = dragStart.pivotMatrix.clone().invert();
    const delta = new THREE.Matrix4().multiplyMatrices(selectionPivot.matrixWorld, inv0);
    const _q = new THREE.Quaternion();
    const _p = new THREE.Vector3();
    const _s = new THREE.Vector3();
    const _m = new THREE.Matrix4();
    for (const it of dragStart.items) {
      _m.copy(it.matrix).premultiply(delta);
      _m.decompose(_p, _q, _s);
      it.obj.position.copy(_p);
      it.obj.quaternion.copy(_q);
      it.obj.scale.copy(_s);
      it.obj.updateMatrixWorld(true);
    }
  }
  updateSelectionHelpers();
  updateDimsFields();
});

const loader = new GLTFLoader();
loader.setMeshoptDecoder(MeshoptDecoder);

/* ------------------------------------------------------------------ */
/* GAUSSIAN SPLATS  (.ply 3DGS / compressed .ply / .splat)             */
/* Self-contained renderer: no extra npm packages, works with r167.    */
/* ------------------------------------------------------------------ */
const SPLAT_TEX_W = 2048;
const SH_C0 = 0.28209479177387814;
/** obj (wrapper group) -> { data } ; kept out of userData so clone()/JSON never copy big arrays */
const splatStore = new WeakMap();
const splatMeshes = new Set(); // live splat meshes (sorted every frame they are visible)
const splatTextures = new Set();
const SPLAT_UP_ROT = { ydown: [Math.PI, 0, 0], yup: [0, 0, 0], zup: [-Math.PI / 2, 0, 0] };
/** Near clipping plane (metres) shared by every splat material — see applyNearClip(). */
const SPLAT_NEAR = { value: 0.01 };

/* LOD: while the view is moving, draw a small evenly-strided subset as flat
   discs (cheap depth sort + cheap fragment). ~150 ms after the last movement
   the same strided list is drawn at full gaussian quality, capped by a budget
   that adapts to what this GPU can actually draw. */
const SPLAT_PREVIEW_MAX = 400000; // splats drawn while moving (auto-tuned down if slow)
const SPLAT_PREVIEW_MIN = 60000;
const SPLAT_STILL_MAX = 4000000; // hard cap for the idle / full-quality draw
const SPLAT_STILL_MIN = 300000;
const SPLAT_IDLE_MS = 150; // still for this long -> full quality
let splatRenderMode = 'full'; // 'preview' | 'full' — chosen per render pass
let splatMoving = false; // camera / drag / playback in progress
let splatBudget = SPLAT_PREVIEW_MAX; // preview instance budget (auto-tuned)
let splatStillBudget = 600000; // idle instance budget (auto-tuned, capped)
/** Highest idle budget this GPU has kept up with — restore it instantly after a drag. */
let splatStillMax = SPLAT_STILL_MAX;
/** Instance budget used while an object is dragged (0 = same as still = full quality). */
let splatDragBudget = 0;
let splatGrowLeft = 4; // fast quality increases at session start
const SPLAT_REGROW_MS = 1200; // after that, quality may still climb one step per this
let splatLastGrow = 0; // last time the idle budget grew
let splatFrameMs = 16.7; // smoothed frame time while moving
let splatLastMotion = -1e9;
let splatLastTune = 0;

const sigmoid = (x) => 1 / (1 + Math.exp(-x));
const clamp01 = (v) => (v < 0 ? 0 : v > 1 ? 1 : v);

/** Parses the PLY header -> { format, headerLen, elements:[{name,count,props:[{name,type}]}] } */
function parsePlyHeader(u8) {
  const maxScan = Math.min(u8.length, 1 << 20);
  const dec = new TextDecoder();
  const head = dec.decode(u8.subarray(0, maxScan));
  const endIdx = head.indexOf('end_header');
  if (!head.startsWith('ply') || endIdx < 0) throw new Error('Not a PLY file');
  let headerLen = endIdx + 'end_header'.length;
  // header ends after the newline that follows end_header
  while (headerLen < u8.length && u8[headerLen] !== 10) headerLen++;
  headerLen++;
  const lines = head.slice(0, endIdx).split(/\r?\n/);
  let format = '';
  const elements = [];
  for (const raw of lines) {
    const p = raw.trim().split(/\s+/);
    if (p[0] === 'format') format = p[1];
    else if (p[0] === 'element') elements.push({ name: p[1], count: parseInt(p[2], 10), props: [] });
    else if (p[0] === 'property' && elements.length) {
      if (p[1] === 'list') elements[elements.length - 1].props.push({ name: p[4], type: 'list', countType: p[2], itemType: p[3] });
      else elements[elements.length - 1].props.push({ name: p[2], type: p[1] });
    }
  }
  return { format, headerLen, elements };
}
const PLY_TYPES = {
  char: [1, 'getInt8'], int8: [1, 'getInt8'], uchar: [1, 'getUint8'], uint8: [1, 'getUint8'],
  short: [2, 'getInt16'], int16: [2, 'getInt16'], ushort: [2, 'getUint16'], uint16: [2, 'getUint16'],
  int: [4, 'getInt32'], int32: [4, 'getInt32'], uint: [4, 'getUint32'], uint32: [4, 'getUint32'],
  float: [4, 'getFloat32'], float32: [4, 'getFloat32'], double: [8, 'getFloat64'], float64: [8, 'getFloat64'],
};
function elementLayout(el) {
  let stride = 0;
  const offs = {};
  for (const p of el.props) {
    if (p.type === 'list') throw new Error(`PLY list property "${p.name}" in ${el.name} is not supported for splats`);
    const t = PLY_TYPES[p.type];
    if (!t) throw new Error(`Unsupported PLY type ${p.type}`);
    offs[p.name] = { off: stride, fn: t[1], size: t[0] };
    stride += t[0];
  }
  return { stride, offs };
}

/** Allocates the common splat arrays. rot = quaternion (x,y,z,w). */
function allocSplats(n) {
  return {
    n,
    pos: new Float32Array(n * 3),
    scale: new Float32Array(n * 3), // linear (not log)
    rot: new Float32Array(n * 4),
    rgba: new Uint8Array(n * 4),
  };
}

function parseStandardPly(u8, hdr) {
  const vtx = hdr.elements.find((e) => e.name === 'vertex');
  if (!vtx) throw new Error('PLY has no vertex element');
  let start = hdr.headerLen;
  for (const e of hdr.elements) {
    if (e === vtx) break;
    start += elementLayout(e).stride * e.count; // skip earlier elements (rare)
  }
  const { stride, offs } = elementLayout(vtx);
  if (!offs.x || !offs.y || !offs.z) throw new Error('PLY vertices have no x / y / z');
  const n = vtx.count;
  const dv = new DataView(u8.buffer, u8.byteOffset + start, Math.min(stride * n, u8.byteLength - start));
  if (dv.byteLength < stride * n) throw new Error('PLY file is truncated');
  const S = allocSplats(n);
  const rd = (o, base) => dv[o.fn](base + o.off, true);
  const hasDC = offs.f_dc_0 && offs.f_dc_1 && offs.f_dc_2;
  const rgbKeys = ['red', 'green', 'blue'].map((k) => offs[k] || offs['diffuse_' + k]);
  const hasRGB = rgbKeys.every(Boolean);
  const hasScale = offs.scale_0 && offs.scale_1 && offs.scale_2;
  const hasRot = offs.rot_0 && offs.rot_1 && offs.rot_2 && offs.rot_3;
  const hasOpacity = !!offs.opacity;
  for (let i = 0; i < n; i++) {
    const b = i * stride;
    S.pos[i * 3] = rd(offs.x, b);
    S.pos[i * 3 + 1] = rd(offs.y, b);
    S.pos[i * 3 + 2] = rd(offs.z, b);
    let r = 0.8, g = 0.8, bl = 0.8;
    if (hasDC) {
      r = 0.5 + SH_C0 * rd(offs.f_dc_0, b);
      g = 0.5 + SH_C0 * rd(offs.f_dc_1, b);
      bl = 0.5 + SH_C0 * rd(offs.f_dc_2, b);
    } else if (hasRGB) {
      const k = rgbKeys[0].size === 1 ? 1 / 255 : 1;
      r = rd(rgbKeys[0], b) * k; g = rd(rgbKeys[1], b) * k; bl = rd(rgbKeys[2], b) * k;
    }
    S.rgba[i * 4] = clamp01(r) * 255;
    S.rgba[i * 4 + 1] = clamp01(g) * 255;
    S.rgba[i * 4 + 2] = clamp01(bl) * 255;
    S.rgba[i * 4 + 3] = (hasOpacity ? sigmoid(rd(offs.opacity, b)) : 1) * 255;
    if (hasScale) {
      S.scale[i * 3] = Math.exp(rd(offs.scale_0, b));
      S.scale[i * 3 + 1] = Math.exp(rd(offs.scale_1, b));
      S.scale[i * 3 + 2] = Math.exp(rd(offs.scale_2, b));
    }
    if (hasRot) {
      // 3DGS PLY stores rot_0 = w, rot_1..3 = x,y,z
      S.rot[i * 4 + 3] = rd(offs.rot_0, b);
      S.rot[i * 4] = rd(offs.rot_1, b);
      S.rot[i * 4 + 1] = rd(offs.rot_2, b);
      S.rot[i * 4 + 2] = rd(offs.rot_3, b);
    } else {
      S.rot[i * 4 + 3] = 1;
    }
  }
  if (!hasScale) fillPointCloudScale(S);
  S.kind = hasScale && hasRot ? '3DGS PLY' : 'point-cloud PLY';
  return S;
}

/** Point clouds (no scale_*): estimate a splat radius from point density. */
function fillPointCloudScale(S) {
  const b = new THREE.Box3();
  const v = new THREE.Vector3();
  const step = Math.max(1, Math.floor(S.n / 50000));
  for (let i = 0; i < S.n; i += step) b.expandByPoint(v.fromArray(S.pos, i * 3));
  const size = b.getSize(new THREE.Vector3());
  const area = Math.max(1e-6, size.x * size.y + size.y * size.z + size.x * size.z);
  const r = Math.max(1e-4, Math.sqrt(area / Math.max(1, S.n)) * 0.7);
  S.scale.fill(r);
}

/** SuperSplat / PlayCanvas "compressed.ply" (chunk + packed vertex elements). */
function parseCompressedPly(u8, hdr) {
  const chunkEl = hdr.elements.find((e) => e.name === 'chunk');
  const vtxEl = hdr.elements.find((e) => e.name === 'vertex');
  if (!chunkEl || !vtxEl) throw new Error('Compressed PLY missing chunk / vertex data');
  const chunkL = elementLayout(chunkEl);
  const vtxL = elementLayout(vtxEl);
  let off = hdr.headerLen;
  const starts = {};
  for (const e of hdr.elements) { starts[e.name] = off; off += elementLayout(e).stride * e.count; }
  const cdv = new DataView(u8.buffer, u8.byteOffset + starts.chunk, chunkL.stride * chunkEl.count);
  const vdv = new DataView(u8.buffer, u8.byteOffset + starts.vertex, vtxL.stride * vtxEl.count);
  const cf = (ci, name) => (chunkL.offs[name] ? cdv.getFloat32(ci * chunkL.stride + chunkL.offs[name].off, true) : null);
  const vu = (i, name) => vdv.getUint32(i * vtxL.stride + vtxL.offs[name].off, true);
  const un = (v, bits) => (v & ((1 << bits) - 1)) / ((1 << bits) - 1);
  const lerp = (a, b, t) => a + (b - a) * t;
  const n = vtxEl.count;
  const S = allocSplats(n);
  const norm = 1 / (Math.sqrt(2) * 0.5);
  const hasColorRange = !!chunkL.offs.min_r;
  for (let i = 0; i < n; i++) {
    const ci = (i / 256) | 0;
    const p = vu(i, 'packed_position');
    S.pos[i * 3] = lerp(cf(ci, 'min_x'), cf(ci, 'max_x'), un(p >>> 21, 11));
    S.pos[i * 3 + 1] = lerp(cf(ci, 'min_y'), cf(ci, 'max_y'), un(p >>> 11, 10));
    S.pos[i * 3 + 2] = lerp(cf(ci, 'min_z'), cf(ci, 'max_z'), un(p, 11));
    const s = vu(i, 'packed_scale');
    S.scale[i * 3] = Math.exp(lerp(cf(ci, 'min_scale_x'), cf(ci, 'max_scale_x'), un(s >>> 21, 11)));
    S.scale[i * 3 + 1] = Math.exp(lerp(cf(ci, 'min_scale_y'), cf(ci, 'max_scale_y'), un(s >>> 11, 10)));
    S.scale[i * 3 + 2] = Math.exp(lerp(cf(ci, 'min_scale_z'), cf(ci, 'max_scale_z'), un(s, 11)));
    const r = vu(i, 'packed_rotation');
    const a = (un(r >>> 20, 10) - 0.5) * norm;
    const bq = (un(r >>> 10, 10) - 0.5) * norm;
    const c = (un(r, 10) - 0.5) * norm;
    const m = Math.sqrt(Math.max(0, 1 - (a * a + bq * bq + c * c)));
    const q = [[m, a, bq, c], [a, m, bq, c], [a, bq, m, c], [a, bq, c, m]][r >>> 30]; // x,y,z,w
    S.rot.set(q, i * 4);
    const col = vu(i, 'packed_color');
    let cr = un(col >>> 24, 8), cg = un(col >>> 16, 8), cb = un(col >>> 8, 8);
    if (hasColorRange) {
      cr = lerp(cf(ci, 'min_r'), cf(ci, 'max_r'), cr);
      cg = lerp(cf(ci, 'min_g'), cf(ci, 'max_g'), cg);
      cb = lerp(cf(ci, 'min_b'), cf(ci, 'max_b'), cb);
    }
    S.rgba[i * 4] = clamp01(cr) * 255;
    S.rgba[i * 4 + 1] = clamp01(cg) * 255;
    S.rgba[i * 4 + 2] = clamp01(cb) * 255;
    S.rgba[i * 4 + 3] = un(col, 8) * 255;
  }
  S.kind = 'compressed PLY';
  return S;
}

/** antimatter15 .splat: 32 bytes = pos f32x3, scale f32x3, rgba u8x4, rot u8x4 (w,x,y,z) */
function parseDotSplat(u8) {
  const n = Math.floor(u8.byteLength / 32);
  if (!n) throw new Error('Empty .splat file');
  const f = new Float32Array(u8.buffer.slice(u8.byteOffset, u8.byteOffset + n * 32));
  const S = allocSplats(n);
  for (let i = 0; i < n; i++) {
    const fb = i * 8, bb = i * 32;
    S.pos[i * 3] = f[fb]; S.pos[i * 3 + 1] = f[fb + 1]; S.pos[i * 3 + 2] = f[fb + 2];
    S.scale[i * 3] = f[fb + 3]; S.scale[i * 3 + 1] = f[fb + 4]; S.scale[i * 3 + 2] = f[fb + 5];
    S.rgba[i * 4] = u8[bb + 24]; S.rgba[i * 4 + 1] = u8[bb + 25]; S.rgba[i * 4 + 2] = u8[bb + 26]; S.rgba[i * 4 + 3] = u8[bb + 27];
    const qw = (u8[bb + 28] - 128) / 128, qx = (u8[bb + 29] - 128) / 128, qy = (u8[bb + 30] - 128) / 128, qz = (u8[bb + 31] - 128) / 128;
    S.rot[i * 4] = qx; S.rot[i * 4 + 1] = qy; S.rot[i * 4 + 2] = qz; S.rot[i * 4 + 3] = qw;
  }
  S.kind = '.splat';
  return S;
}

function parseSplatFile(bytes, ext) {
  if (ext === 'splat') return parseDotSplat(bytes);
  const hdr = parsePlyHeader(bytes);
  if (hdr.format !== 'binary_little_endian') throw new Error(`PLY format "${hdr.format}" not supported (use binary_little_endian)`);
  if (hdr.elements.some((e) => e.name === 'chunk')) return parseCompressedPly(bytes, hdr);
  return parseStandardPly(bytes, hdr);
}

/** Builds GPU textures (centre, covariance, colour) + robust bounds + pick samples. Shared by duplicates. */
function buildSplatData(S, meta) {
  const n = S.n;
  const rows = Math.max(1, Math.ceil(n / SPLAT_TEX_W));
  if (rows > (renderer.capabilities.maxTextureSize || 8192)) throw new Error(`Too many splats (${n.toLocaleString()}) for this GPU`);
  const centre = new Float32Array(SPLAT_TEX_W * rows * 4);
  const covA = new Float32Array(SPLAT_TEX_W * rows * 4);
  const covB = new Float32Array(SPLAT_TEX_W * rows * 4);
  const colour = new Uint8Array(SPLAT_TEX_W * rows * 4);
  for (let i = 0; i < n; i++) {
    const x = S.pos[i * 3], y = S.pos[i * 3 + 1], z = S.pos[i * 3 + 2];
    centre[i * 4] = x; centre[i * 4 + 1] = y; centre[i * 4 + 2] = z; centre[i * 4 + 3] = 1;
    let qx = S.rot[i * 4], qy = S.rot[i * 4 + 1], qz = S.rot[i * 4 + 2], qw = S.rot[i * 4 + 3];
    const ql = Math.hypot(qx, qy, qz, qw) || 1;
    qx /= ql; qy /= ql; qz /= ql; qw /= ql;
    const sx = S.scale[i * 3], sy = S.scale[i * 3 + 1], sz = S.scale[i * 3 + 2];
    // R (row-major)
    const r00 = 1 - 2 * (qy * qy + qz * qz), r01 = 2 * (qx * qy - qw * qz), r02 = 2 * (qx * qz + qw * qy);
    const r10 = 2 * (qx * qy + qw * qz), r11 = 1 - 2 * (qx * qx + qz * qz), r12 = 2 * (qy * qz - qw * qx);
    const r20 = 2 * (qx * qz - qw * qy), r21 = 2 * (qy * qz + qw * qx), r22 = 1 - 2 * (qx * qx + qy * qy);
    // M = R * S ; Sigma = M M^T
    const m00 = r00 * sx, m01 = r01 * sy, m02 = r02 * sz;
    const m10 = r10 * sx, m11 = r11 * sy, m12 = r12 * sz;
    const m20 = r20 * sx, m21 = r21 * sy, m22 = r22 * sz;
    covA[i * 4] = m00 * m00 + m01 * m01 + m02 * m02;
    covA[i * 4 + 1] = m00 * m10 + m01 * m11 + m02 * m12;
    covA[i * 4 + 2] = m00 * m20 + m01 * m21 + m02 * m22;
    covA[i * 4 + 3] = m10 * m10 + m11 * m11 + m12 * m12;
    covB[i * 4] = m10 * m20 + m11 * m21 + m12 * m22;
    covB[i * 4 + 1] = m20 * m20 + m21 * m21 + m22 * m22;
    colour[i * 4] = S.rgba[i * 4]; colour[i * 4 + 1] = S.rgba[i * 4 + 1];
    colour[i * 4 + 2] = S.rgba[i * 4 + 2]; colour[i * 4 + 3] = S.rgba[i * 4 + 3];
  }
  const mk = (arr, type) => {
    const t = new THREE.DataTexture(arr, SPLAT_TEX_W, rows, THREE.RGBAFormat, type);
    t.minFilter = t.magFilter = THREE.NearestFilter;
    t.generateMipmaps = false;
    t.needsUpdate = true;
    splatTextures.add(t);
    return t;
  };
  // Robust bounds (ignore far floaters) from a sample of visible splats
  const step = Math.max(1, Math.floor(n / 120000));
  const xs = [], ys = [], zs = [];
  for (let i = 0; i < n; i += step) {
    if (S.rgba[i * 4 + 3] < 25) continue;
    xs.push(S.pos[i * 3]); ys.push(S.pos[i * 3 + 1]); zs.push(S.pos[i * 3 + 2]);
  }
  if (!xs.length) for (let i = 0; i < n; i += step) { xs.push(S.pos[i * 3]); ys.push(S.pos[i * 3 + 1]); zs.push(S.pos[i * 3 + 2]); }
  const pct = (arr, p) => { const s = Float32Array.from(arr).sort(); return s[Math.min(s.length - 1, Math.max(0, Math.floor(s.length * p)))]; };
  const box = new THREE.Box3(
    new THREE.Vector3(pct(xs, 0.01), pct(ys, 0.01), pct(zs, 0.01)),
    new THREE.Vector3(pct(xs, 0.99), pct(ys, 0.99), pct(zs, 0.99))
  );
  // Pick samples (opaque splats only) for click-selection
  const pickStep = Math.max(1, Math.floor(n / 60000));
  const pick = [];
  for (let i = 0; i < n; i += pickStep) if (S.rgba[i * 4 + 3] > 80) pick.push(S.pos[i * 3], S.pos[i * 3 + 1], S.pos[i * 3 + 2]);
  return {
    id: newId(),
    n,
    pos: S.pos,
    texCentre: mk(centre, THREE.FloatType),
    texCovA: mk(covA, THREE.FloatType),
    texCovB: mk(covB, THREE.FloatType),
    texColour: mk(colour, THREE.UnsignedByteType),
    box,
    pick: new Float32Array(pick),
    kind: S.kind,
    ...meta, // bytes, ext, fileName
  };
}

const SPLAT_VS = /* glsl */ `
precision highp float; precision highp int; precision highp sampler2D;
uniform mat4 modelViewMatrix; uniform mat4 projectionMatrix;
uniform sampler2D uCentre; uniform sampler2D uCovA; uniform sampler2D uCovB; uniform sampler2D uColour;
uniform vec2 uViewport; uniform vec2 uFocal; uniform float uScale; uniform float uOpacity;
uniform float uLod; uniform float uPreviewPx;
uniform float uNearClip; // metres — splats nearer than this are cut away (near clipping plane)
in vec3 position; in float splatIndex;
out vec4 vColour; out vec2 vUv;
void main() {
  int idx = int(splatIndex + 0.5);
  int tw = textureSize(uCentre, 0).x;
  ivec2 tc = ivec2(idx % tw, idx / tw);
  vec3 c = texelFetch(uCentre, tc, 0).xyz;
  vec4 cam = modelViewMatrix * vec4(c, 1.0);
  vec4 clip = projectionMatrix * cam;
  float depth = -cam.z;
  float lim = 1.2 * clip.w;
  if (depth < uNearClip || clip.x < -lim || clip.x > lim || clip.y < -lim || clip.y > lim) { gl_Position = vec4(0.0, 0.0, 2.0, 1.0); return; }
  // Soften the cut so a splat does not pop as its centre crosses the plane
  float fade = smoothstep(uNearClip, uNearClip + max(uNearClip * 0.05, 1e-4), depth);
  vec4 col = texelFetch(uColour, tc, 0);
  vColour = vec4(col.rgb, col.a * uOpacity * fade);
  vec2 ndc = clip.xy / clip.w;
  if (uLod > 0.5) {
    // Preview: constant-size disc, no covariance / Jacobian work at all
    vec2 offPx = position.xy * (uPreviewPx * uScale);
    gl_Position = vec4((ndc + offPx * 2.0 / uViewport) * clip.w, clip.z, clip.w);
    vUv = position.xy;
    return;
  }
  vec4 a = texelFetch(uCovA, tc, 0);
  vec4 b = texelFetch(uCovB, tc, 0);
  mat3 Vrk = mat3(a.x, a.y, a.z, a.y, a.w, b.x, a.z, b.x, b.y) * (uScale * uScale);
  float iz = 1.0 / -cam.z;
  // columns = rows of the projection Jacobian (pixels per view-space unit)
  mat3 Jt = mat3(uFocal.x * iz, 0.0, uFocal.x * cam.x * iz * iz,
                 0.0, uFocal.y * iz, uFocal.y * cam.y * iz * iz,
                 0.0, 0.0, 0.0);
  mat3 T = transpose(mat3(modelViewMatrix)) * Jt;
  mat3 cov = transpose(T) * Vrk * T;
  float c00 = cov[0][0] + 0.3, c11 = cov[1][1] + 0.3, c01 = cov[0][1];
  float mid = 0.5 * (c00 + c11);
  float rad = length(vec2(0.5 * (c00 - c11), c01));
  float l1 = mid + rad, l2 = max(mid - rad, 0.1);
  vec2 dir = abs(c01) < 1e-8 ? (c00 >= c11 ? vec2(1.0, 0.0) : vec2(0.0, 1.0)) : normalize(vec2(c01, l1 - c00));
  vec2 major = min(3.0 * sqrt(l1), 2048.0) * dir;
  vec2 minor = min(3.0 * sqrt(l2), 2048.0) * vec2(dir.y, -dir.x);
  vec2 offPx = position.x * major + position.y * minor;
  gl_Position = vec4((ndc + offPx * 2.0 / uViewport) * clip.w, clip.z, clip.w);
  vUv = position.xy * 3.0;
}`;
const SPLAT_FS = /* glsl */ `
precision highp float;
uniform float uLod;
in vec4 vColour; in vec2 vUv;
out vec4 fragColour;
void main() {
  float d = dot(vUv, vUv);
  float alpha;
  if (uLod > 0.5) {
    // Preview: flat disc, no exp() per fragment
    if (d > 1.0) discard;
    alpha = min(0.99, vColour.a * (1.0 - 0.5 * d));
  } else {
    if (d > 9.0) discard;
    alpha = min(0.99, vColour.a * exp(-0.5 * d));
  }
  if (alpha < 1.0 / 255.0) discard;
  fragColour = vec4(vColour.rgb * alpha, alpha);
}`;

const _splatSize = new THREE.Vector2();
const _mv = new THREE.Matrix4();
const _inv = new THREE.Matrix4();
const _ray = new THREE.Ray();
const _pt = new THREE.Vector3();

function createSplatMesh(data) {
  // LOD index list: evenly strided so any budget below the full count still
  // covers the whole scene. Capped at SPLAT_STILL_MAX, which is also the size
  // of the instance buffer, the depth-sort scratch arrays and the draw calls.
  const liteStride = Math.max(1, Math.ceil(data.n / SPLAT_STILL_MAX));
  const liteN = Math.ceil(data.n / liteStride);
  const lite = new Int32Array(liteN);
  const order = new Float32Array(liteN);
  for (let i = 0, j = 0; j < liteN; i += liteStride, j++) { lite[j] = i; order[j] = i; }

  const geo = new THREE.InstancedBufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  geo.setIndex([0, 1, 2, 0, 2, 3]);
  const idxAttr = new THREE.InstancedBufferAttribute(order, 1);
  idxAttr.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('splatIndex', idxAttr);
  geo.instanceCount = liteN;
  geo.boundingBox = data.box.clone();
  geo.boundingSphere = data.box.getBoundingSphere(new THREE.Sphere());
  const mat = new THREE.RawShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: SPLAT_VS,
    fragmentShader: SPLAT_FS,
    uniforms: {
      uCentre: { value: data.texCentre }, uCovA: { value: data.texCovA }, uCovB: { value: data.texCovB }, uColour: { value: data.texColour },
      uViewport: { value: new THREE.Vector2(1, 1) }, uFocal: { value: new THREE.Vector2(1, 1) },
      uScale: { value: 1 }, uOpacity: { value: 1 },
      uLod: { value: 0 }, uPreviewPx: { value: 1.9 },
      uNearClip: SPLAT_NEAR,
    },
    transparent: true,
    depthTest: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
  });
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'GaussianSplat';
  mesh.frustumCulled = false;
  mesh.castShadow = false;
  mesh.receiveShadow = false;
  mesh.renderOrder = 10;
  mesh.userData.isSplat = true;
  mesh.__splat = {
    data, lite, liteN,
    keys: new Float32Array(liteN), buckets: new Uint32Array(liteN), counts: new Uint32Array(65536),
    liteStep: 1, lastKey: '', lastMode: -1, lastCount: -1, holdTick: 0,
  };
  // Viewport + focal in pixels (works for live view AND cropped/hi-res screenshots)
  mesh.onBeforeRender = (r, _s, cam) => {
    const rt = r.getRenderTarget();
    if (rt) _splatSize.set(rt.width, rt.height); else r.getDrawingBufferSize(_splatSize);
    const u = mat.uniforms;
    u.uViewport.value.copy(_splatSize);
    u.uFocal.value.set(cam.projectionMatrix.elements[0] * _splatSize.x * 0.5, cam.projectionMatrix.elements[5] * _splatSize.y * 0.5);
    mat.uniformsNeedUpdate = true;
  };
  // Click-picking against sampled splat centres (not the quad geometry)
  mesh.raycast = (raycaster, intersects) => {
    if (!data.pick.length) return;
    _inv.copy(mesh.matrixWorld).invert();
    _ray.copy(raycaster.ray).applyMatrix4(_inv);
    const o = _ray.origin, d = _ray.direction.normalize();
    const big = data.box.getSize(_pt).length();
    if (!_ray.intersectsBox(data.box.clone().expandByScalar(big * 0.02))) return;
    const P = data.pick;
    let bestT = Infinity;
    for (let i = 0; i < P.length; i += 3) {
      const px = P[i] - o.x, py = P[i + 1] - o.y, pz = P[i + 2] - o.z;
      const t = px * d.x + py * d.y + pz * d.z;
      if (t <= 0 || t >= bestT) continue;
      const d2 = px * px + py * py + pz * pz - t * t;
      const thr = t * 0.012 + big * 0.002;
      if (d2 < thr * thr) bestT = t;
    }
    if (bestT === Infinity) return;
    const local = _ray.at(bestT, new THREE.Vector3());
    const world = local.applyMatrix4(mesh.matrixWorld);
    intersects.push({ distance: raycaster.ray.origin.distanceTo(world), point: world, object: mesh });
  };
  splatMeshes.add(mesh);
  return mesh;
}

/** Back-to-front counting sort over the strided LOD list, only when this
 *  splat's view matrix changed. preview = flat discs + small budget; otherwise
 *  full gaussian quality + the adaptive still budget. Both stay O(count), so a
 *  multi-million splat file never blocks for seconds.
 *  `hold` = the user is dragging the object itself (camera still): keep the last
 *  order instead of re-sorting every frame — 'exact' for a translation, where the
 *  depth order is provably unchanged, 'throttle' for rotate / scale. */
function sortSplatMesh(mesh, cam, preview, hold = null) {
  const st = mesh.__splat;
  const u = mesh.material.uniforms;
  _mv.multiplyMatrices(cam.matrixWorldInverse, mesh.matrixWorld);
  const e = _mv.elements;
  const key = `${e[2].toFixed(4)},${e[6].toFixed(4)},${e[10].toFixed(4)},${e[14].toFixed(3)}`;
  const geo = mesh.geometry;
  const attr = geo.getAttribute('splatIndex');
  const out = attr.array;
  const { lite, liteN } = st;
  const budget = preview
    ? splatBudget
    : (tc.dragging && splatDragBudget ? Math.min(splatStillBudget, splatDragBudget) : splatStillBudget);
  st.liteStep = Math.max(1, Math.ceil(liteN / Math.max(1, Math.min(budget, liteN))));
  const count = Math.ceil(liteN / st.liteStep);
  const mode = preview ? 1 : 0;
  if (hold && st.lastMode === 0 && st.lastCount === count) {
    st.holdTick = (st.holdTick + 1) | 0;
    if (hold === 'exact' || (st.holdTick & 1)) return; // reuse the buffer already on the GPU
  }
  if (key === st.lastKey && mode === st.lastMode && count === st.lastCount) return;
  st.lastKey = key;
  st.lastMode = mode;
  st.lastCount = count;
  const m2 = e[2], m6 = e[6], m10 = e[10], m14 = e[14];
  const { keys, buckets, counts } = st;
  const pos = st.data.pos;
  const step = st.liteStep;
  let mn = Infinity, mx = -Infinity;
  for (let i = 0, k = 0; i < count; i++, k += step) {
    const p = lite[k] * 3;
    const z = m2 * pos[p] + m6 * pos[p + 1] + m10 * pos[p + 2] + m14;
    keys[i] = z;
    if (z < mn) mn = z;
    if (z > mx) mx = z;
  }
  const sc = 65535 / Math.max(1e-9, mx - mn);
  counts.fill(0);
  for (let i = 0; i < count; i++) { const bk = ((keys[i] - mn) * sc) | 0; buckets[i] = bk; counts[bk]++; }
  let sum = 0;
  for (let b = 0; b < 65536; b++) { const c = counts[b]; counts[b] = sum; sum += c; }
  for (let i = 0, k = 0; i < count; i++, k += step) out[counts[buckets[i]]++] = lite[k]; // farthest first
  geo.instanceCount = count;
  u.uLod.value = mode;
  // Only the head of the buffer is used -> upload just that
  if (attr.clearUpdateRanges) { attr.clearUpdateRanges(); attr.addUpdateRange(0, count); }
  attr.needsUpdate = true;
}
// Runs before three uploads attributes for this render() call -> correct for viewport, screenshots, scenes
scene.onBeforeRender = (_r, _s, cam) => {
  const preview = splatRenderMode === 'preview';
  // Dragging an object leaves the camera still. Re-sorting millions of splats every
  // frame is what made the drag slow, and the strided preview is what made it look
  // damaged — so hold the last sort while the gizmo is being used.
  const hold = !preview && tc.dragging && !splatCameraMoving
    ? (tc.mode === 'translate' ? 'exact' : 'throttle')
    : null;
  for (const m of splatMeshes) {
    let vis = true, top = m;
    for (let o = m; o; o = o.parent) { if (!o.visible) { vis = false; break; } top = o; }
    if (vis && top === scene) sortSplatMesh(m, cam, preview, hold);
  }
};

/** Wrapper group (pivot = bottom-centre, real scale, chosen up-axis). */
function makeSplatGroup(data, opts) {
  const mesh = createSplatMesh(data);
  const units = opts.importUnits || 'm';
  const up = SPLAT_UP_ROT[opts.splatUp] ? opts.splatUp : 'ydown';
  mesh.rotation.set(...SPLAT_UP_ROT[up]);
  mesh.scale.setScalar(UNIT_TO_M[units] || 1);
  const wrap = new THREE.Group();
  wrap.add(mesh);
  wrap.updateMatrixWorld(true);
  const b = new THREE.Box3().setFromObject(wrap);
  if (!b.isEmpty()) {
    const c = b.getCenter(new THREE.Vector3());
    mesh.position.x -= c.x;
    mesh.position.z -= c.z;
    mesh.position.y -= b.min.y;
  }
  wrap.userData.kind = 'splat';
  wrap.userData.importUnits = units;
  wrap.userData.splatUp = up;
  wrap.userData.splatSize = opts.splatSize ?? 1;
  wrap.userData.splatOpacity = opts.splatOpacity ?? 1;
  mesh.material.uniforms.uScale.value = wrap.userData.splatSize;
  mesh.material.uniforms.uOpacity.value = wrap.userData.splatOpacity;
  splatStore.set(wrap, { data });
  return wrap;
}
const isSplatObj = (o) => o?.userData?.kind === 'splat';
function splatMeshOf(o) {
  let found = null;
  o.traverse((c) => { if (!found && c.userData?.isSplat) found = c; });
  return found;
}
function applySplatLook(o) {
  const m = splatMeshOf(o);
  if (!m) return;
  m.material.uniforms.uScale.value = +o.userData.splatSize || 1;
  m.material.uniforms.uOpacity.value = o.userData.splatOpacity ?? 1;
}

async function importSplatFile(file, ext) {
  toast(`Reading ${file.name} (${(file.size / 1048576).toFixed(1)} MB)…`, 'info', 20000);
  await sleep(30);
  const bytes = new Uint8Array(await file.arrayBuffer());
  const S = parseSplatFile(bytes, ext);
  const data = buildSplatData(S, { bytes, ext, fileName: file.name });
  const wrap = makeSplatGroup(data, { importUnits: settings.importUnits, splatUp: settings.splatUp });
  const obj = registerObject(wrap, file.name.replace(/\.(ply|splat)$/i, ''));
  const s = getBaseSize(obj).multiplyScalar(1000);
  toast(`Imported ${obj.name}: ${data.n.toLocaleString()} splats (${data.kind}) · ${fmt(s.x)} × ${fmt(s.y)} × ${fmt(s.z)} mm`, 'ok', 7000);
  focusSelected();
}


function setSunAzimuth(deg) {
  const az = THREE.MathUtils.degToRad(deg);
  const el = THREE.MathUtils.degToRad(50);
  const r = 14;
  sun.position.set(Math.cos(az) * Math.cos(el) * r, Math.sin(el) * r, Math.sin(az) * Math.cos(el) * r);
}

// Canny freeze state (declared early — applySettings / boot reference these)
let cannyFrozen = false;
let cannyGenerating = false;
let cannyFreezeBlob = null;
let orbitWasEnabled = true;
let cvReady = null;
/** While Shift is held during rotate mode → snap every 5°. */
let shiftRotSnapActive = false;

function applyShiftRotSnap(on) {
  shiftRotSnapActive = !!on;
  if (on) {
    tc.setRotationSnap(THREE.MathUtils.degToRad(5));
  } else {
    tc.setRotationSnap(+settings.rotSnap > 0 ? THREE.MathUtils.degToRad(+settings.rotSnap) : null);
  }
}

/** Writes the lens into the panel controls (slider + mm / ° readout). */
function syncFocalUI() {
  const slider = $('focalLength');
  if (slider) slider.value = settings.focal;
  const out = $('focalVal');
  if (out) out.textContent = `${Math.round(settings.focal)} mm · ${focalToFov(settings.focal).toFixed(1)}°`;
}

/** Pushes settings.focal (mm, 35 mm equivalent) onto the camera + the readout. */
function applyFocal() {
  settings.focal = clampFocal(settings.focal);
  const fov = focalToFov(settings.focal);
  if (camera.fov !== fov) {
    camera.fov = fov;
    camera.updateProjectionMatrix();
  }
  syncFocalUI();
}

const NEAR_MIN_MM = 1;
/** Only a sanity stop (1000 m, still inside the 2000 m far plane) — effectively unlimited.
 *  The slider itself covers 1 mm .. 10 m; larger typed values are allowed. */
const NEAR_MAX_MM = 1000000;
/**
 * The near-clip slider is logarithmic. A linear 1 mm .. 10 m track put the 10 mm
 * default at 0.1 % — the thumb sat against the left end and read as "zero", and
 * one pixel was worth ~100 mm. Mapping 0..1000 onto 1 mm .. 10 m puts the default
 * at 25 % and keeps every part of the range reachable.
 */
const NEAR_SLIDER_STEPS = 1000;
const NEAR_SLIDER_TOP_MM = 10000;
const NEAR_SLIDER_DECADES = Math.log10(NEAR_SLIDER_TOP_MM / NEAR_MIN_MM);
const nearMmToSlider = (mm) =>
  Math.round((Math.log10(Math.max(NEAR_MIN_MM, mm) / NEAR_MIN_MM) / NEAR_SLIDER_DECADES) * NEAR_SLIDER_STEPS);
const nearSliderToMm = (v) =>
  Math.round(NEAR_MIN_MM * Math.pow(10, (Math.max(0, Math.min(NEAR_SLIDER_STEPS, +v || 0)) / NEAR_SLIDER_STEPS) * NEAR_SLIDER_DECADES));
/**
 * Near clipping plane (mm). Everything closer to the camera than this is cut
 * away: meshes by the camera's own near plane, gaussian splats by uNearClip in
 * the splat vertex shader (they are billboards, so the GPU never clips them).
 */
function applyNearClip() {
  const mm = THREE.MathUtils.clamp(+settings.nearClip || DEFAULTS.nearClip, NEAR_MIN_MM, NEAR_MAX_MM);
  settings.nearClip = mm;
  const near = mm / 1000;
  SPLAT_NEAR.value = near;
  if (camera.near !== near) {
    camera.near = near;
    camera.updateProjectionMatrix();
  }
  const out = $('nearClipVal');
  if (out) out.textContent = mm >= 1000 ? `${(mm / 1000).toFixed(2)} m` : `${Math.round(mm)} mm`;
  const slider = $('nearClip');
  if (slider && document.activeElement !== slider) slider.value = String(nearMmToSlider(mm));
  const num = $('nearClipNum');
  if (num && document.activeElement !== num) num.value = String(Math.round(mm));
}

function applySettings() {
  bgColor.set(settings.bg);
  ambient.intensity = +settings.ambient;
  sun.intensity = +settings.sun;
  setSunAzimuth(+settings.sunAz);
  sun.castShadow = !!settings.shadows;
  ground.visible = !!settings.shadows && !cannyFrozen;
  buildGrid(+settings.gridMm);
  grid.visible = !!settings.grid && !cannyFrozen;
  tc.setTranslationSnap(+settings.snapMm > 0 ? +settings.snapMm / 1000 : null);
  // Base rotation snap from settings; Shift while dragging forces 5° (see key handlers)
  if (!shiftRotSnapActive) {
    tc.setRotationSnap(+settings.rotSnap > 0 ? THREE.MathUtils.degToRad(+settings.rotSnap) : null);
  }
  if (typeof syncDisplayModeUI === 'function') syncDisplayModeUI();
  applyFocal();
  applyNearClip();
  wake(300); // lights / grid / shadows / lens changed
}

/* ------------------------------------------------------------------ */
/* Display modes (Shaded / Canny) — shared by viewport + PNG + Weavy  */
/* ------------------------------------------------------------------ */
// Canny = screen-space edge detect on normals + depth.
// NEVER mutates mesh.material (keeps textures in Shaded mode).
// Lines: silhouette, normal creases, AND depth steps (e.g. box sitting on a bed).

const cannyNormalMat = new THREE.MeshNormalMaterial({ side: THREE.DoubleSide });
const cannyEdgeUniforms = {
  tNormal: { value: null },
  tDepth: { value: null },
  uResolution: { value: new THREE.Vector2(1, 1) },
  // Back to thinner pre-“20%” look (~0.12); depth kept stricter to avoid white wedges
  uNormalThresh: { value: 0.12 },
  uDepthThresh: { value: 0.012 },
  uCameraNear: { value: 0.01 },
  uCameraFar: { value: 2000 },
};
const cannyEdgeMat = new THREE.ShaderMaterial({
  uniforms: cannyEdgeUniforms,
  toneMapped: false,
  depthTest: false,
  depthWrite: false,
  vertexShader: /* glsl */ `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = vec4(position.xy, 0.0, 1.0);
    }
  `,
  fragmentShader: /* glsl */ `
    precision highp float;
    uniform sampler2D tNormal;
    uniform sampler2D tDepth;
    uniform vec2 uResolution;
    uniform float uNormalThresh;
    uniform float uDepthThresh;
    uniform float uCameraNear;
    uniform float uCameraFar;
    varying vec2 vUv;

    vec3 readN(vec2 uv) {
      vec4 c = texture2D(tNormal, uv);
      if (length(c.rgb) < 0.004) return vec3(0.0);
      return normalize(c.rgb * 2.0 - 1.0);
    }

    float readDepthLin(vec2 uv) {
      float z = texture2D(tDepth, uv).x;
      // cleared / sky depth → treat as far
      if (z >= 0.9999) return uCameraFar;
      float n = uCameraNear;
      float f = uCameraFar;
      float zNdc = z * 2.0 - 1.0;
      return (2.0 * n * f) / (f + n - zNdc * (f - n));
    }

    float nDelta(vec3 a, vec3 b) {
      return 1.0 - clamp(dot(a, b), -1.0, 1.0);
    }

    // Relative depth jump; ignores empty (far) samples so sky doesn't trigger walls
    float dDelta(float za, float zb, bool emptyA, bool emptyB) {
      if (emptyA || emptyB) return 0.0;
      float mid = max(min(za, zb), 1e-3);
      return abs(za - zb) / mid;
    }

    void main() {
      vec2 px = 1.0 / uResolution;

      // 4-neighbor only (1 px) → thin CAD-like lines, no filled wedges
      vec2 oL = vec2(-px.x, 0.0);
      vec2 oR = vec2( px.x, 0.0);
      vec2 oD = vec2(0.0, -px.y);
      vec2 oU = vec2(0.0,  px.y);

      vec3 n0 = readN(vUv);
      vec3 nL = readN(vUv + oL);
      vec3 nR = readN(vUv + oR);
      vec3 nD = readN(vUv + oD);
      vec3 nU = readN(vUv + oU);

      bool e0 = length(n0) < 0.01;
      bool eL = length(nL) < 0.01;
      bool eR = length(nR) < 0.01;
      bool eD = length(nD) < 0.01;
      bool eU = length(nU) < 0.01;

      float z0 = e0 ? uCameraFar : readDepthLin(vUv);
      float zL = eL ? uCameraFar : readDepthLin(vUv + oL);
      float zR = eR ? uCameraFar : readDepthLin(vUv + oR);
      float zD = eD ? uCameraFar : readDepthLin(vUv + oD);
      float zU = eU ? uCameraFar : readDepthLin(vUv + oU);

      // ---- Silhouette: object next to empty — draw only on the object pixel (1 px thin)
      float sil = 0.0;
      if (!e0 && (eL || eR || eD || eU)) sil = 1.0;

      // ---- Crease strength on the 4 axes
      float cL = (!e0 && !eL) ? nDelta(n0, nL) : 0.0;
      float cR = (!e0 && !eR) ? nDelta(n0, nR) : 0.0;
      float cD = (!e0 && !eD) ? nDelta(n0, nD) : 0.0;
      float cU = (!e0 && !eU) ? nDelta(n0, nU) : 0.0;
      float cH = max(cL, cR);
      float cV = max(cD, cU);
      float crease = max(cH, cV);

      // ---- Depth discontinuity (box-on-bed etc.) — only between two solid surfaces
      float dL = dDelta(z0, zL, e0, eL);
      float dR = dDelta(z0, zR, e0, eR);
      float dD = dDelta(z0, zD, e0, eD);
      float dU = dDelta(z0, zU, e0, eU);
      float dH = max(dL, dR);
      float dV = max(dD, dU);
      float depthE = max(dH, dV);

      // Non-max suppression: keep only the peak pixel along the stronger axis
      // → prevents thick white bands / wedges at wall·ceiling corners
      float edge = 0.0;
      if (sil > 0.5) {
        edge = 1.0;
      } else if (!e0 && crease > uNormalThresh) {
        bool peakH = cH >= cV && cH >= cL - 1e-6 && cH >= cR - 1e-6;
        bool peakV = cV >  cH && cV >= cD - 1e-6 && cV >= cU - 1e-6;
        if (peakH || peakV) edge = 1.0;
      } else if (!e0 && depthE > uDepthThresh) {
        // Depth edges only when normals are fairly similar (object sitting on another
        // surface), not at sharp architectural corners (those are already creases).
        float nJump = crease;
        if (nJump < uNormalThresh * 0.85) {
          bool peakH = dH >= dV && dH >= dL - 1e-6 && dH >= dR - 1e-6;
          bool peakV = dV >  dH && dV >= dD - 1e-6 && dV >= dU - 1e-6;
          if (peakH || peakV) edge = 1.0;
        }
      }

      gl_FragColor = vec4(vec3(edge), 1.0);
    }
  `,
});
const cannyQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), cannyEdgeMat);
cannyQuad.frustumCulled = false;
const cannyScene = new THREE.Scene();
cannyScene.add(cannyQuad);
const cannyCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

let cannyRT = null;
function ensureCannyRT(w, h) {
  const tw = Math.max(1, Math.floor(w));
  const th = Math.max(1, Math.floor(h));
  if (cannyRT && cannyRT.width === tw && cannyRT.height === th) return cannyRT;
  if (cannyRT) {
    cannyRT.depthTexture?.dispose?.();
    cannyRT.dispose();
    cannyRT = null;
  }
  const depthTex = new THREE.DepthTexture(tw, th);
  depthTex.type = THREE.UnsignedIntType;
  depthTex.minFilter = THREE.NearestFilter;
  depthTex.magFilter = THREE.NearestFilter;
  cannyRT = new THREE.WebGLRenderTarget(tw, th, {
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
    type: THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
    depthBuffer: true,
    stencilBuffer: false,
    depthTexture: depthTex,
  });
  cannyEdgeUniforms.tNormal.value = cannyRT.texture;
  cannyEdgeUniforms.tDepth.value = depthTex;
  cannyEdgeUniforms.uResolution.value.set(tw, th);
  return cannyRT;
}

function isCanny() {
  return settings.displayMode === 'canny';
}
function isDepth() {
  return settings.displayMode === 'depth';
}
function isFreezeMode() {
  return isCanny() || isDepth();
}

const cannyFreezeEl = $('cannyFreeze');
const cannyBusyEl = $('cannyBusy');
const depthSliderGroup = $('depthSliderGroup');
const depthDistanceEl = $('depthDistance');
const depthDistanceVal = $('depthDistanceVal');

/** Raw linear-depth buffer for the frozen depth map (slider remaps without re-capture). */
let depthFreezeRaw = null; // { w, h, linear: Float32Array, minZ, maxZ }
let depthDistance = 50; // 0..100 slider

function syncDisplayModeUI() {
  root.querySelectorAll('[data-display]').forEach((b) => {
    b.classList.toggle('active', b.dataset.display === settings.displayMode);
  });
  // Disable transform tools while frozen
  root.querySelectorAll('[data-mode], #btnSpace, [data-view], #btnFocus').forEach((b) => {
    if (!b) return;
    b.disabled = cannyFrozen || cannyGenerating;
  });
  if (depthSliderGroup) depthSliderGroup.hidden = !(isDepth() && cannyFrozen);
  if (depthDistanceEl && depthDistanceVal) {
    depthDistanceEl.value = String(depthDistance);
    depthDistanceVal.textContent = String(depthDistance);
  }
}

/** Block orbit / gizmo / picking while Canny/Depth freeze is up. */
function setCannyInteractionLocked(lock) {
  if (lock) {
    orbitWasEnabled = orbit.enabled;
    orbit.enabled = false;
    tc.enabled = false;
    tcHelper.visible = false;
    viewport.classList.add('canny-frozen');
    if (cannyFreezeEl) {
      cannyFreezeEl.hidden = false;
      cannyFreezeEl.setAttribute('aria-hidden', 'false');
    }
  } else {
    // Always fully unlock — never leave orbit stuck off
    cannyFrozen = false;
    cannyGenerating = false;
    cannyFreezeBlob = null;
    depthFreezeRaw = null;
    orbit.enabled = true;
    tc.enabled = true;
    viewport.classList.remove('canny-frozen');
    if (cannyFreezeEl) {
      cannyFreezeEl.hidden = true;
      cannyFreezeEl.setAttribute('aria-hidden', 'true');
      try {
        const ctx = cannyFreezeEl.getContext('2d');
        if (ctx) ctx.clearRect(0, 0, cannyFreezeEl.width || 1, cannyFreezeEl.height || 1);
      } catch { /* ignore */ }
    }
    if (depthSliderGroup) depthSliderGroup.hidden = true;
    syncSelectionGizmo();
  }
  syncDisplayModeUI();
}

function showCannyBusy(on, msg) {
  cannyGenerating = !!on;
  if (cannyBusyEl) {
    cannyBusyEl.hidden = !on;
    if (on && msg) cannyBusyEl.textContent = msg;
  }
  syncDisplayModeUI();
}

/**
 * Paint freeze result into the overlay.
 * Image is the EXACT export frame (e.g. 1:1 crop) letterboxed on black inside the viewport.
 */
function showCannyFreeze(srcCanvas) {
  if (!cannyFreezeEl || !srcCanvas) return;
  const vw = Math.max(1, viewport.clientWidth);
  const vh = Math.max(1, viewport.clientHeight);
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  cannyFreezeEl.width = Math.round(vw * dpr);
  cannyFreezeEl.height = Math.round(vh * dpr);
  cannyFreezeEl.style.width = `${vw}px`;
  cannyFreezeEl.style.height = `${vh}px`;
  const ctx = cannyFreezeEl.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, cannyFreezeEl.width, cannyFreezeEl.height);

  const fr = frameRect(vw, vh);
  const fx = fr.x * dpr, fy = fr.y * dpr, fw = fr.w * dpr, fh = fr.h * dpr;
  // Smooth upscale (especially important for depth — avoids blocky pixels)
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(srcCanvas, fx, fy, fw, fh);

  // Only run full lock once; slider re-paints should not re-stash orbit state
  if (!cannyFrozen) {
    cannyFrozen = true;
    setCannyInteractionLocked(true);
  } else {
    cannyFrozen = true;
    if (cannyFreezeEl) cannyFreezeEl.hidden = false;
  }
}

/**
 * Capture ONLY the export frame (aspect crop like 1:1 / 16:9) as a shaded image.
 * Same framing as Screenshot / Transfer to Weavy — never the full raw viewport.
 */
function captureViewportShadedCanvas() {
  const vw = Math.max(1, viewport.clientWidth);
  const vh = Math.max(1, viewport.clientHeight);
  const fr = frameRect(vw, vh);
  let { w, h } = shotPixelSize();
  const MAX = 1600;
  const long = Math.max(w, h);
  if (long > MAX) {
    const s = MAX / long;
    w = Math.max(1, Math.round(w * s));
    h = Math.max(1, Math.round(h * s));
  }

  const prevPR = renderer.getPixelRatio();
  const prevSize = renderer.getSize(new THREE.Vector2());
  const prevAspect = camera.aspect;
  const prevMode = settings.displayMode;

  settings.displayMode = 'shaded';
  camera.aspect = vw / vh;
  camera.setViewOffset(vw, vh, fr.x, fr.y, fr.w, fr.h);
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(1);
  renderer.setSize(w, h, false);
  renderDisplay(camera, { cleanShot: true });

  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  out.getContext('2d').drawImage(renderer.domElement, 0, 0);

  settings.displayMode = prevMode;
  camera.clearViewOffset();
  camera.aspect = prevAspect;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(prevPR);
  renderer.setSize(prevSize.x, prevSize.y, false);
  renderDisplay(camera);
  return out;
}

/* ---- Depth map freeze (same workflow as Canny) ---- */
// View-space distance packed into 16-bit RG for smooth gradients (no 8-bit contour rings)
const depthVisUniforms = { uNear: { value: 0.01 }, uFar: { value: 2000 } };
const depthVisMat = new THREE.ShaderMaterial({
  uniforms: depthVisUniforms,
  side: THREE.FrontSide, // avoid back-face “extra lines”
  toneMapped: false,
  depthTest: true,
  depthWrite: true,
  polygonOffset: true, // reduce z-fight contour seams on coplanar faces
  polygonOffsetFactor: 1,
  polygonOffsetUnits: 1,
  vertexShader: /* glsl */ `
    varying float vViewZ;
    void main() {
      vec4 mv = modelViewMatrix * vec4(position, 1.0);
      vViewZ = -mv.z;
      gl_Position = projectionMatrix * mv;
    }
  `,
  fragmentShader: /* glsl */ `
    precision highp float;
    uniform float uNear;
    uniform float uFar;
    varying float vViewZ;
    void main() {
      float t = clamp((vViewZ - uNear) / max(uFar - uNear, 1e-4), 0.0, 1.0);
      // 16-bit pack into R/G (256× finer than single-channel 8-bit)
      float hi = floor(t * 255.0);
      float lo = floor(fract(t * 255.0) * 255.0);
      gl_FragColor = vec4(hi / 255.0, lo / 255.0, 0.0, 1.0);
    }
  `,
});

let depthRT = null;
function ensureDepthRT(w, h) {
  if (depthRT && depthRT.width === w && depthRT.height === h) return depthRT;
  if (depthRT) { depthRT.dispose(); depthRT = null; }
  depthRT = new THREE.WebGLRenderTarget(w, h, {
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    type: THREE.UnsignedByteType,
    format: THREE.RGBAFormat,
    depthBuffer: true,
    stencilBuffer: false,
  });
  return depthRT;
}

/** Mild separable blur on depth metres — kills quantization rings / firefly seams. */
function blurDepthBuf(src, w, h, radius = 1) {
  const tmp = new Float32Array(w * h);
  const out = new Float32Array(w * h);
  const r = Math.max(1, radius | 0);
  // horizontal
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0, wt = 0;
      for (let k = -r; k <= r; k++) {
        const xx = Math.min(w - 1, Math.max(0, x + k));
        const wgt = r + 1 - Math.abs(k);
        sum += src[y * w + xx] * wgt;
        wt += wgt;
      }
      tmp[y * w + x] = sum / wt;
    }
  }
  // vertical
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let sum = 0, wt = 0;
      for (let k = -r; k <= r; k++) {
        const yy = Math.min(h - 1, Math.max(0, y + k));
        const wgt = r + 1 - Math.abs(k);
        sum += tmp[yy * w + x] * wgt;
        wt += wgt;
      }
      out[y * w + x] = sum / wt;
    }
  }
  return out;
}

/**
 * Capture linear view-space depth (metres) for the export frame.
 * Higher res + 16-bit pack + slight blur → smooth depth, no pixel blocks / rings.
 */
function captureDepthRaw() {
  const vw = Math.max(1, viewport.clientWidth);
  const vh = Math.max(1, viewport.clientHeight);
  const fr = frameRect(vw, vh);
  // Prefer export resolution; allow up to 2048 for clean depth (still fast)
  let { w, h } = shotPixelSize();
  const MAX = 2048;
  const long = Math.max(w, h);
  if (long > MAX) {
    const s = MAX / long;
    w = Math.max(1, Math.round(w * s));
    h = Math.max(1, Math.round(h * s));
  }
  // Never go below frame CSS size if export res is tiny
  w = Math.max(w, Math.min(2048, Math.round(fr.w)));
  h = Math.max(h, Math.min(2048, Math.round(fr.h)));
  // keep aspect
  const ar = fr.w / Math.max(1e-6, fr.h);
  if (w / h > ar) w = Math.max(1, Math.round(h * ar));
  else h = Math.max(1, Math.round(w / ar));

  const prevPR = renderer.getPixelRatio();
  const prevSize = renderer.getSize(new THREE.Vector2());
  const prevAspect = camera.aspect;
  const prevBg = scene.background;
  const prevOverride = scene.overrideMaterial;
  const prevGrid = grid ? grid.visible : false;
  const prevGround = ground.visible;
  const prevTone = renderer.toneMapping;
  const prevOut = renderer.outputColorSpace;
  const prevTarget = renderer.getRenderTarget();
  const prevAuto = renderer.autoClear;
  const helperVis = [...selectionHelpers.values()].map((hh) => [hh, hh.visible]);
  const prevTc = tcHelper.visible;

  camera.aspect = vw / vh;
  camera.setViewOffset(vw, vh, fr.x, fr.y, fr.w, fr.h);
  camera.updateProjectionMatrix();

  // Pack only over what the camera can see of the scene (tight range = less banding)
  let packNear = camera.near;
  let packFar = camera.far;
  try {
    const box = sceneBox();
    if (!box.isEmpty()) {
      const c = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());
      const r = size.length() * 0.5;
      const dist = camera.position.distanceTo(c);
      packNear = Math.max(camera.near, dist - r * 1.15);
      packFar = Math.min(camera.far, dist + r * 1.35);
      if (packFar <= packNear + 0.05) {
        packNear = camera.near;
        packFar = Math.max(camera.near * 20, dist + r * 2);
      }
    }
  } catch { /* defaults */ }

  depthVisUniforms.uNear.value = packNear;
  depthVisUniforms.uFar.value = packFar;

  const rt = ensureDepthRT(w, h);
  if (grid) grid.visible = false;
  ground.visible = false;
  tcHelper.visible = false;
  selectionHelpers.forEach((hh) => { hh.visible = false; });
  scene.background = null;
  scene.overrideMaterial = depthVisMat;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
  renderer.setRenderTarget(rt);
  renderer.setClearColor(0xffffff, 1); // empty = max far
  renderer.autoClear = true;
  renderer.clear(true, true, true);
  // The depth pass draws every splat as geometry, so it needs the full set
  const prevLod = splatRenderMode;
  splatRenderMode = 'full';
  renderer.render(scene, camera);
  splatRenderMode = prevLod;

  const pixels = new Uint8Array(w * h * 4);
  renderer.readRenderTargetPixels(rt, 0, 0, w, h, pixels);

  renderer.setRenderTarget(prevTarget);
  scene.background = prevBg;
  scene.overrideMaterial = prevOverride;
  if (grid) grid.visible = prevGrid;
  ground.visible = prevGround;
  tcHelper.visible = prevTc;
  helperVis.forEach(([hh, v]) => { hh.visible = v; });
  renderer.toneMapping = prevTone;
  renderer.outputColorSpace = prevOut;
  renderer.autoClear = prevAuto;
  camera.clearViewOffset();
  camera.aspect = prevAspect;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(prevPR);
  renderer.setSize(prevSize.x, prevSize.y, false);
  renderDisplay(camera);

  const near = packNear;
  const far = packFar;
  const zRaw = new Float32Array(w * h);
  let minZ = Infinity, maxZ = 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const srcY = h - 1 - y;
      const p = (srcY * w + x) * 4;
      // unpack 16-bit RG
      const t = (pixels[p] + pixels[p + 1] / 255) / 255;
      const z = near + t * (far - near);
      zRaw[y * w + x] = z;
      if (t < 0.999) {
        if (z < minZ) minZ = z;
        if (z > maxZ) maxZ = z;
      }
    }
  }
  if (!Number.isFinite(minZ) || maxZ <= minZ) {
    minZ = near;
    maxZ = Math.max(near * 20, far * 0.5);
  }
  // Soft blur removes residual contour rings without soft-focusing the whole map
  const zBuf = blurDepthBuf(zRaw, w, h, 1);
  const pad = (maxZ - minZ) * 0.03;
  minZ = Math.max(near, minZ - pad);
  maxZ = maxZ + pad;
  return { w, h, zBuf, minZ, maxZ, near, far };
}

/**
 * Linear depth (metres) → soft grayscale (near = white, far = black).
 * Smooth continuous shading (no hard isolines). slider = distance falloff.
 */
function depthRawToCanvas(raw, slider) {
  const { w, h, zBuf, minZ, maxZ } = raw;
  const t = Math.max(0, Math.min(100, +slider)) / 100;

  const span = Math.max(1e-4, maxZ - minZ);
  const nearUse = minZ;
  const farUse = minZ + span * (0.4 + t * 0.85);
  const range = Math.max(1e-4, farUse - nearUse);
  // Gentle curve — avoid posterization that draws “extra lines”
  const gamma = 0.85 + (1 - t) * 0.25;

  // Work float grayscale first, then mild blur again for final smoothness
  const gray = new Float32Array(w * h);
  const emptyFar = raw.far * 0.998;
  for (let i = 0; i < w * h; i++) {
    const z = zBuf[i];
    if (z >= emptyFar) {
      gray[i] = 0;
    } else {
      let u = (z - nearUse) / range;
      u = Math.max(0, Math.min(1, u));
      gray[i] = Math.pow(1 - u, gamma);
    }
  }
  const smooth = blurDepthBuf(gray, w, h, 1);

  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d');
  const img = ctx.createImageData(w, h);
  const d = img.data;
  // tiny ordered dither (~1 level) hides remaining 8-bit display banding
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      const bayer = ((x & 1) * 2 + (y & 1)) / 4 - 0.375; // -0.375..0.375
      let g = smooth[i] * 255 + bayer;
      g = Math.max(0, Math.min(255, Math.round(g)));
      const p = i * 4;
      d[p] = d[p + 1] = d[p + 2] = g;
      d[p + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return out;
}

async function refreshDepthFreezeFromSlider() {
  if (!depthFreezeRaw || !cannyFrozen || !isDepth()) return;
  const canvas = depthRawToCanvas(depthFreezeRaw, depthDistance);
  cannyFreezeBlob = await new Promise((res) => canvas.toBlob((b) => res(b), 'image/png'));
  showCannyFreeze(canvas);
}

/**
 * Enter Canny or Depth freeze. Leave via Shaded.
 * Canny = edge still; Depth = grayscale depth still + distance slider.
 */
async function setDisplayMode(mode) {
  if (mode !== 'shaded' && mode !== 'canny' && mode !== 'depth') return;
  if (cannyGenerating) return;

  if (mode === 'shaded') {
    // Always allow leaving freeze (even if a job was mid-flight)
    cannyGenerating = false;
    if (cannyBusyEl) cannyBusyEl.hidden = true;
    settings.displayMode = 'shaded';
    saveSettings();
    setCannyInteractionLocked(false);
    applySettings();
    syncDisplayModeUI();
    toast('Shaded mode — editing unlocked', 'info', 2200);
    return;
  }

  // Already frozen in the same mode — keep it
  if (settings.displayMode === mode && cannyFrozen) {
    syncDisplayModeUI();
    return;
  }

  // Switching freeze type while already frozen: unlock first then re-freeze
  if (cannyFrozen) {
    setCannyInteractionLocked(false);
  }

  const isDepthMode = mode === 'depth';
  showCannyBusy(true, isDepthMode ? 'Capturing depth…' : 'Capturing view…');
  try {
    await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

    if (isDepthMode) {
      const raw = captureDepthRaw();
      depthFreezeRaw = raw;
      showCannyBusy(true, 'Building depth map…');
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await new Promise((r) => setTimeout(r, 0));
      const depthCanvas = depthRawToCanvas(raw, depthDistance);
      cannyFreezeBlob = await new Promise((res) => depthCanvas.toBlob((b) => res(b), 'image/png'));
      settings.displayMode = 'depth';
      saveSettings();
      applySettings();
      showCannyFreeze(depthCanvas);
      toast('Depth frozen — drag Distance to adjust. Shaded unlocks editing.', 'ok', 4500);
    } else {
      const shaded = captureViewportShadedCanvas();
      showCannyBusy(true, 'Detecting edges…');
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      await new Promise((r) => setTimeout(r, 0));
      const edged = jsCannyCanvas(shaded);
      depthFreezeRaw = null;
      cannyFreezeBlob = await new Promise((res) => edged.toBlob((b) => res(b), 'image/png'));
      settings.displayMode = 'canny';
      saveSettings();
      applySettings();
      showCannyFreeze(edged);
      toast('Canny frozen — orbit/edit locked. Switch to Shaded to unlock.', 'ok', 4000);
    }
  } catch (e) {
    console.error(e);
    settings.displayMode = 'shaded';
    saveSettings();
    setCannyInteractionLocked(false);
    applySettings();
    toast(`${isDepthMode ? 'Depth' : 'Canny'} failed: ${e.message || e}`, 'error', 6000);
  } finally {
    showCannyBusy(false);
    syncDisplayModeUI();
  }
}

// Depth distance slider — live remap of frozen depth (no re-capture)
if (depthDistanceEl) {
  const onDepthSlider = () => {
    depthDistance = +depthDistanceEl.value || 50;
    if (depthDistanceVal) depthDistanceVal.textContent = String(depthDistance);
    refreshDepthFreezeFromSlider();
  };
  on(depthDistanceEl, 'input', onDepthSlider);
  on(depthDistanceEl, 'change', onDepthSlider);
}

/**
 * Live viewport + shaded capture path. Always shaded materials.
 * (Canny is a static overlay, not a realtime GL pass.)
 * options.cleanShot: hide selection gizmo/box.
 */
function renderDisplay(cam, options = {}) {
  const cleanShot = !!options.cleanShot;
  const prev = {
    bg: scene.background,
    grid: grid ? grid.visible : false,
    ground: ground.visible,
    helpers: [...selectionHelpers.values()].map((h) => [h, h.visible]),
    tc: tcHelper.visible,
    override: scene.overrideMaterial,
    tone: renderer.toneMapping,
    outputCS: renderer.outputColorSpace,
    autoClear: renderer.autoClear,
    target: renderer.getRenderTarget(),
    clearColor: new THREE.Color(),
    clearAlpha: renderer.getClearAlpha(),
  };
  renderer.getClearColor(prev.clearColor);

  if (cleanShot) {
    tcHelper.visible = false;
    selectionHelpers.forEach((h) => { h.visible = false; });
  }

  scene.overrideMaterial = null;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  if (settings.transparent && cleanShot) {
    scene.background = null;
    renderer.setClearColor(0x000000, 0);
  } else {
    scene.background = bgColor;
    renderer.setClearColor(bgColor, 1);
  }
  if (grid) grid.visible = cleanShot ? (!!settings.grid && !!settings.gridInShot) : (!!settings.grid && !cannyFrozen);
  ground.visible = !!settings.shadows && !cannyFrozen;
  renderer.autoClear = true;
  // Stills (screenshots / Weavy transfer) are always full splat quality
  const prevLod = splatRenderMode;
  if (cleanShot) splatRenderMode = 'full';
  renderer.render(scene, cam);
  splatRenderMode = prevLod;

  scene.background = prev.bg;
  scene.overrideMaterial = prev.override;
  if (grid) grid.visible = prev.grid;
  ground.visible = prev.ground;
  if (prev.helpers) prev.helpers.forEach(([h, v]) => { h.visible = v; });
  tcHelper.visible = prev.tc;
  renderer.toneMapping = prev.tone;
  renderer.outputColorSpace = prev.outputCS;
  renderer.autoClear = prev.autoClear;
  renderer.setRenderTarget(prev.target);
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
/* Objects + multi-select                                              */
/* ------------------------------------------------------------------ */
/** Ordered selection set. `selected` = primary (last added / properties target). */
const selection = [];
let selected = null; // === selection[selection.length - 1] || null

function isSelected(obj) {
  return selection.includes(obj);
}

function selectionBox() {
  const box = new THREE.Box3();
  for (const o of selection) {
    if (o.visible) box.union(new THREE.Box3().setFromObject(o));
  }
  return box;
}

/** 'translate' | 'rotate' | 'scale' | 'select' — 'select' hides the gizmo. */
let gizmoMode = 'translate';

/** Place the gizmo on the right target: single object, or multi-select pivot at bounds center. */
function syncSelectionGizmo() {
  // detach first
  tc.detach();
  tcHelper.visible = false;
  selectionPivot.visible = false;

  // Select mode (toolbar pointer) keeps the gizmo off entirely.
  if (gizmoMode === 'select') {
    gizmoTargets = [];
    return;
  }

  // Locked objects never get a gizmo, so a stray drag can never move them.
  const targets = transformTargets();
  gizmoTargets = targets;
  if (!targets.length) return;

  if (targets.length === 1) {
    tc.attach(targets[0]);
    tcHelper.visible = true;
    return;
  }

  // Multi: gizmo on an empty pivot at the combined bounding-box center
  const box = new THREE.Box3();
  for (const o of targets) box.union(new THREE.Box3().setFromObject(o));
  if (box.isEmpty()) return;
  const c = box.getCenter(new THREE.Vector3());
  selectionPivot.position.copy(c);
  selectionPivot.rotation.set(0, 0, 0);
  selectionPivot.scale.set(1, 1, 1);
  selectionPivot.updateMatrixWorld(true);
  selectionPivot.visible = true;
  tc.attach(selectionPivot);
  tcHelper.visible = true;
}

/** Refresh UI after an object changed (used by undo/redo). */
function refreshAfter(obj) {
  obj.updateMatrixWorld(true);
  if (isSelected(obj)) {
    updateSelectionHelpers();
    updateDimsFields();
    updateObjectPanel();
    syncSelectionGizmo();
  }
  refreshOutliner();
}

/* ------------------------------------------------------------------ */
/* Hierarchy helpers (groups) + per-object lock                        */
/* ------------------------------------------------------------------ */
const isGroup = (o) => !!o && o.userData?.kind === 'group';

/** Every editor node (groups and objects), depth first — GLB internals are skipped. */
function allNodes(out = [], node = objectsRoot) {
  for (const c of node.children) {
    if (!c.userData?.sid) continue; // only registered editor nodes, not glTF internals
    out.push(c);
    if (isGroup(c)) allNodes(out, c);
  }
  return out;
}
const allObjects = () => allNodes().filter((o) => !isGroup(o));

/** True when `a` is somewhere above `o` in the hierarchy. */
function isAncestor(a, o) {
  for (let p = o?.parent; p; p = p.parent) if (p === a) return true;
  return false;
}

/** A node is locked when it — or any group above it — is locked. */
function isLocked(o) {
  for (let p = o; p && p !== objectsRoot; p = p.parent) if (p.userData?.locked) return true;
  return false;
}

/** The outermost node (direct child of objectsRoot) that contains `o`. */
function topLevelNode(o) {
  let top = null;
  for (let p = o; p && p !== objectsRoot; p = p.parent) if (p.userData?.sid) top = p;
  return top;
}

/** The innermost registered node that contains `o` (the individual object). */
function innerNode(o) {
  for (let p = o; p && p !== objectsRoot; p = p.parent) if (p.userData?.sid) return p;
  return null;
}

/** Visible in the render, i.e. not hidden by itself or by a parent group. */
function isVisibleInScene(o) {
  for (let p = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}

function moveToIndexIn(parent, obj, index) {
  const arr = parent.children;
  const cur = arr.indexOf(obj);
  if (cur < 0) return;
  arr.splice(cur, 1);
  arr.splice(Math.max(0, Math.min(index, arr.length)), 0, obj);
}

/** Re-parent + restore transform + order (used by undo/redo of grouping). */
function restoreNodes(entries) {
  for (const e of entries) {
    if (e.obj.parent !== e.parent) {
      e.obj.parent?.remove(e.obj);
      e.parent.add(e.obj);
    }
    e.obj.position.copy(e.pos);
    e.obj.rotation.copy(e.rot);
    e.obj.scale.copy(e.scale);
    moveToIndexIn(e.parent, e.obj, e.index);
    e.obj.updateMatrixWorld(true);
  }
}

function nodeEntry(obj) {
  return {
    obj,
    parent: obj.parent,
    index: obj.parent.children.indexOf(obj),
    pos: obj.position.clone(),
    rot: obj.rotation.clone(),
    scale: obj.scale.clone(),
  };
}

function uniqueName(base) {
  const names = new Set();
  objectsRoot.traverse((o) => {
    if (o !== objectsRoot && o.userData?.sid) names.add(o.name);
  });
  if (!names.has(base)) return base;
  let i = 1;
  while (names.has(`${base}.${String(i).padStart(3, '0')}`)) i++;
  return `${base}.${String(i).padStart(3, '0')}`;
}

/* ---------------------------- lock -------------------------------- */
function setLocked(obj, v) {
  if (!obj || !obj.userData) return;
  obj.userData.locked = !!v;
  if (isSelected(obj)) {
    syncSelectionGizmo();
    updateSelectionHelpers();
    updateDimsFields();
    updateObjectPanel();
  }
  refreshOutliner();
}

function toggleLock(obj) {
  if (!obj) return;
  const before = !!obj.userData.locked;
  setLocked(obj, !before);
  pushHistory({
    label: `${before ? 'unlock' : 'lock'} ${obj.name}`,
    undo: () => setLocked(obj, before),
    redo: () => setLocked(obj, !before),
  });
}

/** Lock / unlock every selected object in one undo step (L). */
function toggleLockSelection() {
  const targets = selection.filter((o) => o && o.parent);
  if (!targets.length) { toast('Select an object or group to lock', 'warn'); return; }
  const before = targets.map((o) => !!o.userData.locked);
  const lockNow = before.some((v) => !v); // any unlocked -> lock all, else unlock all
  targets.forEach((o) => setLocked(o, lockNow));
  pushHistory({
    label: `${lockNow ? 'lock' : 'unlock'} ${targets.length} object(s)`,
    undo: () => targets.forEach((o, i) => setLocked(o, before[i])),
    redo: () => targets.forEach((o) => setLocked(o, lockNow)),
  });
  toast(
    lockNow
      ? `Locked ${targets.length === 1 ? targets[0].name : `${targets.length} items`} — cannot be moved or deleted`
      : `Unlocked ${targets.length === 1 ? targets[0].name : `${targets.length} items`}`,
    'ok'
  );
}

/* --------------------------- groups ------------------------------- */
const collapsedGroups = new Set(); // sids of collapsed groups in the outliner

/** Deepest parent shared by every node (objectsRoot when they all live at the top). */
function commonParentOf(nodes) {
  const chains = nodes.map((o) => {
    const c = [];
    for (let p = o.parent; p; p = p.parent) c.unshift(p);
    return c;
  });
  let common = chains[0]?.[0] || null;
  for (let i = 1; i < (chains[0]?.length || 0); i++) {
    const cand = chains[0][i];
    if (chains.every((ch) => ch[i] === cand)) common = cand;
    else break;
  }
  return common;
}

/** The 8 corners of a box (used to move a world-space box into a local space). */
function boxCorners(box) {
  const { min, max } = box;
  const out = [];
  for (const x of [min.x, max.x]) for (const y of [min.y, max.y]) for (const z of [min.z, max.z]) out.push(new THREE.Vector3(x, y, z));
  return out;
}

/** Ctrl+G — wrap the selection in a parent group (Photoshop style). */
function groupSelection() {
  if (cannyFrozen || cannyGenerating) return;
  const chosen = selection.filter((o) => o && o.parent && !isLocked(o));
  if (!chosen.length) { toast('Select objects to group (Ctrl+G)', 'warn'); return; }
  // An object already inside another selected node travels with that node.
  const roots = chosen.filter((o) => !chosen.some((p) => p !== o && isAncestor(p, o)));
  const parent = commonParentOf(roots);
  if (!parent || parent === scene) { toast('Cannot group these objects', 'warn'); return; }

  parent.updateMatrixWorld(true);
  const order = roots.slice().sort((a, b) => parent.children.indexOf(a) - parent.children.indexOf(b));
  const idxs = order.map((o) => parent.children.indexOf(o)).filter((i) => i >= 0);
  const insertAt = idxs.length ? Math.min(...idxs) : parent.children.length;

  // Bounds in the parent's space — the new group only gets a position (no rotation / scale),
  // so its local axes stay aligned with the parent and the size readout stays correct.
  const pBox = new THREE.Box3();
  for (const o of order) {
    const wb = new THREE.Box3().setFromObject(o);
    if (wb.isEmpty()) continue;
    for (const c of boxCorners(wb)) pBox.expandByPoint(parent.worldToLocal(c));
  }
  const size = pBox.isEmpty() ? new THREE.Vector3(1, 1, 1) : pBox.getSize(new THREE.Vector3());

  const group = new THREE.Group();
  group.userData.kind = 'group';
  group.userData.sid = newId();
  group.userData.baseMin = [-size.x / 2, -size.y / 2, -size.z / 2];
  group.userData.baseMax = [size.x / 2, size.y / 2, size.z / 2];
  group.name = uniqueName('Group');
  if (!pBox.isEmpty()) group.position.copy(pBox.getCenter(new THREE.Vector3()));

  const before = order.map(nodeEntry);
  parent.add(group);
  moveToIndexIn(parent, group, insertAt);
  group.updateMatrixWorld(true);
  // attach() keeps every child exactly where it is on screen
  for (const o of order) group.attach(o);
  const after = order.map(nodeEntry);
  collapsedGroups.delete(group.userData.sid);

  setSelection([group]);
  pushHistory({
    label: `group ${order.length} object(s)`,
    undo: () => {
      restoreNodes(before);
      parent.remove(group);
      disposeHelper(group);
      setSelection(order.filter((o) => o.parent));
    },
    redo: () => {
      parent.add(group);
      moveToIndexIn(parent, group, insertAt);
      for (const e of after) {
        group.add(e.obj);
        e.obj.position.copy(e.pos);
        e.obj.rotation.copy(e.rot);
        e.obj.scale.copy(e.scale);
        e.obj.updateMatrixWorld(true);
      }
      setSelection([group]);
    },
  });
  toast(`Grouped ${order.length} item(s) into "${group.name}" — Ctrl+Shift+G ungroups`, 'ok');
}

/** Ctrl+Shift+G — dissolve the selected group, keeping the children where they are. */
function ungroupSelection() {
  if (cannyFrozen || cannyGenerating) return;
  const groups = selection.filter((g) => isGroup(g) && g.parent && !isLocked(g));
  if (!groups.length) { toast('Select a group to ungroup (Ctrl+Shift+G)', 'warn'); return; }
  // Only the outermost selected groups: a nested group is carried by its parent.
  const outer = groups.filter((g) => !groups.some((p) => p !== g && isAncestor(p, g)));

  const plans = outer.map((g) => {
    const parent = g.parent;
    const at = parent.children.indexOf(g);
    const kids = g.children.slice();
    return {
      g, parent, at, kids,
      gBefore: { pos: g.position.clone(), rot: g.rotation.clone(), scale: g.scale.clone() },
      kidsBefore: kids.map((c) => ({ pos: c.position.clone(), rot: c.rotation.clone(), scale: c.scale.clone() })),
      kidsAfter: null,
    };
  });

  for (const p of plans) {
    for (const c of p.kids) p.parent.attach(c); // keep world position
    p.parent.remove(p.g);
    disposeHelper(p.g);
    p.kids.forEach((c, i) => moveToIndexIn(p.parent, c, p.at + i));
  }
  for (const p of plans) {
    p.kidsAfter = p.kids.map((c) => ({ pos: c.position.clone(), rot: c.rotation.clone(), scale: c.scale.clone() }));
    p.kids.forEach((c) => c.updateMatrixWorld(true));
  }

  const released = plans.flatMap((p) => p.kids);
  setSelection(released);
  pushHistory({
    label: `ungroup ${outer.length} group(s)`,
    undo: () => {
      for (const p of plans) {
        p.parent.add(p.g);
        moveToIndexIn(p.parent, p.g, p.at);
        p.g.position.copy(p.gBefore.pos);
        p.g.rotation.copy(p.gBefore.rot);
        p.g.scale.copy(p.gBefore.scale);
        p.kids.forEach((c, i) => {
          p.g.add(c);
          c.position.copy(p.kidsBefore[i].pos);
          c.rotation.copy(p.kidsBefore[i].rot);
          c.scale.copy(p.kidsBefore[i].scale);
        });
        p.g.updateMatrixWorld(true);
      }
      setSelection(outer);
    },
    redo: () => {
      for (const p of plans) {
        p.parent.add(p.g);
        moveToIndexIn(p.parent, p.g, p.at);
        p.g.position.copy(p.gBefore.pos);
        p.g.rotation.copy(p.gBefore.rot);
        p.g.scale.copy(p.gBefore.scale);
        p.kids.forEach((c, i) => {
          p.parent.add(c);
          c.position.copy(p.kidsAfter[i].pos);
          c.rotation.copy(p.kidsAfter[i].rot);
          c.scale.copy(p.kidsAfter[i].scale);
          moveToIndexIn(p.parent, c, p.at + i);
        });
        p.parent.remove(p.g);
        p.g.updateMatrixWorld(true);
      }
      setSelection(released.filter((o) => o.parent));
    },
  });
  toast(`Ungrouped ${outer.length} group(s)`, 'ok');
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
    if (o.isMesh && !o.userData.isSplat) { o.castShadow = true; o.receiveShadow = true; }
  });
  obj.position.set(orbit.target.x, -box.min.y, orbit.target.z); // sit on the ground at view centre
  const prevSelection = selection.slice();
  objectsRoot.add(obj);
  select(obj);
  pushHistory({
    label: `add ${obj.name}`,
    undo: () => { objectsRoot.remove(obj); setSelection(prevSelection.filter((o) => o.parent)); },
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
    if (!['glb', 'gltf', 'ply', 'splat'].includes(ext)) { toast(`Unsupported file: ${file.name} (use .glb, .gltf, .ply or .splat)`, 'warn'); continue; }
    if (ext === 'ply' || ext === 'splat') {
      try { await importSplatFile(file, ext); }
      catch (e) { console.error(e); toast(`Splat import failed for ${file.name}: ${e.message || e}`, 'error', 8000); }
      continue;
    }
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

function cloneObjectDeep(src) {
  if (isSplatObj(src)) {
    const st = splatStore.get(src);
    const copy = makeSplatGroup(st.data, src.userData);
    copy.userData.baseMin = src.userData.baseMin.slice();
    copy.userData.baseMax = src.userData.baseMax.slice();
    copy.position.copy(src.position);
    copy.rotation.copy(src.rotation);
    copy.scale.copy(src.scale);
    copy.visible = src.visible;
    copy.userData.sid = newId();
    copy.name = uniqueName(src.name);
    return copy;
  }
  const copy = src.clone(true);
  copy.traverse((o) => {
    if (o.isMesh) o.material = Array.isArray(o.material) ? o.material.map((m) => m.clone()) : o.material.clone();
    // A copied group needs fresh ids for everything inside it, or scenes / selections collide
    if (o !== copy && o.userData?.sid) o.userData.sid = newId();
  });
  copy.userData.sid = newId();
  copy.name = uniqueName(src.name);
  return copy;
}

function duplicateSelected() {
  if (!selection.length) return;
  const sources = selection.filter((o) => o && o.parent && !isLocked(o));
  if (sources.length < selection.length) toast('Locked object(s) skipped — unlock them to duplicate', 'warn');
  if (!sources.length) return;
  const copies = sources.map((src) => {
    const copy = cloneObjectDeep(src);
    const w = getBaseSize(src).x * Math.abs(src.scale.x);
    copy.position.x += w + 0.1;
    src.parent.add(copy); // duplicates stay in the same group as the original
    return copy;
  });
  setSelection(copies);
  pushHistory({
    label: copies.length === 1 ? `duplicate ${sources[0].name}` : `duplicate ${copies.length} objects`,
    undo: () => {
      copies.forEach((c) => c.parent?.remove(c));
      setSelection(sources.filter((o) => o.parent));
    },
    redo: () => {
      copies.forEach((c, i) => { if (!c.parent) sources[i].parent?.add(c); });
      setSelection(copies);
    },
  });
}

function deleteSelected() {
  if (!selection.length) return;
  const targets = selection.filter((o) => o && o.parent && !isLocked(o));
  if (targets.length < selection.length) toast('Locked object(s) skipped — unlock them to delete', 'warn');
  if (!targets.length) return;
  // Deleting a group already removes what is inside it.
  const roots = targets.filter((o) => !targets.some((p) => p !== o && isAncestor(p, o)));
  const items = roots.map(nodeEntry);
  const prev = selection.slice();
  setSelection([]);
  items.forEach(({ obj }) => obj.parent.remove(obj));
  refreshOutliner();
  pushHistory({
    label: items.length === 1 ? `delete ${items[0].obj.name}` : `delete ${items.length} objects`,
    undo: () => {
      items.forEach(({ obj, parent, index }) => {
        parent.add(obj);
        moveToIndexIn(parent, obj, index);
      });
      setSelection(prev);
    },
    redo: () => {
      setSelection([]);
      items.forEach(({ obj }) => obj.parent?.remove(obj));
      refreshOutliner();
    },
  });
}

function setVisible(obj, v) {
  obj.visible = v;
  if (isSelected(obj)) {
    // Drop hidden objs from multi-select gizmo, keep set otherwise
    syncSelectionGizmo();
    updateSelectionHelpers();
  }
  refreshOutliner();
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
/** Hide/show every currently selected object in one undo step. */
function toggleVisibleSelection() {
  const targets = selection.length ? selection.slice() : (selected ? [selected] : []);
  if (!targets.length) return;
  const before = targets.map((o) => o.visible);
  // If any visible → hide all; if all hidden → show all
  const anyVis = before.some(Boolean);
  targets.forEach((o) => setVisible(o, !anyVis));
  pushHistory({
    label: `${anyVis ? 'hide' : 'show'} ${targets.length} object(s)`,
    undo: () => targets.forEach((o, i) => setVisible(o, before[i])),
    redo: () => targets.forEach((o) => setVisible(o, !anyVis)),
  });
}

function renameObject(obj, newName) {
  const oldName = obj.name;
  if (!newName || newName === oldName) return;
  const apply = (n) => { obj.name = n; refreshOutliner(); if (obj === selected) updateObjectPanel(); };
  apply(newName);
  pushHistory({ label: `rename ${oldName}`, undo: () => apply(oldName), redo: () => apply(newName) });
}

/** Replace the whole selection (single click / Esc / after add). */
function setSelection(objs) {
  if (cannyFrozen || cannyGenerating) return; // selection locked during Canny freeze
  const next = [];
  const seen = new Set();
  for (const o of objs || []) {
    if (!o || !o.parent || seen.has(o)) continue;
    seen.add(o);
    next.push(o);
  }
  selection.length = 0;
  selection.push(...next);
  selected = selection.length ? selection[selection.length - 1] : null;
  syncSelectionGizmo();
  updateSelectionHelpers();
  refreshOutliner();
  updateObjectPanel();
  updateDimsFields();
  updateSelectionButtons();
}

/** Single-select (click without Ctrl). */
function select(obj) {
  setSelection(obj ? [obj] : []);
}

/** Ctrl/Cmd click: toggle membership; becomes primary if added. */
function toggleSelect(obj) {
  if (!obj) return;
  if (isSelected(obj)) {
    setSelection(selection.filter((o) => o !== obj));
  } else {
    setSelection([...selection, obj]);
  }
}

/* ------------------------------------------------------------------ */
/* Outliner                                                            */
/* ------------------------------------------------------------------ */
function updateSelectionButtons() {
  const has = selection.length > 0;
  for (const id of ['btnDup', 'btnDel', 'btnGroup']) {
    const b = $(id);
    if (b) b.disabled = !has;
  }
  const un = $('btnUngroup');
  if (un) un.disabled = !selection.some((o) => isGroup(o));
}

function refreshOutliner() {
  const ul = $('outliner');
  ul.innerHTML = '';
  const nodes = allNodes();
  const objectTotal = nodes.filter((o) => !isGroup(o)).length;
  $('objCount').textContent = objectTotal;
  if (!objectsRoot.children.length) {
    const li = document.createElement('li');
    li.className = 'placeholder';
    li.textContent = 'Add a primitive or import a GLB / splat';
    ul.appendChild(li);
  }

  const render = (node, depth) => {
    const group = isGroup(node);
    const ownLocked = !!node.userData.locked;
    const locked = isLocked(node);
    const collapsed = group && collapsedGroups.has(node.userData.sid);

    const li = document.createElement('li');
    li.style.paddingLeft = `${8 + depth * 13}px`;
    if (group) li.classList.add('group-row');
    if (isSelected(node)) li.classList.add('selected');
    if (node === selected && selection.length > 1) li.classList.add('primary');
    if (!node.visible) li.classList.add('hidden-obj');
    if (locked) li.classList.add('locked-obj');
    // Type column of the Scene Explorer (see scene-composer.css)
    const kind = node.userData.kind;
    li.dataset.type =
      kind === 'group'
        ? 'Group'
        : kind === 'glb'
          ? 'Mesh'
          : kind === 'splat'
            ? 'Splat'
            : node.userData.primType
              ? node.userData.primType[0].toUpperCase() + node.userData.primType.slice(1)
              : 'Mesh';

    // Column 3 of the row: collapse triangle for groups, type icon for objects
    // (Figma: eye 8 · lock 36 · icon 64 · name 92 · type right-aligned).
    let marker;
    if (group) {
      const twist = document.createElement('button');
      twist.type = 'button';
      twist.className = 'twist';
      twist.textContent = collapsed ? '▸' : '▾';
      twist.title = collapsed ? 'Expand group' : 'Collapse group';
      twist.addEventListener('click', (e) => {
        e.stopPropagation();
        const sid = node.userData.sid;
        if (collapsedGroups.has(sid)) collapsedGroups.delete(sid);
        else collapsedGroups.add(sid);
        refreshOutliner();
      });
      marker = twist;
    } else {
      const KIND_ICONS = {
        box: 'i-box', sphere: 'i-sphere', cylinder: 'i-cylinder',
        cone: 'i-cone', plane: 'i-plane', glb: 'i-cube', splat: 'i-grid',
      };
      const iconId = KIND_ICONS[kind] || KIND_ICONS[node.userData.primType] || 'i-cube';
      const kindIcon = document.createElement('span');
      kindIcon.className = 'kind';
      kindIcon.setAttribute('aria-hidden', 'true');
      kindIcon.innerHTML = `<svg class="sc-i" viewBox="0 0 20 20"><use href="#${iconId}"></use></svg>`;
      marker = kindIcon;
    }

    const eye = document.createElement('button');
    eye.type = 'button';
    eye.className = 'eye' + (node.visible ? '' : ' off');
    eye.title = node.visible ? 'Hide (H)' : 'Show (H)';
    eye.innerHTML = `<svg class="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-eye"></use></svg>`;
    eye.addEventListener('click', (e) => { e.stopPropagation(); toggleVisible(node); });

    const nm = document.createElement('span');
    nm.className = 'nm';
    nm.textContent = node.name;
    nm.title = 'Double-click to rename · Ctrl+click multi-select';
    nm.addEventListener('dblclick', (e) => { e.stopPropagation(); startRename(nm, node); });

    const lock = document.createElement('button');
    lock.type = 'button';
    lock.className = 'lock' + (ownLocked ? ' on' : '') + (!ownLocked && locked ? ' inherited' : '');
    lock.innerHTML = `<svg class="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-lock"></use></svg>`;
    lock.title = ownLocked
      ? `Unlock this ${group ? 'group' : 'object'} (L)`
      : locked
        ? `Locked by a parent group — click to lock this ${group ? 'group' : 'object'} as well (L)`
        : `Lock this ${group ? 'group' : 'object'} — no move / rotate / scale / delete (L)`;
    lock.addEventListener('click', (e) => { e.stopPropagation(); toggleLock(node); });

    li.append(eye, lock, marker, nm);
    li.addEventListener('click', (e) => {
      if (e.ctrlKey || e.metaKey) toggleSelect(node);
      else select(node);
    });
    ul.appendChild(li);

    if (group && !collapsed) node.children.forEach((c) => render(c, depth + 1));
  };

  objectsRoot.children.forEach((o) => render(o, 0));

  wake(250); // the outliner changed because the scene changed -> redraw
  updateSceneBounds();
  updateSelectionButtons();
  const countEl = $('objCount');
  if (countEl && selection.length > 1) {
    countEl.textContent = `${objectTotal} · ${selection.length} sel`;
  }
}

function startRename(nm, obj) {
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
  if ($('objLock')) {
    $('objLock').disabled = !has;
    $('objLock').checked = has && !!selected.userData.locked;
  }
  const splat = has && isSplatObj(selected);
  if ($('matControls')) $('matControls').hidden = splat;
  if ($('splatControls')) $('splatControls').hidden = !splat;
  if (!has) { $('objName').value = ''; return; }
  setVal($('objName'), selected.name);
  if (splat) {
    const sz = +selected.userData.splatSize || 1, op = selected.userData.splatOpacity ?? 1;
    $('splatSize').value = sz; $('splatSizeVal').textContent = sz.toFixed(2) + '×';
    $('splatOpacity').value = op; $('splatOpacityVal').textContent = Math.round(op * 100) + '%';
    const d = splatStore.get(selected)?.data;
    $('splatInfo').textContent = d ? `${d.n.toLocaleString()} splats · ${d.kind}` : '—';
    return;
  }
  const m = firstMaterial(selected);
  if (m?.color) $('matColor').value = `#${m.color.getHexString()}`;
  if (typeof m?.roughness === 'number') { $('matRough').value = m.roughness; $('matRoughVal').textContent = m.roughness.toFixed(2); }
  if (typeof m?.metalness === 'number') { $('matMetal').value = m.metalness; $('matMetalVal').textContent = m.metalness.toFixed(2); }
}

on($('objName'), 'change', () => {
  if (selected && $('objName').value.trim()) renameObject(selected, $('objName').value.trim());
});

/* Per-object / per-group lock (Object tab checkbox) */
on($('objLock'), 'change', () => {
  if (!selected) return;
  const want = $('objLock').checked;
  if (want === !!selected.userData.locked) return;
  toggleLock(selected);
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

/* Splat look (size / opacity): live on 'input', one undo step on 'change' */
let splatBefore = null;
function bindSplatSlider(id, key, label) {
  on($(id), 'input', () => {
    if (!selected || !isSplatObj(selected)) return;
    if (!splatBefore) splatBefore = { obj: selected, size: selected.userData.splatSize, opacity: selected.userData.splatOpacity };
    const v = parseFloat($(id).value);
    selected.userData[key] = v;
    $(id + 'Val').textContent = label(v);
    applySplatLook(selected);
  });
  on($(id), 'change', () => {
    if (!splatBefore) return;
    const { obj, size, opacity } = splatBefore;
    splatBefore = null;
    const after = { size: obj.userData.splatSize, opacity: obj.userData.splatOpacity };
    const set = (v) => { obj.userData.splatSize = v.size; obj.userData.splatOpacity = v.opacity; applySplatLook(obj); if (obj === selected) updateObjectPanel(); };
    pushHistory({ label: `splat look ${obj.name}`, undo: () => set({ size, opacity }), redo: () => set(after) });
  });
}
if ($('splatSize')) bindSplatSlider('splatSize', 'splatSize', (v) => v.toFixed(2) + '×');
if ($('splatOpacity')) bindSplatSlider('splatOpacity', 'splatOpacity', (v) => Math.round(v * 100) + '%');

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
  const multi = selection.length > 1;
  const has = !!selected;
  const locked = has && isLocked(selected);
  $('dimsEmpty').hidden = has;
  $('btnResetScale').disabled = $('btnGround').disabled = !has || locked;
  // Size only makes sense for a single primary object
  if (!has) {
    allDimInputs.forEach((el) => { el.disabled = true; el.value = ''; });
    updateSceneBounds();
    return;
  }
  const base = getBaseSize(selected);
  for (const ax of ['x', 'y', 'z']) {
    const flat = base[ax] < EPS;
    SIZE[ax].disabled = multi || flat || locked; // multi-select: size edits target primary only
    if (multi) {
      // Show primary's values; POS/ROT apply as DELTA to the whole set when typed
      SIZE[ax].disabled = true;
      setVal(SIZE[ax], '—');
    } else {
      SIZE[ax].disabled = flat || locked;
      setVal(SIZE[ax], flat ? '0' : fmt(base[ax] * Math.abs(selected.scale[ax]) * 1000));
    }
    POS[ax].disabled = ROT[ax].disabled = locked;
    setVal(POS[ax], fmt(selected.position[ax] * 1000));
    setVal(ROT[ax], fmt(THREE.MathUtils.radToDeg(selected.rotation[ax])));
  }
  updateSceneBounds();
}

function afterEdit() {
  if (!selection.length) return;
  selection.forEach((o) => o.updateMatrixWorld(true));
  updateSelectionHelpers();
  if (selection.length > 1) syncSelectionGizmo();
  updateDimsFields();
}

const readNum = (el) => {
  const v = parseFloat(String(el.value).replace(',', '.'));
  return Number.isFinite(v) ? v : null;
};

/** Smoothly tweens one object's transform, then records undo. */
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
    if (isSelected(obj)) afterEdit(); else obj.updateMatrixWorld(true);
  }, () => {
    const after = { pos: toPos.clone(), rot: toRot.clone(), scale: toScale.clone() };
    pushHistory({
      label: `edit ${obj.name}`,
      undo: () => { obj.position.copy(before.pos); obj.rotation.copy(before.rot); obj.scale.copy(before.scale); refreshAfter(obj); },
      redo: () => { obj.position.copy(after.pos); obj.rotation.copy(after.rot); obj.scale.copy(after.scale); refreshAfter(obj); },
    });
    if (selection.length > 1) syncSelectionGizmo();
  });
}

/**
 * Apply a relative transform delta to EVERY selected object (multi-select Dimensions).
 * POS field set to absolute mm for primary → other objects get the same mm delta.
 * ROT field set to absolute degrees for primary → others get the same degree delta.
 */
function animateSelectionDelta(kind, ax, absoluteValue) {
  if (!selection.length || !selected) return;
  const items = selection.slice();
  const before = items.map((o) => ({
    obj: o,
    pos: o.position.clone(),
    rot: o.rotation.clone(),
    scale: o.scale.clone(),
  }));

  let dPos = 0, dRot = 0;
  if (kind === 'pos') {
    // absoluteValue is metres for primary; delta = new - old
    dPos = absoluteValue - selected.position[ax];
  } else if (kind === 'rot') {
    // absoluteValue is radians for primary
    dRot = absoluteValue - selected.rotation[ax];
  }

  const afterTargets = items.map((o) => {
    const pos = o.position.clone();
    const rot = o.rotation.clone();
    const scale = o.scale.clone();
    if (kind === 'pos') pos[ax] += dPos;
    if (kind === 'rot') rot[ax] += dRot;
    return { obj: o, pos, rot, scale };
  });

  // simultaneous tween keyed by a shared id
  const key = `multi-dim-${Date.now()}`;
  const duration = 280;
  const froms = before.map((b) => ({
    pos: b.pos.clone(), rot: b.rot.clone(), scale: b.scale.clone(),
  }));
  tween(key, duration, (t) => {
    afterTargets.forEach((tg, i) => {
      const f = froms[i];
      tg.obj.position.lerpVectors(f.pos, tg.pos, t);
      tg.obj.scale.lerpVectors(f.scale, tg.scale, t);
      tg.obj.rotation.set(
        THREE.MathUtils.lerp(f.rot.x, tg.rot.x, t),
        THREE.MathUtils.lerp(f.rot.y, tg.rot.y, t),
        THREE.MathUtils.lerp(f.rot.z, tg.rot.z, t)
      );
      tg.obj.updateMatrixWorld(true);
    });
    updateSelectionHelpers();
    updateDimsFields();
  }, () => {
    pushHistory({
      label: `edit ${items.length} objects (${kind}${ax.toUpperCase()})`,
      undo: () => {
        before.forEach((b) => {
          b.obj.position.copy(b.pos); b.obj.rotation.copy(b.rot); b.obj.scale.copy(b.scale);
          b.obj.updateMatrixWorld(true);
        });
        syncSelectionGizmo(); updateSelectionHelpers(); updateDimsFields();
      },
      redo: () => {
        afterTargets.forEach((tg) => {
          tg.obj.position.copy(tg.pos); tg.obj.rotation.copy(tg.rot); tg.obj.scale.copy(tg.scale);
          tg.obj.updateMatrixWorld(true);
        });
        syncSelectionGizmo(); updateSelectionHelpers(); updateDimsFields();
      },
    });
    syncSelectionGizmo();
  });
}

for (const ax of ['x', 'y', 'z']) {
  on(SIZE[ax], 'change', () => {
    if (!selected || isLocked(selected) || selection.length > 1) return updateDimsFields(); // size = primary only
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
    if (!selected || isLocked(selected) || mm === null) return updateDimsFields();
    const metres = mm / 1000;
    if (selection.length > 1) {
      // Same delta applied to every selected object (keeps relative layout)
      animateSelectionDelta('pos', ax, metres);
    } else {
      const targetPos = selected.position.clone();
      targetPos[ax] = metres;
      animateTransform(selected, { pos: targetPos });
    }
  });
  on(ROT[ax], 'change', () => {
    const deg = readNum(ROT[ax]);
    if (!selected || isLocked(selected) || deg === null) return updateDimsFields();
    const rad = THREE.MathUtils.degToRad(deg);
    if (selection.length > 1) {
      // Same rotation delta on every selected object
      animateSelectionDelta('rot', ax, rad);
    } else {
      const targetRot = selected.rotation.clone();
      targetRot[ax] = rad;
      animateTransform(selected, { rot: targetRot });
    }
  });
}
allDimInputs.forEach((el) => on(el, 'keydown', (e) => { if (e.key === 'Enter') el.blur(); }));

on($('btnResetScale'), 'click', () => {
  if (!selected) return;
  if (isLocked(selected)) { toast('Object is locked — unlock it first (L)', 'warn'); return; }
  if (selection.length > 1) {
    // reset scale on all selected
    selection.filter((o) => !isLocked(o)).forEach((o) => animateTransform(o, { scale: new THREE.Vector3(1, 1, 1) }));
  } else {
    animateTransform(selected, { scale: new THREE.Vector3(1, 1, 1) });
  }
});
on($('btnGround'), 'click', () => {
  if (!selection.length) return;
  // Drop each selected object onto the ground independently
  const items = selection.filter((o) => !isLocked(o));
  if (!items.length) { toast('Object is locked — unlock it first (L)', 'warn'); return; }
  items.forEach((obj) => {
    obj.updateMatrixWorld(true);
    const b = new THREE.Box3().setFromObject(obj);
    if (b.isEmpty()) return;
    const targetPos = obj.position.clone();
    targetPos.y -= b.min.y;
    animateTransform(obj, { pos: targetPos });
  });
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
  animateCamera(targetPos, t, 400); // keep the current lens
}
function focusSelected() {
  if (!selection.length) return setView('persp');
  const box = selection.length > 1 ? selectionBox() : new THREE.Box3().setFromObject(selected);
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
// scene = { id, name, cam: { position, target, focal, fov }, vis?: { [objectSid]: boolean }, env?: { sunAz, sun, ambient, shadows } }
let scenes = [];
let activeSceneId = null;
let menuSceneId = null;
let playing = false;
let playToken = 0;

const cloneScenes = (arr) => JSON.parse(JSON.stringify(arr));
const sceneById = (id) => scenes.find((s) => s.id === id) || null;
/** Lens of a saved scene — new files store `focal`, older ones only `fov`. */
const sceneFocalOf = (s) => clampFocal(s.cam?.focal || fovToFocal(s.cam?.fov));

function nextSceneName() {
  const names = new Set(scenes.map((s) => s.name));
  let i = scenes.length + 1;
  while (names.has(`Scene ${i}`)) i++;
  return `Scene ${i}`;
}

function captureView() {
  const data = {
    cam: { position: camera.position.toArray(), target: orbit.target.toArray(), focal: +settings.focal, fov: camera.fov },
  };
  if (settings.sceneSaveVis) {
    data.vis = {};
    for (const o of allNodes()) if (o.userData.sid) data.vis[o.userData.sid] = o.visible;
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
  for (const o of allNodes()) {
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
  const focal = sceneFocalOf(s);
  settings.focal = focal;
  saveSettings();
  syncFocalUI(); // lens slider + readout follow the scene while the view flies
  return new Promise((resolve) => {
    animateCamera(
      new THREE.Vector3().fromArray(s.cam.position),
      new THREE.Vector3().fromArray(s.cam.target),
      durationMs,
      focalToFov(focal),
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
    vis: allNodes().map((o) => [o, o.visible]),
    env: { sunAz: settings.sunAz, sun: settings.sun, ambient: settings.ambient, shadows: settings.shadows, focal: settings.focal },
    active: activeSceneId,
  };
  try {
    for (let i = 0; i < scenes.length; i++) {
      const s = scenes[i];
      cancelTween('camera');
      cancelTween('env');
      if (s.vis) for (const o of allNodes()) { const v = s.vis[o.userData.sid]; if (typeof v === 'boolean') o.visible = v; }
      if (s.env) { Object.assign(settings, { sunAz: s.env.sunAz, sun: s.env.sun, ambient: s.env.ambient, shadows: s.env.shadows }); applySettings(); }
      // the lens goes on AFTER applySettings() so it isn't snapped back to the current one
      const focal = sceneFocalOf(s);
      settings.focal = focal;
      camera.position.fromArray(s.cam.position);
      orbit.target.fromArray(s.cam.target);
      camera.fov = focalToFov(focal);
      camera.updateProjectionMatrix();
      orbit.update();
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
/**
 * Renders exactly the area inside the frame guide at the chosen resolution.
 * options.forceShaded — temporarily render shaded (used as OpenCV Canny source).
 * Default: same display mode as the live viewport.
 */
async function captureCanvas(options = {}) {
  const forceShaded = !!options.forceShaded;
  const vw = viewport.clientWidth || 1, vh = viewport.clientHeight || 1;
  const fr = frameRect(vw, vh);
  const { w, h } = shotPixelSize();

  const prevPR = renderer.getPixelRatio();
  const prevSize = renderer.getSize(new THREE.Vector2());
  const prevAspect = camera.aspect;
  const prevMode = settings.displayMode;

  // crop the view to the frame guide (same framing you see on screen)
  camera.aspect = vw / vh;
  camera.setViewOffset(vw, vh, fr.x, fr.y, fr.w, fr.h);
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(1);
  renderer.setSize(w, h, false);
  if (forceShaded) settings.displayMode = 'shaded';
  renderDisplay(camera, { cleanShot: true });
  if (forceShaded) settings.displayMode = prevMode;

  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const ctx = out.getContext('2d');
  ctx.drawImage(renderer.domElement, 0, 0);
  // Dimension overlays only on true shaded shots (not canny / not opencv source)
  if (settings.dimsInShot && selected && !isFreezeMode() && !forceShaded) {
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

/* ------------------------------------------------------------------ */
/* Canny freeze — LOCAL OpenCV npm package (no CDN).                   */
/* Falls back to pure-JS edges if the local WASM fails to init.        */
/* ------------------------------------------------------------------ */

/** Wait until Emscripten runtime exposes cv.Mat (with hard timeout). */
function waitForCvRuntime(cv, timeoutMs = 12000) {
  return new Promise((resolve, reject) => {
    if (!cv) return reject(new Error('cv missing'));
    if (typeof cv.Mat === 'function') return resolve(cv);
    let done = false;
    const finish = (ok, err) => {
      if (done) return;
      done = true;
      clearTimeout(t);
      ok ? resolve(cv) : reject(err || new Error('OpenCV init failed'));
    };
    const t = setTimeout(() => finish(false, new Error('OpenCV init timeout')), timeoutMs);
    try {
      const prev = cv.onRuntimeInitialized;
      cv.onRuntimeInitialized = () => {
        try { if (typeof prev === 'function') prev(); } catch {}
        // small delay: Mat sometimes appears a tick after the callback
        setTimeout(() => {
          if (typeof cv.Mat === 'function') finish(true);
          else finish(false, new Error('OpenCV Mat missing after init'));
        }, 0);
      };
    } catch (e) {
      finish(false, e);
    }
    // Poll too — some builds never fire onRuntimeInitialized if already ready
    const poll = setInterval(() => {
      if (typeof cv.Mat === 'function') {
        clearInterval(poll);
        finish(true);
      }
    }, 50);
    setTimeout(() => clearInterval(poll), timeoutMs + 50);
  });
}

/**
 * Load OpenCV from the local node_modules bundle (served by Next.js webpack).
 * No network / CDN. Times out → caller uses pure-JS Canny.
 */
function loadOpenCV() {
  if (typeof window !== 'undefined' && window.cv && typeof window.cv.Mat === 'function') {
    return Promise.resolve(window.cv);
  }
  if (cvReady) return cvReady;

  cvReady = (async () => {
    // Dynamic import — heavy ~8–10 MB chunk, only when user clicks Canny
    const mod = await import('@techstark/opencv-js');
    let cv = mod && (mod.default || mod);
    // Some builds export a Promise
    if (cv && typeof cv.then === 'function') cv = await cv;
    if (!cv) throw new Error('OpenCV module empty');
    window.cv = cv;
    await waitForCvRuntime(cv, 12000);
    return cv;
  })().catch((e) => {
    cvReady = null;
    throw e;
  });

  return cvReady;
}

/**
 * Classic OpenCV Canny → black background + white edges on a canvas.
 * Tuned for furniture / room stills (thin clean lines).
 */
function openCvCannyCanvas(cv, srcCanvas) {
  const w = srcCanvas.width;
  const h = srcCanvas.height;
  const src = cv.imread(srcCanvas);
  const gray = new cv.Mat();
  const blur = new cv.Mat();
  const edges = new cv.Mat();
  const rgba = new cv.Mat();
  try {
    cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, blur, new cv.Size(3, 3), 0, 0, cv.BORDER_DEFAULT);
    cv.Canny(blur, edges, 40, 120, 3, false);
    cv.cvtColor(edges, rgba, cv.COLOR_GRAY2RGBA);
    const out = document.createElement('canvas');
    out.width = w;
    out.height = h;
    cv.imshow(out, rgba);
    return out;
  } finally {
    src.delete(); gray.delete(); blur.delete(); edges.delete(); rgba.delete();
  }
}

/**
 * Pure-JS Canny-style edges (no WASM). Used when every OpenCV CDN fails.
 * Grayscale → blur → Sobel magnitude → threshold → white on black.
 */
/**
 * Local pure-JS Canny-style edges (no WASM).
 * — light blur keeps small furniture detail
 * — non-max suppression → true thin 1px lines
 * — double-threshold + hysteresis → precise continuous edges
 */
function jsCannyCanvas(srcCanvas) {
  const w = srcCanvas.width;
  const h = srcCanvas.height;
  const sctx = srcCanvas.getContext('2d', { willReadFrequently: true });
  const src = sctx.getImageData(0, 0, w, h);
  const n = w * h;
  const gray = new Float32Array(n);
  const sm = new Float32Array(n);
  const mag = new Float32Array(n);
  const gxA = new Float32Array(n);
  const gyA = new Float32Array(n);
  // 0=none, 1=weak, 2=strong (after NMS)
  const edge = new Uint8Array(n);

  // 1) Luma
  for (let i = 0, p = 0; i < n; i++, p += 4) {
    gray[i] = 0.299 * src.data[p] + 0.587 * src.data[p + 1] + 0.114 * src.data[p + 2];
  }

  // 2) Light Gaussian 3x3 (sigma≈0.8) — less smear than box blur → more detail
  // kernel: 1 2 1 / 2 4 2 / 1 2 1  (÷16)
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      sm[i] = (
        gray[i - w - 1] + 2 * gray[i - w] + gray[i - w + 1] +
        2 * gray[i - 1] + 4 * gray[i] + 2 * gray[i + 1] +
        gray[i + w - 1] + 2 * gray[i + w] + gray[i + w + 1]
      ) * 0.0625;
    }
  }
  // copy borders
  for (let x = 0; x < w; x++) { sm[x] = gray[x]; sm[(h - 1) * w + x] = gray[(h - 1) * w + x]; }
  for (let y = 0; y < h; y++) { sm[y * w] = gray[y * w]; sm[y * w + w - 1] = gray[y * w + w - 1]; }

  // 3) Sobel gradients
  let maxM = 1e-6;
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const gx =
        -sm[i - w - 1] + sm[i - w + 1]
        - 2 * sm[i - 1] + 2 * sm[i + 1]
        - sm[i + w - 1] + sm[i + w + 1];
      const gy =
        -sm[i - w - 1] - 2 * sm[i - w] - sm[i - w + 1]
        + sm[i + w - 1] + 2 * sm[i + w] + sm[i + w + 1];
      gxA[i] = gx;
      gyA[i] = gy;
      const m = Math.hypot(gx, gy);
      mag[i] = m;
      if (m > maxM) maxM = m;
    }
  }

  // 4) Non-maximum suppression — keep only the local peak along the gradient → thin lines
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      const m = mag[i];
      if (m < 1e-6) continue;
      const gx = gxA[i], gy = gyA[i];
      const ax = Math.abs(gx), ay = Math.abs(gy);
      // Quantize direction to 0° / 45° / 90° / 135°
      let m1, m2;
      if (ax > ay * 2.414) {
        // ~0° horizontal gradient → compare left/right
        m1 = mag[i - 1]; m2 = mag[i + 1];
      } else if (ay > ax * 2.414) {
        // ~90° vertical gradient → compare up/down
        m1 = mag[i - w]; m2 = mag[i + w];
      } else if ((gx > 0 && gy > 0) || (gx < 0 && gy < 0)) {
        // ~45°
        m1 = mag[i - w + 1]; m2 = mag[i + w - 1];
      } else {
        // ~135°
        m1 = mag[i - w - 1]; m2 = mag[i + w + 1];
      }
      // strict peak (thin); tiny epsilon avoids dropping plateaus entirely
      if (m >= m1 - 1e-4 && m >= m2 - 1e-4) edge[i] = 1; // candidate
    }
  }

  // 5) Double threshold — lower lo pulls more interior detail (panels, pillows, plant)
  //    hi stays moderate so walls don't explode into noise
  const hi = maxM * 0.10;
  const lo = maxM * 0.04;
  for (let i = 0; i < n; i++) {
    if (!edge[i]) continue;
    const m = mag[i];
    if (m >= hi) edge[i] = 2;      // strong
    else if (m >= lo) edge[i] = 1; // weak
    else edge[i] = 0;
  }

  // 6) Hysteresis — keep weak edges that connect to strong (precise continuous lines)
  const stack = [];
  for (let i = 0; i < n; i++) if (edge[i] === 2) stack.push(i);
  while (stack.length) {
    const i = stack.pop();
    const x = i % w, y = (i / w) | 0;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const xx = x + dx, yy = y + dy;
        if (xx < 1 || yy < 1 || xx >= w - 1 || yy >= h - 1) continue;
        const j = yy * w + xx;
        if (edge[j] === 1) {
          edge[j] = 2;
          stack.push(j);
        }
      }
    }
  }

  // 7) Render strong edges only → pure white on black (1px thin)
  const out = document.createElement('canvas');
  out.width = w;
  out.height = h;
  const octx = out.getContext('2d');
  const img = octx.createImageData(w, h);
  const d = img.data;
  for (let i = 0; i < n; i++) {
    const v = edge[i] === 2 ? 255 : 0;
    const p = i * 4;
    d[p] = d[p + 1] = d[p + 2] = v;
    d[p + 3] = 255;
  }
  octx.putImageData(img, 0, 0);
  return out;
}

/** Race a promise against a timeout (rejects on timeout). */
function withTimeout(promise, ms, label = 'timeout') {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(label)), ms);
    promise.then(
      (v) => { clearTimeout(t); resolve(v); },
      (e) => { clearTimeout(t); reject(e); }
    );
  });
}

/**
 * Best available Canny. Prefer LOCAL OpenCV npm package; if it hangs/fails
 * within ~8s, use pure-JS edges so the UI never freezes on "Loading…".
 */
async function makeCannyCanvas(srcCanvas) {
  try {
    const cv = await withTimeout(loadOpenCV(), 8000, 'OpenCV load timeout');
    return openCvCannyCanvas(cv, srcCanvas);
  } catch (e) {
    console.warn('OpenCV unavailable — pure-JS Canny fallback', e);
    toast('Using built-in edge detect (local OpenCV not ready)', 'warn', 3500);
    return jsCannyCanvas(srcCanvas);
  }
}

async function canvasToPngBlob(c) {
  return new Promise((res, rej) => c.toBlob((b) => (b ? res(b) : rej(new Error('PNG encode failed'))), 'image/png'));
}

/**
 * Screenshot / Weavy PNG.
 * Canny mode → shaded capture + OpenCV.js Canny (lazy). Falls back to GPU canny if OpenCV fails.
 * Shaded mode → plain shaded capture.
 */
async function capturePngBlob() {
  // Frozen Canny / Depth → exact same still shown in the viewport (export aspect crop)
  if (cannyFrozen && cannyFreezeBlob) {
    return cannyFreezeBlob;
  }
  if (isFreezeMode() && cannyFreezeEl && !cannyFreezeEl.hidden && cannyFreezeEl.width > 0) {
    // Prefer the crop blob; freeze el is letterboxed so avoid exporting black bars
    return canvasToPngBlob(cannyFreezeEl);
  }
  // Shaded (or not yet frozen): normal capture
  return canvasToPngBlob(await captureCanvas());
}

async function saveScreenshot() {
  try {
    if (cannyGenerating) { toast('Wait for freeze to finish…', 'warn'); return; }
    const blob = await capturePngBlob();
    const s = sceneById(activeSceneId);
    downloadBlob(blob, s ? `${safeName()}_${cleanFile(s.name) || 'scene'}.png` : `${safeName()}.png`);
    const label = isDepth() ? 'Depth freeze' : isCanny() ? 'Canny freeze' : null;
    toast(label ? `Screenshot saved (${label})` : 'Screenshot saved as PNG', 'ok');
  } catch (e) { toast(`Screenshot failed: ${e.message}`, 'error'); }
}

/** Builds the scene GLB (metres) as an ArrayBuffer. */
function buildGLB() {
  // Gaussian splats can't be stored as glTF meshes -> hide them during export (they are saved separately in the project .zip)
  const hidden = allNodes().filter((o) => isSplatObj(o) && isVisibleInScene(o));
  hidden.forEach((o) => { o.visible = false; });
  const restore = () => hidden.forEach((o) => { o.visible = true; });
  return new Promise((resolve, reject) => {
    if (!allObjects().some((o) => isVisibleInScene(o))) { restore(); reject(new Error('Only splats visible — GLB skipped')); return; }
    new GLTFExporter().parse(objectsRoot, (r) => { restore(); resolve(r); }, (e) => { restore(); reject(e); }, { binary: true, onlyVisible: true });
  });
}

async function exportGLB() {
  if (!allObjects().some((o) => isVisibleInScene(o) && !isSplatObj(o))) { toast('Nothing to export — splats are not included in GLB (use Save Project)', 'warn', 6000); return; }
  try {
    if (allObjects().some((o) => isVisibleInScene(o) && isSplatObj(o))) toast('Note: Gaussian splats are not included in the GLB', 'warn', 4000);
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
  const base = {
    kind: obj.userData.kind || 'primitive',
    sid: obj.userData.sid,
    name: obj.name,
    visible: obj.visible,
    locked: !!obj.userData.locked,
    position: obj.position.toArray(),
    rotation: [obj.rotation.x, obj.rotation.y, obj.rotation.z],
    scale: obj.scale.toArray(),
  };
  if (isGroup(obj)) {
    // Group: parent row + children, like a Photoshop layer group
    base.kind = 'group';
    base.baseMin = obj.userData.baseMin || null;
    base.baseMax = obj.userData.baseMax || null;
    base.children = obj.children.map(serializeObject);
    return base;
  }
  const kind = base.kind;
  const m = firstMaterial(obj);
  base.material = m && m.color ? { color: `#${m.color.getHexString()}`, roughness: m.roughness, metalness: m.metalness } : null;
  if (kind === 'glb') {
    base.glbDataURL = obj.userData.glbDataURL;
    base.importUnits = obj.userData.importUnits || 'm';
  } else if (kind === 'splat') {
    const d = splatStore.get(obj)?.data;
    base.material = null;
    base.splatFile = d ? `splat_${d.id}.${d.ext}` : null;
    base.splatSourceName = d?.fileName || '';
    base.importUnits = obj.userData.importUnits || 'm';
    base.splatUp = obj.userData.splatUp || 'ydown';
    base.splatSize = +obj.userData.splatSize || 1;
    base.splatOpacity = obj.userData.splatOpacity ?? 1;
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
    view: { position: camera.position.toArray(), target: orbit.target.toArray(), fov: camera.fov, focal: +settings.focal },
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
    // original splat files go into the zip next to the json (duplicates share one file)
    const splatFiles = new Map();
    for (const o of allNodes()) {
      const d = isSplatObj(o) ? splatStore.get(o)?.data : null;
      if (d && !splatFiles.has(d.id)) splatFiles.set(d.id, { name: `splat_${d.id}.${d.ext}`, data: d.bytes });
    }
    files.push(...splatFiles.values());
    let glbNote = '';
    if (allObjects().some((o) => isVisibleInScene(o) && !isSplatObj(o))) {
      try {
        files.push({ name: `${name}.glb`, data: new Uint8Array(await buildGLB()) });
      } catch (e) {
        console.error(e);
        glbNote = ' (GLB export failed — JSON only)';
      }
    } else if (!splatFiles.size) {
      glbNote = ' (no visible objects — JSON only)';
    }
    downloadBlob(makeZip(files), `${name}.zip`);
    toast(`Saved ${name}.zip → ${files.map((f) => f.name).join(' + ')}${glbNote}`, glbNote ? 'warn' : 'ok', 6000);
    notifyProject(name, true); // saved: the title drops its * and shows the project name
  } catch (e) {
    console.error(e);
    toast(`Save failed: ${e.message || e}`, 'error');
  }
}

/** Rebuilds one scene node from its serialized form and adds it to `parent` (no history entry). */
async function rebuildObject(od, entries = null, splatCache = new Map(), parent = objectsRoot) {
  if (od.kind === 'camera') return null; // camera objects were removed from the editor

  if (od.kind === 'group') {
    const g = new THREE.Group();
    g.userData.kind = 'group';
    g.userData.sid = od.sid || newId();
    g.userData.locked = !!od.locked;
    g.name = uniqueName(od.name || 'Group');
    g.position.fromArray(od.position || [0, 0, 0]);
    g.rotation.set(...(od.rotation || [0, 0, 0]));
    g.scale.fromArray(od.scale || [1, 1, 1]);
    g.visible = od.visible !== false;
    parent.add(g);
    for (const cd of od.children || []) {
      try { await rebuildObject(cd, entries, splatCache, g); }
      catch (err) { console.error(err); toast(`Could not restore "${cd.name}": ${err.message || err}`, 'warn', 6000); }
    }
    if (od.baseMin && od.baseMax) {
      g.userData.baseMin = od.baseMin;
      g.userData.baseMax = od.baseMax;
    } else {
      g.updateMatrixWorld(true);
      const size = new THREE.Box3().setFromObject(g).getSize(new THREE.Vector3());
      if (!Number.isFinite(size.x) || size.length() === 0) size.set(1, 1, 1);
      g.userData.baseMin = [-size.x / 2, -size.y / 2, -size.z / 2];
      g.userData.baseMax = [size.x / 2, size.y / 2, size.z / 2];
    }
    return g;
  }

  let obj;
  if (od.kind === 'splat') {
    const bytes = od.splatFile && entries ? entries.get(od.splatFile) : null;
    if (!bytes) { toast(`Splat "${od.name}" missing from project file — skipped`, 'warn', 6000); return null; }
    let data = splatCache.get(od.splatFile);
    if (!data) {
      const ext = od.splatFile.split('.').pop().toLowerCase();
      data = buildSplatData(parseSplatFile(bytes, ext), { bytes, ext, fileName: od.splatSourceName || od.splatFile });
      splatCache.set(od.splatFile, data);
    }
    obj = makeSplatGroup(data, od);
  } else if (od.kind === 'glb' && od.glbDataURL) {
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
  obj.userData.locked = !!od.locked;
  obj.position.set(0, 0, 0);
  obj.rotation.set(0, 0, 0);
  obj.scale.set(1, 1, 1);
  obj.updateMatrixWorld(true);
  const box = new THREE.Box3().setFromObject(obj);
  if (box.isEmpty()) box.set(new THREE.Vector3(), new THREE.Vector3());
  obj.userData.baseMin = box.min.toArray();
  obj.userData.baseMax = box.max.toArray();
  obj.traverse((o) => { if (o.isMesh && !o.userData.isSplat) { o.castShadow = true; o.receiveShadow = true; } });
  obj.position.fromArray(od.position || [0, 0, 0]);
  obj.rotation.set(...(od.rotation || [0, 0, 0]));
  obj.scale.fromArray(od.scale || [1, 1, 1]);
  obj.visible = od.visible !== false;
  obj.name = uniqueName(od.name || 'Object');
  parent.add(obj);
  return obj;
}

/** Opens a project .zip (from Save Project) or an older plain .json. */
async function loadProject(file) {
  try {
    let text;
    let entries = null;
    const isZip = /\.zip$/i.test(file.name) || file.type.includes('zip');
    if (isZip) {
      entries = await readZip(await file.arrayBuffer());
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
    collapsedGroups.clear();
    undoStack.length = 0;
    redoStack.length = 0;
    updateUndoRedoButtons();
    if (data.settings) Object.assign(settings, data.settings);
    // the saved view's lens wins over the saved settings (older files only have fov)
    if (data.view?.focal) settings.focal = clampFocal(data.view.focal);
    else if (data.view?.fov) settings.focal = clampFocal(fovToFocal(data.view.fov));
    settings.fileName = file.name.replace(/\.(zip|json)$/i, '');
    saveSettings();
    syncSettingsUI();
    applySettings();
    const splatCache = new Map();
    for (const od of data.objects) {
      try { await rebuildObject(od, entries, splatCache); }
      catch (err) { console.error(err); toast(`Could not restore "${od.name}": ${err.message || err}`, 'warn', 6000); }
    }
    refreshOutliner();
    setScenes(Array.isArray(data.scenes) ? data.scenes : [], null);
    const startScene = sceneById(data.activeScene);
    if (startScene) {
      goToScene(startScene.id, 600);
    } else if (data.view?.position && data.view?.target) {
      animateCamera(new THREE.Vector3().fromArray(data.view.position), new THREE.Vector3().fromArray(data.view.target), 400, focalToFov(settings.focal));
    } else {
      setView('persp');
    }
    toast(`Project loaded: ${allObjects().length} object(s), ${scenes.length} scene(s)`, 'ok');
    // The opened file names the project: title bar + exit dialog + close guard.
    notifyProject(settings.fileName, true);
  } catch (e) {
    console.error(e);
    toast(`Open failed: ${e.message || e}`, 'error', 7000);
  }
}

/* ------------------------------------------------------------------ */
/* New project                                                         */
/* ------------------------------------------------------------------ */
/** Empties the scene and starts again from one default box (like a fresh boot). */
function newProject() {
  stopPlaying();
  closeSceneMenu();
  select(null);
  [...objectsRoot.children].forEach((o) => objectsRoot.remove(o));
  collapsedGroups.clear();
  undoStack.length = 0;
  redoStack.length = 0;
  updateUndoRedoButtons();
  setScenes([], null);
  settings.fileName = 'scene';
  saveSettings();
  syncSettingsUI();
  applySettings();
  addPrimitive('box');
  undoStack.length = 0; // the starting box is not an undo step
  redoStack.length = 0;
  updateUndoRedoButtons();
  refreshOutliner();
  setView('persp');
  notifyProject(''); // untitled + close guard armed again
  toast('New project — untitled scene', 'ok', 3000);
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
  if (cannyGenerating) { toast('Wait for freeze to finish…', 'warn'); return; }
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
root.querySelectorAll('[data-add]').forEach((b) => on(b, 'click', () => {
  if (cannyFrozen || cannyGenerating) return;
  addPrimitive(b.dataset.add);
}));
on($('btnImport'), 'click', () => {
  if (cannyFrozen || cannyGenerating) return;
  $('fileInput').click();
});
on($('fileInput'), 'change', async (e) => {
  if (cannyFrozen || cannyGenerating) { e.target.value = ''; return; }
  await importFiles([...e.target.files]);
  e.target.value = '';
});

/** 'translate' | 'rotate' | 'scale' | 'select' — 'select' hides the gizmo. */
function setMode(mode) {
  if (cannyFrozen || cannyGenerating) return;
  gizmoMode = mode;
  if (mode === 'select') {
    tc.detach();
    tcHelper.visible = false;
    selectionPivot.visible = false;
  } else {
    tc.setMode(mode);
    syncSelectionGizmo();
  }
  root.querySelectorAll('[data-mode]').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  wake(250); // the gizmo itself changed shape
}
root.querySelectorAll('[data-mode]').forEach((b) => on(b, 'click', () => setMode(b.dataset.mode)));
on($('btnSpace'), 'click', () => {
  if (cannyFrozen || cannyGenerating) return;
  tc.setSpace(tc.space === 'world' ? 'local' : 'world');
  $('btnSpace').textContent = tc.space === 'world' ? 'World' : 'Local';
});
root.querySelectorAll('[data-view]').forEach((b) => on(b, 'click', () => {
  if (cannyFrozen || cannyGenerating) return;
  stopPlaying();
  setView(b.dataset.view);
}));
on($('btnFocus'), 'click', () => {
  if (cannyFrozen || cannyGenerating) return;
  stopPlaying();
  focusSelected();
});
on($('btnDup'), 'click', () => { if (!cannyFrozen && !cannyGenerating) duplicateSelected(); });
on($('btnDel'), 'click', () => { if (!cannyFrozen && !cannyGenerating) deleteSelected(); });
on($('btnGroup'), 'click', groupSelection);
on($('btnUngroup'), 'click', ungroupSelection);
on($('btnUndo'), 'click', undo);
on($('btnRedo'), 'click', redo);
on($('btnShot'), 'click', saveScreenshot);
on($('btnExport'), 'click', exportGLB);
on($('btnWeavy'), 'click', transferToWeavy);
on($('btnSaveProject'), 'click', saveProject);
on($('btnNewProjectConfirm'), 'click', newProject);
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

// Click-to-select; clicking empty space deselects -> gizmo + box disappear.
// Click selects the whole group (Figma style); double-click drills into it and selects the child.
const raycaster = new THREE.Raycaster();
const ndc = new THREE.Vector2();
let downAt = null;
let lastPick = { t: 0, x: 0, y: 0 };
/** Group entered with a double-click: clicks inside it target the child, not the group. */
let enteredGroup = null;
// Capture click start + Ctrl/Cmd so multi-select works even if the key is released mid-click
on(renderer.domElement, 'pointerdown', (e) => {
  downAt = { x: e.clientX, y: e.clientY, ctrl: e.ctrlKey, meta: e.metaKey };
});
on(renderer.domElement, 'pointerup', (e) => {
  if (!downAt || e.button !== 0) return;
  if (cannyFrozen || cannyGenerating) { downAt = null; return; }
  const moved = Math.hypot(e.clientX - downAt.x, e.clientY - downAt.y);
  const additive = !!(downAt.ctrl || downAt.meta || e.ctrlKey || e.metaKey);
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
  if (!hit) {
    enteredGroup = null;
    if (!additive) select(null);
    lastPick.t = 0;
    return;
  }
  const now = performance.now();
  const dbl = now - lastPick.t < 420 && Math.hypot(e.clientX - lastPick.x, e.clientY - lastPick.y) < 6;
  const outer = topLevelNode(hit.object); // the whole group (or the plain object)
  const inner = innerNode(hit.object);    // the individual object inside it
  lastPick = { t: now, x: e.clientX, y: e.clientY };
  if (dbl && isGroup(outer)) enteredGroup = outer; // double-click drills into the group
  const inside = !!enteredGroup && isAncestor(enteredGroup, hit.object);
  if (!inside) enteredGroup = null;
  const target = inside && inner ? inner : outer;
  if (additive) toggleSelect(target);
  else select(target);
});

// Drag & drop import
on(viewport, 'dragover', (e) => { e.preventDefault(); viewport.classList.add('dragging'); });
on(viewport, 'dragleave', (e) => { if (e.target === viewport) viewport.classList.remove('dragging'); });
on(viewport, 'drop', (e) => {
  e.preventDefault();
  viewport.classList.remove('dragging');
  if (e.dataTransfer?.files?.length) importFiles([...e.dataTransfer.files]);
});

// Shift held → 5° rotation snap while using the rotate gizmo
on(window, 'keydown', (e) => {
  if (e.key === 'Shift' && !e.repeat) applyShiftRotSnap(true);
});
on(window, 'keyup', (e) => {
  if (e.key === 'Shift') applyShiftRotSnap(false);
});
// If window blurs mid-drag, clear Shift snap
on(window, 'blur', () => applyShiftRotSnap(false));

on(window, 'keydown', (e) => {
  const tag = e.target?.tagName;
  if (tag === 'INPUT' || tag === 'SELECT' || tag === 'TEXTAREA') return;
  const k = e.key.toLowerCase();
  const mod = e.ctrlKey || e.metaKey;
  // While Canny is frozen: only allow leaving freeze, screenshot/save
  if (cannyFrozen || cannyGenerating) {
    if (k === 'escape') { e.preventDefault(); setDisplayMode('shaded'); return; }
    if (mod && k === 's') { e.preventDefault(); saveProject(); return; }
    return;
  }
  // Ctrl+S saves; Ctrl+G / Ctrl+Shift+G group and ungroup.
  if (mod && k === 's') { e.preventDefault(); saveProject(); return; }
  if (mod && k === 'g') { e.preventDefault(); if (e.shiftKey) ungroupSelection(); else groupSelection(); return; }
  // Undo / redo stay available while anything is locked — they are reversible.
  if (mod && !e.shiftKey && k === 'z') { e.preventDefault(); undo(); return; }
  if (mod && ((e.shiftKey && k === 'z') || k === 'y')) { e.preventDefault(); redo(); return; }
  if (mod && k === 'd') { e.preventDefault(); duplicateSelected(); return; }
  if (mod || e.altKey) return;
  // L locks / unlocks the selected objects only — the rest of the scene stays editable.
  if (k === 'l') { e.preventDefault(); toggleLockSelection(); return; }
  if (k === 'pageup') { e.preventDefault(); stopPlaying(); stepScene(-1); return; }
  if (k === 'pagedown') { e.preventDefault(); stopPlaying(); stepScene(1); return; }
  if (k === 'escape') {
    if (!$('sceneMenu').hidden) { closeSceneMenu(); return; }
    if (playing) { stopPlaying(); return; }
    enteredGroup = null;
    select(null);
    return;
  }
  if (k === 'w') setMode('translate');
  else if (k === 'e') setMode('rotate');
  else if (k === 'r') setMode('scale');
  else if (k === 'q') $('btnSpace').click();
  else if (k === 'f') focusSelected();
  else if (k === 'h' && selection.length) toggleVisibleSelection();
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
  wake(300); // new canvas size needs a fresh frame
}
const ro = new ResizeObserver(onResize);
ro.observe(viewport);
cleanups.push(() => ro.disconnect());

/* ------------------------------------------------------------------ */
/* Splat LOD: cheap preview while the view moves, full quality when still */
/* ------------------------------------------------------------------ */
const _camPos = new THREE.Vector3();
const _camQuat = new THREE.Quaternion();
let _splatLastFrame = 0;
/** True while the mouse / touch is down on the viewport (orbit, pan, gizmo). */
let canvasPointerDown = false;
/** Set every frame: did the CAMERA move? (an object drag leaves it still) */
let splatCameraMoving = false;
/** Consecutive slow still-frames — a single hitch must not wreck the quality. */
let splatSlowStreak = 0;
on(renderer.domElement, 'pointerdown', () => { canvasPointerDown = true; });
on(window, 'pointerup', () => { canvasPointerDown = false; wake(120); }); // draw the final frame of the drag
on(window, 'pointercancel', () => { canvasPointerDown = false; wake(120); });
on(window, 'blur', () => { canvasPointerDown = false; });

function updateSplatLod(now) {
  const raw = _splatLastFrame ? now - _splatLastFrame : 16.7;
  _splatLastFrame = now;
  // A gap this large means the main thread was blocked by our own work (zip / GLB
  // build, PNG encode, big import, tab switch) — not that a frame was slow. Feeding
  // it to the adaptive budget made one Save Project drop the splat to a strided
  // subset, which reads as "the .ply came back noisy / damaged". Ignore it.
  const dt = raw > 250 ? 16.7 : raw;
  if (!settings.splatLod) {
    splatMoving = false;
    splatRenderMode = 'full';
    splatCameraMoving = false;
    return;
  }
  // Per-frame camera delta (not accumulated): the damping tail after a mouse
  // release decays below half a pixel quickly and must not hold the preview.
  const dPos2 = camera.position.distanceToSquared(_camPos);
  const dRot = 1 - Math.abs(_camQuat.dot(camera.quaternion)); // ~theta^2 / 2
  _camPos.copy(camera.position);
  _camQuat.copy(camera.quaternion);
  const cameraMoved = dPos2 > 1e-5 || dRot > 3e-7;
  splatCameraMoving = cameraMoved;
  splatFrameMs += (dt - splatFrameMs) * 0.12; // smoothed frame time, every frame

  // Dragging an object (camera still): keep the real gaussians and the held sort.
  // Only if this GPU genuinely cannot keep up with the drag do we drop the instance
  // count — a 40 % floor of real gaussians reads as "slightly lighter", never as the
  // shattered flat-disc preview.
  if (tc.dragging && !cameraMoved) {
    splatMoving = false;
    splatRenderMode = 'full';
    const cap = Math.max(1, Math.min(splatStillBudget, splatStillMax));
    if (!splatDragBudget) splatDragBudget = cap;
    if (now - splatLastTune > 400) {
      splatLastTune = now;
      const floor = Math.max(SPLAT_PREVIEW_MAX, Math.round(cap * 0.4));
      if (splatFrameMs > 50) splatDragBudget = Math.max(floor, Math.round(splatDragBudget * 0.7));
      else if (splatFrameMs < 24) splatDragBudget = Math.min(cap, Math.round(splatDragBudget * 1.25));
    }
    return;
  }
  splatDragBudget = 0; // drag over — back to the full still budget

  // Preview is for CAMERA motion (orbit / pan / zoom / playback) only. Dragging an
  // object leaves the camera still — dropping to the strided preview there is what
  // made the splat look shattered the moment you grabbed the gizmo.
  const interacting = playing || cannyGenerating || cameraMoved;
  if (interacting) splatLastMotion = now;
  const moving = interacting || (now - splatLastMotion) < SPLAT_IDLE_MS;
  const wasMoving = splatMoving;
  if (moving) {
    // Auto-tune the preview budget so a heavy cloud still orbits smoothly.
    if (now - splatLastTune > 700) {
      splatLastTune = now;
      if (splatFrameMs > 45 && splatBudget > SPLAT_PREVIEW_MIN) {
        splatBudget = Math.max(SPLAT_PREVIEW_MIN, Math.round(splatBudget * 0.65));
      } else if (splatFrameMs < 22 && splatBudget < SPLAT_PREVIEW_MAX) {
        splatBudget = Math.min(SPLAT_PREVIEW_MAX, Math.round(splatBudget * 1.15));
      }
    }
  } else {
    tuneStillBudget(dt, now);
  }
  splatMoving = moving;
  splatRenderMode = moving ? 'preview' : 'full';
  // Just stopped moving: climb back to full quality immediately instead of
  // crawling 1.6x every 1.2 s (that slow crawl is what "stays damaged" looked like).
  if (wasMoving && !moving) {
    // Back to the quality this GPU has already proven it can hold, at once.
    splatStillBudget = splatStillMax;
    splatGrowLeft = Math.max(splatGrowLeft, 8);
    splatLastGrow = 0;
    splatLastTune = 0;
  }
}

/** Keeps the idle ("full quality") draw inside roughly one frame of this GPU,
 *  so switching back from the preview is immediate instead of a long stall. */
function tuneStillBudget(dt, now) {
  if (tc && tc.dragging) return; // editing: keep the quality the user is looking at
  const preset = settings.splatStill || 'auto';
  if (preset !== 'auto') {
    splatStillBudget = preset === 'fast' ? 600000 : SPLAT_STILL_MAX;
    return;
  }
  if (now - splatLastTune < 500) return;
  splatLastTune = now;
  if (dt > 80) {
    // One slow frame (a sort, a texture upload, a GC pause) is not a verdict.
    if (++splatSlowStreak >= 2) {
      splatStillBudget = Math.max(SPLAT_STILL_MIN, Math.round(splatStillBudget * 0.6));
      splatStillMax = splatStillBudget; // remember what this GPU really holds
      splatSlowStreak = 0;
    }
  } else if (dt < 22 && splatStillBudget < SPLAT_STILL_MAX) {
    splatSlowStreak = 0;
    // Fast ramp after any interaction, then a slow one-step-per-SPLAT_REGROW_MS
    // climb, so a single hitch can never leave the cloud permanently at low quality.
    const fast = splatGrowLeft > 0;
    if (fast || now - splatLastGrow > SPLAT_REGROW_MS) {
      if (fast) splatGrowLeft--;
      splatLastGrow = now;
      splatStillBudget = Math.min(SPLAT_STILL_MAX, Math.round(splatStillBudget * 1.6));
      splatStillMax = Math.max(splatStillMax, splatStillBudget);
    }
  }
}

/* ------------------------------------------------------------------ */
/* Optional perf readout — open the page as /composer?perf=1            */
/* ------------------------------------------------------------------ */
const perfOn = (() => { try { return new URLSearchParams(location.search).get('perf') === '1'; } catch { return false; } })();
const perfBadge = perfOn ? (() => {
  const d = document.createElement('div');
  d.id = 'perfBadge';
  d.style.cssText = 'position:absolute;left:8px;bottom:8px;z-index:6;padding:4px 8px;border-radius:6px;'
    + 'background:rgba(0,0,0,.66);color:#9fe0a0;font:11px/1.45 ui-monospace,monospace;'
    + 'pointer-events:none;white-space:pre';
  viewport.appendChild(d);
  return d;
})() : null;
let perfFrames = 0, perfT0 = 0;
function perfTick(now) {
  if (!perfBadge) return;
  perfFrames++;
  if (!perfT0) { perfT0 = now; return; }
  if (now - perfT0 < 500) return;
  const fps = (perfFrames * 1000) / (now - perfT0);
  perfFrames = 0;
  perfT0 = now;
  let drawn = 0, total = 0;
  for (const m of splatMeshes) { drawn += m.geometry.instanceCount || 0; total += m.__splat?.liteN || 0; }
  perfBadge.textContent =
    `fps ${fps.toFixed(0)}   frame ${splatFrameMs.toFixed(0)} ms\n`
    + `splat ${(drawn / 1e6).toFixed(2)}M / ${(total / 1e6).toFixed(2)}M   mode ${splatRenderMode}\n`
    + `budget still ${(splatStillBudget / 1e6).toFixed(2)}M   drag ${splatDragBudget ? (splatDragBudget / 1e6).toFixed(2) + 'M' : '—'}   preview ${(splatBudget / 1e3).toFixed(0)}k`;
}

function loop() {
  rafId = requestAnimationFrame(loop);
  // While Canny freeze is up the 3D view is covered — skip GL work to save GPU
  if (cannyFrozen) return;

  const now = performance.now();
  const damping = orbit.update(); // true while the damping tail is still moving
  const wasPreview = splatRenderMode === 'preview';
  updateSplatLod(now);
  // Preview → full quality switch: that frame MUST be drawn, otherwise the
  // viewport would stay on the low-quality image.
  const settled = wasPreview && splatRenderMode === 'full';

  // Render on demand (see wake()): a multi-million splat drawn every frame keeps
  // the GPU busy even when nothing moves, which makes the whole editor feel slow.
  const busy = damping || splatMoving || playing || tc.dragging || canvasPointerDown
    || cannyGenerating || activeTweens.size > 0 || settled
    || now < wakeUntil;
  if (!busy) return;

  renderDisplay(camera);

  const vw = viewport.clientWidth, vh = viewport.clientHeight;
  const dpr = window.devicePixelRatio || 1;
  octx.setTransform(1, 0, 0, 1, 0, 0);
  octx.clearRect(0, 0, overlay.width, overlay.height);
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  if (settings.showDims && selected && selected.visible) {
    drawDimensions(octx, selected, camera, vw, vh, 1);
  }
  drawFrameGuide(octx, vw, vh);
  perfTick(now);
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
  wake(3000); // first frames + the initial splat quality ramp
  loop();
  // Fresh editor: no project name and nothing to lose yet.
  notifyProject('');
  // Two frames: one to draw, one to be sure the canvas is actually on screen.
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (!disposed) root.dispatchEvent(new CustomEvent('sc:ready'));
  }));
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
  for (const obj of [...selectionHelpers.keys()]) disposeHelper(obj);
  scene.traverse((o) => {
    o.geometry?.dispose?.();
    (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m?.dispose?.());
  });
  cannyNormalMat.dispose();
  cannyEdgeMat.dispose();
  depthVisMat.dispose();
  cannyQuad.geometry.dispose();
  if (cannyRT) {
    cannyRT.depthTexture?.dispose?.();
    cannyRT.dispose();
    cannyRT = null;
  }
  if (depthRT) { depthRT.dispose(); depthRT = null; }
  depthFreezeRaw = null;
  setCannyInteractionLocked(false);
  splatTextures.forEach((t) => t.dispose());
  splatTextures.clear();
  splatMeshes.clear();
  scene.onBeforeRender = () => {};
  renderer.dispose();
  renderer.domElement.remove();
};
}
