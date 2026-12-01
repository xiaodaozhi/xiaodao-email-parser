import { build } from 'esbuild';
import { copyFile, readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

// postal-mime 4.2.0 keeps part headers through collection but omits
// Content-Location from its output. Add the field at collection time, including
// inside forwarded messages, without reparsing MIME or patching a shared module.
const require = createRequire(import.meta.url);
const manifest = require.resolve('postal-mime/package.json');
const sourcePath = path.resolve(path.dirname(manifest), require(manifest).module);
const source = await readFile(sourcePath, 'utf8');
const field = 'disposition: node.contentDisposition.parsed.value || null';
if (source.split(field).length !== 2) throw new Error('Review the postal-mime attachment mapping before building.');
const location = "contentLocation: node.headers.find(header => header.key === 'content-location')?.value ?? null";
const contents = source.replace(field, `${field},\n            ${location}`);

await build({
  stdin: { contents, resolveDir: path.dirname(sourcePath), sourcefile: 'postal-mime.js' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: 'dist/vendor/postal-mime.js',
});
await copyFile(path.join(path.dirname(manifest), 'LICENSE.txt'), 'dist/vendor/postal-mime.LICENSE.txt');
