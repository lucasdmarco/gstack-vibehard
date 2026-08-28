/**
 * PROCEDÊNCIA DE ARQUIVO VENDORIZADO — duas identidades, e elas provam coisas
 * diferentes (RC2, item 3).
 *
 * ═══ O DEFEITO QUE ORIGINOU ESTE MÓDULO ═══
 *
 * As âncoras de procedência eram `sha256` dos bytes do WORKTREE. Com
 * `core.autocrlf=true` — o padrão de quem clona no Windows — o git normaliza LF
 * no blob e reexpande para CRLF no checkout. Medido neste repositório:
 *
 *     LICENSE no disco (Windows) : 1098 bytes  sha256:247619…
 *     LICENSE no blob git        : 1077 bytes  sha256:64c64d…
 *     UPSTREAM.json registrava   :             sha256:247619…
 *
 * O valor gravado era o do CHECKOUT WINDOWS. No Linux o mesmo arquivo, sem
 * ninguém ter tocado nele, produzia outro hash — e o gate de procedência
 * acusava "adulterado". Uma âncora que depende do SO de quem a gerou não é
 * âncora: ela mede a configuração do git, não o conteúdo.
 *
 * ═══ AS DUAS IDENTIDADES ═══
 *
 * `sourceHash` — a identidade CANÔNICA da fonte. Para texto: UTF-8, sem BOM, EOL
 * LF, hasheado depois da canonização. Não depende de `core.autocrlf`, de locale
 * nem de SO. É o que responde "é o mesmo arquivo do upstream?".
 *
 * `packageHash` — os bytes EFETIVAMENTE distribuídos, extraídos do tarball
 * autoritativo. Cru, sem normalização nenhuma. É o que responde "foi isto que
 * saiu na caixa?".
 *
 * As duas são necessárias porque respondem perguntas diferentes, e nenhuma
 * substitui a outra. `sourceHash` sozinho não diz o que foi publicado — um
 * pacote pode ter sido montado de outra árvore. `packageHash` sozinho não diz se
 * o conteúdo é o do upstream — ele muda com qualquer detalhe de empacotamento.
 *
 * ═══ O QUE ESTE MÓDULO SE RECUSA A FAZER ═══
 *
 * BINÁRIO NÃO É NORMALIZADO. Trocar `0D 0A` dentro de um PNG corrompe o arquivo,
 * e um hash calculado sobre a versão corrompida seria uma âncora para algo que
 * não existe. Por isso o tipo é DECLARADO, nunca adivinhado: uma heurística que
 * errasse silenciosamente produziria exatamente esse dano.
 *
 * E não há "tentativa silenciosa": BOM, encoding inválido e arquivo ausente
 * falham FECHADO, com o motivo nomeado. Uma procedência que degrada para
 * "provavelmente ok" não é procedência.
 */

import { createHash } from "node:crypto"

export const VENDOR_PROVENANCE_SCHEMA = "gstack.vendor-provenance.v1"

/**
 * Algoritmo e versão andam JUNTOS e ficam gravados no artefato.
 *
 * A versão não é decorativa: se a canonização mudar — outra normalização, outro
 * encoding —, todos os hashes mudam, e sem a versão gravada ninguém conseguiria
 * distinguir "o arquivo mudou" de "a régua mudou". São diagnósticos opostos.
 */
export const HASH_ALGORITMO = "sha256"
export const HASH_VERSAO = "gstack.vendor-hash.v1"

/** Os dois tipos. FECHADO, e sempre DECLARADO — nunca inferido da extensão. */
export const TIPOS_DE_ARQUIVO = Object.freeze(["text", "binary"])

const BOM_UTF8 = Buffer.from([0xef, 0xbb, 0xbf])

/**
 * Os bytes canônicos de um arquivo de TEXTO.
 *
 * Falha FECHADO em três casos, e cada um tem motivo próprio:
 *
 *   • BOM — dois checkouts do mesmo upstream, um com BOM e outro sem, dariam
 *     hashes diferentes. Remover em silêncio seria decidir por quem versionou;
 *     recusar devolve a decisão para quem vendorizou o arquivo.
 *   • encoding inválido — se os bytes não são UTF-8, chamá-los de texto é uma
 *     afirmação errada, e canonizar produziria um terceiro conteúdo que não é
 *     nem o original nem o pretendido.
 *   • ausência — tratada pelo chamador, porque só ele sabe o caminho.
 */
export function bytesCanonicos(conteudo, tipo) {
  const problema = problemaDaCanonizacao(conteudo, tipo)
  if (problema) throw new Error(problema)
  if (tipo === "binary") return conteudo
  // CRLF -> LF. `CR` solitário fica como está: `core.autocrlf` produz CRLF, e um
  // CR sozinho é conteúdo — normalizá-lo mudaria o arquivo em vez de portá-lo.
  const texto = new TextDecoder("utf-8", { fatal: true }).decode(conteudo)
  return Buffer.from(texto.replace(/\r\n/g, "\n"), "utf-8")
}

const REGRAS_DA_CANONIZACAO = Object.freeze([
  {
    quando: (c) => !Buffer.isBuffer(c),
    motivo: () => "conteúdo não é Buffer — canonizar string já perdeu os bytes originais",
  },
  {
    quando: (_c, t) => !TIPOS_DE_ARQUIVO.includes(t),
    motivo: (_c, t) => `tipo \`${t}\` não declarado — text/binary é DECLARAÇÃO, nunca palpite pela extensão`,
  },
  {
    quando: (c, t) => t === "text" && c.subarray(0, 3).equals(BOM_UTF8),
    motivo: () => "BOM UTF-8 presente — remover em silêncio seria decidir por quem versionou; declare o arquivo sem BOM",
  },
  {
    quando: (c, t) => t === "text" && !ehUtf8(c),
    motivo: () => "bytes não são UTF-8 válido — chamar isto de `text` é afirmação errada",
  },
])

function problemaDaCanonizacao(conteudo, tipo) {
  const achado = REGRAS_DA_CANONIZACAO.find((r) => r.quando(conteudo, tipo))
  return achado ? achado.motivo(conteudo, tipo) : null
}

function ehUtf8(buf) {
  try { new TextDecoder("utf-8", { fatal: true }).decode(buf); return true } catch { return false }
}

const digerir = (buf) => `${HASH_ALGORITMO}:${createHash(HASH_ALGORITMO).update(buf).digest("hex")}`

/** A identidade CANÔNICA da fonte. Igual em Windows, Linux e macOS. */
export const sourceHash = (conteudo, tipo) => digerir(bytesCanonicos(conteudo, tipo))

/**
 * Os bytes EFETIVAMENTE distribuídos. Cru, sempre.
 *
 * Não recebe tipo de propósito: aqui não há canonização a escolher. O que foi
 * para dentro do tarball foi para dentro do tarball.
 */
export function packageHash(conteudo) {
  if (!Buffer.isBuffer(conteudo)) throw new Error("packageHash exige os bytes crus do pacote")
  return digerir(conteudo)
}

/**
 * As entradas do manifesto que estão malformadas.
 *
 * Entrada sem `type` é o caso que mais importa: sem ela o verificador teria de
 * adivinhar, e adivinhar errado num binário significa hashear conteúdo
 * corrompido.
 */
export function problemasDoManifest(manifest) {
  if (!manifest || typeof manifest !== "object") return ["manifesto ausente"]
  const cabecalho = problemasDoCabecalho(manifest)
  const arquivos = Array.isArray(manifest.files) ? manifest.files : null
  if (!arquivos) return [...cabecalho, "`files` ausente ou não é lista"]
  return [...cabecalho, ...arquivos.flatMap((f, i) => problemasDaEntrada(f, i))]
}

const problemasDoCabecalho = (m) => [
  ...(m.hashAlgorithm === HASH_ALGORITMO ? [] : [`algoritmo \`${m.hashAlgorithm}\` ≠ \`${HASH_ALGORITMO}\``]),
  ...(m.hashVersion === HASH_VERSAO ? [] : [`versão de hash \`${m.hashVersion}\` ≠ \`${HASH_VERSAO}\``]),
]

const REGRAS_DA_ENTRADA = Object.freeze([
  { quando: (f) => !f || typeof f !== "object", problema: () => "entrada não é objeto" },
  { quando: (f) => !f.path, problema: () => "entrada sem `path`" },
  {
    quando: (f) => !TIPOS_DE_ARQUIVO.includes(f.type),
    problema: (f) => `\`${f.path}\`: \`type\` precisa ser text ou binary, veio ${JSON.stringify(f.type)}`,
  },
  {
    quando: (f) => typeof f.sourceHash !== "string" || !f.sourceHash.startsWith(`${HASH_ALGORITMO}:`),
    problema: (f) => `\`${f.path}\`: \`sourceHash\` ausente ou fora do formato \`${HASH_ALGORITMO}:…\``,
  },
])

const problemasDaEntrada = (f, i) =>
  REGRAS_DA_ENTRADA.filter((r) => r.quando(f)).map((r) => `files[${i}] ${r.problema(f)}`)

/**
 * Verifica um conjunto vendorizado contra o manifesto.
 *
 * `ler` é injetado — devolve `Buffer` ou `null` para ausente. É o que permite
 * rodar a MESMA verificação sobre o worktree, sobre um clone fresco e sobre o
 * conteúdo extraído de um tarball, sem o módulo saber de onde vêm os bytes.
 *
 * ARQUIVO AUSENTE REPROVA. Um manifesto que lista o que não existe é pior do que
 * manifesto nenhum: ele afirma cobertura.
 */
export function verificarVendor({ manifest, ler } = {}) {
  const problemas = problemasDoManifest(manifest)
  if (problemas.length > 0) return relatorio({ ok: false, problems: problemas, files: [] })
  if (typeof ler !== "function") return relatorio({ ok: false, problems: ["`ler` não é função"], files: [] })

  const files = manifest.files.map((f) => conferirArquivo(f, ler))
  return relatorio({
    ok: files.every((f) => f.ok),
    problems: files.filter((f) => !f.ok).map((f) => `${f.path}: ${f.reason}`),
    files,
  })
}

/**
 * O `ler` DENTRO do `try`, e a razao e o proposito da injecao.
 *
 * `ler` existe para a MESMA verificacao rodar sobre o worktree, sobre um clone
 * fresco e sobre bytes extraidos de um tarball -- e cada uma dessas fontes falha
 * de um jeito: permissao negada, arquivo aberto por outro processo, tarball
 * corrompido no meio, disco cheio.
 *
 * Com a chamada FORA do `try`, a excecao escapava de `verificarVendor` inteiro:
 * um unico arquivo ilegivel derrubava a verificacao e os DEMAIS ficavam sem
 * veredito nenhum. Um manifesto de procedencia que morre ao encontrar um
 * problema de I/O e um manifesto que nao verifica.
 *
 * O desfecho continua fail-closed: nao conseguir ler NUNCA vira aprovado, e o
 * motivo do SO chega ao relatorio para quem for investigar.
 */
function conferirArquivo(f, ler) {
  try {
    const bytes = ler(f.path)
    if (!bytes) return { path: f.path, type: f.type, ok: false, reason: "arquivo ausente" }
    const atual = sourceHash(bytes, f.type)
    return {
      path: f.path,
      type: f.type,
      ok: atual === f.sourceHash,
      sourceHash: atual,
      packageHash: packageHash(bytes),
      reason: atual === f.sourceHash ? null : `sourceHash ${atual} ≠ ${f.sourceHash} declarado`,
    }
  } catch (e) {
    return { path: f.path, type: f.type, ok: false, reason: e.message }
  }
}

const relatorio = (campos) => Object.freeze({
  schemaVersion: VENDOR_PROVENANCE_SCHEMA,
  hashAlgorithm: HASH_ALGORITMO,
  hashVersion: HASH_VERSAO,
  ...campos,
})

/**
 * Os caminhos vendorizados que o mapa NÃO cobre, e as entradas ÓRFÃS do mapa.
 *
 * As duas direções são cobradas porque falham de formas opostas: arquivo sem
 * entrada é conteúdo distribuído sem procedência declarada; entrada sem arquivo
 * é procedência declarada para conteúdo que ninguém distribui. A segunda parece
 * inofensiva e não é — ela infla a cobertura aparente do mapa.
 */
export function divergenciasDeCobertura(caminhosEmDisco, caminhosNoMapa) {
  const disco = new Set(caminhosEmDisco)
  const mapa = new Set(caminhosNoMapa)
  return {
    semEntrada: [...disco].filter((p) => !mapa.has(p)).sort(),
    orfas: [...mapa].filter((p) => !disco.has(p)).sort(),
  }
}
