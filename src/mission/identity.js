/**
 * IDENTIDADE DA MISSÃO — o núcleo do motor do PRD54 (S54.4a).
 *
 * Uma missão é a unidade de trabalho governada do PRD54. Antes de agendar,
 * executar ou aprovar qualquer coisa, ela precisa saber DE ONDE veio — e é só
 * isso que este módulo faz. Nada aqui executa, agenda ou aprova.
 *
 * O §2.2 exige que toda missão fixe `sourceCommit` e `workspaceSnapshotHash`. A
 * palavra que rege este arquivo é FIXE: os dois nascem com a missão e nunca
 * mudam. Uma missão que pudesse trocar o commit no meio descreveria, no fim, uma
 * árvore que ela nunca mediu — que é exatamente o defeito do §2.2 com outro
 * nome.
 *
 * A IMUTABILIDADE É ESTRUTURAL, NÃO DOCUMENTAL. `Object.freeze` na missão
 * inteira, e não um comentário pedindo para não mexer: uma regra que depende de
 * alguém lembrar é a definição de invariante não-aplicada, e este repositório
 * passou o PRD52 inteiro tirando essas dos gates.
 *
 * VERSÃO DESCONHECIDA REPROVA. Ler uma missão de schema que não conhecemos e
 * seguir em frente seria interpretar campos que talvez signifiquem outra coisa.
 * O contrato é: ou a versão é conhecida, ou a missão não é aceita.
 */

import { createHash, randomUUID } from "node:crypto"
import { camposObrigatorios, doVocabulario, naoEhObjeto, problemas } from "../meta/schema-rules.js"

export const MISSION_IDENTITY_SCHEMA = "gstack.mission-identity.v1"

/**
 * As versões que este código sabe ler. FECHADA e explícita.
 *
 * Uma lista com uma entrada só parece cerimônia — e é justamente agora que ela
 * custa nada e vale muito: quando a v2 existir, o código que lê v1 continuará
 * sabendo que não a entende, em vez de tentar.
 */
export const VERSOES_CONHECIDAS = Object.freeze([MISSION_IDENTITY_SCHEMA])

/**
 * Os estados de uma missão. FECHADO.
 *
 * `blocked` existe separado de `failed` porque as duas coisas exigem ações
 * opostas: `failed` é resultado do trabalho, `blocked` é ausência de permissão
 * ou de pré-requisito. Colapsá-las mandaria alguém depurar código quando o que
 * falta é uma lease.
 */
export const ESTADOS_DA_MISSAO = Object.freeze([
  "created",    // identidade fixada; nada foi executado
  "running",    // há execução em curso
  "blocked",    // falta permissão/pré-requisito — não é falha do trabalho
  "completed",  // terminou e o resultado foi promovido
  "failed",     // terminou e o trabalho reprovou
  "cancelled",  // encerrada por decisão, não por resultado
])

/** Os campos que uma identidade PRECISA ter. Ausência reprova — §2.2. */
export const CAMPOS_DA_IDENTIDADE = Object.freeze([
  "schemaVersion", "missionId", "sourceCommit", "workspaceSnapshotHash",
  "createdAt", "owner", "status",
])

/** Os dois valores que o §2.2 manda FIXAR. Nomeados para o resto do motor citar. */
export const CAMPOS_IMUTAVEIS = Object.freeze([
  "schemaVersion", "missionId", "sourceCommit", "workspaceSnapshotHash", "createdAt", "owner",
])

const SHA_COMPLETO = /^[0-9a-f]{40}$/
const HASH_DE_SNAPSHOT = /^[0-9a-f]{64}$/
const ISO_8601 = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/

/**
 * As regras da identidade. Cada uma pergunta algo com resposta no objeto.
 *
 * O `sourceCommit` exige SHA COMPLETO de propósito: um SHA curto é ambíguo por
 * construção, e ambiguidade num campo de proveniência é o começo de uma missão
 * que aponta para o commit errado.
 */
export const REGRAS_DA_IDENTIDADE = Object.freeze([
  ...camposObrigatorios(CAMPOS_DA_IDENTIDADE),
  {
    when: (m) => m.schemaVersion !== undefined && !VERSOES_CONHECIDAS.includes(m.schemaVersion),
    problem: (m) => `schemaVersion desconhecida: ${JSON.stringify(m.schemaVersion)} — ler campos de um schema que não conhecemos é interpretar o que talvez signifique outra coisa`,
  },
  doVocabulario("status", ESTADOS_DA_MISSAO),
  {
    when: (m) => m.sourceCommit !== undefined && !SHA_COMPLETO.test(String(m.sourceCommit)),
    problem: (m) => `sourceCommit não é SHA completo: ${JSON.stringify(m.sourceCommit)} — SHA curto é ambíguo, e ambiguidade em proveniência aponta para o commit errado`,
  },
  {
    when: (m) => m.workspaceSnapshotHash !== undefined && !HASH_DE_SNAPSHOT.test(String(m.workspaceSnapshotHash)),
    problem: (m) => `workspaceSnapshotHash não é sha256: ${JSON.stringify(m.workspaceSnapshotHash)}`,
  },
  {
    when: (m) => m.createdAt !== undefined && !ISO_8601.test(String(m.createdAt)),
    problem: (m) => `createdAt não é ISO-8601 em UTC: ${JSON.stringify(m.createdAt)}`,
  },
  {
    when: (m) => m.owner !== undefined && String(m.owner || "").trim() === "",
    problem: () => "owner vazio — missão sem dono não tem a quem prestar contas",
  },
])

/** Os problemas de uma identidade. Lista vazia = válida. */
export function problemasDaIdentidade(m) {
  if (naoEhObjeto(m)) return ["identidade não é objeto"]
  return problemas(m, REGRAS_DA_IDENTIDADE)
}

export const identidadeValida = (m) => problemasDaIdentidade(m).length === 0

/**
 * Cria uma missão a partir de um snapshot de workspace JÁ TIRADO.
 *
 * O snapshot entra pronto, e não é tirado aqui, por uma razão que é o §2.2
 * inteiro: quem cria a missão precisa ter fotografado a árvore ANTES, e passar a
 * foto. Se este módulo tirasse a própria foto, ela seria de um instante posterior
 * ao que o chamador observou — e a missão descreveria uma árvore ligeiramente
 * diferente da que motivou o trabalho.
 *
 * Snapshot indisponível REPROVA. O §2.2 diz "ausência reprova", e um workspace
 * que não pôde ser fotografado é ausência de proveniência, não um detalhe.
 */
export function criarMissao({ snapshot, owner, agora = null, missionId = null } = {}) {
  const problema = problemaDoSnapshot(snapshot)
  if (problema) throw new Error(`missão não pode ser criada: ${problema}`)

  const m = {
    schemaVersion: MISSION_IDENTITY_SCHEMA,
    missionId: missionId || randomUUID(),
    sourceCommit: snapshot.sourceCommit,
    workspaceSnapshotHash: snapshot.workspaceSnapshotHash,
    createdAt: agora || new Date().toISOString(),
    owner: String(owner || "").trim(),
    status: "created",
  }
  const problemas_ = problemasDaIdentidade(m)
  if (problemas_.length > 0) throw new Error(`identidade inválida: ${problemas_.join("; ")}`)
  // Congelada na origem: a imutabilidade do §2.2 não pode depender de disciplina.
  return Object.freeze(m)
}

/**
 * As razões pelas quais um snapshot NÃO serve para criar missão. Tabela, e não
 * cadeia de `if`: cada linha é uma pergunta com resposta no objeto, e a primeira
 * que responder "sim" é o motivo devolvido.
 */
const SNAPSHOT_IMPRESTAVEL = Object.freeze([
  { quando: (s) => naoEhObjeto(s), motivo: () => "snapshot ausente" },
  {
    quando: (s) => s.available === false,
    motivo: (s) => `workspace não fotografável (${motivoDoSnapshot(s)}) — ausência de proveniência reprova`,
  },
  { quando: (s) => !s.sourceCommit, motivo: () => "snapshot sem `sourceCommit`" },
  { quando: (s) => !s.workspaceSnapshotHash, motivo: () => "snapshot sem `workspaceSnapshotHash`" },
])

const motivoDoSnapshot = (s) => s.reason || s.code || "sem motivo"

function problemaDoSnapshot(s) {
  const achado = SNAPSHOT_IMPRESTAVEL.find((r) => r.quando(s))
  return achado ? achado.motivo(s) : null
}

/**
 * Transição de estado — a ÚNICA forma de uma missão mudar.
 *
 * Devolve uma missão NOVA e congelada. Os campos imutáveis são copiados da
 * origem e nunca do pedido: uma transição que aceitasse `sourceCommit` no
 * payload seria a porta por onde a proveniência mudaria no meio do caminho, e é
 * exatamente contra isso que o §2.2 existe.
 */
export function transicionar(missao, novoStatus, extras = {}) {
  const problemas_ = problemasDaIdentidade(missao)
  if (problemas_.length > 0) throw new Error(`missão inválida: ${problemas_.join("; ")}`)
  if (!ESTADOS_DA_MISSAO.includes(novoStatus)) throw new Error(`status fora do vocabulário: ${JSON.stringify(novoStatus)}`)

  const tentativaDeMutar = CAMPOS_IMUTAVEIS.filter((c) => c in extras && extras[c] !== missao[c])
  if (tentativaDeMutar.length > 0) {
    throw new Error(`campo imutável não pode ser alterado: ${tentativaDeMutar.join(", ")} — o §2.2 manda FIXAR`)
  }
  return Object.freeze({ ...missao, ...extras, ...imutaveisDe(missao), status: novoStatus })
}

/** Os imutáveis, sempre da ORIGEM — aplicados por último, para vencerem qualquer extra. */
const imutaveisDe = (m) => Object.fromEntries(CAMPOS_IMUTAVEIS.map((c) => [c, m[c]]))

/**
 * A missão ainda descreve a árvore que ela fixou?
 *
 * Compara a identidade contra um snapshot ATUAL. É a pergunta que o §2.2 manda
 * fazer antes de promover qualquer resultado — e a resposta `unknown` existe
 * porque não conseguir medir não é o mesmo que estar estável.
 */
export function divergenciaDaMissao(missao, snapshotAtual) {
  if (naoEhObjeto(snapshotAtual) || snapshotAtual.available === false) {
    return { comparable: false, changed: null, kind: "unknown", detail: motivoIndisponivel(snapshotAtual) }
  }
  if (missao.sourceCommit !== snapshotAtual.sourceCommit) {
    return { comparable: true, changed: true, kind: "commit_changed", detail: `${missao.sourceCommit} → ${snapshotAtual.sourceCommit}` }
  }
  if (missao.workspaceSnapshotHash !== snapshotAtual.workspaceSnapshotHash) {
    return { comparable: true, changed: true, kind: "workspace_changed", detail: `snapshot ${curto(missao.workspaceSnapshotHash)} → ${curto(snapshotAtual.workspaceSnapshotHash)}` }
  }
  return { comparable: true, changed: false, kind: null, detail: null }
}

const curto = (h) => String(h || "").slice(0, 12)
const motivoIndisponivel = (s) => (naoEhObjeto(s) ? "snapshot ausente" : s.reason || s.code || "snapshot indisponível")

/**
 * A impressão da identidade — endereça o QUE a missão é, não quando foi criada.
 *
 * `createdAt` fica de fora de propósito: duas missões sobre a mesma árvore, pelo
 * mesmo dono, são a mesma coisa para efeito de deduplicação e replay, e incluir
 * o relógio faria cada tentativa parecer única.
 */
export const impressaoDaMissao = (m) => createHash("sha256")
  .update(JSON.stringify({ c: m.sourceCommit, w: m.workspaceSnapshotHash, o: m.owner }))
  .digest("hex")
