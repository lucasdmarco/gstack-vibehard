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

/**
 * O pior veredito manda — a dimensão mais grave define o do conjunto.
 *
 * SÓ RODA QUANDO ALGO BLOQUEIA. `vereditoFinal` chama esta função apenas com
 * `bloqueia === true`, e `bloqueia` é a disjunção de motivo, dimensão suja,
 * mudança contada e espécie desconhecida. Logo, se nenhuma dimensão está suja e
 * não há motivo nem desconhecida, a única coisa que pode ter bloqueado é
 * `mudou` — e por isso o caso "nenhuma dimensão suja" devolve `changed` DIRETO,
 * sem ternário.
 *
 * O `: VEREDITO_LIMPO` que existia ali era inalcançável: `piorVeredito` nunca é
 * chamada quando nada bloqueia. Manter o ramo sugeriria que esta função pode
 * absolver, e ela não pode — quem absolve é o `bloqueia` do chamador.
 */
function piorVeredito(dimensions, mudou, desconhecidas, motivo) {
  if (motivo) return "unverifiable"
  if (desconhecidas) return "corrupt"
  const presentes = Object.values(dimensions).filter((v) => v !== VEREDITO_LIMPO)
  if (presentes.length === 0) return "changed"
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

// ── O contrato do verificador de drift (S54.4f) ────────────────────────────

/**
 * OS ANCHORS IMUTÁVEIS DA MISSÃO. São eles que o verificador recebe e que o
 * veredito precisa DEVOLVER — a repetição é o que amarra a resposta à pergunta.
 *
 * Sem o eco, um veredito `unchanged` de outra missão passaria por bom: ele
 * diria a verdade sobre uma árvore que não é a desta missão.
 */
export const ANCHORS_DA_MISSAO = Object.freeze([
  "missionId", "sourceCommit", "workspaceSnapshotHash", "graphHash",
])

/**
 * Os problemas de um veredito recebido de um verificador injetado.
 *
 * ═══ O QUE ESTA VALIDAÇÃO ALCANÇA, E O QUE NÃO ═══
 *
 * Ela impede que um veredito de OUTRA missão, de outro snapshot, sem
 * `observationHash` ou com estado diferente de `unchanged` seja aceito. O que
 * ela NÃO faz é impedir um chamador determinado de FABRICAR um veredito que
 * ecoe os anchors certos — nenhuma validação de forma consegue isso.
 *
 * O que a exigência de FUNÇÃO (em vez de veredito pronto) compra é o MOMENTO: o
 * verificador é chamado imediatamente antes do intent, e não num ponto anterior
 * escolhido por quem chama. É estreitamento de janela, não prova de honestidade
 * — e a diferença está escrita aqui para ninguém confundir as duas.
 */
export function problemasDoVeredito(veredito, anchors) {
  if (naoEhObjeto(anchors)) return ["anchors da missão ausentes"]
  if (naoEhObjeto(veredito)) return ["veredito de drift ausente — sem verificação não se executa"]
  return REGRAS_DO_VEREDITO.filter((r) => r.quando(veredito, anchors)).map((r) => r.problema(veredito, anchors))
}

const REGRAS_DO_VEREDITO = Object.freeze([
  {
    quando: (v) => v.stale === true,
    problema: () => "veredito marcado como `stale` — observação velha não descreve a árvore de agora",
  },
  {
    // Cobre `changed`, `missing`, `unverifiable` e `corrupt` de uma vez: só
    // `unchanged` autoriza, e o motivo vai junto.
    quando: (v) => v.state !== VEREDITO_LIMPO,
    problema: (v) => `veredito \`${v.state}\`: só \`${VEREDITO_LIMPO}\` autoriza executar${v.reason ? ` (${v.reason})` : ""}`,
  },
  {
    quando: (v) => !v.observationHash,
    problema: () => "veredito sem `observationHash` — um `unchanged` que não diz o que observou não é verificável",
  },
  ...ANCHORS_DA_MISSAO.map((a) => ({
    quando: (v, anchors) => v[a] !== anchors[a],
    problema: (v, anchors) => `anchor \`${a}\` divergente: veredito diz ${JSON.stringify(v[a])}, a missão fixou ${JSON.stringify(anchors[a])}`,
  })),
])

export const vereditoDeDriftValido = (v, anchors) => problemasDoVeredito(v, anchors).length === 0

/**
 * O verificador CANÔNICO — a implementação que a fachada entrega.
 *
 * Recebe os anchors e um `observar` injetado, e devolve um veredito no formato
 * do contrato. `observar` é quem toca o mundo (git, disco); esta função só
 * compara e formata — segue valendo que verificar não escreve, não executa e
 * não corrige.
 */
export function verificarDrift(anchors, { observar, contrato = {} } = {}) {
  if (naoEhObjeto(anchors)) throw new Error("verificação sem anchors da missão")
  if (typeof observar !== "function") throw new Error("verificação sem `observar` injetado — este módulo não toca o mundo")

  const observado = observar(anchors)
  const d = avaliarDrift({ fixado: anchors, observado, contrato })
  return Object.freeze({
    ...Object.fromEntries(ANCHORS_DA_MISSAO.map((a) => [a, anchors[a]])),
    state: d.verdict,
    reason: d.reason,
    stale: false,
    observationHash: (observado && observado.observationHash) || null,
    dimensions: d.dimensions,
    changes: d.changes,
  })
}
