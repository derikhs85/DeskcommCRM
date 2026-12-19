/**
 * MATRIZ E FILIAIS PELA RAIZ DO CNPJ.
 *
 * O CNPJ já carrega o agrupamento: os 8 primeiros caracteres são a RAIZ (a
 * empresa), os 4 seguintes são a ORDEM do estabelecimento (`0001` é a matriz) e
 * os 2 últimos, os dígitos verificadores. Mesma raiz, mesma empresa — sem
 * ninguém cadastrar vínculo e sem coluna nova (doutrina DIRC: Calcular).
 *
 * Vale para o CNPJ alfanumérico também: raiz e ordem são posições, não dígitos.
 * Grupo econômico com raízes diferentes (holding, sócios em comum) NÃO sai
 * daqui — é outra camada, feita à mão.
 */

const FORMA_NORMALIZADA = /^[0-9A-Z]{12}[0-9]{2}$/;

/** A raiz (8 posições) de um CNPJ normalizado; `null` se não for CNPJ. */
export function raizDoCnpj(normalizado: string | null | undefined): string | null {
  if (!normalizado || !FORMA_NORMALIZADA.test(normalizado)) return null;
  return normalizado.slice(0, 8);
}

/** A ordem do estabelecimento (4 posições); `null` se não for CNPJ. */
export function ordemDoCnpj(normalizado: string | null | undefined): string | null {
  if (!normalizado || !FORMA_NORMALIZADA.test(normalizado)) return null;
  return normalizado.slice(8, 12);
}

/** Ordem `0001` é a matriz. */
export function ehMatriz(normalizado: string | null | undefined): boolean {
  return ordemDoCnpj(normalizado) === "0001";
}

export interface EstabelecimentoDoGrupo {
  id: string;
  normalized_cnpj: string | null;
}

/** Matriz primeiro, depois as filiais pela ordem do estabelecimento. */
export function ordenarGrupo<T extends EstabelecimentoDoGrupo>(itens: readonly T[]): T[] {
  return [...itens].sort((a, b) => {
    const ma = ehMatriz(a.normalized_cnpj) ? 0 : 1;
    const mb = ehMatriz(b.normalized_cnpj) ? 0 : 1;
    if (ma !== mb) return ma - mb;
    return (ordemDoCnpj(a.normalized_cnpj) ?? "").localeCompare(ordemDoCnpj(b.normalized_cnpj) ?? "");
  });
}
