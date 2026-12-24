// Limita quantas leituras vão ao cluster ao mesmo tempo. Com muitas listas grandes juntas, a conexão com a API cai no meio e corta todas.
const all = new Map();
/** Faz fn quando houver vaga. id: o cluster; quiet: por quanto tempo ele pode ficar mudo antes de se desistir da fila.
 *  Se ele não responde, quem espera falha junto: tentar um por um faria a pessoa esperar o tempo limite várias vezes. */
export async function lane(id, fn, { max = 4, quiet = 20_000 } = {}) {
  if (!all.has(id)) all.set(id, { busy: 0, wait: [], ok: 0 });
  const l = all.get(id);
  if (l.busy >= max) await new Promise((go, no) => l.wait.push({ go, no })); else l.busy++; // quem sai entrega a vaga ao próximo
  try { const r = await fn(); l.ok = Date.now(); return r; } catch (e) {
    if (e.status === 504 && Date.now() - l.ok > quiet) for (const w of l.wait.splice(0)) w.no(e);
    throw e;
  } finally { if (l.wait.length) l.wait.shift().go(); else if (!--l.busy) all.delete(id); }
}
