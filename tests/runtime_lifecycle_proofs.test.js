import test from "node:test"
import assert from "node:assert/strict"
import { spawn, execFileSync } from "node:child_process"
import { mkdtempSync, writeFileSync, openSync, closeSync, rmSync, existsSync, mkdirSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import net from "node:net"
import path from "node:path"
import { cleanupTmp } from "./helpers/tmp.js"
import { stopAllPhased } from "../src/runtime/supervisor.js"
import { isPortFree } from "../src/runtime/ports.js"
import { MARCA_DO_SUPERVISOR } from "../src/runtime/signal-authorization.js"

/**
 * PRD54 §2.1 (S54.2) — provas 3, 4 e 8, contra PROCESSO REAL.
 *
 * O §2.1 não pede opinião sobre o supervisor; pede efeito observável depois que
 * ele diz "parei". A auditoria reproduziu, no Windows, exatamente os três
 * sintomas que estes testes medem:
 *
 *   3. handles de stdout/stderr/log/cwd NÃO fechados → `EBUSY` ao remover o
 *      diretório do projeto logo depois do `stop`;
 *   4. porta permanecendo presa;
 *   8. processo residual sobrevivendo ao ciclo.
 *
 * POR QUE PROCESSO REAL E NÃO MOCK: os três são propriedades do SISTEMA
 * OPERACIONAL, não da nossa lógica. Um mock de `isAlive` prova que o código
 * classifica bem; ele não prova que o Windows soltou o handle do arquivo de log.
 * A lógica já tem cobertura farta em `runtime_supervisor.test.js` — o que
 * faltava era a metade que só o SO responde.
 *
 * O serviço de teste é deliberadamente HOSTIL às três provas: segura uma porta,
 * mantém o log aberto por herança de fd e tem o cwd dentro do diretório que a
 * prova vai tentar remover. Um serviço que não segurasse nada passaria nos três
 * sem dizer nada sobre o supervisor.
 */

const éWindows = process.platform === "win32"

/**
 * O serviço escolhe a porta e a REPORTA.
 *
 * A versão anterior recebia a porta pronta de `portaEfemera()`, que ligava em 0,
 * FECHAVA e devolvia o número. Entre o fechar e o filho ligar havia uma janela —
 * e sob concorrência outro cenário tomava a porta, o serviço morria com
 * `EADDRINUSE` e a prova falhava sem ter medido nada. Reproduzido com 4 arquivos
 * de runtime em paralelo.
 *
 * Ligando em `0` aqui dentro, a escolha e a posse acontecem no MESMO ato: não há
 * janela para perder. O número volta pelo log, que é o handshake observável que
 * este cenário já tinha.
 */
const SERVICO = `
const net = require("net")
const srv = net.createServer(() => {})
srv.listen(0, "127.0.0.1", () => { process.stdout.write("ouvindo " + srv.address().port + "\\n") })
setInterval(() => {}, 1000)
`

const vivo = (pid) => { try { process.kill(pid, 0); return true } catch (e) { return e.code === "EPERM" } }

/** Mata sem cerimônia — é limpeza de teste, não é o que está sendo medido. */
function matarSemDo(pid) {
  if (!pid || !vivo(pid)) return
  try {
    if (éWindows) execFileSync("taskkill", ["/PID", String(pid), "/T", "/F"], { stdio: "ignore" })
    else process.kill(-pid, "SIGKILL")
  } catch { /* já se foi */ }
}

/**
 * Uma porta que o SO acabou de dizer estar livre.
 *
 * `listen(0)` e nao varredura de faixa: a primeira versao varria a partir de
 * 45210 abrindo e fechando um servidor por tentativa, o que dava dezenas de
 * `listen/close` por ciclo e, em 20 ciclos, virava carga de I/O suficiente para
 * derrubar o probe de readiness de OUTRO teste rodando em paralelo
 * (`dev --json` voltou `unhealthy`). Um teste que quebra o vizinho mede o
 * agendador, nao o supervisor.
 */
function portaEfemera() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer()
    srv.once("error", reject)
    srv.listen(0, "127.0.0.1", () => {
      const { port } = srv.address()
      srv.close(() => resolve(port))
    })
  })
}

/** Sobe o serviço hostil e espera ele ATENDER de fato na porta. */
async function subirServico(dir) {
  const script = path.join(dir, "svc.cjs")
  writeFileSync(script, SERVICO)
  const cwd = path.join(dir, "projeto")
  mkdirSync(cwd, { recursive: true })
  const logPath = path.join(cwd, "web.log")
  const fd = openSync(logPath, "a")
  const child = spawn(process.execPath, [script], {
    cwd, stdio: ["ignore", fd, fd], detached: true, windowsHide: true,
  })
  child.unref()
  closeSync(fd) // o PAI solta; quem segura daqui em diante é o FILHO — que é o ponto
  const porta = await esperarPortaAnunciada({ pid: child.pid, logPath })
  return { pid: child.pid, cwd, logPath, porta }
}

/**
 * O teto do SETUP. Generoso de propósito, e a distinção importa.
 *
 * Isto NÃO é o que a prova mede. O §2.1 cobra que o produto LIBERE recursos
 * dentro do prazo, e esse teto continua apertado (`TETO_DE_LIBERACAO_MS`, 5s).
 * Aqui é o contrário: esperar o cenário FICAR DE PÉ antes de medir qualquer
 * coisa. Sob concorrência, subir um processo Node e ligar a porta passa dos 3s
 * que a versão anterior dava — medido, com 4 arquivos de runtime em paralelo, e
 * era a causa de PROVA 8 falhar na suíte cheia e passar isolada.
 */
const TETO_DE_SETUP_MS = 30000

/**
 * Espera a porta ficar OCUPADA, distinguindo três desfechos.
 *
 * O evento observável é a porta ligada — é o handshake que este cenário tem, e
 * é o que prova que o serviço está de pé. Mas nem todo silêncio é o mesmo:
 *
 *   • processo MORREU → falha REAL do cenário, com a cauda do log. Esperar mais
 *     não traria o serviço de volta, e chamar isso de ambiente esconderia um
 *     script quebrado;
 *   • processo VIVO e porta livre no prazo → `test_environment_invalid`. A
 *     pré-condição não ficou de pé, e o produto NÃO foi medido — atribuir a ele
 *     seria acusar sem observação;
 *   • porta ocupada → segue.
 *
 * Relógio MONOTÔNICO, não contagem de tentativas: contar tentativas mede o
 * agendador, não o tempo.
 */
async function esperarPortaAnunciada({ pid, logPath } = {}) {
  const t0 = performance.now()
  while (performance.now() - t0 <= TETO_DE_SETUP_MS) {
    const pronta = await portaPronta(logPath)
    if (pronta) return pronta
    exigirVivo(pid, logPath)
    await espere(25)
  }
  throw new Error(
    `test_environment_invalid: o serviço não anunciou porta ocupada em ${TETO_DE_SETUP_MS}ms `
    + `(pid ${pid}, vivo=${pid ? vivo(pid) : "?"}, log: ${caudaDoLog(logPath)}) — `
    + "o cenário não ficou de pé, então o produto NÃO foi medido",
  )
}

/**
 * A porta anunciada E confirmada ocupada, ou `null`.
 *
 * O ANÚNCIO prova que o serviço ligou; a checagem de ocupação é a confirmação
 * INDEPENDENTE. Aceitar só o anúncio confiaria no que o serviço diz de si.
 */
async function portaPronta(logPath) {
  const anunciada = portaAnunciada(logPath)
  if (!anunciada) return null
  return (await isPortFree(anunciada)) ? null : anunciada
}

/**
 * Processo MORTO é falha REAL do cenário, não ambiente lento.
 *
 * Esperar mais não traria o serviço de volta, e chamar isso de ambiente
 * esconderia um script quebrado.
 */
function exigirVivo(pid, logPath) {
  if (!pid || vivo(pid)) return
  throw new Error(`o serviço MORREU antes de anunciar a porta (pid ${pid}) — log: ${caudaDoLog(logPath)}`)
}

/** A porta que o serviço anunciou no log, ou `null` se ainda não anunciou. */
function portaAnunciada(logPath) {
  if (!logPath) return null
  try {
    const m = /ouvindo (\d+)/.exec(readFileSync(logPath, "utf-8"))
    return m ? Number(m[1]) : null
  } catch { return null }
}

/** As últimas linhas do log do serviço, para o diagnóstico não exigir reprodução. */
function caudaDoLog(logPath) {
  if (!logPath) return "(sem log)"
  try { return JSON.stringify(readFileSync(logPath, "utf-8").split("\n").slice(-4).join(" | ").slice(0, 400)) } catch { return "(log ilegível)" }
}

const execReal = (file, args) => execFileSync(file, args, { stdio: ["ignore", "ignore", "pipe"], encoding: "utf-8" })

/**
 * O TETO DA LIBERAÇÃO, e por que ele existe.
 *
 * A primeira versão destas provas conferia porta e cwd UMA vez, imediatamente
 * depois de `stopAllPhased` retornar. Passou 19 de 20 ciclos e caiu no 15º
 * durante a suíte cheia, com porta presa E cwd em `EPERM` no mesmo ciclo, o pid
 * já morto.
 *
 * Fui medir em vez de chamar de flake. 30 ciclos ociosos e 30 sob contenção:
 *
 *   porta livre : p50 1ms, máx 3ms   — mas 0ms em apenas 6 de 30 ciclos
 *   cwd removível: p50 2ms, máx 4ms  — e NUNCA 0ms, em nenhum dos 60 ciclos
 *
 * Ou seja: o SO nunca solta os recursos de forma síncrona com a morte do
 * processo. Ele solta rápido. Uma asserção imediata afirmava sincronia — algo
 * que o Windows não oferece e nunca ofereceu —, e passava por sorte de
 * agendamento. O que o §2.1 pede ("liberação da porta", "fechamento de
 * handles") e o que um usuário precisa ("consigo reconstruir depois do stop")
 * são propriedades LIMITADAS, não instantâneas.
 *
 * 5s é folgado de propósito: 1000x o máximo medido. O teto não existe para ser
 * apertado, existe para distinguir "liberou" de "nunca libera" — que é a falha
 * real que o §2.1 descreve.
 */
const TETO_DE_LIBERACAO_MS = 5000

const espere = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * Tenta até dar certo ou estourar o teto. Devolve o atraso observado, ou -1.
 *
 * RELOGIO MONOTONICO (`performance.now`), nao `Date.now`: acerto de relogio,
 * horario de verao ou sincronizacao NTP durante a espera fariam o prazo encolher
 * ou esticar, e um teto que depende da hora da parede nao e prazo contratual.
 *
 * NAO E SLEEP FIXO: o intervalo entre tentativas e curto e o que decide e a
 * CONDICAO. Estourar o teto continua sendo FALHA FUNCIONAL -- liberar recurso
 * dentro do prazo e contrato do §2.1, e nao expectativa otimista.
 */
async function atrasoAte(tentar, tetoMs = TETO_DE_LIBERACAO_MS) {
  const t0 = performance.now()
  while (performance.now() - t0 <= tetoMs) {
    if (await tentar()) return Math.round(performance.now() - t0)
    await espere(20)
  }
  return -1
}

/** O diretório saiu (dentro do teto)? Devolve o atraso, ou -1. */
const atrasoAteRemover = (dir) => atrasoAte(() => {
  try { rmSync(dir, { recursive: true, force: false }); return true } catch { return false }
})

/**
 * Para de verdade, pela escada do produto.
 *
 * O registro carrega a PROVA DE PROPRIEDADE porque este arquivo cria o processo:
 * ele e o dono, e declara isso do mesmo jeito que o supervisor declara ao
 * spawnar. Registro sem prova e recusado antes de qualquer sinal (RC2 Fase 1) --
 * e essa recusa e o comportamento correto, nao um obstaculo do teste.
 */
/**
 * O `runId` E DO CENARIO, nao do arquivo.
 *
 * Um identificador unico por servico criado garante que a parada so alcance o
 * que AQUELE ciclo criou. Com um runId compartilhado, dois cenarios concorrentes
 * declarariam a mesma execucao -- e a porta de autorizacao, que existe para
 * impedir exatamente isso, deixaria de distingui-los.
 */
let CENARIOS = 0
const novoRunId = () => `prova-lifecycle-${process.pid}-${++CENARIOS}`

const pararPelaEscada = (pid, nascidoEm = new Date().toISOString(), runId = novoRunId()) => stopAllPhased(
  [{
    name: "web", pid, pgid: pid, startedAt: nascidoEm, command: "node servidor.js",
    runId, spawnedBy: MARCA_DO_SUPERVISOR,
  }],
  {
    // `exec` SO NO WINDOWS, e a assimetria e do produto, nao do teste.
    //
    // `supervisor.js` documenta: em POSIX o caminho e o NATIVO
    // (`process.kill(-pid, …)`), porque o binario `kill` do util-linux sai 0 SEM
    // matar quando recebe `-<pid>`. Passando `exec` aqui, o POSIX ia pelo binario:
    // o processo nao morria, cada fase esperava o timeout inteiro e os 20 ciclos
    // da PROVA 8 levavam 244s no Ubuntu -- medido no CI shardado -- terminando em
    // falha. No Windows o `exec` e obrigatorio: e o `taskkill` que encerra a arvore.
    exec: éWindows ? execReal : undefined,
    forceTimeoutMs: 8000,
    runId,
    // A IDENTIDADE OBSERVADA, exigida em POSIX pela porta da Fase 1. O processo
    // acabou de nascer neste cenario, entao a idade real e ~0 e bate com o
    // `startedAt` que o proprio teste gravou. Sem isto, o POSIX recusaria o
    // sinal com `identidade_nao_observada` -- corretamente, porque PID
    // reutilizado tem a mesma aparencia de PID nosso.
    getAgeSec: () => 0,
  },
)

// ── A precondição: o serviço realmente segura o que a prova vai cobrar ──────

test("PRECONDIÇÃO: o serviço de teste segura porta, log e cwd", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gstack-pre-"))
  let s = null
  try {
    s = await subirServico(dir)
    const porta = s.porta
    assert.ok(vivo(s.pid), "sem processo vivo, as três provas passariam por vacuidade")
    assert.equal(await isPortFree(porta), false, "a porta precisa estar OCUPADA antes do stop")
    assert.ok(existsSync(s.logPath))

    // No Windows o cwd de um processo vivo é um handle: remover tem de FALHAR.
    // É esta falha que dá sentido à prova 3 — se removesse aqui, ela não mediria nada.
    let bloqueou = false
    try { rmSync(s.cwd, { recursive: true, force: false }) } catch { bloqueou = true }
    if (éWindows) assert.ok(bloqueou, "com o processo vivo, remover o cwd tinha de dar erro")
  } finally { matarSemDo(s && s.pid); cleanupTmp(dir) }
})

// ── PROVA 3: handles fechados ───────────────────────────────────────────────

/**
 * O `EBUSY` histórico. `taskkill` retorna ANTES de o SO encerrar o processo e
 * soltar os handles — por isso o `stop` espera a morte real em vez de confiar no
 * exit code. Esta prova cobra o efeito: depois que a escada diz que acabou, o
 * diretório do projeto tem de sair.
 */
test("PROVA 3: depois do stop, log e cwd são REMOVÍVEIS (sem EBUSY)", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gstack-handles-"))
  let s = null
  try {
    s = await subirServico(dir)
    const porta = s.porta

    const r = await pararPelaEscada(s.pid)
    assert.deepEqual(r.stillAlive, [], "a prova de handle só vale se o processo morreu")

    const atraso = await atrasoAteRemover(s.cwd)
    assert.notEqual(atraso, -1, `cwd ainda preso após ${TETO_DE_LIBERACAO_MS}ms — é o EBUSY que o §2.1 nomeia`)
    assert.equal(existsSync(s.cwd), false, "o diretório do projeto precisa sair depois do stop")
    assert.equal(existsSync(s.logPath), false, "o log vive dentro do cwd e sai com ele")
  } finally { matarSemDo(s && s.pid); cleanupTmp(dir) }
})

// ── PROVA 4: porta liberada ─────────────────────────────────────────────────

test("PROVA 4: depois do stop, a porta volta a ser BINDÁVEL", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gstack-porta-"))
  let s = null
  try {
    s = await subirServico(dir)
    const porta = s.porta
    assert.equal(await isPortFree(porta), false)

    const r = await pararPelaEscada(s.pid)
    assert.deepEqual(r.stillAlive, [])

    // `isPortFree` abre e fecha um servidor de verdade — não consulta tabela.
    const atraso = await atrasoAte(() => isPortFree(porta))
    assert.notEqual(atraso, -1, `porta presa após ${TETO_DE_LIBERACAO_MS}ms — o sintoma que o §2.1 nomeia`)

    // E bindável de fato, não só "reportada livre": quem sobe depois precisa conseguir.
    await new Promise((resolve, reject) => {
      const srv = net.createServer()
      srv.once("error", reject)
      srv.listen(porta, "127.0.0.1", () => srv.close(resolve))
    })
  } finally { matarSemDo(s && s.pid); cleanupTmp(dir) }
})

// ── PROVA 8: ciclos repetidos sem residual ──────────────────────────────────

/**
 * O §2.1 pede 20x em "Windows normal, shell restrito e CI". Este teste cobre a
 * PRIMEIRA das três condições — a que esta máquina é. As outras duas não são
 * obteníveis daqui e continuam abertas; declará-las por analogia com esta seria
 * a afirmação que o §26.3 do PRD52 existe para impedir.
 *
 * O que 20 ciclos pegam que 1 não pega: vazamento incremental. Um handle que
 * escapa uma vez em vinte não aparece numa execução única, e é justamente o
 * padrão de "funciona na minha máquina, quebra no CI".
 */
test("PROVA 8 (parcial: Windows normal): 20 ciclos, zero residual", { timeout: 300000 }, async () => {
  const CICLOS = 20
  const dir = mkdtempSync(path.join(tmpdir(), "gstack-20x-"))
  const residuais = []
  const escaladas = []
  try {
    for (let i = 0; i < CICLOS; i++) {
      const ciclo = path.join(dir, `c${i}`)
      mkdirSync(ciclo, { recursive: true })
      const s = await subirServico(ciclo)
      const porta = s.porta

      const r = await pararPelaEscada(s.pid)
      escaladas.push(r.escalated.length)

      // SO O PID DESTE CENARIO. Nunca enumerar processos Node da maquina: num
      // runner de CI ha dezenas, e nenhum deles diz nada sobre este produto.
      if (vivo(s.pid)) { residuais.push({ ciclo: i, pid: s.pid, escalado: r.escalated.length, ultimoEvento: "processo vivo apos a escada" }); matarSemDo(s.pid) }
      if ((await atrasoAte(() => isPortFree(porta))) === -1) {
        residuais.push({ ciclo: i, portaPresa: porta, pid: s.pid, cwd: ciclo, log: s.logPath, ultimoEvento: `porta presa apos ${TETO_DE_LIBERACAO_MS}ms` })
      }
      // Remover o cwd é a prova 3 repetida: se um handle vazar num ciclo só,
      // é aqui que ele aparece.
      if ((await atrasoAteRemover(ciclo)) === -1) {
        residuais.push({ ciclo: i, cwdNaoRemovido: ciclo, pid: s.pid, log: s.logPath, ultimoEvento: `cwd preso apos ${TETO_DE_LIBERACAO_MS}ms` })
      }
    }

    // O ESTADO INTEIRO na mensagem: ciclo, pid, porta, cwd, log e ultimo evento.
    // Um `deepEqual` vazio sem contexto obriga a proxima pessoa a reproduzir
    // para descobrir o que aconteceu -- e isto falha sob carga, que e quando
    // reproduzir e mais caro.
    assert.deepEqual(residuais, [],
      `resíduo em ${residuais.length} de ${CICLOS} ciclos: ${JSON.stringify(residuais, null, 2)}`)
    assert.deepEqual(escaladas, new Array(CICLOS).fill(0),
      "no Windows não há fase graciosa, então nada pode aparecer como ESCALADO")
  } finally { cleanupTmp(dir) }
})

// ── PROVA 7: o Manager morre no meio do nascimento do serviço ───────────────

/**
 * PRD54 §2.1, prova 7 — "recuperação após crash do Manager".
 *
 * EU TINHA CLASSIFICADO ESTA PROVA COMO "SEM CENÁRIO DEFINIDO", e era análise de
 * menos. O raciocínio errado foi: o `dev` sai logo após spawnar, então não existe
 * Manager permanente para crashar. Mas o Manager existe DURANTE o nascimento do
 * serviço, e é justamente ali que a morte dele faz estrago.
 *
 * A janela era real e foi MEDIDA: `spawnServiceChild` → `await awaitSpawn` →
 * `writeServiceState`. Entre o spawn e o registro havia um `await`. Um processo
 * `detached` já existia, já sobrevivia ao pai, e não tinha nenhum rastro em
 * disco. Reproduzido spawnando exatamente como o supervisor spawna e rodando o
 * `stop` real: `{"stopped":[]}`, exit 0 — e o processo vivo, segurando porta e
 * log. Silêncio perfeito sobre um vazamento.
 *
 * O QUE ESTA PROVA COBRE HOJE: o pid vai para o disco antes de qualquer `await`,
 * e um registro sem pid vira `possible_orphan` — não-resolvido, state preservado.
 * O QUE ELA NÃO COBRE: identificar e encerrar um órfão que já exista de uma
 * versão anterior. Isso exige casar processo por linha de comando, e matar por
 * semelhança contradiz a regra que este supervisor segue desde o PRD45 — não se
 * mata o que não se consegue provar que é nosso.
 */
test("PROVA 7: processo sem registro é INVISÍVEL ao stop — o defeito, reproduzido", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gstack-orfao-"))
  let pid = null
  try {
    const porta = await portaEfemera()
    const s = await subirServico(dir, porta) // sobe SEM escrever state, como no crash
    pid = s.pid

    // A escada só alcança quem o state nomeia. Com state vazio, não há o que parar.
    const r = await stopAllPhased([], { exec: éWindows ? execReal : undefined })
    assert.deepEqual(r.results, [], "sem registro, o stop não tem alvo")
    assert.equal(vivo(pid), true, "e o processo continua vivo — este É o vazamento")
  } finally { matarSemDo(pid); cleanupTmp(dir) }
})

/**
 * A DEFESA: registro sem pid não é "nada a fazer". É rastro de um spawn cujo
 * desfecho ninguém confirmou, e o `stop` precisa dizer isso em vez de limpar.
 */
test("PROVA 7: registro `spawning` sem pid é `possible_orphan`, e NÃO resolve", async () => {
  const { stopAll, stopOutcome } = await import("../src/runtime/supervisor.js")
  const rs = stopAll([{ name: "web", status: "spawning", command: "node server.js", log: "web.log" }], { platform: "win32" })

  assert.equal(rs[0].status, "possible_orphan")
  assert.equal(rs[0].command, "node server.js", "sem o comando, quem for investigar não tem por onde começar")

  const o = stopOutcome(rs, [])
  assert.equal(o.clearable, false, "limpar o state trocaria um órfão conhecido por um invisível")
  assert.equal(o.exitCode, 1)
  assert.deepEqual(o.unresolved.map((u) => u.status), ["possible_orphan"])
})

/** CONTROLE NEGATIVO: registro sem pid e sem `spawning` continua `no_pid` resolvido. */
test("PROVA 7: registro sem pid que NÃO nasceu de spawn segue `no_pid`", async () => {
  const { stopAll, stopOutcome } = await import("../src/runtime/supervisor.js")
  const rs = stopAll([{ name: "web", status: "failed" }], { platform: "win32" })
  assert.equal(rs[0].status, "no_pid")
  assert.equal(stopOutcome(rs, []).clearable, true, "alargar `possible_orphan` travaria o stop de todo mundo")
})
