-- =============================================================================
-- EDILCONTROL — Pacchetto 7a: consumi solo da materiale affidato
-- -----------------------------------------------------------------------------
-- Regola: il materiale passa prima da un magazzino fisso a un magazzino
-- temporaneo (furgone, squadra o magazzino di cantiere) con un affidamento e si
-- consuma SOLO da lì. Nessuno scarico verso un cantiere parte da un magazzino
-- fisso, da nessuna funzione.
--
-- Il movimento immutabile conserva due dati distinti:
--   * stock_movements.user_id      = chi ha eseguito l'operazione (deciso da
--                                    _post_movement con auth_profile_id());
--   * stock_movements.employee_id  = chi ha usato il materiale.
--
-- Contenuto:
--   1. daily_report_materials: origine «affidato» e colonna employee_id
--      (chi ha usato il materiale); vincoli letti dal catalogo e ricreati.
--   2. Righe già scaricate: difesa doppia (save_daily_report + trigger contro le
--      scritture dirette) e policy drm_update / drm_delete che consentono di
--      cambiare la quantità o togliere la riga in bozza (la differenza si
--      registra all'invio).
--   3. Autorizzazioni contestuali: _authorized_people, _consume_allowed,
--      _material_user; report_material_sources (sola lettura).
--   4. _post_movement: il reso di un rapportino torna al magazzino temporaneo
--      da cui era uscito il materiale.
--   5. save_daily_report e submit_daily_report: solo la differenza, dati delle
--      rettifiche ricostruiti dai movimenti immutabili.
--   6. regularize_report_return: reso verso un magazzino scelto dal titolare
--      quando l'origine è chiusa (tracciato, idempotente).
--   7. register_stock_movement, register_stock_operation (idempotenza su tutto
--      il contenuto), assign_and_consume, deliver_material_request
--      (affidamento al magazzino del cantiere).
--   8. Privilegi e controlli sul catalogo.
--
-- Nessuna migrazione precedente è modificata. Rollback di emergenza:
-- docs/rollback/0017_consumi_affidati.sql.
-- Ordine dei lock (docs/architettura.md): `lav:` (lavori, 0018) sempre prima di
-- `mov:` (movimenti). Le funzioni di questa migrazione prendono solo `mov:`.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Righe materiali del rapportino: origine «affidato» e chi ha usato
-- -----------------------------------------------------------------------------
-- I vincoli attesi sono quelli della 0001: se il catalogo ne mostra di diversi
-- (database modificato a mano) la migrazione si ferma invece di indovinare.
do $$
declare
  v_defs text[];
begin
  select array_agg(pg_get_constraintdef(c.oid) order by c.conname) into v_defs
    from pg_constraint c
   where c.conrelid = 'public.daily_report_materials'::regclass and c.contype = 'c';
  if v_defs is distinct from array[
       'CHECK (((source = ''magazzino''::text) OR ((warehouse_id IS NULL) AND (movement_id IS NULL))))',
       'CHECK ((quantity > (0)::numeric))',
       'CHECK ((source = ANY (ARRAY[''magazzino''::text, ''cantiere''::text])))'] then
    raise exception '0017: vincoli di daily_report_materials diversi da quelli attesi: %', v_defs;
  end if;
  if not exists (select 1 from pg_constraint where conrelid = 'public.daily_report_materials'::regclass
                  and conname = 'daily_report_materials_check')
     or not exists (select 1 from pg_constraint where conrelid = 'public.daily_report_materials'::regclass
                     and conname = 'daily_report_materials_source_check') then
    raise exception '0017: nomi dei vincoli di daily_report_materials diversi da quelli attesi';
  end if;
end $$;

alter table public.daily_report_materials add column employee_id uuid;
alter table public.daily_report_materials
  drop constraint daily_report_materials_source_check,
  drop constraint daily_report_materials_check;
alter table public.daily_report_materials
  add constraint daily_report_materials_source_check
    check (source in ('magazzino', 'cantiere', 'affidato')),
  -- «cantiere»: solo informativo, nessun magazzino, movimento o persona.
  add constraint daily_report_materials_check
    check (source <> 'cantiere' or (warehouse_id is null and movement_id is null and employee_id is null)),
  -- «affidato»: si sa sempre da quale magazzino temporaneo arriva e chi lo ha usato.
  add constraint daily_report_materials_affidato_check
    check (source <> 'affidato' or (warehouse_id is not null and employee_id is not null)),
  add constraint daily_report_materials_employee_id_same_org
    foreign key (organization_id, employee_id) references public.employees (organization_id, id);

-- -----------------------------------------------------------------------------
-- 2. Righe già scaricate: difesa contro le scritture dirette
-- -----------------------------------------------------------------------------
-- Dentro una RPC SECURITY DEFINER `current_user` è il proprietario (anche nei
-- trigger che scatena): questo trigger ferma solo le scritture dirette dalle API.
-- Le RPC validano da sé gli stessi campi (save_daily_report → EC_STATO).
--
-- Righe storiche: scaricate prima della 0017 con una chiave diversa da
-- report:{rapportino}:line:{riga} (i dati dimostrativi usano report:{r}:submit:{n}).
-- Il registro non le collega alla riga, quindi un reso calcolato dai movimenti non
-- sarebbe possibile: restano bloccate come prima della 0017 (né quantità né
-- rimozione). Eseguibile da authenticated perché la usa il trigger INVOKER: dice
-- solo se il movimento collegato a una riga ha una chiave storica.
create or replace function public._report_line_legacy(p_report uuid, p_line uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.daily_report_materials d join public.stock_movements m on m.id = d.movement_id
     where d.id = p_line and d.report_id = p_report and m.organization_id = d.organization_id
       and m.operation_key <> 'report:' || p_report || ':line:' || p_line)
$$;

create or replace function public.guard_report_material() returns trigger
language plpgsql set search_path = public as $$
begin
  if public.is_privileged_context() then
    if tg_op = 'DELETE' then return old; end if;
    return new;
  end if;
  if tg_op = 'DELETE' then
    if old.movement_id is not null and public._report_line_legacy(old.report_id, old.id) then
      raise exception using errcode = 'P0001',
        message = 'EC_STATO: questa riga è stata scaricata prima dell''aggiornamento del magazzino: non si può più togliere';
    end if;
    return old;
  end if;
  if tg_op = 'INSERT' then
    if new.movement_id is not null then
      raise exception using errcode = 'P0001', message = 'EC_PERMESSO: il movimento di una riga lo collega solo l''invio del rapportino';
    end if;
    return new;
  end if;
  if new.id <> old.id or new.report_id <> old.report_id or new.organization_id <> old.organization_id
     or new.movement_id is distinct from old.movement_id then
    raise exception using errcode = 'P0001', message = 'EC_PERMESSO: rapportino e movimento di una riga non si cambiano';
  end if;
  if old.movement_id is not null
     and (new.product_id <> old.product_id or new.source <> old.source
          or new.warehouse_id is distinct from old.warehouse_id or new.employee_id is distinct from old.employee_id) then
    raise exception using errcode = 'P0001',
      message = 'EC_STATO: di un materiale già scaricato si può cambiare solo la quantità: articolo, magazzino e persona restano quelli dello scarico';
  end if;
  if old.movement_id is not null and new.quantity <> old.quantity and public._report_line_legacy(old.report_id, old.id) then
    raise exception using errcode = 'P0001',
      message = 'EC_STATO: questa riga è stata scaricata prima dell''aggiornamento del magazzino: la quantità non si cambia più';
  end if;
  return new;
end $$;
create trigger daily_report_materials_00_guard before insert or update or delete on public.daily_report_materials
  for each row execute function public.guard_report_material();

-- Policy: le righe già scaricate si possono ridurre, aumentare o togliere finché
-- il rapportino è una bozza dell'autore; la differenza la registra l'invio.
do $$
begin
  if not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'daily_report_materials'
                  and policyname = 'drm_update' and qual like '%can_edit_report(report_id)%' and qual like '%movement_id IS NULL%')
     or not exists (select 1 from pg_policies where schemaname = 'public' and tablename = 'daily_report_materials'
                     and policyname = 'drm_delete' and qual like '%can_edit_report(report_id)%' and qual like '%movement_id IS NULL%') then
    raise exception '0017: policy drm_update / drm_delete diverse da quelle attese (0002)';
  end if;
end $$;
drop policy drm_update on public.daily_report_materials;
drop policy drm_delete on public.daily_report_materials;
create policy drm_update on public.daily_report_materials for update to authenticated
  using (public.can_edit_report(report_id))
  with check (public.can_edit_report(report_id));
create policy drm_delete on public.daily_report_materials for delete to authenticated
  using (public.can_edit_report(report_id));

-- -----------------------------------------------------------------------------
-- 3. Autorizzazioni contestuali
-- -----------------------------------------------------------------------------
-- «Assegnato al cantiere S» = employees.site_id = S (attivo) oppure capocantiere
-- di S (sites.foreman_id): la stessa regola di can_access_site e dell'assegnatario
-- delle attività. site_assignments è solo storico e non abilita nulla.
--
-- Persone autorizzate per contesto (mai id di persone dal client):
--   rapportino : assegnati a S + presenti di QUEL rapportino + il suo autore;
--   consumo    : il chiamante; per titolare e capocantiere anche gli assegnati a S;
--   lavoro     : il chiamante, se assegnato a S.
-- Per l'operaio l'insieme è al massimo lui stesso.
create or replace function public._authorized_people(
  p_org uuid, p_site uuid, p_context text, p_report uuid, p_role text, p_caller_emp uuid
) returns setof uuid language sql stable security definer set search_path = public as $$
  with assigned as (
    select e.id from public.employees e
     where e.organization_id = p_org and e.site_id = p_site and e.status <> 'non_attivo'
    union
    select s.foreman_id from public.sites s
     where s.id = p_site and s.organization_id = p_org and s.foreman_id is not null
  ),
  report as (
    select r.id, r.author_id from public.daily_reports r
     where p_context = 'rapportino' and r.id = p_report and r.organization_id = p_org and r.site_id = p_site
  ),
  people as (
    select a.id from assigned a where exists (select 1 from report)
    union
    select w.employee_id from public.daily_report_workers w join report r on r.id = w.report_id
    union
    select pr.employee_id from public.profiles pr join report r on r.author_id = pr.id
    union
    select p_caller_emp where p_context = 'consumo'
    union
    select a.id from assigned a where p_context = 'consumo' and p_role in ('admin', 'capocantiere')
    union
    select p_caller_emp where p_context = 'lavoro' and p_caller_emp in (select id from assigned)
  )
  select p.id from people p
   where p.id is not null
     and (p_role is distinct from 'operaio' or p.id = p_caller_emp)
$$;

-- Magazzino da cui si può consumare per il cantiere S nel contesto dato:
--   * solo temporanei ATTIVI (mai un magazzino fisso);
--   * il magazzino di cantiere solo per il suo cantiere, e (tranne il titolare)
--     solo se il chiamante è assegnato a S;
--   * furgoni e squadre: il titolare tutti; gli altri solo se il responsabile è
--     tra le persone autorizzate del contesto.
create or replace function public._consume_allowed(
  p_org uuid, p_site uuid, p_wh uuid, p_context text, p_report uuid, p_role text, p_caller_emp uuid
) returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((
    select case
      when not w.active or w.kind not in ('furgone', 'squadra', 'cantiere') then false
      when p_role is null or p_role not in ('admin', 'capocantiere', 'operaio') then false
      when w.kind = 'cantiere' then
        w.site_id = p_site
        and (p_role = 'admin'
             or exists (select 1 from public.employees e
                         where e.organization_id = p_org and e.id = p_caller_emp
                           and (e.site_id = p_site
                                or exists (select 1 from public.sites s where s.id = p_site and s.foreman_id = e.id))))
      when p_role = 'admin' then true
      else w.responsible_employee_id in (select public._authorized_people(p_org, p_site, p_context, p_report, p_role, p_caller_emp))
    end
    from public.warehouses w
   where w.id = p_wh and w.organization_id = p_org), false)
$$;

-- Chi ha usato il materiale (stock_movements.employee_id), distinto da chi
-- registra (user_id):
--   * capocantiere e operaio: sempre sé stessi; un'altra persona → EC_PERMESSO;
--   * titolare: la persona indicata (dell'organizzazione e attiva), altrimenti il
--     proprio dipendente; senza nessuno dei due → EC_DATI.
create or replace function public._material_user(p_org uuid, p_role text, p_my_emp uuid, p_requested uuid)
returns uuid language plpgsql stable security definer set search_path = public as $$
declare
  v uuid;
  e public.employees;
begin
  if p_role = 'admin' then
    v := coalesce(p_requested, p_my_emp);
    if v is null then
      perform public._fail('EC_DATI', 'indica chi ha usato il materiale');
    end if;
    select * into e from public.employees where id = v and organization_id = p_org;
    if not found then
      perform public._fail('EC_DATI', 'persona non trovata: scegli chi ha usato il materiale dall''elenco');
    end if;
    if e.status = 'non_attivo' then
      perform public._fail('EC_DATI', format('%s %s non è attivo: scegli chi ha usato il materiale', e.first_name, e.last_name));
    end if;
    return v;
  end if;
  if p_my_emp is null then
    perform public._fail('EC_DATI', 'il tuo profilo non è collegato a un dipendente: chiedi al titolare');
  end if;
  if p_requested is not null and p_requested <> p_my_emp then
    perform public._fail('EC_PERMESSO', 'puoi registrare solo il materiale che hai usato tu: per un collega lo indica il rapportino o il titolare');
  end if;
  return p_my_emp;
end $$;

-- Magazzini e giacenze da cui si può prendere il materiale per un cantiere, già
-- filtrati con _consume_allowed. Con p_report il contesto è «rapportino» (il
-- rapportino deve essere sul cantiere e modificabile dal chiamante, o il chiamante
-- è il titolare), senza è «consumo». Nessun costo; i nomi sono quelli già
-- pubblici di people_directory().
create or replace function public.report_material_sources(p_site uuid, p_report uuid default null)
returns table (warehouse_id uuid, warehouse_name text, warehouse_kind text, plate text,
               responsible_employee_id uuid, responsible_name text, product_id uuid, available numeric)
language plpgsql stable security definer set search_path = public as $$
declare
  v_org    uuid := public.auth_org_id();
  v_role   text := public.auth_role();
  v_my_emp uuid := public.auth_employee_id();
  v_ctx    text := case when p_report is null then 'consumo' else 'rapportino' end;
begin
  if v_org is null or v_role is null then
    perform public._fail('EC_PERMESSO', 'utente non autenticato o profilo non attivo');
  end if;
  if p_site is null or not exists (select 1 from public.sites s where s.id = p_site and s.organization_id = v_org and s.deleted_at is null)
     or not public.can_access_site(p_site) then
    perform public._fail('EC_PERMESSO', 'cantiere non accessibile');
  end if;
  if p_report is not null then
    if not exists (select 1 from public.daily_reports r where r.id = p_report and r.organization_id = v_org and r.site_id = p_site)
       or not (public.can_edit_report(p_report) or v_role = 'admin') then
      perform public._fail('EC_PERMESSO', 'rapportino non accessibile');
    end if;
  end if;
  return query
    with allowed as (
      select w.id, w.name, w.kind, w.plate, w.responsible_employee_id
        from public.warehouses w
       where w.organization_id = v_org and w.active and w.kind in ('furgone', 'squadra', 'cantiere')
         and public._consume_allowed(v_org, p_site, w.id, v_ctx, p_report, v_role, v_my_emp)
    ),
    stock as (
      select x.wh, x.pid, sum(x.q) as q from (
        select m.to_warehouse_id as wh, m.product_id as pid, m.quantity as q
          from public.stock_movements m join allowed a on a.id = m.to_warehouse_id
         where m.organization_id = v_org
        union all
        select m.from_warehouse_id, m.product_id, -m.quantity
          from public.stock_movements m join allowed a on a.id = m.from_warehouse_id
         where m.organization_id = v_org
      ) x group by x.wh, x.pid
    )
    , dir as (
      select d.employee_id, min(d.display_name) as display_name
        from public.people_directory() d where d.employee_id is not null group by d.employee_id
    )
    select a.id, a.name, a.kind, a.plate, a.responsible_employee_id, dir.display_name,
           s.pid, s.q::numeric
      from allowed a join stock s on s.wh = a.id
      left join dir on dir.employee_id = a.responsible_employee_id
     where s.q > 0
     order by a.name, s.pid;
end $$;

-- -----------------------------------------------------------------------------
-- 4. _post_movement: reso del rapportino verso il temporaneo d'origine
-- -----------------------------------------------------------------------------
-- IDENTICA alla 0013 tranne la regola sulla destinazione del reso da cantiere:
-- un reso con origine «rapportino» (solo submit_daily_report e
-- regularize_report_return la impostano) può tornare a un magazzino temporaneo
-- attivo; un magazzino di cantiere solo se è dello stesso cantiere.
create or replace function public._post_movement(p_org uuid, m jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_key       text    := m->>'operation_key';
  v_type      text    := m->>'type';
  v_qty       numeric;
  v_product   uuid;
  v_from      uuid    := public._as_uuid(m->>'from_warehouse_id', 'Magazzino di origine');
  v_to        uuid    := public._as_uuid(m->>'to_warehouse_id', 'Magazzino di destinazione');
  v_site      uuid    := public._as_uuid(m->>'site_id', 'Cantiere');
  v_supplier  uuid    := public._as_uuid(m->>'supplier_id', 'Fornitore');
  v_employee  uuid    := public._as_uuid(m->>'employee_id', 'Dipendente');
  v_operation uuid    := public._as_uuid(m->>'operation_id', 'Operazione');
  v_client_at timestamptz;
  v_existing  public.stock_movements;
  v_id        uuid;
  p           public.products;
  wf          public.warehouses;
  wt          public.warehouses;
  s           public.sites;
  v_available numeric;
  v_net       numeric;
  v_total     numeric;
  v_unit_cost numeric;
  v_perm      text[] := array['principale', 'deposito'];
begin
  if v_key is null or length(v_key) = 0 then
    perform public._fail('EC_CHIAVE', 'chiave operazione mancante');
  end if;
  v_product := public._as_uuid(m->>'product_id', 'Articolo');
  if v_product is null then
    perform public._fail('EC_DATI', 'indica l''articolo');
  end if;
  v_qty := public._as_qty(m->>'quantity');
  begin
    v_client_at := nullif(m->>'client_recorded_at', '')::timestamptz;
  exception when others then
    perform public._fail('EC_DATI', 'ora del dispositivo non valida');
  end;

  -- 1) Idempotenza: stessa chiave → stesso contenuto, altrimenti errore (nessun dirottamento).
  select * into v_existing from public.stock_movements where organization_id = p_org and operation_key = v_key;
  if found then
    if v_existing.product_id = v_product and v_existing.quantity = v_qty and v_existing.type = v_type
       and v_existing.from_warehouse_id is not distinct from v_from
       and v_existing.to_warehouse_id is not distinct from v_to then
      return v_existing.id;
    end if;
    perform public._fail('EC_CHIAVE', 'questa operazione risulta già registrata con dati diversi: nulla è stato modificato. Ricarica la pagina e controlla i movimenti');
  end if;

  -- 2) Regole strutturali per tipo (validateDraftStructure, TS)
  if v_type is null or v_type not in ('carico_iniziale','acquisto','scarico_cantiere','reso_cantiere','trasferimento',
                                      'rettifica','reso_fornitore','affidamento','rientro') then
    perform public._fail('EC_DATI', 'tipo di movimento non valido');
  end if;
  if v_type in ('carico_iniziale', 'acquisto', 'reso_cantiere') and (v_to is null or v_from is not null) then
    perform public._fail('EC_DATI', format('movimento %s: indica solo il magazzino di destinazione', v_type));
  elsif v_type in ('scarico_cantiere', 'reso_fornitore') and (v_from is null or v_to is not null) then
    perform public._fail('EC_DATI', format('movimento %s: indica solo il magazzino di origine', v_type));
  elsif v_type in ('trasferimento', 'affidamento', 'rientro') and (v_from is null or v_to is null or v_from = v_to) then
    perform public._fail('EC_DATI', format('movimento %s: indica due magazzini diversi', v_type));
  elsif v_type = 'rettifica' and ((v_from is null) = (v_to is null)) then
    perform public._fail('EC_DATI', 'rettifica: indica un solo magazzino');
  end if;
  if v_type = 'rettifica' and length(trim(coalesce(m->>'reason', ''))) = 0 then
    perform public._fail('EC_DATI', 'rettifica: scrivi la causale');
  end if;

  -- 3) Articolo bloccato: serializza i movimenti sullo stesso articolo
  select * into p from public.products where id = v_product and organization_id = p_org for update;
  if not found then
    perform public._fail('EC_DATI', 'articolo non trovato');
  end if;
  if not p.active then
    perform public._fail('EC_STATO', format('l''articolo %s non è attivo', p.name));
  end if;
  if p.unit in ('pz', 'sacchi', 'conf') and v_qty <> trunc(v_qty) then
    perform public._fail('EC_DATI', format('per l''unità "%s" la quantità deve essere intera', p.unit));
  end if;

  -- 4) Magazzini: esistenti, aperti, del tipo ammesso
  if v_from is not null then
    select * into wf from public.warehouses where id = v_from and organization_id = p_org;
    if not found then perform public._fail('EC_DATI', 'magazzino di origine non valido'); end if;
    if not wf.active then perform public._fail('EC_STATO', format('%s è chiuso: scegli un altro magazzino', wf.name)); end if;
  end if;
  if v_to is not null then
    select * into wt from public.warehouses where id = v_to and organization_id = p_org;
    if not found then perform public._fail('EC_DATI', 'magazzino di destinazione non valido'); end if;
    if not wt.active then perform public._fail('EC_STATO', format('%s è chiuso: scegli un altro magazzino', wt.name)); end if;
  end if;
  if v_type in ('carico_iniziale', 'acquisto', 'trasferimento', 'rientro') and not (wt.kind = any(v_perm)) then
    perform public._fail('EC_DATI', format('movimento %s: la destinazione deve essere un magazzino fisso, non %s', v_type, wt.name));
  end if;
  -- 0017: il reso di una riga di rapportino torna al magazzino temporaneo da cui era uscito.
  if v_type = 'reso_cantiere' and not (wt.kind = any(v_perm)) then
    if coalesce(m->>'source_type', '') <> 'rapportino' then
      perform public._fail('EC_DATI', format('movimento %s: la destinazione deve essere un magazzino fisso, non %s', v_type, wt.name));
    end if;
    if wt.kind = 'cantiere' and wt.site_id is distinct from v_site then
      perform public._fail('EC_DATI', format('il materiale di %s torna solo nel suo cantiere', wt.name));
    end if;
  end if;
  if v_type in ('reso_fornitore', 'trasferimento', 'affidamento') and not (wf.kind = any(v_perm)) then
    perform public._fail('EC_DATI', format('movimento %s: l''origine deve essere un magazzino fisso, non %s', v_type, wf.name));
  end if;
  if v_type = 'affidamento' and wt.kind = any(v_perm) then
    perform public._fail('EC_DATI', format('affidamento: la destinazione deve essere un furgone, una squadra o un magazzino di cantiere, non %s', wt.name));
  end if;
  if v_type = 'rientro' and wf.kind = any(v_perm) then
    perform public._fail('EC_DATI', format('rientro: l''origine deve essere un furgone, una squadra o un magazzino di cantiere, non %s', wf.name));
  end if;

  -- 5) Cantiere
  if v_type in ('scarico_cantiere', 'reso_cantiere') and v_site is null then
    perform public._fail('EC_DATI', 'indica il cantiere');
  end if;
  if v_site is not null then
    select * into s from public.sites where id = v_site and organization_id = p_org;
    if not found or s.deleted_at is not null then
      perform public._fail('EC_DATI', 'cantiere non valido');
    end if;
    if v_type in ('scarico_cantiere', 'reso_cantiere') and s.status = 'archiviato' then
      perform public._fail('EC_STATO', 'il cantiere è archiviato: non puoi registrare movimenti di magazzino');
    end if;
  end if;
  if v_type = 'scarico_cantiere' and wf.kind = 'cantiere' and wf.site_id is distinct from v_site then
    perform public._fail('EC_DATI', format('il materiale di %s si usa solo nel suo cantiere', wf.name));
  end if;

  -- 6) Mai giacenza negativa; il reso da cantiere entro il netto consegnato
  if v_from is not null then
    v_available := public._stock_of(v_product, v_from);
    if v_available < v_qty then
      perform public._fail('EC_GIACENZA', format('giacenza insufficiente per "%s" in %s: disponibili %s, richiesti %s',
                                                p.name, wf.name, v_available, v_qty));
    end if;
  end if;
  if v_type = 'reso_cantiere' then
    v_net := public._site_net(p_org, v_site, v_product);
    if v_qty > v_net then
      if v_net > 0 then
        perform public._fail('EC_GIACENZA', format('reso da cantiere: al cantiere risultano consegnati al netto %s di %s; non puoi farne rientrare di più', v_net, p.name));
      end if;
      perform public._fail('EC_GIACENZA', format('reso da cantiere: a questo cantiere non risulta consegnato "%s"', p.name));
    end if;
  end if;

  -- 7) Costo: dall'ordine (ricevimento, passato dal chiamante interno) o dall'anagrafica.
  --    Autore e data li decide il server; il client può indicare solo client_recorded_at.
  v_unit_cost := coalesce(nullif(m->>'unit_cost', '')::numeric, p.unit_cost);

  begin
    insert into public.stock_movements (
      organization_id, product_id, quantity, type, occurred_at, user_id, from_warehouse_id, to_warehouse_id,
      site_id, supplier_id, reason, document_ref, unit_cost, source_type, source_id, operation_key,
      operation_id, employee_id, client_recorded_at
    ) values (
      p_org, v_product, v_qty, v_type, now(), public.auth_profile_id(), v_from, v_to, v_site, v_supplier,
      coalesce(m->>'reason', ''), coalesce(m->>'document_ref', ''), v_unit_cost,
      coalesce(m->>'source_type', 'manuale'), public._as_uuid(m->>'source_id', 'Origine'), v_key,
      v_operation, v_employee, v_client_at
    ) returning id into v_id;
  exception when unique_violation then
    -- Chiave inserita da una transazione concorrente: stesso contenuto = duplicato.
    select * into v_existing from public.stock_movements where organization_id = p_org and operation_key = v_key;
    if found and v_existing.product_id = v_product and v_existing.quantity = v_qty and v_existing.type = v_type
       and v_existing.from_warehouse_id is not distinct from v_from and v_existing.to_warehouse_id is not distinct from v_to then
      return v_existing.id;
    end if;
    perform public._fail('EC_CHIAVE', 'duplicato: questa operazione risulta già registrata con dati diversi');
  end;

  -- 8) Avviso di scorta bassa (una notifica al giorno per prodotto), sulla
  --    giacenza dei soli magazzini fissi (principale e deposito).
  select coalesce(sum(case when w.id = sm.to_warehouse_id then sm.quantity else 0 end), 0)
       - coalesce(sum(case when w.id = sm.from_warehouse_id then sm.quantity else 0 end), 0)
    into v_total
  from public.stock_movements sm
  join public.warehouses w
    on w.organization_id = sm.organization_id
   and w.id in (sm.to_warehouse_id, sm.from_warehouse_id)
   and w.kind in ('principale', 'deposito')
  where sm.organization_id = p_org and sm.product_id = v_product;
  if p.min_stock > 0 and v_total < p.min_stock then
    insert into public.notifications (organization_id, type, title, message, href, audience, dedupe_key)
    values (p_org, 'scorta_bassa', format('Scorta bassa: %s', p.name),
            format('Giacenza nei magazzini fissi %s, scorta minima %s', v_total, p.min_stock),
            format('/magazzino/%s', v_product), array['admin'],
            format('scorta_bassa:%s:%s', v_product, to_char(now(), 'YYYY-MM-DD')))
    on conflict (organization_id, dedupe_key) do nothing;
  end if;

  return v_id;
end $$;

-- -----------------------------------------------------------------------------
-- 5a. save_daily_report (ricreata dalla 0011: cambiano materiali e cantiere)
-- -----------------------------------------------------------------------------
-- Materiali:
--   * «affidato»: magazzino temporaneo ammesso per QUESTO rapportino e persona
--     tra i presenti (o l'autore); verificati per le righe nuove o cambiate;
--   * «magazzino» (bozze precedenti): si salvano come prima, senza perdere dati;
--     l'errore compare solo all'invio («sostituisci con materiale affidato»);
--   * righe già scaricate: articolo, origine, magazzino, persona e movimento
--     restano identici (EC_STATO); si può cambiare la quantità o togliere la
--     riga: la differenza la registra l'invio (reso o rettifica);
--   * il cantiere non cambia se il rapportino ha movimenti (anche di righe tolte).
create or replace function public.save_daily_report(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_org      uuid := public.auth_org_id();
  v_profile  uuid := public.auth_profile_id();
  v_role     text := public.auth_role();
  v_my_emp   uuid := public.auth_employee_id();
  v_id       uuid;
  v_site     uuid;
  v_date     date;
  v_weather  text;
  v_temp     numeric;
  r          public.daily_reports;
  v_created  boolean := false;
  v_line     jsonb;
  v_pos      integer;
  v_emp      uuid;
  v_hours    numeric;
  v_act      uuid;
  v_prod     uuid;
  v_wh       uuid;
  v_src      text;
  v_qty      numeric;
  v_mid      uuid;
  v_lemp     uuid;
  v_wqty     numeric;
  v_mat_ids  uuid[] := '{}';
  v_emp_ids  uuid[] := '{}';
  v_author_emp uuid;
  old_mat    public.daily_report_materials;
  v_found    boolean;
begin
  if v_org is null or v_profile is null then
    perform public._fail('EC_PERMESSO', 'utente non autenticato o profilo non attivo');
  end if;
  if not public.has_role('admin', 'capocantiere') then
    perform public._fail('EC_PERMESSO', 'il rapportino lo compila il titolare o il capocantiere');
  end if;
  if p is null or jsonb_typeof(p) <> 'object' then
    perform public._fail('EC_DATI', 'rapportino non valido');
  end if;

  v_id := public._as_uuid(p->>'id', 'Rapportino');
  if v_id is null then
    perform public._fail('EC_DATI', 'rapportino senza identificativo');
  end if;
  v_site := public._as_uuid(p->>'site_id', 'Cantiere');
  if v_site is null or not exists (select 1 from public.sites where id = v_site and organization_id = v_org and deleted_at is null) then
    perform public._fail('EC_DATI', 'cantiere non valido: scegline uno dall''elenco');
  end if;
  if not public.can_access_site(v_site) then
    perform public._fail('EC_PERMESSO', 'cantiere non accessibile');
  end if;
  if coalesce(p->>'date', '') !~ '^\d{4}-\d{2}-\d{2}$' then
    perform public._fail('EC_DATI', 'data non valida');
  end if;
  v_date := (p->>'date')::date;
  v_weather := p->>'weather';
  if v_weather is null or v_weather not in ('sereno','nuvoloso','pioggia','neve','vento','nebbia') then
    perform public._fail('EC_DATI', 'meteo non valido');
  end if;
  if nullif(p->>'temperature', '') is not null then
    if (p->>'temperature') !~ '^\s*-?[0-9]+(\.[0-9]+)?\s*$' or abs((p->>'temperature')::numeric) >= 100 then
      perform public._fail('EC_DATI', 'temperatura non valida');
    end if;
    v_temp := round((p->>'temperature')::numeric, 1);
  end if;
  if length(coalesce(p->>'problems', '')) > 2000 or length(coalesce(p->>'delays', '')) > 2000
     or length(coalesce(p->>'notes', '')) > 2000 or length(coalesce(p#>>'{incident,description}', '')) > 2000 then
    perform public._fail('EC_DATI', 'testo troppo lungo (al massimo 2000 caratteri per campo)');
  end if;
  if jsonb_typeof(coalesce(p->'workers', '[]')) <> 'array' or jsonb_typeof(coalesce(p->'works', '[]')) <> 'array'
     or jsonb_typeof(coalesce(p->'materials', '[]')) <> 'array' then
    perform public._fail('EC_DATI', 'righe del rapportino non valide');
  end if;

  -- Testata: nuova bozza dell'utente corrente, oppure una propria bozza esistente.
  select * into r from public.daily_reports where id = v_id for update;
  if not found then
    insert into public.daily_reports (id, organization_id, number, site_id, date, author_id, weather, temperature,
                                      problems, delays, notes, status)
    values (v_id, v_org, '', v_site, v_date, v_profile, v_weather, v_temp,
            coalesce(p->>'problems', ''), coalesce(p->>'delays', ''), coalesce(p->>'notes', ''), 'bozza')
    returning * into r;
    v_created := true;
  else
    if r.organization_id is distinct from v_org or r.author_id is distinct from v_profile then
      perform public._fail('EC_PERMESSO', 'puoi modificare solo i tuoi rapportini in bozza');
    end if;
    if not public.can_access_site(r.site_id) then
      perform public._fail('EC_PERMESSO', 'cantiere non accessibile');
    end if;
    if r.status = 'respinto' then
      -- Stessa regola di reopen_daily_report: il respinto torna bozza dell'autore.
      update public.daily_reports set status = 'bozza' where id = r.id;
      perform public.write_audit(r.organization_id, 'rapportino.riaperto', 'daily_report', r.id,
                                 format('Riaperto il rapportino %s', r.number));
    elsif r.status <> 'bozza' then
      perform public._fail('EC_STATO', 'il rapportino è già stato inviato: non si modifica più');
    end if;
    -- 0017: anche i movimenti di righe già tolte (report_has_movements) bloccano il cambio di cantiere.
    if r.site_id <> v_site and public.report_has_movements(r.id) then
      perform public._fail('EC_STATO', 'il cantiere non può essere cambiato: alcuni materiali sono già stati scaricati');
    end if;
    update public.daily_reports
       set site_id = v_site, date = v_date, weather = v_weather, temperature = v_temp,
           problems = coalesce(p->>'problems', ''), delays = coalesce(p->>'delays', ''),
           notes = coalesce(p->>'notes', ''), updated_at = now()
     where id = r.id
    returning * into r;
  end if;

  -- Operai presenti: sostituzione completa.
  delete from public.daily_report_workers where report_id = r.id;
  for v_line in select * from jsonb_array_elements(coalesce(p->'workers', '[]')) loop
    v_emp := public._as_uuid(v_line->>'employee_id', 'Dipendente');
    -- 0011: anche operai di altri cantieri (prestito, scelti dall'elenco dei nomi), purché dell'organizzazione
    -- del chiamante e attivi (stato diverso da non_attivo, la stessa regola di _active_employee).
    if v_emp is null or not exists (select 1 from public.employees where id = v_emp and organization_id = v_org) then
      perform public._fail('EC_DATI', 'dipendente non valido: sceglilo dall''elenco');
    end if;
    if exists (select 1 from public.employees where id = v_emp and organization_id = v_org and status = 'non_attivo') then
      perform public._fail('EC_STATO', 'una delle persone indicate non è attiva: toglila dai presenti');
    end if;
    if v_emp = any(v_emp_ids) then
      perform public._fail('EC_DATI', 'una persona compare due volte tra i presenti');
    end if;
    v_emp_ids := v_emp_ids || v_emp;
    if coalesce(v_line->>'hours', '') !~ '^\s*[0-9]+(\.[0-9]+)?\s*$' then
      perform public._fail('EC_DATI', 'ore non valide');
    end if;
    v_hours := (v_line->>'hours')::numeric;
    if v_hours <= 0 or v_hours > 16 or v_hours <> round(v_hours, 1) then
      perform public._fail('EC_DATI', 'le ore di ogni persona vanno da 0,5 a 16 (al massimo un decimale)');
    end if;
    insert into public.daily_report_workers (report_id, employee_id, organization_id, hours)
    values (r.id, v_emp, v_org, v_hours);
  end loop;

  -- Lavorazioni: sostituzione completa, nell'ordine ricevuto.
  delete from public.daily_report_works where report_id = r.id;
  v_pos := 0;
  for v_line in select * from jsonb_array_elements(coalesce(p->'works', '[]')) loop
    v_act := public._as_uuid(v_line->>'activity_id', 'Attività');
    if v_act is not null and not exists (select 1 from public.activities where id = v_act and organization_id = v_org and site_id = v_site) then
      perform public._fail('EC_DATI', 'attività non valida per questo cantiere');
    end if;
    if length(coalesce(v_line->>'description', '')) > 500 or length(coalesce(v_line->>'unit', '')) > 20 then
      perform public._fail('EC_DATI', 'descrizione della lavorazione troppo lunga');
    end if;
    v_wqty := null;
    if nullif(v_line->>'quantity', '') is not null then
      if (v_line->>'quantity') !~ '^\s*[0-9]+(\.[0-9]+)?\s*$' or (v_line->>'quantity')::numeric <> round((v_line->>'quantity')::numeric, 3) then
        perform public._fail('EC_DATI', 'quantità della lavorazione non valida');
      end if;
      v_wqty := (v_line->>'quantity')::numeric;
    end if;
    insert into public.daily_report_works (id, report_id, organization_id, position, description, activity_id, quantity, unit)
    values (coalesce(public._as_uuid(v_line->>'id', 'Lavorazione'), gen_random_uuid()), r.id, v_org, v_pos,
            coalesce(v_line->>'description', ''), v_act, v_wqty, coalesce(v_line->>'unit', ''));
    v_pos := v_pos + 1;
  end loop;

  -- Infortunio: una riga solo se c'è qualcosa da dire.
  delete from public.daily_report_incidents where report_id = r.id;
  if coalesce((p#>>'{incident,occurred}')::boolean, false) or length(trim(coalesce(p#>>'{incident,description}', ''))) > 0 then
    insert into public.daily_report_incidents (report_id, organization_id, occurred, description)
    values (r.id, v_org, coalesce((p#>>'{incident,occurred}')::boolean, false), coalesce(p#>>'{incident,description}', ''));
  end if;

  -- Persone che possono comparire come «chi ha usato» su una riga nuova: presenti e autore.
  select pr.employee_id into v_author_emp from public.profiles pr where pr.id = r.author_id;

  -- Materiali: aggiornamento per id.
  for v_line in select * from jsonb_array_elements(coalesce(p->'materials', '[]')) loop
    v_mid := public._as_uuid(v_line->>'id', 'Riga materiale');
    if v_mid is null then
      perform public._fail('EC_DATI', 'riga materiale senza identificativo');
    end if;
    if v_mid = any(v_mat_ids) then
      perform public._fail('EC_DATI', 'una riga materiale compare due volte');
    end if;
    v_mat_ids := v_mat_ids || v_mid;
    v_prod := public._as_uuid(v_line->>'product_id', 'Articolo');
    if v_prod is null or not exists (select 1 from public.products where id = v_prod and organization_id = v_org) then
      perform public._fail('EC_DATI', 'articolo non valido: sceglilo dall''elenco');
    end if;
    v_qty := public._as_qty(v_line->>'quantity');
    v_src := v_line->>'source';
    if v_src is null or v_src not in ('magazzino', 'cantiere', 'affidato') then
      perform public._fail('EC_DATI', 'origine del materiale non valida');
    end if;
    v_wh := case when v_src in ('magazzino', 'affidato') then public._as_uuid(v_line->>'warehouse_id', 'Magazzino') else null end;
    v_lemp := case when v_src = 'affidato' then public._as_uuid(v_line->>'employee_id', 'Persona') else null end;
    if v_wh is not null and not exists (select 1 from public.warehouses where id = v_wh and organization_id = v_org) then
      perform public._fail('EC_DATI', 'magazzino non valido: sceglilo dall''elenco');
    end if;

    select * into old_mat from public.daily_report_materials where id = v_mid;
    v_found := found;
    if v_found and old_mat.report_id <> r.id then
      perform public._fail('EC_PERMESSO', 'riga materiale di un altro rapportino');
    end if;
    if v_found and old_mat.movement_id is not null then
      if old_mat.product_id <> v_prod or old_mat.source <> v_src or old_mat.warehouse_id is distinct from v_wh
         or old_mat.employee_id is distinct from v_lemp then
        perform public._fail('EC_STATO', 'di un materiale già scaricato si può cambiare solo la quantità: articolo, magazzino e persona restano quelli dello scarico. Per cambiarli togli la riga e aggiungine una nuova');
      end if;
      if old_mat.quantity <> v_qty then
        if public._report_line_legacy(r.id, v_mid) then
          perform public._fail('EC_STATO', 'una riga scaricata prima dell''aggiornamento del magazzino non si modifica più: per una correzione avvisa il titolare');
        end if;
        update public.daily_report_materials set quantity = v_qty where id = v_mid;
      end if;
      continue;
    end if;

    -- Riga «affidato» nuova o cambiata: magazzino ammesso per questo rapportino, persona tra i presenti.
    if v_src = 'affidato' and not (v_found and old_mat.source = 'affidato' and old_mat.product_id = v_prod
                                   and old_mat.warehouse_id = v_wh and old_mat.employee_id = v_lemp) then
      if v_wh is null then
        perform public._fail('EC_DATI', 'indica da quale furgone, squadra o magazzino di cantiere arriva il materiale');
      end if;
      if v_lemp is null then
        perform public._fail('EC_DATI', 'indica chi ha usato il materiale');
      end if;
      if not (v_lemp = any(v_emp_ids) or v_lemp is not distinct from v_author_emp) then
        perform public._fail('EC_DATI', 'chi ha usato il materiale deve essere tra i presenti del rapportino');
      end if;
      if not public._consume_allowed(v_org, v_site, v_wh, 'rapportino', r.id, v_role, v_my_emp) then
        perform public._fail('EC_PERMESSO', 'magazzino non ammesso per questo rapportino: scegli un furgone, una squadra o il magazzino del cantiere delle persone presenti');
      end if;
    end if;

    if v_found then
      update public.daily_report_materials
         set product_id = v_prod, quantity = v_qty, source = v_src, warehouse_id = v_wh, employee_id = v_lemp
       where id = v_mid;
    else
      insert into public.daily_report_materials (id, report_id, organization_id, product_id, quantity, source, warehouse_id, employee_id)
      values (v_mid, r.id, v_org, v_prod, v_qty, v_src, v_wh, v_lemp);
    end if;
  end loop;
  -- Righe tolte (anche già scaricate: all'invio la differenza diventa un reso), tranne le storiche.
  if exists (select 1 from public.daily_report_materials d
              where d.report_id = r.id and not (d.id = any(v_mat_ids)) and d.movement_id is not null
                and public._report_line_legacy(r.id, d.id)) then
    perform public._fail('EC_STATO', 'una riga scaricata prima dell''aggiornamento del magazzino non si toglie più: per una correzione avvisa il titolare');
  end if;
  delete from public.daily_report_materials where report_id = r.id and not (id = any(v_mat_ids));

  perform public.write_audit(v_org, case when v_created then 'rapportino.creato' else 'rapportino.modificato' end,
                             'daily_report', r.id,
                             format('%s la bozza del rapportino %s', case when v_created then 'Creata' else 'Aggiornata' end, r.number));
  return jsonb_build_object('id', r.id, 'number', r.number, 'created', v_created);
end $$;

-- -----------------------------------------------------------------------------
-- 5b. Movimenti di una riga del rapportino, dal registro immutabile
-- -----------------------------------------------------------------------------
-- Chiavi costruite dal server: report:{rapportino}:line:{riga} (primo scarico)
-- e report:{rapportino}:line:{riga}:rettifica:{n}. Confronto ESATTO dei
-- prefissi con left(), mai LIKE.
create or replace function public._report_line_state(p_org uuid, p_report uuid, p_line uuid,
  out base_id uuid, out product_id uuid, out origin_id uuid, out employee_id uuid, out moves integer, out net numeric)
language plpgsql stable security definer set search_path = public as $$
declare
  v_base text := 'report:' || p_report || ':line:' || p_line;
  v_rett text := 'report:' || p_report || ':line:' || p_line || ':rettifica:';
  b      public.stock_movements;
begin
  select * into b from public.stock_movements m where m.organization_id = p_org and m.operation_key = v_base;
  base_id := b.id;
  product_id := b.product_id;
  origin_id := b.from_warehouse_id;
  employee_id := b.employee_id;
  select count(*)::integer, coalesce(sum(case when m.type = 'scarico_cantiere' then m.quantity else -m.quantity end), 0)
    into moves, net
    from public.stock_movements m
   where m.organization_id = p_org and m.source_type = 'rapportino' and m.source_id = p_report
     and (m.operation_key = v_base or left(m.operation_key, length(v_rett)) = v_rett);
end $$;

-- -----------------------------------------------------------------------------
-- 5c. submit_daily_report (stessa firma: submit_daily_report_once resta invariata)
-- -----------------------------------------------------------------------------
-- Righe trattate = righe correnti «magazzino»/«affidato» ∪ righe che hanno già
-- movimenti (anche se tolte dalla bozza). Per ogni riga:
--   * nessun movimento: primo scarico dal magazzino temporaneo della riga
--     (le righe «magazzino» sono rifiutate: «sostituisci con materiale affidato»);
--   * movimenti già registrati: solo la differenza tra la quantità della bozza
--     (0 se la riga è stata tolta) e il netto registrato. Articolo, origine e
--     utilizzatore vengono SOLO dal primo movimento immutabile:
--       - in più: le autorizzazioni correnti si ricontrollano (origine aperta e
--         ammessa per questo rapportino, persona ancora presente);
--       - in meno: reso verso l'origine, con l'utilizzatore originale; se
--         l'origine è chiusa nulla si sposta da solo: EC_STATO e «Regolarizza
--         reso» del titolare (regularize_report_return).
-- Restituisce il numero di movimenti registrati (scarichi e rettifiche).
create or replace function public.submit_daily_report(p_report uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare
  r         public.daily_reports;
  v_role    text := public.auth_role();
  v_my_emp  uuid := public.auth_employee_id();
  v_prefix  text;
  v_lines   uuid[];
  v_lid     uuid;
  line      public.daily_report_materials;
  v_has     boolean;
  st        record;
  wf        public.warehouses;
  p         public.products;
  v_people  uuid[];
  v_want    numeric;
  v_delta   numeric;
  v_key     text;
  v_mv      uuid;
  v_created integer := 0;
  v_corr    integer := 0;
  v_site    text;
  v_perm    text[] := array['principale', 'deposito'];
begin
  perform pg_advisory_xact_lock(hashtext('mov:' || coalesce(public.auth_org_id()::text, '')));
  select * into r from public.daily_reports where id = p_report for update;
  if not found or r.organization_id is distinct from public.auth_org_id() then
    perform public._fail('EC_DATI', 'rapportino non trovato');
  end if;
  if r.author_id is distinct from public.auth_profile_id() and not public.has_role('admin') then
    perform public._fail('EC_PERMESSO', 'solo l''autore può inviare il rapportino');
  end if;
  if r.status not in ('bozza', 'respinto') then
    perform public._fail('EC_STATO', 'il rapportino è già stato inviato');
  end if;
  if not public.can_access_site(r.site_id) then
    perform public._fail('EC_PERMESSO', 'cantiere non accessibile');
  end if;
  if not exists (select 1 from public.daily_report_workers where report_id = r.id) then
    perform public._fail('EC_DATI', 'indica almeno una persona presente');
  end if;
  if not exists (select 1 from public.daily_report_works where report_id = r.id and length(trim(description)) > 0) then
    perform public._fail('EC_DATI', 'descrivi almeno una lavorazione svolta');
  end if;

  v_prefix := 'report:' || r.id || ':line:';
  v_people := array(select w.employee_id from public.daily_report_workers w where w.report_id = r.id
                    union
                    select pr.employee_id from public.profiles pr where pr.id = r.author_id and pr.employee_id is not null);

  -- Righe da trattare, nell'ordine di articolo e riga (lock degli articoli in ordine di id).
  select array_agg(x.lid order by x.pid, x.lid) into v_lines from (
    select y.lid, min(y.pid::text) as pid from (
      select d.id as lid, d.product_id as pid
        from public.daily_report_materials d
       where d.report_id = r.id and d.source in ('magazzino', 'affidato')
      union all
      select split_part(substr(m.operation_key, length(v_prefix) + 1), ':', 1)::uuid, m.product_id
        from public.stock_movements m
       where m.organization_id = r.organization_id and m.source_type = 'rapportino' and m.source_id = r.id
         and left(m.operation_key, length(v_prefix)) = v_prefix
         and split_part(substr(m.operation_key, length(v_prefix) + 1), ':', 1)
             ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
    ) y group by y.lid
  ) x;

  perform public._lock_products(r.organization_id, array(
    select d.product_id from public.daily_report_materials d where d.report_id = r.id and d.source in ('magazzino', 'affidato')
    union
    select m.product_id from public.stock_movements m
     where m.organization_id = r.organization_id and m.source_type = 'rapportino' and m.source_id = r.id));

  foreach v_lid in array coalesce(v_lines, '{}') loop
    select * into line from public.daily_report_materials d where d.id = v_lid and d.report_id = r.id;
    v_has := found and line.source in ('magazzino', 'affidato');
    st := public._report_line_state(r.organization_id, r.id, v_lid);

    if st.moves = 0 then
      -- Primo scarico della riga.
      if not v_has then continue; end if;
      select * into p from public.products where id = line.product_id;
      if line.movement_id is not null then
        -- Riga storica (chiave precedente alla 0017) già scaricata da questo rapportino: nulla da fare,
        -- come prima della 0017.
        if exists (select 1 from public.stock_movements m
                    where m.id = line.movement_id and m.organization_id = r.organization_id
                      and m.source_type = 'rapportino' and m.source_id = r.id) then
          continue;
        end if;
        perform public._fail('EC_STATO', format('«%s»: la riga risulta collegata a un movimento che non le appartiene. Ricarica il rapportino', p.name));
      end if;
      if line.source = 'magazzino' then
        perform public._fail('EC_DATI', format('«%s»: il prelievo diretto da un magazzino fisso non è più ammesso. Sostituisci la riga con materiale affidato (furgone, squadra o magazzino del cantiere)', p.name));
      end if;
      select * into wf from public.warehouses where id = line.warehouse_id and organization_id = r.organization_id;
      if not found then
        perform public._fail('EC_DATI', format('«%s»: magazzino non valido', p.name));
      end if;
      if not wf.active then
        perform public._fail('EC_STATO', format('%s è chiuso: scegli un altro magazzino per «%s»', wf.name, p.name));
      end if;
      if not public._consume_allowed(r.organization_id, r.site_id, wf.id, 'rapportino', r.id, v_role, v_my_emp) then
        perform public._fail('EC_PERMESSO', format('«%s»: %s non è tra i magazzini ammessi per questo rapportino', p.name, wf.name));
      end if;
      if line.employee_id is null or not (line.employee_id = any(v_people)) then
        perform public._fail('EC_DATI', format('«%s»: chi ha usato il materiale deve essere tra i presenti del rapportino', p.name));
      end if;
      v_key := v_prefix || v_lid;
      v_mv := public._post_movement(r.organization_id, jsonb_build_object(
        'product_id', line.product_id, 'quantity', line.quantity, 'type', 'scarico_cantiere',
        'from_warehouse_id', wf.id, 'site_id', r.site_id, 'employee_id', line.employee_id,
        'reason', format('Materiali da rapportino %s', r.number), 'document_ref', r.number,
        'source_type', 'rapportino', 'source_id', r.id, 'operation_key', v_key));
      update public.daily_report_materials set movement_id = v_mv where id = line.id;
      v_created := v_created + 1;
      continue;
    end if;

    -- Riga già registrata: dati SOLO dai movimenti immutabili.
    if st.base_id is null then
      perform public._fail('EC_STATO', 'movimenti di una riga del rapportino incoerenti: contatta il titolare');
    end if;
    select * into p from public.products where id = st.product_id;
    if v_has and (line.product_id <> st.product_id or line.warehouse_id is distinct from st.origin_id
                  or line.employee_id is distinct from st.employee_id or line.movement_id is distinct from st.base_id) then
      perform public._fail('EC_STATO', format('«%s»: la riga non corrisponde più al suo scarico. Toglila e aggiungine una nuova', p.name));
    end if;
    v_want := case when v_has then line.quantity else 0 end;
    v_delta := v_want - st.net;
    if v_delta = 0 then continue; end if;
    select * into wf from public.warehouses where id = st.origin_id;
    v_key := v_prefix || v_lid || ':rettifica:' || st.moves;

    if v_delta > 0 then
      if wf.kind = any(v_perm) then
        perform public._fail('EC_DATI', format('«%s» era stato prelevato da %s (magazzino fisso): per usarne di più aggiungi una riga di materiale affidato', p.name, wf.name));
      end if;
      if not wf.active then
        perform public._fail('EC_STATO', format('%s, da cui era uscito «%s», è chiuso: per usarne di più aggiungi una riga da un magazzino aperto', wf.name, p.name));
      end if;
      if not public._consume_allowed(r.organization_id, r.site_id, wf.id, 'rapportino', r.id, v_role, v_my_emp) then
        perform public._fail('EC_PERMESSO', format('«%s»: %s non è più tra i magazzini ammessi per questo rapportino. Aggiungi una riga da un magazzino ammesso', p.name, wf.name));
      end if;
      if st.employee_id is null or not (st.employee_id = any(v_people)) then
        perform public._fail('EC_DATI', format('«%s»: chi lo aveva usato non è più tra i presenti. Aggiungi una riga nuova indicando chi ha usato il materiale', p.name));
      end if;
      perform public._post_movement(r.organization_id, jsonb_build_object(
        'product_id', st.product_id, 'quantity', v_delta, 'type', 'scarico_cantiere',
        'from_warehouse_id', wf.id, 'site_id', r.site_id, 'employee_id', st.employee_id,
        'reason', format('Rettifica rapportino %s: +%s', r.number, v_delta), 'document_ref', r.number,
        'source_type', 'rapportino', 'source_id', r.id, 'operation_key', v_key));
    else
      if not wf.active then
        perform public._fail('EC_STATO', format('%s, da cui era uscito «%s», è chiuso: il reso di %s non si può registrare. Avvisa il titolare: dalla scheda del rapportino userà «Regolarizza reso»',
                                                wf.name, p.name, -v_delta));
      end if;
      perform public._post_movement(r.organization_id, jsonb_build_object(
        'product_id', st.product_id, 'quantity', -v_delta, 'type', 'reso_cantiere',
        'to_warehouse_id', wf.id, 'site_id', r.site_id, 'employee_id', st.employee_id,
        'reason', format('Rettifica rapportino %s: reso di %s', r.number, -v_delta), 'document_ref', r.number,
        'source_type', 'rapportino', 'source_id', r.id, 'operation_key', v_key));
    end if;
    v_corr := v_corr + 1;
  end loop;

  update public.daily_reports
     set status = 'inviato', rejection_reason = '', submitted_at = now()
   where id = r.id;

  select name into v_site from public.sites where id = r.site_id;
  insert into public.notifications (organization_id, type, title, message, href, audience, site_id)
  values (r.organization_id, 'nuovo_rapportino', format('Nuovo rapportino %s', r.number),
          format('%s · %s scarichi di magazzino%s', v_site, v_created,
                 case when v_corr > 0 then format(', %s rettifiche', v_corr) else '' end),
          format('/rapportini/%s', r.id), array['admin'], r.site_id);
  perform public.write_audit(r.organization_id, 'rapportino.inviato', 'daily_report', r.id,
                             format('Inviato il rapportino %s (%s scarichi)', r.number, v_created));
  if v_corr > 0 then
    perform public.write_audit(r.organization_id, 'rapportino.rettifica_consumi', 'daily_report', r.id,
                               format('Rettifica dei consumi del rapportino %s: %s movimenti di correzione', r.number, v_corr));
  end if;
  return v_created + v_corr;
end $$;

-- -----------------------------------------------------------------------------
-- 6. Regolarizzazione del reso (solo titolare)
-- -----------------------------------------------------------------------------
-- Quando il magazzino d'origine di una riga è chiuso, l'invio rifiuta il reso.
-- Il titolare sceglie una destinazione (fisso o temporaneo aperto) e scrive il
-- motivo. Articolo, quantità e utilizzatore vengono dal registro immutabile; la
-- chiave del movimento è quella che userebbe l'invio (…:rettifica:{n}), quindi
-- il reinvio successivo trova il netto allineato e non registra un secondo reso.
-- Registro delle richieste (immutabile) per l'idempotenza persistente.
create table public.report_return_regularizations (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  operation_key   text not null,
  report_id       uuid not null,
  line_id         uuid not null,
  movement_id     uuid not null,
  from_warehouse_id uuid not null,
  to_warehouse_id uuid not null,
  quantity        numeric(14,3) not null check (quantity > 0),
  reason          text not null check (length(reason) between 5 and 500),
  profile_id      uuid,
  created_at      timestamptz not null default now(),
  primary key (organization_id, operation_key),
  constraint report_return_regularizations_movement_key unique (movement_id),
  constraint report_return_regularizations_report_same_org
    foreign key (organization_id, report_id) references public.daily_reports (organization_id, id),
  constraint report_return_regularizations_movement_same_org
    foreign key (organization_id, movement_id) references public.stock_movements (organization_id, id),
  constraint report_return_regularizations_to_same_org
    foreign key (organization_id, to_warehouse_id) references public.warehouses (organization_id, id),
  constraint report_return_regularizations_from_same_org
    foreign key (organization_id, from_warehouse_id) references public.warehouses (organization_id, id)
);
alter table public.report_return_regularizations enable row level security;
-- Nessuna policy: dalle API non si legge né si scrive; si scrive solo dalla funzione.
revoke all on table public.report_return_regularizations from public, anon, authenticated;
create trigger report_return_regularizations_00_immutable before update or delete on public.report_return_regularizations
  for each row execute function public.guard_ledger_immutable();
create trigger report_return_regularizations_00_no_truncate before truncate on public.report_return_regularizations
  for each statement execute function public.guard_ledger_immutable();

-- p: { operation_key (UUID), report_id, line_id, to_warehouse_id, quantity (quella
--      mostrata al titolare: deve coincidere con quella calcolata dal server), reason }
-- Restituisce { movement_id, quantity, duplicate }.
create or replace function public.regularize_report_return(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_org    uuid := public.auth_org_id();
  v_key    text;
  v_report uuid;
  v_line   uuid;
  v_to     uuid;
  v_qty    numeric;
  v_reason text;
  ex       public.report_return_regularizations;
  r        public.daily_reports;
  line     public.daily_report_materials;
  v_has    boolean;
  st       record;
  wf       public.warehouses;
  wt       public.warehouses;
  pr       public.products;
  v_delta  numeric;
  v_mv     uuid;
begin
  perform pg_advisory_xact_lock(hashtext('mov:' || coalesce(public.auth_org_id()::text, '')));
  if v_org is null or not public.has_role('admin') then
    perform public._fail('EC_PERMESSO', 'solo il titolare regolarizza i resi');
  end if;
  if p is null or jsonb_typeof(p) <> 'object' then
    perform public._fail('EC_DATI', 'richiesta non valida');
  end if;
  v_key := public._op_key('regolarizza', p->>'operation_key');
  v_report := public._as_uuid(p->>'report_id', 'Rapportino');
  v_line := public._as_uuid(p->>'line_id', 'Riga materiale');
  v_to := public._as_uuid(p->>'to_warehouse_id', 'Magazzino di destinazione');
  v_qty := public._as_qty(p->>'quantity');
  v_reason := left(trim(coalesce(p->>'reason', '')), 500);
  if v_report is null or v_line is null or v_to is null then
    perform public._fail('EC_DATI', 'indica rapportino, riga e magazzino di destinazione');
  end if;
  if length(v_reason) < 5 then
    perform public._fail('EC_DATI', 'scrivi il motivo della regolarizzazione (almeno 5 caratteri)');
  end if;

  -- Idempotenza persistente: stessa chiave e stesso contenuto → duplicato; diverso → EC_CHIAVE.
  select * into ex from public.report_return_regularizations where organization_id = v_org and operation_key = v_key;
  if found then
    if ex.report_id = v_report and ex.line_id = v_line and ex.to_warehouse_id = v_to
       and ex.quantity = v_qty and ex.reason = v_reason then
      return jsonb_build_object('movement_id', ex.movement_id, 'quantity', ex.quantity, 'duplicate', true);
    end if;
    perform public._fail('EC_CHIAVE', 'questa regolarizzazione risulta già registrata con dati diversi: nulla è stato modificato');
  end if;

  select * into r from public.daily_reports where id = v_report and organization_id = v_org for update;
  if not found then
    perform public._fail('EC_DATI', 'rapportino non trovato');
  end if;
  if r.status not in ('bozza', 'respinto') then
    perform public._fail('EC_STATO', 'il rapportino è già stato inviato: nulla da regolarizzare');
  end if;
  st := public._report_line_state(v_org, r.id, v_line);
  if st.moves = 0 or st.base_id is null then
    perform public._fail('EC_DATI', 'la riga non ha scarichi registrati: nulla da regolarizzare');
  end if;
  select * into line from public.daily_report_materials d where d.id = v_line and d.report_id = r.id;
  v_has := found and line.source in ('magazzino', 'affidato');
  v_delta := case when v_has then line.quantity else 0 end - st.net;
  if v_delta >= 0 then
    perform public._fail('EC_STATO', 'per questa riga non c''è un reso da regolarizzare');
  end if;
  select * into wf from public.warehouses where id = st.origin_id;
  if wf.active then
    perform public._fail('EC_STATO', format('%s è aperto: il reso si registra con l''invio del rapportino', wf.name));
  end if;
  if v_qty <> -v_delta then
    perform public._fail('EC_DATI', format('la quantità da regolarizzare è %s, non %s: ricarica la pagina', -v_delta, v_qty));
  end if;
  select * into wt from public.warehouses where id = v_to and organization_id = v_org;
  if not found then
    perform public._fail('EC_DATI', 'magazzino di destinazione non valido');
  end if;
  if not wt.active then
    perform public._fail('EC_STATO', format('%s è chiuso: scegli un magazzino aperto', wt.name));
  end if;
  select * into pr from public.products where id = st.product_id;

  perform public._lock_products(v_org, array[st.product_id]);
  v_mv := public._post_movement(v_org, jsonb_build_object(
    'product_id', st.product_id, 'quantity', v_qty, 'type', 'reso_cantiere',
    'to_warehouse_id', wt.id, 'site_id', r.site_id, 'employee_id', st.employee_id,
    'reason', format('Regolarizzazione reso: %s', v_reason), 'document_ref', r.number,
    'source_type', 'rapportino', 'source_id', r.id,
    'operation_key', 'report:' || r.id || ':line:' || v_line || ':rettifica:' || st.moves));
  insert into public.report_return_regularizations (organization_id, operation_key, report_id, line_id, movement_id,
                                                    from_warehouse_id, to_warehouse_id, quantity, reason, profile_id)
  values (v_org, v_key, r.id, v_line, v_mv, wf.id, wt.id, v_qty, v_reason, public.auth_profile_id());
  perform public.write_audit(v_org, 'rapportino.regolarizzazione_reso', 'daily_report', r.id,
                             format('Rapportino %s: reso di %s %s verso %s (origine chiusa %s). Motivo: %s',
                                    r.number, v_qty, pr.name, wt.name, wf.name, v_reason),
                             jsonb_build_object('line_id', v_line, 'movement_id', v_mv, 'from_warehouse_id', wf.id,
                                                'to_warehouse_id', wt.id, 'quantity', v_qty, 'employee_id', st.employee_id,
                                                'reason', v_reason));
  return jsonb_build_object('movement_id', v_mv, 'quantity', v_qty, 'duplicate', false);
end $$;

-- -----------------------------------------------------------------------------
-- 7a. register_stock_movement (stessa firma)
-- -----------------------------------------------------------------------------
-- Rispetto alla 0006:
--   * lo scarico verso un cantiere parte solo da un magazzino temporaneo
--     ammesso (_consume_allowed, contesto «consumo»), per tutti i ruoli e
--     anche in modalità manuale;
--   * employee_id = chi ha usato il materiale (_material_user), solo per gli
--     scarichi; user_id resta chi registra;
--   * idempotenza su tutto il contenuto: stessa chiave con cantiere, fornitore,
--     persona, causale o documento diversi → EC_CHIAVE.
create or replace function public.register_stock_movement(p_movement jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_org      uuid := public.auth_org_id();
  v_role     text := public.auth_role();
  v_my_emp   uuid := public.auth_employee_id();
  v_type     text;
  v_mode     text;
  v_site     uuid;
  v_from     uuid;
  v_to       uuid;
  v_key      text;
  v_product  uuid;
  v_supplier uuid;
  v_req_emp  uuid;
  v_employee uuid;
  v_reason   text;
  v_docref   text;
  v_existing public.stock_movements;
  v_id       uuid;
  wf         public.warehouses;
begin
  perform pg_advisory_xact_lock(hashtext('mov:' || coalesce(public.auth_org_id()::text, '')));
  if v_org is null then
    perform public._fail('EC_PERMESSO', 'utente non autenticato o profilo non attivo');
  end if;
  if p_movement is null or jsonb_typeof(p_movement) <> 'object' then
    perform public._fail('EC_DATI', 'movimento non valido');
  end if;
  v_type := p_movement->>'type';
  if v_type is null or v_type not in ('carico_iniziale','acquisto','scarico_cantiere','reso_cantiere','trasferimento','rettifica','reso_fornitore') then
    perform public._fail('EC_DATI', 'tipo di movimento non valido (affidamento e rientro si registrano come operazione)');
  end if;
  if v_role = 'operaio' or v_role is null then
    perform public._fail('EC_PERMESSO', 'l''operaio non scarica dal magazzino: dichiara i materiali nel lavoro o nel rapportino');
  end if;
  v_mode := coalesce(nullif(p_movement->>'mode', ''),
                     case when v_type = 'scarico_cantiere' and v_role <> 'admin' then 'consumo' else 'manuale' end);
  if v_mode = 'consumo' then
    if v_type <> 'scarico_cantiere' then
      perform public._fail('EC_DATI', 'il consumo è uno scarico verso un cantiere');
    end if;
  elsif v_mode = 'manuale' then
    if v_role <> 'admin' and v_type <> 'reso_cantiere' then
      perform public._fail('EC_PERMESSO', 'operazione di magazzino non consentita per il tuo ruolo');
    end if;
  else
    perform public._fail('EC_DATI', 'modalità non valida');
  end if;

  v_product := public._as_uuid(p_movement->>'product_id', 'Articolo');
  v_site := public._as_uuid(p_movement->>'site_id', 'Cantiere');
  v_from := public._as_uuid(p_movement->>'from_warehouse_id', 'Magazzino di origine');
  v_to := public._as_uuid(p_movement->>'to_warehouse_id', 'Magazzino di destinazione');
  v_supplier := public._as_uuid(p_movement->>'supplier_id', 'Fornitore');
  v_req_emp := public._as_uuid(p_movement->>'employee_id', 'Persona');
  v_reason := left(coalesce(p_movement->>'reason', ''), 500);
  v_docref := left(coalesce(p_movement->>'document_ref', ''), 100);
  v_key := public._op_key(case when v_mode = 'consumo' then 'consumo' else 'manual' end, p_movement->>'operation_key');

  if v_role <> 'admin' then
    if v_site is null or not public.can_access_site(v_site) then
      perform public._fail('EC_PERMESSO', 'cantiere non accessibile');
    end if;
    -- Il magazzino di origine di uno scarico lo decide _consume_allowed (più sotto).
    if (v_from is not null and v_type <> 'scarico_cantiere' and not public.can_access_warehouse(v_from))
       or (v_to is not null and not public.can_access_warehouse(v_to)) then
      perform public._fail('EC_PERMESSO', 'magazzino non accessibile');
    end if;
    if v_supplier is not null then
      perform public._fail('EC_PERMESSO', 'il fornitore si indica solo dal titolare');
    end if;
  end if;
  -- Idempotenza su tutto il contenuto (prodotto, quantità, tipo e magazzini li confronta
  -- _post_movement), dopo i controlli di accesso e prima delle regole nuove: un reinvio
  -- di un movimento già registrato (anche prima della 0017) resta un duplicato.
  -- Chi ha usato: i movimenti precedenti alla 0017 non lo registravano (null).
  select * into v_existing from public.stock_movements where organization_id = v_org and operation_key = v_key;
  if found then
    if v_existing.site_id is distinct from v_site or v_existing.supplier_id is distinct from v_supplier
       or v_existing.reason <> v_reason or v_existing.document_ref <> v_docref
       or (v_existing.employee_id is null and v_req_emp is not null)
       or (v_existing.employee_id is not null
           and v_existing.employee_id is distinct from case when v_type = 'scarico_cantiere' then coalesce(v_req_emp, v_my_emp) else v_req_emp end) then
      perform public._fail('EC_CHIAVE', 'questa operazione risulta già registrata con dati diversi: nulla è stato modificato. Ricarica la pagina e controlla i movimenti');
    end if;
    return public._post_movement(v_org, jsonb_build_object(
      'product_id', v_product, 'quantity', p_movement->>'quantity', 'type', v_type,
      'from_warehouse_id', v_from, 'to_warehouse_id', v_to, 'operation_key', v_key));
  end if;

  if v_type = 'rettifica' and length(trim(v_reason)) < 3 then
    perform public._fail('EC_DATI', 'rettifica: scrivi la causale (almeno 3 caratteri)');
  end if;
  if v_type = 'reso_fornitore' and v_supplier is null then
    perform public._fail('EC_DATI', 'reso a fornitore: indica il fornitore');
  end if;
  if v_type not in ('acquisto', 'reso_fornitore') and v_supplier is not null then
    perform public._fail('EC_DATI', 'il fornitore si indica solo per acquisti e resi a fornitore');
  end if;

  -- 0017: lo scarico verso il cantiere parte solo da un magazzino temporaneo ammesso.
  if v_type = 'scarico_cantiere' then
    select * into wf from public.warehouses where id = v_from and organization_id = v_org;
    if not found then
      perform public._fail('EC_DATI', 'magazzino di origine non valido');
    end if;
    if wf.kind in ('principale', 'deposito') then
      perform public._fail('EC_DATI', format('lo scarico verso un cantiere si fa solo da un furgone, una squadra o il magazzino del cantiere, non da %s: prima affida il materiale', wf.name));
    end if;
    if v_site is null then
      perform public._fail('EC_DATI', 'indica il cantiere');
    end if;
    if not public._consume_allowed(v_org, v_site, wf.id, 'consumo', null, v_role, v_my_emp) then
      perform public._fail('EC_PERMESSO', format('non puoi consumare da %s per questo cantiere', wf.name));
    end if;
    v_employee := public._material_user(v_org, v_role, v_my_emp, v_req_emp);
  elsif v_req_emp is not null then
    perform public._fail('EC_DATI', 'chi ha usato il materiale si indica solo per i consumi');
  end if;

  perform public._lock_products(v_org, array[v_product]);
  v_id := public._post_movement(v_org, jsonb_build_object(
    'product_id', v_product, 'quantity', p_movement->>'quantity', 'type', v_type,
    'from_warehouse_id', v_from, 'to_warehouse_id', v_to, 'site_id', v_site,
    'supplier_id', v_supplier, 'employee_id', v_employee,
    'reason', v_reason, 'document_ref', v_docref,
    'source_type', case when v_mode = 'consumo' then 'consumo' else 'manuale' end,
    'operation_key', v_key,
    'client_recorded_at', p_movement->>'client_recorded_at'));
  perform public.write_audit(v_org, case when v_mode = 'consumo' then 'magazzino.consumo' else 'magazzino.movimento' end,
                             'stock_movement', v_id, format('Movimento %s di %s', v_type, p_movement->>'quantity'),
                             p_movement - 'unit_cost' - 'user_id' - 'occurred_at');
  return v_id;
end $$;

-- -----------------------------------------------------------------------------
-- 7b. register_stock_operation (ricreata dalla 0007)
-- -----------------------------------------------------------------------------
-- Rispetto alla 0007:
--   * consumo: solo da un magazzino temporaneo ammesso (_consume_allowed,
--     contesto «consumo»), anche per il titolare;
--   * persona: chi non è titolare indica solo sé stesso (EC_PERMESSO); nel
--     consumo è chi ha usato il materiale (_material_user);
--   * idempotenza su TUTTO il contenuto normalizzato, come viene salvato: tipo,
--     magazzini (dopo _site_warehouse), cantiere, persona, fornitore, motivo,
--     note, riferimento, verso della rettifica (dai magazzini), righe e
--     quantità. Vale anche per le operazioni registrate prima della 0017.
--     client_recorded_at è un metadato e non si confronta.
create or replace function public.register_stock_operation(p_operation jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_org       uuid := public.auth_org_id();
  v_role      text := public.auth_role();
  v_my_emp    uuid := public.auth_employee_id();
  v_kind      text;
  v_label     text;
  v_key       text;
  v_lines     jsonb;
  v_products  uuid[];
  v_qtys      numeric[];
  v_distinct  integer;
  v_n         integer;
  v_from      uuid;
  v_to        uuid;
  v_site      uuid;
  v_req_site  uuid;
  v_derived   uuid;
  v_supplier  uuid;
  v_req_emp   uuid;
  v_employee  uuid;
  v_adjust    text;
  v_reason    text;
  v_note      text;
  v_docref    text;
  v_number    text;
  v_op        public.stock_operations;
  v_op_id     uuid;
  wf          public.warehouses;
  wt          public.warehouses;
  s           public.sites;
  sup         public.suppliers;
  emp         public.employees;
  v_temp      public.warehouses;
  v_client_at timestamptz;
  v_perm      text[] := array['principale', 'deposito'];
  i           integer;
  v_mv        uuid;
  v_result    jsonb := '[]'::jsonb;
begin
  perform pg_advisory_xact_lock(hashtext('mov:' || coalesce(public.auth_org_id()::text, '')));
  if v_org is null then
    perform public._fail('EC_PERMESSO', 'utente non autenticato o profilo non attivo');
  end if;
  if p_operation is null or jsonb_typeof(p_operation) <> 'object' then
    perform public._fail('EC_DATI', 'operazione non valida');
  end if;
  v_kind := p_operation->>'kind';
  if v_kind is null or v_kind not in ('carico','acquisto','trasferimento','affidamento','rientro',
                                      'consumo','rettifica','reso_fornitore','reso_cantiere') then
    perform public._fail('EC_DATI', 'tipo di operazione non valido');
  end if;
  v_label := public._operation_label(v_kind);
  if not public._can_stock_operation(v_role, v_kind) then
    perform public._fail('EC_PERMESSO', format('%s: operazione non consentita per il tuo ruolo', v_label));
  end if;
  v_key := public._op_key('op', p_operation->>'operation_key');

  -- Righe: 1–100, ordinate per articolo, un articolo una sola volta.
  v_lines := p_operation->'lines';
  if v_lines is null or jsonb_typeof(v_lines) <> 'array' or jsonb_array_length(v_lines) = 0 then
    perform public._fail('EC_DATI', 'aggiungi almeno un articolo');
  end if;
  if jsonb_array_length(v_lines) > 100 then
    perform public._fail('EC_DATI', 'al massimo 100 articoli per operazione');
  end if;
  select array_agg(x.pid order by x.pid), array_agg(x.q order by x.pid), count(distinct x.pid), count(*)
    into v_products, v_qtys, v_distinct, v_n
  from (select public._as_uuid(l->>'product_id', 'Articolo') as pid, public._as_qty(l->>'quantity') as q
        from jsonb_array_elements(v_lines) l) x;
  if array_position(v_products, null) is not null then
    perform public._fail('EC_DATI', 'indica l''articolo di ogni riga');
  end if;
  if v_distinct <> v_n then
    perform public._fail('EC_DATI', 'un articolo compare due volte: unisci le righe in una sola');
  end if;

  -- Origine e destinazione per tipo (la rettifica usa un solo magazzino e un verso).
  v_from := public._as_uuid(p_operation->>'from_warehouse_id', 'Magazzino di origine');
  v_to := public._as_uuid(p_operation->>'to_warehouse_id', 'Magazzino di destinazione');
  v_req_site := public._as_uuid(p_operation->>'site_id', 'Cantiere');
  v_site := v_req_site;
  if v_kind in ('carico', 'acquisto', 'reso_cantiere') then
    v_from := null;
  elsif v_kind in ('consumo', 'reso_fornitore') then
    v_to := null;
  elsif v_kind = 'rettifica' then
    if v_from is not null and v_to is not null and v_from <> v_to then
      perform public._fail('EC_DATI', 'rettifica: si registra su un solo magazzino');
    end if;
    v_adjust := p_operation->>'adjustment';
    if v_adjust is null or v_adjust not in ('aumento', 'diminuzione') then
      perform public._fail('EC_DATI', 'rettifica: indica se la quantità aumenta o diminuisce');
    end if;
    if v_adjust = 'aumento' then
      v_to := coalesce(v_from, v_to); v_from := null;
    else
      v_from := coalesce(v_from, v_to); v_to := null;
    end if;
  end if;

  -- Magazzino di cantiere: se manca per affidamento o consumo verso un cantiere, lo crea il server.
  if v_kind = 'affidamento' and v_to is null and v_site is not null then
    v_to := public._site_warehouse(v_org, v_site);
  elsif v_kind = 'consumo' and v_from is null and v_site is not null then
    v_from := public._site_warehouse(v_org, v_site);
  end if;

  -- Contenuto normalizzato, come verrà salvato (senza verifiche di stato: un
  -- reinvio di un'operazione già registrata resta un duplicato anche se nel
  -- frattempo un magazzino è stato chiuso).
  select * into wf from public.warehouses where id = v_from and organization_id = v_org;
  select * into wt from public.warehouses where id = v_to and organization_id = v_org;
  if v_kind not in ('consumo', 'reso_cantiere') then
    v_derived := case v_kind when 'affidamento' then wt.site_id when 'rientro' then wf.site_id end;
    v_site := v_derived;
  end if;
  v_supplier := public._as_uuid(p_operation->>'supplier_id', 'Fornitore');
  v_req_emp := public._as_uuid(p_operation->>'employee_id', 'Dipendente');
  v_employee := v_req_emp;
  if v_kind = 'affidamento' then v_employee := coalesce(v_employee, wt.responsible_employee_id); end if;
  if v_kind = 'consumo' then v_employee := coalesce(v_employee, v_my_emp); end if;
  v_reason := left(trim(coalesce(p_operation->>'reason', '')), 500);
  v_note := left(trim(coalesce(p_operation->>'note', '')), 500);
  v_docref := left(trim(coalesce(p_operation->>'document_ref', '')), 100);

  -- Idempotenza a livello di operazione: tutto il contenuto uguale → duplicato, altrimenti EC_CHIAVE.
  select * into v_op from public.stock_operations where organization_id = v_org and operation_key = v_key;
  if found then
    if v_op.kind <> v_kind
       or v_op.from_warehouse_id is distinct from v_from or v_op.to_warehouse_id is distinct from v_to
       or v_op.site_id is distinct from v_site
       or v_op.supplier_id is distinct from v_supplier
       or v_op.employee_id is distinct from v_employee
       or v_op.reason <> v_reason or v_op.note <> v_note or v_op.document_ref <> v_docref
       or v_op.count_id is not null or v_op.adjustment_reason is not null
       or (select count(*) from public.stock_movements m where m.operation_id = v_op.id) <> v_n
       or exists (select 1 from unnest(v_products, v_qtys) as l(pid, q)
                  where not exists (select 1 from public.stock_movements m
                                    where m.operation_id = v_op.id and m.product_id = l.pid and m.quantity = l.q)) then
      perform public._fail('EC_CHIAVE', 'questa operazione risulta già registrata con dati diversi: nulla è stato modificato. Ricarica la pagina e controlla i movimenti');
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'seq', m.seq, 'product_id', m.product_id, 'quantity', m.quantity) order by m.seq), '[]'::jsonb)
      into v_result from public.stock_movements m where m.operation_id = v_op.id;
    return jsonb_build_object('id', v_op.id, 'number', v_op.number, 'duplicate', true, 'movements', v_result);
  end if;

  -- Magazzini ammessi per tipo.
  if v_from is not null then
    if wf.id is null then perform public._fail('EC_DATI', 'magazzino non valido: scegline uno dall''elenco'); end if;
    if not wf.active then perform public._fail('EC_STATO', format('%s è chiuso: scegli un altro magazzino', wf.name)); end if;
  end if;
  if v_to is not null then
    if wt.id is null then perform public._fail('EC_DATI', 'magazzino non valido: scegline uno dall''elenco'); end if;
    if not wt.active then perform public._fail('EC_STATO', format('%s è chiuso: scegli un altro magazzino', wt.name)); end if;
  end if;
  if v_kind = 'rettifica' and v_from is null and v_to is null then
    perform public._fail('EC_DATI', 'rettifica: indica il magazzino');
  end if;
  if v_kind in ('carico', 'acquisto', 'reso_cantiere', 'trasferimento', 'rientro') then
    if v_to is null then perform public._fail('EC_DATI', format('%s: indica il magazzino di destinazione', v_label)); end if;
    if not (wt.kind = any(v_perm)) then
      perform public._fail('EC_DATI', format('%s: il magazzino di destinazione deve essere un magazzino fisso (principale o deposito), non %s', v_label, wt.name));
    end if;
  end if;
  if v_kind in ('reso_fornitore', 'trasferimento', 'affidamento') then
    if v_from is null then perform public._fail('EC_DATI', format('%s: indica il magazzino di origine', v_label)); end if;
    if not (wf.kind = any(v_perm)) then
      perform public._fail('EC_DATI', format('%s: il magazzino di origine deve essere un magazzino fisso (principale o deposito), non %s', v_label, wf.name));
    end if;
  end if;
  if v_kind = 'trasferimento' and v_from = v_to then
    perform public._fail('EC_DATI', 'trasferimento: origine e destinazione devono essere diverse');
  end if;
  if v_kind = 'affidamento' then
    if v_to is null then perform public._fail('EC_DATI', 'affidamento: indica il magazzino di destinazione'); end if;
    if wt.kind = any(v_perm) then
      perform public._fail('EC_DATI', format('affidamento: il magazzino di destinazione deve essere un furgone, una squadra o un magazzino di cantiere, non %s', wt.name));
    end if;
  end if;
  if v_kind in ('rientro', 'consumo') then
    if v_from is null then perform public._fail('EC_DATI', format('%s: indica il magazzino di origine', v_label)); end if;
    if wf.kind = any(v_perm) then
      perform public._fail('EC_DATI', format('%s: il magazzino di origine deve essere un furgone, una squadra o un magazzino di cantiere, non %s', v_label, wf.name));
    end if;
  end if;

  -- Cantiere: indicato per consumo e reso; per affidamento e rientro è quello del magazzino temporaneo.
  if v_kind in ('consumo', 'reso_cantiere') then
    if v_site is null then perform public._fail('EC_DATI', format('%s: indica il cantiere', v_label)); end if;
    select * into s from public.sites where id = v_site and organization_id = v_org;
    if not found or s.deleted_at is not null then perform public._fail('EC_DATI', 'seleziona un cantiere valido'); end if;
    if v_kind = 'consumo' and wf.kind = 'cantiere' and wf.site_id is distinct from v_site then
      perform public._fail('EC_DATI', format('%s: il materiale di %s si usa solo nel suo cantiere', v_label, wf.name));
    end if;
  elsif v_req_site is not null and v_req_site is distinct from v_derived then
    perform public._fail('EC_DATI', case when v_derived is null
      then format('%s: questa operazione non riguarda un cantiere', v_label)
      else format('%s: il cantiere è quello del magazzino scelto', v_label) end);
  end if;

  -- Fornitore: obbligatorio per acquisto e reso a fornitore, non previsto altrove.
  if v_kind in ('acquisto', 'reso_fornitore') then
    if v_supplier is null then perform public._fail('EC_DATI', format('%s: indica il fornitore', v_label)); end if;
    select * into sup from public.suppliers where id = v_supplier and organization_id = v_org;
    if not found then perform public._fail('EC_DATI', 'fornitore non trovato: scegline uno dall''elenco'); end if;
    if v_kind = 'acquisto' and not sup.active then
      perform public._fail('EC_STATO', format('%s non è attivo: scegli un altro fornitore', sup.name));
    end if;
  elsif v_supplier is not null then
    perform public._fail('EC_DATI', 'il fornitore si indica solo per acquisti e resi a fornitore');
  end if;

  -- Persona: a chi è affidato (predefinito il responsabile) o chi ha usato (consumo).
  -- 0017: nel consumo chi non è titolare indica solo sé stesso (_material_user); gli altri tipi restano come prima.
  if v_kind = 'consumo' and v_role <> 'admin' and v_req_emp is not null and v_req_emp is distinct from v_my_emp then
    perform public._fail('EC_PERMESSO', 'puoi registrare solo il materiale che hai usato tu: per un collega lo indica il rapportino o il titolare');
  end if;
  if v_kind = 'consumo' then
    v_employee := public._material_user(v_org, v_role, v_my_emp, v_req_emp);
  end if;
  if v_kind = 'affidamento' and v_employee is null then
    perform public._fail('EC_DATI', format('affidamento: %s non ha un responsabile. Indicalo prima di affidare materiale', wt.name));
  end if;
  if v_employee is not null then
    select * into emp from public.employees where id = v_employee and organization_id = v_org;
    if not found then perform public._fail('EC_DATI', 'dipendente non trovato: scegline uno dall''elenco'); end if;
    if emp.status = 'non_attivo' then
      perform public._fail('EC_STATO', format('%s %s non è attivo: scegli un''altra persona', emp.first_name, emp.last_name));
    end if;
  end if;

  if v_kind = 'rettifica' and length(v_reason) < 3 then
    perform public._fail('EC_DATI', 'rettifica: scrivi il motivo (ad esempio «differenza da inventario fisico»)');
  end if;
  begin
    v_client_at := nullif(p_operation->>'client_recorded_at', '')::timestamptz;
  exception when others then
    perform public._fail('EC_DATI', 'ora del dispositivo non valida');
  end;

  -- Consumo: solo da un magazzino temporaneo ammesso per il cantiere (tutti i ruoli).
  if v_kind = 'consumo' and not public._consume_allowed(v_org, v_site, wf.id, 'consumo', null, v_role, v_my_emp) then
    perform public._fail('EC_PERMESSO', format('%s: puoi usare solo i magazzini temporanei ammessi per questo cantiere', v_label));
  end if;

  -- Perimetro dell'utente: magazzino temporaneo e cantiere.
  if v_role <> 'admin' then
    if v_kind = 'affidamento' then v_temp := wt;
    elsif v_kind = 'rientro' then v_temp := wf;
    end if;
    if v_temp.id is not null and not public.can_access_warehouse(v_temp.id) then
      perform public._fail('EC_PERMESSO', format('%s: puoi usare solo i magazzini temporanei di cui sei responsabile o dei tuoi cantieri', v_label));
    end if;
    if v_site is not null and not public.can_access_site(v_site) then
      perform public._fail('EC_PERMESSO', 'non hai accesso a questo cantiere');
    end if;
  end if;

  -- Righe senza testata con le stesse chiavi: stato incoerente, meglio fermarsi.
  if exists (select 1 from public.stock_movements m
             where m.organization_id = v_org and m.operation_key = any(
               array(select v_key || ':line:' || g from generate_series(1, v_n) g))) then
    perform public._fail('EC_CHIAVE', 'righe dell''operazione già presenti: ricarica la pagina e controlla i movimenti');
  end if;

  perform public._lock_products(v_org, v_products);

  -- Testata e righe nella stessa transazione: tutto o niente.
  v_number := public.next_document_number(v_org, 'operazioni', 'MOV');
  begin
    insert into public.stock_operations (
      organization_id, number, kind, from_warehouse_id, to_warehouse_id, site_id, supplier_id, employee_id,
      plate_snapshot, note, reason, document_ref, user_id, operation_key, occurred_at, client_recorded_at
    ) values (
      v_org, v_number, v_kind, v_from, v_to, v_site, v_supplier, v_employee,
      case when wf.kind = 'furgone' then wf.plate when wt.kind = 'furgone' then wt.plate end,
      v_note, v_reason, v_docref, public.auth_profile_id(), v_key, now(), v_client_at
    ) returning id into v_op_id;
  exception when unique_violation then
    perform public._fail('EC_CHIAVE', 'duplicato: operazione già registrata. Ricarica la pagina e controlla i movimenti');
  end;

  for i in 1 .. v_n loop
    v_mv := public._post_movement(v_org, jsonb_build_object(
      'product_id', v_products[i], 'quantity', v_qtys[i], 'type', public._operation_movement_type(v_kind),
      'from_warehouse_id', v_from, 'to_warehouse_id', v_to, 'site_id', v_site,
      'supplier_id', v_supplier, 'employee_id', v_employee, 'operation_id', v_op_id,
      'reason', coalesce(nullif(v_reason, ''), nullif(v_note, ''), v_label || ' ' || v_number),
      'document_ref', coalesce(nullif(v_docref, ''), v_number),
      'source_type', 'operazione', 'source_id', v_op_id,
      'operation_key', v_key || ':line:' || i,
      'client_recorded_at', v_client_at));
  end loop;

  perform public.write_audit(v_org, 'magazzino.operazione', 'stock_operation', v_op_id,
                             format('%s %s: %s %s', v_label, v_number, v_n, case when v_n = 1 then 'articolo' else 'articoli' end));
  select coalesce(jsonb_agg(jsonb_build_object('id', m.id, 'seq', m.seq, 'product_id', m.product_id, 'quantity', m.quantity) order by m.seq), '[]'::jsonb)
    into v_result from public.stock_movements m where m.operation_id = v_op_id;
  return jsonb_build_object('id', v_op_id, 'number', v_number, 'duplicate', false, 'movements', v_result);
end $$;

-- -----------------------------------------------------------------------------
-- 7c. assign_and_consume (solo titolare): affida e consuma in una transazione
-- -----------------------------------------------------------------------------
-- Per il materiale preso dal magazzino fisso e usato subito: un affidamento al
-- magazzino temporaneo e un consumo da lì, due testate distinte.
-- Chiavi: affcons:{uuid}:aff e affcons:{uuid}:con; righe …:line:{n}.
-- p: { operation_key, from_warehouse_id (fisso), to_warehouse_id (temporaneo) o
--      solo site_id (magazzino del cantiere), site_id (cantiere del consumo),
--      employee_id (chi ha usato: obbligatorio), reason (obbligatorio), note,
--      document_ref, client_recorded_at, lines: [{ product_id, quantity }] }.
-- Restituisce { affidamento: {id, number}, consumo: {id, number}, duplicate }.
create or replace function public.assign_and_consume(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_org       uuid := public.auth_org_id();
  v_my_emp    uuid := public.auth_employee_id();
  v_base      text;
  v_aff_key   text;
  v_con_key   text;
  v_lines     jsonb;
  v_products  uuid[];
  v_qtys      numeric[];
  v_distinct  integer;
  v_n         integer;
  v_from      uuid;
  v_to        uuid;
  v_site      uuid;
  v_req_emp   uuid;
  v_employee  uuid;
  v_resp      uuid;
  v_reason    text;
  v_note      text;
  v_docref    text;
  v_client_at timestamptz;
  aff         public.stock_operations;
  con         public.stock_operations;
  wf          public.warehouses;
  wt          public.warehouses;
  s           public.sites;
  v_aff_id    uuid;
  v_con_id    uuid;
  v_aff_num   text;
  v_con_num   text;
  v_plate     text;
  i           integer;
begin
  perform pg_advisory_xact_lock(hashtext('mov:' || coalesce(public.auth_org_id()::text, '')));
  if v_org is null or not public.has_role('admin') then
    perform public._fail('EC_PERMESSO', 'affida e consuma è riservato al titolare');
  end if;
  if p is null or jsonb_typeof(p) <> 'object' then
    perform public._fail('EC_DATI', 'operazione non valida');
  end if;
  v_base := public._op_key('affcons', p->>'operation_key');
  v_aff_key := v_base || ':aff';
  v_con_key := v_base || ':con';

  v_lines := p->'lines';
  if v_lines is null or jsonb_typeof(v_lines) <> 'array' or jsonb_array_length(v_lines) = 0 then
    perform public._fail('EC_DATI', 'aggiungi almeno un articolo');
  end if;
  if jsonb_array_length(v_lines) > 100 then
    perform public._fail('EC_DATI', 'al massimo 100 articoli per operazione');
  end if;
  select array_agg(x.pid order by x.pid), array_agg(x.q order by x.pid), count(distinct x.pid), count(*)
    into v_products, v_qtys, v_distinct, v_n
  from (select public._as_uuid(l->>'product_id', 'Articolo') as pid, public._as_qty(l->>'quantity') as q
        from jsonb_array_elements(v_lines) l) x;
  if array_position(v_products, null) is not null then
    perform public._fail('EC_DATI', 'indica l''articolo di ogni riga');
  end if;
  if v_distinct <> v_n then
    perform public._fail('EC_DATI', 'un articolo compare due volte: unisci le righe in una sola');
  end if;

  v_from := public._as_uuid(p->>'from_warehouse_id', 'Magazzino di origine');
  v_to := public._as_uuid(p->>'to_warehouse_id', 'Magazzino temporaneo');
  v_site := public._as_uuid(p->>'site_id', 'Cantiere');
  v_req_emp := public._as_uuid(p->>'employee_id', 'Persona');
  v_reason := left(trim(coalesce(p->>'reason', '')), 500);
  v_note := left(trim(coalesce(p->>'note', '')), 500);
  v_docref := left(trim(coalesce(p->>'document_ref', '')), 100);
  if v_site is null then
    perform public._fail('EC_DATI', 'indica il cantiere in cui è stato usato il materiale');
  end if;
  if v_to is null then
    v_to := public._site_warehouse(v_org, v_site);
  end if;
  select * into wf from public.warehouses where id = v_from and organization_id = v_org;
  select * into wt from public.warehouses where id = v_to and organization_id = v_org;
  v_resp := wt.responsible_employee_id;

  -- Idempotenza: entrambe le testate uguali → duplicato; una sola o dati diversi → EC_CHIAVE.
  select * into aff from public.stock_operations where organization_id = v_org and operation_key = v_aff_key;
  select * into con from public.stock_operations where organization_id = v_org and operation_key = v_con_key;
  if aff.id is not null or con.id is not null then
    if aff.id is null or con.id is null
       or aff.kind <> 'affidamento' or aff.from_warehouse_id is distinct from v_from or aff.to_warehouse_id is distinct from v_to
       or aff.site_id is distinct from wt.site_id or aff.employee_id is distinct from v_resp
       or aff.reason <> v_reason or aff.note <> v_note or aff.document_ref <> v_docref
       or con.kind <> 'consumo' or con.from_warehouse_id is distinct from v_to or con.to_warehouse_id is not null
       or con.site_id is distinct from v_site or con.employee_id is distinct from v_req_emp
       or con.reason <> v_reason or con.note <> v_note or con.document_ref <> v_docref
       or (select count(*) from public.stock_movements m where m.operation_id = aff.id) <> v_n
       or (select count(*) from public.stock_movements m where m.operation_id = con.id) <> v_n
       or exists (select 1 from unnest(v_products, v_qtys) as l(pid, q)
                  where not exists (select 1 from public.stock_movements m
                                     where m.operation_id = aff.id and m.product_id = l.pid and m.quantity = l.q)
                     or not exists (select 1 from public.stock_movements m
                                     where m.operation_id = con.id and m.product_id = l.pid and m.quantity = l.q)) then
      perform public._fail('EC_CHIAVE', 'questa operazione risulta già registrata con dati diversi: nulla è stato modificato. Ricarica la pagina e controlla i movimenti');
    end if;
    return jsonb_build_object('affidamento', jsonb_build_object('id', aff.id, 'number', aff.number),
                              'consumo', jsonb_build_object('id', con.id, 'number', con.number), 'duplicate', true);
  end if;

  -- Verifiche.
  if wf.id is null then perform public._fail('EC_DATI', 'magazzino di origine non valido'); end if;
  if not wf.active then perform public._fail('EC_STATO', format('%s è chiuso: scegli un altro magazzino', wf.name)); end if;
  if wf.kind not in ('principale', 'deposito') then
    perform public._fail('EC_DATI', format('affida e consuma: l''origine deve essere un magazzino fisso, non %s', wf.name));
  end if;
  if wt.id is null then perform public._fail('EC_DATI', 'magazzino temporaneo non valido'); end if;
  if not wt.active then perform public._fail('EC_STATO', format('%s è chiuso: scegli un altro magazzino', wt.name)); end if;
  if wt.kind in ('principale', 'deposito') then
    perform public._fail('EC_DATI', format('affida e consuma: il materiale passa da un furgone, una squadra o il magazzino del cantiere, non da %s', wt.name));
  end if;
  if v_resp is null then
    perform public._fail('EC_DATI', format('%s non ha un responsabile: indicalo prima di affidare materiale', wt.name));
  end if;
  select * into s from public.sites where id = v_site and organization_id = v_org;
  if not found or s.deleted_at is not null then perform public._fail('EC_DATI', 'seleziona un cantiere valido'); end if;
  if s.status = 'archiviato' then
    perform public._fail('EC_STATO', 'il cantiere è archiviato: non puoi registrare movimenti di magazzino');
  end if;
  if v_req_emp is null then
    perform public._fail('EC_DATI', 'indica chi ha usato il materiale');
  end if;
  v_employee := public._material_user(v_org, 'admin', v_my_emp, v_req_emp);
  if length(v_reason) < 3 then
    perform public._fail('EC_DATI', 'scrivi il motivo (ad esempio «materiale preso al volo dal magazzino»)');
  end if;
  if not public._consume_allowed(v_org, v_site, wt.id, 'consumo', null, 'admin', v_my_emp) then
    perform public._fail('EC_DATI', format('il materiale di %s si usa solo nel suo cantiere', wt.name));
  end if;
  begin
    v_client_at := nullif(p->>'client_recorded_at', '')::timestamptz;
  exception when others then
    perform public._fail('EC_DATI', 'ora del dispositivo non valida');
  end;
  if exists (select 1 from public.stock_movements m
              where m.organization_id = v_org and (left(m.operation_key, length(v_aff_key) + 1) = v_aff_key || ':'
                                                  or left(m.operation_key, length(v_con_key) + 1) = v_con_key || ':')) then
    perform public._fail('EC_CHIAVE', 'righe dell''operazione già presenti: ricarica la pagina e controlla i movimenti');
  end if;

  perform public._lock_products(v_org, v_products);
  v_plate := case when wt.kind = 'furgone' then wt.plate end;

  v_aff_num := public.next_document_number(v_org, 'operazioni', 'MOV');
  insert into public.stock_operations (organization_id, number, kind, from_warehouse_id, to_warehouse_id, site_id, supplier_id,
                                       employee_id, plate_snapshot, note, reason, document_ref, user_id, operation_key,
                                       occurred_at, client_recorded_at)
  values (v_org, v_aff_num, 'affidamento', wf.id, wt.id, wt.site_id, null, v_resp, v_plate, v_note, v_reason, v_docref,
          public.auth_profile_id(), v_aff_key, now(), v_client_at)
  returning id into v_aff_id;
  for i in 1 .. v_n loop
    perform public._post_movement(v_org, jsonb_build_object(
      'product_id', v_products[i], 'quantity', v_qtys[i], 'type', 'affidamento',
      'from_warehouse_id', wf.id, 'to_warehouse_id', wt.id, 'site_id', wt.site_id,
      'employee_id', v_resp, 'operation_id', v_aff_id,
      'reason', v_reason, 'document_ref', coalesce(nullif(v_docref, ''), v_aff_num),
      'source_type', 'operazione', 'source_id', v_aff_id,
      'operation_key', v_aff_key || ':line:' || i, 'client_recorded_at', v_client_at));
  end loop;

  v_con_num := public.next_document_number(v_org, 'operazioni', 'MOV');
  insert into public.stock_operations (organization_id, number, kind, from_warehouse_id, to_warehouse_id, site_id, supplier_id,
                                       employee_id, plate_snapshot, note, reason, document_ref, user_id, operation_key,
                                       occurred_at, client_recorded_at)
  values (v_org, v_con_num, 'consumo', wt.id, null, v_site, null, v_employee, v_plate, v_note, v_reason, v_docref,
          public.auth_profile_id(), v_con_key, now(), v_client_at)
  returning id into v_con_id;
  for i in 1 .. v_n loop
    perform public._post_movement(v_org, jsonb_build_object(
      'product_id', v_products[i], 'quantity', v_qtys[i], 'type', 'scarico_cantiere',
      'from_warehouse_id', wt.id, 'site_id', v_site, 'employee_id', v_employee, 'operation_id', v_con_id,
      'reason', v_reason, 'document_ref', coalesce(nullif(v_docref, ''), v_con_num),
      'source_type', 'operazione', 'source_id', v_con_id,
      'operation_key', v_con_key || ':line:' || i, 'client_recorded_at', v_client_at));
  end loop;

  perform public.write_audit(v_org, 'magazzino.affida_e_consuma', 'stock_operation', v_con_id,
                             format('Affida e consuma %s / %s: %s %s su %s', v_aff_num, v_con_num, v_n,
                                    case when v_n = 1 then 'articolo' else 'articoli' end, s.name),
                             jsonb_build_object('affidamento', v_aff_id, 'consumo', v_con_id, 'employee_id', v_employee, 'reason', v_reason));
  return jsonb_build_object('affidamento', jsonb_build_object('id', v_aff_id, 'number', v_aff_num),
                            'consumo', jsonb_build_object('id', v_con_id, 'number', v_con_num), 'duplicate', false);
end $$;

-- -----------------------------------------------------------------------------
-- 7d. deliver_material_request (stessa firma): consegna = affidamento al
--     magazzino del cantiere, non più scarico
-- -----------------------------------------------------------------------------
-- Il materiale consegnato va nel magazzino del cantiere (creato dal server se
-- manca, responsabile il capocantiere) e si consuma da lì con il rapportino.
-- Chiavi riga invariate: request:{richiesta}:delivery:{uuid}:{riga}. Un reinvio
-- di una consegna registrata prima della 0017 (forma vecchia, scarico dal fisso)
-- è riconosciuto come duplicato.
create or replace function public.deliver_material_request(
  p_request uuid, p_warehouse uuid, p_lines jsonb, p_note text, p_operation_key text
) returns integer language plpgsql security definer set search_path = public as $$
declare
  r          public.material_requests;
  it         public.material_request_items;
  v_line     jsonb;
  v_qty      numeric;
  v_item     uuid;
  v_op       text;
  v_key      text;
  v_keys     text[] := '{}';
  v_found    integer;
  v_delivery uuid;
  v_mv       uuid;
  v_count    integer := 0;
  v_open     integer;
  v_site_wh  uuid;
  v_resp     uuid;
begin
  perform pg_advisory_xact_lock(hashtext('mov:' || coalesce(public.auth_org_id()::text, '')));
  if not public.has_role('admin') then
    perform public._fail('EC_PERMESSO', 'solo il titolare (o il magazzino) può registrare le consegne');
  end if;
  v_op := lower(substr(public._op_key('x', p_operation_key), 3));
  if p_lines is null or jsonb_typeof(p_lines) <> 'array' then
    perform public._fail('EC_DATI', 'righe della consegna non valide');
  end if;
  select * into r from public.material_requests where id = p_request and organization_id = public.auth_org_id() for update;
  if not found then
    perform public._fail('EC_DATI', 'richiesta non trovata');
  end if;

  -- Idempotenza a livello di consegna: chiavi attese, confronto esatto.
  for v_line in select * from jsonb_array_elements(p_lines) loop
    if nullif(v_line->>'quantity', '') is null or (v_line->>'quantity') ~ '^\s*0*(\.0*)?\s*$' then continue; end if;
    v_item := public._as_uuid(v_line->>'item_id', 'Riga della richiesta');
    v_keys := v_keys || format('request:%s:delivery:%s:%s', r.id, v_op, v_item);
  end loop;
  select count(*) into v_found from public.stock_movements
   where organization_id = r.organization_id and operation_key = any(v_keys);
  if v_found > 0 then
    if v_found <> cardinality(v_keys) then
      perform public._fail('EC_CHIAVE', 'questa consegna risulta già registrata con dati diversi');
    end if;
    for v_line in select * from jsonb_array_elements(p_lines) loop
      if nullif(v_line->>'quantity', '') is null or (v_line->>'quantity') ~ '^\s*0*(\.0*)?\s*$' then continue; end if;
      v_item := public._as_uuid(v_line->>'item_id', 'Riga della richiesta');
      if not exists (select 1 from public.stock_movements m join public.material_request_items i on i.id = v_item
                     where m.organization_id = r.organization_id
                       and m.operation_key = format('request:%s:delivery:%s:%s', r.id, v_op, v_item)
                       and m.product_id = i.product_id and m.quantity = public._as_qty(v_line->>'quantity')
                       and m.from_warehouse_id = p_warehouse
                       and ((m.type = 'scarico_cantiere' and m.to_warehouse_id is null)
                            or (m.type = 'affidamento' and exists (
                                  select 1 from public.warehouses w
                                   where w.id = m.to_warehouse_id and w.kind = 'cantiere' and w.site_id = r.site_id)))) then
        perform public._fail('EC_CHIAVE', 'questa consegna risulta già registrata con dati diversi');
      end if;
    end loop;
    return 0;
  end if;

  if r.status not in ('approvata', 'in_ordine', 'parzialmente_consegnata') then
    perform public._fail('EC_STATO', 'la richiesta deve essere approvata prima della consegna');
  end if;

  -- Magazzino del cantiere (creato dal server se manca): lì arriva il materiale.
  v_site_wh := public._site_warehouse(r.organization_id, r.site_id);
  select responsible_employee_id into v_resp from public.warehouses where id = v_site_wh;

  perform public._lock_products(r.organization_id, array(
    select i.product_id from public.material_request_items i
    where i.request_id = r.id and i.id in (select (e->>'item_id')::uuid from jsonb_array_elements(p_lines) e)));

  insert into public.material_request_deliveries (request_id, organization_id, warehouse_id, user_id, note)
  values (r.id, r.organization_id, p_warehouse, public.auth_profile_id(), left(coalesce(p_note, ''), 500))
  returning id into v_delivery;

  for v_line in select * from jsonb_array_elements(p_lines) loop
    if nullif(v_line->>'quantity', '') is null or (v_line->>'quantity') ~ '^\s*0*(\.0*)?\s*$' then continue; end if;
    v_qty := public._as_qty(v_line->>'quantity');
    v_item := public._as_uuid(v_line->>'item_id', 'Riga della richiesta');
    select * into it from public.material_request_items where id = v_item and request_id = r.id for update;
    if not found then
      perform public._fail('EC_DATI', 'riga della richiesta non valida');
    end if;
    if it.quantity_delivered + v_qty > coalesce(it.quantity_approved, it.quantity_requested) then
      perform public._fail('EC_DATI', 'quantità consegnata superiore a quella approvata');
    end if;
    v_key := format('request:%s:delivery:%s:%s', r.id, v_op, it.id);
    v_mv := public._post_movement(r.organization_id, jsonb_build_object(
      'product_id', it.product_id, 'quantity', v_qty, 'type', 'affidamento',
      'from_warehouse_id', p_warehouse, 'to_warehouse_id', v_site_wh, 'site_id', r.site_id,
      'employee_id', v_resp,
      'reason', format('Consegna richiesta %s', r.number), 'document_ref', r.number,
      'source_type', 'richiesta', 'source_id', r.id, 'operation_key', v_key));
    insert into public.material_request_delivery_lines (delivery_id, item_id, organization_id, quantity, movement_id)
    values (v_delivery, it.id, r.organization_id, v_qty, v_mv);
    update public.material_request_items set quantity_delivered = quantity_delivered + v_qty where id = it.id;
    v_count := v_count + 1;
  end loop;

  if v_count = 0 then
    perform public._fail('EC_DATI', 'indica almeno una quantità da consegnare');
  end if;

  select count(*) into v_open from public.material_request_items
   where request_id = r.id and quantity_delivered < coalesce(quantity_approved, quantity_requested);
  update public.material_requests
     set status = case when v_open = 0 then 'consegnata' else 'parzialmente_consegnata' end
   where id = r.id;
  insert into public.procurement_events (organization_id, request_id, user_id, label)
  values (r.organization_id, r.id, public.auth_profile_id(), format('Consegna registrata (%s righe)', v_count));
  perform public.write_audit(r.organization_id, 'richiesta.consegna', 'material_request', r.id, format('Consegna richiesta %s', r.number));
  return v_count;
end $$;

-- -----------------------------------------------------------------------------
-- 8. Privilegi e controlli sul catalogo
-- -----------------------------------------------------------------------------
revoke all on function
  public.guard_report_material(), public._authorized_people(uuid, uuid, text, uuid, text, uuid),
  public._consume_allowed(uuid, uuid, uuid, text, uuid, text, uuid), public._material_user(uuid, text, uuid, uuid),
  public._report_line_state(uuid, uuid, uuid), public._report_line_legacy(uuid, uuid),
  public.report_material_sources(uuid, uuid), public.regularize_report_return(jsonb), public.assign_and_consume(jsonb)
from public, anon;
revoke all on function
  public.guard_report_material(), public._authorized_people(uuid, uuid, text, uuid, text, uuid),
  public._consume_allowed(uuid, uuid, uuid, text, uuid, text, uuid), public._material_user(uuid, text, uuid, uuid),
  public._report_line_state(uuid, uuid, uuid)
from authenticated;
grant execute on function
  public.report_material_sources(uuid, uuid), public.regularize_report_return(jsonb), public.assign_and_consume(jsonb),
  public._report_line_legacy(uuid, uuid)
to authenticated;

do $$
declare
  f text;
begin
  -- Funzioni SECURITY DEFINER con search_path fisso; nessuna eseguibile da anon.
  foreach f in array array['_authorized_people', '_consume_allowed', '_material_user', '_report_line_state',
                           '_report_line_legacy', 'report_material_sources', '_post_movement', 'save_daily_report', 'submit_daily_report',
                           'regularize_report_return', 'register_stock_movement', 'register_stock_operation',
                           'assign_and_consume', 'deliver_material_request'] loop
    if exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = f
                and not (prosecdef and proconfig @> array['search_path=public'])) then
      raise exception '0017: % non è SECURITY DEFINER con search_path fisso', f;
    end if;
    if exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = f
                and has_function_privilege('anon', oid, 'EXECUTE')) then
      raise exception '0017: % eseguibile da anon', f;
    end if;
  end loop;
  foreach f in array array['_authorized_people', '_consume_allowed', '_material_user', '_report_line_state',
                           '_post_movement', 'guard_report_material'] loop
    if exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = f
                and has_function_privilege('authenticated', oid, 'EXECUTE')) then
      raise exception '0017: funzione interna % eseguibile da authenticated', f;
    end if;
  end loop;
  if has_table_privilege('authenticated', 'public.report_return_regularizations', 'SELECT')
     or has_table_privilege('authenticated', 'public.report_return_regularizations', 'INSERT')
     or has_table_privilege('anon', 'public.report_return_regularizations', 'SELECT') then
    raise exception '0017: report_return_regularizations accessibile dalle API';
  end if;
  if not exists (select 1 from pg_trigger where tgname = 'daily_report_materials_00_guard' and not tgisinternal) then
    raise exception '0017: trigger delle righe materiali mancante';
  end if;
end $$;
