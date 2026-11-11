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
│       ├── SceneComposer.tsx      # Client UI shell (outliner, panels, toolbars)
│       ├── sceneEngine.ts         # Three.js engine (scene, cameras, undo, I/O)
│       └── scene-composer.css     # Dark theme styles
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
| `SceneComposer.tsx` | React client component; mounts engine; HTML for outliner, dimensions, materials, camera props, scene settings, export/import |
| `sceneEngine.ts` | Three.js scene, Orbit/Transform controls, primitives, multi-camera objects, undo/redo, tweens, GLB export, JSON project save/load |
| `scene-composer.css` | Layout (toolbar / left / viewport / right) and dark UI tokens |

## Features

- Primitives: box, sphere, cylinder, cone, plane
- Import GLB/GLTF; export GLB (metres) and PNG screenshots
- Multiple camera objects (FOV, near/far, position/rotation, preview through camera)
- Undo / Redo (button + Ctrl+Z / Ctrl+Y)
- Smooth eased transforms and camera fly-to
- Self-contained JSON project save/load (primitives + base64 GLB + cameras + settings)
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
