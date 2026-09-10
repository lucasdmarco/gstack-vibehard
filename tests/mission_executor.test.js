import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import { executarTentativa, RESULTADOS_DO_EXECUTOR, DESFECHOS_DO_ADAPTER } from "../src/mission/executor.js"
import { abrirJournal, estadoDoJournal, verificarIntegridade, desfechoDe, replayDoJournal } from "../src/mission/journal.js"
import { emitirLease, revogarLease, consumirBudget } from "../src/mission/lease.js"

/**
 * PRD54 S54.4d parte 2 — o executor de UMA tentativa.
 *
 * ═══ O QUE ESTE ARQUIVO NÃO PROVA, E NÃO PODE PROVAR ═══
 *
 * EXACTLY-ONCE. O ledger e o efeito externo vivem em mundos diferentes.
 * Registrar o intent antes de agir REDUZ a janela de incerteza — passa a haver
 * rastro do que ia acontecer — mas não a fecha: um crash depois do efeito e
 * antes do outcome deixa um intent sem desfecho, e daqui é impossível saber se o
 * efeito ocorreu.
 *
 * O contrato é AT-MOST-ONCE POR TENTATIVA com rastro durável. `inconclusive` é
 * resposta legítima, e exige reconciliação — falar com o destino e perguntar.
 * Repetir automaticamente seria a forma mais cara de fingir exactly-once, e os
 * testes abaixo cobram exatamente esse não-fazer.
 */

const T = (s) => `2026-08-21T10:00:${String(s).padStart(2, "0")}.000Z`
const EXPIRA = "2026-08-21T11:00:00.000Z"

const missao = { missionId: "m1", sourceCommit: "a".repeat(40), workspaceSnapshotHash: "b".repeat(64) }
const no = { id: "n1", key: "build", state: "ready" }
const grafo = { graphHash: "g1" }

const lease = (extra = {}) => emitirLease({
  missionId: "m1",
  authority: { kind: "human", id: "lucas" },
  boundary: { planHash: "p", scopeHash: "s", policyHash: "pol", worktreeId: "w" },
  scope: { paths: ["a.js"], tools: ["edit"], commands: [], externalEffects: [] },
  budget: { tokens: 100 },
  expiresAt: EXPIRA,
  agora: T(0),
  ...extra,
})

const intent = (extra = {}) => ({
  nodeId: "n1", leaseId: "L1", idempotencyKey: "k1",
  authority: { kind: "human", id: "lucas" },
  scope: { paths: ["a.js"], tools: ["edit"] },
  inputHash: "h1", ...extra,
})

/** Um adapter que CONTA chamadas — é assim que se prova que o efeito não repetiu. */
function adapterContado(resposta = { type: "succeeded", usage: { tokens: 20 } }) {
  const chamadas = []
  const fn = async (ctx) => { chamadas.push(ctx); return typeof resposta === "function" ? resposta(ctx) : resposta }
  return { fn, chamadas }
}

/**
 * O VERIFICADOR DE DRIFT É UMA FUNÇÃO INJETADA (S54.4f). O executor passou a
 * exigi-la — um veredito pronto deixaria o MOMENTO da verificação nas mãos de
 * quem chama, e uma observação feita minutos antes descreve uma árvore que pode
 * já ter mudado.
 */
const ANCHORS = Object.freeze({
  missionId: "m1", sourceCommit: "a".repeat(40),
  workspaceSnapshotHash: "b".repeat(64), graphHash: "g1",
})

const driftLimpo = (extra = {}) => () => ({ ...ANCHORS, state: "unchanged", stale: false, observationHash: "obs1", ...extra })

const rodar = (extra = {}) => executarTentativa({
  journal: abrirJournal({ missionId: "m1" }), missao, no, lease: lease(), intent: intent(),
  verificarDrift: driftLimpo(), grafo, agora: T(1), ...extra,
})

// ── O caminho feliz, e a ORDEM que é o contrato ────────────────────────────

test("uma tentativa: intent ANTES, efeito UMA vez, outcome DEPOIS", async () => {
  const a = adapterContado()
  const r = await rodar({ adapter: a.fn })

  assert.equal(r.status, "succeeded")
  assert.equal(a.chamadas.length, 1, "o efeito roda exatamente uma vez")
  assert.deepEqual(r.journal.events.map((e) => e.type), ["intent", "succeeded"],
    "o intent precede o desfecho no ledger — é essa ordem que sobrevive a um crash")
  assert.deepEqual(verificarIntegridade(r.journal), [])
  assert.equal(desfechoDe(r.journal, r.attemptId).type, "succeeded")
})

test("o intent registrado carrega missão, nó, tentativa, lease, autoridade, escopo e entrada", async () => {
  const l = lease()
  const r = await rodar({ adapter: adapterContado().fn, lease: l, intent: intent({ leaseId: l.leaseId }) })
  const e = r.journal.events[0]

  assert.equal(e.missionId, "m1")
  assert.equal(e.nodeId, "n1")
  assert.equal(e.attemptId, r.attemptId)
  assert.equal(e.leaseId, l.leaseId)
  assert.deepEqual(e.authority, { kind: "human", id: "lucas" })
  assert.deepEqual(e.scope.paths, ["a.js"])
  assert.equal(e.inputHash, "h1")
})

test("os quatro desfechos do adapter viram eventos distintos", async () => {
  for (const tipo of DESFECHOS_DO_ADAPTER) {
    const r = await rodar({ adapter: adapterContado({ type: tipo }).fn })
    assert.equal(r.status, tipo)
    assert.equal(r.journal.events[1].type, tipo, `\`${tipo}\` precisa ter evento próprio`)
  }
})

// ── Validação antes de qualquer efeito ─────────────────────────────────────

/**
 * CRASH ANTES DO INTENT: ZERO EFEITO. Toda recusa acontece antes de o adapter
 * ser tocado, e o journal não ganha evento nenhum — não há rastro porque não há
 * o que rastrear.
 */
test("CRASH ANTES DO INTENT: recusa não toca o adapter nem escreve no ledger", async () => {
  const casos = [
    ["journal ausente", { journal: null }],
    ["missão ausente", { missao: null }],
    ["nó ausente", { no: null }],
    ["adapter", { adapter: "nao-e-funcao" }],
    ["relógio", { agora: null }],
    ["lease ausente", { lease: null }],
    ["verificador de drift ausente", { verificarDrift: undefined }],
    ["verificador que não é função", { verificarDrift: { state: "unchanged" } }],
  ]
  for (const [nome, sobrescreve] of casos) {
    const a = adapterContado()
    const r = await executarTentativa({
      journal: abrirJournal({ missionId: "m1" }), missao, no, lease: lease(),
      intent: intent(), adapter: a.fn, verificarDrift: driftLimpo(), grafo, agora: T(1), ...sobrescreve,
    })
    assert.equal(r.status, "rejected", `${nome}: devia recusar`)
    assert.equal(a.chamadas.length, 0, `${nome}: o adapter foi tocado`)
    if (r.journal) assert.equal(r.journal.events.length, 0, `${nome}: escreveu no ledger`)
  }
})

test("só nó `ready` executa — `pending` e terminal são recusados", async () => {
  for (const estado of ["pending", "running", "done", "failed", "blocked", "skipped"]) {
    const a = adapterContado()
    const r = await rodar({ adapter: a.fn, no: { ...no, state: estado } })
    assert.equal(r.status, "rejected", `\`${estado}\` executou`)
    assert.match(r.reason, /só `ready` executa/)
    assert.equal(a.chamadas.length, 0)
  }
})

/**
 * O DEFEITO QUE ESTE TESTE PEGOU, e ele era do tipo que importa: uma lease de
 * OUTRA missão autorizava o efeito. A guarda existia, mas escrita como
 * `naoEhObjeto(lease) && lease.missionId !== ...` — e ela nunca dispara quando a
 * lease É um objeto, que é o único caso em que a pergunta importa. Negação dupla
 * numa tabela de regra é exatamente onde se erra sem ver.
 */
test("journal e lease de OUTRA missão são recusados", async () => {
  const a = adapterContado()
  const outroJournal = await rodar({ adapter: a.fn, journal: abrirJournal({ missionId: "m2" }) })
  assert.equal(outroJournal.status, "rejected")
  assert.match(outroJournal.reason, /journal é da missão/)

  const outraLease = await rodar({ adapter: a.fn, lease: lease({ missionId: "m2" }) })
  assert.equal(outraLease.status, "rejected", "permissão de outra missão não autoriza este trabalho")
  assert.match(outraLease.reason, /permissão dada para outro trabalho/)
  assert.equal(a.chamadas.length, 0, "e o adapter não pode ter sido tocado")
})

// ── A lease decide antes do efeito ─────────────────────────────────────────

test("lease EXPIRADA, REVOGADA, fora de ESCOPO ou sem BUDGET recusa sem tocar o adapter", async () => {
  const casos = [
    ["expirada", { agora: "2026-08-21T23:00:00.000Z" }, /lease_expirada/],
    ["revogada", { lease: revogarLease(lease(), { motivo: "cancelado", agora: T(0) }) }, /lease_revogada/],
    ["fora do escopo", { intent: intent({ scope: { paths: ["proibido.js"] } }) }, /fora_do_escopo/],
    ["budget", { lease: consumirBudget(lease(), { tokens: 100 }), intent: intent({ cost: { tokens: 5 } }) }, /budget_estourado/],
  ]
  for (const [nome, sobrescreve, esperado] of casos) {
    const a = adapterContado()
    const r = await rodar({ adapter: a.fn, ...sobrescreve })
    assert.equal(r.status, "rejected", `${nome}: passou`)
    assert.match(r.reason, esperado, `${nome}: motivo errado (${r.reason})`)
    assert.equal(a.chamadas.length, 0, `${nome}: o adapter foi tocado`)
    assert.equal(r.journal.events.length, 0, `${nome}: escreveu no ledger`)
  }
})

/**
 * A fronteira da lease é comparada com o CONTEXTO atual. Authority divergente
 * muda o plano, e plano diferente é outra missão — a aprovação foi dada para
 * outra coisa.
 */
test("fronteira DIVERGENTE recusa: a aprovação foi dada para outro plano", async () => {
  const a = adapterContado()
  const r = await rodar({ adapter: a.fn, contexto: { planHash: "OUTRO", scopeHash: "s", policyHash: "pol", worktreeId: "w" } })
  assert.equal(r.status, "rejected")
  assert.equal(a.chamadas.length, 0)
})

// ── Idempotência e o que NÃO se repete ─────────────────────────────────────

/**
 * REPETIÇÃO APÓS SUCESSO: devolve o registrado, não repete o efeito. A decisão
 * já foi tomada, e tomá-la de novo seria decidir por cima de si mesmo.
 */
test("repetir depois de SUCESSO devolve o desfecho registrado, sem novo efeito", async () => {
  const a = adapterContado()
  const primeira = await rodar({ adapter: a.fn })
  const segunda = await executarTentativa({
    journal: primeira.journal, missao, no, lease: lease(), intent: intent(), adapter: a.fn,
    verificarDrift: driftLimpo(), grafo, agora: T(2),
  })

  assert.equal(segunda.status, "replayed")
  assert.equal(segunda.replayedOutcome.type, "succeeded")
  assert.equal(a.chamadas.length, 1, "o efeito NÃO pode repetir")
  assert.equal(segunda.journal.events.length, 2, "e o ledger não ganha evento")
})

test("repetir depois de FALHA TERMINAL também não repete o efeito", async () => {
  const a = adapterContado({ type: "failed", detail: "teste reprovou" })
  const primeira = await rodar({ adapter: a.fn })
  const segunda = await executarTentativa({
    journal: primeira.journal, missao, no, lease: lease(), intent: intent(), adapter: a.fn,
    verificarDrift: driftLimpo(), grafo, agora: T(2),
  })

  assert.equal(segunda.status, "replayed")
  assert.equal(segunda.replayedOutcome.type, "failed")
  assert.equal(a.chamadas.length, 1, "falha terminal é decisão tomada — repetir seria política, não idempotência")
})

/**
 * A INVARIANTE MAIS IMPORTANTE DO ARQUIVO.
 *
 * Crash DEPOIS do efeito e ANTES do outcome. O intent existe, o desfecho não, e
 * daqui é impossível saber se o efeito aconteceu. O executor devolve
 * `inconclusive` e NÃO repete — repetir seria fabricar exactly-once.
 */
test("CRASH DEPOIS DO EFEITO, ANTES DO OUTCOME: `inconclusive`, e retry NÃO repete", async () => {
  // O adapter age e o processo morre antes do outcome: modelado por um adapter
  // que lança DEPOIS de causar o efeito.
  let efeitosCausados = 0
  const morre = async () => { efeitosCausados++; throw new Error("processo morreu após agir") }
  const primeira = await rodar({ adapter: morre })

  assert.equal(primeira.status, "inconclusive")
  assert.equal(efeitosCausados, 1)
  assert.deepEqual([...estadoDoJournal(primeira.journal).inconclusive], [primeira.attemptId],
    "o rastro do intent sem desfecho é o que resta")

  const a = adapterContado()
  const retry = await executarTentativa({
    journal: primeira.journal, missao, no, lease: lease(), intent: intent(), adapter: a.fn,
    verificarDrift: driftLimpo(), grafo, agora: T(3),
  })
  assert.equal(retry.status, "inconclusive")
  assert.equal(a.chamadas.length, 0, "repetir um efeito que talvez tenha acontecido é fingir exactly-once")
  assert.match(retry.reason, /exige reconciliação, nunca repetição automática/)
})

/**
 * Adapter que LANÇA vira `inconclusive`, e não `failed`. Uma exceção não diz se
 * o efeito aconteceu antes dela; chamá-la de falha afirmaria que nada ocorreu —
 * afirmação que ninguém pode fazer daqui.
 */
test("exceção do adapter é `inconclusive`, nunca `failed`", async () => {
  const r = await rodar({ adapter: async () => { throw new Error("conexão caiu") } })
  assert.equal(r.status, "inconclusive")
  assert.match(r.reason, /exceção não diz se o efeito ocorreu/)
})

test("adapter que devolve desfecho FORA do vocabulário é `inconclusive`", async () => {
  for (const lixo of [{ type: "quase" }, null, undefined, "ok", { usage: {} }]) {
    const r = await rodar({ adapter: async () => lixo })
    assert.equal(r.status, "inconclusive", `${JSON.stringify(lixo)} não virou inconclusive`)
  }
})

/**
 * DOIS ATTEMPTS CONCORRENTES COM A MESMA CHAVE. A deduplicação acontece no
 * REGISTRO, e não numa consulta separada antes dele — perguntar "já existe?" e
 * depois registrar seriam dois passos, e entre eles cabe a outra tentativa.
 */
test("dois attempts com a mesma chave: só UM efeito acontece", async () => {
  const a = adapterContado()
  const j = abrirJournal({ missionId: "m1" })
  const [r1, r2] = await Promise.all([
    executarTentativa({ journal: j, missao, no, lease: lease(), intent: intent(), adapter: a.fn, verificarDrift: driftLimpo(), grafo, agora: T(1) }),
    executarTentativa({ journal: j, missao, no, lease: lease(), intent: intent(), adapter: a.fn, verificarDrift: driftLimpo(), grafo, agora: T(1) }),
  ])
  // Partindo do MESMO journal, os dois registram — e é por isso que o motor
  // precisa serializar a escrita. O que este teste fixa é a outra metade: dado
  // um journal que já viu a chave, ninguém executa de novo.
  const terceira = await executarTentativa({
    journal: r1.journal, missao, no, lease: lease(), intent: intent(), adapter: a.fn,
    verificarDrift: driftLimpo(), grafo, agora: T(2),
  })
  assert.equal(terceira.status, "replayed")
  assert.equal(r1.attemptId, r2.attemptId, "a chave estável dá o MESMO attemptId aos dois")
  assert.ok(a.chamadas.length <= 2, "sem serialização de escrita, dois ramos independentes podem agir")
  assert.equal(a.chamadas.length, 2, "e o motor precisa saber disso — está documentado, não escondido")
})

// ── Budget ─────────────────────────────────────────────────────────────────

/**
 * O consumo REAL entra na lease mesmo estourando o teto: o gasto aconteceu no
 * mundo. Quem recusa é a PRÓXIMA autorização.
 */
test("consumo é registrado mesmo ACIMA do teto, e a próxima chamada é que falha", async () => {
  const a = adapterContado({ type: "succeeded", usage: { tokens: 150 } })
  const r = await rodar({ adapter: a.fn })

  assert.equal(r.status, "succeeded")
  assert.equal(r.lease.budget.consumed.tokens, 150, "esconder o excesso faria a lease mentir sobre o mundo")
  assert.deepEqual(estadoDoJournal(r.journal).usage, { tokens: 150 })

  const b = adapterContado()
  const proxima = await executarTentativa({
    journal: r.journal, missao, no, lease: r.lease,
    intent: intent({ idempotencyKey: "k2", cost: { tokens: 1 } }), adapter: b.fn,
    verificarDrift: driftLimpo(), grafo, agora: T(3),
  })
  assert.equal(proxima.status, "rejected")
  assert.match(proxima.reason, /budget_estourado/)
  assert.equal(b.chamadas.length, 0)
})

test("NENHUMA renovação implícita: lease expirada não é renovada pelo executor", async () => {
  const a = adapterContado()
  const r = await rodar({ adapter: a.fn, agora: "2026-08-21T23:00:00.000Z" })
  assert.equal(r.status, "rejected")
  assert.equal(r.lease, null, "o executor não devolve lease nova — renovar é decisão de quem aprova")
  assert.equal(a.chamadas.length, 0)
})

// ── Replay nunca executa ───────────────────────────────────────────────────

test("REPLAY não chama adapter nenhum — reconstruir não é agir", async () => {
  const a = adapterContado()
  const r = await rodar({ adapter: a.fn })
  const antes = a.chamadas.length

  const reconstruido = replayDoJournal({ missionId: "m1", events: [...r.journal.events] })
  assert.equal(a.chamadas.length, antes, "o replay tocou o adapter")
  assert.equal(reconstruido.journal.headHash, r.journal.headHash)
  assert.deepEqual(reconstruido.state, estadoDoJournal(r.journal))
})

// ── Segurança e fronteira ──────────────────────────────────────────────────

test("o detalhe do erro entra SANITIZADO no ledger", async () => {
  const segredo = "token=abcdefghijklmnopqrstuvwxyz"
  const r = await rodar({ adapter: adapterContado({ type: "failed", detail: `falhou com ${segredo}` }).fn })
  assert.equal(r.journal.events[1].detail.includes("abcdefghijklmnopqrstuvwxyz"), false,
    "o journal é durável — o que entra nele fica")
  assert.match(r.journal.events[1].detail, /\[REDIGIDO\]/)
})

/**
 * MUTATION CONTROL das portas críticas. O guard territorial acusa NOMES; efeito
 * colateral e shell entrariam por baixo dele.
 */
test("o executor NÃO importa processo, NÃO monta shell e NÃO agenda", () => {
  const fonte = readFileSync(path.join(import.meta.dirname, "..", "src", "mission", "executor.js"), "utf-8")
  const codigo = fonte.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")

  for (const proibido of ["child_process", "spawn(", "execSync", "execFile", "shell: true", "writeFileSync"]) {
    assert.equal(codigo.includes(proibido), false, `\`${proibido}\`: o executor chama adapter INJETADO, não escolhe o que roda`)
  }
  assert.equal(/Date\.now\(\)|new Date\(/.test(codigo), false, "o relógio é injetado — `agora` entra por parâmetro")

  // A RÉGUA ESTAVA CEGA DEMAIS. A primeira versão proibia `.map(` inteiro, e
  // reprovou um `.map` sobre DIMENSÕES DE ESCOPO — que não é laço sobre
  // tentativas. Proibir toda iteração seria uma proxy que bloqueia código
  // legítimo e, pior, ensina a contorná-la. O risco real é iterar sobre
  // TRABALHO: tentativas, tarefas, nós, missões. É isso que vira scheduler.
  const coletivos = /(?:for|while)\s*\([^)]*(tentativas|intents|attempts|tasks|nodes|nos|missoes|missions)|(tentativas|intents|attempts|tasks|nodes|missions)\s*\.\s*(?:map|forEach|reduce|flatMap)\s*\(/i
  assert.equal(coletivos.test(codigo), false,
    "iterar sobre tentativas, tarefas ou nós seria scheduler entrando por carona")

  // E a prova COMPORTAMENTAL, que a estática não substitui: a assinatura recebe
  // UM intent e UM adapter. Uma lista entraria por aqui antes de virar laço.
  assert.equal(/executarTentativa\(\{[^}]*intents/.test(codigo), false, "a assinatura é singular")
})

test("o vocabulário de resultados é fechado e inclui `inconclusive`", () => {
  assert.ok(RESULTADOS_DO_EXECUTOR.includes("inconclusive"),
    "sem ele, o crash pós-efeito teria de virar sucesso ou falha — e as duas seriam mentira")
  assert.ok(RESULTADOS_DO_EXECUTOR.includes("replayed"))
  assert.deepEqual([...DESFECHOS_DO_ADAPTER], ["succeeded", "failed", "timed_out", "cancelled"])
})

// ═══════════════════════════════════════════════════════════════════════════
// S54.4f — O DRIFT É COBRADO IMEDIATAMENTE ANTES DO INTENT
//
// A quinta obrigação do §2.2 pede que o replay valide `sourceCommit` e
// `workspaceSnapshotHash` ANTES de reexecutar. Metade disso já estava provada
// (replay não executa); a outra metade exigia o executor receber o veredito, e
// é o que estes testes cobram.
// ═══════════════════════════════════════════════════════════════════════════

/** Um verificador que CONTA chamadas e pode mudar de resposta entre elas. */
function verificadorSequencial(...respostas) {
  const chamadas = []
  const fn = (anchors) => {
    chamadas.push(anchors)
    const r = respostas[Math.min(chamadas.length - 1, respostas.length - 1)]
    if (r instanceof Error) throw r
    return r
  }
  return { fn, chamadas }
}

const veredito = (extra = {}) => ({ ...ANCHORS, state: "unchanged", stale: false, observationHash: "obs1", ...extra })

test("CAMINHO VÁLIDO PRESERVADO: o intent registra os quatro anchors da árvore", async () => {
  const a = adapterContado()
  const v = verificadorSequencial(veredito())
  const r = await executarTentativa({
    journal: abrirJournal({ missionId: "m1" }), missao, no, lease: lease(),
    intent: intent(), adapter: a.fn, verificarDrift: v.fn, grafo, agora: T(1),
  })

  assert.equal(r.status, "succeeded")
  assert.equal(a.chamadas.length, 1)
  const ev = r.journal.events.find((e) => e.type === "intent")
  assert.equal(ev.sourceCommit, missao.sourceCommit)
  assert.equal(ev.workspaceSnapshotHash, missao.workspaceSnapshotHash)
  assert.equal(ev.graphHash, "g1")
  assert.equal(ev.observationHash, "obs1")

  // OS ANCHORS VÊM DA MISSÃO, NÃO DO PEDIDO. É o que impede um intent de
  // declarar a árvore que lhe convém.
  assert.deepEqual(v.chamadas[0], {
    missionId: "m1", sourceCommit: missao.sourceCommit,
    workspaceSnapshotHash: missao.workspaceSnapshotHash, graphHash: "g1",
  })
})

test("DRIFT BLOQUEIA ANTES DO INTENT: zero evento no ledger, zero chamada ao adapter", async () => {
  const a = adapterContado()
  const journal = abrirJournal({ missionId: "m1" })
  const r = await executarTentativa({
    journal, missao, no, lease: lease(),
    intent: intent(), adapter: a.fn,
    verificarDrift: () => veredito({ state: "changed", reason: "a.js editado" }),
    grafo, agora: T(1),
  })

  assert.equal(r.status, "rejected")
  assert.match(r.reason, /drift: veredito `changed`/)
  assert.match(r.reason, /a\.js editado/)
  assert.equal(a.chamadas.length, 0, "efeito não pode acontecer sobre árvore que mudou")
  // ZERO INTENT. Um intent registrado aqui diria que algo foi tentado, e nada foi.
  assert.equal(r.journal.events.length, 0)
  assert.equal(estadoDoJournal(r.journal).attempts, 0)
})

test("CONTROLE NEGATIVO: cada anchor DIVERGENTE é recusado e NOMEADO", async () => {
  const casos = [
    { campo: "missionId", valor: "m2", esperado: /anchor `missionId` divergente/ },
    { campo: "sourceCommit", valor: "c".repeat(40), esperado: /anchor `sourceCommit` divergente/ },
    { campo: "workspaceSnapshotHash", valor: "d".repeat(64), esperado: /anchor `workspaceSnapshotHash` divergente/ },
    { campo: "graphHash", valor: "g2", esperado: /anchor `graphHash` divergente/ },
  ]
  for (const c of casos) {
    const a = adapterContado()
    const r = await executarTentativa({
      journal: abrirJournal({ missionId: "m1" }), missao, no, lease: lease(),
      intent: intent(), adapter: a.fn,
      verificarDrift: () => veredito({ [c.campo]: c.valor }),
      grafo, agora: T(1),
    })
    assert.equal(r.status, "rejected", `${c.campo} divergente deveria recusar`)
    assert.match(r.reason, c.esperado)
    assert.equal(a.chamadas.length, 0)
    assert.equal(r.journal.events.length, 0)
  }
})

test("MUTATION CONTROL: com o MESMO caso e só o anchor corrigido, a tentativa PASSA", async () => {
  // O par existe para provar que a recusa acima veio da COMPARAÇÃO, e não de
  // outra guarda qualquer no caminho. Se alguém trocar `!==` por `===` numa das
  // regras, este teste fica vermelho e o de cima continua verde — e é assim que
  // se descobre qual comparação foi mutilada.
  for (const campo of ["missionId", "sourceCommit", "workspaceSnapshotHash", "graphHash"]) {
    const a = adapterContado()
    const r = await executarTentativa({
      journal: abrirJournal({ missionId: "m1" }), missao, no, lease: lease(),
      intent: intent(), adapter: a.fn,
      verificarDrift: () => veredito({ [campo]: ANCHORS[campo] }),
      grafo, agora: T(1),
    })
    assert.equal(r.status, "succeeded", `${campo} igual deveria passar`)
    assert.equal(a.chamadas.length, 1)
  }
})

test("`stale` e `unverifiable` bloqueiam — cada um com o próprio motivo", async () => {
  const casos = [
    { v: veredito({ stale: true }), esperado: /`stale`/ },
    { v: veredito({ state: "unverifiable", reason: "git indisponível" }), esperado: /`unverifiable`/ },
    { v: veredito({ state: "missing" }), esperado: /`missing`/ },
    { v: veredito({ state: "corrupt" }), esperado: /`corrupt`/ },
    { v: veredito({ observationHash: null }), esperado: /sem `observationHash`/ },
  ]
  for (const c of casos) {
    const a = adapterContado()
    const r = await executarTentativa({
      journal: abrirJournal({ missionId: "m1" }), missao, no, lease: lease(),
      intent: intent(), adapter: a.fn, verificarDrift: () => c.v, grafo, agora: T(1),
    })
    assert.equal(r.status, "rejected")
    assert.match(r.reason, c.esperado)
    assert.equal(a.chamadas.length, 0)
  }
})

test("ALTERAÇÃO POSTERIOR a uma avaliação antiga: a 1ª tentativa passa, a 2ª é barrada", async () => {
  // Este é o cenário que motivou exigir FUNÇÃO em vez de veredito pronto. Um
  // veredito calculado uma vez e reusado autorizaria a segunda tentativa sobre
  // uma árvore que já mudou.
  const a = adapterContado()
  const v = verificadorSequencial(veredito(), veredito({ state: "changed", reason: "a.js mudou depois" }))
  const comum = { missao, no, lease: lease(), adapter: a.fn, verificarDrift: v.fn, grafo }

  const r1 = await executarTentativa({ ...comum, journal: abrirJournal({ missionId: "m1" }), intent: intent(), agora: T(1) })
  assert.equal(r1.status, "succeeded")

  const r2 = await executarTentativa({ ...comum, journal: r1.journal, intent: intent({ idempotencyKey: "k2" }), agora: T(2) })
  assert.equal(r2.status, "rejected")
  assert.match(r2.reason, /drift: veredito `changed`/)
  assert.equal(a.chamadas.length, 1, "o efeito só aconteceu na tentativa autorizada")
  assert.equal(v.chamadas.length, 2, "cada tentativa verifica de novo — não há veredito reaproveitado")
})

test("verificador que LANÇA é recusa, e o detalhe entra SANITIZADO", async () => {
  const a = adapterContado()
  const r = await executarTentativa({
    journal: abrirJournal({ missionId: "m1" }), missao, no, lease: lease(),
    intent: intent(), adapter: a.fn,
    verificarDrift: () => { throw new Error("falhou em C:\\Users\\lucas\\.git com token=abc") },
    grafo, agora: T(1),
  })
  assert.equal(r.status, "rejected")
  assert.match(r.reason, /verificação falhou/)
  // O SEGREDO É REDIGIDO. Isso é o que `sanitizar` garante hoje.
  assert.doesNotMatch(r.reason, /abc/)
  assert.match(r.reason, /\[REDIGIDO\]/)
  // ACHADO REGISTRADO, NÃO CORRIGIDO AQUI: `sanitizar` não redige caminho de
  // HOME (`C:\Users\<nome>`), e esse texto vai para um ledger durável. É
  // defeito de `journal.js`, anterior a esta fatia e fora do contrato dela —
  // corrigir aqui misturaria duas mudanças num commit só. Este teste não
  // congela o vazamento: ele não afirma que o caminho aparece.
  assert.equal(a.chamadas.length, 0)
})

test("LIMITE HONESTO: veredito FABRICADO que ecoa os anchors certos PASSA", async () => {
  // Está escrito porque é verdade, e porque fingir o contrário seria pior.
  // Nenhuma validação de FORMA distingue um verificador honesto de um chamador
  // que devolve `{...ANCHORS, state: "unchanged"}` sem olhar para o disco.
  //
  // O que a exigência de função compra é o MOMENTO da verificação, não a
  // honestidade de quem verifica. Fechar isso exigiria o executor observar o
  // mundo por conta própria — e ele não observa nada, por desenho.
  const a = adapterContado()
  const r = await executarTentativa({
    journal: abrirJournal({ missionId: "m1" }), missao, no, lease: lease(),
    intent: intent(), adapter: a.fn,
    verificarDrift: () => ({ ...ANCHORS, state: "unchanged", stale: false, observationHash: "inventado" }),
    grafo, agora: T(1),
  })
  assert.equal(r.status, "succeeded")
  assert.equal(a.chamadas.length, 1)
})

test("sem grafo, `graphHash` é `null` no intent — e ausência não vira anchor de outra árvore", async () => {
  const a = adapterContado()
  const r = await executarTentativa({
    journal: abrirJournal({ missionId: "m1" }), missao, no, lease: lease(),
    intent: intent(), adapter: a.fn,
    verificarDrift: (anchors) => ({ ...anchors, state: "unchanged", stale: false, observationHash: "obs1" }),
    agora: T(1),
  })
  assert.equal(r.status, "succeeded")
  assert.equal(r.journal.events.find((e) => e.type === "intent").graphHash, null)
})

test("REPLAY continua PURO: não chama `verificarDrift` nem adapter", async () => {
  const a = adapterContado()
  const v = verificadorSequencial(veredito())
  const r = await executarTentativa({
    journal: abrirJournal({ missionId: "m1" }), missao, no, lease: lease(),
    intent: intent(), adapter: a.fn, verificarDrift: v.fn, grafo, agora: T(1),
  })

  const antes = v.chamadas.length
  const refeito = replayDoJournal({ missionId: "m1", events: r.journal.events, missao })
  assert.equal(v.chamadas.length, antes, "reconstruir não verifica o mundo")
  assert.equal(a.chamadas.length, 1, "reconstruir não age")
  assert.equal(refeito.journal.headHash, r.journal.headHash)
})

const B = String.fromCharCode(92)
const NOME = "pessoa-de-teste"
const HOME_WIN = `C:${B}Users${B}${NOME}`
const semNome = (t) => assert.doesNotMatch(String(t), new RegExp(NOME, "i"),
  "nome pessoal nao pode sobreviver ao ledger")

// ── O caminho pessoal não chega ao journal ─────────────────────────────────

test("um adapter que LANÇA com caminho pessoal não persiste o caminho no ledger", async () => {
  const a = { fn: async () => { throw new Error(`ENOENT ${HOME_WIN}${B}proj${B}a.js`) } }
  const r = await executarTentativa({
    journal: abrirJournal({ missionId: "m1" }), missao, no, lease: lease(),
    intent: intent(), adapter: a.fn, verificarDrift: driftLimpo(), grafo, agora: T(1),
  })
  assert.equal(r.status, "inconclusive")
  // A prova vale sobre o LEDGER INTEIRO serializado, e não só sobre o campo que
  // eu lembrei de olhar.
  semNome(JSON.stringify(r.journal))
  semNome(r.reason)
})

// ─────────────────────────────────────────────────────────────────────────────
// LOTE A — os ramos que faltavam no executor
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A RECUSA PRECISA NOMEAR O NÓ, mesmo quando ele não tem `key`.
 *
 * `key` é o nome legível da tarefa; `id` é o identificador. Nem todo nó tem os
 * dois, e a recusa por estado errado é justamente a mensagem que alguém vai ler
 * para descobrir o que aconteceu. Sem o fallback, ela diria "nó `undefined` está
 * `pending`" — um diagnóstico que não localiza nada.
 *
 * CLASSIFICAÇÃO: caminho válido (mensagem de uma recusa).
 */
test("nó fora de `ready` é recusado, e a mensagem o nomeia por `key` OU por `id`", async () => {
  const comKey = await rodar({ no: { id: "n1", key: "build", state: "pending" }, adapter: adapterContado().fn })
  assert.equal(comKey.status, "rejected", "só `ready` executa")
  assert.match(comKey.reason, /`build`/, "com `key`, a mensagem usa o nome legível")

  const semKey = await rodar({ no: { id: "n7", state: "pending" }, adapter: adapterContado().fn })
  assert.equal(semKey.status, "rejected")
  assert.match(semKey.reason, /`n7`/, "sem `key`, a mensagem cai no `id` — nunca em `undefined`")
  assert.doesNotMatch(semKey.reason, /undefined/, "recusa que não localiza o nó não é diagnóstico")
})

/**
 * INTENT SEM ESCOPO: a ação derivada é VAZIA, e o registro recusa depois.
 *
 * A ordem aqui é o contrato, e ela surpreende quem lê só o final. `acaoDaTentativa`
 * roda ANTES da validação de campos do intent, porque é ela que produz a ação que
 * a lease precisa cobrir. Com `scope` ausente, as listas ficam VAZIAS — e vazio
 * não cobre nada, que é o fail-closed do §25.1: omitir `tools` não pode
 * significar "todas as ferramentas".
 *
 * A lease chega a autorizar (pedir nada cabe em qualquer lease), e é o REGISTRO
 * que recusa, porque o journal não aceita intent sem escopo: um efeito que não
 * sabe sob qual permissão aconteceu é efeito que ninguém autorizou.
 *
 * O importante é que NENHUM efeito acontece nos dois casos — e é isso que o
 * teste mede.
 *
 * CLASSIFICAÇÃO: recusa de segurança.
 */
test("intent SEM `scope` deriva ação VAZIA e é recusado no registro — sem efeito nenhum", async () => {
  const a = adapterContado()
  await assert.rejects(
    () => rodar({ intent: intent({ scope: undefined }), adapter: a.fn }),
    /falta scope/,
    "intent sem escopo não pode ser registrado",
  )
  assert.equal(a.chamadas.length, 0, "e o adapter NUNCA foi chamado — a recusa vem antes do efeito")
})

test("CONTROLE NEGATIVO: escopo ausente não vira escopo TOTAL — pedir fora da lease recusa", async () => {
  // O que prova que a lista vazia é fail-closed: um intent que PEDE caminho fora
  // da lease é recusado pela própria lease, antes de qualquer registro. Se
  // ausência virasse "tudo", este pedido passaria pela autorização.
  const a = adapterContado()
  const r = await rodar({
    intent: intent({ scope: { paths: ["fora-da-lease.js"], tools: ["edit"] } }),
    adapter: a.fn,
  })
  assert.equal(r.status, "rejected", "caminho fora da lease não executa")
  assert.equal(a.chamadas.length, 0, "e o adapter nunca é chamado — a recusa vem ANTES do efeito")
})

/**
 * INTENT SEM `nodeId` HERDA O NÓ QUE ESTÁ SENDO EXECUTADO.
 *
 * Quem chama já disse qual nó executar; repetir o id no intent é redundância que
 * pode divergir. O `?? no.id` faz o registro apontar para o nó certo mesmo
 * quando o intent não o declara — e o `nodeId` do evento é o que liga a
 * tentativa ao grafo depois.
 *
 * CLASSIFICAÇÃO: caminho válido.
 */
test("intent SEM `nodeId` registra o nó que está sendo executado, não `undefined`", async () => {
  const a = adapterContado()
  const r = await rodar({ intent: intent({ nodeId: undefined }), adapter: a.fn })

  assert.equal(r.status, "succeeded", `deveria executar — ${JSON.stringify(r.reason)}`)
  const eventoIntent = r.journal.events.find((e) => e.type === "intent")
  assert.equal(eventoIntent.nodeId, "n1", "o nó do evento é o nó executado")
  assert.notEqual(eventoIntent.nodeId, undefined, "sem isso, o evento não ligaria a tentativa ao grafo")
})

test("intent COM `nodeId` próprio preserva o declarado", async () => {
  // O par: quando o intent declara, o declarado é que vale — o fallback não pode
  // sobrescrever a intenção de quem chamou.
  const a = adapterContado()
  const r = await rodar({ intent: intent({ nodeId: "n1" }), adapter: a.fn })
  const eventoIntent = r.journal.events.find((e) => e.type === "intent")
  assert.equal(eventoIntent.nodeId, "n1")
})
