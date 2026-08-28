/**
 * ADJUDICAÇÃO E PROMOÇÃO (S54.4e, parte 2).
 *
 * ═══ PROMOVER É DECISÃO, NUNCA CONSEQUÊNCIA ═══
 *
 * Teste verde não promove. Score melhor não promove. Gate passando não promove.
 * Promover é alguém com AUTORIDADE dizendo "incorpore isto", e o resto é
 * evidência para essa pessoa decidir.
 *
 * A tentação é concreta e é por isso que a separação é estrutural: quando a
 * comparação diz `improved` e o pipeline está verde, escrever
 * `if (improved) promover()` parece só economizar um passo. Seria o passo em que
 * um humano olha.
 *
 * ═══ TRÊS ESTADOS QUE NÃO SE IMPLICAM ═══
 *
 *   improved   — a COMPARAÇÃO demonstrou melhora. Fato sobre métricas.
 *   promoted   — a AUTORIDADE aprovou incorporar. Fato sobre decisão.
 *   delivered  — a mudança foi materialmente aplicada. Fato sobre o mundo.
 *
 * `improved` não implica `promoted`; `promoted` não implica `delivered`. Cada
 * seta exige um ato próprio, e `delivered` exige RECIBO próprio — porque
 * "decidimos incorporar" e "está aplicado" são afirmações diferentes, e
 * confundi-las é como um changelog vira ficção.
 *
 * APLICAR AO WORKSPACE ESTÁ FORA DESTA FATIA. `aplicarPromocao` é proibida na
 * fronteira: decidir é uma coisa, mexer na árvore é outra, e a segunda é efeito
 * que exige autorização própria.
 */

import { naoEhObjeto } from "../meta/schema-rules.js"
import { autorizacaoDaLease } from "./lease.js"
import { permiteAvancar } from "./drift.js"

export const PROMOTION_SCHEMA = "gstack.mission-promotion.v1"

/**
 * Os estados de um candidato. FECHADO.
 *
 * `stale` e `superseded` são distintos: o primeiro é evidência velha demais para
 * valer; o segundo é um candidato que perdeu a vez para outro. Colapsá-los
 * mandaria reavaliar quando o certo é descartar, e vice-versa.
 */
export const ESTADOS_DA_PROMOCAO = Object.freeze([
  "improved", "promoted", "delivered", "rejected", "inconclusive", "stale", "superseded",
])

/** Quem PODE promover. FECHADO — e `scorer` não está aqui, de propósito. */
export const AUTORIDADES_DE_PROMOCAO = Object.freeze(["human", "delegated"])

/** O que uma promoção precisa citar. Ausência de qualquer um reprova. */
export const CAMPOS_DA_PROMOCAO = Object.freeze([
  "missionId", "candidateId", "baselineId", "evidencePackId",
  "scorerId", "scorerVersion", "sourceCommit", "snapshotHash", "graphHash", "journalHeadHash",
])

// ── Adjudicação: julgar evidência ──────────────────────────────────────────

/**
 * Julga a evidência e devolve `improved`, `rejected`, `inconclusive` ou `stale`.
 *
 * NÃO PROMOVE. Este é o passo do scorer, e o scorer não tem autoridade — ele
 * mede. Quem promove é `registrarPromocao`, com uma autoridade humana.
 */
export function adjudicarPromocao({ evidencia, drift, contrato = {} } = {}) {
  const impedimento = IMPEDIMENTOS_DA_ADJUDICACAO.find((r) => r.quando(evidencia, drift, contrato))
  if (impedimento) return veredito(impedimento.estado, impedimento.motivo(evidencia, drift))

  const bloqueantes = regressoesBloqueantes(evidencia, contrato)
  if (bloqueantes.length > 0) {
    return veredito("rejected", `regressão bloqueante: ${bloqueantes.join(", ")} — melhora média não compensa`)
  }
  return melhorouDeVerdade(evidencia, contrato)
    ? veredito("improved", `melhora em ${dimensoesMelhores(evidencia).join(", ")}`)
    : veredito("rejected", "sem melhora demonstrada")
}

const IMPEDIMENTOS_DA_ADJUDICACAO = Object.freeze([
  { quando: (e) => naoEhObjeto(e), estado: "inconclusive", motivo: () => "evidência ausente" },
  {
    quando: (e, d) => !permiteAvancar(d),
    estado: "inconclusive",
    motivo: (e, d) => `drift bloqueia: ${(d && d.reason) || "sem verificação de drift"}`,
  },
  { quando: (e) => e.stale === true, estado: "stale", motivo: () => "evidence pack marcado como stale" },
  {
    quando: (e) => e.supersededBy !== undefined && e.supersededBy !== null,
    estado: "superseded",
    motivo: (e) => `candidato superado por \`${e.supersededBy}\``,
  },
  {
    quando: (e) => e.complete !== true,
    estado: "inconclusive",
    motivo: () => "evidence pack incompleto — evidência parcial não é conclusão",
  },
  {
    quando: (e) => e.gradeable === false,
    estado: "inconclusive",
    motivo: () => "resultado ungradeable: o scorer não conseguiu julgar",
  },
  {
    quando: (e) => e.conflicting === true,
    estado: "inconclusive",
    motivo: () => "métricas conflitantes — reduzir a um número esconderia o conflito",
  },
  {
    // O holdout é a única evidência que vale, e vale porque o candidato não o
    // viu. Se ele foi lido antes da avaliação autorizada, deixou de ser holdout.
    quando: (e) => e.holdoutAcessadoAntes === true,
    estado: "rejected",
    motivo: () => "holdout acessado antes da avaliação — deixou de ser holdout",
  },
  {
    quando: (e, d, c) => c.exigeContratoComum === true && e.mesmoContrato !== true,
    estado: "inconclusive",
    motivo: () => "champion e challenger não compartilham contrato, corpus ou orçamento comparável",
  },
])

/**
 * As métricas NÃO são reduzidas a um número.
 *
 * Uma média esconderia a regressão que importa: segurança piorou 40% e
 * velocidade melhorou 45% dá "melhorou", e é falso no único sentido que conta.
 * Cada dimensão é julgada por si.
 */
const dimensoesMelhores = (e) => Object.entries(e.metrics || {})
  .filter(([, m]) => Number(m.candidate) > Number(m.baseline)).map(([nome]) => nome)

const melhorouDeVerdade = (e, contrato) => {
  const exigidas = contrato.dimensoesExigidas || Object.keys(e.metrics || {})
  const melhores = new Set(dimensoesMelhores(e))
  return exigidas.length > 0 && exigidas.every((d) => melhores.has(d))
}

/**
 * Regressão em segurança, contrato ou gate bloqueante NUNCA é compensada.
 *
 * Estas dimensões não entram na média porque não são dimensão de qualidade: são
 * porta. Uma porta que fecha não abre porque outra coisa melhorou.
 */
export const DIMENSOES_BLOQUEANTES = Object.freeze(["security", "contract", "gate"])

const regressoesBloqueantes = (e, contrato) => {
  const bloqueantes = contrato.dimensoesBloqueantes || DIMENSOES_BLOQUEANTES
  return Object.entries(e.metrics || {})
    .filter(([nome, m]) => bloqueantes.includes(nome) && Number(m.candidate) < Number(m.baseline))
    .map(([nome]) => nome)
}

const veredito = (state, reason) => Object.freeze({ schemaVersion: PROMOTION_SCHEMA, state, reason })

// ── Promoção: a decisão de uma autoridade ──────────────────────────────────

/**
 * Registra a decisão de PROMOVER. Append-only no journal.
 *
 * Exige autoridade HUMANA ou explicitamente delegada, lease válida com escopo
 * exato, e um veredito `improved` já adjudicado. O scorer não passa por aqui: a
 * lista de autoridades não o contém, e é essa ausência que impede "medi, logo
 * aprovo".
 *
 * O `appender` é injetado — este módulo decide, e quem grava é o journal. Sem a
 * injeção, `promotion.js` importaria o journal e passaria a poder gravar
 * qualquer coisa; com ela, o que ele pode fazer é devolver um evento.
 */
export function registrarPromocao({ decisao, adjudicacao, lease, drift, agora, appender } = {}) {
  const recusa = recusaDaPromocao({ decisao, adjudicacao, lease, drift, agora })
  if (recusa) return Object.freeze({ state: "rejected", reason: recusa, event: null })

  const evento = Object.freeze({
    type: "promotion_decided",
    state: "promoted",
    ...Object.fromEntries(CAMPOS_DA_PROMOCAO.map((c) => [c, decisao[c]])),
    actor: decisao.actor,
    authority: decisao.authority,
    scope: Object.freeze({ ...decisao.scope }),
    reason: decisao.reason,
    adjudication: Object.freeze({ state: adjudicacao.state, reason: adjudicacao.reason }),
    at: agora,
  })
  return Object.freeze({ state: "promoted", reason: null, event: appender ? appender(evento) : evento })
}

const RECUSAS_DA_PROMOCAO = Object.freeze([
  { quando: (c) => naoEhObjeto(c.decisao), motivo: () => "decisão ausente" },
  { quando: (c) => naoEhObjeto(c.adjudicacao), motivo: () => "sem adjudicação — promover sem julgar a evidência é assinar em branco" },
  {
    quando: (c) => c.adjudicacao.state !== "improved",
    motivo: (c) => `adjudicação diz \`${c.adjudicacao.state}\`: só \`improved\` pode ser promovido`,
  },
  {
    quando: (c) => !AUTORIDADES_DE_PROMOCAO.includes(c.decisao.authority),
    motivo: (c) => `autoridade \`${c.decisao.authority}\` não promove — scorer mede, humano decide`,
  },
  { quando: (c) => !c.decisao.actor, motivo: () => "sem `actor`: uma decisão sem autor não presta contas" },
  { quando: (c) => !c.decisao.reason, motivo: () => "sem `reason`: promoção sem motivo é decisão que ninguém pode revisar" },
  { quando: (c) => naoEhObjeto(c.decisao.scope), motivo: () => "sem `scope` exato" },
  {
    quando: (c) => camposAusentes(c.decisao).length > 0,
    motivo: (c) => `faltam âncoras: ${camposAusentes(c.decisao).join(", ")}`,
  },
  { quando: (c) => !c.agora, motivo: () => "sem relógio: `agora` é injetado, nunca lido do processo" },
  { quando: (c) => !permiteAvancar(c.drift), motivo: (c) => `drift bloqueia a promoção: ${(c.drift && c.drift.reason) || "sem verificação"}` },
  { quando: (c) => naoEhObjeto(c.lease), motivo: () => "lease ausente" },
  {
    quando: (c) => naoEhObjeto(c.lease) === false && naoAutorizada(c),
    motivo: (c) => `lease: ${autorizacaoDaLease(c.lease, acaoDePromocao(c.decisao), { agora: c.agora }).reason}`,
  },
])

const camposAusentes = (d) => CAMPOS_DA_PROMOCAO.filter((c) => d[c] === undefined || d[c] === null)

/** As dimensões de escopo que a lease do §25.1 cobre. */
const DIMENSOES_DE_ESCOPO = Object.freeze(["paths", "tools", "commands", "externalEffects"])

/**
 * Dimensão ausente vira lista VAZIA — e vazia não cobre nada (fail-closed).
 *
 * `decisao.scope` SEM fallback: `recusaDaPromocao` recusa antes com
 * "sem `scope` exato" (`naoEhObjeto(c.decisao.scope)`), então esta função só roda
 * com escopo presente. O `|| {}` era inalcançável, e um ramo inalcançável aqui
 * sugeriria que promoção sem escopo chega a ser avaliada — e ela não chega.
 *
 * O fail-closed que IMPORTA continua no `escopo[d] || []`: escopo presente com
 * `tools` omitido não pode significar "todas as ferramentas".
 */
function acaoDePromocao(decisao) {
  const escopo = decisao.scope
  const listas = Object.fromEntries(DIMENSOES_DE_ESCOPO.map((d) => [d, [...(escopo[d] || [])]]))
  return { ...listas, network: escopo.network === true }
}

const naoAutorizada = (c) =>
  autorizacaoDaLease(c.lease, acaoDePromocao(c.decisao), { agora: c.agora }).authorized === false

function recusaDaPromocao(ctx) {
  const achado = RECUSAS_DA_PROMOCAO.find((r) => r.quando(ctx))
  return achado ? achado.motivo(ctx) : null
}

// ── Revogação: append-only, nunca apaga ────────────────────────────────────

/**
 * Revoga uma promoção. APPEND-ONLY: a decisão anterior continua no ledger.
 *
 * Apagar a promoção revogada deixaria o histórico contando que ela nunca
 * existiu — e a pergunta "por que isto foi incorporado e depois tirado?" ficaria
 * sem resposta justamente quando ela importa.
 */
const IMPEDIMENTOS_DA_REVOGACAO = Object.freeze([
  { quando: (r) => !r.promotionEventId, motivo: () => "revogação sem a promoção que ela revoga" },
  { quando: (r) => !AUTORIDADES_DE_PROMOCAO.includes(r.authority), motivo: (r) => `autoridade \`${r.authority}\` não revoga` },
  { quando: (r) => !r.reason, motivo: () => "revogação sem motivo" },
  { quando: (r) => !r.agora, motivo: () => "revogação sem relógio injetado" },
])

export function revogarPromocao({ promotionEventId, actor, authority, reason, agora, appender } = {}) {
  const impedimento = IMPEDIMENTOS_DA_REVOGACAO.find((r) => r.quando({ promotionEventId, authority, reason, agora }))
  if (impedimento) throw new Error(impedimento.motivo({ promotionEventId, authority, reason, agora }))

  const evento = Object.freeze({ type: "promotion_revoked", promotionEventId, actor, authority, reason, at: agora })
  return appender ? appender(evento) : evento
}

// ── O estado, pela dobra dos eventos ───────────────────────────────────────

/**
 * O estado de promoção de cada candidato, a partir dos eventos.
 *
 * `delivered` NUNCA sai daqui por inferência: ele exige um evento próprio, com
 * recibo. Derivá-lo de `promoted` afirmaria que a mudança está no mundo porque
 * alguém decidiu que deveria estar.
 */
export function estadoDaPromocao(eventos = []) {
  const decisoes = eventos.filter((e) => !naoEhObjeto(e) && e.type === "promotion_decided")
  const revogadas = new Set(eventos.filter((e) => !naoEhObjeto(e) && e.type === "promotion_revoked")
    .map((e) => e.promotionEventId))
  const entregues = new Set(eventos.filter((e) => !naoEhObjeto(e) && e.type === "promotion_delivered")
    .map((e) => e.promotionEventId))

  return Object.freeze({
    schemaVersion: PROMOTION_SCHEMA,
    promoted: Object.freeze(decisoes.filter((d) => !revogadas.has(d.eventId)).map((d) => d.candidateId)),
    revoked: Object.freeze(decisoes.filter((d) => revogadas.has(d.eventId)).map((d) => d.candidateId)),
    delivered: Object.freeze(decisoes.filter((d) => entregues.has(d.eventId)).map((d) => d.candidateId)),
    // O histórico INTEIRO, inclusive o revogado. Revogar não apaga.
    history: Object.freeze(decisoes.map((d) => ({
      candidateId: d.candidateId, actor: d.actor, authority: d.authority, at: d.at,
      revoked: revogadas.has(d.eventId), delivered: entregues.has(d.eventId),
    }))),
  })
}
