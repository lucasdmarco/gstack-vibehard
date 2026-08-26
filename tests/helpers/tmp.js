import { rmSync } from "node:fs"
import { rm } from "node:fs/promises"

/**
 * PRD51 S51.8.2b — limpeza de tmpdir BEST-EFFORT nos testes que spawnam
 * subprocessos.
 *
 * Achado real: `verify --profile full` voltou `ready:false` com o passo `test`
 * FALHANDO — não por asserção nenhuma, mas por `ENOTEMPTY`/`EPERM` no `rmSync`
 * de diretórios temporários já praticamente vazios. No Windows, o handle do
 * diretório pode continuar preso um instante depois do subprocess sair
 * (antivírus/indexador), e `maxRetries` do Node não sempre cobre isso sob
 * carga. Duas execuções da suíte caíram por isso em arquivos DIFERENTES
 * (`governance_sbom_real`, `e2e/doctor_terminal`) — é sistêmico, não um bug de
 * um teste.
 *
 * O que os testes provam é o comportamento do produto. Falhar a suíte porque o
 * SO não liberou um diretório temporário é FALSO NEGATIVO, e ele se propaga
 * para o gate de release. A DoD do próprio PRD51 pede "zero EBUSY ou state
 * residual" e "suíte passa três vezes em máquina fria" — por isso a limpeza
 * virou best-effort AQUI, num helper único, em vez de try/catch espalhado.
 *
 * Não é silencioso: o que não pôde ser apagado fica registrado em
 * `leakedTmpDirs`, observável por quem quiser auditar resíduo.
 */

/** Diretórios que o SO não liberou. Visível de propósito — resíduo não é invisível. */
export const leakedTmpDirs = []

export function cleanupTmp(dir) {
  if (!dir) return true
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    return true
  } catch (e) {
    leakedTmpDirs.push({ dir, code: e?.code || "unknown" })
    return false
  }
}

const espere = (ms) => new Promise((r) => setTimeout(r, ms))

/**
 * A versao ASSINCRONA, com backoff crescente e erro DEVOLVIDO.
 *
 * Nasceu dentro de `runtime_e2e.test.js` e subiu para ca por um motivo que vale
 * registrar: o guard "nenhum teste que spawna subprocess volta a apagar tmpdir
 * com rmSync cru" nunca tinha pego aquele arquivo -- ele spawna processo de
 * verdade (via `devCommand`), mas nao continha os TOKENS que o guard procura
 * (`execFileSync`/`spawnSync`/`spawn(`). Bastou um `import` novo para o ponto
 * cego aparecer.
 *
 * A resposta certa nao era afrouxar o guard: era parar de ter duas limpezas. Ela
 * e mais forte que `cleanupTmp` -- oito tentativas com espera crescente, contra
 * o `maxRetries` de uma chamada so -- e por isso quem spawna processo deve usar
 * ESTA.
 *
 * DEVOLVE o ultimo erro (`null` = sucesso) em vez de registrar e seguir: quem
 * limpa depois de subir processo real precisa do codigo do erro para dizer QUAL
 * pid ou QUAL log ficou preso. Resíduo silencioso vira EBUSY no proximo teste,
 * noutro arquivo, e a culpa cai em quem nao tem nada com isso.
 */
export async function rmComBackoff(dir, attempts = 8) {
  let lastErr = null
  for (let i = 0; i < attempts; i++) {
    try {
      await rm(dir, { recursive: true, force: true, maxRetries: 3 })
      return null
    } catch (e) {
      lastErr = e
      await espere(200 * (i + 1))
    }
  }
  if (lastErr) leakedTmpDirs.push({ dir, code: lastErr.code || "unknown" })
  return lastErr
}
