import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

test('contexto que passou a apontar para outro cluster é recusado', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'kp-test-')), file = join(dir, 'a.yaml');
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  process.env.KUBEPAINEL_PATHS = file;
  const { listContexts, sameCluster } = await import('../lib/contexts.mjs');
  let at = 1000;
  const write = (server, token) => {
    writeFileSync(file, `apiVersion: v1\nkind: Config\nclusters: [{name: c, cluster: {server: "${server}"}}]\nusers: [{name: u, user: {token: ${token}}}]\ncontexts: [{name: x, context: {cluster: c, user: u}}]\n`);
    utimesSync(file, ++at, at);
  };
  write('https://a.test', 't1');
  const [ctx] = (await listContexts()).contexts;
  write('https://a.test', 't2'); // credencial renovada: é o mesmo cluster
  assert.notEqual((await sameCluster(ctx)).stamp, ctx.stamp);
  write('https://b.test', 't2');
  await assert.rejects(sameCluster(ctx), /agora aponta para https:\/\/b\.test/);
});

test('na dúvida, a etiqueta é a que pede mais cuidado', async () => {
  const { envOf } = await import('../lib/contexts.mjs');
  const want = {
    prod: ['postgres-prod', 'cluster-producao', 'eks-produção-br', 'aksprod', 'prod01', 'a-prd-b', 'stg-e-prod', 'production'],
    pre: ['pre-prod', 'preprod', 'aks-stg', 'homolog', 'loja-hml', 'staging-1'],
    dev: ['aks-dev', 'teste', 'nonprod', 'nao-prod', 'sandbox'],
    '': ['products', 'produto-api', 'postgres', 'cluster-1', 'devolucao'],
  };
  for (const [env, names] of Object.entries(want)) for (const n of names) assert.equal(envOf(n), env, n);
  assert.equal(envOf('aks-prod', 'stg-e-dev.yaml'), 'prod');
  assert.equal(envOf('cluster', 'aks-prod.yaml'), 'prod');
});
