import { build } from 'esbuild';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const workspaceRoot = path.resolve(packageRoot, '..', '..');
export const outputRoot = path.join(workspaceRoot, 'entry', 'src', 'main', 'resources', 'rawfile', 'editor');

export async function generateAssets() {
  const result = await build({
    entryPoints: [path.join(packageRoot, 'src', 'main.ts')],
    bundle: true,
    write: false,
    format: 'iife',
    platform: 'browser',
    target: ['es2020'],
    legalComments: 'none',
    charset: 'utf8',
    sourcemap: false,
    minify: false,
    metafile: false,
    treeShaking: true,
    outfile: 'editor.js'
  });
  const js = result.outputFiles.find(file => file.path.endsWith('editor.js'));
  if (js === undefined) throw new Error('esbuild did not produce editor.js');
  return new Map([
    ['editor.js', normalize(js.text)],
    ['editor.css', normalize(await readFile(path.join(packageRoot, 'src', 'styles.css'), 'utf8'))],
    ['index.html', normalize(await readFile(path.join(packageRoot, 'src', 'index.html'), 'utf8'))],
    ['THIRD_PARTY_NOTICES.txt', normalize(await readFile(path.join(packageRoot, 'THIRD_PARTY_NOTICES.txt'), 'utf8'))]
  ]);
}

function normalize(text) { return text.replace(/\r\n/g, '\n').trimEnd() + '\n'; }