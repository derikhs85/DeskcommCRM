"use client";
import { useInfiniteQuery } from "@tanstack/react-query";
import { apiClient } from "@/lib/api/client";
import { showApiError } from "@/components/feedback/ApiErrorToast";
import type { TimelineItemView } from "@/lib/types/contacts";

interface TimelineResponse {
  data: TimelineItemView[];
  meta?: { cursor?: string; has_more?: boolean };
}

/**
 * `eixo` escolhe de quem é a linha do tempo: do CONTATO (padrão) ou da EMPRESA
 * (`/companies/[id]/timeline`, todos os contatos dela juntos). Mesma forma e
 * mesmo cursor nos dois — só o endereço muda.
 */
export function useTimeline(contactId: string, types?: string[], eixo: "contacts" | "companies" = "contacts") {
  return useInfiniteQuery({
    queryKey: eixo === "contacts" ? ["timeline", contactId, types ?? null] : ["timeline", eixo, contactId, types ?? null],
    enabled: !!contactId,
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const qs = new URLSearchParams();
      if (pageParam) qs.set("cursor", pageParam);
      qs.set("limit", "30");
      if (types && types.length > 0) {
        for (const t of types) qs.append("type", t);
      }
      try {
        return await apiClient.get<TimelineResponse>(
          `/api/v1/${eixo}/${contactId}/timeline?${qs.toString()}`,
        );
      } catch (err) {
        showApiError(err);
        throw err;
      }
    },
    getNextPageParam: (lastPage) =>
      lastPage.meta?.has_more ? lastPage.meta.cursor : undefined,
  });
}
