// Monta o texto que vai para os agentes de IA e esconde o que parece sensível. Sem tela e sem rede: a pessoa vê e edita antes de enviar.
const LEVEL = { fora: 'fora do ar', degradado: 'degradado', atencao: 'atenção' };
const TYPE = { inicio: 'PROBLEMA', falha: 'falha', mudanca: 'mudança', normal: 'rotina' };
const ENV = { prod: 'produção', pre: 'pré-produção', dev: 'desenvolvimento' };
const HOURS = 24, ALL = 20, LOGS = 8, LINES = 60, LINES_ALL = 150;

const name = (r) => `${r.kind} ${r.ns ? `${r.ns}/` : ''}${r.name}`;
// No fuso de quem investiga: a resposta cita os mesmos horários que estão na tela.
const two = (n) => String(n).padStart(2, '0');
const time = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`; };
const zone = (ts) => { const m = -new Date(ts).getTimezoneOffset(), a = Math.abs(m); return `UTC${m < 0 ? '-' : '+'}${two(Math.floor(a / 60))}:${two(a % 60)}`; };
const list = (l) => l.map((t) => `- ${t}`);

function problemText(p, withLog = true) {
  const x = p.excerpt;
  return [
    `Problema: ${p.title} (${LEVEL[p.level]})`,
    `Componente: ${name(p.target)}${p.container ? `, container ${p.container}` : ''}`,
    p.affected && `Pods afetados: ${p.affected.pods} de ${p.affected.total}`,
    p.since && `${p.lastOnly ? 'Última queda' : 'Desde'}: ${time(p.since)}`,
    `Causa sugerida pelas regras da ferramenta: ${p.cause}`,
    ...(p.evidence.length ? ['Evidência:', ...list(p.evidence)] : []),
    ...(withLog && x?.lines.length ? [`Fim do log de ${x.pod}${x.previous ? ', antes de cair' : ''}:`, ...x.lines.map((l) => `| ${l}`)] : withLog && x?.missing ? [`Log: ${x.missing}`] : []),
    ...(p.suspects.length ? ['Mudou antes de começar:', ...list(p.suspects.map((s) => `${time(s.at)} ${s.title}${s.target ? ` em ${name(s.target)}` : ''}${s.detail ? `: ${s.detail}` : ''}`))]
      : p.traced ? ['Nenhum deploy nem mudança de configuração deste componente nas 24 h anteriores.'] : []),
  ].filter(Boolean);
}
function lineText(items, max) {
  const shown = items.slice(0, max);
  if (!shown.length) return [];
  return ['', `Linha do tempo das últimas ${HOURS} h, do mais recente ao mais antigo:`,
    ...shown.map((i) => `${time(i.at)} ${TYPE[i.type]} | ${i.target ? `${name(i.target)} | ` : ''}${i.title}${i.count > 1 ? ` (${i.count} vezes, a última ${time(i.last)})` : ''}${i.detail ? `: ${i.detail}` : ''}`),
    ...(items.length > max ? [`(mais ${items.length - max} acontecimentos antigos não incluídos)`] : [])];
}

/** data: resposta de /api/incidents. Sem `problem`, descreve tudo o que está na tela. O nome do cluster não entra. */
export function brief(data, problem, { ns = '', env = '' } = {}) {
  const recent = data.timeline.filter((i) => Date.parse(i.last) >= Date.parse(data.at) - HOURS * 3_600_000);
  const head = [`Situação em ${time(data.at)}. Horários no fuso ${zone(data.at)}, menos os escritos no log pela aplicação. Ambiente: ${ENV[env] ?? 'não informado'}. ${ns ? `Namespace: ${ns}.` : 'Todos os namespaces.'}`, ''];
  if (problem) {
    const others = data.problems.filter((p) => p.id !== problem.id);
    return [...head, ...problemText(problem), ...lineText(recent.filter((i) => i.type !== 'normal' ? problem.keys.includes(i.key) : problem.keys[0] === i.key), LINES),
      ...(others.length ? ['', 'Outros problemas ao mesmo tempo:', ...list(others.slice(0, 15).map((p) => `${p.title} em ${name(p.target)} (${LEVEL[p.level]}${p.since ? `, ${p.lastOnly ? 'última queda' : 'desde'} ${time(p.since)}` : ''})`))] : [])].join('\n');
  }
  return [...head, `${data.problems.length} problema${data.problems.length === 1 ? '' : 's'} encontrado${data.problems.length === 1 ? '' : 's'}.`,
    ...data.problems.slice(0, ALL).flatMap((p, n) => ['', `[${n + 1}]`, ...problemText(p, n < LOGS)]),
    ...(data.problems.length > ALL ? ['', `(mais ${data.problems.length - ALL} problemas mais leves não incluídos)`] : []),
    ...lineText(recent.filter((i) => i.type !== 'normal'), LINES_ALL)].join('\n');
}

// ---------- dados sensíveis ----------
const OUT = '[oculto]';
const SECRET_NAME = 'pass(?:word|wd|phrase)?|senha|pwd|secret|token|api[-_]?key|apikey|credential|credencial|authorization|cookie|private[-_]?key|access[-_]?key|account[-_]?key|session[-_]?id|connection[-_]?string|signature|sig';
const RULES = [
  [/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/g, () => OUT],
  [/\beyJ[\w-]{5,}\.[\w-]+(?:\.[\w-]*)?/g, () => OUT], // JWT
  [/\b(Bearer|Basic)\s+(?!\[oculto\])[\w.~+/=-]{8,}/gi, (m, kind) => `${kind} ${OUT}`],
  [/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]{0,20}:\/\/)[^\s/@:"'<>]{0,200}:[^\s"'<>]{1,500}@/gi, (m, scheme) => `${scheme}${OUT}@`], // usuário e senha no endereço
  [/\b(?:sk|pk|rk|ghp|gho|ghu|ghs|ghr|github_pat|glpat|xox[abeoprs]|hvs|hvb|npm|pypi|dop_v1|shpat|whsec)[-_][\w-]{10,}/g, () => OUT],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bAIza[\w-]{30,}/g, () => OUT],
  // senha=…, "token": "…", --api-key=…  Não vale para frases como `secret "db" not found`.
  [new RegExp(`((?:^|[^\\w.-])["']?[\\w.-]{0,60}?(?:${SECRET_NAME})[\\w.-]{0,60}["']?(?::|\\s{0,3}=)\\s{0,3})(?!\\[oculto\\]|(?:Bearer|Basic) \\[|secret\\b|configmap\\b)("(?:[^"\\\\]|\\\\.)*"|'[^']*'|[^\\s,;&})\\]]+)`, 'gim'), (m, key) => `${key}${OUT}`],
  [/(?<![\w.+-])[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}/g, () => '[e-mail]'],
  [/(?<![\d.])\d{3}\.\d{3}\.\d{3}-\d{2}(?!\d)|(?<![\d.])\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}(?!\d)/g, () => '[documento]'], // CPF e CNPJ
  [/(?<![\w.-])\d{4}([ -]?)\d{4}\1\d{4}\1\d{4}(?![\w.-])/g, () => '[cartão]'],
  [/(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{40,}={1,2}/g, () => OUT], // base64
  [/(?<!sha256:)(?<![A-Za-z0-9])(?=[A-Za-z]*\d)(?=\d*[A-Za-z])[A-Za-z0-9]{32,}(?![A-Za-z0-9])/g, () => OUT], // chaves e identificadores longos
];
const OCTET = '(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)';
const IP = new RegExp(`(?<![\\w.])(?:${OCTET}\\.){3}${OCTET}(?![\\w]|\\.\\d)|(?<![\\w:])(?:[0-9a-f]{1,4}:){4,7}[0-9a-f]{1,4}(?![\\w:])`, 'gi');

/** { text, hidden }: hidden é quantos trechos saíram. Um mesmo IP vira sempre o mesmo número. */
export function redact(text) {
  let hidden = 0;
  for (const [re, to] of RULES) text = text.replace(re, (...m) => { hidden++; return to(...m); });
  const ips = new Map();
  text = text.replace(IP, (ip) => {
    if (/^(127\.|0\.0\.0\.0$)/.test(ip)) return ip; // só dizem "esta máquina"
    if (!ips.has(ip)) ips.set(ip, ips.size + 1);
    hidden++;
    return `[IP ${ips.get(ip)}]`;
  });
  return { text, hidden };
}
