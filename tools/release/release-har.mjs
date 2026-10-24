import { defineReleaseOperation } from './release-policy.mjs';

export const run = defineReleaseOperation('harReleaseReady', async (adapter) => {
  throw new Error('HAR builds and publication belong to OrcaSQL-Workbench/ArkDB. Workbench consumes a pinned HAR.');
});
