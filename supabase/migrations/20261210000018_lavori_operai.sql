-- =============================================================================
-- 0018 — Lavori degli operai (pacchetto 7b). Dipende dalla 0017.
-- =============================================================================
-- * work_entries: dichiarazioni di lavoro (nessun movimento di magazzino). Nessuna scrittura diretta: solo
--   register_work_entry, update_work_entry, review_work_entry e save_daily_report_with_work.
-- * work_entry_events: cronologia append-only (UPDATE, DELETE, TRUNCATE rifiutati). Ogni evento ha una chiave
--   univoca per organizzazione e un numero progressivo per lavoro (work_entries.event_seq, incrementato sotto
--   `select … for update` della riga del lavoro).
-- * report_save_requests: registro immutabile delle richieste di salvataggio atomico (rapportino + lavori),
--   non leggibile né scrivibile dalle API.
-- * Ordine dei lock: `lav:` (prima istruzione delle RPC dei lavori) e poi, se serve, `mov:`. Nessuna funzione
--   prende `lav:` dopo `mov:`. save_daily_report_with_work non scrive movimenti.
-- * Idempotenza: stessa chiave e stesso contenuto → duplicato senza effetti; contenuto diverso → EC_CHIAVE.
-- * La 0017 resta autonoma: save_daily_report e submit_daily_report non cambiano.
-- =============================================================================

-- -----------------------------------------------------------------------------
-- 1. Tabelle
-- -----------------------------------------------------------------------------
create table public.work_entries (
  id                uuid primary key default gen_random_uuid(),
  organization_id   uuid not null references public.organizations(id) on delete cascade,
  number            text not null,
  site_id           uuid not null references public.sites(id) on delete restrict,
  activity_id       uuid not null references public.activities(id) on delete restrict,
  employee_id       uuid not null references public.employees(id) on delete restrict,
  author_id         uuid not null references public.profiles(id) on delete restrict,
  date              date not null default current_date,
  description       text not null check (length(description) between 3 and 1000),
  hours             numeric(4,1) not null check (hours >= 0 and hours <= 16),
  progress_before   smallint not null check (progress_before between 0 and 100),
  progress_after    smallint not null check (progress_after between 0 and 100),
  warehouse_id      uuid references public.warehouses(id) on delete restrict,
  materials         jsonb not null default '[]'::jsonb check (jsonb_typeof(materials) = 'array'),
  photo_ids         uuid[] not null default '{}',
  notes             text not null default '' check (length(notes) <= 1000),
  status            text not null default 'da_verificare' check (status in ('da_verificare', 'verificato', 'da_correggere')),
  correction_reason text not null default '' check (length(correction_reason) <= 500),
  reviewed_at       timestamptz,
  reviewed_by       uuid references public.profiles(id) on delete restrict,
  report_id         uuid references public.daily_reports(id) on delete restrict,
  operation_key     text not null,
  content_hash      text not null,
  event_seq         integer not null default 0 check (event_seq >= 0),
  created_at        timestamptz not null default now(),
  updated_at        timestamptz not null default now(),
  unique (organization_id, operation_key),
  unique (organization_id, number),
  check (report_id is null or status = 'verificato'),
  check (jsonb_array_length(materials) = 0 or warehouse_id is not null)
);
create index work_entries_site_idx on public.work_entries(site_id, status);
create index work_entries_report_idx on public.work_entries(report_id) where report_id is not null;
create index work_entries_author_idx on public.work_entries(author_id);

create table public.work_entry_events (
  id               uuid primary key default gen_random_uuid(),
  organization_id  uuid not null references public.organizations(id) on delete cascade,
  work_entry_id    uuid not null references public.work_entries(id) on delete restrict,
  seq              integer not null check (seq > 0),
  at               timestamptz not null default now(),
  profile_id       uuid not null references public.profiles(id) on delete restrict,
  action           text not null check (action in ('inviato', 'corretto', 'confermato', 'correzione_richiesta', 'collegato', 'scollegato')),
  note             text not null default '' check (length(note) <= 500),
  before           jsonb,
  after            jsonb,
  report_id        uuid references public.daily_reports(id) on delete restrict,
  event_key        text not null,
  content_hash     text not null,
  unique (organization_id, event_key),
  unique (work_entry_id, seq)
);
create index work_entry_events_entry_idx on public.work_entry_events(work_entry_id, seq);

create table public.report_save_requests (
  organization_id  uuid not null references public.organizations(id) on delete cascade,
  operation_key    text not null,
  report_id        uuid not null references public.daily_reports(id) on delete restrict,
  content_hash     text not null,
  profile_id       uuid not null references public.profiles(id) on delete restrict,
  result           jsonb not null,
  created_at       timestamptz not null default now(),
  primary key (organization_id, operation_key)
);

-- Cronologie immutabili: UPDATE e DELETE per riga, TRUNCATE per istruzione (anche come proprietario).
create trigger work_entry_events_00_immutable before update or delete on public.work_entry_events
  for each row execute function public.guard_ledger_immutable();
create trigger work_entry_events_00_no_truncate before truncate on public.work_entry_events
  for each statement execute function public.guard_ledger_immutable();
create trigger report_save_requests_00_immutable before update or delete on public.report_save_requests
  for each row execute function public.guard_ledger_immutable();
create trigger report_save_requests_00_no_truncate before truncate on public.report_save_requests
  for each statement execute function public.guard_ledger_immutable();

-- I lavori non si cancellano mai (la cronologia li riferisce); TRUNCATE rifiutato.
create or replace function public.guard_work_entry_delete() returns trigger
language plpgsql set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if coalesce(current_setting('edilcontrol.allow_org_delete', true), '') = 'on'
       and not exists (select 1 from public.organizations o where o.id = old.organization_id) then
      return old;
    end if;
  end if;
  raise exception using errcode = 'P0001', message = 'EC_STATO: i lavori registrati non si cancellano: si correggono o si rimandano in correzione';
end $$;
create trigger work_entries_00_no_delete before delete on public.work_entries
  for each row execute function public.guard_work_entry_delete();
create trigger work_entries_00_no_truncate before truncate on public.work_entries
  for each statement execute function public.guard_work_entry_delete();

-- Accesso: solo lettura (autore, capocantiere del cantiere, titolare). Nessuna scrittura dalle API.
alter table public.work_entries enable row level security;
alter table public.work_entry_events enable row level security;
alter table public.report_save_requests enable row level security;
revoke all on public.work_entries, public.work_entry_events, public.report_save_requests from public, anon, authenticated;
grant select (id, organization_id, number, site_id, activity_id, employee_id, author_id, date, description, hours,
              progress_before, progress_after, warehouse_id, materials, photo_ids, notes, status, correction_reason,
              reviewed_at, reviewed_by, report_id, event_seq, created_at, updated_at)
  on public.work_entries to authenticated;
grant select (id, organization_id, work_entry_id, seq, at, profile_id, action, note, before, after, report_id)
  on public.work_entry_events to authenticated;

create or replace function public.can_read_work_entry(p_org uuid, p_site uuid, p_author uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_org = public.auth_org_id()
     and (public.has_role('admin')
          or p_author = public.auth_profile_id()
          or (public.has_role('capocantiere') and public.can_access_site(p_site)));
$$;
revoke all on function public.can_read_work_entry(uuid, uuid, uuid) from public, anon;
grant execute on function public.can_read_work_entry(uuid, uuid, uuid) to authenticated;

create policy work_entries_select on public.work_entries for select to authenticated
  using (public.can_read_work_entry(organization_id, site_id, author_id));
create policy work_entry_events_select on public.work_entry_events for select to authenticated
  using (exists (select 1 from public.work_entries w
                  where w.id = work_entry_id and public.can_read_work_entry(w.organization_id, w.site_id, w.author_id)));
-- report_save_requests: nessuna policy → nessuna riga visibile alle API.

-- Rapportino con lavori collegati: non si cancella e non cambia cantiere (anche con save_daily_report della 0017).
create or replace function public.guard_report_work_links() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'DELETE' then
    if exists (select 1 from public.work_entries where report_id = old.id) then
      raise exception using errcode = 'P0001', message = 'EC_STATO: il rapportino ha lavori degli operai collegati: toglili prima di eliminarlo';
    end if;
    return old;
  end if;
  if new.site_id is distinct from old.site_id and exists (select 1 from public.work_entries where report_id = old.id) then
    raise exception using errcode = 'P0001', message = 'EC_STATO: il cantiere non può essere cambiato: il rapportino ha lavori degli operai collegati';
  end if;
  return new;
end $$;
revoke all on function public.guard_report_work_links() from public, anon, authenticated;
create trigger daily_reports_10_work_links before update of site_id or delete on public.daily_reports
  for each row execute function public.guard_report_work_links();

-- -----------------------------------------------------------------------------
-- 2. Funzioni interne
-- -----------------------------------------------------------------------------
-- Lock dei lavori: SEMPRE prima di `mov:` (nessuna funzione di questo file prende `mov:`).
create or replace function public._lav_lock(p_org uuid) returns void
language sql set search_path = public as $$
  select pg_advisory_xact_lock(hashtext('lav:' || coalesce(p_org::text, '')));
$$;

-- Contenuto normalizzato di un lavoro (attività, avanzamento, ore, testi, magazzino, materiali ordinati, foto).
create or replace function public._work_content(p jsonb, p_org uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_line   jsonb;
  v_prod   uuid;
  v_qty    numeric;
  pr       public.products;
  v_mats   jsonb := '[]'::jsonb;
  v_seen   uuid[] := '{}';
  v_hours  numeric;
  v_prog   numeric;
  v_wh     uuid;
  v_photos uuid[] := '{}';
  v_ph     uuid;
begin
  if p is null or jsonb_typeof(p) <> 'object' then
    perform public._fail('EC_DATI', 'lavoro non valido');
  end if;
  if coalesce(p->>'hours', '') !~ '^\s*[0-9]+(\.[0-9]+)?\s*$' then
    perform public._fail('EC_DATI', 'ore lavorate: inserisci un valore tra 0 e 16');
  end if;
  v_hours := (p->>'hours')::numeric;
  if v_hours < 0 or v_hours > 16 or v_hours <> round(v_hours, 1) then
    perform public._fail('EC_DATI', 'ore lavorate: inserisci un valore tra 0 e 16 (al massimo un decimale)');
  end if;
  if coalesce(p->>'progress', '') !~ '^\s*[0-9]+\s*$' then
    perform public._fail('EC_DATI', 'avanzamento: inserisci un valore intero tra 0 e 100');
  end if;
  v_prog := (p->>'progress')::numeric;
  if v_prog < 0 or v_prog > 100 then
    perform public._fail('EC_DATI', 'avanzamento: inserisci un valore intero tra 0 e 100');
  end if;
  if length(btrim(coalesce(p->>'description', ''))) < 3 then
    perform public._fail('EC_DATI', 'scrivi in poche parole cosa hai fatto');
  end if;
  if length(btrim(p->>'description')) > 1000 or length(btrim(coalesce(p->>'notes', ''))) > 1000 then
    perform public._fail('EC_DATI', 'testo troppo lungo (al massimo 1000 caratteri)');
  end if;
  if jsonb_typeof(coalesce(p->'materials', '[]')) <> 'array' or jsonb_array_length(coalesce(p->'materials', '[]')) > 30 then
    perform public._fail('EC_DATI', 'materiali non validi (al massimo 30)');
  end if;
  for v_line in select * from jsonb_array_elements(coalesce(p->'materials', '[]')) loop
    v_prod := public._as_uuid(v_line->>'product_id', 'Prodotto');
    select * into pr from public.products where id = v_prod and organization_id = p_org;
    if not found then perform public._fail('EC_DATI', 'articolo non trovato'); end if;
    if v_prod = any(v_seen) then perform public._fail('EC_DATI', 'un articolo compare due volte: unisci le righe'); end if;
    v_seen := v_seen || v_prod;
    v_qty := public._as_qty(v_line->>'quantity');
    if pr.unit in ('pz', 'sacchi', 'conf') and v_qty <> trunc(v_qty) then
      perform public._fail('EC_DATI', format('per l''unità "%s" la quantità deve essere intera', pr.unit));
    end if;
    v_mats := v_mats || jsonb_build_object('product_id', v_prod, 'quantity', v_qty);
  end loop;
  select coalesce(jsonb_agg(x order by x->>'product_id'), '[]'::jsonb) into v_mats from jsonb_array_elements(v_mats) x;
  v_wh := public._as_uuid(p->>'warehouse_id', 'Magazzino');
  if jsonb_array_length(v_mats) > 0 and v_wh is null then
    perform public._fail('EC_DATI', 'indica da quale magazzino hai preso il materiale');
  end if;
  if jsonb_array_length(v_mats) = 0 then v_wh := null; end if;
  if jsonb_typeof(coalesce(p->'photo_ids', '[]')) <> 'array' or jsonb_array_length(coalesce(p->'photo_ids', '[]')) > 12 then
    perform public._fail('EC_DATI', 'foto non valide (al massimo 12)');
  end if;
  for v_ph in select public._as_uuid(x, 'Foto') from jsonb_array_elements_text(coalesce(p->'photo_ids', '[]')) x loop
    if v_ph = any(v_photos) then perform public._fail('EC_DATI', 'una foto compare due volte'); end if;
    v_photos := v_photos || v_ph;
  end loop;
  select coalesce(array_agg(x order by x), '{}') into v_photos from unnest(v_photos) x;
  return jsonb_build_object(
    'hours', v_hours, 'progress', v_prog::int, 'description', btrim(p->>'description'),
    'notes', btrim(coalesce(p->>'notes', '')), 'warehouse_id', v_wh, 'materials', v_mats, 'photo_ids', to_jsonb(v_photos));
end $$;

-- Controlli di contesto del contenuto: magazzino ammesso nel contesto `lavoro` e foto dello stesso cantiere.
create or replace function public._work_check_context(p_org uuid, p_site uuid, c jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  v_wh uuid := nullif(c->>'warehouse_id', '')::uuid;
  v_ph uuid;
begin
  if v_wh is not null and not public._consume_allowed(p_org, p_site, v_wh, 'lavoro', null, public.auth_role(), public.auth_employee_id()) then
    perform public._fail('EC_PERMESSO', 'magazzino non ammesso: scegli il tuo furgone, la tua squadra o il magazzino del cantiere');
  end if;
  for v_ph in select x::uuid from jsonb_array_elements_text(c->'photo_ids') x loop
    if not exists (select 1 from public.photos where id = v_ph and organization_id = p_org and site_id = p_site) then
      perform public._fail('EC_DATI', 'foto non trovata per questo cantiere');
    end if;
  end loop;
end $$;

-- Aggiorna l'avanzamento dichiarato dell'attività (come updateActivityProgress: nessuna ora contabilizzata).
create or replace function public._work_apply_progress(p_activity uuid, p_progress int) returns void
language plpgsql security definer set search_path = public as $$
begin
  update public.activities
     set progress = p_progress,
         status = case when p_progress >= 100 then 'completata' when status = 'bloccata' then 'bloccata' else 'in_corso' end,
         updated_at = now()
   where id = p_activity and progress <> p_progress;
end $$;

-- Evento della cronologia. Il chiamante tiene la riga del lavoro `for update`: seq = event_seq + 1.
create or replace function public._work_event(
  p_entry uuid, p_action text, p_key text, p_hash text, p_note text, p_before jsonb, p_after jsonb, p_report uuid
) returns integer
language plpgsql security definer set search_path = public as $$
declare
  w public.work_entries;
  v_seq integer;
begin
  select * into w from public.work_entries where id = p_entry for update;
  v_seq := w.event_seq + 1;
  update public.work_entries set event_seq = v_seq where id = p_entry;
  insert into public.work_entry_events (organization_id, work_entry_id, seq, profile_id, action, note, before, after, report_id, event_key, content_hash)
  values (w.organization_id, p_entry, v_seq, public.auth_profile_id(), p_action, left(coalesce(p_note, ''), 500), p_before, p_after, p_report, p_key, p_hash);
  return v_seq;
end $$;

-- Evento esistente con la stessa chiave: stesso contenuto → vero (duplicato); diverso → EC_CHIAVE.
create or replace function public._work_event_replay(p_org uuid, p_key text, p_hash text) returns boolean
language plpgsql security definer set search_path = public as $$
declare
  v_hash text;
begin
  select content_hash into v_hash from public.work_entry_events where organization_id = p_org and event_key = p_key;
  if not found then return false; end if;
  if v_hash is distinct from p_hash then
    perform public._fail('EC_CHIAVE', 'questa operazione risulta già registrata con dati diversi: nulla è stato modificato');
  end if;
  return true;
end $$;

-- Campi cambiati (prima/dopo) tra due contenuti normalizzati.
create or replace function public._jsonb_changed(a jsonb, b jsonb) returns jsonb[]
language sql immutable set search_path = public as $$
  select array[
    coalesce((select jsonb_object_agg(k, a->k) from jsonb_object_keys(b) k where a->k is distinct from b->k), '{}'::jsonb),
    coalesce((select jsonb_object_agg(k, b->k) from jsonb_object_keys(b) k where a->k is distinct from b->k), '{}'::jsonb)];
$$;

-- -----------------------------------------------------------------------------
-- 3. Registra lavoro (operaio, o capocantiere per sé): assegnatario dell'attività e assegnato al cantiere
-- -----------------------------------------------------------------------------
create or replace function public.register_work_entry(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_org     uuid := public.auth_org_id();
  v_profile uuid := public.auth_profile_id();
  v_role    text := public.auth_role();
  v_emp     uuid := public.auth_employee_id();
  v_key     text;
  v_hash    text;
  c         jsonb;
  a         public.activities;
  w         public.work_entries;
  v_id      uuid;
  v_number  text;
begin
  perform public._lav_lock(v_org);
  if v_org is null or v_profile is null then
    perform public._fail('EC_PERMESSO', 'utente non autenticato o profilo non attivo');
  end if;
  if v_role not in ('operaio', 'capocantiere') then
    perform public._fail('EC_PERMESSO', 'il lavoro lo registra chi l''ha svolto (operaio o capocantiere)');
  end if;
  if v_emp is null then
    perform public._fail('EC_PERMESSO', 'il tuo account non è collegato a una scheda dipendente: chiedi al titolare');
  end if;
  v_key := public._op_key('lav', p->>'operation_key');
  c := public._work_content(p, v_org) || jsonb_build_object('activity_id', public._as_uuid(p->>'activity_id', 'Attività'));
  v_hash := md5(c::text);

  -- Idempotenza (la chiave identifica anche il primo evento)
  select * into w from public.work_entries where organization_id = v_org and operation_key = v_key;
  if found then
    if w.content_hash is distinct from v_hash or w.author_id is distinct from v_profile then
      perform public._fail('EC_CHIAVE', 'questa operazione risulta già registrata con dati diversi: nulla è stato modificato');
    end if;
    return jsonb_build_object('id', w.id, 'number', w.number, 'duplicate', true);
  end if;

  select * into a from public.activities where id = (c->>'activity_id')::uuid and organization_id = v_org;
  if not found then perform public._fail('EC_DATI', 'attività non trovata'); end if;
  if not exists (select 1 from public.sites where id = a.site_id and deleted_at is null and status <> 'archiviato') then
    perform public._fail('EC_STATO', 'il cantiere non è attivo');
  end if;
  if a.assignee_id is distinct from v_emp then
    perform public._fail('EC_PERMESSO', 'puoi registrare lavoro solo sulle attività assegnate a te');
  end if;
  if not (exists (select 1 from public.employees where id = v_emp and site_id = a.site_id)
          or exists (select 1 from public.sites where id = a.site_id and foreman_id = v_emp)) then
    perform public._fail('EC_PERMESSO', 'non sei assegnato a questo cantiere: chiedi al titolare di assegnarti');
  end if;
  perform public._work_check_context(v_org, a.site_id, c);

  v_number := public.next_document_number(v_org, 'lav', 'LAV');
  insert into public.work_entries (organization_id, number, site_id, activity_id, employee_id, author_id, description, hours,
                                   progress_before, progress_after, warehouse_id, materials, photo_ids, notes,
                                   operation_key, content_hash)
  values (v_org, v_number, a.site_id, a.id, v_emp, v_profile, c->>'description', (c->>'hours')::numeric,
          a.progress, (c->>'progress')::int, nullif(c->>'warehouse_id', '')::uuid, c->'materials',
          array(select x::uuid from jsonb_array_elements_text(c->'photo_ids') x), c->>'notes', v_key, v_hash)
  returning id into v_id;
  perform public._work_event(v_id, 'inviato', v_key, v_hash, '', null, c, null);
  perform public._work_apply_progress(a.id, (c->>'progress')::int);
  perform public.write_audit(v_org, 'lavoro.registrato', 'work_entry', v_id,
                             format('Registrato il lavoro %s: %s', v_number, left(c->>'description', 200)));
  return jsonb_build_object('id', v_id, 'number', v_number, 'duplicate', false);
end $$;

-- -----------------------------------------------------------------------------
-- 4. Correggi lavoro (solo l'autore; da verificare o da correggere, non collegato)
-- -----------------------------------------------------------------------------
create or replace function public.update_work_entry(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_org     uuid := public.auth_org_id();
  v_profile uuid := public.auth_profile_id();
  v_key     text;
  v_hash    text;
  v_id      uuid;
  c         jsonb;
  old_c     jsonb;
  w         public.work_entries;
  v_diff    jsonb[];
begin
  perform public._lav_lock(v_org);
  if v_org is null or v_profile is null then
    perform public._fail('EC_PERMESSO', 'utente non autenticato o profilo non attivo');
  end if;
  v_key := public._op_key('lavmod', p->>'operation_key');
  v_id := public._as_uuid(p->>'id', 'Lavoro');
  c := public._work_content(p, v_org);
  v_hash := md5(jsonb_build_object('id', v_id, 'content', c)::text);
  if public._work_event_replay(v_org, v_key, v_hash) then
    return jsonb_build_object('id', v_id, 'duplicate', true);
  end if;

  select * into w from public.work_entries where id = v_id and organization_id = v_org for update;
  if not found then perform public._fail('EC_DATI', 'lavoro non trovato'); end if;
  if w.author_id is distinct from v_profile then
    perform public._fail('EC_PERMESSO', 'puoi correggere solo i lavori che hai registrato tu');
  end if;
  if w.report_id is not null then
    perform public._fail('EC_STATO', 'il lavoro è già usato in un rapportino: non si modifica più');
  end if;
  if w.status not in ('da_verificare', 'da_correggere') then
    perform public._fail('EC_STATO', 'il lavoro è già confermato: chiedi al capocantiere di rimandarlo in correzione');
  end if;
  perform public._work_check_context(v_org, w.site_id, c);
  old_c := jsonb_build_object('hours', w.hours, 'progress', w.progress_after, 'description', w.description, 'notes', w.notes,
                              'warehouse_id', w.warehouse_id, 'materials', w.materials, 'photo_ids', to_jsonb(w.photo_ids));
  v_diff := public._jsonb_changed(old_c, c);
  update public.work_entries
     set description = c->>'description', hours = (c->>'hours')::numeric, progress_after = (c->>'progress')::int,
         warehouse_id = nullif(c->>'warehouse_id', '')::uuid, materials = c->'materials',
         photo_ids = array(select x::uuid from jsonb_array_elements_text(c->'photo_ids') x), notes = c->>'notes',
         status = 'da_verificare', updated_at = now()
   where id = w.id;
  perform public._work_event(w.id, 'corretto', v_key, v_hash, '', v_diff[1], v_diff[2], null);
  perform public._work_apply_progress(w.activity_id, (c->>'progress')::int);
  perform public.write_audit(v_org, 'lavoro.corretto', 'work_entry', w.id, format('Corretto il lavoro %s', w.number));
  return jsonb_build_object('id', w.id, 'duplicate', false);
end $$;

-- -----------------------------------------------------------------------------
-- 5. Conferma o chiedi correzione (capocantiere del cantiere o titolare)
-- -----------------------------------------------------------------------------
create or replace function public.review_work_entry(p jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_org     uuid := public.auth_org_id();
  v_profile uuid := public.auth_profile_id();
  v_key     text;
  v_hash    text;
  v_id      uuid;
  v_action  text := p->>'action';
  v_note    text := btrim(coalesce(p->>'note', ''));
  w         public.work_entries;
begin
  perform public._lav_lock(v_org);
  if v_org is null or v_profile is null then
    perform public._fail('EC_PERMESSO', 'utente non autenticato o profilo non attivo');
  end if;
  if v_action is null or v_action not in ('conferma', 'correzione') then
    perform public._fail('EC_DATI', 'azione non valida');
  end if;
  if length(v_note) > 500 then perform public._fail('EC_DATI', 'nota troppo lunga (al massimo 500 caratteri)'); end if;
  v_key := public._op_key('lavrev', p->>'operation_key');
  v_id := public._as_uuid(p->>'id', 'Lavoro');
  v_hash := md5(jsonb_build_object('id', v_id, 'action', v_action, 'note', v_note)::text);
  if public._work_event_replay(v_org, v_key, v_hash) then
    return jsonb_build_object('id', v_id, 'duplicate', true);
  end if;

  select * into w from public.work_entries where id = v_id and organization_id = v_org for update;
  if not found then perform public._fail('EC_DATI', 'lavoro non trovato'); end if;
  if not (public.has_role('admin') or (public.has_role('capocantiere') and public.can_access_site(w.site_id))) then
    perform public._fail('EC_PERMESSO', 'il lavoro lo verifica il capocantiere del cantiere o il titolare');
  end if;
  if v_action = 'conferma' then
    if w.status <> 'da_verificare' then
      perform public._fail('EC_STATO', case when w.status = 'verificato' then 'il lavoro è già confermato'
                                            else 'il lavoro è in attesa di correzione da parte dell''operaio' end);
    end if;
    update public.work_entries set status = 'verificato', reviewed_at = now(), reviewed_by = v_profile,
                                   correction_reason = '', updated_at = now() where id = w.id;
    perform public._work_event(w.id, 'confermato', v_key, v_hash, v_note, jsonb_build_object('status', w.status),
                               jsonb_build_object('status', 'verificato'), null);
    perform public.write_audit(v_org, 'lavoro.confermato', 'work_entry', w.id, format('Confermato il lavoro %s', w.number));
  else
    if length(v_note) < 5 then perform public._fail('EC_DATI', 'spiega cosa va corretto (almeno 5 caratteri)'); end if;
    if w.report_id is not null then
      perform public._fail('EC_STATO', 'il lavoro è già usato in un rapportino: toglilo prima dal rapportino');
    end if;
    if w.status = 'da_correggere' then perform public._fail('EC_STATO', 'la correzione è già stata richiesta'); end if;
    update public.work_entries set status = 'da_correggere', correction_reason = v_note, reviewed_at = now(),
                                   reviewed_by = v_profile, updated_at = now() where id = w.id;
    perform public._work_event(w.id, 'correzione_richiesta', v_key, v_hash, v_note, jsonb_build_object('status', w.status),
                               jsonb_build_object('status', 'da_correggere'), null);
    perform public.write_audit(v_org, 'lavoro.correzione_richiesta', 'work_entry', w.id,
                               format('Chiesta una correzione del lavoro %s: %s', w.number, left(v_note, 200)));
  end if;
  return jsonb_build_object('id', w.id, 'duplicate', false);
end $$;

-- -----------------------------------------------------------------------------
-- 6. Salvataggio atomico: rapportino (save_daily_report della 0017) + collegamento dei lavori
-- -----------------------------------------------------------------------------
-- Una sola funzione = una sola transazione. Ordine: lock `lav:`, lock deterministico del rapportino (anche
-- nuovo: la riga non esiste ancora), idempotenza su report_save_requests, salvataggio con l'id restituito dal
-- database, collegamenti/scollegamenti con eventi, registrazione della richiesta. Un errore annulla tutto.
create or replace function public.save_daily_report_with_work(p jsonb, p_work_entry_ids uuid[], p_operation_key text)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_org      uuid := public.auth_org_id();
  v_profile  uuid := public.auth_profile_id();
  v_key      text;
  v_hash     text;
  v_ids      uuid[];
  v_saved    jsonb;
  v_report   uuid;
  r          public.daily_reports;
  w          public.work_entries;
  req        public.report_save_requests;
  v_linked   uuid[] := '{}';
  v_unlinked uuid[] := '{}';
  v_result   jsonb;
begin
  perform public._lav_lock(v_org);
  if v_org is null or v_profile is null then
    perform public._fail('EC_PERMESSO', 'utente non autenticato o profilo non attivo');
  end if;
  v_key := public._op_key('rsave', p_operation_key);
  if p is null or jsonb_typeof(p) <> 'object' or public._as_uuid(p->>'id', 'Rapportino') is null then
    perform public._fail('EC_DATI', 'rapportino senza identificativo');
  end if;
  perform pg_advisory_xact_lock(hashtext('rep:' || lower(p->>'id')));
  if coalesce(array_length(p_work_entry_ids, 1), 0) > 100 then
    perform public._fail('EC_DATI', 'troppi lavori collegati (al massimo 100)');
  end if;
  select coalesce(array_agg(distinct x order by x), '{}') into v_ids from unnest(coalesce(p_work_entry_ids, '{}')) x where x is not null;
  v_hash := md5(jsonb_build_object('report', p, 'work', to_jsonb(v_ids))::text);

  -- 1. Idempotenza
  select * into req from public.report_save_requests where organization_id = v_org and operation_key = v_key;
  if found then
    if req.content_hash is distinct from v_hash or req.profile_id is distinct from v_profile then
      perform public._fail('EC_CHIAVE', 'questo salvataggio risulta già registrato con dati diversi: nulla è stato modificato');
    end if;
    return req.result || jsonb_build_object('duplicate', true);
  end if;

  -- 2-3. Salvataggio (regole della 0017) e id definitivo restituito dal database
  v_saved := public.save_daily_report(p);
  v_report := (v_saved->>'id')::uuid;
  select * into r from public.daily_reports where id = v_report for update;
  if not found or r.organization_id <> v_org then
    perform public._fail('EC_STATO', 'rapportino non salvato');
  end if;

  -- 4-5. Collegamenti: tutti i lavori coinvolti bloccati in ordine di id (niente stalli tra richieste concorrenti)
  perform 1 from public.work_entries
   where organization_id = v_org and (id = any(v_ids) or report_id = v_report) order by id for update;
  for w in select * from public.work_entries where organization_id = v_org and report_id = v_report and not (id = any(v_ids)) order by id loop
    update public.work_entries set report_id = null, updated_at = now() where id = w.id;
    perform public._work_event(w.id, 'scollegato', format('unlink:%s:%s', w.id, w.event_seq + 1), md5(format('unlink:%s:%s', w.id, v_report)),
                               '', jsonb_build_object('report_id', v_report), jsonb_build_object('report_id', null), v_report);
    v_unlinked := v_unlinked || w.id;
  end loop;
  for i in 1 .. coalesce(array_length(v_ids, 1), 0) loop
    select * into w from public.work_entries where id = v_ids[i] and organization_id = v_org;
    if not found then perform public._fail('EC_DATI', 'lavoro non trovato'); end if;
    if w.report_id = v_report then continue; end if; -- già collegato: nessun evento
    if w.report_id is not null then
      perform public._fail('EC_STATO', format('il lavoro %s è già usato in un altro rapportino', w.number));
    end if;
    if w.site_id <> r.site_id then
      perform public._fail('EC_DATI', format('il lavoro %s è di un altro cantiere', w.number));
    end if;
    if w.status <> 'verificato' then
      perform public._fail('EC_STATO', format('il lavoro %s non è confermato: confermalo prima di usarlo', w.number));
    end if;
    update public.work_entries set report_id = v_report, updated_at = now() where id = w.id;
    perform public._work_event(w.id, 'collegato', format('link:%s:%s', w.id, w.event_seq + 1), md5(format('link:%s:%s', w.id, v_report)),
                               '', jsonb_build_object('report_id', null), jsonb_build_object('report_id', v_report), v_report);
    v_linked := v_linked || w.id;
  end loop;

  -- 6. Richiesta registrata (immutabile)
  v_result := v_saved || jsonb_build_object('linked', to_jsonb(v_linked), 'unlinked', to_jsonb(v_unlinked), 'work_entry_ids', to_jsonb(v_ids));
  insert into public.report_save_requests (organization_id, operation_key, report_id, content_hash, profile_id, result)
  values (v_org, v_key, v_report, v_hash, v_profile, v_result);
  return v_result || jsonb_build_object('duplicate', false);
end $$;

-- -----------------------------------------------------------------------------
-- 7. Privilegi
-- -----------------------------------------------------------------------------
revoke all on function public._lav_lock(uuid) from public, anon, authenticated;
revoke all on function public._work_content(jsonb, uuid) from public, anon, authenticated;
revoke all on function public._work_check_context(uuid, uuid, jsonb) from public, anon, authenticated;
revoke all on function public._work_apply_progress(uuid, int) from public, anon, authenticated;
revoke all on function public._work_event(uuid, text, text, text, text, jsonb, jsonb, uuid) from public, anon, authenticated;
revoke all on function public._work_event_replay(uuid, text, text) from public, anon, authenticated;
revoke all on function public._jsonb_changed(jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.guard_work_entry_delete() from public, anon, authenticated;
revoke all on function public.register_work_entry(jsonb) from public, anon;
revoke all on function public.update_work_entry(jsonb) from public, anon;
revoke all on function public.review_work_entry(jsonb) from public, anon;
revoke all on function public.save_daily_report_with_work(jsonb, uuid[], text) from public, anon;
grant execute on function public.register_work_entry(jsonb) to authenticated;
grant execute on function public.update_work_entry(jsonb) to authenticated;
grant execute on function public.review_work_entry(jsonb) to authenticated;
grant execute on function public.save_daily_report_with_work(jsonb, uuid[], text) to authenticated;
