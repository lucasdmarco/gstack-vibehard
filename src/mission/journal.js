/**
 * JOURNAL DA MISSÃO — ledger append-only com cadeia de hash (S54.4d, parte 1).
 *
 * O journal REGISTRA; ele não age. Nada aqui spawna, agenda, retoma ou lê
 * relógio. Toda hora entra por parâmetro e todo id é derivado do conteúdo, e é
 * isso que torna o replay determinístico: a mesma lista de eventos reconstrói o
 * mesmo estado e o mesmo hash, em qualquer máquina.
 *
 * O QUE A CADEIA DE HASH COMPRA. Cada evento carrega `prevHash` e `hash`, e o
 * `hash` cobre o evento inteiro mais o anterior. Isso torna DETECTÁVEIS quatro
 * ataques que um array simples não vê:
 *
 *   alterar    — o `hash` do evento deixa de bater com o conteúdo;
 *   remover    — a cadeia se rompe no vizinho, e a sequência abre lacuna;
 *   reordenar  — `prevHash` deixa de apontar para quem está atrás;
 *   truncar    — o checkpoint ancorado no offset/hash deixa de ser alcançável.
 *
 * A cadeia NÃO substitui validação de schema, e as duas rodam sempre. Um evento
 * bem encadeado com campo faltando é um evento íntegro e inválido — hash prova
 * que ninguém mexeu, não que o conteúdo faz sentido.
 *
 * CHECKPOINT É PROJEÇÃO, NUNCA FONTE DE VERDADE. Ele é derivado do journal e
 * ancorado no `seq` e no `hash` exatos daquele ponto. Se divergir, o journal
 * ganha — e o checkpoint é recusado. Um checkpoint que pudesse contradizer o
 * ledger seria um segundo lugar onde a verdade mora, e duas verdades sobre a
 * mesma missão é como uma delas envelhece sem ninguém ver.
 *
 * FALHA FECHADA em corrupção, lacuna e versão desconhecida. Um journal que se
 * deixa ler pela metade produz um estado que parece completo.
 */

import { createHash } from "node:crypto"
import { naoEhObjeto } from "../meta/schema-rules.js"
import { problemasDoCheckpoint, MISSION_CHECKPOINT_SCHEMA } from "../meta/mission-schemas.js"

export const MISSION_JOURNAL_SCHEMA = "gstack.mission-journal.v2"

/** As versões de EVENTO que este código sabe ler. FECHADA. */
export const VERSOES_DE_EVENTO = Object.freeze(["gstack.mission-journal-event.v1"])
export const EVENTO_SCHEMA = VERSOES_DE_EVENTO[0]

/**
 * Os tipos de evento. FECHADO, e a separação entre `intent` e os desfechos é o
 * coração da fatia: juntá-los apagaria a janela entre intenção e resultado, que
 * é exatamente onde um crash deixa rastro.
 *
 * Sucesso, falha, timeout e cancelamento são eventos DISTINTOS. Colapsá-los num
 * "não deu certo" perderia a informação que decide o que fazer depois: timeout
 * pede reconciliação, cancelamento não.
 */
export const TIPOS_DE_EVENTO = Object.freeze([
  "intent", "succeeded", "failed", "timed_out", "cancelled", "checkpoint",
])

/** Os eventos que ENCERRAM uma tentativa. */
export const TIPOS_TERMINAIS = Object.freeze(["succeeded", "failed", "timed_out", "cancelled"])

/** O hash que precede o primeiro evento. Âncora da cadeia. */
export const HASH_GENESE = "0".repeat(64)

const sha256 = (t) => createHash("sha256").update(t).digest("hex")

// ── Serialização canônica ───────────────────────────────────────────────────

/**
 * JSON canônico: chaves ordenadas, em qualquer profundidade.
 *
 * `JSON.stringify` segue a ordem de INSERÇÃO das chaves. Dois eventos idênticos
 * montados por caminhos diferentes produziriam textos diferentes e hashes
 * diferentes — e a cadeia acusaria adulteração onde não houve.
 */
export function canonico(valor) {
  if (Array.isArray(valor)) return `[${valor.map(canonico).join(",")}]`
  if (valor === null || typeof valor !== "object") return JSON.stringify(valor) ?? "null"
  const chaves = Object.keys(valor).sort()
  return `{${chaves.map((k) => `${JSON.stringify(k)}:${canonico(valor[k])}`).join(",")}}`
}

/** Os campos que o hash NÃO cobre — eles são o próprio resultado do hash. */
const CAMPOS_DERIVADOS = Object.freeze(["eventId", "hash"])

const corpoDoEvento = (e) => Object.fromEntries(
  Object.entries(e).filter(([k]) => !CAMPOS_DERIVADOS.includes(k)))

/** O id de um evento — determinístico, derivado do corpo inteiro. */
export const idDoEvento = (evento) => sha256(canonico(corpoDoEvento(evento))).slice(0, 32)

/** O elo da cadeia: cobre o evento E o hash anterior. */
export const hashDoEvento = (evento) => sha256(`${evento.prevHash}:${idDoEvento(evento)}`)

// ── Abertura ────────────────────────────────────────────────────────────────

/**
 * Abre um journal vazio.
 *
 * O journal nasce ligado à missão e nunca troca de dono — não há operação que
 * mude `missionId`. Um ledger reapontável misturaria a história de duas missões,
 * e o replay de uma leria os efeitos da outra.
 */
export function abrirJournal({ missionId } = {}) {
  if (!missionId) throw new Error("journal sem `missionId` — um ledger órfão registra a história de quem?")
  return Object.freeze({
    schemaVersion: MISSION_JOURNAL_SCHEMA,
    missionId,
    events: Object.freeze([]),
    headHash: HASH_GENESE,
    nextSeq: 0,
  })
}

/**
 * Anexa um evento. É a ÚNICA forma de o journal crescer.
 *
 * `seq` e `prevHash` vêm do journal, nunca do chamador: aceitar qualquer um dos
 * dois de fora seria entregar a chave da cadeia a quem ela deveria vigiar.
 */
function anexar(journal, base) {
  const semDerivados = {
    ...base,
    schemaVersion: EVENTO_SCHEMA,
    missionId: journal.missionId,
    seq: journal.nextSeq,
    prevHash: journal.headHash,
  }
  const evento = Object.freeze({
    ...semDerivados,
    eventId: idDoEvento(semDerivados),
    hash: hashDoEvento(semDerivados),
  })
  return Object.freeze({
    ...journal,
    events: Object.freeze([...journal.events, evento]),
    headHash: evento.hash,
    nextSeq: journal.nextSeq + 1,
  })
}

// ── Intent: o registro que precede o efeito ────────────────────────────────

/**
 * Registra a INTENÇÃO de causar um efeito. Chamado ANTES de agir.
 *
 * `deduplicated: true` quando a chave de idempotência já existe — nenhum evento
 * novo é criado e o `attemptId` devolvido é o da PRIMEIRA intenção. A
 * idempotência é POR CHAVE ESTÁVEL e vive no journal, não na memória do
 * processo: um retry depois de reinício precisa reencontrar a mesma decisão.
 */
export function registrarTentativa(journal, intent = {}) {
  const problema = problemaDoIntent(journal, intent)
  if (problema) throw new Error(`intent não registrado: ${problema}`)

  const existente = intentPorChave(journal, intent.idempotencyKey)
  if (existente) return { journal, attemptId: existente.attemptId, deduplicated: true }

  const attemptId = attemptIdDe(journal.missionId, intent)
  return {
    journal: anexar(journal, {
      type: "intent",
      nodeId: intent.nodeId,
      attemptId,
      leaseId: intent.leaseId,
      idempotencyKey: intent.idempotencyKey,
      authority: Object.freeze({ ...intent.authority }),
      scope: Object.freeze({ ...intent.scope }),
      budget: Object.freeze({ ...(intent.budget || {}) }),
      inputHash: intent.inputHash,
      ...ancorasDoIntent(intent),
      at: intent.at,
    }),
    attemptId,
    deduplicated: false,
  }
}

/**
 * OS ANCHORS DA ÁRVORE sobre a qual a tentativa aconteceu (S54.4f).
 *
 * Sem eles, o ledger registraria que algo foi tentado sem dizer sobre QUE
 * árvore, e o replay não teria o que cobrar da missão.
 *
 * AUSÊNCIA VIRA `null` EXPLÍCITO, e a diferença importa: `undefined` sumiria da
 * serialização canônica e portanto do hash — dois journals, um com anchor e
 * outro sem, teriam a mesma cadeia. `null` fica no corpo e entra no hash.
 */
const ANCORAS_DO_INTENT = Object.freeze([
  "sourceCommit", "workspaceSnapshotHash", "graphHash", "observationHash",
])

const ancorasDoIntent = (intent) =>
  Object.fromEntries(ANCORAS_DO_INTENT.map((a) => [a, intent[a] ?? null]))

/**
 * O `attemptId` é derivado da MISSÃO e da CHAVE — não da posição no ledger.
 *
 * Derivá-lo da posição faria o mesmo retry receber ids diferentes conforme o
 * ponto do journal, e o replay a partir de um prefixo produziria outro id. A
 * chave é estável por construção; o id herda essa estabilidade.
 */
export const attemptIdDe = (missionId, intent) =>
  sha256(canonico({ m: missionId, k: intent.idempotencyKey, n: intent.nodeId ?? null })).slice(0, 32)

const CAMPOS_DO_INTENT = Object.freeze([
  "nodeId", "leaseId", "idempotencyKey", "authority", "scope", "inputHash", "at",
])

const INTENT_IMPOSSIVEL = Object.freeze([
  { quando: (j) => naoEhObjeto(j) || !j.missionId, motivo: () => "journal ausente ou sem missão" },
  { quando: (j, i) => naoEhObjeto(i), motivo: () => "intent não é objeto" },
  {
    quando: (j, i) => faltando(i).length > 0,
    motivo: (j, i) => `falta ${faltando(i).join(", ")} — efeito que não sabe sob qual permissão, nó ou entrada aconteceu é efeito que ninguém autorizou`,
  },
  { quando: (j, i) => naoEhObjeto(i.authority), motivo: () => "`authority` não é objeto" },
  { quando: (j, i) => naoEhObjeto(i.scope), motivo: () => "`scope` não é objeto" },
  { quando: (j, i) => !ehInstanteIso(i.at), motivo: () => "`at` não é instante ISO — hora inventada não ancora nada" },
])

const faltando = (i) => CAMPOS_DO_INTENT.filter((c) => i[c] === undefined || i[c] === null)

function problemaDoIntent(journal, intent) {
  const achado = INTENT_IMPOSSIVEL.find((r) => r.quando(journal, intent))
  return achado ? achado.motivo(journal, intent) : null
}

const INSTANTE_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/
const ehInstanteIso = (v) => typeof v === "string" && INSTANTE_ISO.test(v) && Number.isFinite(Date.parse(v))

const intentPorChave = (j, chave) =>
  j.events.find((e) => e.type === "intent" && e.idempotencyKey === chave) || null

const intentPorId = (j, attemptId) =>
  j.events.find((e) => e.type === "intent" && e.attemptId === attemptId) || null

const terminalDe = (j, attemptId) =>
  j.events.find((e) => TIPOS_TERMINAIS.includes(e.type) && e.attemptId === attemptId) || null

// ── Outcome: o desfecho de uma intenção que existe ─────────────────────────

/**
 * Registra o desfecho de uma tentativa.
 *
 * RECUSA `attemptId` inexistente — é esta recusa que torna "nenhum efeito antes
 * do registro" estrutural, e não conduta. RECUSA segundo desfecho: uma tentativa
 * tem um fim, e um segundo reescreveria a história que o replay usa.
 *
 * `usage` entra SEMPRE, inclusive quando estoura o teto. O gasto já aconteceu no
 * mundo; esconder o excesso faria o ledger mentir. Quem recusa a PRÓXIMA ação é
 * a lease.
 */
export function registrarResultado(journal, outcome = {}) {
  const problema = problemaDoOutcome(journal, outcome)
  if (problema) throw new Error(`outcome não registrado: ${problema}`)

  return anexar(journal, {
    type: outcome.type,
    nodeId: intentPorId(journal, outcome.attemptId).nodeId,
    attemptId: outcome.attemptId,
    leaseId: intentPorId(journal, outcome.attemptId).leaseId,
    detail: sanitizar(outcome.detail),
    usage: Object.freeze({ ...(outcome.usage || {}) }),
    at: outcome.at,
  })
}

const OUTCOME_IMPOSSIVEL = Object.freeze([
  { quando: (j) => naoEhObjeto(j) || !j.missionId, motivo: () => "journal ausente ou sem missão" },
  { quando: (j, o) => naoEhObjeto(o), motivo: () => "outcome não é objeto" },
  {
    quando: (j, o) => !TIPOS_TERMINAIS.includes(o.type),
    motivo: (j, o) => `tipo de desfecho fora do vocabulário: ${JSON.stringify(o.type)}`,
  },
  {
    quando: (j, o) => !intentPorId(j, o.attemptId),
    motivo: (j, o) => `tentativa \`${o.attemptId}\` não existe — efeito sem registro prévio não entra no ledger`,
  },
  {
    quando: (j, o) => Boolean(terminalDe(j, o.attemptId)),
    motivo: (j, o) => `tentativa \`${o.attemptId}\` já tem desfecho — um segundo reescreveria a história`,
  },
  { quando: (j, o) => !ehInstanteIso(o.at), motivo: () => "`at` não é instante ISO" },
])

function problemaDoOutcome(journal, outcome) {
  const achado = OUTCOME_IMPOSSIVEL.find((r) => r.quando(journal, outcome))
  return achado ? achado.motivo(journal, outcome) : null
}

/**
 * O detalhe do erro entra SANITIZADO.
 *
 * Mensagem de erro é o lugar clássico onde segredo vaza: caminho absoluto com
 * nome de usuário, token na querystring, header de autorização ecoado. O journal
 * é durável — o que entra nele fica.
 *
 * ═══ O QUE ESTA FUNÇÃO PROMETIA E NÃO FAZIA ═══
 *
 * O comentário acima já citava "caminho absoluto com nome de usuário" antes de a
 * redação existir. Ela redigia segredo e deixava o caminho pessoal passar
 * inteiro: `C:\\Users\\<nome>\\...` viajava para o ledger e, de lá, para
 * qualquer artefato de release construído a partir dele. Documentação que
 * descreve a intenção em vez do comportamento é pior do que documentação
 * nenhuma — quem lê para de conferir.
 *
 * ═══ O QUE A REDAÇÃO PRESERVA, DE PROPÓSITO ═══
 *
 * O caminho RELATIVO sobrevive. `<HOME>/proj/src/a.js` continua dizendo qual
 * arquivo falhou, que é o dado de que a auditoria precisa; o que some é a
 * identidade de quem rodou e a topografia da máquina. Redigir o caminho inteiro
 * tornaria o ledger inútil para depurar, e um ledger inútil é abandonado — que é
 * a forma mais completa de perder a auditoria.
 */
export function sanitizar(texto, { env = process.env } = {}) {
  if (texto === null || texto === undefined) return null
  return redigirSegredos(redigirCaminhos(String(texto), env)).slice(0, 500)
}

const REDIGIDO = "[REDIGIDO]"

/** O que substitui uma raiz pessoal. Estável, para o ledger comparar. */
export const RAIZ_REDIGIDA = "<HOME>"

/**
 * As raízes pessoais DESTA máquina, lidas do ambiente.
 *
 * `HOMEDRIVE` + `HOMEPATH` entra porque no Windows é comum `USERPROFILE` estar
 * ausente em serviço e o par existir. O piso de comprimento evita que um
 * ambiente com `HOME=/` transforme toda barra do texto em `<HOME>`.
 */
export function raizesPessoais(env = process.env) {
  const combinado = env.HOMEDRIVE && env.HOMEPATH ? `${env.HOMEDRIVE}${env.HOMEPATH}` : null
  return [...new Set([env.HOME, env.USERPROFILE, combinado]
    .filter((r) => typeof r === "string" && r.length >= 4)
    .map(barrasNormalizadas))]
}

/**
 * Barra invertida vira barra. É o que permite UMA regra cobrir os dois sistemas.
 *
 * O texto persistido muda de forma, e isso é deliberado: fidelidade de byte numa
 * mensagem de erro vale menos do que a garantia de que a mesma regra vale no
 * Windows e no POSIX. Duas regras paralelas divergem, e a que diverge é sempre a
 * que ninguém roda.
 */
const barrasNormalizadas = (t) => t.replace(/\\/g, "/")

const escaparRegex = (t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")

/**
 * A raiz pessoal ESTRUTURAL, para caminhos que não são desta máquina.
 *
 * Um relatório vindo do CI ou de outro operador carrega `/home/runner` ou
 * `C:/Users/outra-pessoa`, e nenhum dos dois está no ambiente daqui. Depender só
 * de `HOME` deixaria passar exatamente o caminho de que ninguém é dono nesta
 * máquina — e portanto o que ninguém revisaria.
 */
const RAIZ_ESTRUTURAL = /(?:[A-Za-z]:)?\/(?:Users|home)\/[^/\s"'`;:,)\]}]+/gi

function redigirCaminhos(texto, env) {
  const normalizado = barrasNormalizadas(texto)
  const comRaizes = raizesPessoais(env).reduce(
    (t, raiz) => t.replace(new RegExp(escaparRegex(raiz), "gi"), RAIZ_REDIGIDA),
    normalizado,
  )
  return comRaizes.replace(RAIZ_ESTRUTURAL, RAIZ_REDIGIDA)
}

const redigirSegredos = (t) => t
  .replace(/(Bearer|token|password|secret|api[_-]?key)[=:\s]+\S+/gi, `$1=${REDIGIDO}`)
  .replace(/\b[A-Za-z0-9_-]{20,}\b/g, REDIGIDO)

/**
 * Sanitiza QUALQUER valor: erro, objeto aninhado, lista ou texto.
 *
 * ═══ O STACK NÃO É PERSISTIDO ═══
 *
 * Um stack é a estrutura de diretórios da máquina inteira, quadro a quadro, e o
 * que ele acrescenta ao ledger — em que linha estourou — já está na mensagem
 * quando a mensagem foi escrita direito. Persistir stack seria trocar um dado
 * marginal por dezenas de caminhos.
 *
 * `sanitizar` continua valendo para ele: quem QUISER logar um stack em outro
 * lugar recebe a mesma redação. O que não acontece é ele entrar aqui por
 * omissão.
 *
 * `cause` ENTRA, porque é a razão real de metade dos erros embrulhados, e vem
 * sanitizada como o resto.
 */
export function sanitizarProfundo(valor, { env = process.env, profundidade = 4 } = {}) {
  if (profundidade <= 0) return REDIGIDO
  if (valor instanceof Error) return textoDoErro(valor, { env, profundidade })
  if (Array.isArray(valor)) return valor.map((v) => sanitizarProfundo(v, { env, profundidade: profundidade - 1 }))
  if (typeof valor === "string") return sanitizar(valor, { env })
  if (naoEhObjeto(valor)) return valor
  return Object.fromEntries(Object.entries(valor)
    .map(([k, v]) => [k, sanitizarProfundo(v, { env, profundidade: profundidade - 1 })]))
}

function textoDoErro(erro, { env, profundidade }) {
  const causa = erro.cause === undefined || erro.cause === null
    ? null
    : sanitizarProfundo(erro.cause, { env, profundidade: profundidade - 1 })
  const partes = [sanitizar(erro.message, { env }), causa === null ? null : `causa: ${textoDaCausa(causa)}`]
  return partes.filter(Boolean).join(" | ").slice(0, 500)
}

const textoDaCausa = (c) => (typeof c === "string" ? c : JSON.stringify(c))

// ── Checkpoint: projeção verificável ───────────────────────────────────────

/**
 * Projeta um checkpoint a partir do journal, ANCORADO no ponto exato.
 *
 * O checkpoint carrega `journalSeq` e `journalHash` do topo do ledger no momento
 * da projeção. É isso que o torna verificável: qualquer um pode refazer a conta
 * e conferir. Um checkpoint sem âncora é uma afirmação sobre um estado que
 * ninguém sabe qual era.
 */
export function projetarCheckpoint(journal, campos = {}) {
  if (naoEhObjeto(journal) || !journal.missionId) throw new Error("journal ausente ou sem missão")
  return Object.freeze({
    ...campos,
    missionId: journal.missionId,
    checkpointSchema: MISSION_CHECKPOINT_SCHEMA,
    journalSeq: journal.nextSeq - 1,
    journalHash: journal.headHash,
  })
}

/**
 * Registra um checkpoint. CONSOME o §25.2 do PRD52 para validar.
 *
 * Recusa checkpoint de outra missão e checkpoint cuja âncora não bate com o
 * journal — nos dois casos o checkpoint estaria falando de outro ledger.
 */
export function registrarCheckpoint(journal, checkpoint) {
  const problema = problemaDoCheckpoint(journal, checkpoint)
  if (problema) throw new Error(`checkpoint recusado: ${problema}`)
  return anexar(journal, {
    type: "checkpoint",
    // SEM `?? null`: o §25.2 exige `currentTaskId`, e `problemaDoCheckpoint`
    // recusa antes de chegar aqui -- inclusive `null` explicito, porque
    // `camposObrigatorios` trata `null` como ausencia. O fallback era
    // inalcancavel e sugeria um caso que o schema nao permite.
    nodeId: checkpoint.currentTaskId,
    attemptId: null,
    leaseId: checkpoint.leaseId ?? null,
    checkpoint: Object.freeze({ ...checkpoint }),
    at: checkpoint.createdAt,
  })
}

const CHECKPOINT_IMPOSSIVEL = Object.freeze([
  { quando: (j) => naoEhObjeto(j) || !j.missionId, motivo: () => "journal ausente ou sem missão" },
  { quando: (j, c) => problemasDoCheckpoint(c).length > 0, motivo: (j, c) => `não satisfaz o §25.2: ${problemasDoCheckpoint(c).join("; ")}` },
  {
    quando: (j, c) => c.missionId !== j.missionId,
    motivo: (j, c) => `checkpoint de outra missão: \`${c.missionId}\` num journal de \`${j.missionId}\``,
  },
  {
    quando: (j, c) => c.journalHash !== undefined && c.journalHash !== j.headHash,
    motivo: () => "âncora divergente: o `journalHash` não é o topo deste ledger — o checkpoint fala de outro journal",
  },
  {
    quando: (j, c) => c.journalSeq !== undefined && c.journalSeq !== j.nextSeq - 1,
    motivo: (j, c) => `âncora divergente: \`journalSeq\` ${c.journalSeq} não é o topo (${j.nextSeq - 1})`,
  },
])

function problemaDoCheckpoint(journal, checkpoint) {
  const achado = CHECKPOINT_IMPOSSIVEL.find((r) => r.quando(journal, checkpoint))
  return achado ? achado.motivo(journal, checkpoint) : null
}

// ── Integridade ─────────────────────────────────────────────────────────────

/**
 * A cadeia está intacta?
 *
 * Devolve a lista de problemas, cada um com o `seq` onde foi visto. A cadeia
 * detecta alteração, remoção, reordenação e truncamento — mas NÃO substitui a
 * validação de schema, que roda junto: um evento bem encadeado com campo
 * faltando é íntegro e inválido.
 */
export function verificarIntegridade(journal) {
  if (naoEhObjeto(journal)) return ["journal ausente"]
  if (journal.schemaVersion !== MISSION_JOURNAL_SCHEMA) {
    return [`versão de journal desconhecida: ${JSON.stringify(journal.schemaVersion)} — ler o que não se entende é interpretar`]
  }
  const problemas = []
  let esperadoPrev = HASH_GENESE
  for (const [i, e] of (journal.events || []).entries()) {
    problemas.push(...problemasDoElo(e, i, esperadoPrev, journal.missionId))
    // `e && e.hash`: o elo seguinte precisa de um `prevHash` esperado mesmo
    // quando ESTE elo não é um registro. Sem a guarda, um `null` na lista
    // ESTOURAVA aqui com `TypeError` — e o verificador de integridade, que
    // existe justamente para REPORTAR corrupção, morria ao encontrar uma.
    // Medido: `null` estourava; `"x"` e `42` eram reportados. Um journal
    // corrompido no ponto errado derrubava o leitor em vez de ser acusado.
    esperadoPrev = e && e.hash
  }
  problemas.push(...problemasDoTopo(journal, esperadoPrev))
  return problemas
}

/**
 * As perguntas que um elo precisa responder. Tabela — cada linha é um dos
 * ataques que a cadeia existe para detectar, e a mensagem nomeia qual.
 */
const REGRAS_DO_ELO = Object.freeze([
  {
    quando: (e) => !VERSOES_DE_EVENTO.includes(e.schemaVersion),
    problema: (e) => `versão de evento desconhecida: ${JSON.stringify(e.schemaVersion)}`,
  },
  { quando: (e, ctx) => e.missionId !== ctx.missionId, problema: (e) => `evento de outra missão (\`${e.missionId}\`)` },
  { quando: (e, ctx) => e.seq !== ctx.i, problema: (e) => `sequência fora de ordem ou com lacuna (evento diz ${e.seq})` },
  { quando: (e, ctx) => e.prevHash !== ctx.esperadoPrev, problema: () => "cadeia rompida — `prevHash` não aponta para o evento anterior" },
  { quando: (e) => e.eventId !== idDoEvento(e), problema: () => "conteúdo ALTERADO — o `eventId` não corresponde ao corpo" },
  { quando: (e) => e.hash !== hashDoEvento(e), problema: () => "`hash` não corresponde ao elo" },
])

function problemasDoElo(e, i, esperadoPrev, missionId) {
  if (naoEhObjeto(e)) return [`seq ${i}: evento não é objeto`]
  const ctx = { i, esperadoPrev, missionId }
  return REGRAS_DO_ELO.filter((r) => r.quando(e, ctx)).map((r) => `seq ${i}: ${r.problema(e, ctx)}`)
}

/** O topo do journal precisa concordar com o último elo — senão houve truncamento. */
function problemasDoTopo(journal, esperadoPrev) {
  const p = []
  if (journal.headHash !== esperadoPrev) p.push("`headHash` não corresponde ao último evento — journal truncado ou adulterado")
  if (journal.nextSeq !== (journal.events || []).length) p.push(`\`nextSeq\` (${journal.nextSeq}) não corresponde à quantidade de eventos (${(journal.events || []).length})`)
  return p
}

export const journalIntegro = (j) => verificarIntegridade(j).length === 0

// ── Estado: a dobra pura ────────────────────────────────────────────────────

/**
 * O estado reconstruído. DOBRA PURA — sem relógio, sem I/O, sem efeito.
 *
 * FALHA FECHADA em journal corrompido: um ledger que se deixa ler pela metade
 * produz um estado que parece completo.
 *
 * `inconclusive` é a lista que mais importa: intents sem desfecho. É o rastro de
 * algo que começou e ninguém sabe como terminou — e o §2.2 proíbe tratar isso
 * como sucesso ou repetir automaticamente.
 */
export function estadoDoJournal(journal) {
  const problemas = verificarIntegridade(journal)
  if (problemas.length > 0) throw new Error(`journal íntegro é pré-requisito para ler estado: ${problemas.join("; ")}`)

  const intents = journal.events.filter((e) => e.type === "intent")
  const terminais = new Map(journal.events.filter((e) => TIPOS_TERMINAIS.includes(e.type)).map((e) => [e.attemptId, e]))
  const checkpoints = journal.events.filter((e) => e.type === "checkpoint")

  return Object.freeze({
    missionId: journal.missionId,
    eventCount: journal.events.length,
    headHash: journal.headHash,
    attempts: intents.length,
    byOutcome: Object.freeze(Object.fromEntries(
      TIPOS_TERMINAIS.map((t) => [t, [...terminais.values()].filter((e) => e.type === t).length]))),
    inconclusive: Object.freeze(intents.filter((i) => !terminais.has(i.attemptId)).map((i) => i.attemptId)),
    usage: somarUso(terminais),
    lastCheckpoint: checkpoints.length > 0 ? checkpoints[checkpoints.length - 1].checkpoint : null,
    idempotencyKeys: Object.freeze(intents.map((i) => i.idempotencyKey)),
  })
}

/**
 * O uso soma SÓ o que tem desfecho registrado.
 *
 * Somar intent pendente contaria consumo que talvez não tenha acontecido, e um
 * budget inflado por trabalho que não ocorreu bloquearia a missão por engano.
 */
function somarUso(terminais) {
  const soma = {}
  for (const t of terminais.values()) {
    // `t.usage` SEM fallback: `registrarResultado` sempre escreve o campo
    // (`{ ...(outcome.usage || {}) }`), entao todo terminal do journal o tem. O
    // `|| {}` daqui era inalcancavel. Os outros dois fallbacks FICAM: dimensao
    // nova comeca em zero, e valor ilegivel conta zero em vez de envenenar a
    // soma com `NaN` -- os dois sao alcancaveis e tem teste.
    for (const [k, v] of Object.entries(t.usage)) soma[k] = (soma[k] || 0) + (Number(v) || 0)
  }
  return Object.freeze(soma)
}

/** O desfecho registrado de uma tentativa, ou `null` se ela está inconclusiva. */
export const desfechoDe = (journal, attemptId) => {
  const t = terminalDe(journal, attemptId)
  return t ? Object.freeze({ type: t.type, detail: t.detail, usage: t.usage, at: t.at }) : null
}

// ── Replay ──────────────────────────────────────────────────────────────────

/**
 * Reconstrói o journal a partir de uma lista de eventos.
 *
 * RECONSTRUIR NÃO É RETOMAR. Devolve ledger e estado; não continua a missão, não
 * agenda e NUNCA executa efeito — nenhum adapter é chamado aqui, e há teste
 * cobrando isso.
 *
 * A reconstrução REANEXA cada evento pelo caminho normal, o que revalida schema,
 * ordem causal e cadeia. Um evento adulterado não sobrevive: o `hash`
 * recalculado não bate com o que veio.
 */
export function replayDoJournal({ missionId, events = [], missao = null } = {}) {
  if (!Array.isArray(events)) throw new Error("replay sem lista de eventos")
  // A CADEIA VEM PRIMEIRO, e a ordem é o contrato: num journal adulterado, os
  // anchors também são texto adulterado, e acusá-los de "outra árvore" mandaria
  // procurar a árvore errada quando o problema é que o arquivo foi mexido.
  const recebidos = problemasDaCadeiaRecebida(missionId, events)
  if (recebidos.length > 0) throw new Error(`replay recusado — cadeia recebida não confere: ${recebidos.join("; ")}`)

  const divergentes = ancorasDivergentes(events, missao)
  if (divergentes.length > 0) throw new Error(`replay recusado — intent de outra árvore: ${divergentes.join("; ")}`)

  const journal = events.reduce(aplicarEvento, abrirJournal({ missionId }))
  return Object.freeze({ journal: exigirIntegro(journal), state: estadoDoJournal(journal) })
}

/**
 * A POS-CONDICAO do replay: o que sai da reaplicacao e integro.
 *
 * Inalcancavel pela API publica, e de proposito: cada evento e reaplicado pelo
 * caminho normal de append, que mantem a cadeia por construcao, entao o journal
 * reconstruido nunca sai inconsistente. Extraida em vez de apagada, pelo mesmo
 * motivo da pos-condicao da lease -- ela protege contra mudanca futura em
 * `aplicarEvento`, `reaplicarIntent` ou `anexar` que quebre a cadeia, e apagar
 * trocaria uma garantia por silencio.
 *
 * Como funcao, ela vira EXERCITAVEL: chama-se com um journal quebrado e observa-
 * se a recusa, sem precisar forjar uma reaplicacao impossivel.
 */
export function exigirIntegro(journal) {
  const problemas = verificarIntegridade(journal)
  if (problemas.length > 0) throw new Error(`replay produziu journal inconsistente: ${problemas.join("; ")}`)
  return journal
}

/**
 * A CADEIA RECEBIDA É VERIFICADA ANTES DE QUALQUER REAPLICAÇÃO.
 *
 * ACHADO QUE ORIGINOU ESTA FUNÇÃO, e ele quase passou: sem esta checagem, o
 * replay de um evento ADULTERADO não reclamava. Ele reconstruía um journal
 * INTERNAMENTE CONSISTENTE com o conteúdo mexido — porque `anexar` recalcula
 * `eventId` e `hash` a partir do corpo que recebeu. A adulteração só apareceria
 * para quem já tivesse o `headHash` original guardado em outro lugar.
 *
 * Os eventos carregam a própria cadeia. Verificá-los COMO VIERAM é o que
 * transforma "detectável por quem tiver a âncora" em "recusado aqui".
 */
function problemasDaCadeiaRecebida(missionId, events) {
  if (events.length === 0) return []
  const semCadeia = events.filter((e) => naoEhObjeto(e) || !e.hash || !e.eventId)
  if (semCadeia.length > 0) return [`${semCadeia.length} evento(s) sem cadeia própria — evento de journal sempre carrega \`eventId\` e \`hash\``]

  return verificarIntegridade({
    schemaVersion: MISSION_JOURNAL_SCHEMA,
    missionId,
    events,
    headHash: events[events.length - 1].hash,
    nextSeq: events.length,
  })
}

/**
 * OS ANCHORS DO INTENT CONTRA OS DA MISSÃO (S54.4f).
 *
 * Só é cobrado quando a missão é fornecida — um replay que só quer reconstruir o
 * ledger não precisa dela, e exigi-la sempre quebraria a leitura de um journal
 * órfão, que é uma operação legítima de diagnóstico.
 *
 * Quando ela vem, a cobrança é dura: um intent que declare outro `sourceCommit`
 * ou outro `workspaceSnapshotHash` descreve trabalho feito sobre uma árvore que
 * não é a desta missão, e reconstruir isso como se fosse dela seria costurar
 * duas histórias numa.
 */
function ancorasDivergentes(events, missao) {
  if (naoEhObjeto(missao)) return []
  return events
    .filter((e) => !naoEhObjeto(e) && e.type === "intent")
    .flatMap((e) => ANCORAS_COBRADAS
      .filter((a) => e[a] !== null && e[a] !== undefined && e[a] !== missao[a])
      .map((a) => `seq ${e.seq}: \`${a}\` do intent é ${JSON.stringify(e[a])}, a missão fixou ${JSON.stringify(missao[a])}`))
}

const ANCORAS_COBRADAS = Object.freeze(["sourceCommit", "workspaceSnapshotHash"])

function aplicarEvento(journal, evento) {
  if (naoEhObjeto(evento) || !TIPOS_DE_EVENTO.includes(evento.type)) {
    throw new Error(`evento de tipo desconhecido no replay: ${JSON.stringify(evento && evento.type)}`)
  }
  if (evento.type === "intent") return reaplicarIntent(journal, evento)
  if (evento.type === "checkpoint") return registrarCheckpoint(journal, evento.checkpoint)
  return registrarResultado(journal, evento)
}

/**
 * O intent reaplicado precisa produzir o MESMO `attemptId`.
 *
 * Ele é derivado da missão e da chave, não da posição — então reaplicar num
 * prefixo diferente dá o mesmo id. Se divergir, o evento veio adulterado, e
 * aceitar a divergência deixaria os desfechos apontando para o vazio.
 */
function reaplicarIntent(journal, evento) {
  const r = registrarTentativa(journal, evento)
  if (r.deduplicated) throw new Error(`chave de idempotência repetida no replay: \`${evento.idempotencyKey}\``)
  if (r.attemptId !== evento.attemptId) {
    throw new Error(`\`attemptId\` divergente no replay: evento diz \`${evento.attemptId}\`, o conteúdo produz \`${r.attemptId}\``)
  }
  return r.journal
}

/** A impressão do ledger inteiro — é o `headHash`, e ele já cobre a cadeia toda. */
export const impressaoDoJournal = (journal) => journal.headHash
