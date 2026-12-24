// Tipos de análise que se pode pedir à IA: nome, o que responde e quais partes já vêm marcadas. A instrução de cada um fica em lib/prompts.mjs.
const PODS = new Set(['pods', 'deployments', 'statefulsets', 'daemonsets', 'replicasets', 'replicationcontrollers', 'jobs', 'cronjobs', 'services']);
export const hasPods = (ref) => PODS.has(ref.resource) && /^(v1|apps\/|batch\/)/.test(ref.gv);
const isNode = (ref) => ref.gv === 'v1' && ref.resource === 'nodes';

/** parts: as que vêm marcadas; sem isso, todas. where: 'area' (namespace ou cluster), 'pods' (o que tem pods), 'node' ou 'outro'. */
export const TOPICS = [
  { id: 'geral', title: 'Revisão geral', what: 'O que está falhando, o que é arriscado e o que melhorar.', where: ['area', 'pods', 'node', 'outro'] },
  { id: 'desempenho', title: 'Consumo e tamanho', what: 'Se requests, limits e réplicas combinam com o uso de CPU e memória.', where: ['area', 'pods', 'node'], parts: ['tamanho', 'consumo', 'regras', 'manifesto', 'ligados', 'pods', 'eventos'] },
  { id: 'seguranca', title: 'Segurança', what: 'Privilégios, permissões na API, exposição na rede e credenciais fora de Secret.', where: ['area', 'pods', 'outro'], parts: ['workloads', 'acesso', 'rede', 'manifesto', 'ligados'] },
  { id: 'confiabilidade', title: 'Confiabilidade', what: 'Se aguenta queda de pod, manutenção de nó e troca de versão.', where: ['area', 'pods'], parts: ['workloads', 'problemas', 'regras', 'rede', 'manifesto', 'ligados', 'pods', 'eventos'] },
  { id: 'logs', title: 'Erros no log', what: 'Quais erros se repetem, qual causa os outros e onde está o problema.', where: ['pods'], parts: ['log', 'pods', 'eventos', 'manifesto'] },
  { id: 'livre', title: 'Pergunta livre', what: 'Só a resposta para o que você perguntar.', where: ['area', 'pods', 'node', 'outro'], ask: true },
];
/** ref: o componente, ou nulo para o namespace ou o cluster. */
export const topicsFor = (ref) => { const kind = !ref ? 'area' : hasPods(ref) ? 'pods' : isNode(ref) ? 'node' : 'outro'; return TOPICS.filter((t) => t.where.includes(kind)); };
export const startsOn = (topic, part) => !topic.parts || topic.parts.includes(part);

/** A pergunta pede o cluster todo, com todas as letras. */
export const wantsAll = (question) => /\b(?:todos(?: os)?|demais|outros) namespaces\b|\bcluster (?:todo|inteiro)\b|\btodo o cluster\b/i.test(question);
const EXCEPT = /^(?:menos|exceto|salvo|tirando|sem|ignor\p{L}*|desconsider\p{L}*)$/u, GLUE = new Set('o os a as e ou em no nos na nas do dos da de contar olhar considerar namespace namespaces chamado'.split(' '));
const NOT_NAME = new Set('que com tem todo todos inteiro mais atual selecionado'.split(' '));
/** Namespaces citados em uma pergunta, na ordem. "Menos o kube-system" não conta como citação. names: os que se conhece; all: se são todos.
 *  Quem não pode listar os namespaces cita o seu como "namespace loja". */
export function spacesIn(question, names, all = true) {
  const text = question.toLowerCase(), known = new Set(names), found = new Set();
  if (wantsAll(question)) return [];
  let skip = false, after = false; // depois de "menos"; depois de "namespace"
  for (const word of (text.match(/[\p{L}\d-]+/gu) ?? []).map((w) => w.replace(/^-+|-+$/g, ''))) {
    if (known.has(word) || (!all && after && /^[a-z0-9-]+$/.test(word) && !GLUE.has(word) && !NOT_NAME.has(word))) { if (!skip) found.add(word); after = false; continue; }
    if (EXCEPT.test(word)) skip = true; else if (!GLUE.has(word)) skip = false;
    after = /^namespaces?$/.test(word) || (after && GLUE.has(word));
  }
  return [...found];
}
/** Junta a coleta de vários namespaces em uma só. got: [{ ns, survey }], ou { ns, error } do que não deu para ler. */
export function joinSurveys(got) {
  const parts = new Map(), notes = new Map();
  for (const { ns, survey, error } of got) {
    for (const n of error ? [error] : survey.notes) notes.set(n, [...(notes.get(n) ?? []), ns]);
    for (const p of survey?.parts ?? []) parts.set(p.id, { ...p, text: `${parts.has(p.id) ? `${parts.get(p.id).text}\n\n` : ''}--- namespace ${ns} ---\n${p.text}` });
  }
  return { at: got.find((g) => g.survey).survey.at, measured: got.some((g) => g.survey?.measured), parts: [...parts.values()], notes: [...notes].map(([n, on]) => (on.length === got.length ? n : `${on.join(', ')}: ${n}`)) };
}
