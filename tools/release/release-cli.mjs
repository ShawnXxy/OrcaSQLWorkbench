import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = fileURLToPath(new URL('../..', import.meta.url));
const OPERATIONS = new Map([
  ['setup-harmonyos', { capability: 'hostedCiReady',
    providers: ['local-approved-archive-v1', 'approved-public-https-archive-v1'] }],
  ['build-unsigned', { capability: 'hostedCiReady', providers: ['guarded-windows-unsigned-v1'] }],
  ['build-app', { capability: 'appBuildReady', providers: ['installed-deveco-app-v1'] }],
  ['set-app-version', { capability: 'tagVersionReady', providers: ['approved-explicit-version-mapping-v1'] }],
  ['materialize-signing', { capability: 'signingReady' }],
  ['run-fallback-signing', { capability: 'fallbackReady' }],
  ['agc-publish', { capability: 'appGalleryReady' }]
]);

export async function runReleaseCli({ root = ROOT, environment = {}, argv = [] } = {}, adapterFactory) {
  if (!Array.isArray(argv) || argv.some((value) => typeof value !== 'string')) {
    throw new Error('release CLI arguments must be strings');
  }
  if (argv.length === 1 && argv[0] === '--inspect-code') return inspectReleaseImplementation();
  const [operation, ...args] = argv;
  if (operation === 'release-har') {
    throw new Error('HAR builds and publication belong to OrcaSQL-Workbench/ArkDB. Workbench consumes a pinned HAR.');
  }
  if (!OPERATIONS.has(operation)) throw new Error('unknown release operation');
  const parsed = parseArguments(args, root, operation);
  const module = await import(`./${operation}.mjs`);
  // The operation, not the CLI, decides when its factory may be evaluated.
  return module.run({ root: parsed.root, environment }, () => adapterFactory
    ? adapterFactory(operation, { root: parsed.root, environment, argv: args })
    : defaultAdapter(parsed, environment));
}

export async function inspectReleaseImplementation() {
  let external;
  let bindingError;
  try {
    const module = await import('./release-credentials.mjs');
    external = await module.inspectReleaseBindings();
    if (external?.schemaVersion !== 1 || !Array.isArray(external.operations)) {
      throw new Error('provider binding inspection returned an invalid shape');
    }
  } catch {
    bindingError = 'default signing/publication provider inspection is unavailable';
  }
  const operations = [];
  for (const [operation, descriptor] of OPERATIONS) {
    const implementationBlockers = [];
    try {
      const module = await import(`./${operation}.mjs`);
      if (typeof module.run !== 'function') throw new Error('missing run export');
    } catch {
      implementationBlockers.push('operation source is missing or cannot be imported');
    }
    let providerIds = [];
    if (descriptor.providers) {
      providerIds = [...descriptor.providers];
    } else {
      const binding = external?.operations.find((value) => value.operation === operation);
      if (binding && Array.isArray(binding.providerIds) &&
        binding.providerIds.every((value) => typeof value === 'string' && value.length > 0) &&
        Array.isArray(binding.implementationBlockers) &&
        binding.implementationBlockers.every((value) => typeof value === 'string' && value.length > 0)) {
        providerIds = binding.providerIds;
        implementationBlockers.push(...binding.implementationBlockers);
      } else {
        implementationBlockers.push(bindingError ?? 'default operation provider binding is not described');
      }
      if (providerIds.length === 0) implementationBlockers.push('no concrete default provider binding');
    }
    operations.push({ operation, module: `tools/release/${operation}.mjs`,
      capability: descriptor.capability, providerIds, implementationBlockers });
  }
  return { schemaVersion: 1, operations };
}

function parseArguments(args, root, operation) {
  let inputPath;
  let hvigorArgs;
  const seen = new Set();
  for (let index = 0; index < args.length; index += 1) {
    const flag = args[index];
    if (flag === '--') {
      if (operation !== 'setup-harmonyos' || index + 1 === args.length) {
        throw new Error('only setup-harmonyos accepts nonempty Hvigor arguments after --');
      }
      hvigorArgs = args.slice(index + 1);
      break;
    }
    if (!['--root', '--input'].includes(flag) || seen.has(flag) ||
      index + 1 >= args.length || args[index + 1].startsWith('--')) {
      throw new Error('usage: OPERATION [--root PATH] [--input RELATIVE_JSON] [-- HVIGOR_ARGS]');
    }
    seen.add(flag);
    const value = args[++index];
    if (flag === '--root') root = value;
    else inputPath = value;
  }
  if (typeof root !== 'string' || root.length === 0) throw new Error('release root is required');
  return { root: resolve(root), inputPath, hvigorArgs };
}

async function defaultAdapter(parsed, environment) {
  const { readJsonWithin, object } = await import('../shared/release-io.mjs');
  const input = parsed.inputPath === undefined
    ? { schemaVersion: 1 } : object(await readJsonWithin(parsed.root, parsed.inputPath), 'CLI input');
  if (parsed.hvigorArgs !== undefined) {
    if (input.hvigorArgs !== undefined) throw new Error('Hvigor arguments cannot be supplied twice');
    input.hvigorArgs = parsed.hvigorArgs;
  }
  return { root: parsed.root, environment, input };
}

export async function main(argv, environment, output = process.stdout, errors = process.stderr) {
  try {
    const result = await runReleaseCli({ argv, environment });
    output.write(`${JSON.stringify(result)}\n`);
    return 0;
  } catch (error) {
    errors.write(formatReleaseFailure(error));
    return 1;
  }
}

export function formatReleaseFailure(error) {
  const pending = [error];
  const seen = new Set();
  let cleanupRequired = false;
  let profilePermissionMissing = false;
  let message = 'release operation failed';
  try {
    if (error instanceof Error) message = error.message;
    while (pending.length && seen.size < 64) {
      const current = pending.pop();
      if (current === null || typeof current !== 'object' || seen.has(current)) continue;
      seen.add(current);
      const code = Object.getOwnPropertyDescriptor(current, 'code')?.value;
      if (code === 'RELEASE_CLEANUP_FAILED') cleanupRequired = true;
      if (code === 'RELEASE_PROFILE_PERMISSION_MISSING') profilePermissionMissing = true;
      const nested = Object.getOwnPropertyDescriptor(current, 'errors')?.value;
      if (current instanceof AggregateError && Array.isArray(nested)) {
        for (let index = 0; index < Math.min(nested.length, 32); index++) {
          pending.push(Object.getOwnPropertyDescriptor(nested, String(index))?.value);
        }
      }
      pending.push(Object.getOwnPropertyDescriptor(current, 'cause')?.value);
    }
  } catch {
    cleanupRequired = true;
    message = 'release failure metadata is unreadable; inspect local cleanup state';
  }
  return `${cleanupRequired ? 'ORCASQL_RELEASE_CLEANUP_REQUIRED\n' : ''}` +
    `${profilePermissionMissing ? 'ORCASQL_RELEASE_PROFILE_PERMISSION_MISSING\n' : ''}${message}\n`;
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = await main(process.argv.slice(2), process.env);
}
