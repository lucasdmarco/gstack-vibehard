#!/usr/bin/env node
/**
 * O EXECUTOR do portao de cobertura. A politica vive em
 * `src/release/coverage-policy.js`; aqui so se MEDE e se ancora a medicao.
 *
 * Roda o c8, le o `lcov.info` (que tem contagem por LINHA, e por isso permite
 * cobertura diferencial), cruza com o diff, aplica os quatro portoes e emite um
 * recibo. Sai != 0 quando qualquer portao reprova.
 *
 * Modos:
 *   --write-baseline   reancora `.gstack/coverage/baseline.json` com a medicao
 *                      ATUAL. Uso deliberado e humano: reancorar e assumir a
 *                      divida do momento como novo piso.
 *   --base <ref>       a referencia do diff (default: `origin/master`).
 *   --skip-run         reaproveita `coverage/lcov.info` ja existente, para nao
 *                      pagar a suite duas vezes na mesma run de CI.
 *   --json             so o recibo, sem prosa.
 *
 * NAO tem `--allow-failure`, e isso e proposital: um portao com valvula de
 * escape e um relatorio com passos extras.
 */
import { execFileSync, spawnSync } from "node:child_process"
import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs"
import { join, dirname, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { vereditoDaCobertura, METRICAS, SCHEMA_BASELINE } from "../src/release/coverage-policy.js"

// `fileURLToPath` e nao `new URL(...).pathname`: o pathname vem PERCENT-ENCODED,
// e um diretorio com espaco no nome vira `%20` e nenhum arquivo e encontrado.
const raiz = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const CAMINHO_BASELINE = join(raiz, ".gstack", "coverage", "baseline.json")
const CAMINHO_EXCLUSOES = join(raiz, ".gstack", "coverage", "exclusoes.json")
const CAMINHO_RECIBO = join(raiz, ".gstack", "coverage", "recibo.json")
const CAMINHO_LCOV = join(raiz, "coverage", "lcov.info")

const args = process.argv.slice(2)
const temFlag = (f) => args.includes(f)
const valorDe = (f, padrao) => (args.indexOf(f) >= 0 ? args[args.indexOf(f) + 1] : padrao)

const COMANDO_C8 = ["c8", "--reporter=lcovonly", "--reporter=text-summary", "--include=src",
  "node", "--test", "tests/**/*.test.js"]

function rodarSuite() {
  const r = spawnSync("npx", COMANDO_C8, { cwd: raiz, stdio: "inherit", shell: process.platform === "win32" })
  // A SUITE MANDA. Cobertura de uma suite que falhou nao mede o produto: mede
  // ate onde ela chegou antes de morrer, e comparar isso com o baseline
  // aprovaria um repo quebrado ou reprovaria um sadio, os dois por engano.
  if (r.status !== 0) {
    console.error(`[coverage-gate] a suite falhou (status ${r.status}, sinal ${r.signal}) — nao ha medicao a comparar`)
    process.exit(r.status || 1)
  }
}

/**
 * Le o `lcov.info` em contagens por arquivo.
 *
 * O formato e de linhas com prefixo: `SF:` abre um arquivo, `DA:<linha>,<hits>`
 * e uma linha executavel, `BRDA:` um branch, `FNDA:` uma funcao. Ler o lcov (em
 * vez do `coverage-summary.json`) e o que permite saber QUAIS linhas estao
 * cobertas -- sem isso nao existe cobertura diferencial, so global.
 */
export function lerLcov(texto) {
  const arquivos = {}
  let atual = null
  for (const linha of String(texto).split(/\r?\n/)) {
    atual = aplicarLinhaLcov(linha.trim(), arquivos, atual)
  }
  return arquivos
}

const zerado = () => ({
  lines: { covered: 0, total: 0 }, statements: { covered: 0, total: 0 },
  functions: { covered: 0, total: 0 }, branches: { covered: 0, total: 0 },
  linhasCobertas: new Set(), linhasExecutaveis: new Set(),
  // FUNCOES E RAMOS POR LINHA -- e o que permite medir o DIFF, e nao o arquivo.
  funcoesPorNome: new Map(), hitsPorNome: new Map(), ramosPorLinha: new Map(),
})

function aplicarLinhaLcov(linha, arquivos, atual) {
  if (linha.startsWith("SF:")) {
    const alvo = normalizar(linha.slice(3))
    arquivos[alvo] = arquivos[alvo] || zerado()
    return arquivos[alvo]
  }
  if (!atual) return atual
  contarLinha(linha, atual)
  return linha === "end_of_record" ? null : atual
}

const CONTADORES = Object.freeze([
  { prefixo: "DA:", aplicar: contarDA },
  // FNF/FNH dao os totais do ARQUIVO; `FN:`/`FNDA:` dao a posicao e os hits de
  // CADA funcao, que e o que permite atribuir funcao ao DIFF.
  { prefixo: "FNF:", aplicar: (resto, a) => { a.functions.total = Number(resto) } },
  { prefixo: "FNH:", aplicar: (resto, a) => { a.functions.covered = Number(resto) } },
  { prefixo: "FN:", aplicar: registrarFuncao },
  { prefixo: "FNDA:", aplicar: registrarHitsDaFuncao },
  { prefixo: "BRDA:", aplicar: contarBRDA },
])

/** `FN:<linha>,<nome>` — onde cada funcao comeca. */
function registrarFuncao(resto, a) {
  const i = resto.indexOf(",")
  if (i < 0) return
  a.funcoesPorNome.set(resto.slice(i + 1), Number(resto.slice(0, i)))
}

/** `FNDA:<hits>,<nome>` — quantas vezes cada funcao rodou. */
function registrarHitsDaFuncao(resto, a) {
  const i = resto.indexOf(",")
  if (i < 0) return
  a.hitsPorNome.set(resto.slice(i + 1), Number(resto.slice(0, i)))
}

function contarLinha(linha, a) {
  for (const c of CONTADORES) {
    if (linha.startsWith(c.prefixo)) { c.aplicar(linha.slice(c.prefixo.length), a); return }
  }
}

function contarDA(resto, a) {
  const [n, hits] = resto.split(",")
  const numero = Number(n)
  a.linhasExecutaveis.add(numero)
  a.lines.total += 1
  a.statements.total += 1
  if (Number(hits) > 0) {
    a.linhasCobertas.add(numero)
    a.lines.covered += 1
    a.statements.covered += 1
  }
}

function contarBRDA(resto, a) {
  const [linha, , , taken] = resto.split(",")
  const coberto = taken !== "-" && Number(taken) > 0
  a.branches.total += 1
  if (coberto) a.branches.covered += 1
  const n = Number(linha)
  const atual = a.ramosPorLinha.get(n) || { covered: 0, total: 0 }
  atual.total += 1
  if (coberto) atual.covered += 1
  a.ramosPorLinha.set(n, atual)
}


const normalizar = (p) => relative(raiz, resolve(raiz, p)).split("\\").join("/")

/** Soma por arquivo -> totais do projeto. */
export function somar(porArquivo, quais = Object.keys(porArquivo)) {
  const totais = { lines: z(), statements: z(), functions: z(), branches: z() }
  for (const alvo of quais) {
    const a = porArquivo[alvo]
    if (!a) continue
    for (const m of METRICAS) { totais[m].covered += a[m].covered; totais[m].total += a[m].total }
  }
  return totais
}
const z = () => ({ covered: 0, total: 0 })

/** As linhas ADICIONADAS ou ALTERADAS por arquivo, a partir do diff unificado. */
export function linhasDoDiff(texto) {
  const porArquivo = {}
  let alvo = null
  let cursor = 0
  for (const linha of String(texto).split(/\r?\n/)) {
    const res = aplicarLinhaDiff(linha, porArquivo, alvo, cursor)
    alvo = res.alvo; cursor = res.cursor
  }
  return porArquivo
}

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/

/**
 * As regras do diff unificado, EM ORDEM. A ordem e o contrato:
 * o cabecalho abre o arquivo, o hunk reposiciona o cursor, e so entao as linhas
 * de conteudo contam. Fora de ordem, um `+++` seria lido como linha adicionada.
 */
const REGRAS_DO_DIFF = Object.freeze([
  { quando: (l) => l.startsWith("+++ b/"), aplicar: abrirArquivo },
  { quando: (l) => HUNK.test(l), aplicar: (c) => ({ alvo: c.alvo, cursor: Number(HUNK.exec(c.linha)[1]) }) },
  // sem arquivo aberto, ou linha vazia: nao ha o que contar
  { quando: (l, alvo) => !alvo || !l, aplicar: (c) => ({ alvo: c.alvo, cursor: c.cursor }) },
  { quando: (l) => l.startsWith("+"), aplicar: adicionarLinha },
  // removida: nao existe no arquivo NOVO, entao o cursor nao anda
  { quando: (l) => l.startsWith("-"), aplicar: (c) => ({ alvo: c.alvo, cursor: c.cursor }) },
])

function abrirArquivo(c) {
  const novo = c.linha.slice(6)
  c.porArquivo[novo] = c.porArquivo[novo] || new Set()
  return { alvo: novo, cursor: c.cursor }
}

function adicionarLinha(c) {
  c.porArquivo[c.alvo].add(c.cursor)
  return { alvo: c.alvo, cursor: c.cursor + 1 }
}

function aplicarLinhaDiff(linha, porArquivo, alvo, cursor) {
  for (const r of REGRAS_DO_DIFF) {
    if (r.quando(linha, alvo)) return r.aplicar({ linha, porArquivo, alvo, cursor })
  }
  return { alvo, cursor: cursor + 1 } // contexto: existe nos dois lados
}

function git(argv) {
  try { return execFileSync("git", argv, { cwd: raiz, encoding: "utf-8", timeout: 60000 }) }
  catch { return "" }
}

/** A cobertura SO das linhas que este diff tocou. */
/**
 * Acumula UM arquivo tocado, contando SO o que o diff alcancou.
 *
 * A versao anterior somava as funcoes e os ramos do ARQUIVO INTEIRO, com o
 * comentario de que "funcoes nao tem numero de linha confiavel no lcov". Isso e
 * FALSO: o lcov emite `FN:<linha>,<nome>` para cada funcao e `BRDA:<linha>,...`
 * para cada ramo. Eu simplesmente nao os lia.
 *
 * A consequencia nao era rigor, era MEDIR OUTRA COISA. Medido neste RC: o
 * diferencial reportava `functions 814/1009` porque contava 666 funcoes que o
 * diff nunca tocou -- duas linhas alteradas num arquivo de 101 funcoes traziam
 * as 101. Pela atribuicao correta, o mesmo diff da `337/343`.
 *
 * Cobertura DIFERENCIAL e cobertura DO DIFF. Cobrar do autor de um patch as
 * funcoes que ele nao escreveu nao e exigencia alta: e exigencia errada, e a
 * primeira coisa que alguem faz com um portao assim e desliga-lo.
 *
 * O TETO continua o mesmo (85% em funcoes e ramos, 90% em linhas). O que muda e
 * o denominador passar a ser o diff.
 */
function acumularArquivo(a, linhas, totais) {
  let tocou = false
  for (const n of linhas) {
    if (!a.linhasExecutaveis.has(n)) continue
    tocou = true
    totais.lines.total += 1; totais.statements.total += 1
    if (a.linhasCobertas.has(n)) { totais.lines.covered += 1; totais.statements.covered += 1 }
  }
  acumularFuncoes(a, linhas, totais)
  acumularRamos(a, linhas, totais)
  return tocou
}

/** As funcoes que COMECAM numa linha tocada pelo diff. */
function acumularFuncoes(a, linhas, totais) {
  for (const [nome, linha] of a.funcoesPorNome) {
    if (!linhas.has(linha)) continue
    totais.functions.total += 1
    if ((a.hitsPorNome.get(nome) || 0) > 0) totais.functions.covered += 1
  }
}

/** Os ramos que vivem numa linha tocada pelo diff. */
function acumularRamos(a, linhas, totais) {
  for (const [linha, r] of a.ramosPorLinha) {
    if (!linhas.has(linha)) continue
    totais.branches.total += r.total
    totais.branches.covered += r.covered
  }
}

export function medirDiff(porArquivo, base, brutoInjetado = null) {
  const bruto = brutoInjetado ?? git(["diff", "--unified=0", `${base}...HEAD`, "--", "src"])
  const tocadas = linhasDoDiff(bruto)
  const totais = { lines: z(), statements: z(), functions: z(), branches: z() }
  let tocouCodigo = false
  for (const [alvo, linhas] of Object.entries(tocadas)) {
    const a = porArquivo[alvo]
    if (!a || linhas.size === 0) continue
    if (acumularArquivo(a, linhas, totais)) tocouCodigo = true
  }
  // `totals`, e nao `totais`: a politica le a chave em ingles, como o resto do
  // formato lcov. Escrever em portugues aqui fez o portao diferencial reportar
  // `diff_nao_medido` em TODA execucao -- fail-closed, entao nunca aprovou nada
  // indevidamente, mas teria bloqueado para sempre.
  return { tocouCodigo, totals: totais, arquivos: Object.keys(tocadas).filter((f) => porArquivo[f]) }
}

const lerJson = (p, padrao) => {
  try { return existsSync(p) ? JSON.parse(readFileSync(p, "utf-8")) : padrao }
  catch { return padrao }
}

function baselineNovo(totais, base) {
  return {
    schema: SCHEMA_BASELINE,
    medidoEm: new Date().toISOString(),
    commit: git(["rev-parse", "HEAD"]).trim(),
    node: process.version,
    os: `${process.platform}-${process.arch}`,
    comando: COMANDO_C8.join(" "),
    include: ["src"],
    exclude: [],
    baseDoDiff: base,
    totals: totais,
  }
}

function main() {
  if (!temFlag("--skip-run")) rodarSuite()
  if (!existsSync(CAMINHO_LCOV)) {
    console.error(`[coverage-gate] sem ${CAMINHO_LCOV} — nao ha medicao, e nao medir nao aprova`)
    process.exit(1)
  }
  const porArquivo = lerLcov(readFileSync(CAMINHO_LCOV, "utf-8"))
  const totais = somar(porArquivo)
  const base = valorDe("--base", "origin/master")

  if (temFlag("--write-baseline")) {
    mkdirSync(dirname(CAMINHO_BASELINE), { recursive: true })
    writeFileSync(CAMINHO_BASELINE, `${JSON.stringify(baselineNovo(totais, base), null, 2)}\n`, "utf-8")
    console.log(`[coverage-gate] baseline reancorado em ${CAMINHO_BASELINE}`)
    return 0
  }

  const baseline = lerJson(CAMINHO_BASELINE, null)
  const exclusoes = lerJson(CAMINHO_EXCLUSOES, { exclusoes: [] }).exclusoes
  const veredito = vereditoDaCobertura({
    baseline, medicao: { totals: totais }, diff: medirDiff(porArquivo, base), porArquivo, exclusoes,
  })

  mkdirSync(dirname(CAMINHO_RECIBO), { recursive: true })
  const recibo = {
    schema: "gstack.coverage-receipt.v1",
    commit: git(["rev-parse", "HEAD"]).trim(),
    node: process.version, os: `${process.platform}-${process.arch}`,
    medidoEm: new Date().toISOString(), totals: totais, veredito,
  }
  writeFileSync(CAMINHO_RECIBO, `${JSON.stringify(recibo, null, 2)}\n`, "utf-8")

  if (temFlag("--json")) console.log(JSON.stringify(recibo, null, 2))
  else relatar(recibo)
  return veredito.ok ? 0 : 1
}

const alvoDoProblema = (p) => [p.metrica, p.alvo].filter(Boolean).map((x) => ` (${x})`).join("")

function imprimirTotais(totals) {
  for (const m of METRICAS) console.log(`  ${m.padEnd(11)}: ${totals[m].covered}/${totals[m].total}`)
}

function imprimirVeredito(veredito) {
  for (const p of veredito.portoes) console.log(`  [${p.ok ? "ok" : "REPROVA"}] ${p.portao}`)
  for (const p of veredito.problemas) console.log(`  ✗ ${p.portao}/${p.regra}${alvoDoProblema(p)}: ${p.motivo}`)
}

function relatar(recibo) {
  console.log("\n── portao de cobertura ──")
  imprimirTotais(recibo.totals)
  imprimirVeredito(recibo.veredito)
  console.log(recibo.veredito.ok ? "  → cobertura protegida" : "  → REPROVADO")
}

if (process.argv[1] && process.argv[1].endsWith("coverage-gate.mjs")) process.exit(main())
