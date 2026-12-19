/**
 * 9900 — Dono por EMPRESA (CNPJ): os contatos seguem o dono da empresa, quem
 * entra na empresa herda, e a carteira inteira troca de vendedor numa chamada.
 *
 * ─── O que se mede, e por quê ───────────────────────────────────────────────
 *
 * 1. A SESSÃO não grava o dono da empresa: a policy de UPDATE de `companies`
 *    aceita `agent`, e sem o gatilho 42501 um Atendente se punha como dono.
 * 2. A porta cobra `manager`+ e dono qualificado (viewer/revogado não contam).
 * 3. Definir o dono da empresa passa TODOS os contatos dela — pelo
 *    `company_id` e pela pessoa em `company_people` — e o dono da empresa
 *    VENCE o dono que o contato tinha. Negócio aberto sem dono é adotado.
 * 4. Contato que passa a ser da empresa (INSERT, UPDATE de `company_id`,
 *    vínculo novo em `company_people`) herda o dono, e a herança NUNCA derruba
 *    a gravação que a disparou (dono que saiu da equipe: o contato nasce igual).
 * 5. Negócio novo do contato herdado nasce com o dono (régua da 0622).
 * 6. Filial (outro CNPJ) não herda da matriz.
 * 7. A transferência leva empresas, contatos e os negócios abertos do vendedor
 *    de origem — e não toca negócio de terceiro.
 *
 * Organização própria (namespace `cacacaca-`).
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { columnExists, lastLine, sql } from "./gov-helpers";

const ORG = "cacacaca-0000-4000-8000-000000000001";
const VEND_SP = "cacacaca-1111-4000-8000-000000000001";
const VEND_DF = "cacacaca-1111-4000-8000-000000000002";
const GESTOR = "cacacaca-1111-4000-8000-000000000003";
const SOMENTE_LEITURA = "cacacaca-1111-4000-8000-000000000004";
const SAIU = "cacacaca-1111-4000-8000-000000000005";
const TERCEIRO = "cacacaca-1111-4000-8000-000000000006";

const PIPELINE = "cacacaca-5555-4000-8000-000000000001";
const ETAPA = "cacacaca-5555-4000-8000-000000000002";

const MATRIZ = "cacacaca-2222-4000-8000-000000000001";
const FILIAL = "cacacaca-2222-4000-8000-000000000002";
const OUTRA = "cacacaca-2222-4000-8000-000000000003";

const PESSOA = "cacacaca-6666-4000-8000-000000000001";

const CONTATO_DIRETO = "cacacaca-3333-4000-8000-000000000001"; // company_id = MATRIZ
const CONTATO_DO_OUTRO = "cacacaca-3333-4000-8000-000000000002"; // company_id = MATRIZ, dono DF
const CONTATO_PELA_PESSOA = "cacacaca-3333-4000-8000-000000000003"; // person_id = PESSOA
const CONTATO_DA_FILIAL = "cacacaca-3333-4000-8000-000000000004"; // company_id = FILIAL
const CONTATO_SOLTO = "cacacaca-3333-4000-8000-000000000005"; // sem empresa

function erroDe(script: string): string {
  try {
    sql(script);
    return "";
  } catch (err) {
    return ((err as { stderr?: string }).stderr ?? "").replace(/\s+/g, " ");
  }
}

function comoSessao(userId: string, dml: string): string {
  return erroDe(`
    set role authenticated;
    select set_config('request.jwt.claims', '{"sub":"${userId}"}', false);
    ${dml};
  `);
}

function definirEmpresa(ator: string, empresa: string, dono: string | null): string {
  return erroDe(`
    set role service_role;
    select public.fn_definir_carteira_da_empresa('${ORG}', '${ator}', '${empresa}', ${dono ? `'${dono}'` : "null"}, 'manual');
  `);
}

function donoDoContato(contato: string): string {
  return lastLine(sql(`select coalesce(carteira_user_id::text, 'NULL') from public.contacts where id = '${contato}';`));
}

function donoDaEmpresa(empresa: string): string {
  return lastLine(sql(`select coalesce(carteira_user_id::text, 'NULL') from public.companies where id = '${empresa}';`));
}

function donoDoNegocio(id: string): string {
  return lastLine(sql(`select coalesce(owner_user_id::text, 'NULL') from public.crm_leads where id = '${id}';`));
}

function negocio(contato: string, dono: string | null): string {
  const id = randomUUID();
  sql(`
    insert into public.crm_leads (id, organization_id, pipeline_id, stage_id, title, contact_id, owner_user_id, owner_kind)
      values ('${id}', '${ORG}', '${PIPELINE}', '${ETAPA}', 'negocio', '${contato}',
              ${dono ? `'${dono}'` : "null"}, ${dono ? "'user'" : "null"});
  `);
  return id;
}

function zerarCarteiras(): void {
  sql(`
    update public.contacts set carteira_user_id = null, carteira_origem = null, carteira_definida_em = null
     where organization_id = '${ORG}';
    update public.companies set carteira_user_id = null, carteira_origem = null, carteira_definida_em = null
     where organization_id = '${ORG}';
    delete from public.crm_leads where organization_id = '${ORG}';
    update public.user_organizations set revoked_at = null where organization_id = '${ORG}';
  `);
}

describe("carteira da empresa (9900) — dono por CNPJ, herança e transferência", () => {
  beforeAll(() => {
    sql(`
      insert into auth.users (id, email) values
        ('${VEND_SP}', 'emp-sp@invariant.test'),
        ('${VEND_DF}', 'emp-df@invariant.test'),
        ('${GESTOR}', 'emp-m@invariant.test'),
        ('${SOMENTE_LEITURA}', 'emp-v@invariant.test'),
        ('${SAIU}', 'emp-r@invariant.test'),
        ('${TERCEIRO}', 'emp-t@invariant.test')
      on conflict (id) do nothing;
      insert into public.organizations (id, slug, legal_name, display_name)
        values ('${ORG}', 'carteira-empresa-inv', 'Carteira Empresa Invariant', 'Carteira Empresa')
        on conflict (id) do nothing;
      insert into public.user_organizations (user_id, organization_id, role, accepted_at) values
        ('${VEND_SP}', '${ORG}', 'agent', now()),
        ('${VEND_DF}', '${ORG}', 'agent', now()),
        ('${GESTOR}', '${ORG}', 'manager', now()),
        ('${SOMENTE_LEITURA}', '${ORG}', 'viewer', now()),
        ('${SAIU}', '${ORG}', 'agent', now()),
        ('${TERCEIRO}', '${ORG}', 'agent', now())
      on conflict (user_id, organization_id) do nothing;
      insert into public.companies (id, organization_id, legal_name, cnpj, normalized_cnpj) values
        ('${MATRIZ}', '${ORG}', 'Matriz Teste', '00.000.000/0001-91', '00000000000191'),
        ('${FILIAL}', '${ORG}', 'Filial Teste', '00.000.000/0002-72', '00000000000272'),
        ('${OUTRA}', '${ORG}', 'Outra Teste', null, null)
      on conflict (id) do nothing;
      insert into public.people (id, organization_id, full_name)
        values ('${PESSOA}', '${ORG}', 'Pessoa Decisora')
        on conflict (id) do nothing;
      insert into public.company_people (organization_id, company_id, person_id)
        values ('${ORG}', '${MATRIZ}', '${PESSOA}')
        on conflict (company_id, person_id) do nothing;
      insert into public.contacts (id, organization_id, display_name, company_id, person_id) values
        ('${CONTATO_DIRETO}', '${ORG}', 'Contato Direto', '${MATRIZ}', null),
        ('${CONTATO_DO_OUTRO}', '${ORG}', 'Contato Do Outro', '${MATRIZ}', null),
        ('${CONTATO_PELA_PESSOA}', '${ORG}', 'Contato Pela Pessoa', null, '${PESSOA}'),
        ('${CONTATO_DA_FILIAL}', '${ORG}', 'Contato Da Filial', '${FILIAL}', null),
        ('${CONTATO_SOLTO}', '${ORG}', 'Contato Solto', null, null)
      on conflict (id) do nothing;
      insert into public.crm_pipelines (id, organization_id, name, slug)
        values ('${PIPELINE}', '${ORG}', 'Carteira Empresa', 'carteira-empresa-inv')
        on conflict (id) do nothing;
      insert into public.crm_stages (id, organization_id, pipeline_id, name, slug, position)
        values ('${ETAPA}', '${ORG}', '${PIPELINE}', 'Novo', 'novo', 9000)
        on conflict (id) do nothing;
    `);
    zerarCarteiras();
  });

  afterAll(() => {
    sql(`
      delete from public.crm_leads where organization_id = '${ORG}';
      delete from public.conversations where organization_id = '${ORG}';
      delete from public.contacts where organization_id = '${ORG}';
      delete from public.company_people where organization_id = '${ORG}';
      delete from public.people where organization_id = '${ORG}';
      delete from public.companies where organization_id = '${ORG}';
      delete from public.crm_stages where organization_id = '${ORG}';
      delete from public.crm_pipelines where organization_id = '${ORG}';
      delete from public.user_organizations where organization_id = '${ORG}';
      delete from public.organizations where id = '${ORG}';
      delete from auth.users where id in
        ('${VEND_SP}', '${VEND_DF}', '${GESTOR}', '${SOMENTE_LEITURA}', '${SAIU}', '${TERCEIRO}');
    `);
  });

  it("a coluna existe e a SESSÃO não se dá dono de empresa", () => {
    expect(columnExists("companies", "carteira_user_id")).toBe(true);
    expect(columnExists("companies", "carteira_origem")).toBe(true);
    expect(columnExists("companies", "carteira_definida_em")).toBe(true);

    const aoAtualizar = comoSessao(
      VEND_SP,
      `update public.companies set carteira_user_id = '${VEND_SP}' where id = '${MATRIZ}'`,
    );
    expect(aoAtualizar).toContain("companies_carteira_so_pelo_servidor");

    const aoInserir = comoSessao(
      GESTOR,
      `insert into public.companies (id, organization_id, legal_name, carteira_user_id, carteira_origem, carteira_definida_em)
         values ('${randomUUID()}', '${ORG}', 'Tenta', '${GESTOR}', 'manual', now())`,
    );
    expect(aoInserir).toContain("companies_carteira_so_pelo_servidor");
    expect(donoDaEmpresa(MATRIZ)).toBe("NULL");
  });

  it("só manager+ define, e o dono tem de contar", () => {
    zerarCarteiras();
    expect(definirEmpresa(VEND_SP, MATRIZ, VEND_SP)).toContain("carteira_permissao_negada");
    expect(definirEmpresa(GESTOR, MATRIZ, SOMENTE_LEITURA)).toContain("carteira_dono_invalido");
    sql(`update public.user_organizations set revoked_at = now() where organization_id = '${ORG}' and user_id = '${SAIU}';`);
    expect(definirEmpresa(GESTOR, MATRIZ, SAIU)).toContain("carteira_dono_invalido");
    expect(donoDaEmpresa(MATRIZ)).toBe("NULL");
  });

  it("o dono da empresa passa a todos os contatos dela e vence o dono do contato", () => {
    zerarCarteiras();
    // O contato já estava com o DF; um negócio aberto sem dono espera.
    sql(`
      update public.contacts set carteira_user_id = '${VEND_DF}', carteira_origem = 'manual', carteira_definida_em = now()
       where id = '${CONTATO_DO_OUTRO}';
    `);
    const semDono = negocio(CONTATO_DIRETO, null);
    const doTerceiro = negocio(CONTATO_DIRETO, TERCEIRO);

    expect(definirEmpresa(GESTOR, MATRIZ, VEND_SP)).toBe("");

    expect(donoDaEmpresa(MATRIZ)).toBe(VEND_SP);
    expect(donoDoContato(CONTATO_DIRETO)).toBe(VEND_SP);
    expect(donoDoContato(CONTATO_DO_OUTRO)).toBe(VEND_SP);
    expect(donoDoContato(CONTATO_PELA_PESSOA)).toBe(VEND_SP);
    // Filial é outro CNPJ: não herda.
    expect(donoDoContato(CONTATO_DA_FILIAL)).toBe("NULL");
    expect(donoDoContato(CONTATO_SOLTO)).toBe("NULL");
    // Negócio sem dono é adotado; o de outro vendedor não muda.
    expect(donoDoNegocio(semDono)).toBe(VEND_SP);
    expect(donoDoNegocio(doTerceiro)).toBe(TERCEIRO);
    // E o próximo negócio do contato herdado já nasce com o dono.
    expect(donoDoNegocio(negocio(CONTATO_PELA_PESSOA, null))).toBe(VEND_SP);
  });

  it("tirar o dono da empresa não esvazia os contatos", () => {
    zerarCarteiras();
    expect(definirEmpresa(GESTOR, MATRIZ, VEND_SP)).toBe("");
    expect(definirEmpresa(GESTOR, MATRIZ, null)).toBe("");
    expect(donoDaEmpresa(MATRIZ)).toBe("NULL");
    expect(donoDoContato(CONTATO_DIRETO)).toBe(VEND_SP);
  });

  it("contato que entra na empresa herda o dono (insert, update e pela pessoa)", () => {
    zerarCarteiras();
    expect(definirEmpresa(GESTOR, OUTRA, VEND_DF)).toBe("");

    const novo = randomUUID();
    sql(`insert into public.contacts (id, organization_id, display_name, company_id)
           values ('${novo}', '${ORG}', 'Contato Novo', '${OUTRA}');`);
    expect(donoDoContato(novo)).toBe(VEND_DF);

    sql(`update public.contacts set company_id = '${OUTRA}' where id = '${CONTATO_SOLTO}';`);
    expect(donoDoContato(CONTATO_SOLTO)).toBe(VEND_DF);

    const pessoa = randomUUID();
    const contatoDaPessoa = randomUUID();
    sql(`
      insert into public.people (id, organization_id, full_name) values ('${pessoa}', '${ORG}', 'Outra Pessoa');
      insert into public.contacts (id, organization_id, display_name, person_id)
        values ('${contatoDaPessoa}', '${ORG}', 'Contato Da Outra Pessoa', '${pessoa}');
    `);
    expect(donoDoContato(contatoDaPessoa)).toBe("NULL");
    sql(`insert into public.company_people (organization_id, company_id, person_id)
           values ('${ORG}', '${OUTRA}', '${pessoa}');`);
    expect(donoDoContato(contatoDaPessoa)).toBe(VEND_DF);

    // A ordem da tela "Adicionar pessoa com contato": o vínculo nasce ANTES do
    // contato, e o contato chega só com `person_id`. Tem de herdar igual.
    const pessoaPrimeiro = randomUUID();
    const contatoDepois = randomUUID();
    sql(`
      insert into public.people (id, organization_id, full_name) values ('${pessoaPrimeiro}', '${ORG}', 'Pessoa Primeiro');
      insert into public.company_people (organization_id, company_id, person_id)
        values ('${ORG}', '${OUTRA}', '${pessoaPrimeiro}');
      insert into public.contacts (id, organization_id, display_name, person_id)
        values ('${contatoDepois}', '${ORG}', 'Contato Depois Do Vinculo', '${pessoaPrimeiro}');
    `);
    expect(donoDoContato(contatoDepois)).toBe(VEND_DF);

    // A sessão também cria contato ligado: herda sem tocar nas colunas da carteira.
    const daSessao = randomUUID();
    expect(
      comoSessao(
        GESTOR,
        `insert into public.contacts (id, organization_id, display_name, company_id)
           values ('${daSessao}', '${ORG}', 'Contato Da Sessao', '${OUTRA}')`,
      ),
    ).toBe("");
    expect(donoDoContato(daSessao)).toBe(VEND_DF);

    sql(`
      update public.contacts set company_id = null where id = '${CONTATO_SOLTO}';
      delete from public.contacts where id in ('${novo}', '${contatoDaPessoa}', '${daSessao}', '${contatoDepois}');
      delete from public.company_people where person_id in ('${pessoa}', '${pessoaPrimeiro}');
      delete from public.people where id in ('${pessoa}', '${pessoaPrimeiro}');
    `);
  });

  it("a herança nunca derruba a gravação do contato (dono da empresa saiu da equipe)", () => {
    zerarCarteiras();
    expect(definirEmpresa(GESTOR, OUTRA, VEND_DF)).toBe("");
    sql(`update public.user_organizations set revoked_at = now() where organization_id = '${ORG}' and user_id = '${VEND_DF}';`);
    const novo = randomUUID();
    expect(
      erroDe(`insert into public.contacts (id, organization_id, display_name, company_id)
                values ('${novo}', '${ORG}', 'Nasce Mesmo Assim', '${OUTRA}');`),
    ).toBe("");
    expect(donoDoContato(novo)).toBe("NULL");
    sql(`delete from public.contacts where id = '${novo}';`);
  });

  it("transferir leva empresas, contatos e os negócios abertos do vendedor — e só os dele", () => {
    zerarCarteiras();
    expect(definirEmpresa(GESTOR, MATRIZ, VEND_SP)).toBe("");
    sql(`
      update public.contacts set carteira_user_id = '${VEND_SP}', carteira_origem = 'manual', carteira_definida_em = now()
       where id = '${CONTATO_SOLTO}';
    `);
    const doSp = negocio(CONTATO_DIRETO, VEND_SP);
    const doTerceiro = negocio(CONTATO_DIRETO, TERCEIRO);
    const soltoDoSp = negocio(CONTATO_SOLTO, VEND_SP);

    expect(
      erroDe(`set role service_role; select public.fn_transferir_carteira('${ORG}', '${VEND_SP}', '${VEND_SP}', '${VEND_DF}', true);`),
    ).toContain("carteira_permissao_negada");

    const resultado = lastLine(
      sql(`set role service_role;
           select public.fn_transferir_carteira('${ORG}', '${GESTOR}', '${VEND_SP}', '${VEND_DF}', true)::text;`),
    );
    const contagem = JSON.parse(resultado) as { empresas: number; contatos: number; negocios: number };
    expect(contagem.empresas).toBe(1);
    expect(contagem.contatos).toBe(1);
    expect(contagem.negocios).toBe(2);

    expect(donoDaEmpresa(MATRIZ)).toBe(VEND_DF);
    expect(lastLine(sql(`select carteira_origem from public.companies where id = '${MATRIZ}';`))).toBe("transferencia");
    expect(donoDoContato(CONTATO_DIRETO)).toBe(VEND_DF);
    expect(donoDoContato(CONTATO_PELA_PESSOA)).toBe(VEND_DF);
    expect(donoDoContato(CONTATO_SOLTO)).toBe(VEND_DF);
    expect(donoDoNegocio(doSp)).toBe(VEND_DF);
    expect(donoDoNegocio(soltoDoSp)).toBe(VEND_DF);
    expect(donoDoNegocio(doTerceiro)).toBe(TERCEIRO);
    expect(lastLine(sql(`select count(*) from public.contacts where organization_id = '${ORG}' and carteira_user_id = '${VEND_SP}';`))).toBe("0");
  });

  it("a origem da transferência pode ter saído da equipe; o destino tem de contar", () => {
    zerarCarteiras();
    expect(definirEmpresa(GESTOR, MATRIZ, VEND_SP)).toBe("");
    sql(`update public.user_organizations set revoked_at = now() where organization_id = '${ORG}' and user_id = '${VEND_SP}';`);
    expect(
      erroDe(`set role service_role; select public.fn_transferir_carteira('${ORG}', '${GESTOR}', '${VEND_SP}', '${SOMENTE_LEITURA}', true);`),
    ).toContain("carteira_dono_invalido");
    expect(
      erroDe(`set role service_role; select public.fn_transferir_carteira('${ORG}', '${GESTOR}', '${VEND_SP}', '${VEND_DF}', true);`),
    ).toBe("");
    expect(donoDaEmpresa(MATRIZ)).toBe(VEND_DF);
  });

  it("nenhuma função nova é alcançável por anon ou authenticated", () => {
    const expostas = lastLine(
      sql(`
        select count(*)
          from pg_proc p join pg_namespace n on n.oid = p.pronamespace
         where n.nspname = 'public'
           and p.proname in ('fn_definir_carteira_da_empresa', 'fn_transferir_carteira',
                             'fn_contatos_da_empresa', 'fn_carteira_dono_qualificado',
                             'fn_contato_herda_dono_da_empresa')
           and (has_function_privilege('anon', p.oid, 'execute')
                or has_function_privilege('authenticated', p.oid, 'execute'));
      `),
    );
    expect(expostas).toBe("0");
  });
});
