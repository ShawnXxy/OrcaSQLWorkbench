import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

export function syntheticBinding(scenarioId = 'logging-pii-audit') {
  const binding = {
    campaignId: 'synthetic-campaign', runId: 'synthetic-run', scenarioId,
    deviceFixture: 'synthetic-tablet', sourceCommit: '1'.repeat(40),
    sourceFingerprint: '2'.repeat(64), productionHapSha256: '3'.repeat(64),
    testHapSha256: null, attemptId: 'synthetic-attempt-0001', repetition: 1,
    procedureId: 'synthetic-capture', procedurePurpose: 'capture-logs',
    startedAtUtc: '2026-09-20T00:00:00.000Z', finishedAtUtc: '2026-09-20T00:01:00.000Z'
  };
  if (scenarioId === 'backup-restore-migration') {
    binding.procedureId = 'synthetic-restore';
    binding.procedurePurpose = 'restore-backup';
    binding.destinationDeviceFixture = 'synthetic-2in1';
    binding.backupProcedureId = 'synthetic-backup';
  }
  return binding;
}

export function syntheticEvidenceRoot(t) {
  const root = mkdtempSync(join(tmpdir(), 'orcasql-offline-evidence-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  return root;
}

export function writeSyntheticEvidence(root, path, content) {
  const bytes = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8');
  const target = join(root, ...path.split(/[\\/]/));
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, bytes);
  return { path, sha256: createHash('sha256').update(bytes).digest('hex'), byteLength: bytes.length };
}

export function writeSyntheticJson(root, path, value) {
  return writeSyntheticEvidence(root, path, `${JSON.stringify(value, null, 2)}\n`);
}
