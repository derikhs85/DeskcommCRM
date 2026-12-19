/**
 * 9900 — POST /api/v1/carteira/transferir: piso `manager`, corpo validado,
 * recusas do banco em pt-BR, e só audita quando houve efeito.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
  role: { ok: true as boolean, papel: "manager" },
  rpc: vi.fn(),
  audit: vi.fn(async (_entrada: Record<string, unknown>) => undefined),
}));

vi.mock("@/lib/impersonate/support", () => ({ requireSupportWrite: vi.fn(async () => null) }));
vi.mock("@/lib/auth/require-role", () => ({
  requireRole: vi.fn(async () =>
    h.role.ok
      ? { ok: true, user: { id: "11111111-1111-4111-8111-111111111111", idioma: "pt-BR" }, org: { orgId: "org-1", role: h.role.papel } }
      : { ok: false, response: new Response(JSON.stringify({ error: { code: "forbidden" } }), { status: 403 }) },
  ),
}));
vi.mock("@/lib/supabase/admin", () => ({ createAdminClient: () => ({ rpc: h.rpc }) }));
vi.mock("@/lib/audit", () => ({ audit: h.audit }));

import { lerResultado, POST } from "./route";

const DE = "22222222-2222-4222-8222-222222222222";
const PARA = "33333333-3333-4333-8333-333333333333";

function pedido(corpo: unknown): never {
  return new Request("https://crm.exemplo/api/v1/carteira/transferir", {
    method: "POST",
    body: JSON.stringify(corpo),
  }) as never;
}

beforeEach(() => {
  h.role = { ok: true, papel: "manager" };
  h.rpc.mockReset();
  h.audit.mockClear();
});

describe("POST /api/v1/carteira/transferir", () => {
  it("chama a função com a organização da SESSÃO e o ator, e audita o efeito", async () => {
    h.rpc.mockResolvedValue({ data: { empresas: 2, contatos: 3, negocios: 1 }, error: null });
    const res = await POST(pedido({ de_user_id: DE, para_user_id: PARA }));
    expect(res.status).toBe(200);
    expect(h.rpc).toHaveBeenCalledWith("fn_transferir_carteira", {
      p_org: "org-1",
      p_actor: "11111111-1111-4111-8111-111111111111",
      p_de: DE,
      p_para: PARA,
      p_levar_negocios: true,
    });
    const corpo = (await res.json()) as { data: { empresas: number; contatos: number; negocios: number } };
    expect(corpo.data).toMatchObject({ empresas: 2, contatos: 3, negocios: 1 });
    expect(h.audit).toHaveBeenCalledTimes(1);
    expect(h.audit.mock.calls[0]?.[0]).toMatchObject({ action: "carteira.transferred" });
  });

  it("transferência que não achou nada não audita", async () => {
    h.rpc.mockResolvedValue({ data: { empresas: 0, contatos: 0, negocios: 0 }, error: null });
    const res = await POST(pedido({ de_user_id: DE, para_user_id: PARA, levar_negocios: false }));
    expect(res.status).toBe(200);
    expect(h.audit).not.toHaveBeenCalled();
  });

  it("origem igual ao destino é recusada antes do banco", async () => {
    const res = await POST(pedido({ de_user_id: DE, para_user_id: DE }));
    expect(res.status).toBe(422);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("quem não é gerente nem chega ao banco", async () => {
    h.role = { ok: false, papel: "agent" };
    const res = await POST(pedido({ de_user_id: DE, para_user_id: PARA }));
    expect(res.status).toBe(403);
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it("destino que não conta vira 422 com a frase em português", async () => {
    h.rpc.mockResolvedValue({ data: null, error: { message: "carteira_dono_invalido" } });
    const res = await POST(pedido({ de_user_id: DE, para_user_id: PARA }));
    expect(res.status).toBe(422);
    const corpo = (await res.json()) as { error: { code: string; message: string } };
    expect(corpo.error.code).toBe("carteira_dono_invalido");
    expect(corpo.error.message).toContain("membro ativo");
  });

  it("lerResultado não confia no formato do jsonb", () => {
    expect(lerResultado(null)).toEqual({ empresas: 0, contatos: 0, negocios: 0 });
    expect(lerResultado({ empresas: "2", contatos: 1 })).toEqual({ empresas: 0, contatos: 1, negocios: 0 });
  });
});
