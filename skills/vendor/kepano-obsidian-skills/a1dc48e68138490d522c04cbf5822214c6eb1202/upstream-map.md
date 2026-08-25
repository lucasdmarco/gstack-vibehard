# Upstream provenance map — kepano/obsidian-skills

Fonte: https://github.com/kepano/obsidian-skills
Commit auditado: `a1dc48e68138490d522c04cbf5822214c6eb1202` (2026-06-08)
Licença: MIT (ver `./LICENSE`, cópia verbatim)

Repo real pequeno: 5 skills declarativas, ~1777 linhas totais (medido nesta sessão via
mirror read-only real) — diferente em escala do Impeccable (S49.2A, motor de 18001
linhas). Por isso 4 das 5 skills foram vendorizadas NA ÍNTEGRA nesta sprint.

## Vendorizado nesta sprint (4 de 5 skills, byte-idêntico)

| Arquivo GStack | Caminho upstream | SHA-256 upstream | Status | Nota |
|---|---|---|---|---|
| `skills/obsidian-markdown/SKILL.md` | `skills/obsidian-markdown/SKILL.md` | `sha256:7ad72e1f0a9081ed325e76b6402ad5de50a00e63e2341fd403a92f147234a007` | `unchanged` | Convenções de markdown do Obsidian (wikilinks, callouts, embeds, properties). |
| `skills/obsidian-markdown/references/CALLOUTS.md` | idem | `sha256:9912ec2e3f8711f65b8ceb82cc19cbffc5e6f8ccf2ab627e18926c522c383d8b` | `unchanged` | |
| `skills/obsidian-markdown/references/EMBEDS.md` | idem | `sha256:63b6205507e28fb58cf200bc348a2b139e50ae739743e2e6316732148973cb7a` | `unchanged` | |
| `skills/obsidian-markdown/references/PROPERTIES.md` | idem | `sha256:392953b5838c3ab3df135b5a914f100ae7b95e4501b6a2e5c8dc63da3ac7558b` | `unchanged` | |
| `skills/obsidian-bases/SKILL.md` | `skills/obsidian-bases/SKILL.md` | `sha256:c0037f20926c7d8591cdd040365e4c0e4c0c4146386a506f28f241faee9a27d9` | `unchanged` | Formato `.base` (YAML). |
| `skills/obsidian-bases/references/FUNCTIONS_REFERENCE.md` | idem | `sha256:208fd63aead9bca1975626fea52605e6ab9434dc0529d923feb36b18b8877d3b` | `unchanged` | Auditado: 1 falso-positivo verificado do classificador (`format()` de API, não comando destrutivo). |
| `skills/json-canvas/SKILL.md` | `skills/json-canvas/SKILL.md` | `sha256:97d1ae0728955c4203922753d5656890e5e4dd371b8306ea11884f9b510f1b85` | `unchanged` | Formato `.canvas` (JSON Canvas Spec 1.0). |
| `skills/json-canvas/references/EXAMPLES.md` | idem | `sha256:f5ce15a4b74643122396265e8c37c828874a4005794de2aee7030662968768eb` | `unchanged` | |
| `skills/obsidian-cli/SKILL.md` | `skills/obsidian-cli/SKILL.md` | `sha256:b54257cdc0e5d04488b35b0c797bfe427b24359f0848d3c73924dcacf8da6358` | `unchanged` | Requer Obsidian aberto — GStack nunca abre o app sozinho (invariante permanente). |
| `LICENSE` | `LICENSE` | `sha256:64c64d48361edfe8610016441bf593256ea9b67f133b00f47c55aa29ee878567` | `unchanged` | Cópia verbatim da licença MIT do upstream. |
| `NOTICE` | (gerado nesta sessão) | `sha256:12e3e1eb8aab437d38119fd6106b84e989049b0a4902de5e02ad778c94b275df` | `unchanged` | Cita o commit auditado e a procedência. |

## Explicitamente NÃO vendorizado ainda (backlog real)

| Skill upstream | Linhas | Motivo real de adiamento |
|---|---:|---|
| `skills/defuddle/SKILL.md` | 41 | **Achado real do auditor** (`src/skills/external-audit.js`, reusado): linha 10 instrui `npm install -g defuddle` — instalação GLOBAL. Conflita com a invariante permanente do projeto ("nada instalado globalmente sem confirmação explícita do usuário"). Vendorizar exigiria REESCREVER essa instrução (nunca copiar verbatim uma instrução de auto-install global) ou decidir um caminho alternativo (ex.: `npx defuddle` sob Secrets Broker) — decisão explícita do usuário antes de prosseguir, não tomada nesta sprint. A rota `ingest_webpage` existe em `obsidian-skill-routes.js` mas aponta `status:"not_yet_vendored"`, nunca fabricado como disponível. |

## Falsos-positivos verificados do auditor (não são achados de risco real)

O `auditExternalSkills` (PRD29/34, reusado sem modificação) tem um regex `format\s` para
detectar comandos destrutivos de disco (ex. `format C:`). Nestes dois arquivos ele casou
com a palavra "Format" numa tabela de referência de API (`obsidian-bases/references/
FUNCTIONS_REFERENCE.md`, a função `format()` do Moment.js) e num cabeçalho de tabela
markdown (`defuddle/SKILL.md`, coluna "Format"). Verificado manualmente linha a linha —
nenhum comando de formatação de disco real existe nesses arquivos. O regex do auditor NÃO
foi alterado nesta sprint (fora de escopo; usado como está, mesmo com esse falso-positivo
conhecido).

## Como os hashes desta tabela são calculados

`sourceHash`, algoritmo `sha256`, versão `gstack.vendor-hash.v1`: os bytes são
canonizados antes de hashear — UTF-8, **sem BOM**, EOL **LF** —, e só então
digeridos. O valor é o mesmo no Windows, no Linux e no macOS, com qualquer
`core.autocrlf`.

A versão anda junto do algoritmo de propósito. Se a canonização mudar, todos os
hashes mudam, e sem a versão gravada ninguém distinguiria "o arquivo mudou" de
"a régua mudou" — que são diagnósticos opostos.

**Binário não é canonizado.** Trocar `0D 0A` dentro de um PNG corrompe o arquivo,
e o hash viraria âncora de algo que não existe. Por isso o tipo é DECLARADO em
`UPSTREAM.json` (`text`/`binary`), nunca inferido da extensão.

`packageHash` é outra coisa e não mora aqui: são os bytes **extraídos do tarball**,
crus, sem normalização. `sourceHash` responde "é o mesmo arquivo do upstream?";
`packageHash` responde "foi isto que saiu na caixa?". Nenhum substitui o outro.

### O defeito que originou esta seção

As âncoras eram `sha256` dos bytes do WORKTREE. Medido neste repositório:

```
LICENSE no disco (Windows, autocrlf=true) : 1098 bytes  sha256:247619…
LICENSE no blob git                        : 1077 bytes  sha256:64c64d…
UPSTREAM.json registrava                   :            sha256:247619…
```

O valor gravado era o do checkout Windows. No Linux o mesmo arquivo, intocado,
produzia outro hash, e o gate acusava adulteração. Uma âncora que depende do SO
de quem a gerou mede a configuração do git, não o conteúdo.

## Regra de atualização

Todo novo arquivo copiado precisa de uma entrada nesta tabela ANTES do commit que o
adiciona. Revisão de drift/atualização/revogação é responsabilidade do pipeline PRD46
(`src/skills/source-lock.js`/`discovery.js`).
