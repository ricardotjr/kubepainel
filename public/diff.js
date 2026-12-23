// Diferença entre dois textos, linha a linha.
const split = (t) => (t ? t.replace(/\n$/, '').split('\n') : []);

/** [[sinal, linha]] com sinal ' ', '-' ou '+'. */
export function diffLines(before, after) {
  const a = split(before), b = split(after);
  let s = 0, e = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  while (e < a.length - s && e < b.length - s && a[a.length - 1 - e] === b[b.length - 1 - e]) e++;
  const x = a.slice(s, a.length - e), y = b.slice(s, b.length - e), mid = [];
  if (x.length * y.length > 4e6) mid.push(...x.map((l) => ['-', l]), ...y.map((l) => ['+', l])); // grande demais: troca o trecho todo
  else {
    const w = y.length + 1, t = new Uint32Array((x.length + 1) * w); // maior sequência comum
    for (let i = x.length - 1; i >= 0; i--) for (let j = y.length - 1; j >= 0; j--) t[i * w + j] = x[i] === y[j] ? t[(i + 1) * w + j + 1] + 1 : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
    let i = 0, j = 0;
    while (i < x.length || j < y.length) {
      if (i < x.length && j < y.length && x[i] === y[j]) { mid.push([' ', x[i]]); i++; j++; }
      else if (i < x.length && (j >= y.length || t[(i + 1) * w + j] >= t[i * w + j + 1])) mid.push(['-', x[i++]]);
      else mid.push(['+', y[j++]]);
    }
  }
  return [...a.slice(0, s).map((l) => [' ', l]), ...mid, ...a.slice(a.length - e).map((l) => [' ', l])];
}

/** Só o que mudou, com `around` linhas em volta; ['…', n] marca n linhas iguais puladas. */
export function changes(before, after, around = 3) {
  const all = diffLines(before, after), keep = new Set();
  all.forEach(([sign], i) => { if (sign !== ' ') for (let k = i - around; k <= i + around; k++) keep.add(k); });
  const out = [];
  let skipped = 0;
  all.forEach((l, i) => {
    if (!keep.has(i)) { skipped++; return; }
    if (skipped) { out.push(['…', skipped]); skipped = 0; }
    out.push(l);
  });
  if (skipped) out.push(['…', skipped]);
  return out;
}
