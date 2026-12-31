'use client';

import { useEffect, useRef } from 'react';
import './scene-composer.css';
import './scenes.css';
import './splash.css';

/**
 * Scene Composer shell.
 *
 * The markup here is the static frame that matches the Figma "Scene Composer"
 * design (title bar, menu bar, toolbars, Scene Explorer, viewport workspace,
 * Command Panel, time slider / status bar, dialogs). Everything interactive is
 * driven imperatively from `sceneEngine.ts` (3D + tools) and `uiChrome.ts`
 * (menus, dialogs, readouts, drawers) because both own the DOM nodes they
 * update — React only renders this frame once.
 */
export default function SceneComposer() {
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let disposeEngine: (() => void) | null = null;
    let disposeChrome: (() => void) | null = null;
    let cancelled = false;
    const el = rootRef.current;
    if (!el) return;

    // Chrome first so the shell (and the splash driver) is listening before the
    // engine fires `sc:ready` / `sc:project`; the 3D engine is lazy because
    // three.js only runs in the browser.
    import('./uiChrome')
      .then((mod) => {
        if (cancelled || !rootRef.current) return null;
        disposeChrome = mod.createChrome(rootRef.current) as () => void;
        return import('./sceneEngine');
      })
      .then((mod: any) => {
        if (!mod || cancelled || !rootRef.current) return;
        disposeEngine = mod.createComposer(rootRef.current) as () => void;
      })
      .catch((err) => {
        console.error('Scene Composer failed to start', err);
        // Never leave the splash covering a dead editor.
        rootRef.current?.dispatchEvent(new CustomEvent('sc:ready'));
      });

    return () => {
      cancelled = true;
      if (disposeChrome) disposeChrome();
      if (disposeEngine) disposeEngine();
    };
  }, []);

  return (
    <div className="sc-root" ref={rootRef}>
      {/* ---------------------------------------------------------------- icons */}
      <svg className="sc-sprite" aria-hidden="true" focusable="false">
        <defs>
          <g id="i-open"><path d="M2 5.5h5.5l1.5 2H18v9H2z" /></g>
          <g id="i-save"><path d="M3 3h10l4 4v10H3z" /><path d="M6.5 3v4.5h6V3" /><path d="M6.5 17v-5h7v5" /></g>
          <g id="i-undo"><path d="M7 4 3 8l4 4" /><path d="M3 8h7a5.5 5.5 0 0 1 0 11H7" /></g>
          <g id="i-redo"><path d="M13 4l4 4-4 4" /><path d="M17 8h-7a5.5 5.5 0 0 0 0 11h3" /></g>
          <g id="i-move"><path d="M10 2.5v15M2.5 10h15" /><path d="m10 2.5 2.5 2.5M10 2.5 7.5 5M10 17.5 12.5 15M10 17.5 7.5 15M2.5 10 5 7.5M2.5 10 5 12.5M17.5 10 15 7.5M17.5 10 15 12.5" /></g>
          <g id="i-rotate"><path d="M4 10a6 6 0 1 1 2.2 4.6" /><path d="M4 5.5V10h4.5" /></g>
          <g id="i-scale"><path d="M3 3h5.5v5.5H3z" /><path d="M11.5 11.5H17V17h-5.5z" /><path d="m8.5 8.5 3 3" /></g>
          <g id="i-select"><path d="M6 3v13l3.4-3.4L11.8 17l2.4-1.4-2.4-4.2H16z" /></g>
          <g id="i-world"><circle cx="10" cy="10" r="7.5" /><path d="M2.5 10h15" /><path d="M10 2.5c3 3.6 3 11.4 0 15M10 2.5c-3 3.6-3 11.4 0 15" /></g>
          <g id="i-snap"><path d="M3 10h14" /><path d="M6.5 6.5v7M10 4.5v11M13.5 6.5v7" /></g>
          <g id="i-box"><path d="M10 2.5 17.5 6.5v7L10 17.5 2.5 13.5v-7z" /><path d="m2.5 6.5 7.5 4 7.5-4M10 10.5v7" /></g>
          <g id="i-sphere"><circle cx="10" cy="10" r="7" /><ellipse cx="10" cy="10" rx="7" ry="2.8" /></g>
          <g id="i-cylinder"><ellipse cx="10" cy="5.2" rx="6" ry="2.2" /><path d="M4 5.2v9.6a6 2.2 0 0 0 12 0V5.2" /></g>
          <g id="i-cone"><ellipse cx="10" cy="15.2" rx="6" ry="2.2" /><path d="M4 15.2 10 3l6 12.2" /></g>
          <g id="i-plane"><path d="M3.5 12.5 12 4.5l4.5 3.5-8.5 8z" /></g>
          <g id="i-import"><path d="M10 3v8" /><path d="m6.5 8 3.5 3.5L13.5 8" /><path d="M3 14v3h14v-3" /></g>
          <g id="i-camera"><path d="M3 6.5h4L8.5 4.5h3L13 6.5h4v10H3z" /><circle cx="10" cy="11.2" r="3" /></g>
          <g id="i-export"><path d="M10 13V3" /><path d="m6.5 6.5 3.5-3.5 3.5 3.5" /><path d="M3 14v3h14v-3" /></g>
          <g id="i-weavy"><path d="M3 10h9.5" /><path d="m9 6 4 4-4 4" /><path d="M16.5 4v12" /></g>
          <g id="i-grid"><path d="M3 3h6v6H3zM11 3h6v6h-6zM3 11h6v6H3zM11 11h6v6h-6z" /></g>
          <g id="i-eye"><path d="M2 10s3-5 8-5 8 5 8 5-3 5-8 5-8-5-8-5z" /><circle cx="10" cy="10" r="2.2" /></g>
          <g id="i-lock"><rect x="5" y="9" width="10" height="8" rx="1" /><path d="M7.5 9V7a2.5 2.5 0 0 1 5 0v2" /></g>
          <g id="i-trash"><path d="M4 6h12M8 6V3.5h4V6M6 6l1 11h6l1-11" /></g>
          <g id="i-play"><path d="M6.5 3.5 16 10 6.5 16.5z" /></g>
          <g id="i-prev"><path d="M13 4 7 10l6 6" /></g>
          <g id="i-next"><path d="M7 4l6 6-6 6" /></g>
          <g id="i-zoom"><circle cx="9" cy="9" r="5.5" /><path d="m13 13 4 4" /></g>
          <g id="i-fit"><path d="M3 7V3h4M17 7V3h-4M3 13v4h4M17 13v4h-4" /></g>
          <g id="i-close"><path d="m5 5 10 10M15 5 5 15" /></g>
          <g id="i-plus"><path d="M10 4v12M4 10h12" /></g>
          <g id="i-caret"><path d="m6.5 8 3.5 4 3.5-4" /></g>
          <g id="i-warning"><path d="M10 3.5 17.5 16.5h-15z" /><path d="M10 8.5v3.5M10 14.2v.6" /></g>
          <g id="i-success"><circle cx="10" cy="10" r="7.5" /><path d="m6.4 10 2.6 2.6 4.6-5.2" /></g>
          <g id="i-cube"><path d="M10 2.5 17 6.2v7.6L10 17.5 3 13.8V6.2z" /><path d="m3 6.2 7 3.8 7-3.8M10 10v7.5" /></g>
          <g id="i-mark">
            <path d="M10 2 18 6.5v7L10 18 2 13.5v-7z" fill="#5CA0AE" stroke="none" />
            <path d="M10 2v8M10 10l8-3.5M10 10L2 13.5M10 10v8" stroke="#B6DDE3" strokeWidth="1" fill="none" />
          </g>
          <g id="i-new"><path d="M5 2.5h6l4 4v11H5z" /><path d="M11 2.5v4h4" /><path d="M10 10.5v4.5M7.75 12.75h4.5" /></g>
        </defs>
      </svg>

      <svg className="sc-icon-defs" aria-hidden="true" focusable="false" width="0" height="0">
        <style>{`
          .sc-i { width: 20px; height: 20px; flex: none; fill: none; stroke: currentColor;
                  stroke-width: 1.4; stroke-linecap: round; stroke-linejoin: round; }
        `}</style>
      </svg>

      {/* ------------------------------------------------------ window chrome */}
      <header id="appChrome">
        <div className="titlebar">
          <span className="app-mark-ico" aria-hidden="true">
            <svg viewBox="0 0 20 20" width="20" height="20"><use href="#i-mark" /></svg>
          </span>
          <span className="app-title" id="appTitle">
            Untitled — Scene Composer
          </span>
          <span className="titlebar-line" aria-hidden="true" />
          <div className="caption-buttons">
            <span className="caption-btn is-static" aria-hidden="true">—</span>
            <span className="caption-btn is-static" aria-hidden="true">□</span>
            <button
              type="button"
              className="caption-btn"
              id="btnExit"
              title="Exit Scene Composer"
            >
              ×
            </button>
          </div>
        </div>

        <div className="menubar" id="menuBar" role="menubar">
          <button type="button" className="menu-root" role="menuitem" data-menu="file">File</button>
          <button type="button" className="menu-root" role="menuitem" data-menu="edit">Edit</button>
          <button type="button" className="menu-root" role="menuitem" data-menu="tools">Tools</button>
          <button type="button" className="menu-root" role="menuitem" data-menu="group">Group</button>
          <button type="button" className="menu-root" role="menuitem" data-menu="views">Views</button>
          <button type="button" className="menu-root" role="menuitem" data-menu="create">Create</button>
          <button type="button" className="menu-root" role="menuitem" data-menu="modifiers">Modifiers</button>
          <button type="button" className="menu-root" role="menuitem" data-menu="animation">Animation</button>
          <button type="button" className="menu-root" role="menuitem" data-menu="rendering">Rendering</button>
          <button type="button" className="menu-root" role="menuitem" data-menu="customize">Customize</button>
          <button type="button" className="menu-root" role="menuitem" data-menu="help">Help</button>
          <span className="menubar-line" aria-hidden="true" />
          <button
            type="button"
            className="menubar-workspace"
            title="Workspaces — one workspace in this build"
          >
            Workspaces: Default ▾
          </button>
        </div>

        <div id="toolbar" className="maintoolbar">
          <div className="tb-group">
            <button
              type="button"
              id="btnNewProject"
              className="tb-icon"
              title="New project — start again from an empty scene"
            >
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-new" /></svg>
            </button>
            <button
              type="button"
              id="btnLoadProject"
              className="tb-icon"
              title="Open a saved project (.zip or .json)"
            >
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-open" /></svg>
            </button>
            <button
              type="button"
              id="btnSaveProject"
              className="tb-icon"
              title="Save project (Ctrl+S) — one .zip with project.json + scene.glb"
            >
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-save" /></svg>
            </button>
            <button type="button" id="btnUndo" className="tb-icon" title="Undo (Ctrl+Z)">
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-undo" /></svg>
            </button>
            <button type="button" id="btnRedo" className="tb-icon" title="Redo (Ctrl+Y / Ctrl+Shift+Z)">
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-redo" /></svg>
            </button>
          </div>

          <span className="tb-sep" aria-hidden="true" />

          <div className="tb-group" aria-label="Transform mode">
            <button
              type="button"
              data-mode="select"
              className="tb-icon"
              title="Select only — hides the move/rotate/scale gizmo (Q toggles world/local)"
            >
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-select" /></svg>
            </button>
            <button type="button" data-mode="translate" className="tb-btn active" title="Move (W)">
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-move" /></svg>
              <span>Move</span>
            </button>
            <button type="button" data-mode="rotate" className="tb-btn" title="Rotate (E)">
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-rotate" /></svg>
              <span>Rotate</span>
            </button>
            <button type="button" data-mode="scale" className="tb-btn" title="Scale (R)">
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-scale" /></svg>
              <span>Scale</span>
            </button>
            <button type="button" id="btnSpace" className="tb-btn" title="Toggle world / local gizmo (Q)">
              <span>World ▾</span>
            </button>
            <button
              type="button"
              id="btnSnap"
              className="tb-icon"
              title="Toggle move snapping (Dimensions ▸ Move snap)"
            >
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-snap" /></svg>
            </button>
          </div>

          <span className="tb-sep" aria-hidden="true" />

          <div className="tb-group" aria-label="Add">
            <button type="button" data-add="box" className="tb-btn" title="Add box (1000 mm)">
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-box" /></svg>
              <span>Box</span>
            </button>
            <button type="button" data-add="sphere" className="tb-btn" title="Add sphere (Ø1000 mm)">
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-sphere" /></svg>
              <span>Sphere</span>
            </button>
            <button type="button" data-add="cylinder" className="tb-btn" title="Add cylinder (Ø1000 × 1000 mm)">
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-cylinder" /></svg>
              <span>Cylinder</span>
            </button>
            <button type="button" data-add="cone" className="tb-btn" title="Add cone (Ø1000 × 1000 mm)">
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-cone" /></svg>
              <span>Cone</span>
            </button>
            <button type="button" data-add="plane" className="tb-btn" title="Add plane (2000 × 2000 mm)">
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-plane" /></svg>
              <span>Plane</span>
            </button>
            <button
              type="button"
              id="btnImport"
              className="tb-btn"
              title="Import GLB / GLTF / Gaussian splat .ply / .splat (or drop files on the viewport)"
            >
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-import" /></svg>
              <span>Import…</span>
            </button>
          </div>

          <div className="tb-spacer" />

          <div className="tb-group tb-group-end" aria-label="Output">
            <button type="button" id="btnShot" className="tb-btn" title="Save PNG screenshot (uses the Export-tab ratio)">
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-camera" /></svg>
              <span>Screenshot</span>
            </button>
            <button type="button" id="btnExport" className="tb-btn" title="Export the whole scene as one .glb">
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-export" /></svg>
              <span>Export GLB</span>
            </button>
            <button
              type="button"
              id="btnWeavy"
              className="tb-btn primary"
              title="Copy screenshot and open your Weavy project (then Ctrl+V)"
            >
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-weavy" /></svg>
              <span>Transfer to Weavy</span>
            </button>
          </div>
        </div>

        <div className="viewtoolbar">
          <button
            type="button"
            className="tb-icon drawer-toggle"
            id="btnToggleLeft"
            title="Scene Explorer"
            aria-label="Toggle Scene Explorer"
          >
            ☰
          </button>
          <button
            type="button"
            id="btnGrid"
            className="tb-icon"
            title="Show / hide the grid"
            data-toggle-for="showGrid"
          >
            <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-grid" /></svg>
          </button>
          <span className="tb-sep" aria-hidden="true" />

          <div className="tb-group" aria-label="View">
            <button type="button" data-view="persp" className="tb-btn active" title="Perspective">Persp</button>
            <button type="button" data-view="top" className="tb-btn" title="Top">Top</button>
            <button type="button" data-view="front" className="tb-btn" title="Front">Front</button>
            <button type="button" data-view="right" className="tb-btn" title="Right">Right</button>
            <button type="button" id="btnFocus" className="tb-btn" title="Focus selected (F)">Focus</button>
          </div>

          <span className="tb-sep" aria-hidden="true" />

          <div className="tb-group" aria-label="Display mode">
            <button type="button" data-display="shaded" className="tb-btn active" title="Normal shaded materials">Shaded</button>
            <button
              type="button"
              data-display="canny"
              className="tb-btn"
              title="Freeze current view as line art (static). Orbit/edit locked until Shaded."
            >
              Canny
            </button>
            <button
              type="button"
              data-display="depth"
              className="tb-btn"
              title="Freeze current view as a grayscale depth map (static). Adjust distance with the slider."
            >
              Depth
            </button>
          </div>

          <div className="group depth-slider-group" id="depthSliderGroup" hidden aria-label="Depth distance">
            <label className="depth-slider-label" title="Near objects brighter; pull to change depth falloff">
              Distance
              <input id="depthDistance" type="range" min="0" max="100" step="1" defaultValue="50" />
              <span id="depthDistanceVal">50</span>
            </label>
          </div>

          <div className="tb-spacer" />

          <button type="button" className="tb-btn tb-menu-btn" id="btnViewportLayout" title="Viewport layout">
            Viewport layout ▾
          </button>
          <button
            type="button"
            className="tb-icon drawer-toggle"
            id="btnToggleRight"
            title="Command Panel"
            aria-label="Toggle Command Panel"
          >
            ⚙
          </button>
        </div>
      </header>

      {/* --------------------------------------------------------- workspace */}
      <main className="workspace">
        <aside id="left" className="panel panel-left">
          <div className="panel-head">
            <span className="panel-title">Scene Explorer</span>
            <span className="panel-head-tools">
              <button type="button" className="mini-icon" id="btnCollapseLeft" title="Hide Scene Explorer">
                ‹
              </button>
            </span>
          </div>

          <div className="explorer-filters">
            <span className="filter-icon" aria-hidden="true">
              <svg className="sc-i" viewBox="0 0 20 20"><use href="#i-zoom" /></svg>
            </span>
            <input
              id="explorerSearch"
              className="explorer-search"
              type="search"
              placeholder="Search objects…"
              aria-label="Search objects"
            />
          </div>

          <div className="panel-actions mini">
            <button type="button" id="btnGroup" title="Group the selected objects (Ctrl+G)">Group</button>
            <button type="button" id="btnUngroup" title="Ungroup the selected group (Ctrl+Shift+G)">Ungroup</button>
            <button type="button" id="btnDup" title="Duplicate (Ctrl+D)">Dup</button>
            <button type="button" id="btnDel" className="danger" title="Delete (Del)">
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-trash" /></svg>
            </button>
          </div>

          <div className="explorer-columns" aria-hidden="true">
            <span className="col-eye"><svg className="sc-i" viewBox="0 0 20 20"><use href="#i-eye" /></svg></span>
            <span className="col-lock"><svg className="sc-i" viewBox="0 0 20 20"><use href="#i-lock" /></svg></span>
            <span className="col-name">Name ▴</span>
            <span className="col-type">Type</span>
          </div>

          <ul id="outliner" aria-label="Scene objects" />

          <div className="explorer-status">
            <span id="explorerCount">0 objects · 0 selected</span>
            <small id="objCount" hidden>
              0
            </small>
          </div>
        </aside>

        <section id="workspace" className="viewport-workspace">
          <div id="scenesBar">
            <span className="scenes-label">Saved views</span>
            <span className="tb-sep" aria-hidden="true" />
            <div id="sceneTabs" role="tablist" aria-label="Scenes" />
            <div className="scene-actions">
              <button type="button" id="btnAddScene" title="Save the current view as a new scene">
                <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-plus" /></svg>
                <span>Scene</span>
              </button>
              <button type="button" id="btnPlayScenes" title="Play through all scenes">
                <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-play" /></svg>
                <span>Play</span>
              </button>
              <button type="button" id="btnShotScenes" title="Download one PNG per scene">
                <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-camera" /></svg>
                <span>All</span>
              </button>
            </div>
          </div>

          <section id="viewport">
            <canvas id="overlay" />
            {/* Static OpenCV Canny freeze — shown only while Canny mode is active */}
            <canvas id="cannyFreeze" hidden aria-hidden="true" />
            <div id="cannyBusy" hidden aria-live="polite">
              Generating Canny…
            </div>
            <div id="dropHint">Drop .glb / .gltf / .ply / .splat to import</div>

            <div className="viewport-label" aria-hidden="true">
              <span className="vp-chip">[ + ]</span>
              <span className="vp-chip" id="vpViewName">[ Perspective ]</span>
              <span className="vp-chip" id="vpDisplayMode">[ Shaded ]</span>
            </div>
            <div className="viewport-cube" aria-hidden="true" title="View cube">
              <svg className="sc-i" viewBox="0 0 20 20"><use href="#i-cube" /></svg>
            </div>
            <div className="viewport-tripod" aria-hidden="true">
              <span className="axis axis-z">Z</span>
              <span className="axis axis-x">X</span>
              <span className="axis axis-y">Y</span>
            </div>
            <div className="viewport-readout" id="viewportReadout" aria-hidden="true">
              —
            </div>

            <div id="sceneMenu" role="menu" hidden>
              <button type="button" data-act="update" role="menuitem">⟳ Update scene (current view)</button>
              <button type="button" data-act="rename" role="menuitem">✎ Rename</button>
              <button type="button" data-act="left" role="menuitem">← Move left</button>
              <button type="button" data-act="right" role="menuitem">→ Move right</button>
              <hr />
              <button type="button" data-act="delete" role="menuitem" className="danger">
                🗑 Delete scene
              </button>
            </div>
          </section>
        </section>

        <aside id="right" className="panel panel-right">
          <div className="panel-head">
            <span className="panel-title">Command Panel</span>
            <span className="panel-head-tools">
              <button type="button" className="mini-icon" id="btnCollapseRight" title="Hide Command Panel">
                ›
              </button>
            </span>
          </div>

          <nav className="tabs" role="tablist">
            <button type="button" data-tab="object" className="active">Object</button>
            <button type="button" data-tab="dims">Dimensions</button>
            <button type="button" data-tab="scene">Scene</button>
            <button type="button" data-tab="export">Export</button>
          </nav>

          <div className="panel-scroll">
            {/* ------------------------------------------------------- OBJECT */}
            <div className="tabpanel" id="tab-object">
              <p className="empty" data-empty>
                Select an object in Scene Explorer or a viewport.
              </p>

              <details className="rollout" open>
                <summary>Object Properties</summary>
                <div className="rollout-body">
                  <label>
                    Name <input id="objName" type="text" />
                  </label>
                  <label className="inline">
                    <input id="objLock" type="checkbox" /> Lock — no move / rotate / scale / delete (L)
                  </label>
                </div>
              </details>

              <details className="rollout" id="matControls" open>
                <summary>Material</summary>
                <div className="rollout-body">
                  <label>
                    Color <input id="matColor" type="color" defaultValue="#c8c8c8" />
                  </label>
                  <label>
                    Roughness <span className="val" id="matRoughVal">0.50</span>
                    <input id="matRough" type="range" min="0" max="1" step="0.01" defaultValue="0.5" />
                  </label>
                  <label>
                    Metalness <span className="val" id="matMetalVal">0.00</span>
                    <input id="matMetal" type="range" min="0" max="1" step="0.01" defaultValue="0" />
                  </label>
                  <p className="note">Material changes apply to every mesh inside the selected object.</p>
                </div>
              </details>

              <details className="rollout" id="splatControls" hidden>
                <summary>Gaussian Splat</summary>
                <div className="rollout-body">
                  <p className="readout" id="splatInfo">
                    —
                  </p>
                  <label>
                    Splat size <span className="val" id="splatSizeVal">1.00×</span>
                    <input id="splatSize" type="range" min="0.2" max="3" step="0.05" defaultValue="1" />
                  </label>
                  <label>
                    Opacity <span className="val" id="splatOpacityVal">100%</span>
                    <input id="splatOpacity" type="range" min="0.05" max="1" step="0.01" defaultValue="1" />
                  </label>
                  <p className="note">
                    Splats show in the viewport, screenshots, Canny and Transfer to Weavy, and are saved inside the
                    project .zip. They are not included in Export GLB.
                  </p>
                </div>
              </details>
            </div>

            {/* --------------------------------------------------- DIMENSIONS */}
            <div className="tabpanel" id="tab-dims" hidden>
              <details className="rollout" open>
                <summary>Transform Type-In</summary>
                <div className="rollout-body">
                  <p className="empty" id="dimsEmpty">
                    Select an object (Ctrl+click multi). Pos/Rot apply to all selected.
                  </p>

                  <div className="rollout-sub">
                    <span>Size</span>
                    <span className="sub-units">mm</span>
                    <label className="inline tight">
                      <input id="lockRatio" type="checkbox" /> Lock ratio
                    </label>
                  </div>
                  <div className="xyz">
                    <label>
                      W <small>X</small>
                      <input id="dimW" type="number" step="50" min="0" data-step-mm="50" />
                    </label>
                    <label>
                      H <small>Y</small>
                      <input id="dimH" type="number" step="50" min="0" data-step-mm="50" />
                    </label>
                    <label>
                      D <small>Z</small>
                      <input id="dimD" type="number" step="50" min="0" data-step-mm="50" />
                    </label>
                  </div>

                  <div className="rollout-sub">
                    <span>Position</span>
                    <span className="sub-units">mm</span>
                  </div>
                  <div className="xyz">
                    <label>
                      X<input id="posX" type="number" step="50" data-step-mm="50" />
                    </label>
                    <label>
                      Y<input id="posY" type="number" step="50" data-step-mm="50" />
                    </label>
                    <label>
                      Z<input id="posZ" type="number" step="50" data-step-mm="50" />
                    </label>
                  </div>

                  <div className="rollout-sub">
                    <span>Rotation</span>
                    <span className="sub-units">°</span>
                  </div>
                  <div className="xyz">
                    <label>
                      X<input id="rotX" type="number" step="1" />
                    </label>
                    <label>
                      Y<input id="rotY" type="number" step="1" />
                    </label>
                    <label>
                      Z<input id="rotZ" type="number" step="1" />
                    </label>
                  </div>

                  <div className="row">
                    <button type="button" id="btnResetScale">Reset scale</button>
                    <button type="button" id="btnGround">Place on ground</button>
                  </div>
                </div>
              </details>

              <details className="rollout" open>
                <summary>Scene Bounds</summary>
                <div className="rollout-body">
                  <p className="readout" id="sceneBounds">
                    —
                  </p>
                </div>
              </details>

              <details className="rollout" open>
                <summary>Units &amp; Grid</summary>
                <div className="rollout-body">
                  <label>
                    Import units
                    <select id="importUnits">
                      <option value="m">Metres (glTF default)</option>
                      <option value="cm">Centimetres</option>
                      <option value="mm">Millimetres</option>
                      <option value="in">Inches</option>
                    </select>
                  </label>
                  <label>
                    Splat up-axis (.ply / .splat)
                    <select id="splatUp">
                      <option value="ydown">Y-down (3DGS / COLMAP / SuperSplat)</option>
                      <option value="yup">Y-up</option>
                      <option value="zup">Z-up</option>
                    </select>
                  </label>
                  <label>
                    Grid spacing
                    <select id="gridSpacing">
                      <option value="10">10 mm</option>
                      <option value="100">100 mm</option>
                      <option value="1000">1000 mm</option>
                    </select>
                  </label>
                  <label>
                    Move snap
                    <select id="moveSnap">
                      <option value="0">Off</option>
                      <option value="1">1 mm</option>
                      <option value="10">10 mm</option>
                      <option value="50">50 mm</option>
                      <option value="100">100 mm</option>
                      <option value="500">500 mm</option>
                      <option value="1000">1000 mm</option>
                    </select>
                  </label>
                  <label>
                    Rotate snap
                    <select id="rotSnap">
                      <option value="0">Off</option>
                      <option value="5">5°</option>
                      <option value="15">15°</option>
                      <option value="45">45°</option>
                      <option value="90">90°</option>
                    </select>
                  </label>
                  <p className="note">
                    1 scene unit = 1 metre. Values show in mm; GLB export stays in metres, so it opens at the right
                    size in Blender / Revit.
                  </p>
                </div>
              </details>

              <details className="rollout" open>
                <summary>Overlay</summary>
                <div className="rollout-body">
                  <label className="inline">
                    <input id="showDims" type="checkbox" /> Show dimension lines in viewport
                  </label>
                  <label className="inline">
                    <input id="dimsInShot" type="checkbox" /> Include dimension lines in screenshot
                  </label>
                </div>
              </details>
            </div>

            {/* -------------------------------------------------------- SCENE */}
            <div className="tabpanel" id="tab-scene" hidden>
              <details className="rollout" open>
                <summary>Environment &amp; Lighting</summary>
                <div className="rollout-body">
                  <label>
                    Background <input id="bgColor" type="color" />
                  </label>
                  <label>
                    Ambient light <input id="ambientInt" type="range" min="0" max="3" step="0.05" />
                  </label>
                  <label>
                    Sun light <input id="sunInt" type="range" min="0" max="6" step="0.05" />
                  </label>
                  <label>
                    Sun direction <input id="sunAz" type="range" min="0" max="360" step="1" />
                  </label>
                  <div className="toggle-row">
                    <label className="inline">
                      <input id="shadows" type="checkbox" /> Shadows
                    </label>
                    <label className="inline">
                      <input id="showGrid" type="checkbox" /> Grid
                    </label>
                  </div>
                </div>
              </details>

              <details className="rollout" open>
                <summary>Camera Lens</summary>
                <div className="rollout-body">
                  <label htmlFor="focalLength" title="35 mm full-frame equivalent — lower is wider, higher is tighter">
                    Focal length <span className="val" id="focalVal">30 mm · 43.6°</span>
                    <input id="focalLength" type="range" min="8" max="200" step="1" defaultValue="30" />
                  </label>
                  <p className="note">
                    One lens for the viewport, screenshots and every scene. Persp / Front / Top / Right keep the
                    current lens; a saved scene remembers the lens it was taken with.
                  </p>
                </div>
              </details>

              <details className="rollout" open>
                <summary>Near Clipping Plane</summary>
                <div className="rollout-body">
                  <label htmlFor="nearClip" title="Everything closer to the camera than this is cut away — meshes and gaussian splats alike">
                    Near clip <span className="val" id="nearClipVal">10 mm</span>
                  </label>
                  <div className="clip-row">
                    <input
                      id="nearClip"
                      type="range"
                      min="0"
                      max="1000"
                      step="1"
                      defaultValue="250"
                      aria-label="Near clipping plane slider (1 mm to 10 m, logarithmic)"
                      title="1 mm at the left end, 10 m at the right end"
                    />
                    <input
                      id="nearClipNum"
                      type="number"
                      min="1"
                      step="10"
                      defaultValue="10"
                      aria-label="Near clipping plane in millimetres"
                      title="Type any distance in mm — no upper limit"
                    />
                  </div>
                  <p className="note">
                    Cuts away everything closer to the camera than this distance, so you can fly inside a room or a
                    gaussian splat and look through the near wall. Splats are cropped in the splat shader, meshes by
                    the camera itself. Applies to the viewport, screenshots, Canny, Depth and Transfer to Weavy.
                  </p>
                </div>
              </details>

              <details className="rollout" open>
                <summary>Performance</summary>
                <div className="rollout-body">
                  <label className="inline">
                    <input id="splatLod" type="checkbox" /> Fast Gaussian-splat preview while moving
                  </label>
                  <label>
                    Detail when still
                    <select id="splatStill">
                      <option value="auto">Auto — as much as the GPU keeps up with</option>
                      <option value="fast">Fast — about 600k splats</option>
                      <option value="max">Maximum — up to 4M splats</option>
                    </select>
                  </label>
                  <p className="note">
                    Moving the view draws a light point preview of the splats; about 0.15 s after you stop, full
                    quality gaussian splats are drawn instantly. Screenshots, Canny and Transfer to Weavy always use
                    the still quality.
                  </p>
                </div>
              </details>

              <details className="rollout" open>
                <summary>Scenes (Saved Views)</summary>
                <div className="rollout-body">
                  <p className="note">Each scene above the viewport saves the current view.</p>
                  <label className="inline">
                    <input id="sceneSaveVis" type="checkbox" /> Hidden / visible objects
                  </label>
                  <label className="inline">
                    <input id="sceneSaveEnv" type="checkbox" /> Sun direction, light &amp; shadows
                  </label>
                  <label>
                    Transition time (s)
                    <input id="sceneTransition" type="number" min="0.2" max="10" step="0.1" />
                  </label>
                  <label>
                    Pause between scenes when playing (s)
                    <input id="scenePause" type="number" min="0" max="30" step="0.1" />
                  </label>
                  <p className="note">
                    Click a tab to fly to it · double-click to rename · right-click to update, reorder or delete ·
                    PgUp / PgDn for previous / next.
                  </p>
                </div>
              </details>
            </div>

            {/* ------------------------------------------------------- EXPORT */}
            <div className="tabpanel" id="tab-export" hidden>
              <details className="rollout" open>
                <summary>Output</summary>
                <div className="rollout-body">
                  <label>
                    File name <input id="fileName" type="text" />
                  </label>
                </div>
              </details>

              <details className="rollout" open>
                <summary>Screenshot</summary>
                <div className="rollout-body">
                  <label>
                    Aspect ratio
                    <select id="shotAspect">
                      <option value="viewport">Viewport (match screen)</option>
                      <optgroup label="Square">
                        <option value="1:1">1:1 — Square</option>
                      </optgroup>
                      <optgroup label="Landscape">
                        <option value="5:4">5:4</option>
                        <option value="4:3">4:3 — Classic</option>
                        <option value="3:2">3:2 — Photo</option>
                        <option value="16:10">16:10</option>
                        <option value="16:9">16:9 — HD / Widescreen</option>
                        <option value="1.85:1">1.85:1 — Cinema</option>
                        <option value="2:1">2:1 — Univisium</option>
                        <option value="21:9">21:9 — Ultrawide</option>
                        <option value="2.39:1">2.39:1 — Cinemascope</option>
                        <option value="3:1">3:1 — Panorama</option>
                        <option value="4:1">4:1 — Wide banner</option>
                      </optgroup>
                      <optgroup label="Portrait">
                        <option value="4:5">4:5 — Instagram portrait</option>
                        <option value="3:4">3:4</option>
                        <option value="2:3">2:3 — Photo portrait</option>
                        <option value="10:16">10:16</option>
                        <option value="9:16">9:16 — Stories / Reels</option>
                        <option value="1:2">1:2</option>
                        <option value="9:21">9:21 — Tall phone</option>
                        <option value="1:3">1:3 — Tall banner</option>
                      </optgroup>
                      <optgroup label="Paper (ISO A-series)">
                        <option value="1.4142:1">A4 / A3 landscape (√2:1)</option>
                        <option value="1:1.4142">A4 / A3 portrait (1:√2)</option>
                      </optgroup>
                      <optgroup label="Custom">
                        <option value="custom">Custom W : H…</option>
                      </optgroup>
                    </select>
                  </label>
                  <div className="ratio-custom" id="ratioCustomRow" hidden>
                    <label>
                      W<input id="customW" type="number" min="0.01" step="0.01" />
                    </label>
                    <span className="ratio-colon">:</span>
                    <label>
                      H<input id="customH" type="number" min="0.01" step="0.01" />
                    </label>
                  </div>
                  <label>
                    Resolution (long edge)
                    <select id="shotRes">
                      <option value="viewport">Viewport</option>
                      <option value="1024">1024 px</option>
                      <option value="2048">2048 px</option>
                      <option value="4096">4096 px</option>
                    </select>
                  </label>
                  <p className="readout" id="shotSize">
                    —
                  </p>
                  <label className="inline">
                    <input id="showFrame" type="checkbox" /> Show frame guide in viewport
                  </label>
                  <label className="inline">
                    <input id="shotTransparent" type="checkbox" /> Transparent background
                  </label>
                  <label className="inline">
                    <input id="shotGrid" type="checkbox" /> Include grid
                  </label>
                  <div className="row">
                    <button type="button" data-proxy="btnShot">Screenshot</button>
                    <button type="button" data-proxy="btnExport">Export GLB</button>
                  </div>
                </div>
              </details>

              <details className="rollout" open>
                <summary>Transfer to Weavy</summary>
                <div className="rollout-body">
                  <label>
                    Weavy project link
                    <input id="weavyUrl" type="url" placeholder="https://app.weavy.ai/flow/…" spellCheck={false} />
                  </label>
                  <label className="inline">
                    <input id="openWeavy" type="checkbox" /> Open this link after copying
                  </label>
                  <p className="note">
                    Transfer copies a PNG of the <b>current display mode</b>. In <b>Canny</b> it sends the frozen
                    OpenCV line-art. Click the canvas in Weavy and press <b>Ctrl+V</b>. If the clipboard is blocked,
                    the PNG downloads instead.
                  </p>
                  <div className="row">
                    <button type="button" data-proxy="btnWeavy">Transfer to Weavy</button>
                  </div>
                </div>
              </details>

              <details className="rollout" open>
                <summary>Project File</summary>
                <div className="rollout-body">
                  <p className="note">
                    <b>Save Project</b> downloads ONE <b>.zip</b> containing <b>project.json</b> (scenes, settings,
                    imported GLBs) and <b>scene.glb</b>. Open Project accepts the .zip directly (or an older .json).
                  </p>
                  <div className="row">
                    <button type="button" data-proxy="btnSaveProject">Save Project</button>
                    <button type="button" data-proxy="btnLoadProject">Open Project</button>
                  </div>
                </div>
              </details>
            </div>
          </div>
        </aside>
      </main>

      {/* ------------------------------------------------- time slider / status */}
      <footer className="bottom">
        <div className="time-ruler" id="timeRuler" aria-hidden="true">
          <div className="ruler-ticks" id="rulerTicks" />
          <div className="ruler-playhead" id="rulerPlayhead" />
        </div>

        <div className="playback">
          <span className="readout-box" id="timelinePos">0 / 0</span>
          <span className="tb-sep" aria-hidden="true" />
          <span className="track-label">Track Bar</span>
          <div className="tb-spacer" />
          <span className="coord" id="coordX">X: 0.0</span>
          <span className="coord" id="coordY">Y: 0.0</span>
          <span className="coord" id="coordZ">Z: 0.0</span>
          <span className="tb-sep" aria-hidden="true" />
          <button type="button" className="tb-icon" id="btnPrevScene" title="Previous scene (PgUp)">
            <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-prev" /></svg>
          </button>
          <button type="button" className="tb-icon" data-proxy="btnPlayScenes" title="Play through all scenes">
            <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-play" /></svg>
          </button>
          <button type="button" className="tb-icon" id="btnNextScene" title="Next scene (PgDn)">
            <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-next" /></svg>
          </button>
          <span className="tb-sep" aria-hidden="true" />
          <button
            type="button"
            className="tb-icon"
            data-proxy="btnFocus"
            title="Frame the selection (F)"
          >
            <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-fit" /></svg>
          </button>
          <button type="button" className="tb-icon" data-toggle-for="showGrid" title="Show / hide the grid">
            <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-grid" /></svg>
          </button>
        </div>

        <div id="status" className="statusbar">
          <span className="status-state" id="statusState">Ready</span>
          <span className="status-sep" aria-hidden="true">│</span>
          <span className="status-hints">
            Click select · Double-click drill into group · Ctrl+click multi · W/E/R move/rotate/scale ·
            Shift+rotate 5° snap · F focus · H hide · L lock · Ctrl+G group · Ctrl+Shift+G ungroup · Ctrl+Z/Y
            undo/redo · Ctrl+S save · Del delete · Esc deselect
          </span>
          <div className="tb-spacer" />
          <span className="status-grid" id="statusGrid">Grid: 100 mm</span>
        </div>
      </footer>

      {/* ------------------------------------------------------------ dialogs */}
      <div id="panelScrim" hidden />
      <div className="dialog-layer" id="dialogLayer" hidden>
        <div className="dialog" id="dialogExit" role="dialog" aria-modal="true" aria-labelledby="dlgExitTitle" hidden>
          <div className="dialog-title">
            <span className="app-mark" aria-hidden="true">◆</span>
            <span id="dlgExitTitle">Exit Scene Composer</span>
            <button type="button" className="dialog-close" data-dialog-close="exit" aria-label="Close">
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-close" /></svg>
            </button>
          </div>
          <div className="dialog-message">
            <span className="dialog-glyph warn" aria-hidden="true">
              <svg className="sc-i" viewBox="0 0 20 20"><use href="#i-warning" /></svg>
            </span>
            <div className="dialog-copy">
              <h3 id="dlgExitHeading">Save changes before exiting?</h3>
              <p id="dlgExitMessage">
                “Untitled” has unsaved changes. If you exit without saving, those changes will be lost.
              </p>
            </div>
          </div>
          <div className="dialog-actions">
            <button type="button" data-dialog-close="exit">Cancel</button>
            <button type="button" id="btnExitWithoutSaving">Exit Without Saving</button>
            <button type="button" className="primary" id="btnSaveAndExit">Save &amp; Exit</button>
          </div>
        </div>

        <div className="dialog" id="dialogNewProject" role="dialog" aria-modal="true" aria-labelledby="dlgNewTitle" hidden>
          <div className="dialog-title">
            <span className="app-mark" aria-hidden="true">◆</span>
            <span id="dlgNewTitle">New Project</span>
            <button type="button" className="dialog-close" data-dialog-close="newProject" aria-label="Close">
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-close" /></svg>
            </button>
          </div>
          <div className="dialog-message">
            <span className="dialog-glyph warn" aria-hidden="true">
              <svg className="sc-i" viewBox="0 0 20 20"><use href="#i-warning" /></svg>
            </span>
            <div className="dialog-copy">
              <h3>Start a new project?</h3>
              <p>
                The current scene is replaced by an empty one. Save it first if you want to keep it — this
                can’t be undone.
              </p>
            </div>
          </div>
          <div className="dialog-actions">
            <button type="button" data-dialog-close="newProject">Cancel</button>
            <button type="button" className="primary" id="btnNewProjectConfirm" data-dialog-close="newProject">
              New Project
            </button>
          </div>
        </div>

        <div className="dialog" id="dialogSaveFailed" role="alertdialog" aria-modal="true" aria-labelledby="dlgSaveTitle" hidden>
          <div className="dialog-title">
            <span className="app-mark" aria-hidden="true">◆</span>
            <span id="dlgSaveTitle">Save Project</span>
            <button type="button" className="dialog-close" data-dialog-close="saveFailed" aria-label="Close">
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-close" /></svg>
            </button>
          </div>
          <div className="dialog-message">
            <span className="dialog-glyph danger" aria-hidden="true">
              <svg className="sc-i" viewBox="0 0 20 20"><use href="#i-warning" /></svg>
            </span>
            <div className="dialog-copy">
              <h3>Couldn’t save the project</h3>
              <p>Your changes are still open. Try saving again or choose a different location.</p>
            </div>
          </div>
          <div className="dialog-actions">
            <button type="button" data-dialog-close="saveFailed">Cancel</button>
            <button type="button" data-proxy="btnSaveProject" data-dialog-close="saveFailed">Save As…</button>
            <button type="button" className="primary" data-proxy="btnSaveProject" data-dialog-close="saveFailed">
              Retry
            </button>
          </div>
        </div>

        <div className="dialog" id="dialogImportFailed" role="alertdialog" aria-modal="true" aria-labelledby="dlgImportTitle" hidden>
          <div className="dialog-title">
            <span className="app-mark" aria-hidden="true">◆</span>
            <span id="dlgImportTitle">Import Scene</span>
            <button type="button" className="dialog-close" data-dialog-close="importFailed" aria-label="Close">
              <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-close" /></svg>
            </button>
          </div>
          <div className="dialog-message">
            <span className="dialog-glyph danger" aria-hidden="true">
              <svg className="sc-i" viewBox="0 0 20 20"><use href="#i-warning" /></svg>
            </span>
            <div className="dialog-copy">
              <h3>Couldn’t import the file</h3>
              <p>
                The selected file couldn’t be read. Nothing was added to the scene. Try choosing a different file.
              </p>
            </div>
          </div>
          <div className="dialog-actions">
            <button type="button" data-dialog-close="importFailed">Cancel</button>
            <button type="button" className="primary" data-proxy="btnImport" data-dialog-close="importFailed">
              Choose File…
            </button>
          </div>
        </div>
      </div>

      {/* Export complete notification (bottom-right) */}
      <div className="export-toast" id="exportToast" role="status" hidden>
        <div className="export-toast-head">
          <span className="dialog-glyph ok" aria-hidden="true">
            <svg className="sc-i" viewBox="0 0 20 20"><use href="#i-success" /></svg>
          </span>
          <div className="export-toast-copy">
            <strong>GLB export complete</strong>
            <span id="exportToastFile">scene.glb</span>
          </div>
          <button type="button" className="dialog-close" id="btnExportToastClose" aria-label="Dismiss">
            <svg className="sc-i" viewBox="0 0 20 20" aria-hidden="true"><use href="#i-close" /></svg>
          </button>
        </div>
        <div className="export-toast-actions">
          <button type="button" id="btnShowInFolder">Show in Folder</button>
        </div>
      </div>

      <div id="toast" role="status" aria-live="polite" />

      <input id="fileInput" type="file" accept=".glb,.gltf,.ply,.splat" multiple hidden />
      <input
        id="projectFileInput"
        type="file"
        accept=".zip,.json,application/zip,application/json"
        hidden
      />

      {/* ------------------------------------------------------------ splash */}
      {/* Matches the Figma "Scene Composer · Splash" frame (node 2:1769) — no
          progress bar, Blender-style: it just sits there until the user clicks
          (or presses Enter/Space/Escape), then it disappears instantly. */}
      <div
        className="sc-splash"
        id="splash"
        role="dialog"
        aria-modal="true"
        aria-label="Scene Composer"
        tabIndex={0}
      >
        <div className="splash-window">
          <div className="splash-titlebar">
            <img
              className="splash-mark"
              src="/splash/scene-composer-mark.svg"
              alt=""
              width={20}
              height={20}
            />
            <span className="splash-appname">Scene Composer</span>
          </div>

          <div className="splash-body">
            <div className="splash-copy">
              <p className="splash-kicker">3D DESKTOP WORKSPACE</p>
              <h1 className="splash-heading">
                <span>Scene</span>
                <span>Composer</span>
              </h1>
              <p className="splash-tagline">Model, frame and export your scenes.</p>
            </div>

            <div className="splash-viewport">
              <img
                className="splash-art"
                src="/splash/project-grid-box-mesh.svg"
                alt=""
                width={500}
                height={454}
              />
              <span className="splash-vp-label">[ Perspective ]  [ Edged Faces ]</span>
              <span className="splash-vp-caption">BOX  /  STANDARD PRIMITIVE</span>
            </div>
          </div>

          <div className="splash-border" aria-hidden="true" />
        </div>
      </div>
    </div>
  );
}
