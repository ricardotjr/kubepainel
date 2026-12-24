import http from 'node:http';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { readdirSync, statSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { findContext, listContexts } from './lib/contexts.mjs';
import { apiPath, closeAll, getJSON } from './lib/cluster.mjs';
import { relatedPods, streamLogs } from './lib/logs.mjs';
import { byLast, eventView, relatedEvents } from './lib/events.mjs';
import { incidents } from './lib/incidents.mjs';
import { survey } from './lib/survey.mjs';
import { cluster, node, nodes, usage } from './lib/usage.mjs';
import { listForwards, startForward, stopAll, stopForward } from './lib/forwards.mjs';
import { kubectl, ready, retry, status } from './lib/kubectl.mjs';
import { stringify } from './lib/json.mjs';
import * as pending from './lib/pending.mjs';
import * as agents from './lib/agents.mjs';
import * as chats from './lib/chats.mjs';
import { PROVIDERS, complete, models } from './lib/ai.mjs';
import { FILE as VAULT, vault } from './lib/vault.mjs';
import { PROMPTS, instructions } from './lib/prompts.mjs';
import { decode, describeSecret, isSecret, mask } from './lib/write.mjs';
import { toYAML } from './public/yaml.js';

// Dentro do app do macOS: porta própria, com alternativas, e o servidor morre junto com a janela.
const IN_APP = process.env.KUBEPAINEL_APP === '1';
const FIRST_PORT = Number(process.env.PORT || (IN_APP ? 47070 : 7070));
let port = FIRST_PORT;
// Sempre 127.0.0.1, nunca "localhost": esse nome também vale para ::1, onde outro usuário poderia pôr uma página falsa.
const allowedHost = (h) => h === `127.0.0.1:${port}`;
// Outros usuários e programas desta máquina também alcançam o 127.0.0.1: a API só atende quem abriu o link com a chave.
// Não é cookie porque cookies de localhost vão para qualquer porta, inclusive a de um port-forward.
const KEY = /^\w{32,}$/.test(process.env.KUBEPAINEL_KEY ?? '') ? process.env.KUBEPAINEL_KEY : randomBytes(24).toString('hex');
delete process.env.KUBEPAINEL_KEY; // o kubectl e seus plugins não precisam dela
const DEV = process.env.KUBEPAINEL_DEV === '1' && !!process.send; // iniciado pelo dev.mjs
delete process.env.KUBEPAINEL_DEV;
const digest = (s) => createHash('sha256').update(String(s ?? '')).digest();
const knowsKey = (given) => timingSafeEqual(digest(given), digest(KEY));
const PUBLIC = join(import.meta.dirname, 'public');
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
const bad = (msg, status = 400) => Object.assign(new Error(msg), { status });

// O código em public/ vale ao recarregar a página; o do servidor, só ao reiniciar. A tela avisa quando os dois divergem.
const codeStamp = () => {
  const dir = import.meta.dirname;
  try {
    return ['server.mjs', 'public/yaml.js', 'public/usage.js', 'public/brief.js', 'public/talk.js', 'public/crew.js', 'public/topics.js', ...readdirSync(join(dir, 'lib')).map((f) => join('lib', f))].map((f) => `${f}:${statSync(join(dir, f)).mtimeMs}`).join();
  } catch { return ''; }
};
const startedWith = codeStamp();

const NAME = /^[a-z0-9]([a-z0-9.:_-]*[a-z0-9])?$/i;
const GV = /^([a-z0-9.-]+\/)?v[a-z0-9]+$/;
function refOf(q, needName = true) {
  const ref = { gv: q.gv, resource: q.resource, ns: q.ns || '', name: q.name || '' };
  if (!GV.test(ref.gv ?? '')) throw bad('apiVersion inválida');
  if (!/^[a-z][a-z0-9-]*$/.test(ref.resource ?? '')) throw bad('Recurso inválido');
  if (ref.ns && !NAME.test(ref.ns)) throw bad('Namespace inválido');
  if ((needName || ref.name) && !NAME.test(ref.name)) throw bad('Nome inválido');
  return ref;
}

const kindCache = new Map();
async function kinds(ctx, refresh) {
  const hit = kindCache.get(ctx.id);
  if (hit && !refresh && hit.server === ctx.server && Date.now() - hit.at < 10 * 60_000) return hit.list;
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
  kindCache.set(ctx.id, { server: ctx.server, at: Date.now(), list });
  return list;
}

const GET = {
  '/api/kubectl': () => status(),
  '/api/ai': async () => {
    await agents.settle().catch(() => {}); // sem permissão de gravar, a tela ainda abre
    return { providers: PROVIDERS, agents: agents.list(), standard: agents.standard(), crew: agents.crew(), file: agents.FILE, vault: { ...vault.status(), file: VAULT }, chats: chats.count() };
  },
  '/api/ai/chats': () => chats.list(),
  '/api/ai/chat': (q) => chats.read(q.id),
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
    let text;
    const type = group ? `${ref.resource}.${version}.${group}` : ref.resource;
    try {
      const { stdout } = await kubectl(['describe', '--kubeconfig', ctx.file, '--context', ctx.name,
        ...(ref.ns ? ['-n', ref.ns] : []), type, ref.name], { timeout: 40_000 });
      text = stdout;
    } catch (e) { throw bad((e.stderr || e.message).trim(), 502); }
    // O kubectl mostra aberto o token de uma ServiceAccount.
    return { text: isSecret(ref) ? describeSecret(text, await getJSON(ctx, apiPath(ref))) : text };
  },
  '/api/cluster': (q, ctx) => cluster(ctx),
  // Consumo dos pods (de um namespace, do cluster ou dos que estão por trás de um componente) ou dos nós.
  '/api/usage': (q, ctx) => {
    if (q.gv === 'v1' && q.resource === 'nodes') return q.name ? node(ctx, refOf(q).name) : nodes(ctx);
    if (q.name) return usage(ctx, refOf(q));
    if (q.ns && !NAME.test(q.ns)) throw bad('Namespace inválido');
    return usage(ctx, { ns: q.ns || '' });
  },
  '/api/incidents': (q, ctx) => {
    if (q.ns && !NAME.test(q.ns)) throw bad('Namespace inválido');
    return incidents(ctx, q.ns || '');
  },
  // Tudo o que uma análise pedida à IA pode levar. Só lê e devolve para a tela: o envio é outro pedido, depois que a pessoa confere.
  '/api/survey': (q, ctx) => {
    if (q.name) return survey(ctx, refOf(q));
    if (q.ns && !NAME.test(q.ns)) throw bad('Namespace inválido');
    return survey(ctx, { ns: q.ns || '' }, { logs: q.logs === '1' });
  },
  '/api/events': async (q, ctx) => {
    if (!q.name) {
      if (q.ns && !NAME.test(q.ns)) throw bad('Namespace inválido');
      const r = await getJSON(ctx, apiPath({ gv: 'v1', resource: 'events', ns: q.ns }, { limit: 3000 }));
      return (r.items ?? []).map(eventView).sort(byLast).slice(0, 1000);
    }
    const ref = refOf(q);
    return relatedEvents(ctx, ref, await relatedPods(ctx, ref));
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
  '/api/kubectl/install': () => retry(),
  // Agentes de IA. O navegador não fala com os provedores: o pedido sai daqui, e só quando a pessoa manda.
  '/api/ai/save': (b) => agents.save(b),
  '/api/ai/toggle': (b) => agents.toggle(b.id, b.on),
  '/api/ai/crew': (b) => agents.assemble(b),
  '/api/ai/member': (b) => agents.enlist(b.id, b.model, b.on),
  '/api/ai/default': (b) => agents.prefer(b.id, b.model),
  '/api/ai/remove': (b) => agents.remove(b.id),
  '/api/ai/vault': (b) => agents.safe(b),
  '/api/ai/chat/save': async (b) => chats.save(b.chat),
  '/api/ai/chat/remove': async (b) => (b.all === true ? chats.removeAll() : chats.remove(b.id)),
  '/api/ai/models': async (b, gone) => models(await agents.draft(b), gone),
  '/api/ai/test': async (b, gone) => complete(await agents.draft(b), { system: PROMPTS.testar, text: 'ok?' }, gone),
  '/api/ai/ask': async (b, gone) => {
    const system = instructions(b.mode, b.question, b.task, b.topic);
    if (typeof b.text !== 'string' || !b.text.trim()) throw bad('Não há nada para enviar');
    if (b.text.length > 200_000) throw bad('O texto é grande demais. Desmarque partes ou analise menos coisas por vez.', 413);
    return complete(await agents.use(b.id, b.model), { system, text: b.text }, gone);
  },
};

async function logs(req, res, q) {
  const ctx = await findContext(q.ctx);
  const ref = refOf(q);
  if (!ref.ns) throw bad('Falta o namespace');
  const ac = new AbortController();
  res.on('close', () => ac.abort());
  res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  let dropped = 0;
  const send = (ev, data) => {
    if (res.writableEnded || ac.signal.aborted) return;
    if (ev === 'lines' && res.writableLength > 32e6) { dropped += data.length; return; } // a tela não acompanha: não acumula sem fim
    res.write(`event: ${ev}\ndata: ${JSON.stringify(data)}\n\n`);
    if (dropped && ev === 'lines') { const n = dropped; dropped = 0; send('notice', `${n} linhas puladas: o log chega mais rápido do que a tela mostra.`); }
  };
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
  req.setEncoding('utf8'); // sem isto, um acento dividido entre dois pedaços se perde
  for await (const c of req) { s += c; if (s.length > 3_000_000) throw bad('Corpo grande demais', 413); }
  try { return JSON.parse(s); } catch { throw bad('JSON inválido'); }
}

const server = http.createServer(async (req, res) => {
  const json = (status, data) => {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
    res.end(stringify(data));
  };
  try {
    // Só o próprio app fala com a API: barra DNS rebinding e pedidos de outros sites.
    if (req.method === 'GET' && req.url === '/' && req.headers.host === `localhost:${port}`) {
      res.writeHead(302, { Location: `http://127.0.0.1:${port}/`, 'Cache-Control': 'no-store' });
      return res.end();
    }
    if (!allowedHost(req.headers.host)) throw bad('Host não permitido', 403);
    const url = new URL(req.url, `http://${req.headers.host}`);
    const q = Object.fromEntries(url.searchParams);
    if (url.pathname.startsWith('/api/')) {
      const site = req.headers['sec-fetch-site'];
      if (site && site !== 'same-origin' && site !== 'none') throw bad('Origem não permitida', 403);
      // O log usa EventSource, que não envia cabeçalhos.
      if (!knowsKey(req.headers['x-kubepainel'] ?? (url.pathname === '/api/logs' ? q.key : ''))) throw bad('Abra o kubepainel pelo link que aparece no terminal ao iniciar.', 401);
      if (req.method === 'POST') {
        if (req.headers.origin !== `http://${req.headers.host}` || !req.headers['content-type']?.startsWith('application/json')) throw bad('Origem não permitida', 403);
        const h = Object.hasOwn(POST, url.pathname) && POST[url.pathname];
        if (!h) throw bad('Rota não encontrada', 404);
        const gone = new AbortController();
        res.on('close', () => gone.abort()); // a pessoa cancelou ou fechou a aba
        return json(200, await h(await body(req), gone.signal));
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
      'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'", 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Opener-Policy': 'same-origin', 'X-Content-Type-Options': 'nosniff',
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
server.on('listening', () => {
  console.log(`kubepainel em http://127.0.0.1:${port}/#key=${KEY}`);
  ready().catch(() => {}); // já começa a instalar o kubectl se ele faltar; a tela mostra o andamento
});
if (DEV) await vault.resume(process); // antes de atender, para a tela não pedir a senha à toa
listen();

let closing = false;
const shutdown = () => { if (closing) return; closing = true; stopAll(); closeAll(); process.exit(0); };
process.on('exit', () => { stopAll(); closeAll(); }); // também quando um erro inesperado derruba o servidor
let warned = false;
process.on('SIGINT', () => { // Ctrl+C no terminal
  if (!pending.count() || warned) return shutdown();
  warned = true;
  console.log(`\nHá ${pending.count()} alteração(ões) em memória, ainda não aplicada(s). Ctrl+C de novo encerra e descarta.`);
});
for (const s of ['SIGTERM', 'SIGHUP']) process.on(s, shutdown);
if (DEV) process.on('disconnect', shutdown); // o dev.mjs caiu
if (IN_APP) process.stdin.on('end', shutdown).on('error', shutdown).resume(); // o app fechou ou caiu
