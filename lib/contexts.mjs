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

export function envOf(text) {
  const t = text.toLowerCase();
  if (/pre-?prod|staging|stg|homolog|\bhml\b/.test(t)) return 'pre';
  if (/(^|[^a-z])(prod|prd|production)([^a-z]|$)/.test(t)) return 'prod';
  if (/(^|[^a-z])(dev|demo|teste?s?|sandbox)([^a-z]|$)/.test(t)) return 'dev';
  return '';
}

async function readFile(file) {
  const { mtimeMs } = statSync(file);
  const hit = cache.get(file);
  if (hit?.mtimeMs === mtimeMs) return hit;
  let out;
  try {
    // `config view` já devolve certificados e tokens omitidos.
    const { stdout } = await kubectl(['config', 'view', '--kubeconfig', file, '-o', 'json'], { timeout: 10000 });
    const cfg = JSON.parse(stdout);
    out = {
      mtimeMs,
      entries: (cfg.contexts ?? []).map((c) => ({
        id: `${file.replace(HOME, '~')}::${c.name}`,
        name: c.name,
        file,
        fileName: basename(file),
        namespace: c.context?.namespace ?? '',
        env: envOf(`${c.name} ${basename(file)}`),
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
