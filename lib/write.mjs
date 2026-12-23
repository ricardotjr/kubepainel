// Únicas escritas no cluster, sempre a pedido: criar o que não existe e trocar um objeto inteiro.
import { apiPath, getJSON } from './cluster.mjs';
import { parse as parseJSON, stringify } from './json.mjs';
import { kubectl } from './kubectl.mjs';
import { devNull } from 'node:os';

const fail = (message, status = 400) => Object.assign(new Error(message), { status });
const OUT = 'jsonpath={.apiVersion}{"\\t"}{.kind}{"\\t"}{.metadata.namespace}{"\\t"}{.metadata.name}{"\\n"}';
const parse = (stdout) => (stdout ?? '').split('\n').filter(Boolean).map((l) => {
  const [gv, kind, ns, name] = l.split('\t');
  return { gv, kind, ns, name };
});

// ---------- Secrets: o valor nunca sai do servidor sem um pedido por chave ----------
export const MASK = '*** oculto ***';
export const LAST = 'kubectl.kubernetes.io/last-applied-configuration';
export const isSecret = (ref) => ref.gv === 'v1' && ref.resource === 'secrets';

const NEW = '*** valor novo ***';
/** Anotações que podem repetir os valores. O kubectl apply guarda o objeto inteiro em uma; kapp, Helm e outros têm a deles. */
function leaky(obj, data = obj.data) {
  const values = Object.values(data ?? {}).map(String).flatMap((v) => [v, Buffer.from(v, 'base64').toString()]).filter((v) => v.length > 5);
  return Object.entries(obj.metadata?.annotations ?? {}).filter(([k, v]) => k === LAST || /^\s*[[{]/.test(v) || values.some((x) => String(v).includes(x))).map(([k]) => k);
}
/** Oculta os valores no próprio objeto e devolve as chaves, na ordem em que aparecem. */
export function mask(obj) {
  for (const k of leaky(obj)) obj.metadata.annotations[k] = MASK;
  const keys = Object.keys(obj.data ?? {});
  for (const k of keys) obj.data[k] = MASK;
  return keys;
}
/** Desfaz `mask` no objeto editado: o que continuou oculto volta ao valor real. */
export function unmask(obj, live) {
  for (const [k, v] of Object.entries(obj.data ?? {})) {
    if (v !== MASK) continue;
    if (!Object.hasOwn(live.data ?? {}, k)) throw fail(`A chave "${k}" é nova e está sem valor. Coloque o valor em stringData.`);
    obj.data[k] = live.data[k];
  }
  const a = obj.metadata?.annotations ?? {}, was = live.metadata.annotations ?? {};
  for (const k of Object.keys(a)) if (a[k] === MASK) { if (Object.hasOwn(was, k)) a[k] = was[k]; else delete a[k]; }
  if (stringify([obj.data, obj.stringData]).includes(MASK)) throw fail('Um valor ficou com o texto "oculto". Escreva o valor novo em stringData.');
  return obj;
}
/** Para comparar sem mostrar: igual vira oculto, e trocado ou novo vira "valor novo". */
export function maskPair(before, after) {
  const old = before?.data ?? {};
  const data = { ...after.data, ...Object.fromEntries(Object.entries(after.stringData ?? {}).map(([k, v]) => [k, Buffer.from(String(v)).toString('base64')])) };
  const notes = after.metadata?.annotations, was = before?.metadata?.annotations ?? {};
  for (const k of leaky(after, { ...old, ...data })) notes[k] = notes[k] === MASK || notes[k] === was[k] ? MASK : NEW;
  delete after.stringData;
  for (const [k, v] of Object.entries(data)) data[k] = v === MASK || (Object.hasOwn(old, k) && old[k] === v) ? MASK : NEW;
  if (Object.keys(data).length || after.data) after.data = data;
  if (before) mask(before);
}
/** O describe de um Secret com os dados refeitos só com chave e tamanho, e as anotações sem o que repete os valores. */
export function describeSecret(text, obj) {
  const at = text.search(/^Data\n====/m);
  if (at < 0) return 'Não consegui ocultar os valores neste formato. Use a aba Manifesto.';
  const sizes = Object.entries(obj.data ?? {}).map(([k, v]) => `${k}:  ${Buffer.from(v, 'base64').length} bytes\n`).join('');
  mask(obj);
  const notes = Object.entries(obj.metadata?.annotations ?? {}).filter(([k]) => k !== LAST).map(([k, v]) => `${k}: ${v}`);
  const head = text.slice(0, at).replace(/^Annotations:[^\n]*\n(?:[ \t]+[^\n]*\n)*/m, () => `Annotations:  ${notes.join(`\n${' '.repeat(14)}`) || '<none>'}\n`);
  return `${head}Data\n====\n${sizes}`;
}
export function decode(b64) {
  const buf = Buffer.from(b64, 'base64');
  try { return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf) }; } catch { return { binary: buf.length }; }
}

async function send(ctx, verb, input, { ns, dryRun }) {
  try {
    const { stdout } = await kubectl([verb, '--kubeconfig', ctx.file, '--context', ctx.name, ...(ns ? ['-n', ns] : []),
      '-f', '-', '-o', OUT, '--request-timeout=25s', ...(dryRun ? ['--dry-run=server'] : [])], { timeout: 45_000, input });
    return { items: parse(stdout) };
  } catch (e) {
    let why = (e.stderr || '').trim().replace(/^error: /gim, '').replace(/^Error from server /gm, '') || 'O kubectl não respondeu.';
    const other = /namespace from the provided object "(.*?)" does not match the namespace "(.*?)"/.exec(why);
    if (other) why = `O YAML usa o namespace "${other[1]}", mas o escolhido é "${other[2]}". Deixe os dois iguais.`;
    else if (/\(AlreadyExists\)/.test(why)) why = `Já existe um componente com esse nome. Nada foi alterado nele.\n${why}`;
    else if (/\(Conflict\)/.test(why)) why = 'O componente mudou no cluster depois que você abriu a edição. Nada foi gravado. Reverta esta alteração e edite de novo a partir da versão atual.';
    else if (/\(Forbidden\)/.test(why)) why = `O cluster recusou. Seu usuário pode não ter permissão para isso.\n${why}`;
    const done = dryRun ? [] : parse(e.stdout);
    if (done.length) why += `\nCriados antes do erro: ${done.map((i) => `${i.kind}/${i.name}`).join(', ')}.`;
    if (!dryRun && (e.killed || /timeout|deadline|timed out/i.test(why))) why += '\nO pedido pode ter chegado ao cluster. Confira antes de tentar de novo.';
    throw fail(why, 502);
  }
}

export async function toObject(yaml) {
  let out;
  try {
    ({ stdout: out } = await kubectl(['patch', '--local', '--kubeconfig', devNull, '-f', '-', '--type=merge', '-p', '{}', '-o', 'json'], { timeout: 15_000, input: yaml }));
  } catch (e) { throw fail(`YAML inválido. ${(e.stderr || '').trim().replace(/^error: (error parsing STDIN: )?/, '')}`); }
  try { return parseJSON(out); } catch { throw fail('Use um componente por vez: o YAML tem mais de um.'); }
}

/** Cria um objeto do tipo pedido; recusa YAML de outro tipo. */
export async function create(ctx, { yaml, gv, kind, ns, dryRun }) {
  const obj = await toObject(yaml);
  if (obj.apiVersion !== gv || obj.kind !== kind) throw fail(`Esta tela cria ${kind} (${gv}), mas o YAML é de ${obj.kind} (${obj.apiVersion}). Para criar outro tipo, abra-o no menu.`);
  return send(ctx, 'create', yaml, { ns, dryRun });
}

/** Troca o objeto `ref` pelo YAML editado. Recusa outro objeto e versão desatualizada. */
export async function replace(ctx, ref, { yaml, kind, dryRun }) {
  const obj = await toObject(yaml), m = obj.metadata ?? {};
  if (obj.apiVersion !== ref.gv || obj.kind !== kind || m.name !== ref.name || (m.namespace ?? '') !== ref.ns) {
    throw fail('Não mude apiVersion, kind, name nem namespace. Para outro componente, use o botão +.');
  }
  if (!m.resourceVersion) throw fail('Mantenha metadata.resourceVersion: é o que evita apagar a mudança de outra pessoa.');
  if (isSecret(ref)) unmask(obj, await getJSON(ctx, apiPath(ref)));
  return send(ctx, 'replace', stringify(obj), { ns: ref.ns, dryRun });
}
