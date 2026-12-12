-- =============================================================================
-- ROLLBACK DI EMERGENZA della migrazione 0019 (Impostazioni › Magazzino)
-- =============================================================================
-- NON è una migrazione: si esegue a mano nel SQL Editor.
--
-- Cosa fa:
--   - elimina rename_warehouse, rename_location, set_location_active,
--     rename_product_category, set_product_category_active;
--   - rimette close_warehouse com'era nella 0007 (alla lettera);
--   - ripristina il privilegio diretto della 0006: UPDATE (name, code, address, plate)
--     su warehouses per authenticated (policy warehouses_admin_update invariata);
--   - elimina il trigger dello storico dei nomi e la tabella warehouse_renames.
--
-- Dati: nomi, indirizzi e stati (attivo/disattivato) già cambiati RESTANO come sono
-- (sono dati validi anche prima della 0019). Lo storico dei nomi invece è un
-- registro immutabile: se warehouse_renames contiene righe lo script si RIFIUTA e
-- non cambia nulla (eliminarlo farebbe perdere il nome d'epoca dei documenti).
--
-- Per la CLI: npx supabase migration repair --status reverted 20261210000019
-- =============================================================================

begin;

do $$
declare
  v_renames bigint;
begin
  select count(*) into v_renames from public.warehouse_renames;
  if v_renames > 0 then
    raise exception 'Rollback 0019 rifiutato: warehouse_renames contiene % righe (nomi storici dei magazzini). Correggere in avanti.', v_renames;
  end if;
end $$;

drop function if exists public.rename_warehouse(uuid, text, text);
drop function if exists public.rename_location(uuid, text);
drop function if exists public.set_location_active(uuid, boolean);
drop function if exists public.rename_product_category(uuid, text);
drop function if exists public.set_product_category_active(uuid, boolean);

drop trigger if exists warehouses_20_rename_history on public.warehouses;
drop function if exists public.log_warehouse_rename();
drop table if exists public.warehouse_renames;

grant update (name, code, address, plate) on public.warehouses to authenticated;

-- close_warehouse della 0007, alla lettera.
create or replace function public.close_warehouse(p_warehouse uuid)
returns boolean language plpgsql security definer set search_path = public as $$
declare
  v_org       uuid := public.auth_org_id();
  w           public.warehouses;
  v_remaining integer;
begin
  -- Stesso lock dei movimenti: nessun movimento può entrare mentre si controlla la giacenza.
  perform pg_advisory_xact_lock(hashtext('mov:' || coalesce(public.auth_org_id()::text, '')));
  perform public._require_admin();
  select * into w from public.warehouses where id = p_warehouse and organization_id = v_org for update;
  if not found then perform public._fail('EC_DATI', 'magazzino non trovato'); end if;
  if not w.active then return true; end if;
  if w.kind = 'principale' then perform public._fail('EC_STATO', 'il magazzino principale non si può chiudere'); end if;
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
revoke all on function public.close_warehouse(uuid) from public, anon;
grant execute on function public.close_warehouse(uuid) to authenticated;

commit;
