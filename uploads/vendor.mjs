// Downloads the two runtime libraries into ./vendor so the game (and the desktop app) can run without a CDN.
// If a download fails the game simply falls back to the CDN copy.
import { mkdir, writeFile } from 'node:fs/promises';

const files = [
  ['https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js', 'vendor/three.module.js'],
  ['https://unpkg.com/peerjs@1.5.5/dist/peerjs.min.js', 'vendor/peerjs.min.js']
];

await mkdir('vendor', { recursive: true });
for (const [url, out] of files) {
  try {
    const response = await fetch(url);
    if (!response.ok) throw new Error('HTTP ' + response.status);
    await writeFile(out, Buffer.from(await response.arrayBuffer()));
    console.log('saved', out);
  } catch (error) {
    console.warn('Could not download', url, '-', error.message, '(the app will use the CDN instead)');
  }
}
