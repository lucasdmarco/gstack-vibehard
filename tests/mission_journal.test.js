import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
  abrirJournal, registrarTentativa, registrarResultado, registrarCheckpoint,
  projetarCheckpoint, estadoDoJournal, replayDoJournal, verificarIntegridade,
  journalIntegro, desfechoDe, impressaoDoJournal, canonico, idDoEvento, hashDoEvento, attemptIdDe, sanitizar,
  exigirIntegro,
  sanitizarProfundo, raizesPessoais, RAIZ_REDIGIDA,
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

// ═══════════════════════════════════════════════════════════════════════════
// S54.4f — O REPLAY COBRA OS ANCHORS DA MISSÃO
//
// A quinta obrigação do §2.2 exige que o replay VALIDE `sourceCommit` e
// `workspaceSnapshotHash` antes de reexecutar. A cadeia de hash já provava que
// o journal não foi mexido; ela não dizia nada sobre QUAL árvore ele descreve.
// Um journal perfeitamente íntegro de outra árvore passava.
// ═══════════════════════════════════════════════════════════════════════════

const COMMIT = "a".repeat(40)
const SNAP = "b".repeat(64)
const missaoDeM1 = { missionId: "m1", sourceCommit: COMMIT, workspaceSnapshotHash: SNAP }

const intentAncorado = (extra = {}) => intent({
  sourceCommit: COMMIT, workspaceSnapshotHash: SNAP, graphHash: "g1", observationHash: "obs1", ...extra,
})

test("o intent CARREGA os quatro anchors, e eles entram na cadeia de hash", () => {
  const { j } = comIntent(intentAncorado())
  const ev = j.events[0]
  assert.equal(ev.sourceCommit, COMMIT)
  assert.equal(ev.workspaceSnapshotHash, SNAP)
  assert.equal(ev.graphHash, "g1")
  assert.equal(ev.observationHash, "obs1")

  // TROCAR UM ANCHOR MUDA O HASH. Sem isso, os anchors seriam adorno: alguém
  // reescreveria `sourceCommit` no disco e a cadeia continuaria fechando.
  const adulterado = j.events.map((e) => ({ ...e, sourceCommit: "c".repeat(40) }))
  assert.throws(() => replayDoJournal({ missionId: "m1", events: adulterado }), /hash/i)
})

test("REPLAY sem missão reconstrói — ler journal órfão é diagnóstico legítimo", () => {
  const { j } = comIntent(intentAncorado())
  const r = replayDoJournal({ missionId: "m1", events: [...j.events] })
  assert.equal(r.journal.headHash, j.headHash)
})

test("REPLAY com a missão CERTA reconstrói idêntico — caminho válido preservado", () => {
  const { j } = comIntent(intentAncorado())
  const r = replayDoJournal({ missionId: "m1", events: [...j.events], missao: missaoDeM1 })
  assert.equal(r.journal.headHash, j.headHash)
  assert.equal(r.journal.events.length, j.events.length)
})

test("CONTROLE NEGATIVO: `sourceCommit` DIVERGENTE recusa o replay, e nomeia o campo", () => {
  const { j } = comIntent(intentAncorado())
  assert.throws(
    () => replayDoJournal({ missionId: "m1", events: [...j.events], missao: { ...missaoDeM1, sourceCommit: "c".repeat(40) } }),
    /intent de outra árvore.*`sourceCommit`/s,
  )
})

test("CONTROLE NEGATIVO: `workspaceSnapshotHash` DIVERGENTE recusa o replay", () => {
  const { j } = comIntent(intentAncorado())
  assert.throws(
    () => replayDoJournal({ missionId: "m1", events: [...j.events], missao: { ...missaoDeM1, workspaceSnapshotHash: "d".repeat(64) } }),
    /intent de outra árvore.*`workspaceSnapshotHash`/s,
  )
})

test("MUTATION CONTROL: o MESMO replay, com o anchor corrigido, passa", () => {
  // Cada recusa acima tem um par que só difere no campo comparado. Se alguém
  // apagar uma das comparações, o par continua verde e a recusa fica vermelha —
  // é assim que se sabe QUAL comparação sumiu.
  const { j } = comIntent(intentAncorado())
  for (const campo of ["sourceCommit", "workspaceSnapshotHash"]) {
    const r = replayDoJournal({ missionId: "m1", events: [...j.events], missao: { ...missaoDeM1, [campo]: missaoDeM1[campo] } })
    assert.equal(r.journal.headHash, j.headHash, `${campo} igual deveria reconstruir`)
  }
})

test("intent de OUTRA MISSÃO no meio de um journal íntegro é recusado", () => {
  // A cadeia fecha — o evento foi encadeado de verdade. O que o denuncia é o
  // anchor, e é exatamente esse o buraco que a cadeia sozinha não via.
  const a = registrarTentativa(journal(), intentAncorado())
  const b = registrarTentativa(a.journal, intentAncorado({
    idempotencyKey: "k2", sourceCommit: "c".repeat(40), at: T(1),
  }))
  assert.equal(verificarIntegridade(b.journal).length, 0, "a cadeia está íntegra — o problema não é de hash")
  assert.throws(
    () => replayDoJournal({ missionId: "m1", events: [...b.journal.events], missao: missaoDeM1 }),
    /seq 1: `sourceCommit`/,
  )
})

test("ANCHOR AUSENTE não vira anchor válido: intent antigo, sem os campos, não é acusado de divergir", () => {
  // Journal escrito antes da S54.4f tem `null` nos quatro campos. `null` não é
  // "outra árvore" — é "não registrou". Acusá-lo de divergência diria a coisa
  // errada; o que o §2.2 cobra da AUSÊNCIA é o DoD, não o replay.
  const { j } = comIntent()
  assert.equal(j.events[0].sourceCommit, null)
  const r = replayDoJournal({ missionId: "m1", events: [...j.events], missao: missaoDeM1 })
  assert.equal(r.journal.headHash, j.headHash)
})

test("REPLAY não executa nada — nem com anchors, nem com missão", () => {
  const { j } = comIntent(intentAncorado())
  const r = replayDoJournal({ missionId: "m1", events: [...j.events], missao: missaoDeM1 })
  // Reconstruir é reaplicar EVENTOS. Se `replayDoJournal` chamasse efeito, o
  // ledger reconstruído teria mais eventos do que o original.
  assert.equal(r.journal.events.length, j.events.length)
  assert.deepEqual(r.journal.events.map((e) => e.type), j.events.map((e) => e.type))
})

// ═══════════════════════════════════════════════════════════════════════════
// A REDAÇÃO DE CAMINHO PESSOAL — S54.4h
//
// O comentário de `sanitizar` já citava "caminho absoluto com nome de usuário"
// antes de a redação existir. Ela redigia segredo e deixava o caminho pessoal
// passar inteiro, e o journal é durável: o que entra nele viaja para qualquer
// artefato de release construído a partir dele.
//
// NADA AQUI CONGELA O VALOR VAZADO. Os testes montam o caminho pessoal a partir
// de peças (`RAIZ + "/proj/..."`) e afirmam sobre a AUSÊNCIA dele na saída —
// escrever o vazamento literal num fixture seria persistir, no repositório, a
// própria coisa que a função existe para não persistir.
// ═══════════════════════════════════════════════════════════════════════════

const B = String.fromCharCode(92)
const NOME = "pessoa-de-teste"
const HOME_POSIX = `/home/${NOME}`
const HOME_WIN = `C:${B}Users${B}${NOME}`
const AMBIENTE = { HOME: HOME_POSIX, USERPROFILE: HOME_WIN }

const semNome = (t) => {
  assert.equal(typeof t, "string")
  assert.doesNotMatch(t, new RegExp(NOME, "i"), "nome pessoal não pode sobreviver ao ledger")
}

test("as raízes pessoais saem do AMBIENTE, normalizadas, sem duplicata", () => {
  assert.deepEqual(raizesPessoais(AMBIENTE), [HOME_POSIX, "C:/Users/" + NOME])
  assert.deepEqual(raizesPessoais({ HOME: HOME_POSIX, USERPROFILE: HOME_POSIX }), [HOME_POSIX])
})

test("`HOMEDRIVE` + `HOMEPATH` conta como raiz — no Windows é comum ser o único par presente", () => {
  const r = raizesPessoais({ HOMEDRIVE: "D:", HOMEPATH: `${B}Users${B}${NOME}` })
  assert.deepEqual(r, ["D:/Users/" + NOME])
})

test("raiz curta demais é IGNORADA — `HOME=/` não pode virar `<HOME>` em toda barra", () => {
  assert.deepEqual(raizesPessoais({ HOME: "/" }), [])
  assert.equal(sanitizar("a/b/c", { env: { HOME: "/" } }), "a/b/c")
})

// ── O caminho pessoal some; o relativo sobrevive ───────────────────────────

test("caminho pessoal do WINDOWS é redigido, e o relativo SOBREVIVE", () => {
  const t = sanitizar(`falhou em ${HOME_WIN}${B}proj${B}src${B}a.js`, { env: AMBIENTE })
  semNome(t)
  assert.equal(t, `falhou em ${RAIZ_REDIGIDA}/proj/src/a.js`)
})

test("caminho pessoal do POSIX é redigido, e o relativo SOBREVIVE", () => {
  const t = sanitizar(`ENOENT ${HOME_POSIX}/proj/x.json`, { env: AMBIENTE })
  semNome(t)
  assert.equal(t, `ENOENT ${RAIZ_REDIGIDA}/proj/x.json`)
})

test("o RESTO do caminho é preservado de propósito — auditoria precisa saber QUAL arquivo", () => {
  // Redigir o caminho inteiro tornaria o ledger inútil para depurar, e ledger
  // inútil é abandonado — a forma mais completa de perder a auditoria.
  const t = sanitizar(`${HOME_POSIX}/proj/src/mission/executor.js:42`, { env: AMBIENTE })
  assert.match(t, /src\/mission\/executor\.js:42$/)
})

test("CAIXA DIFERENTE no Windows também é redigida", () => {
  // `c:\users\PESSOA` e `C:\Users\pessoa` são o mesmo diretório para o sistema, e
  // uma comparação sensível a caixa deixaria metade dos caminhos passar.
  const t = sanitizar(`caixa: c:${B}users${B}${NOME.toUpperCase()}${B}proj${B}c.js`, { env: AMBIENTE })
  semNome(t)
  assert.equal(t, `caixa: ${RAIZ_REDIGIDA}/proj/c.js`)
})

test("raiz ESTRUTURAL de OUTRA máquina é redigida mesmo sem estar no ambiente", () => {
  // Relatório do CI carrega `/home/runner`; o de outro operador carrega o nome
  // dele. Nenhum dos dois está no `HOME` daqui — e é justamente o caminho de que
  // ninguém é dono nesta máquina que ninguém revisaria.
  const vazio = { env: {} }
  assert.equal(sanitizar("CI: /home/runner/work/repo/src/b.js", vazio), `CI: ${RAIZ_REDIGIDA}/work/repo/src/b.js`)
  assert.equal(sanitizar(`de: C:/Users/outra-pessoa/x.js`, vazio), `de: ${RAIZ_REDIGIDA}/x.js`)
  assert.equal(sanitizar("/Users/alguem/Documents/y.js", vazio), `${RAIZ_REDIGIDA}/Documents/y.js`)
})

test("texto SEM caminho nenhum atravessa intacto", () => {
  assert.equal(sanitizar("lease expirada", { env: AMBIENTE }), "lease expirada")
  assert.equal(sanitizar("nó `n1` está `pending`", { env: AMBIENTE }), "nó `n1` está `pending`")
})

test("caminho RELATIVO do workspace não é tocado — ele é o dado da auditoria", () => {
  for (const p of ["src/mission/journal.js", "./tests/a.test.js", "packages/x/src/y.ts"]) {
    assert.equal(sanitizar(p, { env: AMBIENTE }), p)
  }
})

// ── Segredo e caminho juntos ───────────────────────────────────────────────

test("TOKEN e CAMINHO na MESMA mensagem: os dois somem, e o relativo fica", () => {
  const t = sanitizar(`falhou em ${HOME_WIN}${B}proj${B}a.js com token=segredo-do-usuario`, { env: AMBIENTE })
  semNome(t)
  assert.doesNotMatch(t, /segredo-do-usuario/)
  assert.match(t, /proj\/a\.js/)
  assert.match(t, /token=\[REDIGIDO\]/)
})

test("as redações de segredo que já existiam seguem valendo", () => {
  const t = sanitizar("Authorization: Bearer xyz e api_key: outro", { env: AMBIENTE })
  assert.doesNotMatch(t, /xyz|outro/)
})

test("o teto de 500 caracteres continua valendo, e vale DEPOIS da redação", () => {
  // Cortar antes redigiria só o pedaço que sobrou, e o resto do segredo teria
  // sido descartado por sorte, não por regra.
  // Palavras CURTAS de propósito: um bloco de 2000 caracteres iguais é uma
  // palavra só, e a regra de segredo o reduziria a `[REDIGIDO]` antes de o teto
  // ter o que cortar — o teste mediria a outra regra.
  const longo = `${HOME_POSIX}/proj/ ` + "erro na linha x. ".repeat(200)
  const t = sanitizar(longo, { env: AMBIENTE })
  assert.equal(t.length, 500)
  semNome(t)
  assert.match(t, /^<HOME>\/proj\//)
})

// ── Erro, stack, cause e campos aninhados ──────────────────────────────────

test("STACK sanitizado não carrega caminho pessoal", () => {
  const stack = [
    "Error: quebrou",
    `    at f (${HOME_WIN}${B}proj${B}src${B}a.js:10:5)`,
    `    at g (${HOME_POSIX}/proj/src/b.js:3:1)`,
  ].join("\n")
  semNome(sanitizar(stack, { env: AMBIENTE }))
})

test("o STACK não é PERSISTIDO por omissão — `sanitizarProfundo` de um erro traz mensagem e causa", () => {
  // Um stack é a topografia da máquina inteira, quadro a quadro. O que ele
  // acrescenta ao ledger já está na mensagem quando a mensagem foi escrita
  // direito.
  const e = new Error(`topo em ${HOME_POSIX}/a.js`)
  e.stack = `Error: topo\n    at f (${HOME_WIN}${B}segredo-de-stack${B}z.js:1:1)`
  const t = sanitizarProfundo(e, { env: AMBIENTE })
  assert.match(t, /topo em/)
  assert.doesNotMatch(t, /segredo-de-stack/, "o stack não entra")
})

test("CAUSE entra, sanitizada — é a razão real de metade dos erros embrulhados", () => {
  const raiz = new Error(`raiz em ${HOME_WIN}${B}proj${B}b.js`)
  const topo = new Error(`topo em ${HOME_POSIX}/proj/a.js`, { cause: raiz })
  const t = sanitizarProfundo(topo, { env: AMBIENTE })
  semNome(t)
  assert.match(t, /topo em/)
  assert.match(t, /causa: raiz em/)
  assert.match(t, /proj\/a\.js/)
  assert.match(t, /proj\/b\.js/)
})

test("CAUSE que não é erro também é sanitizada", () => {
  const e = new Error("embrulho", { cause: { arquivo: `${HOME_POSIX}/proj/c.js` } })
  const t = sanitizarProfundo(e, { env: AMBIENTE })
  semNome(t)
  assert.match(t, /proj\/c\.js/)
})

test("CAMPOS ANINHADOS: objeto, lista e aninhamento fundo são sanitizados", () => {
  const alvo = {
    arquivo: `${HOME_WIN}${B}proj${B}a.js`,
    lista: [`${HOME_POSIX}/proj/b.js`, { fundo: `${HOME_POSIX}/proj/c.js` }],
    numero: 42,
    booleano: false,
    nulo: null,
  }
  const r = sanitizarProfundo(alvo, { env: AMBIENTE })
  semNome(JSON.stringify(r))
  assert.equal(r.arquivo, `${RAIZ_REDIGIDA}/proj/a.js`)
  assert.equal(r.lista[0], `${RAIZ_REDIGIDA}/proj/b.js`)
  assert.equal(r.lista[1].fundo, `${RAIZ_REDIGIDA}/proj/c.js`)
  assert.equal(r.numero, 42, "número não vira texto")
  assert.equal(r.booleano, false, "`false` é valor, não ausência")
  assert.equal(r.nulo, null)
})

test("aninhamento além do teto vira `[REDIGIDO]` — nunca recursão infinita", () => {
  const ciclico = { a: {} }
  ciclico.a.b = ciclico
  const r = sanitizarProfundo(ciclico, { env: AMBIENTE })
  assert.equal(JSON.stringify(r).includes("[REDIGIDO]"), true)
})

// ── Mutation controls ──────────────────────────────────────────────────────

test("MUTATION CONTROL: sem a redação de raiz, o caminho pessoal viaja inteiro", () => {
  // A função ANTIGA, reconstruída: só segredos.
  const antiga = (t) => String(t)
    .replace(/\b[A-Za-z0-9_-]{20,}\b/g, "[REDIGIDO]")
    .replace(/(Bearer|token|password|secret|api[_-]?key)[=:\s]+\S+/gi, "$1=[REDIGIDO]")
    .slice(0, 500)

  const entrada = `falhou em ${HOME_WIN}${B}proj${B}a.js`
  assert.match(antiga(entrada), new RegExp(NOME), "a mutação deixa o nome pessoal passar")
  semNome(sanitizar(entrada, { env: AMBIENTE }))
})

test("MUTATION CONTROL: sem normalizar barras, o caminho do Windows escapa da regra do POSIX", () => {
  const semNormalizar = (t, raizes) => raizes.reduce((x, r) => x.split(r).join(RAIZ_REDIGIDA), String(t))
  const entrada = `${HOME_WIN}${B}proj${B}a.js`

  // A raiz normalizada tem barras normais; o texto cru tem invertidas. Sem
  // normalizar, uma nunca encontra a outra.
  assert.match(semNormalizar(entrada, raizesPessoais(AMBIENTE)), new RegExp(NOME),
    "a mutação não casa a raiz com o texto")
  semNome(sanitizar(entrada, { env: AMBIENTE }))
})

test("MUTATION CONTROL: comparação sensível a CAIXA deixa metade dos caminhos passar", () => {
  const sensivel = (t, raizes) => raizes.reduce((x, r) => x.split(r).join(RAIZ_REDIGIDA), t.replace(/\\/g, "/"))
  const entrada = `c:/users/${NOME.toUpperCase()}/proj/a.js`

  assert.match(sensivel(entrada, raizesPessoais(AMBIENTE)), new RegExp(NOME, "i"),
    "a mutação não casa a caixa diferente")
  semNome(sanitizar(entrada, { env: AMBIENTE }))
})

test("MUTATION CONTROL: sem a raiz ESTRUTURAL, caminho de outra máquina passa", () => {
  const soAmbiente = (t, env) => raizesPessoais(env)
    .reduce((x, r) => x.split(r).join(RAIZ_REDIGIDA), String(t).replace(/\\/g, "/"))
  const deOutraMaquina = "/home/outro-operador/proj/a.js"

  assert.match(soAmbiente(deOutraMaquina, AMBIENTE), /outro-operador/, "a mutação deixa passar")
  assert.doesNotMatch(sanitizar(deOutraMaquina, { env: AMBIENTE }), /outro-operador/)
})

test("MUTATION CONTROL: cortar ANTES de redigir descartaria segredo por sorte, não por regra", () => {
  const cortandoAntes = (t, env) => sanitizar(String(t).slice(0, 500), { env })
  const longo = "a".repeat(499) + `${HOME_POSIX}/proj/x.js`

  assert.doesNotMatch(cortandoAntes(longo, AMBIENTE), new RegExp(NOME),
    "aqui as duas coincidem — o corte tirou o trecho")
  // O caso que separa as duas: o caminho ANTES do corte.
  const cedo = `${HOME_POSIX}/proj/x.js ` + "b".repeat(2000)
  semNome(sanitizar(cedo, { env: AMBIENTE }))
})

// ─────────────────────────────────────────────────────────────────────────────
// LOTE A — os ramos que faltavam no journal
// ─────────────────────────────────────────────────────────────────────────────

/**
 * CANONICALIZAR O QUE `JSON.stringify` NÃO SABE SERIALIZAR.
 *
 * `JSON.stringify(undefined)` devolve `undefined` — não a string `"undefined"`,
 * e sim o valor. O mesmo vale para função e símbolo. Sem o `?? "null"`, o
 * texto canônico ganharia um buraco literal, e dois eventos DIFERENTES nesse
 * campo produziriam o MESMO texto — logo o mesmo hash.
 *
 * Isso não é cosmética: a cadeia inteira depende de conteúdo diferente gerar
 * hash diferente. Um colapso aqui é uma colisão fabricada.
 *
 * CLASSIFICAÇÃO: caminho válido (serialização defensiva).
 */
test("canônico serializa o que `JSON.stringify` engole, sem abrir buraco no texto", () => {
  assert.equal(canonico(undefined), "null", "`undefined` precisa virar texto, não sumir")
  assert.equal(canonico(() => 1), "null", "função não é dado — vira `null`, e não um vazio")
  assert.equal(canonico(Symbol("x")), "null")

  // e o texto continua DISTINGUINDO estruturas diferentes
  assert.notEqual(canonico({ a: 1 }), canonico({ a: 2 }))
  assert.equal(canonico({ a: undefined }), canonico({ a: null }),
    "documentado: `undefined` e `null` colapsam — o JSON de disco não distingue os dois de qualquer forma")
})

test("MUTAÇÃO: sem o fallback, `undefined` viraria texto vazio e colidiria hashes", () => {
  // O mutante: trocar `JSON.stringify(v) ?? "null"` por `JSON.stringify(v)`.
  // `{a: undefined}` viraria `{"a":undefined}` — texto inválido — e o hash de
  // eventos distintos poderia coincidir. Este teste morre nesse mutante.
  const texto = canonico({ a: undefined, b: 1 })
  assert.match(texto, /^\{/, "o texto canônico precisa continuar sendo um objeto legível")
  assert.doesNotMatch(texto, /undefined/, "`undefined` não pode vazar para o texto canônico")
  assert.notEqual(canonico({ a: undefined, b: 1 }), canonico({ a: undefined, b: 2 }),
    "conteúdo diferente PRECISA continuar produzindo texto diferente")
})

/**
 * INTENT SEM `nodeId` — a chave continua estável.
 *
 * `attemptId` é derivado da missão e da chave de idempotência, não da posição.
 * Um intent sem nó (trabalho que não pertence a uma tarefa do grafo) precisa
 * produzir um id igualmente estável, e o `?? null` é o que impede `undefined`
 * de entrar no texto canônico e mudar o hash conforme o campo esteja ausente
 * ou explicitamente nulo.
 *
 * CLASSIFICAÇÃO: caminho válido.
 */
test("`attemptId` de intent SEM `nodeId` é estável e igual ao de `nodeId: null`", () => {
  const semNo = attemptIdDe("m1", { idempotencyKey: "k1" })
  const nuloExplicito = attemptIdDe("m1", { idempotencyKey: "k1", nodeId: null })
  assert.equal(semNo, nuloExplicito, "ausente e nulo precisam produzir o MESMO id")
  assert.match(semNo, /^[0-9a-f]{32}$/, "o id continua sendo hash, não um vazio")

  assert.notEqual(semNo, attemptIdDe("m1", { idempotencyKey: "k2" }),
    "chave diferente, id diferente")
  assert.notEqual(semNo, attemptIdDe("m2", { idempotencyKey: "k1" }),
    "missão diferente, id diferente")
})

/**
 * CHECKPOINT SEM TAREFA CORRENTE.
 *
 * Um checkpoint pode ser tirado entre tarefas — não há tarefa corrente, e isso é
 * um estado legítimo, não um erro. O `?? null` registra a ausência
 * explicitamente; `undefined` no evento sairia do texto canônico e mudaria o
 * hash conforme o campo tivesse sido escrito ou não.
 *
 * CLASSIFICAÇÃO: caminho válido.
 */
test("checkpoint registra `nodeId` explícito — ausente e nulo dariam hashes diferentes", () => {
  // O §25.2 exige `currentTaskId`, então o `?? null` cobre o caso de ele chegar
  // `undefined` apesar da exigência — leitura de checkpoint reconstruído por um
  // caminho que não passou pela validação. O que importa é o evento NUNCA
  // carregar `undefined`: campo ausente e campo nulo produzem textos canônicos
  // diferentes, e a cadeia acusaria adulteração onde não houve.
  const { j } = comIntent()
  const completo = projetarCheckpoint(j, {
    runId: "r1", planHash: "p1", worktreeRef: "w1", completedTaskIds: [],
    currentTaskId: "n1", nextActionRef: "ref:1", cumulativeUsage: { tokens: 1 },
    stopReason: "checkpoint", providerRef: "prov:1", harnessRef: "harn:1", createdAt: T(5),
  })
  const depois = registrarCheckpoint(j, completo)
  const evento = depois.events[depois.events.length - 1]

  assert.equal(evento.nodeId, "n1", "com tarefa corrente, o nó é ela")
  assert.ok(Object.prototype.hasOwnProperty.call(evento, "nodeId"), "o campo precisa EXISTIR")
  assert.deepEqual(verificarIntegridade(depois), [], "a cadeia continua íntegra")

  // e o canônico distingue ausente de nulo — o motivo do `?? null` existir
  assert.notEqual(canonico({ nodeId: null }), canonico({}),
    "ausente e nulo NÃO são o mesmo texto — por isso o campo é sempre escrito")
})

/**
 * LER UM JOURNAL QUE NÃO É JOURNAL.
 *
 * `verificarIntegridade` é a porta de entrada de qualquer leitura vinda de
 * disco, e disco devolve o que estiver lá: `null` depois de um arquivo apagado,
 * um objeto truncado no meio da escrita, um array de um formato antigo.
 *
 * Devolver "íntegro" para qualquer um deles seria o pior desfecho possível — a
 * função existe justamente para dizer se dá para confiar no que foi lido.
 *
 * CLASSIFICAÇÃO: recusa de segurança.
 */
test("journal AUSENTE ou que não é registro nunca é declarado íntegro", () => {
  for (const lixo of [null, undefined, "journal", 42, [], true]) {
    const problemas = verificarIntegridade(lixo)
    assert.ok(problemas.length > 0, `${JSON.stringify(lixo)} não pode passar como íntegro`)
    assert.equal(journalIntegro(lixo), false, `journalIntegro(${JSON.stringify(lixo)}) tem que ser falso`)
  }
  assert.deepEqual(verificarIntegridade(null), ["journal ausente"])
})

test("journal SEM a lista de eventos é lido como vazio, e o topo é conferido assim mesmo", () => {
  // Estado possível em disco: o arquivo tem `missionId` e `schemaVersion` mas
  // perdeu `events`. Tratar como "sem eventos" é correto; o que NÃO pode é o
  // `nextSeq` continuar afirmando que existem.
  const semEventos = { schemaVersion: MISSION_JOURNAL_SCHEMA, missionId: "m1", events: undefined, nextSeq: 0, headHash: HASH_GENESE }
  assert.deepEqual(verificarIntegridade(semEventos), [],
    "sem eventos, com topo na gênese, é um journal recém-aberto — e é íntegro")

  const mentindo = { ...semEventos, nextSeq: 3 }
  const p = verificarIntegridade(mentindo)
  assert.ok(p.some((x) => /nextSeq/.test(x)),
    "`nextSeq: 3` sem evento nenhum é truncamento, e precisa ser acusado")
})

test("evento que NÃO é registro dentro da cadeia é acusado com o `seq` onde está", () => {
  const { j } = comIntent()
  const adulterado = { ...j, events: ["nao sou evento", ...j.events] }
  const p = verificarIntegridade(adulterado)
  assert.ok(p.some((x) => /seq 0: evento não é objeto/.test(x)),
    `a posição precisa aparecer no diagnóstico — ${JSON.stringify(p)}`)
})

/**
 * TERMINAL SEM `usage` NÃO CONTA COMO ZERO CONSUMO... conta como zero MESMO.
 *
 * A distinção importa: `usage` ausente significa "esta tentativa não reportou
 * consumo", e somar `undefined` envenenaria o total com `NaN`. Um budget que
 * virasse `NaN` compararia falso contra qualquer teto — e uma missão passaria a
 * gastar sem limite por causa de um campo não preenchido.
 *
 * CLASSIFICAÇÃO: caminho válido (leitura defensiva com consequência de segurança).
 */
test("desfecho SEM `usage` soma zero — nunca `NaN`, que passaria por qualquer teto", () => {
  const { j, id } = comIntent()
  const comDesfecho = registrarResultado(j, {
    type: "succeeded", attemptId: id, nodeId: "n1", at: T(2),
  })
  const estado = estadoDoJournal(comDesfecho)
  for (const [k, v] of Object.entries(estado.usage || {})) {
    assert.ok(Number.isFinite(v), `usage.${k} = ${v} não é finito — o total foi envenenado`)
  }
})

test("usage PARCIAL soma só o que existe, e valores ilegíveis contam zero", () => {
  const { j, id } = comIntent()
  const comUso = registrarResultado(j, {
    type: "succeeded", attemptId: id, nodeId: "n1", at: T(2),
    usage: { tokens: 10, actions: "muitos" },
  })
  const estado = estadoDoJournal(comUso)
  assert.equal(estado.usage.tokens, 10, "o número legível entra")
  assert.equal(estado.usage.actions, 0, "o ilegível conta ZERO, e não `NaN`")
  assert.ok(Number.isFinite(estado.usage.actions))
})

test("DEFEITO CORRIGIDO: evento `null` na cadeia é REPORTADO, não estoura o verificador", () => {
  // O verificador de integridade existe para acusar corrupção. Estourar ao
  // encontrar uma é o pior desfecho: quem lê um journal corrompido perde o
  // leitor junto com o dado, e o diagnóstico vira um `TypeError` sobre `hash`.
  //
  // Medido antes da correção: `null` ESTOURAVA; `"x"` e `42` eram reportados.
  const { j } = comIntent()
  for (const lixo of [null, undefined]) {
    const p = verificarIntegridade({ ...j, events: [lixo, ...j.events] })
    assert.ok(p.some((x) => /seq 0: evento não é objeto/.test(x)),
      `${JSON.stringify(lixo)} precisa ser ACUSADO, não estourar — ${JSON.stringify(p)}`)
  }
  const doisNulos = verificarIntegridade({ ...j, events: [null, null] })
  assert.ok(doisNulos.length >= 2, "cada posição corrompida é acusada com o seu `seq`")
})

/**
 * REPLAY DE UMA CADEIA ADULTERADA.
 *
 * O replay reconstrói o journal reaplicando eventos. Três adulterações precisam
 * ser recusadas, e cada uma tem mensagem própria porque mandam investigar
 * coisas diferentes:
 *
 *   - TIPO desconhecido: o evento não pertence a este ledger;
 *   - CHAVE repetida: alguém duplicou um intent para forçar trabalho extra;
 *   - `attemptId` divergente: o corpo foi alterado depois de gravado, e aceitar
 *     deixaria os desfechos apontando para uma tentativa que não existe.
 *
 * CLASSIFICAÇÃO: recusa de segurança (replay adulterado).
 */
/**
 * O ATACANTE QUE SABE RECALCULAR O HASH.
 *
 * A cadeia detecta alteração porque o hash deixa de bater. Mas quem tem o
 * algoritmo pode RECOMPUTAR `eventId` e `hash` depois de mexer no corpo — e aí
 * a cadeia bate, e a defesa da cadeia sozinha acabou.
 *
 * É exatamente aqui que as recusas do replay importam, e é por isso que estes
 * testes forjam eventos com a cadeia REFEITA em vez de simplesmente corrompida:
 * um evento corrompido morre na verificação de cadeia e nunca chega às regras
 * de reaplicação. Sem recalcular, estas regras nunca seriam exercitadas — e um
 * teste que não as alcança não prova que elas funcionam.
 *
 * CLASSIFICAÇÃO: recusa de segurança (replay adulterado com cadeia válida).
 */
const forjarComCadeia = (evento) => {
  const comId = { ...evento, eventId: idDoEvento(evento) }
  return Object.freeze({ ...comId, hash: hashDoEvento(comId) })
}

test("replay recusa TIPO desconhecido mesmo com a cadeia RECALCULADA", () => {
  const { j } = comIntent()
  const forjado = forjarComCadeia({ ...j.events[0], type: "inventado" })

  // pré-condição do teste: a cadeia deste evento BATE — senão a recusa viria da
  // verificação de cadeia e este ramo continuaria sem prova.
  assert.equal(forjado.eventId, idDoEvento(forjado), "o evento forjado tem cadeia consistente")

  assert.throws(() => replayDoJournal({ missionId: "m1", events: [forjado] }),
    /tipo desconhecido/,
    "tipo fora do vocabulário é recusado pela REAPLICAÇÃO, não pela cadeia")
})

test("replay recusa CHAVE DE IDEMPOTÊNCIA repetida com cadeia RECALCULADA", () => {
  // O ataque: duplicar um intent para forçar trabalho extra, refazendo a cadeia
  // para o segundo elo apontar corretamente para o primeiro. A cadeia aprova; a
  // regra de idempotência é quem barra.
  const { j } = comIntent()
  const primeiro = j.events[0]
  const segundo = forjarComCadeia({ ...primeiro, seq: 1, prevHash: primeiro.hash })

  assert.throws(() => replayDoJournal({ missionId: "m1", events: [primeiro, segundo] }),
    /chave de idempotência repetida/,
    "duplicar não é retomar — a mesma chave duas vezes é recusada")
})

test("replay recusa `attemptId` FORJADO — o id é derivado, não declarado", () => {
  // O ataque mais sutil dos três: manter a chave de idempotência e trocar só o
  // `attemptId`, refazendo a cadeia. O id é DERIVADO da missão e da chave, então
  // reaplicar recalcula e a divergência aparece.
  //
  // Aceitar deixaria os desfechos apontando para uma tentativa que não existe:
  // o journal teria `succeeded` para um `attemptId` sem intent correspondente, e
  // a auditoria leria sucesso onde não houve trabalho.
  const { j } = comIntent()
  const forjado = forjarComCadeia({ ...j.events[0], attemptId: "0".repeat(32) })

  assert.equal(forjado.eventId, idDoEvento(forjado), "pré-condição: a cadeia do forjado bate")
  assert.throws(() => replayDoJournal({ missionId: "m1", events: [forjado] }),
    /`attemptId` divergente no replay/,
    "o id declarado tem que bater com o id que o CONTEÚDO produz")
})

test("replay recusa evento que não é registro", () => {
  assert.throws(() => replayDoJournal({ missionId: "m1", events: [null] }),
    /tipo desconhecido|não confere/,
    "evento que não é registro nunca é reaplicado")
})

test("MUTAÇÃO: sem as recusas do replay, cadeia refeita passaria por journal legítimo", () => {
  // O mutante: aceitar o evento forjado e seguir. O journal reconstruído teria
  // hashes consistentes e conteúdo adulterado — indistinguível de um legítimo
  // para qualquer leitor posterior. O replay é a ÚLTIMA porta antes disso.
  const { j } = comIntent()
  const legitimo = replayDoJournal({ missionId: "m1", events: [...j.events] })
  assert.equal(legitimo.journal.headHash, j.headHash,
    "pré-condição: a cadeia legítima replica sem reclamar")

  const forjado = forjarComCadeia({ ...j.events[0], type: "inventado" })
  let recusou = false
  try { replayDoJournal({ missionId: "m1", events: [forjado] }) } catch { recusou = true }
  assert.equal(recusou, true, "o forjado PRECISA ser recusado, e o legítimo aceito")
})

/**
 * PROJETAR CHECKPOINT SOBRE UM JOURNAL SEM MISSÃO.
 *
 * A âncora do checkpoint é `missionId` + `journalSeq` + `journalHash`. Sem
 * missão, o checkpoint afirmaria um estado sem dizer de QUAL ledger — e um
 * checkpoint assim não pode ser conferido contra nada depois.
 *
 * CLASSIFICAÇÃO: recusa de segurança.
 */
test("projetar checkpoint exige journal COM missão — âncora sem ledger não confere nada", () => {
  for (const semMissao of [null, undefined, {}, { nextSeq: 1, headHash: "x" }, { missionId: "" }]) {
    assert.throws(() => projetarCheckpoint(semMissao, {}), /journal ausente ou sem missão/,
      `${JSON.stringify(semMissao)} não pode produzir checkpoint`)
  }
})

/**
 * A PÓS-CONDIÇÃO do replay, exercitada diretamente.
 *
 * Ela é inalcançável pelo caminho público — cada evento é reaplicado pelo append
 * normal, que mantém a cadeia por construção. Isso não a torna dispensável: ela
 * protege contra mudança futura em `aplicarEvento`, `reaplicarIntent` ou
 * `anexar` que quebre a cadeia, e apagar trocaria garantia por silêncio.
 *
 * CLASSIFICAÇÃO: defesa em profundidade, tornada testável por refatoração.
 */
test("a pós-condição do replay RECUSA journal inconsistente, e devolve o íntegro", () => {
  const { j } = comIntent()
  assert.equal(exigirIntegro(j), j, "journal íntegro atravessa sem cópia nem alteração")

  const truncado = { ...j, nextSeq: 99 }
  assert.throws(() => exigirIntegro(truncado), /replay produziu journal inconsistente/,
    "topo que não bate com os eventos é inconsistência, e precisa parar o replay")

  assert.throws(() => exigirIntegro(null), /replay produziu journal inconsistente/)
})
