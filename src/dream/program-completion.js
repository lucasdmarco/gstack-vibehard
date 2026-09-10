/**
 * OS ESTADOS DE CONCLUSÃO DE UM PROGRAMA — e por que "pronto" precisava de mais
 * de um nome (PRD54 S54.4).
 *
 * O CICLO QUE ISTO QUEBRA. O portão de entrada do PRD54 exigia PRD53 concluído,
 * e o PRD53 só concluía com evidência que nasce FORA desta máquina: uma run de
 * CI cross-OS, uma sessão real do Codex negando um comando, uma imagem sem
 * GStack instalado. Nenhuma dessas depende de escrever código — e todas
 * bloqueavam o código. O programa mais pesado da fila ficava parado esperando
 * uma máquina que ninguém tinha.
 *
 * O erro estava em tratar "terminei o que controlo" e "está certificado" como a
 * mesma coisa. São dois fatos diferentes sobre o mesmo commit, e colapsá-los num
 * booleano obriga a escolher entre mentir (declarar pronto sem certificar) e
 * travar (não começar o próximo até certificar). A escada abaixo recusa as duas.
 *
 * O QUE NÃO MUDA: `fully_validated` continua exigindo TUDO, e é ele que rege o
 * release. Começar o PRD54 com o PRD53 `local_complete` não antecipa nenhuma
 * afirmação pública — antecipa apenas o trabalho.
 */

export const PROGRAM_COMPLETION_SCHEMA = "gstack.program-completion.v1"

/**
 * A escada, do chão ao topo. ORDENADA de propósito: `indiceDoEstado` compara
 * posições, e um vocabulário sem ordem obrigaria cada chamador a reinventá-la.
 */
export const ESTADOS_DO_PROGRAMA = Object.freeze([
  // Ainda há critério LOCAL aberto — o que falta está ao alcance de quem edita.
  "in_progress",
  // Tudo o que este repositório controla está fechado e provado NESTE commit.
  // É o que autoriza o programa seguinte a COMEÇAR, e nada além disso.
  "local_complete",
  // `local_complete` mais pelo menos um blocker externo declarado e aberto. Não
  // é um estado pior que `local_complete`: é o mesmo trabalho, com a pendência
  // externa dita em voz alta em vez de escondida.
  "external_evidence_pending",
  // Nada depende de fora. Só este autoriza release.
  "fully_validated",
])

const NIVEL = Object.freeze(Object.fromEntries(ESTADOS_DO_PROGRAMA.map((e, i) => [e, i])))

/** A posição de um estado na escada, ou -1 se o nome não é do vocabulário. */
export const indiceDoEstado = (estado) => (estado in NIVEL ? NIVEL[estado] : -1)

/** `estado` alcança pelo menos `minimo`? Comparação por POSIÇÃO, nunca por igualdade. */
export function alcanca(estado, minimo) {
  const a = indiceDoEstado(estado)
  const b = indiceDoEstado(minimo)
  // Nome fora do vocabulário nunca "alcança" nada: um typo não pode virar
  // permissão. `-1 >= 0` já seria falso, mas a intenção fica escrita.
  return a >= 0 && b >= 0 && a >= b
}

/**
 * O estado de um programa, a partir do que foi medido.
 *
 * `localOpen` são os critérios LOCAIS ainda abertos; `externalPending`, os
 * blockers que nascem fora. A ordem das perguntas é o contrato: enquanto houver
 * critério local aberto, pendência externa é irrelevante — não se declara
 * "esperando o mundo" quem ainda tem trabalho na mão.
 */
export function estadoDoPrograma({ localOpen = [], externalPending = [] } = {}) {
  if (localOpen.length > 0) return "in_progress"
  if (externalPending.length > 0) return "external_evidence_pending"
  return "fully_validated"
}

/**
 * O relatório completo, com as listas que sustentam o estado.
 *
 * `localComplete` é derivado e sai separado porque é a pergunta que o portão do
 * programa SEGUINTE faz — e ele não deve precisar saber que
 * `external_evidence_pending` também conta como local completo.
 */
export function relatorioDoPrograma({ id, localOpen = [], externalPending = [] } = {}) {
  const state = estadoDoPrograma({ localOpen, externalPending })
  return {
    schemaVersion: PROGRAM_COMPLETION_SCHEMA,
    id: id || null,
    state,
    localComplete: alcanca(state, "local_complete"),
    fullyValidated: state === "fully_validated",
    localOpen,
    externalPending,
    // A razão viaja junto: um estado sem motivo obriga quem lê a ir procurar, e
    // é assim que blocker externo vira folclore de sessão.
    reason: motivoDoEstado(state, localOpen, externalPending),
  }
}

function motivoDoEstado(state, localOpen, externalPending) {
  if (state === "in_progress") return `${localOpen.length} critério(s) local(is) aberto(s): ${localOpen.join(", ")}`
  if (state === "external_evidence_pending") {
    return `local completo; ${externalPending.length} evidência(s) que só nasce(m) fora: ${externalPending.join(", ")}`
  }
  return "nada depende de fora"
}
