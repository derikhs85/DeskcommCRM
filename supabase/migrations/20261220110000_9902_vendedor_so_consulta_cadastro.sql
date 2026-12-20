-- manifest: "vendedor só consulta" (settings.crm.vendedor_so_consulta_cadastro) — o Atendente cadastra contato e empresa (nascem na carteira dele), mas não edita, não apaga e não define dono; Gerente e Administrador seguem fazendo tudo
--
-- Opção da organização, desligada de fábrica. Só age no papel `agent`.
--   • contacts: UPDATE dos dados cadastrais vindo direto da sessão do Atendente
--     é recusado (gatilho; mudanças feitas por outros gatilhos e pelo sistema
--     seguem); DELETE recusado na policy; INSERT nasce na carteira dele.
--   • companies: UPDATE recusado na policy; INSERT nasce na carteira dele.
--   • company_people: pessoas e vínculos da empresa só por Gerente+.
--   • fn_definir_carteira_do_cliente: o Atendente não define carteira (nem ao
--     assumir conversa), exceto a importação própria.

create or replace function public.fn_vendedor_so_consulta(p_org uuid, p_user uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select p_org is not null
     and p_user is not null
     and coalesce((
           select (o.settings -> 'crm' ->> 'vendedor_so_consulta_cadastro') = 'true'
             from public.organizations o
            where o.id = p_org
         ), false)
     and exists (
           select 1
             from public.user_organizations uo
            where uo.user_id = p_user
              and uo.organization_id = p_org
              and uo.accepted_at is not null
              and uo.revoked_at is null
              and uo.role = 'agent'
         );
$$;
revoke execute on function public.fn_vendedor_so_consulta(uuid, uuid) from public, anon;
grant execute on function public.fn_vendedor_so_consulta(uuid, uuid) to authenticated, service_role;

-- ─── contato: dados cadastrais só por Gerente+ ───────────────────────────────
create or replace function public.fn_contacts_vendedor_so_consulta()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_eu uuid := (select auth.uid());
begin
  if v_eu is null or pg_trigger_depth() > 1 then
    return new;
  end if;
  if tg_op = 'INSERT' then
    if new.carteira_user_id is null
       and public.fn_vendedor_so_consulta(new.organization_id, v_eu) then
      new.carteira_user_id := v_eu;
      new.carteira_origem := 'manual';
      new.carteira_definida_em := now();
    end if;
    return new;
  end if;
  if not public.fn_vendedor_so_consulta(new.organization_id, v_eu) then
    return new;
  end if;
  if (new.name, new.display_name, new.email, new.phone_number, new.phone_whatsapp,
      new.cpf_hash, new.birthdate, new.tags, new.custom_fields, new.person_id,
      new.company_id, new.zip_code, new.street, new.number, new.complement,
      new.district, new.city, new.state, new.phone_label, new.phone_type,
      new.contact_type, new.avatar_storage_path, new.kind)
     is distinct from
     (old.name, old.display_name, old.email, old.phone_number, old.phone_whatsapp,
      old.cpf_hash, old.birthdate, old.tags, old.custom_fields, old.person_id,
      old.company_id, old.zip_code, old.street, old.number, old.complement,
      old.district, old.city, old.state, old.phone_label, old.phone_type,
      old.contact_type, old.avatar_storage_path, old.kind) then
    raise exception 'cadastro_so_gerente'
      using errcode = '42501',
            detail = 'Só Gerente e Administrador editam contatos.';
  end if;
  return new;
end;
$$;
revoke execute on function public.fn_contacts_vendedor_so_consulta() from public, anon, authenticated;

-- ─── empresa: nasce na carteira de quem cria quando a opção está ligada ──────
create or replace function public.fn_companies_nasce_na_carteira_de_quem_cria()
returns trigger
language plpgsql
security definer
set search_path to 'public'
as $$
declare
  v_eu uuid := (select auth.uid());
begin
  if v_eu is null or new.carteira_user_id is not null then
    return new;
  end if;
  if public.fn_vendedor_so_consulta(new.organization_id, v_eu)
     or exists (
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
revoke execute on function public.fn_companies_nasce_na_carteira_de_quem_cria() from public, anon;

-- ─── carteira: o Atendente não define dono ───────────────────────────────────
create or replace function public.fn_definir_carteira_do_cliente(p_org uuid, p_actor uuid, p_contact uuid, p_dono uuid, p_origem text DEFAULT 'manual'::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_ator uuid := p_actor;
  v_papel text;
  v_dono_papel text;
  v_contato_org uuid;
  v_origem text := coalesce(p_origem, 'manual');
  v_anterior uuid;
  v_conversa uuid;
  v_dono_atual uuid;
begin
  if v_origem not in ('manual', 'importacao', 'atribuicao_automatica', 'automacao') then
    raise exception 'carteira_origem_invalida' using errcode = '22023';
  end if;
  if v_ator is null then
    -- #3514: sem ator humano, quem grava é o SISTEMA — e só ele. A automação
    -- não tem sessão; o que a identifica é a origem `automacao`, que a função
    -- recusa a quem chega com ator (senão a origem do sistema virava um rótulo
    -- que qualquer manager escolhia para esconder o próprio ato).
    if v_origem <> 'automacao' then
      raise exception 'carteira_sem_ator' using errcode = '42501';
    end if;
  end if;
  if p_org is null or p_contact is null then
    raise exception 'carteira_parametro_invalido' using errcode = '22023';
  end if;

  if v_ator is not null then
    -- Quem muda: `agent`+ da MESMA organização (e membro aceito, não revogado).
    -- #3746: o Atendente entrou nesta porta, mas com ESCOPO DE POSSE — o papel
    -- sozinho não distingue "meu cliente" de "cliente do colega", e liberar o
    -- papel seco deixaria qualquer Atendente se pôr como dono do cliente de
    -- outro e levar o negócio seguinte no nome errado (o defeito do #2591).
    select uo.role into v_papel
      from public.user_organizations uo
     where uo.user_id = v_ator
       and uo.organization_id = p_org
       and uo.accepted_at is not null
       and uo.revoked_at is null;
    if v_papel is null or v_papel not in ('agent', 'manager', 'admin') then
      raise exception 'carteira_permissao_negada'
        using errcode = '42501',
              detail = 'Só atendente, manager e admin definem a carteira do cliente.';
    end if;
    if v_papel = 'agent' then
      -- 9902: com "vendedor só consulta" ligado, o Atendente não põe nem tira
      -- ninguém da carteira (nem a si mesmo). Só a importação própria segue.
      if public.fn_vendedor_so_consulta(p_org, v_ator) and v_origem <> 'importacao' then
        raise exception 'carteira_permissao_negada'
          using errcode = '42501',
                detail = 'Com "vendedor só consulta" ligado, só Gerente e Administrador definem a carteira.';
      end if;
      -- A POSSE, conferida AQUI e não só na rota: esta é a porta ÚNICA de
      -- gravação (`trg_contacts_carteira_so_pelo_servidor` recusa a sessão), e
      -- um chamador novo não pode nascer sem a régua. Doc 250, escolha 1-B:
      --   • o contato já está na carteira dele → passa (pode passar adiante);
      --   • conversa do contato atribuída a ele + contato SEM dono → passa;
      --   • conversa com ele + contato na carteira de OUTRO →
      --     `carteira_permissao_negada`: tirar o cliente de um colega segue
      --     sendo do gerente (a regra do #2591 — o rodízio não leva a venda
      --     de quem atende o cliente);
      --   • nenhuma das duas → `carteira_fora_da_posse`.
      -- A rota traduz as duas recusas em 403.
      select c.carteira_user_id into v_dono_atual
        from public.contacts c
       where c.id = p_contact
         and c.organization_id = p_org;
      -- 9635 (A23, #4888): a IMPORTAÇÃO própria. Quem importa a planilha cria o
      -- contato e o recebe na carteira: contato SEM dono, criado por ele nesta
      -- importação (`source = 'import_csv'`, `created_by_user_id` = ele) e dono
      -- pedido = ele mesmo, com a origem `importacao`. Nada mais passa por aqui:
      -- outro dono, contato que já tinha dono ou contato que veio de outro lugar
      -- seguem recusados pela régua de posse logo abaixo.
      if v_origem = 'importacao'
         and p_dono is not distinct from v_ator
         and v_dono_atual is null
         and exists (
               select 1
                 from public.contacts c
                where c.id = p_contact
                  and c.organization_id = p_org
                  and c.source = 'import_csv'
                  and c.created_by_user_id = v_ator
             ) then
        null;
      elsif v_dono_atual is distinct from v_ator then
        if not exists (
             select 1
               from public.conversations cv
              where cv.organization_id = p_org
                and cv.contact_id = p_contact
                and cv.assigned_to_user_id = v_ator
           ) then
          raise exception 'carteira_fora_da_posse'
            using errcode = '42501',
                  detail = 'O atendente só muda a carteira do cliente que já está com ele: contato na carteira dele, ou conversa atribuída a ele com o contato sem dono.';
        end if;
        if v_dono_atual is not null then
          raise exception 'carteira_permissao_negada'
            using errcode = '42501',
                  detail = 'O cliente está na carteira de outro vendedor: só manager e admin tiram o cliente da carteira de um colega.';
        end if;
      end if;
    end if;
    if v_origem = 'automacao' then
      raise exception 'carteira_origem_invalida'
        using errcode = '22023',
              detail = 'A origem automacao é do servidor, sem ator: quem chama com ator grava manual ou atribuicao_automatica.';
    end if;
  end if;

  select c.organization_id, c.carteira_user_id into v_contato_org, v_anterior
    from public.contacts c
   where c.id = p_contact;
  if v_contato_org is null then
    raise exception 'carteira_contato_nao_encontrado' using errcode = '22023';
  end if;
  if v_contato_org <> p_org then
    raise exception 'carteira_contato_de_outra_organizacao' using errcode = '42501';
  end if;

  if p_dono is not null then
    -- Quem CONTA: membro ativo da mesma org com papel de trabalho. `viewer` e
    -- membro revogado não contam — o cliente volta ao fluxo normal.
    select uo.role into v_dono_papel
      from public.user_organizations uo
     where uo.user_id = p_dono
       and uo.organization_id = p_org
       and uo.accepted_at is not null
       and uo.revoked_at is null;
    if v_dono_papel is null or v_dono_papel not in ('agent', 'manager', 'admin') then
      raise exception 'carteira_dono_invalido'
        using errcode = '22023',
              detail = 'O dono precisa ser membro ativo da mesma organização com papel agent, manager ou admin.';
    end if;
  end if;

  update public.contacts
     set carteira_user_id = p_dono,
         carteira_origem = case when p_dono is null then null else v_origem end,
         carteira_definida_em = case when p_dono is null then null else now() end,
         updated_at = now()
   where id = p_contact
     and organization_id = p_org;

  -- Os negócios ABERTOS sem dono do contato vão para o dono da carteira; os que
  -- já têm dono não mudam (ninguém perde carteira por causa de uma carteira).
  if p_dono is not null then
    update public.crm_leads
       set owner_user_id = p_dono,
           owner_kind = 'user',
           assigned_at = coalesce(assigned_at, now())
     where organization_id = p_org
       and contact_id = p_contact
       and status = 'open'
       and owner_user_id is null
       and owner_agent_id is null;

    -- ─── #3642: a carteira leva as conversas abertas ─────────────────────────
    -- Só as que estavam com o dono ANTERIOR da carteira (ou sem dono): conversa
    -- que já é de outra pessoa não é roubada por uma troca de carteira. Passa
    -- pela MESMA porta da transferência, então a conversa, o evento na linha do
    -- tempo e o número do vendedor andam juntos — e `reason` fica no vocabulário
    -- fechado da tabela de eventos ('transfer').
    if p_dono is distinct from v_anterior then
      for v_conversa in
        select c.id
          from public.conversations c
         where c.organization_id = p_org
           and c.contact_id = p_contact
           and c.status in ('open', 'pending', 'claimed', 'ai_handling')
           and (c.assigned_to_user_id is null or c.assigned_to_user_id = v_anterior)
           -- Doc 237, escolha 3-B: a conversa que a IA está atendendo fica com a
           -- IA. Quem diz isso é `comando_da_conversa` (a mesma regra da tela e
           -- do motor), não o status: a IA atende conversa `open` sem dono, e
           -- `ai_handling` quase não é escrito. Passá-la aqui a deixaria
           -- "assumida" e a IA calada sem prazo. Quando a IA passar a conversa
           -- para humano, o dono da carteira já é o vendedor novo.
           and public.comando_da_conversa(c) <> 'automatico'
         order by c.id
      loop
        perform public.fn_conversation_assign(p_org, v_conversa, p_dono, 'transfer',
          p_negocio_so_sem_dono => true);
      end loop;
    end if;
  end if;

  return p_dono;
end;
$function$;

revoke execute on function public.fn_definir_carteira_do_cliente(uuid, uuid, uuid, uuid, text) from public, anon;

-- ─── POLICIES e gatilho (no fim, como as da 9901) ───────────────────────────
drop trigger if exists trg_contacts_zz_vendedor_so_consulta on public.contacts;
create trigger trg_contacts_zz_vendedor_so_consulta
  before insert or update on public.contacts
  for each row execute function public.fn_contacts_vendedor_so_consulta();

drop policy if exists tenant_isolation_contacts_delete on public.contacts;
create policy tenant_isolation_contacts_delete on public.contacts
  for delete using (
    (organization_id in (select public.fn_user_org_ids())
      and not public.fn_vendedor_so_consulta(organization_id, (select auth.uid())))
      or (select public.fn_is_platform_admin_full())
  );

drop policy if exists companies_update on public.companies;
create policy companies_update on public.companies
  for update
  using (
    organization_id in (select public.fn_user_org_ids())
    and public.fn_role_at_least(organization_id, 'agent')
    and not public.fn_vendedor_so_consulta(organization_id, (select auth.uid()))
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

drop policy if exists company_people_insert on public.company_people;
create policy company_people_insert on public.company_people
  for insert with check (
    organization_id in (select public.fn_user_org_ids())
    and public.fn_role_at_least(organization_id, 'agent')
    and not public.fn_vendedor_so_consulta(organization_id, (select auth.uid()))
    and exists (select 1 from public.companies co where co.id = company_id)
  );
drop policy if exists company_people_update on public.company_people;
create policy company_people_update on public.company_people
  for update
  using (
    organization_id in (select public.fn_user_org_ids())
    and public.fn_role_at_least(organization_id, 'agent')
    and not public.fn_vendedor_so_consulta(organization_id, (select auth.uid()))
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
    and not public.fn_vendedor_so_consulta(organization_id, (select auth.uid()))
    and exists (select 1 from public.companies co where co.id = company_id)
  );
