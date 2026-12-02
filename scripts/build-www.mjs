// Builds www/, the web assets bundled into the iOS app (Capacitor).
// - The app is Giggabike 2084 only: ride3d.html becomes www/index.html and the 2D game is left out.
// - three.js is copied in from node_modules, so the app works offline (no CDN).
import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = join(root, 'www');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const copy = (from, to = from) => cpSync(join(root, from), join(out, to), { recursive: true });
// only the modules the 3D game uses (the 2D game's main/render/font/neon files are left out)
for (const f of ['ride3d.js', 'race3d.js', 'course3d.js', 'bike.js', 'config.js', 'util.js', 'input.js', 'audio.js', 'music.js', 'sprites.js', 'gfx.js']) copy(`js/${f}`);
copy('js/net'); // multiplayer: link, party, lockstep
copy('style.css');
copy('ride3d.css');
copy('manifest.webmanifest');

const three = join(root, 'node_modules', 'three');
cpSync(join(three, 'build', 'three.module.js'), join(out, 'vendor/three/build/three.module.js'));
for (const dir of ['postprocessing', 'shaders']) {
  cpSync(join(three, 'examples', 'jsm', dir), join(out, 'vendor/three/examples/jsm', dir), { recursive: true });
}

const edit = (file, pairs) => {
  let s = readFileSync(join(out, file), 'utf8');
  for (const [a, b] of pairs) {
    if (!s.includes(a)) throw new Error(`build-www: "${a}" not found in ${file}`);
    s = s.split(a).join(b);
  }
  writeFileSync(join(out, file), s);
};

// 3D page becomes the app's start page, with three.js served locally
writeFileSync(join(out, 'index.html'), readFileSync(join(root, 'ride3d.html'), 'utf8'));
edit('index.html', [
  ['https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js', './vendor/three/build/three.module.js'],
  ['https://cdn.jsdelivr.net/npm/three@0.160.0/examples/jsm/', './vendor/three/examples/jsm/'],
]);

console.log('www/ built');
