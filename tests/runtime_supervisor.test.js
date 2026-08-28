import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { MARCA_DO_SUPERVISOR } from "../src/runtime/signal-authorization.js"

/**
 * Um registro COMPLETO, do jeito que o supervisor grava desde a Fase 1 do RC2.
 *
 * A porta `autorizacaoDeSinal` cobra prova de propriedade antes de QUALQUER
 * sinal: `spawnedBy`, `runId`, `pgid` (POSIX: o filho e `detached`, logo lider
 * do proprio grupo), `startedAt` e `command`. Registro parcial nao e autorizado
 * -- e essa recusa e o comportamento novo, nao um detalhe de fixture.
 */
const RUN_ID_DO_TESTE = "test-run-0001"
const svcProvado = (name, pid, extra = {}) => ({
  name, pid, pgid: pid,
  startedAt: new Date(Date.now() - 30_000).toISOString(),
  command: "node servidor.js",
  runId: RUN_ID_DO_TESTE,
  spawnedBy: MARCA_DO_SUPERVISOR,
  ...extra,
})
/** O contexto minimo que a porta exige: runId esperado e identidade observada. */
const ctxProvado = (extra = {}) => ({
  runId: RUN_ID_DO_TESTE,
  getAgeSec: () => 30,
  ...extra,
})

const repoRoot = path.resolve(import.meta.dirname, "..")
const supMod = path.join(repoRoot, "src", "runtime", "supervisor.js")
const portMod = path.join(repoRoot, "src", "runtime", "ports.js")
const imp = (m) => import(`${pathToFileURL(m)}?t=${Date.now()}`)

// ── ports ──
test("allocatePort: pula portas ocupadas e retorna a primeira livre", async () => {
  const { allocatePort } = await imp(portMod)
  assert.equal(await allocatePort(5173, { isFree: async (p) => p === 5175 }), 5175)
  assert.equal(await allocatePort(3000, { isFree: async () => true }), 3000)
})

test("allocatePort: erra (não trava) quando nada livre", async () => {
  const { allocatePort } = await imp(portMod)
  await assert.rejects(() => allocatePort(3000, { isFree: async () => false, maxTries: 4 }), /nenhuma porta livre/)
})

// ── planStart: spawn SEM shell + env com porta alocada ──
test("planStart: command vira argv (sem shell), env recebe a porta alocada", async () => {
  const { planStart } = await imp(supMod)
  const manifest = { schemaVersion: 2, services: [
    { name: "web", command: ["pnpm", "dev:web"], cwd: ".", port: { preferred: 5173, env: "WEB_PORT", autoAllocate: true }, health: { readiness: { type: "http", path: "/", timeoutSeconds: 30 } } },
  ] }
  const plans = await planStart(manifest, { envSource: { PATH: "/usr/bin" }, allocatePort: async () => 8080 })
  assert.equal(plans[0].file, "pnpm")
  assert.deepEqual(plans[0].args, ["dev:web"])
  assert.equal(plans[0].env.WEB_PORT, "8080", "porta alocada injetada via env")
  assert.equal(plans[0].env.PATH, "/usr/bin", "base OS-essencial (PATH) preservada")
  assert.equal(plans[0].port, 8080)
  assert.equal(plans[0].readinessPath, "/")
  assert.equal(plans[0].readinessTimeout, 30)
})

// ── ABUSO fix1: env por ALLOWLIST — só base OS + porta + segredos DECLARADOS ──
test("planStart: NÃO vaza env arbitrário; só secretRefs declarados chegam ao serviço", async () => {
  const { planStart } = await imp(supMod)
  const source = { PATH: "/usr/bin", DATABASE_URL: "postgres://sec", RANDOM_TOKEN: "nope-xyz", HOME: "/home/x" }
  const manifest = { schemaVersion: 2, services: [
    { name: "api", command: ["node", "x.js"], cwd: ".", secretRefs: ["DATABASE_URL"],
      port: { preferred: 3000, env: "API_PORT", autoAllocate: true } },
  ] }
  const plans = await planStart(manifest, { envSource: source, allocatePort: async () => 3000 })
  const env = plans[0].env
  assert.equal(env.PATH, "/usr/bin", "base OS passa")
  assert.equal(env.HOME, "/home/x", "base OS passa")
  assert.equal(env.API_PORT, "3000", "porta passa")
  assert.equal(env.DATABASE_URL, "postgres://sec", "segredo DECLARADO em secretRefs passa")
  assert.equal(env.RANDOM_TOKEN, undefined, "var arbitrária NÃO declarada NÃO passa (anti-leak)")
})

// ── killTreeCommand: árvore por plataforma ──
/**
 * PRD54 S54.1 — o comando tem DUAS formas, e o default é a gentil.
 *
 * O default ser gracioso não é gosto: no POSIX o comportamento histórico já era
 * `kill -TERM`, e default forçado teria trocado SIGTERM por SIGKILL em silêncio
 * para todo chamador existente — consertando o Windows às custas do POSIX.
 */
test("killTreeCommand: pede por default e força quando mandado; POSIX mata o GRUPO", async () => {
  const { killTreeCommand } = await imp(supMod)
  assert.deepEqual(killTreeCommand(123, "win32"), { file: "taskkill", args: ["/PID", "123", "/T"] })
  assert.deepEqual(killTreeCommand(123, "win32", { force: true }), { file: "taskkill", args: ["/PID", "123", "/T", "/F"] })
  assert.deepEqual(killTreeCommand(123, "linux"), { file: "kill", args: ["-TERM", "-123"] })
  assert.deepEqual(killTreeCommand(123, "linux", { force: true }), { file: "kill", args: ["-KILL", "-123"] })
})

// ── stopAll: invoca o kill por serviço, idempotente ──
test("stopAll: mata cada pid; lida com no-pid e processo já encerrado", async () => {
  const { stopAll } = await imp(supMod)
  const calls = []
  // taskkill de pid inexistente sai com erro; ESRCH-like ⇒ status tipado already_gone (S45.1).
  const exec = (file, args) => { if (args.includes("999")) throw Object.assign(new Error("not found"), { code: "ESRCH" }); calls.push([file, ...args].join(" ")) }
  // `isAlive` INJETADO. Sem isto a probe cai no default `process.kill(pid, 0)`, e
  // no macOS/Linux os PIDs 123 e 999 sao processos REAIS do sistema: a probe
  // responde "vivo" e o status vira `still_alive`. O teste media a tabela de
  // processos do runner, nao o supervisor. No Windows passava por acidente --
  // aqueles PIDs nao existem la.
  const r = stopAll([svcProvado("web", 123), { name: "x", pid: null }, svcProvado("gone", 999)],
    { exec, platform: "win32", force: true, isAlive: () => false, runId: RUN_ID_DO_TESTE, getAgeSec: () => 30 })
  assert.equal(r[0].status, "stopped")
  assert.equal(r[1].status, "no_pid")
  assert.equal(r[2].status, "already_gone")
  assert.deepEqual(calls, ["taskkill /PID 123 /T /F"])
  assert.equal(r[0].phase, "force", "a linha diz em que fase foi resolvida")
})

// ── stopAll POSIX: caminho NATIVO mata o GRUPO via process.kill(-pid) ──
test("stopAll: POSIX sem exec usa process.kill(-pid) (grupo), não o binário", async () => {
  const { stopAll } = await imp(supMod)
  const calls = []
  const kill = (pid, sig) => { if (pid === -999) throw Object.assign(new Error("ESRCH"), { code: "ESRCH" }); calls.push(`${pid}/${sig}`) }
  // PRD51 S51.1: a probe de liveness decide o status. Em produção `process.kill(pid,0)`
  // lança ESRCH se o processo morreu; aqui o `isAlive` injetado reflete que ambos
  // morreram após o kill (caso feliz) — o mock de `kill` não modela liveness.
  const r = stopAll([svcProvado("web", 5760), svcProvado("gone", 999)], { kill, platform: "linux", isAlive: () => false, runId: RUN_ID_DO_TESTE, getAgeSec: () => 30 })
  assert.equal(r[0].status, "stopped")
  assert.equal(r[1].status, "already_gone", "grupo inexistente vira already_gone (probe: morto)")
  assert.deepEqual(calls, ["-5760/SIGTERM"], "mata o GRUPO (-pid), nunca o binário kill")
})

// ── pollReadiness: ok / retry / timeout (sem esperar de verdade) ──
test("pollReadiness: 200 → ok; sempre falha → timeout (now/sleep injetados)", async () => {
  const { pollReadiness } = await imp(supMod)
  const ok = await pollReadiness("http://x/", { httpGet: async () => ({ status: 200 }) })
  assert.equal(ok.ok, true); assert.equal(ok.status, 200)

  let t = 0
  const to = await pollReadiness("http://x/", {
    httpGet: async () => { throw new Error("connrefused") },
    timeoutSeconds: 1, intervalMs: 100, sleep: async () => {}, now: () => (t += 300),
  })
  assert.equal(to.ok, false); assert.equal(to.timedOut, true)
})

test("pollReadiness: sobe na 2ª tentativa (retry conta)", async () => {
  const { pollReadiness } = await imp(supMod)
  let n = 0
  const r = await pollReadiness("http://x/", {
    httpGet: async () => { if (n++ === 0) throw new Error("nope"); return { status: 200 } },
    sleep: async () => {}, now: () => Date.now(),
  })
  assert.equal(r.ok, true, "200 na 2ª tentativa = ready")
})

// ── ABUSO fix6: 4xx/5xx NÃO é saudável (404 na rota de health não é "de pé") ──
test("pollReadiness: 404 e 503 NÃO contam como ready → timeout", async () => {
  const { pollReadiness } = await imp(supMod)
  let t = 0
  const r404 = await pollReadiness("http://x/", {
    httpGet: async () => ({ status: 404 }),
    timeoutSeconds: 1, intervalMs: 100, sleep: async () => {}, now: () => (t += 300),
  })
  assert.equal(r404.ok, false, "404 não é ready")
  assert.equal(r404.timedOut, true)
  t = 0
  const r503 = await pollReadiness("http://x/", {
    httpGet: async () => ({ status: 503 }),
    timeoutSeconds: 1, intervalMs: 100, sleep: async () => {}, now: () => (t += 300),
  })
  assert.equal(r503.ok, false, "503 não é ready")
  // 301 (redirect) AINDA é de-pé
  const r301 = await pollReadiness("http://x/", { httpGet: async () => ({ status: 301 }) })
  assert.equal(r301.ok, true, "3xx = de pé")
})

// ── state: write/read/clear num HOME temp ──
test("state: writeServiceState → readAllState → clearState", async () => {
  const { writeServiceState, readAllState, clearState } = await imp(supMod)
  const dir = await mkdtemp(path.join(tmpdir(), "gstack-rt-"))
  try {
    writeServiceState(dir, "web", { name: "web", pid: 1, port: 5173, status: "ready" })
    writeServiceState(dir, "api", { name: "api", pid: 2, port: 3000, status: "ready" })
    const all = readAllState(dir)
    assert.equal(all.length, 2)
    assert.ok(all.find((s) => s.name === "web" && s.pid === 1))
    clearState(dir)
    assert.equal(readAllState(dir).length, 0)
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5 }) }
})

// ── ABUSO fix1: state file NUNCA grava env/segredo (whitelist de campos) ──
test("writeServiceState: descarta env e campos não-whitelistados (anti-leak em disco)", async () => {
  const { writeServiceState, readAllState, clearState, pickState } = await imp(supMod)
  const dir = await mkdtemp(path.join(tmpdir(), "gstack-st-"))
  try {
    writeServiceState(dir, "web", {
      name: "web", pid: 9, port: 5173, status: "ready",
      env: { SECRET: "leak-me" }, password: "p4ss", token: "abc",
    })
    const raw = readAllState(dir)[0]
    assert.equal(raw.name, "web")
    assert.equal(raw.env, undefined, "env NÃO vai pro disco")
    assert.equal(raw.password, undefined, "campo arbitrário NÃO vai pro disco")
    assert.equal(raw.token, undefined)
    // pickState é a barreira pura
    const picked = pickState({ name: "x", env: { A: 1 }, nope: 1, status: "ok" })
    assert.deepEqual(Object.keys(picked).sort(), ["name", "status"])
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5 }) }
})

// ── ABUSO fix2: nome com path-traversal é REJEITADO (não escreve fora do dir) ──
test("writeServiceState: nome com '..'/separador é rejeitado (anti path-traversal)", async () => {
  const { writeServiceState, isValidServiceName, assertWithin } = await imp(supMod)
  const dir = await mkdtemp(path.join(tmpdir(), "gstack-pt-"))
  try {
    assert.equal(isValidServiceName("web"), true)
    assert.equal(isValidServiceName("../../../PWNED"), false)
    assert.equal(isValidServiceName("a/b"), false)
    assert.equal(isValidServiceName("a\\b"), false)
    assert.throws(() => writeServiceState(dir, "../../../PWNED", { name: "x", status: "ready" }), /inválido/)
    assert.throws(() => assertWithin(dir, path.join(dir, "..", "escape.json")), /fora do runtime/)
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5 }) }
})

// ── ABUSO fix5: stop NÃO mata PID reusado/foreign (valida idade do processo) ──
test("isProcessOurs + stopAll: pid reusado (idade divergente) é PULADO, não morto", async () => {
  const { isProcessOurs, stopAll } = await imp(supMod)
  const now = Date.parse("2026-06-25T12:00:10Z") // 10s após o registro
  const ours = { startedAt: "2026-06-25T12:00:00Z" }
  assert.equal(isProcessOurs(ours, 10, now), true, "idade ~10s bate com o esperado")
  assert.equal(isProcessOurs(ours, 99999, now), false, "processo MUITO mais velho = pid reusado")
  assert.equal(isProcessOurs(ours, null, now), true, "idade ilegível → procede AUDITADO (unverified_age)")
  // PRD45 S45.1 (P1.1): sem startedAt = baseline não-verificável ⇒ fail-closed (antes era true).
  // O comportamento foi ENDURECIDO de propósito; a cobertura do caso vive em
  // tests/runtime_stop_ownership.test.js (skipped_unverified).
  assert.equal(isProcessOurs({}, 5, now), false, "sem startedAt → NÃO-nosso (fail-closed)")

  const killed = []
  const r = stopAll(
    [svcProvado("web", 100, { startedAt: "2026-06-25T12:00:00Z" }), svcProvado("old", 200, { startedAt: "2026-06-25T12:00:00Z" })],
    {
      kill: (pid) => killed.push(pid), platform: "linux", runId: RUN_ID_DO_TESTE,
      getAgeSec: (pid) => (pid === 200 ? 99999 : 10), // pid 200 = foreign
      // now padrão; tolera diferença real — o teste usa idade absurda p/ 200
    },
  )
  assert.equal(r.find((x) => x.name === "old").status, "skipped_foreign", "pid foreign pulado")
  assert.ok(!killed.includes(200), "NÃO matou o foreign")
})

// ── fix4: isAlive (signal 0) detecta processo vivo/morto ──
test("isAlive: signal 0 detecta vivo (self) e morto", async () => {
  const { isAlive } = await imp(supMod)
  assert.equal(isAlive(process.pid), true, "o próprio processo está vivo")
  assert.equal(isAlive(0), false, "pid 0 = sem pid")
  assert.equal(isAlive(2147483646, { kill: () => { throw Object.assign(new Error("ESRCH"), { code: "ESRCH" }) } }), false)
})

// ── PRD14 §4.14: waitPidsExit espera a morte REAL (anti-EBUSY no Windows) ──
test("waitPidsExit: retorna vazio imediatamente quando nada está vivo", async () => {
  const { waitPidsExit } = await imp(supMod)
  const pending = await waitPidsExit([111, 222], { isAlive: () => false })
  assert.deepEqual(pending, [], "pids mortos não entram na espera")
  assert.deepEqual(await waitPidsExit([], {}), [], "lista vazia é no-op")
  assert.deepEqual(await waitPidsExit([0, null, undefined], {}), [], "pids falsy são ignorados")
})

test("waitPidsExit: espera até o pid morrer e retorna vazio", async () => {
  const { waitPidsExit } = await imp(supMod)
  let checks = 0
  const pending = await waitPidsExit([333], {
    isAlive: () => { checks++; return checks < 3 }, // morre na 3ª checagem
    sleep: async () => {},
  })
  assert.deepEqual(pending, [], "pid morreu dentro do timeout")
  assert.ok(checks >= 3, "poll re-checou até a morte")
})

test("waitPidsExit: timeout devolve os pids AINDA vivos (diagnóstico honesto)", async () => {
  const { waitPidsExit } = await imp(supMod)
  const pending = await waitPidsExit([444, 555], {
    isAlive: (p) => p === 555, // 444 morre já; 555 nunca morre
    timeoutMs: 50, intervalMs: 5,
  })
  assert.deepEqual(pending, [555], "só o pid preso volta como pendente")
})

// ═══════════════════════════════════════════════════════════════════════════
// A SONDA DE IDADE, e a distinção que eu tinha errado — RC2 Fase 3
//
// `ps -o etimes=` (segundos) é do procps do GNU/Linux; o `ps` do BSD/macOS não
// o tem — lá o campo é `etime`, formatado. Tentando só o primeiro, o macOS
// devolvia `null`.
//
// E `null` virava RECUSA: `identidadeDoContexto` chamava `identidadeObservada`
// com idade nula, que responde `confere: false`, e a regra
// `identidade_nao_confere` — que NÃO é por plataforma — disparava. Todo `stop`
// no Windows e no macOS terminava em `skipped_foreign`, com o processo VIVO.
// Medido no CI: os dois SOs, três shards.
//
// A distinção é a mesma que este PRD cobra em toda parte: não observar não é
// observar e divergir.
// ═══════════════════════════════════════════════════════════════════════════

const psFalso = (resposta) => (file, args) => {
  if (args[1] === "etimes=") {
    if (resposta.etimes === undefined) throw new Error("ps: illegal option -- etimes")
    return resposta.etimes
  }
  if (resposta.etime === undefined) throw new Error("ps: sem etime")
  return resposta.etime
}

test("LINUX: `etimes` em segundos é usado direto", async () => {
  const { idadeDoProcessoSeg } = await imp(supMod)
  assert.equal(idadeDoProcessoSeg(123, { platform: "linux", exec: psFalso({ etimes: "  4321\n" }) }), 4321)
})

test("macOS: sem `etimes`, cai no `etime` formatado e converte", async () => {
  const { idadeDoProcessoSeg } = await imp(supMod)
  const idade = (etime) => idadeDoProcessoSeg(123, { platform: "darwin", exec: psFalso({ etime }) })
  assert.equal(idade("01:30\n"), 90, "mm:ss")
  assert.equal(idade("02:03:04\n"), 7384, "hh:mm:ss")
  assert.equal(idade("1-00:00:10\n"), 86410, "dd-hh:mm:ss")
})

test("WINDOWS não é sondado — e a ausência é POR MEDIÇÃO, não por descuido", async () => {
  // `wmic` foi REMOVIDO do Windows 11 (ENOENT) e
  // `(Get-Process -Id N).StartTime` levou 10,5 SEGUNDOS numa única chamada.
  // Sondar ali tornaria todo `stop` inutilizável.
  const { idadeDoProcessoSeg } = await imp(supMod)
  let chamou = false
  const r = idadeDoProcessoSeg(123, { platform: "win32", exec: () => { chamou = true; return "1" } })
  assert.equal(r, null)
  assert.equal(chamou, false, "no Windows nem se tenta — o custo medido não compensa")
})

test("sonda ILEGÍVEL ou que falha devolve `null`, nunca um número inventado", async () => {
  const { idadeDoProcessoSeg } = await imp(supMod)
  for (const etime of ["lixo\n", "\n", "a:b\n"]) {
    assert.equal(idadeDoProcessoSeg(1, { platform: "darwin", exec: psFalso({ etime }) }), null, `etime ${JSON.stringify(etime)}`)
  }
  assert.equal(idadeDoProcessoSeg(1, { platform: "linux", exec: () => { throw new Error("ENOENT") } }), null)
})

test("NÃO OBSERVAR não é OBSERVAR E DIVERGIR: sonda nula NÃO vira `skipped_foreign`", async () => {
  // O defeito exato que o CI pegou. Com a sonda devolvendo `null`, o `stop`
  // precisa cair na regra POR PLATAFORMA — dispensada no Windows, exigida em
  // POSIX — e não na de identidade divergente.
  const { stopAll } = await imp(supMod)
  const svc = {
    name: "web", pid: 4321, pgid: 4321, startedAt: new Date(Date.now() - 30_000).toISOString(),
    command: "node x.js", runId: "r1", spawnedBy: MARCA_DO_SUPERVISOR,
  }
  const chamadas = []
  const r = stopAll([svc], {
    platform: "win32", runId: "r1", isAlive: () => false, force: true,
    exec: (f, a) => chamadas.push([f, ...a].join(" ")),
    getAgeSec: () => null,                       // a sonda não conseguiu observar
  })
  assert.equal(r[0].status, "stopped", `sonda nula virou ${r[0].status} — o processo ficaria vivo`)
  assert.equal(chamadas.length, 1, "o sinal precisa ter saído")
})

test("CONTROLE NEGATIVO: em POSIX, sonda nula CONTINUA recusando — lá o sinal alcança o grupo", async () => {
  const { stopAll } = await imp(supMod)
  const svc = {
    name: "web", pid: 4321, pgid: 4321, startedAt: new Date(Date.now() - 30_000).toISOString(),
    command: "node x.js", runId: "r1", spawnedBy: MARCA_DO_SUPERVISOR,
  }
  const r = stopAll([svc], {
    platform: "linux", runId: "r1", isAlive: () => true, kill: () => {}, getAgeSec: () => null,
  })
  assert.equal(r[0].status, "skipped_unverified", "sem observar, PID reutilizado passaria por dono")
})

test("A SONDA DE PRODUCAO OBSERVA NESTA MAQUINA -- medido, nao presumido", async (t) => {
  // O defeito que este teste impede de voltar: a camada de comando tinha uma
  // sonda POSIX propria que chamava `ps -o etimes=` e mais nada. `etimes` e do
  // procps do GNU/Linux; o `ps` do BSD -- macOS -- so tem `etime`. La a sonda
  // devolvia `null`, a porta nao observava identidade, o `stop` RECUSAVA o sinal
  // e o servico continuava servindo a porta.
  //
  // Os testes vizinhos usam um `ps` FALSO: provam a conversao, e nao poderiam
  // pegar isto, porque o `ps` falso sempre entende o que lhe perguntam. Este
  // aqui roda o `ps` REAL do runner contra um processo REAL (o proprio), e por
  // isso e o unico que responde "esta plataforma e sondavel?".
  //
  // Nao mede tempo nem depende de carga: so exige que a observacao ACONTECA.
  if (process.platform === "win32") {
    t.skip("no Windows a sonda e `procAgeWin` (Get-Process), coberta a parte -- ver o teste da ausencia POR MEDICAO")
    return
  }
  const { idadeDoProcessoSeg } = await imp(supMod)
  const idade = idadeDoProcessoSeg(process.pid, { platform: process.platform })
  assert.equal(typeof idade, "number",
    `a sonda de idade nao conseguiu observar o PROPRIO processo (pid ${process.pid}) neste `
    + `${process.platform}: devolveu ${JSON.stringify(idade)}. Sem observacao, a porta de `
    + "autorizacao recusa todo `stop` em POSIX e o servico sobrevive com a porta presa.")
  assert.ok(idade >= 0, `idade negativa (${idade}) nao e observacao valida`)
})

test("CONTROLE NEGATIVO: idade que DIVERGE continua sendo `skipped_foreign`", async () => {
  // O par do teste acima: observar e não bater é diagnóstico diferente de não
  // observar, e os dois precisam continuar distintos.
  const { stopAll } = await imp(supMod)
  const svc = {
    name: "web", pid: 4321, pgid: 4321, startedAt: new Date(Date.now() - 30_000).toISOString(),
    command: "node x.js", runId: "r1", spawnedBy: MARCA_DO_SUPERVISOR,
  }
  const r = stopAll([svc], {
    platform: "linux", runId: "r1", isAlive: () => true, kill: () => {}, getAgeSec: () => 99999,
  })
  assert.equal(r[0].status, "skipped_foreign")
})

// ─────────────────────────────────────────────────────────────────────────────
// LOTE A — os ramos que faltavam no supervisor
//
// A maior parte é LEITURA DEFENSIVA de duas fontes que o supervisor não
// controla: o manifesto que o usuário escreve e o state que ele lê do disco.
// Nenhuma delas é confiável por construção — manifesto tem campo omitido, state
// tem arquivo truncado — e cada fallback existe para que a omissão vire um
// default explícito em vez de `undefined` circulando pelo plano.
// ─────────────────────────────────────────────────────────────────────────────

const sup = () => imp(supMod)
const servicoBase = (extra = {}) => ({ name: "web", command: ["node", "server.js"], ...extra })

test("serviço SEM porta declarada é planejado com `port: null`, e nada é alocado", async () => {
  // Nem todo serviço escuta porta — um worker de fila não escuta nada. Alocar
  // por via das dúvidas ocuparia um recurso que ninguém pediu.
  let alocou = false
  const [plano] = await (await imp(supMod)).planStart({ services: [servicoBase()] }, {
    allocatePort: async () => { alocou = true; return 9999 },
  })
  assert.equal(plano.port, null, "sem `port` no manifesto, o plano não inventa uma")
  assert.equal(alocou, false, "e o alocador NUNCA é chamado")
})

test("porta com `autoAllocate: false` usa a PREFERIDA, sem consultar o alocador", async () => {
  let alocou = false
  const [plano] = await (await imp(supMod)).planStart({
    services: [servicoBase({ port: { preferred: 3000, env: "PORT", autoAllocate: false } })],
  }, { allocatePort: async () => { alocou = true; return 4000 } })

  assert.equal(plano.port, 3000, "sem auto-alocação, a preferida é a escolhida")
  assert.equal(plano.env.PORT, "3000", "e ela chega ao processo pela variável declarada")
  assert.equal(alocou, false, "o alocador não entra quando a escolha já foi feita")
})

test("porta com `autoAllocate: true` consulta o alocador — o par do teste acima", async () => {
  const [plano] = await (await imp(supMod)).planStart({
    services: [servicoBase({ port: { preferred: 3000, env: "PORT", autoAllocate: true } })],
  }, { allocatePort: async (preferida) => preferida + 7 })
  assert.equal(plano.port, 3007, "com auto-alocação, quem decide é o alocador")
})

test("serviço SEM `cwd` é planejado na raiz do projeto, não em `undefined`", async () => {
  const [semCwd] = await (await imp(supMod)).planStart({ services: [servicoBase()] }, {})
  assert.equal(semCwd.cwd, ".", "`cwd` ausente vira a raiz — nunca `undefined`")

  const [comCwd] = await (await imp(supMod)).planStart({ services: [servicoBase({ cwd: "apps/api" })] }, {})
  assert.equal(comCwd.cwd, "apps/api", "e o declarado é preservado")
})

test("manifesto SEM `services` planeja NADA — e não estoura", async () => {
  // Manifesto pela metade é estado real: alguém comentou a seção, ou o arquivo
  // foi truncado. Planejar zero serviços é a resposta honesta.
  for (const manifesto of [{}, { services: undefined }, { services: [] }]) {
    assert.deepEqual(await (await imp(supMod)).planStart(manifesto, {}), [],
      `${JSON.stringify(manifesto)} deveria planejar zero serviços`)
  }
})

test("a fonte de segredos cai de `envSource` para `env`, e daí para VAZIO", async () => {
  // A ordem é a allowlist: `envSource` é a fonte explícita; `env` é o
  // compatível; e o default é VAZIO, nunca `process.env` inteiro — despejar o
  // ambiente do pai no filho é como um segredo não declarado vaza.
  const servico = servicoBase({ secretRefs: ["TOKEN"] })

  const [comSource] = await (await imp(supMod)).planStart({ services: [servico] }, { envSource: { TOKEN: "do-source" } })
  assert.equal(comSource.env.TOKEN, "do-source")

  const [comEnv] = await (await imp(supMod)).planStart({ services: [servico] }, { env: { TOKEN: "do-env" } })
  assert.equal(comEnv.env.TOKEN, "do-env", "sem `envSource`, `env` é a fonte")

  const [semNada] = await (await imp(supMod)).planStart({ services: [servico] }, {})
  assert.equal(semNada.env.TOKEN, undefined, "sem fonte declarada, o segredo NÃO chega ao processo")
})

test("MUTAÇÃO: o default da fonte é VAZIO — `process.env` inteiro vazaria segredo não declarado", async () => {
  // O mutante: trocar `opts.envSource || opts.env || {}` por
  // `... || process.env`. Todo segredo do ambiente do pai chegaria ao filho sem
  // ninguém declarar, e a allowlist de `secretRefs` viraria decoração.
  const base = (await sup()).safeBaseEnv({})
  for (const proibida of ["AWS_SECRET_ACCESS_KEY", "NPM_TOKEN", "GITHUB_TOKEN"]) {
    assert.equal(base[proibida], undefined, `\`${proibida}\` não pode aparecer num env base vazio`)
  }
})

// ── Classificação do resultado de um kill ──────────────────────────────────

/**
 * O STATUS VEM DA PROBE, NÃO DO CÓDIGO DE SAÍDA.
 *
 * O `taskkill` do Windows mente sobre PID já morto, e um `kill` POSIX pode
 * falhar por permissão sem que o processo tenha sobrevivido. Por isso a
 * autoridade é a observação de liveness DEPOIS da tentativa — e o erro só
 * decide entre os casos em que o processo continua vivo.
 *
 * CLASSIFICAÇÃO: caminho válido com consequência de segurança (o status errado
 * faria o `stop` reportar sucesso com o processo de pé).
 */
test("kill classificado: morto é `stopped` ou `already_gone`; vivo distingue o motivo", async () => {
  assert.equal((await sup()).classifyKillResult({ aliveAfter: false }), "stopped",
    "morreu e não houve erro: encerrado")
  assert.equal((await sup()).classifyKillResult({ aliveAfter: false, error: new Error("qualquer") }), "already_gone",
    "morreu APESAR do erro: já não estava lá — e isso não é falha")

  assert.equal((await sup()).classifyKillResult({ aliveAfter: true }), "still_alive",
    "vivo e sem erro: o sinal saiu e não bastou")
  assert.equal((await sup()).classifyKillResult({ aliveAfter: true, error: new Error("boom") }), "signal_failed",
    "vivo COM erro: o sinal nem chegou")

  const negado = Object.assign(new Error("EPERM"), { code: "EPERM" })
  assert.equal((await sup()).classifyKillResult({ aliveAfter: true, error: negado }), "access_denied",
    "permissão negada tem status PRÓPRIO — manda investigar privilégio, não o produto")
})

test("MUTAÇÃO: `access_denied` não pode virar `signal_failed` — são diagnósticos diferentes", async () => {
  // O mutante: apagar a linha do `isAccessDeniedError`. Os dois casos passariam
  // a dizer "signal_failed", e quem lesse investigaria o processo quando o
  // problema é permissão de quem chamou.
  const negado = Object.assign(new Error("EACCES"), { code: "EACCES" })
  const outro = Object.assign(new Error("ESRCH"), { code: "ESRCH" })
  assert.notEqual(
    (await sup()).classifyKillResult({ aliveAfter: true, error: negado }),
    (await sup()).classifyKillResult({ aliveAfter: true, error: outro }),
    "permissão negada e falha de sinal precisam continuar distintos",
  )
})

// ── O que o `stop` faz com registro incompleto ─────────────────────────────

/**
 * `spawning` SEM PID É ÓRFÃO POSSÍVEL, e a distinção salva o rastro.
 *
 * `spawning` sem pid significa que o `dev` tentou o spawn e não voltou para
 * dizer o desfecho — o Manager morreu no meio. Pode não haver processo nenhum, e
 * pode haver um vivo que ninguém consegue nomear.
 *
 * Tratar como `no_pid` (resolvido) faria o `stop` limpar o state e apagar o
 * ÚNICO rastro de um processo que talvez exista: trocaria um órfão CONHECIDO por
 * um órfão INVISÍVEL. Não matamos o que não conseguimos identificar, e também
 * não fingimos que não existe.
 *
 * CLASSIFICAÇÃO: recusa de segurança.
 */
test("registro `spawning` sem pid vira `possible_orphan` e PRESERVA o rastro", async () => {
  const { stopAll, stopOutcome } = await sup()
  const orfao = { name: "web", status: "spawning", command: "node server.js", log: "/tmp/web.log" }

  const [r] = stopAll([orfao], { platform: "linux", runId: RUN_ID_DO_TESTE })
  assert.equal(r.status, "possible_orphan", "sem pid mas com spawn tentado, o órfão é POSSÍVEL")
  assert.equal(r.command, "node server.js", "o comando fica, para a pessoa poder procurar o processo")
  assert.equal(r.log, "/tmp/web.log", "o log também — é por onde se descobre o que ele fez")

  const desfecho = stopOutcome([r], [])
  assert.equal(desfecho.clearable, false, "state com órfão possível NÃO pode ser limpo")
  assert.equal(desfecho.exitCode, 1, "e o `stop` sai 1 — silêncio aqui seria perder o rastro")
})

test("registro sem pid e SEM `spawning` é `no_pid` — resolvido, e o state pode sair", async () => {
  // O par: quando não houve tentativa de spawn, não há processo a temer.
  const { stopAll, stopOutcome } = await sup()
  const [r] = stopAll([{ name: "web", status: "stopped" }], { platform: "linux", runId: RUN_ID_DO_TESTE })
  assert.equal(r.status, "no_pid")
  assert.equal(stopOutcome([r], []).clearable, true, "sem processo possível, limpar é seguro")
})

test("MUTAÇÃO: `possible_orphan` que virasse `no_pid` apagaria o rastro do processo", async () => {
  // O mutante: devolver `no_pid` também para `spawning`. O `stop` sairia 0, o
  // state seria limpo, e um processo possivelmente vivo perderia o único
  // registro que o nomeava.
  const { stopAll, stopOutcome } = await sup()
  const ctx = { platform: "linux", runId: RUN_ID_DO_TESTE }
  const spawning = stopAll([{ name: "web", status: "spawning" }], ctx)[0]
  const parado = stopAll([{ name: "web", status: "stopped" }], ctx)[0]

  assert.notEqual(spawning.status, parado.status,
    "os dois precisam continuar DISTINTOS — senão o rastro some junto com o state")
  assert.notEqual(stopOutcome([spawning], []).clearable, stopOutcome([parado], []).clearable)
})

// ── Ownership: sem sonda, a decisão muda ───────────────────────────────────

/**
 * SEM SONDA DE IDADE, O CAMINHO LEGADO PROSSEGUE — e a porta nova é quem recusa.
 *
 * `ownershipVerdict` é a verificação ANTIGA (PRD45), e ela devolve
 * `no_age_probe` quando ninguém observou: prosseguir era o comportamento
 * histórico. Quem recusa hoje é `autorizacaoDeSinal`, e é por isso que os dois
 * coexistem — o legado não decide sozinho.
 *
 * O teste afirma os dois lados para que a mudança de um seja visível.
 *
 * CLASSIFICAÇÃO: caminho válido (compatibilidade), com a recusa real medida à parte.
 */
test("sem sonda de idade: o veredito legado prossegue, e a porta nova RECUSA em POSIX", async () => {
  const { ownershipVerdict, stopAll } = await sup()

  const legado = ownershipVerdict(svcProvado("web", 4321), null)
  assert.equal(legado.ours, true, "o legado prossegue com idade ilegível")
  assert.equal(legado.verified, false, "mas NUNCA afirma que verificou")
  assert.equal(legado.reason, "unverified_age")

  // e a porta de autorização, que é quem manda hoje:
  const [r] = stopAll([svcProvado("web", 4321)], {
    platform: "linux", runId: RUN_ID_DO_TESTE, isAlive: () => true, kill: () => {},
    getAgeSec: () => null,
  })
  assert.equal(r.status, "skipped_unverified",
    "em POSIX, não observar não é observar e bater — o sinal não sai")
})

test("registro SEM `startedAt` é `unverified_baseline` — e o status diz isso", async () => {
  // Sem baseline não há o que comparar, e a mensagem precisa distinguir "não
  // consegui observar" de "observei e não bate": mandam investigar coisas
  // diferentes.
  const { ownershipVerdict } = await sup()
  const v = ownershipVerdict({ name: "web", pid: 4321 }, 30)
  assert.equal(v.ours, false, "sem baseline, fail-closed")
  assert.equal(v.reason, "unverified_baseline")

  const foreign = ownershipVerdict(svcProvado("web", 4321), 99999)
  assert.equal(foreign.reason, "foreign", "observado e divergente é OUTRO diagnóstico")
  assert.notEqual(v.reason, foreign.reason)
})

// ── Reconciliação por liveness ─────────────────────────────────────────────

/**
 * A AUTORIDADE FINAL É A LIVENESS PÓS-ESPERA.
 *
 * `taskkill /F` é assíncrono no Windows: o kill retorna sem erro e a probe
 * imediata ainda vê o processo. Isso é `still_alive`, e é uma RACE, não uma
 * falha — se o pid morreu durante a espera, o status vira `stopped`, com
 * `reconciledFrom` preservado para o diagnóstico não mentir sobre o caminho.
 *
 * O que NÃO se reconcilia é deliberado: `access_denied` e `signal_failed` são
 * anomalias de permissão e erro, e `skipped_*` é decisão de não-tocar. Nenhum
 * deles vira sucesso só porque o processo morreu sozinho depois.
 *
 * CLASSIFICAÇÃO: caminho válido com consequência de segurança.
 */
test("`still_alive` cujo pid morreu na espera vira `stopped`, com o caminho registrado", async () => {
  const { stopOutcome } = await sup()
  const d = stopOutcome([{ name: "web", pid: 111, status: "still_alive" }], [])

  assert.equal(d.results[0].status, "stopped", "morreu durante a espera: encerrado")
  assert.equal(d.results[0].reconciledFrom, "still_alive", "e o caminho fica no registro")
  assert.equal(d.clearable, true, "sem pendência, o state pode sair")
})

test("`still_alive` cujo pid CONTINUA vivo não é reconciliado", async () => {
  const { stopOutcome } = await sup()
  const d = stopOutcome([{ name: "web", pid: 111, status: "still_alive" }], [111])
  assert.equal(d.results[0].status, "still_alive", "vivo é vivo")
  assert.equal(d.clearable, false)
  assert.deepEqual(d.stillAlive, [111])
})

test("CONTROLE NEGATIVO: `access_denied` e `skipped_*` NÃO são reconciliados", async () => {
  // A assimetria é o contrato: só a race pura vira sucesso. Reconciliar uma
  // anomalia de permissão faria o `stop` reportar êxito onde houve recusa do SO.
  const { stopOutcome } = await sup()
  for (const status of ["access_denied", "signal_failed", "skipped_unverified", "skipped_foreign"]) {
    const d = stopOutcome([{ name: "web", pid: 111, status }], [])
    assert.equal(d.results[0].status, status, `${status} não pode virar \`stopped\``)
    assert.equal(d.clearable, false, `${status} precisa continuar preservando o state`)
  }
})

test("`stopOutcome` e `stopAll` sobrevivem a entrada AUSENTE — lista vazia, não estouro", async () => {
  // State ausente é estado real: o arquivo pode ter sido apagado entre o `dev` e
  // o `stop`. A resposta é "nada a parar", nunca um erro de leitura.
  const { stopAll, stopOutcome } = await sup()
  assert.deepEqual(stopAll(null, { platform: "linux" }), [])
  assert.deepEqual(stopAll(undefined, { platform: "linux" }), [])

  const vazio = stopOutcome(null, null)
  assert.equal(vazio.clearable, true, "sem resultado nenhum, não há pendência")
  assert.deepEqual(vazio.stillAlive, [])
  assert.deepEqual(vazio.results, [])
})

test("`waitPidsExit` com lista AUSENTE devolve vazio sem esperar", async () => {
  const { waitPidsExit } = await sup()
  for (const pids of [null, undefined, []]) {
    assert.deepEqual(await waitPidsExit(pids, { isAlive: () => true, timeoutMs: 50 }), [],
      `${JSON.stringify(pids)} não tem o que esperar`)
  }
})

// ── O alvo do sinal muda com a plataforma ──────────────────────────────────

/**
 * EM POSIX O ALVO É O GRUPO (`-pid`); NO WINDOWS É O PROCESSO.
 *
 * `kill(-pid)` atinge o GRUPO inteiro — é o que encerra a árvore de um serviço
 * que spawnou filhos. No Windows o `kill` do Node traduz tudo para
 * `TerminateProcess`, e não existe grupo a alcançar por essa via; quem quer a
 * árvore lá precisa do `taskkill /T` via `exec`.
 *
 * O sinal negativo em quem não tem grupo seria um pid inválido; o positivo em
 * POSIX deixaria os filhos órfãos. O alvo errado falha nos dois sentidos.
 *
 * CLASSIFICAÇÃO: condição de SO, exercitada por adapter injetável — o teste roda
 * igual em qualquer máquina.
 */
test("o alvo do sinal é o GRUPO em POSIX e o PROCESSO no Windows", async () => {
  const { stopAll } = await sup()
  const alvos = []
  const ctx = (platform) => ({
    platform, runId: RUN_ID_DO_TESTE, isAlive: () => false,
    kill: (pid, sig) => alvos.push({ platform, pid, sig }),
    getAgeSec: () => 30,
  })

  stopAll([svcProvado("web", 4321)], ctx("linux"))
  stopAll([svcProvado("web", 4321)], ctx("win32"))

  const posix = alvos.find((a) => a.platform === "linux")
  const win = alvos.find((a) => a.platform === "win32")

  assert.equal(posix.pid, -4321, "POSIX: o alvo é o GRUPO — senão os filhos ficam órfãos")
  assert.equal(win.pid, 4321, "Windows: o alvo é o processo — `-pid` seria pid inválido")
  assert.notEqual(posix.pid, win.pid, "se os dois fossem iguais, um dos dois estaria errado")
})

test("a fase decide o SINAL: graciosa manda SIGTERM, forçada manda SIGKILL", async () => {
  const { stopAll } = await sup()
  const sinais = []
  const base = {
    platform: "linux", runId: RUN_ID_DO_TESTE, isAlive: () => false,
    kill: (pid, sig) => sinais.push(sig), getAgeSec: () => 30,
  }
  stopAll([svcProvado("web", 4321)], { ...base, force: false })
  stopAll([svcProvado("web", 4321)], { ...base, force: true })
  assert.deepEqual(sinais, ["SIGTERM", "SIGKILL"],
    "sem a distinção, não existe encerramento gracioso — só execução")
})

// ── A identidade pode ser INJETADA, e é o que torna a porta testável ───────

test("`identidade` injetada substitui a observação derivada da sonda", async () => {
  // O parâmetro existe para o teste não precisar de um processo real com a idade
  // certa. Injetar é observar — o que não pode é a porta aceitar SEM observação.
  const { stopAll } = await sup()
  const chamadas = []

  const [ok] = stopAll([svcProvado("web", 4321)], {
    platform: "linux", runId: RUN_ID_DO_TESTE, isAlive: () => false,
    kill: (pid) => chamadas.push(pid),
    identidade: () => ({ confere: true, motivo: null }),
  })
  assert.equal(ok.status, "stopped", "identidade que confere autoriza o sinal")
  assert.deepEqual(chamadas, [-4321])

  const [recusado] = stopAll([svcProvado("web", 4321)], {
    platform: "linux", runId: RUN_ID_DO_TESTE, isAlive: () => true, kill: () => {},
    identidade: () => ({ confere: false, motivo: "idade não bate" }),
  })
  assert.equal(recusado.status, "skipped_foreign", "identidade que diverge recusa")
  assert.match(recusado.detail, /idade não bate/, "e o motivo observado chega ao diagnóstico")
})

test("cada regra de recusa tem status PRÓPRIO, e o desconhecido cai em `skipped_unproven`", async () => {
  // Os consumidores já liam `skipped_foreign` e `skipped_unverified` como coisas
  // diferentes — o primeiro diz "o processo vivo é de outro", o segundo "ninguém
  // observou". Colapsar os dois num genérico apagaria a distinção. Regra NOVA,
  // sem status mapeado, cai no genérico em vez de virar `undefined`.
  const { stopAll } = await sup()
  const ctx = { platform: "linux", runId: RUN_ID_DO_TESTE, isAlive: () => true, kill: () => {} }

  // `spawnedBy` ausente → `nao_criado_pelo_supervisor`, que não está no mapa
  const semMarca = { ...svcProvado("web", 4321), spawnedBy: undefined }
  const [r] = stopAll([semMarca], { ...ctx, identidade: () => ({ confere: true, motivo: null }) })
  assert.equal(r.status, "skipped_unproven", "regra sem status mapeado cai no genérico")
  assert.ok(r.rule, "e a regra que disparou vem junto, para o diagnóstico não ficar mudo")
  assert.notEqual(r.status, undefined)
})

// ── A sonda de idade do BSD ────────────────────────────────────────────────

test("`etime` do BSD é convertido em segundos nos quatro formatos", async () => {
  const { idadeDoProcessoSeg } = await sup()
  const psQueSoTemEtime = (saida) => (file, args) => {
    if (args[1] === "etimes=") throw new Error("ps: illegal option -- etimes")
    return saida
  }
  const idade = (etime) => idadeDoProcessoSeg(123, { platform: "darwin", exec: psQueSoTemEtime(etime) })

  assert.equal(idade("45\n"), 45, "só segundos")
  assert.equal(idade("01:30\n"), 90, "mm:ss")
  assert.equal(idade("02:03:04\n"), 7384, "hh:mm:ss")
  assert.equal(idade("2-03:04:05\n"), 183845, "dd-hh:mm:ss — o dia vem por hífen")
})

test("`etime` ILEGÍVEL vira `null`, nunca um número inventado", async () => {
  // `NaN` aqui seria lido pela porta como "não observado" e recusaria o sinal —
  // que é o comportamento certo. O que não pode é virar um número plausível.
  const { idadeDoProcessoSeg } = await sup()
  const ps = (saida) => (file, args) => {
    if (args[1] === "etimes=") throw new Error("sem etimes")
    return saida
  }
  for (const lixo of ["", "  \n", "a:b\n", "xx\n", ":::\n"]) {
    assert.equal(idadeDoProcessoSeg(1, { platform: "darwin", exec: ps(lixo) }), null,
      `etime ${JSON.stringify(lixo)} deveria ser ilegível`)
  }
})

// ── Leitura e limpeza de state ─────────────────────────────────────────────

test("state com JSON CORROMPIDO é ignorado, e os válidos continuam sendo lidos", async (t) => {
  // Arquivo truncado no meio da escrita é estado real. Derrubar a leitura
  // inteira por causa de um arquivo perderia os OUTROS serviços — e o `stop`
  // deixaria vivos os processos que ainda tinham registro bom.
  const { writeServiceState, readAllState, runtimeDir } = await sup()
  const dir = await mkdtemp(path.join(tmpdir(), "gstack-state-"))
  t.after(() => rm(dir, { recursive: true, force: true }).catch(() => {}))

  writeServiceState(dir, "bom", { name: "bom", pid: 111, status: "running" })
  const { writeFileSync } = await import("node:fs")
  writeFileSync(path.join(runtimeDir(dir), "quebrado.json"), "{ isto nao e json")

  const lidos = readAllState(dir)
  assert.equal(lidos.length, 1, "o corrompido é descartado, o bom sobrevive")
  assert.equal(lidos[0].name, "bom")
})

test("`clearState` de diretório inexistente é silencioso — limpar o que não existe não é erro", async () => {
  const { clearState } = await sup()
  const inexistente = path.join(tmpdir(), `gstack-nao-existe-${Date.now()}`)
  assert.doesNotThrow(() => clearState(inexistente))
})

test("`readAllState` de projeto SEM runtime devolve lista vazia", async () => {
  const { readAllState } = await sup()
  assert.deepEqual(readAllState(path.join(tmpdir(), `gstack-vazio-${Date.now()}`)), [])
})

// ── A escada de encerramento ───────────────────────────────────────────────

test("a escada com state AUSENTE não estoura e não escala nada", async () => {
  const { stopAllPhased } = await sup()
  for (const state of [null, undefined, []]) {
    const r = await stopAllPhased(state, { platform: "linux", runId: RUN_ID_DO_TESTE })
    assert.deepEqual(r.results, [], `${JSON.stringify(state)}: nada a parar`)
    assert.deepEqual(r.escalated, [], "e nada a escalar")
  }
})

// ── O overlay de roteamento do Headroom ────────────────────────────────────

/**
 * ROTEAR É OPT-IN, E O PADRÃO É NÃO ROTEAR.
 *
 * O overlay do Headroom só entra com `routing.enabled` — e mesmo então, só
 * depois de PROVA de tráfego pelo proxy. Sem prova, o env do filho fica
 * INTOCADO e o `dev` roda sem routing: é fail-safe, porque um filho apontado
 * para um proxy que não responde não fala com ninguém.
 *
 * Os defaults de `routingArgs` (`cwd`, `mode`, `env`) existem para que um
 * chamador que só diz `enabled: true` receba o comportamento de produção em vez
 * de `undefined` chegando ao módulo de política.
 *
 * CLASSIFICAÇÃO: caminho válido com consequência de segurança (env do filho).
 */
test("sem `routing`, o env do filho não ganha overlay nenhum", async () => {
  const { planStart } = await sup()
  const [plano] = await planStart({ services: [servicoBase()] }, {})
  for (const chave of Object.keys(plano.env)) {
    assert.doesNotMatch(chave, /^(HTTP_PROXY|HTTPS_PROXY|ANTHROPIC_BASE_URL)$/i,
      `\`${chave}\` não pode aparecer sem routing pedido`)
  }
})

test("`routing.enabled` com proxy PROVADO aplica o overlay ao env do FILHO", async () => {
  // `start`, `status` e `probe` são injetados — o teste não sobe proxy nenhum, e
  // é essa injeção que torna o caminho exercitável sem rede.
  const { planStart } = await sup()
  const [plano] = await planStart({ services: [servicoBase()] }, {
    routing: {
      enabled: true, mode: "full", env: { GSTACK_MODE: "full" }, cwd: process.cwd(),
      status: async () => ({ state: "running", host: "127.0.0.1", port: 4599 }),
      start: async () => ({ ready: true, port: 4599 }),
      probe: async () => ({ ok: true }),
    },
  })
  const chaves = Object.keys(plano.env)
  assert.ok(chaves.some((k) => /PROXY|BASE_URL|ANTHROPIC/i.test(k)),
    `o overlay precisa chegar ao env do filho — recebi ${JSON.stringify(chaves)}`)
})

test("`routing` com defaults implícitos usa `cwd`, `mode` e `env` do processo", async () => {
  // Um chamador que só diz `enabled: true` precisa receber o comportamento de
  // PRODUÇÃO — `cwd` do processo, modo `full`, `process.env` — e não `undefined`
  // chegando ao módulo de política, onde viraria "não roteado" por engano.
  const { planStart } = await sup()
  const vistos = []
  await planStart({ services: [servicoBase()] }, {
    routing: {
      enabled: true,
      status: async (a) => { vistos.push(a); return { state: "running", port: 4599 } },
      start: async () => ({ ready: true, port: 4599 }),
      probe: async () => ({ ok: true }),
    },
  })
  assert.ok(vistos.length > 0, "a política precisa ter sido consultada")
  assert.equal(typeof vistos[0].cwd, "string", "`cwd` cai no do processo, nunca `undefined`")
})

test("`routing.enabled` SEM prova de tráfego deixa o env INTOCADO — fail-safe", async () => {
  const { planStart } = await sup()
  const semProva = await planStart({ services: [servicoBase()] }, {
    routing: {
      enabled: true, mode: "full", env: { GSTACK_MODE: "full" },
      start: async () => ({ ok: false }),
      status: async () => ({ up: false }),
      probe: async () => ({ ok: false, reason: "sem tráfego" }),
    },
  })
  const [plano] = semProva
  for (const chave of Object.keys(plano.env)) {
    assert.doesNotMatch(chave, /^(HTTP_PROXY|HTTPS_PROXY)$/i,
      "sem prova de tráfego, o filho não pode ser apontado para o proxy")
  }
})

test("`routing` presente mas DESABILITADO curto-circuita antes de qualquer efeito", async () => {
  // O controle: `enabled: false` não pode chamar `start` nem `status`. Subir
  // proxy para depois não usar seria efeito colateral não pedido.
  const { planStart } = await sup()
  let tocou = false
  await planStart({ services: [servicoBase()] }, {
    routing: {
      enabled: false,
      start: async () => { tocou = true; return { ok: true } },
      status: async () => { tocou = true; return { up: true } },
    },
  })
  assert.equal(tocou, false, "desabilitado não sobe nada")
})

test("sem sonda INJETADA, o `stop` usa a sonda REAL do sistema", async () => {
  // O caminho de PRODUÇÃO: ninguém injeta `getAgeSec`, e o supervisor cai na
  // sonda real. O veredito depende da plataforma — no Windows ela devolve `null`
  // por decisão medida (sondar lá custou 10,5s por chamada), em POSIX ela lê o
  // `ps`. Em qualquer caso o `stop` precisa DECIDIR, nunca estourar.
  const { stopAll } = await sup()
  const [r] = stopAll([svcProvado("web", 4321)], {
    platform: process.platform, runId: RUN_ID_DO_TESTE, isAlive: () => false, kill: () => {},
  })
  assert.ok(typeof r.status === "string" && r.status.length > 0,
    "a sonda real precisa produzir um veredito legível")
  assert.ok(["stopped", "already_gone", "skipped_unverified", "skipped_foreign", "skipped_unproven"].includes(r.status),
    `status fora do vocabulário: ${r.status}`)
})

test("sem `platform` declarada, a sonda real usa a plataforma do processo", async () => {
  // O caminho mais implícito de todos: nem sonda nem plataforma injetadas. A
  // decisão precisa sair da máquina real — assumir um SO fixo faria o `stop`
  // aplicar a regra de grupo errada, que é o pior desfecho para um portão.
  const { stopAll } = await sup()
  const [r] = stopAll([svcProvado("web", 4321)], {
    runId: RUN_ID_DO_TESTE, isAlive: () => false, kill: () => {},
  })
  assert.ok(typeof r.status === "string" && r.status.length > 0)
})

test("`clearState` com caminho INVÁLIDO é silencioso — limpar não pode derrubar o `stop`", async () => {
  // `clearState` roda no fim do `stop`, depois de o trabalho já ter sido feito.
  // Estourar ali transformaria um encerramento bem-sucedido em falha, e a pessoa
  // investigaria o serviço quando o problema é o diretório temporário.
  //
  // A limpeza é BEST-EFFORT de propósito; o que não pode sumir é o resíduo, e
  // ele continua no disco para quem quiser auditar.
  const { clearState } = await sup()
  for (const invalido of ["x y", 42, null, {}]) {
    assert.doesNotThrow(() => clearState(invalido),
      `clearState(${JSON.stringify(invalido)}) não pode escapar`)
  }
})

test("a escada NÃO escala quando a fase graciosa já matou tudo", async () => {
  // O contrato do §2.1: a fase forçada é FALLBACK, e só vê quem sobreviveu.
  // Escalar sem necessidade reenviaria kill para pid já morto — e, pior, poderia
  // atingir um PID REUSADO no intervalo entre as fases.
  const { stopAllPhased } = await sup()
  const matou = []
  const r = await stopAllPhased([svcProvado("web", 4321)], {
    platform: "linux", runId: RUN_ID_DO_TESTE,
    isAlive: () => false, kill: (pid, sig) => matou.push(sig),
    getAgeSec: () => 30, sleep: async () => {},
  })
  assert.deepEqual(r.escalated, [], "ninguém sobreviveu — nada a escalar")
  assert.deepEqual(r.stillAlive, [])
  assert.deepEqual(matou, ["SIGTERM"], "só a fase graciosa mandou sinal")
  assert.equal(r.results[0].phase, "graceful")
})

test("a escada ESCALA quem sobrevive ao SIGTERM, e só ele entra na fase forçada", async () => {
  // O §2.1 exige as DUAS fases nesta ordem: gracioso bounded, e a árvore como
  // FALLBACK. Este é o caminho que prova a segunda metade.
  //
  // Dois serviços: um morre no SIGTERM, o outro resiste. Só o teimoso pode
  // receber SIGKILL — reenviar para quem já morreu produziria `already_gone`
  // espúrio e, pior, poderia atingir um PID REUSADO, porque o intervalo entre as
  // fases é justamente quando o SO recicla um pid liberado.
  const { stopAllPhased } = await sup()
  const sinais = []
  const teimoso = 4321
  const obediente = 5555
  let faseForcada = false

  const r = await stopAllPhased(
    [svcProvado("teimoso", teimoso), svcProvado("obediente", obediente)],
    {
      platform: "linux", runId: RUN_ID_DO_TESTE, getAgeSec: () => 30, sleep: async () => {},
      kill: (pid, sig) => {
        sinais.push({ pid, sig })
        if (sig === "SIGKILL") faseForcada = true
      },
      // o teimoso só morre DEPOIS do SIGKILL
      isAlive: (pid) => pid === teimoso && !faseForcada,
    },
  )

  assert.deepEqual(r.escalated, [teimoso], "só quem sobreviveu ao SIGTERM escala")
  assert.deepEqual(r.stillAlive, [], "e depois do SIGKILL ele morre")

  const kills = sinais.filter((x) => x.sig === "SIGKILL").map((x) => x.pid)
  assert.deepEqual(kills, [-teimoso], "o SIGKILL vai SÓ para o teimoso, e para o GRUPO dele")
  assert.ok(!kills.includes(-obediente),
    "quem já morreu não pode receber sinal de novo — o pid pode ter sido reciclado")

  const doTeimoso = r.results.find((x) => x.name === "teimoso")
  assert.equal(doTeimoso.phase, "force", "o registro diz por qual fase ele foi resolvido")
})
