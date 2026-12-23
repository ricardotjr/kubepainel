// Contas do consumo de CPU e memória: lê as quantidades do Kubernetes, compara com request e limit e diz o que chama atenção.
// Sem tela e sem rede; o servidor também usa.
const UNIT = { n: 1e-9, u: 1e-6, m: 1e-3, '': 1, k: 1e3, M: 1e6, G: 1e9, T: 1e12, P: 1e15, E: 1e18, Ki: 2 ** 10, Mi: 2 ** 20, Gi: 2 ** 30, Ti: 2 ** 40, Pi: 2 ** 50, Ei: 2 ** 60 };
/** "250m" → 0.25, "512Mi" → 536870912, "1e3" → 1000. */
export function quantity(q) {
  const m = /^([+-]?(?:\d+\.?\d*|\.\d+))(?:[eE]([+-]?\d+)|([numkMGTPE]|[KMGTPE]i)?)$/.exec(String(q ?? '').trim());
  return m ? Number(m[1]) * (m[2] ? 10 ** Number(m[2]) : UNIT[m[3] ?? '']) : undefined;
}
const num = (n, digits) => n.toLocaleString('pt-BR', { maximumFractionDigits: digits });
export const cpuText = (c) => (c < 1 ? `${c > 0 ? Math.max(1, Math.round(c * 1000)) : 0}m` : num(c, 2));
export const memText = (b) => (b >= UNIT.Gi ? `${num(b / UNIT.Gi, 1)}Gi` : b >= UNIT.Mi || !b ? `${Math.round(b / UNIT.Mi)}Mi` : `${Math.ceil(b / UNIT.Ki)}Ki`);
export const TEXT = { cpu: cpuText, memory: memText };
export const HIGH = 0.9; // a partir daqui, o uso está perto do limite

/** Parte do limite em uso (0.61 é 61%); sem limite ou sem medição, undefined. */
export const share = (v) => (v.limit && v.used !== undefined ? v.used / v.limit : undefined);
export const percent = (n) => `${Math.round(n * 100)}%`;
/** "240Mi de 256Mi (94%)" */
export function against(kind, v) {
  if (v.used === undefined) return 'sem medição';
  const t = TEXT[kind], s = share(v);
  return `${t(v.used)}${s === undefined ? v.podLimit ? `, limite do pod ${t(v.podLimit)}` : ', sem limite' : ` de ${t(v.limit)} (${percent(s)})`}`;
}

/** Junta o que o pod pede com o que foi medido. metric: o PodMetrics dele, se houver. Containers que já terminaram ficam de fora. */
export function measure(pod, metric) {
  const used = new Map((metric?.containers ?? []).map((c) => [c.name, c.usage])), whole = pod.spec.resources;
  const all = [...(pod.spec.containers ?? []), ...(pod.spec.initContainers ?? []).filter((c) => c.restartPolicy === 'Always')];
  const of = (c, kind) => ({ used: quantity(used.get(c.name)?.[kind]), request: quantity(c.resources?.requests?.[kind]) || undefined, limit: quantity(c.resources?.limits?.[kind]) || undefined, podLimit: quantity(whole?.limits?.[kind]) || undefined });
  return all.map((c) => ({ name: c.name, cpu: of(c, 'cpu'), memory: of(c, 'memory') }));
}

/** Total de um pod ou de vários: uso somado e, do container mais apertado, a parte do limite em uso. */
export function total(containers, kind) {
  const l = containers.map((c) => c[kind]), sum = (k) => l.reduce((n, v) => n + (v[k] ?? 0), 0), shares = l.map(share).filter((s) => s !== undefined);
  return { used: l.some((v) => v.used !== undefined) ? sum('used') : undefined, request: sum('request'), top: shares.length ? Math.max(...shares) : undefined };
}

/** Quanto o pod reserva no nó (`requests`) ou pode chegar a usar (`limits`), na conta do agendador: containers ou o maior init container, mais a sobra do runtime. */
export function asked(pod, kind, what = 'requests') {
  const of = (c) => quantity(c.resources?.[what]?.[kind]) ?? 0, s = pod.spec;
  let side = 0, start = 0;
  for (const c of s.initContainers ?? []) {
    if (c.restartPolicy === 'Always') { side += of(c); start = Math.max(start, side); } else start = Math.max(start, side + of(c));
  }
  const sum = quantity(s.resources?.[what]?.[kind]) ?? Math.max(start, (s.containers ?? []).reduce((n, c) => n + of(c), side));
  return sum || what === 'requests' ? sum + (quantity(s.overhead?.[kind]) ?? 0) : 0;
}

/** O que chama atenção nos nós. nodes e total: como vêm de /api/cluster. */
export function nodeAdvice(nodes, total) {
  const out = [], say = (level, text) => out.push({ level, text }), names = (l) => `${l.slice(0, 5).map((n) => n.name).join(', ')}${l.length > 5 ? ` e mais ${l.length - 5}` : ''}`;
  const down = nodes.filter((n) => !n.ready), press = nodes.filter((n) => n.pressure.length), by = (kind) => nodes.filter((n) => share(n[kind]) >= HIGH);
  if (down.length) say('bad', `${down.length === 1 ? 'Nó fora do ar' : `${down.length} nós fora do ar`}: ${names(down)}.`);
  for (const n of press) say('bad', `${n.name}: ${n.pressure.join(', ')}. O Kubernetes pode remover pods deste nó.`);
  if (by('memory').length) say('bad', `Memória acima de 90%: ${names(by('memory'))}. Se acabar, pods são mortos ou removidos do nó.`);
  if (by('cpu').length) say('warn', `CPU acima de 90%: ${names(by('cpu'))}. Os pods desses nós disputam CPU e respondem mais devagar.`);
  for (const [kind, label] of [['cpu', 'CPU'], ['memory', 'memória']]) {
    const t = total?.[kind];
    if (t?.request && t.limit && t.request >= t.limit * HIGH) say('warn', `Os pods já reservaram ${percent(t.request / t.limit)} da ${label} do cluster. Pods novos podem ficar sem nó, mesmo com ${label} sobrando no uso.`);
  }
  return out;
}

const NAME = { cpu: 'CPU', memory: 'memória' };
/** O que chama atenção, uma vez por container mesmo com várias réplicas: [{ level: 'bad' | 'warn' | 'info', text }]. */
export function advice(pods) {
  const out = [], byName = Map.groupBy(pods.flatMap((p) => p.containers.map((c) => ({ ...c, pod: p.name }))), (c) => c.name), many = pods.length > 1;
  for (const [name, all] of byName) {
    const list = all.filter((c) => c.memory.used !== undefined), say = (level, text) => out.push({ level, text: `${name}: ${text}` });
    if (!list.length) continue;
    const worst = (kind) => list.filter((c) => share(c[kind]) >= HIGH).sort((a, b) => share(b[kind]) - share(a[kind]));
    const at = (l) => (!many ? '' : l.length === 1 ? ` no pod ${l[0].pod}` : ` em ${l.length} pods; o mais alto é ${l[0].pod}`);
    const mem = worst('memory'), cpu = worst('cpu'), over = list.filter((c) => c.memory.request && c.memory.used > c.memory.request), c = list[0];
    if (mem.length) say('bad', `usa ${against('memory', mem[0].memory)} de memória${at(mem)}. Se passar do limite, o container é morto (OOMKilled).`);
    if (cpu.length) say('warn', `usa ${against('cpu', cpu[0].cpu)} de CPU${at(cpu)}. No limite, o Kubernetes freia o container e ele responde mais devagar.`);
    if (over.length && !mem.length) say('info', `usa ${memText(over[0].memory.used)} de memória e pede ${memText(over[0].memory.request)}${at(over)}. Se faltar memória no nó, ele fica entre os primeiros a sair.`);
    if (!c.memory.limit && !c.memory.podLimit) say('info', 'não tem limite de memória. Um vazamento pode ocupar a memória do nó.');
    const none = ['cpu', 'memory'].filter((k) => !c[k].request);
    if (none.length) say('info', `não tem request de ${none.map((k) => NAME[k]).join(' nem de ')}. O cluster escolhe o nó sem saber quanto ele precisa.`);
    for (const [k, least] of [['cpu', 0.2], ['memory', 256 * UNIT.Mi]]) {
      const most = Math.max(...list.map((x) => x[k].used ?? 0)), asked = c[k].request;
      if (asked >= least && most < asked / 4) say('info', `pede ${TEXT[k](asked)} de ${NAME[k]} e usa ${many ? 'no máximo ' : ''}${TEXT[k](most)} agora. Se for assim também no pico, dá para pedir menos.`);
    }
  }
  const RANK = { bad: 0, warn: 1, info: 2 };
  return out.sort((a, b) => RANK[a.level] - RANK[b.level]);
}
