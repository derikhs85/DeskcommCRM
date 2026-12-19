"use client";
import { useEffect, useId, useState } from "react";
import { toast } from "sonner";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useCarteiraDaEmpresa, useDefinirCarteiraDaEmpresa } from "@/hooks/crm-b2b/useCarteiraDaEmpresa";
import { useAssignableMembers } from "@/hooks/inbox/useAssignableMembers";
import { useT } from "@/hooks/i18n/useT";
import { UsersThree } from "@/lib/ui/icons";
import { rotuloDoMembro } from "@/lib/users/rotulo-do-atendente";

interface Props {
  companyId: string;
  /** Chamado depois de salvar, para a ficha recarregar os contatos da empresa. */
  aoSalvar?: () => void;
}

/**
 * CARTÃO "VENDEDOR DONO" DA FICHA DA EMPRESA (9900).
 *
 * Responde "de quem é esta empresa?" — e, ao trocar, passa todos os contatos
 * dela ao mesmo dono (o dono da empresa vence o de cada contato). Por isso o
 * aviso antes do botão diz o efeito: o gerente precisa saber que a troca não é
 * só de um campo.
 *
 * A capacidade vem do servidor (`pode_alterar` do GET), como no cartão do
 * contato; quem recusa de fato é a rota e o banco.
 */
export function CartaoDaCarteiraDaEmpresa({ companyId, aoSalvar }: Props) {
  const t = useT();
  const carteira = useCarteiraDaEmpresa(companyId, true);
  const podeMudar = carteira.data?.pode_alterar === true;
  const membros = useAssignableMembers(true);
  const definir = useDefinirCarteiraDaEmpresa(companyId);
  const idDoSeletor = useId();

  const [selecionado, setSelecionado] = useState<string>("__sem_dono__");
  const donoAtual = carteira.data?.dono_user_id ?? null;

  useEffect(() => {
    if (carteira.data) setSelecionado(carteira.data.dono_user_id ?? "__sem_dono__");
  }, [carteira.data]);

  const nomeDoDono = (membros.data ?? []).find((m) => m.user_id === donoAtual)?.full_name ?? null;
  const conta = carteira.data?.qualificado === true;
  const selecionadoLimpo = selecionado === "__sem_dono__" ? null : selecionado;
  const mudou = selecionadoLimpo !== donoAtual;

  if (carteira.isError) return null;

  function salvar() {
    definir.mutate(selecionadoLimpo, {
      onSuccess: (r) => {
        if (selecionadoLimpo === null) {
          toast.success(t("A empresa ficou sem vendedor dono. Os contatos continuam com quem estavam."));
        } else if (r.contatos_passados > 0) {
          toast.success(
            t("Dono da empresa salvo. {n} contato(s) passaram para ele.").replace(
              "{n}",
              String(r.contatos_passados),
            ),
          );
        } else {
          toast.success(t("Dono da empresa salvo."));
        }
        aoSalvar?.();
      },
    });
  }

  return (
    <Card className="p-4" data-testid="carteira-da-empresa">
      <div className="flex items-start gap-3">
        <UsersThree size={20} weight="duotone" aria-hidden className="mt-0.5 text-muted-foreground" />
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold">{t("Vendedor dono")}</h2>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {t("O vendedor dono desta empresa. Todos os contatos dela seguem este dono, e contato novo da empresa já nasce com ele.")}
          </p>

          {!carteira.data ? (
            <Skeleton className="mt-3 h-6 w-40" />
          ) : donoAtual ? (
            <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="carteira-da-empresa-dono">
              <span className="text-sm">
                {t("Dono da empresa:")} <strong>{nomeDoDono ?? t("Membro da equipe")}</strong>
              </span>
              {!conta && (
                <Badge variant="warning" data-testid="carteira-da-empresa-dono-inativo">
                  {t("Não conta: saiu da equipe ou só lê")}
                </Badge>
              )}
            </div>
          ) : (
            <p className="mt-3 text-sm text-muted-foreground" data-testid="carteira-da-empresa-vazio">
              {t("Sem vendedor dono. Cada contato segue o dono que tiver.")}
            </p>
          )}

          {podeMudar && (
            <div className="mt-3 space-y-2">
              <div className="flex flex-wrap items-end gap-2">
                <div className="space-y-1">
                  <Label htmlFor={idDoSeletor}>{t("Escolha o vendedor dono")}</Label>
                  <select
                    id={idDoSeletor}
                    className="h-11 w-full max-w-xs rounded-md border bg-background px-2 text-sm lg:h-9"
                    value={selecionado}
                    data-testid="carteira-da-empresa-seletor"
                    onChange={(e) => setSelecionado(e.target.value)}
                  >
                    <option value="__sem_dono__">{t("Sem vendedor dono")}</option>
                    {(membros.data ?? []).map((m) => (
                      <option key={m.user_id} value={m.user_id}>
                        {rotuloDoMembro(m, t)}
                      </option>
                    ))}
                  </select>
                </div>
                <Button
                  size="sm"
                  disabled={!mudou || definir.isPending}
                  data-testid="carteira-da-empresa-salvar"
                  onClick={salvar}
                >
                  {definir.isPending ? t("Salvando...") : t("Salvar dono")}
                </Button>
              </div>
              {mudou && selecionadoLimpo !== null && (
                <p className="text-xs text-muted-foreground" data-testid="carteira-da-empresa-aviso">
                  {t("Ao salvar, todos os contatos desta empresa passam para este vendedor, junto com os negócios sem dono e as conversas abertas.")}
                </p>
              )}
            </div>
          )}
        </div>
      </div>
    </Card>
  );
}
