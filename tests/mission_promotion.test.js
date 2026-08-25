import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
  adjudicarPromocao, registrarPromocao, revogarPromocao, estadoDaPromocao,
  ESTADOS_DA_PROMOCAO, AUTORIDADES_DE_PROMOCAO, CAMPOS_DA_PROMOCAO, DIMENSOES_BLOQUEANTES,
} from "../src/mission/promotion.js"
import { avaliarDrift } from "../src/mission/drift.js"
import { emitirLease, revogarLease } from "../src/mission/lease.js"

/**
 * PRD54 S54.4e parte 2 — adjudicação e promoção.
 *
 * PROMOVER É DECISÃO, NUNCA CONSEQUÊNCIA. Teste verde não promove, score melhor
 * não promove, gate passando não promove. A tentação é concreta: quando a
 * comparação diz `improved` e o pipeline está verde, escrever
 * `if (improved) promover()` parece só economizar um passo — o passo em que um
 * humano olha.
 */

const T = "2026-08-21T12:00:00.000Z"
const EXPIRA = "2026-08-21T13:00:00.000Z"

const FIX = Object.freeze({
  sourceCommit: "a".repeat(40), workspaceSnapshotHash: "b".repeat(64),
  graphHash: "g1", journalHeadHash: "h1", config: "c1", schemas: "s1",
})

const driftLimpo = () => avaliarDrift({ fixado: FIX, observado: { ...FIX, changes: [] } })
const driftSujo = (extra = {}) => avaliarDrift({ fixado: FIX, observado: { ...FIX, changes: [], ...extra } })

const evidencia = (extra = {}) => ({
  complete: true, gradeable: true, metrics: { quality: { baseline: 1, candidate: 2 } }, ...extra,
})

const lease = (extra = {}) => emitirLease({
  missionId: "m1", authority: { kind: "human", id: "lucas" },
  boundary: { planHash: "p", scopeHash: "s", policyHash: "pol", worktreeId: "w" },
  scope: { paths: ["src/"], tools: [], commands: [], externalEffects: [] },
  budget: {}, expiresAt: EXPIRA, agora: T, ...extra,
})

const decisao = (extra = {}) => ({
  missionId: "m1", candidateId: "c1", baselineId: "b1", evidencePackId: "ep1",
  scorerId: "sc", scorerVersion: "1.0",
  sourceCommit: FIX.sourceCommit, snapshotHash: FIX.workspaceSnapshotHash,
  graphHash: "g1", journalHeadHash: "h1",
  actor: "lucas", authority: "human", scope: { paths: ["src/"] }, reason: "melhora real",
  ...extra,
})

const improved = () => adjudicarPromocao({ evidencia: evidencia(), drift: driftLimpo() })
const promover = (extra = {}) => registrarPromocao({
  decisao: decisao(), adjudicacao: improved(), lease: lease(), drift: driftLimpo(), agora: T, ...extra,
})

// ── Os estados não se implicam ─────────────────────────────────────────────

test("o vocabulário separa os sete estados, e `stale` não é `superseded`", () => {
  assert.deepEqual([...ESTADOS_DA_PROMOCAO],
    ["improved", "promoted", "delivered", "rejected", "inconclusive", "stale", "superseded"])
})

/**
 * `improved` É FATO SOBRE MÉTRICAS; `promoted` é fato sobre DECISÃO. A
 * adjudicação nunca devolve `promoted` — ela não tem como.
 */
test("CONTROLE: `improved` NÃO é `promoted` — a adjudicação não promove", () => {
  const a = improved()
  assert.equal(a.state, "improved")
  assert.notEqual(a.state, "promoted")
  assert.equal(Object.keys(a).includes("event"), false, "a adjudicação não produz evento de promoção")
})

test("CONTROLE: `promoted` NÃO é `delivered` — entregue exige evento e recibo próprios", () => {
  const p = promover()
  assert.equal(p.state, "promoted")

  const evento = { ...p.event, eventId: "e1" }
  const so = estadoDaPromocao([evento])
  assert.deepEqual([...so.promoted], ["c1"])
  assert.deepEqual([...so.delivered], [], "promover não coloca a mudança no mundo")

  const comEntrega = estadoDaPromocao([evento, { type: "promotion_delivered", promotionEventId: "e1" }])
  assert.deepEqual([...comEntrega.delivered], ["c1"], "`delivered` só existe com evento próprio")
})

// ── Só autoridade promove ──────────────────────────────────────────────────

/**
 * O SCORER MEDE; O HUMANO DECIDE. A lista de autoridades não contém `scorer`, e
 * é essa ausência que impede "medi, logo aprovo".
 */
test("CONTROLE NEGATIVO: o scorer NÃO promove", () => {
  assert.deepEqual([...AUTORIDADES_DE_PROMOCAO], ["human", "delegated"])
  assert.equal(AUTORIDADES_DE_PROMOCAO.includes("scorer"), false)

  const r = promover({ decisao: decisao({ authority: "scorer" }) })
  assert.equal(r.state, "rejected")
  assert.match(r.reason, /scorer mede, humano decide/)
  assert.equal(r.event, null)
})

test("CONTROLE NEGATIVO: só `improved` pode ser promovido", () => {
  for (const estado of ["rejected", "inconclusive", "stale", "superseded"]) {
    const r = promover({ adjudicacao: { state: estado, reason: "x" } })
    assert.equal(r.state, "rejected", `\`${estado}\` foi promovido`)
    assert.match(r.reason, /só `improved` pode ser promovido/)
  }
  assert.match(promover({ adjudicacao: null }).reason, /promover sem julgar a evidência é assinar em branco/)
})

test("a decisão registra actor, authority, scope, instante ISO e reason", () => {
  const e = promover().event
  assert.equal(e.actor, "lucas")
  assert.equal(e.authority, "human")
  assert.deepEqual(e.scope.paths, ["src/"])
  assert.equal(e.at, T)
  assert.equal(e.reason, "melhora real")
  assert.equal(e.adjudication.state, "improved", "a promoção carrega o julgamento que a sustenta")
})

test("CONTROLE NEGATIVO: decisão sem actor, reason, scope ou relógio é recusada", () => {
  assert.match(promover({ decisao: decisao({ actor: null }) }).reason, /não presta contas/)
  assert.match(promover({ decisao: decisao({ reason: null }) }).reason, /ninguém pode revisar/)
  assert.match(promover({ decisao: decisao({ scope: null }) }).reason, /`scope` exato/)
  assert.match(promover({ agora: null }).reason, /relógio/)
})

/** Toda âncora é exigida: uma promoção que não diz de QUE árvore fala não vale. */
test("CONTROLE NEGATIVO: cada âncora ausente é NOMEADA na recusa", () => {
  for (const campo of CAMPOS_DA_PROMOCAO) {
    const r = promover({ decisao: decisao({ [campo]: null }) })
    assert.equal(r.state, "rejected", `\`${campo}\` ausente passou`)
    assert.ok(r.reason.includes(campo), `a recusa não nomeia \`${campo}\`: ${r.reason}`)
  }
})

// ── A lease governa a promoção ─────────────────────────────────────────────

test("CONTROLE NEGATIVO: lease expirada, revogada ou de outra missão bloqueia", () => {
  assert.match(promover({ agora: "2026-08-21T23:00:00.000Z" }).reason, /lease_expirada|drift|relógio/)
  assert.match(promover({ lease: revogarLease(lease(), { motivo: "x", agora: T }) }).reason, /lease_revogada/)
  assert.match(promover({ decisao: decisao({ scope: { paths: ["fora/"] } }) }).reason, /fora_do_escopo/)
  assert.match(promover({ lease: null }).reason, /lease ausente/)
})

// ── Drift bloqueia adjudicação e promoção ──────────────────────────────────

/**
 * O drift é reverificado NA PROMOÇÃO, e não só no começo do run — é a resposta
 * ao TOCTOU que o detector declara. Workspace alterado depois da avaliação
 * bloqueia.
 */
test("workspace alterado DEPOIS da avaliação bloqueia adjudicação e promoção", () => {
  const sujo = driftSujo({ changes: [{ path: "src/a.js", kind: "modified" }] })

  const a = adjudicarPromocao({ evidencia: evidencia(), drift: sujo })
  assert.equal(a.state, "inconclusive")
  assert.match(a.reason, /drift bloqueia/)

  const p = promover({ drift: sujo })
  assert.equal(p.state, "rejected")
  assert.match(p.reason, /drift bloqueia a promoção/)
})

test("commit ou snapshot DIVERGENTE bloqueia", () => {
  for (const d of ["sourceCommit", "workspaceSnapshotHash", "graphHash", "journalHeadHash"]) {
    const sujo = avaliarDrift({ fixado: FIX, observado: { ...FIX, [d]: "outro", changes: [] } })
    assert.equal(promover({ drift: sujo }).state, "rejected", `${d} divergente promoveu`)
  }
})

test("arquivo novo, removido, renomeado e symlink bloqueiam a promoção", () => {
  for (const kind of ["added", "removed", "renamed", "symlink"]) {
    const sujo = driftSujo({ changes: [{ path: "src/x", kind }] })
    assert.equal(promover({ drift: sujo }).state, "rejected", `\`${kind}\` promoveu`)
  }
})

test("EOL sem drift semântico promove SÓ quando o contrato autoriza", () => {
  const eol = [{ path: "src/a.js", kind: "eol" }]
  const semContrato = avaliarDrift({ fixado: FIX, observado: { ...FIX, changes: eol } })
  assert.equal(promover({ drift: semContrato }).state, "rejected")

  const comContrato = avaliarDrift({ fixado: FIX, observado: { ...FIX, changes: eol }, contrato: { toleraEol: true } })
  assert.equal(promover({ drift: comContrato }).state, "promoted")
})

test("CONTROLE NEGATIVO: sem verificação de drift, NÃO promove", () => {
  assert.match(promover({ drift: null }).reason, /sem verificação/)
})

// ── Evidência: stale, incompleta, conflitante, ungradeable ─────────────────

test("evidence pack stale, incompleto, conflitante ou ungradeable BLOQUEIA", () => {
  const casos = [
    [{ stale: true }, "stale"],
    [{ complete: false }, "inconclusive"],
    [{ conflicting: true }, "inconclusive"],
    [{ gradeable: false }, "inconclusive"],
    [{ supersededBy: "c2" }, "superseded"],
  ]
  for (const [extra, esperado] of casos) {
    const a = adjudicarPromocao({ evidencia: evidencia(extra), drift: driftLimpo() })
    assert.equal(a.state, esperado, `${JSON.stringify(extra)} deu ${a.state}`)
    assert.equal(promover({ adjudicacao: a }).state, "rejected")
  }
  assert.equal(adjudicarPromocao({ evidencia: null, drift: driftLimpo() }).state, "inconclusive")
})

/**
 * O HOLDOUT VALE PORQUE O CANDIDATO NÃO O VIU. Lido antes da avaliação
 * autorizada, ele deixa de ser holdout — e o número que sai dele deixa de medir
 * generalização.
 */
test("CONTROLE NEGATIVO: holdout acessado antes da avaliação REJEITA", () => {
  const a = adjudicarPromocao({ evidencia: evidencia({ holdoutAcessadoAntes: true }), drift: driftLimpo() })
  assert.equal(a.state, "rejected")
  assert.match(a.reason, /deixou de ser holdout/)
})

test("champion e challenger precisam compartilhar contrato quando o contrato exige", () => {
  const a = adjudicarPromocao({
    evidencia: evidencia({ mesmoContrato: false }), drift: driftLimpo(), contrato: { exigeContratoComum: true },
  })
  assert.equal(a.state, "inconclusive")
  assert.match(a.reason, /corpus ou orçamento comparável/)
})

// ── Métricas: sem redução silenciosa ───────────────────────────────────────

/**
 * REGRESSÃO BLOQUEANTE NÃO É COMPENSADA. Segurança piorou 40% e velocidade
 * melhorou 45% dá "melhorou" numa média — e é falso no único sentido que conta.
 * Estas dimensões não são qualidade: são porta.
 */
test("CONTROLE NEGATIVO: regressão bloqueante mascarada por score agregado é REJEITADA", () => {
  assert.deepEqual([...DIMENSOES_BLOQUEANTES], ["security", "contract", "gate"])
  for (const dim of DIMENSOES_BLOQUEANTES) {
    const a = adjudicarPromocao({
      evidencia: evidencia({ metrics: { quality: { baseline: 1, candidate: 99 }, [dim]: { baseline: 5, candidate: 2 } } }),
      drift: driftLimpo(),
    })
    assert.equal(a.state, "rejected", `regressão em \`${dim}\` foi compensada pela média`)
    assert.match(a.reason, /melhora média não compensa/)
  }
})

test("melhora em UMA dimensão não basta quando o contrato exige várias", () => {
  const metrics = { quality: { baseline: 1, candidate: 2 }, speed: { baseline: 5, candidate: 5 } }
  const a = adjudicarPromocao({ evidencia: evidencia({ metrics }), drift: driftLimpo() })
  assert.equal(a.state, "rejected", "`speed` não melhorou, e as métricas não são somadas")
})

// ── Append-only e revogação ────────────────────────────────────────────────

/**
 * REVOGAR NÃO APAGA. Apagar deixaria o histórico contando que a promoção nunca
 * existiu — e a pergunta "por que isto foi incorporado e depois tirado?" ficaria
 * sem resposta justamente quando ela importa.
 */
test("revogar é APPEND-ONLY: o histórico preserva a promoção revogada", () => {
  const evento = { ...promover().event, eventId: "e1" }
  const revogacao = revogarPromocao({
    promotionEventId: "e1", actor: "lucas", authority: "human", reason: "regressão em produção", agora: T,
  })

  const estado = estadoDaPromocao([evento, revogacao])
  assert.deepEqual([...estado.promoted], [], "deixou de valer")
  assert.deepEqual([...estado.revoked], ["c1"])
  assert.equal(estado.history.length, 1, "e continua no histórico")
  assert.equal(estado.history[0].revoked, true)
  assert.equal(estado.history[0].actor, "lucas")
})

test("CONTROLE NEGATIVO: revogação sem alvo, autoridade, motivo ou relógio é recusada", () => {
  const base = { promotionEventId: "e1", actor: "lucas", authority: "human", reason: "x", agora: T }
  assert.throws(() => revogarPromocao({ ...base, promotionEventId: null }), /a promoção que ela revoga/)
  assert.throws(() => revogarPromocao({ ...base, authority: "scorer" }), /não revoga/)
  assert.throws(() => revogarPromocao({ ...base, reason: null }), /sem motivo/)
  assert.throws(() => revogarPromocao({ ...base, agora: null }), /relógio/)
})

test("o `appender` é INJETADO — este módulo decide, o journal grava", () => {
  const gravados = []
  const appender = (e) => { gravados.push(e); return { ...e, eventId: `e${gravados.length}` } }
  const r = promover({ appender })
  assert.equal(gravados.length, 1)
  assert.equal(r.event.eventId, "e1")
  assert.equal(gravados[0].type, "promotion_decided")
})

// ── Replay e fronteira ─────────────────────────────────────────────────────

test("REPLAY reproduz o mesmo estado decisório, sem executar nada", () => {
  const eventos = [
    { ...promover().event, eventId: "e1" },
    { type: "promotion_revoked", promotionEventId: "e1", actor: "lucas", authority: "human", reason: "r", at: T },
  ]
  assert.deepEqual(JSON.parse(JSON.stringify(estadoDaPromocao(eventos))),
    JSON.parse(JSON.stringify(estadoDaPromocao(eventos))))
})

test("evento malformado no histórico não derruba nem inventa estado", () => {
  const estado = estadoDaPromocao([null, "lixo", { type: "outro" }, { ...promover().event, eventId: "e1" }])
  assert.deepEqual([...estado.promoted], ["c1"])
})

/** O módulo DECIDE e não aplica: aplicar ao workspace é efeito de outra fatia. */
test("o módulo NÃO aplica, NÃO publica e NÃO toca disco", () => {
  const fonte = readFileSync(path.join(import.meta.dirname, "..", "src", "mission", "promotion.js"), "utf-8")
  const codigo = fonte.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")

  for (const proibido of ["child_process", "spawn(", "execFile", "writeFileSync", "readFileSync", "rmSync"]) {
    assert.equal(codigo.includes(proibido), false, `\`${proibido}\`: decidir é uma coisa, mexer na árvore é outra`)
  }
  assert.equal(/Date\.now\(\)|new Date\(/.test(codigo), false, "o instante é injetado")
  assert.equal(/if\s*\([^)]*improved[^)]*\)\s*\{?\s*registrarPromocao/.test(codigo), false,
    "promover como consequência de `improved` seria pular o passo em que um humano olha")
})
