// Log ao vivo de um pod ou de todos os pods de um workload.
import { StringDecoder } from 'node:string_decoder';
import { apiPath, getJSON, open } from './cluster.mjs';

const MAX_STREAMS = 60;
const MAX_LINE = 65536;

export function selectorOf(obj) {
  const s = obj.spec?.selector;
  if (!s) return '';
  const labels = s.matchLabels ?? (s.matchExpressions ? {} : s);
  const parts = Object.entries(labels).map(([k, v]) => `${k}=${v}`);
  for (const e of s.matchExpressions ?? []) {
    if (e.operator === 'In') parts.push(`${e.key} in (${e.values.join(',')})`);
    else if (e.operator === 'NotIn') parts.push(`${e.key} notin (${e.values.join(',')})`);
    else if (e.operator === 'Exists') parts.push(e.key);
    else if (e.operator === 'DoesNotExist') parts.push(`!${e.key}`);
  }
  return parts.join(',');
}

/** Pods (e donos intermediários) por trás de um objeto. */
export async function relatedPods(ctx, ref) {
  const { ns } = ref;
  const obj = await getJSON(ctx, apiPath(ref));
  if (ref.resource === 'pods') return { obj, pods: [obj], owners: [] };
  const pods = async (labelSelector) =>
    (await getJSON(ctx, apiPath({ gv: 'v1', resource: 'pods', ns }, { labelSelector }))).items ?? [];
  if (ref.resource === 'cronjobs') {
    const jobs = ((await getJSON(ctx, apiPath({ gv: 'batch/v1', resource: 'jobs', ns }))).items ?? [])
      .filter((j) => j.metadata.ownerReferences?.some((o) => o.uid === obj.metadata.uid));
    const names = jobs.map((j) => j.metadata.name);
    return { obj, owners: names.map((n) => `Job/${n}`), pods: names.length ? await pods(`job-name in (${names.join(',')})`) : [] };
  }
  const sel = ns ? selectorOf(obj) : '';
  if (!sel) return { obj, pods: [], owners: [] };
  const found = await pods(sel);
  const owners = [...new Set(found.flatMap((p) => (p.metadata.ownerReferences ?? []).map((o) => `${o.kind}/${o.name}`)))];
  return { obj, pods: found, owners };
}

// Frações de segundo podem ter tamanhos diferentes; iguala antes de comparar.
const normTs = (t) => { const [a, f = ''] = t.replace('Z', '').split('.'); return `${a}.${f.padEnd(9, '0')}`; };

export async function streamLogs(ctx, ref, opts, send, signal) {
  const active = new Map();
  const finished = new Set();
  const lastTs = new Map();
  let batch = [];
  let warned = false;
  let known = '';

  const flush = () => { if (batch.length) { send('lines', batch); batch = []; } };
  const flusher = setInterval(flush, 120);

  const follow = async (pod, container, key, run) => {
    const id = `${pod}/${container}`;
    const since = lastTs.get(id);
    const query = { container, timestamps: true };
    if (opts.previous) Object.assign(query, { previous: true, tailLines: opts.tail });
    else {
      query.follow = true;
      if (since) query.sinceTime = `${since.slice(0, 19)}Z`;
      else { query.tailLines = opts.tail; query.sinceSeconds = opts.since || undefined; }
    }
    try {
      const res = await open(ctx, apiPath({ gv: 'v1', resource: 'pods', ns: ref.ns, name: pod, sub: 'log' }, query), { accept: '*/*', signal: run.signal });
      const dec = new StringDecoder('utf8');
      let rest = '';
      const push = (line) => {
        const m = /^(\d{4}-\d\d-\d\dT[\d:.]+Z) ?/.exec(line);
        const ts = m?.[1] ?? '';
        if (ts) {
          const n = normTs(ts);
          if (since && n <= since) return;
          lastTs.set(id, n);
        }
        batch.push([ts, pod, container, (m ? line.slice(m[0].length) : line).slice(0, MAX_LINE)]);
      };
      for await (const chunk of res) {
        const parts = (rest + dec.write(chunk)).split('\n');
        rest = parts.pop();
        for (const l of parts) push(l);
        if (rest.length > 2 * MAX_LINE) rest = rest.slice(0, 2 * MAX_LINE); // linha sem fim: o resto seria cortado de qualquer jeito
        if (batch.length > 2000) flush();
      }
      if (rest) push(rest);
      finished.add(key);
    } catch (e) {
      if (!signal.aborted) { finished.add(key); send('notice', `${id}: ${e.message}`); }
    } finally { active.delete(id); }
  };

  const scan = async () => {
    const { pods } = await relatedPods(ctx, ref);
    const names = new Set();
    for (const pod of pods) {
      const st = [...(pod.status?.containerStatuses ?? []), ...(pod.status?.initContainerStatuses ?? [])];
      for (const c of [...(pod.spec.initContainers ?? []), ...pod.spec.containers]) {
        names.add(c.name);
        if (opts.container && c.name !== opts.container) continue;
        const s = st.find((x) => x.name === c.name);
        const id = `${pod.metadata.name}/${c.name}`;
        const key = `${id}#${s?.restartCount ?? 0}`;
        const hasLog = opts.previous ? s?.lastState?.terminated : s?.state?.running || s?.state?.terminated || s?.lastState?.terminated;
        if (!hasLog || active.has(id)) continue;
        // Reabre um stream que caiu só se o container ainda estiver rodando.
        if (finished.has(key) && (opts.previous || !s.state?.running)) continue;
        if (active.size >= MAX_STREAMS) {
          if (!warned) send('notice', `Mostrando só os primeiros ${MAX_STREAMS} containers. Escolha um container para reduzir.`);
          warned = true;
          continue;
        }
        const run = { signal };
        active.set(id, run);
        follow(pod.metadata.name, c.name, key, run);
      }
    }
    const info = { pods: pods.map((p) => p.metadata.name).sort(), containers: [...names], streams: active.size };
    const s = JSON.stringify(info);
    if (s !== known) { known = s; send('info', info); }
  };

  try {
    await scan(); // erro na primeira busca sobe para quem chamou
    while (!signal.aborted) {
      await new Promise((r) => {
        const done = () => { clearTimeout(t); signal.removeEventListener('abort', done); r(); };
        const t = setTimeout(done, 5000);
        signal.addEventListener('abort', done);
      });
      if (!signal.aborted) await scan().catch((e) => { if (!signal.aborted) send('notice', e.message); });
    }
  } finally { clearInterval(flusher); }
}

const TAIL_MS = 8000, TAIL_BYTES = 512_000;
/** Fim do log de um container, lido de uma vez. Se for grande demais, fica com a parte mais recente. */
export async function tailLog(ctx, { ns, pod, container, previous, lines }) {
  const res = await open(ctx, apiPath({ gv: 'v1', resource: 'pods', ns, name: pod, sub: 'log' }, { container, previous, tailLines: lines, limitBytes: 16 * TAIL_BYTES }), { accept: '*/*', timeout: TAIL_MS });
  const timer = setTimeout(() => res.destroy(new Error('demorou demais')), TAIL_MS), chunks = [];
  let size = 0;
  try { for await (const c of res) { chunks.push(c); size += c.length; while (size - chunks[0].length > TAIL_BYTES) size -= chunks.shift().length; } } finally { clearTimeout(timer); }
  return Buffer.concat(chunks).toString('utf8');
}
