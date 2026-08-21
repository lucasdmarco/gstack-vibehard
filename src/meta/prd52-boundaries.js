/**
 * A FRONTEIRA entre PRD52, PRD53 e PRD54 — agora TERRITORIAL (S54.4b-guard).
 *
 * O QUE ESTA GUARDA PROVAVA, E O QUE ELA PROVA AGORA. Ela nasceu no S52.G para
 * garantir que o PRD52 não escrevesse o motor autônomo por carona: os schemas do
 * §25 estavam prontos, e construir o motor em cima deles era a coisa mais natural
 * do mundo — e seria o PRD54 começando sem ninguém ter decidido que começou.
 *
 * O PRD54 começou, por decisão registrada. A guarda deixa de provar "o motor não
 * existe" e passa a provar "o motor só existe no território autorizado". A
 * exigência não afrouxou: antes bastava não haver motor em lugar nenhum; agora é
 * preciso que ele esteja num lugar só, que a porta seja uma só, e que cada
 * capacidade tenha sido liberada por fatia.
 *
 * O CONTRATO, em cinco linhas:
 *
 *   1. `src/mission/**` é o ÚNICO território do runtime operacional do PRD54.
 *   2. Os schemas do PRD52 ficam onde estão; `src/mission/**` os CONSOME e nunca
 *      os duplica. O PRD52 não importa o runtime.
 *   3. O PRD53 consome a interface pública para avaliar; não implementa nem possui.
 *   4. `src/mission/index.js` é a fachada. De fora, importa-se dela — nunca de um
 *      internals, nem por alias, reexport ou import dinâmico.
 *   5. Capacidade operacional nova só existe depois de entrar na allowlist, por
 *      fatia. A lista cresce por decisão, não por conveniência.
 */

import { readdirSync, readFileSync, existsSync } from "node:fs"
import { join } from "node:path"

export const PRD52_BOUNDARIES_SCHEMA = "gstack.prd52.boundaries.v2"

/** O território exclusivo do runtime, e a sua única porta. */
export const TERRITORIO_DO_MOTOR = "src/mission/"
export const FACHADA_PUBLICA = "src/mission/index.js"

/** O que cada programa POSSUI. Uma capacidade pertence a um só. */
export const PROGRAM_BOUNDARIES = Object.freeze({
  prd52: Object.freeze({
    owns: Object.freeze([
      "schemas de ApprovalLease, mission checkpoint e UsageObservation",
      "invariantes e validação fail-closed sobre esses schemas",
      "reconciliação de claims, recibos e validade de readiness",
      "matriz OS × Node com células not_run por ausência de evidência",
    ]),
    schemas: Object.freeze(["src/meta/mission-schemas.js", "src/meta/prd52-schemas.js"]),
    // O PRD52 descreve o que a missão PRECISA ser; se ele importasse o runtime,
    // a descrição passaria a depender da implementação que ela julga.
    mustNotImport: TERRITORIO_DO_MOTOR,
  }),
  prd53: Object.freeze({
    owns: Object.freeze(["avaliação adversarial", "critérios de promoção", "Scenario Lab"]),
    consumes: Object.freeze(["src/meta/prd52-schemas.js", FACHADA_PUBLICA]),
  }),
  prd54: Object.freeze({
    owns: Object.freeze([
      "missão e transições", "ApprovalLease", "Task Graph", "scheduler",
      "drain, revogação e lifecycle", "recovery e retomada",
    ]),
    territory: TERRITORIO_DO_MOTOR,
    facade: FACHADA_PUBLICA,
    consumes: Object.freeze(["src/meta/mission-schemas.js"]),
  }),
})

/**
 * O VOCABULÁRIO OPERACIONAL, com a fatia que autorizou cada capacidade.
 *
 * `fatia: null` significa NÃO AUTORIZADA — nem dentro do território. É o que
 * impede o motor de nascer inteiro de uma vez: cada capacidade entra quando a
 * fatia que a projetou chegar, com teste e revisão.
 *
 * A lista é de NOMES DE EXPORT, e não de palavras num regex de texto livre.
 * Procurar "scheduler" no fonte acusaria o comentário que explica por que ainda
 * não há scheduler — a guarda gritando com a própria documentação. Um export com
 * este nome, ao contrário, é capacidade de verdade: alguém pode chamá-lo.
 */
export const CAPACIDADES_OPERACIONAIS = Object.freeze([
  // ── S54.4a — identidade e transição da missão (entregue) ──
  { nome: "criarMissao", fatia: "S54.4a" },
  { nome: "transicionar", fatia: "S54.4a" },
  { nome: "divergenciaDaMissao", fatia: "S54.4a" },
  { nome: "impressaoDaMissao", fatia: "S54.4a" },

  // ── S54.4b — ApprovalLease (autorizada; em implementação) ──
  { nome: "emitirLease", fatia: "S54.4b" },
  { nome: "renovarLease", fatia: "S54.4b" },
  { nome: "revogarLease", fatia: "S54.4b" },
  { nome: "renewLease", fatia: "S54.4b" },
  { nome: "revokeLease", fatia: "S54.4b" },
  { nome: "autorizacaoDaLease", fatia: "S54.4b" },
  { nome: "consumirBudget", fatia: "S54.4b" },

  // ── S54.4c — Task Graph (autorizada; em implementação) ──
  //
  // O MÍNIMO desta fatia, e nada além. O Task Graph é ESTRUTURA: monta, valida,
  // ordena, transiciona nó e serializa. Ele não executa, não agenda e não
  // retoma — e por isso `agendarMissao`, `runMissionLoop`, `drenarMissao` e
  // `retomarMissao` continuam com `fatia: null` logo abaixo. Um grafo que
  // soubesse rodar a si mesmo já seria o scheduler, entrando por carona.
  { nome: "construirTaskGraph", fatia: "S54.4c" },
  { nome: "buildTaskGraph", fatia: "S54.4c" },
  { nome: "ordemTopologica", fatia: "S54.4c" },
  { nome: "transicionarNo", fatia: "S54.4c" },
  { nome: "propagarBloqueio", fatia: "S54.4c" },
  { nome: "serializarGrafo", fatia: "S54.4c" },

  // ── S54.4d — journal e checkpoint (autorizada; em implementação) ──
  //
  // A PRIMEIRA FATIA QUE TOCA EFEITO, e por isso a lista é a mais curta até
  // agora. O journal REGISTRA; ele não age. `registrarTentativa` grava a
  // intenção ANTES de qualquer efeito, e `registrarResultado` só aceita
  // desfecho de uma tentativa que já existe — é assim que "nenhum efeito antes
  // do registro" deixa de ser regra de conduta e vira estrutura.
  //
  // Nada aqui spawna, agenda ou retoma. `retomarMissao` continua `null` logo
  // abaixo: replay do journal RECONSTRÓI estado, e reconstruir não é retomar.
  { nome: "abrirJournal", fatia: "S54.4d" },
  { nome: "registrarTentativa", fatia: "S54.4d" },
  { nome: "registrarResultado", fatia: "S54.4d" },
  { nome: "registrarCheckpoint", fatia: "S54.4d" },
  { nome: "replayDoJournal", fatia: "S54.4d" },
  { nome: "estadoDoJournal", fatia: "S54.4d" },
  { nome: "verificarIntegridade", fatia: "S54.4d" },
  { nome: "projetarCheckpoint", fatia: "S54.4d" },
  // O executor de UMA tentativa. Singular no nome e no contrato: ele roda um
  // efeito injetado, uma vez, e devolve. Nao itera, nao agenda e nao retoma.
  { nome: "executarTentativa", fatia: "S54.4d" },

  // ── S54.4e — drift, adjudicação e promoção (autorizada; em implementação) ──
  //
  // A fatia mede e DECIDE; ela não aplica. `avaliarDrift` compara o que a missão
  // fixou com o que se observa; `adjudicarPromocao` julga evidência;
  // `registrarPromocao` grava a decisão de uma AUTORIDADE. Materializar a
  // promoção no workspace fica de fora — `aplicarPromocao` está logo abaixo,
  // fechada, porque aplicar é efeito e efeito exige autorização própria.
  { nome: "avaliarDrift", fatia: "S54.4e" },
  { nome: "adjudicarPromocao", fatia: "S54.4e" },
  { nome: "registrarPromocao", fatia: "S54.4e" },
  { nome: "revogarPromocao", fatia: "S54.4e" },
  { nome: "estadoDaPromocao", fatia: "S54.4e" },

  // ── S54.4f — o PORTO de verificacao de drift ──
  //
  // `verificarDrift` e a implementacao CANONICA que a fachada entrega, e o
  // executor passa a EXIGI-la como funcao injetada. O nome entra na tabela para
  // que so o territorio possa implementa-lo: um `verificarDrift` escrito fora
  // daqui seria uma segunda regua de drift, e duas reguas e como uma delas
  // afrouxa sem ninguem ver. Quem esta fora RECEBE a funcao pela fachada e a
  // passa como parametro -- parametro nao e export, e a fronteira nao o toca.
  { nome: "verificarDrift", fatia: "S54.4f" },
  { nome: "problemasDoVeredito", fatia: "S54.4f" },
  // `anchorsDaMissao` deriva da MISSAO os quatro valores que o verificador
  // recebe. Ela entra por nome porque e capacidade operacional exportada pela
  // fachada, e a regra 5 do territorio nao abre excecao para funcao pequena:
  // quem derivasse anchors fora daqui poderia derivar os que lhe convem.
  { nome: "anchorsDaMissao", fatia: "S54.4f" },

  // ── AINDA NÃO AUTORIZADAS — nem dentro do território ──
  { nome: "agendarMissao", fatia: null },
  { nome: "scheduleMission", fatia: null },
  { nome: "missionScheduler", fatia: null },
  { nome: "missionEngine", fatia: null },
  { nome: "runMissionLoop", fatia: null },
  { nome: "rodarMissao", fatia: null },
  { nome: "retomarMissao", fatia: null },
  { nome: "resumeMission", fatia: null },
  { nome: "drenarMissao", fatia: null },
  { nome: "drainMission", fatia: null },
  // CONCORRENCIA. Nomeada aqui porque o executor de UMA tentativa e a porta mais
  // proxima dela: bastaria um `map` sobre tentativas para virar paralelismo sem
  // ninguem ter desenhado ordenacao, lease compartilhada ou contencao.
  { nome: "executarEmParalelo", fatia: null },
  { nome: "executarLote", fatia: null },
  { nome: "runConcurrent", fatia: null },
  { nome: "executarTentativas", fatia: null },
  // RECONCILIACAO do `inconclusive`. Exige falar com o destino do efeito, e o
  // desenho disso e decisao propria -- ver o contrato do impossivel no executor.
  { nome: "reconciliarEfeito", fatia: null },
  { nome: "reconcileEffect", fatia: null },
  // PROMOCAO AUTOMATICA. O nome existe aqui para que escreve-lo REPROVE: teste
  // verde nao e autoridade, e promover como consequencia de um gate seria
  // exatamente a decisao que o §2.2 manda ser explicita.
  { nome: "promoverAutomaticamente", fatia: null },
  { nome: "autoPromote", fatia: null },
  // APLICAR ao workspace e PUBLICAR sao EFEITO, e efeito exige autorizacao
  // propria. Decidir promover e uma coisa; mexer na arvore e outra.
  { nome: "aplicarPromocao", fatia: null },
  { nome: "applyPromotion", fatia: null },
  { nome: "mutarWorkspace", fatia: null },
  { nome: "publicarPromocao", fatia: null },
  { nome: "deployPromocao", fatia: null },
  // RETRY AUTOMATICO. O `inconclusive` do S54.4d existe justamente para NAO
  // repetir sozinho; um retry automatico o desfaria.
  { nome: "retryAutomatico", fatia: null },
  { nome: "autoRetry", fatia: null },
])

/** Compat: quem só quer os nomes proibidos FORA do território. */
export const EXPORTS_DO_PRD54 = Object.freeze(CAPACIDADES_OPERACIONAIS.map((c) => c.nome))

/** As autorizadas hoje — dentro do território e em lugar nenhum mais. */
export const AUTORIZADAS_HOJE = Object.freeze(
  CAPACIDADES_OPERACIONAIS.filter((c) => c.fatia !== null).map((c) => c.nome))

/**
 * Os símbolos do PRD52 que `src/mission/**` deve CONSUMIR, nunca redefinir.
 *
 * Duplicar um schema é pior que importá-lo errado: as duas cópias começam iguais
 * e divergem em silêncio, e a validação passa a depender de qual delas o
 * chamador alcançou.
 */
export const SIMBOLOS_DO_PRD52 = Object.freeze([
  "APPROVAL_LEASE_SCHEMA", "MISSION_CHECKPOINT_SCHEMA", "MISSION_SCHEMAS_VERSION",
  "problemasDaLease", "problemasDoCheckpoint", "problemasDaObservacaoDeUso",
  "acaoCobertaPelaLease", "leaseAindaVale",
])

// ── Varredura ───────────────────────────────────────────────────────────────

/** Todos os `.js` sob `src/`, recursivo, com caminho relativo normalizado. */
export function arquivosDeFonte(repoRoot, raiz = "src") {
  const abs = join(repoRoot, raiz)
  if (!existsSync(abs)) return []
  return readdirSync(abs, { withFileTypes: true }).flatMap((e) => {
    const rel = `${raiz}/${e.name}`
    if (e.isDirectory()) return arquivosDeFonte(repoRoot, rel)
    return e.isFile() && e.name.endsWith(".js") ? [{ rel, abs: join(repoRoot, rel) }] : []
  })
}

const noTerritorio = (rel) => rel.startsWith(TERRITORIO_DO_MOTOR)

const exportaNome = (fonte, nome) =>
  new RegExp(`export\\s+(?:async\\s+)?(?:function|const|let|class)\\s+${nome}\\b`).test(fonte)

/** `export { x } from "..."` e `export * from "..."` — o reexport, que é a saída lateral. */
const REEXPORT = /export\s*(?:\{[^}]*\}|\*(?:\s+as\s+\w+)?)\s*from\s*["']([^"']+)["']/g
const IMPORT_ESTATICO = /(?:^|\n)\s*import\s+(?:[^"';]*?from\s*)?["']([^"']+)["']/g
const IMPORT_DINAMICO = /\bimport\s*\(\s*["'`]([^"'`]+)["'`]\s*\)/g

const especificadores = (fonte, rx) => [...String(fonte).matchAll(rx)].map((m) => m[1])

/** O especificador aponta para dentro do território? Resolve `../mission/...` e `src/mission/...`. */
const apontaProTerritorio = (spec) => /(^|\/)mission\//.test(spec) || spec.endsWith("/mission")

/** ...e para um INTERNALS, e não para a fachada? */
const apontaProInternals = (spec) => apontaProTerritorio(spec) && !/(^|\/)mission(\/index\.js)?$/.test(spec)

// ── As regras ───────────────────────────────────────────────────────────────

const violacao = (file, rule, detail) => ({ file, rule, detail })

/** 1. Capacidade operacional exportada FORA do território. */
function foraDoTerritorio(rel, fonte) {
  if (noTerritorio(rel)) return []
  return CAPACIDADES_OPERACIONAIS
    .filter((c) => exportaNome(fonte, c.nome))
    .map((c) => violacao(rel, "implementacao_fora_do_territorio",
      `\`${c.nome}\` é capacidade operacional do PRD54 e só pode existir em ${TERRITORIO_DO_MOTOR}`))
}

/** 2. Capacidade DENTRO do território, mas sem fatia autorizada. */
function fatiaNaoAutorizada(rel, fonte) {
  if (!noTerritorio(rel)) return []
  return CAPACIDADES_OPERACIONAIS
    .filter((c) => c.fatia === null && exportaNome(fonte, c.nome))
    .map((c) => violacao(rel, "capacidade_sem_fatia",
      `\`${c.nome}\` ainda não foi liberada por nenhuma fatia — a allowlist cresce por decisão`))
}

/** 3. Território redefinindo símbolo do PRD52 em vez de consumi-lo. */
function duplicaSchema(rel, fonte) {
  if (!noTerritorio(rel)) return []
  return SIMBOLOS_DO_PRD52
    .filter((s) => exportaNome(fonte, s))
    .map((s) => violacao(rel, "schema_duplicado",
      `\`${s}\` pertence ao PRD52 e deve ser IMPORTADO — duas cópias começam iguais e divergem em silêncio`))
}

/** 4. Import inverso: o PRD52 não pode depender do runtime que ele julga. */
function importeInverso(rel, fonte) {
  if (!rel.startsWith("src/meta/")) return []
  const todos = [...especificadores(fonte, IMPORT_ESTATICO), ...especificadores(fonte, IMPORT_DINAMICO)]
  return todos.filter(apontaProTerritorio)
    .map((spec) => violacao(rel, "import_inverso",
      `o PRD52 importa \`${spec}\` — a descrição passaria a depender da implementação que ela julga`))
}

/** 5. De fora, importar INTERNALS em vez da fachada — inclusive por import dinâmico. */
function furaAFachada(rel, fonte) {
  if (noTerritorio(rel)) return []
  const estaticos = especificadores(fonte, IMPORT_ESTATICO).filter(apontaProInternals)
  const dinamicos = especificadores(fonte, IMPORT_DINAMICO).filter(apontaProInternals)
  return [...estaticos, ...dinamicos].map((spec) => violacao(rel, "fura_a_fachada",
    `\`${spec}\` é internals de ${TERRITORIO_DO_MOTOR} — de fora, importa-se ${FACHADA_PUBLICA}`))
}

/** 6. Reexportar o motor de fora do território: a saída lateral mais silenciosa. */
function reexportaMotor(rel, fonte) {
  if (noTerritorio(rel)) return []
  return especificadores(fonte, REEXPORT).filter(apontaProTerritorio)
    .map((spec) => violacao(rel, "reexport_lateral",
      `reexporta \`${spec}\` — reexport cria uma segunda porta para o motor e contorna a fachada`))
}

const REGRAS = Object.freeze([foraDoTerritorio, fatiaNaoAutorizada, duplicaSchema, importeInverso, furaAFachada, reexportaMotor])

/**
 * A fronteira está sendo respeitada?
 *
 * Devolve as violações encontradas, cada uma com a REGRA que caiu. Uma lista de
 * violações sem o nome da regra manda quem lê adivinhar o que consertar.
 */
export function violacoesDaFronteira(repoRoot = process.cwd()) {
  return arquivosDeFonte(repoRoot).flatMap(({ rel, abs }) => {
    const fonte = ler(abs)
    return REGRAS.flatMap((regra) => regra(rel, fonte))
  })
}

const ler = (p) => { try { return readFileSync(p, "utf-8") } catch { return "" } }

/**
 * O relatório da fronteira, pronto para virar item de checklist.
 *
 * `enforced` diz que a fronteira foi CONFERIDA agora — não que alguém prometeu
 * respeitá-la. É a diferença entre acordo e gate, e o PRD51 gastou um programa
 * inteiro descobrindo que só a segunda forma sobrevive ao tempo.
 */
export function relatorioDaFronteira(repoRoot = process.cwd()) {
  const violacoes = violacoesDaFronteira(repoRoot)
  const fachadaExiste = existsSync(join(repoRoot, FACHADA_PUBLICA))
  return {
    schemaVersion: PRD52_BOUNDARIES_SCHEMA,
    boundaries: PROGRAM_BOUNDARIES,
    territory: TERRITORIO_DO_MOTOR,
    facade: { path: FACHADA_PUBLICA, present: fachadaExiste },
    authorizedToday: AUTORIZADAS_HOJE,
    notYetAuthorized: CAPACIDADES_OPERACIONAIS.filter((c) => c.fatia === null).map((c) => c.nome),
    violations: violacoes,
    // Sem fachada não há fronteira a respeitar: `enforced` seria verde por
    // vacuidade, que é o modo de falha que este arquivo inteiro existe para
    // impedir.
    enforced: violacoes.length === 0 && fachadaExiste,
  }
}

/** Compat com quem só perguntava "o que é proibido nesta fase". */
export const forbiddenInThisPhase = EXPORTS_DO_PRD54
