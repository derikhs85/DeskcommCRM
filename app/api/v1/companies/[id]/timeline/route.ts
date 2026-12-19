/**
 * GET /api/v1/companies/[id]/timeline — o histórico da EMPRESA: a linha do tempo
 * de todos os contatos dela, junta, com o nome do contato em cada item.
 *
 * Mesma forma e mesmo cursor de `contacts/[id]/timeline` (as peças vêm de
 * `lib/leads/timeline-query.ts`); só o eixo muda. Quem são os contatos da
 * empresa sai de `lib/crm-b2b/timeline-da-empresa.ts`.
 *
 * Leitura de `viewer`+ pela sessão: a RLS de `crm_lead_activities`, `contacts` e
 * `crm_leads` recorta o que o usuário pode ver, e toda consulta leva o
 * `organization_id` da sessão (o índice de atividades começa por ele).
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";

import { fail, ok } from "@/lib/api/wrappers";
import { requireRole } from "@/lib/auth/require-role";
import {
  comContatoDaEmpresa,
  contatosDaEmpresa,
  mesclarPagina,
} from "@/lib/crm-b2b/timeline-da-empresa";
import { seModuloB2bDesligado } from "@/lib/crm-b2b/route-helpers";
import { traduzir } from "@/lib/i18n/dicionario";
import {
  TIMELINE_COLS,
  comNomeDoAtor,
  decodeCursor,
  encodeCursor,
  type Cursor,
} from "@/lib/leads/timeline-query";
import { createClient } from "@/lib/supabase/server";
import type { TimelineItemView } from "@/lib/types/contacts";

export const dynamic = "force-dynamic";

type Ctx = { params: Promise<{ id: string }> };

export async function GET(req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const desligado = await seModuloB2bDesligado(requestId);
  if (desligado) return desligado;

  const authz = await requireRole("viewer", { requestId, resource: "companies" });
  if (!authz.ok) return authz.response;
  const orgId = authz.org.orgId;
  const { id: companyId } = await ctx.params;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const url = new URL(req.url);
  const types = url.searchParams.getAll("type").filter(Boolean);
  const limit = Math.min(Math.max(parseInt(url.searchParams.get("limit") ?? "30", 10) || 30, 1), 100);
  const cursorRaw = url.searchParams.get("cursor");
  let cursor: Cursor | null = null;
  if (cursorRaw) {
    cursor = decodeCursor(cursorRaw);
    if (!cursor) return fail("invalid_cursor", t("Cursor inválido."), 400, { requestId });
  }

  const supabase = await createClient();
  const { data: empresa, error: erroDaEmpresa } = await supabase
    .from("companies")
    .select("id")
    .eq("id", companyId)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (erroDaEmpresa) return fail("internal_error", t("Não foi possível ler o histórico da empresa."), 500, { requestId });
  if (!empresa) return fail("company_not_found", t("Empresa não encontrada."), 404, { requestId });

  const lidos = await contatosDaEmpresa(supabase, orgId, companyId);
  if (lidos.erro) return fail("internal_error", t("Não foi possível ler o histórico da empresa."), 500, { requestId });
  const contatoIds = lidos.contatos.map((c) => c.id);

  if (contatoIds.length === 0) {
    return ok([], { requestId, meta: { cursor: null, has_more: false } });
  }

  const { data: negocios, error: erroDosNegocios } = await supabase
    .from("crm_leads")
    .select("id, contact_id")
    .eq("organization_id", orgId)
    .in("contact_id", contatoIds);
  if (erroDosNegocios) return fail("internal_error", t("Não foi possível ler o histórico da empresa."), 500, { requestId });
  const contatoDoNegocio = new Map(
    ((negocios ?? []) as Array<{ id: string; contact_id: string }>).map((n) => [n.id, n.contact_id]),
  );
  const negocioIds = Array.from(contatoDoNegocio.keys());

  const consulta = (coluna: "contact_id" | "lead_id", valores: string[]) => {
    let q = supabase
      .from("crm_lead_activities")
      .select(TIMELINE_COLS)
      .eq("organization_id", orgId)
      .in(coluna, valores)
      .order("performed_at", { ascending: false })
      .order("id", { ascending: false })
      .limit(limit + 1);
    if (types.length > 0) q = q.in("type", types);
    if (cursor) {
      q = q.or(
        `performed_at.lt.${cursor.performed_at},and(performed_at.eq.${cursor.performed_at},id.lt.${cursor.id})`,
      );
    }
    return q;
  };

  const [diretas, dosNegocios] = await Promise.all([
    consulta("contact_id", contatoIds),
    negocioIds.length > 0 ? consulta("lead_id", negocioIds) : Promise.resolve({ data: [], error: null }),
  ]);
  if (diretas.error || ("error" in dosNegocios && dosNegocios.error)) {
    return fail("internal_error", t("Não foi possível ler o histórico da empresa."), 500, { requestId });
  }

  const { pagina, temMais } = mesclarPagina(
    [
      (diretas.data ?? []) as unknown as TimelineItemView[],
      (dosNegocios.data ?? []) as unknown as TimelineItemView[],
    ],
    limit,
  );
  const comAtor = await comNomeDoAtor(supabase, orgId, pagina);
  const itens = comContatoDaEmpresa(comAtor, lidos.contatos, contatoDoNegocio);
  const ultimo = itens[itens.length - 1];

  return ok(itens, {
    requestId,
    meta: {
      cursor: temMais && ultimo ? encodeCursor({ performed_at: ultimo.performed_at, id: ultimo.id }) : null,
      has_more: temMais,
      contatos: contatoIds.length,
      contatos_truncados: lidos.truncado,
    },
  });
}
