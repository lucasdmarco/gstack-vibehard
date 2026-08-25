import test from "node:test"
import assert from "node:assert/strict"
import {
  criarMissao, transicionar, divergenciaDaMissao, problemasDaIdentidade, identidadeValida,
  impressaoDaMissao, ESTADOS_DA_MISSAO, CAMPOS_IMUTAVEIS, VERSOES_CONHECIDAS,
  MISSION_IDENTITY_SCHEMA,
} from "../src/mission/identity.js"

/**
 * PRD54 S54.4a — a identidade da missão.
 *
 * O §2.2 exige que toda missão FIXE `sourceCommit` e `workspaceSnapshotHash`. A
 * palavra é fixe: os dois nascem com a missão e nunca mudam. Uma missão que
 * pudesse trocar o commit no meio descreveria, no fim, uma árvore que ela nunca
 * mediu — o defeito do §2.2 com outro nome.
 *
 * A regra que rege o arquivo inteiro: AUSÊNCIA REPROVA. Campo que não existe não
 * é campo neutro; é missão que não sabe de onde veio.
 */

const SNAPSHOT = Object.freeze({
  available: true,
  sourceCommit: "a".repeat(40),
  workspaceSnapshotHash: "b".repeat(64),
})

const missao = (extra = {}) => criarMissao({ snapshot: SNAPSHOT, owner: "lucas", agora: "2026-08-20T12:00:00.000Z", ...extra })

// ── Criação ─────────────────────────────────────────────────────────────────

test("a missão nasce com os dois valores do §2.2 FIXADOS e status `created`", () => {
  const m = missao()
  assert.equal(m.sourceCommit, SNAPSHOT.sourceCommit)
  assert.equal(m.workspaceSnapshotHash, SNAPSHOT.workspaceSnapshotHash)
  assert.equal(m.status, "created")
  assert.equal(m.schemaVersion, MISSION_IDENTITY_SCHEMA)
  assert.match(m.missionId, /^[0-9a-f-]{36}$/)
  assert.deepEqual(problemasDaIdentidade(m), [])
})

/**
 * A IMUTABILIDADE É ESTRUTURAL, e este teste mede o efeito em vez do sintoma.
 *
 * Escrever num objeto congelado LANÇA em modo estrito e falha em SILÊNCIO fora
 * dele. Como não controlamos a rigidez de quem chama, asserir `throws` testaria
 * o chamador; o que importa é que o valor não muda em nenhum dos dois casos.
 */
test("campos imutáveis não mudam — nem quando a escrita falha em silêncio", () => {
  const m = missao()
  assert.equal(Object.isFrozen(m), true)
  const antes = { ...m }
  try { m.sourceCommit = "0".repeat(40) } catch { /* modo estrito lança; fora dele, silêncio */ }
  try { m.status = "completed" } catch { /* idem */ }
  for (const campo of CAMPOS_IMUTAVEIS) assert.equal(m[campo], antes[campo], `${campo} mudou`)
  assert.equal(m.status, "created", "nem o status muda por atribuição direta — só por transição")
})

/** O §2.2 diz "ausência reprova", e workspace não fotografável é ausência de proveniência. */
test("snapshot INDISPONÍVEL reprova a criação — não vira missão sem proveniência", () => {
  assert.throws(() => criarMissao({ snapshot: { available: false, code: "no_git", reason: "não é repositório" }, owner: "lucas" }),
    /ausência de proveniência reprova/)
  assert.throws(() => criarMissao({ snapshot: null, owner: "lucas" }), /snapshot ausente/)
  assert.throws(() => criarMissao({ snapshot: { available: true, sourceCommit: "a".repeat(40) }, owner: "lucas" }),
    /sem `workspaceSnapshotHash`/)
})

test("missão sem dono não é criada — não há a quem prestar contas", () => {
  assert.throws(() => criarMissao({ snapshot: SNAPSHOT, owner: "  " }), /owner vazio/)
  assert.throws(() => criarMissao({ snapshot: SNAPSHOT }), /owner vazio/)
})

// ── Validação ───────────────────────────────────────────────────────────────

test("versão DESCONHECIDA reprova — não se interpreta schema que não se conhece", () => {
  const m = { ...missao(), schemaVersion: "gstack.mission-identity.v9" }
  const p = problemasDaIdentidade(m)
  assert.equal(p.length, 1)
  assert.match(p[0], /schemaVersion desconhecida/)
  assert.equal(identidadeValida(m), false)
  assert.deepEqual([...VERSOES_CONHECIDAS], [MISSION_IDENTITY_SCHEMA])
})

/**
 * SHA curto é ambíguo por construção, e ambiguidade num campo de proveniência é
 * o começo de uma missão que aponta para o commit errado.
 */
test("`sourceCommit` exige SHA COMPLETO — curto é ambíguo e reprova", () => {
  assert.match(problemasDaIdentidade({ ...missao(), sourceCommit: "a1b2c3d" })[0], /não é SHA completo/)
  assert.match(problemasDaIdentidade({ ...missao(), sourceCommit: "A".repeat(40) })[0], /não é SHA completo/,
    "maiúscula não é o formato do git")
})

test("`workspaceSnapshotHash` e `createdAt` têm formato cobrado", () => {
  assert.match(problemasDaIdentidade({ ...missao(), workspaceSnapshotHash: "curto" })[0], /não é sha256/)
  assert.match(problemasDaIdentidade({ ...missao(), createdAt: "20/08/2026" })[0], /ISO-8601/)
})

test("CONTROLE NEGATIVO: cada campo obrigatório AUSENTE é reprovado por nome", () => {
  for (const campo of ["schemaVersion", "missionId", "sourceCommit", "workspaceSnapshotHash", "createdAt", "owner", "status"]) {
    const m = { ...missao() }
    delete m[campo]
    const p = problemasDaIdentidade(m)
    assert.ok(p.some((x) => x.includes(campo)), `remover \`${campo}\` passou despercebido`)
  }
})

test("CONTROLE NEGATIVO: não-objeto não vira identidade por vacuidade", () => {
  for (const lixo of [null, undefined, "missao", 42, []]) {
    assert.ok(problemasDaIdentidade(lixo).length > 0, `${JSON.stringify(lixo)} passou`)
  }
})

// ── Transição ───────────────────────────────────────────────────────────────

test("transicionar devolve missão NOVA e congelada, preservando os imutáveis", () => {
  const m = missao()
  const r = transicionar(m, "running")
  assert.equal(r.status, "running")
  assert.equal(Object.isFrozen(r), true)
  assert.notEqual(r, m, "a original não é mutada")
  assert.equal(m.status, "created")
  for (const campo of CAMPOS_IMUTAVEIS) assert.equal(r[campo], m[campo])
})

/**
 * A PORTA QUE ESTE TESTE FECHA. Uma transição que aceitasse `sourceCommit` no
 * payload seria por onde a proveniência mudaria no meio do caminho — e é
 * exatamente contra isso que o §2.2 existe.
 */
test("transição REJEITA alteração de campo imutável, e nomeia o campo", () => {
  const m = missao()
  for (const campo of CAMPOS_IMUTAVEIS) {
    const valorDiferente = campo === "createdAt" ? "2030-01-01T00:00:00.000Z" : `${m[campo]}-outro`
    assert.throws(() => transicionar(m, "running", { [campo]: valorDiferente }),
      new RegExp(campo), `alterar \`${campo}\` passou`)
  }
})

test("extra que NÃO é imutável passa; e imutável igual ao original não é `alteração`", () => {
  const m = missao()
  const r = transicionar(m, "failed", { detail: "teste reprovou", sourceCommit: m.sourceCommit })
  assert.equal(r.detail, "teste reprovou")
  assert.equal(r.sourceCommit, m.sourceCommit)
})

test("status fora do vocabulário é recusado", () => {
  assert.throws(() => transicionar(missao(), "quase_pronto"), /fora do vocabulário/)
  assert.deepEqual([...ESTADOS_DA_MISSAO], ["created", "running", "blocked", "completed", "failed", "cancelled"])
})

test("transicionar a partir de missão INVÁLIDA reprova antes de qualquer coisa", () => {
  assert.throws(() => transicionar({ status: "created" }, "running"), /missão inválida/)
})

// ── Divergência ─────────────────────────────────────────────────────────────

test("mesma árvore: sem divergência", () => {
  const d = divergenciaDaMissao(missao(), SNAPSHOT)
  assert.equal(d.changed, false)
  assert.equal(d.comparable, true)
})

test("commit trocado e workspace mudado têm nomes DIFERENTES", () => {
  const m = missao()
  const outroCommit = divergenciaDaMissao(m, { ...SNAPSHOT, sourceCommit: "c".repeat(40) })
  assert.equal(outroCommit.kind, "commit_changed")
  assert.match(outroCommit.detail, /→/)

  const outraArvore = divergenciaDaMissao(m, { ...SNAPSHOT, workspaceSnapshotHash: "d".repeat(64) })
  assert.equal(outraArvore.kind, "workspace_changed",
    "trocar o HEAD é mais grave que sujar arquivo, e a promoção precisa distinguir")
})

/** Não conseguir medir NÃO é o mesmo que estar estável — é o erro que o §2.2 nomeia. */
test("CONTROLE NEGATIVO: snapshot indisponível é `unknown`, nunca `changed: false`", () => {
  const m = missao()
  for (const ruim of [null, undefined, { available: false, reason: "git caiu" }]) {
    const d = divergenciaDaMissao(m, ruim)
    assert.equal(d.changed, null, `${JSON.stringify(ruim)} virou veredito`)
    assert.equal(d.comparable, false)
    assert.equal(d.kind, "unknown")
  }
})

// ── Impressão ───────────────────────────────────────────────────────────────

test("a impressão endereça O QUE a missão é — não quando foi criada", () => {
  const a = criarMissao({ snapshot: SNAPSHOT, owner: "lucas", agora: "2026-08-20T12:00:00.000Z" })
  const b = criarMissao({ snapshot: SNAPSHOT, owner: "lucas", agora: "2026-08-21T23:59:59.000Z" })
  assert.notEqual(a.missionId, b.missionId, "são missões distintas")
  assert.equal(impressaoDaMissao(a), impressaoDaMissao(b),
    "mesma árvore e mesmo dono: incluir o relógio faria cada tentativa parecer única e quebraria replay")

  const outroDono = criarMissao({ snapshot: SNAPSHOT, owner: "outra-pessoa" })
  assert.notEqual(impressaoDaMissao(a), impressaoDaMissao(outroDono))
  const outraArvore = criarMissao({ snapshot: { ...SNAPSHOT, workspaceSnapshotHash: "e".repeat(64) }, owner: "lucas" })
  assert.notEqual(impressaoDaMissao(a), impressaoDaMissao(outraArvore))
})
