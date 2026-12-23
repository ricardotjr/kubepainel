// Descobre contextos nos mesmos lugares que o kubie olha por padrão.
import { globSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, delimiter, join } from 'node:path';
import { kubectl } from './kubectl.mjs';

const HOME = homedir();
const PATTERNS = process.env.KUBEPAINEL_PATHS
  ? process.env.KUBEPAINEL_PATHS.split(delimiter).map((p) => p.replace(/^~(?=[\\/])/, HOME))
  : ['config', '*.yml', '*.yaml', 'configs/*.yml', 'configs/*.yaml', 'kubie/*.yml', 'kubie/*.yaml']
      .map((p) => join(HOME, '.kube', p));

const cache = new Map(); // arquivo -> { mtimeMs, entries, error }

const word = (re) => new RegExp(`(^|[^a-z])(${re})([^a-z]|$)`);
const NOT_PROD = /(^|[^a-z])(non?|nao)[-_. ]?(prod\w*|prd)/g;
const PRE = word('pre[-_. ]?(prod\\w*|prd)|pre|staging|stage|stg|homolog(acao)?|hml');
const PRE_PROD = /(^|[^a-z])pre[-_. ]?(prod\w*|prd)/g;
const PROD = word('[a-z]*prod|prd|production|producao');
const DEV = word('dev|develop(ment)?|desenv(olvimento)?|demo|teste?s?|sandbox');
function envIn(text) {
  const t = text.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(NOT_PROD, '$1dev');
  if (PROD.test(t.replace(PRE_PROD, '$1pre'))) return 'prod'; // na dúvida entre dois, vale o que pede mais cuidado
  return PRE.test(t) ? 'pre' : DEV.test(t) ? 'dev' : '';
}
/** O nome do contexto decide; o do arquivo só vale quando o contexto não diz nada. */
export const envOf = (name, file = '') => envIn(name) || envIn(file);

async function readFile(file) {
  const { mtimeMs } = statSync(file);
  const hit = cache.get(file);
  if (hit?.mtimeMs === mtimeMs) return hit;
  let out;
  try {
    // `config view` já devolve certificados e tokens omitidos.
    const { stdout } = await kubectl(['config', 'view', '--kubeconfig', file, '-o', 'json'], { timeout: 10000 });
    const cfg = JSON.parse(stdout);
    const servers = new Map((cfg.clusters ?? []).map((c) => [c.name, c.cluster?.server ?? '']));
    out = {
      mtimeMs,
      entries: (cfg.contexts ?? []).map((c) => ({
        id: `${file.replace(HOME, '~')}::${c.name}`,
        name: c.name,
        file,
        fileName: basename(file),
        server: servers.get(c.context?.cluster) ?? '',
        stamp: mtimeMs,
        namespace: c.context?.namespace ?? '',
        env: envOf(c.name, basename(file)),
      })),
    };
  } catch (e) {
    out = { mtimeMs, entries: [], error: String(e.stderr || e.message).trim().split('\n').pop() };
  }
  cache.set(file, out);
  return out;
}

export async function listContexts() {
  const files = [...new Set(PATTERNS.flatMap((p) => globSync(p)))]
    .filter((f) => basename(f) !== 'kubie.yaml').sort();
  const results = await Promise.all(files.map(async (f) => {
    try { return [f, await readFile(f)]; } catch { return [f, { entries: [] }]; }
  }));
  return {
    contexts: results.flatMap(([, r]) => r.entries),
    invalid: results.filter(([, r]) => r.error).map(([f, r]) => ({ file: basename(f), error: r.error })),
  };
}

export async function findContext(id) {
  const ctx = (await listContexts()).contexts.find((c) => c.id === id);
  if (!ctx) throw Object.assign(new Error('Contexto não encontrado. O arquivo ainda está em ~/.kube?'), { status: 404 });
  return ctx;
}

/** O contexto como está agora; recusa se o mesmo nome passou a apontar para outro cluster. */
export async function sameCluster(ctx) {
  const now = await findContext(ctx.id);
  if (now.server !== ctx.server) throw Object.assign(new Error(`O kubeconfig mudou: "${ctx.name}" agora aponta para ${now.server || 'nenhum cluster'}, e antes era ${ctx.server}. Nada foi feito.`), { status: 409 });
  return now;
}
