import { describe, expect, it } from "vitest";

import type { TimelineItemView } from "@/lib/types/contacts";

import { comContatoDaEmpresa, mesclarPagina } from "./timeline-da-empresa";

function item(id: string, quando: string, extra: Partial<TimelineItemView> = {}): TimelineItemView {
  return {
    id,
    organization_id: "org",
    lead_id: "l1",
    contact_id: null,
    source_module: "crm",
    source_id: null,
    type: "note",
    payload: {},
    metadata: {},
    performed_at: quando,
    performed_by_user_id: null,
    ...extra,
  };
}

describe("histórico da empresa", () => {
  it("junta as listas, tira repetidos e ordena do mais novo para o mais antigo", () => {
    const { pagina, temMais } = mesclarPagina(
      [
        [item("a", "2026-12-01T10:00:00Z"), item("b", "2026-12-03T10:00:00Z")],
        [item("b", "2026-12-03T10:00:00Z"), item("c", "2026-12-02T10:00:00Z")],
      ],
      10,
    );
    expect(pagina.map((i) => i.id)).toEqual(["b", "c", "a"]);
    expect(temMais).toBe(false);
  });

  it("desempata pelo id no mesmo instante e corta a página", () => {
    const { pagina, temMais } = mesclarPagina(
      [[item("x1", "2026-12-01T10:00:00Z"), item("x2", "2026-12-01T10:00:00Z"), item("x0", "2026-11-01T10:00:00Z")]],
      2,
    );
    expect(pagina.map((i) => i.id)).toEqual(["x2", "x1"]);
    expect(temMais).toBe(true);
  });

  it("diz de qual contato é cada item: direto ou pelo negócio", () => {
    const contatos = [
      { id: "c1", nome: "Comprador" },
      { id: "c2", nome: "Gerente" },
    ];
    const r = comContatoDaEmpresa(
      [item("d", "2026-12-01T10:00:00Z", { contact_id: "c1" }), item("n", "2026-12-01T10:00:00Z", { lead_id: "l9" })],
      contatos,
      new Map([["l9", "c2"]]),
    );
    expect(r.map((i) => i.contato_nome)).toEqual(["Comprador", "Gerente"]);
  });
});
