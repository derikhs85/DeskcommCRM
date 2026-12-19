/**
 * O HISTÓRICO DA EMPRESA — a linha do tempo de todos os contatos dela, junta.
 *
 * Na venda B2B o cliente é a empresa: o comprador troca de celular, sai, entra
 * outro, e a história não pode ficar presa ao número de cada um. Aqui a linha do
 * tempo é a soma das linhas do tempo dos contatos da empresa — os ligados direto
 * (`contacts.company_id`) e os das pessoas decisoras (`company_people` →
 * `contacts.person_id`) —, a MESMA regra de "contato da empresa" que a carteira
 * usa no banco (`fn_contatos_da_empresa`, 9900).
 *
 * Não há tabela nova: as atividades continuam em `crm_lead_activities`, e esta
 * leitura só muda o EIXO (empresa em vez de contato). Cada item volta com o nome
 * do contato a que pertence, para a tela dizer de quem foi a conversa.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

import type { TimelineItemView } from "@/lib/types/contacts";

/**
 * Teto de contatos por empresa nesta leitura: o `.in()` vai na URL do PostgREST,
 * e uma empresa com mais contatos do que isto é exceção. Passou do teto, a
 * resposta diz `contatos_truncados` em vez de fingir que leu tudo.
 */
export const TETO_DE_CONTATOS = 300;

export interface ContatoDaEmpresa {
  id: string;
  nome: string;
}

function nomeDoContato(c: { display_name?: string | null; name?: string | null; phone_number?: string | null }): string {
  return c.display_name?.trim() || c.name?.trim() || c.phone_number?.trim() || "Contato";
}

/** Os contatos da empresa, pelos dois caminhos, sem fundidos. */
export async function contatosDaEmpresa(
  supabase: SupabaseClient,
  organizationId: string,
  companyId: string,
): Promise<{ contatos: ContatoDaEmpresa[]; truncado: boolean; erro: string | null }> {
  const COLS = "id, display_name, name, phone_number";

  const diretos = await supabase
    .from("contacts")
    .select(COLS)
    .eq("organization_id", organizationId)
    .eq("company_id", companyId)
    .is("is_merged_into", null)
    .limit(TETO_DE_CONTATOS + 1);
  if (diretos.error) return { contatos: [], truncado: false, erro: diretos.error.message };

  const vinculos = await supabase
    .from("company_people")
    .select("person_id")
    .eq("organization_id", organizationId)
    .eq("company_id", companyId)
    .limit(TETO_DE_CONTATOS + 1);
  if (vinculos.error) return { contatos: [], truncado: false, erro: vinculos.error.message };

  const pessoas = [
    ...new Set(((vinculos.data ?? []) as Array<{ person_id: string | null }>).map((v) => v.person_id).filter(Boolean)),
  ] as string[];

  let dasPessoas: Array<Record<string, string | null>> = [];
  if (pessoas.length > 0) {
    const r = await supabase
      .from("contacts")
      .select(COLS)
      .eq("organization_id", organizationId)
      .in("person_id", pessoas)
      .is("is_merged_into", null)
      .limit(TETO_DE_CONTATOS + 1);
    if (r.error) return { contatos: [], truncado: false, erro: r.error.message };
    dasPessoas = (r.data ?? []) as Array<Record<string, string | null>>;
  }

  const porId = new Map<string, ContatoDaEmpresa>();
  for (const c of [...((diretos.data ?? []) as Array<Record<string, string | null>>), ...dasPessoas]) {
    if (c.id && !porId.has(c.id)) porId.set(c.id, { id: c.id, nome: nomeDoContato(c) });
  }
  const todos = Array.from(porId.values());
  return {
    contatos: todos.slice(0, TETO_DE_CONTATOS),
    truncado: todos.length > TETO_DE_CONTATOS,
    erro: null,
  };
}

export interface ItemDaEmpresa extends TimelineItemView {
  /** De qual contato da empresa é esta atividade (nome para a tela). */
  contato_id: string | null;
  contato_nome: string | null;
}

/**
 * Junta as listas, tira repetidos, ordena do mais novo para o mais antigo (com o
 * `id` desempatando, a mesma ordem do cursor) e corta a página. Pura: a rota lê,
 * esta função decide.
 */
export function mesclarPagina(
  listas: ReadonlyArray<ReadonlyArray<TimelineItemView>>,
  limite: number,
): { pagina: TimelineItemView[]; temMais: boolean } {
  const unicos = new Map<string, TimelineItemView>();
  for (const lista of listas) for (const item of lista) unicos.set(item.id, item);
  const ordenados = Array.from(unicos.values()).sort((a, b) => {
    if (a.performed_at !== b.performed_at) return a.performed_at < b.performed_at ? 1 : -1;
    return a.id < b.id ? 1 : -1;
  });
  const temMais = ordenados.length > limite;
  return { pagina: temMais ? ordenados.slice(0, limite) : ordenados, temMais };
}

/** Põe em cada item o contato a que ele pertence: direto, ou pelo negócio. */
export function comContatoDaEmpresa(
  itens: ReadonlyArray<TimelineItemView>,
  contatos: ReadonlyArray<ContatoDaEmpresa>,
  contatoDoNegocio: ReadonlyMap<string, string>,
): ItemDaEmpresa[] {
  const nomes = new Map(contatos.map((c) => [c.id, c.nome]));
  return itens.map((item) => {
    const contatoId = item.contact_id ?? (item.lead_id ? contatoDoNegocio.get(item.lead_id) ?? null : null);
    return { ...item, contato_id: contatoId, contato_nome: contatoId ? nomes.get(contatoId) ?? null : null };
  });
}
