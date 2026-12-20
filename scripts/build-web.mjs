// Copies the static web app into public/ for hosting (Vercel, Netlify, GitHub Pages...).
// Uses only Node built-ins, so no npm install is needed.
import { cpSync, mkdirSync, rmSync } from 'node:fs';

const out = new URL('../public/', import.meta.url);
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });
for (const file of ['index.html', 'styles.css', 'app.js', 'logo.svg']) {
  cpSync(new URL(`../${file}`, import.meta.url), new URL(file, out));
}
console.log('Web app written to public/');
