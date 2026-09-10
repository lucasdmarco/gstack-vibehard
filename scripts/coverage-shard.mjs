#!/usr/bin/env node
/**
 * O MANIFESTO DE UM SHARD DE COBERTURA -- FASE 1.
 *
 * A coleta em si NAO passa por aqui: quem mede e o proprio `NODE_V8_COVERAGE`,
 * exportado no job antes de `test:shard` rodar. O runner de shard spawna um
 * filho por arquivo de teste SEM sobrescrever o ambiente, entao cada filho -- e
 * cada NETO, incluindo os testes que sobem processo de verdade -- escreve seu
 * proprio despejo bruto no diretorio do shard. Isso e o que faz "arquivo
 * exercitado em subprocesso aparece" valer sem codigo novo.
 *
 * O que este script faz e o que a coleta nao sabe fazer: ANCORAR aquele monte de
 * JSON bruto a um estado do repositorio. Sem manifesto, quatro artefatos de
 * cobertura sao quatro pastas anonimas, e uni-las seria juntar medicoes que
 * talvez nem falem do mesmo codigo.
 *
 * REGRA DURA: shard com teste vermelho NAO publica cobertura certificavel. A
 * cobertura de uma suite que falhou nao mede o produto -- mede ate onde ela
 * chegou antes de morrer. O manifesto registra `conclusao` e `exitCode`, e o
 * agregador RECUSA o conjunto se algum shard nao veio limpo. Registrar em vez de
 * apagar e proposital: some a evidencia, some o diagnostico.
 */
import { execFileSync } from "node:child_process"
import { readdirSync, readFileSync, writeFileSync, statSync, existsSync, mkdirSync } from "node:fs"
import { join, dirname, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { createHash } from "node:crypto"
import { CONFIG_DE_COBERTURA, sourceConfigHash } from "../src/release/coverage-config.js"
import { listaCanonica, particionar, hashDaLista } from "./test-shards.mjs"

export const SCHEMA_MANIFESTO = "gstack.coverage-shard.v1"

const RAIZ = resolve(dirname(fileURLToPath(import.meta.url)), "..")

const args = process.argv.slice(2)
const valorDe = (f, padrao = null) => (args.indexOf(f) >= 0 ? args[args.indexOf(f) + 1] : padrao)

function git(argv, padrao = "") {
  try { return execFileSync("git", argv, { cwd: RAIZ, encoding: "utf-8", timeout: 60000 }).trim() }
  catch { return padrao }
}

function versaoDoC8() {
  try {
    const pkg = JSON.parse(readFileSync(join(RAIZ, "node_modules", "c8", "package.json"), "utf-8"))
    return pkg.version ? `c8@${pkg.version}` : null
  } catch { return null }
}

/** Os despejos brutos do V8 -- so `.json`, porque o diretorio e do c8 e pode ter mais coisa. */
export function despejosBrutos(dir) {
  if (!existsSync(dir)) return []
  return readdirSync(dir)
    .filter((f) => f.endsWith(".json") && f !== "manifest.json")
    .sort()
}

/**
 * O hash do PAYLOAD bruto, por conteudo e nao por nome.
 *
 * Os nomes que o V8 gera carregam pid e timestamp, entao dois shards do mesmo
 * codigo nunca teriam o mesmo nome de arquivo. Hashear o CONTEUDO ordenado
 * permite ao agregador detectar artefato DUPLICADO -- o mesmo shard subido duas
 * vezes -- que e um dos controles obrigatorios: duplicar nao pode mexer em
 * percentual, e nem deve ser aceito em silencio.
 */
export function hashDoPayload(dir, arquivos = despejosBrutos(dir)) {
  const h = createHash("sha256")
  for (const f of arquivos) h.update(createHash("sha256").update(readFileSync(join(dir, f))).digest("hex"))
  return `sha256:${h.digest("hex")}`
}

const bytesDe = (dir, arquivos) => arquivos.reduce((s, f) => s + statSync(join(dir, f)).size, 0)

/** Os arquivos de teste DESTE shard, derivados da mesma particao que roda a suite. */
export function arquivosDoShard(shardId, total) {
  const canonica = listaCanonica()
  const partes = particionar(canonica, total)
  return { arquivos: partes[shardId - 1] || [], listHash: hashDaLista(canonica) }
}

export function construirManifestoDeCobertura({ shardId, total, rawDir, exitCode }) {
  const { arquivos, listHash } = arquivosDoShard(shardId, total)
  const despejos = despejosBrutos(rawDir)
  const limpo = exitCode === 0
  return {
    schemaVersion: SCHEMA_MANIFESTO,
    commit: git(["rev-parse", "HEAD"]),
    treeHash: git(["rev-parse", "HEAD^{tree}"]),
    nodeVersion: process.version,
    c8Version: versaoDoC8(),
    shardId,
    shardTotal: total,
    shardManifestHash: listHash,
    testFiles: arquivos,
    sourceConfigHash: sourceConfigHash(),
    sourceConfig: CONFIG_DE_COBERTURA,
    // A COLHEITA, e o que ela prova: quantos despejos, quanto pesam e o hash do
    // conteudo. Zero despejo com suite verde e contradicao -- ou o
    // `NODE_V8_COVERAGE` nao chegou aos filhos, ou nao rodou teste nenhum.
    rawFiles: despejos.length,
    rawBytes: despejos.length ? bytesDe(rawDir, despejos) : 0,
    rawPayloadHash: hashDoPayload(rawDir, despejos),
    exitCode,
    // `certificavel` e a decisao, e ela e do PRODUTOR. O agregador confere de
    // novo, mas quem mediu tem que declarar -- artefato que nao se declara
    // obriga o consumidor a adivinhar.
    conclusao: limpo ? "success" : "failure",
    certificavel: limpo && despejos.length > 0,
    geradoEm: new Date().toISOString(),
  }
}

function main() {
  const shardId = Number(valorDe("--shard"))
  const total = Number(valorDe("--total", "4"))
  const rawDir = valorDe("--raw")
  const exitCode = Number(valorDe("--exit-code", "0"))
  const saida = valorDe("--out", rawDir ? join(rawDir, "manifest.json") : null)

  if (!Number.isInteger(shardId) || shardId < 1 || !rawDir || !saida) {
    console.error("uso: coverage-shard.mjs --shard <n> --total <n> --raw <dir> --exit-code <n> [--out <arquivo>]")
    return 2
  }

  const manifesto = construirManifestoDeCobertura({ shardId, total, rawDir, exitCode })
  mkdirSync(dirname(saida), { recursive: true })
  writeFileSync(saida, `${JSON.stringify(manifesto, null, 2)}\n`, "utf-8")

  console.log(`[coverage-shard] shard ${shardId}/${total} · ${manifesto.rawFiles} despejos `
    + `· ${(manifesto.rawBytes / 1048576).toFixed(1)} MiB · ${manifesto.conclusao} `
    + `· certificavel=${manifesto.certificavel}`)
  console.log(`[coverage-shard] commit=${manifesto.commit.slice(0, 7)} tree=${manifesto.treeHash.slice(0, 7)} `
    + `node=${manifesto.nodeVersion} ${manifesto.c8Version}`)

  // NAO derruba o job aqui. O shard vermelho ja derrubou o passo de teste; este
  // passo so registra. Falhar de novo esconderia o motivo original atras de um
  // erro de manifesto.
  return 0
}

if (process.argv[1] && process.argv[1].endsWith("coverage-shard.mjs")) process.exit(main())
