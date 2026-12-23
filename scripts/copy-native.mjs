// Puts node-pty, which has native code and cannot be bundled, next to the built server.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const from = path.join(root, 'node_modules', 'node-pty');
const to = path.join(root, 'dist-server', 'node_modules', 'node-pty');

fs.rmSync(to, { recursive: true, force: true });
fs.mkdirSync(to, { recursive: true });
for (const file of ['package.json', 'LICENSE']) fs.copyFileSync(path.join(from, file), path.join(to, file));
fs.cpSync(path.join(from, 'lib'), path.join(to, 'lib'), { recursive: true, filter: f => !/\.test\.js$|\.map$/.test(f) });

// Prebuilt for this system, both architectures: one macOS machine builds the app for both.
const wanted = [
  ...fs.readdirSync(path.join(from, 'prebuilds')).filter(d => d.startsWith(`${process.platform}-`)).map(d => path.join('prebuilds', d)),
  // Compiled on installation where there is no prebuilt binary (Linux).
  path.join('build', 'Release')
];
for (const dir of wanted) {
  const source = path.join(from, dir);
  if (!fs.existsSync(source)) continue;
  for (const file of fs.readdirSync(source, { recursive: true, withFileTypes: true })) {
    if (!file.isFile() || !(/\.(node|dll|exe)$/.test(file.name) || file.name === 'spawn-helper')) continue;
    const full = path.join(file.parentPath, file.name);
    if (full.includes('obj.target')) continue;
    const target = path.join(to, path.relative(from, full));
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(full, target);
    fs.chmodSync(target, 0o755);
  }
}
