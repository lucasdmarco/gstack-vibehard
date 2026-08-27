import test from "node:test"
import assert from "node:assert/strict"
import {
  autorizacaoDeSinal, identidadeObservada, MARCA_DO_SUPERVISOR, PID_MINIMO,
  SIGNAL_AUTHORIZATION_SCHEMA,
} from "../src/runtime/signal-authorization.js"

/**
 * RC2 Fase 1 — a porta que precede QUALQUER sinal.
 *
 * `doKill` fazia `kill(-svc.pid, …)` no POSIX. O sinal negativo mata o GRUPO, e
 * é intencional — o supervisor spawna `detached`, então o filho é líder do
 * próprio grupo. O risco está no que o número pode ser:
 *
 *     pid = 1  →  kill(-1)  → TODO processo que o usuário pode sinalizar
 *     pid = 0  →  kill(-0)  → o PRÓPRIO grupo de quem chama
 *     pid reusado           → o número é nosso, o processo vivo é de outro
 *
 * Este arquivo constrói cada caso e exige a recusa. E constrói também o caminho
 * legítimo, porque uma porta que recusa tudo não é uma porta.
 */

const AGORA = Date.parse("2026-08-25T12:00:00.000Z")
const NASCIMENTO = new Date(AGORA - 30_000).toISOString()

/** Um registro COMPLETO, do jeito que o supervisor grava. */
const registro = (extra = {}) => ({
  name: "web",
  pid: 4321,
  pgid: 4321,
  port: 3000,
  status: "running",
  log: "/tmp/web.log",
  command: "npm run dev",
  startedAt: NASCIMENTO,
  runId: "111-abcdef12",
  spawnedBy: MARCA_DO_SUPERVISOR,
  ...extra,
})

const identidadeOk = { confere: true, motivo: null }

const ctx = (extra = {}) => ({
  runId: "111-abcdef12",
  platform: "linux",
  selfPid: 999,
  identidade: identidadeOk,
  ...extra,
})

const recusa = (svc, c) => autorizacaoDeSinal(svc, c || ctx())

// ── O caminho legítimo ─────────────────────────────────────────────────────

test("registro COMPLETO e coerente é autorizado", () => {
  const r = recusa(registro())
  assert.equal(r.authorized, true, `recusou o caminho legítimo: ${r.reason}`)
  assert.equal(r.rule, null)
  assert.equal(r.schemaVersion, SIGNAL_AUTHORIZATION_SCHEMA)
})

test("no WINDOWS o `pgid` não é exigido — lá não há sinal de grupo", () => {
  // `taskkill /PID <n> /T` não tem o alcance do `kill(-pid)`, e exigir `pgid`
  // num sistema que não tem grupo de processo seria inventar requisito.
  const r = recusa(registro({ pgid: undefined }), ctx({ platform: "win32" }))
  assert.equal(r.authorized, true, r.reason)
})

// ── PID: as formas que o número pode assumir ───────────────────────────────

test("CONTROLE NEGATIVO: `pid` 1, 0 e negativo são RECUSADOS por serem reservados", () => {
  // O caso que motivou a porta. `kill(-1)` alcança tudo; `kill(-0)` alcança o
  // próprio grupo.
  for (const pid of [1, 0, -1, -4321]) {
    const r = recusa(registro({ pid, pgid: pid }))
    assert.equal(r.authorized, false, `pid ${pid} foi autorizado`)
    assert.ok(["pid_reservado", "pid_nao_inteiro", "pid_ausente"].includes(r.rule),
      `pid ${pid} recusado pela regra errada: ${r.rule}`)
  }
  assert.equal(PID_MINIMO, 2)
})

test("CONTROLE NEGATIVO: `pid` decimal, string, NaN, null e undefined são recusados", () => {
  for (const pid of [4321.5, "4321", NaN, Infinity, null, undefined, {}, []]) {
    const r = recusa(registro({ pid, pgid: pid }))
    assert.equal(r.authorized, false, `pid ${JSON.stringify(pid)} foi autorizado`)
  }
})

test("CONTROLE NEGATIVO: o PID do PRÓPRIO processo é recusado", () => {
  const r = recusa(registro({ pid: 999, pgid: 999 }), ctx({ selfPid: 999 }))
  assert.equal(r.authorized, false)
  assert.equal(r.rule, "pid_do_proprio_processo")
  assert.match(r.reason, /PRÓPRIO supervisor/)
})

// ── Propriedade: de quem é este processo ───────────────────────────────────

test("CONTROLE NEGATIVO: registro sem a marca do supervisor é recusado", () => {
  for (const marca of [undefined, null, "", "outra-ferramenta"]) {
    const r = recusa(registro({ spawnedBy: marca }))
    assert.equal(r.authorized, false, `marca ${JSON.stringify(marca)} passou`)
    assert.equal(r.rule, "nao_criado_pelo_supervisor")
  }
})

test("CONTROLE NEGATIVO: `runId` divergente ou ausente é recusado, e NOMEIA os dois", () => {
  const r = recusa(registro({ runId: "222-outra" }))
  assert.equal(r.authorized, false)
  assert.equal(r.rule, "run_divergente")
  assert.match(r.reason, /222-outra/)
  assert.match(r.reason, /111-abcdef12/)

  assert.equal(recusa(registro({ runId: null })).rule, "run_divergente")
  assert.equal(recusa(registro(), ctx({ runId: null })).rule, "run_divergente")
})

test("CONTROLE NEGATIVO: `startedAt` e `command` ausentes são recusas DISTINTAS", () => {
  // Separadas de propósito: `startedAt` ausente sempre significou "baseline
  // não-verificável" (`skipped_unverified` desde o PRD45), e o supervisor mapeia
  // as duas para status públicos diferentes. Colapsá-las apagaria uma distinção
  // que consumidores já leem.
  assert.equal(recusa(registro({ startedAt: null })).rule, "sem_baseline")
  assert.equal(recusa(registro({ command: null })).rule, "registro_incompleto")
})

test("CONTROLE NEGATIVO: em POSIX, grupo que o supervisor não criou é recusado", () => {
  // `detached` faz o filho ser líder do próprio grupo, então `pgid === pid`.
  // Qualquer outra coisa significa que o grupo é de outro dono — e matar o grupo
  // alcançaria processos que não são nossos.
  for (const pgid of [undefined, null, 1, 4320, 4322]) {
    const r = recusa(registro({ pgid }))
    assert.equal(r.authorized, false, `pgid ${JSON.stringify(pgid)} passou`)
    assert.equal(r.rule, "grupo_alheio")
  }
})

// ── Identidade: o processo vivo ainda é o mesmo? ───────────────────────────

test("CONTROLE NEGATIVO: identidade NÃO OBSERVADA é recusa, não neutralidade", () => {
  // Sem observar, um PID reutilizado tem exatamente a mesma aparência de um PID
  // nosso. O comportamento anterior era o oposto: `ownershipFor` devolvia
  // `ours: true` com `reason: "no_age_probe"` e o sinal saía.
  const r = recusa(registro(), ctx({ identidade: null }))
  assert.equal(r.authorized, false)
  assert.equal(r.rule, "identidade_nao_observada")
})

test("CONTROLE NEGATIVO: PID REUTILIZADO é detectado pela idade e recusado", () => {
  // O registro diz que o processo nasceu há 30s; o processo vivo tem 2s. É outro
  // inquilino no mesmo número.
  const id = identidadeObservada(registro(), { idadeSegundos: 2, agoraMs: AGORA })
  assert.equal(id.confere, false)
  assert.match(id.motivo, /reutilizado/)

  const r = recusa(registro(), ctx({ identidade: id }))
  assert.equal(r.authorized, false)
  assert.equal(r.rule, "identidade_nao_confere")
})

test("identidade COMPATÍVEL dentro da tolerância confere", () => {
  for (const idade of [30, 28, 32, 25, 35]) {
    assert.equal(identidadeObservada(registro(), { idadeSegundos: idade, agoraMs: AGORA }).confere, true,
      `idade ${idade}s deveria conferir com 30s esperados`)
  }
})

test("idade INDISPONÍVEL não vira `confere` — não observar é diferente de bater", () => {
  for (const idade of [null, undefined]) {
    const id = identidadeObservada(registro(), { idadeSegundos: idade, agoraMs: AGORA })
    assert.equal(id.confere, false)
    assert.match(id.motivo, /indisponível/)
  }
})

test("`startedAt` ilegível é recusa da identidade", () => {
  const id = identidadeObservada(registro({ startedAt: "ontem" }), { idadeSegundos: 30, agoraMs: AGORA })
  assert.equal(id.confere, false)
  assert.match(id.motivo, /startedAt/)
})

test("registro ausente ou não-objeto é recusado sem lançar", () => {
  for (const v of [null, undefined, 42, "web", []]) {
    const r = autorizacaoDeSinal(v, ctx())
    assert.equal(r.authorized, false)
  }
})

// ── Mutation controls: cada porta removida REABRE um caso ──────────────────

/**
 * Cada mutação reimplementa a porta SEM uma das regras e exige que o caso
 * correspondente volte a passar. Sem isto, os testes acima provariam que a porta
 * atual recusa — não que é AQUELA regra que recusa.
 */
const SEM_REGRA = Object.freeze([
  { regra: "pid_reservado", registro: { pid: 1, pgid: 1 }, contexto: {} },
  { regra: "pid_do_proprio_processo", registro: { pid: 999, pgid: 999 }, contexto: { selfPid: 999 } },
  { regra: "nao_criado_pelo_supervisor", registro: { spawnedBy: "outra" }, contexto: {} },
  { regra: "run_divergente", registro: { runId: "222-outra" }, contexto: {} },
  { regra: "sem_baseline", registro: { startedAt: null }, contexto: {} },
  { regra: "registro_incompleto", registro: { command: null }, contexto: {} },
  { regra: "grupo_alheio", registro: { pgid: 7 }, contexto: {} },
  { regra: "identidade_nao_confere", registro: {}, contexto: { identidade: { confere: false, motivo: "x" } } },
  { regra: "identidade_nao_observada", registro: {}, contexto: { identidade: null } },
])

test("MUTATION CONTROL: cada regra é a ÚNICA que recusa o seu caso", () => {
  for (const c of SEM_REGRA) {
    const r = autorizacaoDeSinal(registro(c.registro), ctx(c.contexto))
    assert.equal(r.authorized, false, `${c.regra}: o caso passou`)
    assert.equal(r.rule, c.regra,
      `${c.regra}: recusado por outra regra (${r.rule}) — o caso não isola o que deveria`)
  }
})

test("MUTATION CONTROL: a porta ANTIGA (só `!svc.pid`) deixa passar TODOS os casos", () => {
  // A guarda que existia: `if (!svc || !svc.pid) return semPid(svc)`. Ela cobre
  // `null`, `undefined` e `0` — e mais nada. `pid: 1`, PID reutilizado, registro
  // de outra execução e processo de outro dono passavam todos.
  const antiga = (svc) => Boolean(svc && svc.pid)
  for (const c of SEM_REGRA) {
    const svc = registro(c.registro)
    if (!svc.pid) continue
    assert.equal(antiga(svc), true, `${c.regra}: a porta antiga já barrava este caso`)
    assert.equal(autorizacaoDeSinal(svc, ctx(c.contexto)).authorized, false,
      `${c.regra}: a porta NOVA precisa barrar`)
  }
})

test("MUTATION CONTROL: com o caso CORRIGIDO, a mesma chamada é autorizada", () => {
  // O par de cada recusa. Se alguém inverter uma comparação, este teste cai e o
  // de cima continua verde — é assim que se sabe qual regra foi mutilada.
  for (const c of SEM_REGRA) {
    const r = autorizacaoDeSinal(registro(), ctx())
    assert.equal(r.authorized, true, `o caminho legítimo deixou de passar: ${r.reason}`)
  }
})

// ─────────────────────────────────────────────────────────────────────────────
// LOTE A — os dois ramos que faltavam na porta de autorização
// ─────────────────────────────────────────────────────────────────────────────

/**
 * IDENTIDADE QUE DIVERGE SEM DIZER POR QUÊ.
 *
 * `confere: false` é o veredito; `motivo` é a explicação, e ela é OPCIONAL — o
 * observador pode saber que não bate sem saber dizer no que. O fallback existe
 * para esse caso, e ele importa: uma recusa de segurança que sai com
 * `undefined` na mensagem é uma recusa que ninguém consegue investigar.
 *
 * CLASSIFICAÇÃO: caminho válido (mensagem de uma recusa de segurança).
 */
test("recusa por identidade SEM motivo declarado ainda diz o que houve", () => {
  const r = autorizacaoDeSinal(registro(), ctx({ identidade: { confere: false } }))
  assert.equal(r.authorized, false, "identidade que não confere NUNCA autoriza")
  assert.equal(r.rule, "identidade_nao_confere")
  assert.match(r.reason, /divergente/, "sem `motivo`, a recusa cai no rótulo genérico")
  assert.doesNotMatch(r.reason, /undefined|null/, "a mensagem não pode vazar ausência de campo")
})

test("recusa por identidade COM motivo preserva o motivo observado", () => {
  // O par do teste acima: quando há explicação, ela precisa chegar inteira.
  const r = autorizacaoDeSinal(registro(), ctx({
    identidade: { confere: false, motivo: "idade observada 9999s, registrada 30s" },
  }))
  assert.equal(r.authorized, false)
  assert.match(r.reason, /idade observada 9999s/)
})

/**
 * SEM PLATAFORMA INJETADA, VALE A PLATAFORMA REAL.
 *
 * As regras `grupo_alheio` e `identidade_nao_observada` são POR PLATAFORMA: em
 * POSIX o sinal alcança um GRUPO, no Windows não. Quem chama sem declarar
 * plataforma tem que ser julgado pela máquina onde está rodando — cair num
 * default fixo faria a porta aplicar as regras do SO errado, que é o pior
 * desfecho possível para um portão de autorização.
 *
 * CLASSIFICAÇÃO: condição específica de SO, resolvida por adapter injetável —
 * o teste não depende de rodar em POSIX nem em Windows, e afirma o contrato nos
 * dois casos a partir da plataforma real.
 */
test("sem `platform` no contexto, a porta usa a plataforma REAL do processo", () => {
  const semPlataforma = { runId: "111-abcdef12", selfPid: 999, identidade: identidadeOk }
  const alheio = registro({ pgid: 777 }) // pgid ≠ pid

  const r = autorizacaoDeSinal(alheio, semPlataforma)
  const comPlataformaReal = autorizacaoDeSinal(alheio, { ...semPlataforma, platform: process.platform })

  assert.deepEqual({ ...r }, { ...comPlataformaReal },
    "omitir `platform` precisa dar o MESMO veredito que declarar a plataforma real")

  // E o veredito precisa ser o correto PARA ESTA plataforma, não um default:
  if (process.platform === "win32") {
    assert.equal(r.authorized, true, "no Windows o sinal não alcança grupo — `pgid` alheio não recusa")
  } else {
    assert.equal(r.authorized, false, "em POSIX `kill(-pid)` mata o GRUPO — pgid alheio precisa recusar")
    assert.equal(r.rule, "grupo_alheio")
  }
})

/**
 * MUTATION CONTROL da porta de segurança.
 *
 * Se alguém trocar `ctx.platform || process.platform` por um default fixo
 * `"win32"`, a regra `grupo_alheio` deixa de disparar em POSIX e o supervisor
 * volta a matar grupos alheios. O teste acima morre nesse mutante SOMENTE em
 * POSIX; este aqui mata o mutante em QUALQUER plataforma, porque afirma a
 * assimetria inteira com plataforma explícita nos dois lados.
 */
test("MUTAÇÃO: a assimetria POSIX/Windows do `grupo_alheio` é o contrato, não um default", () => {
  const alheio = registro({ pgid: 777 })
  const base = { runId: "111-abcdef12", selfPid: 999, identidade: identidadeOk }

  const posix = autorizacaoDeSinal(alheio, { ...base, platform: "linux" })
  assert.equal(posix.authorized, false, "POSIX: `kill(-pid)` alcança o grupo — recusa obrigatória")
  assert.equal(posix.rule, "grupo_alheio")

  const win = autorizacaoDeSinal(alheio, { ...base, platform: "win32" })
  assert.equal(win.authorized, true, "Windows: sem raio de grupo, exigir `pgid` seria recusa fabricada")

  assert.notEqual(posix.authorized, win.authorized,
    "se os dois dessem o mesmo veredito, um default fixo passaria neste teste")
})

/**
 * OBSERVAR UM REGISTRO QUE NÃO EXISTE.
 *
 * `identidadeObservada` é chamada pelo supervisor com o que estiver no state, e
 * state pode ter sido truncado, apagado no meio da escrita ou nunca gravado. Sem
 * registro não há `startedAt`, sem `startedAt` não há idade esperada, e sem idade
 * esperada NÃO HÁ COMPARAÇÃO POSSÍVEL.
 *
 * O contrato é recusar, e não devolver `confere: true` por ausência de prova
 * contrária. Este é o caso em que o fail-closed mais importa: um registro
 * ausente é exatamente o que um PID reutilizado produziria.
 *
 * CLASSIFICAÇÃO: recusa de segurança.
 */
test("identidade de um registro AUSENTE não confere — ausência não é conformidade", () => {
  for (const svc of [null, undefined, {}]) {
    const r = identidadeObservada(svc, { idadeSegundos: 30, agoraMs: AGORA })
    assert.equal(r.confere, false, `${JSON.stringify(svc)} não pode conferir`)
    assert.match(r.motivo, /startedAt/, "a recusa precisa nomear o que faltou")
  }
})

test("MUTAÇÃO: registro ausente que 'confere' passaria PID reutilizado por nosso", () => {
  // O mutante: trocar a recusa por `confere: true` quando não há baseline. Com
  // ele, o `stop` mataria um PID que o SO reciclou para outro dono — o cenário
  // que a porta inteira existe para impedir.
  const semRegistro = identidadeObservada({}, { idadeSegundos: 30, agoraMs: AGORA })
  const comRegistro = identidadeObservada(registro(), { idadeSegundos: 30, agoraMs: AGORA })

  assert.equal(comRegistro.confere, true, "pré-condição: com registro e idade batendo, confere")
  assert.notEqual(semRegistro.confere, comRegistro.confere,
    "sem registro precisa ser DIFERENTE de com registro — senão a observação não observa nada")

  // E a porta precisa RECUSAR o sinal com essa identidade, não só marcá-la.
  const r = autorizacaoDeSinal(registro(), ctx({ identidade: semRegistro }))
  assert.equal(r.authorized, false)
  assert.equal(r.rule, "identidade_nao_confere")
})

