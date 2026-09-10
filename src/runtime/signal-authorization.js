/**
 * AUTORIZAÇÃO PARA SINALIZAR UM PROCESSO — RC2 Fase 1.
 *
 * ═══ A VULNERABILIDADE ═══
 *
 * `doKill` fazia, no caminho POSIX:
 *
 *     kill(-svc.pid, "SIGTERM")
 *
 * O sinal negativo é o que mata o GRUPO, e é intencional: o supervisor spawna
 * `detached`, então o filho é líder do próprio grupo e matar o grupo alcança os
 * netos. O problema é o que acontece quando `svc.pid` não é o que se supõe:
 *
 *   • `pid === 1` → `kill(-1, …)` sinaliza TODO processo que o usuário pode
 *     sinalizar. Num runner de CI isso inclui o agente que executa o job;
 *   • `pid === 0` → `kill(-0, …)` é `kill(0, …)`, que sinaliza o PRÓPRIO grupo
 *     de quem chama — o supervisor se mata junto;
 *   • PID REUSADO → o número está no registro, mas o processo vivo é outro. O
 *     SO reaproveita PIDs, e um registro velho aponta para um inquilino novo.
 *
 * No Windows o caminho é `taskkill /PID <n> /T`, que não tem esse alcance — o
 * que explica por que só o POSIX carrega o risco. A guarda vale para os dois
 * mesmo assim: matar o processo errado é errado em qualquer sistema.
 *
 * ═══ O QUE ESTA PORTA EXIGE ═══
 *
 * Autorizar um sinal não é validar um número. É provar que o processo alvo é o
 * que este supervisor criou, nesta execução, e que ele ainda é o mesmo.
 *
 * FALHA FECHADO em qualquer dúvida, e a consequência é deliberada: processo não
 * comprovado é DETECTADO e REPORTADO, nunca morto. Um órfão que sobrevive é um
 * problema visível; um processo alheio morto é um dano invisível.
 *
 * ═══ O QUE ESTA PORTA NÃO AFIRMA ═══
 *
 * Ela NÃO afirma que este defeito matou o runner do Ubuntu no CI. Os dois
 * arquivos de teste em voo naquele momento não spawnam nem matam processo, e
 * jobs do GitHub rodam em máquinas separadas — `pytest` e `test-node-next` não
 * poderiam ter morrido pelo mesmo sinal. O mecanismo de cada job continua por
 * provar. Isto aqui é uma vulnerabilidade real, corrigida por mérito próprio.
 */

export const SIGNAL_AUTHORIZATION_SCHEMA = "gstack.signal-authorization.v1"

/** A marca que o supervisor grava ao criar o processo. Registro sem ela não é dele. */
export const MARCA_DO_SUPERVISOR = "gstack-runtime-supervisor"

/**
 * O menor PID que pode ser sinalizado.
 *
 * `1` é o init do sistema, e `-1` é o curinga que alcança tudo. Nenhum dos dois
 * é alvo legítimo, e a diferença entre "PID 1" e "todos os processos" é um sinal
 * de menos.
 */
export const PID_MINIMO = 2

const ehInteiroPositivo = (v) => typeof v === "number" && Number.isInteger(v) && v > 0

/**
 * As regras, em ordem de leitura. A PRIMEIRA que dispara é a recusa.
 *
 * Cada uma responde a uma pergunta diferente, e nenhuma cobre a outra: um PID
 * válido pode ser de outro dono; um dono correto pode ter registro velho; um
 * registro fresco pode apontar para PID reutilizado.
 */
const RECUSAS = Object.freeze([
  {
    id: "sem_registro",
    quando: (svc) => !svc || typeof svc !== "object",
    motivo: () => "registro ausente — não há o que autorizar",
  },
  {
    id: "pid_ausente",
    quando: (svc) => svc.pid === null || svc.pid === undefined,
    motivo: () => "registro sem `pid`",
  },
  {
    id: "pid_nao_inteiro",
    quando: (svc) => !ehInteiroPositivo(svc.pid),
    motivo: (svc) => `\`pid\` precisa ser inteiro positivo, veio ${JSON.stringify(svc.pid)} (${typeof svc.pid})`,
  },
  {
    id: "pid_reservado",
    quando: (svc) => svc.pid < PID_MINIMO,
    motivo: (svc) => `\`pid\` ${svc.pid} é reservado — em POSIX o sinal de grupo viraria \`kill(-${svc.pid})\`, que alcança init ou TODOS os processos`,
  },
  {
    id: "pid_do_proprio_processo",
    quando: (svc, ctx) => svc.pid === ctx.selfPid,
    motivo: (svc) => `\`pid\` ${svc.pid} é o do PRÓPRIO supervisor — sinalizá-lo mataria quem está parando`,
  },
  {
    id: "nao_criado_pelo_supervisor",
    quando: (svc) => svc.spawnedBy !== MARCA_DO_SUPERVISOR,
    motivo: (svc) => `registro não declara ter sido criado pelo supervisor (\`spawnedBy\`=${JSON.stringify(svc.spawnedBy)})`,
  },
  {
    id: "run_divergente",
    quando: (svc, ctx) => !svc.runId || svc.runId !== ctx.runId,
    motivo: (svc, ctx) => `registro é da execução \`${svc.runId}\`, e quem pede o sinal é a \`${ctx.runId}\``,
  },
  {
    // SEPARADA de `registro_incompleto` de proposito: `startedAt` ausente sempre
    // significou "baseline nao-verificavel" (`skipped_unverified` desde o
    // PRD45), e colapsar as duas apagaria uma distincao que consumidores leem.
    id: "sem_baseline",
    quando: (svc) => !svc.startedAt,
    motivo: () => "registro sem `startedAt` — sem baseline não há identidade a conferir",
  },
  {
    id: "registro_incompleto",
    quando: (svc) => !svc.command,
    motivo: () => "registro incompleto — sem `command` não há como conferir identidade",
  },
  {
    // O supervisor spawna `detached`, então o filho É líder do próprio grupo e
    // `pgid === pid`. Se o registro diz outra coisa, o grupo não foi criado por
    // ele — e matar o grupo alcançaria processos de outro dono.
    id: "grupo_alheio",
    quando: (svc, ctx) => ctx.platform !== "win32" && svc.pgid !== svc.pid,
    motivo: (svc) => `em POSIX o grupo precisa ter sido criado pelo supervisor (\`pgid\`=${JSON.stringify(svc.pgid)} ≠ \`pid\`=${svc.pid})`,
  },
  {
    id: "identidade_nao_confere",
    quando: (svc, ctx) => ctx.identidade && ctx.identidade.confere === false,
    motivo: (svc, ctx) => `identidade observada não bate com o registro: ${ctx.identidade.motivo || "divergente"}`,
  },
  {
    // EXIGIDA SÓ ONDE HÁ RAIO DE ALCANCE, e a assimetria é medida, não de
    // conveniência.
    //
    // Em POSIX o sinal é `kill(-pid)`, que atinge um GRUPO: um PID reutilizado
    // leva junto processos de outro dono. Lá a observação é obrigatória, e
    // `ps -o etimes= -p <pid>` custa milissegundos.
    //
    // No Windows o sinal é `taskkill /PID <n> /T`, que atinge aquele processo e
    // a árvore dele — não há curinga de grupo. E não existe sonda barata:
    // `wmic` foi REMOVIDO do Windows 11 (medido: ENOENT) e
    // `(Get-Process -Id N).StartTime` levou 10,5 SEGUNDOS numa única chamada.
    // Cobrar observação lá tornaria todo `stop` inutilizável para proteger de um
    // risco que aquele caminho não tem.
    id: "identidade_nao_observada",
    quando: (svc, ctx) => ctx.platform !== "win32" && !ctx.identidade,
    motivo: () => "identidade do processo vivo não foi observada — em POSIX o sinal alcança o GRUPO, e sem observar, PID reutilizado passaria por dono",
  },
])

/**
 * Autoriza — ou recusa — sinalizar o processo do registro.
 *
 * `ctx.identidade` é o resultado de OLHAR o processo vivo e comparar com o
 * registro. Ele é obrigatório: sem observação, um PID reutilizado tem exatamente
 * a mesma aparência de um PID nosso.
 */
export function autorizacaoDeSinal(svc, ctx = {}) {
  const contexto = {
    runId: ctx.runId,
    platform: ctx.platform || process.platform,
    selfPid: ctx.selfPid === undefined ? process.pid : ctx.selfPid,
    identidade: ctx.identidade,
  }
  const achado = RECUSAS.find((r) => r.quando(svc || {}, contexto))
  if (!achado) return congelar({ authorized: true, reason: null, rule: null })
  return congelar({ authorized: false, reason: achado.motivo(svc || {}, contexto), rule: achado.id })
}

const congelar = (campos) => Object.freeze({ schemaVersion: SIGNAL_AUTHORIZATION_SCHEMA, ...campos })

/**
 * A identidade observada do processo vivo, comparada com o registro.
 *
 * `idadeSegundos` é a idade REAL do processo. Um PID reutilizado nasceu depois
 * do `startedAt` do registro, então a idade observada é MENOR — e é essa
 * diferença que o denuncia. Idade indisponível NÃO vira "confere": vira
 * `confere: false` com o motivo, porque não observar é diferente de observar e
 * bater.
 */
const PROBLEMAS_DA_OBSERVACAO = Object.freeze([
  {
    quando: (r) => Number.isNaN(r.registrado),
    motivo: () => "registro sem `startedAt` legível",
  },
  {
    // Nao observar e DIFERENTE de observar e bater. `null` aqui virava "confere"
    // em qualquer implementacao que tratasse ausencia como neutro.
    quando: (r) => r.idade === null || r.idade === undefined,
    motivo: () => "idade do processo vivo indisponível — não observar não é observar e bater",
  },
  {
    quando: (r) => r.delta > r.tolerancia,
    motivo: (r) => `idade observada ${r.idade.toFixed(1)}s difere da esperada ${r.esperada.toFixed(1)}s — PID provavelmente reutilizado`,
  },
])

export function identidadeObservada(svc, { idadeSegundos, agoraMs = Date.now(), toleranciaSeg = 10 } = {}) {
  const registrado = svc && svc.startedAt ? Date.parse(svc.startedAt) : NaN
  const esperada = (agoraMs - registrado) / 1000
  const r = {
    registrado,
    idade: idadeSegundos,
    esperada,
    tolerancia: toleranciaSeg,
    delta: Math.abs(idadeSegundos - esperada),
  }
  const achado = PROBLEMAS_DA_OBSERVACAO.find((x) => x.quando(r))
  if (achado) return { confere: false, motivo: achado.motivo(r), deltaSeg: r.delta }
  return { confere: true, motivo: null, deltaSeg: r.delta }
}
