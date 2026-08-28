import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, writeFileSync, mkdirSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { cleanupTmp } from "./helpers/tmp.js"
import {
  ingerirRelatorios, celulaDoResultado, oraculosDoRecibo,
  divergenciasDeProveniencia, problemasDoRelatorio, RECIBOS_DA_CELULA, majorDoNode, lerTexto,
} from "../src/release/matrix-intake.js"
import { chaveDaCelula } from "../src/release/support-matrix.js"
import { problemasDaCelula } from "../src/meta/prd52-schemas.js"

/**
 * PRD52 S52.O — os relatórios do CI viram células do §26.3.
 *
 * O CASO REAL que este arquivo guarda: o `runtime-compat.yml` rodou 12/12 verde
 * no commit 70ceebf e o critério `pacote_cross_os` continuou dizendo "0/12
 * células provadas — o CI nunca rodou". Duas coisas separadas estavam erradas e
 * a frase escondia as duas: o runner não media UNINSTALL (e o §26.3 recusa
 * `pass` sem esse recibo, então nenhuma execução poderia pintar célula), e nada
 * lia os relatórios — `construirMatriz` aceita `receipts` desde o S52.E e
 * ninguém nunca passou nenhum.
 *
 * A ingestão dos 12 relatórios reais daquela run produz `not_run`, não `pass` e
 * não `fail`: o produto passou em tudo o que foi medido, e o que faltou foi
 * MEDIÇÃO. Essa distinção é o que a maior parte deste arquivo protege.
 */

const COMMIT = "a".repeat(40)
const OUTRO_COMMIT = "b".repeat(40)

const ORACULOS_DE_RUNTIME = ["doctor", "dream-audit", "create", "context", "verify", "state", "isolamento"]

const check = (nome, ok = true) => ({ nome, ok })

const resultado = ({ node = "v20.20.2", verdict = "runtime_compatible", comUninstall = true, quebrar = null } = {}) => ({
  node,
  verdict,
  checks: [
    check("install"),
    ...ORACULOS_DE_RUNTIME.map((n) => check(n, n !== quebrar)),
    ...(comUninstall ? [check("uninstall")] : []),
  ],
})

const relatorio = ({ os = "linux/x64", commit = COMMIT, sujo = false, tarball = "sha256:cafe", resultados = [resultado()] } = {}) => ({
  schemaVersion: "gstack.runtime-matrix.v1",
  os,
  tarball: { path: "pkg.tgz", sha256: tarball },
  origem: { commit, sujo },
  resultados,
})

function comRelatorios(docs) {
  const dir = mkdtempSync(path.join(tmpdir(), "gstack-intake-"))
  docs.forEach((d, i) => writeFileSync(path.join(dir, `runtime-matrix-${i}-node.json`), JSON.stringify(d)))
  return dir
}

// ── A célula ────────────────────────────────────────────────────────────────

test("os três recibos e o veredito do runner fecham a célula como `pass`", () => {
  const c = celulaDoResultado(relatorio(), resultado(), "sha256:rel")
  assert.equal(c.verdict, "pass")
  assert.equal(c.os, "ubuntu-latest", "a plataforma vira o rótulo do runner, que é o que a grade usa")
  assert.equal(c.nodeVersion, "20")
  assert.equal(c.packageHash, "sha256:cafe")
  for (const campo of RECIBOS_DA_CELULA) assert.ok(c[campo], `${campo} devia ter referência`)
  assert.deepEqual(problemasDaCelula(c), [], "a célula precisa satisfazer o schema do §26.3")
})

/**
 * O CASO REAL, e o mais importante do arquivo: a run de 2026-08-20 é anterior ao
 * oráculo de uninstall. Sem recibo de uninstall a célula não é verde — e também
 * não é vermelha, porque o produto não reprovou em nada que alguém mediu.
 */
test("sem oráculo de uninstall a célula é `not_run` — nunca `fail`", () => {
  const c = celulaDoResultado(relatorio(), resultado({ comUninstall: false }), "sha256:rel")
  assert.equal(c.verdict, "not_run")
  assert.equal(c.uninstallReceiptRef, null)
  assert.ok(c.installReceiptRef, "o que FOI medido continua com recibo")
  assert.ok(c.runtimeReceiptRef)
  assert.equal(c.packageHash, null, "hash de pacote é afirmação de célula verde")
})

test("`fail` é reservado ao produto medido que reprovou", () => {
  const c = celulaDoResultado(relatorio(), resultado({ verdict: "runtime_incompatible" }), "sha256:rel")
  assert.equal(c.verdict, "fail")
})

test("veredito de AMBIENTE é `not_run` — não acusa o produto", () => {
  const c = celulaDoResultado(relatorio(), resultado({ verdict: "test_environment_invalid" }), "sha256:rel")
  assert.equal(c.verdict, "not_run")
})

/**
 * O recibo de runtime é DERIVADO dos oráculos medidos, não uma lista literal. A
 * primeira versão do módulo escreveu `contexto` onde o oráculo se chama
 * `context`: com lista, o recibo sairia sustentado com um oráculo a menos e
 * ninguém veria.
 */
test("o recibo de runtime cobre TODO oráculo que não é install nem uninstall", () => {
  const r = resultado()
  assert.deepEqual(oraculosDoRecibo("runtimeReceiptRef", r).sort(), [...ORACULOS_DE_RUNTIME].sort())
  assert.deepEqual(oraculosDoRecibo("installReceiptRef", r), ["install"])
  assert.deepEqual(oraculosDoRecibo("uninstallReceiptRef", r), ["uninstall"])
})

test("UM oráculo de runtime reprovado derruba o recibo inteiro", () => {
  const c = celulaDoResultado(relatorio(), resultado({ quebrar: "verify" }), "sha256:rel")
  assert.equal(c.runtimeReceiptRef, null)
  assert.equal(c.verdict, "not_run")
})

/**
 * CONTROLE NEGATIVO do caso vazio: `[].every(...)` é `true`. Sem a exigência de
 * ao menos um oráculo, um resultado SEM checks sustentaria os três recibos por
 * vacuidade — verde perfeito sobre medição nenhuma.
 */
test("resultado sem oráculo nenhum não sustenta recibo por vacuidade", () => {
  const c = celulaDoResultado(relatorio(), { node: "v22.0.0", verdict: "runtime_compatible", checks: [] }, "sha256:rel")
  assert.equal(c.verdict, "not_run")
  for (const campo of RECIBOS_DA_CELULA) assert.equal(c[campo], null)
})

// ── Procedência ─────────────────────────────────────────────────────────────

test("relatórios de TARBALLS diferentes não formam matriz", () => {
  const docs = [relatorio({ tarball: "sha256:um" }), relatorio({ tarball: "sha256:outro" })]
  const p = divergenciasDeProveniencia(docs, { expectedCommit: COMMIT })
  assert.deepEqual(p.map((x) => /TARBALLS diferentes/.test(x)), [true])
})

test("relatórios de COMMITS diferentes não formam matriz", () => {
  const docs = [relatorio({ commit: COMMIT }), relatorio({ commit: OUTRO_COMMIT })]
  const p = divergenciasDeProveniencia(docs, { expectedCommit: COMMIT })
  assert.match(p[0], /COMMITS diferentes/)
})

test("evidência de OUTRO commit é recusada quando a auditoria nomeia o seu", () => {
  const p = divergenciasDeProveniencia([relatorio({ commit: COMMIT })], { expectedCommit: OUTRO_COMMIT })
  assert.equal(p.length, 1)
  assert.match(p[0], /a auditoria pergunta pelo/)
})

test("procedência divergente ZERA os recibos — não ingere o subconjunto bom", () => {
  const dir = comRelatorios([relatorio({ tarball: "sha256:um" }), relatorio({ tarball: "sha256:outro" })])
  try {
    const e = ingerirRelatorios({ dir, expectedCommit: COMMIT })
    assert.equal(e.read, 2)
    assert.equal(e.accepted, 0)
    assert.deepEqual(e.receipts, {}, "meia matriz apresentada como matriz é pior que matriz nenhuma")
  } finally { cleanupTmp(dir) }
})

// ── O que é recusado, e com que razão ───────────────────────────────────────

test("relatório sem commit, sem tarball ou de schema estranho é recusado NOMEANDO a falta", () => {
  const semCommit = { ...relatorio(), origem: { commit: null } }
  const semTarball = { ...relatorio(), tarball: { path: "x.tgz" } }
  const outroSchema = { ...relatorio(), schemaVersion: "outra.coisa.v9" }
  const outraPlataforma = relatorio({ os: "sunos/sparc" })

  assert.match(problemasDoRelatorio(semCommit)[0], /origem\.commit/)
  assert.match(problemasDoRelatorio(semTarball)[0], /tarball\.sha256/)
  assert.match(problemasDoRelatorio(outroSchema)[0], /schema inesperado/)
  assert.match(problemasDoRelatorio(outraPlataforma)[0], /plataforma fora da tabela/)
  assert.deepEqual(problemasDoRelatorio(relatorio()), [])
})

test("JSON inválido é recusado com razão, nunca ignorado em silêncio", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gstack-intake-"))
  try {
    writeFileSync(path.join(dir, "runtime-matrix-x-node.json"), "{ isto nao e json")
    const e = ingerirRelatorios({ dir })
    assert.equal(e.read, 1)
    assert.equal(e.accepted, 0)
    assert.deepEqual(e.rejected.map((r) => r.problems[0]), ["JSON invalido"])
  } finally { cleanupTmp(dir) }
})

test("diretório ausente não é erro — é ausência de evidência", () => {
  const e = ingerirRelatorios({ dir: path.join(tmpdir(), "gstack-nao-existe-" + Date.now()) })
  assert.equal(e.read, 0)
  assert.deepEqual(e.receipts, {})
})

test("a ingestão chaveia por célula e as referências endereçam CONTEÚDO", () => {
  const dir = comRelatorios([relatorio({ resultados: [resultado({ node: "v22.1.0" })] })])
  try {
    const e = ingerirRelatorios({ dir, expectedCommit: COMMIT })
    assert.deepEqual(Object.keys(e.receipts), ["ubuntu-latest::node22"])
    const c = e.receipts["ubuntu-latest::node22"]
    assert.match(c.installReceiptRef, /^sha256:[0-9a-f]{64}#node22:installReceiptRef$/)
    assert.deepEqual(e.invalidCells, [])
  } finally { cleanupTmp(dir) }
})

/**
 * `gh run download` entrega um subdiretório por artefato. Exigir que o operador
 * achate a árvore à mão seria transformar detalhe de ferramenta em passo de
 * runbook — e passo de runbook é onde a evidência se perde.
 */
test("lê o relatório dentro do subdiretório que o `gh run download` cria", async () => {
  const { mkdirSync } = await import("node:fs")
  const dir = mkdtempSync(path.join(tmpdir(), "gstack-intake-"))
  try {
    const sub = path.join(dir, "runtime-matrix-ubuntu-latest-node22")
    mkdirSync(sub)
    writeFileSync(path.join(sub, "runtime-matrix-ubuntu-latest-node22.json"),
      JSON.stringify(relatorio({ resultados: [resultado({ node: "v22.1.0" })] })))
    const e = ingerirRelatorios({ dir, expectedCommit: COMMIT })
    assert.equal(e.read, 1)
    assert.deepEqual(Object.keys(e.receipts), ["ubuntu-latest::node22"])
  } finally { cleanupTmp(dir) }
})

test("o mesmo relatório solto E no subdiretório conta UMA vez", async () => {
  const { mkdirSync } = await import("node:fs")
  const dir = mkdtempSync(path.join(tmpdir(), "gstack-intake-"))
  try {
    const nome = "runtime-matrix-ubuntu-latest-node24.json"
    const doc = JSON.stringify(relatorio({ resultados: [resultado({ node: "v24.0.0" })] }))
    writeFileSync(path.join(dir, nome), doc)
    mkdirSync(path.join(dir, "artefato"))
    writeFileSync(path.join(dir, "artefato", nome), doc)
    const e = ingerirRelatorios({ dir })
    assert.equal(e.read, 1, "contagem inflada faria o operador achar que trouxe mais evidência do que trouxe")
  } finally { cleanupTmp(dir) }
})

/** Varredura funda ingeriria o que encontrasse — `.gstack/evidence` guarda outras coisas. */
test("não desce mais de um nível", async () => {
  const { mkdirSync } = await import("node:fs")
  const dir = mkdtempSync(path.join(tmpdir(), "gstack-intake-"))
  try {
    const fundo = path.join(dir, "a", "b")
    mkdirSync(fundo, { recursive: true })
    writeFileSync(path.join(fundo, "runtime-matrix-x-node.json"), JSON.stringify(relatorio()))
    assert.equal(ingerirRelatorios({ dir }).read, 0)
  } finally { cleanupTmp(dir) }
})

// ═══════════════════════════════════════════════════════════════════════════
// A PROVENIÊNCIA É FAIL-CLOSED NA API — S54.4g
//
// O defeito, medido: `celulasPendentes` chamava `ingerirRelatorios({ cwd })`
// sem commit, e a comparação era guardada por `if (commit && ...)`. O `commit &&`
// era a porta. Com ela aberta, o runbook declarou 12 de 12 células cobertas
// usando relatórios do commit `f374bf5` enquanto o HEAD estava dezenas de
// commits adiante — não evidência fraca, evidência de OUTRA árvore.
//
// A correção mora na API, e não no callsite, porque corrigir só o callsite
// deixaria a próxima chamada livre para repetir o erro — e o erro é silencioso
// por natureza: ele produz VERDE.
// ═══════════════════════════════════════════════════════════════════════════

test("SEM `expectedCommit` a ingestão é `inconclusive` e não entrega recibo", () => {
  const dir = comRelatorios([relatorio()])
  try {
    const e = ingerirRelatorios({ dir })
    assert.equal(e.state, "inconclusive")
    assert.equal(e.expectedCommit, null)
    assert.deepEqual(e.receipts, {}, "sem alvo, evidência nenhuma cobre célula")
    assert.match(e.provenanceProblems[0], /sem `expectedCommit`/)
  } finally { cleanupTmp(dir) }
})

test("CONTROLE POSITIVO: com o `expectedCommit` CERTO, a mesma evidência cobre", () => {
  // O par do teste acima. Sem ele, "0 recibos" poderia ser uma regra que nunca
  // deixa nada passar — o que também seria um defeito, só que do outro lado.
  const dir = comRelatorios([relatorio({ resultados: [resultado({ node: "v22.1.0" })] })])
  try {
    const e = ingerirRelatorios({ dir, expectedCommit: COMMIT })
    assert.equal(e.state, "verified")
    assert.deepEqual(Object.keys(e.receipts), ["ubuntu-latest::node22"])
  } finally { cleanupTmp(dir) }
})

test("CONTROLE NEGATIVO: SHA ANTERIOR não cobre — e a recusa nomeia os dois commits", () => {
  const dir = comRelatorios([relatorio({ commit: OUTRO_COMMIT })])
  try {
    const e = ingerirRelatorios({ dir, expectedCommit: COMMIT })
    assert.equal(e.state, "inconclusive")
    assert.deepEqual(e.receipts, {})
    assert.match(e.provenanceProblems[0], new RegExp(OUTRO_COMMIT))
    assert.match(e.provenanceProblems[0], new RegExp(COMMIT))
  } finally { cleanupTmp(dir) }
})

test("SHA CURTO casa com SHA longo pelo prefixo — e prefixo curto demais não casa", () => {
  // `git rev-parse HEAD` devolve 40; um runbook costuma carregar 7. Exigir
  // igualdade literal reprovaria a evidência certa pelo FORMATO, e quem
  // apanhasse disso acabaria afrouxando a regra inteira para fazer passar.
  const dir = comRelatorios([relatorio({ resultados: [resultado({ node: "v22.1.0" })] })])
  try {
    assert.equal(ingerirRelatorios({ dir, expectedCommit: COMMIT.slice(0, 7) }).state, "verified")
    assert.equal(ingerirRelatorios({ dir, expectedCommit: COMMIT.slice(0, 6) }).state, "inconclusive",
      "6 caracteres não identificam commit — aceitar seria casar por coincidência")
    assert.equal(ingerirRelatorios({ dir, expectedCommit: "z".repeat(40) }).state, "inconclusive")
  } finally { cleanupTmp(dir) }
})

test("ÁRVORE SUJA nunca certifica, mesmo com o commit CERTO", () => {
  // O commit identifica o que estava COMMITADO; ele não descreve as edições por
  // cima. Uma medição sobre árvore suja é reprodutível apenas por quem a fez,
  // naquela máquina, naquele minuto.
  const dir = comRelatorios([relatorio({ sujo: true })])
  try {
    const e = ingerirRelatorios({ dir, expectedCommit: COMMIT })
    assert.equal(e.state, "inconclusive")
    assert.equal(e.accepted, 0)
    assert.deepEqual(e.receipts, {})
    assert.match(e.rejected[0].problems[0], /origem\.sujo/)
  } finally { cleanupTmp(dir) }
})

test("ZERO EVIDÊNCIA não é evidência CONFERIDA — diretório vazio é `inconclusive`", () => {
  // A primeira versão desta correção dizia `verified` quando todos os relatórios
  // eram recusados: sem documento válido não havia divergência a acusar, e a
  // ausência de problema virava conferência. Um diretório vazio produzia a mesma
  // palavra que uma matriz completa.
  const dir = comRelatorios([])
  try {
    const e = ingerirRelatorios({ dir, expectedCommit: COMMIT })
    assert.equal(e.state, "inconclusive")
    assert.equal(e.read, 0)
  } finally { cleanupTmp(dir) }
})

test("RECIBO CONFLITANTE para a mesma célula não cobre — nenhuma das duas medições vale", () => {
  // Antes o segundo sobrescrevia o primeiro em silêncio, e o veredito da célula
  // passava a depender da ordem em que o sistema de arquivos devolvesse os
  // arquivos. Duas afirmações incompatíveis sobre o mesmo fato não são uma
  // melhor e uma pior.
  const bom = relatorio({ resultados: [resultado({ node: "v22.1.0" })] })
  const ruim = relatorio({ resultados: [resultado({ node: "v22.1.0", verdict: "runtime_incompatible" })] })
  const dir = comRelatorios([bom, ruim])
  try {
    const e = ingerirRelatorios({ dir, expectedCommit: COMMIT })
    assert.deepEqual(e.receipts, {}, "célula contaminada por conflito não cobre")
    assert.ok(e.rejected.some((r) => /CONFLITANTE/.test(r.problems[0])))
  } finally { cleanupTmp(dir) }
})

test("o MESMO recibo duas vezes NÃO é conflito — é o mesmo relatório por dois caminhos", () => {
  const doc = relatorio({ resultados: [resultado({ node: "v22.1.0" })] })
  const dir = comRelatorios([doc, { ...doc }])
  try {
    const e = ingerirRelatorios({ dir, expectedCommit: COMMIT })
    assert.deepEqual(Object.keys(e.receipts), ["ubuntu-latest::node22"])
    assert.deepEqual(e.rejected, [])
  } finally { cleanupTmp(dir) }
})

test("EVIDÊNCIA ANTIGA continua ARMAZENADA e legível — só não conta como cobertura", () => {
  // Apagar seria perder histórico; contá-la seria mentir. `read` conta o que
  // está no disco, `receipts` conta o que cobre, e as duas ficam separadas.
  const dir = comRelatorios([relatorio({ commit: OUTRO_COMMIT })])
  try {
    const e = ingerirRelatorios({ dir, expectedCommit: COMMIT })
    assert.equal(e.read, 1, "o relatório continua lá e continua legível")
    assert.equal(e.accepted, 0)
    assert.deepEqual(e.receipts, {})
  } finally { cleanupTmp(dir) }
})

// ── Mutation controls da proveniência ──────────────────────────────────────

/**
 * Cada mutação reimplementa UMA comparação de forma frouxa e exige que o defeito
 * reapareça. Sem isto, os testes acima provariam que o código atual recusa — não
 * que é ESTA comparação que recusa. Quem apagar uma delas descobre aqui qual.
 */
test("MUTATION CONTROL: remover a exigência de `expectedCommit` reabre o defeito", () => {
  const docs = [relatorio()]
  // A regra ANTIGA, escrita à mão: `if (commit && ...)`. Sem commit, ela some.
  const antiga = (ds, commit) => (commit && !ds.every((d) => d.origem.commit === commit)
    ? ["evidencia de outro commit"] : [])

  assert.deepEqual(antiga(docs, null), [], "a mutação não acusa nada sem commit")
  assert.notDeepEqual(divergenciasDeProveniencia(docs, {}), [],
    "a versão CORRETA acusa a ausência de alvo")
})

test("MUTATION CONTROL: remover a comparação de commit deixa evidência alheia cobrir", () => {
  const docs = [relatorio({ commit: OUTRO_COMMIT })]
  const semComparacao = () => []

  assert.deepEqual(semComparacao(), [], "a mutação deixa passar")
  assert.notDeepEqual(divergenciasDeProveniencia(docs, { expectedCommit: COMMIT }), [],
    "a versão CORRETA recusa evidência de outra árvore")
})

test("MUTATION CONTROL: remover a regra de árvore suja deixa o candidato ser certificado por medição irreprodutível", () => {
  const sujo = relatorio({ sujo: true })
  const semRegraDeSujo = (r) => problemasDoRelatorio(r).filter((p) => !/origem\.sujo/.test(p))

  assert.deepEqual(semRegraDeSujo(sujo), [], "a mutação aceita a árvore suja")
  assert.notDeepEqual(problemasDoRelatorio(sujo), [], "a versão CORRETA a recusa")
})

test("MUTATION CONTROL: sobrescrever recibo em vez de acusar conflito devolve o veredito à ordem do `readdir`", () => {
  const hash = "sha256:rel"
  const bom = celulaDoResultado(relatorio(), resultado({ node: "v22.1.0" }), hash)
  const ruim = celulaDoResultado(relatorio(), resultado({ node: "v22.1.0", verdict: "runtime_incompatible" }), hash)

  // A mutação: último a chegar vence.
  const sobrescrevendo = {}
  for (const c of [bom, ruim]) sobrescrevendo[chaveDaCelula(c.os, c.nodeVersion)] = c
  assert.equal(Object.values(sobrescrevendo)[0].verdict, "fail",
    "invertida a ordem, este mesmo código diria `pass` — o veredito passa a depender do sistema de arquivos")

  const dir = comRelatorios([
    relatorio({ resultados: [resultado({ node: "v22.1.0" })] }),
    relatorio({ resultados: [resultado({ node: "v22.1.0", verdict: "runtime_incompatible" })] }),
  ])
  try {
    assert.deepEqual(ingerirRelatorios({ dir, expectedCommit: COMMIT }).receipts, {},
      "a versão CORRETA não escolhe entre as duas — recusa as duas")
  } finally { cleanupTmp(dir) }
})

// ─────────────────────────────────────────────────────────────────────────────
// LOTE B — ingestão da matriz: relatório incompleto e ilegível
// ─────────────────────────────────────────────────────────────────────────────

/**
 * RESULTADO SEM `checks` NÃO SUSTENTA RECIBO NENHUM.
 *
 * `oraculosDoRecibo` lista quais oráculos sustentam cada recibo da célula. Um
 * resultado sem a lista de checks é um relatório que não mediu nada — e a
 * resposta precisa ser "nenhum oráculo", nunca um estouro e nunca uma lista
 * inventada.
 *
 * CLASSIFICAÇÃO: caminho válido (leitura defensiva de artefato externo).
 */
test("resultado SEM `checks` não sustenta oráculo nenhum, e não estoura", () => {
  for (const vazio of [{}, { checks: undefined }, { checks: [] }]) {
    for (const campo of RECIBOS_DA_CELULA) {
      assert.deepEqual(oraculosDoRecibo(campo, vazio), [],
        `${campo} sobre ${JSON.stringify(vazio)}: sem checks não há oráculo`)
    }
  }
})

test("o major do Node é lido do formato do workflow, e ausência não vira número", () => {
  // A grade do workflow escreve `v20.20.2`; o runbook às vezes escreve `20`. Os
  // dois precisam casar, e um valor ausente precisa virar string vazia em vez de
  // `"undefined"` — que casaria com qualquer coisa por acidente.
  assert.equal(majorDoNode("v20.20.2"), "20")
  assert.equal(majorDoNode("22.1.0"), "22")
  assert.equal(majorDoNode("18"), "18")
  for (const ausente of [null, undefined, ""]) {
    assert.equal(majorDoNode(ausente), "", `${JSON.stringify(ausente)} não pode virar um major plausível`)
  }
})

test("relatório SEM `os` é recusado pela plataforma, não aceito com default", () => {
  // `os` é `linux/x64`: a plataforma vem da primeira metade e a arquitetura da
  // segunda. Sem `os`, a plataforma fica VAZIA — e vazia não casa com célula
  // nenhuma da tabela, que é o fail-closed certo. Inventar uma plataforma
  // aceitaria evidência de um SO que ninguém sabe qual é.
  const problemas = problemasDoRelatorio({ ...relatorio(), os: undefined })
  assert.deepEqual(problemas, ["plataforma fora da tabela: undefined"],
    "a recusa precisa nomear a plataforma ausente")
})

test("a arquitetura cai em `x64` quando o relatório declara só a plataforma", () => {
  // O outro lado de `String(os).split("/")[1] || "x64"`: um relatório que diz
  // `linux` sem arquitetura é aceito como `linux/x64`, porque é o que a grade
  // do workflow assume. O que não pode é a arquitetura virar `undefined` e a
  // chave da célula ficar impossível de casar.
  const problemas = problemasDoRelatorio({ ...relatorio(), os: "linux" })
  assert.deepEqual(problemas, [], `\`linux\` sem arquitetura deveria ser aceito — ${JSON.stringify(problemas)}`)
})

test("relatório que NÃO É REGISTRO é recusado antes de qualquer leitura de campo", () => {
  // Arquivo de matriz vem de outra máquina, por artefato de CI. Ele pode chegar
  // como `null` (download vazio), lista (formato antigo) ou string (erro de
  // serialização) — e nenhum desses tem campos a ler.
  for (const lixo of [null, undefined, [], "relatorio", 42]) {
    assert.deepEqual(problemasDoRelatorio(lixo), ["relatorio nao e objeto"],
      `${JSON.stringify(lixo)} precisa ser recusado pela forma, não pelo conteúdo`)
  }
})

test("arquivo ILEGÍVEL no diretório da matriz não derruba a ingestão dos outros", (t) => {
  // Artefato truncado no download é estado real. Derrubar a ingestão inteira
  // perderia as células que chegaram íntegras — e a matriz ficaria sem evidência
  // por causa de um arquivo.
  const dir = comRelatorios([relatorio()])
  t.after(() => cleanupTmp(dir))
  writeFileSync(path.join(dir, "runtime-matrix-quebrado-node.json"), "{ isto nao e json")

  const r = ingerirRelatorios({ cwd: dir, dir, expectedCommit: COMMIT })
  assert.equal(r.read, 2, "os DOIS arquivos são lidos — o ilegível não some da contagem")
  assert.equal(r.accepted, 1, "só o íntegro é aceito")
  assert.equal(r.rejected.length, 1, "e o ilegível é REJEITADO explicitamente, com registro")
  assert.match(JSON.stringify(r.rejected), /quebrado/,
    "o nome do arquivo precisa aparecer — senão ninguém sabe qual baixar de novo")
})

test("commit do runbook com 7 caracteres casa com o `rev-parse` de 40", () => {
  // `git rev-parse HEAD` devolve 40 e um runbook costuma carregar 7. Exigir
  // igualdade literal reprovaria a evidência CERTA pelo formato — e quem
  // apanhasse disso acabaria afrouxando a regra inteira para fazer passar.
  const curto = COMMIT.slice(0, 7)
  const docs = [{ ...relatorio({ commit: curto }), file: "r.json" }]
  assert.deepEqual(divergenciasDeProveniencia(docs, { expectedCommit: COMMIT }), [],
    "prefixo de 7 é o mesmo commit")
})

test("CONTROLE NEGATIVO: prefixo curto DEMAIS não casa — 6 caracteres não identificam commit", () => {
  const curtissimo = COMMIT.slice(0, 6)
  const docs = [{ ...relatorio({ commit: curtissimo }), file: "r.json" }]
  const d = divergenciasDeProveniencia(docs, { expectedCommit: COMMIT })
  assert.ok(d.length > 0, "menos de 7 caracteres não prova identidade de commit")
})

test("CONTROLE NEGATIVO: commit AUSENTE nos dois lados não vira 'mesmo commit'", () => {
  // O caso que a comparação por prefixo poderia deixar passar: duas strings
  // vazias têm prefixo comum de comprimento zero. A exigência de 7 caracteres é
  // o que impede "nada" de casar com "nada".
  const docs = [{ ...relatorio({ commit: "" }), file: "r.json" }]
  const d = divergenciasDeProveniencia(docs, { expectedCommit: "" })
  assert.ok(d.length > 0, "ausência dos dois lados NÃO é concordância")
})

test("`celulaDoResultado` com resultado SEM checks não afirma oráculo aprovado", () => {
  // `oraculoOk` responde se um oráculo PASSOU. Sem a lista de checks, a resposta
  // é NÃO — nunca "sim por omissão". Um relatório que não mediu nada não pode
  // sustentar recibo, e é assim que célula sem evidência vira célula inválida.
  const semChecks = celulaDoResultado(relatorio(), { node: "v20.20.2", verdict: "runtime_compatible" })
  const comChecks = celulaDoResultado(relatorio(), resultado())
  assert.notDeepEqual(semChecks, comChecks,
    "resultado sem checks e resultado medido NÃO podem produzir a mesma célula")
})

test("DIRETÓRIO com nome de relatório é IGNORADO — só arquivo é candidato", (t) => {
  // O caso que um unzip mal feito produz. Ele nem chega à leitura: `filhosDe`
  // exige `isFile()`. Contá-lo como relatório lido inflaria a evidência da
  // matriz com uma célula que não existe.
  const dir = comRelatorios([relatorio()])
  t.after(() => cleanupTmp(dir))
  mkdirSync(path.join(dir, "runtime-matrix-diretorio-node.json"))

  const r = ingerirRelatorios({ cwd: dir, dir, expectedCommit: COMMIT })
  assert.equal(r.read, 1, "só o arquivo de verdade conta")
  assert.equal(r.accepted, 1)
})

test("`lerTexto` devolve `null` para caminho ilegível, em vez de estourar", () => {
  // O `catch` guarda uma corrida REAL: o arquivo some entre o `readdir` e o
  // `readFileSync`, o que acontece enquanto o CI ainda escreve artefatos no
  // diretório. Estourar ali derrubaria a ingestão das células que chegaram
  // inteiras — perder tudo por causa de um arquivo em trânsito.
  const inexistente = path.join(tmpdir(), `gstack-nao-existe-${Date.now()}.json`)
  assert.equal(lerTexto(inexistente), null, "ausente devolve `null`, não exceção")
  assert.equal(lerTexto(tmpdir()), null, "diretório também — ler o que não é arquivo não estoura")
})

test("sem `dir`, a ingestão procura no diretório canônico dentro do `cwd`", () => {
  // O caminho de produção: o comando passa só o `cwd`, e o módulo resolve o
  // diretório de relatórios. Sem o fallback, a ingestão leria `undefined` e
  // reportaria zero relatórios — indistinguível de "a matriz não rodou".
  const vazio = ingerirRelatorios({ cwd: path.join(tmpdir(), `gstack-sem-dir-${Date.now()}`) })
  assert.equal(vazio.read, 0, "diretório canônico ausente: nada lido")
  assert.ok(typeof vazio.dir === "string" && vazio.dir.length > 0,
    "e o caminho procurado precisa aparecer no resultado, para o diagnóstico dizer ONDE olhou")
})

test("commit `null` de um lado não casa com commit real do outro", () => {
  // `String(a || "")` normaliza ausência para vazio, e a exigência de 7
  // caracteres faz o resto: vazio nunca casa com um sha de verdade.
  const docs = [{ ...relatorio({ commit: null }), file: "r.json" }]
  const d = divergenciasDeProveniencia(docs, { expectedCommit: COMMIT })
  assert.ok(d.length > 0, "commit ausente no relatório não pode casar com o esperado")
})

test("célula de relatório SEM `os` registra arquitetura `x64`, nunca `undefined`", () => {
  // A chave da célula é `os` + `arch` + `nodeVersion`. Uma arquitetura
  // `undefined` produziria uma chave que não casa com nenhuma da grade, e a
  // evidência ficaria órfã: medida, gravada, e invisível para a matriz.
  const c = celulaDoResultado({ ...relatorio(), os: undefined }, resultado())
  assert.equal(c.arch, "x64", "sem `os`, a arquitetura cai no padrão da grade")

  const soPlataforma = celulaDoResultado({ ...relatorio(), os: "linux" }, resultado())
  assert.equal(soPlataforma.arch, "x64", "`linux` sem barra também")

  const completo = celulaDoResultado({ ...relatorio(), os: "linux/arm64" }, resultado())
  assert.equal(completo.arch, "arm64", "e a declarada, quando existe, é preservada")
})

test("recibo NÃO é emitido quando o resultado não tem a lista de checks", () => {
  // `oraculoOk` responde se um oráculo PASSOU; sem checks a resposta é NÃO para
  // todos. O recibo só existe quando TODOS os oráculos que o sustentam
  // passaram — e nenhum passou é diferente de "não havia o que verificar".
  const semChecks = celulaDoResultado(relatorio(), { node: "v20.20.2", verdict: "runtime_compatible", checks: undefined })
  for (const campo of RECIBOS_DA_CELULA) {
    assert.equal(semChecks[campo], null, `${campo} não pode existir sem oráculo que o sustente`)
  }

  const comChecks = celulaDoResultado(relatorio(), resultado())
  assert.ok(RECIBOS_DA_CELULA.some((campo) => comChecks[campo] !== null),
    "pré-condição: com oráculos aprovados, ao menos um recibo é emitido")
})

test("commit ausente NOS DOIS lados não vira concordância", () => {
  // `String(a || "")` normaliza `null`/`undefined` para vazio dos dois lados, e
  // a exigência de 7 caracteres é o que impede "nada" de casar com "nada" —
  // duas strings vazias têm prefixo comum de comprimento zero.
  const docs = [{ ...relatorio({ commit: undefined }), file: "r.json" }]
  const d = divergenciasDeProveniencia(docs, { expectedCommit: undefined })
  assert.ok(d.length > 0, "ausência dos dois lados NÃO prova que é o mesmo commit")
})
