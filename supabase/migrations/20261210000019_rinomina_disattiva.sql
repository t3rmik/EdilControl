-- =============================================================================
-- 0019: personalizzazione del magazzino (Impostazioni › Magazzino)
-- =============================================================================
-- Nuove funzioni (solo titolare, SECURITY DEFINER, search_path fisso):
--   rename_warehouse(p_warehouse, p_name, p_address)  magazzini FISSI: solo nome e indirizzo
--   rename_location / set_location_active             ubicazioni e sotto-ubicazioni
--   rename_product_category / set_product_category_active
-- close_warehouse è ricreata: un magazzino fisso non si chiude se è l'ultimo fisso
-- attivo; il principale non si chiude mai (come prima, con un messaggio più chiaro).
--
-- NON tocca stock_movements, stock_operations né _post_movement: nessun movimento
-- viene scritto, modificato o cancellato.
--
-- Documenti già emessi: la rinomina di un magazzino conserva il nome e l'indirizzo
-- precedenti in warehouse_renames (registro immutabile, scritto da un trigger anche
-- per le scritture dirette); il client mostra su ogni operazione il nome che il
-- magazzino aveva alla data dell'operazione.
--
-- Cancellare non esiste: si disattiva. Una voce disattivata non si propone più ma
-- resta leggibile (articoli, storico). Le funzioni sono idempotenti per stato:
-- ripetere la stessa richiesta non cambia nulla e non scrive audit.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Storico dei nomi dei magazzini (immutabile)
-- -----------------------------------------------------------------------------
create table public.warehouse_renames (
  id              uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  warehouse_id    uuid not null,
  old_name        text not null,
  old_address     text not null,
  new_name        text not null,
  new_address     text not null,
  changed_at      timestamptz not null default now(),
  profile_id      uuid references public.profiles(id) on delete restrict,
  constraint warehouse_renames_warehouse_same_org
    foreign key (organization_id, warehouse_id) references public.warehouses (organization_id, id)
);
create index warehouse_renames_wh_idx on public.warehouse_renames (warehouse_id, changed_at);

create trigger warehouse_renames_00_immutable before update or delete on public.warehouse_renames
  for each row execute function public.guard_ledger_immutable();
create trigger warehouse_renames_00_no_truncate before truncate on public.warehouse_renames
  for each statement execute function public.guard_ledger_immutable();

alter table public.warehouse_renames enable row level security;
create policy warehouse_renames_select on public.warehouse_renames for select to authenticated
  using (organization_id = public.auth_org_id() and public.can_access_warehouse(warehouse_id));
revoke all on public.warehouse_renames from public, anon, authenticated;
grant select (id, organization_id, warehouse_id, old_name, old_address, new_name, new_address, changed_at)
  on public.warehouse_renames to authenticated;

-- Ogni cambio di nome o indirizzo lascia una riga, qualunque sia il percorso (funzione o scrittura diretta).
create or replace function public.log_warehouse_rename() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.name is distinct from old.name or new.address is distinct from old.address then
    insert into public.warehouse_renames (organization_id, warehouse_id, old_name, old_address, new_name, new_address, profile_id)
    values (old.organization_id, old.id, old.name, old.address, new.name, new.address, public.auth_profile_id());
  end if;
  return new;
end $$;
create trigger warehouses_20_rename_history after update of name, address on public.warehouses
  for each row execute function public.log_warehouse_rename();

-- Nome e indirizzo si cambiano solo con rename_warehouse: la scrittura diretta della 0006
-- (name, code, address, plate) avrebbe permesso di cambiare anche codice e targa.
revoke update on public.warehouses from authenticated;

-- -----------------------------------------------------------------------------
-- 2. Magazzini fissi: rinomina
-- -----------------------------------------------------------------------------
create or replace function public.rename_warehouse(p_warehouse uuid, p_name text, p_address text)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_org  uuid := public.auth_org_id();
  v_name text := trim(coalesce(p_name, ''));
  v_addr text := trim(coalesce(p_address, ''));
  w      public.warehouses;
begin
  perform public._require_admin();
  select * into w from public.warehouses where id = p_warehouse and organization_id = v_org for update;
  if not found then perform public._fail('EC_DATI', 'magazzino non trovato'); end if;
  if w.kind not in ('principale', 'deposito') then
    perform public._fail('EC_DATI', format('%s è un magazzino temporaneo: si gestisce da «Furgoni e squadre»', w.name));
  end if;
  if not w.active then perform public._fail('EC_STATO', format('%s è chiuso: non puoi modificarlo', w.name)); end if;
  if length(v_name) = 0 or length(v_name) > 80 then perform public._fail('EC_DATI', 'nome: da 1 a 80 caratteri'); end if;
  if length(v_addr) > 200 then perform public._fail('EC_DATI', 'indirizzo: al massimo 200 caratteri'); end if;
  if exists (select 1 from public.warehouses x where x.organization_id = v_org and x.active and x.id <> w.id
             and lower(trim(x.name)) = lower(v_name)) then
    perform public._fail('EC_DATI', format('esiste già un magazzino aperto con il nome «%s»', v_name));
  end if;
  if w.name = v_name and w.address = v_addr then return false; end if;
  update public.warehouses set name = v_name, address = v_addr where id = w.id;
  perform public.write_audit(v_org, 'magazzino.rinominato', 'warehouse', w.id,
    format('Magazzino %s: «%s» → «%s»', w.code, w.name, v_name),
    jsonb_build_object('old', jsonb_build_object('name', w.name, 'address', w.address),
                       'new', jsonb_build_object('name', v_name, 'address', v_addr)));
  return true;
end $$;

-- -----------------------------------------------------------------------------
-- 3. close_warehouse ricreata: l'ultimo fisso attivo non si chiude
--    (stesso corpo della 0007; cambiano solo i controlli sul tipo)
-- -----------------------------------------------------------------------------
create or replace function public.close_warehouse(p_warehouse uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_org       uuid := public.auth_org_id();
  w           public.warehouses;
  v_remaining integer;
begin
  -- Stesso lock dei movimenti: nessun movimento può entrare mentre si controlla la giacenza
  -- e due chiusure di magazzini fissi non possono contarsi a vicenda.
  perform pg_advisory_xact_lock(hashtext('mov:' || coalesce(public.auth_org_id()::text, '')));
  perform public._require_admin();
  select * into w from public.warehouses where id = p_warehouse and organization_id = v_org for update;
  if not found then perform public._fail('EC_DATI', 'magazzino non trovato'); end if;
  if not w.active then return true; end if;
  if w.kind = 'principale' then
    perform public._fail('EC_STATO', format('%s è il magazzino principale e non si può chiudere: da lì parte tutto il materiale', w.name));
  end if;
  if w.kind = 'deposito' and not exists (
       select 1 from public.warehouses x
       where x.organization_id = v_org and x.active and x.id <> w.id and x.kind in ('principale', 'deposito')) then
    perform public._fail('EC_STATO', format('%s è l''ultimo magazzino fisso attivo e non si può chiudere: ne serve almeno uno. Crea prima un altro magazzino fisso', w.name));
  end if;
  select count(*) into v_remaining from (
    select product_id, sum(q) as q from (
      select product_id, quantity as q from public.stock_movements where to_warehouse_id = w.id
      union all
      select product_id, -quantity from public.stock_movements where from_warehouse_id = w.id) x
    group by product_id having sum(q) <> 0) y;
  if v_remaining > 0 then
    perform public._fail('EC_STATO', format('non puoi chiudere %s: contiene ancora %s %s. Registra prima un rientro%s oppure una rettifica',
                                            w.name, v_remaining, case when v_remaining = 1 then 'articolo' else 'articoli' end,
                                            case when w.kind in ('principale', 'deposito') then ' o un trasferimento' else '' end));
  end if;
  update public.warehouses set active = false, closed_at = now() where id = w.id;
  perform public.write_audit(v_org, 'magazzino.chiuso', 'warehouse', w.id, format('Chiuso il magazzino %s – %s', w.code, w.name));
  return false;
end $$;

-- -----------------------------------------------------------------------------
-- 4. Ubicazioni: rinomina e disattivazione (cascata sulle figlie, riattivazione no)
-- -----------------------------------------------------------------------------
create or replace function public.rename_location(p_location uuid, p_name text)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_org  uuid := public.auth_org_id();
  v_name text := trim(coalesce(p_name, ''));
  l      public.warehouse_locations;
  w      public.warehouses;
begin
  perform public._require_admin();
  select * into l from public.warehouse_locations where id = p_location and organization_id = v_org for update;
  if not found then perform public._fail('EC_DATI', 'ubicazione non trovata'); end if;
  select * into w from public.warehouses where id = l.warehouse_id and organization_id = v_org;
  if not w.active then perform public._fail('EC_STATO', format('%s è chiuso: non puoi modificarlo', w.name)); end if;
  if not l.active then perform public._fail('EC_STATO', format('l''ubicazione «%s» è disattivata: riattivala prima di rinominarla', l.name)); end if;
  if length(v_name) = 0 or length(v_name) > 40 then perform public._fail('EC_DATI', 'nome: da 1 a 40 caratteri'); end if;
  if l.name = v_name then return false; end if;
  begin
    update public.warehouse_locations set name = v_name where id = l.id;
  exception when unique_violation then
    perform public._fail('EC_DATI', format('esiste già l''ubicazione «%s» allo stesso livello', v_name));
  end;
  perform public.write_audit(v_org, 'ubicazione.rinominata', 'warehouse_location', l.id,
    format('Ubicazione in %s: «%s» → «%s»', w.name, l.name, v_name),
    jsonb_build_object('old', l.name, 'new', v_name));
  return true;
end $$;

create or replace function public.set_location_active(p_location uuid, p_active boolean)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_org      uuid := public.auth_org_id();
  l          public.warehouse_locations;
  par        public.warehouse_locations;
  w          public.warehouses;
  v_children text[];
begin
  perform public._require_admin();
  if p_active is null then perform public._fail('EC_DATI', 'indica se attivare o disattivare'); end if;
  select * into l from public.warehouse_locations where id = p_location and organization_id = v_org for update;
  if not found then perform public._fail('EC_DATI', 'ubicazione non trovata'); end if;
  select * into w from public.warehouses where id = l.warehouse_id and organization_id = v_org;
  if not w.active then perform public._fail('EC_STATO', format('%s è chiuso: non puoi modificarlo', w.name)); end if;
  if l.active = p_active then return false; end if;
  if p_active then
    if l.parent_id is not null then
      select * into par from public.warehouse_locations where id = l.parent_id;
      if not par.active then
        perform public._fail('EC_STATO', format('l''ubicazione superiore «%s» è disattivata: riattivala prima', par.name));
      end if;
    end if;
    update public.warehouse_locations set active = true where id = l.id;
    perform public.write_audit(v_org, 'ubicazione.riattivata', 'warehouse_location', l.id,
      format('Riattivata l''ubicazione «%s» in %s', l.name, w.name));
    return true;
  end if;
  -- Disattivazione: le sotto-ubicazioni attive si disattivano con la principale; l'elenco va nell'audit.
  select coalesce(array_agg(c.name order by c.name), '{}') into v_children
    from public.warehouse_locations c where c.parent_id = l.id and c.organization_id = v_org and c.active;
  update public.warehouse_locations set active = false
   where organization_id = v_org and (id = l.id or (parent_id = l.id and active));
  perform public.write_audit(v_org, 'ubicazione.disattivata', 'warehouse_location', l.id,
    format('Disattivata l''ubicazione «%s» in %s%s', l.name, w.name,
           case when cardinality(v_children) > 0 then format(' (e %s sotto-ubicazioni)', cardinality(v_children)) else '' end),
    jsonb_build_object('children', to_jsonb(v_children)));
  return true;
end $$;

-- -----------------------------------------------------------------------------
-- 5. Categorie e sottocategorie degli articoli
-- -----------------------------------------------------------------------------
create or replace function public.rename_product_category(p_category uuid, p_name text)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_org  uuid := public.auth_org_id();
  v_name text := trim(coalesce(p_name, ''));
  c      public.product_categories;
begin
  perform public._require_admin();
  select * into c from public.product_categories where id = p_category and organization_id = v_org for update;
  if not found then perform public._fail('EC_DATI', 'categoria non trovata'); end if;
  if not c.active then perform public._fail('EC_STATO', format('la categoria «%s» è disattivata: riattivala prima di rinominarla', c.name)); end if;
  if length(v_name) = 0 or length(v_name) > 80 then perform public._fail('EC_DATI', 'nome della categoria: da 1 a 80 caratteri'); end if;
  if c.name = v_name then return false; end if;
  begin
    update public.product_categories set name = v_name where id = c.id;
  exception when unique_violation then
    perform public._fail('EC_DATI', format('esiste già «%s» allo stesso livello', v_name));
  end;
  perform public.write_audit(v_org, 'categoria.rinominata', 'product_category', c.id,
    format('Categoria «%s» → «%s»', c.name, v_name), jsonb_build_object('old', c.name, 'new', v_name));
  return true;
end $$;

create or replace function public.set_product_category_active(p_category uuid, p_active boolean)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_org      uuid := public.auth_org_id();
  c          public.product_categories;
  par        public.product_categories;
  v_children text[];
begin
  perform public._require_admin();
  if p_active is null then perform public._fail('EC_DATI', 'indica se attivare o disattivare'); end if;
  select * into c from public.product_categories where id = p_category and organization_id = v_org for update;
  if not found then perform public._fail('EC_DATI', 'categoria non trovata'); end if;
  if c.active = p_active then return false; end if;
  if p_active then
    if c.parent_id is not null then
      select * into par from public.product_categories where id = c.parent_id;
      if not par.active then
        perform public._fail('EC_STATO', format('la categoria superiore «%s» è disattivata: riattivala prima', par.name));
      end if;
    end if;
    update public.product_categories set active = true where id = c.id;
    perform public.write_audit(v_org, 'categoria.riattivata', 'product_category', c.id, format('Riattivata la categoria «%s»', c.name));
    return true;
  end if;
  select coalesce(array_agg(s.name order by s.name), '{}') into v_children
    from public.product_categories s where s.parent_id = c.id and s.organization_id = v_org and s.active;
  update public.product_categories set active = false
   where organization_id = v_org and (id = c.id or (parent_id = c.id and active));
  perform public.write_audit(v_org, 'categoria.disattivata', 'product_category', c.id,
    format('Disattivata la categoria «%s»%s', c.name,
           case when cardinality(v_children) > 0 then format(' (e %s sottocategorie)', cardinality(v_children)) else '' end),
    jsonb_build_object('children', to_jsonb(v_children)));
  return true;
end $$;

-- -----------------------------------------------------------------------------
-- 6. Privilegi
-- -----------------------------------------------------------------------------
revoke all on function public.log_warehouse_rename() from public, anon, authenticated;
revoke all on function public.close_warehouse(uuid) from public, anon;
revoke all on function public.rename_warehouse(uuid, text, text) from public, anon;
revoke all on function public.rename_location(uuid, text) from public, anon;
revoke all on function public.set_location_active(uuid, boolean) from public, anon;
revoke all on function public.rename_product_category(uuid, text) from public, anon;
revoke all on function public.set_product_category_active(uuid, boolean) from public, anon;
grant execute on function public.close_warehouse(uuid) to authenticated;
grant execute on function public.rename_warehouse(uuid, text, text) to authenticated;
grant execute on function public.rename_location(uuid, text) to authenticated;
grant execute on function public.set_location_active(uuid, boolean) to authenticated;
grant execute on function public.rename_product_category(uuid, text) to authenticated;
grant execute on function public.set_product_category_active(uuid, boolean) to authenticated;
