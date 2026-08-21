/**
 * A FACHADA do motor de missão — a única porta de entrada de `src/mission/**`.
 *
 * Módulo de fora importa DAQUI, nunca de um internals. A razão não é estética: um
 * import direto a `src/mission/lease.js` amarra quem chama à estrutura interna do
 * motor, e a partir daí mover um arquivo vira quebra de contrato. Com a fachada,
 * o que é público é o que está escrito aqui — e é uma lista curta, revisável de
 * uma olhada.
 *
 * O QUE ESTA FACHADA NÃO FAZ: não reexporta schema do PRD52. Quem precisa
 * validar uma lease importa `src/meta/mission-schemas.js` direto. Reexportar
 * daqui criaria um segundo caminho para o mesmo contrato, e dois caminhos para a
 * mesma verdade é como uma delas envelhece sem ninguém ver.
 *
 * A fronteira que protege isto é verificável em `src/meta/prd52-boundaries.js`.
 */

export {
  // S54.4a — identidade
  criarMissao,
  transicionar,
  divergenciaDaMissao,
  impressaoDaMissao,
  problemasDaIdentidade,
  identidadeValida,
  MISSION_IDENTITY_SCHEMA,
  ESTADOS_DA_MISSAO,
  CAMPOS_IMUTAVEIS,
  VERSOES_CONHECIDAS,
} from "./identity.js"

export {
  // S54.4b — ApprovalLease
  emitirLease,
  autorizacaoDaLease,
  consumirBudget,
  revogarLease,
  renovarLease,
  revokeLease,
  renewLease,
  origemDaLinhagem,
  LEASE_OPERACIONAL_SCHEMA,
  DIMENSOES_DE_BUDGET,
  MOTIVOS_DE_NEGACAO,
} from "./lease.js"

export {
  // S54.4c — Task Graph (ESTRUTURA: monta, valida, ordena, transiciona, serializa)
  construirTaskGraph,
  buildTaskGraph,
  ordemTopologica,
  transicionarNo,
  propagarBloqueio,
  recalcularProntidao,
  serializarGrafo,
  problemasDoPlano,
  idDoNo,
  TASK_GRAPH_SCHEMA,
  ESTADOS_DO_NO,
  ESTADO_INICIAL,
  ESTADOS_TERMINAIS,
  TRANSICOES,
} from "./task-graph.js"

export {
  // S54.4d — journal append-only com cadeia de hash (REGISTRA; não age)
  abrirJournal,
  registrarTentativa,
  registrarResultado,
  registrarCheckpoint,
  projetarCheckpoint,
  estadoDoJournal,
  replayDoJournal,
  verificarIntegridade,
  journalIntegro,
  desfechoDe,
  impressaoDoJournal,
  MISSION_JOURNAL_SCHEMA,
  TIPOS_DE_EVENTO,
  TIPOS_TERMINAIS,
} from "./journal.js"

export {
  // S54.4d — executor de UMA tentativa (adapter INJETADO; at-most-once)
  executarTentativa,
  anchorsDaMissao,
  MISSION_EXECUTOR_SCHEMA,
  RESULTADOS_DO_EXECUTOR,
  DESFECHOS_DO_ADAPTER,
} from "./executor.js"

export {
  // S54.4e — detector de drift (VERIFICA; não corrige)
  avaliarDrift,
  permiteAvancar,
  compararDimensao,
  classificarMudancas,
  normalizarCaminho,
  normalizarEol,
  DRIFT_SCHEMA,
  VEREDITOS,
  VEREDITO_LIMPO,
  DIMENSOES,
  RESIDUOS_IGNORADOS,
  ESPECIES_DE_MUDANCA,
  // S54.4f — o porto de verificação exigido por `executarTentativa`
  verificarDrift,
  problemasDoVeredito,
  vereditoDeDriftValido,
  ANCHORS_DA_MISSAO,
} from "./drift.js"

export {
  // S54.4e — adjudicação e promoção (DECIDE; não aplica)
  adjudicarPromocao,
  registrarPromocao,
  revogarPromocao,
  estadoDaPromocao,
  PROMOTION_SCHEMA,
  ESTADOS_DA_PROMOCAO,
  AUTORIDADES_DE_PROMOCAO,
  CAMPOS_DA_PROMOCAO,
  DIMENSOES_BLOQUEANTES,
} from "./promotion.js"
