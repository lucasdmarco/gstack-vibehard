/**
 * A POLITICA DE COBERTURA: baseline + ratchet + cobertura diferencial.
 *
 * O limite anterior (`--lines=70 --functions=72 --branches=65`) foi escrito
 * quando `src/` tinha 111 arquivos. Hoje tem 367, e a medicao real no ubuntu
 * canonico e outra: linhas 54,99%, funcoes 15,27%, branches 76,08%. Perseguir o
 * numero antigo custaria cobrir ~3.478 funcoes de uma vez; remover o portao
 * entregaria a regressao de graca; e baixar o limite para o numero medido
 * congelaria a divida como se fosse meta.
 *
 * A saida e nao medir ALTURA, e sim DIRECAO:
 *
 *   1. BASELINE VERSIONADO -- um recibo com o commit, o Node, o SO, o comando e
 *      a lista de arquivos incluidos/excluidos com que o numero foi medido.
 *      Numero sem proveniencia nao e medicao, e boato.
 *   2. RATCHET -- nenhuma metrica pode CAIR em relacao ao baseline. Nao exige
 *      subir; proibe descer.
 *   3. COBERTURA DIFERENCIAL -- o codigo NOVO paga o preco cheio, mesmo que a
 *      media global demore anos para subir.
 *   4. INVENTARIO DE DIVIDA -- o que ja esta descoberto e listado, e a lista nao
 *      pode crescer.
 *
 * A afirmacao publica que isto sustenta e `coverage_baseline_protected`, e nao
 * `high_coverage`: o repo NAO tem cobertura alta, e dizer que tem seria mentira.
 * O que ele passa a ter e cobertura que nao regride.
 *
 * COMPARACAO POR CONTAGEM BRUTA. Todo veredito usa produto cruzado sobre
 * `covered`/`total`, nunca percentual arredondado: 54,994% e 54,986% imprimem os
 * dois como "54.99%", e um deles e regressao. Arredondar antes de comparar
 * transformaria o portao em teatro.
 */

export const SCHEMA_BASELINE = "gstack.coverage-baseline.v1"

/** As metricas observadas. Os nomes sao os do c8/istanbul, sem tradução. */
export const METRICAS = Object.freeze(["lines", "statements", "functions", "branches"])

/**
 * O piso do codigo NOVO. Mais alto que a media global de proposito: a media e
 * historica, o diff e escolha de agora.
 */
export const LIMITES_DIFERENCIAIS = Object.freeze({
  lines: 0.90, statements: 0.90, functions: 0.85, branches: 0.85,
})

/**
 * Onde a decisao tem que ser INTEIRA (100% de branches).
 *
 * Nao e uma lista de "arquivos importantes" -- e a lista dos que decidem
 * AUTORIZACAO, POSSE ou PROVENIENCIA. Num modulo desses, o branch nao coberto e
 * exatamente o caminho de recusa que ninguem exercitou, e um portao fail-closed
 * cujo ramo de recusa nunca rodou nao e fail-closed: e uma promessa.
 */
export const MODULOS_DE_DECISAO_TOTAL = Object.freeze([
  "src/runtime/signal-authorization.js",
  "src/mission/lease.js",
  "src/mission/journal.js",
  "src/mission/executor.js",
  "src/runtime/supervisor.js",
  "src/release/matrix-intake.js",
  "src/skills/vendor-provenance.js",
  "src/release/coverage-policy.js",
  "src/dream/promotion-gate.js",
  "src/mission/promotion.js",
])

/** Campos que uma exclusao PRECISA declarar. Sem dono e sem prazo, e permanente. */
export const CAMPOS_DA_EXCLUSAO = Object.freeze(["alvo", "motivo", "dono", "evidencia", "prazo"])

const inteiroNaoNegativo = (v) => Number.isInteger(v) && v >= 0

/**
 * A razao de uma metrica, ou `null` se a contagem nao for utilizavel.
 *
 * `total === 0` devolve `1`: um arquivo sem funcoes nao tem funcao descoberta, e
 * chamar isso de 0% puniria quem escreveu um modulo so de constantes.
 */
/**
 * REGISTRO, e nao qualquer objeto. `Array.isArray` exclui listas de proposito:
 * `typeof [] === "object"`, e sem a exclusao uma lista atravessaria toda guarda
 * deste modulo. Medido em `problemasDaExclusao([])`, que reclamava de "campos
 * ausentes" de uma lista -- mandando declarar `dono` e `prazo` num array.
 */
const ehObjeto = (m) => Boolean(m) && typeof m === "object" && !Array.isArray(m)

/** A contagem e utilizavel? Predicado separado para o veredito ficar legivel. */
const contagemValida = (m) => ehObjeto(m)
  && inteiroNaoNegativo(m.covered) && inteiroNaoNegativo(m.total) && m.covered <= m.total

/** Os `totals` de um recibo, ou `{}` — a ausencia vira problema nas regras, nao aqui. */
const totaisDe = (o) => (ehObjeto(o) && ehObjeto(o.totals) ? o.totals : {})

export function razao(m) {
  if (!contagemValida(m)) return null
  return m.total === 0 ? 1 : m.covered / m.total
}

/**
 * `a` caiu em relacao a `b`? Produto cruzado, sem divisao e sem arredondamento.
 *
 * `ca/ta < cb/tb`  <=>  `ca*tb < cb*ta`  (ta, tb > 0). Com `total === 0` a razao
 * e 1 por definicao acima, e o caso vira comparacao direta.
 */
export function caiu(a, b) {
  const [ra, rb] = [razao(a), razao(b)]
  if (ra === null || rb === null) return false
  if (a.total === 0 || b.total === 0) return ra < rb
  return a.covered * b.total < b.covered * a.total
}

const REGRAS_DA_METRICA = Object.freeze([
  {
    regra: "metrica_ausente_no_baseline",
    quando: (base) => razao(base) === null,
    motivo: "o baseline nao declara esta metrica com contagens validas — sem piso nao ha ratchet",
  },
  {
    regra: "metrica_ausente_na_medicao",
    quando: (_base, atual) => razao(atual) === null,
    motivo: "a medicao nao produziu esta metrica — nao medir nao e medir e estar igual",
  },
  {
    regra: "regressao",
    quando: (base, atual) => caiu(atual, base),
    motivo: "a cobertura CAIU em relacao ao baseline",
  },
])

const comoTexto = (m) => (razao(m) === null ? "(invalida)" : `${m.covered}/${m.total}`)

/** O primeiro problema de UMA metrica, ou `null`. Fail-closed: ausencia e problema. */
export function problemaDaMetrica(nome, base, atual) {
  for (const r of REGRAS_DA_METRICA) {
    if (!r.quando(base, atual)) continue
    return {
      metrica: nome, regra: r.regra, motivo: r.motivo,
      baseline: comoTexto(base), medido: comoTexto(atual),
    }
  }
  return null
}

/**
 * O veredito do ratchet: nenhuma metrica pode cair.
 *
 * NAO exige subir. Um repo com divida real leva anos para subir a media, e um
 * portao que exigisse subir a cada commit seria contornado no primeiro prazo
 * apertado -- provavelmente desligando o portao.
 */
export function vereditoDoRatchet(baseline, medicao) {
  const base = totaisDe(baseline)
  const atual = totaisDe(medicao)
  const problemas = []
  for (const m of METRICAS) {
    const p = problemaDaMetrica(m, base[m], atual[m])
    if (p) problemas.push(p)
  }
  return { ok: problemas.length === 0, problemas }
}

const ehGlobDeDiretorio = (alvo) => typeof alvo === "string" && (alvo.endsWith("/") || alvo.includes("**"))

const REGRAS_DA_EXCLUSAO = Object.freeze([
  {
    regra: "campo_ausente",
    quando: (ex) => CAMPOS_DA_EXCLUSAO.some((c) => !ex[c] || String(ex[c]).trim() === ""),
    motivo: `exclusao precisa declarar ${CAMPOS_DA_EXCLUSAO.join(", ")}`,
  },
  {
    regra: "diretorio_inteiro",
    quando: (ex) => ehGlobDeDiretorio(ex.alvo),
    motivo: "exclusao de DIRETORIO inteiro e proibida — some com codigo futuro que ninguem revisou",
  },
  {
    regra: "prazo_invalido",
    quando: (ex) => Number.isNaN(Date.parse(String(ex.prazo))),
    motivo: "prazo precisa ser uma data ISO — exclusao sem prazo e permanente",
  },
])

/** Os problemas de UMA exclusao. Lista vazia = exclusao aceitavel. */
export function problemasDaExclusao(ex) {
  if (!ehObjeto(ex)) return [{ regra: "exclusao_invalida", motivo: "exclusao precisa ser um objeto" }]
  return REGRAS_DA_EXCLUSAO.filter((r) => r.quando(ex)).map((r) => ({ alvo: ex.alvo, regra: r.regra, motivo: r.motivo }))
}

/** Todos os problemas de TODAS as exclusoes declaradas. */
export function vereditoDasExclusoes(exclusoes) {
  const lista = Array.isArray(exclusoes) ? exclusoes : []
  const problemas = lista.flatMap((ex) => problemasDaExclusao(ex))
  return { ok: problemas.length === 0, problemas }
}

const limiteDe = (nome, limites) => (limites && limites[nome] !== undefined ? limites[nome] : LIMITES_DIFERENCIAIS[nome])

/** Uma metrica do diff que ficou ABAIXO do piso, ou `null`. */
function problemaDiferencial(nome, m, limites) {
  const r = razao(m)
  if (r === null) {
    return { metrica: nome, regra: "diff_nao_medido", motivo: "o diff nao produziu esta metrica — nao medir nao e cumprir" }
  }
  const limite = limiteDe(nome, limites)
  if (r >= limite) return null
  return {
    metrica: nome, regra: "diff_abaixo_do_piso",
    motivo: `codigo novo precisa de ${(limite * 100).toFixed(0)}% nesta metrica`,
    medido: comoTexto(m), limite,
  }
}

/**
 * O veredito da cobertura DIFERENCIAL: o codigo tocado por este diff.
 *
 * Sem isto, o ratchet sozinho tem um buraco: um diff grande e mal coberto pode
 * nao derrubar a MEDIA global o bastante para disparar, e a divida entra
 * caladinha. O diff e onde a decisao ainda esta fresca.
 */
export function vereditoDiferencial(diff, opcoes = {}) {
  const totals = (diff && diff.totals) || {}
  const problemas = []
  for (const m of METRICAS) {
    const p = problemaDiferencial(m, totals[m], opcoes.limites)
    if (p) problemas.push(p)
  }
  return { ok: problemas.length === 0, problemas }
}

/** Os modulos de decisao total cujo branch NAO esta inteiro. */
export function vereditoDaDecisaoTotal(porArquivo, criticos = MODULOS_DE_DECISAO_TOTAL) {
  const arquivos = porArquivo || {}
  const problemas = []
  for (const alvo of criticos) {
    const p = problemaDaDecisao(alvo, arquivos[alvo])
    if (p) problemas.push(p)
  }
  return { ok: problemas.length === 0, problemas }
}

function problemaDaDecisao(alvo, m) {
  const r = razao(m && m.branches)
  if (r === null) {
    return { alvo, regra: "modulo_critico_nao_medido", motivo: "modulo de decisao sem medicao de branches — nao observar nao e observar e estar inteiro" }
  }
  if (r >= 1) return null
  return { alvo, regra: "decisao_incompleta", motivo: "modulo de decisao exige 100% de branches — o ramo nao coberto e o de recusa", medido: comoTexto(m.branches) }
}

/**
 * O inventario da divida NAO PODE CRESCER.
 *
 * O ratchet olha razao; o inventario olha o ABSOLUTO de nao-coberto. Os dois sao
 * necessarios: apagar um arquivo bem coberto sobe a divida absoluta sem mexer na
 * razao, e adicionar mil linhas cobertas abriria espaco para novas linhas
 * descobertas sem a razao cair.
 */
export function vereditoDoInventario(anterior, atual) {
  const a = totaisDe(anterior)
  const b = totaisDe(atual)
  const problemas = []
  for (const m of METRICAS) {
    const p = problemaDoInventario(m, a[m], b[m])
    if (p) problemas.push(p)
  }
  return { ok: problemas.length === 0, problemas }
}

const naoCobertos = (m) => (razao(m) === null ? null : m.total - m.covered)

function problemaDoInventario(nome, base, atual) {
  const [antes, agora] = [naoCobertos(base), naoCobertos(atual)]
  if (antes === null || agora === null) {
    return { metrica: nome, regra: "inventario_nao_medido", motivo: "sem contagem valida nao ha inventario a comparar" }
  }
  if (agora <= antes) return null
  return {
    metrica: nome, regra: "divida_cresceu",
    motivo: "o numero ABSOLUTO de itens nao cobertos aumentou",
    baseline: String(antes), medido: String(agora),
  }
}

/** Os campos de proveniencia que um baseline PRECISA carregar para valer. */
export const CAMPOS_DA_PROVENIENCIA = Object.freeze([
  // `derivedFromCommit`, e nao `commit`: o nome diz que o numero foi DERIVADO de
  // um estado, e nao que ele pertence ao commit atual. Em run de `pull_request`
  // o medido e o commit de MERGE que o GitHub cria, e chamar isso de "o commit"
  // faria o recibo afirmar algo que a ponta do branch nao sustenta. O `treeHash`
  // acompanha porque cobertura e funcao da ARVORE.
  "derivedFromCommit", "treeHash", "node", "os", "comando", "include",
])

/**
 * O baseline e utilizavel? Numero sem proveniencia nao e medicao.
 *
 * Nao confere se o commit e o ATUAL de proposito: o baseline e historico por
 * natureza e vale ate ser reancorado. O que ele nao pode e ser anonimo.
 */
const campoVazio = (v) => v === undefined || v === null || String(v).length === 0

/** Os campos de proveniencia que faltam. Um baseline anonimo nao prova nada. */
function proveniencaFaltante(baseline) {
  return CAMPOS_DA_PROVENIENCIA
    .filter((c) => campoVazio(baseline[c]))
    .map((c) => ({ regra: "proveniencia_incompleta", campo: c, motivo: "baseline sem proveniencia nao prova onde o numero foi medido" }))
}

function problemaDoSchema(baseline) {
  if (baseline.schema === SCHEMA_BASELINE) return []
  return [{ regra: "schema_desconhecido", motivo: `schema precisa ser ${SCHEMA_BASELINE}`, medido: String(baseline.schema) }]
}

export function problemasDoBaseline(baseline) {
  if (!ehObjeto(baseline)) return [{ regra: "baseline_ausente", motivo: "sem baseline nao ha piso — fail-closed" }]
  // Comparar o baseline CONSIGO MESMO revela contagem invalida sem regra nova:
  // se ele nao passa no proprio ratchet, os totais dele nao servem de piso.
  const totaisPodres = vereditoDoRatchet(baseline, baseline).problemas.map((x) => ({ ...x, regra: "totais_invalidos" }))
  return [...problemaDoSchema(baseline), ...proveniencaFaltante(baseline), ...totaisPodres]
}

/**
 * A OBSERVABILIDADE: nenhum arquivo da arvore pode ficar FORA da medicao.
 *
 * Com `--all`, o relatorio traz `src/` inteiro, entao um arquivo ausente nao
 * significa "sem teste" -- significa que o INSTRUMENTO nao o alcancou. Foi
 * exatamente esse o defeito que originou a FASE 1: 54 fontes sumiam da suite
 * cheia e reapareciam medidas isoladamente, e a media global seguia parecendo
 * saudavel porque elas nao estavam nem no denominador.
 *
 * Este portao existe para que isso nunca mais passe em silencio, e cobre de
 * quebra a exigencia "arquivo novo nao pode ficar fora da medicao": um modulo
 * criado hoje ou aparece com a cobertura que tem, ou reprova aqui.
 *
 * NAO confundir com divida: arquivo medido com zero por cento e problema de
 * TESTE e vive no inventario. Aqui so entra o que a medicao nem viu.
 */
export function vereditoDaObservabilidade(inventario) {
  if (!inventario || !Array.isArray(inventario.naoMedido)) {
    return {
      ok: false,
      problemas: [{
        regra: "inventario_ausente",
        motivo: "sem inventario nao da para afirmar que a medicao alcancou a arvore inteira",
      }],
    }
  }
  const problemas = inventario.naoMedido.map((alvo) => ({
    alvo,
    regra: "fonte_nao_medida",
    motivo: "o arquivo existe na arvore e NAO aparece no relatorio — cegueira do instrumento, nao ausencia de teste",
  }))
  return { ok: problemas.length === 0, problemas }
}

/**
 * O veredito FINAL, juntando os quatro portoes.
 *
 * Fail-closed em bloco: qualquer portao sem material para decidir REPROVA. A
 * ausencia de medicao nunca vale como aprovacao.
 */
export function vereditoDaCobertura(entrada) {
  const { baseline, medicao, diff, porArquivo, exclusoes, inventario } = entrada || {}
  const portoes = [
    { portao: "baseline", resultado: { ok: problemasDoBaseline(baseline).length === 0, problemas: problemasDoBaseline(baseline) } },
    { portao: "ratchet", resultado: vereditoDoRatchet(baseline, medicao) },
    { portao: "inventario", resultado: vereditoDoInventario(baseline, medicao) },
    { portao: "exclusoes", resultado: vereditoDasExclusoes(exclusoes) },
    { portao: "decisao_total", resultado: vereditoDaDecisaoTotal(porArquivo) },
  ]
  if (diff && diff.tocouCodigo) portoes.push({ portao: "diferencial", resultado: vereditoDiferencial(diff) })
  // So entra quando ha inventario: quem chama sem ele (o caminho local, que nao
  // roda `--all`) nao seria julgado por uma exigencia que nao pode cumprir.
  if (inventario) portoes.push({ portao: "observabilidade", resultado: vereditoDaObservabilidade(inventario) })
  const problemas = portoes.flatMap((p) => p.resultado.problemas.map((x) => ({ ...x, portao: p.portao })))
  return { ok: problemas.length === 0, problemas, portoes: portoes.map((p) => ({ portao: p.portao, ok: p.resultado.ok })) }
}
