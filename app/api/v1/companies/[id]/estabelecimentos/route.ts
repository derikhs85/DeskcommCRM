/**
 * GET /api/v1/companies/[id]/estabelecimentos — a matriz e as filiais da empresa,
 * pela RAIZ do CNPJ (os 8 primeiros caracteres).
 *
 * Não existe vínculo gravado: o próprio CNPJ diz quem é da mesma empresa, então o
 * grupo é calculado na leitura (`lib/crm-b2b/raiz-do-cnpj.ts`). Empresa sem CNPJ
 * válido não tem grupo: a resposta vem com `raiz: null` e só ela mesma.
 *
 * Leitura de `viewer`+, com a sessão (a RLS de `companies` já recorta a
 * organização) e o `organization_id` da sessão em toda consulta.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import { ehMatriz, ordemDoCnpj, ordenarGrupo, raizDoCnpj } from "@/lib/crm-b2b/raiz-do-cnpj";
import { seModuloB2bDesligado } from "@/lib/crm-b2b/route-helpers";
import { traduzir } from "@/lib/i18n/dicionario";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

/** Teto da lista: uma raiz com mais estabelecimentos do que isto é exceção rara. */
const TETO = 200;

type Ctx = { params: Promise<{ id: string }> };

interface LinhaDaEmpresa {
  id: string;
  legal_name: string | null;
  trade_name: string | null;
  cnpj: string | null;
  normalized_cnpj: string | null;
  city: string | null;
  state: string | null;
  registration_status: string | null;
  carteira_user_id: string | null;
}

const COLUNAS =
  "id, legal_name, trade_name, cnpj, normalized_cnpj, city, state, registration_status, carteira_user_id";

export async function GET(_req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const desligado = await seModuloB2bDesligado(requestId);
  if (desligado) return desligado;

  const authz = await requireRole("viewer", { requestId, resource: "companies" });
  if (!authz.ok) return authz.response;
  const orgId = authz.org.orgId;
  const { id: companyId } = await ctx.params;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const supabase = await createClient();
  const { data: empresa, error } = await supabase
    .from("companies")
    .select(COLUNAS)
    .eq("id", companyId)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (error || !empresa) {
    return fail("company_not_found", t("Empresa não encontrada."), 404, { requestId });
  }

  const esta = empresa as LinhaDaEmpresa;
  const raiz = raizDoCnpj(esta.normalized_cnpj);
  let linhas: LinhaDaEmpresa[] = [esta];

  if (raiz) {
    // `normalized_cnpj` só guarda [0-9A-Z]: a raiz não tem `%` nem `_` para escapar.
    const { data, error: erroDoGrupo } = await supabase
      .from("companies")
      .select(COLUNAS)
      .eq("organization_id", orgId)
      .like("normalized_cnpj", `${raiz}%`)
      .limit(TETO);
    if (erroDoGrupo) {
      return fail("internal_error", t("Não foi possível ler a matriz e as filiais."), 500, { requestId });
    }
    linhas = (data ?? []) as LinhaDaEmpresa[];
    if (!linhas.some((l) => l.id === esta.id)) linhas.push(esta);
  }

  const estabelecimentos = ordenarGrupo(linhas).map((l) => ({
    ...l,
    ordem: ordemDoCnpj(l.normalized_cnpj),
    matriz: ehMatriz(l.normalized_cnpj),
    esta: l.id === esta.id,
  }));

  return ok(
    {
      company_id: companyId,
      raiz,
      tem_matriz: estabelecimentos.some((e) => e.matriz),
      estabelecimentos,
      truncado: linhas.length >= TETO,
    },
    { requestId },
  );
}
