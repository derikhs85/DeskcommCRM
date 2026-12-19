/**
 * GET/PATCH /api/v1/companies/[id]/carteira — o vendedor dono da EMPRESA (9900).
 *
 * ─── Por que existe ─────────────────────────────────────────────────────────
 *
 * Na venda B2B o cliente é a empresa (o CNPJ), não o comprador que escreveu. O
 * dono por contato (0622) deixava cada pessoa nova da mesma empresa nascer sem
 * dono ou com o dono errado. Aqui a empresa ganha o dono e os contatos dela o
 * seguem: a `fn_definir_carteira_da_empresa` grava a empresa e passa cada
 * contato pela porta única do contato, que leva junto os negócios abertos sem
 * dono e as conversas abertas.
 *
 * ─── Quem passa ─────────────────────────────────────────────────────────────
 *
 * Ler é `agent`+ (quem atende precisa saber de quem é o cliente). Mudar é
 * `manager`+: o dono da empresa VENCE o dono de cada contato dela, e tirar o
 * cliente da carteira de um colega é do gerente desde a 9077. O banco repete a
 * checagem (`carteira_permissao_negada`) — a rota não é a única guarda.
 *
 * A coluna fica fora do que a sessão grava (`trg_companies_carteira_so_pelo_servidor`):
 * esta porta é a única que passa, como a de `/contacts/[id]/carteira`.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { ROLE_RANK } from "@/lib/auth/types";
import { donoQualificado } from "@/lib/carteira/dono";
import { seModuloB2bDesligado } from "@/lib/crm-b2b/route-helpers";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

const corpoSchema = z.object({
  /** `null` tira o dono da empresa; os contatos continuam com quem estavam. */
  dono_user_id: z.string().uuid().nullable(),
});

type Ctx = { params: Promise<{ id: string }> };

interface Recusa {
  status: number;
  code: string;
  mensagem: string;
}

/** A recusa do banco em pt-BR; `traduzir` cuida do idioma da sessão. */
export function recusaDaCarteiraDaEmpresa(erro: { message?: string } | null): Recusa {
  const bruto = erro?.message ?? "";
  if (bruto.includes("carteira_permissao_negada")) {
    return {
      status: 403,
      code: "carteira_permissao_negada",
      mensagem: "Só gerente e administrador definem o dono da empresa.",
    };
  }
  if (bruto.includes("carteira_dono_invalido")) {
    return {
      status: 422,
      code: "carteira_dono_invalido",
      mensagem:
        "O dono precisa ser membro ativo desta empresa, com papel de atendente, gerente ou administrador. Quem só lê, e quem saiu da equipe, não é dono de carteira.",
    };
  }
  if (bruto.includes("carteira_empresa_nao_encontrada") || bruto.includes("carteira_empresa_de_outra")) {
    return { status: 404, code: "company_not_found", mensagem: "Empresa não encontrada." };
  }
  return {
    status: 500,
    code: "carteira_nao_salva",
    mensagem: "Não foi possível salvar o dono da empresa.",
  };
}

export async function PATCH(req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const desligado = await seModuloB2bDesligado(requestId);
  if (desligado) return desligado;

  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const authz = await requireRole("manager", { requestId, resource: "companies" });
  if (!authz.ok) return authz.response;
  const orgId = authz.org.orgId;
  const { id: companyId } = await ctx.params;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const lido = corpoSchema.safeParse(await req.json().catch(() => ({})));
  if (!lido.success) {
    return fail("validation_failed", lido.error.issues[0]?.message ?? "corpo inválido", 422, {
      requestId,
    });
  }
  const dono = lido.data.dono_user_id;

  // O "antes" para a auditoria, lido com a sessão e a organização junto.
  const supabase = await createClient();
  const { data: empresa } = await supabase
    .from("companies")
    .select("id, carteira_user_id")
    .eq("id", companyId)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (!empresa) {
    return fail("company_not_found", t("Empresa não encontrada."), 404, { requestId });
  }
  const antes = (empresa as { carteira_user_id?: string | null }).carteira_user_id ?? null;

  const admin = createAdminClient();
  const { data: passados, error } = await admin.rpc("fn_definir_carteira_da_empresa", {
    p_org: orgId,
    p_actor: authz.user.id,
    p_company: companyId,
    p_dono: dono,
    p_origem: "manual",
  });
  if (error) {
    const recusa = recusaDaCarteiraDaEmpresa(error);
    return fail(recusa.code, t(recusa.mensagem), recusa.status, { requestId });
  }
  const contatosPassados = typeof passados === "number" ? passados : 0;

  await audit({
    action: "company.carteira_changed",
    resourceType: "company",
    resourceId: companyId,
    requestId,
    metadata: { antes, depois: dono, contatos_passados: contatosPassados },
  });

  return ok(
    { company_id: companyId, carteira_user_id: dono, contatos_passados: contatosPassados },
    { requestId },
  );
}

/**
 * Quem é o dono HOJE, para a TELA. Devolve o id (o nome sai da lista de
 * membros, como no cartão do contato), se o vínculo conta e se ESTA sessão
 * pode trocar — a tela desenha o seletor só quando o servidor aceitaria.
 */
export async function GET(_req: NextRequest, ctx: Ctx): Promise<Response> {
  const requestId = randomUUID();
  const desligado = await seModuloB2bDesligado(requestId);
  if (desligado) return desligado;

  const authz = await requireRole("agent", { requestId, resource: "companies" });
  if (!authz.ok) return authz.response;
  const orgId = authz.org.orgId;
  const { id: companyId } = await ctx.params;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const supabase = await createClient();
  const { data: empresa, error } = await supabase
    .from("companies")
    .select("carteira_user_id")
    .eq("id", companyId)
    .eq("organization_id", orgId)
    .maybeSingle();
  if (error || !empresa) {
    return fail("company_not_found", t("Empresa não encontrada."), 404, { requestId });
  }

  const dono = (empresa as { carteira_user_id?: string | null }).carteira_user_id ?? null;
  let qualificado = false;
  if (dono) {
    try {
      qualificado = await donoQualificado(createAdminClient(), orgId, dono);
    } catch {
      qualificado = false;
    }
  }
  const podeAlterar = ROLE_RANK[authz.org.role] >= ROLE_RANK.manager;

  return ok(
    { company_id: companyId, dono_user_id: dono, qualificado, pode_alterar: podeAlterar },
    { requestId },
  );
}
