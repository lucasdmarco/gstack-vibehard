import test from "node:test"
import assert from "node:assert/strict"
import { existsSync } from "node:fs"
import path from "node:path"
import { pathToFileURL } from "node:url"
import {
  razao, caiu, vereditoDoRatchet, vereditoDiferencial, vereditoDaDecisaoTotal,
  vereditoDasExclusoes, vereditoDoInventario, problemasDoBaseline, vereditoDaCobertura,
  MODULOS_DE_DECISAO_TOTAL, SCHEMA_BASELINE, LIMITES_DIFERENCIAIS, vereditoDaObservabilidade,
  problemasDaExclusao,
} from "../src/release/coverage-policy.js"

const raiz = path.resolve(import.meta.dirname, "..")

const contagem = (covered, total) => ({ covered, total })
const totais = (l, f, b) => ({ lines: l, statements: l, functions: f, branches: b })

const BASELINE = {
  schema: SCHEMA_BASELINE, derivedFromCommit: "abc1234", treeHash: "t0pdead", node: "v22.11.0", os: "linux-x64",
  comando: "c8 --include=src node --test", include: ["src"],
  totals: totais(contagem(25859, 47018), contagem(627, 4105), contagem(1810, 2379)),
}

// ─────────────────────────────────────────────────────────────────────────────
// A razao, e o que NAO conta como medicao
// ─────────────────────────────────────────────────────────────────────────────

test("razao: contagem invalida devolve `null`, nunca um numero plausivel", () => {
  for (const m of [null, undefined, {}, { covered: 5 }, { covered: -1, total: 10 },
    { covered: 11, total: 10 }, { covered: 1.5, total: 10 }, "80%"]) {
    assert.equal(razao(m), null, `${JSON.stringify(m)} nao e medicao`)
  }
})

test("razao: `total === 0` e 1 — modulo sem funcoes nao tem funcao descoberta", () => {
  assert.equal(razao(contagem(0, 0)), 1)
})

test("O ARREDONDAMENTO NAO ESCONDE REGRESSAO: 54,994% e 54,986% imprimem igual", () => {
  // O motivo de todo veredito usar produto cruzado. Com percentual arredondado a
  // duas casas, os dois viram "54.99%" e a queda passaria despercebida.
  const antes = contagem(54994, 100000)
  const depois = contagem(54986, 100000)
  assert.equal((antes.covered / antes.total * 100).toFixed(2), (depois.covered / depois.total * 100).toFixed(2),
    "pre-condicao do teste: os dois precisam imprimir o mesmo percentual")
  assert.equal(caiu(depois, antes), true, "a queda precisa ser detectada apesar do arredondamento igual")
  assert.equal(caiu(antes, depois), false)
})

test("caiu: totais DIFERENTES sao comparados por razao, nao por absoluto", () => {
  // 1/2 vs 3/4: o absoluto subiu, a razao caiu. O ratchet olha razao.
  assert.equal(caiu(contagem(1, 2), contagem(3, 4)), true)
  assert.equal(caiu(contagem(3, 4), contagem(1, 2)), false)
})

// ─────────────────────────────────────────────────────────────────────────────
// CONTROLE NEGATIVO 1 — baixar a cobertura global REPROVA
// ─────────────────────────────────────────────────────────────────────────────

test("CONTROLE NEGATIVO: cobertura global que CAI reprova o ratchet", () => {
  const pior = { totals: totais(contagem(25858, 47018), contagem(627, 4105), contagem(1810, 2379)) }
  const v = vereditoDoRatchet(BASELINE, pior)
  assert.equal(v.ok, false, "uma unica linha a menos ja e regressao")
  assert.equal(v.problemas[0].regra, "regressao")
  assert.equal(v.problemas[0].metrica, "lines")
})

test("ratchet: cobertura IGUAL passa — o portao proibe descer, nao exige subir", () => {
  assert.equal(vereditoDoRatchet(BASELINE, { totals: BASELINE.totals }).ok, true)
})

test("ratchet: cobertura que SOBE passa", () => {
  const melhor = { totals: totais(contagem(26000, 47018), contagem(700, 4105), contagem(1900, 2379)) }
  assert.equal(vereditoDoRatchet(BASELINE, melhor).ok, true)
})

test("FAIL-CLOSED: medicao AUSENTE nao passa como 'igual ao baseline'", () => {
  // Nao medir nao e medir e estar igual — a regra que este PRD cobra em toda parte.
  const v = vereditoDoRatchet(BASELINE, { totals: {} })
  assert.equal(v.ok, false)
  assert.deepEqual([...new Set(v.problemas.map((p) => p.regra))], ["metrica_ausente_na_medicao"])
  assert.equal(v.problemas.length, 4, "as quatro metricas precisam reclamar")
})

test("FAIL-CLOSED: baseline AUSENTE reprova — sem piso nao ha ratchet", () => {
  assert.equal(problemasDoBaseline(null)[0].regra, "baseline_ausente")
  assert.equal(vereditoDaCobertura({ baseline: null, medicao: { totals: BASELINE.totals } }).ok, false)
})

// ─────────────────────────────────────────────────────────────────────────────
// CONTROLE NEGATIVO 2 — arquivo NOVO sem teste reprova
// ─────────────────────────────────────────────────────────────────────────────

test("CONTROLE NEGATIVO: arquivo novo SEM teste derruba razao e inventario", () => {
  // O caso do "esqueci de cobrir o arquivo que acabei de criar". Ele nao precisa
  // de regra propria: 200 linhas executaveis e zero cobertas baixam a razao E
  // aumentam o absoluto nao-coberto, entao os DOIS portoes reclamam.
  const b = BASELINE.totals
  const comArquivoNovo = {
    totals: totais(
      contagem(b.lines.covered, b.lines.total + 200),
      contagem(b.functions.covered, b.functions.total + 12),
      contagem(b.branches.covered, b.branches.total + 8),
    ),
  }
  const ratchet = vereditoDoRatchet(BASELINE, comArquivoNovo)
  assert.equal(ratchet.ok, false, "a razao caiu")
  const inventario = vereditoDoInventario(BASELINE, comArquivoNovo)
  assert.equal(inventario.ok, false, "a divida absoluta cresceu")
  assert.equal(inventario.problemas[0].regra, "divida_cresceu")
})

test("INVENTARIO: pega o caso que a razao sozinha deixaria passar", () => {
  // 1000 linhas novas, 900 cobertas: a RAZAO sobe (de 1/2 para ~0,9), mas o
  // numero absoluto de nao-cobertos vai de 1 para 101. Divida cresceu.
  const antes = { totals: totais(contagem(1, 2), contagem(1, 1), contagem(1, 1)) }
  const depois = { totals: totais(contagem(901, 1002), contagem(1, 1), contagem(1, 1)) }
  assert.equal(vereditoDoRatchet(antes, depois).ok, true, "pre-condicao: a razao subiu")
  assert.equal(vereditoDoInventario(antes, depois).ok, false, "mas o absoluto nao-coberto cresceu")
})

// ─────────────────────────────────────────────────────────────────────────────
// CONTROLE NEGATIVO 3 — diff sem teste reprova
// ─────────────────────────────────────────────────────────────────────────────

test("CONTROLE NEGATIVO: diff mal coberto reprova mesmo com a media global intacta", () => {
  // O buraco que o ratchet sozinho tem: um diff pequeno e mal coberto nao mexe o
  // bastante na media de 47 mil linhas para disparar. O diferencial pega.
  const diff = { tocouCodigo: true, totals: totais(contagem(5, 100), contagem(1, 10), contagem(1, 10)) }
  const v = vereditoDiferencial(diff)
  assert.equal(v.ok, false)
  assert.equal(v.problemas[0].regra, "diff_abaixo_do_piso")
  const global = vereditoDaCobertura({
    baseline: BASELINE, medicao: { totals: BASELINE.totals }, diff,
    porArquivo: {}, exclusoes: [],
  })
  assert.equal(global.ok, false, "o veredito final tem que reprovar por causa do diff")
  assert.ok(global.problemas.some((p) => p.portao === "diferencial"))
})

test("diferencial: diff BEM coberto passa", () => {
  const diff = { tocouCodigo: true, totals: totais(contagem(95, 100), contagem(9, 10), contagem(9, 10)) }
  assert.equal(vereditoDiferencial(diff).ok, true)
})

test("diferencial: os pisos do codigo novo sao mais altos que a media global", () => {
  assert.equal(LIMITES_DIFERENCIAIS.lines, 0.90)
  assert.equal(LIMITES_DIFERENCIAIS.functions, 0.85)
  assert.equal(LIMITES_DIFERENCIAIS.branches, 0.85)
})

test("diferencial: diff que NAO tocou codigo executavel nao inventa exigencia", () => {
  // So comentario, so doc, so teste: nao ha linha executavel nova a cobrir, e
  // cobrar 90% de zero seria exigencia fabricada.
  const v = vereditoDaCobertura({
    baseline: BASELINE, medicao: { totals: BASELINE.totals },
    diff: { tocouCodigo: false, totals: totais(contagem(0, 0), contagem(0, 0), contagem(0, 0)) },
    porArquivo: {}, exclusoes: [],
  })
  assert.ok(!v.portoes.some((p) => p.portao === "diferencial"), "o portao diferencial nem entra")
})

// ─────────────────────────────────────────────────────────────────────────────
// Exclusoes: nome, dono, prazo e evidencia — ou nao vale
// ─────────────────────────────────────────────────────────────────────────────

const EXCLUSAO_OK = Object.freeze({
  alvo: "src/legado/x.js", motivo: "wrapper de I/O sem logica", dono: "lucas",
  evidencia: ".gstack/evidence/x.json", prazo: "2026-12-31",
})

test("exclusao COMPLETA e aceita", () => {
  assert.equal(vereditoDasExclusoes([EXCLUSAO_OK]).ok, true)
})

test("CONTROLE NEGATIVO: exclusao sem dono, sem prazo ou sem evidencia e recusada", () => {
  for (const campo of ["motivo", "dono", "evidencia", "prazo"]) {
    const ex = { ...EXCLUSAO_OK, [campo]: "" }
    const v = vereditoDasExclusoes([ex])
    assert.equal(v.ok, false, `faltando ${campo} deveria recusar`)
    assert.equal(v.problemas[0].regra, "campo_ausente")
  }
})

test("CONTROLE NEGATIVO: excluir DIRETORIO inteiro e proibido", () => {
  // Excluir `src/legado/` sumiria com todo arquivo FUTURO criado ali, sem
  // ninguem revisar. A exclusao tem que nomear o arquivo.
  for (const alvo of ["src/legado/", "src/**/*.js", "src/legado/**"]) {
    const v = vereditoDasExclusoes([{ ...EXCLUSAO_OK, alvo }])
    assert.equal(v.ok, false, `${alvo} deveria ser recusado`)
    assert.ok(v.problemas.some((p) => p.regra === "diretorio_inteiro"))
  }
})

test("CONTROLE NEGATIVO: prazo que nao e data e recusado — exclusao sem prazo e permanente", () => {
  const v = vereditoDasExclusoes([{ ...EXCLUSAO_OK, prazo: "quando der" }])
  assert.equal(v.ok, false)
  assert.ok(v.problemas.some((p) => p.regra === "prazo_invalido"))
})

// ─────────────────────────────────────────────────────────────────────────────
// Modulos de decisao: 100% de branches
// ─────────────────────────────────────────────────────────────────────────────

test("modulo de decisao com branch INCOMPLETO reprova", () => {
  const porArquivo = Object.fromEntries(
    MODULOS_DE_DECISAO_TOTAL.map((a) => [a, { branches: contagem(10, 10) }]))
  assert.equal(vereditoDaDecisaoTotal(porArquivo).ok, true, "todos inteiros passam")

  porArquivo[MODULOS_DE_DECISAO_TOTAL[0]] = { branches: contagem(9, 10) }
  const v = vereditoDaDecisaoTotal(porArquivo)
  assert.equal(v.ok, false)
  assert.equal(v.problemas[0].regra, "decisao_incompleta")
})

test("FAIL-CLOSED: modulo de decisao NAO MEDIDO reprova — ausencia nao e 100%", () => {
  const v = vereditoDaDecisaoTotal({})
  assert.equal(v.ok, false)
  assert.equal(v.problemas.length, MODULOS_DE_DECISAO_TOTAL.length)
  assert.equal(v.problemas[0].regra, "modulo_critico_nao_medido")
})

test("os modulos de decisao total EXISTEM no repo — lista que aponta para o vazio e ficcao", () => {
  // Uma lista de caminhos podres reprovaria para sempre por 'nao medido', e o
  // motivo verdadeiro (arquivo renomeado) ficaria escondido atras do portao.
  for (const alvo of MODULOS_DE_DECISAO_TOTAL) {
    assert.equal(existsSync(path.join(raiz, alvo)), true, `${alvo} nao existe`)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// Proveniencia do baseline
// ─────────────────────────────────────────────────────────────────────────────

test("CONTROLE NEGATIVO: baseline sem proveniencia e recusado — numero anonimo nao e medicao", () => {
  for (const campo of ["derivedFromCommit", "treeHash", "node", "os", "comando", "include"]) {
    const b = { ...BASELINE, [campo]: undefined }
    const problemas = problemasDoBaseline(b)
    assert.ok(problemas.some((p) => p.regra === "proveniencia_incompleta" && p.campo === campo),
      `baseline sem ${campo} deveria ser recusado`)
  }
})

test("CONTROLE NEGATIVO: baseline com schema desconhecido e recusado", () => {
  const problemas = problemasDoBaseline({ ...BASELINE, schema: "outro" })
  assert.ok(problemas.some((p) => p.regra === "schema_desconhecido"))
})

test("baseline COMPLETO passa", () => {
  assert.deepEqual(problemasDoBaseline(BASELINE), [])
})

// ─────────────────────────────────────────────────────────────────────────────
// O veredito em bloco
// ─────────────────────────────────────────────────────────────────────────────

test("veredito final: um portao reprovado derruba o conjunto, e o relatorio diz QUAL", () => {
  const v = vereditoDaCobertura({
    baseline: BASELINE, medicao: { totals: BASELINE.totals },
    porArquivo: Object.fromEntries(MODULOS_DE_DECISAO_TOTAL.map((a) => [a, { branches: contagem(10, 10) }])),
    exclusoes: [{ ...EXCLUSAO_OK, dono: "" }],
  })
  assert.equal(v.ok, false)
  const reprovados = v.portoes.filter((p) => !p.ok).map((p) => p.portao)
  assert.deepEqual(reprovados, ["exclusoes"], "so o portao de exclusoes deveria reprovar")
  assert.ok(v.problemas.every((p) => p.portao === "exclusoes"))
})

test("veredito final: tudo em ordem aprova", () => {
  const v = vereditoDaCobertura({
    baseline: BASELINE, medicao: { totals: BASELINE.totals },
    porArquivo: Object.fromEntries(MODULOS_DE_DECISAO_TOTAL.map((a) => [a, { branches: contagem(10, 10) }])),
    exclusoes: [EXCLUSAO_OK],
  })
  assert.equal(v.ok, true, JSON.stringify(v.problemas))
})

// ─────────────────────────────────────────────────────────────────────────────
// A FRONTEIRA entre o executor e a politica
// ─────────────────────────────────────────────────────────────────────────────

/**
 * O executor MEDE; a politica JULGA. Entre os dois ha um contrato de formato, e
 * ele quebrou em silencio: `medirDiff` devolvia a chave `totais` (portugues) e
 * `vereditoDiferencial` lia `totals` (ingles). Resultado: cobertura diferencial
 * reportando `diff_nao_medido` em TODA execucao.
 *
 * Falhou FECHADO, entao nunca aprovou nada indevidamente -- mas teria bloqueado
 * o portao para sempre, e o recibo do CI foi o unico lugar onde isso apareceu.
 *
 * Os testes de unidade dos dois lados passavam: cada um usava seu proprio
 * vocabulario. So um teste que ATRAVESSA a fronteira pega isto, e por isso ele
 * existe.
 */
test("FRONTEIRA: o que `medirDiff` devolve e o que a politica sabe julgar", async () => {
  const { medirDiff, lerLcov } = await import(pathToFileURL(
    path.join(raiz, "scripts", "coverage-gate.mjs")).href)

  const lcov = [
    "SF:src/exemplo.js",
    "FNF:2", "FNH:2",
    "DA:10,1", "DA:11,1", "DA:12,0",
    "BRDA:10,0,0,1", "BRDA:10,0,1,1",
    "end_of_record",
  ].join("\n")

  const diff = [
    "--- a/src/exemplo.js",
    "+++ b/src/exemplo.js",
    "@@ -9,0 +10,3 @@",
    "+const a = 1",
    "+const b = 2",
    "+const c = 3",
  ].join("\n")

  const medido = medirDiff(lerLcov(lcov), "origin/master", diff)

  assert.equal(medido.tocouCodigo, true, "tres linhas executaveis novas foram tocadas")
  const v = vereditoDiferencial(medido)
  assert.ok(!v.problemas.some((x) => x.regra === "diff_nao_medido"),
    `a politica precisa conseguir LER a medicao — ${JSON.stringify(v.problemas)}`)

  // 2 de 3 linhas cobertas = 66%, abaixo do piso de 90%: o portao morde.
  assert.equal(v.ok, false, "diff mal coberto continua reprovando")
  assert.equal(v.problemas[0].regra, "diff_abaixo_do_piso")
})

test("FRONTEIRA: diff que so mexe em linha NAO executavel nao aciona o portao", async () => {
  const { medirDiff, lerLcov } = await import(pathToFileURL(
    path.join(raiz, "scripts", "coverage-gate.mjs")).href)

  const lcov = ["SF:src/exemplo.js", "FNF:1", "FNH:1", "DA:10,1", "end_of_record"].join("\n")
  // linha 99 nao aparece em nenhum `DA:` — comentario, import, chave solta
  const diff = ["--- a/src/exemplo.js", "+++ b/src/exemplo.js", "@@ -98,0 +99,1 @@", "+// so um comentario"].join("\n")

  const medido = medirDiff(lerLcov(lcov), "origin/master", diff)
  assert.equal(medido.tocouCodigo, false, "comentario nao e codigo a cobrir")
})

// ─────────────────────────────────────────────────────────────────────────────
// Observabilidade — o instrumento alcancou a arvore inteira?
// ─────────────────────────────────────────────────────────────────────────────

test("CONTROLE NEGATIVO: arquivo FORA da medicao reprova — cegueira nao e ausencia de teste", () => {
  // O defeito que originou a FASE 1: 54 fontes sumiam da suite cheia e
  // reapareciam medidas isoladamente, e a media global seguia parecendo saudavel
  // porque elas nem estavam no denominador.
  const v = vereditoDaObservabilidade({ naoMedido: ["src/mission/lease.js"], zerado: [] })
  assert.equal(v.ok, false)
  assert.equal(v.problemas[0].regra, "fonte_nao_medida")
  assert.equal(v.problemas[0].alvo, "src/mission/lease.js")
})

test("observabilidade: arquivo medido com ZERO nao e cegueira — e divida, e passa aqui", () => {
  // A distincao inteira do inventario: zero por cento e problema de TESTE.
  assert.equal(vereditoDaObservabilidade({ naoMedido: [], zerado: ["src/x.js", "src/y.js"] }).ok, true)
})

test("FAIL-CLOSED: sem inventario, a observabilidade nao pode ser afirmada", () => {
  assert.equal(vereditoDaObservabilidade(null).problemas[0].regra, "inventario_ausente")
  assert.equal(vereditoDaObservabilidade({}).ok, false)
})

test("o portao de observabilidade so entra quando ha inventario", () => {
  // O caminho LOCAL nao roda `--all`, entao seria julgado por uma exigencia que
  // nao tem como cumprir. Fail-closed vale para quem declara medir a arvore.
  const semInventario = vereditoDaCobertura({
    baseline: BASELINE, medicao: { totals: BASELINE.totals }, porArquivo: {}, exclusoes: [],
  })
  assert.ok(!semInventario.portoes.some((p) => p.portao === "observabilidade"))

  const comInventario = vereditoDaCobertura({
    baseline: BASELINE, medicao: { totals: BASELINE.totals }, porArquivo: {}, exclusoes: [],
    inventario: { naoMedido: ["src/z.js"], zerado: [] },
  })
  const portao = comInventario.portoes.find((p) => p.portao === "observabilidade")
  assert.equal(portao.ok, false)
  assert.ok(comInventario.problemas.some((p) => p.portao === "observabilidade"))
})

// ─────────────────────────────────────────────────────────────────────────────
// LOTE B — os ramos defensivos da própria política de cobertura
// ─────────────────────────────────────────────────────────────────────────────

test("`caiu` com contagem INVÁLIDA de qualquer lado responde `false` — não medir não é cair", () => {
  // A política julga números que vêm de um relatório do c8. Se um dos lados não
  // é medição, a resposta não pode ser "caiu" (acusaria regressão inexistente)
  // nem "subiu" (esconderia uma real). É `false`, e quem reprova é a regra
  // `metrica_ausente_*`, que sabe dizer QUAL lado faltou.
  const valida = contagem(50, 100)
  for (const invalida of [null, undefined, {}, { covered: 5 }, "80%"]) {
    assert.equal(caiu(invalida, valida), false, `${JSON.stringify(invalida)} à esquerda`)
    assert.equal(caiu(valida, invalida), false, `${JSON.stringify(invalida)} à direita`)
  }
})

test("`caiu` com denominador ZERO compara as razões diretamente", () => {
  // `total: 0` tem razão 1 por definição (módulo sem funções não tem função
  // descoberta). O produto cruzado não serve aqui — `0 * x < 0 * y` é sempre
  // falso — então a comparação cai na razão direta.
  const vazio = contagem(0, 0)
  const cheio = contagem(100, 100)
  const meio = contagem(50, 100)

  assert.equal(caiu(vazio, cheio), false, "1 contra 1 não é queda")
  assert.equal(caiu(meio, vazio), true, "0,5 contra 1 É queda")
  assert.equal(caiu(vazio, meio), false, "1 contra 0,5 é subida")
})

test("exclusão que NÃO É REGISTRO é recusada pela FORMA, não por campo ausente", () => {
  // O diagnóstico precisa mandar olhar o lugar certo: uma lista não tem `dono`
  // nem `prazo` a declarar — ela não é uma exclusão.
  for (const lixo of [null, undefined, [], "src/x.js", 42]) {
    const p = problemasDaExclusao(lixo)
    assert.equal(p[0].regra, "exclusao_invalida",
      `${JSON.stringify(lixo)} precisa reprovar pela forma — recebi ${JSON.stringify(p[0])}`)
  }
})

test("limites do diff: o contrato manda; sem contrato, o piso padrão", () => {
  // `limiteDe` permite ao chamador apertar o piso, nunca afrouxá-lo em silêncio:
  // quem passa limites está declarando uma exigência PRÓPRIA, e o default só
  // entra quando a dimensão não foi declarada.
  const diff = { tocouCodigo: true, totals: totais(contagem(88, 100), contagem(9, 10), contagem(9, 10)) }

  assert.equal(vereditoDiferencial(diff).ok, false, "88% está abaixo do piso padrão de 90%")
  assert.equal(vereditoDiferencial(diff, { limites: { lines: 0.80, statements: 0.80 } }).ok, true,
    "com limite declarado mais baixo para ESSAS dimensões, passa")
  assert.equal(vereditoDiferencial(diff, { limites: { functions: 0.99 } }).ok, false,
    "e um limite mais ALTO numa dimensão continua valendo")
})

test("diff que declarou ter tocado código mas NÃO trouxe métricas reprova", () => {
  // `tocouCodigo: true` sem `totals` é contradição: o medidor afirmou que houve
  // código novo e não disse quanto dele foi coberto. Aprovar seria confiar na
  // afirmação sem a medição que ela promete.
  const v = vereditoDiferencial({ tocouCodigo: true, totals: undefined })
  assert.equal(v.ok, false)
  assert.deepEqual([...new Set(v.problemas.map((p) => p.regra))], ["diff_nao_medido"])
  assert.equal(v.problemas.length, 4, "as quatro métricas precisam reclamar")
})

test("`vereditoDaCobertura` sem entrada NENHUMA reprova, em vez de estourar", () => {
  // O portão é chamado por um executor que lê arquivos de disco. Se nada foi
  // lido, a resposta é REPROVA — nunca uma exceção que derrubaria o CI sem dizer
  // o que faltou, e nunca uma aprovação por ausência de dados.
  for (const entrada of [undefined, null, {}]) {
    const v = vereditoDaCobertura(entrada)
    assert.equal(v.ok, false, `${JSON.stringify(entrada)} não pode aprovar`)
    assert.ok(v.problemas.some((p) => p.regra === "baseline_ausente"),
      "e o primeiro problema é a ausência de piso")
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// A ATRIBUIÇÃO do diferencial: cobertura DO DIFF, não do arquivo
// ─────────────────────────────────────────────────────────────────────────────

/**
 * FUNÇÃO E RAMO SÃO ATRIBUÍDOS POR LINHA.
 *
 * O lcov emite `FN:<linha>,<nome>` para cada função e `BRDA:<linha>,…` para cada
 * ramo. Somar o arquivo inteiro quando o diff toca duas linhas não é rigor — é
 * medir outra coisa, e cobrar do autor de um patch as funções que ele não
 * escreveu. Um portão assim é desligado na primeira semana.
 */
test("DIFERENCIAL: só a função que COMEÇA numa linha tocada entra na conta", async () => {
  const { medirDiff, lerLcov } = await import(pathToFileURL(
    path.join(raiz, "scripts", "coverage-gate.mjs")).href)

  const lcov = [
    "SF:src/exemplo.js",
    "FN:10,tocada", "FN:50,intocada",
    "FNDA:3,tocada", "FNDA:0,intocada",
    "FNF:2", "FNH:1",
    "DA:10,1", "DA:50,0",
    "BRDA:10,0,0,2", "BRDA:50,0,0,-",
    "end_of_record",
  ].join("\n")

  const diff = ["--- a/src/exemplo.js", "+++ b/src/exemplo.js", "@@ -9,0 +10,1 @@", "+function tocada() {}"].join("\n")
  const r = medirDiff(lerLcov(lcov), "origin/master", diff)

  assert.deepEqual(r.totals.functions, { covered: 1, total: 1 },
    "a função da linha 50 NÃO foi tocada pelo diff e não pode entrar no denominador")
  assert.deepEqual(r.totals.branches, { covered: 1, total: 1 },
    "o ramo da linha 50 também não")
})

test("DIFERENCIAL: função NOVA e descoberta reprova — é o que o portão existe para pegar", async () => {
  const { medirDiff, lerLcov } = await import(pathToFileURL(
    path.join(raiz, "scripts", "coverage-gate.mjs")).href)

  const lcov = [
    "SF:src/exemplo.js",
    "FN:10,nova", "FNDA:0,nova", "FNF:1", "FNH:0",
    "DA:10,0", "end_of_record",
  ].join("\n")
  const diff = ["--- a/src/exemplo.js", "+++ b/src/exemplo.js", "@@ -9,0 +10,1 @@", "+function nova() {}"].join("\n")
  const r = medirDiff(lerLcov(lcov), "origin/master", diff)

  assert.deepEqual(r.totals.functions, { covered: 0, total: 1 })
  assert.equal(vereditoDiferencial(r).ok, false, "função nova sem teste PRECISA reprovar")
  assert.ok(vereditoDiferencial(r).problemas.some((p) => p.metrica === "functions"))
})

test("MUTAÇÃO: a atribuição por ARQUIVO daria outro número — e o errado", async () => {
  // O controle que fixa o defeito corrigido: com 1 função tocada e 99 intocadas
  // e descobertas, a atribuição por arquivo diria 1/100 e reprovaria um patch
  // que cobriu tudo o que escreveu.
  const { medirDiff, lerLcov } = await import(pathToFileURL(
    path.join(raiz, "scripts", "coverage-gate.mjs")).href)

  const linhas = ["SF:src/grande.js", "FN:10,tocada", "FNDA:5,tocada"]
  for (let i = 0; i < 99; i += 1) {
    linhas.push(`FN:${100 + i},intocada${i}`, `FNDA:0,intocada${i}`)
  }
  linhas.push("FNF:100", "FNH:1", "DA:10,1", "end_of_record")

  const diff = ["--- a/src/grande.js", "+++ b/src/grande.js", "@@ -9,0 +10,1 @@", "+function tocada() {}"].join("\n")
  const r = medirDiff(lerLcov(linhas.join("\n")), "origin/master", diff)

  assert.deepEqual(r.totals.functions, { covered: 1, total: 1 },
    "só a tocada conta — por arquivo seria 1/100")
  assert.equal(vereditoDiferencial(r).ok, true,
    "um patch que cobriu tudo o que escreveu PRECISA passar")
})
