import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
  abrirJournal, registrarTentativa, registrarResultado, registrarCheckpoint,
  estadoDoJournal, replayDoJournal, impressaoDoJournal,
  TIPOS_DE_EVENTO, DESFECHOS, MISSION_JOURNAL_SCHEMA,
} from "../src/mission/journal.js"
import { problemasDoCheckpoint } from "../src/meta/mission-schemas.js"

/**
 * PRD54 S54.4d — o journal da missão.
 *
 * O journal REGISTRA; ele não age. A invariante que a maior parte deste arquivo
 * protege é NENHUM EFEITO ANTES DO REGISTRO — e ela é estrutural, não conduta:
 * `registrarResultado` recusa `attemptId` inexistente, então um chamador que
 * agisse primeiro não teria como registrar depois.
 */

const T0 = "2026-08-21T10:00:00.000Z"
const T1 = "2026-08-21T10:00:05.000Z"
const T2 = "2026-08-21T10:00:09.000Z"

const journal = () => abrirJournal({ missionId: "m1" })
const tentativa = (extra = {}) => ({
  leaseId: "L1", idempotencyKey: "k1", at: T0, effect: { kind: "write", path: "a.js" }, ...extra,
})

/** Um journal com uma tentativa já registrada. */
function comTentativa(extra = {}) {
  const r = registrarTentativa(journal(), tentativa(extra))
  return { j: r.journal, id: r.attemptId }
}

const checkpoint = (extra = {}) => ({
  missionId: "m1", runId: "r1", planHash: "p", worktreeRef: "w", completedTaskIds: [],
  currentTaskId: "t1", nextActionRef: "task:t1", cumulativeUsage: { tokens: 10 },
  stopReason: "checkpoint", providerRef: "prov", harnessRef: "harn", createdAt: T1, ...extra,
})

// ── Abertura e append-only ─────────────────────────────────────────────────

test("o journal nasce vazio, ligado à missão e CONGELADO", () => {
  const j = journal()
  assert.equal(j.schemaVersion, MISSION_JOURNAL_SCHEMA)
  assert.equal(j.missionId, "m1")
  assert.deepEqual([...j.events], [])
  assert.equal(Object.isFrozen(j), true)
  assert.equal(Object.isFrozen(j.events), true)
})

test("CONTROLE NEGATIVO: journal sem missão não abre", () => {
  assert.throws(() => abrirJournal({}), /ledger órfão/)
  assert.throws(() => abrirJournal(), /ledger órfão/)
})

/**
 * APPEND-ONLY DE VERDADE. Cada operação devolve um journal NOVO; o anterior não
 * é tocado. Um ledger que se deixa reescrever não é ledger — e o replay usa
 * exatamente esses eventos para reconstruir o estado.
 */
test("cada registro devolve journal NOVO — o anterior fica intacto", () => {
  const vazio = journal()
  const { journal: comUm } = registrarTentativa(vazio, tentativa())
  assert.equal(vazio.events.length, 0, "o original é imutável")
  assert.equal(comUm.events.length, 1)
  assert.equal(Object.isFrozen(comUm.events[0]), true, "evento gravado não é editável")
})

test("os eventos só saem dos tipos do vocabulário fechado", () => {
  const { j, id } = comTentativa()
  const cheio = registrarCheckpoint(registrarResultado(j, { attemptId: id, outcome: "ok", at: T2 }), checkpoint())
  assert.deepEqual([...new Set(cheio.events.map((e) => e.type))].sort(), ["attempt", "checkpoint", "result"])
  for (const e of cheio.events) assert.ok(TIPOS_DE_EVENTO.includes(e.type))
})

// ── Nenhum efeito antes do registro ────────────────────────────────────────

/**
 * A INVARIANTE CENTRAL DO SPRINT, e ela é estrutural: quem agisse primeiro não
 * teria como registrar depois, porque o desfecho exige uma tentativa que já
 * exista no ledger.
 */
test("CONTROLE NEGATIVO: resultado de tentativa INEXISTENTE é recusado", () => {
  assert.throws(() => registrarResultado(journal(), { attemptId: "fantasma", outcome: "ok", at: T2 }),
    /efeito sem registro prévio não entra no ledger/)
})

test("CONTROLE NEGATIVO: uma tentativa tem UM desfecho — o segundo é recusado", () => {
  const { j, id } = comTentativa()
  const comResultado = registrarResultado(j, { attemptId: id, outcome: "ok", at: T2 })
  assert.throws(() => registrarResultado(comResultado, { attemptId: id, outcome: "failed", at: T2 }),
    /já tem desfecho — um segundo reescreveria a história/)
})

/** Efeito que não sabe sob qual permissão aconteceu é efeito que ninguém autorizou. */
test("CONTROLE NEGATIVO: tentativa sem `leaseId` não entra no ledger", () => {
  assert.throws(() => registrarTentativa(journal(), tentativa({ leaseId: undefined })), /falta leaseId/)
  assert.throws(() => registrarTentativa(journal(), tentativa({ leaseId: null })), /falta leaseId/)
})

test("CONTROLE NEGATIVO: tentativa malformada é recusada por campo", () => {
  assert.throws(() => registrarTentativa(journal(), tentativa({ idempotencyKey: undefined })), /falta idempotencyKey/)
  assert.throws(() => registrarTentativa(journal(), tentativa({ at: undefined })), /falta at/)
  assert.throws(() => registrarTentativa(journal(), tentativa({ effect: undefined })), /falta effect/)
  assert.throws(() => registrarTentativa(journal(), tentativa({ effect: "escrever" })), /`effect` não é objeto/)
  assert.throws(() => registrarTentativa(journal(), tentativa({ at: "ontem" })), /instante ISO/)
  assert.throws(() => registrarTentativa(journal(), null), /não é objeto/)
})

/**
 * O mesmo defeito de coerção que a lease teve: `Date.parse(12345)` devolve o ano
 * 12345 e passaria por "hora válida". Hora inventada não ancora nada.
 */
test("CONTROLE NEGATIVO: hora que não é ISO — inclusive número — é recusada", () => {
  for (const hora of [12345, Date.now(), "10:00", "2026-08-21"]) {
    assert.throws(() => registrarTentativa(journal(), tentativa({ at: hora })), /instante ISO/,
      `hora ${JSON.stringify(hora)} passou`)
  }
})

test("CONTROLE NEGATIVO: desfecho fora do vocabulário é recusado", () => {
  const { j, id } = comTentativa()
  assert.throws(() => registrarResultado(j, { attemptId: id, outcome: "quase", at: T2 }), /fora do vocabulário/)
  for (const d of DESFECHOS) {
    assert.deepEqual(registrarResultado(j, { attemptId: id, outcome: d, at: T2 }).events.length, 2)
  }
})

// ── Idempotência ───────────────────────────────────────────────────────────

/**
 * IDEMPOTÊNCIA POR CHAVE, e é o defeito mais caro de um executor que ela evita.
 * Duas tentativas com a mesma chave são a mesma intenção — um retry depois de
 * timeout, quase sempre. Sem isso, retry vira duplicação.
 */
test("retry com a MESMA chave não cria evento novo e devolve o attemptId original", () => {
  const { j, id } = comTentativa()
  const r = registrarTentativa(j, tentativa({ at: T1 }))
  assert.equal(r.deduplicated, true)
  assert.equal(r.attemptId, id, "o chamador precisa poder amarrar o desfecho à PRIMEIRA tentativa")
  assert.equal(r.journal.events.length, 1, "nenhum evento novo")
  assert.equal(r.journal, j, "e nem journal novo")
})

test("chaves DIFERENTES são tentativas diferentes", () => {
  const { j } = comTentativa()
  const r = registrarTentativa(j, tentativa({ idempotencyKey: "k2" }))
  assert.equal(r.deduplicated, false)
  assert.equal(r.journal.events.length, 2)
  assert.equal(estadoDoJournal(r.journal).attempts, 2)
})

test("o attemptId é derivado do conteúdo e da POSIÇÃO — não sorteado", () => {
  const a = registrarTentativa(journal(), tentativa())
  const b = registrarTentativa(journal(), tentativa())
  assert.equal(a.attemptId, b.attemptId, "mesma posição e mesmo conteúdo: mesmo id")
  assert.match(a.attemptId, /^[0-9a-f]{16}$/)

  // A posição entra porque o mesmo evento em momentos diferentes são fatos
  // diferentes — sem ela, repetição legítima colidiria de id.
  const segundo = registrarTentativa(a.journal, tentativa({ idempotencyKey: "k2" }))
  assert.notEqual(segundo.attemptId, a.attemptId)
})

// ── Estado: a dobra ────────────────────────────────────────────────────────

test("`pending` é a lista do que começou e não se sabe como terminou", () => {
  const { j, id } = comTentativa()
  assert.deepEqual([...estadoDoJournal(j).pending], [id],
    "um motor que ignorasse isso recomeçaria por cima de um efeito que talvez tenha acontecido")

  const fechado = registrarResultado(j, { attemptId: id, outcome: "ok", at: T2 })
  assert.deepEqual([...estadoDoJournal(fechado).pending], [])
})

/**
 * Somar tentativa PENDENTE contaria consumo que talvez não tenha acontecido — e
 * um budget inflado por trabalho que não ocorreu bloquearia a missão por engano.
 */
test("o uso soma SÓ o que tem desfecho registrado", () => {
  const { j, id } = comTentativa()
  assert.deepEqual(estadoDoJournal(j).usage, {}, "tentativa pendente não soma")

  const fechado = registrarResultado(j, { attemptId: id, outcome: "ok", usage: { tokens: 120 }, at: T2 })
  assert.deepEqual(estadoDoJournal(fechado).usage, { tokens: 120 })
})

test("o uso ACUMULA entre resultados, por dimensão", () => {
  let j = journal()
  const usos = [{ tokens: 10, seconds: 2 }, { tokens: 5 }]
  for (const [i, uso] of usos.entries()) {
    const r = registrarTentativa(j, tentativa({ idempotencyKey: `k${i}` }))
    j = registrarResultado(r.journal, { attemptId: r.attemptId, outcome: "ok", usage: uso, at: T2 })
  }
  assert.deepEqual(estadoDoJournal(j).usage, { tokens: 15, seconds: 2 })
})

test("o estado conta por desfecho, com todas as chaves do vocabulário", () => {
  const { j, id } = comTentativa()
  const e = estadoDoJournal(registrarResultado(j, { attemptId: id, outcome: "rejected", at: T2 }))
  assert.deepEqual(e.byOutcome, { ok: 0, failed: 0, rejected: 1 },
    "desfecho com zero precisa aparecer — ausência de chave faria `0` parecer `não medido`")
})

// ── Checkpoint: consome o §25.2 ────────────────────────────────────────────

test("o checkpoint é validado pelo schema do PRD52 — não por um contrato paralelo", () => {
  const { j } = comTentativa()
  const c = checkpoint()
  assert.deepEqual(problemasDoCheckpoint(c), [], "a régua é a do §25.2")
  const comCk = registrarCheckpoint(j, c)
  assert.equal(estadoDoJournal(comCk).lastCheckpoint.runId, "r1")
})

test("CONTROLE NEGATIVO: checkpoint inválido pelo §25.2 é recusado", () => {
  const { j } = comTentativa()
  const semRun = { ...checkpoint() }
  delete semRun.runId
  assert.throws(() => registrarCheckpoint(j, semRun), /não satisfaz o §25.2/)
  assert.throws(() => registrarCheckpoint(j, { ...checkpoint(), nextActionRef: "continuar de onde parou" }),
    /não satisfaz o §25.2/)
})

/** Um ledger que aceitasse checkpoint alheio misturaria a história de duas missões. */
test("CONTROLE NEGATIVO: checkpoint de OUTRA missão é recusado", () => {
  const { j } = comTentativa()
  assert.throws(() => registrarCheckpoint(j, checkpoint({ missionId: "m2" })), /checkpoint de outra missão/)
})

test("o ÚLTIMO checkpoint é o que vale", () => {
  const { j } = comTentativa()
  const dois = registrarCheckpoint(registrarCheckpoint(j, checkpoint()), checkpoint({ runId: "r2" }))
  assert.equal(estadoDoJournal(dois).lastCheckpoint.runId, "r2")
})

// ── Replay ─────────────────────────────────────────────────────────────────

test("REPLAY reconstrói o mesmo estado e a mesma impressão", () => {
  const { j, id } = comTentativa()
  const cheio = registrarCheckpoint(registrarResultado(j, { attemptId: id, outcome: "ok", usage: { tokens: 7 }, at: T2 }), checkpoint())

  const r = replayDoJournal({ missionId: "m1", events: [...cheio.events] })
  assert.deepEqual(r.state, estadoDoJournal(cheio))
  assert.equal(impressaoDoJournal(r.journal), impressaoDoJournal(cheio))
})

/**
 * O `attemptId` ORIGINAL é preservado. Recalculá-lo no replay o mudaria, e os
 * resultados gravados apontariam para tentativas que deixaram de existir. O
 * replay reconstrói a história; não a reescreve.
 */
test("o replay preserva o `attemptId` original mesmo com posição diferente", () => {
  const { j, id } = comTentativa()
  const cheio = registrarResultado(j, { attemptId: id, outcome: "ok", at: T2 })
  const eventos = [...cheio.events]
  // Um checkpoint ANTES da tentativa desloca a posição de todos os eventos.
  const comDeslocamento = [{ type: "checkpoint", checkpoint: checkpoint() }, ...eventos]

  const r = replayDoJournal({ missionId: "m1", events: comDeslocamento })
  const reconstruida = r.journal.events.find((e) => e.type === "attempt")
  assert.equal(reconstruida.attemptId, id, "id recalculado deixaria o resultado apontando para o vazio")
  assert.deepEqual([...r.state.pending], [])
})

/**
 * A validação do replay é a MESMA da escrita. Aceitar evento fora de ordem
 * causal faria o replay reconstruir um estado que a escrita jamais teria
 * permitido criar.
 */
test("CONTROLE NEGATIVO: replay com resultado ANTES da tentativa é recusado", () => {
  const { j, id } = comTentativa()
  const eventos = [...registrarResultado(j, { attemptId: id, outcome: "ok", at: T2 }).events].reverse()
  assert.throws(() => replayDoJournal({ missionId: "m1", events: eventos }),
    /não existe — efeito sem registro prévio/)
})

test("CONTROLE NEGATIVO: replay com evento de tipo desconhecido é recusado", () => {
  assert.throws(() => replayDoJournal({ missionId: "m1", events: [{ type: "executou" }] }),
    /tipo desconhecido no replay/)
  assert.throws(() => replayDoJournal({ missionId: "m1", events: [null] }), /tipo desconhecido no replay/)
})

test("CONTROLE NEGATIVO: replay com chave de idempotência repetida é recusado", () => {
  const { j, id } = comTentativa()
  const duplicado = [...j.events, { ...j.events[0], attemptId: `${id}-outro` }]
  assert.throws(() => replayDoJournal({ missionId: "m1", events: duplicado }), /chave de idempotência repetida/)
})

test("replay de journal VAZIO é journal vazio — não é erro", () => {
  const r = replayDoJournal({ missionId: "m1", events: [] })
  assert.equal(r.state.eventCount, 0)
  assert.deepEqual([...r.state.pending], [])
})

// ── A fronteira da fatia ───────────────────────────────────────────────────

/**
 * MUTATION CONTROL que a allowlist não alcança: ela acusa NOMES, e efeito
 * colateral entraria por baixo dela. O journal registra; se alguém acrescentar
 * spawn, escrita em disco ou relógio aqui, ele vira executor — e o replay
 * determinístico morre junto.
 */
test("o módulo REGISTRA e não age: sem spawn, sem disco, sem relógio, sem sorteio", () => {
  const fonte = readFileSync(path.join(import.meta.dirname, "..", "src", "mission", "journal.js"), "utf-8")
  const codigo = fonte.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")

  for (const proibido of ["child_process", "spawn(", "execFile", "writeFileSync", "appendFileSync", "setTimeout"]) {
    assert.equal(codigo.includes(proibido), false, `\`${proibido}\` transformaria o journal em executor`)
  }
  assert.equal(/Date\.now\(\)|new Date\(/.test(codigo), false, "relógio quebraria o replay determinístico")
  assert.equal(/randomUUID|Math\.random/.test(codigo), false, "sorteio quebraria os ids derivados")
})
