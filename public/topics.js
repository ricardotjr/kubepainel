// Tipos de análise que se pode pedir à IA: nome, o que responde e quais partes já vêm marcadas. A instrução de cada um fica em lib/prompts.mjs.
const PODS = new Set(['pods', 'deployments', 'statefulsets', 'daemonsets', 'replicasets', 'replicationcontrollers', 'jobs', 'cronjobs', 'services']);
export const hasPods = (ref) => PODS.has(ref.resource) && /^(v1|apps\/|batch\/)/.test(ref.gv);
const isNode = (ref) => ref.gv === 'v1' && ref.resource === 'nodes';

/** parts: as que vêm marcadas; sem isso, todas. where: 'area' (namespace ou cluster), 'pods' (o que tem pods), 'node' ou 'outro'. */
export const TOPICS = [
  { id: 'geral', title: 'Revisão geral', what: 'O que está falhando, o que é arriscado e o que melhorar.', where: ['area', 'pods', 'node', 'outro'] },
  { id: 'desempenho', title: 'Consumo e tamanho', what: 'Se requests, limits e réplicas combinam com o uso de CPU e memória.', where: ['area', 'pods', 'node'], parts: ['workloads', 'consumo', 'regras', 'manifesto', 'ligados', 'pods', 'eventos'] },
  { id: 'seguranca', title: 'Segurança', what: 'Privilégios, permissões na API, exposição na rede e credenciais fora de Secret.', where: ['area', 'pods', 'outro'], parts: ['workloads', 'acesso', 'rede', 'manifesto', 'ligados'] },
  { id: 'confiabilidade', title: 'Confiabilidade', what: 'Se aguenta queda de pod, manutenção de nó e troca de versão.', where: ['area', 'pods'], parts: ['workloads', 'problemas', 'regras', 'rede', 'manifesto', 'ligados', 'pods', 'eventos'] },
  { id: 'logs', title: 'Erros no log', what: 'Quais erros se repetem, qual causa os outros e onde está o problema.', where: ['pods'], parts: ['log', 'pods', 'eventos', 'manifesto'] },
  { id: 'livre', title: 'Pergunta livre', what: 'Só a resposta para o que você perguntar.', where: ['area', 'pods', 'node', 'outro'], ask: true },
];
/** ref: o componente, ou nulo para o namespace ou o cluster. */
export const topicsFor = (ref) => { const kind = !ref ? 'area' : hasPods(ref) ? 'pods' : isNode(ref) ? 'node' : 'outro'; return TOPICS.filter((t) => t.where.includes(kind)); };
export const startsOn = (topic, part) => !topic.parts || topic.parts.includes(part);
