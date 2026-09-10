# ADR-007 — Cobertura por baseline + ratchet + diferencial, e não por limite fixo

- **Status**: aceito
- **Data**: 2026-08-26
- **Contexto**: certificação do RC do PRD54
- **Substitui**: o limite fixo `--lines=70 --functions=72 --branches=65` de `coverage:ci`

## O problema

O portão de cobertura foi escrito quando `src/` tinha **111 arquivos**. Hoje tem
**367**. O limite nunca foi reancorado, e a medição real no ubuntu canônico é
outra:

| métrica | medido | limite antigo | veredito |
|---|---|---|---|
| Lines / Statements | 54,99% (25.859/47.018) | 70 | reprova |
| Functions | 15,27% (627/4.105) | 72 | reprova |
| Branches | 76,08% (1.810/2.379) | 65 | passa |

O portão está vermelho há tempo suficiente para ter deixado de informar
qualquer coisa. Um portão que reprova sempre não distingue commit bom de commit
ruim — ele só ensina a ignorá-lo.

## As três saídas óbvias, e por que nenhuma serve

**Perseguir 70/72.** Fechar a diferença em funções custa cobrir **3.478
funções** de uma vez. Um mutirão desse tamanho produz teste escrito para mover
número, que é o tipo de teste que passa a verde sem observar comportamento —
e que depois impede refatoração sem pegar defeito nenhum.

**Remover o portão.** Entrega a regressão de graça. Sem piso, a próxima queda
não tem quem reclame, e a única evidência de que houve queda seria alguém
reparar por acaso.

**Baixar o limite para o número medido.** É a pior das três, porque parece
honesta. Congela a dívida como se fosse meta: com o piso em 54,99%, um commit
que leve a cobertura de 76% para 55% em `branches` passa — e o portão terá
aprovado explicitamente a maior regressão da história do repo.

## A decisão

Medir **direção**, não altura. Quatro portões, todos fail-closed:

### 1. Baseline versionado com procedência

`.gstack/coverage/baseline.json` guarda as contagens **brutas** (`covered` /
`total`, nunca percentual) junto do commit, versão do Node, SO, comando exato e
lista de `include`/`exclude` com que o número foi medido. Número sem procedência
não é medição, é boato: sem saber em qual máquina e com qual comando, duas
medições não são comparáveis, e comparar duas coisas não comparáveis é o
mecanismo que produz falso verde.

Reancorar é ato **humano e deliberado** (`--write-baseline`). Nada reancora
sozinho — um portão que reescreve o próprio piso quando falha é um portão que
sempre passa.

### 2. Ratchet: nenhuma métrica pode cair

Não exige subir; **proíbe descer**. Exigir subir a cada commit num repo com
dívida real seria contornado no primeiro prazo apertado, provavelmente
desligando o portão.

A comparação é por **produto cruzado** das contagens brutas
(`ca*tb < cb*ta`), nunca por percentual arredondado. 54,994% e 54,986% imprimem
os dois como `54.99%`, e um deles é regressão. Arredondar antes de comparar
transformaria o portão em teatro — e há um controle negativo dedicado a isso.

### 3. Cobertura diferencial: o código novo paga o preço cheio

≥90% em linhas/statements e ≥85% em funções/branches, medido só sobre o que o
diff tocou. O ratchet sozinho tem um buraco: um diff pequeno e mal coberto não
mexe o bastante numa média de 47 mil linhas para disparar, e a dívida entra
calada. A média é história; o diff é escolha de agora.

Nos módulos que decidem **autorização, posse ou procedência**, a exigência é
**100% de branches**. Num módulo desses, o branch não coberto é exatamente o
caminho de recusa que ninguém exercitou — e um portão fail-closed cujo ramo de
recusa nunca rodou não é fail-closed, é uma promessa. A lista está em
`MODULOS_DE_DECISAO_TOTAL`, e um teste verifica que todo caminho dela **existe**:
lista apontando para arquivo renomeado reprovaria para sempre por "não medido",
escondendo o motivo verdadeiro atrás do portão.

### 4. Inventário de dívida que não pode crescer

O ratchet olha razão; o inventário olha o **absoluto** de não-coberto. Os dois
são necessários, e cada um pega o que o outro deixa passar: apagar um arquivo
bem coberto sobe a dívida absoluta sem mexer na razão, e adicionar mil linhas
cobertas abriria espaço para novas linhas descobertas sem a razão cair.

## Exclusões

Toda exclusão declara **alvo, motivo, dono, evidência e prazo**. Sem dono e sem
prazo, exclusão é permanente com aparência de temporária.

**Exclusão de diretório inteiro é proibida** — `src/legado/` sumiria com todo
arquivo *futuro* criado ali, sem ninguém revisar. A exclusão nomeia o arquivo.

## A afirmação pública muda

De `high_coverage` para **`coverage_baseline_protected`**.

O repo **não** tem cobertura alta. Dizer que tem seria mentira, e uma que o
próprio recibo desmente na primeira leitura. O que ele passa a ter é cobertura
que **não regride**, com o número real publicado no recibo em vez de escondido
atrás de um limite que ninguém alcança.

## Consequências

- `coverage:ci` continua **obrigatório** no CI e continua fail-closed. Sem
  `continue-on-error`, sem `--allow-failure`: um portão com válvula de escape é
  um relatório com passos extras.
- A suíte manda. Cobertura de suíte que falhou não mede o produto — mede até
  onde ela chegou antes de morrer —, então o portão sai com o código da suíte
  antes de comparar qualquer coisa.
- Três controles negativos provam que o portão morde: baixar a cobertura global
  reprova; arquivo novo sem teste reprova (por razão **e** por inventário);
  diff mal coberto reprova mesmo com a média global intacta.
- Subir a média global segue sendo trabalho a fazer, agora explícito e medido,
  em vez de implícito num limite inalcançável.

## Referências

- `src/release/coverage-policy.js` — a política (lógica pura)
- `scripts/coverage-gate.mjs` — o executor (mede e ancora)
- `tests/coverage_policy.test.js` — os controles negativos
- `.gstack/coverage/baseline.json` — o piso vigente, com procedência
