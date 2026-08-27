/**
 * Validação por TABELA DE REGRAS — o idioma que este repositório já usa.
 *
 * `BLOCKER_RULES` do `node-health`, `HOOK_RULES` do inventário e `JS_RULES` do
 * engine de AST são todos a mesma forma: uma lista de `{ when, problem }` e um
 * runner genérico. A alternativa — encadear `if`s — cresce em complexidade
 * ciclomática a cada regra e esconde a lista do leitor, que passa a ter de
 * reconstruí-la de cabeça.
 *
 * A regra devolve TODOS os problemas, nunca o primeiro: quem escreve o registro
 * precisa saber tudo o que falta de uma vez, e parar no primeiro erro
 * transformaria a correção numa sequência de tentativas.
 */

export const SCHEMA_RULES_VERSION = "gstack.schema-rules.v1"

/** Aplica a tabela e devolve os problemas acusados. */
export function problemas(valor, regras) {
  return regras.filter((r) => r.when(valor)).map((r) => r.problem(valor))
}

/**
 * Regra pronta: campo obrigatório ausente.
 *
 * ═══ O DEFEITO QUE ESTA FUNÇÃO TINHA, E POR QUE ELE IMPORTAVA ═══
 *
 * A primeira versão perguntava `f in v`, e `in` responde à pergunta errada. Ele
 * diz se o NOME existe, não se há VALOR. Três registros passavam por ele sem
 * carregar o que o schema exige:
 *
 *   • `{ sourceCommit: undefined }` — declarar um campo e não preenchê-lo não é
 *     preenchê-lo. Pior: `undefined` some da serialização canônica, então o
 *     registro gravado em disco não tem sequer o nome, e a validação que o
 *     aprovou tinha visto um nome que não sobreviveu à escrita;
 *   • `{ sourceCommit: null }` — `null` é a forma mais comum de "não sei", e um
 *     schema que aceita "não sei" onde exige um commit não exige nada;
 *   • um objeto cujo campo vem do PROTÓTIPO — `in` sobe a cadeia. Um registro
 *     herdando `status` de um molde compartilhado passava como se tivesse
 *     `status` próprio, e o dado que ele realmente carrega é outro.
 *
 * A pergunta certa é: este objeto tem, POR CONTA PRÓPRIA, um valor que não seja
 * ausência? `hasOwnProperty` responde à primeira metade; comparar contra
 * `undefined` e `null` responde à segunda.
 *
 * ═══ O QUE CONTINUA VALENDO ═══
 *
 * FALSY NÃO É AUSENTE. `false`, `0`, `""` e `NaN` são valores, e um schema que
 * os recusasse estaria dizendo que `network: false` é um campo não preenchido —
 * quando é justamente a declaração de que não há rede.
 *
 * `null` só passa onde o schema DECLARA que ele é legítimo, por `anulaveis`. É
 * declaração explícita e por campo: não há como um `null` virar aceitável por
 * descuido, e quem lê a lista de campos vê quais admitem a ausência de valor.
 */
export const camposObrigatorios = (campos, { anulaveis = [] } = {}) => campos.map((f) => ({
  when: (v) => problemaDoCampo(v, f, anulaveis.includes(f)) !== null,
  problem: (v) => problemaDoCampo(v, f, anulaveis.includes(f)),
}))

/**
 * O prefixo `campo ausente: ${f}` é ESTÁVEL — quem já casava com ele continua
 * casando. O que vem depois do travessão diz QUAL das três ausências é, porque
 * "está faltando" e "está lá, vazio" pedem correções diferentes.
 */
function problemaDoCampo(valor, campo, anulavel) {
  if (naoEhObjeto(valor) || !temProprio(valor, campo)) return `campo ausente: ${campo}`
  if (valor[campo] === undefined) {
    return `campo ausente: ${campo} — declarado com \`undefined\`, e declarar não é preencher`
  }
  if (valor[campo] === null && !anulavel) {
    return `campo ausente: ${campo} — \`null\` não é valor; se \`null\` for legítimo aqui, o schema precisa declará-lo anulável`
  }
  return null
}

/**
 * POR CONTA PRÓPRIA, e não herdado.
 *
 * Chamado via `Object.prototype` de propósito: um objeto de `Object.create(null)`
 * não tem `hasOwnProperty`, e chamá-lo como método lançaria em cima justamente
 * do registro mais defensivo que alguém poderia construir.
 */
const temProprio = (v, f) => Object.prototype.hasOwnProperty.call(v, f)

/** Regra pronta: valor fora de um vocabulário fechado. */
export const doVocabulario = (campo, vocabulario) => ({
  when: (v) => v[campo] !== undefined && !vocabulario.includes(v[campo]),
  problem: (v) => `${campo} fora do vocabulário: ${JSON.stringify(v[campo])}`,
})

/**
 * Guarda comum a todo validador: o que não é REGISTRO não tem campos.
 *
 * ARRAY NÃO É REGISTRO, e a exclusão é o ponto. `typeof [] === "object"`, então
 * a versão anterior deixava arrays atravessarem toda guarda de schema do
 * projeto — 59 pontos de validação. O estrago não era teórico:
 * `revogarLease([])` NÃO LANÇAVA e devolvia `{ ...[], revocation: {...} }`, um
 * objeto perfeitamente plausível que parece uma lease revogada e não é lease
 * nenhuma. `consumirBudget([])` e `renovarLease([])` estouravam com `TypeError`
 * de propriedade indefinida, mandando investigar o lugar errado em vez de dizer
 * "isto não é uma lease".
 *
 * Uma guarda que aceita uma categoria inteira de não-registros não é guarda: é
 * uma promessa. Schemas descrevem campos NOMEADOS, e nenhum deles jamais quis
 * um array como portador desses campos.
 */
export const naoEhObjeto = (v) => !v || typeof v !== "object" || Array.isArray(v)
