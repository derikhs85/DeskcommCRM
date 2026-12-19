/**
 * Matriz e filiais pela raiz do CNPJ: a rota filtra a organização da SESSÃO,
 * busca pela raiz, põe a matriz primeiro e não inventa grupo sem CNPJ.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  empresa: null as Record<string, unknown> | null,
  grupo: [] as Array<Record<string, unknown>>,
  filtros: [] as Array<[string, string, unknown]>,
}));

vi.mock("@/lib/crm-b2b/route-helpers", () => ({ seModuloB2bDesligado: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: vi.fn(async () => ({ ok: true, user: { id: "u1", idioma: "pt-BR" }, org: { orgId: "org-1", role: "viewer" } })),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => {
    let porId = false;
    const q: Record<string, unknown> = {};
    q.select = () => q;
    q.eq = (c: string, v: unknown) => {
      h.filtros.push(["eq", c, v]);
      if (c === "id") porId = true;
      return q;
    };
    q.like = (c: string, v: unknown) => {
      h.filtros.push(["like", c, v]);
      return q;
    };
    q.maybeSingle = async () => ({ data: porId ? h.empresa : null, error: null });
    q.limit = async () => ({ data: h.grupo, error: null });
    return { from: () => q };
  },
}));

import { GET } from "./route";

const ctx = { params: Promise.resolve({ id: "c-filial" }) };
const base = { legal_name: "X", trade_name: null, cnpj: null, city: null, state: null, registration_status: "ATIVA", carteira_user_id: null };

beforeEach(() => {
  h.filtros = [];
  h.empresa = { ...base, id: "c-filial", normalized_cnpj: "00000000000272" };
  h.grupo = [
    { ...base, id: "c-filial", normalized_cnpj: "00000000000272" },
    { ...base, id: "c-matriz", normalized_cnpj: "00000000000191" },
  ];
});

describe("GET /api/v1/companies/[id]/estabelecimentos", () => {
  it("busca pela raiz na organização da sessão e põe a matriz primeiro", async () => {
    const res = await GET(new Request("https://crm.exemplo/x") as never, ctx);
    expect(res.status).toBe(200);
    expect(h.filtros).toEqual(
      expect.arrayContaining([
        ["eq", "organization_id", "org-1"],
        ["like", "normalized_cnpj", "00000000%"],
      ]),
    );
    const corpo = (await res.json()) as {
      data: { raiz: string; tem_matriz: boolean; estabelecimentos: Array<{ id: string; matriz: boolean; esta: boolean; ordem: string }> };
    };
    expect(corpo.data.raiz).toBe("00000000");
    expect(corpo.data.tem_matriz).toBe(true);
    expect(corpo.data.estabelecimentos.map((e) => e.id)).toEqual(["c-matriz", "c-filial"]);
    expect(corpo.data.estabelecimentos[1]).toMatchObject({ esta: true, matriz: false, ordem: "0002" });
  });

  it("empresa sem CNPJ não tem grupo e não consulta pela raiz", async () => {
    h.empresa = { ...base, id: "c-filial", normalized_cnpj: null };
    const res = await GET(new Request("https://crm.exemplo/x") as never, ctx);
    const corpo = (await res.json()) as { data: { raiz: string | null; estabelecimentos: unknown[] } };
    expect(corpo.data.raiz).toBeNull();
    expect(corpo.data.estabelecimentos).toHaveLength(1);
    expect(h.filtros.some(([op]) => op === "like")).toBe(false);
  });

  it("empresa de outra organização responde 404", async () => {
    h.empresa = null;
    const res = await GET(new Request("https://crm.exemplo/x") as never, ctx);
    expect(res.status).toBe(404);
  });
});
