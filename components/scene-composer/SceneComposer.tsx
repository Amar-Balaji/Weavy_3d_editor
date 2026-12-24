'use client';

import { useEffect, useRef } from 'react';
import './scene-composer.css';
import './scenes.css';

export default function SceneComposer() {
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let dispose: (() => void) | null = null;
    let cancelled = false;
    // Three.js only runs in the browser -> load it lazily on mount
    import('./sceneEngine').then((mod: any) => {
      const el = rootRef.current;
      if (cancelled || !el) return;
      dispose = mod.createComposer(el) as () => void;
    });
    return () => {
      cancelled = true;
      if (dispose) dispose();
    };
  }, []);

  return (
    <div className="sc-root" ref={rootRef}>
      <header id="toolbar">
        <div className="brand">◆ Scene Composer</div>

        <div className="group" aria-label="Add">
          <button type="button" data-add="box" title="Add box (1000 mm)">Box</button>
          <button type="button" data-add="sphere" title="Add sphere (Ø1000 mm)">Sphere</button>
          <button type="button" data-add="cylinder" title="Add cylinder (Ø1000 × 1000 mm)">Cylinder</button>
          <button type="button" data-add="cone" title="Add cone (Ø1000 × 1000 mm)">Cone</button>
          <button type="button" data-add="plane" title="Add plane (2000 × 2000 mm)">Plane</button>
          <button type="button" id="btnImport" title="Import GLB / GLTF / Gaussian splat .ply / .splat (or drop files on the viewport)">Import…</button>
        </div>

        <div className="group" aria-label="Transform mode">
          <button type="button" data-mode="translate" className="active" title="Move (W)">Move</button>
          <button type="button" data-mode="rotate" title="Rotate (E)">Rotate</button>
          <button type="button" data-mode="scale" title="Scale (R)">Scale</button>
          <button type="button" id="btnSpace" title="Toggle world / local gizmo (Q)">World</button>
        </div>

        <div className="group" aria-label="History">
          <button type="button" id="btnUndo" title="Undo (Ctrl+Z)">↶ Undo</button>
          <button type="button" id="btnRedo" title="Redo (Ctrl+Y / Ctrl+Shift+Z)">↷ Redo</button>
        </div>

        <div className="group" aria-label="Project">
          <button type="button" id="btnSaveProject" title="Save project (Ctrl+S): one .zip with the .json + .glb inside">💾 Save Project</button>
          <button type="button" id="btnLoadProject" title="Open a saved project (.zip or .json)">📂 Open Project</button>
        </div>

        <div className="group" aria-label="Display mode">
          <button type="button" data-display="shaded" className="active" title="Normal shaded materials">Shaded</button>
          <button type="button" data-display="canny" title="Freeze current view as line art (static). Orbit/edit locked until Shaded.">Canny</button>
          <button type="button" data-display="depth" title="Freeze current view as a grayscale depth map (static). Adjust distance with the slider.">Depth</button>
        </div>
        <div className="group depth-slider-group" id="depthSliderGroup" hidden aria-label="Depth distance">
          <label className="depth-slider-label" title="Near objects brighter; pull to change depth falloff">
            Distance
            <input id="depthDistance" type="range" min="0" max="100" step="1" defaultValue="50" />
            <span id="depthDistanceVal">50</span>
          </label>
        </div>

        <div className="group" aria-label="View">
          <button type="button" data-view="persp" title="Perspective">Persp</button>
          <button type="button" data-view="front" title="Front">Front</button>
          <button type="button" data-view="top" title="Top">Top</button>
          <button type="button" data-view="right" title="Right">Right</button>
          <button type="button" id="btnFocus" title="Focus selected (F)">Focus</button>
        </div>

        <div className="spacer"></div>

        <div className="group" aria-label="Output">
          <button type="button" id="btnShot" title="Save PNG screenshot (uses the Export-tab ratio)">Screenshot</button>
          <button type="button" id="btnExport" title="Export the whole scene as one .glb">Export GLB</button>
          <button type="button" id="btnWeavy" className="primary" title="Copy screenshot and open your Weavy project (then Ctrl+V)">Transfer to Weavy ➜</button>
        </div>
      </header>

      <main>
        <aside id="left">
          <div className="panel-head">
            <span>Objects <small id="objCount">0</small></span>
          </div>
          <div className="panel-actions mini">
            <button type="button" id="btnGroup" title="Group the selected objects (Ctrl+G)">⊞ Group</button>
            <button type="button" id="btnUngroup" title="Ungroup the selected group (Ctrl+Shift+G)">⊟ Ungroup</button>
            <button type="button" id="btnDup" title="Duplicate (Ctrl+D)">Dup</button>
            <button type="button" id="btnDel" title="Delete (Del)">Del</button>
          </div>
          <ul id="outliner"></ul>
        </aside>

        <section id="viewport">
          <canvas id="overlay"></canvas>
          {/* Static OpenCV Canny freeze — shown only while Canny mode is active */}
          <canvas id="cannyFreeze" hidden aria-hidden="true"></canvas>
          <div id="cannyBusy" hidden aria-live="polite">Generating Canny…</div>
          <div id="dropHint">Drop .glb / .gltf / .ply / .splat to import</div>

          {/* SKETCHUP-STYLE SCENES BAR */}
          <div id="scenesBar">
            <div id="sceneTabs" role="tablist" aria-label="Scenes"></div>
            <div className="scene-actions">
              <button type="button" id="btnAddScene" title="Save the current view as a new scene">＋ Scene</button>
              <button type="button" id="btnPlayScenes" title="Play through all scenes">▶ Play</button>
              <button type="button" id="btnShotScenes" title="Download one PNG per scene">📷 All</button>
            </div>
          </div>
          <div id="sceneMenu" role="menu" hidden>
            <button type="button" data-act="update" role="menuitem">⟳ Update scene (current view)</button>
            <button type="button" data-act="rename" role="menuitem">✎ Rename</button>
            <button type="button" data-act="left" role="menuitem">← Move left</button>
            <button type="button" data-act="right" role="menuitem">→ Move right</button>
            <hr />
            <button type="button" data-act="delete" role="menuitem" className="danger">🗑 Delete scene</button>
          </div>
        </section>

        <aside id="right">
          <nav className="tabs" role="tablist">
            <button type="button" data-tab="object">Object</button>
            <button type="button" data-tab="dims" className="active">Dimensions</button>
            <button type="button" data-tab="scene">Scene</button>
            <button type="button" data-tab="export">Export</button>
          </nav>

          {/* OBJECT */}
          <div className="tabpanel" id="tab-object" hidden>
            <p className="empty" data-empty>Select an object.</p>
            <label>Name <input id="objName" type="text" /></label>
            <label className="inline"><input id="objLock" type="checkbox" /> 🔒 Lock — no move / rotate / scale / delete (L)</label>
            <div id="matControls">
            <label>Color <input id="matColor" type="color" defaultValue="#c8c8c8" /></label>
            <label>Roughness <span className="val" id="matRoughVal">0.50</span>
              <input id="matRough" type="range" min="0" max="1" step="0.01" defaultValue="0.5" /></label>
            <label>Metalness <span className="val" id="matMetalVal">0.00</span>
              <input id="matMetal" type="range" min="0" max="1" step="0.01" defaultValue="0" /></label>
          </div>
          <div id="splatControls" hidden>
            <h4>Gaussian splat</h4>
            <p className="readout" id="splatInfo">—</p>
            <label>Splat size <span className="val" id="splatSizeVal">1.00×</span>
              <input id="splatSize" type="range" min="0.2" max="3" step="0.05" defaultValue="1" /></label>
            <label>Opacity <span className="val" id="splatOpacityVal">100%</span>
              <input id="splatOpacity" type="range" min="0.05" max="1" step="0.01" defaultValue="1" /></label>
            <p className="note">Splats show in the viewport, screenshots, Canny and Transfer to Weavy, and are saved inside the project .zip. They are not included in Export GLB.</p>
          </div>
          <p className="note">Material changes apply to every mesh inside the selected object.</p>
          </div>

          {/* DIMENSIONS (mm) */}
          <div className="tabpanel" id="tab-dims">
            <p className="empty" id="dimsEmpty">Select an object (Ctrl+click multi). Pos/Rot apply to all selected.</p>
            <h4>Size <small>(mm)</small>
              <label className="inline"><input id="lockRatio" type="checkbox" /> 🔒 Lock ratio</label></h4>
            <div className="xyz">
              <label>W <small>X</small><input id="dimW" type="number" step="0.1" min="0" /></label>
              <label>H <small>Y</small><input id="dimH" type="number" step="0.1" min="0" /></label>
              <label>D <small>Z</small><input id="dimD" type="number" step="0.1" min="0" /></label>
            </div>
            <h4>Position <small>(mm)</small></h4>
            <div className="xyz">
              <label>X<input id="posX" type="number" step="1" /></label>
              <label>Y<input id="posY" type="number" step="1" /></label>
              <label>Z<input id="posZ" type="number" step="1" /></label>
            </div>
            <h4>Rotation <small>(°)</small></h4>
            <div className="xyz">
              <label>X<input id="rotX" type="number" step="1" /></label>
              <label>Y<input id="rotY" type="number" step="1" /></label>
              <label>Z<input id="rotZ" type="number" step="1" /></label>
            </div>
            <div className="row">
              <button type="button" id="btnResetScale">Reset scale</button>
              <button type="button" id="btnGround">Place on ground</button>
            </div>
            <h4>Scene bounds</h4>
            <p className="readout" id="sceneBounds">—</p>
            <h4>Units &amp; grid</h4>
            <label>Import units
              <select id="importUnits">
                <option value="m">Metres (glTF default)</option>
                <option value="cm">Centimetres</option>
                <option value="mm">Millimetres</option>
                <option value="in">Inches</option>
              </select></label>
            <label>Splat up-axis (.ply / .splat)
              <select id="splatUp">
                <option value="ydown">Y-down (3DGS / COLMAP / SuperSplat)</option>
                <option value="yup">Y-up</option>
                <option value="zup">Z-up</option>
              </select></label>
            <label>Grid spacing
              <select id="gridSpacing">
                <option value="10">10 mm</option>
                <option value="100">100 mm</option>
                <option value="1000">1000 mm</option>
              </select></label>
            <label>Move snap
              <select id="moveSnap">
                <option value="0">Off</option>
                <option value="1">1 mm</option>
                <option value="10">10 mm</option>
                <option value="50">50 mm</option>
                <option value="100">100 mm</option>
                <option value="500">500 mm</option>
                <option value="1000">1000 mm</option>
              </select></label>
            <label>Rotate snap
              <select id="rotSnap">
                <option value="0">Off</option>
                <option value="5">5°</option>
                <option value="15">15°</option>
                <option value="45">45°</option>
                <option value="90">90°</option>
              </select></label>
            <h4>Overlay</h4>
            <label className="inline"><input id="showDims" type="checkbox" /> Show dimension lines in viewport</label>
            <label className="inline"><input id="dimsInShot" type="checkbox" /> Include dimension lines in screenshot</label>
            <p className="note">1 scene unit = 1 metre. Values show in mm; GLB export stays in metres, so it opens at the right size in Blender / Revit.</p>
          </div>

          {/* SCENE */}
          <div className="tabpanel" id="tab-scene" hidden>
            <label>Background <input id="bgColor" type="color" /></label>
            <label>Ambient light <input id="ambientInt" type="range" min="0" max="3" step="0.05" /></label>
            <label>Sun light <input id="sunInt" type="range" min="0" max="6" step="0.05" /></label>
            <label>Sun direction <input id="sunAz" type="range" min="0" max="360" step="1" /></label>
            <label className="inline"><input id="shadows" type="checkbox" /> Shadows</label>
            <label className="inline"><input id="showGrid" type="checkbox" /> Grid</label>

            <h4>Camera lens</h4>
            <label htmlFor="focalLength" title="35 mm full-frame equivalent — lower is wider, higher is tighter">Focal length <span className="val" id="focalVal">30 mm · 43.6°</span>
              <input id="focalLength" type="range" min="8" max="200" step="1" defaultValue="30" /></label>
            <p className="note">One lens for the viewport, screenshots and every scene. Persp / Front / Top / Right keep the current lens; a saved scene remembers the lens it was taken with.</p>

            <h4>Near clipping plane</h4>
            <label htmlFor="nearClip" title="Everything closer to the camera than this is cut away — meshes and gaussian splats alike">Near clip <span className="val" id="nearClipVal">10 mm</span></label>
            <div className="clip-row">
              <input id="nearClip" type="range" min="1" max="10000" step="1" defaultValue="10" aria-label="Near clipping plane slider (mm)" />
              <input id="nearClipNum" type="number" min="1" step="1" defaultValue="10" aria-label="Near clipping plane in millimetres" title="Type any distance in mm — no upper limit" />
            </div>
            <p className="note">Cuts away everything closer to the camera than this distance, so you can fly inside a room or a gaussian splat and look through the near wall. Drag the slider or type any exact mm value — there is no upper limit (the slider widens to fit what you type). Splats are cropped in the splat shader, meshes by the camera itself. Applies to the viewport, screenshots, Canny, Depth and Transfer to Weavy.</p>

            <h4>Performance</h4>
            <label className="inline"><input id="splatLod" type="checkbox" /> Fast Gaussian-splat preview while moving</label>
            <label>Detail when still
              <select id="splatStill">
                <option value="auto">Auto — as much as the GPU keeps up with</option>
                <option value="fast">Fast — about 600k splats</option>
                <option value="max">Maximum — up to 4M splats</option>
              </select></label>
            <p className="note">Moving the view draws a light point preview of the splats; about 0.15 s after you stop, full-quality gaussian splats are drawn instantly. Auto picks the largest still quality that keeps the viewport responsive, so a very large .ply no longer freezes the app. Screenshots, Canny and Transfer to Weavy always use the still quality.</p>

            <h4>Scenes (saved views)</h4>
            <p className="note">Like SketchUp: every scene tab above the viewport saves the view. A new or updated scene also remembers:</p>
            <label className="inline"><input id="sceneSaveVis" type="checkbox" /> Hidden / visible objects</label>
            <label className="inline"><input id="sceneSaveEnv" type="checkbox" /> Sun direction, light &amp; shadows</label>
            <label>Transition time (s) <input id="sceneTransition" type="number" min="0.2" max="10" step="0.1" /></label>
            <label>Pause between scenes when playing (s) <input id="scenePause" type="number" min="0" max="30" step="0.1" /></label>
            <p className="note">Click a tab to fly to it · double-click to rename · right-click to update, reorder or delete · PgUp / PgDn for previous / next.</p>
          </div>

          {/* EXPORT */}
          <div className="tabpanel" id="tab-export" hidden>
            <label>File name <input id="fileName" type="text" /></label>

            <h4>Screenshot</h4>
            <label>Aspect ratio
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
              </select></label>
            <div className="ratio-custom" id="ratioCustomRow" hidden>
              <label>W<input id="customW" type="number" min="0.01" step="0.01" /></label>
              <span className="ratio-colon">:</span>
              <label>H<input id="customH" type="number" min="0.01" step="0.01" /></label>
            </div>
            <label>Resolution (long edge)
              <select id="shotRes">
                <option value="viewport">Viewport</option>
                <option value="1024">1024 px</option>
                <option value="2048">2048 px</option>
                <option value="4096">4096 px</option>
              </select></label>
            <p className="readout" id="shotSize">—</p>
            <label className="inline"><input id="showFrame" type="checkbox" /> Show frame guide in viewport</label>
            <label className="inline"><input id="shotTransparent" type="checkbox" /> Transparent background</label>
            <label className="inline"><input id="shotGrid" type="checkbox" /> Include grid</label>

            <h4>Transfer to Weavy</h4>
            <label>Weavy project link
              <input id="weavyUrl" type="url" placeholder="https://app.weavy.ai/flow/…" spellCheck={false} /></label>
            <label className="inline"><input id="openWeavy" type="checkbox" /> Open this link after copying</label>
            <p className="note">Transfer copies a PNG of the <b>current display mode</b>. In <b>Canny</b> it sends the frozen OpenCV line-art. Click the canvas in Weavy and press <b>Ctrl+V</b>. If the clipboard is blocked, the PNG downloads instead.</p>

            <h4>Project file</h4>
            <p className="note"><b>Save Project</b> downloads ONE <b>.zip</b> containing <b>project.json</b> (scenes, settings, imported GLBs) and <b>scene.glb</b>. Open Project accepts the .zip directly (or an older .json).</p>
          </div>
        </aside>
      </main>

      <footer id="status">Click select · double-click drills into a group · Ctrl+click multi · W/E/R move·rotate·scale · Shift+rotate = 5° snap · F focus · H hide · L lock object · Ctrl+G group · Ctrl+Shift+G ungroup · Ctrl+Z/Y undo/redo · Ctrl+S save · Del delete · Esc deselect</footer>
      <div id="toast" role="status" aria-live="polite"></div>
      <input id="fileInput" type="file" accept=".glb,.gltf,.ply,.splat" multiple hidden />
      <input id="projectFileInput" type="file" accept=".zip,.json,application/zip,application/json" hidden />
    </div>
  );
}
