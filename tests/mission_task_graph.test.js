import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import {
  construirTaskGraph, buildTaskGraph, ordemTopologica, transicionarNo,
  propagarBloqueio, recalcularProntidao, serializarGrafo, problemasDoPlano, idDoNo,
  ESTADOS_DO_NO, ESTADO_INICIAL, ESTADOS_TERMINAIS, TRANSICOES, TASK_GRAPH_SCHEMA,
} from "../src/mission/task-graph.js"

/**
 * PRD54 S54.4c — Task Graph.
 *
 * ESTRUTURA, e a palavra é a fronteira da fatia: monta, valida, ordena,
 * transiciona um nó e serializa. Não executa, não agenda, não retoma — um grafo
 * que soubesse rodar a si mesmo já seria o scheduler entrando por carona.
 *
 * A propriedade que a maior parte destes testes protege é o REPLAY: mesma
 * entrada, mesmo grafo, mesmo hash, mesma ordem. Basta um `randomUUID` ou uma
 * ordenação instável para o replay acusar mudança onde não houve.
 */

const PLANO = Object.freeze({
  missionId: "m1",
  tasks: Object.freeze([
    { key: "build", deps: [] },
    { key: "test", deps: ["build"] },
    { key: "lint", deps: ["build"] },
    { key: "ship", deps: ["test", "lint"] },
  ]),
})

const grafo = (p = PLANO) => construirTaskGraph(p)
const noPorChave = (g, k) => g.nodes.find((n) => n.key === k)
const chavesNaOrdem = (g) => g.order.map((id) => g.nodes.find((n) => n.id === id).key)
const estados = (g) => Object.fromEntries(g.nodes.map((n) => [n.key, n.state]))

// ── Construção e identidade ────────────────────────────────────────────────

test("o grafo nasce com todos os nós no estado inicial EXPLÍCITO", () => {
  const g = grafo()
  assert.equal(g.schemaVersion, TASK_GRAPH_SCHEMA)
  assert.equal(g.nodes.length, 4)
  assert.deepEqual([...new Set(g.nodes.map((n) => n.state))], [ESTADO_INICIAL])
  assert.equal(ESTADO_INICIAL, "pending", "o estado inicial é declarado, nunca inferido")
  assert.equal(Object.isFrozen(g), true)
})

test("os IDs são ÚNICOS e derivados do conteúdo — não sorteados", () => {
  const g = grafo()
  const ids = g.nodes.map((n) => n.id)
  assert.equal(new Set(ids).size, ids.length)
  for (const id of ids) assert.match(id, /^[0-9a-f]{16}$/)

  // Derivado: o mesmo conteúdo dá o mesmo id, em qualquer execução.
  assert.equal(noPorChave(g, "build").id, idDoNo({ missionId: "m1", key: "build", deps: [] }))
})

/**
 * As dependências entram no id porque a mesma tarefa em posições diferentes do
 * grafo é trabalho diferente. E entram ORDENADAS porque a ordem em que alguém as
 * escreveu não muda o que elas são.
 */
test("o id muda com a missão e com as dependências — mas não com a ordem delas", () => {
  const base = { missionId: "m1", key: "t", deps: ["a", "b"] }
  assert.equal(idDoNo(base), idDoNo({ ...base, deps: ["b", "a"] }), "a ordem de escrita não é conteúdo")
  assert.notEqual(idDoNo(base), idDoNo({ ...base, missionId: "m2" }))
  assert.notEqual(idDoNo(base), idDoNo({ ...base, deps: ["a"] }))
  assert.notEqual(idDoNo(base), idDoNo({ ...base, key: "outro" }))
})

test("`buildTaskGraph` é a MESMA função — não uma segunda implementação", () => {
  assert.equal(buildTaskGraph, construirTaskGraph)
})

// ── Validação do plano ─────────────────────────────────────────────────────

test("CONTROLE NEGATIVO: dependência INEXISTENTE reprova, nomeando as duas pontas", () => {
  assert.throws(() => construirTaskGraph({ missionId: "m1", tasks: [{ key: "a", deps: ["fantasma"] }] }),
    /`a` depende de `fantasma`, que não existe no plano/)
})

/**
 * Self-edge tem mensagem PRÓPRIA. A busca de ciclos o encontraria, mas diria
 * "ciclo a → a", mandando procurar um caminho que não existe. Uma tarefa que
 * depende de si mesma é quase sempre erro de digitação.
 */
test("CONTROLE NEGATIVO: self-edge reprova com mensagem própria, não como ciclo", () => {
  assert.throws(() => construirTaskGraph({ missionId: "m1", tasks: [{ key: "a", deps: ["a"] }] }),
    /`a` depende de si mesma/)
  const p = problemasDoPlano({ missionId: "m1", tasks: [{ key: "a", deps: ["a"] }] })
  assert.equal(p.some((x) => x.includes("ciclo")), false, "self-edge não pode ser reportado como ciclo")
})

test("CONTROLE NEGATIVO: ciclo reprova NOMEANDO o caminho", () => {
  const p = problemasDoPlano({
    missionId: "m1",
    tasks: [{ key: "a", deps: ["c"] }, { key: "b", deps: ["a"] }, { key: "c", deps: ["b"] }],
  })
  assert.equal(p.length, 1)
  assert.match(p[0], /ciclo: /)
  for (const k of ["a", "b", "c"]) assert.ok(p[0].includes(k), `o caminho não cita \`${k}\``)
  assert.match(p[0], /→/, "dizer só `há um ciclo` num grafo de trinta nós manda a pessoa procurar")
})

test("CONTROLE NEGATIVO: chave DUPLICADA reprova", () => {
  assert.throws(() => construirTaskGraph({ missionId: "m1", tasks: [{ key: "a" }, { key: "a" }] }),
    /chave duplicada: `a`/)
})

test("CONTROLE NEGATIVO: plano malformado reprova por forma, não por acidente", () => {
  assert.throws(() => construirTaskGraph({ tasks: [] }), /sem `missionId`/)
  assert.throws(() => construirTaskGraph({ missionId: "m", tasks: "nao-lista" }), /`tasks` não é lista/)
  assert.throws(() => construirTaskGraph({ missionId: "m", tasks: [null] }), /não é objeto/)
  assert.throws(() => construirTaskGraph({ missionId: "m", tasks: [{ deps: [] }] }), /sem `key` legível/)
  assert.throws(() => construirTaskGraph({ missionId: "m", tasks: [{ key: "a", deps: "b" }] }), /`deps` não é lista/)
})

/**
 * Um grafo com três erros consertado três vezes é três rodadas de espera
 * desnecessárias. As regras devolvem o CONJUNTO.
 */
test("os problemas saem TODOS de uma vez, não um por rodada", () => {
  const p = problemasDoPlano({
    missionId: "m1",
    tasks: [{ key: "a", deps: ["fantasma"] }, { key: "b", deps: ["b"] }, { key: "b", deps: [] }],
  })
  assert.ok(p.length >= 3, `esperava vários problemas, veio ${JSON.stringify(p)}`)
})

test("plano VAZIO é grafo vazio — não é erro", () => {
  const g = construirTaskGraph({ missionId: "m1", tasks: [] })
  assert.deepEqual([...g.nodes], [])
  assert.deepEqual([...g.order], [])
})

// ── Ordenação topológica determinística ────────────────────────────────────

test("a ordem respeita as dependências", () => {
  const ordem = chavesNaOrdem(grafo())
  assert.ok(ordem.indexOf("build") < ordem.indexOf("test"))
  assert.ok(ordem.indexOf("build") < ordem.indexOf("lint"))
  assert.ok(ordem.indexOf("test") < ordem.indexOf("ship"))
  assert.ok(ordem.indexOf("lint") < ordem.indexOf("ship"))
})

/**
 * O DESEMPATE É O QUE TORNA A ORDEM DETERMINÍSTICA. Sem ele, dois nós prontos ao
 * mesmo tempo sairiam na ordem em que a estrutura de dados os entregou — e o
 * replay produziria ordem diferente sem que nada tivesse mudado.
 */
test("nós empatados saem em ordem ESTÁVEL, e a ordem de escrita não influi", () => {
  const a = grafo()
  const b = construirTaskGraph({ missionId: "m1", tasks: [...PLANO.tasks].reverse() })
  assert.deepEqual([...a.order], [...b.order], "a ordem de escrita do plano não é conteúdo")
  assert.deepEqual(chavesNaOrdem(a), chavesNaOrdem(b))
})

test("CONTROLE NEGATIVO: `ordemTopologica` sobre nós com ciclo LANÇA, não devolve ordem parcial", () => {
  const ciclico = [
    { id: "aa", key: "a", deps: ["bb"], state: "pending" },
    { id: "bb", key: "b", deps: ["aa"], state: "pending" },
  ]
  assert.throws(() => ordemTopologica(ciclico), /ordenação impossível/,
    "ordem parcial silenciosa faria o grafo parecer executável")
})

// ── Transições: tabela fechada ─────────────────────────────────────────────

test("a tabela cobre TODOS os estados, e os terminais não saem de onde estão", () => {
  assert.deepEqual(Object.keys(TRANSICOES).sort(), [...ESTADOS_DO_NO].sort())
  for (const t of ESTADOS_TERMINAIS) {
    assert.deepEqual([...TRANSICOES[t]], [], `\`${t}\` é terminal e não pode transicionar`)
  }
  for (const destinos of Object.values(TRANSICOES)) {
    for (const d of destinos) assert.ok(ESTADOS_DO_NO.includes(d), `destino fora do vocabulário: ${d}`)
  }
})

test("transição permitida devolve grafo NOVO; o original não muda", () => {
  const g = recalcularProntidao(grafo())
  const id = noPorChave(g, "build").id
  const r = transicionarNo(g, id, "running")
  assert.equal(estados(r).build, "running")
  assert.equal(estados(g).build, "ready", "o original é imutável")
  assert.equal(Object.isFrozen(r), true)
})

test("CONTROLE NEGATIVO: transição FORA da tabela é recusada, nomeando origem e destino", () => {
  const g = grafo()
  const id = noPorChave(g, "build").id
  assert.throws(() => transicionarNo(g, id, "done"), /de `pending` para `done`/)
  assert.throws(() => transicionarNo(g, id, "running"), /de `pending` para `running`/)
})

/**
 * Um `done` que pudesse virar `running` desfaria resultado já registrado, e o
 * journal do S54.4d passaria a contar duas histórias sobre o mesmo nó.
 */
test("CONTROLE NEGATIVO: nó TERMINAL não transiciona — nem para si mesmo", () => {
  let g = recalcularProntidao(grafo())
  const id = noPorChave(g, "build").id
  g = transicionarNo(transicionarNo(g, id, "running"), id, "done")
  for (const destino of ESTADOS_DO_NO) {
    assert.throws(() => transicionarNo(g, id, destino), /transição proibida/, `\`done\` aceitou ir para \`${destino}\``)
  }
})

test("CONTROLE NEGATIVO: nó inexistente e estado fora do vocabulário são recusados", () => {
  const g = grafo()
  assert.throws(() => transicionarNo(g, "naoexiste", "ready"), /nó inexistente/)
  assert.throws(() => transicionarNo(g, noPorChave(g, "build").id, "quase"), /fora do vocabulário/)
})

// ── Prontidão e propagação fail-closed ─────────────────────────────────────

test("`recalcularProntidao` promove só quem tem TODAS as dependências satisfeitas", () => {
  const g = recalcularProntidao(grafo())
  assert.deepEqual(estados(g), { build: "ready", test: "pending", lint: "pending", ship: "pending" })
})

/**
 * FAIL-CLOSED, e transitivo. Deixar um dependente `pending` depois de o requisito
 * ter falhado faria o grafo parecer pronto para continuar quando o chão dele já
 * caiu — e um scheduler futuro pegaria esse nó para rodar.
 */
test("falha CONTAMINA quem depende, transitivamente", () => {
  let g = recalcularProntidao(grafo())
  const build = noPorChave(g, "build").id
  g = propagarBloqueio(transicionarNo(transicionarNo(g, build, "running"), build, "failed"))

  assert.deepEqual(estados(g), { build: "failed", test: "blocked", lint: "blocked", ship: "blocked" },
    "`ship` não depende de `build` diretamente — a propagação precisa ser transitiva")
})

test("`blocked` também contamina — bloqueio não é estado de espera", () => {
  let g = grafo()
  g = propagarBloqueio(transicionarNo(g, noPorChave(g, "build").id, "blocked"))
  assert.equal(estados(g).ship, "blocked")
})

/**
 * `skipped` é DECISÃO, não acidente. Tratá-lo como falha transformaria uma
 * escolha deliberada em incidente, e o resto do grafo pararia sem motivo.
 */
test("CONTROLE NEGATIVO: `done` e `skipped` NÃO contaminam", () => {
  let g = recalcularProntidao(grafo())
  const build = noPorChave(g, "build").id
  g = propagarBloqueio(transicionarNo(g, build, "skipped"))
  assert.equal(estados(g).test, "pending", "pular uma tarefa não bloqueia quem vinha depois")

  g = recalcularProntidao(g)
  assert.equal(estados(g).test, "ready", "requisito pulado conta como satisfeito — senão trava o grafo para sempre")
})

test("propagar é IDEMPOTENTE — rodar de novo não muda nada", () => {
  let g = recalcularProntidao(grafo())
  const build = noPorChave(g, "build").id
  g = propagarBloqueio(transicionarNo(transicionarNo(g, build, "running"), build, "failed"))
  assert.deepEqual(estados(propagarBloqueio(g)), estados(g))
})

test("propagação NÃO ressuscita nem rebaixa estado terminal já registrado", () => {
  let g = recalcularProntidao(grafo())
  const build = noPorChave(g, "build").id
  const test_ = noPorChave(g, "test").id
  g = transicionarNo(transicionarNo(g, build, "running"), build, "done")
  g = recalcularProntidao(g)
  g = transicionarNo(transicionarNo(g, test_, "running"), test_, "done")
  // `lint` falha DEPOIS de `test` já ter concluído.
  const lint = noPorChave(g, "lint").id
  g = recalcularProntidao(g)
  g = propagarBloqueio(transicionarNo(transicionarNo(g, lint, "running"), lint, "failed"))

  assert.equal(estados(g).test, "done", "um resultado já registrado não é desfeito pela propagação")
  assert.equal(estados(g).ship, "blocked")
})

// ── Serialização canônica e replay ─────────────────────────────────────────

test("a serialização é CANÔNICA: mesma estrutura, mesmo texto", () => {
  const a = serializarGrafo(grafo())
  const b = serializarGrafo(construirTaskGraph({ missionId: "m1", tasks: [...PLANO.tasks].reverse() }))
  assert.equal(a, b, "`JSON.stringify` segue ordem de inserção — sem canonicalizar, o hash acusaria mudança onde não houve")
  assert.deepEqual(JSON.parse(a).nodes.map((n) => n.id), [...JSON.parse(a).nodes.map((n) => n.id)].sort())
})

test("REPLAY: a mesma entrada produz o mesmo grafo, hash e ordem", () => {
  const a = grafo()
  const b = grafo()
  assert.equal(a.graphHash, b.graphHash)
  assert.deepEqual([...a.order], [...b.order])
  assert.equal(serializarGrafo(a), serializarGrafo(b))
})

/**
 * O `graphHash` fala da ESTRUTURA, não do progresso. Incluir o estado o faria
 * mudar a cada transição, e ele deixaria de servir para o que existe: dizer se
 * dois grafos são o MESMO plano.
 */
test("o `graphHash` NÃO muda com transição de estado — ele identifica o plano", () => {
  const g = recalcularProntidao(grafo())
  const depois = transicionarNo(g, noPorChave(g, "build").id, "running")
  assert.equal(depois.graphHash, g.graphHash)
  assert.notEqual(serializarGrafo(depois), serializarGrafo(g), "mas a serialização, que carrega estado, muda")
})

test("planos DIFERENTES têm hashes diferentes", () => {
  const outro = construirTaskGraph({ missionId: "m1", tasks: [...PLANO.tasks, { key: "docs", deps: ["build"] }] })
  assert.notEqual(outro.graphHash, grafo().graphHash)
  assert.notEqual(construirTaskGraph({ ...PLANO, missionId: "m2" }).graphHash, grafo().graphHash)
})

// ── A fronteira da fatia ───────────────────────────────────────────────────

/**
 * MUTATION CONTROL da fatia: este módulo é ESTRUTURA. Se alguém acrescentar
 * execução, agendamento ou relógio aqui, o scheduler entra por carona — e o
 * guard territorial só acusaria se o nome estivesse na lista. Este teste olha o
 * que a lista não alcança: efeito colateral.
 */
test("o módulo NÃO executa, NÃO agenda e NÃO tem efeito colateral", () => {
  const fonte = readFileSync(path.join(import.meta.dirname, "..", "src", "mission", "task-graph.js"), "utf-8")
  const codigo = fonte.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")

  for (const proibido of ["child_process", "spawn(", "exec(", "writeFileSync", "setTimeout", "setInterval"]) {
    assert.equal(codigo.includes(proibido), false, `\`${proibido}\` transformaria o grafo em executor`)
  }
  assert.equal(/Date\.now\(\)|new Date\(/.test(codigo), false, "relógio quebraria o replay determinístico")
  assert.equal(/randomUUID|Math\.random/.test(codigo), false, "sorteio quebraria os ids determinísticos")
})
