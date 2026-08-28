import test from "node:test"
import assert from "node:assert/strict"
import { renderVerifyStatus, MENSAGEM_DO_STATUS } from "../src/commands/verify.js"

/**
 * A MENSAGEM DE CADA STATUS DO `verify` — LOTE C do RC2.
 *
 * O comentário da tabela em `verify.js` explica por que ela é TABELA e não uma
 * cadeia de `if`: numa cadeia, um status novo cai no `else` — "gates
 * obrigatórios falharam" — e o run acusa uma falha que não houve. Foi o que
 * quase aconteceu com `inconclusive` no S54.3, quando o que houve foi a medição
 * perder o objeto.
 *
 * Essa afirmação só vale se alguém a verificar. Estes testes observam o EFEITO
 * (o que sai em stdout/stderr), não a existência da chave — uma tabela pode ter
 * entrada para todo status e ainda dizer a coisa errada em cada uma.
 */

/** Captura o que o render escreveu. Observa efeito, e não retorno. */
function capturar(fn) {
  const escrito = []
  const originais = { out: process.stdout.write, err: process.stderr.write }
  process.stdout.write = (t) => { escrito.push(String(t)); return true }
  process.stderr.write = (t) => { escrito.push(String(t)); return true }
  try { fn() } finally {
    process.stdout.write = originais.out
    process.stderr.write = originais.err
  }
  return escrito.join("")
}

const relatorio = (extra = {}) => ({ status: "ready", failed: [], timedOut: [], ...extra })

test("`ready` é o ÚNICO status que diz PRONTO", () => {
  const pronto = capturar(() => renderVerifyStatus(relatorio({ status: "ready" })))
  assert.match(pronto, /PRONTO/, "`ready` precisa dizer pronto")

  // A afirmação forte: nenhum outro status pode dizer isso sem qualificação.
  for (const status of ["pending_product", "timed_out", "inconclusive", "blocked"]) {
    const saida = capturar(() => renderVerifyStatus(relatorio({
      status, failed: ["gate-x"], timedOut: ["etapa-y"], inconclusiveReason: "árvore mudou",
    })))
    assert.doesNotMatch(saida, /Projeto PRONTO/,
      `\`${status}\` NÃO pode declarar o projeto pronto`)
  }
})

test("`ready_with_warnings` diz pronto COM AVISOS, e nomeia a causa", () => {
  const saida = capturar(() => renderVerifyStatus(relatorio({
    status: "ready_with_warnings", warnings: ["headroom não roteado"],
  })))
  assert.match(saida, /AVISOS/, "o aviso precisa aparecer")
  assert.match(saida, /Zero-Trust/, "e a ressalva de que não é confiança completa")
  assert.doesNotMatch(saida, /Projeto PRONTO —/, "não é o mesmo que `ready` puro")
})

test("`pending_product` distingue 'build passou' de 'app roda'", () => {
  // A distinção que o status inteiro existe para carregar: testes verdes não
  // provam que o produto sobe.
  const saida = capturar(() => renderVerifyStatus(relatorio({ status: "pending_product" })))
  assert.match(saida, /NÃO declarado pronto/)
  assert.match(saida, /runtime\/preview pendente/, "precisa dizer O QUE está pendente")
  assert.match(saida, /Build\/testes passaram/, "e o que passou, para não parecer falha")
})

test("`timed_out` NOMEIA as etapas que estouraram e diz que os filhos morreram", () => {
  // Timeout sem a etapa é diagnóstico inútil: manda reproduzir para descobrir.
  const saida = capturar(() => renderVerifyStatus(relatorio({
    status: "timed_out", timedOut: ["build", "e2e"],
  })))
  assert.match(saida, /TIMEOUT/)
  assert.match(saida, /build, e2e/, "as etapas precisam ser nomeadas")
  assert.match(saida, /encerrados/, "e o destino dos processos filhos precisa ser dito")
})

test("`timed_out` sem lista de etapas não estoura nem inventa", () => {
  const saida = capturar(() => renderVerifyStatus({ status: "timed_out", failed: [] }))
  assert.match(saida, /TIMEOUT/)
  assert.doesNotMatch(saida, /undefined/, "lista ausente não vira a palavra `undefined`")
})

test("`inconclusive` diz que o relatório é sobre uma árvore que já não existe", () => {
  // O status que motivou a tabela. Ele NÃO é falha: a medição perdeu o objeto, e
  // acusar os gates mandaria investigar o lugar errado.
  const saida = capturar(() => renderVerifyStatus(relatorio({
    status: "inconclusive", inconclusiveReason: "3 arquivos mudaram durante o run",
  })))
  assert.match(saida, /INCONCLUSIVO/)
  assert.match(saida, /3 arquivos mudaram durante o run/, "o motivo observado precisa chegar")
  assert.match(saida, /árvore que já não existe/)
  assert.doesNotMatch(saida, /gates obrigatórios falharam/,
    "inconclusivo NÃO é falha de gate — confundir os dois foi o defeito que a tabela evita")
})

test("status DESCONHECIDO cai em BLOQUEADO, e a tabela é quem torna isso visível", () => {
  // O caso que a cadeia de `if` absorvia. Aqui o fallback é explícito e nomeia
  // os gates que falharam — mas só é alcançado por status fora do vocabulário.
  const saida = capturar(() => renderVerifyStatus({
    status: "um_status_que_ninguem_declarou", failed: ["qg", "fallow"],
  }))
  assert.match(saida, /BLOQUEADO/)
  assert.match(saida, /qg, fallow/, "os gates que falharam precisam ser nomeados")
})

test("MUTAÇÃO: se `inconclusive` saísse da tabela, ele viraria 'gates falharam'", () => {
  // O controle que prova o valor da tabela. Com a entrada, `inconclusive` tem
  // mensagem própria; sem ela, cairia no fallback e o run acusaria uma falha que
  // não houve — exatamente o que quase aconteceu no S54.3.
  const comEntrada = capturar(() => renderVerifyStatus(relatorio({
    status: "inconclusive", inconclusiveReason: "x",
  })))
  const semEntrada = capturar(() => renderVerifyStatus({ status: "inconclusive_removido", failed: ["a"] }))

  assert.doesNotMatch(comEntrada, /BLOQUEADO/, "com entrada na tabela, não é bloqueio")
  assert.match(semEntrada, /BLOQUEADO/, "sem entrada, cairia no fallback")
  assert.notEqual(comEntrada.includes("BLOQUEADO"), semEntrada.includes("BLOQUEADO"),
    "os dois caminhos PRECISAM divergir — é o motivo de a tabela existir")
})

test("a tabela cobre o vocabulário de status que o `verify` produz", () => {
  // Status sem entrada é visível numa tabela — este teste é o que o torna
  // visível cedo, em vez de num run de release.
  for (const status of ["ready", "ready_with_warnings", "pending_product", "timed_out", "inconclusive"]) {
    assert.equal(typeof MENSAGEM_DO_STATUS[status], "function",
      `\`${status}\` precisa ter renderizador próprio`)
  }
  assert.equal(MENSAGEM_DO_STATUS.blocked, undefined,
    "`blocked` NÃO tem entrada de propósito: é o fallback, e ele nomeia os gates")
})
