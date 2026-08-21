/**
 * DETECTOR DE DRIFT — o verificador do §2.2 (S54.4e, parte 1).
 *
 * Compara o que a missão FIXOU com o que se observa AGORA, e devolve um veredito
 * por dimensão. Não escreve, não executa, não corrige: verificar é uma pergunta,
 * e uma pergunta que conserta o que encontra deixa de ser pergunta.
 *
 * ═══ AUSÊNCIA DE PROVA NUNCA É AUSÊNCIA DE DRIFT ═══
 *
 * É a regra que rege o arquivo inteiro. Cinco vereditos, e os três últimos são o
 * ponto:
 *
 *   unchanged     — comparado, e igual;
 *   changed       — comparado, e diferente;
 *   missing       — o lado observado NÃO EXISTE. Não é igual nem diferente;
 *   unverifiable  — faltou a régua: sem fixação, sem observação, sem git;
 *   corrupt       — o que veio não é do formato esperado.
 *
 * Um detector que colapsasse `missing`/`unverifiable` em `unchanged` reportaria
 * estabilidade que ninguém observou — e é assim que um run verde descreve uma
 * árvore que já não existe.
 *
 * ═══ TOCTOU: O QUE ESTA VERIFICAÇÃO NÃO GARANTE ═══
 *
 * Verificar o snapshot NÃO autoriza assumir que ele continuará igual durante um
 * efeito. Entre a leitura e o efeito existe uma janela, e nada aqui a fecha —
 * outro processo pode escrever no intervalo. O veredito descreve o INSTANTE da
 * observação, e é por isso que ele é reverificado antes de promover, e não uma
 * vez só no começo do run.
 *
 * Quem precisa de garantia durante o efeito precisa de lock ou worktree
 * exclusiva; nenhum dos dois é desta fatia.
 */

import { naoEhObjeto } from "../meta/schema-rules.js"

export const DRIFT_SCHEMA = "gstack.mission-drift.v1"

/** Os vereditos por dimensão. FECHADO e ORDENADO por gravidade. */
export const VEREDITOS = Object.freeze(["unchanged", "changed", "missing", "unverifiable", "corrupt"])

/** Só este autoriza seguir. Os outros quatro bloqueiam. */
export const VEREDITO_LIMPO = "unchanged"

/**
 * As dimensões comparadas. Cada uma tem um nome próprio porque cada uma exige
 * uma ação diferente de quem for consertar: commit trocado é `git checkout`,
 * schema diferente é migração, journal adulterado é incidente.
 */
export const DIMENSOES = Object.freeze([
  "sourceCommit", "workspaceSnapshotHash", "graphHash", "journalHeadHash", "config", "schemas",
])

/**
 * Os resíduos que NÃO contam como drift. Lista FECHADA e VERSIONADA.
 *
 * Ela é estática de propósito. Uma allowlist derivada do que se observa se
 * ajustaria ao drift em vez de acusá-lo — bastaria o ruído aparecer para virar
 * exceção. Acrescentar item aqui é decisão registrada, com revisão.
 */
export const RESIDUOS_IGNORADOS = Object.freeze([
  ".gstack/",        // estado da própria ferramenta; um run não pode se ver
  "node_modules/",   // dependência instalada, não fonte
  ".git/",           // metadado do próprio git
])

/**
 * Normalização de caminho: barra única, sem `./`, sem barra final.
 *
 * Cross-platform de propósito. `src\\a.js` no Windows e `src/a.js` no Linux são o
 * mesmo arquivo, e um detector que os visse como dois acusaria drift em toda
 * troca de máquina — ruído que ensina a ignorar o alarme.
 */
export const normalizarCaminho = (p) => String(p ?? "")
  .replaceAll("\\", "/")
  // Separador REPETIDO colapsa: `a//b` e `a/b` são o mesmo arquivo, e uma
  // concatenação desastrada produz o primeiro o tempo todo. Isto vale para
  // caminho RELATIVO de repositório, que é tudo o que este módulo vê — um
  // caminho UNC (`\\servidor\share`) não sobreviveria a esta regra, e por isso
  // ele não entra aqui.
  .replace(/\/{2,}/g, "/")
  .replace(/^\.\//, "")
  .replace(/\/+$/, "")

/**
 * Normalização de fim de linha: CRLF e CR viram LF.
 *
 * Só se aplica onde o CONTRATO autorizar. Fora disso, EOL é conteúdo: um arquivo
 * que mudou de CRLF para LF mudou em disco, e esconder isso apagaria uma
 * diferença real de um binário ou de um arquivo com `-text` no `.gitattributes`.
 */
export const normalizarEol = (t) => String(t ?? "").replace(/\r\n?/g, "\n")

const noResiduo = (rel) => RESIDUOS_IGNORADOS.some((r) => normalizarCaminho(rel).startsWith(normalizarCaminho(r) + "/"))

/** Os caminhos observados que importam — resíduo declarado sai fora. */
export const caminhosRelevantes = (paths = []) =>
  [...paths].map(normalizarCaminho).filter((p) => p && !noResiduo(p)).sort()

// ── Comparação de uma dimensão ─────────────────────────────────────────────

/**
 * Compara UM par fixado/observado.
 *
 * A ordem das perguntas é o contrato: sem fixação não há régua
 * (`unverifiable`); com régua e sem observação, o lado de lá sumiu (`missing`).
 * Inverter as duas faria "não medi" e "não existe" trocarem de nome.
 */
const REGRAS_DA_DIMENSAO = Object.freeze([
  { quando: (f) => f === undefined || f === null, veredito: "unverifiable" },
  { quando: (f, o) => o === undefined, veredito: "unverifiable" },
  { quando: (f, o) => o === null, veredito: "missing" },
  { quando: (f, o) => typeof f !== typeof o, veredito: "corrupt" },
])

export function compararDimensao(fixado, observado) {
  const achado = REGRAS_DA_DIMENSAO.find((r) => r.quando(fixado, observado))
  if (achado) return achado.veredito
  return fixado === observado ? "unchanged" : "changed"
}

// ── Mudanças no workspace, com semântica por espécie ───────────────────────

/**
 * As espécies de mudança de arquivo. Cada uma é NOMEADA porque cada uma pede uma
 * leitura diferente:
 *
 *   added     — arquivo novo. Pode ser artefato de build ou fonte esquecida.
 *   removed   — sumiu. Quase sempre grave: algo que a missão observou não está lá.
 *   modified  — conteúdo diferente.
 *   renamed   — mesmo conteúdo, outro caminho. Não é `added` + `removed`: tratá-lo
 *               assim contaria uma mudança como duas e esconderia a relação.
 *   mode      — só o bit de permissão. Muda comportamento (executável) sem mudar
 *               conteúdo, e um detector que só olhasse hash não veria.
 *   symlink   — o alvo do link mudou. O conteúdo apontado pode ser o mesmo e o
 *               destino, outro — é por isso que symlink tem espécie própria.
 *   eol       — só o fim de linha. É a ÚNICA que o contrato pode declarar
 *               inócua, e só quando declarar.
 */
export const ESPECIES_DE_MUDANCA = Object.freeze([
  "added", "removed", "modified", "renamed", "mode", "symlink", "eol",
])

/** As espécies que o contrato PODE declarar inócuas. Fechada — só `eol`. */
export const ESPECIES_IGNORAVEIS = Object.freeze(["eol"])

/**
 * Classifica as mudanças observadas, aplicando só as tolerâncias DECLARADAS.
 *
 * `toleraEol` vem do contrato da missão, nunca do que se observou. Uma tolerância
 * inferida do próprio drift seria a allowlist dinâmica que este módulo recusa.
 */
export function classificarMudancas(mudancas = [], { toleraEol = false } = {}) {
  const relevantes = (mudancas || [])
    .filter((m) => !naoEhObjeto(m))
    .filter((m) => !noResiduo(m.path))
    .map((m) => ({ ...m, path: normalizarCaminho(m.path) }))

  const desconhecidas = relevantes.filter((m) => !ESPECIES_DE_MUDANCA.includes(m.kind))
  const ignoradas = toleraEol ? relevantes.filter((m) => ESPECIES_IGNORAVEIS.includes(m.kind)) : []
  const contam = relevantes.filter((m) => !ignoradas.includes(m))

  return Object.freeze({
    // Espécie que não conhecemos NÃO é ignorada: é `corrupt`. Tratá-la como
    // inócua deixaria o detector cego para o que ainda não foi desenhado.
    unknown: Object.freeze(desconhecidas.map((m) => m.path)),
    ignored: Object.freeze(ignoradas.map((m) => m.path)),
    counted: Object.freeze(contam.map((m) => ({ path: m.path, kind: m.kind }))),
  })
}

// ── O veredito ─────────────────────────────────────────────────────────────

/**
 * Avalia o drift entre o que a missão fixou e o que se observa.
 *
 * PURA: recebe os dois lados prontos e não vai ao disco. Quem observa é o
 * chamador — e é essa separação que torna o veredito reproduzível, porque a
 * mesma entrada dá o mesmo resultado em qualquer máquina.
 */
export function avaliarDrift({ fixado, observado, contrato = {} } = {}) {
  if (naoEhObjeto(fixado) || naoEhObjeto(observado)) {
    return vereditoFinal({ dimensions: {}, mudancas: null, motivo: "fixado ou observado ausente" })
  }
  const dimensions = Object.fromEntries(
    DIMENSOES.map((d) => [d, compararDimensao(fixado[d], observado[d])]))
  const mudancas = classificarMudancas(observado.changes, { toleraEol: contrato.toleraEol === true })
  return vereditoFinal({ dimensions, mudancas, motivo: null })
}

/**
 * O veredito final. BLOQUEIA salvo prova de estabilidade.
 *
 * `blocks` é o que o chamador consulta, e ele é verdadeiro por padrão: só cai
 * quando TODA dimensão é `unchanged` e nenhuma mudança relevante sobrou. Um
 * default permissivo transformaria qualquer buraco de medição em autorização.
 */
function vereditoFinal({ dimensions, mudancas, motivo }) {
  const sujas = Object.entries(dimensions).filter(([, v]) => v !== VEREDITO_LIMPO)
  const { mudou, desconhecidas } = resumoDasMudancas(mudancas)
  const bloqueia = Boolean(motivo) || sujas.length > 0 || mudou || desconhecidas

  return Object.freeze({
    schemaVersion: DRIFT_SCHEMA,
    verdict: bloqueia ? piorVeredito(dimensions, mudou, desconhecidas, motivo) : VEREDITO_LIMPO,
    blocks: bloqueia,
    dimensions: Object.freeze(dimensions),
    changes: mudancas,
    dirtyDimensions: Object.freeze(sujas.map(([d, v]) => ({ dimension: d, verdict: v }))),
    reason: motivo || razaoDoBloqueio(sujas, mudancas),
  })
}

const resumoDasMudancas = (m) => ({
  mudou: Boolean(m) && m.counted.length > 0,
  desconhecidas: Boolean(m) && m.unknown.length > 0,
})

/** O pior veredito manda — a dimensão mais grave define o do conjunto. */
function piorVeredito(dimensions, mudou, desconhecidas, motivo) {
  if (motivo) return "unverifiable"
  if (desconhecidas) return "corrupt"
  const presentes = Object.values(dimensions).filter((v) => v !== VEREDITO_LIMPO)
  if (presentes.length === 0) return mudou ? "changed" : VEREDITO_LIMPO
  return [...presentes].sort((a, b) => VEREDITOS.indexOf(b) - VEREDITOS.indexOf(a))[0]
}

function razaoDoBloqueio(sujas, mudancas) {
  const partes = sujas.map(([d, v]) => `${d}: ${v}`)
  if (mudancas && mudancas.unknown.length > 0) partes.push(`espécie de mudança desconhecida: ${mudancas.unknown.join(", ")}`)
  if (mudancas && mudancas.counted.length > 0) {
    partes.push(`${mudancas.counted.length} mudança(s) no workspace: ${mudancas.counted.map((m) => `${m.kind} ${m.path}`).join(", ")}`)
  }
  return partes.length > 0 ? partes.join("; ") : null
}

/**
 * O drift permite executar ou promover?
 *
 * Uma função só, consultada pelos dois — porque a resposta é a mesma, e ter duas
 * seria abrir a porta para elas divergirem: alguém acabaria promovendo sob um
 * drift que impediria executar.
 */
export const permiteAvancar = (drift) => Boolean(drift) && drift.blocks === false
