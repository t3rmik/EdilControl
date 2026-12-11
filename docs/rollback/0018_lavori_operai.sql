-- =============================================================================
-- ROLLBACK DI EMERGENZA della migrazione 0018 (lavori degli operai)
-- =============================================================================
-- NON è una migrazione: non metterlo in supabase/migrations e non eseguirlo
-- automaticamente. Si esegue a mano nel SQL Editor, PRIMA dell'eventuale
-- rollback della 0017 (docs/rollback/0017_consumi_affidati.sql).
--
-- La 0018 non modifica funzioni esistenti: il rollback elimina solo gli oggetti
-- nuovi (tabelle work_entries, work_entry_events, report_save_requests, funzioni
-- e trigger). La 0017 resta funzionante: il client usa save_daily_report.
--
-- Dati: la cronologia dei lavori è immutabile e non si cancella. Lo script si
-- RIFIUTA (e non cambia nulla) se una delle tre tabelle contiene righe: in quel
-- caso la strada è correggere in avanti con una nuova migrazione.
-- I contatori di numerazione (document_counters, chiave 'lav') non si toccano.
--
-- Per la CLI: dopo il rollback registrare la 0018 come non applicata,
--   npx supabase migration repair --status reverted 20261210000018
-- =============================================================================

begin;

do $$
declare
  v_entries  bigint;
  v_events   bigint;
  v_requests bigint;
begin
  select count(*) into v_entries from public.work_entries;
  select count(*) into v_events from public.work_entry_events;
  select count(*) into v_requests from public.report_save_requests;
  if v_entries + v_events + v_requests > 0 then
    raise exception 'Rollback 0018 rifiutato: esistono % lavori, % eventi e % salvataggi registrati. La cronologia non si cancella: correggere in avanti.',
      v_entries, v_events, v_requests;
  end if;
end $$;

drop trigger if exists daily_reports_10_work_links on public.daily_reports;

drop function if exists public.save_daily_report_with_work(jsonb, uuid[], text);
drop function if exists public.review_work_entry(jsonb);
drop function if exists public.update_work_entry(jsonb);
drop function if exists public.register_work_entry(jsonb);

-- Tabelle vuote (verificato sopra): i trigger di immutabilità non scattano su DROP.
drop table if exists public.report_save_requests;
drop table if exists public.work_entry_events;
drop table if exists public.work_entries;

drop function if exists public._jsonb_changed(jsonb, jsonb);
drop function if exists public._work_event_replay(uuid, text, text);
drop function if exists public._work_event(uuid, text, text, text, text, jsonb, jsonb, uuid);
drop function if exists public._work_apply_progress(uuid, int);
drop function if exists public._work_check_context(uuid, uuid, jsonb);
drop function if exists public._work_content(jsonb, uuid);
drop function if exists public._lav_lock(uuid);
drop function if exists public.guard_report_work_links();
drop function if exists public.guard_work_entry_delete();
drop function if exists public.can_read_work_entry(uuid, uuid, uuid);

commit;
