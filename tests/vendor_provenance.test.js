import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync } from "node:fs"
import { execFileSync } from "node:child_process"
import { gunzipSync } from "node:zlib"
import { tmpdir } from "node:os"
import path from "node:path"
import { cleanupTmp } from "./helpers/tmp.js"
import {
  sourceHash, packageHash, bytesCanonicos, verificarVendor, problemasDoManifest,
  divergenciasDeCobertura, HASH_ALGORITMO, HASH_VERSAO, TIPOS_DE_ARQUIVO,
  VENDOR_PROVENANCE_SCHEMA,
} from "../src/skills/vendor-provenance.js"

/**
 * PROCEDÊNCIA VENDORIZADA PORTÁVEL — RC2, item 3.
 *
 * As âncoras eram `sha256` dos bytes do WORKTREE. Com `core.autocrlf=true` — o
 * padrão de quem clona no Windows — o git normaliza LF no blob e reexpande para
 * CRLF no checkout. Medido neste repositório:
 *
 *     LICENSE no disco (Windows) : 1098 bytes  sha256:247619…
 *     LICENSE no blob git        : 1077 bytes  sha256:64c64d…
 *     UPSTREAM.json registrava   :             sha256:247619…
 *
 * O valor gravado era o do checkout Windows, e no Linux o mesmo arquivo intocado
 * produzia outro hash. O gate acusava adulteração onde não houve nenhuma.
 */

const repoRoot = path.resolve(import.meta.dirname, "..")
const RAIZ = path.join(repoRoot, "skills", "vendor", "kepano-obsidian-skills",
  "a1dc48e68138490d522c04cbf5822214c6eb1202")
const up = () => JSON.parse(readFileSync(path.join(RAIZ, "UPSTREAM.json"), "utf-8"))
const mapa = () => readFileSync(path.join(RAIZ, "upstream-map.md"), "utf-8")
const lerDoDisco = (rel) => {
  const p = path.join(RAIZ, rel)
  return existsSync(p) ? readFileSync(p) : null
}

const B = (s) => Buffer.from(s, "utf-8")

// ── A régua, antes de aplicá-la ────────────────────────────────────────────

test("CRLF e LF produzem o MESMO `sourceHash` em texto canônico", () => {
  // O caso inteiro, destilado. Sem isto, todo o resto é decoração.
  assert.equal(sourceHash(B("a\r\nb\r\n"), "text"), sourceHash(B("a\nb\n"), "text"))
})

test("CRLF e LF produzem `packageHash` DIFERENTE — bytes distribuídos são bytes", () => {
  // O par do teste acima, e a razão de existirem duas identidades. `packageHash`
  // prova o que saiu na caixa, e a caixa carrega bytes, não intenção.
  assert.notEqual(packageHash(B("a\r\nb\r\n")), packageHash(B("a\nb\n")))
})

test("ALTERAÇÃO SEMÂNTICA reprova — normalizar EOL não é perdoar conteúdo", () => {
  assert.notEqual(sourceHash(B("a\nb\n"), "text"), sourceHash(B("a\nB\n"), "text"))
  assert.notEqual(sourceHash(B("a\nb\n"), "text"), sourceHash(B("a\nb\nc\n"), "text"))
  assert.notEqual(sourceHash(B("a\nb\n"), "text"), sourceHash(B("a\nb"), "text"))
})

test("BINÁRIO NÃO é normalizado — `0D 0A` dentro de um PNG é conteúdo", () => {
  // Canonizar binário corromperia o arquivo, e o hash viraria âncora de algo que
  // não existe.
  const comCRLF = Buffer.from([0x89, 0x50, 0x0d, 0x0a, 0x1a, 0x0a])
  const comLF = Buffer.from([0x89, 0x50, 0x0a, 0x1a, 0x0a])
  assert.notEqual(sourceHash(comCRLF, "binary"), sourceHash(comLF, "binary"))
  assert.equal(sourceHash(comCRLF, "binary"), packageHash(comCRLF), "em binário as duas identidades coincidem")
})

test("o TIPO é declarado, nunca adivinhado — tipo ausente ou inválido FALHA FECHADO", () => {
  for (const tipo of [undefined, null, "", "texto", "auto", "utf8"]) {
    assert.throws(() => sourceHash(B("x"), tipo), /DECLARAÇÃO, nunca palpite/)
  }
  assert.deepEqual([...TIPOS_DE_ARQUIVO], ["text", "binary"])
})

test("BOM falha FECHADO — não é removido em silêncio", () => {
  const comBom = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), B("conteudo\n")])
  assert.throws(() => sourceHash(comBom, "text"), /BOM UTF-8/)
  // Em binário o BOM é só mais um byte, e é tratado como tal.
  assert.ok(sourceHash(comBom, "binary").startsWith("sha256:"))
})

test("ENCODING INVÁLIDO falha FECHADO — chamar de `text` seria afirmação errada", () => {
  const invalido = Buffer.from([0xff, 0xfe, 0x00, 0x80, 0x81])
  assert.throws(() => sourceHash(invalido, "text"), /não são UTF-8 válido/)
})

test("`CR` solitário é conteúdo e NÃO é normalizado", () => {
  // `core.autocrlf` produz CRLF; um CR sozinho é dado. Normalizá-lo mudaria o
  // arquivo em vez de portá-lo.
  assert.notEqual(sourceHash(B("a\rb"), "text"), sourceHash(B("a\nb"), "text"))
})

test("`bytesCanonicos` de texto devolve UTF-8 com LF, e de binário devolve o original", () => {
  assert.deepEqual(bytesCanonicos(B("x\r\ny"), "text"), B("x\ny"))
  const bin = Buffer.from([0x00, 0x0d, 0x0a, 0xff])
  assert.deepEqual(bytesCanonicos(bin, "binary"), bin)
})

test("string em vez de Buffer falha — canonizar string já perdeu os bytes", () => {
  assert.throws(() => sourceHash("texto", "text"), /não é Buffer/)
  assert.throws(() => packageHash("texto"), /bytes crus/)
})

test("algoritmo e versão são gravados, e o manifesto é cobrado por eles", () => {
  assert.equal(HASH_ALGORITMO, "sha256")
  assert.equal(HASH_VERSAO, "gstack.vendor-hash.v1")
  assert.deepEqual(problemasDoManifest({ hashAlgorithm: "sha256", hashVersion: HASH_VERSAO, files: [] }), [])
  assert.match(problemasDoManifest({ hashAlgorithm: "md5", hashVersion: HASH_VERSAO, files: [] })[0], /algoritmo/)
  assert.match(problemasDoManifest({ hashAlgorithm: "sha256", hashVersion: "v0", files: [] })[0], /versão de hash/)
})

test("CONTROLE NEGATIVO: entrada sem `type` ou sem `sourceHash` reprova o manifesto", () => {
  const base = { hashAlgorithm: "sha256", hashVersion: HASH_VERSAO }
  assert.match(problemasDoManifest({ ...base, files: [{ path: "a", sourceHash: "sha256:x" }] })[0], /`type` precisa ser/)
  assert.match(problemasDoManifest({ ...base, files: [{ path: "a", type: "text" }] })[0], /`sourceHash` ausente/)
  assert.match(problemasDoManifest({ ...base, files: [{ type: "text", sourceHash: "sha256:x" }] })[0], /sem `path`/)
  assert.match(problemasDoManifest({ ...base })[0], /`files` ausente/)
})

// ── O conjunto vendorizado REAL ────────────────────────────────────────────

test("os 11 arquivos vendorizados conferem com o manifesto NESTA máquina", () => {
  const r = verificarVendor({ manifest: up(), ler: lerDoDisco })
  assert.deepEqual(r.problems, [])
  assert.equal(r.ok, true)
  assert.equal(r.files.length, 11)
})

test("LICENSE confere, e o hash é o CANÔNICO — não o do checkout Windows", () => {
  const u = up()
  const bytes = lerDoDisco("LICENSE")
  assert.equal(sourceHash(bytes, "text"), u.licenseSourceHash)
  // A âncora antiga era do checkout CRLF. Se ela voltar, este teste cai.
  assert.equal(u.licenseSha256, undefined, "`licenseSha256` era a âncora dependente de SO")
  assert.notEqual(u.licenseSourceHash,
    "sha256:247619161a610ee98dbaa2337da2d2d64e84ff33d946e79a7c93ab9335cdebb1",
    "esse era o valor do checkout Windows")
})

test("o `sourceHash` de cada arquivo é o hash do BLOB do git — igual em qualquer clone", () => {
  // A prova de portabilidade que não depende de rodar em outro SO: o blob é o
  // que o git guarda, e é o que qualquer clone materializa antes da conversão
  // de EOL. Se os dois batem, o checkout pode ser CRLF ou LF sem efeito.
  const u = up()
  for (const f of u.files) {
    const rel = `skills/vendor/kepano-obsidian-skills/a1dc48e68138490d522c04cbf5822214c6eb1202/${f.path}`
    const blob = execFileSync("git", ["cat-file", "blob", `HEAD:${rel}`], { cwd: repoRoot, maxBuffer: 1e8 })
    assert.equal(sourceHash(blob, f.type), f.sourceHash, `${f.path}: canônico ≠ blob`)
  }
})

test("`json-canvas/SKILL.md` aparece EXPLICITAMENTE no upstream-map, com o hash canônico", () => {
  const u = up()
  const entrada = u.files.find((f) => f.path === "skills/json-canvas/SKILL.md")
  assert.ok(entrada, "o arquivo precisa estar no manifesto")
  const m = mapa()
  assert.match(m, /\| `skills\/json-canvas\/SKILL\.md` \|/)
  assert.ok(m.includes(entrada.sourceHash), "o mapa precisa citar o hash CANÔNICO, não outro qualquer")
})

test("o mapa cobre TODOS os arquivos vendorizados e não tem entrada ÓRFÃ", () => {
  const u = up()
  const noMapa = [...mapa().matchAll(/^\| `([^`]+)` \| [^|]+ \| `sha256:[0-9a-f]{64}` \|/gm)].map((x) => x[1])
  const d = divergenciasDeCobertura(u.files.map((f) => f.path), noMapa)
  assert.deepEqual(d.semEntrada, [], "arquivo distribuído sem procedência declarada")
  assert.deepEqual(d.orfas, [], "procedência declarada para arquivo que ninguém distribui")
})

test("o mapa documenta o algoritmo e a versão do hash", () => {
  const m = mapa()
  assert.match(m, /gstack\.vendor-hash\.v1/)
  assert.match(m, /sem BOM/)
  assert.match(m, /EOL \*\*LF\*\*|EOL LF/)
  assert.match(m, /[Bb]inário não é canonizado/)
})

// ── A verificação sobre CLONE FRESCO ───────────────────────────────────────

test("CHECKOUT com `autocrlf` OPOSTO confere igual — a âncora não é do worktree", (t) => {
  // O teste que o defeito exigia, e ele não pode depender do HEAD deste
  // repositório: as âncoras corrigidas ainda não estão commitadas quando este
  // arquivo roda pela primeira vez. Em vez disso, um repositório sintético leva
  // os bytes vendorizados REAIS por uma ida e volta de conversão de EOL.
  const dir = mkdtempSync(path.join(tmpdir(), "gstack-eol-"))
  t.after(() => { cleanupTmp(dir) })

  const u = up()
  const origem = path.join(dir, "origem")
  const git = (cwd, ...args) => execFileSync("git", args, { cwd, stdio: "pipe", encoding: "utf-8", timeout: 120000 })

  try {
    mkdirSync(origem, { recursive: true })
    git(origem, "init", "-q")
    git(origem, "config", "user.email", "rc2@teste.local")
    git(origem, "config", "user.name", "RC2")
    git(origem, "config", "commit.gpgsign", "false")
    // Commitado com CRLF no disco: exatamente o estado desta máquina.
    git(origem, "config", "core.autocrlf", "true")
    for (const f of u.files) {
      const destino = path.join(origem, f.path)
      mkdirSync(path.dirname(destino), { recursive: true })
      writeFileSync(destino, lerDoDisco(f.path))
    }
    writeFileSync(path.join(origem, "UPSTREAM.json"), JSON.stringify(u))
    git(origem, "add", "-A")
    git(origem, "commit", "-q", "-m", "vendor")

    // E materializado com a política OPOSTA: LF no disco.
    const alvo = path.join(dir, "clone-lf")
    git(dir, "clone", "--quiet", "--no-hardlinks", "--config", "core.autocrlf=input", origem, alvo)

    const r = verificarVendor({
      manifest: JSON.parse(readFileSync(path.join(alvo, "UPSTREAM.json"), "utf-8")),
      ler: (rel) => { const q = path.join(alvo, rel); return existsSync(q) ? readFileSync(q) : null },
    })
    assert.deepEqual(r.problems, [], "os mesmos arquivos, materializados com outro EOL, precisam conferir")
    assert.equal(r.ok, true)
  } catch (e) {
    if (/ENOENT|not found|não/i.test(String(e.message)) && !/conferir/.test(String(e.message))) {
      t.skip(`test_environment_invalid: git indisponível (${e.code || e.message})`)
      return
    }
    throw e
  }
})

// ── `packageHash`: o que foi DISTRIBUÍDO ───────────────────────────────────

/**
 * Extrai um `.tgz` sem `tar` externo.
 *
 * O GNU tar do Git for Windows lê `C:\\...` como especificação de host REMOTO e
 * morre com "Cannot connect to C: resolve failed"; o bsdtar do Windows e do
 * macOS não. Ramificar por sabor de `tar` seria conveniência sem justificativa —
 * o formato tar é 512 bytes de cabeçalho e o tamanho em octal no offset 124, e
 * lê-lo aqui é idêntico nos três sistemas.
 */
function extrair(tgz) {
  const bruto = gunzipSync(readFileSync(tgz))
  const arquivos = new Map()
  let off = 0
  for (let h = cabecalho(bruto, off); h.nome; h = cabecalho(bruto, off)) {
    off += 512
    if (h.ehArquivo) arquivos.set(h.nome, bruto.subarray(off, off + h.tamanho))
    off += Math.ceil(h.tamanho / 512) * 512
    if (off + 512 > bruto.length) break
  }
  return arquivos
}

const campoTar = (b, ini, len) => b.subarray(ini, ini + len).toString("utf-8").replace(/\0.*$/, "")

/**
 * Um cabecalho tar de 512 bytes.
 *
 * O CAMPO `prefix` (offset 345) nao e opcional na pratica: o caminho vendorizado
 * tem 118 caracteres e o campo `name` guarda 100. Sem juntar os dois, o arquivo
 * simplesmente nao aparece -- foi exatamente o que aconteceu aqui.
 */
function cabecalho(bruto, off) {
  const nome = campoTar(bruto, off, 100)
  const prefixo = campoTar(bruto, off + 345, 155)
  const tipo = campoTar(bruto, off + 156, 1)
  return {
    nome: nome && prefixo ? prefixo + "/" + nome : nome,
    tamanho: parseInt(bruto.subarray(off + 124, off + 136).toString("ascii").replace(/\0| /g, ""), 8) || 0,
    ehArquivo: tipo === "0" || tipo === "",
  }
}

/** `npm` e `npm.cmd` no Windows, e `execFileSync` sem shell nao o encontra. */
const packArgv = (destino) => (process.platform === "win32"
  ? { file: process.env.ComSpec || "cmd.exe", argv: ["/c", "npm", "pack", "--pack-destination", destino] }
  : { file: "npm", argv: ["pack", "--pack-destination", destino] })


test("`packageHash` sai do TARBALL, e o conteúdo do pacote canoniza para o `sourceHash`", (t) => {
  // `sourceHash` sozinho não diz o que foi publicado — o pacote pode ter sido
  // montado de outra árvore. Esta é a ponte entre as duas identidades.
  const dir = mkdtempSync(path.join(tmpdir(), "gstack-pack-"))
  t.after(() => { cleanupTmp(dir) })

  let tgz
  try {
    const { file, argv } = packArgv(dir)
    const saida = execFileSync(file, argv, { cwd: repoRoot, encoding: "utf-8", timeout: 900000, stdio: "pipe" })
    tgz = path.join(dir, saida.trim().split("\n").pop().trim())
  } catch (e) {
    t.skip(`test_environment_invalid: npm pack indisponivel (${e.code || e.message})`)
    return
  }

  const dentro = extrair(tgz)
  const prefixo = "package/skills/vendor/kepano-obsidian-skills/a1dc48e68138490d522c04cbf5822214c6eb1202/"
  const u = up()

  for (const f of u.files) {
    const bytes = dentro.get(prefixo + f.path)
    assert.ok(bytes, `${f.path} não foi distribuído no tarball`)
    // A identidade CANÔNICA sobrevive ao empacotamento.
    assert.equal(sourceHash(bytes, f.type), f.sourceHash, `${f.path}: o pacote não carrega o mesmo conteúdo`)
    // E o `packageHash` é dos bytes CRUS, calculado sobre o pacote — nunca sobre
    // o worktree.
    assert.equal(packageHash(bytes), packageHash(Buffer.from(bytes)))
    assert.match(packageHash(bytes), /^sha256:[0-9a-f]{64}$/)
  }
})

test("MUTATION CONTROL: um byte a mais no pacote muda o `packageHash` e NÃO passa despercebido", () => {
  const base = Buffer.from("conteudo\n", "utf-8")
  const comByte = Buffer.concat([base, Buffer.from([0x20])])
  assert.notEqual(packageHash(base), packageHash(comByte))
  assert.notEqual(sourceHash(base, "text"), sourceHash(comByte, "text"), "e a identidade canônica também muda")
})

// ── Mutation controls ──────────────────────────────────────────────────────

test("MUTATION CONTROL: sem a normalização, o hash volta a depender do checkout", () => {
  // A régua ANTIGA, reconstruída: hash dos bytes crus tratados como identidade.
  const cru = (b) => packageHash(b)
  assert.notEqual(cru(B("a\r\nb\n")), cru(B("a\nb\n")), "a mutação separa o que é o mesmo arquivo")
  assert.equal(sourceHash(B("a\r\nb\n"), "text"), sourceHash(B("a\nb\n"), "text"), "a régua correta não separa")
})

test("MUTATION CONTROL: TROCAR o conteúdo de um arquivo reprova a verificação", () => {
  const u = up()
  const trocado = (rel) => (p) => (p === rel ? B("conteudo substituido\n") : lerDoDisco(p))
  for (const alvo of ["LICENSE", "skills/json-canvas/SKILL.md"]) {
    const r = verificarVendor({ manifest: u, ler: trocado(alvo) })
    assert.equal(r.ok, false)
    assert.ok(r.problems.some((p) => p.startsWith(alvo)), `${alvo} precisa ser NOMEADO na recusa`)
  }
})

test("MUTATION CONTROL: OMITIR o mapa, ou uma entrada dele, é detectado nas duas direções", () => {
  const u = up()
  const caminhos = u.files.map((f) => f.path)

  const semUma = divergenciasDeCobertura(caminhos, caminhos.slice(1))
  assert.deepEqual(semUma.semEntrada, [caminhos[0]], "arquivo sem entrada no mapa")

  const orfa = divergenciasDeCobertura(caminhos, [...caminhos, "skills/fantasma/SKILL.md"])
  assert.deepEqual(orfa.orfas, ["skills/fantasma/SKILL.md"], "entrada para arquivo que não existe")

  assert.deepEqual(divergenciasDeCobertura(caminhos, []).semEntrada.sort(), [...caminhos].sort(),
    "mapa vazio não cobre nada — e não pode parecer que cobre")
})

test("MUTATION CONTROL: ARQUIVO AUSENTE reprova — manifesto que lista o que não existe afirma cobertura", () => {
  const r = verificarVendor({ manifest: up(), ler: (p) => (p === "NOTICE" ? null : lerDoDisco(p)) })
  assert.equal(r.ok, false)
  assert.ok(r.problems.some((p) => /NOTICE.*ausente/.test(p)))
})

test("CONTROLE NEGATIVO: manifesto malformado nunca devolve `ok: true`", () => {
  for (const m of [null, {}, { files: "x" }, { hashAlgorithm: "sha256", hashVersion: HASH_VERSAO }]) {
    const r = verificarVendor({ manifest: m, ler: lerDoDisco })
    assert.equal(r.ok, false)
    assert.ok(r.problems.length > 0)
  }
  assert.equal(verificarVendor({ manifest: up(), ler: null }).ok, false)
})

test("um manifesto sintético inteiro, gerado e conferido, fecha o ciclo", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "gstack-manifesto-"))
  try {
    mkdirSync(path.join(dir, "sub"), { recursive: true })
    writeFileSync(path.join(dir, "a.md"), "linha\r\noutra\r\n")
    writeFileSync(path.join(dir, "sub", "b.bin"), Buffer.from([0x00, 0x0d, 0x0a, 0xff]))
    const ler = (rel) => readFileSync(path.join(dir, rel))

    const manifest = {
      hashAlgorithm: HASH_ALGORITMO,
      hashVersion: HASH_VERSAO,
      files: [
        { path: "a.md", type: "text", sourceHash: sourceHash(ler("a.md"), "text") },
        { path: "sub/b.bin", type: "binary", sourceHash: sourceHash(ler("sub/b.bin"), "binary") },
      ],
    }
    assert.equal(verificarVendor({ manifest, ler }).ok, true)

    // Reescrito com LF: mesmo texto, outro byte. O canônico não muda.
    writeFileSync(path.join(dir, "a.md"), "linha\noutra\n")
    assert.equal(verificarVendor({ manifest, ler }).ok, true, "só o EOL mudou — a identidade é a mesma")

    // Um byte a mais no binário: muda.
    writeFileSync(path.join(dir, "sub", "b.bin"), Buffer.from([0x00, 0x0d, 0x0a, 0xff, 0x01]))
    assert.equal(verificarVendor({ manifest, ler }).ok, false)
  } finally { cleanupTmp(dir) }
})

// ─────────────────────────────────────────────────────────────────────────────
// LOTE B — proveniência: o leitor que ESTOURA
// ─────────────────────────────────────────────────────────────────────────────

/**
 * LEITOR QUE LANÇA É ARQUIVO NÃO VERIFICADO — nunca arquivo aprovado.
 *
 * `ler` é injetado justamente para a MESMA verificação rodar sobre o worktree,
 * sobre um clone fresco e sobre bytes extraídos de um tarball. Cada uma dessas
 * fontes falha de um jeito: permissão negada, arquivo aberto por outro processo,
 * tarball corrompido no meio, disco cheio.
 *
 * A exceção NÃO pode escapar, porque derrubaria a verificação inteira e os
 * demais arquivos ficariam sem veredito — mas também NÃO pode virar `ok: true`.
 * O contrato é o mesmo do arquivo ausente: manifesto que afirma cobertura sobre
 * o que não conseguiu ler é pior que manifesto nenhum.
 *
 * CLASSIFICAÇÃO: erro externo (I/O), com desfecho fail-closed.
 */
test("leitor que LANÇA reprova o arquivo e preserva o motivo, sem derrubar os outros", () => {
  const bytes = Buffer.from("conteudo\n")
  const manifest = {
    schemaVersion: VENDOR_PROVENANCE_SCHEMA,
    hashAlgorithm: HASH_ALGORITMO,
    hashVersion: HASH_VERSAO,
    files: [
      { path: "bom.txt", type: "text", sourceHash: sourceHash(bytes, "text") },
      { path: "ilegivel.txt", type: "text", sourceHash: sourceHash(bytes, "text") },
    ],
  }

  const r = verificarVendor({
    manifest,
    ler: (caminho) => {
      if (caminho === "ilegivel.txt") throw Object.assign(new Error("EACCES: permission denied"), { code: "EACCES" })
      return bytes
    },
  })

  assert.equal(r.ok, false, "um arquivo ilegível reprova o conjunto")
  const ilegivel = r.files.find((f) => f.path === "ilegivel.txt")
  assert.equal(ilegivel.ok, false, "não conseguir ler NUNCA é aprovar")
  assert.match(ilegivel.reason, /EACCES/, "o motivo do SO precisa chegar ao relatório")

  const bom = r.files.find((f) => f.path === "bom.txt")
  assert.equal(bom.ok, true, "a exceção de um arquivo não pode derrubar o veredito dos outros")
})

test("MUTAÇÃO: leitor que lança e virasse `ok: true` afirmaria cobertura sobre o não lido", () => {
  // O mutante: `catch { return { ...f, ok: true } }`. O manifesto passaria a
  // atestar procedência de bytes que ninguém conseguiu ler — exatamente a
  // afirmação que este módulo existe para impedir.
  const bytes = Buffer.from("x\n")
  const manifest = {
    schemaVersion: VENDOR_PROVENANCE_SCHEMA, hashAlgorithm: HASH_ALGORITMO, hashVersion: HASH_VERSAO,
    files: [{ path: "a.txt", type: "text", sourceHash: sourceHash(bytes, "text") }],
  }
  const queLanca = verificarVendor({ manifest, ler: () => { throw new Error("disco morreu") } })
  const queLe = verificarVendor({ manifest, ler: () => bytes })

  assert.equal(queLe.ok, true, "pré-condição: com bytes legíveis, o manifesto confere")
  assert.notEqual(queLanca.ok, queLe.ok,
    "ler e NÃO ler precisam dar vereditos diferentes — senão a verificação não verifica")
})

test("arquivo AUSENTE (`ler` devolve null) reprova pelo mesmo princípio", () => {
  // O par documentado do `catch`: ausência e erro de leitura chegam ao mesmo
  // lugar, porque nos dois casos não há bytes para conferir.
  const manifest = {
    schemaVersion: VENDOR_PROVENANCE_SCHEMA, hashAlgorithm: HASH_ALGORITMO, hashVersion: HASH_VERSAO,
    files: [{ path: "sumiu.txt", type: "text", sourceHash: "sha256:" + "0".repeat(64) }],
  }
  const r = verificarVendor({ manifest, ler: () => null })
  assert.equal(r.ok, false, "manifesto que lista o que não existe afirma cobertura falsa")
  assert.equal(r.files[0].ok, false)
})

