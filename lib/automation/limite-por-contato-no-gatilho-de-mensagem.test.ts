/**
 * O LIMITE POR CONTATO NO GATILHO DE MENSAGEM RECEBIDA.
 *
 * ─── O defeito medido ───────────────────────────────────────────────────────
 *
 * O motor (`engine.ts`) sempre aplicou `uma_vez_por_contato` e
 * `repetir_apos_horas` a qualquer regra cujo evento resolva um contato — a
 * trava nunca olhou o gatilho. Quem restringia era só o desenho da tela, que
 * punha os dois controles DENTRO da caixa do gatilho de contato novo.
 *
 * Consequência real (recesso de fim de ano da Matisa, 20/12/2026): uma regra
 * "quando chegar mensagem no WhatsApp → enviar o aviso" não tinha onde pedir
 * "uma vez só". O cliente respondia com nome, cargo e empresa — como o próprio
 * aviso pedia — e recebia o aviso inteiro de volta, a cada mensagem.
 *
 * ─── O que este arquivo prende ──────────────────────────────────────────────
 *
 * 1. o gatilho de mensagem recebida oferece o limite, e os que não o oferecem
 *    continuam de fora;
 * 2. ligado, a chave é gravada — é o que faz o motor pular a segunda vez;
 * 3. desligado num `trigger_config` que NUNCA teve a chave, nada é gravado:
 *    abrir e salvar sem mexer não muda a regra;
 * 4. desligado sobre uma chave guardada, o `false` explícito é gravado — senão
 *    o merge manteria o `true` e a opção não teria como ser desligada;
 * 5. `lead.created` segue gravando o `false` sempre, como desde o #2974.
 */
import { describe, expect, it } from "vitest";

import {
  chaveDeUmaVezPorContato,
  gatilhoOfereceLimitePorContato,
} from "@/lib/automation/limite-por-contato";

describe("limite por contato no gatilho de mensagem recebida", () => {
  it("o gatilho de mensagem recebida oferece o limite, junto com o de contato novo", () => {
    expect(gatilhoOfereceLimitePorContato("message.received")).toBe(true);
    expect(gatilhoOfereceLimitePorContato("lead.created")).toBe(true);
  });

  it("gatilho que não oferece o limite continua de fora", () => {
    for (const evento of ["contact.birthday", "lead.stage_changed", "message.failed", "", null, undefined]) {
      expect(gatilhoOfereceLimitePorContato(evento)).toBe(false);
    }
  });

  it("⭐ ligado no gatilho de mensagem, a chave é gravada", () => {
    expect(chaveDeUmaVezPorContato("message.received", true, {})).toEqual({
      uma_vez_por_contato: true,
    });
  });

  it("⭐ desligado numa regra que nunca teve a chave, nada é gravado", () => {
    expect(chaveDeUmaVezPorContato("message.received", false, {})).toEqual({});
    expect(chaveDeUmaVezPorContato("message.received", false, undefined)).toEqual({});
    // Config torta não vira chave inventada.
    expect(chaveDeUmaVezPorContato("message.received", false, "não é objeto")).toEqual({});
  });

  it("⭐ desligado sobre uma chave guardada, o `false` explícito é gravado", () => {
    expect(
      chaveDeUmaVezPorContato("message.received", false, { uma_vez_por_contato: true }),
    ).toEqual({ uma_vez_por_contato: false });
  });

  it("o gatilho de contato novo segue gravando o `false` sempre (#2974)", () => {
    expect(chaveDeUmaVezPorContato("lead.created", false, {})).toEqual({
      uma_vez_por_contato: false,
    });
  });
});
