/**
 * POST /api/v1/carteira/transferir — passa a carteira inteira de um vendedor
 * para outro numa chamada (9900): férias, recesso, desligamento, troca de região.
 *
 * O que vai: as empresas em que ele é o dono (cada uma leva os seus contatos),
 * os contatos que estão na carteira dele fora de empresa, e — com
 * `levar_negocios` — os negócios ABERTOS no nome dele desses clientes. Negócio
 * de outro vendedor não é tocado.
 *
 * `manager`+, como no banco (`fn_transferir_carteira`). A ORIGEM pode já ter
 * saído da equipe (é o caso comum: o vendedor saiu e a carteira ficou); o
 * DESTINO tem de ser membro ativo com papel de trabalho.
 */
import { randomUUID } from "node:crypto";

import type { NextRequest } from "next/server";
import { z } from "zod";

import { fail, ok } from "@/lib/api/wrappers";
import { audit } from "@/lib/audit";
import { requireRole } from "@/lib/auth/require-role";
import { traduzir } from "@/lib/i18n/dicionario";
import { requireSupportWrite } from "@/lib/impersonate/support";
import { createAdminClient } from "@/lib/supabase/admin";

export const dynamic = "force-dynamic";

const corpoSchema = z
  .object({
    de_user_id: z.string().uuid(),
    para_user_id: z.string().uuid(),
    levar_negocios: z.boolean().optional(),
  })
  .refine((c) => c.de_user_id !== c.para_user_id, {
    message: "Origem e destino são o mesmo vendedor.",
  });

export interface ResultadoDaTransferencia {
  empresas: number;
  contatos: number;
  negocios: number;
}

/** Lê o jsonb da função sem confiar no formato: o que faltar vira zero. */
export function lerResultado(bruto: unknown): ResultadoDaTransferencia {
  const o = (bruto && typeof bruto === "object" ? bruto : {}) as Record<string, unknown>;
  const n = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  return { empresas: n(o.empresas), contatos: n(o.contatos), negocios: n(o.negocios) };
}

export async function POST(req: NextRequest): Promise<Response> {
  const requestId = randomUUID();

  const supportDenied = await requireSupportWrite();
  if (supportDenied) return supportDenied;

  const authz = await requireRole("manager", { requestId, resource: "contacts" });
  if (!authz.ok) return authz.response;
  const orgId = authz.org.orgId;
  const t = (texto: string) => traduzir(texto, authz.user.idioma);

  const lido = corpoSchema.safeParse(await req.json().catch(() => ({})));
  if (!lido.success) {
    return fail("validation_failed", t(lido.error.issues[0]?.message ?? "corpo inválido"), 422, {
      requestId,
    });
  }
  const { de_user_id: de, para_user_id: para } = lido.data;
  const levarNegocios = lido.data.levar_negocios ?? true;

  const admin = createAdminClient();
  const { data, error } = await admin.rpc("fn_transferir_carteira", {
    p_org: orgId,
    p_actor: authz.user.id,
    p_de: de,
    p_para: para,
    p_levar_negocios: levarNegocios,
  });
  if (error) {
    const bruto = error.message ?? "";
    if (bruto.includes("carteira_permissao_negada")) {
      return fail(
        "carteira_permissao_negada",
        t("Só gerente e administrador transferem a carteira de um vendedor."),
        403,
        { requestId },
      );
    }
    if (bruto.includes("carteira_dono_invalido")) {
      return fail(
        "carteira_dono_invalido",
        t("O destino precisa ser membro ativo desta empresa, com papel de atendente, gerente ou administrador."),
        422,
        { requestId },
      );
    }
    if (bruto.includes("carteira_transferencia_mesmo_vendedor")) {
      return fail("validation_failed", t("Origem e destino são o mesmo vendedor."), 422, { requestId });
    }
    return fail("carteira_nao_transferida", t("Não foi possível transferir a carteira."), 500, {
      requestId,
    });
  }

  const resultado = lerResultado(data);
  // Transferência que não achou nada não é mutação: não audita (mesma régua
  // dos crons — só o que teve efeito entra no registro).
  if (resultado.empresas + resultado.contatos + resultado.negocios > 0) {
    await audit({
      action: "carteira.transferred",
      resourceType: "user",
      resourceId: lido.data.de_user_id,
      requestId,
      metadata: { de, para, levar_negocios: levarNegocios, ...resultado },
    });
  }

  return ok({ de_user_id: de, para_user_id: para, ...resultado }, { requestId });
}
