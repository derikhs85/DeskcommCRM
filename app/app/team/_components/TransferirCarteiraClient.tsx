"use client";
import { useId, useState } from "react";
import { toast } from "sonner";
import { useMutation, useQueryClient } from "@tanstack/react-query";

import { showApiError } from "@/components/feedback/ApiErrorToast";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Label } from "@/components/ui/label";
import { useTeamMembers, type TeamMember } from "@/hooks/team/useTeamMembers";
import { useT } from "@/hooks/i18n/useT";
import { apiClient } from "@/lib/api/client";

interface Resultado {
  empresas: number;
  contatos: number;
  negocios: number;
}

/** Quem pode RECEBER carteira: membro aceito, ativo e com papel de trabalho. */
export function recebeCarteira(m: TeamMember): boolean {
  return !!m.accepted_at && !m.revoked_at && ["agent", "manager", "admin"].includes(m.role);
}

/** Troca os marcadores `{nome}` da frase já traduzida pelos valores. */
function preencher(frase: string, valores: Record<string, string | number>): string {
  return frase.replace(/\{(\w+)\}/g, (_, chave: string) => String(valores[chave] ?? ""));
}

function nomeDe(m: TeamMember): string {
  return m.full_name?.trim() || m.email || m.user_id;
}

/**
 * TRANSFERIR CARTEIRA (9900) — passa empresas, contatos e negócios abertos de um
 * vendedor para outro de uma vez: férias, recesso, desligamento.
 *
 * A ORIGEM lista todo mundo, inclusive quem já saiu da equipe (é o caso comum:
 * o vendedor saiu e a carteira ficou para trás). O DESTINO lista só quem conta
 * como dono. A confirmação diz o efeito antes do clique, porque não há "desfazer"
 * além de transferir de volta.
 */
export function TransferirCarteiraClient() {
  const t = useT();
  const qc = useQueryClient();
  const membros = useTeamMembers();
  const lista = membros.data?.data ?? [];
  const idDe = useId();
  const idPara = useId();
  const idNegocios = useId();
  const [de, setDe] = useState("");
  const [para, setPara] = useState("");
  const [levarNegocios, setLevarNegocios] = useState(true);
  const [confirmando, setConfirmando] = useState(false);

  const transferir = useMutation({
    mutationFn: async () =>
      (await apiClient.post<{ data: Resultado }>("/api/v1/carteira/transferir", {
        de_user_id: de,
        para_user_id: para,
        levar_negocios: levarNegocios,
      })).data,
    onError: showApiError,
    onSuccess: (r) => {
      setConfirmando(false);
      if (r.empresas + r.contatos + r.negocios === 0) {
        toast.info(t("Nada para transferir: esse vendedor não tinha empresas, contatos nem negócios abertos."));
        return;
      }
      toast.success(
        preencher(t("Carteira transferida: {e} empresa(s), {c} contato(s) e {n} negócio(s)."), {
          e: r.empresas,
          c: r.contatos,
          n: r.negocios,
        }),
      );
      void qc.invalidateQueries({ queryKey: ["carteira-do-contato"] });
      void qc.invalidateQueries({ queryKey: ["carteira-da-empresa"] });
    },
  });

  const pronto = !!de && !!para && de !== para;
  const nomeDeOrigem = lista.find((m) => m.user_id === de);
  const nomeDeDestino = lista.find((m) => m.user_id === para);

  return (
    <Card className="space-y-3 p-4" data-testid="transferir-carteira">
      <div>
        <h2 className="text-sm font-semibold">{t("Transferir carteira")}</h2>
        <p className="mt-0.5 text-xs text-muted-foreground">
          {t("Passa as empresas e os contatos de um vendedor para outro, de uma vez. Use em férias, recesso ou quando alguém sai da equipe.")}
        </p>
      </div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor={idDe}>{t("De")}</Label>
          <select
            id={idDe}
            className="h-11 w-56 rounded-md border bg-background px-2 text-sm lg:h-9"
            value={de}
            data-testid="transferir-de"
            onChange={(e) => {
              setDe(e.target.value);
              setConfirmando(false);
            }}
          >
            <option value="">{t("Escolha o vendedor")}</option>
            {lista.map((m) => (
              <option key={m.user_id} value={m.user_id}>
                {nomeDe(m)}
                {m.revoked_at ? ` (${t("saiu da equipe")})` : ""}
              </option>
            ))}
          </select>
        </div>
        <div className="space-y-1">
          <Label htmlFor={idPara}>{t("Para")}</Label>
          <select
            id={idPara}
            className="h-11 w-56 rounded-md border bg-background px-2 text-sm lg:h-9"
            value={para}
            data-testid="transferir-para"
            onChange={(e) => {
              setPara(e.target.value);
              setConfirmando(false);
            }}
          >
            <option value="">{t("Escolha o vendedor")}</option>
            {lista.filter(recebeCarteira).map((m) => (
              <option key={m.user_id} value={m.user_id} disabled={m.user_id === de}>
                {nomeDe(m)}
              </option>
            ))}
          </select>
        </div>
        <label htmlFor={idNegocios} className="flex items-center gap-2 text-sm">
          <input
            id={idNegocios}
            type="checkbox"
            checked={levarNegocios}
            data-testid="transferir-negocios"
            onChange={(e) => setLevarNegocios(e.target.checked)}
          />
          {t("Levar também os negócios abertos")}
        </label>
        {!confirmando ? (
          <Button size="sm" disabled={!pronto} data-testid="transferir-revisar" onClick={() => setConfirmando(true)}>
            {t("Transferir")}
          </Button>
        ) : null}
      </div>
      {confirmando && nomeDeOrigem && nomeDeDestino ? (
        <div className="space-y-2 rounded-md border bg-muted/40 p-3 text-sm" data-testid="transferir-confirmacao">
          <p>
            {preencher(t("Tudo o que está na carteira de {de} passa para {para}."), {
              de: nomeDe(nomeDeOrigem),
              para: nomeDe(nomeDeDestino),
            })}{" "}
            {levarNegocios
              ? preencher(
                  t("Os negócios abertos no nome de {de} também passam. Negócios de outros vendedores não mudam."),
                  { de: nomeDe(nomeDeOrigem) },
                )
              : t("Os negócios abertos continuam com quem estão.")}
          </p>
          <div className="flex gap-2">
            <Button size="sm" disabled={transferir.isPending} data-testid="transferir-confirmar" onClick={() => transferir.mutate()}>
              {transferir.isPending ? t("Transferindo...") : t("Confirmar transferência")}
            </Button>
            <Button size="sm" variant="outline" onClick={() => setConfirmando(false)}>
              {t("Cancelar")}
            </Button>
          </div>
        </div>
      ) : null}
    </Card>
  );
}
