import test from "node:test"
import assert from "node:assert/strict"
import {
  camposObrigatorios, doVocabulario, naoEhObjeto, problemas, SCHEMA_RULES_VERSION,
} from "../src/meta/schema-rules.js"

/**
 * O DEFEITO DE `camposObrigatorios`, e os controles que o mantêm fechado.
 *
 * A primeira versão perguntava `f in v`. `in` diz se o NOME existe, não se há
 * VALOR — e três registros diferentes passavam por ele sem carregar o que o
 * schema exige: campo com `undefined`, campo com `null`, e campo que vem do
 * PROTÓTIPO em vez do próprio objeto.
 *
 * Este arquivo constrói cada um de propósito. E constrói também o outro lado:
 * `false`, `0` e `""` são VALORES, e um schema que os recusasse estaria
 * dizendo que `network: false` é campo não preenchido — quando é justamente a
 * declaração de que não há rede.
 */

const CAMPOS = ["a", "b"]
const regras = (opcoes) => camposObrigatorios(CAMPOS, opcoes)
const acusa = (v, opcoes) => problemas(v, regras(opcoes))

// ── O caminho válido, primeiro ─────────────────────────────────────────────

test("registro completo não é acusado", () => {
  assert.deepEqual(acusa({ a: 1, b: "x" }), [])
})

test("FALSY NÃO É AUSENTE: `false`, `0`, `\"\"` e `NaN` são valores", () => {
  // Este é o par de controle de todo o resto. Se alguém trocar a comparação por
  // um teste de veracidade (`!v[f]`), o arquivo inteiro continua verde exceto
  // aqui — e é aqui que se descobre o estrago.
  for (const valor of [false, 0, "", NaN, -0, [], {}]) {
    assert.deepEqual(acusa({ a: valor, b: valor }), [],
      `${JSON.stringify(valor)} é valor, não ausência`)
  }
})

// ── As três ausências, cada uma nomeada ────────────────────────────────────

test("campo AUSENTE é acusado, e nomeado", () => {
  assert.deepEqual(acusa({ a: 1 }), ["campo ausente: b"])
})

test("campo declarado com `undefined` é acusado — declarar não é preencher", () => {
  // O caso que passava. Pior do que parece: `undefined` some da serialização,
  // então o registro gravado em disco não tem sequer o nome — a validação que o
  // aprovou tinha visto um nome que não sobreviveu à escrita.
  const p = acusa({ a: 1, b: undefined })
  assert.equal(p.length, 1)
  assert.match(p[0], /^campo ausente: b/)
  assert.match(p[0], /declarar não é preencher/)
})

test("campo com `null` é acusado quando o schema NÃO o declara anulável", () => {
  const p = acusa({ a: 1, b: null })
  assert.equal(p.length, 1)
  assert.match(p[0], /^campo ausente: b/)
  assert.match(p[0], /precisa declará-lo anulável/)
})

test("campo HERDADO do protótipo não conta — o registro precisa carregar o próprio dado", () => {
  const molde = { b: "do molde" }
  const registro = Object.create(molde)
  registro.a = 1

  assert.equal("b" in registro, true, "o defeito antigo veria `b` aqui")
  assert.equal(registro.b, "do molde", "e leria o valor do molde")
  assert.deepEqual(acusa(registro), ["campo ausente: b"])
})

test("objeto de `Object.create(null)` é validado sem lançar", () => {
  // Chamar `hasOwnProperty` como método explodiria justamente no registro mais
  // defensivo que alguém poderia construir.
  const cru = Object.create(null)
  cru.a = 1
  cru.b = 2
  assert.deepEqual(acusa(cru), [])
})

// ── `null` declarado: a exceção existe, e é por campo ──────────────────────

test("`null` PASSA no campo declarado anulável, e continua reprovando nos outros", () => {
  assert.deepEqual(acusa({ a: null, b: 1 }, { anulaveis: ["a"] }), [])
  const p = acusa({ a: null, b: null }, { anulaveis: ["a"] })
  assert.deepEqual(p.map((x) => x.split(" ")[2].replace(/[^ab]/g, "")), ["b"],
    "declarar `a` anulável não pode arrastar `b` junto")
})

test("`anulaveis` NÃO perdoa ausência nem `undefined` — só `null`", () => {
  // A distinção importa: `null` declarado significa "sabidamente sem valor", e
  // é uma afirmação. Ausência e `undefined` continuam sendo "ninguém preencheu".
  assert.deepEqual(acusa({ b: 1 }, { anulaveis: ["a"] }), ["campo ausente: a"])
  const p = acusa({ a: undefined, b: 1 }, { anulaveis: ["a"] })
  assert.match(p[0], /declarar não é preencher/)
})

test("sem `anulaveis`, nenhum campo é anulável — o default é o fechado", () => {
  assert.equal(acusa({ a: null, b: null }).length, 2)
})

// ── Mutation controls ──────────────────────────────────────────────────────

/**
 * Cada bloco abaixo reimplementa `camposObrigatorios` com UMA comparação
 * removida, e exige que o defeito correspondente reapareça. Sem isto, os testes
 * de cima provariam que o código atual acusa — não que cada comparação é a que
 * acusa. Quem apagar uma delas descobre aqui qual foi.
 */
const MUTACOES = Object.freeze([
  {
    nome: "a pergunta antiga: `f in v`",
    regra: (f) => ({ when: (v) => !(f in v), problem: () => `campo ausente: ${f}` }),
    passariam: [{ b: undefined }, { b: null }, Object.assign(Object.create({ b: 1 }), {})],
  },
  {
    nome: "sem a checagem de `undefined`",
    regra: (f) => ({
      when: (v) => !Object.prototype.hasOwnProperty.call(v, f) || v[f] === null,
      problem: () => `campo ausente: ${f}`,
    }),
    passariam: [{ b: undefined }],
  },
  {
    nome: "sem a checagem de `null`",
    regra: (f) => ({
      when: (v) => !Object.prototype.hasOwnProperty.call(v, f) || v[f] === undefined,
      problem: () => `campo ausente: ${f}`,
    }),
    passariam: [{ b: null }],
  },
  {
    nome: "sem `hasOwnProperty` (volta a subir o protótipo)",
    regra: (f) => ({
      when: (v) => v[f] === undefined || v[f] === null,
      problem: () => `campo ausente: ${f}`,
    }),
    passariam: [Object.create({ b: "do molde" })],
  },
])

test("MUTATION CONTROL: cada comparação removida REABRE um defeito, e só o dela", () => {
  for (const m of MUTACOES) {
    for (const registro of m.passariam) {
      assert.deepEqual(problemas(registro, [m.regra("b")]), [],
        `mutação "${m.nome}" deveria deixar passar ${JSON.stringify(registro)}`)
      assert.notDeepEqual(acusa(registro), [],
        `a versão CORRETA precisa acusar ${JSON.stringify(registro)} — mutação "${m.nome}"`)
    }
  }
})

test("MUTATION CONTROL: trocar por teste de veracidade quebra o falsy válido", () => {
  const porVeracidade = (f) => ({ when: (v) => !v[f], problem: () => `campo ausente: ${f}` })
  for (const valor of [false, 0, ""]) {
    assert.notDeepEqual(problemas({ a: valor, b: valor }, [porVeracidade("b")]), [],
      "a mutação acusa o falsy válido")
    assert.deepEqual(acusa({ a: valor, b: valor }), [],
      "e a versão correta não acusa")
  }
})

// ── O que a regra NÃO promete ──────────────────────────────────────────────

test("não-objeto é acusado por campo, sem lançar", () => {
  // `problemasDoX` já barra não-objeto antes de chegar aqui, mas a regra não
  // pode depender disso: uma tabela reusada em outro validador encontraria o
  // mesmo `null` e explodiria em vez de acusar.
  for (const v of [null, undefined, 42, "texto"]) {
    assert.deepEqual(acusa(v), ["campo ausente: a", "campo ausente: b"])
  }
})

test("lista de campos VAZIA não acusa nada — e não é o mesmo que validar", () => {
  assert.deepEqual(problemas({}, camposObrigatorios([])), [])
})

test("as outras regras da tabela seguem intactas", () => {
  assert.equal(SCHEMA_RULES_VERSION, "gstack.schema-rules.v1")
  assert.equal(naoEhObjeto(null), true)
  assert.equal(naoEhObjeto({}), false)
  const v = doVocabulario("x", ["a"])
  assert.equal(v.when({ x: "b" }), true)
  assert.equal(v.when({}), false, "campo ausente é problema de `camposObrigatorios`, não do vocabulário")
})
