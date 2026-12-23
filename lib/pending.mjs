// Alterações guardadas em memória: validadas pelo cluster, mas gravadas só quando a pessoa manda aplicar.
import { randomUUID } from 'node:crypto';
import { apiPath, getJSON } from './cluster.mjs';
import { sameCluster } from './contexts.mjs';
import { create, isSecret, maskPair, replace, toObject } from './write.mjs';
import { toYAML } from '../public/yaml.js';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
let items = []; // na ordem em que foram guardadas, que é a de aplicar

const view = ({ id, op, ctx, ref, kind, at, busy, error, unchecked }) => ({ id, op, ctx: { id: ctx.id, name: ctx.name, env: ctx.env }, ...ref, kind, at, busy, error, unchecked });
const find = (id) => items.find((i) => i.id === id) ?? (() => { throw fail('Esta alteração não está mais em memória.', 404); })();
const free = (it) => { if (it.busy) throw fail('Esta alteração está sendo aplicada agora.', 409); return it; };
const same = (a, b) => a.ctx.id === b.ctx.id && a.kind === b.kind && a.ref.gv === b.ref.gv && a.ref.ns === b.ref.ns && a.ref.name === b.ref.name;

/** Mesma ordem de campos nos dois lados, para a comparação mostrar só o que mudou. */
const FIRST = ['apiVersion', 'kind', 'metadata'];
const sorted = (v, top) => (Array.isArray(v) ? v.map((x) => sorted(x)) : v && typeof v === 'object'
  ? Object.fromEntries(Object.keys(v).sort((a, b) => (top && (FIRST.includes(b) - FIRST.includes(a) || FIRST.indexOf(a) - FIRST.indexOf(b))) || (a < b ? -1 : 1)).map((k) => [k, sorted(v[k])])) : v);
const text = (obj) => (obj ? toYAML(sorted(obj, true)) : '');

const run = (it, dryRun) => (it.op === 'create'
  ? create(it.ctx, { yaml: it.yaml, gv: it.ref.gv, kind: it.kind, ns: it.ref.ns, dryRun })
  : replace(it.ctx, it.ref, { yaml: it.yaml, kind: it.kind, dryRun }));

/** Identidade do cluster. Vazia se não der para ler; aí vale só a conferência do endereço. */
const identity = (ctx) => getJSON(ctx, apiPath({ gv: 'v1', resource: 'namespaces', name: 'kube-system' })).then((o) => o.metadata?.uid ?? '', () => '');

export const list = () => items.map(view);
export const count = () => items.length;
export const source = (id) => ({ yaml: find(id).yaml });
export const detail = (id) => { const { before, after } = find(id); return { before, after }; };

/** Confere com o cluster e guarda. `replaces` é a alteração em memória que está sendo refeita. */
export async function add(ctx, { op, ref, kind, yaml, replaces, validate }) {
  const obj = await toObject(yaml), cluster = identity(ctx);
  const it = { id: randomUUID(), op, ctx, kind, yaml, at: Date.now(), ref: { ...ref, name: ref.name || obj.metadata?.name || '' } };
  if (op === 'create') {
    if (!it.ref.name) throw fail('Falta metadata.name.');
    if (ref.ns) obj.metadata.namespace ??= ref.ns; // se o YAML disser outro, o kubectl recusa
  }
  const twin = () => items.find((x) => x.id !== replaces && same(x, it));
  const clash = () => { if (twin()) throw fail('Este componente já tem uma alteração em memória. Abra os Detalhes para aplicar, editar ou reverter.', 409); };
  clash();
  let before = null;
  if (op === 'replace') { before = await getJSON(ctx, apiPath(ref)); delete before.metadata.managedFields; }
  try { await run(it, true); } catch (e) {
    // O namespace também está em memória: só dá para conferir depois que ele existir.
    const waiting = op === 'create' && ref.ns && e.message.includes(`namespaces "${ref.ns}" not found`)
      && items.some((x) => x.ctx.id === ctx.id && x.op === 'create' && x.kind === 'Namespace' && x.ref.name === ref.ns);
    if (!waiting) throw e;
    it.unchecked = true;
  }
  if (isSecret(ref)) maskPair(before, obj);
  it.before = text(before); it.after = text(obj);
  if (it.before === it.after) throw fail('Nada mudou em relação ao que está no cluster.');
  if (validate) return { unchecked: it.unchecked };
  it.cluster = await cluster;
  clash(); // outra aba pode ter guardado enquanto o cluster respondia
  const at = items.findIndex((x) => x.id === replaces);
  if (at >= 0) { free(items[at]); items[at] = it; } else items.push(it);
  return view(it);
}

export async function apply(id) {
  const it = free(find(id));
  it.busy = true; it.error = undefined;
  try {
    it.ctx = await sameCluster(it.ctx);
    // Túneis e clusters locais dividem o mesmo endereço, como https://127.0.0.1:6443.
    const now = it.cluster && await identity(it.ctx);
    if (now && now !== it.cluster) throw fail(`O endereço de "${it.ctx.name}" agora é atendido por outro cluster. Nada foi gravado.`, 409);
    const r = await run(it, false);
    items = items.filter((x) => x !== it);
    return r;
  } catch (e) { it.error = e.message; throw e; } finally { it.busy = false; }
}
export function discard(id) {
  const it = free(find(id));
  items = items.filter((x) => x !== it);
  return { ok: true };
}
