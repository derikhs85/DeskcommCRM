/**
 * O DONO DAS EMPRESAS NA IMPORTAÇÃO (9900).
 *
 * `definirCarteiraDoLote` põe os CONTATOS do lote na carteira do dono escolhido.
 * Na venda B2B o cliente é a empresa: sem isto, a empresa importada ficava sem
 * dono, e o próximo comprador dela que escrevesse nascia sem dono também.
 *
 * Só entram as empresas que o lote tocou (`import_rows.company_id`) e que AINDA
 * NÃO têm dono — uma planilha não tira de um vendedor a empresa que já é dele
 * (a mesma régua dos contatos reencontrados). Passa pela porta única
 * `fn_definir_carteira_da_empresa`, com a origem `importacao`, que também leva os
 * contatos de cada empresa ao dono.
 *
 * A porta exige `manager`+. O Atendente importa e recebe os CONTATOS (9635), mas
 * não vira dono da EMPRESA por planilha: a recusa conta como `puladas`, nunca
 * como falha, e nada aqui derruba a importação que já gravou.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import { logger } from "@/lib/logger";
import { lerPaginado } from "@/lib/supabase/pagina";

export interface ResultadoDasEmpresasDoLote {
  definidas: number;
  puladas: number;
  falhas: number;
}

export async function definirEmpresasDoLote(
  admin: SupabaseClient,
  opts: { organizationId: string; batchId: string; atorId: string; donoId: string },
): Promise<ResultadoDasEmpresasDoLote> {
  const vazio = { definidas: 0, puladas: 0, falhas: 0 };
  try {
    const linhas = await lerPaginado<{ company_id: string | null }>((inicio, fim, contar) =>
      admin
        .from("import_rows")
        .select("company_id", contar ? { count: "exact" } : undefined)
        .eq("organization_id", opts.organizationId)
        .eq("batch_id", opts.batchId)
        .order("id", { ascending: true })
        .range(inicio, fim),
    );
    if (linhas.erro || linhas.truncado) {
      logger.warn("importacao_b2b.empresas_leitura_falhou", {
        organization_id: opts.organizationId,
        batch_id: opts.batchId,
      });
      return { ...vazio, falhas: -1 };
    }
    const tocadas = [...new Set(linhas.linhas.map((l) => l.company_id).filter((id): id is string => !!id))];
    if (tocadas.length === 0) return vazio;

    // Só as que não têm dono: lidas de uma vez (o lote tem no máximo 2.000 linhas,
    // e as empresas são bem menos), filtrando a organização do chamador.
    const { data: semDono, error } = await admin
      .from("companies")
      .select("id")
      .eq("organization_id", opts.organizationId)
      .is("carteira_user_id", null)
      .in("id", tocadas);
    if (error) {
      logger.warn("importacao_b2b.empresas_leitura_falhou", {
        organization_id: opts.organizationId,
        batch_id: opts.batchId,
        detail: error.message.slice(0, 160),
      });
      return { ...vazio, falhas: -1 };
    }

    const resultado = { ...vazio, puladas: tocadas.length - (semDono ?? []).length };
    for (const empresa of (semDono ?? []) as Array<{ id: string }>) {
      const r = await admin.rpc("fn_definir_carteira_da_empresa", {
        p_org: opts.organizationId,
        p_actor: opts.atorId,
        p_company: empresa.id,
        p_dono: opts.donoId,
        p_origem: "importacao",
      });
      if (!r.error) {
        resultado.definidas += 1;
      } else if (r.error.message.includes("carteira_permissao_negada")) {
        // Atendente importando: os contatos já foram para ele; a empresa fica
        // para o gerente decidir.
        resultado.puladas += 1;
      } else {
        resultado.falhas += 1;
        logger.warn("importacao_b2b.empresa_recusada", {
          organization_id: opts.organizationId,
          batch_id: opts.batchId,
          detail: r.error.message.slice(0, 160),
        });
      }
    }
    return resultado;
  } catch (e) {
    logger.warn("importacao_b2b.empresas_falhou", {
      organization_id: opts.organizationId,
      batch_id: opts.batchId,
      detail: e instanceof Error ? e.message.slice(0, 160) : "erro",
    });
    return { ...vazio, falhas: -1 };
  }
}
