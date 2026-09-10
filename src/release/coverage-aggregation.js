/**
 * A ADMISSAO DOS SHARDS DE COBERTURA -- logica pura da FASE 2.
 *
 * Aqui nao se une nada: quem une e o c8, sobre os despejos brutos do V8. O que
 * este modulo faz e decidir se os quatro shards PODEM ser unidos -- e recusar
 * alto quando nao podem.
 *
 * A distincao importa porque uniao e uma operacao que ESCONDE divergencia. Somar
 * cobertura de dois commits diferentes produz um numero perfeitamente plausivel e
 * completamente falso, e ninguem descobre olhando o resultado. A unica defesa e
 * conferir a procedencia ANTES, e recusar em vez de aproximar.
 *
 * Tudo aqui e fail-closed: ausencia nunca vale como conformidade.
 */

export const SCHEMA_COMBINADO = "gstack.coverage-combined.v1"

/** Os campos que TODOS os shards precisam ter iguais para a uniao fazer sentido. */
export const CAMPOS_DE_IDENTIDADE = Object.freeze([
  "commit", "treeHash", "nodeVersion", "c8Version", "sourceConfigHash", "shardManifestHash",
])

/** Os campos que um manifesto precisa declarar para ser sequer considerado. */
export const CAMPOS_OBRIGATORIOS = Object.freeze([
  "schemaVersion", "commit", "treeHash", "nodeVersion", "c8Version", "shardId",
  "shardTotal", "shardManifestHash", "testFiles", "sourceConfigHash",
  "rawFiles", "rawPayloadHash", "exitCode", "conclusao", "certificavel",
])

const ehObjeto = (o) => Boolean(o) && typeof o === "object"
const vazio = (v) => v === undefined || v === null || String(v).length === 0

const REGRAS_DO_MANIFESTO = Object.freeze([
  {
    regra: "manifesto_invalido",
    quando: (m) => !ehObjeto(m),
    motivo: "manifesto ausente ou ilegível — sem ele o artefato é uma pasta anônima",
  },
  {
    regra: "campo_ausente",
    quando: (m) => CAMPOS_OBRIGATORIOS.some((c) => vazio(m[c]) && m[c] !== 0 && m[c] !== false),
    motivo: `manifesto precisa declarar ${CAMPOS_OBRIGATORIOS.join(", ")}`,
  },
  {
    regra: "shard_fora_da_faixa",
    quando: (m) => !Number.isInteger(m.shardId) || m.shardId < 1 || m.shardId > m.shardTotal,
    motivo: "shardId fora de 1..shardTotal",
  },
  {
    regra: "shard_vermelho",
    quando: (m) => m.conclusao !== "success" || m.exitCode !== 0,
    motivo: "shard com teste vermelho NÃO publica cobertura certificável — mediria até onde a suíte chegou antes de morrer",
  },
  {
    regra: "sem_despejo",
    quando: (m) => !Number.isInteger(m.rawFiles) || m.rawFiles < 1,
    motivo: "nenhum despejo bruto — ou o NODE_V8_COVERAGE não chegou aos filhos, ou nada rodou",
  },
  {
    regra: "nao_certificavel",
    quando: (m) => m.certificavel !== true,
    motivo: "o próprio produtor declarou a medição não certificável",
  },
])

/** Os problemas de UM manifesto. Lista vazia = admissível. */
export function problemasDoManifesto(m) {
  for (const r of REGRAS_DO_MANIFESTO) {
    if (r.quando(m)) return [{ regra: r.regra, motivo: r.motivo, shardId: ehObjeto(m) ? m.shardId : null }]
  }
  return []
}

const contarPor = (lista, chave) => {
  const mapa = new Map()
  for (const x of lista) mapa.set(x[chave], (mapa.get(x[chave]) || 0) + 1)
  return mapa
}

/** Shards repetidos: o mesmo id aparecendo mais de uma vez. */
function problemasDeDuplicidade(manifestos) {
  const problemas = []
  for (const [id, n] of contarPor(manifestos, "shardId")) {
    if (n > 1) {
      problemas.push({
        regra: "shard_duplicado", shardId: id,
        motivo: `shard ${id} aparece ${n} vezes — duplicar artefato não pode entrar na união`,
      })
    }
  }
  return problemas
}

/** Shards que faltam para fechar 1..esperados. */
function problemasDeAusencia(manifestos, esperados) {
  const vistos = new Set(manifestos.map((m) => m.shardId))
  const problemas = []
  for (let i = 1; i <= esperados; i += 1) {
    if (!vistos.has(i)) {
      problemas.push({
        regra: "shard_ausente", shardId: i,
        motivo: `shard ${i} não veio — união parcial mede menos e parece regressão`,
      })
    }
  }
  return problemas
}

/** Campos de identidade que divergem entre shards. */
function problemasDeIdentidade(manifestos) {
  const problemas = []
  for (const campo of CAMPOS_DE_IDENTIDADE) {
    const valores = [...new Set(manifestos.map((m) => String(m[campo])))]
    if (valores.length > 1) {
      problemas.push({
        regra: "identidade_divergente", campo, valores,
        motivo: `os shards não falam do mesmo estado (${campo}) — somar isso produz número plausível e falso`,
      })
    }
  }
  return problemas
}

/** Payloads brutos idênticos entre shards distintos: quase certamente o mesmo artefato duas vezes. */
function problemasDePayloadRepetido(manifestos) {
  const problemas = []
  for (const [hash, n] of contarPor(manifestos, "rawPayloadHash")) {
    if (n > 1) {
      problemas.push({
        regra: "payload_repetido", hash,
        motivo: `${n} shards com payload bruto idêntico — o mesmo artefato foi publicado mais de uma vez`,
      })
    }
  }
  return problemas
}

/**
 * O veredito da admissão: os quatro shards podem ser unidos?
 *
 * Ordem proposital: primeiro cada manifesto por si, depois o CONJUNTO. Um
 * manifesto podre torna a checagem de identidade ruído, e reportar "identidade
 * divergente" quando o problema é "shard vermelho" manda a próxima pessoa
 * investigar o lugar errado.
 */
export function vereditoDaAdmissao(manifestos, { esperados = 4 } = {}) {
  const lista = Array.isArray(manifestos) ? manifestos : []
  const porManifesto = lista.flatMap((m) => problemasDoManifesto(m))
  if (porManifesto.length > 0) return { ok: false, problemas: porManifesto, admitidos: [] }

  const problemas = [
    ...problemasDeDuplicidade(lista),
    ...problemasDeAusencia(lista, esperados),
    ...problemasDeIdentidade(lista),
    ...problemasDePayloadRepetido(lista),
  ]
  return {
    ok: problemas.length === 0,
    problemas,
    admitidos: problemas.length === 0 ? [...lista].sort((a, b) => a.shardId - b.shardId) : [],
  }
}

const semNenhumaLinhaCoberta = (a) => Boolean(a.lines) && a.lines.covered === 0 && a.lines.total > 0

/** Em qual balde este arquivo cai: `naoMedido`, `zerado` ou nenhum. */
function baldeDoArquivo(medicao) {
  if (!medicao) return "naoMedido"
  return semNenhumaLinhaCoberta(medicao) ? "zerado" : null
}

/**
 * As fontes que a medição NÃO observou -- e a distinção que dá sentido a ela.
 *
 * Com `--all`, o relatório traz a árvore inteira de `src/`, então "ausente do
 * relatório" e "coberto zero" deixam de ser a mesma coisa:
 *
 *   - `naoMedido`: o arquivo nem aparece. É CEGUEIRA do instrumento, e o recibo
 *     precisa dizer isso em vez de fingir que mediu;
 *   - `zerado`: aparece com 0% executável. É DÍVIDA de verdade, e vai para o
 *     inventário.
 *
 * Chamar cegueira de dívida seria acusar quem escreveu teste; chamar dívida de
 * cegueira seria absolver quem não escreveu.
 */
export function inventarioDeFontes(arquivosNaArvore, porArquivo) {
  const medido = porArquivo || {}
  const baldes = { naoMedido: [], zerado: [] }
  for (const f of arquivosNaArvore) {
    const balde = baldeDoArquivo(medido[f])
    if (balde) baldes[balde].push(f)
  }
  return { naoMedido: baldes.naoMedido.sort(), zerado: baldes.zerado.sort() }
}
