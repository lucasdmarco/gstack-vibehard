/**
 * A FRONTEIRA do motor do PRD54 — TERRITORIAL desde o S54.4b-guard.
 *
 * O QUE ESTES TESTES PROVAVAM, E O QUE PROVAM AGORA. Eles nasceram no S52.G para
 * garantir que o PRD52 não escrevesse o motor autônomo por carona: os schemas do
 * §25 estavam prontos, e escrever o motor em cima deles era a coisa mais natural
 * do mundo — e seria o PRD54 começando sem ninguém ter decidido que começou.
 *
 * O PRD54 começou, por decisão registrada. A prova deixa de ser "o motor não
 * existe" e passa a ser "o motor SÓ existe no território autorizado". Não é
 * afrouxamento: antes bastava não haver motor em lugar nenhum; agora ele precisa
 * estar num lugar só, com uma porta só, e cada capacidade precisa ter sido
 * liberada por uma fatia nomeada.
 *
 * A maior parte deste arquivo são CONTROLES DE MUTAÇÃO — cada saída lateral
 * plausível (mover, reexportar, importar internals, importar por caminho
 * relativo, importar dinamicamente) é construída de propósito e tem de reprovar.
 */
import test from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises"
import { tmpdir } from "node:os"

const repoRoot = path.resolve(import.meta.dirname, "..")
const imp = (rel) => import(`${pathToFileURL(path.join(repoRoot, rel))}?t=${Date.now()}`)
const B = () => imp("src/meta/prd52-boundaries.js")

/** Um repositório sintético com os arquivos que a regra sob teste precisa ler. */
async function repo(arquivos) {
  const dir = await mkdtemp(path.join(tmpdir(), "gstack-fronteira-"))
  for (const [rel, corpo] of Object.entries(arquivos)) {
    const abs = path.join(dir, rel)
    await mkdir(path.dirname(abs), { recursive: true })
    await writeFile(abs, corpo)
  }
  // A fachada precisa existir, senão `enforced` seria falso por outro motivo e o
  // teste mediria a coisa errada.
  const fachada = path.join(dir, "src", "mission", "index.js")
  await mkdir(path.dirname(fachada), { recursive: true })
  if (!arquivos["src/mission/index.js"]) await writeFile(fachada, "export const nada = 1\n")
  return dir
}

const comRepo = async (arquivos, fn) => {
  const dir = await repo(arquivos)
  try { return await fn(dir) } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5 }) }
}

// ── O repositório real ──────────────────────────────────────────────────────

test("a fronteira está sendo RESPEITADA no repo real", async () => {
  const { relatorioDaFronteira } = await B()
  const r = relatorioDaFronteira(repoRoot)
  assert.deepEqual(r.violations, [], `violação de fronteira: ${JSON.stringify(r.violations)}`)
  assert.equal(r.enforced, true)
  assert.equal(r.facade.present, true, "sem fachada não há fronteira a respeitar")
})

test("o motor VIVE no território, e a fachada é a porta", async () => {
  const { TERRITORIO_DO_MOTOR, FACHADA_PUBLICA, PROGRAM_BOUNDARIES } = await B()
  assert.equal(TERRITORIO_DO_MOTOR, "src/mission/")
  assert.equal(FACHADA_PUBLICA, "src/mission/index.js")
  assert.equal(PROGRAM_BOUNDARIES.prd54.territory, TERRITORIO_DO_MOTOR)
  assert.ok(PROGRAM_BOUNDARIES.prd54.owns.some((c) => c.includes("ApprovalLease")))
  assert.ok(PROGRAM_BOUNDARIES.prd53.owns.includes("Scenario Lab"), "o PRD53 avalia; não possui o motor")
})

/**
 * A ALLOWLIST CRESCE POR FATIA, e este teste é o que impede o motor de nascer
 * inteiro de uma vez. `scheduler`, `drain` e Task Graph seguem proibidos — NEM
 * dentro do território — porque as fatias que os projetam ainda não chegaram.
 */
test("a allowlist é por FATIA: o que ainda não foi liberado continua proibido em todo lugar", async () => {
  const { CAPACIDADES_OPERACIONAIS, AUTORIZADAS_HOJE } = await B()
  const porNome = new Map(CAPACIDADES_OPERACIONAIS.map((c) => [c.nome, c.fatia]))

  for (const autorizada of ["criarMissao", "transicionar", "emitirLease", "revogarLease", "construirTaskGraph"]) {
    assert.ok(AUTORIZADAS_HOJE.includes(autorizada), `${autorizada} devia estar liberada`)
  }
  for (const proibida of ["agendarMissao", "missionScheduler", "drenarMissao", "runMissionLoop", "retomarMissao"]) {
    assert.equal(porNome.get(proibida), null, `${proibida} não pode estar liberada ainda`)
    assert.equal(AUTORIZADAS_HOJE.includes(proibida), false)
  }
})

/**
 * A LIBERAÇÃO DO S54.4c É ESTRUTURA, NÃO EXECUÇÃO.
 *
 * O Task Graph monta, valida, ordena, transiciona nó e serializa. Ele não roda,
 * não agenda e não retoma — e é isso que este teste fixa. Um grafo que soubesse
 * executar a si mesmo já seria o scheduler entrando por carona, que é
 * exatamente o modo de o motor nascer inteiro sem ninguém ter decidido.
 */
test("a fatia do Task Graph libera ESTRUTURA — execução e agendamento seguem fechados", async () => {
  const { CAPACIDADES_OPERACIONAIS } = await B()
  const porFatia = (f) => CAPACIDADES_OPERACIONAIS.filter((c) => c.fatia === f).map((c) => c.nome).sort()

  assert.deepEqual(porFatia("S54.4c"), [
    "buildTaskGraph", "construirTaskGraph", "ordemTopologica",
    "propagarBloqueio", "serializarGrafo", "transicionarNo",
  ], "a fatia libera exatamente o mínimo previsto — nem um nome a mais")

  for (const execucao of ["agendarMissao", "scheduleMission", "missionScheduler", "missionEngine",
    "runMissionLoop", "rodarMissao", "retomarMissao", "resumeMission", "drenarMissao", "drainMission"]) {
    assert.equal(CAPACIDADES_OPERACIONAIS.find((c) => c.nome === execucao).fatia, null,
      `${execucao} é execução/agendamento e não pode ter sido liberada junto`)
  }
})

/**
 * A FATIA QUE TOCA EFEITO é a que mais precisa de fronteira desenhada.
 *
 * O journal REGISTRA; ele não age. `registrarTentativa` grava a intenção ANTES
 * de qualquer efeito e `registrarResultado` só aceita desfecho de tentativa que
 * já existe — é assim que "nenhum efeito antes do registro" vira estrutura em
 * vez de regra de conduta. Reconstruir estado por replay NÃO é retomar, e é por
 * isso que `retomarMissao` continua fechada.
 */
test("a fatia do journal libera REGISTRO — execução, agendamento e retomada seguem fechados", async () => {
  const { CAPACIDADES_OPERACIONAIS } = await B()
  const porFatia = (f) => CAPACIDADES_OPERACIONAIS.filter((c) => c.fatia === f).map((c) => c.nome).sort()

  assert.deepEqual(porFatia("S54.4d"), [
    "abrirJournal", "estadoDoJournal", "executarTentativa", "projetarCheckpoint",
    "registrarCheckpoint", "registrarResultado", "registrarTentativa",
    "replayDoJournal", "verificarIntegridade",
  ], "a fatia libera exatamente o mínimo previsto — nem um nome a mais")

  for (const fechada of ["retomarMissao", "resumeMission", "agendarMissao", "runMissionLoop", "drenarMissao"]) {
    assert.equal(CAPACIDADES_OPERACIONAIS.find((c) => c.nome === fechada).fatia, null,
      `${fechada} não pode ter entrado junto com o journal`)
  }
})

/**
 * O EXECUTOR DE UMA TENTATIVA É A PORTA MAIS PRÓXIMA DA CONCORRÊNCIA.
 *
 * Bastaria um `map` sobre tentativas para `executarTentativa` virar paralelismo
 * — sem ninguém ter desenhado ordenação, lease compartilhada ou contenção. Por
 * isso os nomes plurais e de lote entram na tabela como PROIBIDOS: não basta não
 * escrevê-los, é preciso que escrevê-los reprove.
 */
test("concorrência e reconciliação ficam FECHADAS mesmo com o executor liberado", async () => {
  const { CAPACIDADES_OPERACIONAIS } = await B()
  const porNome = new Map(CAPACIDADES_OPERACIONAIS.map((c) => [c.nome, c.fatia]))

  assert.equal(porNome.get("executarTentativa"), "S54.4d", "o singular é o que foi liberado")
  for (const plural of ["executarTentativas", "executarEmParalelo", "executarLote", "runConcurrent"]) {
    assert.equal(porNome.get(plural), null, `${plural} é concorrência e não pode entrar por carona do singular`)
  }
  for (const futuro of ["reconciliarEfeito", "reconcileEffect"]) {
    assert.equal(porNome.get(futuro), null,
      `${futuro} exige falar com o destino do efeito — desenho próprio, decisão própria`)
  }
})

/**
 * A FATIA FINAL MEDE E DECIDE; ela não aplica.
 *
 * `avaliarDrift` compara o que a missão fixou com o que se observa;
 * `adjudicarPromocao` julga evidência; `registrarPromocao` grava a decisão de
 * uma AUTORIDADE. Materializar no workspace, publicar e promover
 * automaticamente ficam de fora — e o nome de cada um está na tabela como
 * proibido, para que escrevê-lo REPROVE.
 */
test("a fatia de drift/promoção libera MEDIR e DECIDIR — aplicar e publicar seguem fechados", async () => {
  const { CAPACIDADES_OPERACIONAIS } = await B()
  const porFatia = (f) => CAPACIDADES_OPERACIONAIS.filter((c) => c.fatia === f).map((c) => c.nome).sort()
  const porNome = new Map(CAPACIDADES_OPERACIONAIS.map((c) => [c.nome, c.fatia]))

  assert.deepEqual(porFatia("S54.4e"), [
    "adjudicarPromocao", "avaliarDrift", "estadoDaPromocao", "registrarPromocao", "revogarPromocao",
  ], "a fatia libera exatamente o mínimo previsto — nem um nome a mais")

  const fechadas = [
    "promoverAutomaticamente", "autoPromote",       // teste verde não é autoridade
    "aplicarPromocao", "applyPromotion", "mutarWorkspace", // aplicar é efeito
    "publicarPromocao", "deployPromocao",           // publicar é efeito
    "retryAutomatico", "autoRetry",                 // desfaria o `inconclusive`
    "agendarMissao", "runMissionLoop", "drenarMissao", "retomarMissao",
    "executarEmParalelo", "reconciliarEfeito",
  ]
  for (const nome of fechadas) {
    assert.equal(porNome.get(nome), null, `${nome} não pode ter sido liberada nesta fatia`)
  }
})

/**
 * ALIAS É A SAÍDA MAIS BARATA. Renomear `promoverAutomaticamente` para qualquer
 * coisa não muda o que ele faz — mas a tabela só acusa os nomes que conhece. O
 * que a fronteira garante é que os nomes CONHECIDOS reprovem em qualquer lugar,
 * e que reexportar a fachada de fora reprove também.
 */
test("MUTAÇÃO: promoção automática e aplicação ao workspace reprovam em qualquer lugar", async () => {
  const { violacoesDaFronteira } = await B()
  await comRepo({
    "src/mission/atalho.js": "export function promoverAutomaticamente(x) { return x }\n",
    "src/dream/aplicador.js": "export function aplicarPromocao(x) { return x }\n",
  }, (dir) => {
    const v = violacoesDaFronteira(dir)
    assert.ok(v.some((x) => x.rule === "capacidade_sem_fatia" && /promoverAutomaticamente/.test(x.detail)),
      `dentro do território, capacidade sem fatia reprova: ${JSON.stringify(v)}`)
    assert.ok(v.some((x) => x.rule === "implementacao_fora_do_territorio" && /aplicarPromocao/.test(x.detail)),
      "e fora do território reprova por outro motivo")
  })
})

/**
 * O PORTO DE VERIFICAÇÃO (S54.4f). `verificarDrift` entra na tabela para que só
 * o território possa IMPLEMENTÁ-LO: um `verificarDrift` escrito fora daqui seria
 * uma segunda régua de drift, e duas réguas é como uma delas afrouxa sem ninguém
 * ver. Quem está fora RECEBE a função pela fachada e a passa como parâmetro —
 * parâmetro não é export, e a fronteira não o toca.
 */
test("a fatia do porto de drift libera o verificador, seu contrato e a derivação dos anchors", async () => {
  const { CAPACIDADES_OPERACIONAIS } = await B()
  const porFatia = (f) => CAPACIDADES_OPERACIONAIS.filter((c) => c.fatia === f).map((c) => c.nome).sort()
  // `anchorsDaMissao` entrou na integração: ela deriva da MISSÃO os quatro
  // valores que o verificador recebe. Deixá-la de fora da tabela seria abrir a
  // exceção "é função pequena" — e é justamente a função pequena que, escrita
  // fora do território, derivaria os anchors que convêm a quem a escreveu.
  assert.deepEqual(porFatia("S54.4f"), ["anchorsDaMissao", "problemasDoVeredito", "verificarDrift"])
})

test("MUTAÇÃO: derivar anchors FORA do território reprova", async () => {
  const { violacoesDaFronteira } = await B()
  await comRepo({
    "src/dream/meus-anchors.js": "export const anchorsDaMissao = (m) => ({ ...m })\n",
  }, (dir) => {
    const v = violacoesDaFronteira(dir)
    assert.ok(v.some((x) => x.rule === "implementacao_fora_do_territorio" && /anchorsDaMissao/.test(x.detail)),
      `esperava violação de território, veio ${JSON.stringify(v)}`)
  })
})

test("MUTAÇÃO: uma segunda régua de drift FORA do território reprova", async () => {
  const { violacoesDaFronteira } = await B()
  await comRepo({
    "src/dream/minha-regua.js": "export function verificarDrift(a) { return a }\n",
  }, (dir) => {
    const v = violacoesDaFronteira(dir)
    assert.ok(v.some((x) => x.rule === "implementacao_fora_do_territorio" && /verificarDrift/.test(x.detail)),
      `esperava violação de território, veio ${JSON.stringify(v)}`)
  })
})

test("nenhum nome aparece duas vezes na tabela de capacidades", async () => {
  const { CAPACIDADES_OPERACIONAIS } = await B()
  const nomes = CAPACIDADES_OPERACIONAIS.map((c) => c.nome)
  assert.equal(new Set(nomes).size, nomes.length,
    "nome duplicado com fatias diferentes faria a autorização depender da ordem da lista")
})

// ── Regra 1: implementação fora do território ──────────────────────────────

test("CONTROLE NEGATIVO: capacidade operacional FORA do território reprova", async () => {
  const { violacoesDaFronteira } = await B()
  await comRepo({ "src/dream/motor.js": "export function renovarLease(lease) { return lease }\n" }, (dir) => {
    const v = violacoesDaFronteira(dir)
    assert.equal(v.length, 1)
    assert.equal(v[0].rule, "implementacao_fora_do_territorio")
    assert.equal(v[0].file, "src/dream/motor.js")
    assert.match(v[0].detail, /renovarLease/)
  })
})

/**
 * MUTATION CONTROL do item 8: MOVER a ApprovalLease para fora reprova. É a saída
 * mais óbvia e a que a guarda existe para tornar impossível em silêncio.
 */
test("MUTAÇÃO: mover `emitirLease` para fora de `src/mission/` reprova", async () => {
  const { violacoesDaFronteira } = await B()
  await comRepo({
    "src/project-plan/lease.js": "export function emitirLease(x) { return x }\nexport function consumirBudget(y) { return y }\n",
  }, (dir) => {
    const v = violacoesDaFronteira(dir)
    assert.equal(v.length, 2, "as duas capacidades precisam ser acusadas, não só a primeira")
    assert.deepEqual(v.map((x) => x.rule), ["implementacao_fora_do_territorio", "implementacao_fora_do_territorio"])
  })
})

test("dentro do território, a capacidade liberada NÃO é violação", async () => {
  const { violacoesDaFronteira } = await B()
  await comRepo({ "src/mission/lease.js": "export function emitirLease(x) { return x }\n" }, (dir) => {
    assert.deepEqual(violacoesDaFronteira(dir), [], "o território existe justamente para isto ser legal")
  })
})

// ── Regra 2: fatia não autorizada ──────────────────────────────────────────

test("CONTROLE NEGATIVO: capacidade SEM fatia reprova mesmo DENTRO do território", async () => {
  const { violacoesDaFronteira } = await B()
  await comRepo({ "src/mission/scheduler.js": "export function agendarMissao(m) { return m }\n" }, (dir) => {
    const v = violacoesDaFronteira(dir)
    assert.equal(v.length, 1)
    assert.equal(v[0].rule, "capacidade_sem_fatia")
    assert.match(v[0].detail, /allowlist cresce por decisão/)
  })
})

// ── Regra 3: duplicação de schema do PRD52 ─────────────────────────────────

test("CONTROLE NEGATIVO: o território REDEFINIR schema do PRD52 reprova", async () => {
  const { violacoesDaFronteira } = await B()
  await comRepo({
    "src/mission/lease.js": 'export const APPROVAL_LEASE_SCHEMA = "copiado"\nexport function problemasDaLease(l) { return [] }\n',
  }, (dir) => {
    const v = violacoesDaFronteira(dir)
    assert.equal(v.length, 2)
    assert.ok(v.every((x) => x.rule === "schema_duplicado"))
    assert.match(v[0].detail, /divergem em silêncio/)
  })
})

test("CONSUMIR o schema do PRD52 é o caminho certo — e não é violação", async () => {
  const { violacoesDaFronteira } = await B()
  await comRepo({
    "src/mission/lease.js": 'import { problemasDaLease } from "../meta/mission-schemas.js"\nexport function emitirLease(l) { return problemasDaLease(l) }\n',
  }, (dir) => {
    assert.deepEqual(violacoesDaFronteira(dir), [])
  })
})

// ── Regra 4: import inverso ────────────────────────────────────────────────

test("CONTROLE NEGATIVO: PRD52 importando o runtime reprova — inclusive por import dinâmico", async () => {
  const { violacoesDaFronteira } = await B()
  await comRepo({
    "src/meta/schemas-espertos.js": 'import { criarMissao } from "../mission/index.js"\nexport const x = criarMissao\n',
    "src/meta/schemas-dinamicos.js": 'export async function y() { return import("../mission/identity.js") }\n',
  }, (dir) => {
    const v = violacoesDaFronteira(dir).filter((x) => x.rule === "import_inverso")
    assert.equal(v.length, 2, "estático e dinâmico contam igual — a dependência é a mesma")
    assert.match(v[0].detail, /depender da implementação que ela julga/)
  })
})

// ── Regra 5: furar a fachada ───────────────────────────────────────────────

test("CONTROLE NEGATIVO: importar INTERNALS de fora reprova; a fachada não", async () => {
  const { violacoesDaFronteira } = await B()
  await comRepo({
    "src/commands/usa-internals.js": 'import { criarMissao } from "../mission/identity.js"\nexport const a = criarMissao\n',
    "src/commands/usa-fachada.js": 'import { criarMissao } from "../mission/index.js"\nexport const b = criarMissao\n',
  }, (dir) => {
    const v = violacoesDaFronteira(dir).filter((x) => x.rule === "fura_a_fachada")
    assert.equal(v.length, 1, "só o internals reprova")
    assert.equal(v[0].file, "src/commands/usa-internals.js")
    assert.match(v[0].detail, /index\.js/)
  })
})

test("CONTROLE NEGATIVO: import DINÂMICO de internals também fura a fachada", async () => {
  const { violacoesDaFronteira } = await B()
  await comRepo({
    "src/commands/esperto.js": 'export async function f() { const m = await import("../mission/lease.js"); return m }\n',
  }, (dir) => {
    const v = violacoesDaFronteira(dir).filter((x) => x.rule === "fura_a_fachada")
    assert.equal(v.length, 1, "trocar `import` por `import()` não é uma brecha, é a mesma porta")
  })
})

// ── Regra 6: reexport lateral ──────────────────────────────────────────────

/**
 * MUTATION CONTROL do item 8: REEXPORTAR a lease de fora cria uma segunda porta
 * para o motor. É a saída mais silenciosa de todas — o arquivo não implementa
 * nada, só reapresenta.
 */
test("MUTAÇÃO: reexportar o motor de fora do território reprova", async () => {
  const { violacoesDaFronteira } = await B()
  await comRepo({
    "src/dream/atalho.js": 'export { emitirLease } from "../mission/lease.js"\n',
  }, (dir) => {
    const v = violacoesDaFronteira(dir)
    assert.ok(v.some((x) => x.rule === "reexport_lateral"), `esperava reexport_lateral, veio ${JSON.stringify(v)}`)
  })
})

test("MUTAÇÃO: `export * from` e alias também são reexport", async () => {
  const { violacoesDaFronteira } = await B()
  await comRepo({
    "src/dream/estrela.js": 'export * from "../mission/index.js"\n',
    "src/dream/apelido.js": 'export { emitirLease as darPermissao } from "../mission/lease.js"\n',
  }, (dir) => {
    const v = violacoesDaFronteira(dir).filter((x) => x.rule === "reexport_lateral")
    assert.equal(v.length, 2, "renomear na saída não muda o que está saindo")
  })
})

// ── A guarda continua olhando EXPORT, não texto ────────────────────────────

test("comentário que NOMEIA a capacidade não é capacidade", async () => {
  const { violacoesDaFronteira } = await B()
  await comRepo({
    "src/meta/doc.js": "// Não há agendarMissao aqui: o scheduler é do PRD54, e revogarLease também.\nexport const x = 1\n",
  }, (dir) => {
    assert.deepEqual(violacoesDaFronteira(dir), [],
      "procurar palavra no texto faria a guarda gritar com a própria documentação")
  })
})

test("cada capacidade tem UM dono — nada aparece em dois programas", async () => {
  const { PROGRAM_BOUNDARIES } = await B()
  const todas = Object.values(PROGRAM_BOUNDARIES).flatMap((p) => p.owns)
  assert.equal(new Set(todas).size, todas.length, "capacidade em dois programas é fronteira sem fronteira")
})

/**
 * Sem fachada, `enforced` seria verde por vacuidade — nada a furar, logo nada
 * acusado. É o modo de falha que o arquivo inteiro existe para impedir.
 */
test("CONTROLE NEGATIVO: fachada AUSENTE derruba `enforced` mesmo sem violação", async () => {
  const { relatorioDaFronteira } = await B()
  const dir = await mkdtemp(path.join(tmpdir(), "gstack-sem-fachada-"))
  try {
    await mkdir(path.join(dir, "src", "mission"), { recursive: true })
    await writeFile(path.join(dir, "src", "mission", "identity.js"), "export function criarMissao() { return 1 }\n")
    const r = relatorioDaFronteira(dir)
    assert.deepEqual(r.violations, [], "não há violação de regra")
    assert.equal(r.facade.present, false)
    assert.equal(r.enforced, false, "e ainda assim a fronteira NÃO está garantida")
  } finally { await rm(dir, { recursive: true, force: true, maxRetries: 5 }) }
})
