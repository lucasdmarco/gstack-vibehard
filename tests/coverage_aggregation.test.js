import test from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, copyFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { cleanupTmp, flagTempDirIsolado } from "./helpers/tmp.js"
import {
  vereditoDaAdmissao, problemasDoManifesto, inventarioDeFontes,
  CAMPOS_DE_IDENTIDADE, CAMPOS_OBRIGATORIOS,
} from "../src/release/coverage-aggregation.js"
import { sourceConfigHash, argumentosDoRelatorio, CONFIG_DE_COBERTURA } from "../src/release/coverage-config.js"

const raiz = path.resolve(import.meta.dirname, "..")
const isWin = process.platform === "win32"
const c8Bin = path.join(raiz, "node_modules", ".bin", isWin ? "c8.cmd" : "c8")

/**
 * A UNIÃO É DOS DADOS BRUTOS DO V8 — e estes testes provam a semântica, não a
 * intenção.
 *
 * O caminho recusado explicitamente era o de sempre: gerar um LCOV por shard e
 * combinar os relatórios. Não existe combinação correta de relatórios prontos.
 * Percentual de shard não é comparável com percentual de outro shard, porque
 * cada shard só conhece as funções e os ramos que ELE executou — o denominador
 * muda junto com o numerador. `max`, média e soma erram, cada um do seu jeito.
 *
 * O c8 já agrega raw V8 (é o que ele faz quando roda a suíte inteira num
 * processo só), então a união não é código novo: é entregar a ele os despejos
 * dos quatro shards num diretório e pedir UM relatório depois.
 */

/** Um projetinho com duas funções independentes, exercitadas por scripts distintos. */
function fixture() {
  const dir = mkdtempSync(path.join(tmpdir(), "gstack-cov-uniao-"))
  mkdirSync(path.join(dir, "src"), { recursive: true })
  writeFileSync(path.join(dir, "src", "alvo.js"), [
    "export function soA(x) {",
    '  if (x > 0) return "A positivo"',
    '  return "A negativo"',
    "}",
    "export function soB(x) {",
    '  if (x > 0) return "B positivo"',
    '  return "B negativo"',
    "}",
    "",
  ].join("\n"), "utf-8")
  writeFileSync(path.join(dir, "tA.mjs"),
    'import { soA } from "./src/alvo.js"\nif (soA(1) !== "A positivo") process.exit(1)\n', "utf-8")
  writeFileSync(path.join(dir, "tB.mjs"),
    'import { soB } from "./src/alvo.js"\nif (soB(-1) !== "B negativo") process.exit(1)\n', "utf-8")
  return dir
}

function medir(dir, script, saidaRaw) {
  mkdirSync(saidaRaw, { recursive: true })
  execFileSync(process.execPath, [script], {
    cwd: dir, env: { ...process.env, NODE_V8_COVERAGE: saidaRaw }, timeout: 60000,
  })
}

function relatar(dir, tempDir, reportDir) {
  mkdirSync(reportDir, { recursive: true })
  const argv = argumentosDoRelatorio({ tempDir, reportDir, reporters: ["json-summary"] })
  // `c8.cmd` nao spawna com shell:false no Windows (EINVAL) -- mesmo padrao de
  // `type_coverage_gate_real.test.js` e dos outros que chamam binario de npm.
  // `argumentosDoRelatorio` ja emite `--temp-directory` apontando para o
  // fixture, e e SO isso que impede o `c8` de limpar o diretorio do shard.
  const opts = { cwd: dir, timeout: 120000, stdio: ["ignore", "pipe", "pipe"] }
  if (isWin) execFileSync("cmd.exe", ["/c", c8Bin, ...argv], opts)
  else execFileSync(c8Bin, argv, opts)
  return JSON.parse(readFileSync(path.join(reportDir, "coverage-summary.json"), "utf-8")).total
}

const copiarCom = (origem, destino, prefixo) => {
  mkdirSync(destino, { recursive: true })
  for (const f of readdirSync(origem)) copyFileSync(path.join(origem, f), path.join(destino, `${prefixo}-${f}`))
}

test("UNIÃO EXATA: dois shards com funções DISJUNTAS do mesmo arquivo cobrem as duas", () => {
  const dir = fixture()
  try {
    const rawA = path.join(dir, "rawA")
    const rawB = path.join(dir, "rawB")
    const rawM = path.join(dir, "rawM")
    medir(dir, "tA.mjs", rawA)
    medir(dir, "tB.mjs", rawB)
    copiarCom(rawA, rawM, "shard1")
    copiarCom(rawB, rawM, "shard2")

    const a = relatar(dir, rawA, path.join(dir, "outA"))
    const b = relatar(dir, rawB, path.join(dir, "outB"))
    const m = relatar(dir, rawM, path.join(dir, "outM"))

    // pré-condição: cada shard vê UMA das duas funções
    assert.equal(a.functions.covered, 1, `shard A deveria cobrir só uma função (${JSON.stringify(a.functions)})`)
    assert.equal(b.functions.covered, 1, `shard B deveria cobrir só uma função (${JSON.stringify(b.functions)})`)

    // O CONTRATO: a união cobre AS DUAS.
    assert.equal(m.functions.covered, 2,
      `a união precisa cobrir as duas funções (${JSON.stringify(m.functions)})`)
    assert.equal(m.functions.total, 2, "o denominador não pode duplicar")

    // CONTROLE DE MUTAÇÃO: `max(percentualShard)` daria 50%; a união dá 100%.
    const pct = (x) => (100 * x.covered) / x.total
    const maxDosShards = Math.max(pct(a.functions), pct(b.functions))
    assert.equal(maxDosShards, 50, "pré-condição do controle: cada shard sozinho dá 50%")
    assert.equal(pct(m.functions), 100)
    assert.notEqual(pct(m.functions), maxDosShards,
      "se `max(percentual)` desse o mesmo resultado, este controle não provaria nada")

    // E a SOMA também erra: 1+1 sobre 2+2 daria 50%.
    const somaIngenua = (100 * (a.functions.covered + b.functions.covered))
      / (a.functions.total + b.functions.total)
    assert.notEqual(pct(m.functions), somaIngenua, "somar contadores de shards duplica o denominador")
  } finally { cleanupTmp(dir) }
})

test("UNIÃO EXATA: branches de shards diferentes se somam SEM duplicar denominador", () => {
  const dir = fixture()
  try {
    const rawA = path.join(dir, "rawA")
    const rawB = path.join(dir, "rawB")
    const rawM = path.join(dir, "rawM")
    medir(dir, "tA.mjs", rawA)
    medir(dir, "tB.mjs", rawB)
    copiarCom(rawA, rawM, "shard1")
    copiarCom(rawB, rawM, "shard2")

    const a = relatar(dir, rawA, path.join(dir, "outA"))
    const m = relatar(dir, rawM, path.join(dir, "outM"))

    assert.ok(m.branches.covered > a.branches.covered,
      `a união precisa cobrir mais ramos que um shard só (${JSON.stringify(m.branches)} vs ${JSON.stringify(a.branches)})`)
    // O denominador CRESCE com a união, e isso é o ponto: cada shard só conhece
    // os ramos das funções que executou. Percentual por shard não é comparável.
    assert.ok(m.branches.total >= a.branches.total,
      "o denominador da união não pode ser menor que o de um shard")
  } finally { cleanupTmp(dir) }
})

test("UNIÃO ESTÁVEL: unir duas vezes dá o MESMO resultado", () => {
  const dir = fixture()
  try {
    const rawA = path.join(dir, "rawA")
    const rawB = path.join(dir, "rawB")
    medir(dir, "tA.mjs", rawA)
    medir(dir, "tB.mjs", rawB)
    const um = path.join(dir, "m1")
    const dois = path.join(dir, "m2")
    for (const destino of [um, dois]) {
      copiarCom(rawA, destino, "shard1")
      copiarCom(rawB, destino, "shard2")
    }
    const a = relatar(dir, um, path.join(dir, "o1"))
    const b = relatar(dir, dois, path.join(dir, "o2"))
    assert.deepEqual(a, b, "a mesma união precisa produzir os mesmos números")
  } finally { cleanupTmp(dir) }
})

// ─────────────────────────────────────────────────────────────────────────────
// Admissão — o que NÃO pode entrar na união
// ─────────────────────────────────────────────────────────────────────────────

const manifesto = (id, extra = {}) => ({
  schemaVersion: "gstack.coverage-shard.v1",
  commit: "abc1234", treeHash: "tree1", nodeVersion: "v22.23.2", c8Version: "c8@10.1.3",
  shardId: id, shardTotal: 4, shardManifestHash: "sha256:lista", testFiles: ["tests/a.test.js"],
  sourceConfigHash: sourceConfigHash(), rawFiles: 12, rawPayloadHash: `sha256:p${id}`,
  exitCode: 0, conclusao: "success", certificavel: true, ...extra,
})

const QUATRO = [1, 2, 3, 4].map((i) => manifesto(i))

test("os quatro shards limpos são admitidos, em ordem", () => {
  const v = vereditoDaAdmissao(QUATRO)
  assert.equal(v.ok, true, JSON.stringify(v.problemas))
  assert.deepEqual(v.admitidos.map((m) => m.shardId), [1, 2, 3, 4])
})

test("CONTROLE NEGATIVO: shard AUSENTE reprova — união parcial parece regressão", () => {
  const v = vereditoDaAdmissao(QUATRO.slice(0, 3))
  assert.equal(v.ok, false)
  assert.equal(v.problemas[0].regra, "shard_ausente")
  assert.equal(v.problemas[0].shardId, 4)
  assert.deepEqual(v.admitidos, [], "nada é admitido quando o conjunto está incompleto")
})

test("CONTROLE NEGATIVO: artefato DUPLICADO é recusado, não somado", () => {
  // Duplicar não pode mexer em percentual — e nem deve ser aceito em silêncio.
  const v = vereditoDaAdmissao([...QUATRO, manifesto(2)])
  assert.equal(v.ok, false)
  const regras = v.problemas.map((p) => p.regra)
  assert.ok(regras.includes("shard_duplicado"))
  assert.ok(regras.includes("payload_repetido"), "payload idêntico em shards distintos também denuncia")
})

test("CONTROLE NEGATIVO: shard VERMELHO não publica cobertura certificável", () => {
  const v = vereditoDaAdmissao(QUATRO.map((m) => (m.shardId === 3 ? { ...m, conclusao: "failure", exitCode: 1 } : m)))
  assert.equal(v.ok, false)
  assert.equal(v.problemas[0].regra, "shard_vermelho")
})

test("CONTROLE NEGATIVO: SHA, tree, Node, c8 ou config divergente reprova", () => {
  for (const campo of CAMPOS_DE_IDENTIDADE) {
    const v = vereditoDaAdmissao(QUATRO.map((m) => (m.shardId === 4 ? { ...m, [campo]: "OUTRO" } : m)))
    assert.equal(v.ok, false, `${campo} divergente deveria reprovar`)
    assert.ok(v.problemas.some((p) => p.regra === "identidade_divergente" && p.campo === campo),
      `${campo}: ${JSON.stringify(v.problemas)}`)
  }
})

test("CONTROLE NEGATIVO: shard sem despejo bruto reprova", () => {
  const v = vereditoDaAdmissao(QUATRO.map((m) => (m.shardId === 1 ? { ...m, rawFiles: 0 } : m)))
  assert.equal(v.ok, false)
  assert.equal(v.problemas[0].regra, "sem_despejo")
})

test("CONTROLE NEGATIVO: manifesto sem campo obrigatório reprova", () => {
  for (const campo of CAMPOS_OBRIGATORIOS) {
    const podre = { ...manifesto(1) }
    delete podre[campo]
    assert.equal(problemasDoManifesto(podre).length > 0, true, `sem \`${campo}\` deveria reprovar`)
  }
})

test("CONTROLE NEGATIVO: manifesto ausente reprova sem estourar", () => {
  assert.equal(problemasDoManifesto(null)[0].regra, "manifesto_invalido")
  assert.equal(vereditoDaAdmissao([null, ...QUATRO.slice(1)]).ok, false)
})

// ─────────────────────────────────────────────────────────────────────────────
// Inventário — cegueira NÃO é dívida
// ─────────────────────────────────────────────────────────────────────────────

test("inventário separa NÃO MEDIDO de COBERTO ZERO", () => {
  // A distinção que dá sentido ao recibo: chamar cegueira de dívida acusaria
  // quem escreveu teste; chamar dívida de cegueira absolveria quem não escreveu.
  const arvore = ["src/a.js", "src/b.js", "src/c.js"]
  const porArquivo = {
    "src/a.js": { lines: { covered: 10, total: 10 } },
    "src/b.js": { lines: { covered: 0, total: 8 } },
  }
  const inv = inventarioDeFontes(arvore, porArquivo)
  assert.deepEqual(inv.naoMedido, ["src/c.js"], "o que nem aparece é cegueira do instrumento")
  assert.deepEqual(inv.zerado, ["src/b.js"], "o que aparece com zero é dívida real")
})

test("a config canônica exige `--all` — sem ele o universo muda a cada execução", () => {
  assert.equal(CONFIG_DE_COBERTURA.all, true)
  assert.deepEqual([...CONFIG_DE_COBERTURA.exclude], [], "ADR-007: nada de exclusão de diretório")
  const argv = argumentosDoRelatorio({ tempDir: "T", reportDir: "R" })
  assert.ok(argv.includes("--all"))
  assert.ok(argv.includes("--include=src"))
})

test("o hash da config NÃO muda com caminhos de execução", () => {
  // Hash que mudasse com o diretório do runner recusaria shards válidos por um
  // detalhe do CI — e a recusa pareceria divergência de configuração.
  const antes = sourceConfigHash()
  argumentosDoRelatorio({ tempDir: "/outro/lugar", reportDir: "/outro/report" })
  assert.equal(sourceConfigHash(), antes)
})

test("o agregador e o manifesto de shard EXISTEM e são executáveis", () => {
  for (const s of ["coverage-aggregate.mjs", "coverage-shard.mjs"]) {
    assert.equal(existsSync(path.join(raiz, "scripts", s)), true, `${s} precisa existir`)
  }
  void pathToFileURL
})

test("GUARD: todo teste que invoca `c8` isola o `--temp-directory`", () => {
  // O defeito era INVISIVEL: o `c8` limpa o diretorio do shard, a suite continua
  // verde, e a cobertura sai menor do que a real. Um baseline ancorado nisso
  // viraria piso, e o portao passaria a defender um numero que nunca foi
  // verdade.
  //
  // O guard olha a FLAG e nao o ambiente de proposito: tirar
  // `NODE_V8_COVERAGE` do `env` do filho nao funciona -- o Node a re-injeta na
  // arvore de processos, que e o mesmo mecanismo que faz a medicao por shard
  // alcancar netos.
  const dir = path.join(raiz, "tests")
  const arquivos = readdirSync(dir).filter((f) => f.endsWith(".test.js"))
  const suspeitos = arquivos.filter((f) => {
    const src = readFileSync(path.join(dir, f), "utf-8")
    if (!/c8Bin/.test(src)) return false
    return !/--temp-directory|flagTempDirIsolado|argumentosDoRelatorio/.test(src)
  })
  assert.deepEqual(suspeitos, [],
    "quem invoca `c8` precisa passar `--temp-directory` — senão apaga os despejos do shard")
})

test("CONTROLE DIRETO: `c8` com `--temp-directory` NÃO toca no diretório do shard", () => {
  // O controle que fecha o achado, e que reprova se alguém tirar a flag.
  const dir = mkdtempSync(path.join(tmpdir(), "gstack-c8-isola-"))
  try {
    const shard = path.join(dir, "shard-raw")
    mkdirSync(shard, { recursive: true })
    for (const i of [1, 2, 3]) writeFileSync(path.join(shard, `coverage-falso-${i}.json`), "{}", "utf-8")

    const proj = path.join(dir, "proj")
    mkdirSync(path.join(proj, "src"), { recursive: true })
    writeFileSync(path.join(proj, "src", "l.mjs"), "export function m(x) { return x > 0 ? 1 : 2 }\n", "utf-8")
    writeFileSync(path.join(proj, "run.mjs"), 'import { m } from "./src/l.mjs"\nm(1)\n', "utf-8")

    const args = [flagTempDirIsolado(proj), "--include=src", "node", "run.mjs"]
    const opts = { cwd: proj, encoding: "utf-8", timeout: 60000, env: { ...process.env, NODE_V8_COVERAGE: shard } }
    if (isWin) execFileSync("cmd.exe", ["/c", c8Bin, ...args], opts)
    else execFileSync(c8Bin, args, opts)

    const sobreviventes = readdirSync(shard).filter((f) => f.startsWith("coverage-falso-"))
    assert.equal(sobreviventes.length, 3,
      "o `c8` limpou o diretório do shard — os despejos dos testes anteriores foram destruídos")
  } finally { cleanupTmp(dir) }
})
