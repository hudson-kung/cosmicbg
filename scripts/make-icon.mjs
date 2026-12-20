// Renders logo.svg into build/icon.png and a multi-size build/icon.ico for Windows.
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { Resvg } from '@resvg/resvg-js';
import pngToIco from 'png-to-ico';

const svg = readFileSync(new URL('../logo.svg', import.meta.url));
mkdirSync(new URL('../build/', import.meta.url), { recursive: true });
const render = (size) => new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render().asPng();

writeFileSync(new URL('../build/icon.png', import.meta.url), render(512));
const ico = await pngToIco([16, 24, 32, 48, 64, 128, 256].map(render));
writeFileSync(new URL('../build/icon.ico', import.meta.url), ico);
console.log('icon written');
