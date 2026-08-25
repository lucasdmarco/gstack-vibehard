/**
 * PRD52 S52.E — §26.3: evidência de suporte é uma matriz OS × Node.
 *
 * O que os testes protegem é a assimetria: `not_run` não vira verde por
 * analogia com a célula vizinha, e também não vira vermelho por ninguém ter
 * medido. As duas conversões são erros, e são erros diferentes.
 */
import test from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"

const repoRoot = path.resolve(import.meta.dirname, "..")
const imp = (rel) => import(`${pathToFileURL(path.join(repoRoot, rel))}?t=${Date.now()}`)
const M = () => imp("src/release/support-matrix.js")

/** Um repo sintético com o workflow que declara a grade. */
async function repoComGrade(os, node) {
  const dir = await mkdtemp(path.join(tmpdir(), "gstack-matrix-"))
  await mkdir(path.join(dir, ".github", "workflows"), { recursive: true })
  await writeFile(path.join(dir, ".github", "workflows", "runtime-compat.yml"),
    `jobs:\n  matrix:\n    strategy:\n      matrix:\n        os: [${os.join(", ")}]\n        node: [${node.join(", ")}]\n`)
  return dir
}

const SHA_DA_FIXTURE = "a".repeat(40)

/**
 * A fixture passou a carregar `sourceCommit` (S54.4g): recibo que nao diz de que
 * arvore veio nao cobre celula, e uma fixture sem origem estaria testando um
 * caminho que o produto nao aceita mais.
 */
const celulaProvada = (os, nodeVersion, sourceCommit = SHA_DA_FIXTURE) => ({
  os, arch: "x64", nodeVersion, sourceCommit,
  packageHash: "sha256:pkg", installReceiptRef: "r/install", runtimeReceiptRef: "r/runtime",
  uninstallReceiptRef: "r/uninstall", verdict: "pass",
})

test("a grade é DERIVADA do workflow, não digitada no módulo", async () => {
  const { gradeDeclarada } = await M()
  const dir = await repoComGrade(["ubuntu-latest", "windows-latest"], [20, 22])
  try {
    const g = gradeDeclarada(dir)
    assert.deepEqual(g.os, ["ubuntu-latest", "windows-latest"])
    assert.deepEqual(g.node, ["20", "22"])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("célula nova nasce `not_run` — acrescentar Node ao CI faz a matriz crescer", async () => {
  const { construirMatriz } = await M()
  const dir = await repoComGrade(["ubuntu-latest"], [20, 22, 24])
  try {
    const m = construirMatriz({ cwd: dir })
    assert.equal(m.cells.length, 3)
    assert.deepEqual(m.counts, { pass: 0, fail: 0, not_run: 3 })
    assert.deepEqual(m.proven, [], "a matriz pública só tem célula provada")
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("sem workflow legível, a grade é VAZIA — nunca uma grade default inventada", async () => {
  const { construirMatriz } = await M()
  const dir = await mkdtemp(path.join(tmpdir(), "gstack-matrix-vazia-"))
  try {
    const m = construirMatriz({ cwd: dir })
    assert.deepEqual(m.cells, [])
    assert.equal(m.grid.source, null)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("célula com os quatro recibos é `pass` e entra na matriz pública", async () => {
  const { construirMatriz, chaveDaCelula } = await M()
  const dir = await repoComGrade(["ubuntu-latest"], [22])
  try {
    const chave = chaveDaCelula("ubuntu-latest", "22")
    const m = construirMatriz({ cwd: dir, expectedCommit: SHA_DA_FIXTURE, receipts: { [chave]: celulaProvada("ubuntu-latest", "22") } })
    assert.deepEqual(m.proven, [chave])
    assert.deepEqual(m.invalidCells, [])
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("CONTROLE NEGATIVO: `pass` sem os quatro recibos é célula MALFORMADA, não verde", async () => {
  const { construirMatriz, chaveDaCelula } = await M()
  const dir = await repoComGrade(["ubuntu-latest"], [22])
  try {
    const chave = chaveDaCelula("ubuntu-latest", "22")
    const alegada = { ...celulaProvada("ubuntu-latest", "22"), uninstallReceiptRef: null }
    const m = construirMatriz({ cwd: dir, expectedCommit: SHA_DA_FIXTURE, receipts: { [chave]: alegada } })
    assert.equal(m.invalidCells.length, 1, "um verde alegado não vira verde por ser alegado")
    assert.ok(m.invalidCells[0].problems.some((p) => p.includes("uninstallReceiptRef")))
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("CONTROLE NEGATIVO: declarar suporte a célula não executada é recusado com o nome dela", async () => {
  const { construirMatriz, problemasDaDeclaracao, chaveDaCelula } = await M()
  const dir = await repoComGrade(["macos-latest"], [18])
  try {
    const m = construirMatriz({ cwd: dir })
    const p = problemasDaDeclaracao([chaveDaCelula("macos-latest", "18")], m)
    assert.equal(p.length, 1)
    assert.ok(p[0].includes("macos-latest::node18") && p[0].includes("not_run"))
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("reduzir a faixa declarada é legítimo; ampliar sem célula verde não", async () => {
  const { construirMatriz, problemasDaDeclaracao, chaveDaCelula } = await M()
  const dir = await repoComGrade(["ubuntu-latest"], [20, 22])
  try {
    const provada = chaveDaCelula("ubuntu-latest", "22")
    const m = construirMatriz({ cwd: dir, expectedCommit: SHA_DA_FIXTURE, receipts: { [provada]: celulaProvada("ubuntu-latest", "22") } })
    assert.deepEqual(problemasDaDeclaracao([provada], m), [], "declarar SÓ a provada é honesto")
    assert.equal(problemasDaDeclaracao([provada, chaveDaCelula("ubuntu-latest", "20")], m).length, 1)
  } finally { await rm(dir, { recursive: true, force: true }) }
})

// ── O estado REAL deste repositório ────────────────────────────────────────

test("a matriz REAL do repo tem 12 células, todas `not_run` (o CI nunca rodou)", async () => {
  const { construirMatriz } = await M()
  const m = construirMatriz({ cwd: repoRoot })
  assert.deepEqual(m.grid.os, ["ubuntu-latest", "windows-latest", "macos-latest"])
  assert.deepEqual(m.grid.node, ["18", "20", "22", "24"])
  assert.equal(m.cells.length, 12)
  assert.equal(m.counts.not_run, 12, "nenhuma execução observada: pintar de verde ou vermelho seria inventar")
  assert.deepEqual(m.proven, [])
})

// ── O gate de publicação ───────────────────────────────────────────────────

const guard = async (over = {}) => {
  const { publishGuard } = await imp("src/project-plan/publish-guard.js")
  return publishGuard({ cwd: repoRoot, exec: () => "", dream: () => ({ summary: {}, claims: [] }), ...over })
}
const check = (r) => r.checks.find((c) => c.id === "support-matrix")

test("matriz 0/12 NÃO reprova o release: ausência de execução não é defeito", async () => {
  const r = await guard()
  assert.equal(check(r).status, "not_applicable")
  assert.ok(!r.failed.includes("support-matrix"), "reprovar por `not_run` diria 'quebrado' onde ninguém mediu")
})

test("CONTROLE NEGATIVO: célula que FALHOU reprova o release", async () => {
  const r = await guard({
    supportMatrix: () => ({
      cells: [{ key: "ubuntu-latest::node22", verdict: "fail", problems: [] }],
      proven: [], invalidCells: [],
    }),
  })
  assert.equal(check(r).status, "failed")
  assert.ok(check(r).detail.includes("ubuntu-latest::node22"))
})

test("CONTROLE NEGATIVO: declaração acima da prova reprova o release", async () => {
  const r = await guard({
    supportMatrix: () => ({
      cells: [{ key: "ubuntu-latest::node22", verdict: "not_run", problems: [] }],
      proven: [], invalidCells: [], declaredSupport: ["ubuntu-latest::node22"],
    }),
  })
  assert.equal(check(r).status, "failed")
  assert.ok(check(r).detail.includes("sem prova"))
})

// ═══════════════════════════════════════════════════════════════════════════
// `construirMatriz` É FAIL-CLOSED — S54.4g
//
// A verificação de proveniência morava em quem chamava, e três chamadores em
// quatro não chamavam. Agora a regra é da função: sem `expectedCommit`, recibo
// nenhum cobre; com ele, só cobre o recibo que declara o mesmo commit.
// ═══════════════════════════════════════════════════════════════════════════

const SHA = SHA_DA_FIXTURE
const OUTRO_SHA = "b".repeat(40)

/** O mesmo `repoComGrade`, com o descarte garantido — estes testes sao muitos. */
async function comWorkflow(os, node, fn) {
  const dir = await repoComGrade(os, node)
  try { await fn(dir) } finally { await rm(dir, { recursive: true, force: true }) }
}

const celulaDoCommit = (os, node, commit) => ({
  ...celulaProvada(os, node), sourceCommit: commit,
})

test("SEM `expectedCommit`, recibo nenhum cobre — e a matriz DIZ que é inconclusiva", async () => {
  const { construirMatriz, chaveDaCelula } = await M()
  await comWorkflow(["ubuntu-latest"], ["22"], (dir) => {
    const chave = chaveDaCelula("ubuntu-latest", "22")
    const m = construirMatriz({ cwd: dir, receipts: { [chave]: celulaDoCommit("ubuntu-latest", "22", SHA) } })

    assert.equal(m.counts.pass, 0)
    assert.equal(m.counts.not_run, 1)
    assert.equal(m.provenance.state, "inconclusive")
    assert.match(m.provenance.problems[0], /sem `expectedCommit`/)
    assert.deepEqual(m.provenance.discarded, [chave], "o descarte fica NOMEADO — silêncio pareceria CI que nunca rodou")
  })
})

test("CONTROLE POSITIVO: com o `expectedCommit` certo, o mesmo recibo cobre", async () => {
  const { construirMatriz, chaveDaCelula } = await M()
  await comWorkflow(["ubuntu-latest"], ["22"], (dir) => {
    const chave = chaveDaCelula("ubuntu-latest", "22")
    const m = construirMatriz({
      cwd: dir, expectedCommit: SHA,
      receipts: { [chave]: celulaDoCommit("ubuntu-latest", "22", SHA) },
    })
    assert.equal(m.counts.pass, 1)
    assert.equal(m.provenance.state, "verified")
    assert.deepEqual(m.provenance.discarded, [])
  })
})

test("CONTROLE NEGATIVO: recibo de OUTRO commit é descartado, e o motivo nomeia os dois", async () => {
  const { construirMatriz, chaveDaCelula } = await M()
  await comWorkflow(["ubuntu-latest"], ["22"], (dir) => {
    const chave = chaveDaCelula("ubuntu-latest", "22")
    const m = construirMatriz({
      cwd: dir, expectedCommit: SHA,
      receipts: { [chave]: celulaDoCommit("ubuntu-latest", "22", OUTRO_SHA) },
    })
    assert.equal(m.counts.pass, 0)
    assert.equal(m.counts.not_run, 1)
    assert.match(m.provenance.discarded[0], new RegExp(OUTRO_SHA))
    assert.match(m.provenance.discarded[0], new RegExp(SHA))
  })
})

test("recibo SEM `sourceCommit` não cobre — evidência sem origem é evidência de coisa nenhuma", async () => {
  const { construirMatriz, chaveDaCelula } = await M()
  await comWorkflow(["ubuntu-latest"], ["22"], (dir) => {
    const chave = chaveDaCelula("ubuntu-latest", "22")
    // `celulaProvada` agora carrega origem por padrão; aqui ela é removida de
    // propósito, que é o caso de um recibo antigo, escrito antes da regra.
    const semOrigem = { ...celulaProvada("ubuntu-latest", "22"), sourceCommit: null }
    const m = construirMatriz({ cwd: dir, expectedCommit: SHA, receipts: { [chave]: semOrigem } })
    assert.equal(m.counts.pass, 0)
    assert.match(m.provenance.discarded[0], /sem `sourceCommit`/)
  })
})

test("FORMA ERRADA reprova em voz alta: `receipts` como LISTA não vira doze `not_run` silenciosos", async () => {
  // Uma lista indexa por posição e daria `undefined` em toda chave. O resultado
  // pareceria um CI que nunca rodou — o erro do chamador viraria diagnóstico
  // errado sobre o CI.
  const { construirMatriz } = await M()
  await comWorkflow(["ubuntu-latest"], ["22"], (dir) => {
    const m = construirMatriz({ cwd: dir, expectedCommit: SHA, receipts: [celulaDoCommit("ubuntu-latest", "22", SHA)] })
    assert.equal(m.provenance.state, "inconclusive")
    assert.match(m.provenance.problems[0], /veio como LISTA/)
    assert.equal(m.counts.not_run, 1)
  })
})

test("recibo malformado dentro do mapa é descartado por nome, sem derrubar a matriz", async () => {
  const { construirMatriz, chaveDaCelula } = await M()
  await comWorkflow(["ubuntu-latest"], ["22"], (dir) => {
    const chave = chaveDaCelula("ubuntu-latest", "22")
    for (const lixo of [null, "texto", 42]) {
      const m = construirMatriz({ cwd: dir, expectedCommit: SHA, receipts: { [chave]: lixo } })
      assert.equal(m.counts.not_run, 1)
      assert.match(m.provenance.discarded[0], /malformado|sem `sourceCommit`/)
    }
  })
})

// ── Mutation controls ──────────────────────────────────────────────────────

test("MUTATION CONTROL: remover a comparação de commit deixa recibo alheio pintar a célula", async () => {
  const { construirMatriz, chaveDaCelula } = await M()
  await comWorkflow(["ubuntu-latest"], ["22"], (dir) => {
    const chave = chaveDaCelula("ubuntu-latest", "22")
    const alheio = { [chave]: celulaDoCommit("ubuntu-latest", "22", OUTRO_SHA) }

    // A MUTAÇÃO, escrita à mão: usar os recibos sem perguntar de onde vieram.
    // É literalmente o código anterior a esta correção.
    const semFiltro = construirMatrizSemProveniencia(alheio)
    assert.equal(semFiltro.pass, 1, "a mutação pinta a célula com evidência de outra árvore")

    assert.equal(construirMatriz({ cwd: dir, expectedCommit: SHA, receipts: alheio }).counts.pass, 0,
      "a versão CORRETA não pinta")
  })
})

/** A mutação: o filtro de proveniência simplesmente não existe. */
function construirMatrizSemProveniencia(receipts) {
  return { pass: Object.values(receipts).filter((c) => c.verdict === "pass").length }
}

test("MUTATION CONTROL: remover a exigência de `expectedCommit` restaura a cobertura falsa", async () => {
  const { construirMatriz, chaveDaCelula } = await M()
  await comWorkflow(["ubuntu-latest"], ["22"], (dir) => {
    const chave = chaveDaCelula("ubuntu-latest", "22")
    const receipts = { [chave]: celulaDoCommit("ubuntu-latest", "22", SHA) }

    // Sem alvo, a mutação usa tudo o que recebeu.
    assert.equal(construirMatrizSemProveniencia(receipts).pass, 1)
    assert.equal(construirMatriz({ cwd: dir, receipts }).counts.pass, 0,
      "a versão CORRETA exige o alvo antes de contar qualquer cobertura")
  })
})

test("MUTATION CONTROL: aceitar LISTA silenciosamente faria a matriz culpar o CI pelo erro do chamador", async () => {
  const { construirMatriz } = await M()
  await comWorkflow(["ubuntu-latest"], ["22"], (dir) => {
    const lista = [celulaDoCommit("ubuntu-latest", "22", SHA)]
    // A mutação: indexar a lista como se fosse mapa. Nenhum erro, zero cobertura,
    // e nada dizendo que a forma estava errada.
    const m = construirMatriz({ cwd: dir, expectedCommit: SHA, receipts: lista })
    assert.notDeepEqual(m.provenance.problems, [],
      "a versão CORRETA acusa a forma em vez de devolver `not_run` mudo")
  })
})
