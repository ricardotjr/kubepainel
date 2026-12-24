import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'kp-cofre-')); process.env.KUBEPAINEL_CONFIG = dir;
const { vault } = await import('../lib/vault.mjs');
after(() => rmSync(dir, { recursive: true, force: true }));

/** Faz o papel do dev.mjs: guarda o último estado do cofre e o devolve a quem pede. */
const keeper = (kept = null) => Object.assign(new EventEmitter(), { connected: true, kept, send(m) { if (m.cofre === 'pedir') setImmediate(() => this.emit('message', { cofre: this.kept })); else this.kept = m.cofre; } });
const PASS = 'senha descartável 1';

test('npm run dev: o cofre aberto continua aberto depois de um reinício, e só depois dele', async () => {
  const dev = keeper();
  await vault.resume(dev); assert.deepEqual([vault.status(), dev.kept], [{ exists: false, open: false }, null]);
  await vault.create(PASS); const ref = vault.seal('https://ia.exemplo', 'chave-de-teste'), kept = dev.kept;
  assert.deepEqual(Object.keys(kept).sort(), ['chave', 'id']); assert.ok(!JSON.stringify(kept).includes('senha'), 'a senha nunca passa');
  vault.lock(); assert.equal(dev.kept, null, 'trancar apaga a cópia'); assert.throws(() => vault.reveal(ref, 'https://ia.exemplo'), { status: 423 });
  await vault.resume(keeper(kept)); assert.equal(vault.status().open, true); assert.equal(vault.reveal(ref, 'https://ia.exemplo'), 'chave-de-teste');
  vault.lock(); await vault.resume(keeper()); assert.equal(vault.status().open, false, 'dev.mjs novo não tem a chave');
});
test('a cópia de outro cofre, quebrada ou que não chega deixa o cofre trancado', async () => {
  for (const kept of [{ id: 'outro', chave: Buffer.alloc(32).toString('base64') }, { id: 'x', chave: 'curta' }, { id: 'x' }, 5]) { vault.lock(); await vault.resume(keeper(kept)); assert.equal(vault.status().open, false); }
  await vault.resume(Object.assign(new EventEmitter(), { connected: true, send() {} }), 20); assert.equal(vault.status().open, false);
  await vault.resume(Object.assign(new EventEmitter(), { connected: false, send() { throw new Error('canal fechado'); } }), 20); await vault.unlock(PASS); assert.equal(vault.status().open, true);
});
