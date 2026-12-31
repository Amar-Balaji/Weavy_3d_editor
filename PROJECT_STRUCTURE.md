# Weavy 3D Scene Composer — Project Structure

Next.js 14 (App Router) + Three.js editor for composing 3D scenes, exporting GLB/PNG, and saving/loading self-contained JSON projects.

```
scene-composer-nextjs/
├── app/
│   ├── layout.tsx                 # Root layout
│   └── composer/
│       └── page.tsx               # Route: /composer
├── components/
│   └── scene-composer/
│       ├── SceneComposer.tsx      # Client UI shell (outliner, panels, toolbars, splash)
│       ├── sceneEngine.ts         # Three.js engine (scene, cameras, undo, I/O)
│       ├── uiChrome.ts            # Menus, dialogs, readouts, splash driver, title bar
│       ├── scene-composer.css     # Dark theme styles
│       └── splash.css             # Startup splash (Figma "Scene Composer · Splash")
├── public/
│   └── splash/                    # Splash artwork (app mark, isometric viewport study)
├── package.json
├── tsconfig.json
├── next.config.js
├── next-env.d.ts
├── run.bat                        # Windows: start dev server + open browser
├── .gitignore
├── README.txt                     # Quick setup notes
└── PROJECT_STRUCTURE.md           # This file
```

## Routes

| URL           | Description              |
|---------------|--------------------------|
| `/composer`   | Full 3D scene editor UI  |

## Core modules

| File | Role |
|------|------|
| `SceneComposer.tsx` | React client component; mounts engine; HTML for outliner, dimensions, materials, camera props, scene settings, export/import, startup splash |
| `sceneEngine.ts` | Three.js scene, Orbit/Transform controls, primitives, multi-camera objects, undo/redo, tweens, GLB export, JSON project save/load |
| `uiChrome.ts` | Menus, dialogs, readouts, drawers, project title, close-tab guard, splash progress |
| `scene-composer.css` | Layout (toolbar / left / viewport / right) and dark UI tokens |
| `splash.css` | Startup splash window (960 × 488) and its progress bar |

## Features

- Primitives: box, sphere, cylinder, cone, plane
- Import GLB/GLTF; export GLB (metres) and PNG screenshots
- Multiple camera objects (FOV, near/far, position/rotation, preview through camera)
- Undo / Redo (button + Ctrl+Z / Ctrl+Y)
- Smooth eased transforms and camera fly-to
- Self-contained JSON project save/load (primitives + base64 GLB + cameras + settings)
- Title bar / browser tab show the open project's file name; unsaved changes add a `*` and ask before the tab closes
- Startup splash with boot progress, dismissed on the first rendered frame
- Dimensions in mm; Weavy-oriented PNG clipboard transfer

## Run locally

```bash
npm install
npm run dev
# open http://localhost:3000/composer
```

Windows shortcut: double-click `run.bat`.

## Stack

- Next.js 14 · React 18 · TypeScript · Three.js 0.167
