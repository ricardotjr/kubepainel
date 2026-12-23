import http from 'node:http';
import { readdirSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { findContext, listContexts } from './lib/contexts.mjs';
import { apiPath, closeAll, getJSON } from './lib/cluster.mjs';
import { relatedPods, streamLogs } from './lib/logs.mjs';
import { listForwards, startForward, stopAll, stopForward } from './lib/forwards.mjs';
import { kubectl } from './lib/kubectl.mjs';
import * as pending from './lib/pending.mjs';
import { decode, isSecret, mask } from './lib/write.mjs';
import { toYAML } from './public/yaml.js';

// Dentro do app do macOS: porta própria, com alternativas, e o servidor morre junto com a janela.
const IN_APP = process.env.KUBEPAINEL_APP === '1';
const FIRST_PORT = Number(process.env.PORT || (IN_APP ? 47070 : 7070));
let port = FIRST_PORT;
const allowedHost = (h) => h === `localhost:${port}` || h === `127.0.0.1:${port}`;
const PUBLIC = join(import.meta.dirname, 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

// O código em public/ vale ao recarregar a página; o do servidor, só ao reiniciar. A tela avisa quando os dois divergem.
const codeStamp = () => {
  const dir = import.meta.dirname;
  try {
    return ['server.mjs', 'public/yaml.js', ...readdirSync(join(dir, 'lib')).map((f) => join('lib', f))].map((f) => `${f}:${statSync(join(dir, f)).mtimeMs}`).join();
  } catch { return ''; }
};
const startedWith = codeStamp();

const NAME = /^[a-z0-9]([a-z0-9.:_-]*[a-z0-9])?$/i;
const GV = /^([a-z0-9.-]+\/)?v[a-z0-9]+$/;
function refOf(q, needName = true) {
  const ref = { gv: q.gv, resource: q.resource, ns: q.ns || '', name: q.name || '' };
  if (!GV.test(ref.gv ?? '')) throw bad('apiVersion inválida');
  if (!/^[a-z0-9-]+$/.test(ref.resource ?? '')) throw bad('Recurso inválido');
  if (ref.ns && !NAME.test(ref.ns)) throw bad('Namespace inválido');
  if ((needName || ref.name) && !NAME.test(ref.name)) throw bad('Nome inválido');
  return ref;
}

const kindCache = new Map();
async function kinds(ctx, refresh) {
  const hit = kindCache.get(ctx.id);
  if (hit && !refresh && Date.now() - hit.at < 10 * 60_000) return hit.list;
  const target = ['--kubeconfig', ctx.file, '--context', ctx.name];
  const query = kubectl(['api-resources', ...target, '--verbs=list', '--no-headers', '-o', 'wide', '--request-timeout=15s'], { timeout: 40_000 })
    .then((r) => r.stdout, (e) => e.stdout || ''); // uma API quebrada não esconde as demais
  // Em paralelo, um pedido leve descobre logo se o cluster está inacessível e por quê.
  const probe = kubectl(['get', '--raw', '/version', ...target, '--request-timeout=10s'], { timeout: 12_000 }).then(() => query, (e) => {
    const why = (e.stderr || 'sem resposta').trim().split('\n').pop().replace(/^.*error: EOF$/, 'O kubeconfig parece estar sem credencial.');
    throw bad(`Não consegui falar com o cluster. VPN ligada? ${why}`, 502);
  });
  const stdout = await probe;
  const list = stdout.split('\n').flatMap((line) => {
    const t = line.trim().split(/\s+/);
    const i = t.findIndex((x, n) => n >= 2 && (x === 'true' || x === 'false'));
    if (i < 0) return [];
    return [{ resource: t[0], short: i === 3 ? t[1] : '', gv: t[i - 1], namespaced: t[i] === 'true', kind: t[i + 1], create: /\bcreate\b/.test(t[i + 2] ?? ''), update: /\bupdate\b/.test(t[i + 2] ?? '') }];
  });
  if (!list.length) throw bad('O cluster não informou nenhum tipo de recurso. Seu usuário tem permissão de leitura?', 502);
  kindCache.set(ctx.id, { at: Date.now(), list });
  return list;
}

const eventView = (e) => ({
  type: e.type, reason: e.reason, message: e.message ?? e.note ?? '', count: e.series?.count ?? e.count ?? 1,
  last: e.series?.lastObservedTime ?? e.lastTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp,
  first: e.firstTimestamp ?? e.eventTime ?? e.metadata.creationTimestamp,
  kind: e.involvedObject?.kind, gv: e.involvedObject?.apiVersion || undefined, name: e.involvedObject?.name, ns: e.involvedObject?.namespace ?? '',
  source: e.source?.component || e.reportingComponent || '',
});
const byLast = (a, b) => String(b.last).localeCompare(String(a.last));

const GET = {
  '/api/contexts': async () => ({ ...await listContexts(), stale: codeStamp() !== startedWith }),
  '/api/forwards': () => listForwards(),
  '/api/pending': () => pending.list(),
  '/api/pending/detail': (q) => pending.detail(q.id),
  '/api/pending/source': (q) => pending.source(q.id),
  '/api/namespaces': async (q, ctx) =>
    (await getJSON(ctx, '/api/v1/namespaces')).items.map((n) => n.metadata.name).sort(),
  '/api/kinds': (q, ctx) => kinds(ctx, q.refresh),
  // Campos de um tipo, para montar o formulário de criação.
  '/api/schema': async (q, ctx) => {
    if (!GV.test(q.gv ?? '')) throw bad('apiVersion inválida');
    const [group, version] = q.gv.includes('/') ? q.gv.split('/') : ['', q.gv];
    const defs = (await getJSON(ctx, `/openapi/v3/${group ? 'apis' : 'api'}/${q.gv}`)).components?.schemas ?? {};
    const root = Object.keys(defs).find((n) => defs[n]['x-kubernetes-group-version-kind']?.some((g) => g.kind === q.kind && g.group === group && g.version === version));
    if (!root) throw bad('O cluster não descreve os campos deste tipo.', 404);
    return { root, defs };
  },
  '/api/list': async (q, ctx) => {
    const t = await getJSON(ctx, apiPath(refOf(q, false), { limit: 1000 }), {
      accept: 'application/json;as=Table;v=v1;g=meta.k8s.io,application/json',
    });
    if (t.kind !== 'Table') { // API agregada que não fala Table
      return { columns: [{ name: 'Name' }, { name: 'Criado em' }], more: !!t.metadata?.continue,
        rows: (t.items ?? []).map((o) => ({ name: o.metadata.name, ns: o.metadata.namespace ?? '', cells: [o.metadata.name, o.metadata.creationTimestamp] })) };
    }
    return {
      columns: t.columnDefinitions.map((c) => ({ name: c.name, wide: c.priority > 0 })),
      more: !!t.metadata?.continue,
      rows: (t.rows ?? []).map((r) => ({ name: r.object?.metadata?.name, ns: r.object?.metadata?.namespace ?? '', cells: r.cells })),
    };
  },
  '/api/manifest': async (q, ctx) => {
    const ref = refOf(q);
    const obj = await getJSON(ctx, apiPath(ref));
    delete obj.metadata.managedFields;
    const secretKeys = isSecret(ref) ? mask(obj) : undefined;
    const { apiVersion, kind, metadata, ...rest } = obj;
    const s = obj.spec ?? {};
    const containers = ref.resource === 'pods' ? s.containers : s.template?.spec?.containers;
    const ports = ref.gv === 'v1' && ref.resource === 'services'
      ? (s.ports ?? []).map((p) => ({ port: p.port, label: p.name || '', proto: p.protocol }))
      : (containers ?? []).flatMap((c) => (c.ports ?? []).map((p) => ({ port: p.containerPort, label: p.name || c.name, proto: p.protocol })));
    return { yaml: toYAML({ apiVersion, kind, metadata, ...rest }), secretKeys, ports: ports.filter((p) => (p.proto ?? 'TCP') === 'TCP') };
  },
  '/api/secret': async (q, ctx) => {
    const ref = refOf(q);
    if (!isSecret(ref)) throw bad('Só para Secrets');
    const { data = {} } = await getJSON(ctx, apiPath(ref));
    if (!Object.hasOwn(data, q.key ?? '')) throw bad('Esta chave não existe mais. Atualize a tela.', 404);
    return decode(data[q.key]);
  },
  '/api/describe': async (q, ctx) => {
    const ref = refOf(q);
    const [group, version] = ref.gv.includes('/') ? ref.gv.split('/') : ['', ref.gv];
    const type = group ? `${ref.resource}.${version}.${group}` : ref.resource;
    try {
      const { stdout } = await kubectl(['describe', '--kubeconfig', ctx.file, '--context', ctx.name,
        ...(ref.ns ? ['-n', ref.ns] : []), type, ref.name], { timeout: 40_000 });
      return { text: stdout };
    } catch (e) { throw bad((e.stderr || e.message).trim(), 502); }
  },
  '/api/events': async (q, ctx) => {
    if (!q.name) {
      if (q.ns && !NAME.test(q.ns)) throw bad('Namespace inválido');
      const r = await getJSON(ctx, apiPath({ gv: 'v1', resource: 'events', ns: q.ns }, { limit: 3000 }));
      return (r.items ?? []).map(eventView).sort(byLast).slice(0, 1000);
    }
    const ref = refOf(q);
    const get = (query) => getJSON(ctx, apiPath({ gv: 'v1', resource: 'events', ns: ref.ns }, query));
    const { obj, pods, owners } = await relatedPods(ctx, ref);
    const wanted = new Set([`${obj.kind}/${ref.name}`, ...owners, ...pods.map((p) => `Pod/${p.metadata.name}`)]);
    const r = await get(wanted.size === 1 ? { fieldSelector: `involvedObject.name=${ref.name}` } : { limit: 5000 });
    return (r.items ?? []).map(eventView).filter((e) => wanted.has(`${e.kind}/${e.name}`)).sort(byLast);
  },
};

const POST = {
  '/api/forwards': async (b) => {
    const ctx = await findContext(b.ctx);
    const port = (v) => Number.isInteger(v) && v > 0 && v < 65536;
    if (!['pods', 'services', 'deployments', 'statefulsets', 'replicasets', 'daemonsets'].includes(b.resource)) throw bad('Este tipo não aceita port-forward');
    if (!NAME.test(b.name ?? '') || !NAME.test(b.ns ?? '')) throw bad('Nome inválido');
    if (!port(b.remotePort)) throw bad('Informe a porta de destino');
    if (b.localPort && !port(b.localPort)) throw bad('Porta local inválida');
    let { resource, name } = b;
    if (resource === 'daemonsets') { // kubectl não resolve daemonset: usa um pod dele
      const { pods } = await relatedPods(ctx, { gv: 'apps/v1', resource, ns: b.ns, name });
      const pod = pods.find((p) => p.status?.phase === 'Running');
      if (!pod) throw bad('Nenhum pod rodando neste DaemonSet');
      resource = 'pods'; name = pod.metadata.name;
    }
    return startForward(ctx, { ...b, resource, name });
  },
  // Não existe rota que grave direto: toda alteração passa pela memória e precisa ser aplicada.
  '/api/pending/add': async (b) => {
    const ctx = await findContext(b.ctx);
    if (!['create', 'replace'].includes(b.op)) throw bad('Operação inválida');
    if (typeof b.yaml !== 'string' || !b.yaml.trim()) throw bad('O YAML está vazio');
    if (!/^\w+$/.test(b.kind ?? '')) throw bad('Tipo inválido');
    const ref = refOf({ ...b, name: b.op === 'create' ? '' : b.name }, b.op === 'replace');
    return pending.add(ctx, { op: b.op, ref, kind: b.kind, yaml: b.yaml, replaces: b.replaces, validate: b.validate !== false });
  },
  '/api/pending/apply': (b) => pending.apply(b.id),
  '/api/pending/discard': async (b) => pending.discard(b.id),
  '/api/forwards/stop': async (b) => { stopForward(String(b.id)); return { ok: true }; },
};

async function logs(req, res, q) {
  const ctx = await findContext(q.ctx);
  const ref = refOf(q);
  if (!ref.ns) throw bad('Falta o namespace');
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store' });
  const send = (ev, data) => { if (!res.writableEnded && !ac.signal.aborted) res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`); };
  const beat = setInterval(() => res.write(': ok\n\n'), 20_000);
  try {
    await streamLogs(ctx, ref, {
      container: q.container || '', previous: q.previous === '1',
      tail: Math.min(Math.max(Number(q.tail) || 200, 1), 10_000), since: Math.max(Number(q.since) || 0, 0),
    }, send, ac.signal);
  } catch (e) { send('fatal', e.message); } finally { clearInterval(beat); res.end(); }
}

async function body(req) {
  let s = '';
  for await (const c of req) { s += c; if (s.length > 3_000_000) throw bad('Corpo grande demais', 413); }
  try { return JSON.parse(s); } catch { throw bad('JSON inválido'); }
}

const server = http.createServer(async (req, res) => {
  const json = (status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify(data));
  };
  try {
    // Só o próprio app fala com a API: barra DNS rebinding e pedidos de outros sites.
    if (!allowedHost(req.headers.host)) throw bad('Host não permitido', 403);
    const url = new URL(req.url, `http://${req.headers.host}`);
    const q = Object.fromEntries(url.searchParams);
    if (url.pathname.startsWith('/api/')) {
      const site = req.headers['sec-fetch-site'];
      if (site && site !== 'same-origin' && site !== 'none') throw bad('Origem não permitida', 403);
      if (req.method === 'POST') {
        if (req.headers.origin !== `http://${req.headers.host}` || !req.headers['content-type']?.startsWith('application/json')) throw bad('Origem não permitida', 403);
        const h = Object.hasOwn(POST, url.pathname) && POST[url.pathname];
        if (!h) throw bad('Rota não encontrada', 404);
        return json(200, await h(await body(req)));
      }
      if (req.method !== 'GET') throw bad('Método não permitido', 405);
      if (url.pathname === '/api/logs') return await logs(req, res, q);
      const h = Object.hasOwn(GET, url.pathname) && GET[url.pathname];
      if (!h) throw bad('Rota não encontrada', 404);
      return json(200, await h(q, h.length > 1 ? await findContext(q.ctx) : null));
    }
    const file = url.pathname === '/' ? 'index.html' : url.pathname.slice(1);
    if (!/^[\w-]+\.\w+$/.test(file)) throw bad('Não encontrado', 404);
    const data = await readFile(join(PUBLIC, file)).catch(() => { throw bad('Não encontrado', 404); });
    res.writeHead(200, {
      'Content-Type': `${TYPES[extname(file)] ?? 'application/octet-stream'}; charset=utf-8`, 'Cache-Control': 'no-cache',
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'", 'X-Content-Type-Options': 'nosniff',
    });
    res.end(data);
  } catch (e) {
    if (res.headersSent) return res.end();
    json(e.status >= 400 && e.status < 600 ? e.status : 500, { error: e.message });
  }
});

const listen = () => server.listen(port, '127.0.0.1');
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE' && IN_APP && port < FIRST_PORT + 9) { port++; listen(); return; }
  console.error(e.code === 'EADDRINUSE' ? `A porta ${port} já está em uso. Tente: PORT=${port + 1} npm start` : e.message);
  closeAll(); process.exit(1);
});
server.on('listening', () => console.log(`kubepainel em http://localhost:${port}`));
listen();

let closing = false;
const shutdown = () => { if (closing) return; closing = true; stopAll(); closeAll(); process.exit(0); };
let warned = false;
process.on('SIGINT', () => { // Ctrl+C no terminal
  if (!pending.count() || warned) return shutdown();
  warned = true;
  console.log(`\nHá ${pending.count()} alteração(ões) em memória, ainda não aplicada(s). Ctrl+C de novo encerra e descarta.`);
});
for (const s of ['SIGTERM', 'SIGHUP']) process.on(s, shutdown);
if (IN_APP) process.stdin.on('end', shutdown).on('error', shutdown).resume(); // o app fechou ou caiu
