// Serializador JSON -> YAML suficiente para manifestos do Kubernetes.
const PLAIN = /^[A-Za-z_\/][A-Za-z0-9_\/.\-@+()$%=,;<>~^ ]*$/;
const RESERVED = /^(true|false|null|yes|no|on|off|y|n|~)$/i;

// Controles e quebras de linha do Unicode: o YAML os recusa ou lê como outra coisa, então só entram escapados.
const UNSAFE = /[\x00-\x08\x0b-\x1f\x7f-\x9f\u2028\u2029\ufeff\ufffe\uffff]/;

function scalar(v) {
  if (v === null || v === undefined) return 'null';
  if (typeof v !== 'string') return String(v);
  if (PLAIN.test(v) && !RESERVED.test(v) && !v.endsWith(' ')) return v;
  // URLs e imagens com tag: ":" só é especial seguido de espaço ou no fim.
  if (!UNSAFE.test(v) && /^[A-Za-z\/][^\s#'"{}\[\]&*!|>%`]*$/.test(v) && !v.endsWith(':') && !RESERVED.test(v)) return v;
  return JSON.stringify(v).replace(/[\u007f-\u009f\u2028\u2029\ufeff\ufffe\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

// Bloco literal só quando ele preserva o texto exatamente.
const literalOk = (s) => s.includes('\n') && !UNSAFE.test(s) && !/^[\s]/.test(s) && !/[^\n\x20-\x7e\u00a0-\ud7ff\ue000-\ufefe]/.test(s) && !/\n\n+$/.test(s);

function emit(v, pad, out, lead) {
  if (typeof v === 'string' && literalOk(v)) {
    const end = v.endsWith('\n');
    out.push(`${lead}${end ? '|' : '|-'}`);
    for (const l of (end ? v.slice(0, -1) : v).split('\n')) out.push(l ? `${pad}${l}` : '');
  } else if (Array.isArray(v)) {
    if (!v.length) return out.push(`${lead}[]`);
    if (lead.trim()) out.push(lead.trimEnd());
    const base = lead.trim() ? pad.slice(2) : pad; // listas alinhadas à chave, como o kubectl
    for (const item of v) child(item, base, out, `${base}- `);
  } else if (v && typeof v === 'object') {
    const keys = Object.keys(v);
    if (!keys.length) return out.push(`${lead}{}`);
    if (lead.trim()) out.push(lead.trimEnd());
    for (const k of keys) emit(v[k], `${pad}  `, out, `${pad}${scalar(k)}: `);
  } else out.push(`${lead}${scalar(v)}`);
}

function child(item, base, out, dash) {
  const nested = item && typeof item === 'object' && Object.keys(item).length;
  if (!nested) return emit(item, `${base}  `, out, dash);
  const sub = [];
  emit(item, `${base}  `, sub, '');
  sub[0] = dash + sub[0].slice(base.length + 2);
  out.push(...sub);
}

export function toYAML(v) {
  const out = [];
  emit(v, '', out, '');
  return `${out.join('\n')}\n`;
}
