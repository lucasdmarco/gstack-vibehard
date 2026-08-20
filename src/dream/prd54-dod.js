/**
 * O DoD DO PRD54 — o que a SAÍDA cobra (S54.4).
 *
 * O §2.2 saiu do portão de entrada porque exigia o próprio entregável: pedia que
 * toda MISSÃO fixasse `sourceCommit` e `workspaceSnapshotHash`, e o motor de
 * missões é o que o PRD54 constrói. Entrada que exige o entregável nunca abre —
 * e portão que ninguém pode atravessar não é rigor, é ausência de portão.
 *
 * MUDAR DE LUGAR NÃO É AFROUXAR, e este arquivo é a prova disso. A invariante
 * ficou MAIS exigente ao virar saída: eram duas frases no critério de entrada,
 * são cinco obrigações aqui, cada uma com o que reprova.
 *
 * A regra que rege tudo: AUSÊNCIA REPROVA. Um campo que não existe não é um
 * campo neutro — é uma missão que não sabe de onde veio, e o §2.2 chama isso de
 * evidência parcial tratada como conclusão.
 *
 * O QUE ESTE LEDGER NÃO FAZ: não deixa `fully_validated` acontecer por trabalho
 * local. As cinco obrigações do §2.2 são locais e fecham aqui; a certificação
 * continua exigindo CI final, máquina limpa, enforcement real, token rotacionado
 * e evidence pack — e essas moram em `EXIGENCIAS_DE_CERTIFICACAO`, separadas de
 * propósito, para que ninguém as confunda com dívida de código.
 */

import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { relatorioDoPrograma } from "./program-completion.js"
import { ledgerDoP0Runtime } from "../runtime/lifecycle-proof-ledger.js"

export const PRD54_DOD_SCHEMA = "gstack.prd54.dod.v1"

const t = (file, name) => ({ file: join("tests", file), name })

/**
 * §2.2 — as CINCO obrigações da missão, cada uma com evidência própria.
 *
 * Enquanto o motor de missões não existir, todas são `unproved`, e isso é o
 * estado correto de um critério de SAÍDA num programa que começou agora. O que
 * mudou em relação ao portão de entrada não é a exigência: é o momento em que
 * ela é cobrada.
 */
export const OBRIGACOES_DO_22 = Object.freeze([
  {
    id: "missao_fixa_source_commit",
    exige: "toda missão criada pelo motor fixa `sourceCommit` na criação",
    reprovaQuando: "existe missão sem `sourceCommit`, ou o campo é preenchido depois do início",
    evidence: [],
  },
  {
    id: "missao_fixa_workspace_snapshot",
    exige: "toda missão fixa `workspaceSnapshotHash` e os paths observados",
    reprovaQuando: "existe missão sem `workspaceSnapshotHash`, ou com hash de árvore diferente da observada",
    evidence: [],
  },
  {
    id: "drift_bloqueia_promocao",
    exige: "mudança do workspace durante a execução BLOQUEIA promoção e produz `workspace_changed` + checkpoint",
    reprovaQuando: "uma missão promove resultado depois de o workspace ter mudado",
    // A metade que JÁ existe: o guard do `verify` prova a mecânica de detecção
    // contra árvore real. O que falta é a missão consumi-la para decidir
    // promoção — a detecção sem consequência não fecha esta obrigação.
    evidence: [t("verify_workspace_guard.test.js", "árvore mudando DURANTE o run derruba o veredito para `inconclusive`")],
    parcial: "detecção provada em `verify`; falta a missão usar o sinal para recusar promoção",
  },
  {
    id: "replay_valida_os_dois_valores",
    exige: "o replay de uma missão VALIDA `sourceCommit` e `workspaceSnapshotHash` antes de reexecutar",
    reprovaQuando: "replay aceita rodar sobre árvore diferente da que a missão fixou",
    evidence: [],
  },
  {
    id: "ausencia_reprova",
    exige: "missão sem `sourceCommit` ou sem `workspaceSnapshotHash` REPROVA o DoD — ausência nunca é neutra",
    reprovaQuando: "o motor aceita missão com qualquer um dos dois campos ausente",
    evidence: [],
  },
])

/**
 * §2.1 — o P0 de lifecycle, DERIVADO do ledger de provas.
 *
 * Não é uma cópia: o estado vem inteiro de `lifecycle-proof-ledger.js`, que já é
 * a fonte única das oito provas.
 */
export function obrigacaoDoP0Runtime(repoRoot) {
  const l = ledgerDoP0Runtime({ repoRoot })
  return {
    id: "p0_runtime_lifecycle",
    exige: "as 8 provas do §2.1 fechadas",
    state: l.complete ? "proved" : estadoDerivado(l),
    detail: `${l.proved.length}/${l.total} provadas; abertas: ${[...l.unproved, ...l.external].join(", ") || "nenhuma"}`,
    ledger: l,
  }
}

// `safe_detection` quando o que resta é decisão de produto, e não medição — ver
// `lifecycle-proof-ledger.js`. `unproved` quando falta experimento.
const estadoDerivado = (l) => (l.unproved.length > 0 ? "unproved" : "safe_detection")

/** O estado de UMA obrigação do §2.2, pela evidência que existe em disco. */
export function estadoDaObrigacao(o, repoRoot) {
  if (!o.evidence || o.evidence.length === 0) return { id: o.id, state: "unproved", missing: ["sem evidência: o motor de missões ainda não existe"] }
  const faltando = o.evidence.map((ev) => evidenciaAusente(ev, repoRoot)).filter(Boolean)
  if (faltando.length > 0) return { id: o.id, state: "unproved", missing: faltando }
  // Evidência presente mas declaradamente PARCIAL não fecha: meia obrigação
  // cumprida é obrigação aberta, e `parcial` existe para dizer o que falta.
  if (o.parcial) return { id: o.id, state: "partial", missing: [o.parcial] }
  return { id: o.id, state: "proved", missing: [] }
}

function evidenciaAusente(ev, repoRoot) {
  const caminho = join(repoRoot, ev.file)
  if (!existsSync(caminho)) return `${ev.file} não existe`
  const corpo = ler(caminho)
  return corpo.includes(ev.name) ? null : `${ev.file} não contém o teste "${ev.name}"`
}

const ler = (p) => { try { return readFileSync(p, "utf-8") } catch { return "" } }

/**
 * O que a CERTIFICAÇÃO exige, além do código.
 *
 * Separado das obrigações porque a natureza é outra: nenhuma destas se fecha
 * escrevendo software, e misturá-las com o DoD faria a lista de trabalho parecer
 * maior do que é — ou, pior, faria alguém tentar "resolver" no editor o que só
 * se resolve numa máquina limpa.
 */
export const EXIGENCIAS_DE_CERTIFICACAO = Object.freeze([
  { id: "ci_final_no_sha_candidato", exige: "runtime-compat verde no SHA final, pós-PRD54" },
  { id: "clean_machine", exige: "certificação em máquina/imagem sem GStack instalado" },
  { id: "enforcement_real", exige: "hook do Codex NEGANDO um comando em sessão real" },
  { id: "token_npm_rotacionado", exige: "token npm exposto revogado e substituído" },
  { id: "evidence_pack_final", exige: "evidence pack do PRD54 gerado e ancorado no commit final" },
])

/**
 * O DoD inteiro.
 *
 * `localComplete` fala só das obrigações que este repositório fecha — é o que
 * diz se o PRD54 terminou o próprio trabalho. `fullyValidated` exige também as
 * exigências de certificação, e é ele que autoriza release.
 */
export function dodDoPrd54({ repoRoot = process.cwd(), certificacoesFechadas = [] } = {}) {
  const p0 = obrigacaoDoP0Runtime(repoRoot)
  const s22 = OBRIGACOES_DO_22.map((o) => ({ ...estadoDaObrigacao(o, repoRoot), exige: o.exige, reprovaQuando: o.reprovaQuando }))
  const abertas = [...s22.filter((o) => o.state !== "proved").map((o) => o.id), ...(p0.state === "proved" ? [] : [p0.id])]
  const certificacoesAbertas = EXIGENCIAS_DE_CERTIFICACAO
    .filter((e) => !certificacoesFechadas.includes(e.id)).map((e) => e.id)

  return {
    schemaVersion: PRD54_DOD_SCHEMA,
    completion: relatorioDoPrograma({ id: "PRD54", localOpen: abertas, externalPending: certificacoesAbertas }),
    p0Runtime: p0,
    obrigacoes22: s22,
    certificacoes: EXIGENCIAS_DE_CERTIFICACAO.map((e) => ({ ...e, closed: certificacoesFechadas.includes(e.id) })),
  }
}
