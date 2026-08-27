/**
 * A CONFIGURACAO CANONICA da medicao de cobertura -- um lugar so.
 *
 * O shard mede e o agregador une. Se os dois nao concordarem sobre include,
 * exclude e reporters, a uniao junta coisas que nunca foram comparaveis, e o
 * ratchet passa a acusar diferenca de CONFIGURACAO como se fosse regressao de
 * codigo. Por isso a config vive aqui e viaja como HASH dentro de cada manifesto:
 * divergencia vira recusa explicita, e nao numero errado.
 *
 * `--all` NAO e detalhe. Sem ele o c8 so reporta arquivo que foi CARREGADO, e o
 * universo de medicao muda a cada execucao -- um arquivo que ninguem importou
 * some do denominador em vez de aparecer como descoberto. Com `--all`, o
 * denominador e a arvore inteira de `src/`, sempre, e "arquivo novo sem teste"
 * deixa de ser invisivel para virar exatamente o que e: cobertura zero.
 */
import { createHash } from "node:crypto"

export const SCHEMA_CONFIG = "gstack.coverage-config.v1"

/**
 * O que entra na medicao.
 *
 * `include` e `src` inteiro; nao ha exclusao de diretorio, e isso e regra do
 * ADR-007: excluir pasta sumiria com todo arquivo FUTURO criado ali sem ninguem
 * revisar. Exclusao, quando existir, nomeia arquivo e declara dono e prazo em
 * `.gstack/coverage/exclusoes.json`.
 */
export const CONFIG_DE_COBERTURA = Object.freeze({
  schema: SCHEMA_CONFIG,
  include: Object.freeze(["src"]),
  exclude: Object.freeze([]),
  all: true,
  allowExternal: false,
})

/** Os argumentos do `c8 report` derivados da config -- ORDEM ESTAVEL, porque entra no hash. */
export function argumentosDoRelatorio({ tempDir, reportDir, reporters = ["lcovonly", "json-summary"] }) {
  const args = ["report", `--temp-directory=${tempDir}`, `--report-dir=${reportDir}`]
  if (CONFIG_DE_COBERTURA.all) args.push("--all")
  for (const i of CONFIG_DE_COBERTURA.include) args.push(`--include=${i}`)
  for (const e of CONFIG_DE_COBERTURA.exclude) args.push(`--exclude=${e}`)
  for (const r of reporters) args.push(`--reporter=${r}`)
  return args
}

/**
 * O hash da configuracao. Cobre include, exclude e `--all` -- e NAO cobre
 * `tempDir`/`reportDir`, que sao caminhos de execucao e mudam por runner sem
 * mudar o que foi medido. Hash que muda com o caminho do disco recusaria shards
 * validos por um detalhe do CI.
 */
export function sourceConfigHash(config = CONFIG_DE_COBERTURA) {
  const canonico = JSON.stringify({
    schema: config.schema,
    include: [...config.include].sort(),
    exclude: [...config.exclude].sort(),
    all: config.all === true,
    allowExternal: config.allowExternal === true,
  })
  return `sha256:${createHash("sha256").update(canonico, "utf-8").digest("hex")}`
}
