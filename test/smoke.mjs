// Confere um app já gerado: node test/smoke.mjs <node embutido> <server.mjs embutido>
// Sobe o servidor contra uma API falsa, consulta pelo `kubectl proxy` e confirma que tudo encerra junto.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const [node, server] = process.argv.slice(2);
const dir = mkdtempSync(join(tmpdir(), 'kp-smoke-'));
const api = http.createServer((q, r) => {
  const body = { '/version': { major: '1' }, '/api/v1/namespaces': { kind: 'NamespaceList', items: [{ metadata: { name: 'loja' } }, { metadata: { name: 'default' } }] } }[q.url.split('?')[0]];
  r.writeHead(body ? 200 : 404, { 'content-type': 'application/json' }); r.end(JSON.stringify(body ?? { message: 'não encontrado' }));
});
await new Promise((ok) => api.listen(0, '127.0.0.1', ok));
const file = join(dir, 'teste-dev.yaml');
writeFileSync(file, `apiVersion: v1\nkind: Config\nclusters: [{name: c, cluster: {server: "http://127.0.0.1:${api.address().port}"}}]\nusers: [{name: u, user: {}}]\ncontexts: [{name: teste, context: {cluster: c, user: u}}]\ncurrent-context: teste\n`);

const child = spawn(node, [server], { env: { ...process.env, KUBEPAINEL_APP: '1', PORT: '47171', KUBEPAINEL_PATHS: file }, stdio: ['pipe', 'pipe', 'inherit'] });
const exited = new Promise((ok) => child.on('exit', ok));
const limit = setTimeout(() => { console.error('Demorou demais'); child.kill(); process.exit(1); }, 60_000);
try {
  const [base, key] = await new Promise((ok, no) => { child.stdout.on('data', (d) => { const m = /(http:\/\/127\.0\.0\.1:\d+)\/#key=(\w+)/.exec(d); if (m) ok(m.slice(1)); }); child.on('exit', () => no(new Error('o servidor não subiu'))); });
  const get = async (p) => { const r = await fetch(base + p, { headers: { 'X-Kubepainel': key } }); assert.equal(r.status, 200, `${p}: ${r.status} ${r.ok ? '' : await r.text()}`); return r; };
  assert.match(await (await get('/')).text(), /kubepainel/);
  const { contexts } = await (await get('/api/contexts')).json();
  assert.deepEqual(contexts.map((c) => [c.name, c.env]), [['teste', 'dev']]);
  assert.deepEqual(await (await get(`/api/namespaces?ctx=${encodeURIComponent(contexts[0].id)}`)).json(), ['default', 'loja']);
  assert.equal((await fetch(`${base}/api/contexts`)).status, 401, 'a API respondeu sem a chave');
  child.stdin.end(); // é assim que a janela encerra o servidor
  await exited;
  await assert.rejects(fetch(base));
  console.log('Servidor do app: ok');
} finally { clearTimeout(limit); child.kill(); api.close(); rmSync(dir, { recursive: true, force: true }); }
