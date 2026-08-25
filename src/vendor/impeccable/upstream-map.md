# Upstream provenance map — pbakaus/impeccable

Fonte: https://github.com/pbakaus/impeccable
Commit auditado: `4d849eb75f216109ea7053ed21530a11fafcc786` (2026-07-21, "Sync generated provider output")
Licença: Apache-2.0 (ver `./LICENSE`, cópia verbatim)

Este documento é a fonte de verdade de **o que foi copiado e o que mudou**. Todo arquivo
vendorizado precisa de uma linha aqui. `status` é sempre `unchanged | modified | rewritten`.

## Escopo desta sprint (S49.2A, primeiro recorte real)

O motor real do Impeccable (`cli/engine/`) tem **25 arquivos, ~18.001 linhas** (medido nesta
sessão via mirror read-only real). Portar o motor inteiro com a mesma disciplina de proveniência
por arquivo, testes de paridade e revisão de licença exigida por este projeto é maior que uma
sprint — este primeiro recorte prova o padrão com um módulo real, pequeno, autocontido e sem
dependência de Node 22, e declara honestamente o que falta.

| Arquivo GStack | Caminho upstream (no commit auditado) | SHA-256 upstream | Status | Nota |
|---|---|---|---|---|
| `shared/color.mjs` | `cli/engine/shared/color.mjs` | `sha256:01a68231413473f2c1183e12663ccf8aca26a87d067de75fbf3c21e73b751a83` | `unchanged` | Byte-idêntico ao upstream. Puro/sem dependência externa; já roda em Node 18 sem alteração (regex + Math, nenhuma API específica do Node 22). Usado pelas regras de drift de cor/contraste (§4.3 pontos 1 e 4 do PRD49). |

## Explicitamente NÃO vendorizado ainda (backlog real, por tamanho medido)

| Caminho upstream | Linhas | O que é | Por que ainda não |
|---|---:|---|---|
| `cli/engine/detect-antipatterns-browser.js` | 5245 | detector de anti-padrões via browser/DOM real | maior arquivo do motor; depende de contrato de browser que precisa normalizar contra o Playwright já existente do GStack (S49.2B) antes de portar |
| `cli/engine/rules/checks.mjs` | 2703 | catálogo de regras determinísticas (tipografia/cor/spacing/radius/responsive/motion) | é o núcleo das 7 regras determinísticas do §4.3 do PRD49 — precisa de porte cuidadoso arquivo-a-arquivo, não em lote |
| `cli/engine/browser/injected/index.mjs` | 1937 | script injetado no browser pelo detector rendered | acoplado ao motor de browser upstream; normalizar contra Playwright antes de portar |
| `cli/engine/engines/static-html/css-cascade.mjs` | 1015 | resolução de cascata CSS para análise estática | dependência do detector source; entra junto com `rules/checks.mjs` |
| `cli/engine/design-system.mjs` | 921 | compilador de contexto de design system upstream | equivalente upstream do que `src/skills/design-context.js` (S49.1) já faz do lado GStack — precisa de decisão explícita de qual lógica é redundante antes de portar |
| `cli/engine/engines/regex/detect-text.mjs` | 761 | detector de texto por regex (fonte estática) | próximo candidato natural após `rules/checks.mjs` |
| `cli/engine/registry/antipatterns.mjs` | 514 | catálogo de anti-padrões de IA genérica | mapeia ao ponto 8 do §4.3 (regras mecânicas vs revisão semântica) |
| `cli/engine/cli/main.mjs` | 321 | CLI upstream | **excluído por design** — GStack nunca importa o CLI/instalador upstream (só oráculo de conformidade em dev, nunca runtime) |
| `cli/engine/engines/browser/detect-url.mjs` | 277 | detector rendered via URL | normaliza pro Playwright existente (S49.2B) |
| `cli/engine/engines/static-html/detect-html.mjs` | 234 | detector HTML estático | entra com `rules/checks.mjs` |
| `cli/engine/node/file-system.mjs` | 198 | I/O de arquivo do CLI upstream | provavelmente substituído por I/O nativo do GStack, não portado |
| `cli/engine/engines/visual/screenshot-contrast.mjs` | 189 | contraste via screenshot | candidato a normalizar pro gate visual existente, não copiar cru |
| `cli/engine/profile/profiler.mjs` | 166 | perfilamento de execução do CLI upstream | ferramenta de dev upstream, não necessariamente vendorizável |
| `cli/engine/shared/inline-ignores.mjs` | 148 | parsing de comentários de ignore inline | candidato de porte simples, próxima sprint |

**Total ainda não vendorizado nesta sprint: ~24 arquivos, ~17.877 linhas.**

## Consumo nativo (S49.2B)

`shared/color.mjs` agora é consumido por `src/skills/design-detector.js` (finding de
contraste WCAG, exposto em `visual detect`/`visual doctor`/`visual explain` e como check
advisory do `proof`). Nenhum arquivo NOVO foi vendorizado nesta sprint — só wiring do lado
GStack sobre o que já existia desde S49.2A.

## Regra de atualização

Todo novo arquivo copiado precisa de uma entrada nesta tabela ANTES do commit que o adiciona.
`modified`/`rewritten` exigem uma nota explicando a mudança (nunca só "adaptado"). Revisão de
drift/atualização/revogação é responsabilidade do PRD46 (pipeline de promoção de skill).

## Cobertura completa e algoritmo do hash

| Arquivo | Tipo | `sourceHash` |
|---|---|---|
| `LICENSE` | `text` | `sha256:02bb8c3b4e70190e3986c0404ad2fd8d639b4f534252d82379cc1b502b6d1812` |
| `NOTICE` | `text` | `sha256:4de951f9ecb64796fc2f8acf65ddce3e2d1dafbd791a0fccd3155061e57ad981` |
| `shared/color.mjs` | `text` | `sha256:01a68231413473f2c1183e12663ccf8aca26a87d067de75fbf3c21e73b751a83` |

`sourceHash` usa `sha256` na versão `gstack.vendor-hash.v1`: bytes canonizados antes
de hashear — UTF-8, **sem BOM**, EOL **LF**. O mesmo valor em qualquer SO, com
qualquer `core.autocrlf`. **Binário não é canonizado**, e por isso o tipo é
DECLARADO, nunca inferido da extensão.

`packageHash` é outra identidade e não mora aqui: são os bytes extraídos do
tarball, crus. `sourceHash` responde "é o mesmo arquivo do upstream?";
`packageHash` responde "foi isto que saiu na caixa?".

O valor anterior era o hash do checkout Windows (CRLF) e divergia no Linux (LF)
sem ninguém ter tocado no arquivo — âncora que media a configuração do git em vez
do conteúdo. Ver `src/skills/vendor-provenance.js`.
