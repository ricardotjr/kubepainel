import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { X509Certificate, createHash } from 'node:crypto';
import http from 'node:http';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import tls from 'node:tls';
import { RELEASE, install } from '../lib/kubectl.mjs';

const root = mkdtempSync(join(tmpdir(), 'kp-kubectl-')), WIN = process.platform === 'win32', NAME = WIN ? 'kubectl.exe' : 'kubectl';
const FAKE = Buffer.from('#!/bin/sh\necho "$0 $*"\n'), sum = (b) => createHash('sha256').update(b).digest('hex');
let reply, base, seen = [];
const srv = http.createServer((q, r) => { seen.push(q.url); reply(r, q); });
before(async () => { await new Promise((ok) => srv.listen(0, '127.0.0.1', ok)); base = `http://127.0.0.1:${srv.address().port}`; });
after(() => { srv.closeAllConnections(); srv.close(); rmSync(root, { recursive: true, force: true }); });
const release = (sha = sum(FAKE)) => ({ base, version: 'v0', files: { [`${process.platform}-${process.arch}`]: ['so/cpu/kubectl', sha] } });
let n = 0;
const fresh = () => join(root, String(++n), 'nova', 'bin');
const whole = (r) => { r.writeHead(200, { 'content-length': FAKE.length }); r.end(FAKE); };
const files = (dir) => (existsSync(dir) ? readdirSync(dir) : []);

test('instala na pasta indicada, pronto para executar', async () => {
  reply = whole; const dir = fresh(), steps = [];
  assert.equal(await install({ release: release(), dir, progress: (...a) => steps.push(a) }), join(dir, NAME));
  assert.deepEqual(readFileSync(join(dir, NAME)), FAKE); assert.deepEqual(files(dir), [NAME]);
  assert.equal(seen.at(-1), '/v0/bin/so/cpu/kubectl'); assert.deepEqual(steps.at(-1), [FAKE.length, FAKE.length]);
  if (!WIN) assert.equal(statSync(join(dir, NAME)).mode & 0o777, 0o755);
});
test('segue o redirecionamento da fonte oficial', async () => {
  reply = (r, q) => (q.url === '/cdn' ? whole(r) : (r.writeHead(302, { location: '/cdn' }), r.end()));
  const dir = fresh(); await install({ release: release(), dir }); assert.deepEqual(files(dir), [NAME]);
});
test('arquivo diferente do oficial é descartado', async () => {
  reply = whole; const dir = fresh();
  await assert.rejects(install({ release: release(sum('outro')), dir }), /checksum diferente/); assert.deepEqual(files(dir), []);
});
test('falhas dizem o motivo e não deixam sobra', async () => {
  const dir = fresh();
  reply = (r) => { r.writeHead(403); r.end(); }; await assert.rejects(install({ release: release(), dir }), /erro 403/);
  reply = (r) => { r.writeHead(200, { 'content-length': FAKE.length }); r.write(FAKE.subarray(0, 5)); setTimeout(() => r.destroy(), 20); };
  await assert.rejects(install({ release: release(), dir }), /Não consegui instalar o kubectl: a conexão caiu/);
  reply = (r) => { r.writeHead(200, { 'content-length': FAKE.length }); r.write(FAKE.subarray(0, 5)); };
  await assert.rejects(install({ release: release(), dir, stall: 60 }), /parou no meio/);
  await assert.rejects(install({ release: { ...release(), base: 'http://nao-existe.invalid' }, dir }), /não achei o endereço/);
  await assert.rejects(install({ release: { ...release(), files: {} }, dir }), /Não há kubectl oficial/);
  assert.deepEqual(files(dir), []);
});
test('certificado: aceita os do sistema além dos embutidos, e explica quando não reconhece', async (t) => {
  if (tls.setDefaultCACertificates) {
    const ids = (from) => tls.getCACertificates(from).map((c) => new X509Certificate(c).fingerprint256), now = new Set(ids('default'));
    for (const from of ['bundled', 'system']) assert.deepEqual(ids(from).filter((id) => !now.has(id)), [], from);
  }
  t.mock.method(globalThis, 'fetch', async () => { throw Object.assign(new TypeError('fetch failed'), { cause: { code: 'SELF_SIGNED_CERT_IN_CHAIN' } }); });
  await assert.rejects(install({ release: release(), dir: fresh() }), /não reconhece o certificado/);
});
test('não troca um arquivo que já está lá', async () => {
  reply = whole; const dir = fresh(); mkdirSync(dir, { recursive: true }); writeFileSync(join(dir, NAME), 'meu');
  await assert.rejects(install({ release: release(), dir }), /já existe um arquivo/); assert.equal(readFileSync(join(dir, NAME), 'utf8'), 'meu');
});
test('versão e checksums cobrem os sistemas dos apps', () => {
  assert.match(RELEASE.version, /^v\d+\.\d+\.\d+$/); assert.match(RELEASE.base, /^https:/);
  assert.deepEqual(Object.keys(RELEASE.files).sort(), ['darwin-arm64', 'darwin-x64', 'linux-arm64', 'linux-x64', 'win32-arm64', 'win32-x64']);
  for (const [k, [path, sha]] of Object.entries(RELEASE.files)) { assert.match(sha, /^[0-9a-f]{64}$/); assert.equal(path.endsWith('.exe'), k.startsWith('win32')); }
  assert.equal(new Set(Object.values(RELEASE.files).map(([, s]) => s)).size, 6);
});
test('usa o kubectl do PATH antes do instalado e só instala se não houver nenhum', { skip: WIN }, () => {
  const home = join(root, 'casa'), own = join(home, '.local', 'bin'), other = join(root, 'outro');
  for (const d of [own, other]) { mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'kubectl'), FAKE); chmodSync(join(d, 'kubectl'), 0o755); }
  const run = (path, code) => {
    const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import * as k from ${JSON.stringify(join(import.meta.dirname, '../lib/kubectl.mjs'))}; k.RELEASE.base = 'http://127.0.0.1:1'; ${code}`], { env: { HOME: home, PATH: path }, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr); return r.stdout.trim();
  };
  assert.equal(run(`.:${other}`, 'console.log((await k.kubectl(["x"])).stdout)'), `${join(other, 'kubectl')} x`);
  assert.equal(run('/nada', 'console.log((await k.kubectl(["y"])).stdout)'), `${join(own, 'kubectl')} y`);
  rmSync(own, { recursive: true });
  const out = run('/nada', 'await k.kubectl(["z"]).catch((e) => console.log(e.status)); const s = k.status(); console.log(s.ready, s.to, !!s.error)');
  assert.match(out, /503\nfalse ~\/\.local\/bin\/kubectl true$/);
});
