// Acesso à API de cada cluster por um `kubectl proxy` em socket Unix.
// No Windows o Node não abre esse tipo de socket: lá é uma porta local que só responde a quem sabe um nome sorteado.
// O proxy cuida da autenticação e recusa qualquer método de escrita.
import http from 'node:http';
import { randomBytes } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse } from './json.mjs';
import { start } from './kubectl.mjs';
import { lane } from './lanes.mjs';

const DIR = mkdtempSync(join(tmpdir(), 'kp-'));
chmodSync(DIR, 0o700);
const TCP = process.platform === 'win32' || process.env.KUBEPAINEL_PROXY === 'tcp'; // a variável é só para testar o modo do Windows
const IDLE_MS = 10 * 60_000;
const TIMEOUT_MS = 20_000, MAX_ERROR = 64_000, MAX_BYTES = 256_000_000;
const proxies = new Map();
const running = new Set();
let seq = 0;

function startProxy(ctx) {
  const secret = randomBytes(24).toString('hex');
  const at = TCP ? { host: '127.0.0.1', port: 0 } : { socketPath: join(DIR, `${++seq}.sock`) };
  const child = start([
    'proxy', '--kubeconfig', ctx.file, '--context', ctx.name,
    ...(TCP ? ['--address=127.0.0.1', '--port=0', `--accept-hosts=^${secret}$`] : [`--unix-socket=${at.socketPath}`]),
    '--reject-methods=^(POST|PUT|PATCH|DELETE|OPTIONS|CONNECT|TRACE)$',
    // Estes caminhos abrem um canal com o pod mesmo por GET. O painel não os usa: port-forward é um kubectl à parte.
    '--reject-paths=^/api/.*/(pods|services|nodes)/[^/]+/(exec|attach|portforward|proxy)(/|$)',
  ]);
  const p = { child, at, host: TCP ? secret : 'localhost', active: 0, last: Date.now(), stderr: '', stamp: ctx.stamp, old: false };
  running.add(p);
  child.stderr.on('data', (d) => { p.stderr = (p.stderr + d).slice(-2000); });
  p.ready = new Promise((resolve, reject) => {
    const t = setTimeout(() => { child.kill(); reject(new Error('kubectl proxy não iniciou a tempo')); }, 10_000);
    child.stdout.on('data', (d) => {
      const m = /Starting to serve on (?:.*:(\d+))?/.exec(d);
      if (!m) return;
      if (TCP) at.port = Number(m[1]);
      clearTimeout(t); resolve();
    });
    child.on('error', (e) => { clearTimeout(t); reject(e); });
    child.on('exit', () => {
      clearTimeout(t);
      running.delete(p);
      if (proxies.get(ctx.id) === p) proxies.delete(ctx.id);
      reject(new Error(p.stderr.trim() || 'kubectl proxy encerrou'));
    });
  });
  p.ready.catch(() => {});
  return p;
}

async function getProxy(ctx) {
  let p = proxies.get(ctx.id);
  if (p && p.stamp !== ctx.stamp) { // o kubeconfig mudou: o proxy aberto ainda usa o cluster e a credencial antigos
    proxies.delete(ctx.id); p.old = true;
    if (!p.active) p.child.kill();
    p = undefined;
  }
  if (!p) proxies.set(ctx.id, (p = startProxy(ctx)));
  await p.ready;
  p.last = Date.now();
  return p;
}

setInterval(() => {
  for (const [id, p] of proxies) {
    if (!p.active && Date.now() - p.last > IDLE_MS) { proxies.delete(id); p.child.kill(); }
  }
}, 60_000).unref();

export function closeAll() {
  for (const p of running) p.child.kill();
  rmSync(DIR, { recursive: true, force: true });
}

const fail = (status, message) => Object.assign(new Error(message), { status });

/** Abre um GET e resolve com a resposta (stream) já com status 2xx. */
export async function open(ctx, path, { accept = 'application/json', signal, timeout = TIMEOUT_MS } = {}) {
  const p = await getProxy(ctx);
  p.active++;
  let released = false;
  const release = () => { if (!released) { released = true; p.active--; p.last = Date.now(); if (p.old && !p.active) p.child.kill(); } };
  return new Promise((resolve, reject) => {
    const req = http.get({ ...p.at, path, agent: false, signal, headers: { Host: p.host, Accept: accept } });
    const t = setTimeout(() => req.destroy(fail(504, `O cluster não respondeu em ${Math.round(timeout / 1000)} s. VPN ligada?`)), timeout);
    req.on('close', () => { clearTimeout(t); release(); });
    req.on('error', (e) => { clearTimeout(t); release(); reject(e); });
    req.on('response', (res) => {
      if (res.statusCode < 300) { clearTimeout(t); return resolve(res); }
      let body = '';
      res.on('error', () => {}).setEncoding('utf8').on('data', (d) => { if (body.length < MAX_ERROR) body += d; else res.destroy(); }).on('close', () => {
        let msg = body.trim();
        try { msg = JSON.parse(body).message || msg; } catch {}
        if (res.statusCode === 502 || !msg || /^error: /.test(msg)) {
          const why = p.stderr.trim().split('\n').pop()?.replace(/^.*?error: /i, '');
          msg = `Não consegui falar com o cluster. ${why || msg}`;
        }
        reject(fail(res.statusCode, msg.slice(0, 2000)));
      });
    });
  });
}

async function readJSON(ctx, path, opts) {
  const res = await open(ctx, path, opts);
  const timer = setTimeout(() => res.destroy(fail(504, 'A resposta do cluster demorou demais.')), 45_000);
  try {
    const chunks = [];
    let size = 0;
    for await (const c of res) {
      chunks.push(c); size += c.length;
      if (size > MAX_BYTES) throw fail(502, 'A resposta do cluster é grande demais. Escolha um namespace.');
    }
    return parse(Buffer.concat(chunks).toString('utf8'));
  } catch (e) {
    if (e.code !== 'ECONNRESET' || opts.signal?.aborted) throw e;
    throw Object.assign(fail(502, 'A conexão com o cluster caiu no meio da resposta.'), { cut: true });
  } finally { clearTimeout(timer); }
}
/** Se a conexão cair no meio, lê de novo uma vez. ctx.seen, um Map, guarda as leituras de uma mesma coleta: cada lista vem uma vez só, e quem recebe não a altera. */
export function getJSON(ctx, path, opts = {}) {
  const key = `${opts.accept ?? ''} ${path}`, read = () => lane(ctx.id, () => readJSON(ctx, path, opts));
  if (ctx.seen?.has(key)) return ctx.seen.get(key);
  const got = read().catch((e) => { if (!e.cut) throw e; return read(); });
  ctx.seen?.set(key, got);
  return got;
}

const enc = encodeURIComponent;

/** gv: "v1" ou "apps/v1". */
export function apiPath({ gv, resource, ns, name, sub }, query = {}) {
  const parts = [gv.includes('/') ? 'apis' : 'api', ...gv.split('/')];
  if (ns) parts.push('namespaces', ns);
  parts.push(resource);
  if (name) parts.push(name);
  if (sub) parts.push(sub);
  if (parts.some((x) => x === '..' || x === '.' || x === '')) throw fail(400, 'Caminho inválido');
  const q = new URLSearchParams(Object.entries(query).filter(([, v]) => v !== undefined && v !== '' && v !== false));
  return `/${parts.map(enc).join('/')}${q.size ? `?${q}` : ''}`;
}
