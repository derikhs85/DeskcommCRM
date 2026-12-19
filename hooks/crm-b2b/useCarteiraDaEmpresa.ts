"use client";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { apiClient } from "@/lib/api/client";
import type { CarteiraDaTela } from "@/lib/carteira/tela";

/** Corpo de `GET /api/v1/companies/[id]/carteira` (9900). */
export interface CarteiraDaEmpresaNaTela extends CarteiraDaTela {
  company_id: string;
}

/** Corpo de `PATCH /api/v1/companies/[id]/carteira`. */
export interface CarteiraDaEmpresaSalva {
  company_id: string;
  carteira_user_id: string | null;
  /** Quantos contatos da empresa passaram ao novo dono junto com ela. */
  contatos_passados: number;
}

/**
 * Lê o dono da EMPRESA para a ficha (9900). Mesma forma da carteira do contato:
 * o id do dono, se o vínculo conta e se esta sessão pode trocar — o NOME sai da
 * lista de membros, que a tela já carrega para o seletor.
 */
export function useCarteiraDaEmpresa(companyId: string, enabled = true) {
  return useQuery({
    queryKey: ["carteira-da-empresa", companyId],
    enabled: enabled && !!companyId,
    staleTime: 30_000,
    queryFn: async () =>
      (await apiClient.get<{ data: CarteiraDaEmpresaNaTela }>(
        `/api/v1/companies/${companyId}/carteira`,
      )).data,
  });
}

/**
 * Define ou tira o dono da empresa. Os contatos dela mudam de dono no servidor,
 * então a carteira de cada contato em cache é invalidada junto (prefixo da chave).
 */
export function useDefinirCarteiraDaEmpresa(companyId: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: async (donoUserId: string | null) =>
      (await apiClient.patch<{ data: CarteiraDaEmpresaSalva }>(
        `/api/v1/companies/${companyId}/carteira`,
        { dono_user_id: donoUserId },
      )).data,
    onError: showApiError,
    onSuccess: () => {
      void qc.invalidateQueries({ queryKey: ["carteira-da-empresa", companyId] });
      void qc.invalidateQueries({ queryKey: ["carteira-do-contato"] });
    },
  });
}
