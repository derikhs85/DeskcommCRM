-- manifest: **A empresa (CNPJ) ganha um vendedor dono, e os contatos dela seguem o dono da empresa.** Até aqui o dono só existia na PESSOA (`contacts.carteira_user_id`, 0622): numa venda B2B o cliente é a empresa, e cada comprador, gerente ou telefone novo da mesma empresa nascia sem dono ou com o dono errado. Aqui: (A) `companies.carteira_user_id`/`carteira_origem`/`carteira_definida_em`, com o mesmo vocabulário e a mesma coerência de uma via só da 0622, e fora do que a sessão grava (gatilho 42501); (B) `fn_definir_carteira_da_empresa` (DEFINER, só service_role, ator `manager`+) grava a empresa e passa CADA contato ligado a ela — por `contacts.company_id` ou pela pessoa em `company_people` — pela porta única `fn_definir_carteira_do_cliente`, que já leva os negócios sem dono e as conversas abertas (o dono da empresa vence o dono do contato); (C) contato que passa a ser da empresa (INSERT/UPDATE de `company_id` ou de `person_id` de pessoa já ligada, vínculo novo em `company_people`) herda o dono, pela mesma porta, com origem `automacao` e sem nunca derrubar a gravação que o disparou; (D) `fn_transferir_carteira` passa empresas, contatos e negócios abertos de um vendedor para outro numa chamada (férias, recesso, desligamento). Sem backfill: empresa sem dono é o comportamento de hoje. Filial não herda da matriz (decisão da Matisa: cada CNPJ com o seu dono).
-- 9900: dono por empresa (companies.carteira_*), contatos seguem a empresa e transferência de carteira em lote
--
-- ─── Por que a propagação passa pela porta do CONTATO ───────────────────────
--
-- A `fn_definir_carteira_do_cliente` é a única porta de escrita da carteira e
-- já faz, na mesma transação, o que a troca de dono exige: valida o dono, adota
-- os negócios abertos SEM dono e passa as conversas abertas pela
-- `fn_conversation_assign` (número do vendedor, linha do tempo). Reescrever esse
-- corpo aqui criaria uma segunda régua que divergiria na próxima mudança dela.
-- Por isso esta migration NÃO redefine a função do contato: chama.
--
-- Consequência aceita: o contato que herda da empresa grava a origem da porta
-- (`manual` quando um gerente define a empresa, `importacao` na importação,
-- `automacao` na herança automática). A origem da EMPRESA fica em
-- `companies.carteira_origem`, e a auditoria da rota registra a propagação.
--
-- ─── O que NÃO muda ─────────────────────────────────────────────────────────
--
-- • Negócio que já tem dono não é tirado por herança (régua da 0622). Só a
--   transferência explícita (D) leva os negócios abertos do vendedor de origem.
-- • Contato anonimizado ou fundido em outro não recebe dono.
-- • Tirar o dono da empresa (p_dono null) NÃO esvazia os contatos: cada um
--   continua com o dono que tinha, e o gerente decide contato a contato.
-- • Filial não herda da matriz: cada CNPJ tem o seu dono.

-- ─── (A) dono por empresa ───────────────────────────────────────────────────

alter table public.companies
  add column if not exists carteira_user_id uuid
    references auth.users (id) on delete set null,
  add column if not exists carteira_origem text,
  add column if not exists carteira_definida_em timestamptz;

alter table public.companies
  drop constraint if exists companies_carteira_origem_vocabulario;
alter table public.companies
  add constraint companies_carteira_origem_vocabulario
  check (carteira_origem is null
         or carteira_origem in ('manual', 'importacao', 'transferencia'));

alter table public.companies
  drop constraint if exists companies_carteira_trio_coerente;
alter table public.companies
  add constraint companies_carteira_trio_coerente
  check (
    -- Uma via só, como na 0622: o `on delete set null` do FK zera só o dono.
    carteira_user_id is null
    or (carteira_origem is not null and carteira_definida_em is not null)
  );

create index if not exists idx_companies_org_carteira
  on public.companies (organization_id, carteira_user_id)
  where carteira_user_id is not null;

create index if not exists idx_contacts_org_carteira
  on public.contacts (organization_id, carteira_user_id)
  where carteira_user_id is not null;

-- ─── (A) a coluna fica fora do que a sessão grava ───────────────────────────

create or replace function public.fn_companies_carteira_so_pelo_servidor()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  -- A policy de UPDATE de `companies` aceita `agent`: sem esta guarda, um
  -- Atendente se punha como dono da empresa pela REST (o defeito da 0622).
  if current_user not in ('authenticated', 'anon') then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.carteira_user_id is not null
       or new.carteira_origem is not null
       or new.carteira_definida_em is not null then
      raise exception 'companies_carteira_so_pelo_servidor'
        using errcode = '42501',
              detail = 'O dono da empresa é gravado por fn_definir_carteira_da_empresa, nunca pela sessão.';
    end if;
    return new;
  end if;
  if new.carteira_user_id is distinct from old.carteira_user_id
     or new.carteira_origem is distinct from old.carteira_origem
     or new.carteira_definida_em is distinct from old.carteira_definida_em then
    raise exception 'companies_carteira_so_pelo_servidor'
      using errcode = '42501',
            detail = 'O dono da empresa é gravado por fn_definir_carteira_da_empresa, nunca pela sessão.';
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_companies_carteira_so_pelo_servidor() from public, anon, authenticated;

drop trigger if exists trg_companies_carteira_so_pelo_servidor on public.companies;
create trigger trg_companies_carteira_so_pelo_servidor
  before insert or update on public.companies
  for each row execute function public.fn_companies_carteira_so_pelo_servidor();

-- ─── régua compartilhada: o dono conta? ─────────────────────────────────────

create or replace function public.fn_carteira_dono_qualificado(p_org uuid, p_dono uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  -- A MESMA régua da 0622: membro aceito, não revogado, papel de trabalho.
  select exists (
    select 1
      from public.user_organizations uo
     where uo.user_id = p_dono
       and uo.organization_id = p_org
       and uo.accepted_at is not null
       and uo.revoked_at is null
       and uo.role in ('agent', 'manager', 'admin')
  );
$$;

revoke execute on function public.fn_carteira_dono_qualificado(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_carteira_dono_qualificado(uuid, uuid) to service_role;

-- ─── os contatos de uma empresa ─────────────────────────────────────────────

create or replace function public.fn_contatos_da_empresa(p_org uuid, p_company uuid)
returns setof uuid
language sql
stable
security definer
set search_path = ''
as $$
  -- Dois caminhos ligam o número à empresa: direto (`contacts.company_id`) e
  -- pela pessoa decisora (`company_people` → `contacts.person_id`). Os dois
  -- contam. Anonimizado e fundido ficam de fora.
  select c.id
    from public.contacts c
   where c.organization_id = p_org
     and coalesce(c.is_anonymized, false) = false
     and c.is_merged_into is null
     and (
       c.company_id = p_company
       or exists (
            select 1
              from public.company_people cp
             where cp.organization_id = p_org
               and cp.company_id = p_company
               and cp.person_id = c.person_id
          )
     );
$$;

revoke execute on function public.fn_contatos_da_empresa(uuid, uuid) from public, anon, authenticated;
grant execute on function public.fn_contatos_da_empresa(uuid, uuid) to service_role;

-- ─── (B) a única porta de escrita do dono da empresa ────────────────────────

create or replace function public.fn_definir_carteira_da_empresa(
  p_org uuid,
  p_actor uuid,
  p_company uuid,
  p_dono uuid,
  p_origem text default 'manual'
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_papel text;
  v_empresa_org uuid;
  v_origem text := coalesce(p_origem, 'manual');
  v_origem_contato text;
  v_contato uuid;
  v_passados integer := 0;
begin
  if p_actor is null then
    raise exception 'carteira_sem_ator' using errcode = '42501';
  end if;
  if p_org is null or p_company is null then
    raise exception 'carteira_parametro_invalido' using errcode = '22023';
  end if;
  if v_origem not in ('manual', 'importacao', 'transferencia') then
    raise exception 'carteira_origem_invalida' using errcode = '22023';
  end if;

  -- Quem muda: `manager`+. Dono da empresa tira o cliente de quem estiver com
  -- ele nos contatos — é exatamente a ação que a 9077 reserva ao gerente.
  select uo.role into v_papel
    from public.user_organizations uo
   where uo.user_id = p_actor
     and uo.organization_id = p_org
     and uo.accepted_at is not null
     and uo.revoked_at is null;
  if v_papel is null or v_papel not in ('manager', 'admin') then
    raise exception 'carteira_permissao_negada'
      using errcode = '42501',
            detail = 'Só manager e admin definem o dono da empresa.';
  end if;

  select co.organization_id into v_empresa_org
    from public.companies co
   where co.id = p_company;
  if v_empresa_org is null then
    raise exception 'carteira_empresa_nao_encontrada' using errcode = '22023';
  end if;
  if v_empresa_org <> p_org then
    raise exception 'carteira_empresa_de_outra_organizacao' using errcode = '42501';
  end if;

  if p_dono is not null and not public.fn_carteira_dono_qualificado(p_org, p_dono) then
    raise exception 'carteira_dono_invalido'
      using errcode = '22023',
            detail = 'O dono precisa ser membro ativo da mesma organização com papel agent, manager ou admin.';
  end if;

  update public.companies
     set carteira_user_id = p_dono,
         carteira_origem = case when p_dono is null then null else v_origem end,
         carteira_definida_em = case when p_dono is null then null else now() end,
         updated_at = now()
   where id = p_company
     and organization_id = p_org;

  if p_dono is null then
    return 0;
  end if;

  -- O dono da empresa VENCE o dono do contato (decisão da Matisa). Cada contato
  -- passa pela porta única, que leva negócios sem dono e conversas abertas.
  v_origem_contato := case when v_origem = 'importacao' then 'importacao' else 'manual' end;
  for v_contato in
    select x.id
      from public.fn_contatos_da_empresa(p_org, p_company) as x(id)
      join public.contacts c on c.id = x.id
     where c.carteira_user_id is distinct from p_dono
     order by x.id
  loop
    perform public.fn_definir_carteira_do_cliente(p_org, p_actor, v_contato, p_dono, v_origem_contato);
    v_passados := v_passados + 1;
  end loop;

  return v_passados;
end;
$$;

revoke execute on function public.fn_definir_carteira_da_empresa(uuid, uuid, uuid, uuid, text)
  from public, anon, authenticated;
grant execute on function public.fn_definir_carteira_da_empresa(uuid, uuid, uuid, uuid, text)
  to service_role;

-- ─── (C) contato que passa a ser da empresa herda o dono ────────────────────

create or replace function public.fn_contato_herda_dono_da_empresa(p_org uuid, p_contact uuid, p_company uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_dono uuid;
  v_atual uuid;
begin
  select co.carteira_user_id into v_dono
    from public.companies co
   where co.id = p_company
     and co.organization_id = p_org;
  if v_dono is null or not public.fn_carteira_dono_qualificado(p_org, v_dono) then
    return;
  end if;

  select c.carteira_user_id into v_atual
    from public.contacts c
   where c.id = p_contact
     and c.organization_id = p_org
     and coalesce(c.is_anonymized, false) = false
     and c.is_merged_into is null;
  if not found or v_atual is not distinct from v_dono then
    return;
  end if;

  -- Sem ator humano: a porta aceita o SISTEMA só com a origem `automacao`.
  -- A herança nunca derruba a gravação que a disparou (o contato nasce do
  -- WhatsApp, da importação, da prospecção): falhou, avisa e segue.
  begin
    perform public.fn_definir_carteira_do_cliente(p_org, null, p_contact, v_dono, 'automacao');
  exception when others then
    raise warning 'carteira_da_empresa_nao_herdada contato=% empresa=%: %', p_contact, p_company, sqlerrm;
  end;
end;
$$;

revoke execute on function public.fn_contato_herda_dono_da_empresa(uuid, uuid, uuid)
  from public, anon, authenticated;
grant execute on function public.fn_contato_herda_dono_da_empresa(uuid, uuid, uuid) to service_role;

create or replace function public.fn_contacts_herda_dono_da_empresa()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_empresa uuid;
begin
  if tg_op = 'UPDATE'
     and new.company_id is not distinct from old.company_id
     and new.person_id is not distinct from old.person_id then
    return null;
  end if;
  -- O vínculo direto vence. Sem ele, vale a empresa da PESSOA: a tela
  -- "Adicionar pessoa com contato" grava o vínculo em `company_people` ANTES
  -- de criar o contato, então o gatilho de `company_people` não o alcança.
  -- Pessoa em mais de uma empresa com dono: a principal, depois a mais recente.
  v_empresa := new.company_id;
  if v_empresa is null and new.person_id is not null then
    select cp.company_id into v_empresa
      from public.company_people cp
      join public.companies co on co.id = cp.company_id
     where cp.organization_id = new.organization_id
       and cp.person_id = new.person_id
       and co.carteira_user_id is not null
     order by cp.is_primary desc, cp.created_at desc
     limit 1;
  end if;
  if v_empresa is null then
    return null;
  end if;
  perform public.fn_contato_herda_dono_da_empresa(new.organization_id, new.id, v_empresa);
  return null;
end;
$$;

revoke execute on function public.fn_contacts_herda_dono_da_empresa() from public, anon, authenticated;

-- AFTER e só nas colunas do vínculo: a porta do contato grava as colunas da
-- carteira, não `company_id`/`person_id`, então este gatilho não dispara a si mesmo.
drop trigger if exists trg_contacts_herda_dono_da_empresa on public.contacts;
create trigger trg_contacts_herda_dono_da_empresa
  after insert or update of company_id, person_id on public.contacts
  for each row execute function public.fn_contacts_herda_dono_da_empresa();

create or replace function public.fn_company_people_herda_dono_da_empresa()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_contato uuid;
begin
  if tg_op = 'UPDATE'
     and new.company_id is not distinct from old.company_id
     and new.person_id is not distinct from old.person_id then
    return null;
  end if;
  for v_contato in
    select c.id
      from public.contacts c
     where c.organization_id = new.organization_id
       and c.person_id = new.person_id
     order by c.id
  loop
    perform public.fn_contato_herda_dono_da_empresa(new.organization_id, v_contato, new.company_id);
  end loop;
  return null;
end;
$$;

revoke execute on function public.fn_company_people_herda_dono_da_empresa() from public, anon, authenticated;

drop trigger if exists trg_company_people_herda_dono_da_empresa on public.company_people;
create trigger trg_company_people_herda_dono_da_empresa
  after insert or update of company_id, person_id on public.company_people
  for each row execute function public.fn_company_people_herda_dono_da_empresa();

-- ─── (D) transferir a carteira inteira de um vendedor para outro ────────────

create or replace function public.fn_transferir_carteira(
  p_org uuid,
  p_actor uuid,
  p_de uuid,
  p_para uuid,
  p_levar_negocios boolean default true
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_papel text;
  v_empresa uuid;
  v_contato uuid;
  v_empresas integer := 0;
  v_contatos integer := 0;
  v_negocios integer := 0;
begin
  if p_actor is null then
    raise exception 'carteira_sem_ator' using errcode = '42501';
  end if;
  if p_org is null or p_de is null or p_para is null then
    raise exception 'carteira_parametro_invalido' using errcode = '22023';
  end if;
  if p_de = p_para then
    raise exception 'carteira_transferencia_mesmo_vendedor' using errcode = '22023';
  end if;

  select uo.role into v_papel
    from public.user_organizations uo
   where uo.user_id = p_actor
     and uo.organization_id = p_org
     and uo.accepted_at is not null
     and uo.revoked_at is null;
  if v_papel is null or v_papel not in ('manager', 'admin') then
    raise exception 'carteira_permissao_negada'
      using errcode = '42501',
            detail = 'Só manager e admin transferem a carteira de um vendedor.';
  end if;

  -- O destino tem de contar; a ORIGEM não precisa (o caso comum é o vendedor
  -- que já saiu da equipe e deixou a carteira para trás).
  if not public.fn_carteira_dono_qualificado(p_org, p_para) then
    raise exception 'carteira_dono_invalido'
      using errcode = '22023',
            detail = 'O destino precisa ser membro ativo da mesma organização com papel agent, manager ou admin.';
  end if;

  -- 1. As empresas (cada uma leva os seus contatos).
  for v_empresa in
    select co.id
      from public.companies co
     where co.organization_id = p_org
       and co.carteira_user_id = p_de
     order by co.id
  loop
    perform public.fn_definir_carteira_da_empresa(p_org, p_actor, v_empresa, p_para, 'transferencia');
    v_empresas := v_empresas + 1;
  end loop;

  -- 2. Os contatos que ainda estão com a origem (sem empresa, ou de empresa
  --    sem dono). Guarda quem foi tocado para os negócios do passo 3.
  for v_contato in
    select c.id
      from public.contacts c
     where c.organization_id = p_org
       and c.carteira_user_id = p_de
       and coalesce(c.is_anonymized, false) = false
       and c.is_merged_into is null
     order by c.id
  loop
    perform public.fn_definir_carteira_do_cliente(p_org, p_actor, v_contato, p_para, 'manual');
    v_contatos := v_contatos + 1;
  end loop;

  -- 3. Os negócios ABERTOS que estão no nome da origem, dos clientes que agora
  --    são do destino. Negócio de outro vendedor não é tocado.
  if p_levar_negocios then
    with movidos as (
      update public.crm_leads l
         set owner_user_id = p_para,
             owner_kind = 'user',
             assigned_at = now()
       where l.organization_id = p_org
         and l.status = 'open'
         and l.owner_user_id = p_de
         and l.contact_id in (
               select c.id from public.contacts c
                where c.organization_id = p_org
                  and c.carteira_user_id = p_para
             )
      returning l.id
    )
    select count(*) into v_negocios from movidos;
  end if;

  return jsonb_build_object(
    'empresas', v_empresas,
    'contatos', v_contatos,
    'negocios', v_negocios
  );
end;
$$;

revoke execute on function public.fn_transferir_carteira(uuid, uuid, uuid, uuid, boolean)
  from public, anon, authenticated;
grant execute on function public.fn_transferir_carteira(uuid, uuid, uuid, uuid, boolean)
  to service_role;

notify pgrst, 'reload schema';
