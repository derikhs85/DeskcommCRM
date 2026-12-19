/**
 * 9900 — o dono das EMPRESAS na importação: só as que o lote tocou e que ainda
 * não têm dono, pela porta única, e a recusa de papel nunca vira falha.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { definirEmpresasDoLote } from "./import-empresas-do-lote";

const ORG = "22222222-2222-4222-8222-222222222222";
const LOTE = "33333333-3333-4333-8333-333333333333";
const ATOR = "11111111-1111-4111-8111-111111111111";
const DONO = "44444444-4444-4444-8444-444444444444";

interface Opcoes {
  linhas?: Array<{ company_id: string | null }>;
  semDono?: string[];
  recusa?: Record<string, string>;
  erroNasLinhas?: boolean;
}

function admin(o: Opcoes) {
  const filtros: Array<[string, string, unknown]> = [];
  let tabela = "";
  const rpcs: Array<Record<string, unknown>> = [];
  const consulta: Record<string, unknown> = {};
  consulta.select = () => consulta;
  consulta.eq = (c: string, v: unknown) => {
    filtros.push([tabela, c, v]);
    return consulta;
  };
  consulta.is = (c: string, v: unknown) => {
    filtros.push([tabela, c, v]);
    return consulta;
  };
  consulta.order = () => consulta;
  consulta.range = () =>
    Promise.resolve(
      o.erroNasLinhas
        ? { data: null, error: { message: "falhou" }, count: null }
        : { data: o.linhas ?? [], error: null, count: (o.linhas ?? []).length },
    );
  consulta.in = (c: string, v: unknown) => {
    filtros.push([tabela, c, v]);
    return Promise.resolve({ data: (o.semDono ?? []).map((id) => ({ id })), error: null });
  };
  const cliente = {
    from: (t: string) => {
      tabela = t;
      return consulta;
    },
    rpc: vi.fn(async (_nome: string, args: Record<string, unknown>) => {
      rpcs.push(args);
      const motivo = o.recusa?.[args.p_company as string];
      return { error: motivo ? { message: motivo } : null };
    }),
  } as unknown as SupabaseClient;
  return { cliente, filtros, rpcs };
}

const OPTS = { organizationId: ORG, batchId: LOTE, atorId: ATOR, donoId: DONO };

describe("definirEmpresasDoLote", () => {
  it("lê as linhas do lote e as empresas sem dono, sempre na organização do chamador", async () => {
    const { cliente, filtros } = admin({ linhas: [{ company_id: "e1" }], semDono: ["e1"] });
    await definirEmpresasDoLote(cliente, OPTS);
    expect(filtros).toEqual(
      expect.arrayContaining([
        ["import_rows", "organization_id", ORG],
        ["import_rows", "batch_id", LOTE],
        ["companies", "organization_id", ORG],
        ["companies", "carteira_user_id", null],
      ]),
    );
  });

  it("passa cada empresa sem dono pela porta única, uma vez só, com a origem importacao", async () => {
    const { cliente, rpcs } = admin({
      linhas: [{ company_id: "e1" }, { company_id: "e1" }, { company_id: "e2" }, { company_id: null }],
      semDono: ["e1"],
    });
    const r = await definirEmpresasDoLote(cliente, OPTS);
    expect(r).toEqual({ definidas: 1, puladas: 1, falhas: 0 });
    expect(rpcs).toEqual([
      { p_org: ORG, p_actor: ATOR, p_company: "e1", p_dono: DONO, p_origem: "importacao" },
    ]);
  });

  it("Atendente importando: a recusa de papel conta como pulada, não como falha", async () => {
    const { cliente } = admin({
      linhas: [{ company_id: "e1" }, { company_id: "e2" }],
      semDono: ["e1", "e2"],
      recusa: { e1: "carteira_permissao_negada", e2: "carteira_dono_invalido" },
    });
    expect(await definirEmpresasDoLote(cliente, OPTS)).toEqual({ definidas: 0, puladas: 1, falhas: 1 });
  });

  it("lote sem empresa não chama nada", async () => {
    const { cliente, rpcs } = admin({ linhas: [{ company_id: null }] });
    expect(await definirEmpresasDoLote(cliente, OPTS)).toEqual({ definidas: 0, puladas: 0, falhas: 0 });
    expect(rpcs).toEqual([]);
  });

  it("falha de leitura devolve falhas = -1 e não derruba a importação", async () => {
    const { cliente, rpcs } = admin({ erroNasLinhas: true });
    expect(await definirEmpresasDoLote(cliente, OPTS)).toEqual({ definidas: 0, puladas: 0, falhas: -1 });
    expect(rpcs).toEqual([]);
  });
});
