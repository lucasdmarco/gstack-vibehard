import test from "node:test"
import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { cleanupTmp, flagTempDirIsolado } from "./helpers/tmp.js"

const repoRoot = path.resolve(import.meta.dirname, "..")

/**
 * PRD51 S51.6.8 — controle negativo REAL do claim `type-coverage`.
 *
 * Achado: `tests/b3_typecheck.test.js` só confirmava PRESENÇA de arquivos/
 * chaves de script (.d.ts, jsconfig.json, `coverage:ci` no package.json) —
 * nunca provava que o gate de cobertura REALMENTE FALHA quando a cobertura
 * é baixa. Alguém podia enfraquecer os thresholds (`--lines=0`) e esse
 * teste continuaria passando. Este teste roda o `c8` real (mesmo binário
 * usado por `npm run coverage:ci`) contra um fixture com cobertura baixa
 * DE PROPÓSITO, provando os dois lados: falha quando o threshold não é
 * atingido, passa quando é.
 */

// npm.cmd/c8.cmd não spawnam com shell:false no Windows — mesmo padrão de
// test-pack.mjs/test-e2e-lifecycle.mjs/governance_sbom_real.test.js.
const isWin = process.platform === "win32"
const c8Bin = path.join(repoRoot, "node_modules", ".bin", isWin ? "c8.cmd" : "c8")

function buildFixture(tmp) {
  const srcDir = path.join(tmp, "src")
  mkdirSync(srcDir, { recursive: true })
  // metade do branch NUNCA é exercitada pelo teste abaixo -> cobertura real e baixa.
  writeFileSync(path.join(srcDir, "lowcov.mjs"), [
    "export function maybe(x) {",
    "  if (x > 0) return \"positivo\"",
    "  return \"nao-positivo\"",
    "}",
  ].join("\n"))
  writeFileSync(path.join(tmp, "run.mjs"), [
    "import assert from \"node:assert/strict\"",
    "import { maybe } from \"./src/lowcov.mjs\"",
    "assert.equal(maybe(1), \"positivo\")",
  ].join("\n"))
}

function runC8(tmp, extraArgs) {
  // `flagTempDirIsolado` PRIMEIRO: sem ela o `c8` usa `NODE_V8_COVERAGE` como
  // temp dir e o LIMPA -- e sob medicao esse diretorio e o do shard, entao este
  // teste apagaria os despejos de quem rodou antes dele. Tirar a variavel do
  // `env` NAO resolve: o Node a re-injeta nos filhos. Medido; ver o helper.
  const args = [flagTempDirIsolado(tmp), "--include=src", "--check-coverage", ...extraArgs, "node", "run.mjs"]
  const opts = { cwd: tmp, encoding: "utf-8", timeout: 30000 }
  return isWin
    ? execFileSync("cmd.exe", ["/c", c8Bin, ...args], opts)
    : execFileSync(c8Bin, args, opts)
}

test("CONTROLE NEGATIVO: c8 --check-coverage FALHA de verdade (exit != 0) quando o threshold não é atingido", () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "gstack-c8-neg-"))
  try {
    buildFixture(tmp)
    let threw = false
    let output = ""
    try {
      output = runC8(tmp, ["--lines=100", "--functions=100", "--branches=100"])
    } catch (e) {
      threw = true
      output = String(e.stdout || "") + String(e.stderr || "")
    }
    assert.ok(threw, "c8 deveria falhar (exit != 0) com branch não coberta e threshold 100%")
    assert.match(output, /ERROR|not met/i, "c8 reporta o motivo real da falha, não silencia")
  // maxRetries: o c8 é subprocess — no Windows o handle pode continuar aberto
  // um instante após o exit (EBUSY/ENOTEMPTY sob carga). Mesmo padrão dos 36
  // outros testes do repo que limpam tempdir depois de spawnar processo.
  } finally { cleanupTmp(tmp) }
})

test("c8 --check-coverage PASSA quando o threshold é atingível pela cobertura real", () => {
  const tmp = mkdtempSync(path.join(tmpdir(), "gstack-c8-pos-"))
  try {
    buildFixture(tmp)
    // threshold baixo o bastante pra cobertura real (só o branch "positivo" é exercitado).
    const out = runC8(tmp, ["--lines=1", "--functions=1", "--branches=1"])
    assert.match(out, /%/, "c8 roda e reporta um número de cobertura real")
  // maxRetries: o c8 é subprocess — no Windows o handle pode continuar aberto
  // um instante após o exit (EBUSY/ENOTEMPTY sob carga). Mesmo padrão dos 36
  // outros testes do repo que limpam tempdir depois de spawnar processo.
  } finally { cleanupTmp(tmp) }
})

/**
 * O MESMO GUARD, contra o contrato NOVO.
 *
 * O limite fixo `--lines=70 --functions=72 --branches=65` saiu (ADR-007): foi
 * escrito com `src/` em 111 arquivos, hoje sao 367, e a medicao real e outra.
 * O que ESTE teste sempre protegeu, porem, continua valendo palavra por palavra:
 * ninguem enfraquece o portao em silencio.
 *
 * O que mudou e ONDE mora a exigencia. Antes era um numero na linha de comando;
 * agora sao os pisos da politica e a ausencia de valvula de escape. Um portao
 * com `--allow-failure` ou `continue-on-error` nao e portao: e um relatorio com
 * passos extras.
 */
test("coverage:ci real: o portao nao foi enfraquecido nem ganhou valvula de escape", () => {
  const pkg = JSON.parse(readFileSync(path.join(repoRoot, "package.json"), "utf-8"))
  const script = pkg.scripts["coverage:ci"]
  assert.match(script, /coverage-gate\.mjs/, "`coverage:ci` precisa rodar o portao da politica")
  assert.doesNotMatch(script, /--allow-failure|\|\||;\s*exit\s+0/,
    "o script nao pode engolir a reprovacao do portao")

  // O USO, nao a MENCAO: o proprio cabecalho do executor cita `--allow-failure`
  // para dizer que ela nao existe. Procurar a palavra crua reprovaria a
  // documentacao da propria decisao.
  const gate = readFileSync(path.join(repoRoot, "scripts", "coverage-gate.mjs"), "utf-8")
  assert.doesNotMatch(gate, /temFlag\(\s*["'`]--allow-failure/,
    "o executor nao pode HONRAR uma valvula de escape")
  assert.doesNotMatch(gate, /process\.exit\(\s*0\s*\)\s*\/\/\s*ignora/i,
    "nenhuma saida zero deliberada apos reprovacao")

  // No CI o portao e o AGREGADOR: a medicao acontece dentro dos quatro shards
  // do Ubuntu e a uniao decide. `coverage:ci` continua sendo o caminho LOCAL.
  const wf = readFileSync(path.join(repoRoot, ".github", "workflows", "test.yml"), "utf-8")
  assert.match(wf, /coverage-aggregate\.mjs/, "o CI precisa rodar o agregador")
  const i = wf.indexOf("coverage-aggregate.mjs")
  // A CHAVE YAML, nao a mencao: o proprio comentario do job escreve
  // "Sem `continue-on-error`" para registrar a decisao, e procurar a palavra
  // crua reprovaria a documentacao dela. O que nao pode existir e a chave.
  assert.doesNotMatch(wf.slice(Math.max(0, i - 800), i + 800), /^\s*continue-on-error\s*:/m,
    "o passo do CI nao pode continuar apos a reprovacao do portao")
})

test("os pisos da cobertura diferencial nao foram rebaixados", async () => {
  // O codigo NOVO paga o preco cheio mesmo enquanto a media global sobe devagar.
  // Rebaixar estes numeros e a forma mais silenciosa de desligar a politica.
  const { LIMITES_DIFERENCIAIS, MODULOS_DE_DECISAO_TOTAL } = await import(
    pathToFileURL(path.join(repoRoot, "src", "release", "coverage-policy.js")).href
  )
  assert.equal(LIMITES_DIFERENCIAIS.lines, 0.90)
  assert.equal(LIMITES_DIFERENCIAIS.statements, 0.90)
  assert.equal(LIMITES_DIFERENCIAIS.functions, 0.85)
  assert.equal(LIMITES_DIFERENCIAIS.branches, 0.85)
  assert.ok(MODULOS_DE_DECISAO_TOTAL.length >= 10,
    "a lista de modulos de decisao total nao pode encolher sem ADR")
})
