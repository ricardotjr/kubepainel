// Monta o texto que vai para os agentes de IA e esconde o que parece sensível. Sem tela e sem rede: a pessoa vê e edita antes de enviar.
const LEVEL = { fora: 'fora do ar', degradado: 'degradado', atencao: 'atenção' };
const TYPE = { inicio: 'PROBLEMA', falha: 'falha', mudanca: 'mudança', normal: 'rotina' };
const ENV = { prod: 'produção', pre: 'pré-produção', dev: 'desenvolvimento' };
const HOURS = 24, ALL = 20, LOGS = 8, LINES = 60, LINES_ALL = 150;

const name = (r) => `${r.kind} ${r.ns ? `${r.ns}/` : ''}${r.name}`;
// No fuso de quem investiga: a resposta cita os mesmos horários que estão na tela.
const two = (n) => String(n).padStart(2, '0');
export const time = (ts) => { const d = new Date(ts); return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}`; };
const zone = (ts) => { const m = -new Date(ts).getTimezoneOffset(), a = Math.abs(m); return `UTC${m < 0 ? '-' : '+'}${two(Math.floor(a / 60))}:${two(a % 60)}`; };
const list = (l) => l.map((t) => `- ${t}`);
const some = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function problemText(p, withLog = true) {
  const x = p.excerpt;
  return [
    `Problema: ${p.title} (${LEVEL[p.level]})`,
    `Componente: ${name(p.target)}${p.container ? `, container ${p.container}` : ''}`,
    p.affected && `Pods afetados: ${p.affected.pods} de ${p.affected.total}`,
    p.since && `${p.lastOnly ? 'Última queda' : 'Desde'}: ${time(p.since)}`,
    `Causa sugerida pelas regras da ferramenta: ${p.cause}`,
    ...(p.evidence.length ? ['Evidência:', ...list(p.evidence)] : []),
    ...(p.usage?.length ? ['Consumo no momento da análise (não há histórico):', ...list(p.usage)] : []),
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

const recent = (data) => data.timeline.filter((i) => Date.parse(i.last) >= Date.parse(data.at) - HOURS * 3_600_000);
// O nome do cluster não entra em nenhum texto.
const head = (at, { ns = '', env = '' } = {}) => [`Situação em ${time(at)}. Horários no fuso ${zone(at)}, menos os escritos no log pela aplicação. Ambiente: ${ENV[env] ?? 'não informado'}. ${ns ? `${ns.includes(',') ? 'Namespaces' : 'Namespace'}: ${ns}.` : 'Todos os namespaces.'}`, ''];

/** Todos os problemas e a linha do tempo de uma resposta de /api/incidents. */
export function overview(data) {
  return [`${some(data.problems.length, 'problema encontrado', 'problemas encontrados')}.`,
    ...data.problems.slice(0, ALL).flatMap((p, n) => ['', `[${n + 1}]`, ...problemText(p, n < LOGS)]),
    ...(data.problems.length > ALL ? ['', `(mais ${data.problems.length - ALL} problemas mais leves não incluídos)`] : []),
    ...lineText(recent(data).filter((i) => i.type !== 'normal'), LINES_ALL)].join('\n');
}
/** data: resposta de /api/incidents. Sem `problem`, descreve tudo o que está na tela. */
export function brief(data, problem, where) {
  if (problem) {
    const others = data.problems.filter((p) => p.id !== problem.id);
    return [...head(data.at, where), ...problemText(problem), ...lineText(recent(data).filter((i) => i.type !== 'normal' ? problem.keys.includes(i.key) : problem.keys[0] === i.key), LINES),
      ...(others.length ? ['', 'Outros problemas ao mesmo tempo:', ...list(others.slice(0, 15).map((p) => `${p.title} em ${name(p.target)} (${LEVEL[p.level]}${p.since ? `, ${p.lastOnly ? 'última queda' : 'desde'} ${time(p.since)}` : ''})`))] : [])].join('\n');
  }
  return [...head(data.at, where), overview(data)].join('\n');
}
/** survey: resposta de /api/survey; ids: as partes que a pessoa deixou marcadas. */
export function dossier(survey, ids, { target, ...where }) {
  return [head(survey.at, where)[0], `Alvo da análise: ${target}.`, ...(survey.notes.length ? ['Não foi possível ler tudo:', ...list(survey.notes)] : []),
    ...survey.parts.filter((p) => ids.includes(p.id)).flatMap((p) => ['', `===== ${p.title} =====`, p.text])].join('\n');
}

// ---------- dados sensíveis ----------
const OUT = '[oculto]';
const SECRET_NAME = 'pass(?:word|wd|phrase)?|senha|pwd|secret|token|api[-_]?key|apikey|credential|credencial|authorization|cookie|(?:private|access|account|encryption|app|signing|master|shared|storage|license|deploy|ssh|jwt|hmac|aes)[-_]?key|session[-_]?id|\\.sid|connection[-_]?string|signature|sig';
// Campos do Kubernetes que falam de credencial e não trazem nenhuma.
const HARMLESS = 'secretName|automountServiceAccountToken|tokenExpirationSeconds';
const SCHEME = 'Token|Api-?Key|Bearer|Basic|Digest|Negotiate|NTLM|OAuth|JWT|HMAC|Signature|SharedKey|SharedAccessSignature|AWS4-HMAC-SHA256';
// O nome do campo pode vir entre aspas, e as aspas podem estar escapadas: JSON dentro de JSON é comum em log de requisição.
const FIELD = `(?:^|[^\\w.-])(?:\\\\{0,8}["'])?[\\w.-]{0,60}?(?:${SECRET_NAME})[\\w.-]{0,60}(?:\\\\{0,8}["'])?(?::|\\s{0,3}=|%3[AD])\\s{0,3}`;
const VALUE = [
  '"(?:[^"\\\\]|\\\\.)*"', `'[^']*'`, '\\[[^\\]\\n]{0,4000}\\]', // "…", '…' e [lista]
  '(\\\\{1,8}["\'])(?:(?!\\2)(?:[^"\'\\\\\\n]|["\']|\\\\{1,8}(?![\\\\"\'])|\\\\{1,8}["\'])){0,4000}\\2', // \"…\"
  // Sem aspas: para no separador, a não ser que a senha continue depois dele.
  '(?:[^\\s,;&})\\]]|[,;&})\\]](?!\\s|$|["\'{[\\\\]|[\\w.-]{1,60}\\s?[=:]))+',
].join('|');
// CPF e CNPJ só com números: o dígito verificador separa um documento de outro número qualquer.
const digit = (d, weights) => { const r = weights.reduce((n, w, i) => n + w * (d.charCodeAt(i) - 48), 0) % 11; return String(r < 2 ? 0 : 11 - r); };
const down = (n, from = 9) => Array.from({ length: n }, (_, i) => ((n - 1 - i) % (from - 1)) + 2);
const isCpf = (d) => !/^(\d)\1+$/.test(d) && digit(d, down(9, 99)) === d[9] && digit(d, down(10, 99)) === d[10];
const isCnpj = (d) => !/^(\d)\1+$/.test(d) && digit(d, down(12)) === d[12] && digit(d, down(13)) === d[13];
const PLAIN_KEY = new RegExp(`(?:^|[^\\w.-])["']?(?:${HARMLESS})["']?\\s{0,3}[:=]\\s{0,3}$`);
const RULES = [
  [/-----BEGIN [A-Z0-9 ]+-----[\s\S]*?(?:-----END [A-Z0-9 ]+-----|$)/g, () => OUT],
  // Cabeçalhos: o valor vai até a aspa que os envolve ou até o fim da linha.
  [new RegExp(`(["'])((?:proxy-)?authorization|(?:set-)?cookie)(\\s{0,3}:\\s{0,3})(?!\\1)(?:(?!\\1)[^\\n]){1,4000}`, 'gi'), (m, q, name, sep) => `${q}${name}${sep}${OUT}`],
  [new RegExp(`\\b((?:proxy-)?authorization\\s{0,3}[:=]\\s{0,3})(?:(?:${SCHEME})\\s[^\\n]{1,4000}|[\\w-]{1,30}\\s\\S{16,4000})`, 'gi'), (m, name) => `${name}${OUT}`],
  [/\b((?:set-)?cookie\s{0,3}[:=]\s{0,3})[\w.%-]{1,200}=[^\n]{0,8000}/gi, (m, name) => `${name}${OUT}`],
  [/\beyJ[\w-]{5,}\.[\w-]+(?:\.[\w-]*)?/g, () => OUT], // JWT
  [/\b(Bearer|Basic)\s+(?!\[oculto\])[\w.~+/=-]{8,}/gi, (m, kind) => `${kind} ${OUT}`],
  [/(?<![a-z0-9+.-])([a-z][a-z0-9+.-]{0,20}:\/\/)[^\s/@:"'<>]{0,200}:[^\s"'<>]{1,500}@/gi, (m, scheme) => `${scheme}${OUT}@`], // usuário e senha no endereço
  [/\b(hooks\.slack\.com\/(?:services|workflows|triggers)|discord(?:app)?\.com\/api\/webhooks|webhook\.office\.com)\/[^\s"'<>]+/gi, (m, site) => `${site}/${OUT}`],
  [/(\s(?:-u|--user|--proxy-user)(?:\s{1,3}|=)["']?)[^\s:"'=]{1,200}:[^\s"']{1,500}/g, (m, flag) => `${flag}${OUT}`], // curl -u usuario:senha
  [/(\b(?:mysql|mariadb)(?:-?(?:dump|admin|import))?\s(?:[^\n|;]{0,300}?\s)?-p|\bsshpass\s{1,3}-p\s{0,3})[^\s-]\S{0,200}/g, (m, cmd) => `${cmd}${OUT}`],
  [/\b(?:sk|pk|rk|ghp|gho|ghu|ghs|ghr|github_pat|glpat|xox[abeoprs]|xapp|hvs|hvb|npm|pypi|dop_v1|shpat|whsec)[-_][\w-]{10,}|\bAGE-SECRET-KEY-[A-Z0-9]{20,}/g, () => OUT],
  [/\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bAIza[\w-]{30,}|\bya29\.[\w-]{10,}|\bSG\.[\w-]{16,}\.[\w-]{16,}|(?<![\w~.-])[\w~.-]{3}\dQ~[\w~.-]{30,40}/g, () => OUT],
  [new RegExp(`(<(?:[\\w-]{1,40}:)?[\\w.-]{0,40}(?:${SECRET_NAME})[\\w.-]{0,40}(?:\\s[^<>\\n]{0,200})?>)[^<]{1,2000}(?=<)`, 'gi'), (m, tag) => `${tag}${OUT}`], // <senha>…</senha>
  [new RegExp(`((?:^|[^\\w.-])[\\w.-]{0,60}?(?:${SECRET_NAME})[\\w.-]{0,60}:[ \\t]{0,3}[|>][+-]?\\d?[+-]?)(?:\\n(?:\\| )?[ \\t]{1,40}\\S[^\\n]*){1,60}`, 'gim'), (m, key) => `${key} ${OUT}`], // bloco YAML
  // senha=…, "token": "…", --api-key=…  Não vale para frases como `secret "db" not found`.
  [new RegExp(`(${FIELD})(?!\\[oculto\\]|(?:Bearer|Basic) \\[|[|>][+-]?\\d? \\[oculto|secret\\b|configmap\\b)(?:${VALUE})`, 'gim'), (m, key) => (/^(?:-|true|false|null)$/.test(m.slice(key.length)) || PLAIN_KEY.test(key) ? m : `${key}${OUT}`)], // "-" é o começo de uma lista em YAML
  [/(?<![\w.+-])[\w.+-]{1,64}@[\w-]{1,63}(?:\.[\w-]{1,63}){1,8}/g, () => '[e-mail]'],
  [/(?<![\d.])\d{3}\.\d{3}\.\d{3}-\d{2}(?!\d)|(?<![\w.])[A-Z\d]{2}\.[A-Z\d]{3}\.[A-Z\d]{3}\/[A-Z\d]{4}-\d{2}(?!\d)/g, () => '[documento]'], // CPF e CNPJ
  [/\b(cpf|cnpj)([\s"':=\\]{1,6})\d{11,14}(?!\d)/gi, (m, kind, sep) => `${kind}${sep}[documento]`],
  [/(?:\+\d{2}\s?\(?\d{2}\)?|\(\d{2}\))\s?\d{4,5}[- ]?\d{4}(?!\d)/g, () => '[telefone]'],
  [/(?<![\w.-])(?:\d{9}-?\d{2}|\d{12}-?\d{2})(?![\w.-]*\w)/g, (m) => { const d = m.replace('-', ''); return (d.length === 11 ? isCpf : isCnpj)(d) ? '[documento]' : m; }],
  [/(?<![\w.-])\d{4}([ -]?)\d{4}\1\d{4}\1\d{4}(?![\w.-])/g, () => '[cartão]'],
  [/(?<![A-Za-z0-9+/])[A-Za-z0-9+/]{40,}={1,2}/g, () => OUT], // base64
  [/(?<![A-Za-z0-9+/=])(?=[A-Z0-9+/]*[a-z])(?=[a-z0-9+/]*[A-Z])(?=[A-Za-z+/]*\d)[A-Za-z0-9+/]{40}(?![A-Za-z0-9+/=])/g, () => OUT], // chave secreta da AWS
  [/(?<!sha256:)(?<![A-Za-z0-9])(?=[A-Za-z]*\d)(?=\d*[A-Za-z])[A-Za-z0-9]{32,}(?![A-Za-z0-9])/g, () => OUT], // chaves e identificadores longos
];
/** Fim de uma chave PEM cujo começo ficou fora do trecho do log. */
function cutPem(text) {
  if (!text.includes('-----END ')) return text;
  const lines = text.split('\n');
  lines.forEach((l, end) => {
    if (!/-----END [A-Z0-9 ]+-----/.test(l)) return;
    let n = end;
    while (n > 0 && /^[|\s]*[A-Za-z0-9+/=]{16,}\s*$/.test(lines[n - 1])) n--;
    for (let k = n; k <= end; k++) lines[k] = k === n ? OUT : '';
  });
  return lines.join('\n');
}
const OCTET = '(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)';
const IP = new RegExp(`(?<![\\w.])(?:${OCTET}\\.){3}${OCTET}(?![\\w]|\\.\\d)|(?<![\\w:])(?:[0-9a-f]{1,4}:){4,7}[0-9a-f]{1,4}(?![\\w:])|(?<![\\w:])(?=[a-f:]{0,40}\\d)(?:[0-9a-f]{1,4}:){1,7}(?::[0-9a-f]{1,4}){1,7}(?![\\w:])|(?<=\\bip-)(?:\\d{1,3}-){3}\\d{1,3}(?![\\w])`, 'gi');

/** { text, hidden }: hidden é quantos trechos saíram. Um mesmo IP vira sempre o mesmo número; `ips` leva a numeração de um texto para outro. */
export function redact(text, ips = new Map()) {
  let hidden = 0;
  const pem = cutPem(text);
  if (pem !== text) { hidden++; text = pem; }
  for (const [re, to] of RULES) text = text.replace(re, (...m) => { const out = to(...m); if (out !== m[0]) hidden++; return out; });
  text = text.replace(IP, (found) => {
    const ip = found.includes(':') ? found.toLowerCase() : found.replaceAll('-', '.'); // ip-10-0-3-17, nome de nó na AWS
    if (/^(127\.|0\.0\.0\.0$)/.test(ip)) return found; // só dizem "esta máquina"
    if (!ips.has(ip)) ips.set(ip, ips.size + 1);
    hidden++;
    return `[IP ${ips.get(ip)}]`;
  });
  return { text, hidden };
}

const NAMED = new RegExp(SECRET_NAME, 'i'), PLAIN_FIELD = new RegExp(`^(?:${HARMLESS})$`), FLAG = new RegExp(`^--?[\\w.-]*(?:${SECRET_NAME})[\\w.-]*$`, 'i');
const scalar = (v) => (typeof v === 'string' && v !== '') || typeof v === 'number' || typeof v === 'bigint';
/** Cópia de um objeto do Kubernetes sem os valores que o próprio nome denuncia. Em texto isso se perde: o nome fica em uma linha (`name: DB_SENHA`) e o valor em outra. */
export function hideFields(v) {
  if (Array.isArray(v)) return v.map((x, i) => (typeof x === 'string' && !x.startsWith('-') && typeof v[i - 1] === 'string' && FLAG.test(v[i - 1]) ? OUT : hideFields(x))); // ["--senha", "abc"]
  if (!v || typeof v !== 'object') return v;
  const label = [v.name, v.key].find((x) => typeof x === 'string') ?? '';
  return Object.fromEntries(Object.entries(v).map(([k, x]) => {
    if (!(k === 'value' ? NAMED.test(label) : NAMED.test(k) && !PLAIN_FIELD.test(k))) return [k, hideFields(x)];
    return [k, scalar(x) ? OUT : Array.isArray(x) ? x.map((i) => (scalar(i) ? OUT : hideFields(i))) : hideFields(x)];
  }));
}
export const namesSecret = (name) => NAMED.test(name);
