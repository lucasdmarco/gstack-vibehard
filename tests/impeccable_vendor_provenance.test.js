import test from "node:test"
import assert from "node:assert/strict"
import { readFileSync, existsSync } from "node:fs"
import { createHash } from "node:crypto"
import { execFileSync } from "node:child_process"
import path from "node:path"
import { sourceHash, verificarVendor, divergenciasDeCobertura } from "../src/skills/vendor-provenance.js"

/**
 * PRD49 S49.2A — proveniência do vendor snapshot real do Impeccable. Prova que
 * `upstream-map.md`/`UPSTREAM.json` batem com o que está REALMENTE em disco — nenhum
 * arquivo vendorizado sem hash correspondente, nenhuma alegação de commit/licença sem
 * o arquivo real presente.
 */
const repoRoot = path.resolve(import.meta.dirname, "..")
const vendorDir = path.join(repoRoot, "src", "vendor", "impeccable")
const sha256 = (buf) => "sha256:" + createHash("sha256").update(buf).digest("hex")
const lerVendor = (rel) => {
  const q = path.join(vendorDir, rel)
  return existsSync(q) ? readFileSync(q) : null
}

test("UPSTREAM.json: schema real — commit auditado, licença Apache-2.0, mirroredByThisSession real", () => {
  const up = JSON.parse(readFileSync(path.join(vendorDir, "UPSTREAM.json"), "utf-8"))
  assert.equal(up.repo, "https://github.com/pbakaus/impeccable")
  assert.match(up.auditedCommit, /^[0-9a-f]{40}$/, "commit é um SHA git real de 40 hex")
  assert.equal(up.license, "Apache-2.0")
  assert.equal(up.mirroredByThisSession, true, "esta sprint fez um mirror REAL, não só citou o PRD")
})

test("LICENSE: arquivo Apache-2.0 real presente, hash bate com UPSTREAM.json", () => {
  const licensePath = path.join(vendorDir, "LICENSE")
  assert.ok(existsSync(licensePath))
  const content = readFileSync(licensePath, "utf-8")
  assert.match(content, /Apache License/)
  assert.match(content, /Copyright 2025 Paul Bakaus/)
  const up = JSON.parse(readFileSync(path.join(vendorDir, "UPSTREAM.json"), "utf-8"))
  // CANÔNICO, não os bytes do worktree (RC2, item 3). `licenseSha256` guardava o
  // hash do checkout Windows (CRLF, 10957 bytes) e o Linux media 10766 bytes com
  // outro hash, sem ninguém ter tocado no arquivo — a âncora media a
  // configuração do git, não o conteúdo.
  assert.equal(sourceHash(readFileSync(licensePath), "text"), up.licenseSourceHash)
  assert.equal(up.licenseSha256, undefined, "a âncora dependente de SO não pode voltar")
  assert.notEqual(up.licenseSourceHash,
    "sha256:fc0673369dae07c045c46869d3d4c9113678c77fcc7d3b4e3a39ac074cfa68b6",
    "esse era o valor do checkout Windows")
})

test("NOTICE: existe e cita o commit auditado + a proveniência", () => {
  const content = readFileSync(path.join(vendorDir, "NOTICE"), "utf-8")
  assert.match(content, /pbakaus\/impeccable/)
  assert.match(content, /4d849eb75f216109ea7053ed21530a11fafcc786/)
  assert.match(content, /Apache License,\s+Version 2\.0/)
})

test("upstream-map.md: TODO arquivo listado como vendorizado existe de verdade em disco (sem enfeite)", () => {
  const map = readFileSync(path.join(vendorDir, "upstream-map.md"), "utf-8")
  // extrai as linhas da tabela "Escopo desta sprint" — cada `path GStack` precisa existir.
  const rows = [...map.matchAll(/\| `([^`]+)` \| `([^`]+)` \| `sha256:([0-9a-f]{64})` \| `(unchanged|modified|rewritten)` \|/g)]
  assert.ok(rows.length >= 1, "pelo menos 1 arquivo real vendorizado nesta sprint")
  for (const [, gstackPath, , recordedSha] of rows) {
    const full = path.join(vendorDir, gstackPath)
    assert.ok(existsSync(full), `${gstackPath} está no mapa mas não existe em disco`)
    assert.equal(sourceHash(readFileSync(full), "text").replace("sha256:", ""), recordedSha,
      `${gstackPath}: hash CANÔNICO bate com o mapa`)
  }
})

test("os arquivos vendorizados conferem com o manifesto, pela régua canônica", () => {
  const up = JSON.parse(readFileSync(path.join(vendorDir, "UPSTREAM.json"), "utf-8"))
  const r = verificarVendor({ manifest: up, ler: lerVendor })
  assert.deepEqual(r.problems, [])
  assert.equal(r.ok, true)
})

test("o `sourceHash` de cada arquivo é o do BLOB do git — igual em qualquer clone", () => {
  const up = JSON.parse(readFileSync(path.join(vendorDir, "UPSTREAM.json"), "utf-8"))
  for (const f of up.files) {
    const rel = `src/vendor/impeccable/${f.path}`
    const blob = execFileSync("git", ["cat-file", "blob", `HEAD:${rel}`], { cwd: repoRoot, maxBuffer: 1e8 })
    assert.equal(sourceHash(blob, f.type), f.sourceHash, `${f.path}: canônico ≠ blob`)
  }
})

test("o mapa cobre TODOS os arquivos vendorizados e não tem entrada ÓRFÃ", () => {
  const up = JSON.parse(readFileSync(path.join(vendorDir, "UPSTREAM.json"), "utf-8"))
  const mapaTxt = readFileSync(path.join(vendorDir, "upstream-map.md"), "utf-8")
  const noMapa = [...mapaTxt.matchAll(/^\| `([^`]+)` \| `(?:text|binary)` \| `sha256:[0-9a-f]{64}` \|/gm)].map((x) => x[1])
  const d = divergenciasDeCobertura(up.files.map((f) => f.path), noMapa)
  assert.deepEqual(d.semEntrada, [], "arquivo distribuído sem procedência declarada")
  assert.deepEqual(d.orfas, [], "procedência declarada para arquivo que ninguém distribui")
})

test("MUTATION CONTROL: trocar o conteúdo reprova, e o arquivo é NOMEADO", () => {
  const up = JSON.parse(readFileSync(path.join(vendorDir, "UPSTREAM.json"), "utf-8"))
  const r = verificarVendor({
    manifest: up,
    ler: (rel) => (rel === "LICENSE" ? Buffer.from("outra licenca" + String.fromCharCode(10), "utf-8") : lerVendor(rel)),
  })
  assert.equal(r.ok, false)
  assert.ok(r.problems.some((x) => x.startsWith("LICENSE")))
})

test("color.mjs vendorizado: nenhuma API exclusiva de Node 22 — roda no floor GStack (>=18)", () => {
  const content = readFileSync(path.join(vendorDir, "shared", "color.mjs"), "utf-8")
  // sinais grosseiros de API recente (Array.prototype.group, structuredClone sem polyfill, etc.)
  // — o arquivo real só usa regex/Math/String, então isso deve passar limpo.
  assert.ok(!/\bstructuredClone\(/.test(content))
  assert.ok(!/\.group\(/.test(content))
})

test("sensitive/generated path filters: nenhum arquivo vendorizado é .env*, config de harness ou instalador", () => {
  const map = readFileSync(path.join(vendorDir, "upstream-map.md"), "utf-8")
  assert.ok(!/\.env/.test(map))
  assert.ok(!map.includes("cli/main.mjs` |") || map.includes("excluído por design"), "CLI upstream, se citado, está marcado como excluído por design")
})
