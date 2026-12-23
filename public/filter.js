// Leitura de campos (JSON e logfmt) e linguagem de filtro dos logs.
const ANSI = /\x1b\[[0-9;?]*[ -\/]*[@-~]/g;
export const stripAnsi = (s) => s.replace(ANSI, '');

function flatten(o, prefix, out, depth) {
  for (const [k, v] of Object.entries(o)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v) && depth < 6) flatten(v, key, out, depth + 1);
    else out[key] = v && typeof v === 'object' ? JSON.stringify(v) : String(v);
  }
  return out;
}

const LOGFMT = /(?:^|\s)([A-Za-z_@][\w.\-@/]*)=("(?:[^"\\]|\\.)*"|[^\s"]\S*)/g;
export function parseFields(text) {
  const i = text.indexOf('{');
  if (i >= 0 && text.trimEnd().endsWith('}')) {
    try { return flatten(JSON.parse(text.slice(i)), '', Object.create(null), 0); } catch {}
  }
  const out = Object.create(null);
  let n = 0;
  for (const m of text.matchAll(LOGFMT)) {
    let v = m[2];
    if (v[0] === '"') { try { v = JSON.parse(v); } catch { v = v.slice(1, -1); } }
    out[m[1]] = v; n++;
  }
  return n ? out : null;
}

const LEVELS = { __proto__: null, trace: 'debug', debug: 'debug', dbg: 'debug', info: 'info', information: 'info', notice: 'info', warn: 'warn', warning: 'warn', wrn: 'warn', error: 'error', err: 'error', fatal: 'error', critical: 'error', crit: 'error', panic: 'error', emergency: 'error', alert: 'error' };
export function levelOf(text, f) {
  const raw = f && (f.level ?? f.severity ?? f.lvl ?? f.levelname ?? f.loglevel ?? f['log.level'] ?? f.Level);
  if (raw) {
    if (/^\d+$/.test(raw)) return raw >= 50 ? 'error' : raw >= 40 ? 'warn' : raw >= 30 ? 'info' : 'debug'; // pino/bunyan
    const l = LEVELS[raw.toLowerCase()];
    if (l) return l;
  }
  const k = /^([IWEF])\d{4} \d\d:/.exec(text); // klog
  if (k) return { I: 'info', W: 'warn', E: 'error', F: 'error' }[k[1]];
  const m = /\b(TRACE|DEBUG|INFO|NOTICE|WARN|WARNING|ERROR|FATAL|CRITICAL|PANIC)\b/.exec(text.slice(0, 200)) ||
    /\[(trace|debug|info|notice|warn|warning|error|crit|alert|emerg)\]/i.exec(text.slice(0, 200));
  return m ? LEVELS[m[1].toLowerCase()] ?? 'error' : '';
}

export function getField(e, name) {
  const f = e.fields;
  if (f && name in f) return f[name];
  if (name === 'pod' || name === 'container') return e[name];
  if (name === 'level') return e.level || undefined;
  if (!f) return undefined;
  const want = name.toLowerCase();
  let suffix;
  for (const k in f) {
    const l = k.toLowerCase();
    if (l === want) return f[k];
    if (suffix === undefined && l.endsWith(`.${want}`)) suffix = f[k];
  }
  return suffix;
}

function tokenize(q) {
  const out = [];
  let cur = '', quoted = false, opened = false, i = 0;
  for (; i < q.length; i++) {
    const c = q[i];
    if (c === '\\' && quoted && (q[i + 1] === '"' || q[i + 1] === '\\')) cur += c + q[++i];
    else if (c === '"') { quoted = !quoted; opened = true; cur += c; }
    else if (/\s/.test(c) && !quoted) { if (cur) out.push(cur); cur = ''; opened = false; }
    else cur += c;
  }
  if (cur) out.push(quoted && opened ? `${cur}"` : cur);
  return out;
}
const unquote = (s) => (s.length > 1 && s[0] === '"' && s.endsWith('"') ? s.slice(1, -1).replace(/\\(["\\])/g, '$1') : s);
export const quote = (s) => (/[\s",\\]/.test(s) || s === '' ? `"${s.replace(/(["\\])/g, '\\$1')}"` : s);

const BARE = /^[A-Za-z_@][\w.\-@/]*$/;
/** Monta um termo; nomes de campo fora do padrão vão entre aspas. */
export const term = (k, op, v) => `${BARE.test(k) ? k : `"${k.replace(/(["\\])/g, '\\$1')}"`}${op}${quote(v)}`;

/** Compila o filtro. Retorna { test(entry), error }. Termos são combinados com E. */
export function compile(query) {
  const tests = [];
  let error = '';
  for (let tok of tokenize(query)) {
    const m = /^(-?)([A-Za-z_@][\w.\-@/]*|"(?:[^"\\]|\\.)+")(!=|!~|>=|<=|=|~|>|<)(.*)$/s.exec(tok);
    if (!m) {
      const neg = tok.length > 1 && tok[0] === '-';
      const t = unquote(neg ? tok.slice(1) : tok).toLowerCase();
      if (t) tests.push((e) => e.lower.includes(t) !== neg);
      continue;
    }
    const [, minus, rawField, op, rawVal] = m;
    const field = unquote(rawField);
    if (!rawVal) continue; // ainda digitando
    const val = unquote(rawVal);
    let t;
    if (op === '=' || op === '!=') {
      if (rawVal === '*') t = (v) => v !== undefined;
      else {
        const set = new Set((rawVal[0] === '"' ? [val] : val.split(',')).map((x) => x.toLowerCase()));
        t = (v) => v !== undefined && set.has(v.toLowerCase());
      }
    } else if (op === '~' || op === '!~') {
      let re;
      try { re = new RegExp(val, 'i'); } catch { error = `Expressão regular inválida: ${val}`; continue; }
      t = (v) => v !== undefined && re.test(v);
    } else {
      const n = parseFloat(val);
      if (Number.isNaN(n)) { error = `${field}${op} precisa de um número`; continue; }
      const cmp = { '>': (a) => a > n, '<': (a) => a < n, '>=': (a) => a >= n, '<=': (a) => a <= n }[op];
      t = (v) => v !== undefined && cmp(parseFloat(v));
    }
    const neg = (op[0] === '!') !== (minus === '-');
    // "level" vale tanto para o texto original quanto para o nível normalizado.
    tests.push((e) => (t(getField(e, field)) || (field === 'level' && t(e.level || undefined))) !== neg);
  }
  return { error, test: (e) => tests.every((f) => f(e)) };
}
