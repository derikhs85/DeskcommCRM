"use client";
import Link from "next/link";
import { useQuery } from "@tanstack/react-query";

import { Badge } from "@/components/ui/badge";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { useAssignableMembers } from "@/hooks/inbox/useAssignableMembers";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";
import { Buildings } from "@/lib/ui/icons";

interface Estabelecimento {
  id: string;
  legal_name: string | null;
  trade_name: string | null;
  cnpj: string | null;
  city: string | null;
  state: string | null;
  registration_status: string | null;
  carteira_user_id: string | null;
  ordem: string | null;
  matriz: boolean;
  esta: boolean;
}

interface Resposta {
  raiz: string | null;
  tem_matriz: boolean;
  estabelecimentos: Estabelecimento[];
  truncado: boolean;
}

function raizComMascara(raiz: string): string {
  return `${raiz.slice(0, 2)}.${raiz.slice(2, 5)}.${raiz.slice(5, 8)}`;
}

/**
 * MATRIZ E FILIAIS (raiz do CNPJ) NA FICHA DA EMPRESA.
 *
 * Mostra as outras unidades cadastradas com a mesma raiz de CNPJ, com a matriz
 * primeiro e o vendedor dono de cada uma — cada CNPJ tem o seu dono (decisão da
 * Matisa), então a lista deixa ver de relance quando matriz e filial estão com
 * vendedores diferentes.
 */
export function CartaoDosEstabelecimentos({ companyId }: { companyId: string }) {
  const t = useT();
  const membros = useAssignableMembers(true);
  const grupo = useQuery({
    queryKey: ["estabelecimentos-da-empresa", companyId],
    enabled: !!companyId,
    staleTime: 30_000,
    queryFn: async () =>
      (await apiClient.get<{ data: Resposta }>(`/api/v1/companies/${companyId}/estabelecimentos`)).data,
  });

  if (grupo.isError) return null;

  const nomeDoDono = (id: string | null) =>
    id ? ((membros.data ?? []).find((m) => m.user_id === id)?.full_name ?? t("Membro da equipe")) : null;
  const outros = (grupo.data?.estabelecimentos ?? []).filter((e) => !e.esta);

  return (
    <Card className="space-y-2 p-4 md:col-span-2" data-testid="estabelecimentos-da-empresa">
      <div className="flex items-start gap-3">
        <Buildings size={20} weight="duotone" aria-hidden className="mt-0.5 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <h2 className="font-medium">{t("Matriz e filiais")}</h2>
          {!grupo.data ? (
            <Skeleton className="mt-2 h-6 w-48" />
          ) : !grupo.data.raiz ? (
            <p className="mt-1 text-sm text-muted-foreground" data-testid="estabelecimentos-sem-cnpj">
              {t("Sem CNPJ válido, não dá para encontrar a matriz e as filiais.")}
            </p>
          ) : (
            <>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {t("Unidades cadastradas com a mesma raiz de CNPJ")} ({raizComMascara(grupo.data.raiz)}).{" "}
                {!grupo.data.tem_matriz ? t("A matriz ainda não está cadastrada.") : null}
              </p>
              {outros.length === 0 ? (
                <p className="mt-2 text-sm text-muted-foreground" data-testid="estabelecimentos-so-esta">
                  {t("Nenhuma outra unidade desta empresa está cadastrada.")}
                </p>
              ) : (
                <ul className="mt-2 divide-y" data-testid="estabelecimentos-lista">
                  {grupo.data.estabelecimentos.map((e) => {
                    const dono = nomeDoDono(e.carteira_user_id);
                    const nome = e.trade_name || e.legal_name || t("Empresa");
                    const local = [e.city, e.state].filter(Boolean).join("/");
                    return (
                      <li key={e.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
                        <Badge variant={e.matriz ? "default" : "secondary"}>
                          {e.matriz ? t("Matriz") : t("Filial")} {e.ordem}
                        </Badge>
                        {e.esta ? (
                          <span className="font-medium">
                            {nome} <span className="text-xs text-muted-foreground">({t("esta")})</span>
                          </span>
                        ) : (
                          <Link href={`/app/companies/${e.id}`} className="font-medium hover:underline">
                            {nome}
                          </Link>
                        )}
                        {local ? <span className="text-muted-foreground">{local}</span> : null}
                        {e.registration_status && e.registration_status !== "ATIVA" ? (
                          <Badge variant="warning">{e.registration_status}</Badge>
                        ) : null}
                        <span className="ml-auto text-xs text-muted-foreground">
                          {dono ? `${t("Dono:")} ${dono}` : t("Sem vendedor dono")}
                        </span>
                      </li>
                    );
                  })}
                </ul>
              )}
              {grupo.data.truncado ? (
                <p className="text-xs text-muted-foreground">{t("Mostrando as primeiras 200 unidades.")}</p>
              ) : null}
            </>
          )}
        </div>
      </div>
    </Card>
  );
}
