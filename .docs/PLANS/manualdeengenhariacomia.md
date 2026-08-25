# Manual Completo de Engenharia de Software com IA

> Referencia independente de fornecedor para projetar, construir, testar e operar
> software com agentes de IA. O objetivo nao e ensinar prompts magicos: e tornar o
> processo repetivel, seguro, economico e verificavel.

## Sumario

1. Principios fundamentais
2. O papel humano e o papel da IA
3. Modelo operacional
4. Descoberta e requisitos
5. Arquitetura antes de codigo
6. Planejamento executavel
7. Engenharia de contexto
8. Memoria e continuidade
9. Prompts e contratos
10. Escolha de modelos e roteamento
11. Agentes, subagentes e paralelismo
12. Permissoes, isolamento e aprovacao
13. Git, branches e worktrees
14. Edicao segura de codigo
15. TDD e estrategia de testes
16. Quality gates e verificabilidade
17. Frontend, design e UX
18. Backend, APIs e dados
19. Seguranca e secrets
20. Runtime, containers e infraestrutura
21. Observabilidade e incidentes
22. MCPs, ferramentas e supply chain
23. Economia de tokens e FinOps
24. Loops autonomos e convergencia
25. Documentacao viva
26. Entrega, CI/CD e operacao
27. Metricas e maturidade
28. Playbooks
29. Antipadroes
30. Checklists finais
31. Laboratorio operacional completo
32. Observabilidade e SRE aplicado
33. Performance e capacidade
34. Sistemas distribuidos avancados
35. Platform Engineering e Golden Paths
36. FinOps cloud, local e IA
37. Governanca de IA e LLMOps
38. Engenharia de dados moderna
39. MLOps e operacao de modelos
40. Arquitetura mestre de referencia
41. Identidade, permissoes e compliance
42. Skills, hooks, roles e extensibilidade
43. MCP, A2A e interoperabilidade
44. UX/UI e interacao humano-IA
45. Modernizacao e engenharia reversa
46. Engenharia de produto e governanca tecnica
47. Referencia rapida profissional
48. Fine-tuning com dados internos
49. Casos de uso completos
50. Capstone, auditoria e certificacao

---

## 1. Principios fundamentais

Engenharia com IA continua sendo engenharia. O modelo acelera leitura, geracao,
hipoteses e automacao, mas nao remove causalidade, risco, trade-offs ou a necessidade
de prova.

### 1.1 Dez invariantes

1. **A intencao humana define o resultado.** O modelo nao escolhe sozinho o produto.
2. **Arquitetura precede geracao ampla.** Defina limites antes de preencher codigo.
3. **Contexto e selecionado, nao despejado.** Mais tokens podem piorar a resposta.
4. **Toda acao critica e observavel.** Quem, o que, onde, quando e resultado.
5. **Mudanca acontece em isolamento.** Branch/worktree/sandbox, nunca fe cega.
6. **Uma IA nao atesta o proprio trabalho.** Opiniao de modelo e advisory.
7. **Teste de arquivo nao e teste de comportamento.** Execute o sistema real.
8. **Autonomia e bounded.** Limite de escopo, iteracoes, tempo, custo e permissao.
9. **Sem evidencia, sem pronto.** Done e um estado provado.
10. **Documentacao nao pode superar a realidade.** Roadmap deve ser rotulado.

### 1.2 Verificabilidade proporcional

Nem toda pergunta merece uma investigacao longa. Use tres niveis:

| Nivel | Uso | Procedimento |
|---|---|---|
| EV0 | tarefa trivial e reversivel | sanity check curto, sem ferramentas extras |
| EV1 | implementacao comum | fontes locais, testes e contradicoes principais |
| EV2 | seguranca, arquitetura, release | adversarial, contraexemplos, fontes e provas |

Rigor sem proporcionalidade desperdia tempo; velocidade sem rigor acumula risco.

### 1.3 Padrao didatico deste manual

Quando um termo novo aparecer, leia-o por cinco perguntas:

1. **O que e?** Definicao em linguagem comum.
2. **Como se parece?** Estrutura, comando ou exemplo.
3. **Quando usar?** Problema que paga seu custo.
4. **Quando evitar?** Limite e alternativa mais simples.
5. **Como provar?** Teste ou evidencia que mostra que funcionou.

Exemplo: "cache" e uma copia temporaria para evitar trabalho repetido. Use em
leitura cara e repetida; evite em dado que precisa estar imediatamente atualizado
sem estrategia de invalidacao. Prove comparando latencia, acerto e consistencia.

Esse padrao evita decorar nomes. A decisao tecnica sempre volta ao problema,
trade-off e evidencia.

## 2. O papel humano e o papel da IA

**Caso de uso orientador:** uma equipe decide arquitetura com o humano e implementacao com o agente.

### Humano

- define problema, valor e restricoes;
- escolhe trade-offs irreversiveis;
- aprova arquitetura, risco, custo e deploy;
- revisa consequencias de negocio;
- assume responsabilidade pela entrega.

### IA

- explora codigo e documentacao;
- transforma requisitos em alternativas;
- escreve testes e implementacao;
- executa verificacoes autorizadas;
- resume evidencias e incertezas;
- sugere correcoes e documentacao.

### Regra de pair programming

O humano nao precisa digitar cada linha, mas precisa manter o direito de dizer o
que e sucesso. Nao corrigir manualmente codigo ruim pode ser util quando se exige
que o agente aprenda o erro, desde que o loop seja limitado e a correcao seja
verificada. Nao transforme isso em dogma: num incidente, a prioridade e restaurar
o sistema com seguranca.

## 3. Modelo operacional

**Caso de uso orientador:** uma feature percorre Ready, worktree, runtime, gates e closeout.

Use o ciclo:

```text
Discover -> Specify -> Plan -> Approve -> Isolate -> Implement
-> Run -> Observe -> Diagnose -> Repair -> Verify -> Review
-> Accept -> Ship -> Learn
```

Cada fase possui entrada, saida, owner e gate. O maior ganho de um agente nao vem
de escrever codigo rapidamente; vem de automatizar transicoes sem perder controle.

### Definition of Ready

Uma tarefa esta pronta para implementacao quando possui:

- problema e usuario afetado;
- comportamento atual e esperado;
- criterios de aceite observaveis;
- restricoes tecnicas e de negocio;
- riscos e dados sensiveis;
- arquivos/servicos provaveis;
- estrategia de teste e rollback.

### Definition of Done

Done exige:

- criterios executados;
- testes relevantes verdes;
- runtime observado;
- seguranca e diff revisados;
- documentacao atualizada;
- artefato reproduzivel;
- rollback conhecido;
- evidencia ligada ao commit.

## 4. Descoberta e requisitos

**Caso de uso orientador:** um SaaS inicia depois de persona, restricoes e aceite observavel.

### 4.1 Comece pelo problema

Pergunte:

1. Quem usa?
2. Qual decisao ou trabalho melhora?
3. Como faz hoje?
4. O que nao pode acontecer?
5. Qual e a menor demonstracao de valor?
6. Como saberemos que funcionou?

### 4.2 Brownfield

Em projeto existente, primeiro descubra:

- stack, package manager e comandos reais;
- boundaries de modulos;
- convencoes e ADRs;
- testes e CI;
- dados e migrations;
- secrets e integracoes;
- codigo alterado pelo usuario;
- divida conhecida.

Nao aplique template novo sobre um sistema vivo antes de entender ownership.

### 4.3 Especificacao executavel

Uma boa historia:

```text
Como <persona>, quero <capacidade>, para <resultado>.

Aceite:
- Dado <estado>, quando <acao>, entao <resultado observavel>.
- Erro <condicao> retorna <contrato> sem expor <dado sensivel>.
- Performance p95 <= <limite> sob <carga>.
```

## 5. Arquitetura antes de codigo

O arquiteto cria o esqueleto: contexto, componentes, contratos e constraints. A IA
preenche e refina sob esses limites.

### 5.1 Decisoes minimas

- monolito modular, monorepo ou servicos;
- fronteiras de dominio;
- modelo de dados;
- contratos de API/eventos;
- autenticacao/autorizacao;
- runtime e deploy;
- observabilidade;
- RTO/RPO;
- custo e escala;
- threat model.


### 5.1.1 O que significa cada formato de arquitetura

#### Monolito tradicional

**O que e:** aplicacao entregue como uma unica unidade. Interface, regras e acesso
a dados podem estar no mesmo repositorio e processo.

```text
app/
  controllers/ services/ models/ database/
```

**Use quando:** produto pequeno, um time e necessidade de entregar rapido.
**Evite quando:** o codigo nao possui boundaries e qualquer mudanca quebra tudo.
O problema nao e “ser um arquivo”; e acoplamento sem controle.

#### Monolito modular

**O que e:** continua sendo um deploy, mas o codigo e dividido em modulos de
negocio com interfaces explicitas. E como um predio unico com apartamentos
separados: compartilha infraestrutura, mas cada morador tem sua porta.

```text
src/modules/
  identity/{domain,application,adapters}
  billing/{domain,application,adapters}
  tasks/{domain,application,adapters}
src/shared/
```

```ts
// billing pode importar apenas a API publica de identity
import { getAccount } from "../identity/public.js";
// proibido: importar tabela/repository interno de identity
```

**Use quando:** um ou poucos times, transacoes compartilhadas e deploy simples.
**Evite quando:** modulos exigem escala, tecnologia ou ciclo de deploy realmente
independentes. **Prova:** teste arquitetural bloqueia imports internos cruzados.

#### Monorepo

**O que e:** estrategia de repositorio, nao de runtime. Varios apps e bibliotecas
vivem no mesmo Git. Um monorepo pode conter um monolito, microsservicos ou ambos.

```text
apps/web/       apps/api/       apps/worker/
packages/ui/    packages/contracts/    packages/config/
```

**Use quando:** mudancas atomicas cruzam apps, tooling e contratos compartilhados.
**Evite quando:** permissoes, tamanho e CI nao conseguem isolar times; multiplos
repositorios podem ser mais simples. **Prova:** CI executa apenas projetos afetados
sem permitir dependencias circulares.

#### Servicos

**O que e:** processos separados que se comunicam por rede ou mensagens. “Servico”
nao significa automaticamente “microsservico”. Uma API e um worker ja sao dois
servicos operacionais.

```text
web -> task-api -> postgres
                 -> queue -> email-worker
```

**Custo novo:** timeout, retry, autenticacao entre processos, observabilidade,
deploy e falha parcial.

#### Microsservicos

**O que e:** servicos pequenos alinhados a capacidades de negocio, com ownership e
deploy independentes. Nao e “quebrar por tabela”.

**Use quando:** times independentes, escalas diferentes e boundaries maduros.
**Evite quando:** um time pequeno ainda descobre o dominio. Um monolito modular
preserva a opcao de extrair depois. **Prova:** cada servico pode ser implantado e
restaurado sem coordenar release global.

#### Serverless

**O que e:** modelo operacional em que o provedor gerencia servidores e escala
funcoes/containers sob demanda. Servidores continuam existindo; voce nao os opera.

```text
HTTP event -> function -> managed database
queue event -> function -> object storage
```

**Use quando:** carga variavel, eventos independentes e time quer reduzir operacao.
**Evite quando:** processamento longo, latencia de cold start, lock-in ou custo
constante alto importam. Prove com carga e custo reais.

### 5.1.2 Como escolher: caso real

Uma startup com quatro pessoas cria SaaS de tarefas:

| Opcao | Beneficio | Custo | Decisao |
|---|---|---|---|
| monolito modular | deploy simples e boundaries | disciplina interna | **começar aqui** |
| monorepo | web/API/contratos juntos | CI mais complexo | usar se houver varios apps |
| microsservicos | deploy independente | rede/SRE/consistencia | adiar sem times separados |
| serverless | baixa operacao inicial | cold start/lock-in | usar em jobs event-driven |

A decisao muda quando evidencia muda. Registre em ADR.

### 5.1.3 RTO e RPO sem siglas soltas

- **RTO (Recovery Time Objective):** quanto tempo o sistema pode ficar fora. RTO de
  30 min significa restaurar o servico em ate 30 min.
- **RPO (Recovery Point Objective):** quanto dado pode ser perdido. RPO de 5 min
  exige backup/replicacao capaz de voltar a no maximo cinco minutos antes.

**Caso:** sistema de anotacoes pode aceitar RTO 4 h/RPO 1 h; pagamentos podem exigir
RTO 15 min/RPO proximo de zero. Prove restaurando backup, nao olhando se ele existe.
### 5.2 Stack Decision Record

Para cada ferramenta, registre uma frase por criterio:

| Criterio | Pergunta |
|---|---|
| Fit | resolve o core melhor que alternativas? |
| Performance | atende latencia, throughput e cold start? |
| Custo | custo total em escala e previsivel? |
| Seguranca | supply chain, CVEs e manutencao sao aceitaveis? |
| Maturidade | docs, comunidade e edge cases existem? |
| Ecossistema | evita reinventar infraestrutura? |
| DX | debug, deploy e manutencao sao sustentaveis? |

Nao adote porque e popular, familiar ou talvez util no futuro.

### 5.3 ADR

```markdown
# ADR-XXX: Titulo
Status: proposed | accepted | superseded
Contexto:
Decisao:
Alternativas:
Consequencias:
Evidencias:
Revisar em:
```

## 6. Planejamento executavel

**Caso de uso orientador:** checkout e dividido em contrato, backend, frontend e E2E.

Planos devem ser pequenos o bastante para verificar e grandes o bastante para
entregar valor.

Inclua:

- objetivo e nao objetivos;
- arquivos/componentes provaveis;
- sequencia e dependencias;
- testes primeiro;
- riscos;
- migracao e rollback;
- criterios de parada;
- comando de verificacao;
- artefatos esperados.

### Tamanho e incerteza

Escalas como 1, 2, 3, 5, 8, 13 podem ajudar a expressar incerteza crescente. Nao
use Fibonacci como algoritmo magico. Uma tarefa 13 deve ser decomposta porque a
incerteza, e nao a aritmetica, ficou alta.

### DAG de tarefas

Paralelize apenas nos independentes:

```text
schema -> backend -> integration tests
       -> frontend -> browser tests
docs ----------------> release
```

## 7. Engenharia de contexto

**Caso de uso orientador:** scout encontra tres trechos antes de abrir arquivos inteiros.

Contexto e o conjunto de informacoes disponiveis no momento de decidir. Engenharia
de contexto seleciona, ordena, comprime e atualiza esse conjunto.

### 7.1 Piramide de contexto

1. objetivo atual;
2. restricoes e criterios;
3. mapa de arquitetura;
4. decisoes relevantes;
5. arquivos e linhas citados;
6. diff atual;
7. falhas e evidencias;
8. historico somente quando necessario.

### 7.2 Busca antes de leitura

Use indice, AST, FTS, `rg`, glob e leitura direcionada. Um subagente scout deve ser
read-only e devolver `arquivo:linha`, motivo e confianca. Ele nao deve editar,
ler `.env*` ou enviar codigo para rede sem consentimento.

### 7.3 Fast Context

Recuperacao especializada pode acelerar grandes codebases se provar melhor
precision/recall e menor custo que a busca local. Ative quando:

- repositorio e grande;
- busca local tem baixa confianca;
- pergunta cruza muitos modulos;
- provider barato esta disponivel;
- ganho esperado supera custo e privacidade.

Nao use por padrao, como MCP global ou substituto de grafo/FTS.

### 7.4 Context pollution

Evite:

- arquivos inteiros por precaucao;
- logs sem limite;
- stack traces repetidos;
- transcript de sessoes antigas;
- documentos conflitantes sem freshness;
- saidas de ferramentas sem redacao.

## 8. Memoria e continuidade

**Caso de uso orientador:** nova sessao recebe delta e ultimo gate, nao transcript inteiro.

Separe:

| Tipo | Conteudo | Duracao |
|---|---|---|
| Working memory | estado da tarefa atual | sessao |
| Journal | passos e resultados | execucao |
| Project memory | decisoes e padroes | projeto |
| Knowledge base | documentacao validada | longa |
| Organization memory | politicas e ativos | corporativa |

### 8.1 Replay

Cada etapa gera recibo com input hash, output hash, status e dependencia. Ao
retomar, pule somente etapa cujo contrato ainda e valido. Mudanca de input invalida
o cache dependente.

### 8.2 Closeout

Ao fechar sprint:

- resumo do que mudou;
- decisoes e razoes;
- evidencias;
- problemas remanescentes;
- proxima acao;
- indices atualizados;
- candidatos de aprendizado em quarentena.

### 8.3 Memoria nao e autoridade automatica

Texto produzido por modelo pode conter prompt injection. Promova conhecimento
apenas com source lock, dedupe, revisao, teste e consentimento.

## 9. Prompts e contratos

Prompt bom e um contrato breve, nao uma enciclopedia.

### Estrutura

```text
Papel: responsabilidade concreta.
Objetivo: resultado observavel.
Contexto: referencias minimas.
Restricoes: seguranca, escopo e estilo.
Processo: etapas e ferramentas permitidas.
Aceite: comandos e evidencias.
Saida: schema/formato.
Parada: quando concluir ou escalar.
```

### Protocolo epistemico

Para tarefas nao triviais:

> Verifique premissas relevantes, procure contradicoes e contraexemplos, declare
> incerteza e prefira dizer que faltam dados a inventar conclusoes.

Em tarefa trivial, use somente sanity check. Obrigar debate adversarial para tudo
aumenta custo e pode piorar fluidez.

### Nao confundir instrucao com controle

"Nao leia secrets" num prompt e mais fraco que policy que bloqueia a ferramenta.
Use prompts para orientar; use software para impor.

## 10. Escolha de modelos e roteamento

**Caso de uso orientador:** exploracao usa modelo barato e seguranca usa tier forte.

### 10.1 Capacidade, nao marca

Classifique tarefa:

- exploracao;
- planejamento;
- implementacao;
- review;
- arquitetura;
- seguranca;
- sintese;
- visao/UI.

Mapeie para tiers `cheap`, `default`, `strong` e fallback. O usuario escolhe perfil
de resultado, nao precisa decorar modelos.

### 10.2 Perfis

| Perfil | Prioridade |
|---|---|
| Economico | menor custo, mais gates e decomposicao |
| Balanceado | custo/qualidade |
| Qualidade | modelos fortes em fases criticas |
| Offline | privacidade e disponibilidade local |
| Privacidade | minimiza envio externo |

### 10.3 Receipt de roteamento

Registre:

- harness e modelo;
- tarefa e tier;
- motivo;
- custo/tokens estimados e medidos;
- fallback;
- limites de quota;
- dados enviados.

### 10.4 Modelos gratuitos

Um fluxo pode ser consistente entre free e premium, mas a qualidade nao sera
identica. Compense modelo mais fraco com tarefas menores, contexto melhor, testes,
review independente e limites. Nunca prometa equivalencia.

## 11. Agentes, subagentes e paralelismo

**Caso de uso orientador:** frontend e backend paralelizam apenas depois do contrato.

### 11.1 Papeis

- planner cria plano e rubrica;
- scout encontra contexto sem editar;
- producer implementa;
- verifier executa aceitacao;
- reviewer procura falhas;
- security auditor avalia ameacas;
- supervisor controla estado, budget e parada.

Papeis especializados precisam de conhecimento e ferramentas diferentes, nao
apenas nomes diferentes.

### 11.2 Independencia

O reviewer nao recebe apenas a narrativa do producer; recebe requisitos, diff e
evidencias. Idealmente usa contexto limpo e, quando util, outro modelo.

### 11.3 Paralelismo seguro

Antes de fan-out:

- tarefas independentes;
- ownership de arquivos;
- worktree por agente;
- limite de concorrencia;
- quota do provider;
- custo previsto;
- estrategia de merge;
- gate global.

Paralelismo sem DAG cria colisao e duplica contexto.

## 12. Permissoes, isolamento e aprovacao

### 12.1 Policy

Use `allow`, `ask`, `deny` e default, com precedencia inequivoca e testes. Exemplos:

```json
{
  "permissions": {
    "allow": ["Read(src/**)", "Exec(git status)", "Exec(npm test)"],
    "ask": ["Write(src/**)", "Network(*)"],
    "deny": ["Read(.env*)", "Exec(sudo *)", "Exec(rm -rf *)"]
  }
}
```

### 12.2 Aprovacao por missao

Em vez de confirmar cada comando, aprove um envelope:

- hash do plano;
- paths;
- comandos/classes;
- worktree;
- rede;
- tempo, tokens e dinheiro;
- expiracao;
- criterios de pausa.

Qualquer desvio invalida a lease e pede nova decisao.

### 12.3 Sandbox

Camadas crescentes:

1. worktree;
2. usuario de SO restrito;
3. container rootless;
4. sandbox de syscall (gVisor);
5. microVM (Firecracker);
6. runner descartavel remoto.

Escolha proporcional ao risco. Docker com volume de escrita e socket montado nao e
isolamento forte.

## 13. Git, branches e worktrees

**Caso de uso orientador:** agente trabalha em worktree sem apagar mudancas do usuario.

### Fluxo

1. tree limpa ou mudancas do usuario identificadas;
2. branch/worktree por tarefa;
3. commits atomicos;
4. diff pequeno e revisavel;
5. rebase/merge consciente;
6. CI e proof;
7. merge humano ou policy aprovada.

Nunca reverta mudanca desconhecida para "limpar" o repo. Trate-a como do usuario.

### Commit

Descreva problema e razao, nao apenas arquivos. Nao inclua segredo, output gerado
desnecessario ou refactor alheio.


### 13.1 Branch, worktree e fork: diferenca pratica

- **Branch:** ponteiro Git para uma linha de mudancas. Nao cria outra pasta.
- **Worktree:** outra pasta ligada ao mesmo repositorio, normalmente em outro
  branch. Permite dois agentes trabalharem simultaneamente sem trocar arquivos.
- **Fork:** copia do repositorio em outra conta/servidor, usada para contribuicao ou
  governanca independente.

```powershell
git switch -c feat/tasks
git worktree add ..\tasks-review -b review/tasks
git worktree list
```

**Caso:** Claude implementa em `feat/tasks`; Codex revisa numa worktree somente de
leitura. O branch principal preserva mudancas do usuario. Worktree nao e sandbox de
seguranca: comandos ainda rodam na mesma maquina.


### 13.2 Merge, rebase e cherry-pick

- **Merge:** une duas historias e preserva bifurcacao.
- **Rebase:** reaplica commits sobre nova base; nao use em historia compartilhada
  sem coordenacao.
- **Cherry-pick:** copia commits especificos; util para hotfix, mas pode duplicar
  mudancas.

Prove integracao rodando testes depois da combinacao, nao apenas em cada branch.

## 14. Edicao segura de codigo

**Caso de uso orientador:** hash stale rejeita edicao no trecho errado.

### 14.1 Patches estruturados

Prefira AST ou patch explicito a substituicao textual ampla. Preserve formatacao e
encoding existentes.

### 14.2 Hash-anchored edit

Ao ler, associe cada trecho a um hash. Antes de editar, valide o hash. Se mudou,
releia e recalcule. Isso previne stale edits e edicao na ocorrencia errada.

Essa tecnica melhora a seguranca do editor, mas so funciona universalmente se o
harness usar a ferramenta de edicao fornecida. Uma instrucao em Markdown nao
substitui integracao real.

### 14.3 Concorrencia

Dois agentes nao devem editar a mesma linha sem coordenacao. Detecte overlap antes
do merge e rode testes depois da sintese.

## 15. TDD e estrategia de testes



### 15.1 Piramide moderna

- unitarios para logica;
- property-based/fuzz para invariantes;
- contract tests para fronteiras;
- integration tests com dependencias reais controladas;
- E2E para jornadas criticas;
- visual/accessibility para UI;
- chaos/fault injection para resiliencia;
- golden tests para artefatos gerados.

### 15.2 TDD

1. escreva teste que falha pela razao certa;
2. implemente o minimo;
3. veja passar;
4. refatore;
5. rode regressao.

Nao escreva dezenas de mocks que apenas repetem a implementacao. Um teste que
confirma `.mcp.json` criado nao prova que o MCP autorizou corretamente uma acao.

### 15.3 E2E operacional

Empacote como usuario, instale em ambiente limpo, execute backend real, provoque
falhas e compare artefatos. Diferencie teste simulado de prova operacional.

### 15.4 Flakes

Nao aumente timeout automaticamente. Primeiro identifique handles, corrida, IO,
processos orfaos e dependencia externa. Timeout calibrado precisa de medida e
override, sem mascarar hang.


### 15.5 O que cada teste realmente prova

| Tipo | Pergunta | Exemplo | Nao prova |
|---|---|---|---|
| unitario | regra isolada funciona? | titulo invalido falha | banco/API real |
| integracao | componentes conversam? | repository + Postgres | jornada no browser |
| contrato | produtor/consumidor concordam? | OpenAPI/event schema | backend disponivel |
| E2E | usuario conclui jornada? | criar tarefa no browser | todas combinacoes |
| visual | layout mudou indevidamente? | screenshot em 3 viewports | usabilidade completa |
| carga | suporta demanda? | p95 com 20 req/s | seguranca |
| seguranca | abuso e bloqueado? | cross-tenant/secret canary | logica de negocio total |
| mutation | testes detectam codigo errado? | mutante sobrevivente | producao real |

**Caso real:** `.mcp.json` criado passa em teste unitario do instalador. Um E2E sobe
o servidor e tenta uma tool proibida; somente o segundo prova enforcement.


### 15.6 Mock, stub, fake e testcontainer

- **Stub:** devolve resposta predeterminada.
- **Mock:** verifica interacao esperada.
- **Fake:** implementacao simplificada funcional, como repository em memoria.
- **Testcontainer:** dependencia real descartavel em container.

Use fake para regra rapida e Postgres real para SQL/migration. Mockar tudo cria
teste verde de um mundo que nao existe.

## 16. Quality gates e verificabilidade

### Gate deterministico

Entradas e saidas tipadas, exit codes, timeout e evidencia. Exemplos:

- lint;
- types;
- unit/integration/E2E;
- SAST/dependency audit;
- secret scan;
- migrations;
- performance budget;
- accessibility;
- policy;
- clean tree/release metadata.

### VFA

Action attestation gera recibo de cada acao critica. Provenance log encadeia hashes.
Audit agents procuram desvios. Challenge-response exige justificativa antes de
elevar risco. Controlador bloqueia quando justificativa ou policy falha.

Integridade de log nao prova correcao semantica. Combine VFA com testes e review.

### Claims

Cada claim deve mapear para uma evidencia atual:

```text
claim -> criterio -> teste -> artefato -> commit -> validade
```

## 17. Frontend, design e UX

**Caso de uso orientador:** dashboard e testado em teclado, mobile, console e rede.

### 17.1 Intake visual obrigatorio

Antes de codigo:

- design system existente?
- marca, tokens e componentes?
- referencias desejadas e indesejadas?
- personas e tarefa principal?
- densidade, tom e acessibilidade?
- desktop, mobile e breakpoints?

Se nao houver sistema, proponha duas ou tres direcoes pequenas e aprove uma.



### 17.2 Design tokens

Centralize cor, tipografia, espacamento, radius, sombra, motion e z-index. Componentes
devem consumir tokens, nao valores aleatorios.

### 17.3 QA de multiplas lentes

- QA: quebra inputs e estados;
- engenharia: console, rede, loading e race;
- seguranca: tokens no DOM/storage/log;
- acessibilidade: teclado, contraste, labels;
- produto: copy, hierarquia e fluxo;
- visual: consistencia, responsividade e overflow.

Teste no navegador real. Screenshot bonita nao prova fluxo.

## 18. Backend, APIs e dados

**Caso de uso orientador:** OpenAPI e constraint SQL preservam o contrato.

### 18.1 Contract-first

Defina OpenAPI/GraphQL/event schema antes de gerar clientes. Versione contratos e
teste compatibilidade.

### 18.2 Banco

- migrations reversiveis quando possivel;
- constraints no banco;
- transacoes para invariantes;
- indices medidos;
- backup/restore testado;
- dados de teste isolados;
- menor privilegio.

### 18.3 APIs

- validacao na borda;
- authn/authz separadas;
- idempotencia;
- rate limit;
- timeouts e retries somente em operacoes seguras;
- erros tipados sem dados internos;
- tracing correlation ID.

### 18.4 Health

Liveness diz se o processo vive; readiness verifica dependencias necessarias. Nao
retorne 200 fixo enquanto banco e fila estao indisponiveis.

## 19. Seguranca e secrets

**Caso de uso orientador:** policy bloqueia leitura de .env antes da tool call.

### 19.1 Threat modeling

Mapeie ativos, atores, trust boundaries, entradas, abuso e mitigacoes. Para agentes,
inclua prompt injection, tool injection, exfiltracao, poisoned memory, supply chain,
RCE, confused deputy e privilege escalation.

### 19.2 Secrets

- keychain/vault;
- injecao em memoria/processo;
- rotacao;
- redacao antes de log/output;
- nunca em prompt, Git ou screenshot;
- acesso por tarefa e prazo.

### 19.3 Output guard

Scanner pos-resposta detecta, mas nao previne exposicao. Para prevenir, intercepte
antes de renderizar. Declare cobertura por harness; proxy opt-in nao e universal.

### 19.4 Baseline de container

- `.dockerignore` exclui `.env`, `.git`, deps e caches;
- multi-stage;
- runtime sem dev/debug;
- non-root;
- filesystem read-only quando possivel;
- capabilities removidas;
- imagens fixadas por digest;
- scan e SBOM;
- health real.

## 20. Runtime, containers e infraestrutura

**Caso de uso orientador:** supervisor sobe API e banco por health.

### 20.1 Dev runtime

Um supervisor robusto gerencia servicos, portas, dependencias, health, logs,
restart bounded e shutdown da arvore. Arquivo de manifest e input nao confiavel:
valide comandos, paths e escape de workspace.

### 20.2 Docker Compose

Use health conditions, redes separadas, volumes nomeados, profiles e secrets.
Evite `latest`, root, porta administrativa publica e bind mount amplo.

### 20.3 Producao

Dev Container nao e imagem de producao. Producao exige imagem minima, imutavel,
config externa, rollout, rollback, observabilidade e limites.

### 20.4 Kubernetes

Adote apenas quando complexidade operacional se justificar. Defina requests/limits,
probes, PDB, network policies, service accounts, secrets e GitOps. IA nao torna
Kubernetes necessario por padrao.


### 20.5 Container, Compose e Kubernetes em linguagem comum

- **Imagem:** pacote imutavel com aplicacao e runtime.
- **Container:** processo isolado iniciado a partir da imagem.
- **Volume:** dado persistente fora da camada descartavel do container.
- **Docker Compose:** descreve varios containers de uma aplicacao numa maquina.
- **Kubernetes:** controla containers em um cluster de maquinas, reconciliando o
  estado desejado.

**Caso 1:** API + Postgres local. Compose e suficiente.
**Caso 2:** produto com dezenas de servicos, alta disponibilidade, rollout e times
de plataforma. Kubernetes pode pagar seu custo.
**Evite Kubernetes:** MVP de um servico em uma VM/PaaS. Orquestrador adiciona RBAC,
rede, storage, upgrades e on-call.

```text
Dockerfile -> imagem
compose.yaml -> ambiente local/multi-container
Deployment -> replicas/rollout no Kubernetes
Service -> endereco estavel
Ingress/Gateway -> entrada HTTP
```

**Prova:** matar um pod e observar reposicao nao prova recuperacao de dados. Teste
readiness, rollout, restore e indisponibilidade de zona conforme o claim.

Nunca use `while not done` sem limite. Defina 3 a 5 iteracoes como ponto inicial,
ajustado por risco e evidencia.

## 21. Observabilidade e incidentes

### Tres sinais e traces

- logs estruturados e redigidos;
- metricas de latencia, trafego, erros e saturacao;
- traces distribuidos;
- eventos de agente: modelo, tool, custo, gate e retry.

### SLO

Defina SLI/SLO e error budget. Exemplo: 99,9% de requests elegiveis em menos de
500 ms por 30 dias. Sem SLO, alerta vira ruido.

### Incidente

1. detectar;
2. conter;
3. preservar evidencias;
4. restaurar;
5. comunicar;
6. identificar causas tecnicas e sistemicas;
7. criar acoes com owner e prazo;
8. testar a mitigacao.

Nao permita que agente execute remediacao destrutiva sem policy e rollback.


### 21.1 Metricas, logs e traces

- **Metrica:** numero agregado ao longo do tempo, como taxa de erros. Boa para
  detectar que algo mudou.
- **Log:** registro de evento individual. Bom para explicar o que ocorreu.
- **Trace:** caminho de uma requisicao por servicos. Bom para localizar onde atrasou.

**Caso:** p95 sobe. Metrica detecta; trace aponta query; log mostra tenant/request.
Nenhum deles deve conter secret.


### 21.2 SLI, SLO, SLA e error budget

- **SLI:** medida, por exemplo proporcao de requests bons.
- **SLO:** meta interna, por exemplo 99,9% por 30 dias.
- **SLA:** compromisso contratual e possivel penalidade.
- **Error budget:** falha permitida pelo SLO. Em 99,9%, sobra cerca de 0,1%.

Se o budget queima rapido, reduza risco e priorize confiabilidade. Nao use 100% sem
necessidade: custo cresce e ainda nao elimina falha.

```text
format/lint -> typecheck -> unit -> integration -> security
-> build -> package -> clean install -> E2E -> SBOM/sign
-> staged deploy -> smoke -> promote -> observe
```

## 22. MCPs, ferramentas e supply chain

**Caso de uso orientador:** MCP permite listar, pede para criar e nega excluir.

### 22.1 Menor superficie

Cada tool amplia privilegio e contexto. Instale sob demanda. Distingua descoberta,
instalacao, autenticacao, registro, permissao e chamada comprovada.

### 22.2 Project-scoped

Prefira config local ao projeto. Escrita global requer preview, backup, manifest,
consentimento e restore.

### 22.3 Proveniencia

Fixe versao/commit, valide hash e licenca, gere SBOM, escaneie dependencias e
preserve NOTICE. Nao copie repositorio externo inteiro sem analisar licenca,
ownership, manutencao e superficie de ataque.

### 22.4 Vendor ou adapter

Vendorize apenas logica pequena, estavel, auditavel e licenciada quando o controle
compensa a manutencao. Ferramentas pesadas entram por adapter com contrato,
normalizacao de erro e fallback seguro.


### 22.5 MCP, adapter, vendoring, SBOM e SLSA

- **MCP:** protocolo para um agente descobrir e chamar tools/resources. Nao torna a
  tool segura; auth e policy continuam necessarias.
- **Adapter:** camada pequena que traduz seu contrato para uma ferramenta externa.
  Trocar Graphify por outro indexador altera o adapter, nao o core.
- **Vendoring:** copiar codigo de terceiro para o repositorio. Voce assume updates,
  CVEs, licenca e manutencao.
- **SBOM:** lista de componentes do artefato, como ingredientes de um produto.
- **SLSA/proveniencia:** evidencia de como, onde e a partir de qual source o artefato
  foi construido.

**Caso de decisao:** um parser de 200 linhas, MIT, estavel e criticamente adaptado
pode ser vendorizado com NOTICE/hash. Um motor de 100 mil linhas fica externo via
adapter. Repositorio sem licenca nao concede direito de copiar.

**Prova:** reconstrua artifact a partir do commit, valide hash/SBOM e simule troca do
backend pelo adapter.
1. especificar comportamento;
2. mapear arquitetura;
3. escrever testes;
4. criar worktree;
5. implementar minimo;
6. executar runtime;
7. QA e security;
8. review independente;
9. proof;
10. docs e closeout.

## 23. Economia de tokens e FinOps

**Caso de uso orientador:** context delta reduz custo sem claim inventado.

### Hierarquia de economia

1. evitar tarefa desnecessaria;
2. decompor corretamente;
3. recuperar somente contexto relevante;
4. cachear resultado valido;
5. comprimir logs com perdas controladas;
6. usar modelo barato na fase adequada;
7. parar cedo ao atingir o gate;
8. impedir loops repetitivos;
9. medir tokens evitados, nao inventar dolares.

### Cache

Chave inclue input, versao do modelo/tool, commit, config e policy. Cache stale pode
economizar tokens e produzir codigo errado.

### Budget indivisivel

Defina budget global da missao e distribua entre subagentes. Um agente nao ganha
budget infinito porque outro economizou. Reserve margem para verificacao final.

### Politica aurea como experimento

Razoes inspiradas na proporcao aurea podem ser testadas para dividir budget entre
execucao e verificacao, mas nao possuem autoridade cientifica automatica. Promova
somente se experimento fora da calibracao reduzir custo sem degradar sucesso.

## 24. Loops autonomos e convergencia

**Caso de uso orientador:** fingerprint repetido abre circuit breaker.

### 24.1 Circuit breaker


### 24.2 Parada

Pare quando:

- todos os criterios passam;
- nao ha findings bloqueantes;
- melhoria marginal ficou abaixo do limiar;
- repeticao/oscilacao detectada;
- budget acabou;
- nova decisao humana e necessaria.

### 24.3 Deteccao de loop

Calcule fingerprints de erro, diff e plano. Detecte:

- mesma falha sem progresso;
- alternancia A/B;
- diff crescente sem novos testes verdes;
- recontextualizacao repetida;
- chamadas redundantes.

### 24.4 Retry

Retry apenas falha transitoria e operacao idempotente. Use backoff exponencial com
jitter e limite. Erro de auth, schema ou policy exige correcao, nao retry.

### 24.5 Escalada

Entregue ao humano: objetivo, tentativas, erros persistentes, diffs, evidencias,
custo e opcoes. Nao diga apenas "nao consegui".

## 25. Documentacao viva

### Quatro camadas

1. **Visao:** por que existe e principios duradouros.
2. **Produto:** personas, jornadas e claims.
3. **Arquitetura:** componentes, contratos, ADRs e threat model.
4. **Evidencia:** testes, proof, benchmarks e incidentes.

### Trilha de rastreabilidade

```text
pesquisa/conversa bruta
-> achado de usuario
-> requisito validado
-> PRD
-> ADR
-> codigo e testes
-> proof
-> documentacao publica
```

Conversa e pesquisa, nao fonte canonica. Extraia decisoes e descarte afirmacoes sem
evidencia. Documente estado: proposed, accepted, implemented, verified, deprecated.

### Docs-as-code

- links verificados;
- exemplos executados;
- schema versionado;
- owner e data de revisao;
- changelog;
- docs em mais de um idioma a partir de fonte canonica;
- CI detectando docs stale.

## 26. Entrega, CI/CD e operacao

**Caso de uso orientador:** CI instala pacote real em runner limpo.

### Pipeline



### Release

- version bump coerente;
- CHANGELOG;
- tree limpa;
- artefato empacotado testado, nao apenas source tree;
- CI nos SOs suportados;
- assinatura/proveniencia;
- rollback exercitado;
- claims limitados ao proof.

### Deploy

Canary ou blue/green para risco alto. Migração de banco deve respeitar
compatibilidade expand/contract. Monitorar depois do deploy e abortar por SLO.

## 27. Metricas e maturidade

**Caso de uso orientador:** time compara lead time, defeitos e tokens por aceite.

### Produto

- tempo da intencao ao primeiro preview;
- taxa de golden path sem intervencao;
- taxa de sucesso na primeira entrega;
- tempo para desfazer;
- abandono no onboarding.

### Engenharia

- change failure rate;
- lead time;
- MTTR;
- flaky test rate;
- escaped defects;
- cobertura de jornadas, nao so linhas.

### Agentes

- task success por modelo e classe;
- iteracoes ate convergir;
- tokens por tarefa aceita;
- context reuse;
- approvals por missao;
- bloqueios corretos/falsos;
- intervencoes humanas;
- taxa de rollback.

### Escala de maturidade

| Nivel | Estado |
|---|---|
| 0 | chat e copia/cola |
| 1 | assistente com Git |
| 2 | regras, testes e contexto |
| 3 | worktrees, gates e journal |
| 4 | roteamento, proveniencia e loops bounded |
| 5 | produto verificavel, multi-harness e operacao governada |

## 28. Playbooks

### 28.1 Nova feature



### 28.2 Bug

1. reproduzir;
2. coletar evidencia;
3. reduzir caso;
4. escrever regression test;
5. achar causa raiz;
6. corrigir;
7. testar adjacencias;
8. revisar risco;
9. documentar aprendizado.

### 28.3 Refactor

Congele comportamento com caracterizacao, meca baseline, mude em passos pequenos,
rode testes a cada passo e compare performance. Nao misture nova feature.

### 28.4 Dependencia nova

Fit, licenca, manutencao, CVEs, tamanho, transitive deps, alternativas, adapter,
fallback e plano de remocao.

### 28.5 Incidente de secret

Pare propagacao, revogue/rotacione, remova de logs e history de forma coordenada,
avalie exposicao, notifique responsaveis, corrija causa e adicione teste.

### 28.6 Tarefa de UI

Intake de design, tokens, prototipo pequeno, implementacao, navegador real, lentes
de QA, a11y, performance e aceite visual.

## 29. Antipadroes

**Caso de uso orientador:** auditor corrige installed para callable_not_routed.

- pedir "crie o sistema inteiro" sem arquitetura;
- carregar o repositorio inteiro no prompt;
- usar LLM para aprovar LLM;
- chamar mock de E2E;
- declarar ferramenta ativa porque esta instalada;
- habilitar bypass porque existe Docker;
- guardar `.env` em worktree;
- retry infinito;
- paralelizar tarefas sobrepostas;
- criar dezenas de agentes com o mesmo prompt;
- instalar MCP global sem consentimento;
- reescrever config do usuario;
- copiar projeto externo inteiro sem licenca/adapter;
- autoaprimoramento alterando core sem revisao;
- publicar benchmark de outro modelo como garantia propria;
- declarar 10/10 sem teste em maquina limpa;
- documentar roadmap no tempo presente.

## 30. Checklists finais

**Caso de uso orientador:** checklist impede publicar sem rollback.

### Antes do codigo

- [ ] problema e persona definidos;
- [ ] criterios executaveis;
- [ ] arquitetura e ADRs proporcionais;
- [ ] threat model;
- [ ] contexto minimo identificado;
- [ ] plano, budget e rollback;
- [ ] isolamento preparado.

### Antes da autonomia

- [ ] policy allow/ask/deny;
- [ ] worktree/sandbox;
- [ ] paths e comandos limitados;
- [ ] secrets fora do alcance;
- [ ] rede e custo declarados;
- [ ] iteration cap e timeout;
- [ ] journal e kill switch;
- [ ] aprovacao por missao.

### Antes do merge

- [ ] diff compreendido;
- [ ] testes verdes e relevantes;
- [ ] E2E real para jornada critica;
- [ ] security/dependency/secret scans;
- [ ] runtime observado;
- [ ] performance sem regressao relevante;
- [ ] docs e migrations;
- [ ] review independente;
- [ ] proof ligado ao commit.

### Antes da producao

- [ ] artefato reproduzivel e assinado;
- [ ] secrets via vault;
- [ ] imagem non-root e minima;
- [ ] health/readiness reais;
- [ ] observabilidade e alertas;
- [ ] migration e rollback testados;
- [ ] canary/staged rollout;
- [ ] owner de incidente;
- [ ] claims publicos sustentados por evidencia.

## 31. Laboratorio operacional completo

### 31.0 Windows 11, PowerShell e WSL2

**Caso de uso:** um time usa Windows no host e toolchain Linux. Guarde repositorios
Linux em `~/projects` dentro do WSL2, nao compartilhe `node_modules` com Windows.

```powershell
Get-Location; Test-Path package.json
node --version; npm --version; git --version
wsl --status; docker compose version
```

PowerShell e Bash possuem quoting diferente; `tmux` nao e requisito cross-platform.

Esta secao transforma os principios anteriores em artefatos executaveis. Os
formatos de configuracao de harness mudam; valide sempre com a ajuda oficial.

### 31.1 Dev Container seguro

`.devcontainer/devcontainer.json`:

```json
{
  "name": "ai-dev",
  "build": { "dockerfile": "Dockerfile", "context": ".." },
  "remoteUser": "node",
  "workspaceFolder": "/workspace",
  "workspaceMount": "source=${localWorkspaceFolder},target=/workspace,type=bind",
  "forwardPorts": [3000],
  "postCreateCommand": "npm ci && npm test",
  "runArgs": ["--cap-drop=ALL", "--security-opt=no-new-privileges:true"]
}
```

```dockerfile
FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends git python3 ripgrep \
 && rm -rf /var/lib/apt/lists/*
USER node
WORKDIR /workspace
```

**Prova:** `id` nao retorna root; Docker socket nao esta montado; `npm ci && npm
test` passa do zero. **Limite:** bind mount ainda permite alterar o projeto. Docker
nao torna bypass irrestrito seguro.

### 31.2 Missao aprovada, em vez de dezenas de yes

```json
{
  "planHash": "sha256:...",
  "workspace": ".worktrees/task-api",
  "expiresAt": "2026-07-22T18:00:00Z",
  "allow": ["Read(src/**)", "Write(src/**)", "Write(tests/**)",
            "Exec(npm test)", "Exec(npm run typecheck)", "Exec(git diff)"],
  "ask": ["Network(*)", "Write(package*.json)", "Exec(docker compose *)"],
  "deny": ["Read(.env*)", "Exec(sudo *)", "Exec(git push *)"],
  "budget": { "iterations": 3, "minutes": 30, "tokens": 50000 }
}
```

Esse e um contrato conceitual portavel, nao configuracao nativa universal. Desvio
de path, rede, arquitetura, secret, deploy ou budget invalida a lease.

### 31.3 Caso de uso com TDD

```ts
export type Task = Readonly<{ id: string; title: string; completed: boolean }>;
export function makeTask(input: { id: string; title: string }): Task {
  const title = input.title.trim();
  if (title.length < 3 || title.length > 120) throw new Error("TASK_TITLE_INVALID");
  return Object.freeze({ id: input.id, title, completed: false });
}
```

```ts
import test from "node:test";
import assert from "node:assert/strict";
test("normaliza uma tarefa", () => {
  assert.deepEqual(makeTask({ id: "1", title: "  Publicar manual  " }),
    { id: "1", title: "Publicar manual", completed: false });
});
test("rejeita titulo invalido", () => {
  assert.throws(() => makeTask({ id: "1", title: "x" }), /TASK_TITLE_INVALID/);
});
```

O teste observa invariante, nao linha interna. Escreva-o falhando antes do codigo.

### 31.4 Gate sem shell injection

```js
import { spawnSync } from "node:child_process";
const steps = [["types", "npm", ["run", "typecheck"]], ["tests", "npm", ["test"]]];
for (const [name, command, args] of steps) {
  const result = spawnSync(command, args, { shell: false, stdio: "inherit", timeout: 300000 });
  if (result.error || result.status !== 0) {
    console.error(`gate failed: ${name}`);
    process.exit(1);
  }
}
```

Passe argumentos em array. Valide paths resolvidos dentro do workspace.

### 31.5 Loop bounded e retry correto

```ts
for (let attempt = 1; attempt <= 3; attempt++) {
  const change = await implement();
  const gate = await verify(change);
  if (gate.ok) return { status: "verified", attempt };
  if (!gate.retryable) return { status: "escalated", evidence: gate };
  const delay = Math.min(30000, 500 * 2 ** (attempt - 1)) + Math.random() * 250;
  await new Promise(resolve => setTimeout(resolve, delay));
}
return { status: "escalated", reason: "iteration_cap" };
```

Fingerprint erro, diff e plano. Pare em repeticao, oscilacao A/B ou diff crescente
sem novo gate verde. Auth, schema e policy nao sao falhas retryable.

### 31.6 Context pack e retomada

```json
{
  "objective": "Adicionar POST /tasks",
  "acceptance": ["201 valido", "400 invalido"],
  "decisions": ["docs/adr/0001-modular-monolith.md"],
  "citations": ["src/application/create-task.ts:1-20"],
  "changedFiles": ["tests/create-task.test.ts"],
  "lastGate": { "name": "test", "status": "failed", "fingerprint": "E400" },
  "forbidden": [".env*", "dist/**"]
}
```

Na retomada, carregue o delta; nao o transcript. Invalide receipts quando commit,
policy ou input mudar. Headroom instalado nao economiza tokens sem rota comprovada.

### 31.7 Design gate e navegador real

```yaml
design_intake:
  existing_system: "nenhum"
  direction: "operacional, claro, denso"
  breakpoints: [360, 768, 1280]
  accessibility: WCAG_2_2_AA
  approved: false
```

```ts
test("usuario cria tarefa", async ({ page }) => {
  const errors = [];
  page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto("/");
  await page.getByLabel("Titulo").fill("Publicar manual");
  await page.getByRole("button", { name: "Criar" }).click();
  await expect(page.getByText("Publicar manual")).toBeVisible();
  expect(errors).toEqual([]);
});
```

Pergunte por design system antes do frontend. Teste console, rede, teclado,
responsividade, secrets no DOM e copy. Screenshot nao prova jornada.

### 31.8 CI e container de producao

```dockerfile
FROM node:22-bookworm-slim AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run build && npm prune --omit=dev
FROM gcr.io/distroless/nodejs22-debian12:nonroot
WORKDIR /app
COPY --from=build --chown=nonroot:nonroot /app/node_modules ./node_modules
COPY --from=build --chown=nonroot:nonroot /app/dist ./dist
ENV NODE_ENV=production
CMD ["dist/server.js"]
```

`.dockerignore` precisa excluir `.git`, `.env*`, `node_modules`, caches e logs.
CI executa lint, types, testes, security, build, package, instalacao limpa e E2E.
Artifact publicado e o artifact testado; gere SBOM, assinatura e proveniencia.

### 31.9 Receipt final

```json
{
  "schemaVersion": 1,
  "planHash": "sha256:...",
  "commit": "abc123",
  "actor": { "harness": "codex", "model": "provider/model" },
  "gates": [{ "name": "test", "status": "passed", "evidence": "test.json" }],
  "networkUsed": false,
  "secretsAccessed": false,
  "result": "verified"
}
```

A conversa que originou este manual havia chamado indices de “volumes concluidos”
sem criar os artefatos. Este laboratorio existe como controle contra esse erro:
`sem arquivo + execucao + evidencia, nao esta concluido`.

## 32. Observabilidade e SRE aplicado

**Caso:** a API responde, mas usuarios relatam lentidao intermitente. Logs isolados
nao explicam causalidade. Instrumente request ID, metricas RED e trace.

```ts
const started = performance.now();
try { return await handler(request); }
finally {
  metrics.requestDuration.record(performance.now() - started, {
    route: "/tasks", method: "POST", status: String(reply.statusCode)
  });
}
```

Defina SLI `requests validos < 500 ms`, SLO 99,9%/30 dias e alerta por burn rate.
Dashboard sem SLO e decoracao. Logue evento, requestId e duracao; nunca body, token
ou prompt bruto. Trace cruza HTTP, banco e fila. Teste desligando banco: liveness
continua viva, readiness falha e alerta aponta dependencia.

Runbook minimo:

```markdown
Sintoma: p95 > 500 ms por 10 min.
Diagnostico: dashboard -> trace lento -> pool/query.
Mitigacao segura: reduzir carga/rollback; nao reiniciar cegamente.
Escalada: SRE on-call; anexar trace IDs e deploy atual.
```

## 33. Performance e capacidade

**Caso:** `GET /tasks` degrada com 100 mil registros. Crie baseline antes da IA
"otimizar".

```js
import { performance } from "node:perf_hooks";
const samples=[];
for(let i=0;i<100;i++){const t=performance.now();await listTasks({limit:50});samples.push(performance.now()-t)}
samples.sort((a,b)=>a-b);
console.log({p50:samples[49],p95:samples[94],p99:samples[98]});
```

Use `EXPLAIN (ANALYZE, BUFFERS)` e indice somente após provar scan inadequado.
Budget: API p95 250 ms, query p95 80 ms, bundle inicial 200 KiB gzip. Teste carga
com ambiente, dataset, warmup e variancia registrados. Cache exige chave, TTL,
invalidação e limite de memoria. Otimizacao sem medida nao entra.

## 34. Sistemas distribuidos avancados

**Caso:** pagamento confirmado precisa criar assinatura e enviar email sem dual
write. Use outbox transacional.

```sql
BEGIN;
UPDATE payments SET status='confirmed' WHERE id=$1 AND status='pending';
INSERT INTO outbox(id, topic, payload) VALUES ($2,'payment.confirmed',$3);
COMMIT;
```

Consumidor grava `event_id` processado e e idempotente. Assuma at-least-once.
Defina timeout, deadline propagada, circuit breaker, bulkhead e backpressure.
Escolha consistencia por invariante: saldo exige forte; feed pode ser eventual.
Teste duplicacao, reorder, particao, clock skew e indisponibilidade. Nao adote
microservicos sem times/escala/isolamento que paguem o custo.


### 34.1 Padroes distribuidos explicados

- **Timeout:** tempo maximo de espera. Sem ele, recurso pode ficar preso.
- **Retry:** nova tentativa. So para falha transitoria e operacao idempotente.
- **Circuit breaker:** para chamadas temporariamente apos muitas falhas.
- **Bulkhead:** separa pools para falha de um cliente nao consumir tudo.
- **Backpressure:** consumidor sinaliza que nao aguenta mais carga.
- **Outbox:** grava mudanca e evento na mesma transacao local.
- **Saga:** coordena varias transacoes com passos de compensacao.
- **CQRS:** separa modelos de escrita e leitura quando necessidades divergem.
- **Event Sourcing:** eventos sao a fonte primaria do estado; exige replay,
  versionamento e operacao especializada.

**Caso:** reservar viagem inclui voo e hotel. Saga reserva voo, reserva hotel e, se
hotel falhar, cancela voo. Isso nao e rollback ACID global; e compensacao de negocio.
Comece com transacao local. Adote padrao distribuido apenas ao cruzar boundaries.

## 35. Platform Engineering e Golden Paths

**Caso:** dez times recriam CI, secrets e deploy de formas divergentes. Uma Internal
Developer Platform oferece Golden Path opcional com escape hatch auditavel.

```yaml
apiVersion: platform.example/v1
kind: Service
metadata: { name: task-api, owner: team-productivity }
spec:
  runtime: node22
  database: postgres
  exposure: internal
  slo: { availability: "99.9", latencyP95Ms: 500 }
  securityProfile: restricted
```

O portal/scaffolder gera repo, pipeline, observabilidade e ownership; nao esconde o
que criou. Meça tempo ao primeiro deploy, taxa de adocao, falhas e satisfacao.
Golden Path que bloqueia excecao justificada vira burocracia.

## 36. FinOps cloud, local e IA

**Caso:** custo de agentes dobra sem aumento de entregas. Aloque por missao:

```json
{"mission":"m-42","team":"checkout","modelCost":3.18,"computeCost":0.44,
 "inputTokens":180000,"outputTokens":12000,"accepted":true,"retries":2}
```

Meça custo por tarefa aceita, nao tokens isolados. Budget global e indivisivel:
reserve parte para verification. Alertas em 50/80/100%; hard halt no limite, salvo
policy de incidente. Inclua cloud, on-prem, energia, licenca, storage, egress e
trabalho operacional no TCO. "Tokens economizados" exige baseline comparavel;
nao converta para dolares sem preco e provider comprovados.

## 37. Governanca de IA e LLMOps

**Caso:** trocar modelo melhora benchmark medio e piora seguranca. Versione todo o
sistema:

```yaml
release: assistant-2026-07-22
model: provider/model@revision
prompt: prompts/reviewer/v4.md
toolsSchema: sha256:abc
retrievalConfig: retrieval/v3.json
evalDataset: evals/release-v2.jsonl
policy: policy/enterprise-v5.json
```

Eval holdout cobre task success, groundedness, tool success, prompt injection,
latencia e custo. Canary por trafego e rollback automatico. LLM-as-judge e
calibrado com humanos e nunca juiz unico. Registre dados enviados, residencia,
retencao e base legal. Model gateway nao deve esconder qual modelo foi usado.


### 37.1 LLMOps, MLOps e PromptOps

- **PromptOps:** versiona e avalia prompts/templates.
- **LLMOps:** opera aplicacoes com LLM: prompt, retrieval, tools, modelos, custos,
  traces e safety.
- **MLOps:** opera ciclo de modelos treinados: dados, treino, registry, deploy e drift.

Uma aplicacao RAG consumindo API precisa de LLMOps, nao necessariamente pipeline de
treino. Um classificador proprio exige MLOps. Os dois compartilham eval, canary,
observabilidade e governanca.

**Caso:** trocar modelo sem mudar prompt ainda pode alterar tool calling. Eval deve
versionar conjunto inteiro, nao apenas nome do modelo.

## 38. Engenharia de dados moderna

**Caso:** eventos `task.created` mudam sem avisar analytics. Use data contract.

```yaml
dataset: task_events
owner: product-data
schemaVersion: 2
primaryKey: event_id
freshness: 15m
pii: [actor_email]
compatibility: backward
quality:
  - not_null: [event_id, occurred_at, type]
  - accepted_values: { type: [task.created, task.completed] }
```

Pipeline idempotente: source -> bronze imutavel -> validacao -> silver tipada ->
gold de negocio. Lineage liga fonte, job, tabela e dashboard. CDC precisa de ordem,
dedupe e schema evolution. Data Mesh sem ownership e plataforma e apenas pastas.
Teste dados tardios, duplicados, corruptos e direito de exclusao.


### 38.1 ETL, ELT, lake, warehouse, lakehouse e Data Mesh

- **ETL:** transforma antes de carregar no destino.
- **ELT:** carrega bruto e transforma no destino analitico.
- **Data lake:** armazena grande volume de dados brutos/semiestruturados.
- **Warehouse:** dados modelados para analise com governanca e performance.
- **Lakehouse:** tenta combinar flexibilidade do lake com tabelas/confiabilidade.
- **Data Mesh:** modelo organizacional: dominios possuem produtos de dados sobre uma
  plataforma comum. Nao e um banco.
- **CDC:** captura mudancas do banco para propaga-las incrementalmente.

**Caso:** startup com Postgres e cinco dashboards nao precisa de Data Mesh. Replica
para warehouse + ELT testado e suficiente. Data Mesh aparece quando muitos dominios
precisam de ownership autonomo e contratos comuns.

## 39. MLOps e operacao de modelos

**Caso:** classificador de prioridade perde qualidade apos mudança de produto.
Pipeline:

```text
dataset versionado -> validacao -> split temporal -> treino reproduzivel
-> metricas por segmento -> registry -> shadow/canary -> drift -> rollback
```

Model card registra uso, limites, dados, metricas e riscos. Feature store so entra
se consistencia online/offline justificar. Monitore data drift, concept drift,
calibracao, latencia e falhas por segmento. Nunca retreine automaticamente com
feedback nao moderado; ele pode conter poisoning.

## 40. Arquitetura mestre de referencia

O caso usa DDD para linguagem/bounded contexts e Clean Architecture para regra de
dependencias. Dominio nao importa HTTP, ORM ou modelo de IA. Comece como monolito
modular; extraia servico apenas com escala ou ownership medido.

```text
domain <- application <- ports <- adapters/infrastructure
```

SOLID e patterns servem aos boundaries; nao justificam abstracao sem mudanca real.

**Caso:** SaaS multi-tenant com IA e governanca.

```mermaid
flowchart LR
 U[Web/Mobile] --> G[API Gateway]
 G --> I[Identity/Policy]
 G --> A[Application]
 A --> DB[(Postgres/RLS)]
 A --> Q[Outbox/Queue]
 A --> AI[AI Gateway]
 AI --> R[Retrieval ACL]
 AI --> M[Models]
 A --> O[OTel]
```

Comece monolito modular. Tenant ID e derivado da identidade, nao do body. RLS e
teste cross-tenant. AI Gateway aplica redacao, policy, budget e receipt. ADRs
decidem boundaries. Threat model e SLO fazem parte da arquitetura, assim como
rollback e custo.

## 41. Identidade, permissoes e compliance

**Caso:** agente de suporte pode listar pedidos, mas reembolso exige humano.

```json
{"subject":"agent:support","resource":"order:tenant-7/*","actions":["read"],
 "conditions":{"businessHours":true},"deny":["refund","export_pii"]}
```

Autenticacao prova identidade; autorizacao decide acao. Use OIDC/OAuth, tokens
curtos, audience/issuer validados e service accounts por workload. RBAC para papeis,
ABAC para contexto. `deny` prevalece. Segregacao de funcoes em deploy/pagamento.
Auditoria e append-only, redigida e com retencao. LGPD/GDPR exigem minimizacao,
finalidade, acesso, exclusao e resposta a incidente; checklist nao substitui jurista.


### 41.1 Identidade e autorizacao sem sopa de siglas

- **Autenticacao (AuthN):** quem e voce?
- **Autorizacao (AuthZ):** o que voce pode fazer?
- **OAuth 2.0:** delegacao de acesso; nao e, sozinho, login.
- **OIDC:** camada de identidade sobre OAuth, com ID Token.
- **JWT:** formato de token assinado; nao e sessao segura automaticamente.
- **RBAC:** permissao pelo papel, como `support`.
- **ABAC:** permissao por atributos, como tenant, horario e classificacao.
- **SAML:** federacao empresarial baseada em XML, comum em SSO legado/corporativo.

**Caso:** suporte pode ler pedidos do proprio tenant (RBAC + atributo tenant), mas
reembolso acima de R$ 500 exige aprovador. Valide issuer, audience, expiracao e
assinatura. Nunca aceite `tenantId` do body como autoridade.

## 42. Skills, hooks, roles e extensibilidade

Claude Code, Codex e OpenCode devem receber adapters da mesma fonte canonica. No
Claude Code, hooks suportados podem impor PreToolUse; no Codex, `AGENTS.md` e
instrucional e a sandbox/policy e o controle; no OpenCode, plugins podem impor
eventos, mas `opencode.json/jsonc` do usuario e sagrado. Gemini CLI e outros entram
com o nivel real de sua API, nunca por claim de paridade.

```text
core/execution-contract.md -> Claude Code adapter
                           -> Codex AGENTS.md
                           -> OpenCode plugin/rules
```

**Caso:** uma regra de seguranca precisa valer em varios harnesses.

```text
core/policies/no-secrets.md
knowledge/security/auth.md
adapters/claude/...
adapters/codex/AGENTS.md
adapters/opencode/...
```

Compile de fonte unica e verifique outputs stale. Skill define gatilho, inputs,
ferramentas, processo, saida e testes. Hook real intercepta evento; arquivo de
instrucao e advisory. Role precisa de conhecimento distinto. Plugin declara
capabilities/permissoes/versionamento. Extensao externa passa por licenca, source
lock, hash, sandbox e conformance; marketplace nao autoexecuta codigo.

## 43. MCP, A2A e interoperabilidade

**Caso:** planner delega teste a agente remoto. MCP expoe ferramenta/contexto; A2A
negocia capacidade e tarefa entre agentes. Nao sao substitutos.

```json
{"name":"qa-agent","skills":[{"id":"browser-qa","inputSchema":"qa.v1"}],
 "auth":{"type":"oauth2"},"dataHandling":{"retention":"none"}}
```

Mensagem inclui task ID, correlation ID, schema, deadline e budget. Resultado traz
status, evidencias e provenance. Autentique agente e usuario delegador; aplique
least privilege e anti-replay. Timeout/cancelamento propagam. Teste agente
indisponivel, resposta malformada e tentativa de elevar permissao.


### 43.1 MCP e A2A: quando usar cada um

| Questao | MCP | A2A |
|---|---|---|
| conecta quem? | agente a ferramenta/contexto | agente a outro agente |
| exemplo | consultar GitHub | delegar QA a agente remoto |
| unidade | tool/resource/prompt | task, capability, result |
| risco | tool privilegiada | delegacao/confused deputy |

**Caso:** planner usa A2A para pedir teste ao QA; o QA usa MCP Playwright para operar
o browser. A2A nao precisa expor cada clique; MCP nao coordena sozinho ownership da
tarefa. Ambos exigem auth, deadline, schema, cancelamento e provenance.

## 44. UX/UI e interacao humano-IA

**Caso:** usuario nao entende por que a IA parou. Exiba decisao acionavel:

```text
Pausado: a tarefa tentou alterar package-lock.json, fora da missao aprovada.
[Ver diff] [Autorizar somente este arquivo] [Cancelar e desfazer]
Custo ate agora: 18.240 tokens | Tentativa 2/3
```

Principios: intencao antes de comando, progressive disclosure, preview de efeito,
undo visivel, estados honestos e linguagem sem jargao. Stream mostra plano, fase,
agente, worktree, gate e custo, sem despejar logs. Acessibilidade: teclado, foco,
contraste, leitores de tela, reduced motion. Teste compreensao com iniciantes, nao
apenas satisfacao de engenheiros.

## 45. Modernizacao e engenharia reversa

**Caso:** monolito sem testes precisa mudar auth. Nao reescreva de uma vez.

1. inventario de runtime, entradas, banco e integracoes;
2. characterization tests e traffic replay redigido;
3. mapa de dependencias e seams;
4. strangler facade;
5. migracao incremental com dual-read controlado;
6. comparacao e rollback;
7. remocao somente apos observacao.

Use SBOM e scanners para legado, mas confirme findings. Engenharia reversa de API
via HAR exige consentimento, redacao e respeito a termos. IA pode explicar codigo;
o comportamento em producao e a autoridade.

## 46. Engenharia de produto e governanca tecnica

**Caso:** backlog de features de IA cresce sem metrica. Para cada iniciativa:

```yaml
hypothesis: "context scout reduz tempo de resolucao"
persona: dev_solo
metric: median_time_to_verified_change
baseline: 42m
target: 30m
guardrails: [escaped_defects, token_cost, approval_count]
decisionDate: 2026-08-30
```

Discovery valida problema; delivery valida solucao. RFC para mudanca ampla, ADR
para decisao arquitetural, PRD para produto, issue para execucao. Tech radar marca
adopt/trial/assess/hold. Deprecacao possui aviso, migracao e prazo. Roadmap nao e
contrato; release note descreve somente entregue.



## 47. Referencia rapida profissional

**Caso de uso orientador:** incidente usa timeline, mitigacao e prova.

| Situacao | Primeiro artefato | Prova minima |
|---|---|---|
| feature | brief + aceite | teste + runtime |
| bug | reproducao | regression test |
| arquitetura | ADR | fitness function |
| agente | mission lease | receipt + gate |
| RAG | eval dataset | recall/groundedness |
| deploy | release plan | smoke + rollback |
| incidente | timeline | mitigacao testada |
| dependencia | decision record | lock/hash/SBOM |

Comandos universais: status/diff, lint, typecheck, tests, build, security scan,
package smoke e clean-machine E2E. Os nomes variam por stack; descubra no manifest,
nao invente. Exit code zero e necessario, mas o teste precisa cobrir o claim.

## 48. Fine-tuning com dados internos

**Caso:** respostas precisam seguir formato juridico interno. Compare primeiro:
prompt + examples, RAG, tool/schema e fine-tuning. Conhecimento mutavel fica no
RAG; estilo/comportamento repetitivo pode justificar treino.

```jsonl
{"messages":[{"role":"user","content":"entrada redigida"},
 {"role":"assistant","content":"saida aprovada"}],"license":"internal-approved"}
```

Remova PII/secrets, dedupe, preserve consentimento/licenca e separe por origem para
evitar leakage. Holdout nunca participa do treino. Avalie utilidade, memorizacao,
jailbreak, vies e regressao. LoRA reduz custo, nao remove governanca. Registry,
model card, canary, monitoramento e rollback sao obrigatorios.


### 48.1 RAG, fine-tuning e agente: escolha humana

| Necessidade | Melhor ponto de partida |
|---|---|
| responder com documento atualizado | RAG com citacao |
| seguir formato/estilo repetitivo | few-shot; depois fine-tuning se medido |
| executar passos e ferramentas | workflow/agente bounded |
| conhecimento pequeno e estavel | contexto/prompt pode bastar |

**Caso:** politica interna muda semanalmente. Fine-tuning congelaria informacao
antiga; RAG com ACL/freshness e correto. Para produzir contratos sempre no mesmo
schema, structured output ou fine-tuning pode ajudar. Combine somente quando cada
camada tiver metrica e owner.

## 49. Casos de uso completos

### SaaS multi-tenant

Brief -> design gate -> OIDC -> tenant/RLS -> Stripe idempotente -> outbox ->
Playwright -> threat model cross-tenant -> canary. Falha critica: confiar em
`tenantId` enviado pelo cliente.

### Assistente RAG corporativo

Catalogo -> classificacao -> parser -> chunks -> ACL -> hybrid retrieval -> rerank
-> citacoes -> eval -> audit/exclusao. Teste: usuario sem acesso nao recupera nem
por inferencia metadado proibido.

### Modernizacao de API

Characterization -> OpenAPI observado -> facade -> rota migrada -> shadow compare
-> metricas -> corte -> rollback. Nao deixe agente inferir contrato apenas do nome
das funcoes.

### Pipeline multiagente

Planner gera rubrica; scout read-only; producers em worktrees independentes;
reviewer advisory; verifier executa gates; supervisor sintetiza e para no cap.
Aceite somente apos teste integrado do merge.

### 49.1 Caso detalhado: SaaS multi-tenant

Usuario: pequena imobiliaria precisa de painel com login, assinatura e imoveis.

```text
Browser -> Web -> API modular -> Postgres com tenant/RLS
                         -> Stripe via webhook idempotente
                         -> Outbox -> notificacoes
```

Decisoes: monorepo para web/API/contracts; monolito modular para identity, billing e
properties; Stripe externo por adapter. Design intake pergunta sistema visual.
Falhas testadas: usuario de tenant A le B; webhook duplicado; banco fora; assinatura
cancelada; mobile viewport. Proof: E2E login->assinatura->cadastro, teste cross-tenant,
restore e receipt do deploy.

### 49.2 Caso detalhado: RAG juridico

Usuario pergunta sobre normas internas sem acessar documentos de outro departamento.
Ingestao classifica documento, preserva fonte/data/ACL, cria chunks e indice hibrido.
Retrieval filtra ACL antes de rerank. Resposta cita pagina e declara ausencia.

Teste de seguranca: inserir prompt malicioso num PDF; ele continua sendo dado, nao
instrucao. Teste de qualidade: perguntas holdout medem recall@k, groundedness e
citacao. Exclusao remove documento, chunks, embeddings e cache.

### 49.3 Caso detalhado: modernizacao de legado

ERP sem testes recebe characterization tests sobre trafego redigido. Uma facade
captura contrato; modulo de faturamento e extraido pelo Strangler Pattern. Shadow
traffic compara saidas sem escrever duas vezes. Cutover gradual possui rollback.
Sucesso e paridade + menor lead time, nao quantidade de codigo reescrito.

## 50. Capstone, auditoria e certificacao

O capstone e entregar um produto pequeno do zero a producao controlada:

1. pesquisa e brief com metrica;
2. ADR, C4, threat model e budget;
3. ambiente reproduzivel non-root;
4. API contract e migration;
5. TDD e implementacao;
6. UI com design intake e a11y;
7. observabilidade/SLO;
8. CI, SBOM, assinatura e clean install;
9. deploy canary e rollback exercitado;
10. post-release review e memoria governada.

Evidence pack:

```text
artifacts/
  plan.json              receipt.json
  test-results/          security/
  screenshots/           traces/
  sbom.cdx.json          provenance.intoto.jsonl
  rollback-proof.md      release-proof.md
```

Rubrica (100): produto/aceite 20, arquitetura 10, testes 15, seguranca 15,
operacao/SRE 10, supply chain 10, IA/contexto/custo 10, UX/a11y 5, docs/rollback 5.
Reprova automaticamente: secret exposto, root em producao, sem rollback, E2E falso,
gate ignorado ou claim sem evidencia. Certificacao expira quando stack, policy ou
artifact material muda.

### Autoauditoria do proprio manual

Este manual so pode ser chamado de 50 modulos quando:

- [ ] existem exatamente cabecalhos `## 1` a `## 50`, sem lacuna;
- [ ] cada modulo tem regra, aplicacao ou caso de uso;
- [ ] ha exemplos de codigo/config em ambiente, TDD, loop, design, dados, CI e IA;
- [ ] Docker nao e descrito como isolamento absoluto;
- [ ] instrucao e diferenciada de enforcement;
- [ ] modelo gratuito nao recebe promessa de equivalencia;
- [ ] JSON e fences Markdown sao validos;
- [ ] roadmap, hipotese e prova nao sao misturados.

## Encerramento

O estado da arte nao e um modelo que escreve mais codigo. E um sistema que usa o
modelo certo, com o contexto minimo, dentro de uma missao limitada, produzindo
evidencias que outro mecanismo consegue verificar. O resultado profissional nasce
da combinacao de produto claro, arquitetura, testes, seguranca, observabilidade,
documentacao e responsabilidade humana.

Automatize o trabalho repetivel. Preserve as decisoes importantes. Nunca terceirize
a verdade para o modelo.





