import test from "node:test"
import assert from "node:assert/strict"
import { probeInstallState, probeRuntimeState } from "../src/capabilities/probe.js"

/**
 * OS PROBES DE CAPACIDADE — PRD42 S42.0B, LOTE D do RC2.
 *
 * Eles mapeiam EVIDÊNCIA OBSERVADA para um estado tipado, e a regra dura do
 * módulo é uma só: **presença de arquivo ou config nunca é `healthy`**. Afirmar
 * saúde exige runtime real respondendo, e um probe que confundisse as duas
 * coisas faria o produto declarar um backend de pé porque encontrou um arquivo
 * de configuração no disco.
 *
 * A PRECEDÊNCIA é o contrato, não a lista de valores possíveis: cada estado é
 * decidido por uma cadeia de `if`, e a ordem dela define o que vence quando dois
 * sinais chegam juntos. Testar só um sinal por vez não prova ordem nenhuma — por
 * isso cada teste aqui combina sinais que competem.
 */

// ── installState ────────────────────────────────────────────────────────────

test("installState: cada sinal isolado produz o estado que lhe corresponde", () => {
  assert.equal(probeInstallState({ failed: true }), "failed")
  assert.equal(probeInstallState({ packageInstalled: true }), "installed")
  assert.equal(probeInstallState({ configPresent: true }), "configured")
  assert.equal(probeInstallState({}), "absent", "sem sinal nenhum, ausente")
})

test("installState: FALHA vence tudo — instalação quebrada não é instalação", () => {
  // A ordem importa porque os sinais coexistem no mundo real: um pacote pode
  // estar no disco e a instalação ter falhado na metade. Reportar `installed`
  // nesse caso mandaria a próxima etapa usar algo que não funciona.
  assert.equal(probeInstallState({ failed: true, packageInstalled: true }), "failed")
  assert.equal(probeInstallState({ failed: true, configPresent: true }), "failed")
  assert.equal(probeInstallState({ failed: true, packageInstalled: true, configPresent: true }), "failed")
})

test("installState: pacote INSTALADO vence config presente", () => {
  // Config sem pacote é intenção declarada; pacote instalado é fato. Quando os
  // dois existem, o fato manda.
  assert.equal(probeInstallState({ packageInstalled: true, configPresent: true }), "installed")
})

test("installState: ARQUIVO PRESENTE NÃO É INSTALADO — a regra dura do módulo", () => {
  // `configured` é o teto do que se pode afirmar olhando o disco. Promover isso
  // a `installed` faria o produto declarar capacidade sobre um pacote que
  // ninguém colocou lá.
  const soConfig = probeInstallState({ configPresent: true })
  assert.notEqual(soConfig, "installed", "config no disco não prova pacote instalado")
  assert.equal(soConfig, "configured")
})

test("installState: sinais FALSOS não são sinais — `false` não promove estado", () => {
  // A cadeia usa truthiness. Um observador que reporta explicitamente
  // `packageInstalled: false` está dizendo que NÃO está instalado, e isso não
  // pode cair no mesmo balde de "não observei".
  assert.equal(probeInstallState({ failed: false, packageInstalled: false, configPresent: false }), "absent")
  assert.equal(probeInstallState({ packageInstalled: false, configPresent: true }), "configured",
    "negar o pacote não apaga a config observada")
})

test("installState sem evidência NENHUMA é `absent`, e não estoura", () => {
  // O probe é chamado com o que o observador conseguiu colher, e às vezes ele
  // não colhe nada. `absent` é a resposta honesta.
  assert.equal(probeInstallState(), "absent")
  assert.equal(probeInstallState({}), "absent")
})

// ── runtimeState ────────────────────────────────────────────────────────────

test("runtimeState: cada sinal isolado produz o estado que lhe corresponde", () => {
  assert.equal(probeRuntimeState({ supported: false }), "unsupported")
  assert.equal(probeRuntimeState({ healthy: true }), "healthy")
  assert.equal(probeRuntimeState({ reachable: true }), "degraded")
  assert.equal(probeRuntimeState({}), "not_started")
})

test("runtimeState: NÃO SUPORTADO vence saúde — não se afirma sobre o que não roda aqui", () => {
  // `supported: false` é uma afirmação sobre a PLATAFORMA, e ela precede
  // qualquer observação de saúde. Um health check que responde numa plataforma
  // declarada sem suporte está medindo outra coisa.
  assert.equal(probeRuntimeState({ supported: false, healthy: true }), "unsupported")
  assert.equal(probeRuntimeState({ supported: false, reachable: true }), "unsupported")
})

test("runtimeState: `supported: true` NÃO promove nada sozinho", () => {
  // O par do teste acima, e o que prova que a checagem é do `false` explícito:
  // dizer que a plataforma suporta não é dizer que o serviço está de pé.
  assert.equal(probeRuntimeState({ supported: true }), "not_started")
  assert.equal(probeRuntimeState({ supported: true, reachable: true }), "degraded")
})

test("runtimeState: SAUDÁVEL vence alcançável — e alcançável sozinho é `degraded`", () => {
  // Alcançar a porta prova que ALGO responde; só o health check prova que
  // responde CERTO. Chamar alcançável de saudável faria o produto declarar
  // pronto um serviço que responde 500 em toda rota.
  assert.equal(probeRuntimeState({ healthy: true, reachable: true }), "healthy")
  assert.equal(probeRuntimeState({ reachable: true }), "degraded")
  assert.notEqual(probeRuntimeState({ reachable: true }), "healthy",
    "porta aberta não é saúde — a distinção é o motivo de `degraded` existir")
})

test("runtimeState: `supported` AUSENTE não é `supported: false`", () => {
  // A regra testa `=== false` de propósito: um observador que não sabe dizer se
  // a plataforma suporta não pode fazer o produto declarar `unsupported`, que é
  // uma afirmação forte sobre onde o software NÃO roda.
  assert.notEqual(probeRuntimeState({ healthy: true }), "unsupported")
  assert.equal(probeRuntimeState({ supported: undefined, healthy: true }), "healthy")
  assert.equal(probeRuntimeState({ supported: null, reachable: true }), "degraded")
})

test("runtimeState sem evidência NENHUMA é `not_started`", () => {
  assert.equal(probeRuntimeState(), "not_started")
  assert.equal(probeRuntimeState({}), "not_started")
})

// ── A invariante que atravessa os dois ──────────────────────────────────────

test("INVARIANTE: nenhuma combinação de sinais de DISCO produz `healthy`", () => {
  // A frase que abre o módulo, exercitada: os sinais de instalação descrevem o
  // que existe no disco, e nenhum deles autoriza afirmar saúde de runtime.
  // Este teste morre se alguém ligar os dois probes por um atalho.
  const sinaisDeDisco = ["packageInstalled", "configPresent", "failed"]
  for (const sinal of sinaisDeDisco) {
    assert.notEqual(probeRuntimeState({ [sinal]: true }), "healthy",
      `\`${sinal}\` é sinal de DISCO — não pode produzir saúde de runtime`)
  }
  assert.equal(probeRuntimeState({ packageInstalled: true, configPresent: true }), "not_started",
    "pacote instalado e configurado, sem nada respondendo: ainda não iniciou")
})
