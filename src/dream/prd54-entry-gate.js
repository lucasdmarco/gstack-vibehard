/**
 * Portão de ENTRADA do PRD54 — reescrito no S54.4.
 *
 * O QUE ESTAVA ERRADO. A primeira versão espelhava o portão do PRD53 e exigia
 * cinco coisas, duas delas impossíveis de satisfazer ANTES do programa:
 *
 *   • `p1_workspace_imutavel_durante_run` pedia que toda MISSÃO fixasse
 *     `sourceCommit` e `workspaceSnapshotHash` — e o motor de missões é o
 *     entregável do PRD54. Um portão de entrada que exige o próprio entregável
 *     nunca abre. Na prática, isso não é um portão rigoroso: é a ausência de
 *     portão, porque ninguém pode passar por ele em nenhuma circunstância.
 *
 *   • `prd53_concluido` exigia o PRD53 CERTIFICADO, e a certificação do PRD53
 *     depende de evidência que nasce fora desta máquina (run de CI cross-OS,
 *     sessão real do Codex, imagem limpa). Programa parado esperando máquina que
 *     ninguém tem.
 *
 * A DECISÃO (humana, registrada): o §2.2 vira critério de SAÍDA — DoD do PRD54,
 * em `prd54-dod.js`, SEM afrouxar nenhuma invariante —, e a entrada passa a
 * exigir só o que precisa existir para o trabalho começar com segurança:
 *
 *   1. schemas e validadores prontos;
 *   2. PRD53 em `local_complete`;
 *   3. contratos de evidência estáveis;
 *   4. blockers externos EXPLICITAMENTE carregados.
 *
 * O item 4 é o que impede a flexibilização de virar amnésia. Começar com
 * pendência externa aberta só é honesto enquanto a pendência estiver escrita,
 * nomeada e rastreável — e este portão RECUSA a entrada se algum blocker externo
 * não estiver no runbook.
 *
 * O que a entrada NÃO afirma: que o produto está certificado. Isso é
 * `fully_validated`, continua exigindo tudo, e é o que rege o release.
 */

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { prd53EntryGate, CRITERIOS_EXTERNOS } from "./prd53-entry-gate.js"
import { alcanca } from "./program-completion.js"
import { PROVAS_DO_P0 } from "../runtime/lifecycle-proof-ledger.js"
import { EXTERNAL_PENDING_PATH } from "../release/external-pending.js"
import { problemasDaLease, problemasDoCheckpoint, problemasDaObservacaoDeUso } from "../meta/mission-schemas.js"
import { problemasDaCelula } from "../meta/prd52-schemas.js"

export const PRD54_ENTRY_GATE_SCHEMA = "gstack.prd54.entry-gate.v1"

export const ESTADOS_DO_CRITERIO = Object.freeze(["met", "unproven", "failed"])

const criterio = (id, source, estado, detalhe) => ({ id, source, state: estado, detail: detalhe })
const met = (id, source, d) => criterio(id, source, "met", d)
const unproven = (id, source, d) => criterio(id, source, "unproven", d)

/** As oito provas do §2.1, DERIVADAS do ledger — nunca uma segunda lista. */
export const PROVAS_DO_P0_RUNTIME = Object.freeze(PROVAS_DO_P0.map((p) => p.titulo))

/** O artefato que o §17 exige do fechamento do PRD53 — cobrado na SAÍDA, não aqui. */
export const EVIDENCE_PACK_PRD53 = join(".gstack", "evidence", "prd53-final.json")

// ── 1. Schemas e validadores ────────────────────────────────────────────────

/**
 * Os validadores existem E REPROVAM.
 *
 * Não basta a função estar exportada: um validador que aceita tudo é pior que
 * validador nenhum, porque produz confiança. Cada um é exercitado aqui com uma
 * entrada que DEVE cair — se algum aceitar, o critério falha.
 */
const CONTROLES_DE_SCHEMA = Object.freeze([
  { nome: "lease", roda: () => problemasDaLease({}) },
  { nome: "checkpoint", roda: () => problemasDoCheckpoint({}) },
  { nome: "uso", roda: () => problemasDaObservacaoDeUso({}) },
  { nome: "célula §26.3", roda: () => problemasDaCelula({}) },
])

function criterioSchemas() {
  const mudos = CONTROLES_DE_SCHEMA.filter((c) => seguro(c.roda).length === 0).map((c) => c.nome)
  return mudos.length === 0
    ? met("schemas_e_validadores_prontos", "mission-schemas + prd52-schemas",
      `${CONTROLES_DE_SCHEMA.length} validadores presentes e REPROVANDO entrada vazia`)
    : unproven("schemas_e_validadores_prontos", "mission-schemas + prd52-schemas",
      `validador que aceita entrada vazia (aceita tudo, não valida nada): ${mudos.join(", ")}`)
}

/** Validador que LANÇA também não valida — o erro vira problema, não exceção. */
function seguro(fn) {
  try { return fn() } catch (e) { return [`lançou: ${String(e.message || e).slice(0, 80)}`] }
}

// ── 2. PRD53 local_complete ─────────────────────────────────────────────────

/**
 * O predecessor terminou O QUE CONTROLA — não "está certificado".
 *
 * `local_complete` é o degrau exato: tudo o que este repositório pode fechar
 * está fechado e provado neste commit. Exigir `fully_validated` aqui era o ciclo
 * que travava o programa; aceitar menos que `local_complete` deixaria o PRD54
 * construir sobre trabalho inacabado.
 */
function criterioPredecessor(p53) {
  const c = p53.completion
  return alcanca(c.state, "local_complete")
    ? met("prd53_local_complete", "prd53-entry-gate", `PRD53 em \`${c.state}\` — nada local em aberto`)
    : unproven("prd53_local_complete", "prd53-entry-gate", `PRD53 em \`${c.state}\`: ${c.reason}`)
}

// ── 3. Contratos de evidência ───────────────────────────────────────────────

/**
 * Os contratos que o PRD54 vai PRODUZIR evidência contra precisam estar
 * estáveis antes da primeira missão existir.
 *
 * Estável aqui significa versionado por schema: um `schemaVersion` declarado é o
 * que permite dizer, depois, que a evidência de hoje ainda é legível. Contrato
 * sem versão muda em silêncio e leva a evidência antiga junto.
 */
export const CONTRATOS_DE_EVIDENCIA = Object.freeze([
  { id: "mission-schemas", path: join("src", "meta", "mission-schemas.js") },
  { id: "prd52-schemas", path: join("src", "meta", "prd52-schemas.js") },
  { id: "claim-receipt", path: join("src", "dream", "claim-receipt.js") },
  { id: "workspace-snapshot", path: join("src", "runtime", "workspace-snapshot.js") },
  { id: "lifecycle-proof-ledger", path: join("src", "runtime", "lifecycle-proof-ledger.js") },
])

function criterioContratos(repoRoot) {
  const quebrados = CONTRATOS_DE_EVIDENCIA
    .map((c) => ({ id: c.id, problema: problemaDoContrato(repoRoot, c) }))
    .filter((c) => c.problema)
  return quebrados.length === 0
    ? met("contratos_de_evidencia_estaveis", "disco", `${CONTRATOS_DE_EVIDENCIA.length} contratos presentes e versionados`)
    : unproven("contratos_de_evidencia_estaveis", "disco",
      quebrados.map((c) => `${c.id}: ${c.problema}`).join("; "))
}

function problemaDoContrato(repoRoot, contrato) {
  const abs = join(repoRoot, contrato.path)
  if (!existsSync(abs)) return "ausente"
  const corpo = ler(abs)
  return /schemaVersion|_SCHEMA\s*=/.test(corpo) ? null : "sem `schemaVersion` declarado"
}

const ler = (p) => { try { return readFileSync(p, "utf-8") } catch { return "" } }

// ── 4. Blockers externos carregados ─────────────────────────────────────────

/**
 * TODO blocker externo precisa estar no runbook, nomeado.
 *
 * Este é o critério que paga o preço de começar com pendência aberta. Sem ele, a
 * flexibilização do §2 viraria amnésia: o programa começaria e a dívida externa
 * sumiria da vista até alguém tropeçar nela num release. Com ele, entrar exige
 * ter escrito o que ainda falta e como se fecha.
 */
function criterioBlockersCarregados(repoRoot, p53) {
  const abertos = p53.completion.externalPending
  if (abertos.length === 0) return met("blockers_externos_carregados", EXTERNAL_PENDING_PATH, "nenhum blocker externo aberto")

  const runbook = lerRunbook(repoRoot)
  if (!runbook) return unproven("blockers_externos_carregados", EXTERNAL_PENDING_PATH, `runbook ausente em ${EXTERNAL_PENDING_PATH}, e há ${abertos.length} blocker(s) externo(s) aberto(s)`)

  const cobertos = new Set((runbook.pending || []).map((p) => p.closes))
  const orfaos = abertos.filter((id) => !cobertos.has(id))
  return orfaos.length === 0
    ? met("blockers_externos_carregados", EXTERNAL_PENDING_PATH,
      `${abertos.length} blocker(s) externo(s) aberto(s), todos com passo e recibo no runbook`)
    : unproven("blockers_externos_carregados", EXTERNAL_PENDING_PATH,
      `blocker externo SEM entrada no runbook: ${orfaos.join(", ")} — começar assim é começar esquecendo`)
}

function lerRunbook(repoRoot) {
  try { return JSON.parse(readFileSync(join(repoRoot, EXTERNAL_PENDING_PATH), "utf-8")) } catch { return null }
}

/**
 * O portão. Nada aqui executa, escreve ou promove.
 *
 * `entered` exige TODOS `met`. O que ele autoriza é COMEÇAR — nunca declarar
 * pronto. As provas do §2.1 e do §2.2 vivem no DoD (`prd54-dod.js`) e são
 * cobradas na saída, que é onde o §2 do PRD54 realmente as quer.
 */
export function prd54EntryGate({ repoRoot = process.cwd(), commit = null } = {}) {
  const p53 = prd53EntryGate({ repoRoot, commit })
  const criterios = [
    criterioSchemas(),
    criterioPredecessor(p53),
    criterioContratos(repoRoot),
    criterioBlockersCarregados(repoRoot, p53),
  ]
  const faltando = criterios.filter((c) => c.state !== "met")
  return {
    schemaVersion: PRD54_ENTRY_GATE_SCHEMA,
    entered: faltando.length === 0,
    status: faltando.length === 0 ? "open" : "blocked",
    criteria: criterios,
    missing: faltando,
    p0Checklist: PROVAS_DO_P0_RUNTIME,
    // A dívida externa viaja no relatório do portão, e não só no DoD: quem lê
    // "pode começar" precisa ler junto o que continua faltando para certificar.
    externalPending: p53.completion.externalPending,
    predecessorState: p53.completion.state,
    note: faltando.length === 0
      ? "entrada do §2 comprovada: o PRD54 pode COMEÇAR — certificação segue exigindo `fully_validated`"
      : "PRD54 BLOQUEADO na entrada (§2)",
  }
}

/** Nomes exportados de `CRITERIOS_EXTERNOS` reusados por quem audita a fronteira. */
export { CRITERIOS_EXTERNOS }
