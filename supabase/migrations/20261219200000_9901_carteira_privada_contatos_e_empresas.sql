-- manifest: **Com "Só os seus" e a opção "esconder os contatos de outros vendedores" ligada, o Atendente passa a ver e editar só a PRÓPRIA carteira de contatos e de empresas, mais o que ainda não tem dono.** A 9696 decidia a visibilidade do contato só pelo dono do negócio, pela conversa atribuída e pelo criador da ficha — sem olhar `contacts.carteira_user_id` (0622) —, então o cliente na carteira do colega, sem negócio nem conversa, continuava visível, e o criador seguia vendo a ficha que já tinha passado para outro. Empresas eram sempre abertas a toda a organização, para ler e para editar. Aqui: (A) `fn_contact_visivel_para_o_atendente` (DEFINER, mesma conferência de organização da 0149) soma a carteira à régua da 9696 — a carteira do outro esconde a ficha, salvo quando o negócio ou a conversa dela está com quem pergunta (é o caso da pré-venda que recebe a conversa do cliente de outro vendedor); (B) a leitura de `companies` passa a esconder, no mesmo recorte, a empresa na carteira de outro vendedor, e a escrita (UPDATE) segue a mesma régua; (C) os vínculos de `company_people` acompanham a visibilidade da empresa; (D) com o recorte ligado, a empresa que o Atendente cria nasce na carteira dele. Desligada a opção, ou fora do modo "Só os seus", nada muda: `viewer`, `manager` e `admin` continuam vendo a organização inteira.
-- 9901: carteira privada — contatos e empresas de outros vendedores ficam fora da leitura e da escrita do Atendente
--
-- ─── O recorte é o MESMO da 9696 ────────────────────────────────────────────
--
-- `fn_contact_scope()` já resolve, uma vez por consulta, se a organização está
-- no recorte: papel `agent` E `visibility_mode = 'own'` E a chave
-- `settings.crm.esconder_contatos_de_outros_vendedores = true`. Esta migration
-- reaproveita essa resposta para contatos E empresas — uma chave só, um lugar
-- só para ligar: a carteira de um vendedor não pode ficar escondida pela metade.
--
-- ─── O que "sem dono" quer dizer aqui ───────────────────────────────────────
--
-- Contato sem carteira continua na régua da 9696 (visível como fila quando
-- ninguém o criou nem o atende). Empresa sem carteira continua visível: é a
-- base de prospecção, de onde o vendedor puxa empresa nova para si.
--
-- ─── Por que a leitura de empresa olha os contatos por função DEFINER ───────
--
-- A empresa do colega aparece para quem atende um contato dela (a conversa ou o
-- negócio estão com ele): sem isto a pré-venda abre a conversa e não vê de que
-- empresa o cliente é. A pergunta cruza `contacts`, `crm_leads` e
-- `conversations`; feita na policy, passaria pela RLS de cada uma a cada linha.
-- Na função DEFINER, só no ramo do recorte e só para empresa com dono alheio.

-- ─── (A) contato: a carteira entra na régua ─────────────────────────────────

-- O recorte, repetido aqui IDÊNTICO ao da 9696 para a leitura de contatos e a
-- função que ela consulta continuarem no mesmo arquivo (é o par que a tela de
-- Atendimento descreve). Nada muda no corpo.
create or replace function public.fn_contact_scope()
returns table (organization_id uuid, org_wide_read boolean)
language sql stable security definer
set search_path = public
as $$
  select o.organization_id,
         public.fn_user_role_in_org(o.organization_id) in ('viewer','manager','admin')
           or not (
             coalesce((select z.settings->>'visibility_mode' from public.organizations z
                        where z.id = o.organization_id), 'own_and_unassigned') = 'own'
             and coalesce((select z.settings->'crm'->>'esconder_contatos_de_outros_vendedores' from public.organizations z
                            where z.id = o.organization_id), 'false') = 'true'
           )
  from public.fn_user_org_ids() as o(organization_id);
$$;

revoke all on function public.fn_contact_scope() from public, anon;
grant execute on function public.fn_contact_scope() to authenticated, service_role;


create or replace function public.fn_contact_visivel_para_o_atendente(
  p_organization_id uuid,
  p_contact_id uuid,
  p_created_by_user_id uuid,
  p_carteira_user_id uuid
)
returns boolean
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_eu uuid := (select auth.uid());
begin
  if not exists (
    select 1 from public.fn_user_org_ids() o where o = p_organization_id
  ) then
    raise exception 'caller_not_authorized_for_org';
  end if;

  -- O cliente da minha carteira: sempre.
  if p_carteira_user_id is not null and p_carteira_user_id = v_eu then
    return true;
  end if;

  -- O negócio ou a conversa estão comigo: vejo a ficha, de quem for a carteira.
  if exists (
       select 1 from public.crm_leads l
        where l.organization_id = p_organization_id
          and l.contact_id = p_contact_id
          and l.owner_user_id = v_eu
     )
     or exists (
       select 1 from public.conversations c
        where c.organization_id = p_organization_id
          and c.contact_id = p_contact_id
          and c.assigned_to_user_id = v_eu
     ) then
    return true;
  end if;

  -- Na carteira de OUTRO vendedor: fora, mesmo que eu tenha criado a ficha.
  if p_carteira_user_id is not null then
    return false;
  end if;

  -- Sem carteira: a régua da 9696 — quem criou vê; sem criador e sem ninguém
  -- atendendo, é fila e todos veem.
  if p_created_by_user_id is not null then
    return p_created_by_user_id = v_eu;
  end if;
  return not exists (
           select 1 from public.crm_leads l
            where l.organization_id = p_organization_id
              and l.contact_id = p_contact_id
              and l.owner_user_id is not null
         )
     and not exists (
           select 1 from public.conversations c
            where c.organization_id = p_organization_id
              and c.contact_id = p_contact_id
              and c.assigned_to_user_id is not null
         );
end;
$$;

revoke all on function public.fn_contact_visivel_para_o_atendente(uuid, uuid, uuid, uuid) from public, anon;
grant execute on function public.fn_contact_visivel_para_o_atendente(uuid, uuid, uuid, uuid) to authenticated, service_role;

drop policy if exists tenant_isolation_contacts_read on public.contacts;
create policy tenant_isolation_contacts_read on public.contacts
  for select using (
    -- 1. plataforma.
    (select public.fn_is_platform_admin())
    -- 2. papel amplo, modo não estrito ou opção desligada: a organização toda.
    or organization_id in (select s.organization_id from public.fn_contact_scope() s where s.org_wide_read)
    -- 3. o recorte: `agent` em "Só os seus" com a opção ligada — a régua por
    --    contato, com a carteira (9901). Chamada só quando `org_wide_read` é falso.
    or (
      organization_id in (select s.organization_id from public.fn_contact_scope() s where not s.org_wide_read)
      and public.fn_contact_visivel_para_o_atendente(organization_id, id, created_by_user_id, carteira_user_id)
    )
  );

-- ─── (B) empresa: a carteira de outro vendedor fica fora ────────────────────

create or replace function public.fn_empresa_atendida_por_mim(
  p_organization_id uuid,
  p_company_id uuid
)
returns boolean
language plpgsql stable security definer
set search_path = public
as $$
declare
  v_eu uuid := (select auth.uid());
begin
  if not exists (
    select 1 from public.fn_user_org_ids() o where o = p_organization_id
  ) then
    raise exception 'caller_not_authorized_for_org';
  end if;
  -- Algum contato da empresa (direto ou pela pessoa decisora) tem negócio ou
  -- conversa comigo.
  return exists (
    select 1
      from public.contacts ct
     where ct.organization_id = p_organization_id
       and (
         ct.company_id = p_company_id
         or exists (
              select 1 from public.company_people cp
               where cp.organization_id = p_organization_id
                 and cp.company_id = p_company_id
                 and cp.person_id = ct.person_id
            )
       )
       and (
         exists (
           select 1 from public.crm_leads l
            where l.organization_id = p_organization_id
              and l.contact_id = ct.id
              and l.owner_user_id = v_eu
         )
         or exists (
           select 1 from public.conversations c
            where c.organization_id = p_organization_id
              and c.contact_id = ct.id
              and c.assigned_to_user_id = v_eu
         )
       )
  );
end;
$$;

revoke all on function public.fn_empresa_atendida_por_mim(uuid, uuid) from public, anon;
grant execute on function public.fn_empresa_atendida_por_mim(uuid, uuid) to authenticated, service_role;

drop policy if exists companies_select on public.companies;
create policy companies_select on public.companies
  for select using (
    organization_id in (select s.organization_id from public.fn_contact_scope() s where s.org_wide_read)
    or (
      organization_id in (select s.organization_id from public.fn_contact_scope() s where not s.org_wide_read)
      and (
        carteira_user_id is null
        or carteira_user_id = (select auth.uid())
        or public.fn_empresa_atendida_por_mim(organization_id, id)
      )
    )
  );

-- Editar segue a mesma régua: no recorte, só a empresa da minha carteira (ou
-- sem dono). Ver a empresa por atender um contato dela NÃO dá a edição.
drop policy if exists companies_update on public.companies;
create policy companies_update on public.companies
  for update
  using (
    organization_id in (select public.fn_user_org_ids())
    and public.fn_role_at_least(organization_id, 'agent')
    and (
      organization_id in (select s.organization_id from public.fn_contact_scope() s where s.org_wide_read)
      or carteira_user_id is null
      or carteira_user_id = (select auth.uid())
    )
  )
  with check (
    organization_id in (select public.fn_user_org_ids())
    and public.fn_role_at_least(organization_id, 'agent')
  );

-- ─── (C) os vínculos acompanham a empresa ───────────────────────────────────
--
-- O `exists` em `companies` passa pela RLS de `companies` (acima), então o
-- vínculo de empresa escondida também some — e não se cria nem se mexe nele.

drop policy if exists company_people_select on public.company_people;
create policy company_people_select on public.company_people
  for select using (
    organization_id in (select public.fn_user_org_ids())
    and exists (select 1 from public.companies co where co.id = company_id)
  );

drop policy if exists company_people_insert on public.company_people;
create policy company_people_insert on public.company_people
  for insert with check (
    organization_id in (select public.fn_user_org_ids())
    and public.fn_role_at_least(organization_id, 'agent')
    and exists (select 1 from public.companies co where co.id = company_id)
  );

drop policy if exists company_people_update on public.company_people;
create policy company_people_update on public.company_people
  for update
  using (
    organization_id in (select public.fn_user_org_ids())
    and public.fn_role_at_least(organization_id, 'agent')
    and exists (select 1 from public.companies co where co.id = company_id)
  )
  with check (
    organization_id in (select public.fn_user_org_ids())
    and public.fn_role_at_least(organization_id, 'agent')
    and exists (select 1 from public.companies co where co.id = company_id)
  );

drop policy if exists company_people_delete on public.company_people;
create policy company_people_delete on public.company_people
  for delete using (
    organization_id in (select public.fn_user_org_ids())
    and public.fn_role_at_least(organization_id, 'agent')
    and exists (select 1 from public.companies co where co.id = company_id)
  );

-- ─── (D) no recorte, a empresa que o Atendente cria nasce na carteira dele ──
--
-- Sem isto, a empresa criada por um vendedor nasce SEM dono e fica visível
-- para todos — o contrário do que o recorte promete. Roda DEPOIS da guarda
-- `trg_companies_carteira_so_pelo_servidor` (ordem alfabética dos gatilhos
-- BEFORE): a guarda confere o que a SESSÃO mandou, e este gatilho preenche.

create or replace function public.fn_companies_nasce_na_carteira_de_quem_cria()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_eu uuid := (select auth.uid());
begin
  if v_eu is null or new.carteira_user_id is not null then
    return new;
  end if;
  if exists (
       select 1 from public.fn_contact_scope() s
        where s.organization_id = new.organization_id
          and not s.org_wide_read
     ) then
    new.carteira_user_id := v_eu;
    new.carteira_origem := 'manual';
    new.carteira_definida_em := now();
  end if;
  return new;
end;
$$;

revoke execute on function public.fn_companies_nasce_na_carteira_de_quem_cria() from public, anon, authenticated;

drop trigger if exists trg_companies_zz_nasce_na_carteira_de_quem_cria on public.companies;
create trigger trg_companies_zz_nasce_na_carteira_de_quem_cria
  before insert on public.companies
  for each row execute function public.fn_companies_nasce_na_carteira_de_quem_cria();

notify pgrst, 'reload schema';
