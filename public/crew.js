// Orquestrador: um modelo divide a pergunta, cada um da equipe faz uma parte e o primeiro junta tudo. Aqui fica o que não depende da tela.
import { resolve, same, signed } from './talk.js';
import { TOPICS } from './topics.js';

export const CREW = 'orquestrador';
/** Tarefas por pergunta, modelos na equipe, e quanto de cada parte dos dados quem coordena vê para dividir. */
export const TASKS = 4, TEAM = 6, PEEK = 1200;
const unique = (l) => l.filter((a, i) => l.findIndex((b) => same(a, b)) === i);

/** O orquestrador como um item da lista de modelos, ou null se não houver dois modelos para trabalhar.
 *  saved: { chief, team } escolhidos pela pessoa; sem isso, todos os agentes ativos, coordenados por `lead`. */
export function crewOf(active, saved, lead) {
  const pick = (l) => l.flatMap((t) => resolve([t], active).map((a) => ({ ...a, good: t.good ?? '' })));
  const chosen = pick(saved?.team ?? []), team = unique(chosen.length ? chosen : pick(active.map(({ id }) => ({ id })))).slice(0, TEAM);
  const chief = resolve(saved?.chief ? [saved.chief] : [], active)[0] ?? lead, members = chief ? unique([chief, ...team]) : [];
  if (members.length < 2) return null;
  const home = members.every((a) => a.local);
  return { id: CREW, name: 'Orquestrador', model: '', note: `${members.length} modelos`, chief, team, members, home, local: home };
}
/** Endereços de fora deste computador que recebem os dados quando este item responde. */
export const outside = (a) => [...new Set((a.members ?? [a]).filter((m) => !m.local).map((m) => m.host))];

/** O que a pessoa quer, em uma frase, para quem divide e para quem junta. */
export function goal({ mode, question }) {
  const t = TOPICS.find((x) => x.id === mode && !x.ask);
  return [mode === 'analisar' ? 'Descobrir a causa mais provável do incidente, como confirmar e como resolver.' : t ? `${t.title}: ${t.what}` : '', question].filter(Boolean).join('\n\n').slice(0, 4000);
}
/** Separa o texto conferido nas partes que têm título. Sem títulos, como em um incidente, tudo é começo, e vai para todos. */
export function sections(text) {
  const [head, ...rest] = text.split(/^===== (.+) =====$/m), parts = [];
  for (let i = 0; i < rest.length; i += 2) parts.push({ title: rest[i], text: rest[i + 1].trim() });
  return { head: head.trim(), parts };
}
const cut = (text, max) => (text.length > max ? `${text.slice(0, max)}\n(continua)` : text);
/** Para dividir, basta saber quem há, o que há e como cada parte começa. */
export function planText({ team }, { head, parts }, past) {
  return ['===== Equipe =====', ...team.map((a, i) => `${i + 1}. ${signed(a)}${a.good ? `. Bom em: ${a.good}` : ''}`),
    '\n===== Começo dos dados, que todos recebem =====', cut(head, PEEK * 5),
    ...(parts.length ? ['\n===== Partes dos dados =====', ...parts.map((p, i) => `--- Parte ${i + 1}: ${p.title}, ${p.text.length} caracteres ---\n${cut(p.text, PEEK)}`)] : []), ...past].join('\n');
}
/** Lê a divisão: [{ who, task, parts }]. Vazia quando quem coordena prefere responder sozinho; null quando não dá para entender. */
export function readPlan(reply, { team }, { parts }) {
  let plan;
  try { plan = JSON.parse(reply.slice(reply.indexOf('{'), reply.lastIndexOf('}') + 1)); } catch { return null; }
  if (!Array.isArray(plan?.tarefas)) return null;
  const steps = plan.tarefas.flatMap((t) => {
    const who = team[Number(t?.quem) - 1], task = typeof t?.tarefa === 'string' ? t.tarefa.replace(/\s+/g, ' ').trim().slice(0, 600) : '';
    const wants = (Array.isArray(t?.partes) ? t.partes : []).map((n) => Number(n) - 1).filter((n) => parts[n]);
    return who && task ? [{ who, task, parts: wants.length ? [...new Set(wants)].sort((a, b) => a - b) : parts.map((_, n) => n) }] : [];
  });
  return steps.length || !plan.tarefas.length ? steps.slice(0, TASKS) : null;
}
/** O que vai para quem faz uma tarefa: só as partes dela, e o nome das que ficaram de fora. */
export function taskText({ head, parts }, picks) {
  const left = parts.filter((_, n) => !picks.includes(n)).map((p) => p.title);
  return [head, ...(left.length ? [`\nPartes que existem e não foram enviadas a você: ${left.join(', ')}.`] : []), ...picks.flatMap((n) => ['', `===== ${parts[n].title} =====`, parts[n].text])].join('\n');
}
/** O que vai para quem junta: os dados inteiros e o que cada um respondeu. past(room): a conversa anterior que couber. */
export function joinText(data, steps, past, max) {
  const done = steps.map((s, i) => `\n===== Tarefa ${i + 1}, feita por ${signed(s.agent)} =====\nTarefa: ${s.task}\n\n${s.reply ? s.reply.text : `Não foi feita. ${s.error ?? ''}`.trim()}`).join('\n');
  const room = max - done.length, kept = data.length > room ? `${data.slice(0, Math.max(0, room - 60))}\n(os dados foram cortados aqui por falta de espaço)` : data;
  return [kept, ...past(room - kept.length), done].join('\n');
}
