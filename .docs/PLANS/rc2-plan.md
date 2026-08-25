# Plano obrigatório do RC2

**Predecessor:** RC `158746c` — **REJEITADO** na certificação externa.
**Evidência histórica preservada:** PR #8 (draft), runs 32774089753 / 32774166610 / 32774166581.
**Receipts do RC1 não serão reutilizados.** Máquina limpa não foi executada e não será
executada antes de `test.yml` e `runtime-compat` verdes no novo SHA.

Estado congelado enquanto o RC2 não fechar: `pendingCells: 12`,
`pacote_cross_os: unproven`, `releaseReady: false`.

---

## Causa raiz comprovada do debug log

`install --audit-only --json` chama `buildSupplyChainReport()`, que chama
`registryCheck(exec)`, que executa:

```js
execFileSync("npm", ["config", "get", "registry"])   // src/installer/supply-chain.js:55
```

O npm — mesmo para `config get`, sem rede e sem instalar nada — grava **dois**
arquivos no diretório de cache:

```
<cache>/_logs/<ISO>-debug-0.log
<cache>/_update-notifier-last-checked
```

Medido nesta máquina com cache efêmero:

```
$ NPM_CONFIG_CACHE=<vazio> npm config get registry
https://registry.npmjs.org/
$ find <cache> -type f
_logs/2026-08-25T00_15_17_926Z-debug-0.log
_update-notifier-last-checked
```

### Por que passava localmente e falhava no Linux

No Windows, `execFileSync("npm", …)` **sem shell** dá `ENOENT` — o binário é
`npm.cmd`, e o produto só contorna isso em `npmArgv()`, que `registryCheck` não
usa. `tryExec` engole o erro e devolve `null`; nenhum processo npm nasce; nada é
escrito. **O verde local era acidente da falha de resolução de binário no
Windows, não prova de que o contrato vale.**

No Linux o `npm` resolve, executa e grava.

### Por que isso é defeito de PRODUTO, e não da harness

O sandbox aponta `NPM_CONFIG_CACHE` para dentro do território auditado, o que
torna a escrita visível. Mas em uso real o cache do npm é `~/.npm` — **dentro do
HOME**, que é exatamente o território que o P0.3 promete não tocar. A frase
"`--audit-only` é READ-ONLY: nada foi escrito" é falsa em POSIX, em produção.

Corolário que vale registrar: dois testes verdes (`--audit-only` e o controle
negativo do ramo humano) estavam verdes por um bug de plataforma. Um teste que
só passa porque uma chamada falhou não testou o que diz testar.

---

## Ordem de execução — um commit atômico por item

### 1. Higiene e proveniência do workflow

O `runtime-compat.yml` baixa o tarball para `dist-matrix/` **dentro do
checkout** e escreve `runtime-matrix-*.json` na raiz do repositório. Nenhum dos
dois é ignorado, então `git status --porcelain` nunca está vazio quando
`ancoraDeCommit()` roda: `origem.sujo` é `true` nas 12 células **por
construção**, e o portão de proveniência é insatisfazível pelo próprio CI.

- `actions/checkout` com `fetch-depth: 0` onde os gates consultam histórico;
- tarball em `${{ runner.temp }}/gstack-matrix`;
- relatórios temporários em `${{ runner.temp }}`, copiados para upload só ao fim;
- `git status --porcelain` vazio antes **e** depois da matriz;
- **não resolver por `.gitignore`** — esconder a sujeira derrotaria o oráculo:
  o objetivo é que o checkout permaneça limpo, não que a sujeira deixe de ser
  vista;
- teste negativo provando que um arquivo não rastreado **real** no checkout
  ainda produz `origem.sujo: true`;
- manifest e 12 relatórios com o novo SHA, `sujo: false` e o mesmo hash.

### 2. Contrato `--audit-only`

- `--audit-only` sem `--save-report` deixa **zero** escrita nos territórios
  declarados;
- cache/logs do npm em área efêmera externa ao território auditado, **ou**
  eliminar a invocação que grava;
- **sem allowlist para debug log** — allowlist transformaria o defeito em regra;
- provar sucesso **e** falha; snapshot antes/depois;
- mutation control reintroduzindo a escrita;
- nenhuma escrita fora do sandbox.

### 3. Proveniência vendorizada portável

Hash do `LICENSE` bate no Windows e diverge no Linux, e `json-canvas/SKILL.md`
não está citado em `upstream-map.md`. Uma âncora de proveniência que depende do
SO de quem a gerou não é âncora.

- hash independente de CRLF, `core.autocrlf`, SO e locale;
- representação canônica **explícita** — blob Git / bytes canônicos versionados;
- binário **não** normalizado silenciosamente;
- regenerar e verificar `LICENSE`; incluir `json-canvas/SKILL.md`;
- testar Windows/POSIX e CRLF/LF; controle negativo com conteúdo realmente
  alterado; algoritmo e versão do hash documentados.

### 4. Tornar `test.yml` hermético

Nenhuma falha será rotulada "ambiental" sem tornar o teste hermético **ou**
registrar por que aquele ambiente é requisito do produto.

- `.gstack/tool-readiness.json`: fixture própria ou ausência honestamente aceita
  — nunca depender de arquivo gitignored desta máquina;
- vestígios de instalação: sandbox/fixture, nunca o HOME do runner;
- `/x`: caminho temporário controlado ou mock determinístico cross-platform;
- `npm sbom`: achar e corrigir a causa real, sem ignorar exit code;
- os dois manuais: versionar **somente** se forem contrato referenciado pelo
  produto/registry; caso contrário remover a dependência inválida do teste e
  corrigir a claim correspondente;
- referências a commit histórico justificam `fetch-depth: 0`.

### 5. Gates do RC2

Testes focados por commit · lint · typecheck · QG L1/L2 · `git diff --check` ·
suíte completa local com `--test-concurrency=2` e EXIT autoritativo ·
empacotamento local a partir de árvore limpa · CodeQL ao subir.

Depois: congelar novo SHA, um único tarball no job `pack`, `test.yml` e
`runtime-compat` de novo, exigir 12/12 com `origem.sujo: false`. Só com ambos
verdes seguir para máquina limpa.

---

## Destino das 17 falhas do `test.yml`

Sem baseline utilizável: o job `test (ubuntu-latest)` do run anterior em
`70ceebf` foi **cancelado**, não concluído. Cada falha classificada por mérito
próprio.

| # | Falha | Item | Destino |
|---|---|---|---|
| 2005 | `--audit-only` não escreve NADA | 2 | corrigir produto |
| 2008 | CONTROLE NEGATIVO: ramo humano sem `--save-report` | 2 | idem |
| 1966 | LICENSE hash bate com UPSTREAM.json | 3 | hash canônico |
| 2558 | PROVENANCE REAL byte fidelity | 3 | idem |
| 2568 | `upstream-map.md`: todo arquivo existe | 3 | incluir `json-canvas` |
| 2725 | commit da âncora existe no repositório | 4 | `fetch-depth: 0` |
| 2735 | `git diff --check` dos artefatos preservados | 4 | idem |
| 275 | readiness REAL passa pelos portões §26.2 | 4 | fixture própria |
| 407 | certificação RECUSA rodar e nomeia vestígios | 4 | sandbox, não HOME |
| 1124 | `npm sbom` CycloneDX 1.5 | 4 | causa real |
| 2577 | delegate com `--yes` | 4 | `/x` → temp controlado |
| 2579 | delegate `--allow-tracked-secrets` | 4 | idem |
| 2819 | manuais inventariados por heading | 4 | decidir contrato |
| 2822 | índice/seção vazia/duplicado não viram prática | 4 | idem |
| 2823 | CONTROLE NEGATIVO: seção sem disposição | 4 | idem |
| 2825 | mapeamento canônico é CANDIDATO | 4 | idem |
| 2832 | cinco artefatos do S53.0 | 4 | idem |

---

## Blockers que atravessam o RC2

- **Token npm exposto:** `security_blocking`. Revogação/rotação é obrigatória
  antes de qualquer publicação. Não altera o SHA candidato.
- **Máquina limpa:** `runnableHere: false` nesta máquina (`~/.gstack`,
  `~/.codex/hooks.json`, `~/.codex/hooks`). Exige imagem limpa.
- **§2.1 `p0_runtime_lifecycle`:** 6/8, com `recuperacao_pos_crash_do_manager` e
  `vinte_execucoes_sem_residual` abertas. `localComplete` segue `false`.
