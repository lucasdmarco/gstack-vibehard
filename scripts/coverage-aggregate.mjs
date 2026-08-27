#!/usr/bin/env node
/**
 * O AGREGADOR DE COBERTURA -- FASE 2.
 *
 * Une os despejos BRUTOS do V8 dos quatro shards e pede UM relatorio ao c8
 * depois da uniao. Nao existe merger de LCOV aqui, e isso e decisao, nao
 * omissao: o c8 ja sabe agregar raw V8 -- e a mesma coisa que ele faz quando
 * roda a suite inteira num processo so -- e escrever um merger proprio seria
 * reimplementar semantica de cobertura para errar diferente.
 *
 * MEDIDO antes de decidir, com dois shards cobrindo funcoes DISJUNTAS do mesmo
 * arquivo:
 *
 *     shard A (so `soA`) ..... funcoes 1/2 · branches 2/3 · linhas 4/8
 *     shard B (so `soB`) ..... funcoes 1/2 · branches 2/3 · linhas 5/8
 *     uniao dos raw .......... funcoes 2/2 · branches 3/5 · linhas 7/8
 *
 * A uniao e EXATA: 2/2 funcoes, e nao o maximo (1/2) nem a soma (2/4). Repare no
 * denominador de branches indo de 3 para 5 -- cada shard so conhece os ramos das
 * funcoes que ele executou, e por isso percentual POR SHARD nao e comparavel com
 * percentual de outro shard. Qualquer aritmetica sobre percentuais de shard esta
 * errada por construcao; a uniao tem que acontecer sobre os contadores brutos.
 *
 * A admissao vive em `src/release/coverage-aggregation.js` e roda ANTES da
 * uniao: unir e uma operacao que ESCONDE divergencia, entao a procedencia se
 * confere antes, e recusa-se em vez de aproximar.
 */
import { execFileSync, spawnSync } from "node:child_process"
import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync, copyFileSync, rmSync, statSync } from "node:fs"
import { join, dirname, resolve, relative } from "node:path"
import { fileURLToPath } from "node:url"
import { createHash } from "node:crypto"
import { argumentosDoRelatorio, sourceConfigHash, CONFIG_DE_COBERTURA } from "../src/release/coverage-config.js"
import { vereditoDaAdmissao, inventarioDeFontes, SCHEMA_COMBINADO } from "../src/release/coverage-aggregation.js"
import { vereditoDaCobertura, METRICAS, SCHEMA_BASELINE } from "../src/release/coverage-policy.js"
import { lerLcov, somar, medirDiff } from "./coverage-gate.mjs"

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const args = process.argv.slice(2)
const valorDe = (f, padrao = null) => (args.indexOf(f) >= 0 ? args[args.indexOf(f) + 1] : padrao)

const git = (argv, padrao = "") => {
  try { return execFileSync("git", argv, { cwd: RAIZ, encoding: "utf-8", timeout: 60000 }).trim() }
  catch { return padrao }
}

/** Cada artefato baixado vive no SEU diretorio -- namespace por shard, sem mistura. */
export function lerManifestos(dirArtefatos) {
  if (!existsSync(dirArtefatos)) return []
  const namespaces = readdirSync(dirArtefatos, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort()
  return namespaces.map((ns) => lerUmManifesto(join(dirArtefatos, ns), ns)).filter(Boolean)
}

function lerUmManifesto(dir, namespace) {
  const p = join(dir, "manifest.json")
  if (!existsSync(p)) return { namespace, dir, invalido: "sem manifest.json" }
  try { return { ...JSON.parse(readFileSync(p, "utf-8")), namespace, dir } }
  catch (e) { return { namespace, dir, invalido: `manifest ilegível: ${e.message}` } }
}

/**
 * Copia os despejos para UM diretorio, com o nome prefixado pelo shard.
 *
 * O prefixo nao e cosmetico: o V8 nomeia por pid e timestamp, e dois runners
 * podem produzir o mesmo nome. Sem namespace, um sobrescreveria o outro e a
 * uniao perderia um shard inteiro EM SILENCIO -- exatamente o tipo de perda que
 * este trabalho existe para eliminar.
 */
export function unirDespejos(manifestos, destino) {
  rmSync(destino, { recursive: true, force: true })
  mkdirSync(destino, { recursive: true })
  let copiados = 0
  let bytes = 0
  for (const m of manifestos) {
    for (const f of despejosDe(m.dir)) {
      const alvo = join(destino, `shard${m.shardId}-${f}`)
      copyFileSync(join(m.dir, f), alvo)
      bytes += statSync(alvo).size
      copiados += 1
    }
  }
  return { copiados, bytes }
}

const despejosDe = (dir) => (existsSync(dir)
  ? readdirSync(dir).filter((f) => f.endsWith(".json") && f !== "manifest.json").sort()
  : [])

/** Pede ao c8 UM relatorio sobre o diretorio unido. Sem isto nao ha numero nenhum. */
function relatarComC8(tempDir, reportDir) {
  const argv = argumentosDoRelatorio({ tempDir, reportDir })
  const r = spawnSync("npx", ["c8", ...argv], {
    cwd: RAIZ, stdio: "inherit", shell: process.platform === "win32", timeout: 900000,
  })
  return r.status === 0
}

/**
 * A arvore real de `src/` -- o universo que `--all` deveria ter alcancado.
 *
 * As TRES extensoes, e nao so `.js`: o primeiro teste ponta a ponta acusou "382
 * medidos de 381 na arvore", que e impossivel. O excedente era
 * `src/vendor/impeccable/shared/color.mjs` -- o c8 com `--all` enxerga `.mjs`, e
 * a varredura nao. Inventario que nao enxerga o arquivo nao pode classifica-lo
 * como cego nem como divida, e um "medido" a mais do que existe e sinal de que a
 * conta esta comparando universos diferentes.
 */
const EXTENSOES_DE_FONTE = Object.freeze([".js", ".mjs", ".cjs"])

export function arvoreDeFontes(raiz = join(RAIZ, "src")) {
  const fora = []
  const andar = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) andar(p)
      else if (EXTENSOES_DE_FONTE.some((x) => e.name.endsWith(x))) fora.push(relative(RAIZ, p).split("\\").join("/"))
    }
  }
  andar(raiz)
  return fora.sort()
}

const hashDeArquivo = (p) => `sha256:${createHash("sha256").update(readFileSync(p)).digest("hex")}`

function identidadeDosShards(admitidos) {
  const um = admitidos[0]
  return {
    commit: um.commit,
    treeHash: um.treeHash,
    nodeVersion: um.nodeVersion,
    c8Version: um.c8Version,
    sourceConfigHash: um.sourceConfigHash,
    shardManifestHash: um.shardManifestHash,
    shards: admitidos.map((m) => ({
      shardId: m.shardId, rawFiles: m.rawFiles, rawPayloadHash: m.rawPayloadHash,
      testFiles: m.testFiles.length, conclusao: m.conclusao,
    })),
  }
}

function recusar(veredito, saida) {
  const recibo = {
    schema: SCHEMA_COMBINADO, ok: false, etapa: "admissao",
    problemas: veredito.problemas, geradoEm: new Date().toISOString(),
  }
  escrever(saida, recibo)
  console.error("\n── agregação de cobertura: RECUSADA ──")
  for (const p of veredito.problemas) {
    console.error(`  ✗ ${p.regra}${p.shardId ? ` (shard ${p.shardId})` : ""}${p.campo ? ` (${p.campo})` : ""}: ${p.motivo}`)
  }
  return 1
}

function escrever(saida, obj) {
  mkdirSync(dirname(saida), { recursive: true })
  writeFileSync(saida, `${JSON.stringify(obj, null, 2)}\n`, "utf-8")
}

const lerJson = (p, padrao) => {
  try { return existsSync(p) ? JSON.parse(readFileSync(p, "utf-8")) : padrao }
  catch { return padrao }
}

/**
 * DERIVA o baseline de um recibo combinado JA AUDITADO.
 *
 * Separado do caminho de julgamento de proposito, e nunca chamado pelo CI: um
 * portao que escreve o proprio piso quando falha e um portao que sempre passa.
 * O fluxo e deliberadamente humano -- roda-se o CI diagnostico, baixa-se o
 * artefato, LE-SE o que ele diz, e so entao se ancora.
 *
 * O baseline nao e aprovacao retroativa. Ele registra o que era verdade num
 * commit especifico, com Node, c8 e configuracao nomeados, e a DIVIDA daquele
 * momento escrita por extenso -- para que subir seja obrigacao futura e descer
 * seja recusa imediata.
 */
export function baselineDoRecibo(recibo, { arquivo }) {
  const i = recibo.identidade
  return {
    schema: SCHEMA_BASELINE,
    // O que foi MEDIDO. Em run de `pull_request` este e o commit de MERGE que o
    // GitHub cria, e nao a ponta do branch -- por isso o `treeHash` vem junto:
    // cobertura e funcao da ARVORE, e a arvore e a mesma que a suite rodou.
    derivedFromCommit: i.commit,
    treeHash: i.treeHash,
    node: i.nodeVersion,
    c8: i.c8Version,
    os: recibo.osDaMedicao || "ubuntu-latest",
    comando: "c8 report --all --include=src (uniao dos 4 shards ubuntu)",
    include: [...CONFIG_DE_COBERTURA.include],
    exclude: [...CONFIG_DE_COBERTURA.exclude],
    sourceConfigHash: recibo.sourceConfigHash,
    shardManifestHash: i.shardManifestHash,
    shards: i.shards,
    reciboCombinadoHash: hashDeArquivo(arquivo),
    lcovHash: recibo.lcovHash,
    totals: recibo.totals,
    // A DIVIDA INICIAL, por extenso. Sem isto o baseline diria so "estava
    // assim" e nao "estava assim, e ISTO e o que falta".
    dividaInicial: {
      arquivosSemNenhumaCobertura: recibo.inventario.zerado,
      fontesNaoMedidas: recibo.inventario.naoMedido,
      modulosDeDecisaoIncompletos: problemasDeDecisao(recibo),
    },
    ancoradoEm: new Date().toISOString(),
  }
}

const problemasDeDecisao = (recibo) => recibo.veredito.problemas
  .filter((x) => x.portao === "decisao_total")
  .map((x) => ({ alvo: x.alvo, regra: x.regra, branches: x.medido || null }))

function emitirBaseline(caminhoDoRecibo, saida) {
  const recibo = lerJson(caminhoDoRecibo, null)
  if (!recibo || recibo.etapa !== "combinado") {
    console.error(`[baseline] ${caminhoDoRecibo} não é um recibo combinado — nada a ancorar`)
    return 1
  }
  const b = baselineDoRecibo(recibo, { arquivo: caminhoDoRecibo })
  escrever(saida, b)
  console.log(`[baseline] ancorado em ${saida}`)
  console.log(`[baseline] commit=${b.derivedFromCommit.slice(0, 7)} tree=${b.treeHash.slice(0, 7)} ${b.node} ${b.c8}`)
  for (const m of METRICAS) console.log(`  ${m.padEnd(11)}: ${b.totals[m].covered}/${b.totals[m].total}`)
  console.log(`  dívida: ${b.dividaInicial.arquivosSemNenhumaCobertura.length} arquivo(s) sem cobertura, `
    + `${b.dividaInicial.modulosDeDecisaoIncompletos.length} módulo(s) de decisão incompleto(s)`)
  return 0
}

function main() {
  // O EMISSOR sai antes de qualquer medicao: ancorar le um recibo pronto, nao
  // produz um. Misturar os dois abriria a porta para o portao se auto-aprovar.
  const deRecibo = valorDe("--emitir-baseline")
  if (deRecibo) {
    return emitirBaseline(deRecibo, valorDe("--out", join(RAIZ, ".gstack", "coverage", "baseline.json")))
  }

  const dirArtefatos = valorDe("--artefatos", join(RAIZ, "artefatos-cobertura"))
  const tempDir = valorDe("--temp", join(RAIZ, "coverage", "raw-unido"))
  const reportDir = valorDe("--report", join(RAIZ, "coverage"))
  const saida = valorDe("--out", join(RAIZ, ".gstack", "coverage", "recibo-combinado.json"))
  const esperados = Number(valorDe("--esperados", "4"))

  const manifestos = lerManifestos(dirArtefatos)
  console.log(`[agregador] ${manifestos.length} artefato(s) em ${dirArtefatos}`)
  const admissao = vereditoDaAdmissao(manifestos, { esperados })
  if (!admissao.ok) return recusar(admissao, saida)

  const { copiados, bytes } = unirDespejos(admissao.admitidos, tempDir)
  console.log(`[agregador] ${copiados} despejos brutos unidos (${(bytes / 1048576).toFixed(1)} MiB)`)
  if (!relatarComC8(tempDir, reportDir)) {
    return recusar({ problemas: [{ regra: "relatorio_falhou", motivo: "o `c8 report` não produziu relatório sobre a união" }] }, saida)
  }

  const lcov = join(reportDir, "lcov.info")
  if (!existsSync(lcov)) {
    return recusar({ problemas: [{ regra: "lcov_ausente", motivo: `sem ${lcov} — não há medição a julgar` }] }, saida)
  }

  const porArquivo = lerLcov(readFileSync(lcov, "utf-8"))
  const totais = somar(porArquivo)
  const inventario = inventarioDeFontes(arvoreDeFontes(), porArquivo)
  const baseline = lerJson(join(RAIZ, ".gstack", "coverage", "baseline.json"), null)
  const exclusoes = lerJson(join(RAIZ, ".gstack", "coverage", "exclusoes.json"), { exclusoes: [] }).exclusoes

  // A COBERTURA DIFERENCIAL sai da MESMA uniao. Medir o diff contra um relatorio
  // parcial cobraria do codigo novo uma prova que o instrumento nao tinha como
  // dar -- e foi por isso que ela nasceu desligada aqui, quando o agregador
  // ainda nao existia.
  const base = valorDe("--base", "origin/master")
  const veredito = vereditoDaCobertura({
    baseline, medicao: { totals: totais }, porArquivo, exclusoes, inventario,
    diff: medirDiff(porArquivo, base),
  })

  const recibo = {
    schema: SCHEMA_COMBINADO,
    ok: veredito.ok,
    etapa: "combinado",
    identidade: identidadeDosShards(admissao.admitidos),
    sourceConfig: CONFIG_DE_COBERTURA,
    sourceConfigHash: sourceConfigHash(),
    despejosUnidos: copiados,
    totals: totais,
    arquivosMedidos: Object.keys(porArquivo).length,
    arquivosNaArvore: arvoreDeFontes().length,
    inventario,
    lcovHash: hashDeArquivo(lcov),
    veredito,
    agregadoEm: new Date().toISOString(),
    commitDaAgregacao: git(["rev-parse", "HEAD"]),
  }
  escrever(saida, recibo)
  relatar(recibo)
  return veredito.ok ? 0 : 1
}

const rotuloDoProblema = (p) => [p.metrica, p.alvo].filter(Boolean).map((x) => ` (${x})`).join("")

function imprimirNumeros(r) {
  for (const m of METRICAS) console.log(`  ${m.padEnd(11)}: ${r.totals[m].covered}/${r.totals[m].total}`)
  console.log(`  arquivos     : ${r.arquivosMedidos} medidos de ${r.arquivosNaArvore} na árvore`)
  console.log(`  não medidos  : ${r.inventario.naoMedido.length}  ·  zerados: ${r.inventario.zerado.length}`)
}

function imprimirPortoes(veredito) {
  for (const p of veredito.portoes) console.log(`  [${p.ok ? "ok" : "REPROVA"}] ${p.portao}`)
  for (const p of veredito.problemas.slice(0, 20)) console.log(`  ✗ ${p.portao}/${p.regra}${rotuloDoProblema(p)}`)
}

function relatar(r) {
  console.log("\n── cobertura combinada ──")
  imprimirNumeros(r)
  imprimirPortoes(r.veredito)
  console.log(r.veredito.ok ? "  → cobertura protegida" : "  → REPROVADO")
}

if (process.argv[1] && process.argv[1].endsWith("coverage-aggregate.mjs")) process.exit(main())
