# Declaração de Acessibilidade

## Nosso compromisso

O Kubepainel tem o compromisso de ser uma ferramenta utilizável e acessível para todas as pessoas, independentemente de suas habilidades ou tecnologias assistivas. Buscamos aprimorar continuamente a semântica da interface, a navegação por teclado e a compatibilidade com leitores de tela.

## Ambientes suportados

* **Aplicativos desktop:**
  * macOS 14.5+ (Apple Silicon e Intel)
  * Ubuntu 22.04+ (`amd64` e `arm64`)
  * Windows 10 e 11 (`x64` com Microsoft Edge WebView2)
* **Modo terminal (`npm start`):** navegadores modernos (Chrome, Edge, Firefox e Safari).

## Recursos de acessibilidade atuais

* **Estrutura semântica:** interface definida com `lang="pt-BR"` e marcos HTML (`<header>`, `<nav>`, `<main>`, `<section>`, `<aside>` e `<dialog>`).
* **Atributos ARIA:** uso de `role="alert"`, `role="status"`, `role="alertdialog"`, `role="listbox"`, `role="meter"`, `aria-label`, `aria-expanded`, `aria-pressed` e `aria-controls` para estados dinâmicos, alertas e medidores de consumo.
* **Atalhos e ampliação:**
  * `/` foca o campo de filtro da lista de recursos;
  * `Cmd+B` (macOS) ou `Ctrl+B` (Ubuntu) recolhe/expande o menu lateral;
  * `Ctrl` com `+`, `-` e `0` ajusta o zoom no app do Ubuntu (e o zoom nativo funciona em navegadores).

## Limitações conhecidas

* A suíte de testes atual não executa validação automatizada com leitores de tela (como VoiceOver, NVDA ou Orca), podendo existir lacunas em atualizações dinâmicas da interface.
* Telas com alta densidade de informação — como visualização de logs ao vivo, comparações (diffs) de manifestos e tabelas extensas — ainda podem exigir melhorias de foco e navegação exclusivamente por teclado.
* Ainda não foi realizada uma auditoria formal de conformidade WCAG 2.1 nível AA em todas as telas do painel.

## Como relatar barreiras de acessibilidade

Se você encontrar qualquer barreira de acessibilidade ao usar o Kubepainel, por favor [abra uma issue no GitHub](https://github.com/ricardotjr/kubepainel/issues/new/choose) informando:

1. Sistema operacional e se está usando o app desktop ou o navegador (e qual).
2. Tecnologia assistiva utilizada (leitor de tela, lupa, navegação só por teclado etc.), se aplicável.
3. A tela ou ação em que o problema ocorreu e o comportamento esperado.

Relatos de acessibilidade são tratados com prioridade para tornar o projeto mais inclusivo.
