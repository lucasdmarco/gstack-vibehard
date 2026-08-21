/**
 * JOURNAL DA MISSÃO — o ledger append-only de tentativas e efeitos (S54.4d).
 *
 * O journal REGISTRA; ele não age. Nenhuma função aqui spawna processo, agenda
 * trabalho ou retoma missão — quem executa é o chamador, e a única coisa que
 * este módulo impõe é a ORDEM: registrar antes, agir depois.
 *
 * NENHUM EFEITO ANTES DO REGISTRO, e isto é estrutura, não conduta.
 * `registrarTentativa` grava a INTENÇÃO e devolve um `attemptId`.
 * `registrarResultado` recusa qualquer desfecho cujo `attemptId` não exista no
 * ledger. Um chamador que agisse primeiro não teria como registrar depois — e é
 * essa impossibilidade que substitui a regra que alguém teria de lembrar.
 *
 * APPEND-ONLY DE VERDADE. Eventos não são editados nem removidos: cada operação
 * devolve um journal NOVO com um evento a mais, e os eventos são congelados na
 * entrada. Corrigir um evento passado reescreveria a história que o replay usa
 * para reconstruir o estado — e um ledger que se deixa reescrever não é ledger.
 *
 * IDEMPOTÊNCIA POR CHAVE, NÃO POR TENTATIVA. Duas tentativas com a mesma
 * `idempotencyKey` são a mesma intenção — um retry depois de timeout, quase
 * sempre. A segunda NÃO cria efeito novo: ela recebe de volta o `attemptId` da
 * primeira. Sem isso, retry viraria duplicação, que é o defeito mais caro de um
 * executor.
 *
 * REPLAY DETERMINÍSTICO. `estadoDoJournal` é uma DOBRA pura sobre os eventos:
 * mesma lista, mesmo estado, sempre. Nada aqui lê relógio ou sorteia — as horas
 * entram por parâmetro e os ids são derivados do conteúdo.
 *
 * EFEITO SEM LEASE NÃO ENTRA. Toda tentativa carrega `leaseId` e `missionId`, e
 * o journal recusa registrar sem os dois. Um efeito que não sabe sob qual
 * permissão aconteceu é um efeito que ninguém autorizou.
 */

import { createHash } from "node:crypto"
import { naoEhObjeto } from "../meta/schema-rules.js"
import { problemasDoCheckpoint, MISSION_CHECKPOINT_SCHEMA } from "../meta/mission-schemas.js"

export const MISSION_JOURNAL_SCHEMA = "gstack.mission-journal.v1"

/**
 * Os tipos de evento. FECHADO.
 *
 * `attempt` e `result` são separados de propósito: juntá-los num único evento
 * "ação executada" apagaria a janela entre intenção e desfecho — que é
 * justamente onde um crash deixa rastro. Uma tentativa sem resultado é o sinal
 * de que algo começou e não se sabe como terminou, e esse sinal precisa existir.
 */
export const TIPOS_DE_EVENTO = Object.freeze(["attempt", "result", "checkpoint"])

/** Os desfechos possíveis de uma tentativa. FECHADO. */
export const DESFECHOS = Object.freeze(["ok", "failed", "rejected"])

const sha256 = (t) => createHash("sha256").update(t).digest("hex")

// ── Abertura ────────────────────────────────────────────────────────────────

/**
 * Abre um journal vazio para uma missão.
 *
 * O journal nasce ligado à missão e nunca troca de dono: não há operação que
 * mude `missionId`. Um ledger que pudesse ser reapontado misturaria a história
 * de duas missões, e o replay de uma leria os efeitos da outra.
 */
export function abrirJournal({ missionId } = {}) {
  if (!missionId) throw new Error("journal sem `missionId` — um ledger órfão registra a história de quem?")
  return Object.freeze({
    schemaVersion: MISSION_JOURNAL_SCHEMA,
    missionId,
    events: Object.freeze([]),
  })
}

/** Acrescenta um evento e devolve journal NOVO. É a ÚNICA forma de crescer. */
const anexar = (journal, evento) => Object.freeze({
  ...journal,
  events: Object.freeze([...journal.events, Object.freeze(evento)]),
})

/**
 * O id de um evento, derivado do conteúdo e da POSIÇÃO.
 *
 * A posição entra porque dois eventos idênticos em momentos diferentes do ledger
 * são fatos diferentes — o mesmo checkpoint gravado duas vezes é duas gravações.
 * Sem ela, um journal com repetição legítima teria ids colididos.
 */
const idDoEvento = (journal, evento) =>
  sha256(JSON.stringify({ m: journal.missionId, i: journal.events.length, e: evento })).slice(0, 16)

// ── Tentativa: o registro que precede o efeito ─────────────────────────────

/**
 * Registra a INTENÇÃO de causar um efeito. Chamado ANTES de agir.
 *
 * Devolve `{ journal, attemptId, deduplicated }`. `deduplicated` é `true` quando
 * a chave de idempotência já tinha sido usada — nesse caso nenhum evento novo é
 * criado e o `attemptId` devolvido é o da PRIMEIRA tentativa. O chamador que
 * respeitar isso não duplica o efeito; o que ignorar, duplica com o registro
 * dizendo que ele foi avisado.
 */
export function registrarTentativa(journal, tentativa = {}) {
  const problema = problemaDaTentativa(journal, tentativa)
  if (problema) throw new Error(`tentativa não registrada: ${problema}`)

  const existente = tentativaPorChave(journal, tentativa.idempotencyKey)
  if (existente) return { journal, attemptId: existente.attemptId, deduplicated: true }

  const evento = {
    type: "attempt",
    missionId: journal.missionId,
    leaseId: tentativa.leaseId,
    nodeId: tentativa.nodeId ?? null,
    idempotencyKey: tentativa.idempotencyKey,
    effect: Object.freeze({ ...tentativa.effect }),
    at: tentativa.at,
  }
  const attemptId = idDoEvento(journal, evento)
  return { journal: anexar(journal, { ...evento, attemptId }), attemptId, deduplicated: false }
}

const CAMPOS_DA_TENTATIVA = Object.freeze(["leaseId", "idempotencyKey", "at", "effect"])

const TENTATIVA_IMPOSSIVEL = Object.freeze([
  { quando: (j) => naoEhObjeto(j) || !j.missionId, motivo: () => "journal ausente ou sem missão" },
  { quando: (j, t) => naoEhObjeto(t), motivo: () => "tentativa não é objeto" },
  {
    // `leaseId` primeiro entre os campos: efeito que não sabe sob qual permissão
    // aconteceu é efeito que ninguém autorizou.
    quando: (j, t) => CAMPOS_DA_TENTATIVA.some((c) => t[c] === undefined || t[c] === null),
    motivo: (j, t) => `falta ${CAMPOS_DA_TENTATIVA.filter((c) => t[c] === undefined || t[c] === null).join(", ")}`,
  },
  { quando: (j, t) => naoEhObjeto(t.effect), motivo: () => "`effect` não é objeto — o que seria registrado?" },
  { quando: (j, t) => !ehInstanteIso(t.at), motivo: () => "`at` não é instante ISO — hora inventada não ancora nada" },
])

function problemaDaTentativa(journal, tentativa) {
  const achado = TENTATIVA_IMPOSSIVEL.find((r) => r.quando(journal, tentativa))
  return achado ? achado.motivo(journal, tentativa) : null
}

const INSTANTE_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/
const ehInstanteIso = (v) => typeof v === "string" && INSTANTE_ISO.test(v) && Number.isFinite(Date.parse(v))

const tentativaPorChave = (journal, chave) =>
  journal.events.find((e) => e.type === "attempt" && e.idempotencyKey === chave) || null

const tentativaPorId = (journal, attemptId) =>
  journal.events.find((e) => e.type === "attempt" && e.attemptId === attemptId) || null

// ── Resultado: o desfecho de uma tentativa que existe ──────────────────────

/**
 * Registra o desfecho de uma tentativa.
 *
 * RECUSA `attemptId` inexistente — é esta recusa que torna "nenhum efeito antes
 * do registro" estrutural. Um chamador que agisse primeiro não teria como
 * registrar depois.
 *
 * RECUSA desfecho duplicado. Uma tentativa tem um desfecho; um segundo
 * reescreveria a história que o replay usa, e o ledger deixaria de ser ledger.
 */
export function registrarResultado(journal, resultado = {}) {
  const problema = problemaDoResultado(journal, resultado)
  if (problema) throw new Error(`resultado não registrado: ${problema}`)

  return anexar(journal, {
    type: "result",
    missionId: journal.missionId,
    attemptId: resultado.attemptId,
    outcome: resultado.outcome,
    detail: resultado.detail ?? null,
    usage: Object.freeze({ ...(resultado.usage || {}) }),
    at: resultado.at,
  })
}

const RESULTADO_IMPOSSIVEL = Object.freeze([
  { quando: (j) => naoEhObjeto(j) || !j.missionId, motivo: () => "journal ausente ou sem missão" },
  { quando: (j, r) => naoEhObjeto(r), motivo: () => "resultado não é objeto" },
  {
    quando: (j, r) => !tentativaPorId(j, r.attemptId),
    motivo: (j, r) => `tentativa \`${r.attemptId}\` não existe — efeito sem registro prévio não entra no ledger`,
  },
  {
    quando: (j, r) => Boolean(resultadoPorTentativa(j, r.attemptId)),
    motivo: (j, r) => `tentativa \`${r.attemptId}\` já tem desfecho — um segundo reescreveria a história`,
  },
  { quando: (j, r) => !DESFECHOS.includes(r.outcome), motivo: (j, r) => `desfecho fora do vocabulário: ${JSON.stringify(r.outcome)}` },
  { quando: (j, r) => !ehInstanteIso(r.at), motivo: () => "`at` não é instante ISO" },
])

function problemaDoResultado(journal, resultado) {
  const achado = RESULTADO_IMPOSSIVEL.find((r) => r.quando(journal, resultado))
  return achado ? achado.motivo(journal, resultado) : null
}

const resultadoPorTentativa = (journal, attemptId) =>
  journal.events.find((e) => e.type === "result" && e.attemptId === attemptId) || null

// ── Checkpoint ──────────────────────────────────────────────────────────────

/**
 * Registra um checkpoint do §25.2 — CONSUMINDO o schema do PRD52.
 *
 * A validação é `problemasDoCheckpoint`, importada. Reimplementá-la aqui criaria
 * duas cópias do mesmo contrato, e a fronteira territorial reprova exatamente
 * isso.
 */
export function registrarCheckpoint(journal, checkpoint) {
  if (naoEhObjeto(journal) || !journal.missionId) throw new Error("journal ausente ou sem missão")
  const problemas = problemasDoCheckpoint(checkpoint)
  if (problemas.length > 0) throw new Error(`checkpoint não satisfaz o §25.2: ${problemas.join("; ")}`)
  if (checkpoint.missionId !== journal.missionId) {
    throw new Error(`checkpoint de outra missão: \`${checkpoint.missionId}\` num journal de \`${journal.missionId}\``)
  }
  return anexar(journal, {
    type: "checkpoint",
    missionId: journal.missionId,
    checkpointSchema: MISSION_CHECKPOINT_SCHEMA,
    checkpoint: Object.freeze({ ...checkpoint }),
    at: checkpoint.createdAt,
  })
}

// ── Estado: a dobra pura ────────────────────────────────────────────────────

/**
 * O estado reconstruído a partir dos eventos. DOBRA PURA.
 *
 * `pendentes` é a lista que importa: tentativas sem desfecho. É o rastro de algo
 * que começou e não se sabe como terminou — e um motor que ignorasse isso
 * recomeçaria o trabalho por cima de um efeito que talvez tenha acontecido.
 */
export function estadoDoJournal(journal) {
  if (naoEhObjeto(journal)) throw new Error("journal ausente")
  const tentativas = journal.events.filter((e) => e.type === "attempt")
  const resultados = new Map(journal.events.filter((e) => e.type === "result").map((e) => [e.attemptId, e]))
  const checkpoints = journal.events.filter((e) => e.type === "checkpoint")

  return Object.freeze({
    missionId: journal.missionId,
    eventCount: journal.events.length,
    attempts: tentativas.length,
    byOutcome: contarPorDesfecho(resultados),
    pending: Object.freeze(tentativas.filter((t) => !resultados.has(t.attemptId)).map((t) => t.attemptId)),
    usage: somarUso(resultados),
    lastCheckpoint: checkpoints.length > 0 ? checkpoints[checkpoints.length - 1].checkpoint : null,
    idempotencyKeys: Object.freeze(tentativas.map((t) => t.idempotencyKey)),
  })
}

const contarPorDesfecho = (resultados) => Object.freeze(
  DESFECHOS.reduce((acc, d) => ({ ...acc, [d]: [...resultados.values()].filter((r) => r.outcome === d).length }), {}))

/**
 * O uso soma SÓ o que tem desfecho registrado.
 *
 * Somar tentativa pendente contaria consumo que talvez não tenha acontecido — e
 * um budget inflado por trabalho que não ocorreu bloquearia a missão por engano.
 */
function somarUso(resultados) {
  const soma = {}
  for (const r of resultados.values()) {
    for (const [k, v] of Object.entries(r.usage || {})) soma[k] = (soma[k] || 0) + (Number(v) || 0)
  }
  return Object.freeze(soma)
}

// ── Replay ──────────────────────────────────────────────────────────────────

/**
 * Reconstrói um journal a partir de uma lista de eventos.
 *
 * RECONSTRUIR NÃO É RETOMAR. Isto devolve o ledger e o estado; não continua a
 * missão, não agenda e não executa. A distinção é fina e é exatamente onde o
 * scheduler entraria por carona.
 *
 * A validação é a mesma da escrita: eventos fora de ordem causal — resultado
 * antes da tentativa, desfecho duplicado — são RECUSADOS. Aceitá-los faria o
 * replay reconstruir um estado que a escrita jamais teria permitido criar.
 */
export function replayDoJournal({ missionId, events = [] } = {}) {
  const journal = abrirJournal({ missionId })
  const reconstruido = events.reduce(aplicarEvento, journal)
  return Object.freeze({ journal: reconstruido, state: estadoDoJournal(reconstruido) })
}

const APLICADORES = Object.freeze({
  attempt: (j, e) => anexarTentativaDoReplay(j, e),
  result: (j, e) => registrarResultado(j, e),
  checkpoint: (j, e) => registrarCheckpoint(j, e.checkpoint),
})

function aplicarEvento(journal, evento) {
  if (naoEhObjeto(evento) || !TIPOS_DE_EVENTO.includes(evento.type)) {
    throw new Error(`evento de tipo desconhecido no replay: ${JSON.stringify(evento && evento.type)}`)
  }
  return APLICADORES[evento.type](journal, evento)
}

/**
 * A tentativa do replay preserva o `attemptId` ORIGINAL.
 *
 * Recalcular o id aqui o mudaria — a posição no ledger pode diferir — e os
 * resultados gravados apontariam para tentativas que deixaram de existir. O
 * replay reconstrói a história; não a reescreve.
 */
function anexarTentativaDoReplay(journal, evento) {
  const { journal: comTentativa, attemptId, deduplicated } = registrarTentativa(journal, evento)
  if (deduplicated) throw new Error(`chave de idempotência repetida no replay: \`${evento.idempotencyKey}\``)
  if (attemptId === evento.attemptId) return comTentativa
  // Substitui o id derivado pelo original, mantendo o resto do evento como veio.
  const eventos = [...comTentativa.events]
  eventos[eventos.length - 1] = Object.freeze({ ...eventos[eventos.length - 1], attemptId: evento.attemptId })
  return Object.freeze({ ...comTentativa, events: Object.freeze(eventos) })
}

/** A impressão do ledger — muda a cada evento, e é o que o checkpoint ancora. */
export const impressaoDoJournal = (journal) =>
  sha256(JSON.stringify({ m: journal.missionId, e: journal.events }))
