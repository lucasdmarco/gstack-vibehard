/**
 * Os relatorios do CI viram CELULAS da matriz §26.3 (PRD52 S52.O).
 *
 * O ACHADO QUE ESTE MODULO FECHA: o `runtime-compat.yml` rodou verde, 12/12, no
 * commit 70ceebf -- e o criterio `pacote_cross_os` continuou dizendo "0/12
 * celulas provadas -- o CI de runtime-compat nunca rodou". Duas coisas
 * separadas estavam erradas, e a prosa do runbook escondia as duas atras de
 * "esperando o CI":
 *
 *   1. o runner nunca mediu UNINSTALL, e o §26.3 recusa `pass` sem
 *      `uninstallReceiptRef` -- nenhuma execucao, por mais verde que fosse,
 *      poderia pintar uma celula (fechado no mesmo sprint, em
 *      `scripts/test-runtime-matrix.mjs`);
 *   2. nada LIA os relatorios. `construirMatriz` aceita `receipts` desde o
 *      S52.E e ninguem nunca passou nenhum.
 *
 * O padrao e o mesmo que o PRD52 encontrou tres vezes: capacidade construida,
 * testada e sem consumidor. A diferenca aqui e que a ausencia de consumidor
 * produzia uma AFIRMACAO FALSA sobre por que o criterio estava aberto.
 *
 * O QUE ESTE MODULO NAO FAZ: baixar artefato, chamar `gh`, falar com a rede.
 * Ele le arquivos de relatorio que ja estao em disco e os valida. Quem traz os
 * artefatos e o operador (`gh run download`), e isso e deliberado -- um modulo
 * que buscasse sozinho poderia ingerir a run de outro commit sem ninguem ver.
 */

import { createHash } from "node:crypto"
import { existsSync, readFileSync, readdirSync } from "node:fs"
import { join } from "node:path"
import { chaveDaCelula } from "./support-matrix.js"
import { problemasDaCelula } from "../meta/prd52-schemas.js"
import { naoEhObjeto } from "../meta/schema-rules.js"

export const MATRIX_INTAKE_SCHEMA = "gstack.matrix-intake.v1"

/** Onde o operador deposita os relatorios baixados do CI. */
export const RELATORIOS_DIR = join(".gstack", "evidence", "runtime-matrix")

/**
 * Plataforma do Node -> rotulo do runner do GitHub.
 *
 * FECHADO. A grade da matriz vem do workflow e fala em `ubuntu-latest`; o
 * relatorio fala em `linux`. Sem tabela, alguem normalizaria por heuristica e
 * uma plataforma nova entraria como se fosse conhecida.
 */
export const RUNNER_POR_PLATAFORMA = Object.freeze({
  linux: "ubuntu-latest",
  win32: "windows-latest",
  darwin: "macos-latest",
})

/**
 * Os tres recibos da celula, e o que cada um exige dos oraculos.
 *
 * `runtime` e DERIVADO -- "todo oraculo que nao e install nem uninstall" -- e
 * nao uma lista. Uma lista literal ja teria errado: a primeira versao deste
 * modulo escreveu `contexto`, e o oraculo se chama `context`, entao o recibo
 * seria dado por sustentado com um oraculo a menos sem ninguem notar. Pior, um
 * oraculo NOVO ficaria fora do recibo em silencio, que e como uma regua para de
 * medir sem parar de responder.
 */
export const RECIBOS_DA_CELULA = Object.freeze(["installReceiptRef", "runtimeReceiptRef", "uninstallReceiptRef"])

const ORACULO_DE_CICLO = Object.freeze({ installReceiptRef: "install", uninstallReceiptRef: "uninstall" })

/** Os oraculos que sustentam um recibo, dado o conjunto medido no resultado. */
export function oraculosDoRecibo(campo, resultado) {
  const nomes = (resultado.checks || []).map((c) => c.nome)
  if (ORACULO_DE_CICLO[campo]) return nomes.filter((n) => n === ORACULO_DE_CICLO[campo])
  return nomes.filter((n) => !Object.values(ORACULO_DE_CICLO).includes(n))
}

const sha256 = (texto) => `sha256:${createHash("sha256").update(texto).digest("hex")}`

/** O major do Node, do jeito que a grade do workflow o escreve. */
export const majorDoNode = (versao) => String(versao || "").replace(/^v/, "").split(".")[0]

/**
 * O oraculo passou neste resultado?
 *
 * `resultado.checks` SEM fallback: o unico chamador (`reciboSustentado`) so
 * chega aqui com `nomes.length > 0`, e esses nomes SAIRAM de
 * `oraculosDoRecibo`, que os leu dos proprios checks. Resultado sem checks
 * produz lista vazia e o `every` nunca roda. O `|| []` era inalcancavel.
 */
const oraculoOk = (resultado, nome) => resultado.checks.some((c) => c.nome === nome && c.ok === true)

/**
 * O recibo se sustenta? Exige ao menos UM oraculo e que todos tenham passado.
 *
 * O "ao menos um" e o que impede o caso vazio de virar verde: `[].every(...)`
 * e `true`, entao um resultado sem oraculo de uninstall teria sustentado o
 * recibo de uninstall por vacuidade -- exatamente o buraco que este sprint
 * existe para fechar.
 */
function reciboSustentado(resultado, campo) {
  const nomes = oraculosDoRecibo(campo, resultado)
  return nomes.length > 0 && nomes.every((n) => oraculoOk(resultado, n))
}

/**
 * A referencia de um recibo. Endereca CONTEUDO, nao caminho: o hash e do
 * relatorio inteiro, entao mover ou renomear o arquivo nao muda a referencia, e
 * editar o relatorio muda -- que e exatamente a propriedade que um recibo
 * precisa ter.
 */
const refDoRecibo = (hashRelatorio, node, campo) => `${hashRelatorio}#node${node}:${campo}`

/**
 * As regras que um relatorio precisa satisfazer para ser ingerido.
 *
 * Nenhuma delas opina sobre o produto -- todas perguntam se o ARTEFATO diz de
 * onde veio. Um relatorio sem commit ou sem hash de tarball nao e evidencia
 * ruim: e evidencia de coisa nenhuma, porque nao diz o que mediu.
 */
export const REGRAS_DO_RELATORIO = Object.freeze([
  { when: (r) => r.schemaVersion !== "gstack.runtime-matrix.v1", problem: (r) => `schema inesperado: ${r.schemaVersion}` },
  { when: (r) => !r.tarball || !r.tarball.sha256, problem: () => "sem `tarball.sha256` — nao diz QUE pacote mediu" },
  { when: (r) => !r.origem || !r.origem.commit, problem: () => "sem `origem.commit` — nao diz de QUANDO e a medicao" },
  {
    // ARVORE SUJA NUNCA CERTIFICA. O commit identifica o que estava COMMITADO;
    // ele nao descreve as edicoes por cima. Um relatorio com `sujo: true` mediu
    // uma arvore que ninguem consegue reconstruir a partir do SHA -- e evidencia
    // que so o autor, naquela maquina, naquele minuto, poderia reproduzir.
    when: (r) => r.origem && r.origem.sujo === true,
    problem: () => "`origem.sujo` — medicao sobre arvore suja nao e reproduzivel a partir do commit",
  },
  { when: (r) => !Array.isArray(r.resultados) || r.resultados.length === 0, problem: () => "sem resultados" },
  { when: (r) => !RUNNER_POR_PLATAFORMA[plataformaDe(r)], problem: (r) => `plataforma fora da tabela: ${r.os}` },
])

/** Um SHA de git: hexadecimal, de 7 a 40 caracteres. */
const ehSha = (v) => typeof v === "string" && /^[0-9a-f]{7,40}$/i.test(v)

/** `linux/x64` -> `linux`. */
const plataformaDe = (relatorio) => String(relatorio.os || "").split("/")[0]

/** A arquitetura declarada pelo relatorio, ou `x64` quando ele nao diz. */
const arquiteturaDe = (relatorio) => String(relatorio.os || "").split("/")[1] || "x64"

export function problemasDoRelatorio(relatorio) {
  if (naoEhObjeto(relatorio)) return ["relatorio nao e objeto"]
  return REGRAS_DO_RELATORIO.filter((r) => r.when(relatorio)).map((r) => r.problem(relatorio))
}

/**
 * Uma celula, a partir de UM resultado de UM relatorio.
 *
 * `verdict` so e `pass` quando o veredito do runner E os tres recibos se
 * sustentam. Um resultado `runtime_compatible` cujo oraculo de uninstall falhou
 * nao e verde -- e meio verde, que na matriz nao existe.
 */
export function celulaDoResultado(relatorio, resultado, hashRelatorio) {
  const os = RUNNER_POR_PLATAFORMA[plataformaDe(relatorio)]
  const node = majorDoNode(resultado.node)
  const sustentados = RECIBOS_DA_CELULA.filter((campo) => reciboSustentado(resultado, campo))
  const completo = sustentados.length === RECIBOS_DA_CELULA.length
  const aprovado = completo && resultado.verdict === "runtime_compatible"

  const refs = Object.fromEntries(RECIBOS_DA_CELULA
    .map((campo) => [campo, sustentados.includes(campo) ? refDoRecibo(hashRelatorio, node, campo) : null]))

  return {
    os,
    arch: arquiteturaDe(relatorio),
    nodeVersion: node,
    packageHash: aprovado ? relatorio.tarball.sha256 : null,
    ...refs,
    verdict: aprovado ? "pass" : verdictReprovado(resultado),
    sourceCommit: relatorio.origem.commit,
  }
}

/**
 * Um resultado que nao virou `pass`: `fail` SO quando o produto foi medido e
 * reprovou. Todo o resto e `not_run`.
 *
 * A distincao e a do §26.3 e nao e cosmetica: `fail` acusa o PRODUTO, `not_run`
 * acusa a ausencia de MEDICAO. O caso que forcou a regra e concreto -- os
 * relatorios da run de 2026-08-20 sao anteriores ao oraculo de uninstall, entao
 * a celula nao fecha os quatro recibos apesar de o produto ter passado em tudo
 * o que foi medido. Chamar isso de `fail` acusaria o produto de uma falha que
 * ninguem observou; o que faltou foi um oraculo que nao existia.
 */
const verdictReprovado = (resultado) => (resultado.verdict === "runtime_incompatible" ? "fail" : "not_run")

/**
 * Os relatorios que estao no diretorio, lidos e parseados.
 *
 * Olha UM nivel abaixo tambem, porque `gh run download` cria um subdiretorio por
 * artefato -- exigir que o operador achate a arvore a mao seria transformar um
 * detalhe da ferramenta em passo de runbook, e passo de runbook e onde a
 * evidencia se perde. Um nivel, e nao varredura recursiva: `.gstack/evidence`
 * guarda outras coisas, e uma varredura funda acabaria ingerindo o que
 * encontrasse.
 */
export function lerRelatorios(dir) {
  if (!existsSync(dir)) return []
  return caminhosDeRelatorio(dir)
    .map((p) => ({ file: p.file, texto: lerTexto(p.path) }))
    .filter((r) => r.texto !== null)
    .map((r) => ({ ...r, doc: parse(r.texto) }))
}

const ehRelatorio = (f) => f.startsWith("runtime-matrix-") && f.endsWith(".json")

function caminhosDeRelatorio(dir) {
  const achados = []
  for (const entrada of readdirSync(dir, { withFileTypes: true })) {
    const cheio = join(dir, entrada.name)
    if (entrada.isFile() && ehRelatorio(entrada.name)) achados.push({ file: entrada.name, path: cheio })
    if (entrada.isDirectory()) achados.push(...filhosDe(cheio))
  }
  // Ordem estavel e sem duplicata por NOME: o mesmo relatorio pode chegar solto
  // e dentro do subdiretorio do artefato, e ingerir duas vezes nao muda a
  // celula, mas infla a contagem que o operador le.
  const porNome = new Map(achados.sort((a, b) => a.file.localeCompare(b.file)).map((a) => [a.file, a]))
  return [...porNome.values()]
}

const filhosDe = (dir) => readdirSync(dir, { withFileTypes: true })
  .filter((e) => e.isFile() && ehRelatorio(e.name))
  .map((e) => ({ file: e.name, path: join(dir, e.name) }))

/**
 * O texto de um relatorio, ou `null` quando ele nao pode ser lido.
 *
 * EXPORTADA para ser exercitavel: o `catch` guarda uma corrida REAL -- o arquivo
 * some entre o `readdir` e o `readFileSync`, o que acontece quando o CI ainda
 * esta escrevendo artefatos no diretorio -- e essa corrida nao se reproduz de
 * forma portavel num teste. Chamar a funcao com um caminho inexistente exercita
 * o mesmo ramo sem depender de timing.
 *
 * Devolver `null` em vez de estourar e o que impede um arquivo perdido de
 * derrubar a ingestao das celulas que chegaram inteiras.
 */
export const lerTexto = (p) => { try { return readFileSync(p, "utf-8") } catch { return null } }
const parse = (texto) => { try { return JSON.parse(texto) } catch { return null } }

/**
 * As divergencias de PROVENIENCIA entre relatorios.
 *
 * Doze relatorios que mediram tarballs diferentes nao formam uma matriz -- sao
 * doze medicoes de coisas diferentes apresentadas como se fossem a mesma. O
 * workflow ja aborta por hash divergente no job, mas essa verificacao vive no
 * shell e nao acompanha o artefato ate aqui.
 */
export function divergenciasDeProveniencia(docs, { expectedCommit = null } = {}) {
  const tarballs = new Set(docs.map((d) => d.tarball.sha256))
  const commits = new Set(docs.map((d) => d.origem.commit))
  return [
    ...(tarballs.size > 1 ? [`relatorios de TARBALLS diferentes: ${[...tarballs].join(", ")}`] : []),
    ...(commits.size > 1 ? [`relatorios de COMMITS diferentes: ${[...commits].join(", ")}`] : []),
    ...problemaDoCommitEsperado(commits, expectedCommit),
  ]
}

/**
 * O CORACAO DO FAIL-CLOSED: sem `expectedCommit` nao ha cobertura.
 *
 * ═══ O DEFEITO QUE ISTO FECHA ═══
 *
 * A versao anterior escrevia `if (commit && ...)`. O `commit &&` era a porta:
 * quem chamasse sem passar commit pulava a comparacao inteira e recebia os
 * recibos como se fossem da arvore de agora. E ninguem passava -- nem
 * `external-pending.js`, nem os defaults `commit = null` de
 * `prd53-entry-gate.js` e `rc-checklist-prd52.js`.
 *
 * O resultado media-se: o runbook declarava 12 de 12 celulas cobertas usando
 * relatorios do commit `f374bf5` enquanto o HEAD estava dezenas de commits
 * adiante. Nao era evidencia fraca; era evidencia de OUTRA arvore, contada como
 * se fosse desta.
 *
 * Agora a ausencia de `expectedCommit` e ela propria um problema de
 * proveniencia. `inconclusive` e o estado honesto: nao se sabe se cobre, e nao
 * saber nunca conta como cobrir.
 */
function problemaDoCommitEsperado(commits, expectedCommit) {
  if (!ehSha(expectedCommit)) {
    return ["sem `expectedCommit` — nao ha contra o que conferir, e evidencia sem alvo nao cobre celula"]
  }
  const alheios = [...commits].filter((c) => !mesmoCommit(c, expectedCommit))
  if (alheios.length === 0) return []
  return [`evidencia e do commit ${alheios.join(", ")}, e a auditoria pergunta pelo ${expectedCommit}`]
}

/**
 * SHA curto casa com SHA longo pelo PREFIXO, e so nesse sentido.
 *
 * `git rev-parse HEAD` devolve 40 caracteres e um runbook costuma carregar 7.
 * Exigir igualdade literal reprovaria a evidencia certa pelo formato -- e quem
 * apanhasse disso acabaria afrouxando a regra inteira para fazer passar.
 */
const mesmoCommit = (a, b) => {
  // `String(a)`/`String(b)` sem fallback de ausencia: `problemaDoCommitEsperado`
  // ja recusou `expectedCommit` que nao e sha (`ehSha`), e os commits do lado
  // esquerdo vem de relatorios que `problemasDoRelatorio` ja exigiu ter
  // `origem.commit`. Ausencia nunca chega aqui -- e o `|| ""` sugeria que "nada"
  // poderia ser comparado com "nada", que a exigencia de 7 caracteres impede de
  // qualquer forma.
  const [x, y] = [String(a), String(b)]
  const n = Math.min(x.length, y.length)
  return n >= 7 && x.slice(0, n) === y.slice(0, n)
}

/**
 * Ingere um diretorio de relatorios e devolve os recibos por chave de celula.
 *
 * Devolve tambem o que RECUSOU e por que. Ingestao silenciosa seria a pior
 * versao disto: a matriz ficaria com menos celulas do que o operador acha que
 * entregou, e nada diria qual arquivo caiu.
 */
export function ingerirRelatorios({ cwd = process.cwd(), dir = null, expectedCommit = null } = {}) {
  const alvo = dir || join(cwd, RELATORIOS_DIR)
  const lidos = lerRelatorios(alvo)
  const invalidos = lidos
    .map((r) => ({ file: r.file, problems: r.doc ? problemasDoRelatorio(r.doc) : ["JSON invalido"] }))
    .filter((r) => r.problems.length > 0)
  const validos = lidos.filter((r) => r.doc && problemasDoRelatorio(r.doc).length === 0)
  const proveniencia = divergenciasDeProveniencia(validos.map((r) => r.doc), { expectedCommit })
  const colhido = colherRecibos(proveniencia.length === 0 ? validos : [])

  return {
    schemaVersion: MATRIX_INTAKE_SCHEMA,
    dir: alvo,
    // A EVIDENCIA DIAGNOSTICA CONTINUA NO DISCO, e `read` continua contando-a.
    // Um relatorio de outro commit tem valor para quem investiga o que mudou; o
    // que ele nao tem e valor de COBERTURA. Apagar seria perder historico;
    // conta-lo seria mentir. Ficam as duas coisas separadas.
    read: lidos.length,
    accepted: proveniencia.length === 0 ? validos.length : 0,
    expectedCommit: ehSha(expectedCommit) ? expectedCommit : null,
    // `verified` significa: ha alvo, chegou evidencia, e ela e dele. As tres
    // coisas. ZERO EVIDENCIA NAO E EVIDENCIA CONFERIDA -- a primeira versao
    // disto dizia `verified` quando todos os 12 relatorios eram recusados, e um
    // diretorio vazio produzia a mesma palavra que uma matriz completa.
    state: estadoDaIngestao({ proveniencia, expectedCommit, aceitos: validos.length }),
    rejected: [...invalidos, ...colhido.conflitantes],
    provenanceProblems: proveniencia,
    receipts: colhido.receipts,
    invalidCells: Object.entries(colhido.receipts)
      .map(([key, c]) => ({ key, problems: problemasDaCelula(c) }))
      .filter((c) => c.problems.length > 0),
  }
}

/**
 * `verified` exige as tres condicoes. Escrito como tabela porque a tentacao aqui
 * e responder `verified` por eliminacao -- "nao achei problema, entao esta bom"
 * --, e ausencia de problema em cima de ausencia de evidencia nao e conferencia.
 */
function estadoDaIngestao({ proveniencia, expectedCommit, aceitos }) {
  const faltas = [
    proveniencia.length > 0,
    !ehSha(expectedCommit),
    aceitos === 0,
  ]
  return faltas.some(Boolean) ? "inconclusive" : "verified"
}

/**
 * Os recibos por celula, com o CONFLITO recusado em vez de resolvido.
 *
 * Duas medicoes da mesma celula que discordam nao sao uma medicao melhor e uma
 * pior: sao duas afirmacoes incompativeis sobre o mesmo fato. A versao anterior
 * sobrescrevia em silencio, e a celula ficava com o que o `readdir` devolvesse
 * por ultimo -- ou seja, o veredito dependia da ordem do sistema de arquivos.
 *
 * Repetir a MESMA celula com o MESMO conteudo nao e conflito: e o mesmo
 * relatorio chegando por dois caminhos, e ele ja e deduplicado por nome.
 */
function colherRecibos(validos) {
  const receipts = {}
  const conflitantes = []
  for (const { file, texto, doc } of validos) {
    const hash = sha256(texto)
    for (const resultado of doc.resultados) {
      const celula = celulaDoResultado(doc, resultado, hash)
      const chave = chaveDaCelula(celula.os, celula.nodeVersion)
      registrarCelula({ receipts, conflitantes, chave, celula, file })
    }
  }
  // CONFLITO CONTAMINA A CELULA, e nao apenas o segundo recibo: com duas
  // afirmacoes incompativeis, nenhuma das duas pode ser a boa.
  for (const c of conflitantes) delete receipts[c.key]
  return { receipts, conflitantes }
}

function registrarCelula({ receipts, conflitantes, chave, celula, file }) {
  const anterior = receipts[chave]
  if (anterior && !mesmaCelula(anterior, celula)) {
    conflitantes.push({ file, key: chave, problems: [`recibo CONFLITANTE para ${chave} — duas medicoes discordam, e nenhuma cobre`] })
    return
  }
  receipts[chave] = celula
}

const mesmaCelula = (a, b) => JSON.stringify(a) === JSON.stringify(b)
