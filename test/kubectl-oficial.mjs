// Baixa o kubectl oficial deste sistema para uma pasta temporária e roda. Só no workflow da release: são cerca de 60 MB.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { RELEASE, install } from '../lib/kubectl.mjs';

const dir = mkdtempSync(join(tmpdir(), 'kp-oficial-'));
try {
  const { clientVersion } = JSON.parse(execFileSync(await install({ dir }), ['version', '--client', '-o', 'json'], { encoding: 'utf8' }));
  assert.equal(clientVersion.gitVersion, RELEASE.version);
  console.log(`kubectl ${RELEASE.version} para ${clientVersion.platform}: ok`);
} finally { rmSync(dir, { recursive: true, force: true }); }
