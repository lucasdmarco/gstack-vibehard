import test from "node:test"
import assert from "node:assert/strict"
import {
  ESTADOS_DO_PROGRAMA, estadoDoPrograma, relatorioDoPrograma, alcanca, indiceDoEstado,
} from "../src/dream/program-completion.js"

/**
 * S54.4 — a escada de conclusão que quebrou o ciclo PRD53/54.
 *
 * O CICLO: o portão do PRD54 exigia PRD53 concluído, e o PRD53 só concluía com
 * evidência que nasce fora desta máquina (CI cross-OS, sessão real do Codex,
 * imagem sem GStack). Nenhuma dessas depende de escrever código, e todas
 * bloqueavam o código.
 *
 * O erro era tratar "terminei o que controlo" e "está certificado" como o mesmo
 * fato. Colapsados num booleano, obrigam a escolher entre MENTIR (declarar
 * pronto sem certificar) e TRAVAR (não começar o próximo até certificar). Este
 * arquivo existe para garantir que a escada não desabe de volta nesse booleano.
 */

test("a escada tem quatro degraus, ordenados do chão ao topo", () => {
  assert.deepEqual([...ESTADOS_DO_PROGRAMA], [
    "in_progress", "local_complete", "external_evidence_pending", "fully_validated",
  ])
  for (let i = 1; i < ESTADOS_DO_PROGRAMA.length; i++) {
    assert.ok(indiceDoEstado(ESTADOS_DO_PROGRAMA[i]) > indiceDoEstado(ESTADOS_DO_PROGRAMA[i - 1]),
      "a ordem é o contrato: `alcanca` compara posição")
  }
})

test("critério local aberto domina: pendência externa é irrelevante enquanto houver trabalho na mão", () => {
  const e = estadoDoPrograma({ localOpen: ["x"], externalPending: ["ci", "clean_machine"] })
  assert.equal(e, "in_progress", "não se declara `esperando o mundo` quem ainda tem código a escrever")
})

test("local fechado com pendência externa é `external_evidence_pending` — e ALCANÇA `local_complete`", () => {
  const e = estadoDoPrograma({ localOpen: [], externalPending: ["ci"] })
  assert.equal(e, "external_evidence_pending")
  assert.equal(alcanca(e, "local_complete"), true,
    "é este degrau que autoriza o programa seguinte a COMEÇAR")
  assert.equal(alcanca(e, "fully_validated"), false, "e é este que ele NÃO alcança")
})

test("nada em aberto é `fully_validated` — o único que autoriza release", () => {
  assert.equal(estadoDoPrograma({ localOpen: [], externalPending: [] }), "fully_validated")
})

/**
 * O CONTROLE QUE IMPEDE O DESABAMENTO. Se `alcanca` comparasse por igualdade em
 * vez de posição, `external_evidence_pending` deixaria de alcançar
 * `local_complete` e o ciclo voltaria inteiro.
 */
test("`alcanca` compara POSIÇÃO, não igualdade", () => {
  assert.equal(alcanca("fully_validated", "local_complete"), true)
  assert.equal(alcanca("external_evidence_pending", "local_complete"), true)
  assert.equal(alcanca("local_complete", "local_complete"), true)
  assert.equal(alcanca("in_progress", "local_complete"), false)
})

/** Typo não pode virar permissão. */
test("CONTROLE NEGATIVO: nome fora do vocabulário não alcança nada", () => {
  assert.equal(alcanca("localComplete", "local_complete"), false, "camelCase não é o vocabulário")
  assert.equal(alcanca("pronto", "local_complete"), false)
  assert.equal(alcanca("local_complete", "quase"), false, "nem como mínimo")
  assert.equal(indiceDoEstado("inventado"), -1)
})

// ── O relatório ─────────────────────────────────────────────────────────────

test("o relatório separa `localComplete` de `fullyValidated` — são perguntas distintas", () => {
  const r = relatorioDoPrograma({ id: "PRD53", localOpen: [], externalPending: ["clean_machine"] })
  assert.equal(r.id, "PRD53")
  assert.equal(r.localComplete, true)
  assert.equal(r.fullyValidated, false)
  assert.deepEqual(r.externalPending, ["clean_machine"])
})

/**
 * A razão viaja junto porque estado sem motivo obriga quem lê a ir procurar — e
 * é assim que blocker externo vira folclore de sessão.
 */
test("todo estado carrega motivo, e o motivo NOMEIA o que falta", () => {
  const parado = relatorioDoPrograma({ localOpen: ["a", "b"], externalPending: [] })
  assert.match(parado.reason, /2 critério\(s\) local/)
  assert.match(parado.reason, /a, b/, "sem os nomes, o motivo não ajuda ninguém")

  const esperando = relatorioDoPrograma({ localOpen: [], externalPending: ["ci"] })
  assert.match(esperando.reason, /local completo/)
  assert.match(esperando.reason, /ci/)

  const pronto = relatorioDoPrograma({ localOpen: [], externalPending: [] })
  assert.match(pronto.reason, /nada depende de fora/)
})

test("chamada sem argumento nenhum é `fully_validated` vazio — e o teste existe para isso NÃO surpreender", () => {
  // Um programa sem critério nenhum está trivialmente completo. É correto, e é
  // perigoso: quem construir um relatório sem passar as listas recebe verde.
  // A defesa não é aqui — é em quem chama, que precisa passar o que mediu.
  assert.equal(relatorioDoPrograma().state, "fully_validated")
  assert.equal(relatorioDoPrograma().reason, "nada depende de fora")
})
