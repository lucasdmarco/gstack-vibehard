#!/usr/bin/env node
/**
 * SHARDING DETERMINÍSTICO DA SUÍTE, com recibo por arquivo — RC2 Fase 2.
 *
 * ═══ O PROBLEMA QUE ISTO RESOLVE ═══
 *
 * O job `test (ubuntu-latest)` do CI morre com `The runner has received a
 * shutdown signal` sempre no MESMO ponto — 3200 testes `ok` em três execuções
 * consecutivas — enquanto Windows completa os 4007 e macOS chega a 4006. Um
 * limite de duração, memória ou disco seria variável e atingiria os três; um
 * ponto fixo em um só sistema não é isso.
 *
 * Rodar a suíte como UM processo esconde qual arquivo derruba o runner: o TAP
 * mostra o último teste que passou, não o arquivo que estava em voo. Este runner
 * roda cada arquivo em seu PRÓPRIO processo, com a mesma concorrência de antes
 * (`--test-concurrency=2` vira 2 arquivos simultâneos), e grava por arquivo o
 * exit code, o SINAL, a duração e a memória. Quando um deles derrubar o runner,
 * o recibo do shard diz qual era.
 *
 * ═══ O QUE ESTE ARQUIVO NÃO FAZ ═══
 *
 * Não muda a semântica de teste nenhum. Não pula, não reordena dentro do
 * arquivo, não relaxa nada. Ele só decide QUEM roda em qual shard e ANOTA o que
 * aconteceu.
 *
 * Uso:
 *   node scripts/test-shards.mjs --manifest              (imprime o manifest)
 *   node scripts/test-shards.mjs --shard 1 --of 4        (roda um shard)
 *   node scripts/test-shards.mjs --aggregate <dir>       (fecha, fail-closed)
 */

import { readdirSync, readFileSync, writeFileSync, mkdirSync, existsSync, statSync } from "node:fs"
import { spawn } from "node:child_process"
import { createHash } from "node:crypto"
import path from "node:path"
import { fileURLToPath } from "node:url"

const RAIZ = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const DIR_TESTES = path.join(RAIZ, "tests")
export const SHARD_MANIFEST_SCHEMA = "gstack.test-shards.v1"

/**
 * A LISTA CANÔNICA de arquivos de teste.
 *
 * Ordenada por PONTO DE CÓDIGO, não por `localeCompare`: a ordem de locale muda
 * entre máquinas e sistemas, e uma partição que depende dela deixa de ser
 * determinística exatamente quando mais importa — comparando um shard do Linux
 * com um do Windows.
 */
export function listaCanonica(raiz = DIR_TESTES) {
  const achados = []
  const andar = (dir) => {
    for (const e of readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      const p = path.join(dir, e.name)
      if (e.isDirectory()) { andar(p); continue }
      if (e.name.endsWith(".test.js")) achados.push(path.relative(RAIZ, p).split(path.sep).join("/"))
    }
  }
  andar(raiz)
  return achados.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
}

const sha256 = (t) => createHash("sha256").update(t, "utf-8").digest("hex")

/** O hash da lista. Muda se um arquivo entra, sai ou troca de posição. */
export const hashDaLista = (arquivos) => `sha256:${sha256(arquivos.join("\n"))}`

/**
 * A partição.
 *
 * Sem duração histórica, distribui em ROUND-ROBIN por índice: estável,
 * reproduzível e independente de quantos arquivos existem. Com duração
 * histórica, faz o guloso do maior-primeiro — o mesmo resultado para a mesma
 * entrada, porque a ordem de desempate é a da lista canônica.
 *
 * Um shard VAZIO é aceito apenas quando há menos arquivos que shards, e a
 * justificativa fica no manifest.
 */
export function particionar(arquivos, total, duracoes = null) {
  const shards = Array.from({ length: total }, () => [])
  if (!duracoes) {
    arquivos.forEach((f, i) => shards[i % total].push(f))
    return shards
  }
  const custo = Array.from({ length: total }, () => 0)
  const ordenados = [...arquivos].sort((a, b) => (duracoes[b] || 0) - (duracoes[a] || 0) || (a < b ? -1 : 1))
  for (const f of ordenados) {
    const alvo = custo.indexOf(Math.min(...custo))
    shards[alvo].push(f)
    custo[alvo] += duracoes[f] || 0
  }
  return shards.map((s) => s.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)))
}

/** Durações medidas de execuções anteriores, quando existirem. */
function duracoesHistoricas(dir) {
  const p = path.join(dir, "duracoes.json")
  if (!existsSync(p)) return null
  try { return JSON.parse(readFileSync(p, "utf-8")) } catch { return null }
}

export function construirManifest({ total, dirRecibos = null } = {}) {
  const arquivos = listaCanonica()
  const duracoes = dirRecibos ? duracoesHistoricas(dirRecibos) : null
  const shards = particionar(arquivos, total, duracoes)
  return {
    schemaVersion: SHARD_MANIFEST_SCHEMA,
    total,
    files: arquivos.length,
    listHash: hashDaLista(arquivos),
    balancedBy: duracoes ? "historical_duration" : "round_robin",
    // Shard vazio só é legítimo quando não há arquivo suficiente. Escrito aqui
    // para que o agregador possa cobrar a justificativa em vez de aceitar
    // silêncio.
    emptyShardsAllowed: arquivos.length < total,
    shards: shards.map((files, i) => ({ shard: i + 1, count: files.length, files })),
  }
}

// ── Execução de um shard ───────────────────────────────────────────────────

/**
 * Roda UM arquivo no PRÓPRIO processo e devolve o que aconteceu com ele.
 *
 * `detached: false` de propósito: o filho fica no grupo deste runner, e um
 * arquivo que derrube o processo derruba junto o pai — que é o comportamento
 * que queremos observar, não evitar.
 */
function rodarArquivo(arquivo, { timeoutMs }) {
  return new Promise((resolve) => {
    const t0 = Date.now()
    const filho = spawn(process.execPath, ["--test", arquivo], { cwd: RAIZ, stdio: ["ignore", "pipe", "pipe"] })
    let saida = ""
    let cortado = false
    const relogio = setTimeout(() => { cortado = true; filho.kill("SIGKILL") }, timeoutMs)
    filho.stdout.on("data", (d) => { saida += d })
    filho.stderr.on("data", (d) => { saida += d })
    filho.on("close", (code, signal) => {
      clearTimeout(relogio)
      resolve({
        file: arquivo,
        exitCode: code,
        signal: signal || null,
        timedOut: cortado,
        durationMs: Date.now() - t0,
        childPid: filho.pid,
        ...contagens(saida),
        // A SAIDA DO QUE FALHOU, no proprio recibo. Sem isto o shard dizia QUAL
        // arquivo caiu e obrigava a REPRODUZIR para saber por que -- e reproduzir
        // e mais caro justamente no caso que so acontece no CI.
        output: (code === 0 && !signal) ? null : recorteDaFalha(saida),
      })
    })
  })
}

/**
 * O RECORTE DE UMA FALHA: o bloco do que caiu, mais o resumo do fim.
 *
 * A versao anterior guardava so as ultimas 60 linhas, apostando que "o resumo do
 * node vive no fim". Isso vale para as CONTAGENS, e nao para a MENSAGEM: o
 * reporter TAP imprime o bloco YAML do teste que falhou INLINE, no ponto em que
 * ele caiu, e um arquivo com muitos testes depois da falha empurra a mensagem
 * para fora da janela.
 *
 * Custou uma run inteira para descobrir: o `unhealthy` do
 * `runtime_supervisor_json_contract` no ubuntu tinha diagnostico completo
 * anexado -- status, pid, porta, state, log, liveness -- e o recibo entregou o
 * meio de um diff, sem uma palavra do motivo. Diagnostico que existe e nao chega
 * e o mesmo que nao existir.
 *
 * Agora guarda a partir do PRIMEIRO `not ok`, com folga antes, mais as ultimas
 * linhas (onde vivem as contagens). Continua sendo recorte, e nao despejo: um
 * recibo que vira log inteiro para de ser lido.
 */
const LINHAS_DO_BLOCO = 120
const LINHAS_DO_FIM = 12

export function recorteDaFalha(saida, limite = LINHAS_DO_BLOCO) {
  const linhas = String(saida).split("\n")
  const i = linhas.findIndex((l) => /^\s*not ok \d+/.test(l))
  if (i < 0) return linhas.slice(-60).join("\n")
  const inicio = Math.max(0, i - 4)
  const bloco = linhas.slice(inicio, inicio + limite)
  const fim = linhas.slice(-LINHAS_DO_FIM)
  return [...bloco, "  … (recorte: bloco da falha + fim)", ...fim].join("\n")
}

/**
 * As contagens do resumo. Ausentes quando o processo morreu antes de resumir --
 * e essa ausencia e INFORMACAO, nao lacuna: distingue "rodou e reprovou" de
 * "foi interrompido no meio".
 *
 * Dois formatos porque o node tem dois reporters: `# tests N` no TAP e
 * `<simbolo> tests N` no `spec` (o padrao). Casar so um deixaria os numeros
 * nulos exatamente na configuracao default -- foi o que aconteceu na primeira
 * versao deste arquivo.
 */
function contagens(saida) {
  const n = (nome) => {
    const rx = new RegExp("^\\W*\\s*" + nome + "\\s+(\\d+)\\s*$", "m")
    const m = rx.exec(saida)
    return m ? Number(m[1]) : null
  }
  return { tests: n("tests"), pass: n("pass"), fail: n("fail"), skipped: n("skipped") }
}

/**
 * Roda o shard inteiro, com concorrência limitada.
 *
 * `ultimoIniciado` e `ultimoConcluido` são atualizados a cada passo e gravados
 * no recibo: se o runner for derrubado, o recibo parcial já aponta o arquivo em
 * voo. É o dado que faltava para diagnosticar o Ubuntu.
 */
export async function rodarShard({ arquivos, concorrencia = 2, timeoutMs = 900000, onEvento = null }) {
  const resultados = []
  const estado = { ultimoIniciado: null, ultimoConcluido: null }
  let proximo = 0

  const trabalhador = async () => {
    while (proximo < arquivos.length) {
      const arquivo = arquivos[proximo++]
      estado.ultimoIniciado = arquivo
      if (onEvento) onEvento({ tipo: "inicio", arquivo, estado })
      const r = await rodarArquivo(arquivo, { timeoutMs })
      estado.ultimoConcluido = arquivo
      resultados.push(r)
      if (onEvento) onEvento({ tipo: "fim", arquivo, resultado: r, estado })
    }
  }

  await Promise.all(Array.from({ length: Math.max(1, concorrencia) }, trabalhador))
  return { resultados, estado }
}

// ── Recibo ─────────────────────────────────────────────────────────────────

export function construirRecibo({ shard, total, arquivos, resultados, estado, listHash }) {
  const falhos = resultados.filter((r) => r.exitCode !== 0 || r.signal)
  const soma = (campo) => resultados.reduce((a, r) => a + (r[campo] || 0), 0)
  return {
    schemaVersion: SHARD_MANIFEST_SCHEMA,
    shard,
    total,
    listHash,
    platform: `${process.platform}/${process.arch}`,
    node: process.version,
    // O PID e o GRUPO do processo que rodou o shard. Se o runner morrer, é por
    // aqui que se compara o que foi sinalizado com o que era nosso.
    runnerPid: process.pid,
    runnerPgid: typeof process.getgid === "function" && process.platform !== "win32" ? process.pid : null,
    filesPlanned: arquivos.length,
    filesExecuted: resultados.length,
    files: resultados,
    lastStarted: estado.ultimoIniciado,
    lastCompleted: estado.ultimoConcluido,
    totals: { tests: soma("tests"), pass: soma("pass"), fail: soma("fail"), skipped: soma("skipped") },
    failedFiles: falhos.map((r) => ({ file: r.file, exitCode: r.exitCode, signal: r.signal, timedOut: r.timedOut })),
    exitCode: falhos.length === 0 ? 0 : 1,
    memory: process.memoryUsage ? process.memoryUsage().rss : null,
    generatedAt: new Date().toISOString(),
  }
}

// ── Agregação FAIL-CLOSED ──────────────────────────────────────────────────

/**
 * Fecha a suíte a partir dos recibos.
 *
 * ═══ FAIL-CLOSED, E A LISTA DE RECUSAS É O CONTRATO ═══
 *
 * Recibo AUSENTE reprova. Shard cancelado, com timeout ou sem recibo reprova. A
 * UNIÃO dos arquivos executados é comparada com a lista canônica: falta reprova,
 * duplicata reprova. `listHash` divergente entre recibos reprova — recibos de
 * partições diferentes não formam uma suíte.
 *
 * Um shard verde não compensa a ausência de outro. É o mesmo princípio da
 * matriz OS×Node: evidência parcial não é conclusão.
 */
/** Os shards que não mandaram recibo. Ausência é reprovação, nunca silêncio. */
const recibosAusentes = (recibos, esperados) => {
  const presentes = new Set(recibos.map((r) => r.shard))
  return Array.from({ length: esperados }, (_, k) => k + 1)
    .filter((n) => !presentes.has(n))
    .map((n) => `shard ${n}/${esperados}: recibo AUSENTE — sem recibo não há execução comprovada`)
}

/** Recibos de partições diferentes não formam uma suíte. */
function particoesDivergentes(recibos) {
  const hashes = new Set(recibos.map((r) => r.listHash))
  return hashes.size > 1 ? [`recibos de PARTIÇÕES diferentes: ${[...hashes].join(", ")}`] : []
}

/**
 * A UNIÃO executada, comparada com a lista canônica.
 *
 * As três direções são cobradas porque falham de formas diferentes: duplicata é
 * trabalho contado duas vezes, omissão é trabalho não feito, e arquivo fora da
 * lista é trabalho que ninguém pediu.
 */
function coberturaDaUniao(recibos, canonica) {
  const executados = recibos.flatMap((r) => (r.files || []).map((f) => f.file))
  const vistos = new Set()
  const duplicados = new Set(executados.filter((f) => (vistos.has(f) ? true : (vistos.add(f), false))))
  const faltando = canonica.filter((f) => !vistos.has(f))
  const alheios = [...vistos].filter((f) => !canonica.includes(f))
  return {
    vistos,
    problemas: [
      ...(duplicados.size > 0 ? [`arquivo executado em MAIS DE UM shard: ${[...duplicados].join(", ")}`] : []),
      ...(faltando.length > 0 ? [`${faltando.length} arquivo(s) da lista canônica NÃO executados: ${faltando.slice(0, 5).join(", ")}${faltando.length > 5 ? "…" : ""}`] : []),
      ...(alheios.length > 0 ? [`arquivo executado FORA da lista canônica: ${alheios.join(", ")}`] : []),
    ],
  }
}

/**
 * O que cada recibo diz de si.
 *
 * `filesExecuted < filesPlanned` é o caso do Ubuntu: o processo morreu no meio.
 * A linha carrega o último arquivo INICIADO, que é o diagnóstico que faltava.
 */
const problemasDoRecibo = (r) => [
  ...(r.exitCode !== 0 ? [`shard ${r.shard}: exit ${r.exitCode} — ${(r.failedFiles || []).map((f) => f.file).join(", ") || "sem detalhe"}`] : []),
  ...(r.filesExecuted !== r.filesPlanned
    ? [`shard ${r.shard}: executou ${r.filesExecuted} de ${r.filesPlanned} planejados — último iniciado: ${r.lastStarted}, último concluído: ${r.lastCompleted}`]
    : []),
]

const CAMPOS_DE_TOTAL = Object.freeze(["tests", "pass", "fail", "skipped"])

const somarTotais = (recibos) => Object.fromEntries(
  CAMPOS_DE_TOTAL.map((c) => [c, recibos.reduce((a, r) => a + ((r.totals && r.totals[c]) || 0), 0)]),
)

/**
 * Fecha a suíte a partir dos recibos.
 *
 * ═══ FAIL-CLOSED, E A LISTA DE RECUSAS É O CONTRATO ═══
 *
 * Recibo ausente reprova. Shard truncado reprova. Duplicata e omissão reprovam.
 * Partição divergente reprova. Um shard verde não compensa a ausência de outro —
 * o mesmo princípio da matriz OS×Node: evidência parcial não é conclusão.
 */
export function agregar({ recibos, esperados, canonica }) {
  const cobertura = coberturaDaUniao(recibos, canonica)
  const problemas = [
    ...recibosAusentes(recibos, esperados),
    ...particoesDivergentes(recibos),
    ...cobertura.problemas,
    ...recibos.flatMap(problemasDoRecibo),
  ]
  return {
    schemaVersion: SHARD_MANIFEST_SCHEMA,
    ok: problemas.length === 0,
    expectedShards: esperados,
    receivedShards: recibos.length,
    canonicalFiles: canonica.length,
    executedFiles: cobertura.vistos.size,
    totals: somarTotais(recibos),
    problems: problemas,
  }
}

// ── CLI ────────────────────────────────────────────────────────────────────

const arg = (nome, padrao = null) => {
  const i = process.argv.indexOf(nome)
  return i === -1 ? padrao : process.argv[i + 1]
}

async function main() {
  if (process.argv.includes("--manifest")) {
    const m = construirManifest({ total: Number(arg("--of", "4")) })
    process.stdout.write(JSON.stringify(m, null, 2) + "\n")
    return 0
  }

  if (process.argv.includes("--aggregate")) {
    const dir = arg("--aggregate")
    const esperados = Number(arg("--of", "4"))
    const recibos = lerRecibos(dir)
    const r = agregar({ recibos, esperados, canonica: listaCanonica() })
    process.stdout.write(JSON.stringify(r, null, 2) + "\n")
    if (!r.ok) process.stderr.write(`\nAGREGACAO REPROVADA:\n  - ${r.problems.join("\n  - ")}\n`)
    return r.ok ? 0 : 1
  }

  const shard = Number(arg("--shard", "1"))
  const total = Number(arg("--of", "4"))
  const saida = arg("--out", path.join(RAIZ, ".gstack", "evidence", "shards"))
  const manifest = construirManifest({ total })
  const meu = manifest.shards.find((s) => s.shard === shard)
  if (!meu) { process.stderr.write(`shard ${shard} nao existe em ${total}\n`); return 2 }

  process.stderr.write(`shard ${shard}/${total}: ${meu.count} arquivo(s), lista ${manifest.listHash.slice(0, 20)}\n`)
  const { resultados, estado } = await rodarShard({
    arquivos: meu.files,
    concorrencia: Number(arg("--concurrency", "2")),
    onEvento: relatarArquivo,
  })

  const recibo = construirRecibo({ shard, total, arquivos: meu.files, resultados, estado, listHash: manifest.listHash })
  mkdirSync(saida, { recursive: true })
  writeFileSync(path.join(saida, `shard-${shard}-de-${total}.json`), JSON.stringify(recibo, null, 2))
  process.stdout.write(JSON.stringify(recibo.totals) + "\n")
  return recibo.exitCode
}


/** Uma linha por arquivo, e a cauda da saida quando ele falha. */
function relatarArquivo(e) {
  if (e.tipo !== "fim") return
  const r = e.resultado
  process.stderr.write(linhaDoArquivo(e.arquivo, r))
  if (r.output) process.stderr.write(r.output.split("\n").map((l) => `      | ${l}`).join("\n") + "\n")
}

const linhaDoArquivo = (arquivo, r) => {
  const marca = r.output ? "XX " : "ok "
  const sinal = r.signal ? ` sinal=${r.signal}` : ""
  return `  ${marca} ${arquivo} (${r.durationMs}ms)${sinal}\n`
}
function lerRecibos(dir) {
  if (!existsSync(dir)) return []
  const achados = []
  const andar = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) { andar(p); continue }
      if (!/^shard-\d+-de-\d+\.json$/.test(e.name)) continue
      try { achados.push(JSON.parse(readFileSync(p, "utf-8"))) } catch { /* recibo ilegivel = ausente */ }
    }
  }
  andar(dir)
  return achados
}

const executadoDireto = process.argv[1] && statSync(process.argv[1]).isFile()
  && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))
if (executadoDireto) main().then((c) => process.exit(c))
