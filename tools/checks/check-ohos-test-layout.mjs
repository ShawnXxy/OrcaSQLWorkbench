#!/usr/bin/env node
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, posix, relative, resolve, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');

export const TEST_LAYOUT_CONFIGURATIONS = [
  {
    label: 'entry/src/test',
    root: resolve(REPO_ROOT, 'entry', 'src', 'test'),
    allowedAreas: new Set([
      'app',
      'connections',
      'infrastructure',
      'object-browser',
      'server-metrics',
      'sql-editor',
      'workers'
    ])
  },
  {
    label: 'orcasql_core/src/test',
    root: resolve(REPO_ROOT, 'orcasql_core', 'src', 'test'),
    allowedAreas: new Set(['core', 'mysql'])
  },
  {
    label: 'entry/src/ohosTest/ets/test',
    root: resolve(REPO_ROOT, 'entry', 'src', 'ohosTest', 'ets', 'test'),
    allowedAreas: new Set(['sql-editor'])
  }
];

export function testLayoutViolations(files, allowedAreas) {
  const violations = [];
  for (const path of files.keys()) {
    if (!path.endsWith('.test.ets') || path === 'List.test.ets') continue;
    const segments = path.split('/');
    if (segments.length === 1) {
      violations.push(path + ': test suites must live under their owning area');
      continue;
    }
    if (!allowedAreas.has(segments[0])) {
      violations.push(path + ': unknown test area ' + segments[0]);
    }
  }

  if (!files.has('List.test.ets')) {
    violations.push('List.test.ets: root suite registry is missing');
    return violations.sort();
  }

  const reachable = new Set();
  function visit(path) {
    if (reachable.has(path)) return;
    const source = files.get(path);
    if (source === undefined) return;
    reachable.add(path);
    const imports = source.matchAll(/\bfrom\s+['"](\.[^'"]+)['"]/g);
    for (const match of imports) {
      const suffix = match[1].endsWith('.ets') ? '' : '.ets';
      const target = posix.normalize(posix.join(posix.dirname(path), match[1] + suffix));
      if (files.has(target)) visit(target);
    }
  }
  visit('List.test.ets');

  for (const path of files.keys()) {
    if (path.endsWith('.test.ets') && !reachable.has(path)) {
      violations.push(path + ': suite is not registered from the root List.test.ets');
    }
  }
  return violations.sort();
}

async function loadSources(root) {
  const files = new Map();
  async function walk(directory) {
    const entries = await readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const absolute = join(directory, entry.name);
      if (entry.isDirectory()) {
        await walk(absolute);
      } else if (entry.name.endsWith('.ets')) {
        const path = relative(root, absolute).split(sep).join('/');
        files.set(path, await readFile(absolute, 'utf8'));
      }
    }
  }
  await walk(root);
  return files;
}

async function main() {
  const violations = [];
  for (const configuration of TEST_LAYOUT_CONFIGURATIONS) {
    const files = await loadSources(configuration.root);
    for (const violation of testLayoutViolations(files, configuration.allowedAreas)) {
      violations.push(configuration.label + '/' + violation);
    }
  }
  if (violations.length > 0) {
    for (const violation of violations) console.error(violation);
    process.exitCode = 1;
    return;
  }
  console.log('ArkTS test layout and registration checks passed.');
}

const isMain = process.argv[1] !== undefined &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href;
if (isMain) await main();
