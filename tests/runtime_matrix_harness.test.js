import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync, writeFileSync, mkdtempSync, mkdirSync, readdirSync, existsSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { cleanupTmp } from "./helpers/tmp.js"

/**
 * Trilha B2 — contrato do HARNESS da matriz de runtime.
 *
 * Estes testes protegem o instrumento, não o produto. Motivo: o diagnóstico do
 * WIP mostrou o `doctor` reportando a versão do HOST nas quatro linhas da matriz,
 * porque `src/installer/doctor.js:68` faz `execFileSync("node", ["--version"])` —
 * lê o PATH, não `process.version`. Isso é legítimo no produto, que diagnostica o
 * ambiente do usuário, e NÃO se limita ao doctor: qualquer subprocesso que
 * invoque `node`, `npm` ou `npx` herda a mesma resolução.
 *
 * Sem os guards abaixo, a matriz mediria o Node errado e concluiria
 * `runtime_incompatible` — atribuindo ao GStack um defeito do arranjo de teste,
 * e confirmando a suspeita inicial pelo motivo errado, que é o pior desfecho.
 */

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const runner = path.join(repoRoot, "scripts", "test-runtime-matrix.mjs")
const fonte = () => readFileSync(runner, "utf8")
const imp = () => import(`file:///${runner.replace(/\\/g, "/")}?t=${Date.now()}`)

// ── Isolamento do ambiente ───────────────────────────────────────────────────

test("a sandbox redireciona TODAS as variáveis de escrita", () => {
  const src = fonte()
  const OBRIGATORIAS = [
    "HOME", "USERPROFILE",
    "TEMP", "TMP", "TMPDIR",
    "APPDATA", "LOCALAPPDATA",
    "XDG_CONFIG_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME",
    "GIT_CONFIG_GLOBAL",
    "NPM_CONFIG_CACHE", "NPM_CONFIG_PREFIX", "NPM_CONFIG_USERCONFIG",
  ]
  for (const v of OBRIGATORIAS) {
    assert.match(src, new RegExp(`\\b${v}\\s*:`), `\`${v}\` precisa ser redirecionado — basta uma esquecida para o subprocesso escrever no HOME real`)
  }
})

test("o PATH da sandbox começa pelo diretório do Node ALVO", () => {
  const src = fonte()
  assert.match(src, /PATH:\s*`\$\{path\.dirname\(nodeBin\)\}\$\{path\.delimiter\}/,
    "sem isto, `node`/`npm`/`npx` invocados por subprocesso alcançam o Node do host")
  // Windows resolve variáveis de ambiente sem diferenciar caixa, mas o objeto
  // passado ao spawn, não — daí as duas grafias.
  assert.match(src, /\bPath:\s*`\$\{path\.dirname\(nodeBin\)\}/, "grafia `Path` também, para Windows")
})

test("o CLI é iniciado pelo node.exe ABSOLUTO do alvo, nunca por `node` do PATH", () => {
  const src = fonte()
  assert.match(src, /const chamar = \(args, cwd = prep\.proj\) => rodar\(nodeBin, \[prep\.entry/,
    "o binário alvo é o executor; o PATH é reforço, não o mecanismo")
  assert.ok(!/rodar\("node",/.test(src), "nenhuma chamada resolve `node` pelo PATH")
})

// ── Verificação tripla da identidade do Node ─────────────────────────────────

test("o harness exige as TRÊS provas de identidade antes de medir o produto", () => {
  const src = fonte()
  assert.match(src, /-p", "process\.version/, "1) process.version do binário alvo")
  assert.match(src, /isWin \? "where\.exe" : "which"/, "2) where/which resolve para o alvo")
  assert.match(src, /versions\?\.node !== versaoEsperada/, "3) doctor.versions.node bate com o alvo")

  // A verificação vem ANTES de instalar e de rodar qualquer oráculo. Comparar as
  // CHAMADAS, não as definições — a definição de `prepararProjeto` aparece antes
  // no arquivo e inverteria a ordem sem que nada estivesse errado.
  const iAmbiente = src.indexOf("const amb = verificarAmbienteNode(")
  const iPreparar = src.indexOf("const prep = prepararProjeto(")
  assert.ok(iAmbiente > 0, "a chamada de verificação precisa existir")
  assert.ok(iPreparar > 0, "a chamada de preparação precisa existir")
  assert.ok(iAmbiente < iPreparar,
    "medir o produto num ambiente não verificado produziria veredito sobre o Node errado")
})

/**
 * COMPORTAMENTAL, não textual. A primeira versão destes testes procurava strings
 * no fonte e nem chegava a chamar `verificarAmbienteNode` — a afirmação
 * "controle negativo reprovando" estava acima da prova.
 */
test("CONTROLE NEGATIVO: PATH resolvendo OUTRO Node é detectado de fato", async () => {
  const { verificarAmbienteNode } = await imp()
  const nodeAlvo = process.execPath
  const versao = process.version

  // Diretório falso ANTES do alvo no PATH: `where`/`which` resolve para lá.
  const falso = mkdtempSync(path.join(tmpdir(), "gstack-pathfalso-"))
  try {
    const nomeExe = process.platform === "win32" ? "node.exe" : "node"
    writeFileSync(path.join(falso, nomeExe), "#!/bin/sh\necho v0.0.0\n", { mode: 0o755 })

    const env = { ...process.env, PATH: `${falso}${path.delimiter}${process.env.PATH}`, Path: `${falso}${path.delimiter}${process.env.PATH}` }
    const r = verificarAmbienteNode(nodeAlvo, env, versao)

    assert.equal(r.pathApontaAlvo, false, "o PATH resolve para o diretório falso")
    assert.equal(r.problemas.length, 1, "o problema precisa ser reportado")
    assert.match(r.problemas[0], /PATH resolve `node` para/, "a razão nomeia o que foi resolvido")
    // O TOKEN UNICO, nao o caminho inteiro. No Windows o `where` pode devolver
    // o caminho em 8.3 (`GSTACK~1`) ou com outra caixa, e no macOS o temp e
    // symlink -- comparar a string completa mede a FORMA do caminho, nao o
    // achado. Medido no runner Windows do CI: a mensagem trazia o diretorio
    // certo numa forma que `includes` nao casava.
    const token = path.basename(falso).toLowerCase()
    assert.ok(r.problemas[0].toLowerCase().includes(token),
      `a mensagem precisa nomear o diretorio falso (${token}); veio: ${r.problemas[0]}`)
  } finally { cleanupTmp(falso) }
})

test("CONTROLE POSITIVO: PATH apontando para o alvo é aceito", async () => {
  const { verificarAmbienteNode } = await imp()
  const nodeAlvo = process.execPath
  const dir = path.dirname(nodeAlvo)
  const env = { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, Path: `${dir}${path.delimiter}${process.env.PATH}` }

  const r = verificarAmbienteNode(nodeAlvo, env, process.version)
  assert.equal(r.pathApontaAlvo, true)
  assert.deepEqual(r.problemas, [], "ambiente correto não pode produzir problema")
  assert.equal(r.processVersion, process.version)
})

test("CONTROLE NEGATIVO: process.version divergente do esperado é detectado", async () => {
  const { verificarAmbienteNode } = await imp()
  const dir = path.dirname(process.execPath)
  const env = { ...process.env, PATH: `${dir}${path.delimiter}${process.env.PATH}`, Path: `${dir}${path.delimiter}${process.env.PATH}` }

  const r = verificarAmbienteNode(process.execPath, env, "v99.99.99")
  assert.equal(r.problemas.length, 1)
  assert.match(r.problemas[0], /process\.version` = v\d+\.\d+\.\d+, esperado v99\.99\.99/,
    "a divergência precisa mostrar os DOIS valores")
})

// ── Leituras: comportamento, não texto ───────────────────────────────────────

const linha = (node, verdict, backend, sqlite) => ({
  node, verdict, backend_observado: backend, sqlite_available: sqlite,
  degradacao_autorizada: !sqlite && backend === "jsonl_fallback",
})

test("vereditos de AMBIENTE são excluídos das leituras — não viram evidência do produto", async () => {
  const { leituras } = await imp()
  // Duas linhas compatíveis + uma inválida por ambiente: a inválida não pode
  // reprovar nem aprovar nada sobre o produto.
  const r = leituras([
    linha("v22.21.1", "runtime_compatible", "sqlite", true),
    linha("v24.14.0", "runtime_compatible", "sqlite", true),
    { node: "v20.19.5", verdict: "test_environment_invalid", motivo: "PATH errado" },
  ])
  assert.equal(r.strict.ok, true, "a linha de ambiente não entra no cálculo")
  assert.equal(r.declared_degradation.ok, true)
})

test("rodada SEM nenhuma medição válida é INCONCLUSIVA, nunca aprovada", async () => {
  const { leituras } = await imp()
  const r = leituras([
    { node: "v18.20.8", verdict: "test_environment_invalid", motivo: "PATH errado" },
    { node: "v20.19.5", verdict: "test_environment_unsupported", motivo: "npm falhou" },
  ])
  assert.equal(r.strict.ok, false, "aprovar aqui seria verde por ausência de medição")
  assert.equal(r.declared_degradation.ok, false)
  assert.match(r.strict.motivo, /inconclusiva/)
})

test("`strict` reprova backend divergente; `declared_degradation` aceita a degradação prevista", async () => {
  const { leituras } = await imp()
  // O caso REAL da matriz: 18/20 sem sqlite, 22/24 com.
  const r = leituras([
    linha("v18.20.8", "runtime_compatible", "jsonl_fallback", false),
    linha("v20.19.5", "runtime_compatible", "jsonl_fallback", false),
    linha("v22.21.1", "runtime_compatible", "sqlite", true),
    linha("v24.14.0", "runtime_compatible", "sqlite", true),
  ])
  assert.equal(r.strict.ok, false, "backend difere entre versões")
  assert.match(r.strict.motivo, /backend difere entre versoes/)
  assert.equal(r.declared_degradation.ok, true,
    "a degradação é autorizada pela capacidade ausente — é o design do PRD14")
})

test("degradação SEM capacidade ausente que a autorize reprova as duas leituras", async () => {
  const { leituras } = await imp()
  // `jsonl_fallback` com `sqlite` DISPONÍVEL: o produto degradou sem motivo.
  const r = leituras([linha("v24.14.0", "runtime_compatible", "jsonl_fallback", true)])
  assert.equal(r.declared_degradation.ok, false)
  assert.match(r.declared_degradation.motivo, /sem capacidade ausente que a autorize/)
})

test("toda leitura reprovada carrega razão — nunca `ok:false` com `motivo:null`", async () => {
  const { leituras } = await imp()
  const casos = [
    [linha("v18.20.8", "runtime_incompatible", "sqlite", true)],
    [linha("v18.20.8", "runtime_compatible", "jsonl_fallback", true)],
    [{ node: "v18.20.8", verdict: "test_environment_invalid" }],
  ]
  for (const c of casos) {
    const r = leituras(c)
    for (const [nome, l] of Object.entries(r)) {
      if (!l.ok) assert.ok(l.motivo && l.motivo.length > 5, `${nome} reprovou sem razão utilizável`)
    }
  }
})

// ── Exit code: ausência de medição ≠ sucesso ─────────────────────────────────

test("exit 2 quando NÃO houve medição — o CI não pode passar verde sem medir", async () => {
  const { exitCodeDe, EXIT } = await imp()

  assert.equal(exitCodeDe({ resultados: [] }), EXIT.SEM_MEDICAO, "rodada vazia")
  assert.equal(exitCodeDe({
    resultados: [
      { verdict: "test_environment_invalid" },
      { verdict: "test_environment_unsupported" },
    ],
  }), EXIT.SEM_MEDICAO, "só ambiente: nada foi medido sobre o produto")
})

test("exit 1 para incompatibilidade do PRODUTO, mesmo com linhas de ambiente junto", async () => {
  const { exitCodeDe, EXIT } = await imp()
  assert.equal(exitCodeDe({
    resultados: [
      { verdict: "test_environment_invalid" },
      { verdict: "runtime_incompatible" },
      { verdict: "runtime_compatible" },
    ],
  }), EXIT.INCOMPATIVEL)
})

/**
 * A versão anterior deste teste afirmava que "uma linha medida basta" — e era
 * justamente a regra frouxa que deixava evidência parcial passar como completa.
 * Agora exit 0 exige que TODAS as linhas tenham sido medidas.
 */
test("exit 0 SÓ quando TODAS as linhas foram medidas e o produto passou", async () => {
  const { exitCodeDe, EXIT } = await imp()
  assert.equal(exitCodeDe({ resultados: [{ verdict: "runtime_compatible" }] }), EXIT.MEDICAO_VALIDA)
  assert.equal(exitCodeDe({
    resultados: [{ verdict: "runtime_compatible" }, { verdict: "runtime_compatible" }],
  }), EXIT.MEDICAO_VALIDA)

  assert.equal(exitCodeDe({
    resultados: [{ verdict: "runtime_compatible" }, { verdict: "test_environment_unsupported" }],
  }), EXIT.SEM_MEDICAO, "uma linha sem medição já torna a rodada incompleta")
})

test("os três códigos são DISTINTOS — significados não intercambiáveis", async () => {
  const { EXIT } = await imp()
  const vals = Object.values(EXIT)
  assert.equal(new Set(vals).size, vals.length)
  assert.deepEqual(EXIT, { MEDICAO_VALIDA: 0, INCOMPATIVEL: 1, SEM_MEDICAO: 2 })
})

// ── Agregação entre jobs ─────────────────────────────────────────────────────

test("AGREGAÇÃO: a divergência de backend só aparece com os quatro Nodes juntos", async () => {
  const { agregar, leituras } = await imp()
  const tarball = { path: "x.tgz", sha256: "sha256:abc" }
  // Como no CI: cada job roda UM Node e produz seu relatório.
  const porJob = [
    { tarball, os: "linux/x64", resultados: [linha("v18.20.8", "runtime_compatible", "jsonl_fallback", false)] },
    { tarball, os: "linux/x64", resultados: [linha("v20.19.5", "runtime_compatible", "jsonl_fallback", false)] },
    { tarball, os: "linux/x64", resultados: [linha("v22.21.1", "runtime_compatible", "sqlite", true)] },
    { tarball, os: "linux/x64", resultados: [linha("v24.14.0", "runtime_compatible", "sqlite", true)] },
  ]

  // Isoladamente, cada job vê UM backend e `strict` passa por vacuidade.
  for (const j of porJob) assert.equal(leituras(j.resultados).strict.ok, true)

  const agg = agregar(porJob)
  assert.equal(agg.resultados.length, 4)
  assert.equal(agg.leituras.strict.ok, false, "junto, a divergência aparece")
  assert.match(agg.leituras.strict.motivo, /backend difere entre versoes/)
  assert.equal(agg.leituras.declared_degradation.ok, true)
})

test("AGREGAÇÃO recusa relatórios de TARBALLS diferentes", async () => {
  const { agregar } = await imp()
  const agg = agregar([
    { tarball: { sha256: "sha256:aaa" }, os: "linux/x64", resultados: [] },
    { tarball: { sha256: "sha256:bbb" }, os: "linux/x64", resultados: [] },
  ])
  assert.match(agg.erro, /tarballs diferentes/, "agregar artefatos distintos compararia coisas diferentes")
  assert.deepEqual(agg.resultados, [])
})

/**
 * Um único relatório produzia `erro:null`, uma medição e exit 0 — anunciando
 * cobertura de quatro versões a partir de uma. Job ausente virava evidência
 * "agregada" verde.
 */
test("NEGATIVO: AGREGAÇÃO com conjunto INCOMPLETO é recusada", async () => {
  const { agregar, exitCodeDe, EXIT } = await imp()
  const tarball = { sha256: "sha256:abc" }
  const um = { tarball, os: "linux/x64", resultados: [linha("v24.14.0", "runtime_compatible", "sqlite", true)] }

  const agg = agregar([um])
  assert.match(agg.erro, /conjunto incompleto: faltam Node 18, 20, 22/)
  assert.deepEqual(agg.resultados, [], "nada é agregado a partir de conjunto incompleto")
  assert.equal(exitCodeDe(agg), EXIT.SEM_MEDICAO)
})

test("NEGATIVO: AGREGAÇÃO com versão DUPLICADA é recusada", async () => {
  const { agregar } = await imp()
  const tarball = { sha256: "sha256:abc" }
  const rel = (v, b, s) => ({ tarball, os: "linux/x64", resultados: [linha(v, "runtime_compatible", b, s)] })
  const agg = agregar([
    rel("v18.20.8", "jsonl_fallback", false),
    rel("v18.20.8", "jsonl_fallback", false),
    rel("v22.21.1", "sqlite", true),
    rel("v24.14.0", "sqlite", true),
  ])
  assert.match(agg.erro, /versao duplicada no conjunto: 18/, "duplicata mascararia a versão faltante")
})

test("NEGATIVO: AGREGAÇÃO com SOs DIFERENTES é recusada — a agregação é POR SO", async () => {
  const { agregar } = await imp()
  const tarball = { sha256: "sha256:abc" }
  const rel = (v, b, s, os) => ({ tarball, os, resultados: [linha(v, "runtime_compatible", b, s)] })
  const agg = agregar([
    rel("v18.20.8", "jsonl_fallback", false, "linux/x64"),
    rel("v20.19.5", "jsonl_fallback", false, "win32/x64"),
    rel("v22.21.1", "sqlite", true, "linux/x64"),
    rel("v24.14.0", "sqlite", true, "linux/x64"),
  ])
  assert.match(agg.erro, /SOs diferentes/)
})

test("POSITIVO: conjunto COMPLETO das quatro versões, mesmo SO e tarball, agrega", async () => {
  const { agregar, exitCodeDe, EXIT } = await imp()
  const tarball = { sha256: "sha256:abc" }
  const rel = (v, b, s) => ({ tarball, os: "linux/x64", resultados: [linha(v, "runtime_compatible", b, s)] })
  const agg = agregar([
    rel("v18.20.8", "jsonl_fallback", false),
    rel("v20.19.5", "jsonl_fallback", false),
    rel("v22.21.1", "sqlite", true),
    rel("v24.14.0", "sqlite", true),
  ])
  assert.equal(agg.erro, undefined, "o caminho legítimo continua funcionando")
  assert.equal(agg.resultados.length, 4)
  assert.equal(agg.completude.ok, true)
  assert.equal(exitCodeDe(agg), EXIT.MEDICAO_VALIDA)
})

// ── Completude: medição parcial não é sucesso ────────────────────────────────

/**
 * Reprodução do achado: `runtime_compatible` no 24 junto de
 * `test_environment_unsupported` no 18 devolvia exit 0. Para uma matriz de
 * quatro versões, uma linha útil é evidência PARCIAL vendida como completa.
 */
test("P0: QUALQUER versão sem medição torna a rodada incompleta (exit 2)", async () => {
  const { exitCodeDe, EXIT } = await imp()
  assert.equal(exitCodeDe({
    resultados: [
      { node: "v24.14.0", verdict: "runtime_compatible" },
      { node: "v18.20.8", verdict: "test_environment_unsupported" },
    ],
  }), EXIT.SEM_MEDICAO, "3 de 4 medidas não é sucesso")

  assert.equal(exitCodeDe({
    resultados: [
      { node: "v24.14.0", verdict: "runtime_compatible" },
      { node: "v18.20.8", verdict: "test_environment_invalid" },
    ],
  }), EXIT.SEM_MEDICAO)
})

test("`avaliarCompletude` nomeia exatamente quais versões ficaram sem medição", async () => {
  const { avaliarCompletude } = await imp()
  const r = avaliarCompletude([
    { node: "v18.20.8", verdict: "test_environment_invalid" },
    { node: "v20.19.5", verdict: "runtime_compatible" },
    { node: "v22.21.1", verdict: "runtime_compatible" },
    { node: "v24.14.0", verdict: "test_environment_unsupported" },
  ], ["v18.20.8", "v20.19.5", "v22.21.1", "v24.14.0"])

  assert.equal(r.ok, false)
  assert.deepEqual(r.faltando, ["v18.20.8", "v24.14.0"])
  assert.deepEqual(r.medidas, ["v20.19.5", "v22.21.1"])
  assert.match(r.motivo, /sem medicao valida: v18\.20\.8, v24\.14\.0/)
})

test("completude reprovada derruba o exit code mesmo sem linha de ambiente", async () => {
  const { exitCodeDe, EXIT } = await imp()
  assert.equal(exitCodeDe({
    resultados: [{ node: "v24.14.0", verdict: "runtime_compatible" }],
    completude: { ok: false, faltando: ["v18.20.8"], motivo: "faltou 18" },
  }), EXIT.SEM_MEDICAO)
})

// ── Cache seed: instalação offline de verdade ────────────────────────────────

test("NEGATIVO: sem `--cache-seed` a sandbox usa cache PRÓPRIO e vazio", async () => {
  const { ambienteIsolado } = await imp()
  const sandbox = mkdtempSync(path.join(tmpdir(), "gstack-semseed-"))
  try {
    const env = ambienteIsolado(sandbox, process.execPath)
    assert.ok(env.NPM_CONFIG_CACHE.startsWith(sandbox), "o cache vive DENTRO da sandbox")
    assert.equal(readdirSync(env.NPM_CONFIG_CACHE).length, 0, "e nasce vazio")
  } finally { cleanupTmp(sandbox) }
})

/**
 * O workflow definia `NPM_CONFIG_CACHE` apontando ao cache comum, e
 * `ambienteIsolado` o SOBRESCREVIA com um vazio: o cache verificado nunca
 * chegava ao `npm install`, e cada linha resolvia pela rede.
 */
test("POSITIVO: `--cache-seed` COPIA o cache verificado para dentro da sandbox", async () => {
  const { ambienteIsolado } = await imp()
  const seed = mkdtempSync(path.join(tmpdir(), "gstack-seed-"))
  const sandbox = mkdtempSync(path.join(tmpdir(), "gstack-comseed-"))
  try {
    mkdirSync(path.join(seed, "_cacache"), { recursive: true })
    writeFileSync(path.join(seed, "_cacache", "marcador.txt"), "entrada verificada")

    const env = ambienteIsolado(sandbox, process.execPath, seed)
    assert.ok(env.NPM_CONFIG_CACHE.startsWith(sandbox), "o isolamento é preservado — é CÓPIA, não referência")
    assert.ok(existsSync(path.join(env.NPM_CONFIG_CACHE, "_cacache", "marcador.txt")),
      "o conteúdo do seed chegou ao cache que o npm vai usar")
  } finally { cleanupTmp(seed); cleanupTmp(sandbox) }
})

test("`--cache-seed` liga a instalação OFFLINE, registrada no relatório", async () => {
  const src = codigoDoRunner()
  assert.match(src, /const rede = offline \? \["--offline"\] : \[\]/,
    "`--prefer-offline` ainda permite rede; `--offline` proíbe")
  assert.match(src, /install: \{ offline: Boolean\(opcoes\.cacheSeed\), cacheSeed/,
    "o relatório declara se a instalação foi offline")
})

test("`--cache-seed` é reconhecido pelo parser", async () => {
  const { parseArgs } = await imp()
  const a = parseArgs(["--node", "n", "--cache-seed", "/tmp/c", "--tarball", "t.tgz"])
  assert.equal(a.cacheSeed, "/tmp/c")
  assert.deepEqual(a.nodes, ["n"])
})

/**
 * GUARD DE PROPAGAÇÃO. O `cacheSeed` atravessa quatro funções até chegar ao
 * `npm install`, e uma delas ficou sem o parâmetro — `medirNaSandbox` não o
 * declarava e o runner morria com `ReferenceError: opcoes is not defined`.
 * Testes de unidade das pontas não pegam isso: o parser aceitava a flag e
 * `ambienteIsolado` sabia usá-la, mas o meio da cadeia estava roto.
 */
test("a cadeia inteira propaga `cacheSeed` — nenhum elo perde o parâmetro", () => {
  const src = codigoDoRunner()
  const elos = [
    [/function ambienteIsolado\(sandbox, nodeBin, cacheSeed = null\)/, "ambienteIsolado recebe"],
    [/function prepararProjeto\(nodeBin, sandbox, tarball, env, offline\)/, "prepararProjeto recebe `offline`"],
    [/function medirNaSandbox\([^)]*opcoes = \{\}\)/, "medirNaSandbox recebe `opcoes`"],
    [/function medirVersao\(nodeBin, tarball, opcoes = \{\}\)/, "medirVersao recebe `opcoes`"],
    [/function montarRelatorio\(nodes, tarball, opcoes = \{\}\)/, "montarRelatorio recebe `opcoes`"],
    [/ambienteIsolado\(sandbox, nodeBin, opcoes\.cacheSeed\)/, "medirNaSandbox REPASSA ao ambiente"],
    [/medirNaSandbox\([^)]*impressaoGlobal\(\), opcoes\)/, "medirVersao REPASSA"],
    [/medirVersao\(n, tarball, opcoes\)/, "montarRelatorio REPASSA"],
    [/montarRelatorio\(nodes, tarballArg \?\? empacotar\(\), \{ cacheSeed \}\)/, "main REPASSA"],
  ]
  for (const [re, oque] of elos) assert.match(src, re, `elo quebrado: ${oque}`)
})

test("o runner carrega e executa com `--cache-seed` sem ReferenceError", async () => {
  const { medirVersao } = await imp()
  // Binário inexistente: para antes de instalar, mas ATRAVESSA a assinatura com
  // `opcoes` — que era exatamente onde o elo estava roto.
  const r = medirVersao(path.join(tmpdir(), "node-que-nao-existe"), "x.tgz", { cacheSeed: "/tmp/seed" })
  assert.equal(r.verdict, "test_environment_unsupported")
  assert.match(r.motivo, /binario Node nao executa/)
})

test("AGREGAÇÃO sem relatórios devolve erro, não aprovação", async () => {
  const { agregar, exitCodeDe, EXIT } = await imp()
  const agg = agregar([])
  assert.match(agg.erro, /nenhum relatorio/)
  assert.equal(exitCodeDe(agg), EXIT.SEM_MEDICAO)
})

// ── Oráculos semânticos, não exit code ───────────────────────────────────────

test("nenhum oráculo aprova por exit code", () => {
  const src = fonte()
  assert.ok(!/\.status === 0\s*\)\s*return ok\(/.test(src),
    "`context stats` não existe e sai 0 imprimindo help — exit code não é oráculo")
  // Cada oráculo verifica conteúdo ou efeito persistido.
  assert.match(src, /versions\?\.node !== versaoEsperada/)
  assert.match(src, /j\?\.mode !== "lite"/)
  assert.match(src, /search nao encontrou o documento plantado/)
  assert.match(src, /schemaVersion !== "gstack\.proof\.v1"/)
})

/** Linhas de CÓDIGO do runner — comentários explicam antipadrões e não devem casar. */
const codigoDoRunner = () => fonte().split("\n")
  .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
  .join("\n")

test("`dream audit` usa INVARIANTES, não snapshot de contagem", () => {
  const src = codigoDoRunner()
  assert.match(src, /s\.PLACEBO !== 0/, "invariante estável")
  assert.match(src, /s\.REAL <= 0/, "invariante estável")
  // Filtra comentários: o próprio runner EXPLICA por que não fixa `REAL === 24`,
  // e a explicação fazia este teste reprovar o texto que o documenta.
  assert.ok(!/REAL\s*[!=]==\s*24/.test(src),
    "fixar REAL===24 quebraria ao adicionar capacidade legítima")
})

test("o backend é OBSERVADO e cruzado com a capacidade, nunca inferido da versão", () => {
  const src = codigoDoRunner()
  assert.match(src, /getBuiltinModule\('node:sqlite'\)/, "detecta a capacidade no binário")
  assert.match(src, /!sqlite && backend === "jsonl_fallback"/,
    "a degradação é autorizada pela capacidade ausente, não por `versão < 22.5`")
  // Filtra comentários: o runner EXPLICA que `node:sqlite` entra no 22.5, e a
  // explicação fazia este teste reprovar o texto que documenta a decisão.
  assert.ok(!/22\.5|versao\s*[<>]=?\s*22/.test(src),
    "nenhuma decisão de código pode derivar do NÚMERO da versão")
})

// ── Tarball único ────────────────────────────────────────────────────────────

test("`--tarball` nunca reempacota — o Node precisa ser a única variável", () => {
  const src = fonte()
  assert.match(src, /tarballArg \?\? empacotar\(\)/,
    "com `--tarball` o script usa o artefato dado; sem ele, empacota uma vez só")
  assert.match(src, /sha256\(tarball\)/, "o relatório carrega o hash do artefato medido")
})

// ── O ciclo de vida COMPLETO — PRD52 S52.O ──────────────────────────────────

/**
 * A CÉLULA DO §26.3 E O RUNNER PRECISAM FALAR DA MESMA COISA.
 *
 * O defeito que este teste guarda não foi um bug de código: foi um contrato que
 * ninguém tinha ligado às pontas. A célula recusa `pass` sem
 * `uninstallReceiptRef`; o runner media instalação e runtime e parava ali. As
 * duas metades estavam certas e o resultado era um CI 12/12 verde que jamais
 * poderia pintar uma célula — e a leitura fácil ("o CI ainda não rodou")
 * escondia que faltava MEDIÇÃO, não execução.
 *
 * A asserção é sobre a superfície do runner porque é lá que o buraco existia:
 * um oráculo que ninguém chama não mede nada, e o relatório não tem como
 * denunciar a ausência de um oráculo que ninguém escreveu.
 */
test("o runner mede o ciclo INTEIRO: instalação, runtime e uninstall", () => {
  const src = fonte()
  const bloco = src.slice(src.indexOf("function rodarOraculos"), src.indexOf("function resultadoMedido"))

  assert.match(bloco, /oraculoUninstall\(/, "o uninstall precisa ser CHAMADO, não só existir")
  assert.match(bloco, /ok\("install"/, "o recibo de install vem do próprio bloco de oráculos")
  assert.ok(bloco.indexOf("oraculoUninstall(") > bloco.indexOf("oraculoState("),
    "uninstall apaga o pacote que os outros usam — precisa ser o último")
})

/**
 * O oráculo verifica EFEITO, não exit code: um `npm uninstall` que sai 0 e deixa
 * a árvore no lugar passaria por qualquer verificação de status, e a célula
 * ficaria verde afirmando um uninstall que não aconteceu.
 */
test("o oráculo de uninstall confere o disco, não o exit code", () => {
  const src = fonte()
  const corpo = src.slice(src.indexOf("function oraculoUninstall"), src.indexOf("Roda os oraculos do produto"))

  assert.match(corpo, /existsSync\(alvo\)/, "precisa olhar o diretório do pacote")
  assert.match(corpo, /ja ausente ANTES/, "pacote ausente antes do teste não é uninstall provado — é medição vazia")
  assert.match(corpo, /continua em node_modules/, "exit 0 com árvore no lugar precisa reprovar")
})

// ═══════════════════════════════════════════════════════════════════════════
// PROVENIÊNCIA DA ÂNCORA — RC2, item 1
//
// O RC1 (`158746c`) foi rejeitado aqui. O workflow baixava o tarball para
// `dist-matrix/` DENTRO do checkout, e nem esse diretório nem
// `runtime-matrix-*.json` estavam ignorados. `git status --porcelain` nunca
// estava vazio quando `ancoraDeCommit()` rodava, então `origem.sujo` saía `true`
// nas 12 células POR CONSTRUÇÃO — e o portão de proveniência ficava
// insatisfazível pelo próprio CI que deveria satisfazê-lo.
//
// A correção foi tirar o artefato do checkout, e NÃO adicionar `dist-matrix/` ao
// `.gitignore`. A distinção é o assunto deste bloco: esconder a sujeira cegaria
// o oráculo justamente para o caso que ele existe para ver. Os testes abaixo
// cobram as duas metades — a árvore limpa produz `sujo: false`, e um arquivo não
// rastreado REAL continua produzindo `sujo: true`.
// ═══════════════════════════════════════════════════════════════════════════

/** Um repositório git de verdade, descartável. `ancoraDeCommit` fala com o git. */
const ancora = async (dir) => (await imp()).ancoraDeCommit(dir)

function repoDescartavel() {
  const dir = mkdtempSync(path.join(tmpdir(), "gstack-ancora-"))
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] })
  git("init", "-q")
  git("config", "user.email", "rc2@teste.local")
  git("config", "user.name", "RC2")
  git("config", "commit.gpgsign", "false")
  writeFileSync(path.join(dir, "arquivo.txt"), "conteudo\n")
  git("add", "arquivo.txt")
  git("commit", "-q", "-m", "base")
  return { dir, git, head: git("rev-parse", "HEAD").trim() }
}

test("ÁRVORE LIMPA: a âncora carrega o commit e `sujo: false`", async () => {
  const r = repoDescartavel()
  try {
    const a = await ancora(r.dir)
    assert.equal(a.commit, r.head)
    assert.equal(a.sujo, false, "sem isto, nenhum relatório poderia certificar candidato algum")
  } finally { cleanupTmp(r.dir) }
})

test("CONTROLE NEGATIVO: arquivo NÃO RASTREADO real ainda produz `sujo: true`", async () => {
  // Este é o teste que impede a correção errada. Se alguém "resolver" o RC1
  // adicionando diretórios ao `.gitignore`, o oráculo passa a não enxergar
  // arquivo não rastreado — e este caso fica vermelho.
  const r = repoDescartavel()
  try {
    assert.equal((await ancora(r.dir)).sujo, false, "precondição: limpa antes")
    writeFileSync(path.join(r.dir, "intruso-nao-rastreado.txt"), "nao versionado\n")
    const a = await ancora(r.dir)
    assert.equal(a.commit, r.head, "o commit continua o mesmo — o que mudou foi a sujeira")
    assert.equal(a.sujo, true, "arquivo não rastreado É sujeira, e o oráculo precisa vê-la")
  } finally { cleanupTmp(r.dir) }
})

test("CONTROLE NEGATIVO: arquivo RASTREADO e modificado também produz `sujo: true`", async () => {
  const r = repoDescartavel()
  try {
    writeFileSync(path.join(r.dir, "arquivo.txt"), "conteudo alterado\n")
    assert.equal((await ancora(r.dir)).sujo, true)
  } finally { cleanupTmp(r.dir) }
})

test("CONTROLE NEGATIVO: diretório IGNORADO não suja — e é por isso que `.gitignore` não corrige o RC1", async () => {
  // A demonstração do porquê da correção escolhida. Bastaria um `.gitignore`
  // para o `sujo` virar `false` com o artefato ainda dentro do checkout — e o
  // relatório passaria a afirmar "árvore limpa" sobre uma árvore que tem um
  // tarball de 2,6 MB no meio. A afirmação ficaria verde e falsa.
  const r = repoDescartavel()
  try {
    writeFileSync(path.join(r.dir, ".gitignore"), "dist-matrix/\n")
    r.git("add", ".gitignore")
    r.git("commit", "-q", "-m", "ignora dist-matrix")
    mkdirSync(path.join(r.dir, "dist-matrix"))
    writeFileSync(path.join(r.dir, "dist-matrix", "pacote.tgz"), "bytes")

    assert.equal((await ancora(r.dir)).sujo, false,
      "ignorado não suja — e é exatamente essa cegueira que a correção por `.gitignore` compraria")
    // O artefato ESTÁ lá. A árvore só parece limpa.
    assert.equal(existsSync(path.join(r.dir, "dist-matrix", "pacote.tgz")), true)
  } finally { cleanupTmp(r.dir) }
})

test("fora de repositório, a âncora DECLARA a ausência em vez de inventar", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gstack-sem-git-"))
  try {
    const a = await ancora(dir)
    assert.equal(a.commit, null)
    assert.equal(a.sujo, null, "`null` é 'não sei'; `false` seria uma afirmação que ninguém mediu")
    assert.match(a.motivo, /git indisponivel|fora de repositorio/)
  } finally { cleanupTmp(dir) }
})

// ── O workflow não pode voltar a escrever no checkout ──────────────────────

const WORKFLOW = path.join(repoRoot, ".github", "workflows", "runtime-compat.yml")

test("o workflow escreve o tarball e os relatórios em `runner.temp`, nunca no checkout", () => {
  const yml = readFileSync(WORKFLOW, "utf-8")

  // A regressão que derrubou o RC1, em forma de asserção: qualquer caminho de
  // ESCRITA relativo ao checkout volta a sujar a árvore.
  assert.doesNotMatch(yml, /path:\s*dist-matrix/, "download-artifact não pode cair dentro do checkout")
  assert.doesNotMatch(yml, /--pack-destination\s+dist-matrix/, "o pack não escreve no checkout")
  assert.doesNotMatch(yml, /tee\s+"runtime-matrix-/, "o relatório não é escrito na raiz do repositório")
  assert.match(yml, /runner\.temp\s*\}\}\/gstack-matrix/, "o artefato vive em `runner.temp`")
})

test("os três jobs usam `fetch-depth: 0` — há gates que consultam HISTÓRICO", () => {
  // `git cat-file` e `git diff --check <base>..HEAD` não encontram objeto algum
  // num clone raso, e a falha aparece como defeito de produto quando é falta de
  // história. Duas das 17 falhas do RC1 eram isso.
  const yml = readFileSync(WORKFLOW, "utf-8")
  const checkouts = [...yml.matchAll(/uses:\s*actions\/checkout@v4\s*\n(\s*)with:\s*\n\s*fetch-depth:\s*0/g)]
  assert.equal(checkouts.length, 3, "pack, matrix e aggregate — os três")
  assert.equal((yml.match(/actions\/checkout@v4/g) || []).length, 3, "e não há checkout sem `with:`")
})

test("o workflow COBRA árvore limpa em voz alta, antes e depois da matriz", () => {
  // Sem esta checagem, uma regressão que voltasse a escrever no checkout só
  // apareceria doze células depois, como `sujo: true` sem explicação.
  const yml = readFileSync(WORKFLOW, "utf-8")
  const cobrancas = (yml.match(/git status --porcelain/g) || []).length
  assert.ok(cobrancas >= 3, `esperava a cobrança nos três jobs, achei ${cobrancas}`)
})

test("`.gitignore` NÃO ganhou `dist-matrix` — a correção foi tirar do checkout", () => {
  const ignore = readFileSync(path.join(repoRoot, ".gitignore"), "utf-8")
  assert.doesNotMatch(ignore, /^\s*dist-matrix/m,
    "ignorar cegaria o oráculo para arquivo não rastreado, que é o caso que ele existe para ver")
  assert.doesNotMatch(ignore, /^\s*runtime-matrix-/m)
})

/**
 * O CONTEXTO `runner` NÃO EXISTE EM `env:` DE JOB — e este teste existe porque o
 * GitHub recusou o workflow INTEIRO por causa disso.
 *
 * A mensagem foi `HTTP 422: Unrecognized named-value: 'runner'`, e a consequência
 * é pior do que um job vermelho: um workflow que não parseia **não roda**, então
 * não há execução para inspecionar nem log para ler. O erro só aparece no
 * momento do dispatch, depois do push — tarde demais num fluxo de congelamento
 * de candidato, onde qualquer mudança de workflow invalida o SHA.
 *
 * `runner`, `steps` e `job` só são resolvidos DENTRO de um step. Em `env:` de job
 * valem `github`, `inputs`, `vars`, `secrets`, `matrix` e `needs` — e mais nada.
 */
const CONTEXTOS_PROIBIDOS_EM_JOB = Object.freeze(["runner", "steps", "job", "env"])

/** As linhas de `env:` no nível de JOB (indentação de 4 espaços). */
function envDeJob(yml) {
  const linhas = yml.split("\n")
  const achados = []
  let dentro = false
  for (const l of linhas) {
    if (/^    env:\s*$/.test(l)) { dentro = true; continue }
    if (dentro) {
      if (/^      \S/.test(l)) { achados.push(l); continue }
      dentro = false
    }
  }
  return achados
}

test("nenhum `env:` de JOB usa contexto que só existe dentro de step", () => {
  const yml = readFileSync(WORKFLOW, "utf-8")
  for (const linha of envDeJob(yml)) {
    for (const ctx of CONTEXTOS_PROIBIDOS_EM_JOB) {
      assert.doesNotMatch(linha, new RegExp(`\\$\\{\\{\\s*${ctx}\\.`),
        `\`env:\` de job usando \`${ctx}.\` — o GitHub recusa o workflow INTEIRO, e um workflow que não parseia não roda: ${linha.trim()}`)
    }
  }
})

test("`${RUNNER_TEMP}` também não resolve em `env:` — o valor ficaria literal", () => {
  // A primeira tentativa de correção trocou `${{ runner.temp }}` por
  // `${RUNNER_TEMP}` no mesmo `env:` de job. O GitHub aceitaria o parse, mas o
  // valor NÃO é expandido: `$DIST` no shell renderia a string
  // `${RUNNER_TEMP}/gstack-matrix`, e `mkdir` criaria um diretório com esse nome
  // literal. Falha silenciosa é pior que 422.
  const yml = readFileSync(WORKFLOW, "utf-8")
  for (const linha of envDeJob(yml)) {
    assert.doesNotMatch(linha, /\$\{RUNNER_TEMP\}/,
      `\`env:\` de job com \`\${RUNNER_TEMP}\` — não é expandido, vira caminho literal: ${linha.trim()}`)
  }
})

test("os steps que usam `$DIST`/`$RELATORIO` DECLARAM as variáveis localmente", () => {
  // O par positivo: tirar do job só está certo se os steps passarem a declarar.
  const yml = readFileSync(WORKFLOW, "utf-8")
  const blocos = yml.split(/\n      - /).slice(1)
  for (const bloco of blocos) {
    const usa = [...bloco.matchAll(/\$(?:\{)?(DIST|RELATORIO|RELATORIOS|AGREGADO)\b/g)].map((m) => m[1])
    if (usa.length === 0) continue
    for (const nome of new Set(usa)) {
      assert.match(bloco, new RegExp(`^\\s+${nome}:`, "m"),
        `step usa \`$${nome}\` sem declará-la no próprio \`env:\``)
    }
  }
})

/**
 * CHAVE DUPLICADA NUM WORKFLOW — o defeito que o YAML tolerante esconde.
 *
 * O `test.yml` foi para o GitHub com DOIS blocos `with:` no mesmo step:
 *
 *     - uses: actions/checkout@v4
 *       with:
 *         fetch-depth: 0
 *       with:
 *         fetch-depth: 0
 *
 * O `yaml.safe_load` do Python aceita e sobrescreve em silêncio, então a
 * validação local passou. O GitHub recusou, e a run saiu `failure` com **zero
 * jobs** — o mesmo desfecho do 422: nada roda, não há log para ler, e o erro só
 * aparece depois do push.
 *
 * Um parser tolerante não serve para validar workflow. Este teste não usa
 * parser: compara IRMÃOS diretos, que é onde a duplicata acontece.
 */

/** A chave YAML desta linha, ou `null` se a linha nao declara chave. */
function chaveDaLinha(linha) {
  const m = /^(\s*)(-\s+)?([A-Za-z_][\w-]*):(\s|$)/.exec(linha)
  if (!m) return null
  const listaPrefixo = m[2] ? m[2].length : 0
  return { nome: m[3], indent: m[1].length + listaPrefixo, abreItem: Boolean(m[2]) }
}

/**
 * Fecha os blocos mais fundos que a chave atual.
 *
 * AS CHAVES DO `for` NAO SAO DECORATIVAS. Sem elas isto era um dangling-else: o
 * `else` casava com o `if` INTERNO, e no caminho sem `- ` nada era fechado --
 * entao `branches:` sob `push:` e sob `pull_request:` virava "duplicata". A
 * regua acusava workflow correto, que e a pior falha possivel numa regua.
 */
function fecharBlocos(pilha, chave) {
  const ate = chave.abreItem ? chave.indent - 1 : chave.indent
  for (const k of [...pilha.keys()]) {
    if (k > ate) pilha.delete(k)
  }
}

/** Duplicatas entre chaves IRMAS (mesma indentacao, mesmo bloco). */
function chavesDuplicadas(texto) {
  const achados = []
  const pilha = new Map()
  for (const [n, linha] of texto.split("\n").entries()) {
    const chave = chaveDaLinha(linha)
    if (!chave) continue
    fecharBlocos(pilha, chave)
    if (!pilha.has(chave.indent)) pilha.set(chave.indent, new Set())
    const irmas = pilha.get(chave.indent)
    if (irmas.has(chave.nome)) {
      achados.push(`linha ${n + 1}: \`${chave.nome}\` repetida entre irmãs`)
    }
    irmas.add(chave.nome)
  }
  return achados
}

test("a busca por chave duplicada ACHA uma duplicata de verdade", () => {
  // Controle da própria régua: sem ele, "nenhuma duplicata" poderia significar
  // que a função nunca acha nada.
  const comDuplicata = [
    "jobs:",
    "  test:",
    "    steps:",
    "      - uses: actions/checkout@v4",
    "        with:",
    "          fetch-depth: 0",
    "        with:",
    "          fetch-depth: 0",
  ].join("\n")
  const achados = chavesDuplicadas(comDuplicata)
  assert.equal(achados.length, 1, `esperava 1 duplicata, vi ${JSON.stringify(achados)}`)
  assert.match(achados[0], /`with` repetida/)
})

test("chaves iguais em STEPS DIFERENTES não são duplicata", () => {
  // O par negativo: `with:` aparece em quase todo step, e acusá-lo aí seria uma
  // régua que reprova workflow correto.
  const normal = [
    "    steps:",
    "      - uses: actions/checkout@v4",
    "        with:",
    "          fetch-depth: 0",
    "      - uses: actions/setup-node@v4",
    "        with:",
    "          node-version: 22",
  ].join("\n")
  assert.deepEqual(chavesDuplicadas(normal), [])
})

test("nenhum workflow do repositório tem chave duplicada entre irmãs", () => {
  const dir = path.join(repoRoot, ".github", "workflows")
  const arquivos = readdirSync(dir).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"))
  assert.ok(arquivos.length >= 2, "o repositório precisa ter workflows para conferir")
  for (const f of arquivos) {
    const achados = chavesDuplicadas(readFileSync(path.join(dir, f), "utf-8"))
    assert.deepEqual(achados, [], `${f}: ${achados.join("; ")}`)
  }
})
