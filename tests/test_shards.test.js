import test from "node:test"
import assert from "node:assert/strict"
import path from "node:path"
import { pathToFileURL } from "node:url"

/**
 * RC2 Fase 2 — sharding determinístico e agregador FAIL-CLOSED.
 *
 * O job `test (ubuntu-latest)` morre com `shutdown signal` sempre no MESMO ponto
 * (3200 testes `ok` em três execuções), enquanto Windows completa 4007. Rodar a
 * suíte como um processo só esconde QUAL arquivo estava em voo: o resumo mostra
 * o último teste que passou, não o arquivo que derrubou o runner.
 *
 * O que estes testes protegem não é o desempenho da partição — é a honestidade
 * do fechamento. Um shard verde não pode compensar a ausência de outro.
 */

const repoRoot = path.resolve(import.meta.dirname, "..")
const mod = path.join(repoRoot, "scripts", "test-shards.mjs")
const imp = () => import(`${pathToFileURL(mod)}?t=${Date.now()}`)

const arquivos = (n) => Array.from({ length: n }, (_, i) => `tests/a${String(i).padStart(3, "0")}.test.js`)

// ── A lista canônica ───────────────────────────────────────────────────────

test("a lista canônica é ordenada por PONTO DE CÓDIGO, não por locale", async () => {
  // `localeCompare` muda entre máquinas e sistemas, e uma partição que dependa
  // dela deixa de ser determinística exatamente quando mais importa: comparando
  // um shard do Linux com um do Windows.
  const { listaCanonica } = await imp()
  const l = listaCanonica()
  const ordenada = [...l].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  assert.deepEqual(l, ordenada)
  assert.ok(l.length > 400, `esperava a suíte real, vi ${l.length} arquivos`)
  assert.equal(new Set(l).size, l.length, "a lista não pode ter duplicata")
})

test("o hash da lista muda quando um arquivo entra, sai ou troca de posição", async () => {
  const { hashDaLista } = await imp()
  const base = ["tests/a.test.js", "tests/b.test.js"]
  assert.equal(hashDaLista(base), hashDaLista([...base]), "mesma lista, mesmo hash")
  assert.notEqual(hashDaLista(base), hashDaLista([...base, "tests/c.test.js"]), "entrou arquivo")
  assert.notEqual(hashDaLista(base), hashDaLista([base[1], base[0]]), "trocou de posição")
  assert.notEqual(hashDaLista(base), hashDaLista([base[0]]), "saiu arquivo")
})

// ── A partição ─────────────────────────────────────────────────────────────

test("cada arquivo aparece EXATAMENTE uma vez, sem omissão nem duplicata", async () => {
  const { particionar } = await imp()
  for (const total of [1, 2, 3, 4, 7, 16]) {
    const l = arquivos(97)
    const shards = particionar(l, total)
    const uniao = shards.flat()
    assert.equal(uniao.length, l.length, `total=${total}: contagem diverge`)
    assert.equal(new Set(uniao).size, l.length, `total=${total}: há duplicata`)
    assert.deepEqual([...uniao].sort(), [...l].sort(), `total=${total}: conjunto diverge`)
  }
})

test("a partição é ESTÁVEL — a mesma entrada dá a mesma saída", async () => {
  const { particionar } = await imp()
  const l = arquivos(50)
  assert.deepEqual(particionar(l, 4), particionar(l, 4))
  assert.deepEqual(particionar(l, 4), particionar([...l], 4))
})

test("com duração histórica, o balanceamento é guloso E continua determinístico", async () => {
  const { particionar } = await imp()
  const l = arquivos(8)
  const duracoes = Object.fromEntries(l.map((f, i) => [f, (i + 1) * 100]))
  const a = particionar(l, 2, duracoes)
  const b = particionar(l, 2, duracoes)
  assert.deepEqual(a, b, "mesma entrada, mesma partição")
  assert.equal(a.flat().length, l.length)
  assert.equal(new Set(a.flat()).size, l.length)

  // O guloso precisa aproximar os custos: sem isso, "balanceado" seria só um
  // nome. A soma de cada lado não pode diferir mais que o maior item.
  const custo = (s) => s.reduce((acc, f) => acc + duracoes[f], 0)
  assert.ok(Math.abs(custo(a[0]) - custo(a[1])) <= Math.max(...Object.values(duracoes)),
    `desbalanceado: ${custo(a[0])} vs ${custo(a[1])}`)
})

test("shard VAZIO só é permitido quando há menos arquivo que shard, e o manifest DIZ", async () => {
  const { particionar, construirManifest } = await imp()
  const shards = particionar(arquivos(2), 5)
  assert.equal(shards.filter((s) => s.length === 0).length, 3)

  const m = construirManifest({ total: 4 })
  assert.equal(m.emptyShardsAllowed, false, "a suíte real tem mais arquivo que shard")
  assert.equal(m.shards.filter((s) => s.count === 0).length, 0, "nenhum shard vazio sem justificativa")
})

test("o manifest carrega total, contagem, hash e o critério de balanceamento", async () => {
  const { construirManifest, listaCanonica, hashDaLista } = await imp()
  const m = construirManifest({ total: 4 })
  assert.equal(m.total, 4)
  assert.equal(m.files, listaCanonica().length)
  assert.equal(m.listHash, hashDaLista(listaCanonica()))
  assert.equal(m.balancedBy, "round_robin")
  assert.equal(m.shards.reduce((a, s) => a + s.count, 0), m.files)
})

// ── O agregador: fail-closed ───────────────────────────────────────────────

const recibo = (shard, files, extra = {}) => ({
  shard, total: 2, listHash: "sha256:abc",
  filesPlanned: files.length, filesExecuted: files.length,
  files: files.map((f) => ({ file: f, exitCode: 0, signal: null })),
  totals: { tests: files.length, pass: files.length, fail: 0, skipped: 0 },
  failedFiles: [], exitCode: 0, lastStarted: files.at(-1), lastCompleted: files.at(-1),
  ...extra,
})

test("CAMINHO VÁLIDO: todos os shards presentes e completos fecham verde", async () => {
  const { agregar } = await imp()
  const canonica = ["tests/a.test.js", "tests/b.test.js"]
  const r = agregar({
    recibos: [recibo(1, ["tests/a.test.js"]), recibo(2, ["tests/b.test.js"])],
    esperados: 2, canonica,
  })
  assert.deepEqual(r.problems, [])
  assert.equal(r.ok, true)
  assert.equal(r.executedFiles, 2)
})

test("CONTROLE NEGATIVO: recibo AUSENTE reprova — shard verde não compensa shard mudo", async () => {
  const { agregar } = await imp()
  const r = agregar({
    recibos: [recibo(1, ["tests/a.test.js"])],
    esperados: 2, canonica: ["tests/a.test.js", "tests/b.test.js"],
  })
  assert.equal(r.ok, false)
  assert.ok(r.problems.some((p) => /shard 2\/2: recibo AUSENTE/.test(p)))
})

test("CONTROLE NEGATIVO: arquivo da lista canônica NÃO executado reprova", async () => {
  const { agregar } = await imp()
  const r = agregar({
    recibos: [recibo(1, ["tests/a.test.js"]), recibo(2, [])],
    esperados: 2, canonica: ["tests/a.test.js", "tests/b.test.js"],
  })
  assert.equal(r.ok, false)
  assert.ok(r.problems.some((p) => /NÃO executados/.test(p)))
})

test("CONTROLE NEGATIVO: arquivo em DOIS shards reprova — omissão e duplicata são erros distintos", async () => {
  const { agregar } = await imp()
  const r = agregar({
    recibos: [recibo(1, ["tests/a.test.js"]), recibo(2, ["tests/a.test.js"])],
    esperados: 2, canonica: ["tests/a.test.js"],
  })
  assert.equal(r.ok, false)
  assert.ok(r.problems.some((p) => /MAIS DE UM shard/.test(p)))
})

test("CONTROLE NEGATIVO: recibos de PARTIÇÕES diferentes não formam uma suíte", async () => {
  const { agregar } = await imp()
  const r = agregar({
    recibos: [recibo(1, ["tests/a.test.js"]), recibo(2, ["tests/b.test.js"], { listHash: "sha256:OUTRA" })],
    esperados: 2, canonica: ["tests/a.test.js", "tests/b.test.js"],
  })
  assert.equal(r.ok, false)
  assert.ok(r.problems.some((p) => /PARTIÇÕES diferentes/.test(p)))
})

test("CONTROLE NEGATIVO: shard INTERROMPIDO reprova, e o recibo NOMEIA o arquivo em voo", async () => {
  // O caso do Ubuntu: o processo morre no meio e o shard executa menos do que
  // planejou. Sem esta regra, um shard truncado passaria por completo.
  const { agregar } = await imp()
  const truncado = recibo(2, ["tests/b.test.js"], {
    filesPlanned: 9, filesExecuted: 1,
    lastStarted: "tests/assassino.test.js", lastCompleted: "tests/b.test.js",
  })
  const r = agregar({
    recibos: [recibo(1, ["tests/a.test.js"]), truncado],
    esperados: 2, canonica: ["tests/a.test.js", "tests/b.test.js"],
  })
  assert.equal(r.ok, false)
  const linha = r.problems.find((p) => /executou 1 de 9/.test(p))
  assert.ok(linha, `esperava a linha de truncamento, vi ${JSON.stringify(r.problems)}`)
  assert.match(linha, /assassino\.test\.js/, "o arquivo EM VOO precisa aparecer — é o diagnóstico")
})

test("CONTROLE NEGATIVO: shard com exit != 0 reprova, mesmo com todos os arquivos executados", async () => {
  const { agregar } = await imp()
  const r = agregar({
    recibos: [recibo(1, ["tests/a.test.js"], {
      exitCode: 1, failedFiles: [{ file: "tests/a.test.js", exitCode: 1, signal: null }],
    })],
    esperados: 1, canonica: ["tests/a.test.js"],
  })
  assert.equal(r.ok, false)
  assert.ok(r.problems.some((p) => /exit 1/.test(p)))
})

test("CONTROLE NEGATIVO: arquivo FORA da lista canônica reprova", async () => {
  const { agregar } = await imp()
  const r = agregar({
    recibos: [recibo(1, ["tests/a.test.js", "tests/intruso.test.js"])],
    esperados: 1, canonica: ["tests/a.test.js"],
  })
  assert.equal(r.ok, false)
  assert.ok(r.problems.some((p) => /FORA da lista canônica/.test(p)))
})

test("MUTATION CONTROL: um agregador que só olha exit code aceita TODOS os casos ruins", async () => {
  // A régua ingênua — "todo shard que respondeu saiu 0" — passa em ausência,
  // truncamento e duplicata. É por isso que o fechamento compara a UNIÃO com a
  // lista canônica em vez de confiar no que apareceu.
  const { agregar } = await imp()
  const ingenuo = (recibos) => recibos.every((r) => r.exitCode === 0)
  const canonica = ["tests/a.test.js", "tests/b.test.js"]

  const casos = [
    { nome: "ausente", recibos: [recibo(1, ["tests/a.test.js"])] },
    { nome: "truncado", recibos: [recibo(1, ["tests/a.test.js"]), recibo(2, [], { filesPlanned: 5, filesExecuted: 0 })] },
    { nome: "duplicata", recibos: [recibo(1, ["tests/a.test.js"]), recibo(2, ["tests/a.test.js"])] },
  ]
  for (const c of casos) {
    assert.equal(ingenuo(c.recibos), true, `${c.nome}: a mutação precisa ACEITAR`)
    assert.equal(agregar({ recibos: c.recibos, esperados: 2, canonica }).ok, false,
      `${c.nome}: o agregador correto precisa RECUSAR`)
  }
})

/**
 * O RECORTE DA FALHA -- o recibo precisa CHEGAR com o motivo.
 *
 * Custou uma run inteira de CI: o `unhealthy` do
 * `runtime_supervisor_json_contract` no ubuntu tinha diagnostico completo
 * anexado a asercao -- status, pid, porta, state, log, liveness -- e o recibo do
 * shard entregou o MEIO DE UM DIFF, sem uma palavra do motivo. A cauda de 60
 * linhas apostava que "o resumo do node vive no fim": verdade para as CONTAGENS,
 * falso para a MENSAGEM, que o reporter TAP imprime inline, no ponto da falha.
 *
 * Diagnostico que existe e nao chega e o mesmo que nao existir.
 */
test("recorteDaFalha: a MENSAGEM chega mesmo com centenas de linhas depois dela", async () => {
  const { recorteDaFalha } = await imp()
  const linhas = [
    ...Array.from({ length: 10 }, (_, i) => `ok ${i + 1} - antes`),
    `not ok 11 - o serviço precisa ficar pronto — status=unhealthy · pid=123 · log=\"EADDRINUSE\"`,
    "  ---", "  error: 'o motivo real'", "  ...",
    ...Array.from({ length: 200 }, (_, i) => `ok ${i + 12} - depois`),
    "# tests 211", "# fail 1",
  ]
  const r = recorteDaFalha(linhas.join("\n"))
  assert.match(r, /status=unhealthy/, "a mensagem da asserção precisa sobreviver ao recorte")
  assert.match(r, /o motivo real/, "o bloco YAML da falha vem junto")
  assert.match(r, /# fail 1/, "e o resumo do fim, onde vivem as contagens")
})

test("recorteDaFalha: sem `not ok`, cai na cauda — morte sem resumo continua legível", async () => {
  // O caso do runner morto: nao ha `not ok` nenhum, e o que interessa e o que
  // estava em voo quando o processo sumiu.
  const { recorteDaFalha } = await imp()
  const linhas = Array.from({ length: 300 }, (_, i) => `ok ${i + 1} - passou`)
  const r = recorteDaFalha(linhas.join("\n"))
  assert.equal(r.split("\n").length, 60, "cauda de 60 quando não há bloco de falha")
  assert.match(r, /ok 300 - passou/)
})
