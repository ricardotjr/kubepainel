// Conversa com as APIs de IA. Não guarda nada: recebe o agente pronto, com endereço, modelo e chave.
import './certs.mjs';
import { remote } from '../public/talk.js';

const ANALYZE_MS = 280_000, LIST_MS = 20_000, MAX_REPLY = 5_000_000, MAX_TOKENS = 16_000;
const fail = (message, status = 502) => Object.assign(new Error(message), { status });

/** api: o formato que o provedor fala. `chat` é o /chat/completions da OpenAI, que quase todos imitam. */
export const PROVIDERS = {
  anthropic: { label: 'Claude (Anthropic)', short: 'Claude', api: 'anthropic', url: 'https://api.anthropic.com', model: 'claude-opus-5-6', env: 'ANTHROPIC_API_KEY', keys: 'https://platform.claude.com/settings/keys' },
  openai: { label: 'OpenAI (ChatGPT)', short: 'OpenAI', api: 'openai', url: 'https://api.openai.com/v1', env: 'OPENAI_API_KEY', keys: 'https://platform.openai.com/api-keys', tip: 'A assinatura do ChatGPT não inclui a API: crie uma chave na plataforma da OpenAI, que cobra por uso.' },
  gemini: { label: 'Google Gemini', short: 'Gemini', api: 'gemini', url: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-pro-latest', env: 'GEMINI_API_KEY', keys: 'https://aistudio.google.com/apikey', tip: 'No plano gratuito, o Google pode usar o que você envia para melhorar os produtos dele.' },
  azure: { label: 'Azure OpenAI', short: 'Azure', api: 'openai', example: 'https://SEU-RECURSO.openai.azure.com/openai/v1', env: 'AZURE_OPENAI_API_KEY', header: 'api-key', noList: true, tip: 'Em Modelo, use o nome da implantação (deployment) criada no Azure.' },
  litellm: { label: 'LiteLLM', short: 'LiteLLM', api: 'chat', example: 'https://litellm.suaempresa.com/v1', env: 'LITELLM_API_KEY', tip: 'Um só endereço para os modelos que a empresa liberou.' },
  openrouter: { label: 'OpenRouter', short: 'OpenRouter', api: 'chat', url: 'https://openrouter.ai/api/v1', env: 'OPENROUTER_API_KEY', keys: 'https://openrouter.ai/settings/keys' },
  mistral: { label: 'Mistral', short: 'Mistral', api: 'chat', url: 'https://api.mistral.ai/v1', env: 'MISTRAL_API_KEY', keys: 'https://console.mistral.ai/api-keys' },
  groq: { label: 'Groq', short: 'Groq', api: 'chat', url: 'https://api.groq.com/openai/v1', env: 'GROQ_API_KEY', keys: 'https://console.groq.com/keys' },
  deepseek: { label: 'DeepSeek', short: 'DeepSeek', api: 'chat', url: 'https://api.deepseek.com', env: 'DEEPSEEK_API_KEY', keys: 'https://platform.deepseek.com/api_keys' },
  xai: { label: 'xAI (Grok)', short: 'Grok', api: 'chat', url: 'https://api.x.ai/v1', env: 'XAI_API_KEY', keys: 'https://console.x.ai' },
  ollama: { label: 'Ollama (neste computador)', short: 'Ollama', api: 'chat', url: 'http://127.0.0.1:11434/v1', noKey: true, tip: 'O modelo roda na sua máquina, então nada sai dela, menos nos modelos com final cloud. O Ollama precisa estar aberto.' },
  lmstudio: { label: 'LM Studio (neste computador)', short: 'LM Studio', api: 'chat', url: 'http://127.0.0.1:1234/v1', noKey: true, tip: 'O modelo roda na sua máquina, então nada sai dela. Ligue o servidor local no LM Studio.' },
  other: { label: 'Outro compatível com OpenAI', short: 'IA', api: 'chat', example: 'https://ia.suaempresa.com/v1', tip: 'Qualquer serviço que atenda em /chat/completions.' },
};

export const isLocal = (url) => { const { hostname: n } = new URL(url); return n === 'localhost' || n === '[::1]' || /^127(\.\d+){3}$/.test(n); };

/** O serviço roda nesta máquina? Um 127.0.0.1 qualquer pode ser um port-forward para um serviço que repassa para fora. */
export const atHome = (a) => !!PROVIDERS[a.provider].noKey && isLocal(a.url);
/** Os dados ficam nesta máquina? */
export const stays = (a) => atHome(a) && !remote(a.model);

/** Confere o endereço e tira o que costuma vir colado a mais. */
export function cleanUrl(text, api) {
  let u;
  try { u = new URL(String(text ?? '').trim()); } catch { throw fail('Endereço inválido. Ele começa com https://', 400); }
  if (u.username || u.password || u.search || u.hash) throw fail('O endereço não pode ter senha nem parâmetros. A chave vai no campo próprio.', 400);
  if (u.protocol !== 'https:' && !(u.protocol === 'http:' && isLocal(u.href))) throw fail('Use um endereço https://. Sem ele, a chave e os dados iriam abertos pela rede; http:// só vale para este computador.', 400);
  let path = u.pathname.replace(/\/+$/, '').replace(/\/(chat\/completions|responses|messages|models|interactions)$/, '');
  if (api === 'anthropic') path = path.replace(/\/v1$/, '');
  return u.origin + path;
}

// ---------- pedido ----------
const reason = (j) => {
  const e = Array.isArray(j) ? j[0] : j, m = e?.error?.message ?? (typeof e?.error === 'string' ? e.error : undefined) ?? e?.message ?? e?.detail;
  return typeof m === 'string' ? m : m ? JSON.stringify(m) : '';
};
function explain(status, j, a) {
  const said = reason(j).replace(/\s+/g, ' ').slice(0, 300), tail = said ? ` Resposta: ${said}` : '', err = Array.isArray(j) ? j[0]?.error : j?.error;
  if (status === 401 || status === 403 || /API_KEY_INVALID/.test(JSON.stringify(err?.details ?? ''))) return `A chave foi recusada ou não tem permissão.${tail}`;
  if (status === 404) return `Não encontrei este modelo ou endereço.${tail}`;
  if (status === 402 || err?.code === 'insufficient_quota') return `A conta está sem saldo ou sem plano para a API.${tail}`;
  if (status === 413) return `O texto é grande demais para este modelo.${tail}`;
  if (status === 429) return `O limite de uso foi atingido. Tente daqui a pouco.${tail}`;
  if (status >= 500) return `O provedor está com problema agora (erro ${status}). Tente daqui a pouco.${tail}`;
  return `O provedor recusou o pedido (erro ${status}).${tail}`;
}
const NET = { ENOTFOUND: 'o nome não existe', EAI_AGAIN: 'o DNS não respondeu', ECONNREFUSED: 'nada atende neste endereço', ECONNRESET: 'a conexão caiu', ETIMEDOUT: 'não houve resposta', UND_ERR_CONNECT_TIMEOUT: 'não houve resposta', UND_ERR_SOCKET: 'a conexão caiu', ERR_SSL_WRONG_VERSION_NUMBER: 'o serviço não atende em https' };
const why = (e) => { const c = e.cause?.code ?? e.cause?.errors?.[0]?.code ?? ''; return NET[c] ?? (/CERT|SIGNED|ISSUER/.test(c) ? 'o certificado não é reconhecido (proxy da empresa?)' : e.cause?.message ?? e.message); };

function auth(a) {
  const { api, header } = PROVIDERS[a.provider];
  if (api === 'anthropic') return { 'anthropic-version': '2026-10-21', ...(a.key && { 'x-api-key': a.key }) };
  if (api === 'gemini') return { 'api-revision': '2026-05-20', ...(a.key && { 'x-goog-api-key': a.key }) };
  return !a.key ? {} : header ? { [header]: a.key } : { authorization: `Bearer ${a.key}` };
}
const pause = (ms, signal) => new Promise((ok, no) => {
  const t = setTimeout(done, ms);
  function done() { signal.removeEventListener('abort', stop); ok(); }
  function stop() { clearTimeout(t); no(signal.reason); }
  signal.addEventListener('abort', stop, { once: true });
});

async function call(a, path, { body, headers, signal, ms }) {
  const host = new URL(a.url).host, limit = AbortSignal.timeout(ms), both = signal ? AbortSignal.any([signal, limit]) : limit;
  try {
    for (let again = true; ; again = false) {
      // Um redirecionamento levaria a chave e os dados para outro endereço.
      const res = await fetch(a.url + path, { method: body ? 'POST' : 'GET', redirect: 'manual', signal: both, body: body && JSON.stringify(body), headers: { accept: 'application/json', ...(body && { 'content-type': 'application/json' }), ...auth(a), ...headers } });
      if (res.status >= 300 && res.status < 400) throw fail(`${host} respondeu com um redirecionamento, talvez para uma tela de login. Confira o endereço.`);
      const chunks = [];
      let size = 0, j;
      for await (const c of res.body ?? []) { chunks.push(c); size += c.length; if (size > MAX_REPLY) throw fail(`${host} mandou uma resposta grande demais.`); }
      try { j = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { /* tratado abaixo */ }
      if (res.ok) { if (j && typeof j === 'object') return j; throw fail(`${host} não respondeu como uma API de IA. Confira o endereço.`); }
      const wait = Number(res.headers.get('retry-after') ?? 2);
      if (again && [429, 500, 502, 503, 529].includes(res.status) && (j?.error?.code !== 'insufficient_quota') && wait <= 15) { await pause(wait * 1000, both); continue; }
      throw Object.assign(fail(explain(res.status, j, a)), { from: res.status });
    }
  } catch (e) {
    if (e.status) throw e;
    if (signal?.aborted) throw fail('Cancelado.', 499);
    if (limit.aborted) throw fail(`${host} não terminou em ${Math.round(ms / 1000)} segundos.`, 504);
    throw fail(`Não consegui falar com ${host}: ${why(e)}.`);
  }
}

// ---------- cada formato ----------
const texts = (blocks, type = 'text') => (blocks ?? []).filter((b) => b?.type === type).map((b) => b.text ?? '').join('');
// Modelos que decidem sozinhos quanto pensar; nos anteriores estes campos dão erro.
const ADAPTIVE = /^claude-(fable|mythos|opus-(4-[6-9]|[5-9])|sonnet-(4-6|[5-9])|haiku-[5-9])/;
// Logs podem parecer ataque para os filtros destes modelos: se um recusar, a própria Anthropic responde com outro.
const FALLBACK = /^claude-(fable-5-[12]|opus-5(-[56])?|sonnet-5-[56])$/;

const APIS = {
  async anthropic(a, { system, text }, signal) {
    const body = { model: a.model, max_tokens: MAX_TOKENS, system, messages: [{ role: 'user', content: text }], ...(ADAPTIVE.test(a.model) && { thinking: { type: 'adaptive' }, output_config: { effort: 'medium' } }) };
    const send = (extra, headers) => call(a, '/v1/messages', { body: { ...body, ...extra }, headers, signal, ms: ANALYZE_MS });
    const j = FALLBACK.test(a.model) && new URL(a.url).host === 'api.anthropic.com'
      ? await send({ fallbacks: 'default' }, { 'anthropic-beta': 'server-side-fallback-2026-07-01' }).catch((e) => { if (e.from === 400) return send(); throw e; }) // conta sem esse recurso
      : await send();
    if (j.stop_reason === 'refusal') throw fail(`O modelo se recusou a analisar este texto${j.stop_details?.category ? ` (${j.stop_details.category})` : ''}. Tente enviar menos do log.`);
    const u = j.usage ?? {};
    return { text: texts(j.content), cut: j.stop_reason === 'max_tokens', model: j.model, in: (u.input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), out: u.output_tokens };
  },
  async openai(a, { system, text }, signal) {
    const j = await call(a, '/responses', { body: { model: a.model, instructions: system, input: text, max_output_tokens: MAX_TOKENS, store: false }, signal, ms: ANALYZE_MS });
    const parts = (j.output ?? []).filter((o) => o.type === 'message').flatMap((o) => o.content ?? []), no = parts.find((p) => p.type === 'refusal'), stopped = j.incomplete_details?.reason;
    if (j.status === 'failed') throw fail(`O provedor não conseguiu responder. ${reason(j)}`);
    if (no || stopped === 'content_filter') throw fail(`O modelo se recusou a analisar este texto. ${no?.refusal ?? ''}`.trim());
    return { text: texts(parts, 'output_text'), cut: j.status === 'incomplete', model: j.model, in: j.usage?.input_tokens, out: j.usage?.output_tokens };
  },
  async gemini(a, { system, text }, signal) {
    const j = await call(a, '/interactions', { body: { model: a.model, system_instruction: system, input: text, generation_config: { max_output_tokens: MAX_TOKENS }, store: false }, signal, ms: ANALYZE_MS });
    if (['failed', 'cancelled'].includes(j.status)) throw fail(`O provedor não conseguiu responder. ${j.errors?.[0]?.message ?? ''}`.trim());
    const u = j.usage ?? {};
    return { text: (j.steps ?? []).filter((s) => s.type === 'model_output').map((s) => texts(s.content)).join('\n'), cut: j.status !== 'completed', model: j.model, in: u.total_input_tokens, out: (u.total_output_tokens ?? 0) + (u.total_thought_tokens ?? 0) };
  },
  async chat(a, { system, text }, signal) {
    const j = await call(a, '/chat/completions', { body: { model: a.model, messages: [{ role: 'system', content: system }, { role: 'user', content: text }], stream: false }, signal, ms: ANALYZE_MS });
    const c = j.choices?.[0], m = c?.message ?? {};
    if (!c) throw fail(`O provedor não mandou resposta. ${reason(j)}`.trim());
    if (m.refusal || c.finish_reason === 'content_filter') throw fail(`O modelo se recusou a analisar este texto. ${m.refusal ?? ''}`.trim());
    const said = Array.isArray(m.content) ? texts(m.content) : m.content ?? '';
    return { text: said.replace(/^\s*<think>[\s\S]*?<\/think>/, ''), cut: c.finish_reason === 'length', model: j.model, in: j.usage?.prompt_tokens, out: j.usage?.completion_tokens };
  },
};

/** Nenhuma mensagem de erro leva a chave, venha ela do provedor ou do próprio Node. */
const quiet = (fn) => async (agent, ...rest) => {
  try { return await fn(agent, ...rest); } catch (e) { if (agent.key) e.message = e.message.replaceAll(agent.key, '[chave]'); throw e; }
};
/** { text, cut, model, in, out, ms }: `cut` quando a resposta bateu no limite de tamanho. */
export const complete = quiet(async (agent, message, signal) => {
  const at = Date.now(), r = await APIS[PROVIDERS[agent.provider].api](agent, message, signal), text = r.text.trim();
  if (!text) throw fail(r.cut ? 'O modelo gastou todo o limite pensando e não respondeu. Tente outro modelo.' : 'O modelo devolveu uma resposta vazia.');
  return { ...r, text, ms: Date.now() - at };
});

// Modelos que não conversam por texto só atrapalham a escolha.
const NOT_TEXT = /embed|whisper|tts|dall-e|image|imagen|audio|realtime|moderation|transcri|speech|sora|veo|video|live|rerank|ocr|guard|omni-flash|genie|robotics|computer-use|aqa|lyria/i;
export const models = quiet(async (agent, signal) => {
  const { api, noList } = PROVIDERS[agent.provider];
  if (noList) throw fail('Este provedor não lista o que você implantou. Digite o nome.', 400);
  const j = await call(agent, { anthropic: '/v1/models?limit=1000', gemini: '/models?pageSize=1000' }[api] ?? '/models', { signal, ms: LIST_MS });
  const list = api === 'gemini' ? (j.models ?? []).filter((m) => (m.supportedGenerationMethods ?? ['generateContent']).includes('generateContent')).map((m) => String(m.name).replace(/^models\//, ''))
    : (Array.isArray(j) ? j : j.data ?? []).map((m) => m?.id);
  return [...new Set(list)].filter((id) => typeof id === 'string' && id && !NOT_TEXT.test(id)).slice(0, 1000);
});
