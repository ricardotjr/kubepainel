// Port-forwards mantidos pelo servidor; religam sozinhos quando o pod troca.
import { spawn } from 'node:child_process';
import { sameCluster } from './contexts.mjs';

const forwards = new Map();
let seq = 0;
const MAX_RETRIES = 10;
const view = ({ child, timer, stopped, retries, ...f }) => f;

export const listForwards = () => [...forwards.values()].map(view);

function launch(f, ctx, onFirst) {
  const child = spawn('kubectl', [
    'port-forward', '--kubeconfig', ctx.file, '--context', ctx.name, '-n', f.ns,
    '--address', '127.0.0.1', `${f.resource}/${f.name}`, `${f.localPort || ''}:${f.remotePort}`,
  ], { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  f.child = child;
  let err = '';
  child.stdout.on('data', (d) => {
    const m = /127\.0\.0\.1:(\d+) ->/.exec(d);
    if (!m) return;
    f.localPort = Number(m[1]);
    f.status = 'ativo'; f.error = ''; f.retries = 0;
    onFirst?.();
  });
  child.stderr.on('data', (d) => { err = (err + d).slice(-1000); f.error = err.trim().split('\n').pop(); });
  child.on('error', (e) => { err = e.message; });
  child.on('close', () => {
    if (f.stopped) return;
    f.error = err.trim().split('\n').pop() || 'conexão encerrada';
    if (onFirst && f.status === 'iniciando') return onFirst(new Error(f.error));
    if (++f.retries > MAX_RETRIES) { f.status = 'falhou'; return; }
    f.status = 'religando';
    f.timer = setTimeout(() => sameCluster(ctx).then((now) => { if (!f.stopped) launch(f, now); }, (e) => { f.status = 'falhou'; f.error = e.message; }), Math.min(1000 * 2 ** f.retries, 15000));
  });
}

export function startForward(ctx, { ns, resource, name, localPort, remotePort }) {
  const f = {
    id: String(++seq), ctx: ctx.id, ctxName: ctx.name, env: ctx.env, ns, resource, name,
    localPort: localPort || 0, remotePort, status: 'iniciando', error: '', retries: 0,
  };
  forwards.set(f.id, f);
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => done(new Error('O port-forward não abriu em 20 s.')), 20_000);
    let settled = false;
    const done = (e) => {
      if (settled) return;
      settled = true; clearTimeout(t);
      if (e) { stopForward(f.id); reject(Object.assign(e, { status: 502 })); } else resolve(view(f));
    };
    launch(f, ctx, done);
  });
}

export function stopForward(id) {
  const f = forwards.get(id);
  if (!f) return;
  f.stopped = true;
  clearTimeout(f.timer);
  f.child?.kill();
  forwards.delete(id);
}
export const stopAll = () => { for (const id of [...forwards.keys()]) stopForward(id); };
