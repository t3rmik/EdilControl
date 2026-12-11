-- =============================================================================
-- ROLLBACK DI EMERGENZA della migrazione 0017 (consumi solo da materiale affidato)
-- =============================================================================
-- NON è una migrazione: non metterlo in supabase/migrations e non eseguirlo
-- automaticamente. Si esegue a mano nel SQL Editor solo se la 0017 causa un
-- problema che non si può risolvere correggendo l'app. Se è applicata anche la
-- 0018, eseguire PRIMA docs/rollback/0018_lavori_operai.sql.
--
-- ATTENZIONE: dopo il rollback il rapportino torna a scaricare direttamente dal
-- magazzino scelto (anche dal Centrale), le consegne tornano scarichi e le righe
-- già scaricate tornano bloccate in bozza. Serve la versione precedente dell'app.
--
-- Dati: il registro dei movimenti NON si tocca mai. Per questo lo script si
-- RIFIUTA (e non cambia nulla) se la 0017 è già stata usata con dati che la
-- versione precedente non sa rappresentare:
--   * righe di rapportino «affidato» o con la persona che ha usato il materiale;
--   * resi da cantiere verso un magazzino temporaneo;
--   * consegne di richieste registrate come affidamento;
--   * operazioni «affida e consuma» (chiavi affcons:);
--   * regolarizzazioni di resi.
-- In quel caso la strada è correggere in avanti con una nuova migrazione.
--
-- Il rollback ripristina alla lettera le definizioni precedenti:
--   _post_movement (0013), save_daily_report (0011), submit_daily_report,
--   register_stock_movement e deliver_material_request (0006),
--   register_stock_operation (0007), policy drm_update e drm_delete (0002),
--   vincoli di daily_report_materials (0001).
-- I privilegi delle funzioni ricreate restano quelli attuali (create or replace
-- non li cambia); le funzioni nuove vengono eliminate.
--
-- Per la CLI: dopo il rollback registrare la 0017 come non applicata,
--   npx supabase migration repair --status reverted 20261210000017
-- =============================================================================

begin;

-- 0. Rifiuto se esistono dati che la versione precedente non sa rappresentare.
do $$
declare
  v_aff  integer;
  v_emp  integer;
  v_reso integer;
  v_cons integer;
  v_ac   integer;
  v_reg  integer := 0;
begin
  if exists (select 1 from pg_proc where pronamespace = 'public'::regnamespace and proname = 'save_daily_report_with_work') then
    raise exception 'rollback 0017: è applicata la 0018. Eseguire prima docs/rollback/0018_lavori_operai.sql';
  end if;
  select count(*) into v_aff from public.daily_report_materials where source = 'affidato';
  select count(*) into v_emp from public.daily_report_materials where employee_id is not null;
  select count(*) into v_reso from public.stock_movements m join public.warehouses w on w.id = m.to_warehouse_id
   where m.type = 'reso_cantiere' and w.kind not in ('principale', 'deposito');
  select count(*) into v_cons from public.stock_movements where source_type = 'richiesta' and type = 'affidamento';
  select count(*) into v_ac from public.stock_operations where left(operation_key, 8) = 'affcons:';
  if to_regclass('public.report_return_regularizations') is not null then
    execute 'select count(*) from public.report_return_regularizations' into v_reg;
  end if;
  if v_aff + v_emp + v_reso + v_cons + v_ac + v_reg > 0 then
    raise exception 'rollback 0017 rifiutato: dati non rappresentabili nella versione precedente (righe affidato %, righe con persona %, resi verso temporanei %, consegne come affidamento %, affida e consuma %, regolarizzazioni %). Nulla è stato modificato: correggere in avanti con una nuova migrazione.',
      v_aff, v_emp, v_reso, v_cons, v_ac, v_reg;
  end if;
end $$;

-- 1. Oggetti nuovi della 0017
drop function if exists public.assign_and_consume(jsonb);
drop function if exists public.regularize_report_return(jsonb);
drop table if exists public.report_return_regularizations;
drop function if exists public.report_material_sources(uuid, uuid);
drop function if exists public._report_line_state(uuid, uuid, uuid);
drop trigger if exists daily_report_materials_00_guard on public.daily_report_materials;
drop function if exists public.guard_report_material();
drop function if exists public._report_line_legacy(uuid, uuid);

-- 2. Policy della 0002: righe già scaricate bloccate
drop policy if exists drm_update on public.daily_report_materials;
drop policy if exists drm_delete on public.daily_report_materials;
create policy drm_update on public.daily_report_materials for update to authenticated
  using (public.can_edit_report(report_id) and movement_id is null)
  with check (public.can_edit_report(report_id) and movement_id is null);
create policy drm_delete on public.daily_report_materials for delete to authenticated
  using (public.can_edit_report(report_id) and movement_id is null);

-- 3. Funzioni ricreate dalla 0017: definizioni precedenti, alla lettera.

-- _post_movement: versione della migrazione 0013 (20261210000013_scorta_magazzini_fissi.sql)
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
  if v_type in ('carico_iniziale', 'acquisto', 'reso_cantiere', 'trasferimento', 'rientro') and not (wt.kind = any(v_perm)) then
    perform public._fail('EC_DATI', format('movimento %s: la destinazione deve essere un magazzino fisso, non %s', v_type, wt.name));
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

-- save_daily_report: versione della migrazione 0011 (20261210000011_privacy_dipendenti.sql)
create or replace function public.save_daily_report(p jsonb)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  v_org      uuid := public.auth_org_id();
  v_profile  uuid := public.auth_profile_id();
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
  v_wqty     numeric;
  v_mat_ids  uuid[] := '{}';
  v_emp_ids  uuid[] := '{}';
  old_mat    public.daily_report_materials;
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
    if r.site_id <> v_site and exists (select 1 from public.daily_report_materials where report_id = r.id and movement_id is not null) then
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

  -- Materiali: aggiornamento per id; le righe già scaricate non cambiano.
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
    if v_src is null or v_src not in ('magazzino', 'cantiere') then
      perform public._fail('EC_DATI', 'origine del materiale non valida');
    end if;
    v_wh := case when v_src = 'magazzino' then public._as_uuid(v_line->>'warehouse_id', 'Magazzino') else null end;
    if v_wh is not null and not exists (select 1 from public.warehouses where id = v_wh and organization_id = v_org) then
      perform public._fail('EC_DATI', 'magazzino non valido: sceglilo dall''elenco');
    end if;

    select * into old_mat from public.daily_report_materials where id = v_mid;
    if found then
      if old_mat.report_id <> r.id then
        perform public._fail('EC_PERMESSO', 'riga materiale di un altro rapportino');
      end if;
      if old_mat.movement_id is not null then
        if old_mat.product_id <> v_prod or old_mat.source <> v_src or old_mat.warehouse_id is distinct from v_wh or old_mat.quantity <> v_qty then
          perform public._fail('EC_STATO', 'un materiale già scaricato dal magazzino non si modifica: per correggere registra un movimento');
        end if;
        continue;
      end if;
      update public.daily_report_materials
         set product_id = v_prod, quantity = v_qty, source = v_src, warehouse_id = v_wh
       where id = v_mid;
    else
      insert into public.daily_report_materials (id, report_id, organization_id, product_id, quantity, source, warehouse_id)
      values (v_mid, r.id, v_org, v_prod, v_qty, v_src, v_wh);
    end if;
  end loop;
  if exists (select 1 from public.daily_report_materials
             where report_id = r.id and movement_id is not null and not (id = any(v_mat_ids))) then
    perform public._fail('EC_STATO', 'un materiale già scaricato dal magazzino non si rimuove: per correggere registra un movimento');
  end if;
  delete from public.daily_report_materials where report_id = r.id and movement_id is null and not (id = any(v_mat_ids));

  perform public.write_audit(v_org, case when v_created then 'rapportino.creato' else 'rapportino.modificato' end,
                             'daily_report', r.id,
                             format('%s la bozza del rapportino %s', case when v_created then 'Creata' else 'Aggiornata' end, r.number));
  return jsonb_build_object('id', r.id, 'number', r.number, 'created', v_created);
end $$;

-- submit_daily_report: versione della migrazione 0006 (20261210000006_integrita_registro.sql)
create or replace function public.submit_daily_report(p_report uuid)
returns integer language plpgsql security definer set search_path = public as $$
declare
  r         public.daily_reports;
  line      public.daily_report_materials;
  v_key     text;
  v_mv      uuid;
  v_created integer := 0;
  v_existed boolean;
  v_site    text;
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

  perform public._lock_products(r.organization_id, array(
    select product_id from public.daily_report_materials
    where report_id = r.id and source = 'magazzino' and movement_id is null));

  for line in
    select * from public.daily_report_materials
    where report_id = r.id and source = 'magazzino' and movement_id is null
    order by product_id, id
  loop
    if line.warehouse_id is null then
      perform public._fail('EC_DATI', 'indica il magazzino di prelievo per ogni materiale');
    end if;
    if not public.can_access_warehouse(line.warehouse_id) then
      perform public._fail('EC_PERMESSO', 'magazzino di prelievo non accessibile');
    end if;
    -- Chiave costruita dal server con id del server: nessun dato del client.
    v_key := format('report:%s:line:%s', r.id, line.id);
    v_existed := exists (select 1 from public.stock_movements where organization_id = r.organization_id and operation_key = v_key);
    v_mv := public._post_movement(r.organization_id, jsonb_build_object(
      'product_id', line.product_id, 'quantity', line.quantity, 'type', 'scarico_cantiere',
      'from_warehouse_id', line.warehouse_id, 'site_id', r.site_id,
      'reason', format('Materiali da rapportino %s', r.number), 'document_ref', r.number,
      'source_type', 'rapportino', 'source_id', r.id, 'operation_key', v_key));
    update public.daily_report_materials set movement_id = v_mv where id = line.id;
    if not v_existed then v_created := v_created + 1; end if;
  end loop;

  update public.daily_reports
     set status = 'inviato', rejection_reason = '', submitted_at = now()
   where id = r.id;

  select name into v_site from public.sites where id = r.site_id;
  insert into public.notifications (organization_id, type, title, message, href, audience, site_id)
  values (r.organization_id, 'nuovo_rapportino', format('Nuovo rapportino %s', r.number),
          format('%s · %s scarichi di magazzino', v_site, v_created), format('/rapportini/%s', r.id),
          array['admin'], r.site_id);
  perform public.write_audit(r.organization_id, 'rapportino.inviato', 'daily_report', r.id,
                             format('Inviato il rapportino %s (%s scarichi)', r.number, v_created));
  return v_created;
end $$;

-- register_stock_movement: versione della migrazione 0006 (20261210000006_integrita_registro.sql)
create or replace function public.register_stock_movement(p_movement jsonb)
returns uuid language plpgsql security definer set search_path = public as $$
declare
  v_org     uuid := public.auth_org_id();
  v_role    text := public.auth_role();
  v_type    text;
  v_mode    text;
  v_site    uuid;
  v_from    uuid;
  v_to      uuid;
  v_key     text;
  v_product uuid;
  v_existed boolean;
  v_id      uuid;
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
  if v_role <> 'admin' then
    if v_site is null or not public.can_access_site(v_site) then
      perform public._fail('EC_PERMESSO', 'cantiere non accessibile');
    end if;
    if (v_from is not null and not public.can_access_warehouse(v_from))
       or (v_to is not null and not public.can_access_warehouse(v_to)) then
      perform public._fail('EC_PERMESSO', 'magazzino non accessibile');
    end if;
    if nullif(p_movement->>'supplier_id', '') is not null then
      perform public._fail('EC_PERMESSO', 'il fornitore si indica solo dal titolare');
    end if;
  end if;
  if v_type = 'rettifica' and length(trim(coalesce(p_movement->>'reason', ''))) < 3 then
    perform public._fail('EC_DATI', 'rettifica: scrivi la causale (almeno 3 caratteri)');
  end if;
  if v_type = 'reso_fornitore' and nullif(p_movement->>'supplier_id', '') is null then
    perform public._fail('EC_DATI', 'reso a fornitore: indica il fornitore');
  end if;
  if v_type not in ('acquisto', 'reso_fornitore') and nullif(p_movement->>'supplier_id', '') is not null then
    perform public._fail('EC_DATI', 'il fornitore si indica solo per acquisti e resi a fornitore');
  end if;

  v_key := public._op_key(case when v_mode = 'consumo' then 'consumo' else 'manual' end, p_movement->>'operation_key');
  perform public._lock_products(v_org, array[v_product]);
  v_existed := exists (select 1 from public.stock_movements where organization_id = v_org and operation_key = v_key);

  v_id := public._post_movement(v_org, jsonb_build_object(
    'product_id', v_product, 'quantity', p_movement->>'quantity', 'type', v_type,
    'from_warehouse_id', v_from, 'to_warehouse_id', v_to, 'site_id', v_site,
    'supplier_id', nullif(p_movement->>'supplier_id', ''),
    'reason', left(coalesce(p_movement->>'reason', ''), 500),
    'document_ref', left(coalesce(p_movement->>'document_ref', ''), 100),
    'source_type', case when v_mode = 'consumo' then 'consumo' else 'manuale' end,
    'operation_key', v_key,
    'client_recorded_at', p_movement->>'client_recorded_at'));
  if not v_existed then
    perform public.write_audit(v_org, case when v_mode = 'consumo' then 'magazzino.consumo' else 'magazzino.movimento' end,
                               'stock_movement', v_id, format('Movimento %s di %s', v_type, p_movement->>'quantity'),
                               p_movement - 'unit_cost' - 'user_id' - 'occurred_at');
  end if;
  return v_id;
end $$;

-- register_stock_operation: versione della migrazione 0007 (20261210000007_operazioni_magazzino.sql)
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
  v_derived   uuid;
  v_supplier  uuid;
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
  v_site := public._as_uuid(p_operation->>'site_id', 'Cantiere');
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

  -- Idempotenza a livello di operazione: stesso contenuto → duplicato, diverso → errore.
  select * into v_op from public.stock_operations where organization_id = v_org and operation_key = v_key;
  if found then
    if v_op.kind <> v_kind
       or v_op.from_warehouse_id is distinct from v_from or v_op.to_warehouse_id is distinct from v_to
       or (v_kind in ('consumo', 'reso_cantiere') and v_op.site_id is distinct from v_site)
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
    select * into wf from public.warehouses where id = v_from and organization_id = v_org;
    if not found then perform public._fail('EC_DATI', 'magazzino non valido: scegline uno dall''elenco'); end if;
    if not wf.active then perform public._fail('EC_STATO', format('%s è chiuso: scegli un altro magazzino', wf.name)); end if;
  end if;
  if v_to is not null then
    select * into wt from public.warehouses where id = v_to and organization_id = v_org;
    if not found then perform public._fail('EC_DATI', 'magazzino non valido: scegline uno dall''elenco'); end if;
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
  else
    v_derived := case v_kind when 'affidamento' then wt.site_id when 'rientro' then wf.site_id end;
    if v_site is not null and v_site is distinct from v_derived then
      perform public._fail('EC_DATI', case when v_derived is null
        then format('%s: questa operazione non riguarda un cantiere', v_label)
        else format('%s: il cantiere è quello del magazzino scelto', v_label) end);
    end if;
    v_site := v_derived;
  end if;

  -- Fornitore: obbligatorio per acquisto e reso a fornitore, non previsto altrove.
  v_supplier := public._as_uuid(p_operation->>'supplier_id', 'Fornitore');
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

  -- Persona: a chi è affidato (predefinito il responsabile) o chi ha usato (predefinito chi registra).
  v_employee := public._as_uuid(p_operation->>'employee_id', 'Dipendente');
  if v_kind = 'affidamento' then v_employee := coalesce(v_employee, wt.responsible_employee_id); end if;
  if v_kind = 'consumo' then v_employee := coalesce(v_employee, v_my_emp); end if;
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
  if v_role = 'operaio' and v_employee is distinct from v_my_emp then
    perform public._fail('EC_PERMESSO', 'puoi registrare solo il materiale che hai usato tu');
  end if;

  v_reason := left(trim(coalesce(p_operation->>'reason', '')), 500);
  v_note := left(trim(coalesce(p_operation->>'note', '')), 500);
  v_docref := left(trim(coalesce(p_operation->>'document_ref', '')), 100);
  if v_kind = 'rettifica' and length(v_reason) < 3 then
    perform public._fail('EC_DATI', 'rettifica: scrivi il motivo (ad esempio «differenza da inventario fisico»)');
  end if;
  begin
    v_client_at := nullif(p_operation->>'client_recorded_at', '')::timestamptz;
  exception when others then
    perform public._fail('EC_DATI', 'ora del dispositivo non valida');
  end;

  -- Perimetro dell'utente: magazzino temporaneo e cantiere.
  if v_role <> 'admin' then
    if v_kind = 'affidamento' then v_temp := wt;
    elsif v_kind in ('consumo', 'rientro') then v_temp := wf;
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

-- deliver_material_request: versione della migrazione 0006 (20261210000006_integrita_registro.sql)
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
                       and m.from_warehouse_id = p_warehouse and m.type = 'scarico_cantiere') then
        perform public._fail('EC_CHIAVE', 'questa consegna risulta già registrata con dati diversi');
      end if;
    end loop;
    return 0;
  end if;

  if r.status not in ('approvata', 'in_ordine', 'parzialmente_consegnata') then
    perform public._fail('EC_STATO', 'la richiesta deve essere approvata prima della consegna');
  end if;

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
      'product_id', it.product_id, 'quantity', v_qty, 'type', 'scarico_cantiere',
      'from_warehouse_id', p_warehouse, 'site_id', r.site_id,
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

-- 4. Funzioni di autorizzazione della 0017 (non più usate dalle funzioni ripristinate)
drop function if exists public._material_user(uuid, text, uuid, uuid);
drop function if exists public._consume_allowed(uuid, uuid, uuid, text, uuid, text, uuid);
drop function if exists public._authorized_people(uuid, uuid, text, uuid, text, uuid);

-- 5. Vincoli e colonna di daily_report_materials (0001)
alter table public.daily_report_materials
  drop constraint daily_report_materials_employee_id_same_org,
  drop constraint daily_report_materials_affidato_check,
  drop constraint daily_report_materials_check,
  drop constraint daily_report_materials_source_check;
alter table public.daily_report_materials drop column employee_id;
alter table public.daily_report_materials
  add constraint daily_report_materials_source_check check (source in ('magazzino', 'cantiere')),
  add constraint daily_report_materials_check check (source = 'magazzino' or (warehouse_id is null and movement_id is null));

commit;
