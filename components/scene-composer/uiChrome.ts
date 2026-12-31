/**
 * Imperative UI layer for the Scene Composer shell.
 *
 * React renders the frame once and never re-renders it — the 3D engine and this
 * module both own their DOM nodes. Keeping the chrome imperative avoids React
 * re-renders clobbering state the engine sets directly (hidden tabs, disabled
 * inputs, outliner rows, ...).
 */

type MenuItem =
  | { sep: true }
  | {
      label: string;
      hint?: string;
      /** id or CSS selector of the control this item clicks */
      proxy?: string;
      /** 'exit' | 'tab:scene' | 'toggle:showGrid' | 'set:moveSnap=100' | 'panel:left' */
      action?: string;
      disabled?: boolean;
      title?: string;
    };

const MENUS: Record<string, MenuItem[]> = {
  file: [
    { label: 'Open Project…', proxy: 'btnLoadProject' },
    { label: 'Save Project', proxy: 'btnSaveProject', hint: 'Ctrl+S' },
    { sep: true },
    { label: 'Screenshot', proxy: 'btnShot' },
    { label: 'Export GLB', proxy: 'btnExport' },
    { label: 'Transfer to Weavy', proxy: 'btnWeavy' },
    { sep: true },
    { label: 'Exit Scene Composer', action: 'exit' },
  ],
  edit: [
    { label: 'Undo', proxy: 'btnUndo', hint: 'Ctrl+Z' },
    { label: 'Redo', proxy: 'btnRedo', hint: 'Ctrl+Y' },
    { sep: true },
    { label: 'Duplicate', proxy: 'btnDup', hint: 'Ctrl+D' },
    { label: 'Delete', proxy: 'btnDel', hint: 'Del' },
  ],
  tools: [
    { label: 'Move', proxy: '[data-mode="translate"]', hint: 'W' },
    { label: 'Rotate', proxy: '[data-mode="rotate"]', hint: 'E' },
    { label: 'Scale', proxy: '[data-mode="scale"]', hint: 'R' },
    { sep: true },
    { label: 'World / Local gizmo', proxy: 'btnSpace', hint: 'Q' },
    { label: 'Focus selection', proxy: 'btnFocus', hint: 'F' },
    { sep: true },
    { label: 'Reset scale', proxy: 'btnResetScale' },
    { label: 'Place on ground', proxy: 'btnGround' },
  ],
  group: [
    { label: 'Group selection', proxy: 'btnGroup', hint: 'Ctrl+G' },
    { label: 'Ungroup', proxy: 'btnUngroup', hint: 'Ctrl+Shift+G' },
    { sep: true },
    { label: 'Duplicate', proxy: 'btnDup', hint: 'Ctrl+D' },
    { label: 'Delete', proxy: 'btnDel', hint: 'Del' },
  ],
  views: [
    { label: 'Perspective', proxy: '[data-view="persp"]' },
    { label: 'Top', proxy: '[data-view="top"]' },
    { label: 'Front', proxy: '[data-view="front"]' },
    { label: 'Right', proxy: '[data-view="right"]' },
    { label: 'Focus selection', proxy: 'btnFocus', hint: 'F' },
    { sep: true },
    { label: 'Shaded', proxy: '[data-display="shaded"]' },
    { label: 'Canny', proxy: '[data-display="canny"]' },
    { label: 'Depth', proxy: '[data-display="depth"]' },
    { sep: true },
    { label: 'Grid', action: 'toggle:showGrid' },
  ],
  create: [
    { label: 'Box', proxy: '[data-add="box"]' },
    { label: 'Sphere', proxy: '[data-add="sphere"]' },
    { label: 'Cylinder', proxy: '[data-add="cylinder"]' },
    { label: 'Cone', proxy: '[data-add="cone"]' },
    { label: 'Plane', proxy: '[data-add="plane"]' },
    { sep: true },
    { label: 'Import…', proxy: 'btnImport' },
  ],
  modifiers: [
    { label: 'Move snap: Off', action: 'set:moveSnap=0' },
    { label: 'Move snap: 10 mm', action: 'set:moveSnap=10' },
    { label: 'Move snap: 100 mm', action: 'set:moveSnap=100' },
    { label: 'Move snap: 1000 mm', action: 'set:moveSnap=1000' },
    { sep: true },
    { label: 'Rotate snap: Off', action: 'set:rotSnap=0' },
    { label: 'Rotate snap: 15°', action: 'set:rotSnap=15' },
    { label: 'Rotate snap: 90°', action: 'set:rotSnap=90' },
  ],
  animation: [
    { label: 'Add scene from current view', proxy: 'btnAddScene' },
    { label: 'Play scenes', proxy: 'btnPlayScenes' },
    { label: 'Screenshot every scene', proxy: 'btnShotScenes' },
    { sep: true },
    { label: 'Scene settings…', action: 'tab:scene' },
  ],
  rendering: [
    { label: 'Shaded', proxy: '[data-display="shaded"]' },
    { label: 'Canny', proxy: '[data-display="canny"]' },
    { label: 'Depth', proxy: '[data-display="depth"]' },
    { sep: true },
    { label: 'Shadows', action: 'toggle:shadows' },
    { label: 'Grid', action: 'toggle:showGrid' },
    { sep: true },
    { label: 'Environment & lighting…', action: 'tab:scene' },
  ],
  customize: [
    { label: 'Object properties', action: 'tab:object' },
    { label: 'Dimensions', action: 'tab:dims' },
    { label: 'Scene', action: 'tab:scene' },
    { label: 'Export', action: 'tab:export' },
    { sep: true },
    { label: 'Scene Explorer', action: 'panel:left' },
    { label: 'Command Panel', action: 'panel:right' },
  ],
  help: [
    { label: 'Keyboard shortcuts', action: 'toggle:hints' },
    { label: 'About Scene Composer', action: 'about' },
  ],
};

const LAYOUT_MENU: MenuItem[] = [
  { label: 'Single viewport', hint: 'current', disabled: true },
  {
    label: 'Quad view — 4 views',
    disabled: true,
    title: 'The renderer draws one camera per frame in this build',
  },
];

export function createChrome(root: HTMLElement): () => void {
  const $ = <T extends HTMLElement = HTMLElement>(id: string) => root.querySelector('#' + id) as T | null;
  const listeners: Array<[EventTarget, string, EventListener, AddEventListenerOptions?]> = [];
  const timers: number[] = [];
  const observers: MutationObserver[] = [];

  const on = (
    target: EventTarget | null,
    type: string,
    fn: EventListener,
    opts?: AddEventListenerOptions
  ) => {
    if (!target) return;
    target.addEventListener(type, fn, opts);
    listeners.push([target, type, fn, opts]);
  };
  const later = (fn: () => void, ms: number) => {
    timers.push(window.setTimeout(fn, ms));
  };
  const observe = (target: Node | null, fn: MutationCallback, init: MutationObserverInit) => {
    if (!target) return;
    const mo = new MutationObserver(fn);
    mo.observe(target, init);
    observers.push(mo);
  };

  const clickTarget = (target: string) => {
    if (!target) return;
    // A bare word is an element id; anything else is a CSS selector. Building
    // '#' + selector would throw a SyntaxError for selectors like [data-view="top"].
    const el =
      /^[A-Za-z][\w-]*$/.test(target) ? root.querySelector('#' + target) : root.querySelector(target);
    (el as HTMLElement | null)?.click();
  };

  const setSelect = (id: string, value: string) => {
    const sel = $<HTMLSelectElement>(id);
    if (!sel) return;
    sel.value = value;
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  };

  const toggleCheckbox = (id: string) => {
    const box = $<HTMLInputElement>(id);
    if (!box) return;
    box.checked = !box.checked;
    box.dispatchEvent(new Event('change', { bubbles: true }));
    box.dispatchEvent(new Event('input', { bubbles: true }));
  };

  /* ------------------------------------------------------------------ toast */
  const showToast = (msg: string, kind = 'info', ms = 4500) => {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.className = `show ${kind}`;
    later(() => {
      el.className = '';
    }, ms);
  };

  /* --------------------------------------------------------------- app title */
  // The title bar shows the open project's file name. "Untitled" is only the
  // state before a project has been opened or saved, and a trailing * marks
  // unsaved changes (same convention as a desktop editor).
  let projectName = '';
  let dirty = false;
  // A scene that has never been written to a file (or opened from one) is still
  // unsaved work — the editor boots with a default box, so closing it loses it.
  let hasSavedCopy = false;

  const needsExitWarning = () => dirty || !hasSavedCopy;

  const titleText = () => `${projectName || 'Untitled'}${dirty ? '*' : ''} — Scene Composer`;

  const renderTitle = () => {
    const text = titleText();
    const t = $('appTitle');
    if (t) t.textContent = text;
    document.title = text;

    const label = projectName || 'Untitled';
    const heading = $('dlgExitHeading');
    const message = $('dlgExitMessage');
    if (heading) heading.textContent = needsExitWarning() ? 'Save changes before exiting?' : 'Exit Scene Composer?';
    if (message) {
      message.textContent = dirty
        ? `“${label}” has unsaved changes. If you exit without saving, those changes will be lost.`
        : hasSavedCopy
          ? `“${label}” has no unsaved changes. You can close this tab safely.`
          : `“${label}” has not been saved to a file yet. If you exit now, the scene will be lost.`;
    }
  };

  const markDirty = () => {
    if (dirty) return;
    dirty = true;
    renderTitle();
  };

  const setProject = (name: string, saved: boolean) => {
    projectName = (name || '').trim();
    dirty = false;
    hasSavedCopy = saved;
    renderTitle();
  };

  /* ------------------------------------------------- close / reload guard */
  // A page can't show a custom dialog when the tab is closed, so ask for the
  // browser's native "Leave site?" prompt. It stays armed until the project has
  // been saved or opened and nothing changed since.
  on(window, 'beforeunload', (e) => {
    if (!needsExitWarning()) return;
    const ev = e as BeforeUnloadEvent;
    ev.preventDefault();
    ev.returnValue = 'You have unsaved changes in Scene Composer.';
  });

  /* ---------------------------------------------------------------- dialogs */
  const DIALOG_IDS = ['exit', 'newProject', 'saveFailed', 'importFailed'] as const;
  type DialogKey = (typeof DIALOG_IDS)[number];
  const dialogEl = (key: DialogKey) =>
    $(
      key === 'exit'
        ? 'dialogExit'
        : key === 'newProject'
          ? 'dialogNewProject'
          : key === 'saveFailed'
            ? 'dialogSaveFailed'
            : 'dialogImportFailed',
    );

  const openDialog = (key: DialogKey) => {
    const layer = $('dialogLayer');
    if (!layer) return;
    layer.hidden = false;
    DIALOG_IDS.forEach((k) => {
      const d = dialogEl(k);
      if (d) d.hidden = k !== key;
    });
    const focusable =
      dialogEl(key)?.querySelector<HTMLElement>('button.primary') ||
      dialogEl(key)?.querySelector<HTMLElement>('button');
    focusable?.focus();
  };

  const closeDialog = () => {
    const layer = $('dialogLayer');
    if (layer) layer.hidden = true;
    DIALOG_IDS.forEach((k) => {
      const d = dialogEl(k);
      if (d) d.hidden = true;
    });
  };

  const dialogOpen = () => !!$('dialogLayer') && !$('dialogLayer')!.hidden;

  /* ------------------------------------------------------------- export toast */
  let exportTimer = 0;
  const showExportToast = (file: string) => {
    const el = $('exportToast');
    const name = $('exportToastFile');
    if (!el) return;
    if (name) name.textContent = file;
    el.hidden = false;
    window.clearTimeout(exportTimer);
    exportTimer = window.setTimeout(() => {
      el.hidden = true;
    }, 12000);
  };

  /* ------------------------------------------------------------------ menus */
  const pop = document.createElement('div');
  pop.className = 'menu-pop';
  pop.setAttribute('role', 'menu');
  pop.hidden = true;
  root.appendChild(pop);

  let openMenuKey: string | null = null;

  const closeMenu = () => {
    if (openMenuKey === null) return;
    openMenuKey = null;
    pop.hidden = true;
    root.querySelectorAll('.menu-root[aria-expanded="true"]').forEach((b) => b.setAttribute('aria-expanded', 'false'));
  };

  const runItem = (item: Exclude<MenuItem, { sep: true }>) => {
    if (item.disabled) return;
    if (item.proxy) clickTarget(item.proxy);
    const action = item.action;
    if (!action) return;
    if (action === 'exit') openDialog('exit');
    else if (action === 'about') showToast('Scene Composer — 3D scene builder for Weavy', 'info', 5000);
    else if (action.startsWith('tab:')) clickTarget(`[data-tab="${action.slice(4)}"]`);
    else if (action.startsWith('toggle:')) {
      const what = action.slice(7);
      if (what === 'hints') $('status')?.classList.toggle('hints-hidden');
      else toggleCheckbox(what);
    } else if (action.startsWith('set:')) {
      const [id, value] = action.slice(4).split('=');
      setSelect(id, value);
    } else if (action.startsWith('panel:')) toggleSide(action.slice(6) as 'left' | 'right');
  };

  const buildMenu = (items: MenuItem[]) => {
    pop.textContent = '';
    items.forEach((item) => {
      if ('sep' in item) {
        const hr = document.createElement('hr');
        pop.appendChild(hr);
        return;
      }
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'menu-item' + (item.disabled ? ' is-disabled' : '');
      b.setAttribute('role', 'menuitem');
      if (item.disabled) b.setAttribute('aria-disabled', 'true');
      if (item.title) b.title = item.title;
      const label = document.createElement('span');
      label.textContent = item.label;
      b.appendChild(label);
      if (item.hint) {
        const hint = document.createElement('kbd');
        hint.textContent = item.hint;
        b.appendChild(hint);
      }
      b.addEventListener('click', () => {
        runItem(item);
        closeMenu();
      });
      pop.appendChild(b);
    });
  };

  const openMenu = (key: string, anchor: HTMLElement, items: MenuItem[]) => {
    if (openMenuKey === key) {
      closeMenu();
      return;
    }
    closeMenu();
    openMenuKey = key;
    buildMenu(items);
    pop.hidden = false;
    const r = anchor.getBoundingClientRect();
    pop.style.minWidth = `${Math.max(190, r.width + 40)}px`;
    pop.style.left = `${Math.max(4, Math.min(r.left, window.innerWidth - 260))}px`;
    pop.style.top = `${r.bottom + 2}px`;
    anchor.setAttribute('aria-expanded', 'true');
  };

  root.querySelectorAll<HTMLElement>('.menu-root').forEach((btn) => {
    on(btn, 'click', (e) => {
      e.stopPropagation();
      const key = btn.dataset.menu || '';
      openMenu(key, btn, MENUS[key] || []);
    });
    on(btn, 'pointerenter', () => {
      if (openMenuKey === null) return;
      const key = btn.dataset.menu || '';
      if (key !== openMenuKey) openMenu(key, btn, MENUS[key] || []);
    });
  });

  on($('btnViewportLayout'), 'click', (e) => {
    e.stopPropagation();
    const btn = $('btnViewportLayout')!;
    openMenu('layout', btn, LAYOUT_MENU);
  });

  on(document, 'click', (e) => {
    const t = e.target as Node;
    if (pop.hidden) return;
    if (!pop.contains(t)) closeMenu();
  });
  on(window, 'resize', closeMenu);
  on(window, 'blur', closeMenu);

  /* ------------------------------------------------------- panels / drawers */
  const mobileQuery = window.matchMedia('(max-width: 899px)');
  const isMobile = () => mobileQuery.matches;

  const syncScrim = () => {
    const open = root.classList.contains('drawer-left-open') || root.classList.contains('drawer-right-open');
    const scrim = $('panelScrim');
    if (scrim) scrim.hidden = !open;
  };

  function toggleSide(side: 'left' | 'right') {
    if (isMobile()) {
      root.classList.remove(`drawer-${side === 'left' ? 'right' : 'left'}-open`);
      root.classList.toggle(`drawer-${side}-open`);
      syncScrim();
    } else {
      root.classList.toggle(`collapse-${side}`);
    }
  }

  on($('btnCollapseLeft'), 'click', () => toggleSide('left'));
  on($('btnCollapseRight'), 'click', () => toggleSide('right'));
  on($('btnToggleLeft'), 'click', () => toggleSide('left'));
  on($('btnToggleRight'), 'click', () => toggleSide('right'));
  on($('panelScrim'), 'click', () => {
    root.classList.remove('drawer-left-open', 'drawer-right-open');
    syncScrim();
  });
  on(mobileQuery, 'change', () => {
    root.classList.remove('drawer-left-open', 'drawer-right-open');
    syncScrim();
  });

  /* ------------------------------------------------------------- proxy clicks */
  on(root, 'click', (e) => {
    const el = (e.target as HTMLElement)?.closest<HTMLElement>('[data-proxy]');
    if (!el) return;
    clickTarget(el.dataset.proxy || '');
  });

  on(root, 'click', (e) => {
    const el = (e.target as HTMLElement)?.closest<HTMLElement>('[data-toggle-for]');
    if (!el) return;
    toggleCheckbox(el.dataset.toggleFor || '');
  });

  on(root, 'click', (e) => {
    const el = (e.target as HTMLElement)?.closest<HTMLElement>('[data-dialog-close]');
    if (!el) return;
    closeDialog();
  });

  on($('dialogLayer'), 'click', (e) => {
    if (e.target === $('dialogLayer')) closeDialog();
  });
  on($('btnExit'), 'click', () => openDialog('exit'));
  on($('btnNewProject'), 'click', () => openDialog('newProject'));
  on($('btnExitWithoutSaving'), 'click', () => {
    closeDialog();
    window.close();
    later(() => showToast('This tab can’t be closed by the page — close it from the browser.', 'warn', 6000), 250);
  });
  on($('btnSaveAndExit'), 'click', () => {
    closeDialog();
    clickTarget('btnSaveProject');
  });
  on($('btnExportToastClose'), 'click', () => {
    const el = $('exportToast');
    if (el) el.hidden = true;
  });
  on($('btnShowInFolder'), 'click', () => {
    showToast('Browsers can’t reveal a file on disk — it’s in your Downloads folder.', 'warn', 6000);
  });

  on(document, 'keydown', (e) => {
    if ((e as KeyboardEvent).key !== 'Escape') return;
    if (openMenuKey !== null) {
      closeMenu();
      return;
    }
    if (dialogOpen()) closeDialog();
  });

  /* ------------------------------------------------------------ engine events */
  on(root, 'sc:toast', (e) => {
    const detail = (e as CustomEvent).detail || {};
    const msg = String(detail.message || '');
    if (/^save failed/i.test(msg)) openDialog('saveFailed');
    else if (/^(import failed|splat import failed|unsupported file)/i.test(msg)) openDialog('importFailed');
    const exported = msg.match(/^exported (.+?\.glb)/i);
    if (exported) showExportToast(exported[1]);
  });

  // The engine fires `sc:change` from its undo choke point, so every real scene
  // edit marks the project dirty — not every toast (exporting isn't an edit).
  on(root, 'sc:change', () => markDirty());

  // Project identity: fired when a project is opened, saved, or the editor boots.
  on(root, 'sc:project', (e) => {
    const detail = (e as CustomEvent).detail || {};
    setProject(String(detail.name || ''), detail.saved === true);
  });

  on(root, 'input', (e) => {
    const t = e.target as HTMLElement | null;
    if (!t) return;
    // Export file name doubles as the project name — keep the title in step.
    if (t.id === 'fileName' && t instanceof HTMLInputElement) {
      projectName = t.value.trim();
      dirty = true;
      renderTitle();
      return;
    }
    if (t.id === 'explorerSearch') return; // search filter, not project data
    if (t.tagName === 'INPUT' || t.tagName === 'SELECT') markDirty();
  });

  /* ---------------------------------------------------- millimetre steppers */
  // Number fields tagged data-step-mm step in whole millimetres: the spinner
  // arrows already use the `step` attribute, this makes the scroll wheel match
  // (50 → 100 → 150 …) instead of the browser's 1 mm nudge. Typing still takes
  // any exact value.
  on(
    root,
    'wheel',
    (e) => {
      const ev = e as WheelEvent;
      if (!ev.deltaY) return;
      const target = ev.target as HTMLElement | null;
      const el = target?.closest('input[type="number"][data-step-mm]') as HTMLInputElement | null;
      if (!el || el.disabled || el.readOnly) return;
      const step = Number(el.dataset.stepMm) || 50;
      const current = parseFloat(String(el.value).replace(',', '.'));
      const next = (Number.isFinite(current) ? current : 0) + (ev.deltaY < 0 ? step : -step);
      ev.preventDefault();
      el.value = String(Math.round(next * 100) / 100);
      el.dispatchEvent(new Event('input', { bubbles: true }));
      el.dispatchEvent(new Event('change', { bubbles: true }));
    },
    { passive: false }
  );

  /* ------------------------------------------------------- viewport label sync */
  const VIEW_NAMES: Record<string, string> = {
    persp: 'Perspective',
    top: 'Top',
    front: 'Front',
    right: 'Right',
  };

  const syncViewportLabel = () => {
    const view = root.querySelector<HTMLElement>('[data-view].active');
    const display = root.querySelector<HTMLElement>('[data-display].active');
    const nameEl = $('vpViewName');
    const modeEl = $('vpDisplayMode');
    const viewKey = view?.dataset.view || 'persp';
    if (nameEl) nameEl.textContent = `[ ${VIEW_NAMES[viewKey] || 'Perspective'} ]`;
    if (modeEl) modeEl.textContent = `[ ${display ? display.textContent?.trim() : 'Shaded'} ]`;
  };

  on(root, 'click', (e) => {
    const t = e.target as HTMLElement | null;
    const view = t?.closest<HTMLElement>('[data-view]');
    // The engine changes the camera but leaves the buttons unmarked, so the
    // active view is tracked here (it also feeds the viewport label).
    if (view) {
      root.querySelectorAll<HTMLElement>('[data-view]').forEach((b) => {
        b.classList.toggle('active', b === view);
      });
    }
    if (view || t?.closest('[data-display]')) later(syncViewportLabel, 0);
  });

  const syncShotReadout = () => {
    const src = $('shotSize')?.textContent?.trim();
    const out = $('viewportReadout');
    if (out) out.textContent = src && src !== '—' ? src : '—';
  };
  observe($('shotSize'), syncShotReadout, { childList: true, characterData: true, subtree: true });

  /* --------------------------------------------------------------- readouts */
  const fmtCoord = (id: string) => {
    const raw = $<HTMLInputElement>(id)?.value ?? '0';
    const n = Number(raw);
    return Number.isFinite(n) ? n.toFixed(1) : '0.0';
  };

  const syncCoords = () => {
    const x = $('coordX');
    const y = $('coordY');
    const z = $('coordZ');
    if (x) x.textContent = `X: ${fmtCoord('posX')}`;
    if (y) y.textContent = `Y: ${fmtCoord('posY')}`;
    if (z) z.textContent = `Z: ${fmtCoord('posZ')}`;
  };
  on(root, 'input', syncCoords);
  on(root, 'change', syncCoords);

  const syncGridLabel = () => {
    const sel = $<HTMLSelectElement>('gridSpacing');
    const label = sel?.selectedOptions?.[0]?.textContent?.trim();
    const out = $('statusGrid');
    if (out && label) out.textContent = `Grid: ${label}`;
  };
  on($('gridSpacing'), 'change', syncGridLabel);

  const syncSnapButton = () => {
    const on_ = ($<HTMLSelectElement>('moveSnap')?.value ?? '0') !== '0';
    $('btnSnap')?.classList.toggle('active', on_);
  };
  on($('moveSnap'), 'change', syncSnapButton);
  on($('btnSnap'), 'click', () => {
    const sel = $<HTMLSelectElement>('moveSnap');
    if (!sel) return;
    setSelect('moveSnap', sel.value === '0' ? '100' : '0');
    syncSnapButton();
  });

  const syncToggleButtons = () => {
    root.querySelectorAll<HTMLElement>('[data-toggle-for]').forEach((btn) => {
      const box = $<HTMLInputElement>(btn.dataset.toggleFor || '');
      btn.classList.toggle('active', !!box?.checked);
    });
  };
  ['showGrid', 'shadows'].forEach((id) => on($(id), 'change', syncToggleButtons));

  /* -------------------------------------------------------------- scene ruler */
  const ruler = $('rulerTicks');
  if (ruler) {
    ruler.textContent = '';
    for (let i = 0; i <= 100; i += 5) {
      const tick = document.createElement('span');
      tick.className = 'ruler-tick' + (i % 10 === 0 ? ' is-major' : '');
      tick.style.left = `${i}%`;
      const mark = document.createElement('i');
      const label = document.createElement('b');
      label.textContent = String(i);
      tick.append(mark, label);
      ruler.appendChild(tick);
    }
  }

  const syncScenes = () => {
    const tabs = Array.from(root.querySelectorAll<HTMLElement>('.scene-tab'));
    const active = tabs.findIndex((t) => t.classList.contains('active'));
    const pos = $('timelinePos');
    if (pos) pos.textContent = tabs.length ? `${active < 0 ? 0 : active + 1} / ${tabs.length}` : '0 / 0';
    const head = $('rulerPlayhead');
    if (head) {
      const pct = tabs.length > 1 && active >= 0 ? (active / (tabs.length - 1)) * 100 : 0;
      head.style.left = `${pct}%`;
    }
    root.querySelectorAll<HTMLElement>('.scene-tab').forEach((tab) => {
      tab.setAttribute('role', 'tab');
    });
  };

  const stepScene = (delta: number) => {
    const tabs = Array.from(root.querySelectorAll<HTMLElement>('.scene-tab'));
    if (!tabs.length) return;
    const active = tabs.findIndex((t) => t.classList.contains('active'));
    const next = Math.min(tabs.length - 1, Math.max(0, (active < 0 ? 0 : active) + delta));
    tabs[next]?.click();
  };
  on($('btnPrevScene'), 'click', () => stepScene(-1));
  on($('btnNextScene'), 'click', () => stepScene(1));

  observe($('sceneTabs'), syncScenes, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });

  /* ------------------------------------------------------------ explorer bits */
  const syncExplorerCount = () => {
    const raw = $('objCount')?.textContent?.trim() || '0';
    const [totalRaw, selRaw] = raw.split('·').map((s) => s.trim());
    const total = Number(totalRaw) || 0;
    const selected = selRaw
      ? Number(selRaw.replace(/[^0-9]/g, '')) || 0
      : root.querySelectorAll('#outliner li.selected').length;
    const out = $('explorerCount');
    if (out) out.textContent = `${total} object${total === 1 ? '' : 's'} · ${selected} selected`;
  };

  const outliner = $('outliner');
  let searchTerm = '';
  const applyFilter = () => {
    if (!outliner) return;
    const term = searchTerm.trim().toLowerCase();
    outliner.querySelectorAll<HTMLElement>('li').forEach((li) => {
      const match = !term || (li.textContent || '').toLowerCase().includes(term);
      li.hidden = !match;
    });
    const empty = outliner.querySelector<HTMLElement>('li.placeholder');
    if (empty) empty.hidden = !!term;
  };

  on($('explorerSearch'), 'input', (e) => {
    searchTerm = (e.target as HTMLInputElement).value || '';
    applyFilter();
  });

  observe(outliner, () => {
    applyFilter();
    syncExplorerCount();
  }, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });

  observe($('objCount'), syncExplorerCount, { childList: true, characterData: true, subtree: true });

  /* ----------------------------------------------------------------- splash */
  // The splash is React markup (see SceneComposer.tsx). It is a plain cover
  // screen — no loading bar, Blender-style — and the only way out is the user
  // dismissing it. Hard cut, never a fade.
  const splash = $('splash');
  let splashDone = false;

  const finishSplash = () => {
    if (splashDone || !splash) return;
    splashDone = true;
    splash.hidden = true;
  };

  // Click / tap anywhere (the overlay covers the whole window) dismisses it.
  on(splash, 'click', (e) => {
    e.preventDefault();
    finishSplash();
  });
  // ...and so does Enter / Space / Escape, since the splash is focusable.
  on(splash, 'keydown', (e) => {
    const key = (e as KeyboardEvent).key;
    if (key !== 'Enter' && key !== ' ' && key !== 'Escape') return;
    e.preventDefault();
    finishSplash();
  });

  // Focus the cover screen so Enter / Space / Escape work straight away.
  splash?.focus?.();

  /* ------------------------------------------------------------------- initial */
  renderTitle();
  syncViewportLabel();
  syncShotReadout();
  syncCoords();
  syncGridLabel();
  syncSnapButton();
  syncToggleButtons();
  syncScenes();
  syncExplorerCount();
  if (isMobile()) {
    root.classList.add('collapse-left', 'collapse-right');
  }

  return () => {
    listeners.forEach(([target, type, fn, opts]) => target.removeEventListener(type, fn, opts));
    observers.forEach((mo) => mo.disconnect());
    timers.forEach((t) => window.clearTimeout(t));
    window.clearTimeout(exportTimer);
    pop.remove();
  };
}
