/**
 * 9901 — CARTEIRA PRIVADA: no modo "Só os seus" com a opção de esconder os
 * contatos de outros vendedores, o Atendente vê e edita só a PRÓPRIA carteira de
 * contatos e de empresas, mais o que ainda não tem dono.
 *
 * ─── O que se mede ──────────────────────────────────────────────────────────
 *
 * 1. A carteira do colega esconde o contato — mesmo o que eu criei — salvo
 *    quando o negócio dele está comigo (a pré-venda atende cliente de outro).
 * 2. A empresa na carteira do colega some da leitura e não aceita UPDATE; a
 *    empresa sem dono continua visível e editável (base de prospecção).
 * 3. Ver a empresa do colega por atender um contato dela não dá a edição.
 * 4. Os vínculos de `company_people` acompanham a empresa escondida.
 * 5. Empresa criada pelo Atendente no recorte nasce na carteira dele.
 * 6. Controles: opção desligada e gestor continuam vendo a organização inteira.
 *
 * Organização própria (namespace `cbcbcbcb-`).
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { countAs, lastLine, sql, writeCountAs } from "./gov-helpers";

const ORG = "cbcbcbcb-0000-4000-8000-000000000001";
const ORG_SEM_OPCAO = "cbcbcbcb-0000-4000-8000-000000000002";
const A = "cbcbcbcb-1111-4000-8000-000000000001";
const B = "cbcbcbcb-1111-4000-8000-000000000002";
const GESTOR = "cbcbcbcb-1111-4000-8000-000000000003";

const PIPELINE = "cbcbcbcb-5555-4000-8000-000000000001";
const ETAPA = "cbcbcbcb-5555-4000-8000-000000000002";

const EMP_DO_B = "cbcbcbcb-2222-4000-8000-000000000001";
const EMP_SEM_DONO = "cbcbcbcb-2222-4000-8000-000000000002";
const EMP_DO_A = "cbcbcbcb-2222-4000-8000-000000000003";
const EMP_DO_B_ATENDIDA_POR_A = "cbcbcbcb-2222-4000-8000-000000000004";
const EMP_OUTRA_ORG = "cbcbcbcb-2222-4000-8000-000000000005";

const PESSOA_DO_B = "cbcbcbcb-6666-4000-8000-000000000001";

const CT_DO_B_CRIADO_POR_A = "cbcbcbcb-3333-4000-8000-000000000001";
const CT_DO_B_COM_NEGOCIO_DO_A = "cbcbcbcb-3333-4000-8000-000000000002";
const CT_FILA = "cbcbcbcb-3333-4000-8000-000000000003";
const CT_DO_A = "cbcbcbcb-3333-4000-8000-000000000004";
const CT_DA_EMP_ATENDIDA = "cbcbcbcb-3333-4000-8000-000000000005";
const CT_OUTRA_ORG = "cbcbcbcb-3333-4000-8000-000000000006";

const veContato = (u: string, id: string) => countAs(u, `select count(*) from public.contacts where id = '${id}'`);
const veEmpresa = (u: string, id: string) => countAs(u, `select count(*) from public.companies where id = '${id}'`);
const editaEmpresa = (u: string, id: string) =>
  writeCountAs(u, `update public.companies set trade_name = 'Editada' where id = '${id}'`);

describe("carteira privada (9901) — contatos e empresas de outros vendedores", () => {
  beforeAll(() => {
    sql(`
      insert into auth.users (id, email) values
        ('${A}', 'priv-a@invariant.test'), ('${B}', 'priv-b@invariant.test'), ('${GESTOR}', 'priv-m@invariant.test')
      on conflict (id) do nothing;
      insert into public.organizations (id, slug, legal_name, display_name, settings) values
        ('${ORG}', 'carteira-privada-inv', 'Carteira Privada', 'Carteira Privada',
         '{"visibility_mode":"own","crm":{"esconder_contatos_de_outros_vendedores":true}}'),
        ('${ORG_SEM_OPCAO}', 'carteira-privada-inv-2', 'Carteira Aberta', 'Carteira Aberta',
         '{"visibility_mode":"own"}')
      on conflict (id) do nothing;
      insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
        ('${A}', '${ORG}', 'agent', now()), ('${B}', '${ORG}', 'agent', now()), ('${GESTOR}', '${ORG}', 'manager', now()),
        ('${A}', '${ORG_SEM_OPCAO}', 'agent', now()), ('${B}', '${ORG_SEM_OPCAO}', 'agent', now())
      on conflict (user_id, organization_id) do nothing;
      insert into public.crm_pipelines (id, organization_id, name, slug)
        values ('${PIPELINE}', '${ORG}', 'Privada', 'privada-inv') on conflict (id) do nothing;
      insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position)
        values ('${ETAPA}', '${ORG}', '${PIPELINE}', 'Novo', 'novo', 9000) on conflict (id) do nothing;

      insert into public.companies (id, organization_id, legal_name, carteira_user_id, carteira_origem, carteira_definida_em) values
        ('${EMP_DO_B}', '${ORG}', 'Empresa do B', '${B}', 'manual', now()),
        ('${EMP_SEM_DONO}', '${ORG}', 'Empresa sem dono', null, null, null),
        ('${EMP_DO_A}', '${ORG}', 'Empresa do A', '${A}', 'manual', now()),
        ('${EMP_DO_B_ATENDIDA_POR_A}', '${ORG}', 'Empresa do B atendida por A', '${B}', 'manual', now()),
        ('${EMP_OUTRA_ORG}', '${ORG_SEM_OPCAO}', 'Empresa do B sem opção', '${B}', 'manual', now())
      on conflict (id) do nothing;
      insert into public.people (id, organization_id, full_name) values ('${PESSOA_DO_B}', '${ORG}', 'Decisor do B')
        on conflict (id) do nothing;
      insert into public.company_people (organization_id, company_id, person_id) values ('${ORG}', '${EMP_DO_B}', '${PESSOA_DO_B}')
        on conflict (company_id, person_id) do nothing;

      insert into public.contacts (id, organization_id, display_name, created_by_user_id, company_id) values
        ('${CT_DO_B_CRIADO_POR_A}', '${ORG}', 'Do B criado por A', '${A}', null),
        ('${CT_DO_B_COM_NEGOCIO_DO_A}', '${ORG}', 'Do B com negocio do A', null, null),
        ('${CT_FILA}', '${ORG}', 'Fila', null, null),
        ('${CT_DO_A}', '${ORG}', 'Do A', null, null),
        ('${CT_DA_EMP_ATENDIDA}', '${ORG}', 'Da empresa atendida', null, '${EMP_DO_B_ATENDIDA_POR_A}'),
        ('${CT_OUTRA_ORG}', '${ORG_SEM_OPCAO}', 'Do B sem opção', null, null)
      on conflict (id) do nothing;
      update public.contacts set carteira_user_id = '${B}', carteira_origem = 'manual', carteira_definida_em = now()
       where id in ('${CT_DO_B_CRIADO_POR_A}', '${CT_DO_B_COM_NEGOCIO_DO_A}', '${CT_DA_EMP_ATENDIDA}', '${CT_OUTRA_ORG}');
      update public.contacts set carteira_user_id = '${A}', carteira_origem = 'manual', carteira_definida_em = now()
       where id = '${CT_DO_A}';
      insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id, owner_user_id, owner_kind) values
        ('${randomUUID()}', '${ORG}', '${PIPELINE}', '${ETAPA}', 'negocio do A', '${CT_DO_B_COM_NEGOCIO_DO_A}', '${A}', 'user'),
        ('${randomUUID()}', '${ORG}', '${PIPELINE}', '${ETAPA}', 'negocio do A', '${CT_DA_EMP_ATENDIDA}', '${A}', 'user');
    `);
  });

  afterAll(() => {
    sql(`
      delete from public.crm_leads where organization_id in ('${ORG}', '${ORG_SEM_OPCAO}');
      delete from public.contacts where organization_id in ('${ORG}', '${ORG_SEM_OPCAO}');
      delete from public.company_people where organization_id in ('${ORG}', '${ORG_SEM_OPCAO}');
      delete from public.people where organization_id in ('${ORG}', '${ORG_SEM_OPCAO}');
      delete from public.companies where organization_id in ('${ORG}', '${ORG_SEM_OPCAO}');
      delete from public.crm_stages where organization_id = '${ORG}';
      delete from public.crm_pipelines where organization_id = '${ORG}';
      delete from public.user_organizations where organization_id in ('${ORG}', '${ORG_SEM_OPCAO}');
      delete from public.organizations where id in ('${ORG}', '${ORG_SEM_OPCAO}');
      delete from auth.users where id in ('${A}', '${B}', '${GESTOR}');
    `);
  });

  it("⭐ contato na carteira do colega fica fora, mesmo o que eu criei", () => {
    expect(veContato(A, CT_DO_B_CRIADO_POR_A)).toBe(0);
    expect(veContato(B, CT_DO_B_CRIADO_POR_A)).toBe(1);
  });

  it("o contato do colega com negócio meu continua visível (pré-venda atende cliente de outro)", () => {
    expect(veContato(A, CT_DO_B_COM_NEGOCIO_DO_A)).toBe(1);
  });

  it("a minha carteira e a fila sem dono continuam visíveis", () => {
    expect(veContato(A, CT_DO_A)).toBe(1);
    expect(veContato(A, CT_FILA)).toBe(1);
    expect(veContato(B, CT_DO_A)).toBe(0);
  });

  it("contato escondido também não se edita", () => {
    expect(
      writeCountAs(A, `update public.contacts set display_name = 'Editado' where id = '${CT_DO_B_CRIADO_POR_A}'`),
    ).toBe(0);
  });

  it("⭐ empresa do colega some da leitura e não aceita edição", () => {
    expect(veEmpresa(A, EMP_DO_B)).toBe(0);
    expect(editaEmpresa(A, EMP_DO_B)).toBe(0);
    expect(veEmpresa(B, EMP_DO_B)).toBe(1);
    expect(editaEmpresa(B, EMP_DO_B)).toBe(1);
  });

  it("empresa sem dono e a minha continuam visíveis e editáveis", () => {
    expect(veEmpresa(A, EMP_SEM_DONO)).toBe(1);
    expect(editaEmpresa(A, EMP_SEM_DONO)).toBe(1);
    expect(veEmpresa(A, EMP_DO_A)).toBe(1);
    expect(editaEmpresa(A, EMP_DO_A)).toBe(1);
  });

  it("ver a empresa do colega por atender um contato dela NÃO dá a edição", () => {
    expect(veEmpresa(A, EMP_DO_B_ATENDIDA_POR_A)).toBe(1);
    expect(editaEmpresa(A, EMP_DO_B_ATENDIDA_POR_A)).toBe(0);
  });

  it("os vínculos da empresa escondida somem e não se cria vínculo nela", () => {
    expect(countAs(A, `select count(*) from public.company_people where company_id = '${EMP_DO_B}'`)).toBe(0);
    expect(countAs(B, `select count(*) from public.company_people where company_id = '${EMP_DO_B}'`)).toBe(1);
    // A recusa pode vir da RLS ou da guarda do vínculo (para quem não enxerga a
    // empresa, ela "não existe"): os dois caminhos barram a gravação.
    let gravou = 0;
    try {
      gravou = writeCountAs(
        A,
        `insert into public.company_people (organization_id, company_id, person_id) values ('${ORG}', '${EMP_DO_B}', '${PESSOA_DO_B}') on conflict do nothing`,
      );
    } catch (err) {
      expect(((err as { stderr?: string }).stderr ?? "")).toContain("company_id inexistente");
    }
    expect(gravou).toBe(0);
  });

  it("empresa criada pelo Atendente no recorte nasce na carteira dele", () => {
    const nova = randomUUID();
    expect(
      writeCountAs(A, `insert into public.companies (id, organization_id, legal_name) values ('${nova}', '${ORG}', 'Nova do A')`),
    ).toBe(1);
    expect(lastLine(sql(`select carteira_user_id from public.companies where id = '${nova}';`))).toBe(A);
    expect(veEmpresa(B, nova)).toBe(0);
  });

  it("controle: gestor vê a organização inteira", () => {
    expect(countAs(GESTOR, `select count(*) from public.companies where organization_id = '${ORG}'`)).toBeGreaterThanOrEqual(4);
    expect(veContato(GESTOR, CT_DO_B_CRIADO_POR_A)).toBe(1);
  });

  it("controle: com a opção desligada, contato e empresa do colega continuam abertos", () => {
    expect(veContato(A, CT_OUTRA_ORG)).toBe(1);
    expect(veEmpresa(A, EMP_OUTRA_ORG)).toBe(1);
    const nova = randomUUID();
    sql(`insert into public.companies (id, organization_id, legal_name) values ('${nova}', '${ORG_SEM_OPCAO}', 'Sem recorte');`);
    expect(lastLine(sql(`select coalesce(carteira_user_id::text, 'NULL') from public.companies where id = '${nova}';`))).toBe("NULL");
  });
});
