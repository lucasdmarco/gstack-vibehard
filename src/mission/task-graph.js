/**
 * TASK GRAPH — a estrutura do trabalho de uma missão (PRD54 S54.4c).
 *
 * Um grafo de tarefas com dependências tipadas, validado como DAG, ordenado de
 * forma determinística e com estado por nó. É ESTRUTURA, e a palavra é a
 * fronteira do sprint: este módulo monta, valida, ordena, transiciona um nó e
 * serializa. Ele NÃO executa, NÃO agenda e NÃO retoma — um grafo que soubesse
 * rodar a si mesmo já seria o scheduler entrando por carona.
 *
 * NENHUM EFEITO COLATERAL. Nada aqui escreve em disco, spawna processo, lê
 * relógio ou sorteia. Toda função é pura, e é isso que torna o replay possível:
 * a mesma entrada produz o mesmo grafo, o mesmo `graphHash` e a mesma ordem.
 *
 * OS IDs SÃO DERIVADOS DO CONTEÚDO, não sorteados. `randomUUID` num grafo
 * quebraria o replay logo na primeira reexecução: o mesmo plano geraria ids
 * diferentes e o diff acusaria mudança onde não houve. O preço é que dois nós
 * idênticos colidem — e isso é uma FEATURE, porque duas tarefas com a mesma
 * chave, mesma missão e mesmas dependências são a mesma tarefa escrita duas
 * vezes.
 *
 * PROPAGAÇÃO FAIL-CLOSED. Nó que falha ou bloqueia contamina quem depende dele,
 * transitivamente. O contrário — deixar um dependente `pending` depois de o
 * requisito ter falhado — faria o grafo parecer pronto para continuar quando o
 * chão dele já caiu.
 */

import { createHash } from "node:crypto"
import { naoEhObjeto } from "../meta/schema-rules.js"

export const TASK_GRAPH_SCHEMA = "gstack.mission-task-graph.v1"

/**
 * Os estados de um nó. FECHADO, e cada um responde uma pergunta diferente:
 *
 *   pending   — ainda não pôde começar (dependência não satisfeita, ou nada rodou)
 *   ready     — todas as dependências concluíram; pode começar
 *   running   — começou
 *   done      — concluiu com sucesso
 *   failed    — concluiu reprovando
 *   blocked   — não vai começar porque algo antes falhou ou bloqueou
 *   skipped   — decisão de não executar; não é falha
 */
export const ESTADOS_DO_NO = Object.freeze([
  "pending", "ready", "running", "done", "failed", "blocked", "skipped",
])

/** O estado em que TODO nó nasce. Explícito, nunca inferido. */
export const ESTADO_INICIAL = "pending"

/** Os estados que encerram um nó — dele não se sai. */
export const ESTADOS_TERMINAIS = Object.freeze(["done", "failed", "blocked", "skipped"])

/**
 * As transições permitidas. TABELA FECHADA: o que não está aqui não acontece.
 *
 * Terminal não transiciona — nem para si mesmo. Um `done` que pudesse virar
 * `running` desfaria um resultado já registrado, e o journal do S54.4d passaria
 * a contar duas histórias sobre o mesmo nó.
 */
export const TRANSICOES = Object.freeze({
  pending: Object.freeze(["ready", "blocked", "skipped"]),
  ready: Object.freeze(["running", "blocked", "skipped"]),
  running: Object.freeze(["done", "failed", "blocked"]),
  done: Object.freeze([]),
  failed: Object.freeze([]),
  blocked: Object.freeze([]),
  skipped: Object.freeze([]),
})

/** Os estados que CONTAMINAM quem depende — a propagação fail-closed. */
const ESTADOS_QUE_CONTAMINAM = Object.freeze(["failed", "blocked"])

// ── Identidade determinística ───────────────────────────────────────────────

const sha256 = (t) => createHash("sha256").update(t).digest("hex")

/**
 * O id de um nó, DERIVADO do que ele é.
 *
 * Missão + chave + dependências ordenadas. As dependências entram porque a mesma
 * tarefa em posições diferentes do grafo é trabalho diferente; ordenadas porque
 * a ordem em que alguém as escreveu não muda o que elas são.
 */
export function idDoNo({ missionId, key, deps = [] }) {
  return sha256(JSON.stringify({ m: missionId, k: key, d: [...deps].sort() })).slice(0, 16)
}

// ── Construção ──────────────────────────────────────────────────────────────

/**
 * Monta o grafo a partir de tarefas declaradas.
 *
 * Cada tarefa é `{ key, deps }`, onde `deps` são CHAVES de outras tarefas — não
 * ids. Quem escreve o plano pensa em nomes; ids são detalhe de implementação, e
 * pedir que o autor calcule hashes seria transferir a ele um trabalho que a
 * máquina faz melhor.
 *
 * Devolve o grafo CONGELADO ou lança com todos os problemas de uma vez — não só
 * o primeiro. Um grafo com três erros consertado três vezes é três rodadas de
 * espera desnecessárias.
 */
export function construirTaskGraph({ missionId, tasks = [] } = {}) {
  const problemas = problemasDoPlano({ missionId, tasks })
  if (problemas.length > 0) throw new Error(`task graph inválido: ${problemas.join("; ")}`)

  const nos = montarNos(missionId, tasks)
  const grafo = {
    schemaVersion: TASK_GRAPH_SCHEMA,
    missionId,
    nodes: Object.freeze(nos),
    order: Object.freeze(ordemTopologica(nos)),
  }
  return Object.freeze({ ...grafo, graphHash: hashDoGrafo(grafo) })
}

export const buildTaskGraph = construirTaskGraph

/** Os nós, com id derivado, estado inicial explícito e deps já resolvidas em id. */
function montarNos(missionId, tasks) {
  const idPorChave = new Map(tasks.map((t) => [t.key, idDoNo({ missionId, key: t.key, deps: t.deps || [] })]))
  return tasks
    .map((t) => Object.freeze({
      id: idPorChave.get(t.key),
      key: t.key,
      deps: Object.freeze((t.deps || []).map((k) => idPorChave.get(k)).sort()),
      depKeys: Object.freeze([...(t.deps || [])].sort()),
      state: ESTADO_INICIAL,
    }))
    // Ordenar por id torna a lista independente da ordem de escrita do plano —
    // sem isso, dois planos com as mesmas tarefas em ordem diferente teriam
    // `graphHash` diferente e o replay acusaria mudança onde não houve.
    .sort((a, b) => a.id.localeCompare(b.id))
}

// ── Validação do plano ──────────────────────────────────────────────────────

/**
 * As regras do plano. Todas devolvem lista, e todas rodam — o autor recebe o
 * conjunto dos problemas, não o primeiro deles.
 */
export function problemasDoPlano({ missionId, tasks = [] } = {}) {
  if (!missionId) return ["sem `missionId` — um grafo órfão organiza o trabalho de quem?"]
  if (!Array.isArray(tasks)) return ["`tasks` não é lista"]
  const estruturais = tasks.flatMap((t, i) => problemasDaTarefa(t, i))
  if (estruturais.length > 0) return estruturais
  return [...chavesDuplicadas(tasks), ...depsInexistentes(tasks), ...autoDependencias(tasks), ...ciclos(tasks)]
}

function problemasDaTarefa(t, i) {
  if (naoEhObjeto(t)) return [`tarefa #${i} não é objeto`]
  if (!t.key || typeof t.key !== "string") return [`tarefa #${i} sem \`key\` legível`]
  if (t.deps !== undefined && !Array.isArray(t.deps)) return [`tarefa \`${t.key}\`: \`deps\` não é lista`]
  return []
}

const chavesDuplicadas = (tasks) => {
  const vistas = new Set()
  return tasks.filter((t) => (vistas.has(t.key) ? true : (vistas.add(t.key), false)))
    .map((t) => `chave duplicada: \`${t.key}\` — duas tarefas com o mesmo nome são a mesma tarefa escrita duas vezes`)
}

const depsInexistentes = (tasks) => {
  const chaves = new Set(tasks.map((t) => t.key))
  return tasks.flatMap((t) => (t.deps || []).filter((d) => !chaves.has(d))
    .map((d) => `\`${t.key}\` depende de \`${d}\`, que não existe no plano`))
}

/**
 * Self-edge é caso próprio, e não um ciclo qualquer.
 *
 * A busca de ciclos o encontraria, mas com a mensagem errada — "ciclo a → a"
 * manda procurar um caminho que não existe. Uma tarefa que depende de si mesma
 * é quase sempre um erro de digitação, e a mensagem precisa dizer isso.
 */
const autoDependencias = (tasks) => tasks.filter((t) => (t.deps || []).includes(t.key))
  .map((t) => `\`${t.key}\` depende de si mesma`)

/**
 * Ciclos, com o CAMINHO nomeado.
 *
 * DFS com três cores. Dizer só "há um ciclo" num grafo de trinta nós manda a
 * pessoa procurar; dizer `a → b → c → a` mostra.
 */
function ciclos(tasks) {
  const porChave = new Map(tasks.map((t) => [t.key, (t.deps || []).filter((d) => d !== t.key)]))
  const cor = new Map()
  const achados = []

  const visitar = (chave, caminho) => {
    if (cor.get(chave) === "preto") return
    if (cor.get(chave) === "cinza") { achados.push(cicloDe(caminho, chave)); return }
    cor.set(chave, "cinza")
    for (const dep of porChave.get(chave) || []) visitar(dep, [...caminho, chave])
    cor.set(chave, "preto")
  }

  for (const t of tasks) visitar(t.key, [])
  return [...new Set(achados)]
}

const cicloDe = (caminho, chave) => {
  const inicio = caminho.indexOf(chave)
  return `ciclo: ${[...caminho.slice(inicio), chave].join(" → ")}`
}

// ── Ordenação topológica determinística ─────────────────────────────────────

/**
 * Kahn com desempate por id.
 *
 * O desempate é o que torna a ordem DETERMINÍSTICA. Sem ele, dois nós prontos ao
 * mesmo tempo sairiam na ordem em que a estrutura de dados os entregou — e o
 * replay produziria uma ordem diferente sem que nada tivesse mudado.
 */
export function ordemTopologica(nos) {
  const restantes = new Map(nos.map((n) => [n.id, new Set(n.deps)]))
  const ordem = []
  while (restantes.size > 0) {
    const prontos = [...restantes.entries()].filter(([, deps]) => deps.size === 0).map(([id]) => id).sort()
    if (prontos.length === 0) throw new Error("ordenação impossível: há ciclo — `construirTaskGraph` deveria tê-lo recusado")
    for (const id of prontos) { ordem.push(id); restantes.delete(id) }
    for (const deps of restantes.values()) for (const id of prontos) deps.delete(id)
  }
  return ordem
}

// ── Transição de nó ─────────────────────────────────────────────────────────

/**
 * Transiciona UM nó e devolve o grafo NOVO.
 *
 * A transição é consultada na tabela fechada. Estado terminal não sai de onde
 * está — um `done` que pudesse virar `running` desfaria resultado já registrado.
 */
export function transicionarNo(grafo, nodeId, novoEstado) {
  const no = (grafo.nodes || []).find((n) => n.id === nodeId)
  if (!no) throw new Error(`nó inexistente: ${nodeId}`)
  if (!ESTADOS_DO_NO.includes(novoEstado)) throw new Error(`estado fora do vocabulário: ${JSON.stringify(novoEstado)}`)
  if (!(TRANSICOES[no.state] || []).includes(novoEstado)) {
    throw new Error(`transição proibida: \`${no.key}\` de \`${no.state}\` para \`${novoEstado}\``)
  }
  return comNos(grafo, grafo.nodes.map((n) => (n.id === nodeId ? Object.freeze({ ...n, state: novoEstado }) : n)))
}

/** Reconstrói o grafo com nós novos, preservando identidade e hash. */
const comNos = (grafo, nodes) => Object.freeze({ ...grafo, nodes: Object.freeze(nodes) })

// ── Propagação fail-closed ──────────────────────────────────────────────────

/**
 * Propaga bloqueio e falha para quem depende, transitivamente.
 *
 * FAIL-CLOSED: quem depende de algo que falhou ou bloqueou vira `blocked`.
 * Deixá-lo `pending` faria o grafo parecer pronto para continuar quando o chão
 * dele já caiu — e um scheduler futuro pegaria esse nó para rodar.
 *
 * `done` e `skipped` NÃO contaminam: o primeiro concluiu, e o segundo foi uma
 * decisão de não executar. Tratar `skipped` como falha transformaria uma escolha
 * deliberada em acidente.
 */
export function propagarBloqueio(grafo) {
  const estadoPorId = new Map(grafo.nodes.map((n) => [n.id, n.state]))
  // Em ordem topológica: quando um nó é avaliado, todas as suas dependências já
  // foram. Sem isso, a propagação precisaria de várias passadas até estabilizar.
  for (const id of grafo.order) {
    const no = grafo.nodes.find((n) => n.id === id)
    if (ESTADOS_TERMINAIS.includes(estadoPorId.get(id))) continue
    if (no.deps.some((d) => ESTADOS_QUE_CONTAMINAM.includes(estadoPorId.get(d)))) estadoPorId.set(id, "blocked")
  }
  return comNos(grafo, grafo.nodes.map((n) => Object.freeze({ ...n, state: estadoPorId.get(n.id) })))
}

/**
 * Marca como `ready` todo nó `pending` cujas dependências concluíram.
 *
 * `done` e `skipped` contam como satisfeitas — um requisito que alguém decidiu
 * pular não pode segurar o resto para sempre. Isto é cálculo de PRONTIDÃO, não
 * agendamento: dizer quem PODE começar não é começar.
 */
export function recalcularProntidao(grafo) {
  const estadoPorId = new Map(grafo.nodes.map((n) => [n.id, n.state]))
  const satisfeita = (d) => ["done", "skipped"].includes(estadoPorId.get(d))
  return comNos(grafo, grafo.nodes.map((n) => (
    n.state === "pending" && n.deps.every(satisfeita) ? Object.freeze({ ...n, state: "ready" }) : n
  )))
}

// ── Serialização canônica ───────────────────────────────────────────────────

/**
 * Serialização CANÔNICA e estável: chaves em ordem fixa, nós em ordem de id.
 *
 * `JSON.stringify` de um objeto segue a ordem de inserção das chaves, então dois
 * grafos idênticos montados por caminhos diferentes produziriam textos
 * diferentes — e qualquer comparação por hash acusaria mudança onde não houve.
 */
export function serializarGrafo(grafo) {
  return JSON.stringify({
    schemaVersion: grafo.schemaVersion,
    missionId: grafo.missionId,
    nodes: [...grafo.nodes].sort((a, b) => a.id.localeCompare(b.id))
      .map((n) => ({ id: n.id, key: n.key, deps: [...n.deps], depKeys: [...n.depKeys], state: n.state })),
    order: [...grafo.order],
  })
}

/**
 * O hash da ESTRUTURA — sem os estados.
 *
 * Estado muda a cada transição; estrutura não. Incluir o estado faria o
 * `graphHash` mudar a cada passo e ele deixaria de servir para o que existe:
 * dizer se dois grafos são o MESMO plano.
 */
function hashDoGrafo(grafo) {
  return sha256(JSON.stringify({
    m: grafo.missionId,
    n: [...grafo.nodes].sort((a, b) => a.id.localeCompare(b.id)).map((n) => ({ i: n.id, k: n.key, d: [...n.deps] })),
  }))
}
