/**
 * Histórico da empresa: toda consulta leva a organização da SESSÃO, a empresa de
 * outra organização é 404, e as atividades dos dois caminhos (contato e negócio)
 * voltam juntas com o nome do contato.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  empresa: { id: "e1" } as Record<string, unknown> | null,
  tabelas: {} as Record<string, unknown[]>,
  consultas: [] as Array<{ tabela: string; filtros: Array<[string, string, unknown]> }>,
}));

vi.mock("@/lib/crm-b2b/route-helpers", () => ({ seModuloB2bDesligado: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: vi.fn(async () => ({ ok: true, user: { id: "u1", idioma: "pt-BR" }, org: { orgId: "org-1", role: "viewer" } })),
}));
vi.mock("@/lib/leads/timeline-query", async (original) => ({
  ...(await original<typeof import("@/lib/leads/timeline-query")>()),
  comNomeDoAtor: vi.fn(async (_s: unknown, _o: unknown, rows: unknown[]) => rows),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () => ({
    from: (tabela: string) => {
      const registro = { tabela, filtros: [] as Array<[string, string, unknown]> };
      h.consultas.push(registro);
      const q: Record<string, unknown> = {};
      const anota = (op: string) => (c: string, v: unknown) => {
        registro.filtros.push([op, c, v]);
        return q;
      };
      q.select = () => q;
      q.eq = anota("eq");
      q.in = anota("in");
      q.is = anota("is");
      q.or = () => q;
      q.order = () => q;
      q.maybeSingle = async () => ({ data: h.empresa, error: null });
      q.limit = () => q;
      q.then = (resolve: (v: unknown) => unknown) => {
        let linhas = h.tabelas[tabela] ?? [];
        if (tabela === "crm_lead_activities") {
          const porContato = registro.filtros.find(([op, c]) => op === "in" && c === "contact_id");
          linhas = (linhas as Array<{ contact_id: string | null }>).filter((l) =>
            porContato ? l.contact_id !== null : l.contact_id === null,
          );
        }
        if (tabela === "contacts") {
          const porPessoa = registro.filtros.some(([, c]) => c === "person_id");
          linhas = (linhas as Array<{ via: string }>).filter((l) => (porPessoa ? l.via === "pessoa" : l.via === "direto"));
        }
        return Promise.resolve({ data: linhas, error: null }).then(resolve);
      };
      return q;
    },
  }),
}));

import { GET } from "./route";

const ctx = { params: Promise.resolve({ id: "e1" }) };
const base = { organization_id: "org-1", source_module: "crm", source_id: null, type: "note", payload: {}, metadata: {}, performed_by_user_id: null };

beforeEach(() => {
  h.empresa = { id: "e1" };
  h.consultas = [];
  h.tabelas = {
    contacts: [
      { id: "c1", display_name: "Comprador", via: "direto" },
      { id: "c2", display_name: "Gerente", via: "pessoa" },
    ],
    company_people: [{ person_id: "p1" }],
    crm_leads: [{ id: "l2", contact_id: "c2" }],
    crm_lead_activities: [
      { ...base, id: "a1", lead_id: "l1", contact_id: "c1", performed_at: "2026-12-02T10:00:00Z" },
      { ...base, id: "a2", lead_id: "l2", contact_id: null, performed_at: "2026-12-03T10:00:00Z" },
    ],
  };
});

describe("GET /api/v1/companies/[id]/timeline", () => {
  it("junta os dois caminhos, do mais novo, com o nome do contato", async () => {
    const res = await GET(new Request("https://crm.exemplo/x") as never, ctx);
    expect(res.status).toBe(200);
    const corpo = (await res.json()) as { data: Array<{ id: string; contato_nome: string }> };
    expect(corpo.data.map((i) => [i.id, i.contato_nome])).toEqual([
      ["a2", "Gerente"],
      ["a1", "Comprador"],
    ]);
  });

  it("toda consulta leva a organização da sessão", async () => {
    await GET(new Request("https://crm.exemplo/x") as never, ctx);
    for (const c of h.consultas) {
      expect(c.filtros, c.tabela).toContainEqual(["eq", "organization_id", "org-1"]);
    }
  });

  it("empresa de outra organização é 404 e não lê atividade nenhuma", async () => {
    h.empresa = null;
    const res = await GET(new Request("https://crm.exemplo/x") as never, ctx);
    expect(res.status).toBe(404);
    expect(h.consultas.some((c) => c.tabela === "crm_lead_activities")).toBe(false);
  });

  it("cursor inválido é 400", async () => {
    const res = await GET(new Request("https://crm.exemplo/x?cursor=lixo") as never, ctx);
    expect(res.status).toBe(400);
  });
});
