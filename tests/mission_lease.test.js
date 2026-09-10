import test from "node:test"
import assert from "node:assert/strict"
import {
  emitirLease, autorizacaoDaLease, consumirBudget, revogarLease, renovarLease,
  renewLease, revokeLease, origemDaLinhagem, DIMENSOES_DE_BUDGET, MOTIVOS_DE_NEGACAO,
  congelarValidada,
} from "../src/mission/lease.js"
import { problemasDaLease, acaoCobertaPelaLease } from "../src/meta/mission-schemas.js"

/**
 * PRD54 S54.4b — ApprovalLease.
 *
 * O §25.1 do PRD52 define o que uma lease PRECISA ser. Este módulo constrói o
 * comportamento OPERACIONAL em cima, consumindo aquele contrato em vez de
 * reimplementá-lo — e a fronteira territorial reprova quem duplicar.
 *
 * A regra que rege o arquivo: NENHUMA AUTORIZAÇÃO IMPLÍCITA. Toda porta é
 * fail-closed. Uma permissão que se concede por omissão não é permissão.
 */

const AGORA = "2026-08-20T12:00:00.000Z"
const DEPOIS = "2026-08-20T12:30:00.000Z"
const EXPIRA = "2026-08-20T13:00:00.000Z"
const TARDE = "2026-08-20T14:00:00.000Z"

const base = (extra = {}) => ({
  missionId: "m1",
  authority: { kind: "human", id: "lucas" },
  boundary: { planHash: "p", scopeHash: "s", policyHash: "pol", worktreeId: "w" },
  scope: { paths: ["src/a.js"], tools: ["edit"], commands: ["npm test"], externalEffects: [] },
  budget: { tokens: 100, actions: 5 },
  expiresAt: EXPIRA,
  agora: AGORA,
  ...extra,
})

const lease = (extra = {}) => emitirLease(base(extra))
const acao = (extra = {}) => ({ paths: ["src/a.js"], tools: ["edit"], commands: [], externalEffects: [], ...extra })

// ── Emissão ─────────────────────────────────────────────────────────────────

test("a lease emitida satisfaz o §25.1 do PRD52 — não um contrato paralelo", () => {
  const l = lease()
  assert.deepEqual(problemasDaLease(l), [], "o schema do PRD52 é a régua, e é ele que precisa passar")
  assert.equal(Object.isFrozen(l), true)
  assert.deepEqual(l.lineage, [], "lease nova não tem linhagem — linhagem só nasce de renovação")
  assert.equal(l.revocation, null)
  assert.equal(l.budget.consumed.tokens, 0)
})

test("CONTROLE NEGATIVO: emissão sem autoridade, fronteira ou validade REPROVA", () => {
  assert.throws(() => emitirLease(base({ authority: undefined })), /revogar seria impossível de auditar/)
  assert.throws(() => emitirLease(base({ authority: { kind: "human" } })), /authority incompleta.*id/)
  assert.throws(() => emitirLease(base({ boundary: { planHash: "p" } })), /boundary incompleta/)
  assert.throws(() => emitirLease(base({ expiresAt: "nunca" })), /não expira nunca/)
  assert.throws(() => emitirLease(base({ missionId: null })), /lease órfã/)
})

/**
 * O fail-closed do §25.1 em forma de omissão: não declarar `tools` não pode
 * significar "todas as ferramentas".
 */
test("escopo AUSENTE vira escopo VAZIO — omitir não é autorizar", () => {
  const l = emitirLease(base({ scope: {} }))
  assert.deepEqual([...l.tools], [])
  assert.equal(l.network, false, "rede não declarada é rede negada")
  assert.equal(acaoCobertaPelaLease(l, acao()), false)
  assert.equal(autorizacaoDaLease(l, acao(), { agora: DEPOIS }).reason, "fora_do_escopo")
})

// ── Autorização: as portas fail-closed ─────────────────────────────────────

test("ação dentro do escopo e dentro do prazo é autorizada", () => {
  const r = autorizacaoDaLease(lease(), acao(), { agora: DEPOIS })
  assert.deepEqual(r, { authorized: true, reason: null })
})

test("CONTROLE NEGATIVO: cada porta NEGA com motivo do vocabulário fechado", () => {
  const l = lease()
  const casos = [
    [autorizacaoDaLease(null, acao(), { agora: DEPOIS }), "lease_ausente"],
    [autorizacaoDaLease(l, null, { agora: DEPOIS }), "acao_ausente"],
    [autorizacaoDaLease(l, acao(), { agora: null }), "relogio_ausente"],
    [autorizacaoDaLease(l, acao(), { agora: TARDE }), "lease_expirada"],
    [autorizacaoDaLease(l, acao({ paths: ["src/outro.js"] }), { agora: DEPOIS }), "fora_do_escopo"],
    [autorizacaoDaLease(revogarLease(l, { motivo: "x", agora: DEPOIS }), acao(), { agora: DEPOIS }), "lease_revogada"],
  ]
  for (const [r, esperado] of casos) {
    assert.equal(r.authorized, false)
    assert.equal(r.reason, esperado)
    assert.ok(MOTIVOS_DE_NEGACAO.includes(r.reason), `motivo fora do vocabulário: ${r.reason}`)
  }
})

/**
 * O RELÓGIO É INJETÁVEL, e a ausência dele NEGA. Uma expiração que depende do
 * relógio do processo é impossível de testar sem esperar — e o que não se testa
 * sem esperar não se testa. Mas um chamador que "esquece" de passar a hora não
 * pode ganhar autorização de graça.
 */
test("relógio ausente ou ilegível NEGA — nunca autoriza por omissão", () => {
  const l = lease()
  for (const relogio of [null, undefined, "", "ontem", 12345]) {
    const r = autorizacaoDaLease(l, acao(), { agora: relogio })
    assert.equal(r.authorized, false, `relógio ${JSON.stringify(relogio)} autorizou`)
    assert.equal(r.reason, "relogio_ausente")
  }
})

/**
 * ACHADO REGISTRADO, NÃO CORRIGIDO AQUI. A primeira versão deste teste usava
 * `{ ...lease(), budget: undefined }` e passou — porque `camposObrigatorios` do
 * PRD52 pergunta `!(campo in objeto)`, e uma chave explicitamente `undefined`
 * EXISTE. O buraco é do schema do §25, não deste módulo, e mexer nele aqui seria
 * alterar contrato de outro programa no meio de um sprint de motor. Fica no
 * ledger; o teste usa um inválido que a régua do PRD52 realmente pega.
 */
test("lease INVÁLIDA pelo §25.1 é negada antes de qualquer outra pergunta", () => {
  const quebrada = { ...lease() }
  delete quebrada.budget
  assert.deepEqual(problemasDaLease(quebrada).length > 0, true, "a régua do PRD52 precisa acusar")
  assert.equal(autorizacaoDaLease(quebrada, acao(), { agora: DEPOIS }).reason, "lease_invalida")
})

/**
 * A ORDEM DAS NEGAÇÕES é deliberada: o que fala de PERMISSÃO vem antes do que
 * fala de CONSUMO. Negar por budget uma ação que nem estava no escopo diria a
 * coisa errada a quem for corrigir.
 */
test("fora do escopo E sem budget: o motivo é o escopo, não o budget", () => {
  const gasto = consumirBudget(lease(), { tokens: 100 })
  const r = autorizacaoDaLease(gasto, acao({ paths: ["src/outro.js"], cost: { tokens: 50 } }), { agora: DEPOIS })
  assert.equal(r.reason, "fora_do_escopo")
})

test("a fronteira MUDADA invalida a lease — aprovação dada para outra coisa", () => {
  const l = lease()
  const outroPlano = { planHash: "OUTRO", scopeHash: "s", policyHash: "pol", worktreeId: "w" }
  const r = autorizacaoDaLease(l, acao(), { agora: DEPOIS, contexto: outroPlano })
  assert.equal(r.authorized, false)
  assert.equal(r.reason, "lease_expirada", "o §25.1 trata fronteira mudada e prazo vencido pela mesma porta")
})

// ── Budget: cumulativo e monotônico ────────────────────────────────────────

test("consumo ACUMULA e a lease original não muda", () => {
  const l = lease()
  const a = consumirBudget(l, { tokens: 30 })
  const b = consumirBudget(a, { tokens: 25, actions: 1 })
  assert.equal(l.budget.consumed.tokens, 0, "a original é imutável")
  assert.equal(a.budget.consumed.tokens, 30)
  assert.equal(b.budget.consumed.tokens, 55)
  assert.equal(b.budget.consumed.actions, 1)
  assert.equal(Object.isFrozen(b), true)
})

/**
 * MONOTÔNICO. Uma lease que aceitasse devolução de budget permitiria desfazer o
 * que já foi gasto — e o gasto já aconteceu no mundo. O registro existe para
 * acompanhá-lo, não para negociá-lo.
 */
test("CONTROLE NEGATIVO: consumo NEGATIVO é recusado", () => {
  const l = lease()
  for (const d of DIMENSOES_DE_BUDGET) {
    assert.throws(() => consumirBudget(l, { [d]: -1 }), /monotônico/, `${d} aceitou devolução`)
  }
})

/**
 * Registrar consumo NÃO é autorizar, e é por isso que ultrapassar o teto é
 * aceito no registro: o que já foi gasto precisa aparecer. Quem recusa a PRÓXIMA
 * ação é `autorizacaoDaLease`. Esconder o excesso faria a lease mentir.
 */
test("consumo pode ULTRAPASSAR o teto — e a próxima ação é que é negada", () => {
  const estourada = consumirBudget(lease(), { tokens: 150 })
  assert.equal(estourada.budget.consumed.tokens, 150, "o gasto real precisa aparecer")
  assert.equal(autorizacaoDaLease(estourada, acao({ cost: { tokens: 1 } }), { agora: DEPOIS }).reason, "budget_estourado")
})

test("dimensão SEM teto declarado nunca estoura — `null` não é zero", () => {
  const semTeto = emitirLease(base({ budget: { tokens: 10 } }))
  assert.equal(semTeto.budget.limit.seconds, null)
  const gasto = consumirBudget(semTeto, { seconds: 99999 })
  assert.equal(autorizacaoDaLease(gasto, acao({ cost: { seconds: 1 } }), { agora: DEPOIS }).authorized, true)
  assert.equal(autorizacaoDaLease(gasto, acao({ cost: { tokens: 11 } }), { agora: DEPOIS }).reason, "budget_estourado")
})

// ── Revogação ───────────────────────────────────────────────────────────────

test("revogar devolve lease NOVA com hora e motivo; a original segue válida", () => {
  const l = lease()
  const r = revogarLease(l, { motivo: "usuário cancelou", agora: DEPOIS, by: "lucas" })
  assert.equal(l.revocation, null, "a original é imutável")
  assert.deepEqual(r.revocation, { revokedAt: DEPOIS, reason: "usuário cancelou", by: "lucas" })
  assert.equal(autorizacaoDaLease(r, acao(), { agora: DEPOIS }).reason, "lease_revogada")
})

test("CONTROLE NEGATIVO: revogar sem motivo é recusado", () => {
  assert.throws(() => revogarLease(lease(), { agora: DEPOIS }), /pior diagnóstico possível/)
  assert.throws(() => revogarLease(null, { motivo: "x" }), /revogação sem lease/)
})

test("revogar duas vezes preserva a PRIMEIRA revogação", () => {
  const um = revogarLease(lease(), { motivo: "primeiro", agora: AGORA })
  const dois = revogarLease(um, { motivo: "segundo", agora: DEPOIS })
  assert.equal(dois.revocation.reason, "primeiro", "a decisão que valeu foi a primeira")
  assert.equal(dois, um, "e nada novo é criado")
})

// ── Renovação: lineage, nunca prolongamento ────────────────────────────────

test("renovar cria lease NOVA com linhagem — nunca prolonga a anterior", () => {
  const l = lease()
  const r = renovarLease(l, { expiresAt: "2026-08-20T15:00:00.000Z", agora: DEPOIS })
  assert.notEqual(r.leaseId, l.leaseId, "prolongar em silêncio faria dez minutos virarem eternidade")
  assert.deepEqual([...r.lineage], [l.leaseId])
  assert.equal(l.expiresAt, EXPIRA, "a anterior não é tocada")
  assert.equal(origemDaLinhagem(r), l.leaseId)
  assert.deepEqual(problemasDaLease(r), [])
})

/**
 * O PONTO MAIS FÁCIL DE ERRAR DO SPRINT. Se a renovação zerasse o consumo,
 * renovar seria uma forma de conceder budget novo sem ninguém aprovar — e a
 * lease de dez minutos viraria eterna com teto infinito, um passo de cada vez.
 */
test("o consumo ATRAVESSA a renovação — renovar não é recarregar", () => {
  const gasto = consumirBudget(lease(), { tokens: 95 })
  const r = renovarLease(gasto, { expiresAt: "2026-08-20T15:00:00.000Z", agora: DEPOIS })
  assert.equal(r.budget.consumed.tokens, 95, "renovação que zera o budget é concessão disfarçada")
  assert.equal(autorizacaoDaLease(r, acao({ cost: { tokens: 10 } }), { agora: DEPOIS }).reason, "budget_estourado")
})

test("CONTROLE NEGATIVO: lease REVOGADA não renova", () => {
  const rev = revogarLease(lease(), { motivo: "cancelado", agora: AGORA })
  assert.throws(() => renovarLease(rev, { expiresAt: "2026-08-20T15:00:00.000Z" }),
    /desfaria a decisão de quem revogou/)
})

test("CONTROLE NEGATIVO: renovar sem validade válida é recusado", () => {
  assert.throws(() => renovarLease(lease(), { expiresAt: "sempre" }), /`expiresAt` válida/)
  assert.throws(() => renovarLease(lease(), {}), /`expiresAt` válida/)
})

test("a linhagem CRESCE a cada renovação, e a origem continua a mesma", () => {
  const l = lease()
  const r1 = renovarLease(l, { expiresAt: "2026-08-20T15:00:00.000Z", agora: DEPOIS })
  const r2 = renovarLease(r1, { expiresAt: "2026-08-20T18:00:00.000Z", agora: DEPOIS })
  assert.deepEqual([...r2.lineage], [l.leaseId, r1.leaseId])
  assert.equal(origemDaLinhagem(r2), l.leaseId, "a primeira aprovação que alguém deu")
})

// ── Replay determinístico ──────────────────────────────────────────────────

/**
 * REPLAY DETERMINÍSTICO. Com o relógio injetado e os ids fixados, a mesma
 * sequência produz o mesmo resultado — é o que permite reexecutar uma missão e
 * comparar. Se algo aqui lesse `Date.now()` por dentro, o replay divergiria sem
 * ninguém ter mudado nada.
 */
test("a mesma sequência com os mesmos ids produz leases IDÊNTICAS", () => {
  const roda = () => {
    const l = emitirLease(base({ leaseId: "fixo-1" }))
    const gasto = consumirBudget(l, { tokens: 10, actions: 1 })
    return renovarLease(gasto, { expiresAt: "2026-08-20T15:00:00.000Z", agora: DEPOIS, leaseId: "fixo-2" })
  }
  assert.deepEqual(JSON.parse(JSON.stringify(roda())), JSON.parse(JSON.stringify(roda())))
})

test("os aliases em inglês são a MESMA função — não uma segunda implementação", () => {
  assert.equal(renewLease, renovarLease)
  assert.equal(revokeLease, revogarLease)
})

// ─────────────────────────────────────────────────────────────────────────────
// LOTE A — os ramos que faltavam na lease
// ─────────────────────────────────────────────────────────────────────────────

/**
 * O RELÓGIO REAL, quando ninguém injeta um.
 *
 * Todo teste daqui injeta `agora` para ser determinístico, e por isso o caminho
 * que a PRODUÇÃO usa — `new Date()` — nunca era exercitado. A lease carimba
 * `issuedAt`, `revokedAt` e o `issuedAt` da renovação, e cada um desses carimbos
 * é o que permite auditar QUANDO alguém autorizou. Um carimbo ausente ou
 * malformado transformaria a auditoria em adivinhação.
 *
 * CLASSIFICAÇÃO: caminho válido (o caminho de produção, aliás).
 */
test("sem relógio injetado, os carimbos usam a hora REAL e são ISO válidos", () => {
  const antes = Date.now()
  const l = emitirLease({ ...base(), agora: null })
  const depois = Date.now()

  const emitido = Date.parse(l.issuedAt)
  assert.ok(Number.isFinite(emitido), `\`issuedAt\` precisa ser ISO legível: ${l.issuedAt}`)
  assert.ok(emitido >= antes - 1000 && emitido <= depois + 1000,
    "o carimbo tem que ser DESTE instante, não de um default fixo")

  const r = revogarLease(l, { motivo: "teste", agora: null })
  const revogado = Date.parse(r.revocation.revokedAt)
  assert.ok(Number.isFinite(revogado), "`revokedAt` precisa ser ISO legível")
  assert.ok(revogado >= emitido, "revogar não pode acontecer ANTES de emitir")

  const n = renovarLease(l, { expiresAt: TARDE, agora: null })
  assert.ok(Number.isFinite(Date.parse(n.issuedAt)), "a renovação também carimba")
  assert.notEqual(n.leaseId, l.leaseId, "renovar cria lease NOVA")
})

/**
 * VALIDADE AUSENTE não é validade infinita.
 *
 * `expiresAt` nulo ou ausente cai no `??`, e o `Date.parse("")` que resulta é
 * `NaN` — recusa. O contrário seria uma lease que nunca expira, concedida por
 * OMISSÃO de campo, que é exatamente o tipo de permissão implícita que este
 * módulo inteiro existe para impedir.
 *
 * CLASSIFICAÇÃO: recusa de segurança.
 */
test("lease sem `expiresAt` é RECUSADA — ausência de validade não é validade eterna", () => {
  for (const expiresAt of [null, undefined, ""]) {
    assert.throws(() => emitirLease({ ...base(), expiresAt }),
      /não pode ser emitida/, `expiresAt=${JSON.stringify(expiresAt)} deveria recusar`)
  }
})

test("renovação sem `expiresAt` é RECUSADA pelo mesmo motivo", () => {
  const l = lease()
  for (const expiresAt of [null, undefined, ""]) {
    assert.throws(() => renovarLease(l, { expiresAt }),
      /expiresAt/, `renovar com expiresAt=${JSON.stringify(expiresAt)} deveria recusar`)
  }
})

/**
 * BUDGET AUSENTE OU PARCIAL — `null` não é zero, e ausente não é ilimitado.
 *
 * `autorizacaoDaLease` lê o budget de uma lease que pode ter vindo de disco, de
 * uma versão anterior do schema, ou de um estado truncado. Os três fallbacks
 * (`lease.budget`, `b.limit`, `b.consumed`) são o que impede uma leitura assim
 * de estourar — e o comportamento tem que ser o MESMO que o de uma lease com
 * budget vazio: sem teto declarado, não há teto a ultrapassar.
 *
 * A distinção que importa: teto AUSENTE (`null`) libera; teto ZERO recusa. Um
 * código que tratasse os dois igual daria budget infinito a quem pediu teto zero.
 *
 * CLASSIFICAÇÃO: caminho válido (leitura defensiva de estado externo).
 */
test("budget SEM `limit` e SEM `consumed` não declara teto — e `budget: {}` É schema-válido", () => {
  // O §25.1 exige o CAMPO `budget`, e não a estrutura interna dele. Um budget
  // vazio atravessa a validação e chega ao cálculo de teto -- e ali os fallbacks
  // precisam se comportar como "nenhum teto declarado", nunca como teto zero.
  const l = lease()
  const parcial = Object.freeze({ ...l, budget: Object.freeze({}) })
  assert.deepEqual(problemasDaLease(parcial), [],
    "pré-condição: `budget: {}` precisa ser schema-válido, senão este ramo é inalcançável")

  const r = autorizacaoDaLease(parcial, acao({ cost: { tokens: 999999 } }), { agora: DEPOIS })
  assert.equal(r.authorized, true, `sem teto declarado nada é ultrapassado — ${JSON.stringify(r)}`)

  // e as duas metades do fallback, uma de cada vez
  for (const b of [{ limit: {} }, { consumed: {} }]) {
    const meio = Object.freeze({ ...l, budget: Object.freeze(b) })
    assert.equal(autorizacaoDaLease(meio, acao({ cost: { tokens: 5 } }), { agora: DEPOIS }).authorized, true,
      `budget parcial ${JSON.stringify(b)} não declara teto`)
  }
})

test("CONTROLE NEGATIVO: teto ZERO recusa — `null` e `0` NÃO são a mesma coisa", () => {
  // O par do teste acima, e o que impede a leitura defensiva de virar buraco:
  // se `null` (sem teto) e `0` (teto de nada) fossem tratados igual, pedir teto
  // zero concederia budget infinito.
  const comZero = emitirLease(base({ budget: { tokens: 0 } }))
  const r = autorizacaoDaLease(comZero, acao({ cost: { tokens: 1 } }), { agora: DEPOIS })
  assert.equal(r.authorized, false, "teto zero é teto — 1 token já ultrapassa")
  assert.equal(r.reason, "budget_estourado")
  assert.ok(MOTIVOS_DE_NEGACAO.includes(r.reason), "o motivo vem do vocabulário fechado")

  const semTeto = autorizacaoDaLease(lease({ budget: {} }), acao({ cost: { tokens: 1 } }), { agora: DEPOIS })
  assert.equal(semTeto.authorized, true, "sem teto declarado, o MESMO pedido passa")
})

/**
 * CONSUMO SEM LEASE.
 *
 * Registrar gasto contra `null` significaria contabilizar consumo que nenhuma
 * autorização cobre. O erro é o contrato: quem perdeu a lease no caminho precisa
 * parar ali, e não seguir gastando sem registro.
 *
 * CLASSIFICAÇÃO: recusa de segurança.
 */
test("consumo, revogação e renovação SEM lease são recusados, não tolerados", () => {
  for (const naoLease of [null, undefined, "lease", 42, []]) {
    assert.throws(() => consumirBudget(naoLease, { tokens: 1 }), /consumo sem lease/,
      `consumirBudget(${JSON.stringify(naoLease)}) deveria recusar`)
    assert.throws(() => revogarLease(naoLease, { motivo: "x" }), /revogação sem lease/,
      `revogarLease(${JSON.stringify(naoLease)}) deveria recusar`)
    assert.throws(() => renovarLease(naoLease, { expiresAt: TARDE }), /renovação sem lease/,
      `renovarLease(${JSON.stringify(naoLease)}) deveria recusar`)
  }
})

test("MUTAÇÃO: consumo sem lease que devolvesse objeto vazio esconderia gasto real", () => {
  // O mutante: trocar o `throw` por `return {}`. O gasto aconteceu no mundo, e o
  // registro existe para acompanhá-lo — engolir a chamada faria a lease mentir
  // sobre o que foi consumido, e o teto seguinte seria calculado sobre ficção.
  let lancou = false
  try { consumirBudget(null, { tokens: 50 }) } catch { lancou = true }
  assert.equal(lancou, true, "a chamada TEM que interromper o fluxo, não devolver algo plausível")

  // e o caminho válido continua registrando de verdade
  const l = lease()
  const depois = consumirBudget(l, { tokens: 50 })
  assert.equal(depois.budget.consumed.tokens, 50, "com lease, o consumo é registrado")
})

/**
 * A ORIGEM DE UMA LINHAGEM QUE AINDA NÃO TEM LINHAGEM.
 *
 * Numa lease recém-emitida, `lineage` é vazia — e a origem é ela mesma. O ramo
 * existe para que "a primeira aprovação que alguém deu" tenha resposta desde o
 * primeiro instante, e não só depois da primeira renovação.
 *
 * CLASSIFICAÇÃO: caminho válido.
 */
test("origem de lease NOVA é ela mesma; depois de renovar, é a primeira da cadeia", () => {
  const l = lease()
  assert.deepEqual(l.lineage, [], "pré-condição: lease nova não tem linhagem")
  assert.equal(origemDaLinhagem(l), l.leaseId, "sem linhagem, a origem é a própria lease")

  const n1 = renovarLease(l, { expiresAt: TARDE, agora: DEPOIS })
  assert.equal(origemDaLinhagem(n1), l.leaseId, "renovar preserva a origem")

  const n2 = renovarLease(n1, { expiresAt: TARDE, agora: DEPOIS })
  assert.equal(origemDaLinhagem(n2), l.leaseId,
    "duas renovações depois, a origem continua sendo a PRIMEIRA aprovação")
  assert.deepEqual(n2.lineage, [l.leaseId, n1.leaseId], "a cadeia inteira fica registrada")
})

/**
 * A PÓS-CONDIÇÃO dos construtores, exercitada diretamente.
 *
 * Ela é inalcançável pela API pública — `problemaDaEmissao` e
 * `RENOVACAO_IMPOSSIVEL` recusam antes, e tudo que passa por eles produz lease
 * válida. Isso não a torna dispensável: ela protege contra mudança futura em
 * `fronteiraDe`, `escopoDe` ou `budgetInicial` que passe a produzir registro
 * incompleto. Extraída, ela vira exercitável sem precisar de uma entrada
 * impossível.
 *
 * CLASSIFICAÇÃO: código de defesa em profundidade, tornado testável por refatoração.
 */
test("a pós-condição RECUSA registro que não satisfaz o §25.1, e diz qual construtor", () => {
  const incompleta = { leaseId: "x", missionId: "m1" } // faltam quase todos os campos
  assert.throws(() => congelarValidada(incompleta, "lease"), /lease não satisfaz o §25.1/)
  assert.throws(() => congelarValidada(incompleta, "renovação"), /renovação não satisfaz o §25.1/,
    "o rótulo tem que dizer QUAL construtor falhou — os dois mandam investigar lugares diferentes")
})

test("a pós-condição CONGELA o que aprova — lease mutável seria autorização editável", () => {
  const l = lease()
  const congelada = congelarValidada({ ...l }, "lease")
  assert.equal(Object.isFrozen(congelada), true)
  assert.deepEqual(problemasDaLease(congelada), [])
})

test("budget com `limit` mas SEM a dimensão em `consumed` conta gasto ZERO", () => {
  // O ramo `(b.consumed || {})[d] || 0`: teto declarado obriga a comparar, e a
  // dimensão ausente em `consumed` significa "ainda não gastou nada" — nunca
  // `undefined`, que envenenaria a soma e faria o teto passar a comparar `NaN`.
  const l = lease()
  const semConsumed = Object.freeze({ ...l, budget: Object.freeze({ limit: Object.freeze({ tokens: 10 }) }) })

  const cabe = autorizacaoDaLease(semConsumed, acao({ cost: { tokens: 5 } }), { agora: DEPOIS })
  assert.equal(cabe.authorized, true, "5 de 10, com gasto zero, cabe")

  const estoura = autorizacaoDaLease(semConsumed, acao({ cost: { tokens: 11 } }), { agora: DEPOIS })
  assert.equal(estoura.authorized, false, "11 de 10 estoura — o teto continua sendo teto")
  assert.equal(estoura.reason, "budget_estourado")
})
