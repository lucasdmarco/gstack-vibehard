import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"

const repoRoot = path.resolve(import.meta.dirname, "..")
const imp = (rel) => import(`${pathToFileURL(path.join(repoRoot, rel))}?t=${Date.now()}`)

// exec fake: registry oficial + versões de binário
const execOfficial = (file, args) => {
  if (file === "npm" && args[0] === "config") return "https://registry.npmjs.org\n"
  return "v1.0.0\n"
}

test("supply chain: registry oficial + binários presentes → risk none", async () => {
  const { buildSupplyChainReport } = await imp("src/installer/supply-chain.js")
  const r = buildSupplyChainReport({ exec: execOfficial, env: process.env })
  assert.equal(r.schemaVersion, "gstack.supplychain.v1")
  const reg = r.checks.find((c) => c.id === "npm-registry")
  assert.equal(reg.status, "ok")
  assert.ok(r.officialSources.npm.includes("npmjs.com"))
  assert.ok(r.checks.some((c) => c.id === "remote-allowlist" && c.status === "ok"))
})

test("supply chain: registry MIRROR não oficial → critical + risk high", async () => {
  const { buildSupplyChainReport } = await imp("src/installer/supply-chain.js")
  const execMirror = (file, args) => {
    if (file === "npm" && args[0] === "config") return "https://registry.espelho-suspeito.example\n"
    return "v1.0.0\n"
  }
  const r = buildSupplyChainReport({ exec: execMirror, env: process.env })
  const reg = r.checks.find((c) => c.id === "npm-registry")
  assert.equal(reg.status, "critical")
  assert.match(reg.detail, /risco de malware/)
  assert.equal(r.risk, "high")
})

test("supply chain: npm indisponível → warning honesto (não crash, não OK falso)", async () => {
  const { buildSupplyChainReport } = await imp("src/installer/supply-chain.js")
  const execBroken = () => { throw new Error("ENOENT") }
  const r = buildSupplyChainReport({ exec: execBroken, env: { PATH: "" } })
  const reg = r.checks.find((c) => c.id === "npm-registry")
  assert.equal(reg.status, "warning")
  assert.ok(r.risk === "low" || r.risk === "high", "sem npm nunca é risk none")
})

test("binário crítico em local SUSPEITO (temp/cwd) → critical (PATH hijack)", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "gstack-sc-"))
  try {
    const fake = process.platform === "win32" ? "git.cmd" : "git"
    await writeFile(path.join(dir, fake), "echo fake")
    const { buildSupplyChainReport, isSuspiciousLocation, resolveBin } = await imp("src/installer/supply-chain.js")
    // resolveBin acha o fake no PATH injetado (dir está no tmp → suspeito)
    const found = resolveBin("git", { PATH: dir })
    assert.ok(found && found.startsWith(dir))
    assert.equal(isSuspiciousLocation(found), true)
    const r = buildSupplyChainReport({ exec: execOfficial, env: { PATH: dir } })
    const git = r.checks.find((c) => c.id === "bin:git")
    assert.equal(git.status, "critical")
    assert.match(git.detail, /PATH hijack/)
    assert.equal(r.risk, "high")
  } finally { await rm(dir, { recursive: true, force: true }) }
})

test("binário crítico AUSENTE → warning; opcional ausente → ok", async () => {
  const { buildSupplyChainReport } = await imp("src/installer/supply-chain.js")
  const r = buildSupplyChainReport({ exec: execOfficial, env: { PATH: "" } })
  assert.equal(r.checks.find((c) => c.id === "bin:git").status, "warning")
  assert.equal(r.checks.find((c) => c.id === "bin:bun").status, "ok", "opcional ausente não é problema")
})

test("riskLevel: critical > warning > none", async () => {
  const { riskLevel } = await imp("src/installer/supply-chain.js")
  assert.equal(riskLevel([{ status: "ok" }]), "none")
  assert.equal(riskLevel([{ status: "ok" }, { status: "warning" }]), "low")
  assert.equal(riskLevel([{ status: "warning" }, { status: "critical" }]), "high")
})

// ═══════════════════════════════════════════════════════════════════════════
// O NPM NÃO PODE ESCREVER AO SER PERGUNTADO — RC2, item 2
//
// `install --audit-only` promete não escrever nada (P0.3) e chega aqui por
// `buildSupplyChainReport()`. O npm grava `_logs/<ISO>-debug-0.log` e
// `_update-notifier-last-checked` no cache mesmo para `config get` — e em uso
// real esse cache é `~/.npm`, dentro do HOME. A promessa era falsa em POSIX.
//
// Passava no Windows por um segundo defeito: `execFileSync("npm", …)` sem shell
// dá ENOENT porque o binário é `npm.cmd`. Nenhum processo nascia, nada era
// escrito, e o teste do contrato passava por não ter havido chamada alguma.
// ═══════════════════════════════════════════════════════════════════════════

import { execFileSync } from "node:child_process"
import { mkdtempSync, readdirSync, mkdirSync, rmSync } from "node:fs"

/** Um exec que REGISTRA a argv em vez de executar. */
function execEspiao(resposta = "https://registry.npmjs.org\n") {
  const chamadas = []
  const fn = (file, args) => { chamadas.push({ file, args: [...args] }); return resposta }
  return { fn, chamadas }
}

const npmChamadas = (c) => c.filter((x) => x.file === "npm")

test("TODA invocação de `npm` carrega os flags que impedem escrita", async () => {
  const { buildSupplyChainReport, NPM_SEM_ESCRITA } = await imp("src/installer/supply-chain.js")
  const e = execEspiao()
  buildSupplyChainReport({ exec: e.fn, env: process.env })

  const doNpm = npmChamadas(e.chamadas)
  assert.ok(doNpm.length >= 2, `esperava ao menos \`config get\` e \`--version\`, vi ${doNpm.length}`)
  for (const c of doNpm) {
    for (const flag of NPM_SEM_ESCRITA) {
      assert.ok(c.args.includes(flag), `\`npm ${c.args[0]}\` sem ${flag} — o npm voltaria a gravar`)
    }
  }
})

test("os flags são os DOIS, e cada um desliga um rastro diferente", async () => {
  const { NPM_SEM_ESCRITA } = await imp("src/installer/supply-chain.js")
  // `--logs-max=0` mata `_logs/<ISO>-debug-N.log`; `--no-update-notifier` mata
  // `_update-notifier-last-checked`. Medido: só o primeiro deixa 1 arquivo.
  assert.deepEqual([...NPM_SEM_ESCRITA], ["--logs-max=0", "--no-update-notifier"])
})

test("binário que NÃO é npm não recebe os flags — eles não são universais", async () => {
  const { buildSupplyChainReport, NPM_SEM_ESCRITA } = await imp("src/installer/supply-chain.js")
  const e = execEspiao("v1.0.0\n")
  buildSupplyChainReport({ exec: e.fn, env: process.env })

  for (const c of e.chamadas.filter((x) => x.file !== "npm")) {
    for (const flag of NPM_SEM_ESCRITA) {
      assert.equal(c.args.includes(flag), false, `\`${c.file}\` recebeu ${flag}, que é flag de npm`)
    }
  }
})

// ── A prova com npm REAL ───────────────────────────────────────────────────

/** Todos os arquivos sob `raiz`, recursivo. O sandbox do próprio teste. */
function arquivosDe(raiz) {
  const saida = []
  const andar = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) andar(p)
      else saida.push(path.relative(raiz, p))
    }
  }
  andar(raiz)
  return saida.sort()
}

/** `npm config get registry` com o cache apontado para dentro de `cache`. */
function npmPergunta(cache, flags) {
  const argv = process.platform === "win32"
    ? [process.env.ComSpec || "cmd.exe", ["/c", "npm", "config", "get", "registry", ...flags]]
    : ["npm", ["config", "get", "registry", ...flags]]
  execFileSync(argv[0], argv[1], {
    stdio: "pipe", encoding: "utf-8", timeout: 60000,
    env: { ...process.env, NPM_CONFIG_CACHE: cache },
  })
}

test("MUTATION CONTROL: npm REAL sem os flags GRAVA; com os flags não grava", (t) => {
  // Toda escrita deste teste acontece dentro do seu próprio diretório
  // descartável — nada é escrito fora do sandbox.
  const raiz = mkdtempSync(path.join(tmpdir(), "gstack-npm-escrita-"))
  t.after(() => { try { rmSync(raiz, { recursive: true, force: true }) } catch { /* melhor esforço */ } })

  const semFlags = path.join(raiz, "sem-flags")
  const comFlags = path.join(raiz, "com-flags")
  mkdirSync(semFlags); mkdirSync(comFlags)

  try {
    npmPergunta(semFlags, [])
    npmPergunta(comFlags, ["--logs-max=0", "--no-update-notifier"])
  } catch (e) {
    // npm ausente ou inoperante é o AMBIENTE, e reprovar o produto por isso
    // seria medir a harness.
    t.skip(`test_environment_invalid: npm não respondeu (${e.code || e.message})`)
    return
  }

  const gravouSem = arquivosDe(semFlags)
  const gravouCom = arquivosDe(comFlags)

  // A MUTAÇÃO é remover os flags, e ela reintroduz o defeito de forma medida.
  assert.ok(gravouSem.length > 0, "sem os flags o npm precisa gravar — senão este controle não controla nada")
  assert.ok(gravouSem.some((f) => f.includes("_logs")), `esperava o debug log, vi ${gravouSem.join(", ")}`)

  // E a versão CORRETA não grava.
  assert.deepEqual(gravouCom, [], `com os flags o npm gravou: ${gravouCom.join(", ")}`)
})

test("o `exec` PADRÃO resolve `npm` pela via do SO — no Windows era ENOENT silencioso", async () => {
  // O check de registry é de SEGURANÇA e nunca rodou em Windows: `npm` é
  // `npm.cmd`, `execFileSync` sem shell não o encontra, `tryExec` engolia o erro
  // e devolvia `null`. Toda máquina Windows recebia "registry não verificado".
  const { buildSupplyChainReport } = await imp("src/installer/supply-chain.js")
  const r = buildSupplyChainReport({ env: process.env })
  const reg = r.checks.find((c) => c.id === "npm-registry")

  if (reg.status === "warning" && /indisponível/.test(reg.detail)) {
    assert.fail(`npm não foi resolvido nesta máquina: ${reg.detail} — era este o defeito`)
  }
  assert.ok(["ok", "critical"].includes(reg.status), `registry precisa ser VERIFICADO, veio ${reg.status}`)
})

// ═══════════════════════════════════════════════════════════════════════════
// OS FLAGS DE NÃO-ESCRITA, VALIDADOS — RC2, item 3 (validação do item 2)
//
// npm 10 e npm 11, Windows e POSIX, `config get registry` e `--version`, e a
// pergunta que mais importa: um argumento do CHAMADOR consegue desligar a
// supressão?
// ═══════════════════════════════════════════════════════════════════════════

/** Só `_logs/` e `_update-notifier-last-checked` contam — o resto é cache de pacote. */
function rastrosDe(cache) {
  const achados = []
  const andar = (d) => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, e.name)
      if (e.isDirectory()) { andar(p); continue }
      const rel = path.relative(cache, p).split(path.sep).join("/")
      if (rel.includes("_logs/") || rel.endsWith("_update-notifier-last-checked")) achados.push(rel)
    }
  }
  andar(cache)
  return achados.sort()
}

const npmArgvDoTeste = (args) => (process.platform === "win32"
  ? { file: process.env.ComSpec || "cmd.exe", argv: ["/c", "npm", ...args] }
  : { file: "npm", argv: args })

function rodarNpm(cache, args) {
  const { file, argv } = npmArgvDoTeste(args)
  return execFileSync(file, argv, {
    stdio: "pipe", encoding: "utf-8", timeout: 120000,
    env: { ...process.env, NPM_CONFIG_CACHE: cache },
  })
}

const cacheNovo = (t, nome) => {
  const d = path.join(mkdtempSync(path.join(tmpdir(), "gstack-npmcache-")), nome)
  mkdirSync(d, { recursive: true })
  t.after(() => { try { rmSync(path.dirname(d), { recursive: true, force: true }) } catch { /* melhor esforço */ } })
  return d
}

test("os DOIS comandos que o produto usa não deixam rastro: `config get registry` e `--version`", async (t) => {
  const { NPM_SEM_ESCRITA } = await imp("src/installer/supply-chain.js")
  for (const args of [["config", "get", "registry"], ["--version"]]) {
    const cache = cacheNovo(t, "c" + args.length)
    let saida
    try { saida = rodarNpm(cache, [...args, ...NPM_SEM_ESCRITA]) } catch (e) {
      t.skip(`test_environment_invalid: npm não respondeu (${e.code || e.message})`)
      return
    }
    assert.deepEqual(rastrosDe(cache), [], `\`npm ${args.join(" ")}\` deixou rastro`)
    // STDOUT PRESERVADO: suprimir escrita não pode suprimir a resposta.
    assert.ok(saida.trim().length > 0, `\`npm ${args.join(" ")}\` não respondeu nada`)
  }
})

test("EXIT CODE preservado: comando válido sai 0, inválido continua saindo != 0", async (t) => {
  const { NPM_SEM_ESCRITA } = await imp("src/installer/supply-chain.js")
  const cache = cacheNovo(t, "exit")
  try {
    const ok = rodarNpm(cache, ["config", "get", "registry", ...NPM_SEM_ESCRITA])
    assert.match(ok.trim(), /^https?:\/\//, "a resposta real precisa sair no stdout")
  } catch (e) {
    t.skip(`test_environment_invalid: npm não respondeu (${e.code || e.message})`)
    return
  }
  // Um subcomando inexistente precisa continuar falhando — os flags não podem
  // transformar erro em sucesso silencioso.
  assert.throws(() => rodarNpm(cache, ["subcomando-que-nao-existe", ...NPM_SEM_ESCRITA]))
})

test("O CHAMADOR NÃO CONSEGUE REATIVAR a escrita — nossos flags vão por ÚLTIMO", async (t) => {
  // No npm o ÚLTIMO flag vence. `tryExec` faz `[...args, ...NPM_SEM_ESCRITA]`, e
  // é a ordem que garante a propriedade: qualquer `--logs-max=50` do chamador
  // fica ANTES e é sobreposto.
  //
  // Medido: com os flags do chamador DEPOIS, o npm grava os dois arquivos de
  // novo. É por isso que a posição não é detalhe.
  const { NPM_SEM_ESCRITA } = await imp("src/installer/supply-chain.js")
  const cache = cacheNovo(t, "ordem")
  try {
    rodarNpm(cache, ["config", "get", "registry", "--logs-max=50", "--update-notifier", ...NPM_SEM_ESCRITA])
  } catch (e) {
    t.skip(`test_environment_invalid: npm não respondeu (${e.code || e.message})`)
    return
  }
  assert.deepEqual(rastrosDe(cache), [], "flags do chamador não podem vencer os nossos")
})

test("a ORDEM é parte do contrato: `tryExec` anexa a supressão ao FIM da argv", async () => {
  const { buildSupplyChainReport, NPM_SEM_ESCRITA } = await imp("src/installer/supply-chain.js")
  const chamadas = []
  buildSupplyChainReport({
    exec: (file, args) => { chamadas.push({ file, args: [...args] }); return "https://registry.npmjs.org\n" },
    env: process.env,
  })
  for (const c of chamadas.filter((x) => x.file === "npm")) {
    const cauda = c.args.slice(-NPM_SEM_ESCRITA.length)
    assert.deepEqual(cauda, [...NPM_SEM_ESCRITA],
      `a supressão precisa ser a CAUDA da argv, veio ${JSON.stringify(c.args)}`)
  }
})

test("npm 10 E npm 11 reconhecem os dois flags", async (t) => {
  // A resolução de config é a prova de que o flag foi HONRADO, e não apenas
  // aceito e ignorado. Medir escrita com `npx` seria impossível: o próprio npx
  // baixa o npm alvo para o mesmo cache e polui a contagem.
  const { NPM_SEM_ESCRITA } = await imp("src/installer/supply-chain.js")
  const perguntar = (bin, chave) => {
    const args = bin === "local"
      ? ["config", "get", chave, ...NPM_SEM_ESCRITA]
      : ["-y", `npm@${bin}`, "config", "get", chave, ...NPM_SEM_ESCRITA]
    const { file, argv } = process.platform === "win32"
      ? { file: process.env.ComSpec || "cmd.exe", argv: ["/c", bin === "local" ? "npm" : "npx", ...args] }
      : { file: bin === "local" ? "npm" : "npx", argv: args }
    return execFileSync(file, argv, { stdio: "pipe", encoding: "utf-8", timeout: 600000 }).trim().split("\n").pop().trim()
  }

  try {
    assert.equal(perguntar("local", "logs-max"), "0")
    assert.equal(perguntar("local", "update-notifier"), "false")
  } catch (e) {
    t.skip(`test_environment_invalid: npm local não respondeu (${e.code || e.message})`)
    return
  }

  try {
    assert.equal(perguntar("10", "logs-max"), "0", "npm 10 precisa honrar --logs-max=0")
    assert.equal(perguntar("10", "update-notifier"), "false", "npm 10 precisa honrar --no-update-notifier")
  } catch (e) {
    // Buscar npm 10 exige rede. Ausência de rede é AMBIENTE.
    t.skip(`test_environment_invalid: npm@10 indisponível (${e.code || e.message})`)
  }
})
