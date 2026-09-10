import { spawn, execFileSync } from "child_process"
import { openSync, closeSync, readSync, statSync, mkdirSync, existsSync, readFileSync } from "fs"
import { join } from "path"
import { loadRuntimeManifest, validateManifestForVersion, manifestExecutionScope } from "../runtime/manifest.js"
import { evaluateManifestExec, evaluateManifestExecForProject, manifestTrustDigest, writeTrustedDigest } from "../runtime/exec-policy.js"
import { classifyWorkspace } from "../runtime/workspace.js"
import { routeDefaultOn } from "../tools/headroom-policy.js"
import { readProjectMarker } from "../project/identity.js"
import {
  planStart, stopAll, stopAllPhased, stopOutcome, pollReadiness, killTreeCommand, isAlive, waitPidsExit,
  writeServiceState, readAllState, clearState, logsDir, idadeDoProcessoSeg,
} from "../runtime/supervisor.js"
import { resolveSecrets } from "../secrets/broker.js"
import { section, success, warn, error, info } from "../cli/index.js"
import { MARCA_DO_SUPERVISOR } from "../runtime/signal-authorization.js"
import { createHash } from "crypto"

/** GET HTTP simples com timeout (readiness). Usa o fetch global (Node >= 18). */
async function httpGet(url, timeoutMs = 3000) {
  const ctrl = new AbortController()
  const t = setTimeout(() => ctrl.abort(), timeoutMs)
  try {
    const res = await fetch(url, { signal: ctrl.signal })
    return { status: res.status }
  } finally { clearTimeout(t) }
}

function openUrl(url) {
  try {
    if (process.platform === "win32") execFileSync("cmd.exe", ["/c", "start", "", url], { stdio: "ignore" })
    else if (process.platform === "darwin") execFileSync("open", [url], { stdio: "ignore" })
    else execFileSync("xdg-open", [url], { stdio: "ignore" })
    return true
  } catch { return false }
}

// Sem manifest: diagnóstico acionável pelo workspace classifier (PRD28 28.0) —
// explica O QUE o diretório é e a trilha GStack correta. NUNCA sugere npm cru
// (o bug real: usuário leigo instalou pacotes soltos no home p/ "consertar").
function explainNoManifest(cwd, json = false) {
  const ws = classifyWorkspace(cwd)
  // PRD51 DOD.13 — este caminho degradado imprimia orientação HUMANA mesmo sob `--json`,
  // quebrando o contrato para todo consumidor de máquina (script/agente recebia texto).
  // A varredura de contrato (`meta/json-contract.js`) achou. A degradação continua tão
  // honesta quanto antes — só passa a caber dentro do JSON.
  if (json) {
    process.stdout.write(JSON.stringify({
      status: "no_runtime",
      workspace: ws.state,
      description: ws.description,
      actions: ws.actions,
    }) + "\n")
    return
  }
  warn(`Sem runtime executável aqui — ${ws.description}.`)
  if (ws.state === "node_app") {
    const scripts = ws.signals.scripts
    info(scripts.length ? `  Este app tem scripts próprios (${scripts.join(", ")}), mas não é um runtime GStack.` : "  Este package.json não tem script de dev.")
  }
  info("  O que fazer:")
  ws.actions.forEach((a) => info(`    • ${a}`))
}
// PRD45 S45.2 (P1.2): antes de spawnar qualquer coisa, o manifest passa pela policy de
// execução. Um repo clonado com `node -e`/`cwd:../..` é BLOQUEADO fail-closed; um binário fora
// da allowlist pede trust do digest exato (`gstack_vibehard dev --trust`).
function enforceExecPolicy(m, cwd) {
  const verdict = evaluateManifestExecForProject(m, cwd)
  if (verdict.ok) return true
  error("Runtime manifest REPROVADO pela policy de execução (P1.2) — nada foi executado.")
  for (const v of verdict.violations) warn(`  ✗ ${v.at}: ${v.reason}`)
  if (verdict.needsTrust) {
    warn("  Este manifest usa binário fora da allowlist. Se você CONFIA neste repositório,")
    warn(`  aprove ESTE conteúdo com: gstack_vibehard dev --trust  (digest ${verdict.digest.slice(0, 12)}…)`)
  }
  return false
}
// PRD51 S51.9.1 — o `dev` chamava `validateRuntimeManifest` (v2) sem saber que
// o v3 existia: um manifest v3 legítimo era reprovado por "schemaVersion deve
// ser 2". Agora a validação despacha por versão, e o escopo REAL de execução é
// dito em voz alta — os campos de projeto do v3 são preservados mas o supervisor
// executa só `services`.
function announceExecutionScope(m) {
  const scope = manifestExecutionScope(m)
  if (!scope.declaredNotExecuted.length) return
  warn(`  manifest v${scope.schemaVersion}: ${scope.declaredNotExecuted.join(", ")} declarado(s) mas NÃO executado(s) — o supervisor roda apenas \`services\`.`)
}
function loadValidDevManifest(cwd, args = []) {
  const m = loadRuntimeManifest(cwd)
  if (!m) { explainNoManifest(cwd, args.includes("--json")); return null }
  const v = validateManifestForVersion(m)
  if (!v.valid) { v.errors.forEach((e) => warn(`  ✗ ${e}`)); error("Runtime manifest inválido — corrija antes do `dev`."); return null }
  announceExecutionScope(m)
  if (args.includes("--trust")) return trustAndLoad(m, cwd)
  if (!enforceExecPolicy(m, cwd)) return null
  return m
}
// `--trust`: o usuário aprova EXPLICITAMENTE o conteúdo atual do manifest (digest). deny/escape
// de cwd NUNCA são destraváveis por trust — só o `ask` (binário fora da allowlist).
function trustAndLoad(m, cwd) {
  const verdict = evaluateManifestExec(m, cwd, { trustedDigest: manifestTrustDigest(m) })
  if (!verdict.ok) {
    error("`--trust` NÃO aprova este manifest: há violações que trust não cobre (código inline / escape de cwd).")
    for (const v of verdict.violations) warn(`  ✗ ${v.at}: ${v.reason}`)
    return null
  }
  writeTrustedDigest(cwd, verdict.digest, { by: "dev --trust" })
  success(`Manifest aprovado e confiado (digest ${verdict.digest.slice(0, 12)}…).`)
  return m
}
// PRD51 S51.1.1 (P0a): o diagnóstico do kill depende do stderr do taskkill (distinguir
// "acesso negado" de "não encontrado"). `stdio:"ignore"` DESCARTAVA esse stderr →
// `isAccessDeniedError` cegava → access_denied virava signal_failed → state preso/EBUSY.
// Capturamos stderr (pipe) sem vazar para o console; stdout segue ignorado.
export function winKillExec(execImpl = execFileSync) {
  return (file, a) => execImpl(file, a, { stdio: ["ignore", "ignore", "pipe"], encoding: "utf-8" })
}
// Reinicia (--force): mata a árvore antiga e ESPERA a morte real (senão o antigo
// ainda segura a porta/log e o novo nasce unhealthy — race do taskkill).
async function restartAlive(alive, json) {
  const onWin = process.platform === "win32"
  // A MESMA ESCADA do `stop` (S54.1). Este caminho também precisa dela: sem a
  // fase forçada, o default gracioso deixaria o serviço antigo vivo segurando
  // porta e log, e o novo nasceria unhealthy — o oposto do que `--force` promete.
  const fases = await stopAllPhased(alive, {
    ...(onWin ? { exec: winKillExec() } : {}),
    // O `runId` VEM DO REGISTRO, nao do processo atual: `stop` costuma rodar num
    // processo diferente do `dev` que criou os servicos. Exigir o runId de AGORA
    // recusaria todo `stop` legitimo. O que a porta cobra e coerencia -- todos os
    // registros da mesma execucao -- e e o registro que a declara.
    runId: runIdDoEstado(alive),
  })
  if (!json) fases.results.forEach((r) => info(`  • reiniciando — parei o antigo ${r.name}: ${r.status} (${r.resolvedBy})`))
}
// idempotência: se já há runtime VIVO, NÃO relança sem --force (senão órfã os
// antigos). Retorna false → o `dev` deve abortar.
async function ensureNotAlreadyRunning(cwd, force, json) {
  const alive = readAllState(cwd).filter((s) => s.pid && isAlive(s.pid))
  if (alive.length === 0) return true
  if (!force) {
    warn(`Já há runtime ativo: ${alive.map((s) => `${s.name} (pid ${s.pid})`).join(", ")}.`)
    info("  Rode `gstack_vibehard stop` antes, ou `gstack_vibehard dev --force` para reiniciar.")
    return false
  }
  await restartAlive(alive, json)
  return true
}
// Segredos DECLARADOS (secretRefs) do BROKER (keychain), em memória. Precedência
// sobre o env do shell. Sem broker → cai no env.
function resolveDevSecrets(m, cwd, opts) {
  const refNames = [...new Set((m.services || []).flatMap((s) => s.secretRefs || []))]
  return refNames.length ? resolveSecrets(cwd, refNames, opts) : {}
}

// fd numérico (não WriteStream — spawn exige fd/'pipe'/'inherit'); stdout+stderr no
// mesmo log. detached em TODAS as plataformas: o filho SOBREVIVE ao `dev`.
function spawnServiceChild(p, cwd, logPath) {
  const fd = openSync(logPath, "a")
  const child = spawn(p.file, p.args, { cwd: join(cwd, p.cwd), env: p.env, stdio: ["ignore", fd, fd], shell: false, detached: true, windowsHide: true })
  return { child, fd }
}
// espera DETERMINÍSTICA do desfecho: 'spawn'=subiu, 'error'=falhou (senão o 'error'
// async de um binário inexistente DERRUBA o CLI).
function awaitSpawn(child) {
  return new Promise((res) => {
    let done = false
    child.once("spawn", () => { if (!done) { done = true; res({ ok: true }) } })
    child.once("error", (err) => { if (!done) { done = true; res({ ok: false, err }) } })
  })
}
const spawnDetail = (err) => (err && (err.code || err.message)) || "spawn falhou"

/**
 * O registro de NASCIMENTO do serviço — gravado antes de qualquer espera.
 *
 * Sem `pid` o registro ainda vale: diz que um spawn foi TENTADO e não se sabe o
 * desfecho. O `stop` trata isso como `possible_orphan` e se recusa a limpar o
 * state, porque apagar o único rastro de um processo que talvez exista é a pior
 * saída possível.
 */
/**
 * O `runId` que o ESTADO declara.
 *
 * `stop` quase sempre roda num processo diferente do `dev` que criou os
 * servicos, entao exigir o runId de AGORA recusaria todo `stop` legitimo. O que
 * a porta de autorizacao cobra e COERENCIA: os registros precisam dizer de qual
 * execucao sao, e todos os que serao sinalizados juntos precisam ser da mesma.
 *
 * Estado misturado -- dois `dev` concorrentes no mesmo projeto -- devolve `null`,
 * e a porta recusa todos. E o desfecho correto: sem saber de quem e cada um, o
 * seguro e nao matar nenhum e reportar.
 */
function runIdDoEstado(servicos) {
  const ids = new Set((servicos || []).map((s) => s && s.runId).filter(Boolean))
  return ids.size === 1 ? [...ids][0] : null
}

/**
 * A PROVA DE PROPRIEDADE, reaplicada a cada reescrita do estado.
 *
 * Grava-la so no nascimento e perde-la na transicao para `starting`/`running`
 * equivale a NAO te-la: o `stop` le o estado final, e era esse que vinha sem
 * `spawnedBy`/`runId`/`pgid`. O supervisor entao recusava o proprio servico com
 * `skipped_unproven` -- medido nas PROVAS 3, 4 e 8.
 *
 * `pgid === pid` porque o spawn e `detached`: o filho e lider do proprio grupo.
 * Num registro PREEXISTENTE o `runId` e preservado, e nao substituido pelo desta
 * execucao -- reescrever a origem apagaria justamente a informacao que a porta
 * usa para distinguir execucoes.
 */
const provaDePropriedade = (cwd, pid, anterior = null) => ({
  pgid: pid,
  runId: (anterior && anterior.runId) || runIdDaExecucao(cwd),
  spawnedBy: MARCA_DO_SUPERVISOR,
})

/**
 * O `runId` desta execucao do supervisor.
 *
 * Estavel enquanto o processo vive e DERIVADO do workspace + do pid do
 * supervisor: dois `dev` simultaneos no mesmo projeto tem runIds diferentes, e
 * um `stop` de uma execucao nao alcanca os processos da outra. E o que a porta
 * de autorizacao cobra em `run_divergente`.
 */
let RUN_ID_MEMO = null
function runIdDaExecucao(cwd) {
  if (RUN_ID_MEMO) return RUN_ID_MEMO
  RUN_ID_MEMO = `${process.pid}-${createHash("sha256").update(String(cwd)).digest("hex").slice(0, 8)}`
  return RUN_ID_MEMO
}

function registrarNascimento(cwd, p, child, logPath, startedAt) {
  writeServiceState(cwd, p.name, {
    name: p.name, pid: child.pid, port: p.port,
    status: "spawning", log: logPath, command: p.command, startedAt,
    // A PROVA DE PROPRIEDADE, gravada JUNTO com o pid e antes de qualquer
    // `await`. `pgid === pid` porque o spawn e `detached`: o filho e lider do
    // proprio grupo, e e isso que autoriza matar o GRUPO depois sem alcancar
    // processo de outro dono.
    pgid: child.pid,
    runId: runIdDaExecucao(cwd),
    spawnedBy: MARCA_DO_SUPERVISOR,
  })
}
function failService(cwd, p, logPath, json, detail) {
  writeServiceState(cwd, p.name, { name: p.name, port: p.port, status: "failed", log: logPath, command: p.command, detail })
  if (!json) warn(`  ✗ ${p.name}: falhou ao iniciar — ${detail}`)
  return null
}
async function startOneService(p, cwd, json) {
  const logPath = join(logsDir(cwd), `${p.name}.log`)
  const startedAt = new Date().toISOString()
  const { child, fd } = spawnServiceChild(p, cwd, logPath)
  // PRD54 S54.2b (§2.1 prova 7) — o PID VAI PARA O DISCO ANTES DE QUALQUER
  // `await`.
  //
  // O `spawn` devolve `child.pid` de forma SÍNCRONA; só o `awaitSpawn` é
  // assíncrono. A ordem anterior era spawn → await → grava, e nesse intervalo o
  // processo já existia, já era `detached` e ainda não tinha registro. Se o CLI
  // morresse ali (Ctrl+C, kill, crash), o filho sobrevivia INVISÍVEL: medido,
  // com `stop --json` devolvendo `{"stopped":[]}` e exit 0 enquanto o processo
  // seguia vivo segurando porta e log.
  //
  // Gravar antes do `await` reduz a janela a código síncrono. `spawning` é o
  // estado honesto de "existe, ainda não confirmei que subiu" — as linhas
  // seguintes o promovem a `starting` ou a `failed`.
  registrarNascimento(cwd, p, child, logPath, startedAt)
  const outcome = await awaitSpawn(child)
  child.unref()
  try { closeSync(fd) } catch { /* ok */ }
  if (!outcome.ok) return failService(cwd, p, logPath, json, spawnDetail(outcome.err))
  writeServiceState(cwd, p.name, {
    name: p.name, pid: child.pid, port: p.port, status: "starting", log: logPath, command: p.command, startedAt,
    ...provaDePropriedade(cwd, child.pid),
  })
  if (!json) info(`  ▸ ${p.name} (pid ${child.pid})${p.port ? ` :${p.port}` : ""} — ${p.command}`)
  return { name: p.name, pid: child.pid, port: p.port, log: logPath, command: p.command, startedAt, readinessPath: p.readinessPath, readinessTimeout: p.readinessTimeout }
}
async function startAllServices(plans, cwd, json) {
  const started = []
  for (const p of plans) { const s = await startOneService(p, cwd, json); if (s) started.push(s) }
  return started
}

function reportReadiness(s, r, url, status) {
  const detail = r.ok ? ` (${url})` : " — veja os logs: gstack_vibehard logs " + s.name
  ;(r.ok ? success : warn)(`  ${r.ok ? "✓" : "⚠"} ${s.name}: ${status}${detail}`)
}
// readiness por serviço (HTTP): 2xx/3xx = pronto; marca ready/unhealthy honesto.
async function checkServiceReadiness(s, cwd, json) {
  if (!s.port || !s.readinessPath) {
    writeServiceState(cwd, s.name, {
      name: s.name, pid: s.pid, port: s.port, status: "running", log: s.log, command: s.command, startedAt: s.startedAt,
      ...provaDePropriedade(cwd, s.pid, s),
    })
    return
  }
  const url = `http://127.0.0.1:${s.port}${s.readinessPath}`
  const r = await pollReadiness(url, { httpGet, timeoutSeconds: s.readinessTimeout })
  const status = r.ok ? "ready" : "unhealthy"
  s.status = status; s.url = url
  writeServiceState(cwd, s.name, {
    name: s.name, pid: s.pid, port: s.port, status, url, log: s.log, command: s.command, startedAt: s.startedAt,
    ...provaDePropriedade(cwd, s.pid, s),
  })
  if (!json) reportReadiness(s, r, url, status)
}
async function checkAllReadiness(started, cwd, json) {
  for (const s of started) await checkServiceReadiness(s, cwd, json)
}
function openPreview(args, started) {
  const web = started.find((s) => s.name === "web") || started.find((s) => s.url)
  if (args.includes("--open") && web && web.url) openUrl(web.url) && info(`  Preview aberto: ${web.url}`)
  info("")
  info("  Logs: `gstack_vibehard logs <serviço>` · Parar: `gstack_vibehard stop`")
}

// Tier de instalação do projeto (lite|full) pelo marcador. Default full (mais roteável) só se
// o marcador não declara — mas o routing ainda depende de proxy+probe reais (fail-safe).
function devMode(cwd) {
  const marker = readProjectMarker(cwd)
  return marker && marker.mode === "lite" ? "lite" : "full"
}
/**
 * Opções de routing child-scoped para o `dev` (P1.4). Habilita SÓ no Full sem opt-out; o
 * overlay real (ensureRoutedChildEnv) ainda exige proxy up + probe de tráfego, então isto
 * apenas LIGA a possibilidade — nunca força routing nem toca config global.
 */
export function devRoutingOptions({ mode = "full", env = process.env, cwd = process.cwd() } = {}) {
  return { enabled: routeDefaultOn({ mode, env }), mode, env, cwd }
}
/** `gstack_vibehard dev [--open] [--force] [--trust] [--json]` — sobe os serviços do manifest. */
export async function devCommand(args = [], opts = {}) {
  const cwd = opts.cwd || process.cwd()
  const json = args.includes("--json")
  const m = loadValidDevManifest(cwd, args)
  if (!m) return
  if (!(await ensureNotAlreadyRunning(cwd, args.includes("--force"), json))) return
  clearState(cwd)
  mkdirSync(logsDir(cwd), { recursive: true })
  if (!json) section("dev — subindo o runtime")
  const brokerSecrets = resolveDevSecrets(m, cwd, opts)
  // envSource = env do shell + segredos do broker (precedência). O plano só repassa
  // ao serviço a base OS-essencial, a porta e os secretRefs — nunca tudo.
  const plans = await planStart(m, {
    envSource: { ...process.env, ...brokerSecrets }, allocatePort: opts.allocatePort,
    // PRD45 S45.4 (P1.4): routing Headroom child-scoped no caminho real do dev. Default-on no
    // Full (opt-out GSTACK_HEADROOM_ROUTE=off), fail-safe (proxy/probe falho ⇒ env intocado),
    // NUNCA config global. O overlay só aplica ao processo que o GStack spawna.
    routing: devRoutingOptions({ mode: devMode(cwd), env: process.env, cwd }),
  })
  const started = await startAllServices(plans, cwd, json)
  await checkAllReadiness(started, cwd, json)
  if (json) return process.stdout.write(JSON.stringify({ services: readAllState(cwd) }) + "\n")
  openPreview(args, started)
}

/**
 * Idade real do processo em SEGUNDOS (tz-free) — para validar o DONO do PID antes
 * de matar. Windows: elapsed via Get-Process (subtração local, sem fuso). POSIX:
 * sonda por plataforma. Qualquer falha → null (a porta decide o que fazer com isso).
 */
const finiteOrNull = (v) => (Number.isFinite(v) ? v : null)
// Windows: elapsed via Get-Process (subtração local, sem fuso).
function procAgeWin(id) {
  const out = execFileSync("powershell", ["-NoProfile", "-NonInteractive", "-Command",
    `try{[int]((Get-Date)-(Get-Process -Id ${id} -ErrorAction Stop).StartTime).TotalSeconds}catch{''}`],
    { encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"], timeout: 5000 })
  return finiteOrNull(parseInt(String(out).trim(), 10))
}
/**
 * POSIX: DELEGA para a sonda unica do supervisor. Havia duas.
 *
 * Esta camada tinha um `procAgePosix` proprio que chamava `ps -o etimes=` e mais
 * nada. `etimes` (segundos, ja convertidos) e do procps do GNU/Linux; o `ps` do
 * BSD -- e portanto o do macOS -- so tem `etime`, formatado. Onde `etimes` nao
 * existe, o `ps` sai com erro, o `catch` devolve `null`, e ai comeca o estrago:
 * `identidadeDoContexto` nao observa identidade nenhuma, a regra POSIX
 * `identidade_nao_observada` dispara e o `stop` RECUSA o sinal. O processo fica
 * VIVO, servindo a porta, com o produto reportando que nao pode agir.
 *
 * `idadeDoProcessoSeg` -- que ja existia no supervisor e ja tentava `etimes` e
 * caia no `etime` formatado -- era CODIGO MORTO em producao: o supervisor so a
 * usa como default de `getAgeSec`, e esta camada sempre injetava a sua propria,
 * que vencia. Duas sondas para a mesma pergunta, e a que chegava na maquina era
 * a que sabia menos.
 *
 * O ramo WINDOWS continua com `procAgeWin`: `idadeDoProcessoSeg` devolve `null`
 * no win32 de proposito (sondar la custou 10,5s medidos por chamada), e cair
 * para `null` aqui trocaria uma verificacao REAL de PID reusado por
 * `unverified_age`. A porta dispensa identidade no Windows porque o sinal nao
 * alcanca grupo -- mas `taskkill /T` em PID reusado mata arvore alheia, entao a
 * observacao que existe la nao se joga fora.
 */
function procAgeSec(pid) {
  const id = Number(pid)
  if (!Number.isInteger(id) || id <= 0) return null
  try { return process.platform === "win32" ? procAgeWin(id) : idadeDoProcessoSeg(id) }
  catch { return null }
}

function stopNothing(json) {
  if (!json) info("Nada rodando (sem state de runtime).")
  else process.stdout.write('{"stopped":[]}\n')
}
// Valida o DONO do PID (idade vs registrada) antes de matar: pid reusado/adulterado
// é PULADO. Windows: taskkill /T /F via exec; POSIX: nativo (process.kill(-pid)).
function stopExecOpts(opts) {
  const onWin = process.platform === "win32"
  return { getAgeSec: opts.getAgeSec || procAgeSec, ...(onWin ? { exec: winKillExec() } : {}) }
}
const stopLine = (r) => `  • ${r.name}: ${r.status}${r.pid ? ` (pid ${r.pid})` : ""}${r.note ? ` [${r.note}]` : ""}`
function renderStopUnresolved(outcome) {
  // P0.2: state PRESERVADO — o retry (`stop` de novo) é seguro e idempotente.
  warn(`  ⚠ não encerrado(s): ${outcome.unresolved.map((u) => `${u.name}:${u.status}`).join(", ")}`)
  warn("  state PRESERVADO para retry — rode `stop` de novo (ou investigue o pid).")
}
function renderStop(results, outcome, opts) {
  section("stop — encerrando o runtime")
  for (const r of results) info(stopLine(r))
  if (outcome.stillAlive.length) warn(`  ⚠ pid(s) ainda finalizando após ${opts.waitTimeoutMs || 5000}ms: ${outcome.stillAlive.join(", ")}`)
  if (outcome.unresolved.length) renderStopUnresolved(outcome)
  else if (outcome.clearable) success("Runtime parado.")
}
/** `gstack_vibehard stop` — encerra a árvore de processos. Idempotente. @returns exitCode. */
export async function stopCommand(args = [], opts = {}) {
  const cwd = opts.cwd || process.cwd()
  const json = args.includes("--json")
  const state = readAllState(cwd)
  if (state.length === 0) return stopNothing(json)
  // PRD54 S54.1 — a ESCADA do §2.1: pede, espera bounded, e só então força a
  // árvore. `stop` só reporta "parado" quando os processos MORRERAM de verdade
  // (senão remover o dir do projeto logo após dá EBUSY no Windows — PRD14
  // §4.14), e a espera de cada fase já vive dentro de `stopAllPhased`.
  const fases = await stopAllPhased(state, {
    ...stopExecOpts(opts),
    runId: runIdDoEstado(state),
    gracePeriodMs: opts.gracePeriodMs,
    forceTimeoutMs: opts.waitTimeoutMs || 5000,
  })
  const results = fases.results
  const stillAlive = fases.stillAlive
  // P0.2: só limpa o state quando NADA ficou pendente (vivo/negado/não-verificado). Apagar
  // com pid vivo era o bug que impedia a 2ª tentativa e deixava órfão/porta/handle presos.
  const outcome = stopOutcome(results, stillAlive)
  if (outcome.clearable) clearState(cwd)
  // S51.1.1: reporta os results RECONCILIADOS (pós-espera), não os da probe imediata.
  // `stopOutcome` sempre devolve `results` (reconciliados) — sem fallback (evita branch extra).
  if (json) process.stdout.write(JSON.stringify({ stopped: outcome.results, stillAlive, escalated: fases.escalated, cleared: outcome.clearable, exitCode: outcome.exitCode }) + "\n")
  else renderStop(outcome.results, outcome, opts)
  return outcome.exitCode
}

const noLogFile = (t) => !t || !t.log || !existsSync(t.log)

/**
 * PRD51 S51.9.3 — `--follow` REAL (§51.9 ação 5: "decidir se `logs --follow`
 * será implementado ou removido do help").
 *
 * Estado anterior: o help anunciava `logs [serviço] [--follow]` e a flag só
 * imprimia "(--follow contínuo chega no refinamento; por ora mostra o
 * acumulado.)" — flag anunciada e inerte. Decisão: **implementar**.
 *
 * Lê os bytes NOVOS por polling do tamanho (não mantém handle aberto, o que no
 * Windows atrapalharia o writer). Trata truncamento/rotação: se o arquivo
 * encolheu, relê do início em vez de calcular um offset negativo.
 */
function readTail(logPath, from, to) {
  const fd = openSync(logPath, "r")
  try {
    const buf = Buffer.alloc(to - from)
    const bytes = readSync(fd, buf, 0, buf.length, from)
    return buf.subarray(0, bytes).toString("utf-8")
  } finally { closeSync(fd) }
}

export function followLog(logPath, opts = {}) {
  const write = opts.write || ((s) => process.stdout.write(s))
  const intervalMs = opts.intervalMs ?? 300
  const maxMs = opts.maxMs ?? null // null = até SIGINT (uso interativo real)
  let offset = opts.fromOffset ?? 0
  const started = opts.now ? opts.now() : Date.now()
  const nowMs = () => (opts.now ? opts.now() : Date.now())
  return new Promise((resolve) => {
    const finish = (reason) => { clearInterval(timer); process.off("SIGINT", onSigint); resolve({ reason, offset }) }
    const onSigint = () => finish("interrupted")
    const tick = () => {
      let size
      try { size = statSync(logPath).size } catch { return finish("log_gone") }
      if (size < offset) offset = 0 // truncado/rotado — relê do começo
      if (size > offset) { write(readTail(logPath, offset, size)); offset = size }
      if (maxMs !== null && nowMs() - started >= maxMs) finish("timeout")
    }
    const timer = setInterval(tick, intervalMs)
    process.once("SIGINT", onSigint)
    tick()
  })
}

const logTargetFor = (state, svc) => (svc ? state.find((s) => s.name === svc) : state[0])

// Continua do fim do que já foi impresso: nada é duplicado nem perdido.
const followFrom = (target, acumulado, opts) => followLog(target.log, {
  fromOffset: Buffer.byteLength(acumulado, "utf-8"),
  intervalMs: opts.followIntervalMs,
  maxMs: opts.followMaxMs ?? null,
  write: opts.followWrite,
})

/** `gstack_vibehard logs [serviço] [--follow]`. */
export async function logsCommand(args = [], opts = {}) {
  const cwd = opts.cwd || process.cwd()
  const svc = args.find((a) => !a.startsWith("-"))
  const target = logTargetFor(readAllState(cwd), svc)
  if (noLogFile(target)) return warn(`Sem log para '${svc || "(primeiro serviço)"}'. Rode \`gstack_vibehard dev\` primeiro.`)
  section(`logs — ${target.name}`)
  const acumulado = readFileSync(target.log, "utf-8")
  // Seam de escrita: sem ele, o teste teria que sequestrar `process.stdout.write`
  // global — e isso engole a própria saída do test runner, escondendo resultado
  // (aconteceu ao escrever este sub-sprint: 2 testes sumiram do placar).
  ;(opts.write || ((s) => process.stdout.write(s)))(acumulado)
  if (!args.includes("--follow")) return undefined
  info(`\n  (--follow ativo — Ctrl+C para sair. Seguindo ${target.log})`)
  return followFrom(target, acumulado, opts)
}

/** `gstack_vibehard open` — abre o preview do serviço web. */
export function openCommand(args = [], opts = {}) {
  const cwd = opts.cwd || process.cwd()
  const state = readAllState(cwd)
  const web = state.find((s) => s.name === "web" && s.url) || state.find((s) => s.url)
  if (!web || !web.url) { warn("Sem preview ativo — rode `gstack_vibehard dev` primeiro."); return }
  openUrl(web.url) ? success(`Aberto: ${web.url}`) : warn(`Não consegui abrir o navegador. URL: ${web.url}`)
}

export { killTreeCommand }
