import test from "node:test"
import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, statSync, existsSync, realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { cleanupTmp } from "./helpers/tmp.js"
import { evaluateJsonRun } from "./helpers/json-purity.js"
import { execFileSync } from "node:child_process"

/**
 * CONSUMIDORES REAIS de `dev --json` e `stop --json`.
 *
 * São DOIS consumidores distintos e são provados separadamente: `dev` sobe
 * processo, `stop` encerra. Declarar um cobrindo o outro seria a mesma doença da
 * cobertura por nome de sink, um nível acima — e `runtime-supervisor.js` é
 * alcançado por quatro comandos, então a âncora é por COMANDO.
 *
 * ESTA PROVA CRIA E MATA PROCESSO DE VERDADE, e por isso o isolamento é parte do
 * contrato do teste, não cerimônia:
 *
 *   - workspace, HOME, USERPROFILE e TEMP descartáveis;
 *   - o serviço é um fixture conhecido (`node srv.mjs`) com MARCADOR de `runId`
 *     no nome e no argv;
 *   - o PID vem do state que o próprio `dev` grava DENTRO do sandbox — um
 *     processo preexistente da máquina não tem como estar num arquivo que não
 *     existia um segundo antes;
 *   - `stop` só pode reportar PIDs do cenário, e isso é asserção, não confiança;
 *   - `finally` mata qualquer sobrevivente PELO PID capturado, nunca por nome ou
 *     varredura;
 *   - limite de tempo rígido em todo subprocesso.
 *
 * NENHUM processo preexistente é observado, adotado ou encerrado: o teste não
 * enumera processos do sistema em momento algum.
 *
 * Falha de isolamento é `test_environment_invalid` — não é defeito do produto.
 */

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const bin = path.join(repoRoot, "src", "index.js")

const SERVIDOR = `import { createServer } from "http"
createServer((_q, r) => { r.end("ok") }).listen(Number(process.env.E2E_PORT || 0), "127.0.0.1")
`

/** Árvore de um diretório: relativo -> tamanho|mtime. */
function snapshot(raiz) {
  const saida = new Map()
  const andar = (dir) => {
    for (const nome of readdirSync(dir)) {
      const p = path.join(dir, nome)
      const st = statSync(p)
      if (st.isDirectory()) andar(p)
      else saida.set(path.relative(raiz, p), `${st.size}|${st.mtimeMs}`)
    }
  }
  andar(raiz)
  return saida
}

/** Ambiente descartável + workspace com um serviço fixture marcado por `runId`. */
/**
 * O TETO DE PRONTIDAO -- e por que ele nao e 20 segundos.
 *
 * Este cenario roda com `NODE_DISABLE_COMPILE_CACHE=1`, e isso NAO e acidente:
 * sem ele o proprio Node grava o cache de compilacao no TMPDIR do sandbox, e a
 * prova de ISOLAMENTO -- que conta escritas -- mediria o runtime em vez do
 * produto. O preco e que TODA invocacao de `node` aqui paga compilacao inteira,
 * sempre.
 *
 * MEDIDO no CI, e a medicao e o argumento: na run 33024738099 (ubuntu) o teste
 * 1 estourou os 20s e devolveu `unhealthy`, enquanto o teste 2 -- que sobe outro
 * servico e tambem exige `ready` -- ficou pronto em 668ms. Mesmo arquivo, mesma
 * maquina, mesmo segundo. O que separa os dois e ser o PRIMEIRO: cache de
 * arquivo frio, `node` sem cache de compilacao e runner sob carga. Na run
 * anterior o mesmo padrao caiu no macOS, e no ubuntu passou -- ele acerta o
 * runner mais lento da rodada, e nao um SO especifico.
 *
 * Levantar o teto NAO afrouxa asercao nenhuma: `ready` continua obrigatorio, e
 * `unhealthy` continua reprovando. O teto e quanto tempo o HARNESS concede para
 * o cenario ficar de pe -- pre-condicao, nao contrato de desempenho do produto.
 * Este arquivo nunca mediu latencia de subida, e passar a reprovar por ela seria
 * inventar um requisito que ninguem escreveu.
 *
 * Continua BOUNDED de proposito: servico que nunca sobe precisa falhar, e nao
 * pendurar a suite.
 */
const TETO_BASE_SEG = 60

/**
 * SOB MEDICAO DE COBERTURA, O TETO SOBE -- e o numero saiu de medicao, nao de
 * chute.
 *
 * A FASE 1 do RC2 ligou `NODE_V8_COVERAGE` nos shards do Ubuntu. A variavel e
 * RE-INJETADA pelo Node em toda a arvore de processos (e por isso a medicao
 * alcanca netos), entao cada `node` que este cenario spawna -- o CLI e o
 * servico que ele sobe -- passa a pagar instrumentacao de cobertura.
 *
 * MEDIDO na run 33184890364, no MESMO arquivo e no MESMO commit:
 *
 *     ubuntu (com cobertura) .... 66468ms  -> estourou os 60s
 *     macOS  (sem cobertura) ....  7690ms
 *     windows (sem cobertura) ... 21056ms
 *
 * 8,6x mais lento que o macOS. Nao e carga do runner nem flakiness: e o custo da
 * instrumentacao que o proprio harness ligou.
 *
 * Isto continua sendo TETO DE HARNESS, e nao requisito de desempenho do produto.
 * `ready` segue obrigatorio e `unhealthy` segue reprovando -- o que o teto mede e
 * quanto tempo o CENARIO tem para ficar de pe. Cobrar do produto a lentidao que a
 * medicao introduziu seria acusa-lo de um custo que nao e dele.
 *
 * Continua BOUNDED: servico que nunca sobe precisa falhar, e nao pendurar a
 * suite.
 */
const TETO_DE_PRONTIDAO_SEG = process.env.NODE_V8_COVERAGE ? TETO_BASE_SEG * 3 : TETO_BASE_SEG

function cenario(t) {
  const runId = `gstackproof-${process.pid}-${Math.random().toString(36).slice(2, 8)}`
  const pidsCriados = []
  let raiz
  try {
    raiz = mkdtempSync(path.join(tmpdir(), "gstack-rts-"))
    mkdirSync(path.join(raiz, "home"), { recursive: true })
    mkdirSync(path.join(raiz, "tmp"), { recursive: true })
    mkdirSync(path.join(raiz, "ws", ".gstack"), { recursive: true })
    writeFileSync(path.join(raiz, "ws", "srv.mjs"), SERVIDOR)
    writeFileSync(path.join(raiz, "ws", ".gstack", "runtime.json"), JSON.stringify({
      schemaVersion: 2,
      services: [{
        name: `web-${runId}`,
        command: ["node", "srv.mjs", "--gstack-proof", runId],
        cwd: ".",
        port: { preferred: 6600 + Math.floor(Math.random() * 300), env: "E2E_PORT", autoAllocate: true },
        health: { readiness: { type: "http", path: "/", timeoutSeconds: TETO_DE_PRONTIDAO_SEG } },
      }],
    }, null, 2))
  } catch (e) {
    assert.fail(`test_environment_invalid: não consegui preparar o cenário (${e.code || e.message})`)
  }

  // SEMPRE, e só por PID capturado por este teste.
  t.after(() => {
    for (const pid of pidsCriados) {
      try { process.kill(pid, "SIGKILL") } catch { /* já morreu — é o esperado */ }
    }
    cleanupTmp(raiz)
  })

  const dentro = (d) => path.join(raiz, d)
  return {
    raiz, runId, pidsCriados,
    ws: dentro("ws"),
    env: {
      ...process.env,
      HOME: dentro("home"), USERPROFILE: dentro("home"),
      TMPDIR: dentro("tmp"), TEMP: dentro("tmp"), TMP: dentro("tmp"),
      NODE_DISABLE_COMPILE_CACHE: "1",
    },
  }
}

const rodar = (c, args) => evaluateJsonRun(spawnSync("node", [bin, ...args], {
  cwd: c.ws, env: c.env, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"], timeout: 120000,
}))

function assertRodou(r, nome) {
  assert.equal(r.spawnFailed, false, `test_environment_invalid: spawn falhou em ${nome}`)
  assert.equal(r.timedOut, false, `test_environment_invalid: timeout em ${nome}`)
  assert.equal(r.signal, null, `${nome}: morto por sinal ${r.signal}`)
  assert.equal(r.ran, true, `${nome}: execução inválida`)
}

function payloadDe(c, args, nome) {
  const r = rodar(c, args)
  assertRodou(r, nome)
  assert.equal(r.pure, true, `${nome}: stdout não é documento JSON puro (motivo: ${r.reason})`)
  assert.equal(r.stderrHasStandaloneJson, false, `${nome}: payload de máquina não pode sair pelo stderr`)
  return r.doc
}

/**
 * POR QUE O SERVICO NAO FICOU PRONTO -- capturado JUNTO do veredito.
 *
 * `unhealthy` e o produto dizendo a verdade: a sonda de prontidao nao confirmou
 * dentro do prazo. O que ele NAO diz e o motivo, e sem motivo os desfechos ficam
 * indistinguiveis entre si:
 *
 *   - o processo MORREU ao subir (e ai o log tem o stack);
 *   - subiu e nao ligou a porta (log vazio, processo vivo);
 *   - ligou e nao respondeu `/` a tempo (runner lento sob carga);
 *   - a porta foi tomada por outro cenario (EADDRINUSE no log).
 *
 * Medido no macOS do CI: este mesmo cenario passou numa run e devolveu
 * `unhealthy` na seguinte, com o arquivo levando 26s em vez de 5s. Chamar isso
 * de flake sem olhar seria adivinhacao; e cada volta para descobrir custa uma
 * run inteira. Entao o motivo vai junto da falha, sempre.
 */
const caminhoDoState = (c, s) => (s.name ? path.join(c.ws, ".gstack", "runtime", `${s.name}.json`) : null)

function lerState(c, s) {
  const arquivo = caminhoDoState(c, s)
  if (!arquivo) return "(sem nome de serviço)"
  if (!existsSync(arquivo)) return "(sem state)"
  return readFileSync(arquivo, "utf-8").slice(0, 300)
}

function lerLogDoServico(_c, s) {
  if (!s.log) return "(payload sem caminho de log)"
  if (!existsSync(s.log)) return "(log não criado)"
  const linhas = readFileSync(s.log, "utf-8").split(/\r?\n/).filter(Boolean)
  return JSON.stringify(linhas.slice(-6).join(" | ").slice(0, 400))
}

function processoVivo(_c, s) {
  if (!s.pid) return "(sem pid)"
  try { process.kill(s.pid, 0); return true } catch { return false }
}

/** O que se olha, em ordem. Cada sonda e independente: uma falhar nao cala as outras. */
const SONDAS_DA_PRONTIDAO = Object.freeze([
  { nome: "status", ler: (_c, s) => s.status },
  { nome: "pid", ler: (_c, s) => s.pid },
  { nome: "porta", ler: (_c, s) => s.port },
  { nome: "state", ler: lerState },
  { nome: "log", ler: lerLogDoServico },
  { nome: "vivo", ler: processoVivo },
])

const valorDaSonda = (sonda, c, s) => {
  try { return sonda.ler(c, s) }
  catch (e) { return `(ilegível: ${e.code || e.message})` }
}

function porQueNaoFicouPronto(c, s) {
  const alvo = s || {}
  return SONDAS_DA_PRONTIDAO.map((x) => `${x.nome}=${valorDaSonda(x, c, alvo)}`).join(" · ")
}

/** Sobe o serviço e REGISTRA o PID para o cleanup — sempre nesta ordem. */
function subirServico(c) {
  const p = payloadDe(c, ["dev", "--json"], "dev --json")
  for (const s of p.services ?? []) {
    if (Number.isInteger(s.pid) && s.pid > 0) c.pidsCriados.push(s.pid)
  }
  return p
}

const vivo = (pid) => { try { process.kill(pid, 0); return true } catch { return false } }

/**
 * ESTAR MORTO NÃO É O MESMO QUE TER SIDO COLHIDO.
 *
 * Em POSIX, `kill(pid, 0)` responde SUCESSO para um processo ZUMBI — encerrado,
 * mas ainda não reapeado pelo pai. O serviço deste cenário é `detached`, então
 * quando o `dev` sai ele é reparentado ao init, e o intervalo até a colheita é
 * do SISTEMA, não do produto.
 *
 * Medido no macOS do CI: `stop` reportava `status: "stopped"` e `stillAlive: []`
 * — a própria probe do produto via o processo morto — e o `vivo(pid)` do teste,
 * chamado no instante seguinte, respondia `true`. Duas leituras corretas de
 * coisas diferentes.
 *
 * O contrato do §2.1 continua inteiro: o teto é EXPLÍCITO e estourar continua
 * sendo FALHA FUNCIONAL. O que muda é não confundir "ainda não foi colhido" com
 * "continua rodando".
 */
const TETO_DE_COLHEITA_MS = 5000

function estadoDoProcesso(pid) {
  if (process.platform === "win32") return vivo(pid) ? "vivo" : "ausente"
  return estadoPosix(pid)
}

/** `Z` e zumbi no BSD e no Linux: encerrado, esperando colheita. */
function estadoPosix(pid) {
  const st = statDoPs(pid)
  if (st === null) return "ausente"
  return st.startsWith("Z") ? "zumbi" : `vivo (${st})`
}

function statDoPs(pid) {
  try {
    const saida = String(execFileSync("ps", ["-o", "stat=", "-p", String(pid)], { encoding: "utf-8", timeout: 5000 }) || "").trim()
    return saida || null
  } catch { return null }
}

/** Espera o processo SUMIR de verdade, distinguindo zumbi de vivo. */
async function esperarMorte(pid) {
  const t0 = performance.now()
  while (performance.now() - t0 <= TETO_DE_COLHEITA_MS) {
    const estado = estadoDoProcesso(pid)
    if (estado === "ausente" || estado === "zumbi") return { morto: true, estado }
    await new Promise((r) => setTimeout(r, 25))
  }
  return { morto: false, estado: estadoDoProcesso(pid) }
}

/**
 * CONTENCAO POR CAMINHO REAL, e nao por prefixo textual.
 *
 * No macOS, `os.tmpdir()` devolve `/var/folders/...`, e `/var` e um SYMLINK para
 * `/private/var`. `path.resolve` normaliza `..` e deixa o link INTACTO, entao o
 * produto -- que resolve o caminho de verdade ao abrir o log -- devolvia
 * `/private/var/folders/...` enquanto o cenario guardava `/var/folders/...`. Dois
 * nomes do MESMO diretorio, e um `startsWith` entre eles dava falso.
 *
 * O log nunca saiu do sandbox; a comparacao e que estava errada. Isto e defeito
 * do HARNESS, e por isso o veredito antigo (`test_environment_invalid`) tambem
 * estava errado: nao havia ambiente invalido nenhum, havia asercao invalida.
 *
 * A contencao continua ESTRITA -- resolver o link nao afrouxa nada, so faz os
 * dois lados falarem do mesmo lugar. E a mensagem passa a imprimir os dois
 * caminhos ja resolvidos: se algum dia falhar de novo, o log diz ONDE, sem
 * exigir uma run inteira para descobrir.
 */
const caminhoReal = (p) => {
  try { return realpathSync(path.resolve(p)) }
  catch { return path.resolve(p) } // ainda nao existe: o textual e o melhor disponivel
}

const dentroDe = (alvo, raiz) => {
  const [a, r] = [caminhoReal(alvo), caminhoReal(raiz)]
  return a === r || a.startsWith(r.endsWith(path.sep) ? r : r + path.sep)
}

// ── Consumidor 1: `dev --json` ─────────────────────────────────────────────

test("`dev --json`: documento puro, com o serviço do cenário e PID próprio", (t) => {
  const c = cenario(t)
  const p = subirServico(c)

  assert.ok(Array.isArray(p.services) && p.services.length === 1, "o cenário declara UM serviço")
  const s = p.services[0]
  assert.equal(s.name, `web-${c.runId}`, "o nome carrega o marcador do cenário")
  assert.match(s.command, new RegExp(c.runId), "o argv do processo carrega o mesmo marcador — ownership provável")
  assert.ok(Number.isInteger(s.pid) && s.pid > 0, "o consumidor precisa do PID para supervisionar")
  assert.equal(s.status, "ready", `o serviço precisa ficar pronto — ${porQueNaoFicouPronto(c, s)}`)
  assert.ok(Number.isInteger(s.port) && s.port > 0)
  assert.match(s.url, /^http:\/\/127\.0\.0\.1:\d+\//, "a URL é local por construção")

  assert.ok(dentroDe(s.log, c.raiz),
    `o log precisa ficar no sandbox do cenário — log=${caminhoReal(s.log)} raiz=${caminhoReal(c.raiz)}`)
})

test("`dev --json`: o state em disco concorda com o payload", (t) => {
  const c = cenario(t)
  const s = subirServico(c).services[0]

  const arquivo = path.join(c.ws, ".gstack", "runtime", `${s.name}.json`)
  assert.ok(existsSync(arquivo), "o supervisor precisa persistir o state para `stop` e `logs` acharem")
  const state = JSON.parse(readFileSync(arquivo, "utf-8"))
  assert.equal(state.pid, s.pid, "payload e state precisam falar do MESMO processo")
  assert.equal(state.status, "ready", `o state precisa concordar com o payload — ${porQueNaoFicouPronto(c, s)}`)
})

// ── Consumidor 2: `stop --json` ────────────────────────────────────────────

/**
 * A ASSERÇÃO DE OWNERSHIP: `stop` só pode reportar PIDs deste cenário. O
 * conjunto de comparação vem do state que o próprio `dev` gravou no sandbox — e
 * não de uma varredura de processos da máquina, que é justamente o que não se
 * pode fazer.
 */
test("`stop --json`: encerra SOMENTE os PIDs do cenário, e reporta quais", (t) => {
  const c = cenario(t)
  const doCenario = new Set(subirServico(c).services.map((s) => s.pid))

  const p = payloadDe(c, ["stop", "--json"], "stop --json")
  assert.ok(Array.isArray(p.stopped) && p.stopped.length === 1)
  for (const s of p.stopped) {
    assert.ok(doCenario.has(s.pid), `stop reportou PID fora do cenário: ${s.pid}`)
    assert.equal(s.status, "stopped")
    assert.match(s.name, new RegExp(c.runId))
  }
  assert.deepEqual(p.stillAlive, [], "nada pode sobrar de pé")
  assert.equal(p.cleared, true, "o state é limpo — `stop` é idempotente a partir daqui")
  assert.equal(p.exitCode, 0)
})

test("EFEITO SEMÂNTICO: o processo do cenário está de fato morto depois do `stop`", async (t) => {
  const c = cenario(t)
  const pid = subirServico(c).services[0].pid
  assert.equal(vivo(pid), true, "test_environment_invalid: o serviço não chegou a subir")

  const p = payloadDe(c, ["stop", "--json"], "stop --json")
  const morte = await esperarMorte(pid)
  assert.equal(morte.morto, true,
    `\`stop\` precisa encerrar de verdade, não só reescrever o state — pid ${pid} ainda `
    + `${morte.estado} após ${TETO_DE_COLHEITA_MS}ms; stop reportou ${JSON.stringify(p.stopped || p)}`)
})

test("`stop --json` sem nada rodando: documento vazio, não prosa", (t) => {
  const c = cenario(t)
  const p = payloadDe(c, ["stop", "--json"], "stop sem runtime")
  assert.deepEqual(p.stopped, [], "sem state, não há o que parar — e o consumidor recebe isso serializado")
})

// ── Isolamento e controles negativos ──────────────────────────────────────

test("ISOLAMENTO: nada é escrito fora do workspace do cenário", (t) => {
  const c = cenario(t)
  const antesHome = snapshot(path.join(c.raiz, "home"))

  subirServico(c)
  payloadDe(c, ["stop", "--json"], "stop --json")

  const depoisHome = snapshot(path.join(c.raiz, "home"))
  assert.deepEqual([...depoisHome.keys()], [...antesHome.keys()],
    "dev/stop não podem tocar o HOME — todo estado vive em `.gstack/` do projeto")
})

test("CONTROLE NEGATIVO: sem `--json`, `dev` e `stop` saem em prosa", (t) => {
  const c = cenario(t)

  const rd = rodar(c, ["dev"])
  assertRodou(rd, "dev sem --json")
  // O PID sai no relatório humano; capturo pelo state para garantir o cleanup.
  const dir = path.join(c.ws, ".gstack", "runtime")
  if (existsSync(dir)) {
    for (const f of readdirSync(dir).filter((x) => x.endsWith(".json"))) {
      const st = JSON.parse(readFileSync(path.join(dir, f), "utf-8"))
      if (Number.isInteger(st.pid)) c.pidsCriados.push(st.pid)
    }
  }
  assert.equal(rd.pure, false, "no ramo humano o stdout não pode ser documento JSON puro")

  const rs = rodar(c, ["stop"])
  assertRodou(rs, "stop sem --json")
  assert.equal(rs.pure, false)
})
