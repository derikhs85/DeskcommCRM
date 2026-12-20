/**
 * 9902 — "VENDEDOR SÓ CONSULTA": com `settings.crm.vendedor_so_consulta_cadastro`
 * ligado, o Atendente cadastra contato e empresa (que nascem na carteira dele),
 * mas não edita, não apaga e não define dono. Gerente segue fazendo tudo.
 *
 * Organização própria (namespace `cdcdcdcd-`).
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { countAs, lastLine, sql, writeCountAs } from "./gov-helpers";

const ORG = "cdcdcdcd-0000-4000-8000-000000000001";
const ORG_SEM_OPCAO = "cdcdcdcd-0000-4000-8000-000000000002";
const A = "cdcdcdcd-1111-4000-8000-000000000001";
const GESTOR = "cdcdcdcd-1111-4000-8000-000000000002";

const CT_DO_A = "cdcdcdcd-3333-4000-8000-000000000001";
const CT_SEM_DONO = "cdcdcdcd-3333-4000-8000-000000000002";
const CT_SEM_OPCAO = "cdcdcdcd-3333-4000-8000-000000000003";
const CT_NOVO = "cdcdcdcd-3333-4000-8000-000000000004";
const EMP_DO_A = "cdcdcdcd-2222-4000-8000-000000000001";
const EMP_NOVA = "cdcdcdcd-2222-4000-8000-000000000002";
const PESSOA = "cdcdcdcd-6666-4000-8000-000000000001";

/** O gatilho recusa com `cadastro_so_gerente`; a policy, com o 0 de linhas. */
function editaContato(u: string, dml: string): number {
  try {
    return writeCountAs(u, dml);
  } catch (e) {
    if (String(e).includes("cadastro_so_gerente")) return 0;
    throw e;
  }
}

function definirCarteira(ator: string, contato: string, dono: string): string {
  try {
    sql(`select public.fn_definir_carteira_do_cliente('${ORG}', '${ator}', '${contato}', '${dono}', 'manual');`);
    return "ok";
  } catch (e) {
    return String(e).includes("carteira_permissao_negada") ? "negada" : String(e);
  }
}

describe('"vendedor só consulta" (9902)', () => {
  beforeAll(() => {
    sql(`
      insert into auth.users (id, email) values
        ('${A}', 'consulta-a@invariant.test'), ('${GESTOR}', 'consulta-m@invariant.test')
      on conflict (id) do nothing;
      insert into public.organizations (id, slug, legal_name, display_name, settings) values
        ('${ORG}', 'vendedor-consulta-inv', 'Consulta', 'Consulta', '{"crm":{"vendedor_so_consulta_cadastro":true}}'),
        ('${ORG_SEM_OPCAO}', 'vendedor-consulta-inv-2', 'Livre', 'Livre', '{}')
      on conflict (id) do nothing;
      insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
        ('${A}', '${ORG}', 'agent', now()), ('${GESTOR}', '${ORG}', 'manager', now()),
        ('${A}', '${ORG_SEM_OPCAO}', 'agent', now())
      on conflict (user_id, organization_id) do nothing;
      insert into public.contacts (id, organization_id, display_name, carteira_user_id, carteira_origem, carteira_definida_em) values
        ('${CT_DO_A}', '${ORG}', 'Do A', '${A}', 'manual', now()),
        ('${CT_SEM_DONO}', '${ORG}', 'Sem dono', null, null, null),
        ('${CT_SEM_OPCAO}', '${ORG_SEM_OPCAO}', 'Livre', null, null, null)
      on conflict (id) do nothing;
      insert into public.companies (id, organization_id, legal_name, carteira_user_id, carteira_origem, carteira_definida_em)
        values ('${EMP_DO_A}', '${ORG}', 'Empresa do A', '${A}', 'manual', now()) on conflict (id) do nothing;
      insert into public.people (id, organization_id, full_name) values ('${PESSOA}', '${ORG}', 'Decisor')
        on conflict (id) do nothing;
    `);
  });

  afterAll(() => {
    sql(`
      delete from public.company_people where organization_id in ('${ORG}', '${ORG_SEM_OPCAO}');
      delete from public.contacts where organization_id in ('${ORG}', '${ORG_SEM_OPCAO}');
      delete from public.companies where organization_id in ('${ORG}', '${ORG_SEM_OPCAO}');
      delete from public.people where organization_id in ('${ORG}', '${ORG_SEM_OPCAO}');
      delete from public.user_organizations where organization_id in ('${ORG}', '${ORG_SEM_OPCAO}');
      delete from public.organizations where id in ('${ORG}', '${ORG_SEM_OPCAO}');
    `);
  });

  it("o Atendente não edita o contato, nem o da própria carteira", () => {
    expect(editaContato(A, `update public.contacts set display_name = 'Mudei' where id = '${CT_DO_A}'`)).toBe(0);
    expect(editaContato(A, `update public.contacts set email = 'x@y.z' where id = '${CT_SEM_DONO}'`)).toBe(0);
  });

  it("o Atendente não apaga contato", () => {
    expect(writeCountAs(A, `delete from public.contacts where id = '${CT_DO_A}'`)).toBe(0);
    expect(countAs(GESTOR, `select count(*) from public.contacts where id = '${CT_DO_A}'`)).toBe(1);
  });

  it("o Gerente edita o contato", () => {
    expect(writeCountAs(GESTOR, `update public.contacts set display_name = 'Gerente mudou' where id = '${CT_SEM_DONO}'`)).toBe(1);
  });

  it("contato cadastrado pelo Atendente nasce na carteira dele", () => {
    expect(
      writeCountAs(A, `insert into public.contacts (id, organization_id, display_name) values ('${CT_NOVO}', '${ORG}', 'Novo')`),
    ).toBe(1);
    expect(lastLine(sql(`select carteira_user_id from public.contacts where id = '${CT_NOVO}';`))).toBe(A);
  });

  it("o Atendente não se põe como dono do contato sem dono; o Gerente põe", () => {
    expect(definirCarteira(A, CT_SEM_DONO, A)).toBe("negada");
    expect(definirCarteira(GESTOR, CT_SEM_DONO, A)).toBe("ok");
  });

  it("empresa: o Atendente não edita, cadastra na carteira dele e não mexe nas pessoas", () => {
    expect(writeCountAs(A, `update public.companies set trade_name = 'X' where id = '${EMP_DO_A}'`)).toBe(0);
    expect(
      writeCountAs(A, `insert into public.companies (id, organization_id, legal_name) values ('${EMP_NOVA}', '${ORG}', 'Nova do A')`),
    ).toBe(1);
    expect(lastLine(sql(`select carteira_user_id from public.companies where id = '${EMP_NOVA}';`))).toBe(A);
    expect(
      writeCountAs(
        A,
        `insert into public.company_people (organization_id, company_id, person_id) values ('${ORG}', '${EMP_DO_A}', '${PESSOA}')`,
      ),
    ).toBe(0);
    expect(writeCountAs(GESTOR, `update public.companies set trade_name = 'Y' where id = '${EMP_DO_A}'`)).toBe(1);
  });

  it("opção desligada: o Atendente edita como antes", () => {
    expect(writeCountAs(A, `update public.contacts set display_name = 'Livre mudou' where id = '${CT_SEM_OPCAO}'`)).toBe(1);
  });
});
