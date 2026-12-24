// A conversa com a IA como dados: quem responde e o que cada modelo recebe. Sem tela, para o servidor e os testes usarem.

/** No Ollama, um modelo com final cloud roda fora, mesmo com o endereço sendo deste computador. */
export const remote = (model) => /cloud$/i.test(model);
/** O agente com outro modelo dele. `home`: o serviço roda neste computador. */
export const withModel = (a, model) => ({ ...a, model, local: !!a.home && !remote(model) });
export const same = (a, b) => a.id === b.id && a.model === b.model;
/** Escolhas ({ id, model }) que ainda valem, já como agentes. Quem foi removido ou desativado sai. O mesmo agente pode estar em `active` uma vez por modelo. */
export const resolve = (picks, active) => (picks ?? []).flatMap(({ id, model }) => active.filter((a) => a.id === id).slice(0, 1).map((a) => withModel(a, model || a.model)));
/** Quem responde quando ninguém escolheu: o padrão, ou o primeiro da lista, que é o Orquestrador quando ele existe. */
export const standard = (active, def) => resolve(def ? [def] : [], active)[0] ?? active[0];
/** Quem respondeu a última pergunta, para uma conversa reaberta continuar com o mesmo modelo. */
export const lastPicks = (turns) => (turns.at(-1)?.answers ?? []).filter((a) => !a.check).map(({ agent: { id, model } }) => ({ id, model }));

export const replies = (t) => t.answers.filter((a) => a.reply && !a.check);
/** O mesmo agente pode responder com dois modelos: o nome sozinho não diz quem falou. */
export const signed = ({ name, model }) => (model ? `${name} (${model})` : name);
/** A conversa até aqui, para o modelo `me`. Onde ele não respondeu, vão as respostas dos outros: trocar de modelo não perde o contexto. room: quantos caracteres cabem. */
export function history(turns, me, room) {
  const past = [];
  for (const t of [...turns].reverse()) {
    const all = replies(t), own = all.find((r) => same(r.agent, me)), said = own ? [own] : all;
    if (!said.length) continue;
    const part = [`\n===== Pergunta anterior =====\n${t.question || t.ask}`, ...said.map((r) => `\n===== ${r === own ? 'A sua resposta' : `Resposta de ${signed(r.agent)}`} =====\n${r.reply.text}`)].join('\n');
    if (part.length > room) { past.unshift('\n(o começo da conversa não coube aqui)'); break; }
    room -= part.length; past.unshift(part);
  }
  return past;
}
