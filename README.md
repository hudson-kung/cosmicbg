<p align="center"><img src="build/icon.png" width="128" alt="CosmicBG logo"></p>

<h1 align="center">CosmicBG</h1>
<p align="center">Remove image backgrounds with AI, then touch them up with an erase / restore brush.<br>Everything runs locally — your images never leave your computer.</p>

## Features

- **Upload** by clicking, drag & drop, or pasting (<kbd>Ctrl</kbd>+<kbd>V</kbd>). Several images at once, processed in a queue.
- **AI background removal** in the browser via [`@imgly/background-removal`](https://github.com/imgly/background-removal-js) — Fast, Balanced or Best quality.
- **Brush editor**
  - **Erase** (<kbd>E</kbd>) and **Restore** (<kbd>R</kbd>) with adjustable size and hardness
  - Faint preview of removed areas while restoring
  - Undo / redo (<kbd>Ctrl</kbd>+<kbd>Z</kbd> / <kbd>Ctrl</kbd>+<kbd>Y</kbd>), Reset to AI, Restore all
  - Zoom with the mouse wheel, pan with <kbd>Space</kbd>+drag, middle mouse or the Pan tool (<kbd>H</kbd>)
  - Hold <kbd>C</kbd> to compare with the original
- **Remove by edge color** — an offline fallback for plain, solid backgrounds.
- **Export** PNG with a transparent, white, black or custom-color background, one at a time or all at once.

## Run in the browser

The page uses ES modules, so serve it rather than opening the file directly:

```powershell
python -m http.server 5317
```

Then open http://localhost:5317.

## Deploy to the web

`vercel.json` makes Vercel publish just the web app: no install, `node scripts/build-web.mjs` copies the page into `public/`, and that folder is served. Any static host works the same way: run `npm run build:web` and upload `public/`.

## Desktop app (Windows)

CosmicBG can also run as an Electron desktop app. Exports are saved straight to your Downloads folder.

```powershell
npm install
npm start          # run it in dev mode
npm run build      # package to dist\CosmicBG-win32-x64
powershell -NoProfile -ExecutionPolicy Bypass -File .\install.ps1   # install + Start Menu / Desktop shortcuts
```

`install.ps1` copies the app to `%LOCALAPPDATA%\Programs\CosmicBG`. To uninstall, delete that folder and the two `CosmicBG` shortcuts.

The first AI removal downloads the model (about 40 MB); it's cached after that.

## Project layout

| Path | What it is |
| --- | --- |
| `index.html`, `styles.css`, `app.js` | The app |
| `logo.svg` | Logo, also used as the favicon |
| `electron/` | Desktop wrapper (main process + preload) |
| `scripts/make-icon.mjs` | Renders `logo.svg` into `build/icon.png` and `build/icon.ico` |
| `install.ps1` | Installs the packaged desktop app for the current user |
