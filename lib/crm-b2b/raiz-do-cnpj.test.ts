import { describe, expect, it } from "vitest";

import { ehMatriz, ordemDoCnpj, ordenarGrupo, raizDoCnpj } from "./raiz-do-cnpj";

describe("raiz do CNPJ", () => {
  it("separa raiz e ordem do CNPJ normalizado", () => {
    expect(raizDoCnpj("00000000000191")).toBe("00000000");
    expect(ordemDoCnpj("00000000000191")).toBe("0001");
    expect(ordemDoCnpj("00000000000272")).toBe("0002");
  });

  it("aceita o CNPJ alfanumérico", () => {
    expect(raizDoCnpj("12ABC34501DE35")).toBe("12ABC345");
    expect(ordemDoCnpj("12ABC34501DE35")).toBe("01DE");
  });

  it("não inventa raiz para o que não é CNPJ", () => {
    expect(raizDoCnpj(null)).toBeNull();
    expect(raizDoCnpj("")).toBeNull();
    expect(raizDoCnpj("00.000.000/0001-91")).toBeNull();
    expect(raizDoCnpj("123")).toBeNull();
  });

  it("0001 é a matriz; o resto é filial", () => {
    expect(ehMatriz("00000000000191")).toBe(true);
    expect(ehMatriz("00000000000272")).toBe(false);
    expect(ehMatriz(null)).toBe(false);
  });

  it("ordena com a matriz primeiro e as filiais pela ordem", () => {
    const grupo = ordenarGrupo([
      { id: "f3", normalized_cnpj: "00000000000353" },
      { id: "m", normalized_cnpj: "00000000000191" },
      { id: "f2", normalized_cnpj: "00000000000272" },
    ]);
    expect(grupo.map((g) => g.id)).toEqual(["m", "f2", "f3"]);
  });
});
