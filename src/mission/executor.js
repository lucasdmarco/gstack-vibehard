/**
 * EXECUTOR DE UMA TENTATIVA (S54.4d, parte 2).
 *
 * Roda UM efeito injetado, UMA vez, e devolve. Não itera, não agenda, não retoma
 * e não paraleliza — o singular está no nome e no contrato.
 *
 * ═══ A FRONTEIRA DO IMPOSSÍVEL ═══
 *
 * ESTE MÓDULO NÃO ENTREGA EXACTLY-ONCE, e não há como entregar daqui.
 *
 * O ledger e o efeito externo vivem em mundos diferentes. Registrar o intent
 * ANTES de agir REDUZ a janela de incerteza — passa a existir rastro do que
 * ia acontecer —, mas não a fecha: um crash DEPOIS do efeito e ANTES do outcome
 * deixa um intent sem desfecho, e daqui é impossível saber se o efeito ocorreu.
 *
 * Só duas coisas fechariam essa janela, e nenhuma está sob controle deste
 * módulo:
 *
 *   • uma chave de idempotência ACEITA PELO DESTINO, de modo que repetir o
 *     efeito seja provadamente inócuo; ou
 *   • uma transação compartilhada entre o ledger e o destino.
 *
 * Sem uma das duas, o estado honesto é `inconclusive`, e ele EXIGE
 * reconciliação — que é falar com o destino e perguntar. Este módulo não
 * reconcilia (`reconciliarEfeito` está proibida na fronteira até ter desenho
 * próprio) e NUNCA repete automaticamente: repetir um efeito que talvez tenha
 * acontecido é a forma mais cara de fingir exactly-once.
 *
 * O contrato, então, é AT-MOST-ONCE POR TENTATIVA com rastro durável, e
 * `inconclusive` é uma resposta legítima — não uma falha do desenho.
 *
 * ═══ SEGURANÇA ═══
 *
 * Os adapters entram por INJEÇÃO. Não há import de `child_process` aqui, não há
 * string de shell, e quando houver subprocesso o argv será estruturado. O que
 * este módulo faz é chamar uma função que alguém entregou — e chamar UMA vez.
 */

import { naoEhObjeto } from "../meta/schema-rules.js"

/** O positivo, escrito uma vez. Negação dupla em tabela de regra é onde se erra. */
const ehObjeto = (v) => !naoEhObjeto(v)
import { autorizacaoDaLease, consumirBudget } from "./lease.js"
import { registrarTentativa, registrarResultado, desfechoDe, sanitizarProfundo } from "./journal.js"
import { problemasDoVeredito } from "./drift.js"

export const MISSION_EXECUTOR_SCHEMA = "gstack.mission-executor.v1"

/**
 * Os desfechos que o executor devolve. FECHADO.
 *
 * `inconclusive` não é erro: é o estado de quem agiu e não conseguiu registrar o
 * desfecho. Ele existe justamente porque exactly-once não existe daqui.
 */
export const RESULTADOS_DO_EXECUTOR = Object.freeze([
  "succeeded", "failed", "timed_out", "cancelled", "rejected", "inconclusive", "replayed",
])

/** O que o adapter pode devolver como desfecho de um efeito. FECHADO. */
export const DESFECHOS_DO_ADAPTER = Object.freeze(["succeeded", "failed", "timed_out", "cancelled"])

/**
 * Executa UMA tentativa.
 *
 * A ordem é o contrato inteiro:
 *
 *   1. valida missão, nó, estado e lease — ANTES de qualquer efeito;
 *   2. registra o intent — durável, antes do efeito;
 *   3. chama o adapter, UMA vez;
 *   4. registra o outcome — durável, depois do efeito.
 *
 * Se a chave de idempotência já tem desfecho TERMINAL, o passo 3 NÃO acontece: o
 * resultado registrado é devolvido. Se ela tem intent SEM desfecho, o passo 3
 * também não acontece — é `inconclusive`, e repetir seria fabricar exactly-once.
 */
export async function executarTentativa({
  journal, missao, no, lease, intent, adapter, verificarDrift, grafo = null, agora, contexto = null,
} = {}) {
  const entrada = { journal, missao, no, lease, intent, adapter, verificarDrift, grafo, agora, contexto }
  const recusa = recusaDeEntrada(entrada)
  if (recusa) return resultado({ journal, status: "rejected", reason: recusa })

  const negacao = autorizacaoDaLease(lease, acaoDaTentativa(intent), { agora, contexto })
  if (!negacao.authorized) return resultado({ journal, status: "rejected", reason: `lease: ${negacao.reason}` })

  // O DRIFT É VERIFICADO IMEDIATAMENTE ANTES DO INTENT, e depois da lease de
  // propósito: negar por drift uma ação que nem estava autorizada diria a coisa
  // errada a quem for corrigir. Falha aqui produz ZERO intent e ZERO chamada ao
  // adapter — o ledger não ganha evento porque não houve o que registrar.
  const anchors = anchorsDaMissao(missao, entrada.grafo)
  const doDrift = vereditoDoDrift(verificarDrift, anchors)
  if (doDrift.problemas.length > 0) {
    return resultado({ journal, status: "rejected", reason: `drift: ${doDrift.problemas.join("; ")}` })
  }

  return await executarComRegistro({ ...entrada, anchors, veredito: doDrift.veredito })
}

/**
 * Chama o verificador injetado e valida o que ele devolveu.
 *
 * Verificador que LANÇA é recusa, não exceção que sobe: uma falha ao verificar é
 * indistinguível, do lado de cá, de um workspace que mudou — e as duas têm a
 * mesma resposta, que é não executar.
 */
function vereditoDoDrift(verificarDrift, anchors) {
  try {
    const veredito = verificarDrift(anchors)
    return { veredito, problemas: problemasDoVeredito(veredito, anchors) }
  } catch (e) {
    return { veredito: null, problemas: [`verificação falhou: ${sanitizarProfundo(e)}`] }
  }
}

// ── 1. Validação, antes de qualquer efeito ─────────────────────────────────

const RECUSAS_DE_ENTRADA = Object.freeze([
  { quando: (e) => naoEhObjeto(e.journal), motivo: () => "journal ausente" },
  { quando: (e) => naoEhObjeto(e.missao) || !e.missao.missionId, motivo: () => "missão ausente" },
  {
    quando: (e) => e.journal.missionId !== e.missao.missionId,
    motivo: (e) => `journal é da missão \`${e.journal.missionId}\`, e a missão é \`${e.missao.missionId}\``,
  },
  { quando: (e) => naoEhObjeto(e.no) || !e.no.id, motivo: () => "nó ausente" },
  {
    // Só nó PRONTO executa. `pending` ainda tem dependência aberta; terminal já
    // terminou. Executar em qualquer um dos dois seria agir fora do grafo.
    quando: (e) => e.no.state !== "ready",
    motivo: (e) => `nó \`${e.no.key ?? e.no.id}\` está \`${e.no.state}\`, e só \`ready\` executa`,
  },
  { quando: (e) => naoEhObjeto(e.lease), motivo: () => "lease ausente" },
  {
    // A GUARDA ESTAVA INVERTIDA e deixava passar lease de outra missão: escrita
    // como `naoEhObjeto(lease) && ...`, ela nunca dispara quando a lease É um
    // objeto — que é o único caso em que a pergunta importa. `ehObjeto` existe
    // para que a leitura não dependa de acertar a negação.
    quando: (e) => ehObjeto(e.lease) && e.lease.missionId !== e.missao.missionId,
    motivo: (e) => `lease é da missão \`${e.lease.missionId}\` — permissão dada para outro trabalho`,
  },
  { quando: (e) => naoEhObjeto(e.intent), motivo: () => "intent ausente" },
  { quando: (e) => ehObjeto(e.intent) && !e.intent.idempotencyKey, motivo: () => "intent sem `idempotencyKey`" },
  { quando: (e) => typeof e.adapter !== "function", motivo: () => "adapter não é função — o executor não escolhe o que roda" },
  {
    // FUNÇÃO, nunca veredito pronto. Aceitar um veredito já calculado deixaria o
    // MOMENTO da verificação nas mãos de quem chama — e uma observação feita
    // minutos antes descreve uma árvore que pode já ter mudado. Exigir a função
    // é o que permite chamá-la imediatamente antes do intent.
    quando: (e) => typeof e.verificarDrift !== "function",
    motivo: () => "`verificarDrift` não é função — veredito pronto deixaria o momento da verificação com o chamador",
  },
  { quando: (e) => !e.agora, motivo: () => "sem relógio: `agora` é injetado, nunca lido do processo" },
])

function recusaDeEntrada(entrada) {
  const achado = RECUSAS_DE_ENTRADA.find((r) => r.quando(entrada))
  return achado ? achado.motivo(entrada) : null
}

/**
 * Os anchors IMUTÁVEIS que o verificador de drift recebe.
 *
 * Vêm da MISSÃO e do grafo, nunca do intent: o intent é o pedido, e um pedido
 * que declarasse os próprios anchors poderia declarar os que lhe convêm.
 */
export const anchorsDaMissao = (missao, grafo) => Object.freeze({
  missionId: missao.missionId,
  sourceCommit: missao.sourceCommit,
  workspaceSnapshotHash: missao.workspaceSnapshotHash,
  graphHash: grafo ? grafo.graphHash : undefined,
})

/** As dimensões de escopo que a lease do §25.1 cobre. */
const DIMENSOES_DE_ESCOPO = Object.freeze(["paths", "tools", "commands", "externalEffects"])

/**
 * A ação que a lease precisa cobrir. Derivada do intent, nunca inventada.
 *
 * Dimensão ausente vira lista VAZIA, e vazia não cobre nada — é o fail-closed do
 * §25.1. Omitir `tools` não pode significar "todas as ferramentas".
 */
function acaoDaTentativa(intent) {
  const escopo = intent.scope || {}
  const listas = Object.fromEntries(DIMENSOES_DE_ESCOPO.map((d) => [d, [...(escopo[d] || [])]]))
  return { ...listas, network: escopo.network === true, cost: intent.cost || {} }
}

// ── 2. O histórico decide antes de qualquer efeito novo ────────────────────

/**
 * A DEDUPLICAÇÃO ACONTECE NO REGISTRO, e não numa consulta separada antes dele.
 *
 * Perguntar "já existe?" e depois registrar seriam dois passos, e entre eles
 * cabe outra tentativa com a mesma chave — as duas passariam pela consulta e as
 * duas executariam. `registrarTentativa` decide e registra no mesmo movimento,
 * devolvendo `deduplicated`, e é essa indivisibilidade que impede duas
 * tentativas concorrentes de agirem juntas.
 */

/** Os campos que o journal exige de um intent, montados a partir do pedido. */
const intentCompleto = (missao, intent) => ({
  nodeId: intent.nodeId,
  leaseId: intent.leaseId,
  idempotencyKey: intent.idempotencyKey,
  authority: intent.authority,
  scope: intent.scope,
  budget: intent.budget,
  inputHash: intent.inputHash,
  at: intent.at,
})

// ── 3 e 4. Registrar, agir uma vez, registrar ──────────────────────────────

async function executarComRegistro({ journal, missao, no, lease, intent, adapter, agora, anchors, veredito }) {
  const pedido = {
    ...intentCompleto(missao, intent),
    nodeId: intent.nodeId ?? no.id,
    at: agora,
    // Os ANCHORS entram no intent para que o replay possa cobrá-los da missão.
    // Sem isso, o ledger registraria que algo foi tentado sem dizer sobre QUE
    // árvore — e o §2.2 chama isso de evidência parcial tratada como conclusão.
    sourceCommit: anchors.sourceCommit,
    workspaceSnapshotHash: anchors.workspaceSnapshotHash,
    graphHash: anchors.graphHash ?? null,
    observationHash: veredito.observationHash,
  }
  const registrado = registrarTentativa(journal, pedido)

  // DEDUPLICADO: já havia intent com esta chave. Nada é executado — o efeito ou
  // já aconteceu (e tem desfecho) ou está inconclusivo. Nos dois casos, repetir
  // seria decidir por cima de uma decisão anterior.
  if (registrado.deduplicated) return decisaoDeChaveConhecida(journal, registrado.attemptId)

  const chamada = await chamarAdapterUmaVez(adapter, { missao, no, lease, intent, attemptId: registrado.attemptId })

  // CRASH AQUI deixa o intent sem desfecho, e é exatamente o `inconclusive` que
  // a próxima chamada encontrará. É a janela que não fecha daqui.
  if (chamada.inconclusive) {
    return resultado({ journal: registrado.journal, status: "inconclusive", attemptId: registrado.attemptId, reason: chamada.reason })
  }

  const comOutcome = registrarResultado(registrado.journal, {
    attemptId: registrado.attemptId,
    type: chamada.type,
    detail: chamada.detail,
    usage: chamada.usage,
    at: agora,
  })

  return resultado({
    journal: comOutcome,
    status: chamada.type,
    attemptId: registrado.attemptId,
    // O consumo REAL entra na lease mesmo estourando o teto: o gasto aconteceu.
    // Quem recusa a PRÓXIMA ação é `autorizacaoDaLease`, na chamada seguinte.
    lease: consumirBudget(lease, chamada.usage),
    detail: chamada.detail,
    usage: chamada.usage,
  })
}

/** Chave conhecida: devolve o que está registrado, sem tocar no adapter. */
function decisaoDeChaveConhecida(journal, attemptId) {
  const desfecho = desfechoDe(journal, attemptId)
  if (desfecho) {
    return resultado({
      journal, status: "replayed", attemptId,
      reason: `desfecho já registrado: ${desfecho.type}`,
      replayedOutcome: desfecho, detail: desfecho.detail, usage: desfecho.usage,
    })
  }
  return resultado({
    journal, status: "inconclusive", attemptId,
    reason: "intent sem desfecho — o efeito pode ter acontecido; exige reconciliação, nunca repetição automática",
  })
}

/**
 * Chama o adapter EXATAMENTE uma vez, e traduz o que ele devolver.
 *
 * O adapter que LANÇA vira `inconclusive`, e essa é a escolha mais importante da
 * função: uma exceção não diz se o efeito aconteceu antes dela. Tratá-la como
 * `failed` afirmaria que nada ocorreu — uma afirmação que ninguém pode fazer
 * daqui. Adapter que sabe que falhou ANTES de agir tem como dizer: devolve
 * `{ type: "failed" }` em vez de lançar.
 */
async function chamarAdapterUmaVez(adapter, ctx) {
  try {
    return traduzirResposta(await adapter(ctx))
  } catch (e) {
    return { inconclusive: true, reason: `adapter lançou: ${sanitizarProfundo(e)} — exceção não diz se o efeito ocorreu` }
  }
}

/** Resposta fora do vocabulário é `inconclusive`: não se sabe o que aconteceu. */
function traduzirResposta(r) {
  if (naoEhObjeto(r) || !DESFECHOS_DO_ADAPTER.includes(r.type)) {
    return { inconclusive: true, reason: `adapter devolveu desfecho fora do vocabulário: ${JSON.stringify(r && r.type)}` }
  }
  return { type: r.type, detail: sanitizarProfundo(r.detail), usage: { ...(r.usage || {}) } }
}

const resultado = (campos) => Object.freeze({
  schemaVersion: MISSION_EXECUTOR_SCHEMA,
  attemptId: null, reason: null, detail: null, usage: {}, lease: null, replayedOutcome: null,
  ...campos,
})
