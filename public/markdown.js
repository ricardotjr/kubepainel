// Lê o Markdown simples que os agentes de IA devolvem. Só separa em partes; quem desenha usa texto puro, sem HTML nem links.
/** [{ type: 'h' | 'p' | 'li' | 'code', text, depth?, num? }] */
export function blocks(source) {
  const out = [], lines = source.replace(/\r\n?/g, '\n').split('\n');
  let open = false; // o último parágrafo ou item continua na linha seguinte
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i], fence = /^(\s*)(`{3,}|~{3,})/.exec(l);
    let m;
    if (fence) {
      const code = [];
      while (++i < lines.length && !lines[i].trim().startsWith(fence[2])) code.push(lines[i].startsWith(fence[1]) ? lines[i].slice(fence[1].length) : lines[i].trimStart());
      out.push({ type: 'code', text: code.join('\n') }); open = false;
    } else if (!l.trim() || /^\s*([-*_])(\s*\1){2,}\s*$/.test(l)) open = false;
    else if ((m = /^\s*#{1,6}\s+(.*?)\s*#*$/.exec(l))) { out.push({ type: 'h', text: m[1] }); open = false; }
    else if ((m = /^(\s*)(?:[-*+•]|(\d+)[.)])\s+(.*)$/.exec(l))) {
      out.push({ type: 'li', text: m[3], depth: Math.min(2, Math.floor(m[1].replace(/\t/g, '  ').length / 2)), num: m[2] && Number(m[2]) }); open = true;
    } else if (open) out.at(-1).text += `\n${l.trim()}`;
    else { out.push({ type: 'p', text: l.trim() }); open = true; }
  }
  return out;
}
/** [[tipo, texto]] de uma linha: '' (normal), 'b' ou 'code'. */
export const inline = (text) => text.split(/(`+[^`]+`+|\*\*[^*\n]+(?:\*[^*\n]+)*\*\*)/).filter(Boolean)
  .map((t) => (/^`+[^`]+`+$/.test(t) ? ['code', t.replace(/^`+|`+$/g, '').trim()] : /^\*\*.+\*\*$/s.test(t) ? ['b', t.slice(2, -2).replaceAll('`', '')] : ['', t]));
