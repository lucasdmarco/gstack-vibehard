import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
  avaliarDrift, compararDimensao, classificarMudancas, permiteAvancar,
  normalizarCaminho, normalizarEol, caminhosRelevantes,
  VEREDITOS, VEREDITO_LIMPO, DIMENSOES, RESIDUOS_IGNORADOS,
  ESPECIES_DE_MUDANCA, ESPECIES_IGNORAVEIS, DRIFT_SCHEMA,
} from "../src/mission/drift.js"

/**
 * PRD54 S54.4e parte 1 — o detector de drift, verificador do §2.2.
 *
 * A REGRA QUE REGE O ARQUIVO: ausência de prova NUNCA é ausência de drift. Um
 * detector que colapsasse `missing` ou `unverifiable` em `unchanged` reportaria
 * estabilidade que ninguém observou — e é assim que um run verde descreve uma
 * árvore que já não existe. Foi o que me mordeu no S52.N, e é o defeito que o
 * §2.2 nomeia.
 */

const FIXADO = Object.freeze({
  sourceCommit: "a".repeat(40),
  workspaceSnapshotHash: "b".repeat(64),
  graphHash: "g1",
  journalHeadHash: "h1",
  config: "c1",
  schemas: "s1",
})

const observado = (extra = {}) => ({ ...FIXADO, changes: [], ...extra })
const drift = (extra = {}, contrato = {}) => avaliarDrift({ fixado: FIXADO, observado: observado(extra), contrato })

// ── Os cinco vereditos ─────────────────────────────────────────────────────

test("o vocabulário é fechado e só `unchanged` autoriza avançar", () => {
  assert.deepEqual([...VEREDITOS], ["unchanged", "changed", "missing", "unverifiable", "corrupt"])
  assert.equal(VEREDITO_LIMPO, "unchanged")
  assert.equal(permiteAvancar(drift()), true)
  for (const sujo of [{ graphHash: "outro" }, { graphHash: null }, { graphHash: undefined }, { graphHash: 42 }]) {
    assert.equal(permiteAvancar(drift(sujo)), false, `${JSON.stringify(sujo)} autorizou`)
  }
})

/**
 * OS TRÊS QUE IMPORTAM. `missing` é "o lado observado não existe"; `unverifiable`
 * é "faltou a régua"; `corrupt` é "o que veio não é do formato esperado". Nenhum
 * dos três é igual nem diferente — e nenhum pode virar `unchanged`.
 */
test("`missing`, `unverifiable` e `corrupt` são distintos entre si e de `unchanged`", () => {
  assert.equal(compararDimensao("x", "x"), "unchanged")
  assert.equal(compararDimensao("x", "y"), "changed")
  assert.equal(compararDimensao("x", null), "missing", "o lado observado não existe")
  assert.equal(compararDimensao("x", undefined), "unverifiable", "ninguém mediu")
  assert.equal(compararDimensao(null, "x"), "unverifiable", "sem fixação não há régua")
  assert.equal(compararDimensao("x", 42), "corrupt", "tipo diferente não é `changed`: é formato errado")
})

test("cada dimensão do §2.2 é comparada e tem nome PRÓPRIO", () => {
  assert.deepEqual([...DIMENSOES],
    ["sourceCommit", "workspaceSnapshotHash", "graphHash", "journalHeadHash", "config", "schemas"])
  for (const d of DIMENSOES) {
    const r = drift({ [d]: "divergente" })
    assert.equal(r.blocks, true, `${d} divergente não bloqueou`)
    assert.ok(r.dirtyDimensions.some((x) => x.dimension === d),
      `${d} precisa ser NOMEADA — commit trocado é checkout, schema diferente é migração, journal adulterado é incidente`)
  }
})

test("o PIOR veredito manda: a dimensão mais grave define o do conjunto", () => {
  const r = avaliarDrift({ fixado: FIXADO, observado: observado({ graphHash: "outro", config: undefined }) })
  assert.equal(r.verdict, "unverifiable", "`changed` e `unverifiable` juntos: o mais grave é o veredito")
  assert.equal(r.dirtyDimensions.length, 2, "e as duas continuam nomeadas")
})

/** BLOQUEIA por padrão. Default permissivo transformaria buraco de medição em autorização. */
test("CONTROLE NEGATIVO: entrada ausente ou malformada BLOQUEIA, nunca libera", () => {
  for (const entrada of [{}, { fixado: FIXADO }, { observado: observado() }, { fixado: null, observado: null }]) {
    const r = avaliarDrift(entrada)
    assert.equal(r.blocks, true, `${JSON.stringify(entrada)} liberou`)
    assert.equal(r.verdict, "unverifiable")
  }
  assert.equal(permiteAvancar(null), false)
  assert.equal(permiteAvancar(undefined), false)
})

// ── Mudanças no workspace, por espécie ─────────────────────────────────────

test("cada espécie de mudança tem semântica EXPLÍCITA e bloqueia", () => {
  assert.deepEqual([...ESPECIES_DE_MUDANCA],
    ["added", "removed", "modified", "renamed", "mode", "symlink", "eol"])
  for (const kind of ["added", "removed", "modified", "renamed", "mode", "symlink"]) {
    const r = drift({ changes: [{ path: "src/a.js", kind }] })
    assert.equal(r.blocks, true, `\`${kind}\` não bloqueou`)
    assert.ok(r.reason.includes(kind), `o motivo precisa NOMEAR a espécie: ${r.reason}`)
  }
})

/**
 * `renamed` não é `added` + `removed`. Tratá-lo assim contaria uma mudança como
 * duas e esconderia a relação entre os dois caminhos.
 */
test("`renamed`, `mode` e `symlink` são espécies próprias — não colapsam em `modified`", () => {
  const r = classificarMudancas([
    { path: "a.js", kind: "renamed" }, { path: "b.sh", kind: "mode" }, { path: "c", kind: "symlink" },
  ])
  assert.deepEqual(r.counted.map((m) => m.kind), ["renamed", "mode", "symlink"])
})

/**
 * Espécie DESCONHECIDA é `corrupt`, nunca ignorada. Tratá-la como inócua
 * deixaria o detector cego para o que ainda não foi desenhado.
 */
test("CONTROLE NEGATIVO: espécie desconhecida é `corrupt`, não é ignorada", () => {
  const r = drift({ changes: [{ path: "a.js", kind: "quantum" }] })
  assert.equal(r.verdict, "corrupt")
  assert.equal(r.blocks, true)
  assert.deepEqual([...r.changes.unknown], ["a.js"])
})

// ── EOL: tolerância só quando o CONTRATO declara ───────────────────────────

test("EOL só é inócuo quando o contrato AUTORIZA — e é a única espécie tolerável", () => {
  assert.deepEqual([...ESPECIES_IGNORAVEIS], ["eol"], "a lista de toleráveis é fechada e curta")

  const semContrato = drift({ changes: [{ path: "a.js", kind: "eol" }] })
  assert.equal(semContrato.blocks, true, "por padrão, EOL é conteúdo")

  const comContrato = drift({ changes: [{ path: "a.js", kind: "eol" }] }, { toleraEol: true })
  assert.equal(comContrato.blocks, false)
  assert.deepEqual([...comContrato.changes.ignored], ["a.js"])
})

test("a tolerância NÃO se estende a outras espécies", () => {
  const r = drift({ changes: [{ path: "a.js", kind: "modified" }] }, { toleraEol: true })
  assert.equal(r.blocks, true, "tolerar EOL não pode virar tolerar conteúdo")
})

// ── Resíduos: allowlist ESTÁTICA ───────────────────────────────────────────

/**
 * A allowlist é ESTÁTICA de propósito. Uma derivada do que se observa se
 * ajustaria ao drift em vez de acusá-lo — bastaria o ruído aparecer para virar
 * exceção.
 */
test("só resíduo DECLARADO é ignorado, e a lista é versionada", () => {
  assert.deepEqual([...RESIDUOS_IGNORADOS], [".gstack/", "node_modules/", ".git/"])
  for (const residuo of RESIDUOS_IGNORADOS) {
    const r = drift({ changes: [{ path: `${residuo}algo/x.json`, kind: "added" }] })
    assert.equal(r.blocks, false, `${residuo} devia ser ignorado`)
  }
})

test("CONTROLE NEGATIVO: prefixo PARECIDO não é resíduo declarado", () => {
  for (const p of [".gstackrc", "node_modules_backup/x.js", "src/.gstack-ish/y.js", ".gitignore"]) {
    const r = drift({ changes: [{ path: p, kind: "added" }] })
    assert.equal(r.blocks, true, `\`${p}\` foi engolido pela allowlist`)
  }
})

// ── Normalização determinística ────────────────────────────────────────────

/**
 * `src\\a.js` no Windows e `src/a.js` no Linux são o mesmo arquivo. Um detector
 * que os visse como dois acusaria drift em toda troca de máquina — ruído que
 * ensina a ignorar o alarme.
 */
test("a normalização de caminho é determinística e cross-platform", () => {
  assert.equal(normalizarCaminho("src\\a.js"), "src/a.js")
  assert.equal(normalizarCaminho("./src/a.js"), "src/a.js")
  assert.equal(normalizarCaminho("src/a/"), "src/a")
  assert.equal(normalizarCaminho("src\\\\a\\\\b.js"), "src/a/b.js")
  assert.equal(normalizarCaminho(null), "")
  assert.deepEqual(caminhosRelevantes(["b.js", ".gstack/x", "a.js"]), ["a.js", "b.js"], "e ordena")
})

test("a normalização de EOL cobre CRLF e CR isolado", () => {
  assert.equal(normalizarEol("a\r\nb\rc\nd"), "a\nb\nc\nd")
  assert.equal(normalizarEol(null), "")
})

test("resíduo declarado é reconhecido mesmo com barra do Windows", () => {
  const r = drift({ changes: [{ path: ".gstack\\runs\\abc\\verify.json", kind: "added" }] })
  assert.equal(r.blocks, false, "a normalização precisa acontecer ANTES da comparação com a allowlist")
})

// ── Replay determinístico ──────────────────────────────────────────────────

test("REPLAY: o mesmo conjunto produz o MESMO veredito", () => {
  const entrada = {
    fixado: FIXADO,
    observado: observado({ graphHash: "outro", changes: [{ path: "b.js", kind: "added" }, { path: "a.js", kind: "removed" }] }),
  }
  const a = avaliarDrift(entrada)
  const b = avaliarDrift(entrada)
  assert.deepEqual(JSON.parse(JSON.stringify(a)), JSON.parse(JSON.stringify(b)))
  assert.equal(a.schemaVersion, DRIFT_SCHEMA)
})

// ── TOCTOU e a fronteira do módulo ─────────────────────────────────────────

/**
 * TOCTOU RECONHECIDO. Verificar o snapshot NÃO autoriza assumir que ele
 * continuará igual durante um efeito — entre a leitura e o efeito existe uma
 * janela, e nada aqui a fecha. O veredito descreve o INSTANTE da observação, e é
 * por isso que ele é reverificado antes de promover, não uma vez no começo.
 */
test("o contrato de TOCTOU está ESCRITO, não subentendido", () => {
  const fonte = readFileSync(path.join(import.meta.dirname, "..", "src", "mission", "drift.js"), "utf-8")
  assert.match(fonte, /TOCTOU/, "a limitação precisa estar escrita onde quem usa vai ler")
  assert.match(fonte, /NÃO autoriza assumir que ele continuará igual/)
})

test("o módulo VERIFICA e não corrige: sem disco, sem processo, sem relógio", () => {
  const fonte = readFileSync(path.join(import.meta.dirname, "..", "src", "mission", "drift.js"), "utf-8")
  const codigo = fonte.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")

  for (const proibido of ["child_process", "spawn(", "execFile", "writeFileSync", "readFileSync", "rmSync", "mkdirSync"]) {
    assert.equal(codigo.includes(proibido), false,
      `\`${proibido}\`: uma pergunta que conserta o que encontra deixa de ser pergunta`)
  }
  assert.equal(/Date\.now\(\)|new Date\(/.test(codigo), false, "relógio quebraria o replay determinístico")
  assert.equal(/randomUUID|Math\.random/.test(codigo), false)
})

/** A allowlist não pode crescer a partir do que foi observado. */
test("MUTAÇÃO: a allowlist é estática — nada no observado a altera", () => {
  const fonte = readFileSync(path.join(import.meta.dirname, "..", "src", "mission", "drift.js"), "utf-8")
  const codigo = fonte.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")
  assert.match(codigo, /RESIDUOS_IGNORADOS = Object\.freeze/, "a lista é congelada")
  assert.equal(/RESIDUOS_IGNORADOS\s*\.\s*(push|concat)|\.\.\.RESIDUOS_IGNORADOS\s*,/.test(codigo), false,
    "uma allowlist que cresce com o observado se ajustaria ao drift em vez de acusá-lo")

  // E o comportamento: um `observado` que tente declarar exceções é ignorado.
  const r = avaliarDrift({
    fixado: FIXADO,
    observado: observado({ changes: [{ path: "src/a.js", kind: "modified" }], ignore: ["src/a.js"], residuos: ["src/"] }),
  })
  assert.equal(r.blocks, true, "o observado não tem voz sobre o que é ignorado")
})

// ── O contrato do verificador (S54.4f) ─────────────────────────────────────

/**
 * O EXECUTOR PASSOU A EXIGIR UMA FUNÇÃO, não um veredito pronto — e a diferença
 * é o MOMENTO. Um veredito já calculado deixaria a hora da verificação nas mãos
 * de quem chama, e uma observação feita minutos antes descreve uma árvore que
 * pode já ter mudado.
 *
 * O QUE ESTA VALIDAÇÃO NÃO ALCANÇA, e está escrito no módulo: um chamador
 * determinado ainda pode FABRICAR um veredito que ecoe os anchors certos.
 * Nenhuma validação de forma impede isso. O que a exigência de função compra é
 * estreitamento de janela, não prova de honestidade.
 */

const ANCHORS = Object.freeze({
  missionId: "m1", sourceCommit: FIXADO.sourceCommit,
  workspaceSnapshotHash: FIXADO.workspaceSnapshotHash, graphHash: "g1",
})

const vereditoBom = (extra = {}) => ({ ...ANCHORS, state: "unchanged", stale: false, observationHash: "obs1", ...extra })

test("o veredito precisa ECOAR os anchors, ter `observationHash` e estar `unchanged`", async () => {
  const { problemasDoVeredito, vereditoDeDriftValido, ANCHORS_DA_MISSAO } = await import("../src/mission/drift.js")
  assert.deepEqual([...ANCHORS_DA_MISSAO], ["missionId", "sourceCommit", "workspaceSnapshotHash", "graphHash"])
  assert.deepEqual(problemasDoVeredito(vereditoBom(), ANCHORS), [])
  assert.equal(vereditoDeDriftValido(vereditoBom(), ANCHORS), true)
})

/** O eco é o que amarra a resposta à pergunta: sem ele, um `unchanged` de outra missão passaria. */
test("CONTROLE NEGATIVO: veredito de OUTRA missão ou de outro snapshot é recusado", async () => {
  const { problemasDoVeredito } = await import("../src/mission/drift.js")
  for (const anchor of ["missionId", "sourceCommit", "workspaceSnapshotHash", "graphHash"]) {
    const p = problemasDoVeredito(vereditoBom({ [anchor]: "outro" }), ANCHORS)
    assert.ok(p.some((x) => x.includes(anchor)), `\`${anchor}\` divergente passou: ${JSON.stringify(p)}`)
  }
})

test("CONTROLE NEGATIVO: ausente, stale, sem observationHash ou fora de `unchanged` bloqueia", async () => {
  const { problemasDoVeredito } = await import("../src/mission/drift.js")
  assert.match(problemasDoVeredito(null, ANCHORS)[0], /sem verificação não se executa/)
  assert.match(problemasDoVeredito(vereditoBom({ stale: true }), ANCHORS)[0], /`stale`/)
  assert.match(problemasDoVeredito(vereditoBom({ observationHash: null }), ANCHORS)[0], /observationHash/)
  for (const estado of ["changed", "missing", "unverifiable", "corrupt"]) {
    const p = problemasDoVeredito(vereditoBom({ state: estado }), ANCHORS)
    assert.ok(p.some((x) => x.includes(estado)), `\`${estado}\` passou`)
  }
  assert.match(problemasDoVeredito(vereditoBom(), null)[0], /anchors da missão ausentes/)
})

test("o verificador CANÔNICO devolve veredito no formato do contrato", async () => {
  const { verificarDrift, problemasDoVeredito } = await import("../src/mission/drift.js")
  const observar = (a) => ({ ...a, config: undefined, schemas: undefined, journalHeadHash: undefined, changes: [], observationHash: "obs1" })

  // Sem `config`/`schemas`/`journalHeadHash` fixados nem observados, as três
  // ficam `unverifiable` — e o contrato recusa, que é o fail-closed correto.
  const parcial = verificarDrift(ANCHORS, { observar })
  assert.equal(parcial.state, "unverifiable")
  assert.ok(problemasDoVeredito(parcial, ANCHORS).length > 0)

  // Com todas as dimensões observadas iguais às fixadas, o veredito fecha.
  const completos = { ...ANCHORS, config: "c1", schemas: "s1", journalHeadHash: "h1" }
  const bom = verificarDrift(completos, {
    observar: (a) => ({ ...a, changes: [], observationHash: "obs2" }),
  })
  assert.equal(bom.state, "unchanged")
  assert.equal(bom.observationHash, "obs2")
  assert.deepEqual(problemasDoVeredito(bom, completos), [])
})

test("o verificador canônico NÃO toca o mundo — quem observa é injetado", async () => {
  const { verificarDrift } = await import("../src/mission/drift.js")
  assert.throws(() => verificarDrift(ANCHORS, {}), /`observar` injetado/)
  assert.throws(() => verificarDrift(null, { observar: () => ({}) }), /sem anchors/)
})

// ── LOTE B — drift: entrada ausente e o veredito de dimensão limpa ─────────

test("`classificarMudancas` sem lista devolve baldes VAZIOS — ausência não é mudança", async () => {
  // `observado.changes` pode não existir: um observador que não sabe listar
  // mudanças é diferente de um que observou zero. Os dois chegam aqui como
  // "nada a classificar", e quem os distingue é o veredito de dimensão.
  const { classificarMudancas } = await import("../src/mission/drift.js")
  for (const entrada of [null, undefined, []]) {
    const r = classificarMudancas(entrada)
    assert.deepEqual(r.counted, [], `${JSON.stringify(entrada)}: nada contado`)
    assert.deepEqual(r.unknown, [], "e nada desconhecido")
    assert.deepEqual(r.ignored, [], "e nada ignorado")
  }
})

test("mudança de arquivo com âncoras IGUAIS ainda é `changed` — árvore mexida não é limpa", async () => {
  // O ramo `mudou ? "changed" : VEREDITO_LIMPO`: quando NENHUMA dimensão âncora
  // divergiu, quem decide é a existência de mudança no worktree. Sem isso, um
  // arquivo modificado com todas as âncoras iguais passaria por árvore limpa —
  // e a missão agiria sobre um estado que ninguém aprovou.
  const { avaliarDrift } = await import("../src/mission/drift.js")
  const FIXO = {
    sourceCommit: "a".repeat(40), workspaceSnapshotHash: "b".repeat(64),
    graphHash: "g1", journalHeadHash: "h1", config: "c1", schemas: "s1",
  }

  const limpo = avaliarDrift({ fixado: FIXO, observado: { ...FIXO, changes: [] } })
  assert.equal(limpo.verdict, "unchanged", "âncoras iguais e nada mudado: árvore limpa")

  const comMudanca = avaliarDrift({
    fixado: FIXO,
    observado: { ...FIXO, changes: [{ path: "src/a.js", kind: "modified" }] },
  })
  assert.equal(comMudanca.verdict, "changed",
    "âncoras iguais mas arquivo modificado: a árvore MUDOU")
  assert.notEqual(limpo.verdict, comMudanca.verdict,
    "se os dois dessem o mesmo veredito, a lista de mudanças não estaria sendo lida")
})

test("`verificarDrift` sem `observationHash` no observado registra `null`, nunca `undefined`", async () => {
  // O hash da observação é o que permite conferir DEPOIS que a verificação
  // falava daquele instante. Um observador que não o produz precisa dizer isso
  // explicitamente: `undefined` sumiria da serialização e o registro ficaria sem
  // o campo, indistinguível de um registro de versão antiga.
  const { verificarDrift } = await import("../src/mission/drift.js")
  const ANCHORS = {
    missionId: "m1", sourceCommit: "a".repeat(40),
    workspaceSnapshotHash: "b".repeat(64), graphHash: "g1",
  }

  const semHash = verificarDrift(ANCHORS, { observar: (a) => ({ ...a, changes: [] }) })
  assert.equal(semHash.observationHash, null, "sem hash observado, o campo é NULO e PRESENTE")
  assert.ok("observationHash" in semHash, "o campo precisa existir no registro")

  const comHash = verificarDrift(ANCHORS, {
    observar: (a) => ({ ...a, changes: [], observationHash: "obs-42" }),
  })
  assert.equal(comHash.observationHash, "obs-42", "e o observado, quando existe, é preservado")
})

test("`verificarDrift` recusa observação AUSENTE — não observar não é observar limpo", async () => {
  // O outro lado do `(observado && ...)`: um `observar` que devolve `null`
  // significa que a observação não aconteceu, e o veredito precisa refletir isso
  // em vez de reportar hash nulo sobre uma árvore que ninguém olhou.
  const { verificarDrift } = await import("../src/mission/drift.js")
  const ANCHORS = { missionId: "m1", sourceCommit: "a".repeat(40), workspaceSnapshotHash: "b".repeat(64), graphHash: "g1" }

  const r = verificarDrift(ANCHORS, { observar: () => null })
  assert.equal(r.observationHash, null)
  assert.notEqual(r.state, "unchanged",
    "observação ausente NÃO pode ser lida como árvore limpa")
})

test("dimensão ÂNCORA divergente domina o veredito, independente das mudanças", async () => {
  // O outro lado de `presentes.length === 0`: quando alguma dimensão âncora
  // diverge, ela é que decide — e o veredito vem da PIOR delas, não da média.
  // Uma âncora divergente com worktree limpo ainda é drift: o commit mudou
  // debaixo da missão.
  const { avaliarDrift } = await import("../src/mission/drift.js")
  const FIXO = {
    sourceCommit: "a".repeat(40), workspaceSnapshotHash: "b".repeat(64),
    graphHash: "g1", journalHeadHash: "h1", config: "c1", schemas: "s1",
  }
  const r = avaliarDrift({
    fixado: FIXO,
    observado: { ...FIXO, sourceCommit: "c".repeat(40), changes: [] },
  })
  assert.equal(r.dimensions.sourceCommit, "changed", "a âncora divergente é acusada por nome")
  assert.notEqual(r.verdict, "unchanged",
    "worktree limpo NÃO absolve âncora divergente — o commit mudou debaixo da missão")
  assert.equal(r.dimensions.graphHash, "unchanged", "e as demais continuam sendo julgadas por si")
})
