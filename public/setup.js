// Primeira abertura em uma máquina sem kubectl: mostra a instalação que o servidor já começou.
import { api, copy, h, post, toast } from './ui.js';

const mb = (n) => Math.round(n / 1e6);
/** Volta quando houver um kubectl para usar. Enquanto isso, desenha o andamento em `box`. */
export async function waitKubectl(box) {
  let drawn = '', bar, amount;
  for (;;) {
    let s;
    try { s = await api('kubectl'); } catch { return; } // servidor antigo ou fora do ar: quem vier depois explica
    if (s.ready) { if (drawn) toast('kubectl instalado'); return; }
    if (drawn !== (s.error || 'andamento')) {
      drawn = s.error || 'andamento';
      bar = h('progress', { ariaLabel: 'Download do kubectl' }); amount = h('div.dim');
      const again = h('button.primary', { type: 'button', onclick: () => { again.disabled = true; post('kubectl/install', {}).catch((e) => toast(e.message)).finally(() => { drawn = ''; }); } }, 'Tentar de novo');
      box.replaceChildren(h('section.setup', null, ...(s.error
        ? [h('h2', null, 'Falta o kubectl'), h('p', { role: 'alert' }, s.error), h('div.chips', null, again),
          s.manual && h('p.dim', null, 'Se preferir, instale você mesmo. A tela continua sozinha quando ele aparecer:'),
          s.manual && h('div.code', null, h('pre', null, s.manual), h('button', { type: 'button', onclick: () => copy(s.manual) }, 'Copiar'))]
        : [h('h2', null, 'Instalando o kubectl'), h('p', { role: 'status' }, `O kubepainel precisa do kubectl, e esta máquina não tem. Estou baixando a versão oficial ${s.version} de ${s.from}. Isso acontece uma vez só.`),
          bar, amount, h('p.dim', null, `Ele fica em ${s.to}.`)]).filter(Boolean)));
    }
    if (s.total) { bar.max = s.total; bar.value = s.got; amount.textContent = s.got < s.total ? `${mb(s.got)} de ${mb(s.total)} MB` : 'Conferindo o arquivo…'; }
    await new Promise((ok) => setTimeout(ok, s.error ? 2000 : 400));
  }
}
