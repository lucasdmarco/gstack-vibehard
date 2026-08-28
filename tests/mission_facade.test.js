import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import path from "node:path"
import * as fachada from "../src/mission/index.js"

const raiz = path.resolve(import.meta.dirname, "..")

/**
 * A FACHADA DO MOTOR DE MISSÃO — LOTE D do RC2.
 *
 * Um teste de fachada que só faz `import` e conta exports não prova nada: ele
 * passa com a fachada reexportando qualquer coisa, inclusive a coisa errada. O
 * que precisa ser verificado são três afirmações que a fachada faz sobre si
 * mesma:
 *
 *   1. IDENTIDADE — o que ela reexporta é o MESMO objeto do internals, não uma
 *      cópia nem um homônimo. Sem isso, um `import` da fachada e um do internals
 *      poderiam divergir sem ninguém ver;
 *   2. FRONTEIRA — ela NÃO reexporta schema do PRD52. O comentário do módulo diz
 *      isso por escrito, e dois caminhos para a mesma verdade é como uma delas
 *      envelhece sem ninguém ver;
 *   3. SUPERFÍCIE — o que é público é o que está escrito nela, e nada que
 *      execute efeito entra sem decisão.
 */

const internals = {
  identity: await import("../src/mission/identity.js"),
  lease: await import("../src/mission/lease.js"),
  journal: await import("../src/mission/journal.js"),
  executor: await import("../src/mission/executor.js"),
  drift: await import("../src/mission/drift.js"),
  promotion: await import("../src/mission/promotion.js"),
  taskGraph: await import("../src/mission/task-graph.js"),
}

test("IDENTIDADE: cada nome reexportado é o MESMO objeto do internals", () => {
  // `===`, e não `typeof` nem `Boolean`. Se a fachada envolvesse a função num
  // wrapper, quem importa daqui e quem importa do internals passariam a observar
  // comportamentos diferentes — e a fachada deixaria de ser fachada.
  const nomes = Object.keys(fachada)
  assert.ok(nomes.length > 0, "a fachada precisa exportar alguma coisa")

  const naoEncontrados = []
  for (const nome of nomes) {
    const dono = Object.values(internals).find((m) => nome in m)
    if (!dono) { naoEncontrados.push(nome); continue }
    assert.equal(fachada[nome], dono[nome],
      `\`${nome}\` da fachada não é o mesmo objeto do internals — é cópia ou wrapper`)
  }
  assert.deepEqual(naoEncontrados, [],
    "todo nome da fachada precisa vir de um internals de `src/mission/`")
})

test("FRONTEIRA: a fachada NÃO reexporta schema do PRD52", () => {
  // A regra está escrita no cabeçalho do módulo: quem precisa validar uma lease
  // importa `src/meta/mission-schemas.js` direto. Reexportar daqui criaria um
  // SEGUNDO caminho para o mesmo contrato.
  const schemas = ["problemasDaLease", "problemasDoCheckpoint", "problemasDaCelula", "acaoCobertaPelaLease", "leaseAindaVale"]
  for (const proibido of schemas) {
    assert.equal(proibido in fachada, false,
      `\`${proibido}\` é schema do PRD52 e NÃO pode ter um segundo caminho pela fachada`)
  }
})

test("FRONTEIRA: o cabeçalho da fachada declara a regra que este teste cobra", () => {
  // O comentário e o comportamento precisam concordar. Um deles mudar sozinho é
  // como a documentação vira ficção.
  const fonte = readFileSync(path.join(raiz, "src", "mission", "index.js"), "utf-8")
  assert.match(fonte, /não reexporta schema do PRD52/i,
    "a regra precisa estar escrita — senão o próximo a mexer não sabe que existe")
})

test("SUPERFÍCIE: só há reexport, nunca lógica própria", () => {
  // Fachada com lógica é um módulo escondido atrás de um nome que promete não
  // ser um. Se ela decidir alguma coisa, essa decisão fica fora de todo teste
  // que mira os internals.
  const fonte = readFileSync(path.join(raiz, "src", "mission", "index.js"), "utf-8")
  const semComentarios = fonte.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "")

  assert.doesNotMatch(semComentarios, /^\s*(export\s+)?(async\s+)?function\s/m,
    "a fachada não declara função própria")
  assert.doesNotMatch(semComentarios, /^\s*(const|let|var)\s+\w+\s*=/m,
    "nem valor próprio — o que existe aqui é `export { ... } from`")
})

test("SUPERFÍCIE: as sete portas do motor estão representadas", () => {
  // A fachada é a lista revisável do que o motor oferece. Um internals que
  // deixasse de aparecer aqui ficaria acessível só por import direto — que é
  // exatamente o acoplamento que ela existe para impedir.
  const fonte = readFileSync(path.join(raiz, "src", "mission", "index.js"), "utf-8")
  for (const modulo of ["identity", "lease", "task-graph", "journal", "executor", "drift", "promotion"]) {
    assert.match(fonte, new RegExp(`from "\\./${modulo}\\.js"`),
      `\`${modulo}.js\` precisa estar na fachada`)
  }
})

test("as funções que EXECUTAM efeito chegam pela fachada, e são as mesmas", () => {
  // O contrário do teste vazio: aqui se observa que a porta pública leva à
  // implementação real, nas funções que de fato agem.
  assert.equal(fachada.executarTentativa, internals.executor.executarTentativa)
  assert.equal(fachada.emitirLease, internals.lease.emitirLease)
  assert.equal(fachada.registrarTentativa, internals.journal.registrarTentativa)
  assert.equal(fachada.verificarDrift, internals.drift.verificarDrift)
  assert.equal(fachada.adjudicarPromocao, internals.promotion.adjudicarPromocao)

  for (const fn of ["executarTentativa", "emitirLease", "registrarTentativa", "verificarDrift", "adjudicarPromocao"]) {
    assert.equal(typeof fachada[fn], "function", `\`${fn}\` precisa ser chamável pela fachada`)
  }
})

test("CONTRATO EXECUTÁVEL: a fachada entrega uma lease que satisfaz o §25.1", async () => {
  // Import de fachada só conta se validar o contrato do que foi exportado. Aqui
  // a lease é emitida PELA FACHADA e validada pelo schema importado direto — os
  // dois caminhos que o módulo diz manter separados, encontrando-se no teste.
  const { problemasDaLease } = await import("../src/meta/mission-schemas.js")
  const l = fachada.emitirLease({
    missionId: "m1",
    authority: { kind: "human", id: "lucas" },
    boundary: { planHash: "p", scopeHash: "s", policyHash: "pol", worktreeId: "w" },
    scope: { paths: ["src/a.js"], tools: ["edit"], commands: [], externalEffects: [] },
    budget: { tokens: 10 },
    expiresAt: "2026-08-21T13:00:00.000Z",
    agora: "2026-08-21T12:00:00.000Z",
  })
  assert.deepEqual(problemasDaLease(l), [],
    "a lease vinda da fachada precisa satisfazer o schema importado direto")
  assert.equal(Object.isFrozen(l), true)
})
