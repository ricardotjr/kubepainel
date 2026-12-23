// JSON sem perder números: inteiros além de 2^53 viram BigInt, em vez de arredondar para outro valor.
const BIG = /[:[,\s]-?\d{16,}/;
export const parse = (text) => JSON.parse(text, BIG.test(text)
  ? (_, v, { source } = {}) => (typeof v === 'number' && !Number.isSafeInteger(v) && /^-?\d+$/.test(source) ? BigInt(source) : v) : undefined);
export const stringify = (v) => JSON.stringify(v, (_, x) => (typeof x === 'bigint' ? JSON.rawJSON(String(x)) : x));
