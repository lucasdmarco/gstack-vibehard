/**
 * APPROVAL LEASE — a permissão que uma missão carrega (PRD54 S54.4b).
 *
 * O §25.1 do PRD52 já define o que uma lease PRECISA ser: campos obrigatórios,
 * fronteira por hashes, cobertura fail-closed e validade. Este módulo não
 * redefine nada disso — importa `problemasDaLease`, `acaoCobertaPelaLease` e
 * `leaseAindaVale` e constrói o comportamento OPERACIONAL em cima. Duas cópias
 * do mesmo contrato começam iguais e divergem em silêncio.
 *
 * O QUE ESTE MÓDULO ACRESCENTA, e por quê:
 *
 *   AUTORIDADE. A lease do §25 diz o que está aprovado; não diz QUEM aprovou.
 *   Sem isso, revogar é impossível de auditar — não se sabe de quem era a
 *   permissão que acabou de ser retirada.
 *
 *   REVOGAÇÃO EXPLÍCITA. Uma lease revogada não some: ela carrega a revogação,
 *   com hora e motivo. Apagar a lease deixaria a missão sem explicação para o
 *   bloqueio, e "negado sem motivo" é o pior diagnóstico possível.
 *
 *   RENOVAÇÃO COM LINHAGEM. Renovar NUNCA prolonga a lease anterior — cria uma
 *   NOVA, com `leaseId` novo, apontando para a antiga. Prolongar em silêncio
 *   transformaria uma aprovação de dez minutos numa aprovação eterna, sem que
 *   ninguém tivesse aprovado isso.
 *
 *   BUDGET CUMULATIVO E MONOTÔNICO, QUE ATRAVESSA A RENOVAÇÃO. Este é o ponto
 *   mais fácil de errar: se a renovação zerasse o consumo, renovar seria uma
 *   forma de conceder budget novo sem pedir. O consumo é herdado, e só cresce.
 *
 * NENHUMA AUTORIZAÇÃO IMPLÍCITA. Toda porta de decisão é fail-closed: ausência
 * de lease, ausência de campo, relógio indisponível, ação de forma desconhecida
 * — tudo NEGA. Uma permissão que se concede por omissão não é permissão.
 */

import { randomUUID } from "node:crypto"
import {
  APPROVAL_LEASE_SCHEMA, LEASE_BOUNDARY_FIELDS,
  acaoCobertaPelaLease, leaseAindaVale, problemasDaLease,
} from "../meta/mission-schemas.js"
import { naoEhObjeto } from "../meta/schema-rules.js"

export const LEASE_OPERACIONAL_SCHEMA = "gstack.mission-lease.v1"

/** As dimensões de budget. FECHADA: budget de espécie nova entra por decisão. */
export const DIMENSOES_DE_BUDGET = Object.freeze(["tokens", "seconds", "actions"])

/** Os motivos pelos quais uma autorização é NEGADA. Vocabulário fechado. */
export const MOTIVOS_DE_NEGACAO = Object.freeze([
  "lease_ausente", "lease_invalida", "lease_revogada", "lease_expirada",
  "fora_do_escopo", "budget_estourado", "acao_ausente", "relogio_ausente",
])

// ── Emissão ─────────────────────────────────────────────────────────────────

/**
 * Emite uma lease para uma missão.
 *
 * `agora` e `expiresAt` entram de fora. O relógio é injetável porque uma
 * expiração que depende do relógio do processo é impossível de testar sem
 * esperar — e o que não se testa sem esperar não se testa.
 */
export function emitirLease({ missionId, authority, boundary, scope, budget, expiresAt, agora = null, leaseId = null } = {}) {
  const problema = problemaDaEmissao({ missionId, authority, boundary, expiresAt })
  if (problema) throw new Error(`lease não pode ser emitida: ${problema}`)

  const lease = {
    schemaVersion: LEASE_OPERACIONAL_SCHEMA,
    leaseSchema: APPROVAL_LEASE_SCHEMA,
    leaseId: leaseId || randomUUID(),
    missionId,
    ...fronteiraDe(boundary),
    ...escopoDe(scope),
    budget: budgetInicial(budget),
    expiresAt,
    issuedAt: agora || new Date().toISOString(),
    authority: Object.freeze({ ...authority }),
    revocation: null,
    // Linhagem VAZIA na emissão. Ela só cresce por renovação, e é o que
    // distingue uma lease nova de uma prorrogação disfarçada.
    lineage: Object.freeze([]),
  }
  return congelarValidada(lease, "lease")
}

/**
 * A POS-CONDICAO dos construtores: o que sai daqui satisfaz o §25.1.
 *
 * Estava duplicada e INLINE nos dois construtores, e nos dois casos era
 * inalcancavel pela API publica -- `problemaDaEmissao` e `RENOVACAO_IMPOSSIVEL`
 * recusam antes, e o que passa por eles sempre produz lease valida. Ramo
 * inalcancavel numa porta de decisao e pior que inutil: sugere ao leitor um caso
 * que ele precisa considerar e que nao existe.
 *
 * A saida NAO foi apagar a defesa. Ela protege contra mudanca futura em
 * `fronteiraDe`, `escopoDe` ou `budgetInicial` que passe a produzir registro
 * incompleto, e apagar isso trocaria uma garantia por silencio. Extraida para
 * uma funcao, ela vira EXERCITAVEL: chama-se com um registro invalido e observa-
 * se a recusa, sem precisar de uma entrada impossivel.
 *
 * `rotulo` existe para a mensagem dizer QUAL construtor falhou -- "lease" ou
 * "renovacao" mandam investigar lugares diferentes.
 */
export function congelarValidada(lease, rotulo) {
  const doSchema = problemasDaLease(lease)
  if (doSchema.length > 0) throw new Error(`${rotulo} não satisfaz o §25.1: ${doSchema.join("; ")}`)
  return Object.freeze(lease)
}

const CAMPOS_DA_AUTORIDADE = Object.freeze(["kind", "id"])

/** As razões pelas quais uma emissão não acontece. Tabela — a primeira que casa responde. */
const EMISSAO_IMPOSSIVEL = Object.freeze([
  { quando: (e) => !e.missionId, motivo: () => "sem `missionId` — lease órfã autoriza o quê?" },
  { quando: (e) => naoEhObjeto(e.authority), motivo: () => "sem `authority` — revogar seria impossível de auditar" },
  {
    quando: (e) => !naoEhObjeto(e.authority) && CAMPOS_DA_AUTORIDADE.some((c) => !e.authority[c]),
    motivo: (e) => `authority incompleta: falta ${CAMPOS_DA_AUTORIDADE.filter((c) => !e.authority[c]).join(", ")}`,
  },
  { quando: (e) => naoEhObjeto(e.boundary), motivo: () => "sem `boundary` — a fronteira do §25.1 é o que a lease aprova" },
  {
    quando: (e) => !naoEhObjeto(e.boundary) && LEASE_BOUNDARY_FIELDS.some((f) => !e.boundary[f]),
    motivo: (e) => `boundary incompleta: falta ${LEASE_BOUNDARY_FIELDS.filter((f) => !e.boundary[f]).join(", ")}`,
  },
  { quando: (e) => !Number.isFinite(Date.parse(e.expiresAt ?? "")), motivo: () => "`expiresAt` inválida — lease sem validade não expira nunca" },
])

function problemaDaEmissao(e) {
  const achado = EMISSAO_IMPOSSIVEL.find((r) => r.quando(e))
  return achado ? achado.motivo(e) : null
}

const fronteiraDe = (b) => Object.fromEntries(LEASE_BOUNDARY_FIELDS.map((f) => [f, b[f]]))

/**
 * O escopo, sempre com as quatro listas e `network` presentes.
 *
 * Lista AUSENTE vira lista VAZIA, e vazia não cobre nada — é o fail-closed do
 * §25.1. Omitir `tools` não pode significar "todas as ferramentas".
 */
const escopoDe = (s = {}) => ({
  paths: Object.freeze([...(s.paths || [])]),
  tools: Object.freeze([...(s.tools || [])]),
  commands: Object.freeze([...(s.commands || [])]),
  externalEffects: Object.freeze([...(s.externalEffects || [])]),
  network: s.network === true,
})

/** Budget nasce com limite declarado e consumo ZERO em todas as dimensões. */
function budgetInicial(b = {}) {
  const limit = Object.fromEntries(DIMENSOES_DE_BUDGET.map((d) => [d, numeroOuNulo(b[d])]))
  const consumed = Object.fromEntries(DIMENSOES_DE_BUDGET.map((d) => [d, 0]))
  return Object.freeze({ limit: Object.freeze(limit), consumed: Object.freeze(consumed) })
}

// `null` = dimensão SEM teto declarado. Diferente de zero, que é teto de nada.
const numeroOuNulo = (v) => (Number.isFinite(v) && v >= 0 ? v : null)

// ── Autorização ─────────────────────────────────────────────────────────────

/**
 * A ação está autorizada por esta lease, AGORA?
 *
 * Devolve `{ authorized, reason }`. `reason` é `null` só quando autorizado — um
 * "não" sem motivo manda a pessoa adivinhar, e adivinhar sobre permissão é como
 * se contorna uma.
 *
 * A ordem das perguntas é deliberada: existência, validade de schema, revogação,
 * expiração, escopo, budget. As baratas primeiro, e as que falam de PERMISSÃO
 * antes das que falam de CONSUMO — negar por budget uma ação que nem estava no
 * escopo diria a coisa errada.
 */
export function autorizacaoDaLease(lease, acao, { agora = null, contexto = null } = {}) {
  const negacao = NEGACOES.find((n) => n.quando(lease, acao, agora, contexto))
  if (negacao) return { authorized: false, reason: negacao.motivo }
  return { authorized: true, reason: null }
}

/**
 * O relógio precisa ser um INSTANTE ISO, não qualquer coisa parseável.
 *
 * `Date.parse(12345)` coage para `"12345"` e devolve o ano 12345 — finito, logo
 * "válido". Um chamador que passe `Date.now()` (número) em vez de ISO seria
 * aceito e depois negado por `lease_expirada`, com o motivo ERRADO: mandaria
 * investigar a validade da lease quando o defeito está no formato da hora.
 * Negar é o comportamento certo nos dois casos; dizer POR QUE é o que muda.
 */
const INSTANTE_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/
const ehInstanteIso = (v) => typeof v === "string" && INSTANTE_ISO.test(v) && Number.isFinite(Date.parse(v))

const NEGACOES = Object.freeze([
  { quando: (l) => naoEhObjeto(l), motivo: "lease_ausente" },
  { quando: (l, a) => naoEhObjeto(a), motivo: "acao_ausente" },
  { quando: (l, a, agora) => !ehInstanteIso(agora), motivo: "relogio_ausente" },
  { quando: (l) => problemasDaLease(l).length > 0, motivo: "lease_invalida" },
  { quando: (l) => l.revocation !== null && l.revocation !== undefined, motivo: "lease_revogada" },
  { quando: (l, a, agora, ctx) => expirouOuMudou(l, agora, ctx), motivo: "lease_expirada" },
  { quando: (l, a) => !acaoCobertaPelaLease(l, a), motivo: "fora_do_escopo" },
  { quando: (l, a) => estouraBudget(l, a), motivo: "budget_estourado" },
])

/**
 * Expirada, ou com a fronteira mudada — as duas usam `leaseAindaVale` do §25.1.
 *
 * Sem contexto, a fronteira é comparada consigo mesma: a pergunta vira só "já
 * passou da validade?", que é o que um chamador sem contexto pode responder.
 * Inventar um contexto aqui faria a checagem de fronteira passar por vacuidade.
 */
function expirouOuMudou(lease, agora, contexto) {
  const ctx = contexto || fronteiraDe(lease)
  return leaseAindaVale(lease, ctx, Date.parse(agora)).ok === false
}

/**
 * Alguma dimensão com teto declarado seria ultrapassada por esta ação?
 *
 * `lease.budget` SEM fallback, de propósito. Esta função só roda depois de
 * `lease_invalida` na tabela `NEGACOES`, e o §25.1 exige o campo `budget` — uma
 * lease sem ele nunca chega aqui. O `|| {}` que existia era inalcançável, e
 * código inalcançável numa porta de decisão é pior que inútil: sugere um caso
 * que o leitor precisa considerar e que não existe.
 *
 * O que a estrutura INTERNA do budget pode ser continua aberto: `budget: {}` é
 * schema-válido, e é por isso que `tetoDe` e `gastoDe` mantêm os fallbacks
 * deles — aqueles SÃO alcançáveis, e há teste medindo cada um.
 */
function estouraBudget(lease, acao) {
  const b = lease.budget
  const pedido = acao.cost || {}
  return DIMENSOES_DE_BUDGET.some((d) => ultrapassa(b, pedido, d))
}

/** Teto DECLARADO da dimensão, ou `null` quando não há. `null` não é zero. */
const tetoDe = (b, d) => (b.limit || {})[d] ?? null
const gastoDe = (b, d) => (b.consumed || {})[d] || 0

const ultrapassa = (b, pedido, d) => {
  const teto = tetoDe(b, d)
  return teto === null ? false : gastoDe(b, d) + (Number(pedido[d]) || 0) > teto
}

// ── Consumo ─────────────────────────────────────────────────────────────────

/**
 * Registra consumo e devolve uma lease NOVA.
 *
 * MONOTÔNICO: consumo negativo é recusado. Uma lease que aceitasse devolução de
 * budget permitiria desfazer o que já foi gasto, e o gasto já aconteceu no mundo
 * — o registro existe para acompanhá-lo, não para negociá-lo.
 *
 * Registrar consumo NÃO é autorizar. Esta função aceita ultrapassar o teto de
 * propósito: o que já foi gasto precisa aparecer, e é `autorizacaoDaLease` que
 * recusa a PRÓXIMA ação. Esconder o excesso faria a lease mentir sobre o mundo.
 */
export function consumirBudget(lease, consumo = {}) {
  if (naoEhObjeto(lease)) throw new Error("consumo sem lease")
  const negativas = DIMENSOES_DE_BUDGET.filter((d) => Number(consumo[d]) < 0)
  if (negativas.length > 0) throw new Error(`consumo negativo é recusado (${negativas.join(", ")}) — budget é monotônico`)

  const antes = lease.budget.consumed
  const consumed = Object.fromEntries(DIMENSOES_DE_BUDGET.map((d) => [d, (antes[d] || 0) + (Number(consumo[d]) || 0)]))
  return Object.freeze({
    ...lease,
    budget: Object.freeze({ limit: lease.budget.limit, consumed: Object.freeze(consumed) }),
  })
}

// ── Revogação ───────────────────────────────────────────────────────────────

/**
 * Revoga a lease. Devolve uma NOVA lease, revogada — a original é imutável.
 *
 * A revogação carrega hora e motivo porque uma missão bloqueada precisa poder
 * dizer POR QUE. `revocation` é o campo que `autorizacaoDaLease` consulta, e é
 * terminal: revogar de novo não muda a primeira revogação, que é a que vale.
 */
export function revogarLease(lease, { motivo, agora = null, by = null } = {}) {
  if (naoEhObjeto(lease)) throw new Error("revogação sem lease")
  if (!motivo) throw new Error("revogação sem motivo — `negado sem motivo` é o pior diagnóstico possível")
  if (lease.revocation) return lease // já revogada: a primeira revogação é a que vale

  return Object.freeze({
    ...lease,
    revocation: Object.freeze({ revokedAt: agora || new Date().toISOString(), reason: motivo, by }),
  })
}

export const revokeLease = revogarLease

// ── Renovação ───────────────────────────────────────────────────────────────

/**
 * Renova: cria uma lease NOVA, com linhagem, e NUNCA prolonga a anterior.
 *
 * O consumo é HERDADO. Se a renovação zerasse o budget, renovar seria uma forma
 * de conceder budget novo sem ninguém aprovar — e a lease de dez minutos viraria
 * eterna com teto infinito, um passo de cada vez.
 *
 * Lease REVOGADA não renova. Renovar sobre uma revogação desfaria a decisão de
 * quem revogou, por um caminho que ninguém auditaria.
 */
export function renovarLease(lease, { expiresAt, agora = null, authority = null, leaseId = null } = {}) {
  const impedimento = RENOVACAO_IMPOSSIVEL.find((r) => r.quando(lease, expiresAt))
  if (impedimento) throw new Error(impedimento.motivo)

  const nova = {
    ...lease,
    leaseId: leaseId || randomUUID(),
    expiresAt,
    issuedAt: agora || new Date().toISOString(),
    authority: Object.freeze({ ...(authority || lease.authority) }),
    // O consumo atravessa a renovação. É o que impede renovar de virar recarga.
    budget: lease.budget,
    lineage: Object.freeze([...lease.lineage, lease.leaseId]),
  }
  return congelarValidada(nova, "renovação")
}

const RENOVACAO_IMPOSSIVEL = Object.freeze([
  { quando: (l) => naoEhObjeto(l), motivo: "renovação sem lease" },
  { quando: (l) => Boolean(l.revocation), motivo: "lease revogada não renova — renovar desfaria a decisão de quem revogou" },
  { quando: (l, exp) => !Number.isFinite(Date.parse(exp ?? "")), motivo: "renovação sem `expiresAt` válida" },
])

export const renewLease = renovarLease

/** A lease de origem de uma linhagem — a primeira aprovação que alguém deu. */
export const origemDaLinhagem = (lease) => (lease.lineage.length > 0 ? lease.lineage[0] : lease.leaseId)
