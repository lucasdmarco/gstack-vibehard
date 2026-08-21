import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { cleanupTmp } from "./helpers/tmp.js"

const repoRoot = path.resolve(import.meta.dirname, "..")
const G = () => import(pathToFileURL(path.join(repoRoot, "src", "dream", "prd54-entry-gate.js")).href)
const DOD = () => import(pathToFileURL(path.join(repoRoot, "src", "dream", "prd54-dod.js")).href)

/**
 * PRD54 — o portão de ENTRADA, reescrito no S54.4.
 *
 * O QUE ESTE ARQUIVO PROTEGE, e por que ele mudou de contrato inteiro.
 *
 * A versão anterior exigia cinco critérios, dois deles impossíveis ANTES do
 * programa: `p1_workspace_imutavel_durante_run` pedia que toda MISSÃO fixasse o
 * snapshot (e o motor de missões é o entregável do PRD54), e `prd53_concluido`
 * exigia certificação que nasce fora desta máquina. Portão que ninguém pode
 * atravessar em nenhuma circunstância não é rigor — é ausência de portão.
 *
 * Por decisão humana registrada, o §2.2 virou critério de SAÍDA (`prd54-dod.js`,
 * SEM afrouxar nenhuma invariante) e a entrada passou a exigir só o que precisa
 * existir para o trabalho começar com segurança.
 *
 * O PREÇO DA FLEXIBILIZAÇÃO está no quarto critério, e é ele que a maior parte
 * deste arquivo cobra: começar com pendência externa aberta só é honesto
 * enquanto cada pendência estiver escrita, nomeada e rastreável. Sem isso, a
 * flexibilização vira amnésia.
 */

test("a entrada exige QUATRO critérios — e o §2.1/§2.2 não estão entre eles", async () => {
  const { prd54EntryGate } = await G()
  const g = prd54EntryGate({ repoRoot, commit: "abc1234" })
  assert.deepEqual(g.criteria.map((c) => c.id), [
    "schemas_e_validadores_prontos",
    "prd53_local_complete",
    "contratos_de_evidencia_estaveis",
    "blockers_externos_carregados",
  ])
  const ids = g.criteria.map((c) => c.id)
  assert.equal(ids.includes("p0_runtime_windows_lifecycle"), false, "o P0 do §2.1 é cobrado na SAÍDA")
  assert.equal(ids.includes("p1_workspace_imutavel_durante_run"), false, "o §2.2 é cobrado na SAÍDA")
})

test("hoje o portão ABRE, e diz que abrir não é certificar", async () => {
  const { prd54EntryGate } = await G()
  const g = prd54EntryGate({ repoRoot, commit: "abc1234" })
  assert.equal(g.entered, true)
  assert.equal(g.status, "open")
  assert.match(g.note, /COMEÇAR/, "a nota precisa separar começar de estar pronto")
  assert.match(g.note, /fully_validated/, "e precisa nomear o que rege a certificação")
})

/**
 * O predecessor entra por `local_complete`, NUNCA por `fully_validated`. Exigir
 * certificação aqui era o ciclo: o PRD53 só certifica com máquina limpa e sessão
 * real do Codex, e nenhuma das duas se resolve escrevendo código.
 */
test("o predecessor entra por `local_complete` — certificação não é pré-requisito de começar", async () => {
  const { prd54EntryGate } = await G()
  const c = prd54EntryGate({ repoRoot, commit: "abc1234" }).criteria.find((x) => x.id === "prd53_local_complete")
  assert.equal(c.state, "met")
  assert.match(c.detail, /external_evidence_pending|local_complete/,
    "o estado real do PRD53 precisa aparecer, não só o veredito")
})

test("a dívida externa VIAJA no relatório de quem abriu o portão", async () => {
  const { prd54EntryGate } = await G()
  const g = prd54EntryGate({ repoRoot, commit: "abc1234" })
  assert.ok(Array.isArray(g.externalPending))
  assert.ok(g.externalPending.length > 0, "hoje há pendência externa, e ela não pode sumir do relatório")
  assert.equal(g.predecessorState, "external_evidence_pending")
})

// ── O quarto critério: o preço da flexibilização ───────────────────────────

/**
 * O CONTROLE NEGATIVO MAIS IMPORTANTE DO ARQUIVO.
 *
 * Sem o runbook, o portão tem de RECUSAR. Começar com pendência externa que
 * ninguém escreveu é começar esquecendo — e a dívida some da vista até alguém
 * tropeçar nela num release.
 */
test("CONTROLE NEGATIVO: blocker externo FORA do runbook fecha o portão", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gstack-p54-"))
  try {
    mkdirSync(path.join(dir, ".gstack", "evidence"), { recursive: true }) // sem runbook

    const { prd54EntryGate } = await G()
    const g = prd54EntryGate({ repoRoot: dir, commit: "abc1234" })
    const c = g.criteria.find((x) => x.id === "blockers_externos_carregados")
    assert.equal(c.state, "unproven", "sem runbook, entrar seria começar esquecendo")
    assert.equal(g.entered, false)
  } finally { cleanupTmp(dir) }
})

test("CONTROLE NEGATIVO: runbook que NÃO cobre um blocker aberto fecha o portão", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gstack-p54-"))
  try {
    mkdirSync(path.join(dir, ".gstack", "evidence"), { recursive: true })
    // Runbook presente, mas cobrindo OUTRA coisa — o caso realista de decadência.
    writeFileSync(path.join(dir, ".gstack", "evidence", "external-pending.json"),
      JSON.stringify({ pending: [{ id: "algo", closes: "criterio_que_nao_existe" }] }))

    const { prd54EntryGate } = await G()
    const c = prd54EntryGate({ repoRoot: dir, commit: "abc1234" }).criteria
      .find((x) => x.id === "blockers_externos_carregados")
    assert.equal(c.state, "unproven")
    assert.match(c.detail, /SEM entrada no runbook/, "o critério precisa NOMEAR o blocker órfão")
  } finally { cleanupTmp(dir) }
})

// ── Schemas e contratos ────────────────────────────────────────────────────

/**
 * Validador que aceita tudo é pior que validador nenhum, porque produz
 * confiança. O critério não pergunta se a função existe — pergunta se ela
 * REPROVA entrada vazia.
 */
test("os validadores são exercitados, não apenas importados", async () => {
  const { prd54EntryGate } = await G()
  const c = prd54EntryGate({ repoRoot, commit: "abc1234" }).criteria
    .find((x) => x.id === "schemas_e_validadores_prontos")
  assert.equal(c.state, "met")
  assert.match(c.detail, /REPROVANDO/, "o detalhe precisa dizer que houve exercício, não presença")
})

/**
 * As fixtures são MÍNIMAS de propósito. A primeira versão destes controles
 * copiava `src/` e `.gstack/` inteiros para um tmpdir — teste que custa isso
 * acaba desligado, e controle negativo desligado é o mesmo que não existir. O
 * gate lê o `audit` do repositório REAL (nenhum chamador passa `root`), então o
 * tmpdir só precisa conter o que o critério sob teste lê.
 */
test("CONTROLE NEGATIVO: contrato sem `schemaVersion` derruba o critério", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gstack-p54-"))
  try {
    const { CONTRATOS_DE_EVIDENCIA, prd54EntryGate } = await G()
    // Só os cinco contratos: quatro versionados e UM despido da versão. Contrato
    // sem `schemaVersion` muda em silêncio e leva a evidência antiga junto.
    for (const contrato of CONTRATOS_DE_EVIDENCIA) {
      const alvo = path.join(dir, contrato.path)
      mkdirSync(path.dirname(alvo), { recursive: true })
      writeFileSync(alvo, contrato.id === "workspace-snapshot" ? "export const nada = 1\n" : 'export const X_SCHEMA = "v1"\n')
    }

    const c = prd54EntryGate({ repoRoot: dir, commit: "abc1234" }).criteria
      .find((x) => x.id === "contratos_de_evidencia_estaveis")
    assert.equal(c.state, "unproven")
    assert.match(c.detail, /workspace-snapshot/)
    assert.match(c.detail, /schemaVersion/, "o motivo precisa dizer O QUE falta, não só qual arquivo")
  } finally { cleanupTmp(dir) }
})

test("nenhum estado sai do vocabulário", async () => {
  const { prd54EntryGate, ESTADOS_DO_CRITERIO } = await G()
  for (const c of prd54EntryGate({ repoRoot, commit: "abc1234" }).criteria) {
    assert.ok(ESTADOS_DO_CRITERIO.includes(c.state), `estado fora do vocabulário: ${c.state}`)
  }
})

test("o portão é READ-ONLY: não cria nada no repositório que audita", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gstack-p54-ro-"))
  try {
    const { prd54EntryGate } = await G()
    prd54EntryGate({ repoRoot: dir, commit: "abc1234" })
    const { readdirSync } = await import("node:fs")
    assert.deepEqual(readdirSync(dir), [], "um portão que escreve deixa de ser observação")
  } finally { cleanupTmp(dir) }
})

// ── A saída, que é onde o §2.1 e o §2.2 passaram a ser cobrados ────────────

/**
 * MUDAR DE LUGAR NÃO É AFROUXAR. O §2.2 eram duas frases no critério de entrada;
 * viraram cinco obrigações no DoD, cada uma com o que a reprova.
 */
test("o §2.2 são CINCO obrigações, cada uma dizendo o que a REPROVA", async () => {
  const { OBRIGACOES_DO_22 } = await DOD()
  assert.equal(OBRIGACOES_DO_22.length, 5)
  for (const o of OBRIGACOES_DO_22) {
    assert.ok(o.exige && o.exige.length > 15, `${o.id} sem obrigação legível`)
    assert.ok(o.reprovaQuando && o.reprovaQuando.length > 15, `${o.id} não diz o que a REPROVA`)
  }
})

/**
 * RECONCILIAÇÃO COM EXECUÇÃO REAL. Na S54.4e eram quatro `proved` e uma
 * `partial`; a S54.4f fechou a quinta MUDANDO CONTRATO PÚBLICO — decisão tomada
 * e não embutida: `executarTentativa` passou a exigir `verificarDrift` como
 * função, os anchors entram no intent, e o replay os cobra da missão.
 *
 * O teste continua sendo o mesmo tipo de teste: ele lê o ledger e cobra que
 * TODAS digam `proved` por evidência em disco, nunca por afirmação.
 */
test("§2.2 reconciliado: as CINCO obrigações fecharam por evidência em disco", async () => {
  const { dodDoPrd54 } = await DOD()
  const d = dodDoPrd54({ repoRoot })
  const porId = Object.fromEntries(d.obrigacoes22.map((o) => [o.id, o]))

  for (const fechada of ["missao_fixa_source_commit", "missao_fixa_workspace_snapshot",
    "drift_bloqueia_promocao", "replay_valida_os_dois_valores", "ausencia_reprova"]) {
    assert.equal(porId[fechada].state, "proved", `${fechada} não fechou`)
    assert.deepEqual(porId[fechada].missing, [])
  }
})

/**
 * CONTROLE NEGATIVO DO PRÓPRIO LEDGER. Sem isto, "cinco proved" poderia ser um
 * ledger que aprova o que não existe — e a afirmação mais cara deste PRD é
 * justamente a de que evidência é conferida em disco.
 */
test("CONTROLE NEGATIVO: obrigação apontando teste inexistente NÃO fecha", async () => {
  const { estadoDaObrigacao } = await DOD()
  const inventada = {
    id: "inventada",
    evidence: [{ file: "tests/mission_journal.test.js", name: "um teste que nunca foi escrito" }],
  }
  const r = estadoDaObrigacao(inventada, repoRoot)
  assert.equal(r.state, "unproved")
  assert.match(r.missing[0], /não contém o teste/)
})

test("o DoD NÃO fecha local enquanto houver P0 em aberto — e o P0 fica NOMEADO", async () => {
  const { dodDoPrd54 } = await DOD()
  const d = dodDoPrd54({ repoRoot })
  // O §2.2 fechou; o §2.1 não. `localComplete` continua `false`, e é assim que
  // deve ser: fechar por causa da metade cumprida seria o arredondamento que
  // este PRD inteiro existe para impedir.
  assert.equal(d.completion.localComplete, false)
  assert.equal(d.completion.state, "in_progress")
  assert.deepEqual([...d.completion.localOpen], ["p0_runtime_lifecycle"],
    "a aberta precisa ser NOMEADA — um `false` sozinho manda procurar")
})

test("a certificação continua exigindo TUDO — e é separada do trabalho local", async () => {
  const { dodDoPrd54, EXIGENCIAS_DE_CERTIFICACAO } = await DOD()
  const ids = EXIGENCIAS_DE_CERTIFICACAO.map((e) => e.id)
  for (const esperado of ["ci_final_no_sha_candidato", "clean_machine", "enforcement_real", "token_npm_rotacionado", "evidence_pack_final"]) {
    assert.ok(ids.includes(esperado), `certificação sem \`${esperado}\``)
  }
  const d = dodDoPrd54({ repoRoot })
  assert.equal(d.completion.fullyValidated, false)
  assert.equal(d.certificacoes.every((c) => c.closed === false), true, "nenhuma certificação está fechada")
})
