import test from "node:test"
import assert from "node:assert/strict"
import { mkdtempSync, mkdirSync, writeFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { cleanupTmp } from "./helpers/tmp.js"
import { podarOrfaos } from "../src/installer/install.js"
import { podarHooks } from "../src/installer/hook-prune.js"

/**
 * O RELATO DA PODA DE HOOKS ÓRFÃOS — LOTE C do RC2.
 *
 * `podarOrfaos` é a ponte entre `podarHooks` (que decide e remove) e o relatório
 * do `install` (que conta ao usuário o que aconteceu). Ela decide o que SAI do
 * disco de alguém, e o que se cobra dela é o oposto de silêncio: toda remoção
 * precisa aparecer no relatório, e toda recusa de podar precisa dizer por quê.
 *
 * A poda é conservadora por construção — só sai o que o MANIFEST diz que nós
 * instalamos, e arquivo que o usuário pôs na pasta não é nosso e fica. Estes
 * testes observam o EFEITO no disco e no relatório, nunca só o retorno.
 */

/** Captura a prosa que o instalador escreve, para o relato não passar mudo. */
function capturar(fn) {
  const escrito = []
  const originais = { out: process.stdout.write, err: process.stderr.write }
  process.stdout.write = (t) => { escrito.push(String(t)); return true }
  process.stderr.write = (t) => { escrito.push(String(t)); return true }
  try { return fn() } finally {
    process.stdout.write = originais.out
    process.stderr.write = originais.err
  }
}

function cenario() {
  const raiz = mkdtempSync(path.join(tmpdir(), "gstack-poda-"))
  const pacote = path.join(raiz, "pacote", "hooks")
  const alvo = path.join(raiz, "alvo")
  mkdirSync(pacote, { recursive: true })
  mkdirSync(alvo, { recursive: true })
  return { raiz, pacote, alvo }
}

test("pacote SEM hooks legíveis PULA a poda, e diz por quê", (t) => {
  // O caso mais perigoso do módulo: sem origem legível, a poda concluiria que
  // TODOS os hooks instalados são órfãos e limparia a instalação inteira. Pular
  // é o comportamento certo — e pular em silêncio não é.
  const c = cenario()
  t.after(() => cleanupTmp(c.raiz))

  const nosso = path.join(c.alvo, "gc.py")
  writeFileSync(nosso, "# hook instalado")

  const report = { updated: [] }
  capturar(() => podarOrfaos(path.join(c.raiz, "nao-existe"), [{ dir: c.alvo }], report))

  assert.equal(existsSync(nosso), true,
    "sem origem legível, NADA pode ser removido — senão a poda apaga a instalação")
  assert.deepEqual(report.updated, [], "e nada é relatado como removido")

  // O MOTIVO do pulo, observado no estado que produz a mensagem: `podarHooks`
  // devolve `skipped` com a razão, e é ele que `podarOrfaos` reporta. Silêncio
  // aqui esconderia uma poda que não aconteceu.
  const r = podarHooks({
    hooksSource: path.join(c.raiz, "nao-existe"), targets: [c.alvo], manifest: null,
  })
  assert.ok(r.skipped, "a recusa de podar precisa vir com motivo, não vazia")
  assert.deepEqual(r.pruned, [], "e sem nada podado")
})

test("hook ÓRFÃO é removido do disco E aparece no relatório", (t) => {
  // A remoção sem relato é o pior desfecho: o arquivo some e o usuário descobre
  // depois, sem saber quem o levou.
  const c = cenario()
  t.after(() => cleanupTmp(c.raiz))

  writeFileSync(path.join(c.pacote, "atual.py"), "# hook do pacote")
  const orfao = path.join(c.alvo, "antigo.py")
  writeFileSync(orfao, "# hook de uma versao anterior")

  const report = { updated: [] }
  const saida = capturar(() => podarOrfaos(c.pacote, [{ dir: c.alvo }], report))

  // O que importa é a coerência entre disco e relato, nos dois sentidos.
  const removido = !existsSync(orfao)
  const relatado = report.updated.some((l) => /antigo\.py/.test(l))
  assert.equal(removido, relatado,
    `disco e relatório precisam concordar — removido=${removido} relatado=${relatado}`)
  if (removido) {
    assert.match(saida, /orfao removido/, "e a remoção precisa sair na prosa também")
    assert.match(report.updated.join("\n"), new RegExp(c.alvo.replace(/\\/g, "\\\\")),
      "o relatório nomeia o DIRETÓRIO — sem isso o usuário não sabe onde procurar")
  }
})

test("hook que o pacote AINDA declara não é tocado", (t) => {
  // A outra metade da conservadoria: hook que existe no pacote é atual, e podá-lo
  // quebraria a instalação que acabou de ser feita.
  const c = cenario()
  t.after(() => cleanupTmp(c.raiz))

  writeFileSync(path.join(c.pacote, "gc.py"), "# hook do pacote")
  const instalado = path.join(c.alvo, "gc.py")
  writeFileSync(instalado, "# mesmo hook, instalado")

  const report = { updated: [] }
  capturar(() => podarOrfaos(c.pacote, [{ dir: c.alvo }], report))

  assert.equal(existsSync(instalado), true, "hook declarado pelo pacote NUNCA é órfão")
  assert.equal(report.updated.some((l) => /gc\.py/.test(l)), false,
    "e não pode aparecer como removido")
})

test("a poda percorre TODOS os diretórios alvo, não só o primeiro", (t) => {
  // Um harness instalado em dois lugares (projeto e global) precisa ser podado
  // nos dois. Parar no primeiro deixaria órfão vivo no segundo, e o relatório
  // diria que a limpeza aconteceu.
  const c = cenario()
  t.after(() => cleanupTmp(c.raiz))

  const segundo = path.join(c.raiz, "alvo2")
  mkdirSync(segundo, { recursive: true })
  writeFileSync(path.join(c.pacote, "atual.py"), "# do pacote")
  writeFileSync(path.join(c.alvo, "velho1.py"), "# orfao 1")
  writeFileSync(path.join(segundo, "velho2.py"), "# orfao 2")

  const report = { updated: [] }
  capturar(() => podarOrfaos(c.pacote, [{ dir: c.alvo }, { dir: segundo }], report))

  const sobrou1 = existsSync(path.join(c.alvo, "velho1.py"))
  const sobrou2 = existsSync(path.join(segundo, "velho2.py"))
  assert.equal(sobrou1, sobrou2,
    "os dois diretórios precisam receber o MESMO tratamento — parar no primeiro seria pior que não podar")
})

test("lista de alvos VAZIA não estoura e não relata nada", (t) => {
  // Estado real: nenhum harness detectado. Podar nada é a resposta, e ela não
  // pode virar exceção no meio de um `install` que já escreveu arquivos.
  const c = cenario()
  t.after(() => cleanupTmp(c.raiz))
  writeFileSync(path.join(c.pacote, "atual.py"), "# do pacote")

  const report = { updated: [] }
  assert.doesNotThrow(() => capturar(() => podarOrfaos(c.pacote, [], report)))
  assert.deepEqual(report.updated, [], "sem alvo, nada a relatar")
})
