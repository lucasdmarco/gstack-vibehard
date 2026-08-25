# Manual do Projeto GStack VibeHard

> Documento unico de produto, uso, arquitetura e operacao.
>
> Baseline consultada: CLI local `v5.104.0`, em 2026-08-01.
> Este manual distingue capacidade entregue de plano futuro. Em caso de divergencia,
> prevalecem `tools readiness --json`, `agents doctor --json`, `proof --json`, os
> testes do release publicado e o codigo da versao instalada.
>
> **Este manual GUIA o produto; nao FAZ PARTE dele.** Nao entra no pacote publicado
> (o `files` do package.json e allowlist e nao inclui `.docs/`), nao e carregado em
> runtime por nenhum agente e nao vai para o contexto padrao do usuario. Ele e fonte
> de curadoria: o usuario final recebe apenas a projecao enxuta e verificavel em
> `README.md`, `docs/guides/`, na saida de `doctor`/`readiness`/`proof` e no CHANGELOG.
>
> A baseline acima e verificada por `npm run lint:manuals` (PRD51 S51.10.3): baseline
> defasada em MAJOR/MINOR contra a CLI real reprova. Foi assim que se descobriu que
> este manual passou de v5.19.0 a v5.104.0 afirmando capacidades sem reconciliacao.

## Sumario

1. O que e o GStack
2. Para quem ele existe
3. O contrato do produto
4. Conceitos sem jargao
5. Instalacao e primeiro uso
6. Jornada principal do usuario
7. Lite, Full e projeto existente
8. Criar, executar e entregar um aplicativo
9. Contexto, memoria e economia de tokens
10. Skills e fabrica de agentes
11. Loops, workflows e multiagentes
12. Harnesses e modelos
13. Hooks, gates, verificacao e proof
14. Worktrees, checkpoints e rollback
15. Runtime local e preview
16. Segredos, permissoes e seguranca
17. Ferramentas e MCPs
18. Referencia pratica da CLI
19. Operacao por persona
20. Diagnostico e recuperacao
21. Arquitetura interna
22. Dados e artefatos do projeto
23. Estado real, opt-in e roadmap
24. Contribuicao e release
25. Glossario e checklists

---

## 1. O que e o GStack

O GStack VibeHard e um control plane local-first para desenvolvimento de software
com agentes de IA. Ele fica entre a intencao humana e os executores como Claude
Code, Cursor, OpenCode, Codex e outros harnesses. Seu trabalho nao e substituir o
modelo: e transformar uma solicitacao em um processo observavel, limitado,
reversivel e verificavel.

Em uma frase:

> O usuario descreve o produto; o GStack planeja, isola, orienta, executa,
> verifica e apresenta provas antes de chamar o trabalho de pronto.

O produto combina seis blocos:

| Bloco | Funcao pratica |
|---|---|
| Automacoes | Executam etapas repetiveis e fecham ciclos com journal |
| Worktrees | Isolam alteracoes de agentes e permitem aceitar ou descartar |
| Skills | Entregam conhecimento e regras especificas por fase |
| Conectores | Ligam ferramentas externas via CLI ou MCP governado |
| Subagentes | Separam planejamento, execucao e revisao |
| Estado e memoria | Preservam decisoes, evidencias e contexto entre sessoes |

O GStack e terminal-first. Ele busca a fluidez de uma plataforma como Replit na
trilha `intencao -> app rodando -> verificacao -> entrega`, mas nao deve ser
descrito como uma copia local completa do Replit nem como uma GUI para leigos.

## 2. Para quem ele existe

### 2.1 Iniciante capaz de usar terminal

Quer dizer o que pretende construir sem decorar dezenas de comandos. Usa `start`,
responde perguntas curtas, confirma um plano e recebe progresso e proximos passos.

### 2.2 Desenvolvedor solo

Quer governanca de equipe sem ter uma equipe: contexto persistente, isolamento,
revisor independente, gates, runtime e rollback.

### 2.3 Equipe

Quer padroes compartilhados sem apagar escolhas locais. Usa policy versionada,
config em camadas, skills governadas, evidencias e contratos JSON estaveis.

### 2.4 Power user e engenharia de plataforma

Quer comandos nao interativos, schemas, exit codes, worktrees, proveniencia,
matriz cross-harness e automacao de release.

### 2.5 Quem nao e o publico principal hoje

Um leigo absoluto que nao abre terminal ainda tera uma barreira real. O wizard
reduz a complexidade, mas nao equivale a um aplicativo desktop ou web completo.

## 3. O contrato do produto

O GStack deve cumprir estes invariantes:

1. **Intencao antes de comando.** O caminho simples comeca em `start`.
2. **Plano antes de execucao.** Acoes materiais devem ser compreensiveis.
3. **Aprovacao proporcional.** Rotina segura nao deveria exigir um `yes` por linha;
   arquitetura, segredo, rede, deploy e destruicao continuam sensiveis.
4. **Isolamento antes de autonomia.** Agente paralelo trabalha em worktree ou
   ambiente provado, nao diretamente no branch principal por conveniencia.
5. **LLM nao e gate final.** Revisao de modelo e advisory; teste deterministico,
   policy e verificadores decidem.
6. **Sem prova, sem pronto.** Arquivo escrito nao prova que backend funciona.
7. **Local-first e consentimento.** Rede, nuvem, MCP e delegacao sao declarados.
8. **Sem secrets em contexto.** `.env*` nao e material de indexacao ou delegacao.
9. **Toda escrita do instalador tem ownership.** Backup, manifest e restauracao.
10. **Claims honestos.** `callable` nao significa `routed`; instrucao nao significa
    enforcement; roadmap nao significa produto.

## 4. Conceitos sem jargao

| Termo | Significado |
|---|---|
| Harness | Aplicativo/agente que conversa com o modelo e mexe no codigo |
| Modelo | A IA usada pelo harness |
| Skill | Procedimento especializado para uma classe de tarefa |
| Hook | Interceptor executado antes/depois de uma acao, quando suportado |
| Gate | Verificacao que precisa passar para o fluxo avancar |
| Worktree | Area Git isolada para uma tarefa |
| Journal | Diario estruturado das etapas, usado para retomar sem repetir tudo |
| Context scout | Busca read-only que devolve arquivos e linhas relevantes |
| Proveniencia | Recibos de acoes e hashes que permitem auditoria |
| Proof | Veredito agregado de entrega |
| MCP | Protocolo para expor ferramentas ao agente |
| Project-scoped | Configuracao que vive apenas no projeto atual |
| Full | Instalacao ampla, com preflight, consentimento e rollback |
| Lite | Projeto local com superficie minima e sem escrita global |

## 5. Instalacao e primeiro uso

### 5.1 Fonte oficial

Use apenas o pacote npm e o repositorio oficiais:

```powershell
npx @gstack-vibehard/installer --help
npx @gstack-vibehard/installer start
```

O primeiro comando e read-only. O segundo inicia a experiencia guiada.

### 5.2 Preflight antes de Full

```powershell
gstack_vibehard install --audit-only
gstack_vibehard doctor --json
```

Leia o impacto antes de confirmar. Nao trate um `doctor` verde como prova de que
todo backend externo foi executado; ele prova apenas os checks declarados.

### 5.3 Dependencias basicas

O pacote exige Node.js 18 ou superior. Dependencias como Docker, Python, Fallow,
Graphify ou ferramentas de harness variam conforme o modo e a capacidade. Use:

```powershell
gstack_vibehard doctor node
gstack_vibehard tools readiness --json
```

Nao rode `npm install` numa pasta sem `package.json`. Entre primeiro no projeto
criado. O GStack deve diagnosticar esse erro como diretorio incorreto, nao induzir
o usuario a criar um pacote acidental na pasta pessoal.

## 6. Jornada principal do usuario

### 6.1 Golden path

```powershell
gstack_vibehard start
```

A experiencia desejada e:

1. entender a intencao;
2. identificar projeto novo ou existente;
3. levantar restricoes e criterios de aceite;
4. perguntar sobre design system quando houver interface;
5. escolher template, modo, harness e perfil de modelo quando necessario;
6. apresentar plano, efeitos, custo e rollback;
7. pedir uma aprovacao de missao, nao dezenas de aprovacoes triviais;
8. executar em isolamento;
9. subir runtime e observar o comportamento;
10. diagnosticar e reparar dentro de um limite;
11. rodar QA, gates e proof;
12. entregar URL local, resumo, diffs, evidencias e opcoes de aceitar/desfazer;
13. atualizar memoria e indices somente com informacao governada.

Nem todas as etapas futuras descritas nos PRDs estao necessariamente conectadas ao
`start` da versao instalada. Confirme o comportamento com `start --help`, testes e
evidencia de runtime da versao usada.

### 6.2 Projeto ja existente

```powershell
gstack_vibehard consult "quero proteger e entender este projeto"
gstack_vibehard install --audit-only
gstack_vibehard status
```

O `consult` recomenda um caminho sem escrever. Em brownfield, preservar arquivos,
configs de harness e secrets existentes e mais importante que impor um template.

## 7. Lite, Full e projeto existente

### 7.1 Lite

`create` usa Lite por padrao. O objetivo e criar arquivos apenas em `./<nome>`,
sem registrar MCP global, sem alterar configuracao global de harness e sem instalar
uma pilha pesada silenciosamente.

```powershell
gstack_vibehard create meu-app
```

### 7.2 Full

Full entrega uma superficie maior e pode provisionar componentes do ambiente. Por
isso exige auditoria, backup, manifest, confirmacao e uninstall restaurativo.

```powershell
gstack_vibehard install --audit-only
gstack_vibehard install
```

Full nao significa que cada backend externo esta operacionalmente provado. Use
readiness, doctor, E2E especifico e proof.

### 7.3 Regra de nao empilhamento

Nao instale GStack, ECC, Ruflo e outros meta-harnesses globais ao mesmo tempo sem
um mapa de ownership. Regras duplicadas podem gerar hooks repetidos, contexto
inflado, conflitos de config e comportamento contraditorio.

## 8. Criar, executar e entregar um aplicativo

### 8.1 Criar

```powershell
gstack_vibehard create meu-app
Set-Location meu-app
```

Para templates disponiveis, consulte a ajuda da versao instalada. Nao assuma que
um nome presente em PRD ou release antiga continua valido.

### 8.2 Executar

```powershell
gstack_vibehard dev
gstack_vibehard runtime
gstack_vibehard logs
gstack_vibehard open
```

O Runtime Manifest deve descrever servicos, comandos permitidos, health checks e
portas. O supervisor deve controlar a arvore de processos e `stop` deve encerrar
somente processos cuja propriedade consiga provar.

### 8.3 Parar

```powershell
gstack_vibehard stop
```

Depois, confirme que portas e processos foram liberados. PID sozinho nao e prova
de ownership; implementacoes seguras combinam metadados e identidade do processo.

### 8.4 Verificar e provar

```powershell
gstack_vibehard verify --json
gstack_vibehard proof --json
```

`verify` executa delivery gates. `proof` agrega verificacao, auditoria de claims,
readiness, freshness de grafo e estado Git. Um proof e valido apenas para o estado
e o commit examinados.

## 9. Contexto, memoria e economia de tokens

### 9.1 Ordem local-first

Antes de abrir dezenas de arquivos:

```powershell
gstack_vibehard context status --db
gstack_vibehard context scout "como a autenticacao funciona?" --json
gstack_vibehard context search "quality gate" --json
```

O scout deve devolver caminhos, linhas e motivos, nao um dump do repositorio.

### 9.2 Camadas de contexto

1. instrucoes curtas do projeto;
2. decisoes e ADRs relevantes;
3. indice SQLite/FTS;
4. topologia Graphify, se fresh;
5. `rg` direcionado;
6. leitura dos trechos necessarios;
7. ferramenta remota apenas com opt-in e ganho esperado.

### 9.3 Chronicle e memoria

A memoria deve registrar decisoes, resultados, bloqueios e referencias. Nao deve
armazenar transcript bruto, secrets ou qualquer texto nao confiavel como regra.
Ao fechar uma sprint, atualize:

- journal e estado da execucao;
- resumo da decisao;
- evidencia do gate;
- indice de contexto;
- freshness das ferramentas;
- candidatos de aprendizado, ainda nao promovidos.

### 9.4 Context Delta

Uma retomada eficiente carrega apenas o delta desde o ultimo checkpoint: objetivo,
estado, diff, falhas persistentes, proximas etapas e referencias. Reenviar 30% da
janela com todo o historico e um defeito de orquestracao, nao um custo inevitavel.

### 9.5 Graphify e Headroom

Graphify ajuda a navegar a topologia do codigo. Use apenas grafo fresh. Headroom
pode estar instalado e chamavel, mas nao economiza tokens enquanto o trafego do
harness nao estiver comprovadamente roteado pelo proxy.

```powershell
gstack_vibehard tools readiness --json
```

Estados relevantes:

- `missing`: ausente;
- `installed_not_callable`: arquivos existem, comando falha;
- `callable`: pode ser invocado manualmente;
- `callable_not_routed`: nao intercepta o harness;
- `routed`: proxy e rota comprovados.

## 10. Skills e fabrica de agentes

### 10.1 Papel das skills

Skill nao e decoracao instalada. Ela deve ser descoberta, selecionada e executada
na fase correta, deixando evidencia. Exemplos:

- frontend/design antes de implementar interface;
- seguranca antes de aceitar mudanca de auth ou secrets;
- testing e QA depois do runtime existir;
- deployment somente depois de proof;
- documentacao no closeout.

### 10.2 Gate de design

Antes de gerar frontend, o fluxo deve perguntar:

1. Existe design system, pacote, tokens ou referencia?
2. Ha identidade visual ou produto existente a preservar?
3. Se nao, qual direcao visual sera aprovada?
4. Quais requisitos de responsividade e acessibilidade sao obrigatorios?

Sem resposta, o sistema pode propor uma direcao, mas deve apresenta-la antes de
cristalizar dezenas de componentes inconsistentes.

### 10.3 Agent Factory

O projeto compila especialistas a partir de fontes centrais de `core/`,
`knowledge/` e definicoes de agentes. Os adaptadores por harness devem carregar o
mesmo contrato de execucao, preservando diferencas reais de enforcement.

```powershell
npm run build:agents
npm run agents:check
gstack_vibehard agents doctor --json
```

Nome de especialista nao prova especializacao. A fonte precisa conter conhecimento,
criterios, ferramentas, limites e testes comportamentais especificos.

### 10.4 Aprendizado seguro

O sistema pode sugerir nova regra ou skill, mas nao deve reescrever seu proprio core
automaticamente. O caminho seguro e:

`observacao -> candidato -> dedupe -> revisao -> teste -> aprovacao -> promocao`.

## 11. Loops, workflows e multiagentes

### 11.1 Loop principal

O ciclo robusto e:

`implementar -> executar -> observar -> diagnosticar -> corrigir -> verificar -> checkpoint`.

Todo loop precisa de:

- criterio de sucesso executavel;
- limite rigido de iteracoes;
- budget de tempo/tokens;
- deteccao de repeticao e oscilacao;
- classificacao de falha transitoria vs permanente;
- backoff exponencial com jitter para rede;
- escalada humana ao atingir o limite;
- journal para replay sem refazer etapas verdes.

### 11.2 Multiagentes

Paralelismo so ajuda quando as tarefas sao independentes. Antes de abrir agentes:

1. construir DAG de dependencias;
2. estimar custo e limite do provider;
3. perguntar ao usuario se deseja paralelizar;
4. criar uma worktree por tarefa;
5. impedir que dois agentes editem o mesmo ownership sem coordenacao;
6. sintetizar resultados;
7. rodar gate deterministico global.

### 11.3 Dupla verificacao

O executor e o verificador devem ser identidades distintas. Um segundo modelo pode
encontrar problemas semanticos, mas continua advisory. Testes, Fallow, policy,
security scan e acceptance determinam o hard halt.

### 11.4 Delegacao

```powershell
gstack_vibehard delegate opencode --task "corrigir testes" --worktree
gstack_vibehard delegate devin --task "corrigir CI" --worktree
```

Modelo, effort, custo, cloud handoff e limites devem ser explicitos ou perguntados.
Delegar sem informar o executor real reduz auditabilidade.

## 12. Harnesses e modelos

### 12.1 Cross-harness honesto

| Harness | Nivel documentado |
|---|---|
| Claude Code | Hooks reais quando instalados e carregados |
| Cursor | Hooks project-scoped |
| OpenCode | Plugins reais; config JSONC do usuario deve ser preservada |
| Devin | Condicional a instalacao e carregamento dos hooks |
| Codex | Instrucional; gates continuam chamaveis, sem API universal de bloqueio |
| Outros | Advisory/instrucional ate prova de adapter real |

Sempre execute `agents doctor --json`; uma matriz estatica envelhece.

### 12.2 Cross-model

O objetivo realista nao e obter qualidade identica com qualquer modelo. E manter o
mesmo fluxo governado e selecionar o melhor executor disponivel para tarefa,
orcamento e privacidade.

Perfis compreensiveis:

- economico;
- balanceado;
- qualidade;
- offline;
- privacidade.

O recibo de roteamento deve informar harness, modelo, motivo, custo estimado,
fallback e limitacoes. Se o usuario nao tiver provider/modelo, o onboarding deve
diagnosticar opcoes; nao deve inventar disponibilidade.

## 13. Hooks, gates, verificacao e proof

### 13.1 Hooks

Hooks podem bloquear comando perigoso, validar uso de ferramenta, registrar acao,
acionar review e salvar memoria. Onde o harness nao oferece evento real, o GStack
deve declarar `advisory`, nunca simular Zero-Trust.

### 13.2 Gates por fase

| Fase | Gate minimo |
|---|---|
| Intake | objetivo, restricoes e criterios de aceite completos |
| Design | design system/direcao, responsividade e acessibilidade |
| Plano | tarefas, riscos, ownership, rollback e budget |
| Implementacao | policy, edit guard e isolamento |
| Runtime | processo vivo, porta, health e logs |
| QA | testes, console, rede, UI e seguranca conforme o produto |
| Review | reviewer independente e findings resolvidos |
| Entrega | verify, proof, tree e evidencias consistentes |
| Closeout | memoria, contexto e ferramentas atualizados |

### 13.3 Verify

```powershell
gstack_vibehard verify --profile release --json
gstack_vibehard verify --changed-files --json
```

Checks ausentes devem ser `not_applicable` ou falha conforme o perfil, nunca
`passed` ficticio. Timeout deve ser distinto de falha e ferramenta ausente.

### 13.4 Proof

```powershell
gstack_vibehard proof --json
```

Proof e o laudo final, nao um substituto dos testes. Ele precisa vincular resultado
ao commit, plano e artefatos examinados. `ready:true` nao autoriza deploy destrutivo
sem a policy correspondente.

## 14. Worktrees, checkpoints e rollback

```powershell
gstack_vibehard worktree list
gstack_vibehard worktree diff <id>
gstack_vibehard worktree accept <id>
gstack_vibehard worktree discard <id>
gstack_vibehard worktree cleanup --dry-run
```

Aceitar deve verificar o diff. Descartar e cleanup precisam provar que o alvo e uma
worktree do GStack. Checkpoints registram estado, nao substituem commits Git.

O instalador usa manifest e backups para rollback. Arquivos alterados pelo usuario
depois da instalacao exigem deteccao de drift; nunca sobrescrever silenciosamente.

## 15. Runtime local e preview

O runtime deve:

- detectar package manager e scripts reais;
- alocar portas sem colisao;
- subir dependencias na ordem correta;
- observar readiness, nao apenas processo iniciado;
- reiniciar somente conforme policy bounded;
- capturar logs com redacao;
- fornecer URL local;
- encerrar toda a arvore sob ownership;
- deixar recibos para diagnostico.

Para UI, o QA deve usar navegador real quando disponivel: screenshot, console,
requests 4xx/5xx, acessibilidade, responsividade e fluxos de usuario.

## 16. Segredos, permissoes e seguranca

### 16.1 Secrets

```powershell
gstack_vibehard secrets --help
```

Segredos devem ficar em keychain/broker e ser injetados no processo autorizado.
Schema pode declarar nomes e obrigatoriedade; valores nao entram em Git, journal,
prompt, log, screenshot ou proof.

### 16.2 Policy em camadas

Arquivos esperados:

```text
.gstack/config.json
.gstack/config.local.json
.gstack/policy.json
.gstack/policy.local.json
```

Compartilhado e versionado fica separado de excecao local gitignored. A semantica
de precedencia precisa ser unica e testada. `deny` nunca pode ser neutralizado por
uma regra mais permissiva de menor prioridade.

### 16.3 Aprovacao por missao

O modelo ideal reduz fadiga sem liberar tudo:

- plano com hash;
- comandos e paths permitidos;
- worktree obrigatoria;
- prazo e budget;
- operacoes de baixo risco autoaprovadas dentro do escopo;
- nova aprovacao para arquitetura, secrets, rede, deploy, permissao ou destruicao;
- revogacao imediata e auditavel.

Esse contrato deve ser tratado como alvo de produto quando ainda nao houver prova
na versao instalada.

### 16.4 Docker nao e garantia absoluta

Container reduz superficie, mas volume do host, Docker socket, credenciais, rede,
privilegios e kernel compartilhado podem furar o isolamento. Nunca recomende
`dangerously-skip-permissions` apenas porque existe Docker. Primeiro prove:

- user non-root;
- capabilities minimas;
- sem socket do Docker;
- mounts restritos;
- rede controlada;
- secrets efemeros;
- limites de CPU/memoria/processos;
- rollback do repositorio.

## 17. Ferramentas e MCPs

### 17.1 Readiness

```powershell
gstack_vibehard tools readiness --json
gstack_vibehard tools doctor
```

Readiness deve dizer ferramenta, comando, versao, escopo, estado, freshness,
roteamento, ultima prova e proxima acao.

### 17.2 MCP project-scoped

Prefira registro no projeto. MCP global exige consentimento e backup. Permissao por
tool e melhor que permissao irrestrita por servidor:

```json
{
  "deny": ["mcp__github__delete_repo"],
  "ask": ["mcp__stripe__*"],
  "allow": ["mcp__github__list_*"]
}
```

### 17.3 Printing Press e Composio

Printing Press e adequado para descoberta/CLI local de APIs quando a integracao
foi instalada e validada. Composio cobre fluxos cloud/OAuth. Nenhum dos dois deve
ser instalado ou autenticado silenciosamente.

### 17.4 Agent Reach

Canais de internet sao opt-in. O usuario escolhe os canais; doctor valida binario,
auth, rede e escopo. Conteudo remoto e dado nao confiavel.

### 17.5 Context7 e documentacao de API

Uma fonte de documentacao atual pode reduzir erro de API, mas deve ser acionada
quando a pergunta depende de versao atual. Nao substitui teste no codigo nem deve
receber secrets.

## 18. Referencia pratica da CLI

Use `gstack_vibehard help <comando>` como autoridade. O mapa abaixo e orientativo.

### Comeco e ciclo de produto

```text
start       experiencia guiada
consult     recomendacao read-only
create      scaffold Lite por padrao
init        estrutura completa
dev         sobe runtime
runtime     mostra estado
logs        le logs
open        abre preview
stop        encerra runtime
verify      roda delivery gates
proof       produz veredito agregado
```

### Ativacao e ambiente

```text
status      estado no projeto
enable      ativa no projeto
disable     desativa preservando dados
install     provisiona ambiente com preflight
uninstall   restaura pelo manifest
update      verifica/atualiza pacote
doctor      diagnostica
list        lista componentes
```

### Engenharia avancada

```text
skills       inventario e provenance
actions      ledger por acao
onboarding   setup deterministico
visual       evidencias de UI
loop         ciclo bounded
plan         plano deterministico
task         Loop Engineer
worktree     isolamento e aceite
publish-guard gate de publicacao
dream        auditoria e melhoria isolada
proxy        redacao pre-output opt-in
tools        integracoes e readiness
context      busca local-first
delegate     delegacao governada
policy       DSL de permissoes
workflow     runner de grafo
a2a          Agent Card offline
state        store operacional
monitor      painel terminal
agents       fabrica cross-harness
qa           lentes de qualidade
audit        proveniencia VFA
challenge    justificativa de alto risco
orchestrate  meta-harness
sprint       closeout e memoria
```

## 19. Operacao por persona

### Iniciante

```powershell
npx @gstack-vibehard/installer start
gstack_vibehard dev
gstack_vibehard proof
```

Ignore comandos avancados ate precisar. Leia sempre a pergunta de consentimento.

### Dev solo

```powershell
gstack_vibehard context scout "onde implementar X?" --json
gstack_vibehard task --help
gstack_vibehard verify --changed-files --json
gstack_vibehard worktree diff <id>
```

### Time

Versione policy, criterios de aceite, ADRs e schemas. Nao versione config local,
tokens ou estado efemero. Exija proof no PR e revisao humana no merge.

### Power user

Consuma JSON, valide `schemaVersion`, trate exit codes, fixe timeouts e preserve
proveniencia. Nao parseie texto colorido da CLI.

## 20. Diagnostico e recuperacao

### `npm` nao encontra package.json

Voce esta na pasta errada. Use `Get-Location`, entre no app criado e rode `npm run`
para listar scripts existentes. Instalar `react` na pasta pessoal nao conserta um
projeto ausente.

### `npm run dev` nao existe

O template nao possui script `dev`, a criacao ficou incompleta ou voce esta na
pasta errada. Consulte Runtime Manifest e `package.json`; nao invente script.

### OpenCode perdeu providers/modelos

Trate configuracao do usuario como sagrada. Rode doctor read-only. JSON e JSONC
podem coexistir por motivos do OpenCode; nao renomeie, consolide ou reescreva sem
prova documental, backup e consentimento. Restauracao deve ser byte-for-byte.

### Headroom nao reduz tokens

Confira `tools readiness`. `callable_not_routed` e comportamento esperado sem
ativacao do proxy. Nao rode `headroom wrap` manualmente como solucao universal.

### Graphify stale

Atualize o grafo e confirme que o commit indexado e o HEAD atual coincidem antes de
usar conclusoes topologicas.

### Processo continua apos stop

Colete runtime status, PID metadata, portas e logs. Nao mate processos aleatorios
da maquina. O supervisor precisa provar ownership.

### Hook falha em Unicode

Preserve UTF-8 explicitamente e sanitize surrogates invalidos. Hook de stop deve
falhar de forma nao destrutiva e registrar o diagnostico.

## 21. Arquitetura interna

### 21.1 Camadas

```text
CLI / Wizard
  -> Consult e Plan
  -> Policy e Capability Registry
  -> Golden Run / Loop Engine / Workflow Graph
  -> Worktree e Runtime Supervisor
  -> Skills, Agents, Tools e Harness Adapters
  -> Gates, QA, Provenance e Proof
  -> State, Journal, Context e Chronicle
```

### 21.2 Knowledge vs Execution

Comandos de conhecimento (`context`, `consult`, diagnosticos) sao read-only.
Comandos de execucao (`task`, `workflow`, `delegate`, `dev`, `verify`) passam por
worktree, policy, gates, proveniencia e rollback. Essa fronteira reduz o risco de
uma consulta virar mutacao inesperada.

### 21.3 Estado deterministico

O fluxo deve persistir estados tipados, nao inferir sucesso de texto. Exemplos:

`planned`, `approved`, `running`, `blocked`, `failed`, `verified`, `accepted`.

Uma etapa falha nao pode ser promovida a sucesso porque um reviewer gostou do
resultado.

### 21.4 VFA e receipts

Recibos incluem hashes de entrada/saida, tempo, ator, comando normalizado e
resultado. Hash-chain detecta alteracao posterior; nao torna uma acao correta por
si so. Auditoria criptografica e evidencia de integridade, nao de qualidade.

## 22. Dados e artefatos do projeto

Estrutura conceitual:

```text
.gstack/
  config.json
  config.local.json
  policy.json
  policy.local.json
  plan.json
  app.json
  services.json
  ports.json
  state.db
  runs/
  provenance/
  plans/
  sprints/
graphify-out/
docs/
.docs/
```

Nem todo arquivo acima existe em toda versao/template. Artefatos locais e
efemeros precisam de `.gitignore`; contratos compartilhados devem ter schema e
migracao.

## 23. Estado real, opt-in e roadmap

As listas em prosa desta secao descrevem INTENCAO e continuam validas como leitura.
A verdade operacional, porem, e a matriz gerada abaixo: ela e derivada dos registries
reais do repositorio, entao nao pode divergir do codigo sem que o codigo mude junto.
Prosa e o mapa; a matriz e o territorio.

<!-- BEGIN capability-bands (gerado) -->

### Matriz de capacidades — derivada do código (CLI v5.104.0)

> Seção GERADA por `node scripts/capability-bands.mjs --write`. Não editar à mão:
> cada faixa é derivada de um registry real, exceto onde marcado. Editar aqui
> reintroduz exatamente o drift que fez este manual ficar preso na v5.19.0.

#### entregue — 24 claims com contrato comportamental

Fonte: `src/dream/claim-contract.js (CLAIM_CONTRACTS)`. Cada linha liga a claim ao código que produz a
evidência, ao comando que a exercita e ao controle negativo que a reprova.

| Claim | Adapter de evidência | Comando | Controle negativo |
|---|---|---|---|
| `verify` | src/project-plan/verify-runner.js | `node src/index.js verify` | tests/verify_gates.test.js — gate falho reprova |
| `qa-lens` | src/skills/visual-gate.js | `node src/index.js loop observe --run <id> --url <app>` | tests/visual_qa_real.test.js — 500/a11y/screenshot ausente falham por motivos distintos |
| `action-kernel` | src/skills/action-kernel.js | `runGovernedAction (task/workflow/delegate)` | tests/action_kernel_governed.test.js — ação negada NÃO executa |
| `loop-checkpoint` | src/skills/loop-checkpoint.js | `node src/index.js loop checkpoint/rollback --run <id>` | tests/checkpoint_security.test.js — tamper/traversal/.env abortam |
| `auto-dream` | src/dream/runner.js | `node src/index.js dream improve && node src/index.js dream promote <id> --reviewed` | tests/dream_improve.test.js + tests/dream_learning.test.js — merge nunca automático, worktree sempre limpo mesmo com erro, promoção sem --reviewed é recusada, proposta sabotada é bloqueada pelo AgentShield |
| `rollback` | src/installer/uninstall.js | `node src/index.js uninstall --restore-only --yes` | tests/uninstall_restore.test.js + tests/doctor_integrity.test.js — arquivo editado pós-instalação NUNCA é sobrescrito sem --resolve-drift; backup ausente é detectado (safeToUninstall:false) |
| `opencode-safe` | src/installer/opencode-jsonc.js | `node src/index.js doctor --fix opencode --apply` | tests/opencode_jsonc_doctor.test.js — .jsonc com chaves OAuth/provider/plugin fica byte-a-byte intacto (sha256 antes/depois) mesmo com --apply |
| `task-loop` | src/project-plan/task-loop.js | `node src/index.js task run <planId> --yes` | tests/task_run.test.js — passo com debugger é rejeitado por diff-hygiene e a branch é apagada; .env rastreado bloqueia o loop inteiro (repo git real) |
| `runtime-supervisor` | src/runtime/supervisor.js | `node src/index.js dev && node src/index.js stop` | tests/runtime_supervisor.test.js — stopAll NUNCA mata um PID reutilizado/estrangeiro (verificação de idade, fail-closed sem startedAt); env não-allowlisted nunca chega ao serviço |
| `secrets-broker` | src/secrets/broker.js | `node src/index.js secrets run -- <cmd>` | tests/secrets.test.js — o índice em disco NUNCA contém o valor do segredo (só nomes); nomes com path-traversal são rejeitados antes do provider do SO |
| `runtime-manifest` | src/runtime/manifest.js | `node src/index.js dev --json` | tests/runtime_manifest.test.js — CONTROLE NEGATIVO: schemaVersion errado/nome com ../../../PWNED são rejeitados; preview só vira ready com probe de saúde real (nunca 'verde' por chegar) |
| `package-manager` | src/installer/package-manager.js | `node src/index.js doctor --package-manager` | tests/package_manager.test.js — dois lockfiles → lockfile_conflict; binário pnpm ausente do PATH → missing_binary com reparo concreto |
| `full-contract` | src/installer/full-contract.js | `node src/index.js install` | tests/full_contract.test.js — componente obrigatório degradado sem --allow-degraded bloqueia; componente opcional degradado ao lado de um obrigatório degradado AINDA bloqueia (opcional não dilui o gate real) |
| `agent-factory` | src/agents/factory.js | `node scripts/scripts/build_agents.js --check` | tests/build_agents.test.js — adapter gerado editado à mão faz --check sair 1 (drift guard); diferença de CRLF não gera falso-positivo |
| `agentshield` | src/agents/scanner.js | `node scripts/scripts/build_agents.js` | tests/build_agents.test.js — frase real de prompt-injection em knowledge/evil.md faz o build E o --check saírem 1 (CRITICO bloqueia) |
| `adapter-matrix` | src/agents/adapter-matrix.js | `node src/index.js agents doctor --json` | tests/agents_adapter_matrix.test.js — harness instrucional que reivindica enforcement real_hooks é rejeitado ("não pode reivindicar") pelo validateScorecard |
| `qa-multi-lens` | src/project-plan/qa-lenses.js | `node src/index.js qa --json` | tests/qa_lenses.test.js — cada lente (eval/any/bare-except/unbounded-query/shell-exec/shell-true/new-function) dispara em código real E não produz falso-positivo em código limpo |
| `vfa-provenance` | src/vfa/attestation.js | `node src/index.js audit verify [runId]` | tests/vfa_attestation.test.js — cadeia adulterada/recibo removido quebra verifyChain; actions.jsonl adulterado NO DISCO faz verifyRun retornar valid:false |
| `challenge-response` | src/vfa/challenge.js | `node src/index.js challenge evaluate --intent edit_file --target <path> --scope global --harness <id> --evidence <k1,k2>` | tests/vfa_challenge.test.js — challengeCommand via CLI: ação de alto risco sem evidência completa é DENY; harness instrucional vira posthoc_audit_only (nunca bloqueio pré-ação) |
| `meta-harness` | src/meta/orchestrator.js | `node src/index.js orchestrate <planId> --yes` | tests/meta_orchestrator.test.js + tests/orchestrate.test.js — reviewer (LLM) aprovando NUNCA salva um gate QG reprovado (regra de ouro); passo com debugger falha via git real, sem branch órfã |
| `output-guard` | hooks/hooks/_output_guard.py | `python hooks/hooks/stop.py < payload.json (transcript_path aponta pro transcript real)` | tests/test_stop_output_guard_rbac.py — viewer com segredo no transcript é BLOQUEADO (exit 1, decision:block); admin (role_level>=3) tem bypass; transcript limpo nunca bloqueia (sem falso-positivo) |
| `governance` | package.json (script sbom) | `npm sbom --sbom-format cyclonedx --omit dev` | tests/governance_sbom_real.test.js — CycloneDX bem-formado com manifesto real; FALHA de verdade (exit != 0, sem JSON válido) sem package.json com version pinada |
| `dream-freshness` | src/dream/freshness.js | `node src/index.js dream revoke <candidateId> --reason <texto> | dream stale <candidateId>` | tests/dream_freshness_cli.test.js — transição persiste no closeout.json (relido do disco); candidate fora de 'promoted' é recusado (sem salto de estado); candidate inexistente nunca finge sucesso; dream metrics/candidates refletem a mudança ponta a ponta |
| `type-coverage` | package.json (script coverage:ci) | `npm run coverage:ci (c8 --check-coverage --lines=70 --functions=72 --branches=65)` | tests/type_coverage_gate_real.test.js — c8 FALHA de verdade (exit != 0, ERROR reportado) quando o threshold não é atingido; passa quando é; thresholds do script nunca enfraquecidos silenciosamente |

#### enforced — 6 gates que BLOQUEIAM

Fonte: `src/skills/gate-registry.js (PROOF_GATES severity=hard)`.

| Gate | Perfis | Controle negativo |
|---|---|---|
| `verify` | all | verify.status != ready → ready:false |
| `dream-audit` | release/full | claim sem evidência/adapter → dream reprova |
| `graphify-freshness` | all | grafo stale/ausente → blocker |
| `git-tree` | all | árvore suja → blocker |
| `skill-gates` | all | gate pendente enforced → blocker |
| `headroom-routing-full` | full | perfil full promete routing default-on: sem proxy/tráfego provado é blocker, nunca só warning |

#### advisory — 3 gates que REPORTAM e não bloqueiam

Fonte: `src/skills/gate-registry.js (PROOF_GATES severity=advisory)`. Advisory nunca vira enforcement por omissão.

| Gate | Perfis | Controle negativo |
|---|---|---|
| `tool-readiness` | all | ferramenta ausente → warning (nunca bloqueia) |
| `headroom-routing` | release/quick | callable_not_routed → warning, nunca economia alegada (fora do perfil full) |
| `design-detector` | all | achado de contraste sem waiver → warning (advisory; só 1 regra do motor Impeccable vendorizada, S49.2A/B — nunca bloqueia release ainda) |

#### experimental — 2 (declaração manual)

**Não derivado.** declaração manual — não há registro legível por máquina (OBLIGATIONS existe mas ninguém o popula). Cada item cita a declaração real em código.

| Capacidade | Onde está declarado |
|---|---|
| Conector NotebookLM | src/commands/research.js — o próprio help declara "conector experimental (cloud, não-oficial)" |
| Query do NotebookLM | src/tools/notebooklm.js — "sem ambiente Python real pinado, sempre degrada honestamente" |

#### roadmap — 3 declarados e NÃO implementados

Fonte: `src/project-plan/pending-features.js (PENDING_FEATURES)`. Roadmap não é produto.

| Item | Estado |
|---|---|
| Abrir o dashboard | Painel de planos/tasks/runs — roadmap (contrato no PR futuro). |
| Deploy de preview | Deploy de pré-visualização — roadmap. |
| Deploy de produção | Deploy de produção — roadmap (exigirá confirmação explícita). |

<!-- END capability-bands (gerado) -->

### Disponivel conforme documentacao viva

- runtime local por manifest;
- contexto SQLite/FTS e scout;
- worktree lifecycle;
- verify e proof;
- policy e proveniencia;
- hooks reais em parte da matriz;
- Agent Factory e orquestracao governada;
- safe install/rollback;
- redacao/proxy e conectores sob opt-in.

### Condicional ou opt-in

- enforcement depende da API do harness;
- Devin depende de instalacao real;
- MCP/rede/cloud dependem de consentimento;
- Headroom depende de proxy e roteamento comprovados;
- ferramentas externas dependem de disponibilidade, versao e auth.

### Nao prometer sem implementacao e prova

- qualidade identica em modelos gratuitos e premium;
- Zero-Trust universal em todos os harnesses;
- isolamento perfeito apenas por Docker;
- economia percentual fixa de tokens;
- deploy universal de um botao;
- GUI para leigo absoluto;
- Organization Graph/AgentForce enterprise pronto;
- marketplace seguro e autogerenciado;
- qualquer item apenas descrito em PRD45–PRD50.

PRD e intencao de implementacao, nao release note.

## 24. Contribuicao e release

Fluxo esperado:

1. ler `CONTRIBUTING.md`, ADRs e policy;
2. criar plano e worktree;
3. escrever teste antes da correcao quando aplicavel;
4. implementar mudanca pequena;
5. rodar lint, types, JS, Python e E2E proporcional;
6. rodar Fallow/QG e proof;
7. atualizar docs e CHANGELOG sem inflar claims;
8. revisar diff e supply chain;
9. CI Linux/Windows/macOS;
10. publicar apenas a partir de tree limpa e artefato empacotado testado.

Comandos do repositorio:

```powershell
npm run lint
npm run typecheck:ts
npm test
npm run test:py
npm run coverage:ci
npm run test:e2e:lifecycle
npm run test:pack
npm run proof
```

## 25. Glossario e checklists

### Checklist antes de iniciar

- [ ] Estou na pasta correta?
- [ ] O projeto e novo ou existente?
- [ ] Li `consult`/`audit-only`?
- [ ] Tenho backup e Git limpo?
- [ ] O harness e o modelo estao disponiveis?
- [ ] Readiness informa o estado real das ferramentas?
- [ ] Nao ha secrets rastreados?

### Checklist antes de autorizar uma missao

- [ ] Objetivo e criterios de aceite estao claros?
- [ ] Paths e comandos permitidos estao limitados?
- [ ] Worktree esta definida?
- [ ] Rede, custo e cloud foram declarados?
- [ ] Ha limite de iteracoes e timeout?
- [ ] Existe rollback?

### Checklist antes de aceitar

- [ ] Diff revisado?
- [ ] App realmente executou?
- [ ] Health checks e testes passaram?
- [ ] UI foi observada quando aplicavel?
- [ ] Segredos nao aparecem no diff/log?
- [ ] `verify` e `proof` estao verdes no commit atual?
- [ ] Memoria e indices foram atualizados sem transcript bruto?

### Regra final

O GStack deve fazer autonomia parecer simples, mas nunca esconder o custo, o ator,
o risco ou a evidencia. A experiencia ideal nao e um agente que pede permissao para
tudo nem um agente totalmente solto. E uma missao aprovada, delimitada, observavel,
reversivel e encerrada por prova.
