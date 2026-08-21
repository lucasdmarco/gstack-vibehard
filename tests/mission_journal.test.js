import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
  abrirJournal, registrarTentativa, registrarResultado, registrarCheckpoint,
  projetarCheckpoint, estadoDoJournal, replayDoJournal, verificarIntegridade,
  journalIntegro, desfechoDe, impressaoDoJournal, canonico, idDoEvento, attemptIdDe, sanitizar,
  TIPOS_DE_EVENTO, TIPOS_TERMINAIS, HASH_GENESE, MISSION_JOURNAL_SCHEMA, VERSOES_DE_EVENTO,
} from "../src/mission/journal.js"
import { problemasDoCheckpoint } from "../src/meta/mission-schemas.js"

/**
 * PRD54 S54.4d parte 1 — o journal append-only com cadeia de hash.
 *
 * O journal REGISTRA; ele não age. A cadeia torna DETECTÁVEIS quatro ataques que
 * um array simples não vê — alterar, remover, reordenar, truncar — e a maior
 * parte deste arquivo é exatamente isso: construir cada ataque de propósito e
 * exigir que ele seja acusado, com mensagem própria.
 *
 * A cadeia NÃO substitui validação de schema, e as duas rodam sempre: um evento
 * bem encadeado com campo faltando é íntegro e inválido.
 */

const T = (s) => `2026-08-21T10:00:${String(s).padStart(2, "0")}.000Z`

const intent = (extra = {}) => ({
  nodeId: "n1", leaseId: "L1", idempotencyKey: "k1",
  authority: { kind: "human", id: "lucas" }, scope: { paths: ["a.js"] },
  inputHash: "h1", at: T(0), ...extra,
})

const journal = () => abrirJournal({ missionId: "m1" })

function comIntent(extra = {}) {
  const r = registrarTentativa(journal(), intent(extra))
  return { j: r.journal, id: r.attemptId }
}

const checkpointBase = (extra = {}) => ({
  runId: "r1", planHash: "p", worktreeRef: "w", completedTaskIds: [],
  currentTaskId: "t1", nextActionRef: "task:t1", cumulativeUsage: { tokens: 10 },
  stopReason: "checkpoint", providerRef: "prov", harnessRef: "harn", createdAt: T(9), ...extra,
})

// ── Abertura e cadeia ──────────────────────────────────────────────────────

test("o journal nasce vazio, ancorado na gênese e congelado", () => {
  const j = journal()
  assert.equal(j.schemaVersion, MISSION_JOURNAL_SCHEMA)
  assert.equal(j.headHash, HASH_GENESE)
  assert.equal(j.nextSeq, 0)
  assert.deepEqual([...j.events], [])
  assert.equal(Object.isFrozen(j), true)
  assert.deepEqual(verificarIntegridade(j), [])
})

test("CONTROLE NEGATIVO: journal sem missão não abre", () => {
  assert.throws(() => abrirJournal({}), /ledger órfão/)
  assert.throws(() => abrirJournal(), /ledger órfão/)
})

test("cada evento encadeia no anterior, com `seq` monotônico", () => {
  const { j, id } = comIntent()
  const dois = registrarResultado(j, { attemptId: id, type: "succeeded", at: T(5) })

  assert.deepEqual(dois.events.map((e) => e.seq), [0, 1])
  assert.equal(dois.events[0].prevHash, HASH_GENESE)
  assert.equal(dois.events[1].prevHash, dois.events[0].hash)
  assert.equal(dois.headHash, dois.events[1].hash)
  assert.equal(dois.nextSeq, 2)
})

test("`seq` e `prevHash` vêm do JOURNAL, nunca do chamador", () => {
  const j = journal()
  const r = registrarTentativa(j, intent({ seq: 99, prevHash: "mentira", hash: "mentira", eventId: "mentira" }))
  const e = r.journal.events[0]
  assert.equal(e.seq, 0, "aceitar `seq` de fora seria entregar a chave da cadeia a quem ela vigia")
  assert.equal(e.prevHash, HASH_GENESE)
  assert.equal(e.eventId, idDoEvento(e))
})

test("o evento é congelado e carrega versão própria", () => {
  const { j } = comIntent()
  assert.equal(Object.isFrozen(j.events[0]), true)
  assert.ok(VERSOES_DE_EVENTO.includes(j.events[0].schemaVersion))
})

// ── Serialização canônica ──────────────────────────────────────────────────

/**
 * `JSON.stringify` segue a ordem de INSERÇÃO. Dois eventos idênticos montados
 * por caminhos diferentes produziriam hashes diferentes, e a cadeia acusaria
 * adulteração onde não houve.
 */
test("a serialização é canônica: ordem de chave não muda o texto, em qualquer profundidade", () => {
  assert.equal(canonico({ b: 1, a: 2 }), canonico({ a: 2, b: 1 }))
  assert.equal(canonico({ x: { z: 1, y: 2 } }), canonico({ x: { y: 2, z: 1 } }))
  assert.equal(canonico([{ b: 1, a: 2 }]), canonico([{ a: 2, b: 1 }]))
  assert.notEqual(canonico([1, 2]), canonico([2, 1]), "ordem de LISTA é conteúdo, e não pode ser normalizada")
})

test("o `eventId` é determinístico e não cobre os campos derivados", () => {
  const { j } = comIntent()
  const e = j.events[0]
  assert.equal(idDoEvento(e), idDoEvento({ ...e, eventId: "outro", hash: "outro" }),
    "`eventId` e `hash` são o resultado do hash — incluí-los seria circular")
  assert.match(e.eventId, /^[0-9a-f]{32}$/)
})

/**
 * O `attemptId` vem da MISSÃO e da CHAVE, não da posição. Derivá-lo da posição
 * faria o mesmo retry receber ids diferentes conforme o ponto do journal, e o
 * replay a partir de um prefixo produziria outro id.
 */
test("o `attemptId` é estável — independe da posição no ledger", () => {
  const { j, id } = comIntent()
  const depois = registrarTentativa(j, intent({ idempotencyKey: "k2" }))
  assert.equal(id, attemptIdDe("m1", intent()))
  assert.equal(depois.attemptId, attemptIdDe("m1", intent({ idempotencyKey: "k2" })))
  assert.notEqual(depois.attemptId, id)
  assert.notEqual(attemptIdDe("m2", intent()), id, "a missão entra no id")
  assert.notEqual(attemptIdDe("m1", intent({ nodeId: "n2" })), id, "o nó também")
})

// ── Os quatro ataques ──────────────────────────────────────────────────────

/** Um journal completo, para os ataques trabalharem em cima. */
function completo() {
  const { j, id } = comIntent()
  return registrarResultado(j, { attemptId: id, type: "succeeded", usage: { tokens: 50 }, at: T(5) })
}

test("ATAQUE alterar: conteúdo mexido é acusado no evento certo", () => {
  const j = completo()
  const eventos = [...j.events]
  eventos[0] = { ...eventos[0], inputHash: "OUTRO" }
  const p = verificarIntegridade({ ...j, events: eventos })
  assert.ok(p.some((x) => /seq 0: conteúdo ALTERADO/.test(x)), JSON.stringify(p))
})

test("ATAQUE remover: a cadeia rompe e a sequência abre lacuna", () => {
  const j = completo()
  const p = verificarIntegridade({ ...j, events: [j.events[1]], nextSeq: 1 })
  assert.ok(p.some((x) => /lacuna/.test(x)), JSON.stringify(p))
  assert.ok(p.some((x) => /cadeia rompida/.test(x)))
})

test("ATAQUE reordenar: `prevHash` deixa de apontar para quem está atrás", () => {
  const j = completo()
  const p = verificarIntegridade({ ...j, events: [j.events[1], j.events[0]] })
  assert.ok(p.some((x) => /cadeia rompida/.test(x)), JSON.stringify(p))
})

test("ATAQUE truncar: o topo do journal deixa de bater com o último elo", () => {
  const j = completo()
  const p = verificarIntegridade({ ...j, events: [j.events[0]] })
  assert.ok(p.some((x) => /truncado ou adulterado/.test(x)), JSON.stringify(p))
  assert.ok(p.some((x) => /`nextSeq`/.test(x)))
})

test("ATAQUE duplicar sequência: dois eventos com o mesmo `seq` são acusados", () => {
  const j = completo()
  const p = verificarIntegridade({ ...j, events: [j.events[0], j.events[0]], nextSeq: 2 })
  assert.ok(p.some((x) => /seq 1: sequência fora de ordem/.test(x)), JSON.stringify(p))
})

test("ATAQUE enxertar evento de OUTRA missão", () => {
  const j = completo()
  const alheio = { ...j.events[1], missionId: "m2" }
  const p = verificarIntegridade({ ...j, events: [j.events[0], alheio] })
  assert.ok(p.some((x) => /outra missão/.test(x)), JSON.stringify(p))
})

/**
 * HASH NÃO SUBSTITUI SCHEMA. Um evento bem encadeado com versão que este código
 * não conhece é íntegro e ilegível — e ler o que não se entende é interpretar
 * campos que talvez signifiquem outra coisa.
 */
test("versão desconhecida falha FECHADO, mesmo com a cadeia intacta", () => {
  const j = completo()
  assert.match(verificarIntegridade({ ...j, schemaVersion: "gstack.mission-journal.v99" })[0],
    /versão de journal desconhecida/)

  // Evento com versão estranha, re-encadeado para a cadeia continuar válida.
  const { j: base } = comIntent()
  const e = { ...base.events[0], schemaVersion: "evento.v99" }
  const reencadeado = { ...e, eventId: idDoEvento(e) }
  const comHash = { ...reencadeado, hash: undefined }
  void comHash
  const p = verificarIntegridade({ ...base, events: [reencadeado] })
  assert.ok(p.some((x) => /versão de evento desconhecida/.test(x)), JSON.stringify(p))
})

test("`estadoDoJournal` RECUSA journal corrompido — meia leitura parece completa", () => {
  const j = completo()
  assert.throws(() => estadoDoJournal({ ...j, events: [j.events[0]] }),
    /journal íntegro é pré-requisito/)
  assert.equal(journalIntegro(j), true)
})

// ── Intent e outcome ───────────────────────────────────────────────────────

test("CONTROLE NEGATIVO: intent sem missão, nó, lease, escopo, entrada ou hora é recusado", () => {
  for (const campo of ["nodeId", "leaseId", "idempotencyKey", "authority", "scope", "inputHash", "at"]) {
    assert.throws(() => registrarTentativa(journal(), intent({ [campo]: undefined })),
      new RegExp(`falta ${campo}`), `\`${campo}\` ausente passou`)
  }
  assert.throws(() => registrarTentativa(journal(), intent({ authority: "lucas" })), /`authority` não é objeto/)
  assert.throws(() => registrarTentativa(journal(), intent({ at: Date.now() })), /instante ISO/)
})

test("CONTROLE NEGATIVO: outcome de tentativa INEXISTENTE é recusado", () => {
  assert.throws(() => registrarResultado(journal(), { attemptId: "fantasma", type: "succeeded", at: T(5) }),
    /efeito sem registro prévio não entra no ledger/)
})

test("CONTROLE NEGATIVO: uma tentativa tem UM desfecho", () => {
  const { j, id } = comIntent()
  const fechado = registrarResultado(j, { attemptId: id, type: "succeeded", at: T(5) })
  assert.throws(() => registrarResultado(fechado, { attemptId: id, type: "failed", at: T(6) }),
    /já tem desfecho/)
})

/**
 * Sucesso, falha, timeout e cancelamento são eventos DISTINTOS. Colapsá-los num
 * "não deu certo" perderia a informação que decide o que fazer depois: timeout
 * pede reconciliação, cancelamento não.
 */
test("os quatro desfechos são tipos distintos e contáveis", () => {
  assert.deepEqual([...TIPOS_TERMINAIS], ["succeeded", "failed", "timed_out", "cancelled"])
  for (const tipo of TIPOS_TERMINAIS) {
    const { j, id } = comIntent()
    const e = estadoDoJournal(registrarResultado(j, { attemptId: id, type: tipo, at: T(5) }))
    assert.equal(e.byOutcome[tipo], 1)
    assert.equal(desfechoDe(registrarResultado(j, { attemptId: id, type: tipo, at: T(5) }), id).type, tipo)
  }
  assert.throws(() => registrarResultado(comIntent().j, { attemptId: comIntent().id, type: "quase", at: T(5) }),
    /fora do vocabulário/)
})

// ── Idempotência ───────────────────────────────────────────────────────────

/**
 * A idempotência vive no JOURNAL, não na memória do processo — um retry depois
 * de reinício precisa reencontrar a mesma decisão.
 */
test("retry com a mesma chave não cria evento e devolve o attemptId original", () => {
  const { j, id } = comIntent()
  const r = registrarTentativa(j, intent({ at: T(3), inputHash: "h2" }))
  assert.equal(r.deduplicated, true)
  assert.equal(r.attemptId, id)
  assert.equal(r.journal, j, "nem journal novo")
})

test("chaves diferentes são tentativas diferentes", () => {
  const { j } = comIntent()
  const r = registrarTentativa(j, intent({ idempotencyKey: "k2" }))
  assert.equal(r.deduplicated, false)
  assert.equal(estadoDoJournal(r.journal).attempts, 2)
})

// ── Uso e inconclusivo ─────────────────────────────────────────────────────

test("`inconclusive` é o rastro do que começou e ninguém sabe como terminou", () => {
  const { j, id } = comIntent()
  assert.deepEqual([...estadoDoJournal(j).inconclusive], [id])
  const fechado = registrarResultado(j, { attemptId: id, type: "failed", at: T(5) })
  assert.deepEqual([...estadoDoJournal(fechado).inconclusive], [])
})

test("o uso soma SÓ o que tem desfecho — e soma inclusive quando estoura", () => {
  const { j, id } = comIntent()
  assert.deepEqual(estadoDoJournal(j).usage, {}, "intent pendente não soma")

  const gasto = registrarResultado(j, { attemptId: id, type: "succeeded", usage: { tokens: 9999 }, at: T(5) })
  assert.deepEqual(estadoDoJournal(gasto).usage, { tokens: 9999 },
    "o gasto real precisa aparecer mesmo acima do teto — quem recusa a próxima ação é a lease")
})

// ── Checkpoint: projeção ancorada ──────────────────────────────────────────

test("o checkpoint é PROJEÇÃO ancorada no `seq` e no `hash` do topo", () => {
  const j = completo()
  const c = projetarCheckpoint(j, checkpointBase())
  assert.equal(c.journalSeq, j.nextSeq - 1)
  assert.equal(c.journalHash, j.headHash)
  assert.deepEqual(problemasDoCheckpoint(c), [], "e continua satisfazendo o §25.2 do PRD52")

  const comCk = registrarCheckpoint(j, c)
  assert.equal(estadoDoJournal(comCk).lastCheckpoint.runId, "r1")
})

/**
 * O JOURNAL GANHA. Um checkpoint que pudesse contradizer o ledger seria um
 * segundo lugar onde a verdade mora, e duas verdades sobre a mesma missão é como
 * uma delas envelhece sem ninguém ver.
 */
test("CONTROLE NEGATIVO: checkpoint com âncora ADULTERADA é recusado", () => {
  const j = completo()
  const c = projetarCheckpoint(j, checkpointBase())
  assert.throws(() => registrarCheckpoint(j, { ...c, journalHash: "a".repeat(64) }), /âncora divergente/)
  assert.throws(() => registrarCheckpoint(j, { ...c, journalSeq: 99 }), /âncora divergente/)
})

test("CONTROLE NEGATIVO: checkpoint de OUTRO journal é recusado", () => {
  const j = completo()
  const outro = completo()
  const c = projetarCheckpoint(outro, checkpointBase({ runId: "r9" }))
  assert.throws(() => registrarCheckpoint(j, { ...c, missionId: "m2" }), /checkpoint de outra missão/)
})

test("CONTROLE NEGATIVO: checkpoint inválido pelo §25.2 é recusado", () => {
  const j = completo()
  const c = projetarCheckpoint(j, checkpointBase())
  const semRun = { ...c }
  delete semRun.runId
  assert.throws(() => registrarCheckpoint(j, semRun), /não satisfaz o §25.2/)
  assert.throws(() => registrarCheckpoint(j, { ...c, nextActionRef: "continuar de onde parou" }), /não satisfaz o §25.2/)
})

// ── Replay ─────────────────────────────────────────────────────────────────

test("REPLAY reconstrói estado e hash IDÊNTICOS", () => {
  const j = registrarCheckpoint(completo(), projetarCheckpoint(completo(), checkpointBase()))
  const r = replayDoJournal({ missionId: "m1", events: [...j.events] })
  assert.equal(r.journal.headHash, j.headHash, "o hash é a prova de que a reconstrução é a mesma história")
  assert.deepEqual(r.state, estadoDoJournal(j))
  assert.equal(impressaoDoJournal(r.journal), impressaoDoJournal(j))
})

/**
 * O ACHADO QUE QUASE PASSOU, e ele mudou o desenho do replay.
 *
 * A primeira versão só verificava a cadeia DEPOIS de reaplicar os eventos — e
 * reaplicar recalcula `eventId` e `hash` a partir do corpo recebido. Um evento
 * adulterado produzia um journal INTERNAMENTE CONSISTENTE com o conteúdo mexido,
 * e a adulteração só apareceria para quem já tivesse o `headHash` original
 * guardado noutro lugar. "Detectável por quem tiver a âncora" não é o mesmo que
 * "recusado aqui".
 *
 * Agora a cadeia RECEBIDA é verificada antes de qualquer reaplicação, e é por
 * isso que os três ataques abaixo caem com a mesma família de mensagem: eles são
 * violações de CADEIA, e a cadeia é conferida primeiro.
 */
test("CONTROLE NEGATIVO: replay de evento ADULTERADO é recusado ANTES de reaplicar", () => {
  const j = completo()
  const eventos = [...j.events]
  eventos[0] = { ...eventos[0], inputHash: "OUTRO" }
  assert.throws(() => replayDoJournal({ missionId: "m1", events: eventos }),
    /cadeia recebida não confere.*conteúdo ALTERADO/s)
})

test("CONTROLE NEGATIVO: replay de eventos REORDENADOS é recusado", () => {
  const j = completo()
  assert.throws(() => replayDoJournal({ missionId: "m1", events: [...j.events].reverse() }),
    /cadeia recebida não confere/)
})

test("CONTROLE NEGATIVO: replay com `seq` DUPLICADO é recusado", () => {
  const { j } = comIntent()
  assert.throws(() => replayDoJournal({ missionId: "m1", events: [j.events[0], j.events[0]] }),
    /cadeia recebida não confere/)
})

/**
 * Evento sem cadeia própria não é replay — é fabricação. Um evento vindo de
 * journal real SEMPRE carrega `eventId` e `hash`; aceitar sem eles abriria a
 * porta para construir história à mão.
 */
test("CONTROLE NEGATIVO: evento SEM cadeia própria é recusado", () => {
  const { j, id } = comIntent()
  const semCadeia = { ...j.events[0] }
  delete semCadeia.hash
  assert.throws(() => replayDoJournal({ missionId: "m1", events: [semCadeia] }), /sem cadeia própria/)

  // Um outcome "solto", sem intent: nem chega à checagem causal, e é correto.
  assert.throws(() => replayDoJournal({ missionId: "m1", events: [{ type: "succeeded", attemptId: id, at: T(5) }] }),
    /sem cadeia própria/)
})

test("CONTROLE NEGATIVO: tipo desconhecido e lista inválida", () => {
  assert.throws(() => replayDoJournal({ missionId: "m1", events: [{ type: "executou", hash: "x", eventId: "y" }] }),
    /cadeia recebida não confere|tipo desconhecido/)
  assert.throws(() => replayDoJournal({ missionId: "m1", events: "nada" }), /sem lista de eventos/)
})

test("replay de journal VAZIO é journal vazio — não é erro", () => {
  const r = replayDoJournal({ missionId: "m1", events: [] })
  assert.equal(r.state.eventCount, 0)
  assert.equal(r.journal.headHash, HASH_GENESE)
})

// ── Sanitização ────────────────────────────────────────────────────────────

/**
 * Mensagem de erro é o lugar clássico onde segredo vaza. O journal é durável — o
 * que entra nele fica.
 */
test("o detalhe do erro entra SANITIZADO", () => {
  assert.match(sanitizar("Bearer abcdefghijklmnopqrstuvwxyz"), /\[REDIGIDO\]/)
  assert.match(sanitizar("token=abcdefghijklmnopqrstuvwx"), /\[REDIGIDO\]/)
  assert.match(sanitizar("api_key: sk_live_0123456789abcdefghij"), /\[REDIGIDO\]/)
  assert.equal(sanitizar(null), null)
  assert.ok(sanitizar("x".repeat(5000)).length <= 500, "detalhe gigante não infla o ledger")

  const { j, id } = comIntent()
  const comErro = registrarResultado(j, { attemptId: id, type: "failed", detail: "falhou com token=abcdefghijklmnopqrstuvwx", at: T(5) })
  assert.equal(comErro.events[1].detail.includes("abcdefghijklmnopqrstuvwx"), false,
    "o segredo não pode chegar ao disco")
})

// ── A fronteira da fatia ───────────────────────────────────────────────────

test("o módulo REGISTRA e não age: sem spawn, sem disco, sem relógio, sem sorteio", () => {
  const fonte = readFileSync(path.join(import.meta.dirname, "..", "src", "mission", "journal.js"), "utf-8")
  const codigo = fonte.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")

  for (const proibido of ["child_process", "spawn(", "execFile", "writeFileSync", "appendFileSync", "readFileSync", "setTimeout"]) {
    assert.equal(codigo.includes(proibido), false, `\`${proibido}\` transformaria o journal em executor`)
  }
  assert.equal(/Date\.now\(\)|new Date\(/.test(codigo), false, "relógio quebraria o replay determinístico")
  assert.equal(/randomUUID|Math\.random/.test(codigo), false, "sorteio quebraria os ids derivados")
  assert.deepEqual([...TIPOS_DE_EVENTO].sort(),
    ["cancelled", "checkpoint", "failed", "intent", "succeeded", "timed_out"])
})
