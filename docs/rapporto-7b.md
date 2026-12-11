# Rapporto finale pacchetto 7 (7a 19a602c, 7b 5289ae1)

## File modificati
```
19a602c Rapportino e consumi solo da materiale affidato (migrazione 0017)

 docs/architettura.md                               |   13 +
 docs/collaudo-supabase.md                          |   33 +
 docs/rollback/0017_consumi_affidati.sql            | 1067 +++++++++++
 docs/verifiche.md                                  |   19 +
 package.json                                       |    4 +-
 scripts/generate-db-types.ts                       |    3 +
 scripts/verify-concurrency.ts                      |  270 +++
 scripts/verify-rollback.ts                         |  158 ++
 scripts/verify-sql.ts                              |  835 +++++++-
 src/components/magazzino/movement-dialog.tsx       |    4 +-
 .../magazzino/temporanei/assign-consume-dialog.tsx |  145 ++
 .../magazzino/temporanei/temporary-list.tsx        |    3 +-
 .../quick-actions/consumption-dialog.tsx           |   49 +-
 src/components/rapportini/report-detail.tsx        |   71 +-
 src/components/rapportini/report-form.tsx          |  130 +-
 src/config/labels.ts                               |    3 +-
 src/features/inventory/operations.ts               |  191 +-
 src/features/inventory/service.ts                  |   80 +-
 src/features/procurement/requests.ts               |   11 +-
 src/features/reports/direct-unload-check.ts        |    6 +-
 src/features/reports/service.ts                    |  331 +++-
 src/features/reports/work-entry-import.ts          |   10 +-
 src/lib/domain/allowed-sources.ts                  |  146 ++
 src/lib/domain/inventory.ts                        |   10 +
 src/lib/validation/schemas.ts                      |   28 +-
 src/repositories/supabase/mappers.ts               |    4 +-
 src/store/app-store.ts                             |   32 +-
 src/store/outbox/commands.ts                       |    4 +
 src/store/remote-commands.ts                       |   58 +-
 src/types/database.ts                              |  100 +
 src/types/domain.ts                                |   34 +-
 .../migrations/20261210000017_consumi_affidati.sql | 2011 ++++++++++++++++++++
 tests/consumi-affidati.test.ts                     |  303 +++
 tests/direct-unload-check.test.ts                  |   38 +-
 tests/dispatch-queue.test.ts                       |   32 +-
 tests/flows.test.ts                                |   76 +-
 tests/helpers/entrust.ts                           |   28 +
 tests/inventory-domain.test.ts                     |   10 +-
 tests/privacy-dipendenti.test.ts                   |    7 +-
 tests/remote-commands.test.ts                      |   29 +-
 tests/residuals-precision.test.ts                  |   28 +-
 tests/stock-operations.test.ts                     |    4 +-
 tests/supabase-mappers.test.ts                     |    2 +
 tests/work-entry-import.test.ts                    |   32 +-
 tests/worker.test.ts                               |   36 +-
 45 files changed, 6253 insertions(+), 235 deletions(-)
5289ae1 Pacchetto 7b: lavori degli operai con cronologia immutabile e salvataggio atomico (0018)

 docs/architettura.md                               |  19 +
 docs/collaudo-supabase.md                          |  30 +
 docs/rollback/0018_lavori_operai.sql               |  61 +++
 docs/verifiche.md                                  |  22 +
 scripts/verify-concurrency.ts                      |  93 +++-
 scripts/verify-rollback.ts                         |  10 +
 scripts/verify-sql.ts                              | 348 +++++++++++-
 src/components/lavoro/work-wizard.tsx              |  21 +-
 src/features/reports/service.ts                    |  18 +-
 src/features/worker/service.ts                     | 106 +++-
 src/types/domain.ts                                |  10 +
 .../migrations/20261210000018_lavori_operai.sql    | 605 +++++++++++++++++++++
 tests/assistant.test.ts                            |   7 +-
 tests/lavori-operai.test.ts                        | 204 +++++++
 tests/residuals-precision.test.ts                  |   4 +-
 tests/work-entry-import.test.ts                    |   6 +-
 tests/worker.test.ts                               |   6 +
 17 files changed, 1532 insertions(+), 38 deletions(-)
```
## Diff delle funzioni critiche: prima della 0017 → 0017
### _post_movement
```diff
--- /tmp/claude-0/s/168159599667/scratchpad/pre.sql	2026-12-11 13:54:45.293968601 +0000
+++ /tmp/claude-0/s/168159599667/scratchpad/new.sql	2026-12-11 13:54:45.317968600 +0000
@@ -1,4 +1,4 @@
--- supabase/migrations/20261210000013_scorta_magazzini_fissi.sql
+-- supabase/migrations/20261210000017_consumi_affidati.sql
 create or replace function public._post_movement(p_org uuid, m jsonb)
 returns uuid language plpgsql security definer set search_path = public as $$
 declare
@@ -91,9 +91,18 @@
     if not found then perform public._fail('EC_DATI', 'magazzino di destinazione non valido'); end if;
     if not wt.active then perform public._fail('EC_STATO', format('%s è chiuso: scegli un altro magazzino', wt.name)); end if;
   end if;
-  if v_type in ('carico_iniziale', 'acquisto', 'reso_cantiere', 'trasferimento', 'rientro') and not (wt.kind = any(v_perm)) then
+  if v_type in ('carico_iniziale', 'acquisto', 'trasferimento', 'rientro') and not (wt.kind = any(v_perm)) then
     perform public._fail('EC_DATI', format('movimento %s: la destinazione deve essere un magazzino fisso, non %s', v_type, wt.name));
   end if;
+  -- 0017: il reso di una riga di rapportino torna al magazzino temporaneo da cui era uscito.
+  if v_type = 'reso_cantiere' and not (wt.kind = any(v_perm)) then
+    if coalesce(m->>'source_type', '') <> 'rapportino' then
+      perform public._fail('EC_DATI', format('movimento %s: la destinazione deve essere un magazzino fisso, non %s', v_type, wt.name));
+    end if;
+    if wt.kind = 'cantiere' and wt.site_id is distinct from v_site then
+      perform public._fail('EC_DATI', format('il materiale di %s torna solo nel suo cantiere', wt.name));
+    end if;
+  end if;
   if v_type in ('reso_fornitore', 'trasferimento', 'affidamento') and not (wf.kind = any(v_perm)) then
     perform public._fail('EC_DATI', format('movimento %s: l''origine deve essere un magazzino fisso, non %s', v_type, wf.name));
   end if;
```
### register_stock_operation
```diff
--- /tmp/claude-0/s/168159599667/scratchpad/pre.sql	2026-12-11 13:54:45.341968599 +0000
+++ /tmp/claude-0/s/168159599667/scratchpad/new.sql	2026-12-11 13:54:45.361968598 +0000
@@ -1,4 +1,4 @@
--- supabase/migrations/20261210000007_operazioni_magazzino.sql
+-- supabase/migrations/20261210000017_consumi_affidati.sql
 create or replace function public.register_stock_operation(p_operation jsonb)
 returns jsonb language plpgsql security definer set search_path = public as $$
 declare
@@ -16,8 +16,10 @@
   v_from      uuid;
   v_to        uuid;
   v_site      uuid;
+  v_req_site  uuid;
   v_derived   uuid;
   v_supplier  uuid;
+  v_req_emp   uuid;
   v_employee  uuid;
   v_adjust    text;
   v_reason    text;
@@ -78,7 +80,8 @@
   -- Origine e destinazione per tipo (la rettifica usa un solo magazzino e un verso).
   v_from := public._as_uuid(p_operation->>'from_warehouse_id', 'Magazzino di origine');
   v_to := public._as_uuid(p_operation->>'to_warehouse_id', 'Magazzino di destinazione');
-  v_site := public._as_uuid(p_operation->>'site_id', 'Cantiere');
+  v_req_site := public._as_uuid(p_operation->>'site_id', 'Cantiere');
+  v_site := v_req_site;
   if v_kind in ('carico', 'acquisto', 'reso_cantiere') then
     v_from := null;
   elsif v_kind in ('consumo', 'reso_fornitore') then
@@ -105,12 +108,34 @@
     v_from := public._site_warehouse(v_org, v_site);
   end if;
 
-  -- Idempotenza a livello di operazione: stesso contenuto → duplicato, diverso → errore.
+  -- Contenuto normalizzato, come verrà salvato (senza verifiche di stato: un
+  -- reinvio di un'operazione già registrata resta un duplicato anche se nel
+  -- frattempo un magazzino è stato chiuso).
+  select * into wf from public.warehouses where id = v_from and organization_id = v_org;
+  select * into wt from public.warehouses where id = v_to and organization_id = v_org;
+  if v_kind not in ('consumo', 'reso_cantiere') then
+    v_derived := case v_kind when 'affidamento' then wt.site_id when 'rientro' then wf.site_id end;
+    v_site := v_derived;
+  end if;
+  v_supplier := public._as_uuid(p_operation->>'supplier_id', 'Fornitore');
+  v_req_emp := public._as_uuid(p_operation->>'employee_id', 'Dipendente');
+  v_employee := v_req_emp;
+  if v_kind = 'affidamento' then v_employee := coalesce(v_employee, wt.responsible_employee_id); end if;
+  if v_kind = 'consumo' then v_employee := coalesce(v_employee, v_my_emp); end if;
+  v_reason := left(trim(coalesce(p_operation->>'reason', '')), 500);
+  v_note := left(trim(coalesce(p_operation->>'note', '')), 500);
+  v_docref := left(trim(coalesce(p_operation->>'document_ref', '')), 100);
+
+  -- Idempotenza a livello di operazione: tutto il contenuto uguale → duplicato, altrimenti EC_CHIAVE.
   select * into v_op from public.stock_operations where organization_id = v_org and operation_key = v_key;
   if found then
     if v_op.kind <> v_kind
        or v_op.from_warehouse_id is distinct from v_from or v_op.to_warehouse_id is distinct from v_to
-       or (v_kind in ('consumo', 'reso_cantiere') and v_op.site_id is distinct from v_site)
+       or v_op.site_id is distinct from v_site
+       or v_op.supplier_id is distinct from v_supplier
+       or v_op.employee_id is distinct from v_employee
+       or v_op.reason <> v_reason or v_op.note <> v_note or v_op.document_ref <> v_docref
+       or v_op.count_id is not null or v_op.adjustment_reason is not null
        or (select count(*) from public.stock_movements m where m.operation_id = v_op.id) <> v_n
        or exists (select 1 from unnest(v_products, v_qtys) as l(pid, q)
                   where not exists (select 1 from public.stock_movements m
@@ -124,13 +149,11 @@
 
   -- Magazzini ammessi per tipo.
   if v_from is not null then
-    select * into wf from public.warehouses where id = v_from and organization_id = v_org;
-    if not found then perform public._fail('EC_DATI', 'magazzino non valido: scegline uno dall''elenco'); end if;
+    if wf.id is null then perform public._fail('EC_DATI', 'magazzino non valido: scegline uno dall''elenco'); end if;
     if not wf.active then perform public._fail('EC_STATO', format('%s è chiuso: scegli un altro magazzino', wf.name)); end if;
   end if;
   if v_to is not null then
-    select * into wt from public.warehouses where id = v_to and organization_id = v_org;
-    if not found then perform public._fail('EC_DATI', 'magazzino non valido: scegline uno dall''elenco'); end if;
+    if wt.id is null then perform public._fail('EC_DATI', 'magazzino non valido: scegline uno dall''elenco'); end if;
     if not wt.active then perform public._fail('EC_STATO', format('%s è chiuso: scegli un altro magazzino', wt.name)); end if;
   end if;
   if v_kind = 'rettifica' and v_from is null and v_to is null then
@@ -172,18 +195,13 @@
     if v_kind = 'consumo' and wf.kind = 'cantiere' and wf.site_id is distinct from v_site then
       perform public._fail('EC_DATI', format('%s: il materiale di %s si usa solo nel suo cantiere', v_label, wf.name));
     end if;
-  else
-    v_derived := case v_kind when 'affidamento' then wt.site_id when 'rientro' then wf.site_id end;
-    if v_site is not null and v_site is distinct from v_derived then
-      perform public._fail('EC_DATI', case when v_derived is null
-        then format('%s: questa operazione non riguarda un cantiere', v_label)
-        else format('%s: il cantiere è quello del magazzino scelto', v_label) end);
-    end if;
-    v_site := v_derived;
+  elsif v_req_site is not null and v_req_site is distinct from v_derived then
+    perform public._fail('EC_DATI', case when v_derived is null
+      then format('%s: questa operazione non riguarda un cantiere', v_label)
+      else format('%s: il cantiere è quello del magazzino scelto', v_label) end);
   end if;
 
   -- Fornitore: obbligatorio per acquisto e reso a fornitore, non previsto altrove.
-  v_supplier := public._as_uuid(p_operation->>'supplier_id', 'Fornitore');
   if v_kind in ('acquisto', 'reso_fornitore') then
     if v_supplier is null then perform public._fail('EC_DATI', format('%s: indica il fornitore', v_label)); end if;
     select * into sup from public.suppliers where id = v_supplier and organization_id = v_org;
@@ -195,10 +213,14 @@
     perform public._fail('EC_DATI', 'il fornitore si indica solo per acquisti e resi a fornitore');
   end if;
 
-  -- Persona: a chi è affidato (predefinito il responsabile) o chi ha usato (predefinito chi registra).
-  v_employee := public._as_uuid(p_operation->>'employee_id', 'Dipendente');
-  if v_kind = 'affidamento' then v_employee := coalesce(v_employee, wt.responsible_employee_id); end if;
-  if v_kind = 'consumo' then v_employee := coalesce(v_employee, v_my_emp); end if;
+  -- Persona: a chi è affidato (predefinito il responsabile) o chi ha usato (consumo).
+  -- 0017: nel consumo chi non è titolare indica solo sé stesso (_material_user); gli altri tipi restano come prima.
+  if v_kind = 'consumo' and v_role <> 'admin' and v_req_emp is not null and v_req_emp is distinct from v_my_emp then
+    perform public._fail('EC_PERMESSO', 'puoi registrare solo il materiale che hai usato tu: per un collega lo indica il rapportino o il titolare');
+  end if;
+  if v_kind = 'consumo' then
+    v_employee := public._material_user(v_org, v_role, v_my_emp, v_req_emp);
+  end if;
   if v_kind = 'affidamento' and v_employee is null then
     perform public._fail('EC_DATI', format('affidamento: %s non ha un responsabile. Indicalo prima di affidare materiale', wt.name));
   end if;
@@ -209,13 +231,7 @@
       perform public._fail('EC_STATO', format('%s %s non è attivo: scegli un''altra persona', emp.first_name, emp.last_name));
     end if;
   end if;
-  if v_role = 'operaio' and v_employee is distinct from v_my_emp then
-    perform public._fail('EC_PERMESSO', 'puoi registrare solo il materiale che hai usato tu');
-  end if;
 
-  v_reason := left(trim(coalesce(p_operation->>'reason', '')), 500);
-  v_note := left(trim(coalesce(p_operation->>'note', '')), 500);
-  v_docref := left(trim(coalesce(p_operation->>'document_ref', '')), 100);
   if v_kind = 'rettifica' and length(v_reason) < 3 then
     perform public._fail('EC_DATI', 'rettifica: scrivi il motivo (ad esempio «differenza da inventario fisico»)');
   end if;
@@ -225,10 +241,15 @@
     perform public._fail('EC_DATI', 'ora del dispositivo non valida');
   end;
 
+  -- Consumo: solo da un magazzino temporaneo ammesso per il cantiere (tutti i ruoli).
+  if v_kind = 'consumo' and not public._consume_allowed(v_org, v_site, wf.id, 'consumo', null, v_role, v_my_emp) then
+    perform public._fail('EC_PERMESSO', format('%s: puoi usare solo i magazzini temporanei ammessi per questo cantiere', v_label));
+  end if;
+
   -- Perimetro dell'utente: magazzino temporaneo e cantiere.
   if v_role <> 'admin' then
     if v_kind = 'affidamento' then v_temp := wt;
-    elsif v_kind in ('consumo', 'rientro') then v_temp := wf;
+    elsif v_kind = 'rientro' then v_temp := wf;
     end if;
     if v_temp.id is not null and not public.can_access_warehouse(v_temp.id) then
       perform public._fail('EC_PERMESSO', format('%s: puoi usare solo i magazzini temporanei di cui sei responsabile o dei tuoi cantieri', v_label));
```
### register_stock_movement
```diff
--- /tmp/claude-0/s/168159599667/scratchpad/pre.sql	2026-12-11 13:54:45.385968597 +0000
+++ /tmp/claude-0/s/168159599667/scratchpad/new.sql	2026-12-11 13:54:45.401968596 +0000
@@ -1,18 +1,25 @@
--- supabase/migrations/20261210000006_integrita_registro.sql
+-- supabase/migrations/20261210000017_consumi_affidati.sql
 create or replace function public.register_stock_movement(p_movement jsonb)
 returns uuid language plpgsql security definer set search_path = public as $$
 declare
-  v_org     uuid := public.auth_org_id();
-  v_role    text := public.auth_role();
-  v_type    text;
-  v_mode    text;
-  v_site    uuid;
-  v_from    uuid;
-  v_to      uuid;
-  v_key     text;
-  v_product uuid;
-  v_existed boolean;
-  v_id      uuid;
+  v_org      uuid := public.auth_org_id();
+  v_role     text := public.auth_role();
+  v_my_emp   uuid := public.auth_employee_id();
+  v_type     text;
+  v_mode     text;
+  v_site     uuid;
+  v_from     uuid;
+  v_to       uuid;
+  v_key      text;
+  v_product  uuid;
+  v_supplier uuid;
+  v_req_emp  uuid;
+  v_employee uuid;
+  v_reason   text;
+  v_docref   text;
+  v_existing public.stock_movements;
+  v_id       uuid;
+  wf         public.warehouses;
 begin
   perform pg_advisory_xact_lock(hashtext('mov:' || coalesce(public.auth_org_id()::text, '')));
   if v_org is null then
@@ -46,45 +53,84 @@
   v_site := public._as_uuid(p_movement->>'site_id', 'Cantiere');
   v_from := public._as_uuid(p_movement->>'from_warehouse_id', 'Magazzino di origine');
   v_to := public._as_uuid(p_movement->>'to_warehouse_id', 'Magazzino di destinazione');
+  v_supplier := public._as_uuid(p_movement->>'supplier_id', 'Fornitore');
+  v_req_emp := public._as_uuid(p_movement->>'employee_id', 'Persona');
+  v_reason := left(coalesce(p_movement->>'reason', ''), 500);
+  v_docref := left(coalesce(p_movement->>'document_ref', ''), 100);
+  v_key := public._op_key(case when v_mode = 'consumo' then 'consumo' else 'manual' end, p_movement->>'operation_key');
+
   if v_role <> 'admin' then
     if v_site is null or not public.can_access_site(v_site) then
       perform public._fail('EC_PERMESSO', 'cantiere non accessibile');
     end if;
-    if (v_from is not null and not public.can_access_warehouse(v_from))
+    -- Il magazzino di origine di uno scarico lo decide _consume_allowed (più sotto).
+    if (v_from is not null and v_type <> 'scarico_cantiere' and not public.can_access_warehouse(v_from))
        or (v_to is not null and not public.can_access_warehouse(v_to)) then
       perform public._fail('EC_PERMESSO', 'magazzino non accessibile');
     end if;
-    if nullif(p_movement->>'supplier_id', '') is not null then
+    if v_supplier is not null then
       perform public._fail('EC_PERMESSO', 'il fornitore si indica solo dal titolare');
     end if;
   end if;
-  if v_type = 'rettifica' and length(trim(coalesce(p_movement->>'reason', ''))) < 3 then
+  -- Idempotenza su tutto il contenuto (prodotto, quantità, tipo e magazzini li confronta
+  -- _post_movement), dopo i controlli di accesso e prima delle regole nuove: un reinvio
+  -- di un movimento già registrato (anche prima della 0017) resta un duplicato.
+  -- Chi ha usato: i movimenti precedenti alla 0017 non lo registravano (null).
+  select * into v_existing from public.stock_movements where organization_id = v_org and operation_key = v_key;
+  if found then
+    if v_existing.site_id is distinct from v_site or v_existing.supplier_id is distinct from v_supplier
+       or v_existing.reason <> v_reason or v_existing.document_ref <> v_docref
+       or (v_existing.employee_id is null and v_req_emp is not null)
+       or (v_existing.employee_id is not null
+           and v_existing.employee_id is distinct from case when v_type = 'scarico_cantiere' then coalesce(v_req_emp, v_my_emp) else v_req_emp end) then
+      perform public._fail('EC_CHIAVE', 'questa operazione risulta già registrata con dati diversi: nulla è stato modificato. Ricarica la pagina e controlla i movimenti');
+    end if;
+    return public._post_movement(v_org, jsonb_build_object(
+      'product_id', v_product, 'quantity', p_movement->>'quantity', 'type', v_type,
+      'from_warehouse_id', v_from, 'to_warehouse_id', v_to, 'operation_key', v_key));
+  end if;
+
+  if v_type = 'rettifica' and length(trim(v_reason)) < 3 then
     perform public._fail('EC_DATI', 'rettifica: scrivi la causale (almeno 3 caratteri)');
   end if;
-  if v_type = 'reso_fornitore' and nullif(p_movement->>'supplier_id', '') is null then
+  if v_type = 'reso_fornitore' and v_supplier is null then
     perform public._fail('EC_DATI', 'reso a fornitore: indica il fornitore');
   end if;
-  if v_type not in ('acquisto', 'reso_fornitore') and nullif(p_movement->>'supplier_id', '') is not null then
+  if v_type not in ('acquisto', 'reso_fornitore') and v_supplier is not null then
     perform public._fail('EC_DATI', 'il fornitore si indica solo per acquisti e resi a fornitore');
   end if;
 
-  v_key := public._op_key(case when v_mode = 'consumo' then 'consumo' else 'manual' end, p_movement->>'operation_key');
-  perform public._lock_products(v_org, array[v_product]);
-  v_existed := exists (select 1 from public.stock_movements where organization_id = v_org and operation_key = v_key);
+  -- 0017: lo scarico verso il cantiere parte solo da un magazzino temporaneo ammesso.
+  if v_type = 'scarico_cantiere' then
+    select * into wf from public.warehouses where id = v_from and organization_id = v_org;
+    if not found then
+      perform public._fail('EC_DATI', 'magazzino di origine non valido');
+    end if;
+    if wf.kind in ('principale', 'deposito') then
+      perform public._fail('EC_DATI', format('lo scarico verso un cantiere si fa solo da un furgone, una squadra o il magazzino del cantiere, non da %s: prima affida il materiale', wf.name));
+    end if;
+    if v_site is null then
+      perform public._fail('EC_DATI', 'indica il cantiere');
+    end if;
+    if not public._consume_allowed(v_org, v_site, wf.id, 'consumo', null, v_role, v_my_emp) then
+      perform public._fail('EC_PERMESSO', format('non puoi consumare da %s per questo cantiere', wf.name));
+    end if;
+    v_employee := public._material_user(v_org, v_role, v_my_emp, v_req_emp);
+  elsif v_req_emp is not null then
+    perform public._fail('EC_DATI', 'chi ha usato il materiale si indica solo per i consumi');
+  end if;
 
+  perform public._lock_products(v_org, array[v_product]);
   v_id := public._post_movement(v_org, jsonb_build_object(
     'product_id', v_product, 'quantity', p_movement->>'quantity', 'type', v_type,
     'from_warehouse_id', v_from, 'to_warehouse_id', v_to, 'site_id', v_site,
-    'supplier_id', nullif(p_movement->>'supplier_id', ''),
-    'reason', left(coalesce(p_movement->>'reason', ''), 500),
-    'document_ref', left(coalesce(p_movement->>'document_ref', ''), 100),
+    'supplier_id', v_supplier, 'employee_id', v_employee,
+    'reason', v_reason, 'document_ref', v_docref,
     'source_type', case when v_mode = 'consumo' then 'consumo' else 'manuale' end,
     'operation_key', v_key,
     'client_recorded_at', p_movement->>'client_recorded_at'));
-  if not v_existed then
-    perform public.write_audit(v_org, case when v_mode = 'consumo' then 'magazzino.consumo' else 'magazzino.movimento' end,
-                               'stock_movement', v_id, format('Movimento %s di %s', v_type, p_movement->>'quantity'),
-                               p_movement - 'unit_cost' - 'user_id' - 'occurred_at');
-  end if;
+  perform public.write_audit(v_org, case when v_mode = 'consumo' then 'magazzino.consumo' else 'magazzino.movimento' end,
+                             'stock_movement', v_id, format('Movimento %s di %s', v_type, p_movement->>'quantity'),
+                             p_movement - 'unit_cost' - 'user_id' - 'occurred_at');
   return v_id;
 end $$;
```
### save_daily_report
```diff
--- /tmp/claude-0/s/168159599667/scratchpad/pre.sql	2026-12-11 13:54:45.425968595 +0000
+++ /tmp/claude-0/s/168159599667/scratchpad/new.sql	2026-12-11 13:54:45.445968594 +0000
@@ -1,9 +1,11 @@
--- supabase/migrations/20261210000011_privacy_dipendenti.sql
+-- supabase/migrations/20261210000017_consumi_affidati.sql
 create or replace function public.save_daily_report(p jsonb)
 returns jsonb language plpgsql security definer set search_path = public as $$
 declare
   v_org      uuid := public.auth_org_id();
   v_profile  uuid := public.auth_profile_id();
+  v_role     text := public.auth_role();
+  v_my_emp   uuid := public.auth_employee_id();
   v_id       uuid;
   v_site     uuid;
   v_date     date;
@@ -21,10 +23,13 @@
   v_src      text;
   v_qty      numeric;
   v_mid      uuid;
+  v_lemp     uuid;
   v_wqty     numeric;
   v_mat_ids  uuid[] := '{}';
   v_emp_ids  uuid[] := '{}';
+  v_author_emp uuid;
   old_mat    public.daily_report_materials;
+  v_found    boolean;
 begin
   if v_org is null or v_profile is null then
     perform public._fail('EC_PERMESSO', 'utente non autenticato o profilo non attivo');
@@ -94,7 +99,8 @@
     elsif r.status <> 'bozza' then
       perform public._fail('EC_STATO', 'il rapportino è già stato inviato: non si modifica più');
     end if;
-    if r.site_id <> v_site and exists (select 1 from public.daily_report_materials where report_id = r.id and movement_id is not null) then
+    -- 0017: anche i movimenti di righe già tolte (report_has_movements) bloccano il cambio di cantiere.
+    if r.site_id <> v_site and public.report_has_movements(r.id) then
       perform public._fail('EC_STATO', 'il cantiere non può essere cambiato: alcuni materiali sono già stati scaricati');
     end if;
     update public.daily_reports
@@ -163,7 +169,10 @@
     values (r.id, v_org, coalesce((p#>>'{incident,occurred}')::boolean, false), coalesce(p#>>'{incident,description}', ''));
   end if;
 
-  -- Materiali: aggiornamento per id; le righe già scaricate non cambiano.
+  -- Persone che possono comparire come «chi ha usato» su una riga nuova: presenti e autore.
+  select pr.employee_id into v_author_emp from public.profiles pr where pr.id = r.author_id;
+
+  -- Materiali: aggiornamento per id.
   for v_line in select * from jsonb_array_elements(coalesce(p->'materials', '[]')) loop
     v_mid := public._as_uuid(v_line->>'id', 'Riga materiale');
     if v_mid is null then
@@ -179,38 +188,67 @@
     end if;
     v_qty := public._as_qty(v_line->>'quantity');
     v_src := v_line->>'source';
-    if v_src is null or v_src not in ('magazzino', 'cantiere') then
+    if v_src is null or v_src not in ('magazzino', 'cantiere', 'affidato') then
       perform public._fail('EC_DATI', 'origine del materiale non valida');
     end if;
-    v_wh := case when v_src = 'magazzino' then public._as_uuid(v_line->>'warehouse_id', 'Magazzino') else null end;
+    v_wh := case when v_src in ('magazzino', 'affidato') then public._as_uuid(v_line->>'warehouse_id', 'Magazzino') else null end;
+    v_lemp := case when v_src = 'affidato' then public._as_uuid(v_line->>'employee_id', 'Persona') else null end;
     if v_wh is not null and not exists (select 1 from public.warehouses where id = v_wh and organization_id = v_org) then
       perform public._fail('EC_DATI', 'magazzino non valido: sceglilo dall''elenco');
     end if;
 
     select * into old_mat from public.daily_report_materials where id = v_mid;
-    if found then
-      if old_mat.report_id <> r.id then
-        perform public._fail('EC_PERMESSO', 'riga materiale di un altro rapportino');
-      end if;
-      if old_mat.movement_id is not null then
-        if old_mat.product_id <> v_prod or old_mat.source <> v_src or old_mat.warehouse_id is distinct from v_wh or old_mat.quantity <> v_qty then
-          perform public._fail('EC_STATO', 'un materiale già scaricato dal magazzino non si modifica: per correggere registra un movimento');
+    v_found := found;
+    if v_found and old_mat.report_id <> r.id then
+      perform public._fail('EC_PERMESSO', 'riga materiale di un altro rapportino');
+    end if;
+    if v_found and old_mat.movement_id is not null then
+      if old_mat.product_id <> v_prod or old_mat.source <> v_src or old_mat.warehouse_id is distinct from v_wh
+         or old_mat.employee_id is distinct from v_lemp then
+        perform public._fail('EC_STATO', 'di un materiale già scaricato si può cambiare solo la quantità: articolo, magazzino e persona restano quelli dello scarico. Per cambiarli togli la riga e aggiungine una nuova');
+      end if;
+      if old_mat.quantity <> v_qty then
+        if public._report_line_legacy(r.id, v_mid) then
+          perform public._fail('EC_STATO', 'una riga scaricata prima dell''aggiornamento del magazzino non si modifica più: per una correzione avvisa il titolare');
         end if;
-        continue;
+        update public.daily_report_materials set quantity = v_qty where id = v_mid;
+      end if;
+      continue;
+    end if;
+
+    -- Riga «affidato» nuova o cambiata: magazzino ammesso per questo rapportino, persona tra i presenti.
+    if v_src = 'affidato' and not (v_found and old_mat.source = 'affidato' and old_mat.product_id = v_prod
+                                   and old_mat.warehouse_id = v_wh and old_mat.employee_id = v_lemp) then
+      if v_wh is null then
+        perform public._fail('EC_DATI', 'indica da quale furgone, squadra o magazzino di cantiere arriva il materiale');
       end if;
+      if v_lemp is null then
+        perform public._fail('EC_DATI', 'indica chi ha usato il materiale');
+      end if;
+      if not (v_lemp = any(v_emp_ids) or v_lemp is not distinct from v_author_emp) then
+        perform public._fail('EC_DATI', 'chi ha usato il materiale deve essere tra i presenti del rapportino');
+      end if;
+      if not public._consume_allowed(v_org, v_site, v_wh, 'rapportino', r.id, v_role, v_my_emp) then
+        perform public._fail('EC_PERMESSO', 'magazzino non ammesso per questo rapportino: scegli un furgone, una squadra o il magazzino del cantiere delle persone presenti');
+      end if;
+    end if;
+
+    if v_found then
       update public.daily_report_materials
-         set product_id = v_prod, quantity = v_qty, source = v_src, warehouse_id = v_wh
+         set product_id = v_prod, quantity = v_qty, source = v_src, warehouse_id = v_wh, employee_id = v_lemp
        where id = v_mid;
     else
-      insert into public.daily_report_materials (id, report_id, organization_id, product_id, quantity, source, warehouse_id)
-      values (v_mid, r.id, v_org, v_prod, v_qty, v_src, v_wh);
+      insert into public.daily_report_materials (id, report_id, organization_id, product_id, quantity, source, warehouse_id, employee_id)
+      values (v_mid, r.id, v_org, v_prod, v_qty, v_src, v_wh, v_lemp);
     end if;
   end loop;
-  if exists (select 1 from public.daily_report_materials
-             where report_id = r.id and movement_id is not null and not (id = any(v_mat_ids))) then
-    perform public._fail('EC_STATO', 'un materiale già scaricato dal magazzino non si rimuove: per correggere registra un movimento');
+  -- Righe tolte (anche già scaricate: all'invio la differenza diventa un reso), tranne le storiche.
+  if exists (select 1 from public.daily_report_materials d
+              where d.report_id = r.id and not (d.id = any(v_mat_ids)) and d.movement_id is not null
+                and public._report_line_legacy(r.id, d.id)) then
+    perform public._fail('EC_STATO', 'una riga scaricata prima dell''aggiornamento del magazzino non si toglie più: per una correzione avvisa il titolare');
   end if;
-  delete from public.daily_report_materials where report_id = r.id and movement_id is null and not (id = any(v_mat_ids));
+  delete from public.daily_report_materials where report_id = r.id and not (id = any(v_mat_ids));
 
   perform public.write_audit(v_org, case when v_created then 'rapportino.creato' else 'rapportino.modificato' end,
                              'daily_report', r.id,
```
### submit_daily_report
```diff
--- /tmp/claude-0/s/168159599667/scratchpad/pre.sql	2026-12-11 13:54:45.465968593 +0000
+++ /tmp/claude-0/s/168159599667/scratchpad/new.sql	2026-12-11 13:54:45.489968592 +0000
@@ -1,14 +1,27 @@
--- supabase/migrations/20261210000006_integrita_registro.sql
+-- supabase/migrations/20261210000017_consumi_affidati.sql
 create or replace function public.submit_daily_report(p_report uuid)
 returns integer language plpgsql security definer set search_path = public as $$
 declare
   r         public.daily_reports;
+  v_role    text := public.auth_role();
+  v_my_emp  uuid := public.auth_employee_id();
+  v_prefix  text;
+  v_lines   uuid[];
+  v_lid     uuid;
   line      public.daily_report_materials;
+  v_has     boolean;
+  st        record;
+  wf        public.warehouses;
+  p         public.products;
+  v_people  uuid[];
+  v_want    numeric;
+  v_delta   numeric;
   v_key     text;
   v_mv      uuid;
   v_created integer := 0;
-  v_existed boolean;
+  v_corr    integer := 0;
   v_site    text;
+  v_perm    text[] := array['principale', 'deposito'];
 begin
   perform pg_advisory_xact_lock(hashtext('mov:' || coalesce(public.auth_org_id()::text, '')));
   select * into r from public.daily_reports where id = p_report for update;
@@ -31,31 +44,124 @@
     perform public._fail('EC_DATI', 'descrivi almeno una lavorazione svolta');
   end if;
 
+  v_prefix := 'report:' || r.id || ':line:';
+  v_people := array(select w.employee_id from public.daily_report_workers w where w.report_id = r.id
+                    union
+                    select pr.employee_id from public.profiles pr where pr.id = r.author_id and pr.employee_id is not null);
+
+  -- Righe da trattare, nell'ordine di articolo e riga (lock degli articoli in ordine di id).
+  select array_agg(x.lid order by x.pid, x.lid) into v_lines from (
+    select y.lid, min(y.pid::text) as pid from (
+      select d.id as lid, d.product_id as pid
+        from public.daily_report_materials d
+       where d.report_id = r.id and d.source in ('magazzino', 'affidato')
+      union all
+      select split_part(substr(m.operation_key, length(v_prefix) + 1), ':', 1)::uuid, m.product_id
+        from public.stock_movements m
+       where m.organization_id = r.organization_id and m.source_type = 'rapportino' and m.source_id = r.id
+         and left(m.operation_key, length(v_prefix)) = v_prefix
+         and split_part(substr(m.operation_key, length(v_prefix) + 1), ':', 1)
+             ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
+    ) y group by y.lid
+  ) x;
+
   perform public._lock_products(r.organization_id, array(
-    select product_id from public.daily_report_materials
-    where report_id = r.id and source = 'magazzino' and movement_id is null));
+    select d.product_id from public.daily_report_materials d where d.report_id = r.id and d.source in ('magazzino', 'affidato')
+    union
+    select m.product_id from public.stock_movements m
+     where m.organization_id = r.organization_id and m.source_type = 'rapportino' and m.source_id = r.id));
+
+  foreach v_lid in array coalesce(v_lines, '{}') loop
+    select * into line from public.daily_report_materials d where d.id = v_lid and d.report_id = r.id;
+    v_has := found and line.source in ('magazzino', 'affidato');
+    st := public._report_line_state(r.organization_id, r.id, v_lid);
+
+    if st.moves = 0 then
+      -- Primo scarico della riga.
+      if not v_has then continue; end if;
+      select * into p from public.products where id = line.product_id;
+      if line.movement_id is not null then
+        -- Riga storica (chiave precedente alla 0017) già scaricata da questo rapportino: nulla da fare,
+        -- come prima della 0017.
+        if exists (select 1 from public.stock_movements m
+                    where m.id = line.movement_id and m.organization_id = r.organization_id
+                      and m.source_type = 'rapportino' and m.source_id = r.id) then
+          continue;
+        end if;
+        perform public._fail('EC_STATO', format('«%s»: la riga risulta collegata a un movimento che non le appartiene. Ricarica il rapportino', p.name));
+      end if;
+      if line.source = 'magazzino' then
+        perform public._fail('EC_DATI', format('«%s»: il prelievo diretto da un magazzino fisso non è più ammesso. Sostituisci la riga con materiale affidato (furgone, squadra o magazzino del cantiere)', p.name));
+      end if;
+      select * into wf from public.warehouses where id = line.warehouse_id and organization_id = r.organization_id;
+      if not found then
+        perform public._fail('EC_DATI', format('«%s»: magazzino non valido', p.name));
+      end if;
+      if not wf.active then
+        perform public._fail('EC_STATO', format('%s è chiuso: scegli un altro magazzino per «%s»', wf.name, p.name));
+      end if;
+      if not public._consume_allowed(r.organization_id, r.site_id, wf.id, 'rapportino', r.id, v_role, v_my_emp) then
+        perform public._fail('EC_PERMESSO', format('«%s»: %s non è tra i magazzini ammessi per questo rapportino', p.name, wf.name));
+      end if;
+      if line.employee_id is null or not (line.employee_id = any(v_people)) then
+        perform public._fail('EC_DATI', format('«%s»: chi ha usato il materiale deve essere tra i presenti del rapportino', p.name));
+      end if;
+      v_key := v_prefix || v_lid;
+      v_mv := public._post_movement(r.organization_id, jsonb_build_object(
+        'product_id', line.product_id, 'quantity', line.quantity, 'type', 'scarico_cantiere',
+        'from_warehouse_id', wf.id, 'site_id', r.site_id, 'employee_id', line.employee_id,
+        'reason', format('Materiali da rapportino %s', r.number), 'document_ref', r.number,
+        'source_type', 'rapportino', 'source_id', r.id, 'operation_key', v_key));
+      update public.daily_report_materials set movement_id = v_mv where id = line.id;
+      v_created := v_created + 1;
+      continue;
+    end if;
 
-  for line in
-    select * from public.daily_report_materials
-    where report_id = r.id and source = 'magazzino' and movement_id is null
-    order by product_id, id
-  loop
-    if line.warehouse_id is null then
-      perform public._fail('EC_DATI', 'indica il magazzino di prelievo per ogni materiale');
+    -- Riga già registrata: dati SOLO dai movimenti immutabili.
+    if st.base_id is null then
+      perform public._fail('EC_STATO', 'movimenti di una riga del rapportino incoerenti: contatta il titolare');
+    end if;
+    select * into p from public.products where id = st.product_id;
+    if v_has and (line.product_id <> st.product_id or line.warehouse_id is distinct from st.origin_id
+                  or line.employee_id is distinct from st.employee_id or line.movement_id is distinct from st.base_id) then
+      perform public._fail('EC_STATO', format('«%s»: la riga non corrisponde più al suo scarico. Toglila e aggiungine una nuova', p.name));
     end if;
-    if not public.can_access_warehouse(line.warehouse_id) then
-      perform public._fail('EC_PERMESSO', 'magazzino di prelievo non accessibile');
+    v_want := case when v_has then line.quantity else 0 end;
+    v_delta := v_want - st.net;
+    if v_delta = 0 then continue; end if;
+    select * into wf from public.warehouses where id = st.origin_id;
+    v_key := v_prefix || v_lid || ':rettifica:' || st.moves;
+
+    if v_delta > 0 then
+      if wf.kind = any(v_perm) then
+        perform public._fail('EC_DATI', format('«%s» era stato prelevato da %s (magazzino fisso): per usarne di più aggiungi una riga di materiale affidato', p.name, wf.name));
+      end if;
+      if not wf.active then
+        perform public._fail('EC_STATO', format('%s, da cui era uscito «%s», è chiuso: per usarne di più aggiungi una riga da un magazzino aperto', wf.name, p.name));
+      end if;
+      if not public._consume_allowed(r.organization_id, r.site_id, wf.id, 'rapportino', r.id, v_role, v_my_emp) then
+        perform public._fail('EC_PERMESSO', format('«%s»: %s non è più tra i magazzini ammessi per questo rapportino. Aggiungi una riga da un magazzino ammesso', p.name, wf.name));
+      end if;
+      if st.employee_id is null or not (st.employee_id = any(v_people)) then
+        perform public._fail('EC_DATI', format('«%s»: chi lo aveva usato non è più tra i presenti. Aggiungi una riga nuova indicando chi ha usato il materiale', p.name));
+      end if;
+      perform public._post_movement(r.organization_id, jsonb_build_object(
+        'product_id', st.product_id, 'quantity', v_delta, 'type', 'scarico_cantiere',
+        'from_warehouse_id', wf.id, 'site_id', r.site_id, 'employee_id', st.employee_id,
+        'reason', format('Rettifica rapportino %s: +%s', r.number, v_delta), 'document_ref', r.number,
+        'source_type', 'rapportino', 'source_id', r.id, 'operation_key', v_key));
+    else
+      if not wf.active then
+        perform public._fail('EC_STATO', format('%s, da cui era uscito «%s», è chiuso: il reso di %s non si può registrare. Avvisa il titolare: dalla scheda del rapportino userà «Regolarizza reso»',
+                                                wf.name, p.name, -v_delta));
+      end if;
+      perform public._post_movement(r.organization_id, jsonb_build_object(
+        'product_id', st.product_id, 'quantity', -v_delta, 'type', 'reso_cantiere',
+        'to_warehouse_id', wf.id, 'site_id', r.site_id, 'employee_id', st.employee_id,
+        'reason', format('Rettifica rapportino %s: reso di %s', r.number, -v_delta), 'document_ref', r.number,
+        'source_type', 'rapportino', 'source_id', r.id, 'operation_key', v_key));
     end if;
-    -- Chiave costruita dal server con id del server: nessun dato del client.
-    v_key := format('report:%s:line:%s', r.id, line.id);
-    v_existed := exists (select 1 from public.stock_movements where organization_id = r.organization_id and operation_key = v_key);
-    v_mv := public._post_movement(r.organization_id, jsonb_build_object(
-      'product_id', line.product_id, 'quantity', line.quantity, 'type', 'scarico_cantiere',
-      'from_warehouse_id', line.warehouse_id, 'site_id', r.site_id,
-      'reason', format('Materiali da rapportino %s', r.number), 'document_ref', r.number,
-      'source_type', 'rapportino', 'source_id', r.id, 'operation_key', v_key));
-    update public.daily_report_materials set movement_id = v_mv where id = line.id;
-    if not v_existed then v_created := v_created + 1; end if;
+    v_corr := v_corr + 1;
   end loop;
 
   update public.daily_reports
@@ -65,9 +171,14 @@
   select name into v_site from public.sites where id = r.site_id;
   insert into public.notifications (organization_id, type, title, message, href, audience, site_id)
   values (r.organization_id, 'nuovo_rapportino', format('Nuovo rapportino %s', r.number),
-          format('%s · %s scarichi di magazzino', v_site, v_created), format('/rapportini/%s', r.id),
-          array['admin'], r.site_id);
+          format('%s · %s scarichi di magazzino%s', v_site, v_created,
+                 case when v_corr > 0 then format(', %s rettifiche', v_corr) else '' end),
+          format('/rapportini/%s', r.id), array['admin'], r.site_id);
   perform public.write_audit(r.organization_id, 'rapportino.inviato', 'daily_report', r.id,
                              format('Inviato il rapportino %s (%s scarichi)', r.number, v_created));
-  return v_created;
+  if v_corr > 0 then
+    perform public.write_audit(r.organization_id, 'rapportino.rettifica_consumi', 'daily_report', r.id,
+                               format('Rettifica dei consumi del rapportino %s: %s movimenti di correzione', r.number, v_corr));
+  end if;
+  return v_created + v_corr;
 end $$;
```
### deliver_material_request
```diff
--- /tmp/claude-0/s/168159599667/scratchpad/pre.sql	2026-12-11 13:54:45.517968591 +0000
+++ /tmp/claude-0/s/168159599667/scratchpad/new.sql	2026-12-11 13:54:45.537968590 +0000
@@ -1,4 +1,4 @@
--- supabase/migrations/20261210000006_integrita_registro.sql
+-- supabase/migrations/20261210000017_consumi_affidati.sql
 create or replace function public.deliver_material_request(
   p_request uuid, p_warehouse uuid, p_lines jsonb, p_note text, p_operation_key text
 ) returns integer language plpgsql security definer set search_path = public as $$
@@ -16,6 +16,8 @@
   v_mv       uuid;
   v_count    integer := 0;
   v_open     integer;
+  v_site_wh  uuid;
+  v_resp     uuid;
 begin
   perform pg_advisory_xact_lock(hashtext('mov:' || coalesce(public.auth_org_id()::text, '')));
   if not public.has_role('admin') then
@@ -49,7 +51,11 @@
                      where m.organization_id = r.organization_id
                        and m.operation_key = format('request:%s:delivery:%s:%s', r.id, v_op, v_item)
                        and m.product_id = i.product_id and m.quantity = public._as_qty(v_line->>'quantity')
-                       and m.from_warehouse_id = p_warehouse and m.type = 'scarico_cantiere') then
+                       and m.from_warehouse_id = p_warehouse
+                       and ((m.type = 'scarico_cantiere' and m.to_warehouse_id is null)
+                            or (m.type = 'affidamento' and exists (
+                                  select 1 from public.warehouses w
+                                   where w.id = m.to_warehouse_id and w.kind = 'cantiere' and w.site_id = r.site_id)))) then
         perform public._fail('EC_CHIAVE', 'questa consegna risulta già registrata con dati diversi');
       end if;
     end loop;
@@ -60,6 +66,10 @@
     perform public._fail('EC_STATO', 'la richiesta deve essere approvata prima della consegna');
   end if;
 
+  -- Magazzino del cantiere (creato dal server se manca): lì arriva il materiale.
+  v_site_wh := public._site_warehouse(r.organization_id, r.site_id);
+  select responsible_employee_id into v_resp from public.warehouses where id = v_site_wh;
+
   perform public._lock_products(r.organization_id, array(
     select i.product_id from public.material_request_items i
     where i.request_id = r.id and i.id in (select (e->>'item_id')::uuid from jsonb_array_elements(p_lines) e)));
@@ -81,8 +91,9 @@
     end if;
     v_key := format('request:%s:delivery:%s:%s', r.id, v_op, it.id);
     v_mv := public._post_movement(r.organization_id, jsonb_build_object(
-      'product_id', it.product_id, 'quantity', v_qty, 'type', 'scarico_cantiere',
-      'from_warehouse_id', p_warehouse, 'site_id', r.site_id,
+      'product_id', it.product_id, 'quantity', v_qty, 'type', 'affidamento',
+      'from_warehouse_id', p_warehouse, 'to_warehouse_id', v_site_wh, 'site_id', r.site_id,
+      'employee_id', v_resp,
       'reason', format('Consegna richiesta %s', r.number), 'document_ref', r.number,
       'source_type', 'richiesta', 'source_id', r.id, 'operation_key', v_key));
     insert into public.material_request_delivery_lines (delivery_id, item_id, organization_id, quantity, movement_id)
```
### Policy drm_* (0017): diff rispetto alla versione precedente (0002)
`drm_select` e `drm_insert` restano invariate. `drm_update` e `drm_delete` perdono la condizione `movement_id is null`:
fino alla 0017 una riga già scaricata era immutabile e non si poteva né ridurre né togliere (difetto noto: il reinvio
non poteva fare «solo la differenza»). La protezione dei campi passa al trigger `daily_report_materials_00_guard`
(articolo, magazzino, origine, movimento e persona restano quelli dello scarico; cambiano solo quantità e presenza)
e a `save_daily_report` (EC_STATO). **Attenzione:** il trigger è INVOKER e scatta solo sulle scritture dirette
(`current_user = authenticated`); dentro le RPC SECURITY DEFINER valgono i controlli delle funzioni. La migrazione
si interrompe se le policy trovate non sono quelle attese (controllo da `pg_policies`).
```diff
 create policy drm_select on public.daily_report_materials for select to authenticated using (public.can_view_report(report_id));
 create policy drm_insert on public.daily_report_materials for insert to authenticated
   with check (public.can_edit_report(report_id) and organization_id = public.auth_org_id() and movement_id is null);
 create policy drm_update on public.daily_report_materials for update to authenticated
-  using (public.can_edit_report(report_id) and movement_id is null)
-  with check (public.can_edit_report(report_id) and movement_id is null);
+  using (public.can_edit_report(report_id))
+  with check (public.can_edit_report(report_id));
 create policy drm_delete on public.daily_report_materials for delete to authenticated
-  using (public.can_edit_report(report_id) and movement_id is null);
+  using (public.can_edit_report(report_id));
```

## Definizioni complete della 0018
```sql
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
```
## 7a: i 34 controlli rimossi (`expect`) nei test esistenti, con motivo e sostituto
Conteggio da `git show 19a602c -U0 -- tests/` escludendo i file nuovi: **34 righe `expect` rimosse, 58 aggiunte**
(le aggiunte comprendono i controlli nuovi dei file adattati; `tests/consumi-affidati.test.ts` è escluso). Nessun
controllo è stato tolto senza un sostituto che verifica lo stesso fatto sul magazzino giusto o la nuova regola.

Motivo comune **M1** «lo scarico non parte più dal Centrale»: dal 0017 un consumo parte solo da un magazzino
temporaneo; i test ora affidano prima il materiale (`entrustToSite`) e leggono la giacenza del magazzino del cantiere.
Il controllo è lo stesso (giacenza = prima − quantità), cambia solo il magazzino letto.

| File | Rimossi | Motivo | Controllo che li sostituisce |
|---|---|---|---|
| `direct-unload-check` | 4 | `siteId capannone` senza magazzino (1): la riga «magazzino» senza origine non è più valida; 3 letture di `WH.central` (M1) | riga con `warehouseId: capWh` (stesso `.size` = 1) e `getStock(..., villaWh)` con gli stessi valori `stock0 - 4` e `stock0 - 8`; in più un controllo nuovo sulla riga storica |
| `flows` | 13 | 11 letture di `WH.central` nei test di consumo, rapportino, riapertura e reso (M1); 1 attesa «Giacenza insufficiente» sul consumo dal fisso (ora l'errore è «prima affida il materiale»); 1 `getStock(cement) = stockBefore − 10` dopo la consegna di una richiesta (la consegna ora è un affidamento: non scarica) | stesse 11 verifiche su `siteWh` con gli stessi valori; «prima affida il materiale» per il fisso **più** «Giacenza insufficiente» ripristinata sul magazzino del cantiere (`over.ok = false`); consegna: `delivered.type = affidamento`, totale invariato (`= stockBefore`) e Centrale `− 10`; in aggiunta `mv.userId = luca`, `mv.employeeId` e `employeeId` su ogni movimento del rapportino |
| `privacy-dipendenti` | 2 | un capocantiere non può più indicare il dipendente di un altro cantiere (Paolo) né uno sconosciuto per un consumo: l'attribuzione è sempre di chi consuma (`EC_PERMESSO`, regola 0017) | gli stessi due tentativi ora devono fallire con «che hai usato tu»; terzo controllo nuovo: senza dipendente «puoi usare solo…» |
| `remote-commands` | 4 | `REMOTE_COMMANDS.size` 17 → 19; elenco dei comandi in coda e delle funzioni (`assign_and_consume` / `stock.assign_consume` aggiunti); payload del consumo senza `employee_id` e `from_warehouse_id` | gli stessi controlli con 19, le liste ampliate e il payload completo; in aggiunta il payload multi-riga di «Affida e consuma» (nessun `user_id` inviato dal client) |
| `residuals-precision` | 3 | la consegna ora è un affidamento: non aumenta `unaccounted` (−`before + 10`), non imposta `lastDeliveryAt` e il rapportino non vede più «consegnato non dichiarato» in più | `balance.unaccounted = before` (con `before > 0`), `getStock(siteWh) = 10`, `deliveredNotDeclaredForLines(...).unaccounted = before`; consumo di sabbia da `siteWh` |
| `stock-operations` | 1 | un consumo senza «chi ha usato» (titolare) non è più valido | errore «chi ha usato» **e** consumo valido con `employeeId: EMP.giuseppe` |
| `work-entry-import` | 4 | `fromWarehouseId: WH.central` e 3 letture di `WH.central` (M1) | `fromWarehouseId: siteWh` e letture su `siteWh` con gli stessi valori; test nuovo: lavoro dal fisso → riga storica «Dal magazzino» salvata, invio rifiutato «Sostituisci la riga…», nessun movimento |
| `worker` | 3 | letture di `WH.central` (M1) sui test di registrazione, correzione, reinvio | letture su `siteWh`, stessi valori |
| `inventory-domain`, `dispatch-queue`, `supabase-mappers` | 0 | adattati senza rimuovere `expect` (seed con affidamento, `employeeId: null` normalizzato) | consumo dal fisso → `ok = false` (nuovo), consumo dal magazzino del cantiere |

**Totale 4 + 13 + 2 + 4 + 3 + 1 + 4 + 3 = 34.** Dettaglio riga per riga nel diff che segue.

### tests/helpers/entrust.ts e diff dei test 7a
```diff
diff --git a/tests/direct-unload-check.test.ts b/tests/direct-unload-check.test.ts
index 695c33a..951a9f8 100644
--- a/tests/direct-unload-check.test.ts
+++ b/tests/direct-unload-check.test.ts
@@ -9,12 +9,14 @@ import { registerConsumption } from "@/features/inventory/service";
 import { saveReportDraft, submitReport } from "@/features/reports/service";
 import { directUnloadOverlaps } from "@/features/reports/direct-unload-check";
 import type { ReportInput } from "@/lib/validation/schemas";
-import { EMP, SITE, USER, WH, p } from "@/lib/seed/ids";
+import { EMP, SITE, USER, p } from "@/lib/seed/ids";
+import { entrustToSite } from "./helpers/entrust";
 
 /**
  * Avviso di possibile doppio scarico tra «Materiale usato» e rapportino.
  * Scenario: il capocantiere scarica 4 sacchi di cemento con «Materiale usato» e poi
  * compila il rapportino dello stesso giorno sullo stesso cantiere.
+ * 0017: il materiale si consuma solo dopo l'affidamento al magazzino del cantiere; la riga del rapportino è «affidato».
  */
 
 const NOW = new Date("2026-12-03T10:00:00");
@@ -39,12 +41,15 @@ function harness() {
   };
 }
 
+let villaWh = "";
+let capWh = "";
 const line = (over: Partial<ReportMaterialLine> = {}): ReportMaterialLine => ({
   id: `mat-${++counter}`,
   productId: CEMENTO,
   quantity: 4,
-  source: "magazzino",
-  warehouseId: WH.central,
+  source: "affidato",
+  warehouseId: villaWh,
+  employeeId: EMP.giuseppe,
   movementId: null,
   ...over,
 });
@@ -71,7 +76,7 @@ describe("Avviso di possibile doppio scarico con «Materiale usato»", () => {
     const res = h.run(
       registerConsumption,
       {
-        values: { siteId: over.siteId ?? SITE.villa, warehouseId: WH.central, productId: over.productId ?? CEMENTO, quantity: over.quantity ?? 4, note: "" },
+        values: { siteId: over.siteId ?? SITE.villa, warehouseId: over.siteId === SITE.capannone ? capWh : villaWh, productId: over.productId ?? CEMENTO, quantity: over.quantity ?? 4, note: "" },
         operationKey: `cons-${++counter}`,
       },
       USER.luca,
@@ -82,6 +87,9 @@ describe("Avviso di possibile doppio scarico con «Materiale usato»", () => {
 
   beforeEach(() => {
     h = harness();
+    villaWh = entrustToSite(h, SITE.villa, CEMENTO, 20);
+    entrustToSite(h, SITE.villa, SABBIA, 10);
+    capWh = entrustToSite(h, SITE.capannone, CEMENTO, 10);
   });
 
   it("nessun avviso senza scarichi «Materiale usato» nello stesso giorno (dati demo)", () => {
@@ -90,7 +98,7 @@ describe("Avviso di possibile doppio scarico con «Materiale usato»", () => {
     expect(directUnloadOverlaps(h.db, { siteId: SITE.villa, date: TODAY, materials: [line()] }).size).toBe(0);
   });
 
-  it("segnala la riga «Dal magazzino» con stesso prodotto, cantiere e giorno", () => {
+  it("segnala la riga «Materiale affidato» con stesso prodotto, cantiere e giorno", () => {
     consume();
     const l = line();
     const res = directUnloadOverlaps(h.db, { siteId: SITE.villa, date: TODAY, materials: [l] });
@@ -116,7 +124,7 @@ describe("Avviso di possibile doppio scarico con «Materiale usato»", () => {
   it("nessun falso avviso per un cantiere diverso", () => {
     consume({ siteId: SITE.capannone });
     expect(directUnloadOverlaps(h.db, { siteId: SITE.villa, date: TODAY, materials: [line()] }).size).toBe(0);
-    expect(directUnloadOverlaps(h.db, { siteId: SITE.capannone, date: TODAY, materials: [line()] }).size).toBe(1);
+    expect(directUnloadOverlaps(h.db, { siteId: SITE.capannone, date: TODAY, materials: [line({ warehouseId: capWh })] }).size).toBe(1);
   });
 
   it("nessun falso avviso per date diverse, anche a cavallo della mezzanotte", () => {
@@ -151,10 +159,10 @@ describe("Avviso di possibile doppio scarico con «Materiale usato»", () => {
   });
 
   it("con «Già presente in cantiere» l'invio del rapportino non genera un secondo movimento", () => {
-    const stock0 = getStock(h.db, CEMENTO, WH.central);
+    const stock0 = getStock(h.db, CEMENTO, villaWh);
     consume();
     const afterConsumption = h.db.movements.length;
-    expect(getStock(h.db, CEMENTO, WH.central)).toBe(stock0 - 4);
+    expect(getStock(h.db, CEMENTO, villaWh)).toBe(stock0 - 4);
 
     // Riga inizialmente «Dal magazzino»: l'avviso compare; l'utente sceglie «Già presente in cantiere».
     const l = line();
@@ -169,17 +177,23 @@ describe("Avviso di possibile doppio scarico con «Materiale usato»", () => {
     expect(sent.ok).toBe(true);
     if (sent.ok) expect(sent.value.movements).toBe(0);
     expect(h.db.movements.length).toBe(afterConsumption);
-    expect(getStock(h.db, CEMENTO, WH.central)).toBe(stock0 - 4);
+    expect(getStock(h.db, CEMENTO, villaWh)).toBe(stock0 - 4);
   });
 
-  it("se l'utente lascia «Dal magazzino» il comportamento resta quello attuale (secondo scarico)", () => {
-    const stock0 = getStock(h.db, CEMENTO, WH.central);
+  it("se l'utente lascia «Materiale affidato» il comportamento resta quello attuale (secondo scarico)", () => {
+    const stock0 = getStock(h.db, CEMENTO, villaWh);
     consume();
     const saved = h.run(saveReportDraft, { values: reportValues([line()]), photos: [] }, USER.luca);
     expect(saved.ok).toBe(true);
     if (!saved.ok) return;
     expect(h.run(submitReport, { id: saved.value.id }, USER.luca).ok).toBe(true);
-    expect(getStock(h.db, CEMENTO, WH.central)).toBe(stock0 - 8);
+    expect(getStock(h.db, CEMENTO, villaWh)).toBe(stock0 - 8);
+  });
+
+  it("le righe storiche «Dal magazzino» non ancora scaricate restano segnalate", () => {
+    consume();
+    const l = line({ source: "magazzino", warehouseId: null, employeeId: null });
+    expect(directUnloadOverlaps(h.db, { siteId: SITE.villa, date: TODAY, materials: [l] }).has(l.id)).toBe(true);
   });
 
   it("il form del rapportino usa il controllo e cambia la provenienza solo su azione esplicita", () => {
diff --git a/tests/dispatch-queue.test.ts b/tests/dispatch-queue.test.ts
index 36effca..f08eb22 100644
--- a/tests/dispatch-queue.test.ts
+++ b/tests/dispatch-queue.test.ts
@@ -8,14 +8,30 @@ import { Outbox } from "@/store/outbox/outbox";
 import type { DemoDatabase } from "@/types/domain";
 import type { ReportInput } from "@/lib/validation/schemas";
 import { FakeServer, freshIndexedDb } from "./helpers/outbox-fakes";
+import { entrustToSite } from "./helpers/entrust";
 
-const seed = createDemoDatabase(new Date("2026-12-10T08:00:00Z"));
-const admin = seed.users.find((u) => u.role === "admin")!;
-const mainWh = defaultWarehouse(seed)!;
-const index = stockIndexOf({ movements: seed.movements, stockLevels: seed.stockLevels });
-const product = seed.products.find((p) => p.active && p.unit === "sacchi" && stockFromIndex(index, p.id, mainWh.id) >= 4)!;
-const stock = stockFromIndex(index, product.id, mainWh.id);
-const site = seed.sites.find((s) => !s.deletedAt && s.status === "attivo")!;
+const NOW = new Date("2026-12-10T08:00:00Z");
+const base = createDemoDatabase(NOW);
+const admin = base.users.find((u) => u.role === "admin")!;
+const centralWh = defaultWarehouse(base)!;
+const baseIndex = stockIndexOf({ movements: base.movements, stockLevels: base.stockLevels });
+const product = base.products.find((p) => p.active && p.unit === "sacchi" && stockFromIndex(baseIndex, p.id, centralWh.id) >= 4)!;
+const site = base.sites.find((s) => !s.deletedAt && s.status === "attivo")!;
+// 0017: si consuma solo dal materiale affidato. Il seed del test affida 4 unità al magazzino del cantiere.
+const seed = (() => {
+  const box = { db: base };
+  let n = 0;
+  const run: Parameters<typeof entrustToSite>[0]["run"] = (action, input, userId) => {
+    const res = action(box.db, input, { user: box.db.users.find((u) => u.id === (userId ?? admin.id))!, now: NOW, newId: () => `seed-${++n}` });
+    if (res.ok) box.db = res.db;
+    return res;
+  };
+  entrustToSite({ get db() { return box.db; }, run }, site.id, product.id, 4);
+  return box.db;
+})();
+const mainWh = seed.warehouses.find((w) => w.kind === "cantiere" && w.siteId === site.id && w.active)!;
+const stock = stockFromIndex(stockIndexOf({ movements: seed.movements, stockLevels: seed.stockLevels }), product.id, mainWh.id);
+const user = seed.employees.find((e) => e.status === "attivo" && e.siteId === site.id)!;
 let k = 0;
 const opKey = () => `10000000-0000-4000-8000-${String(++k).padStart(12, "0")}`;
 
@@ -41,7 +57,7 @@ function setup() {
 }
 
 const consumption = (quantity: number) => ({
-  values: { siteId: site.id, warehouseId: mainWh.id, productId: product.id, quantity, note: "" },
+  values: { siteId: site.id, warehouseId: mainWh.id, productId: product.id, quantity, note: "", employeeId: user.id },
   operationKey: opKey(),
 });
 
diff --git a/tests/flows.test.ts b/tests/flows.test.ts
index 6201f2c..7639f5f 100644
--- a/tests/flows.test.ts
+++ b/tests/flows.test.ts
@@ -16,6 +16,7 @@ import { buildSiteTimeline } from "@/features/sites/timeline";
 import { SITE, USER, WH, p } from "@/lib/seed/ids";
 import { canAccessSite } from "@/lib/permissions";
 import type { ReportInput, SiteInput } from "@/lib/validation/schemas";
+import { entrustToSite } from "./helpers/entrust";
 
 const NOW = new Date("2026-12-03T10:00:00");
 let counter = 0;
@@ -110,30 +111,50 @@ describe("Flussi obbligatori (livello dominio)", () => {
   });
 
   it("TEST 3 — consumo di 5 sacchi di cemento: la giacenza cala esattamente di 5", () => {
-    const before = getStock(h.db, cement, WH.central);
+    // 0017: si consuma solo dal materiale affidato (qui il magazzino del cantiere), mai dal magazzino fisso.
+    const fromFixed = h.run(
+      registerConsumption,
+      { values: { siteId: SITE.villa, warehouseId: WH.central, productId: cement, quantity: 5, note: "Test" }, operationKey: "k-cem-fix" },
+      USER.luca,
+    );
+    expect(fromFixed.ok).toBe(false);
+    if (!fromFixed.ok) expect(fromFixed.error).toMatch(/prima affida il materiale/);
+    const siteWh = entrustToSite(h, SITE.villa, cement, 10);
+    const before = getStock(h.db, cement, siteWh);
     // l'operaio non scarica direttamente: dichiara i materiali in "Registra lavoro"
     const byWorker = h.run(
       registerConsumption,
-      { values: { siteId: SITE.villa, warehouseId: WH.central, productId: cement, quantity: 5, note: "Test" }, operationKey: "k-cem-op" },
+      { values: { siteId: SITE.villa, warehouseId: siteWh, productId: cement, quantity: 5, note: "Test" }, operationKey: "k-cem-op" },
       USER.giuseppe,
     );
     expect(byWorker.ok).toBe(false);
-    expect(getStock(h.db, cement, WH.central)).toBe(before);
+    expect(getStock(h.db, cement, siteWh)).toBe(before);
     const res = h.run(
       registerConsumption,
-      { values: { siteId: SITE.villa, warehouseId: WH.central, productId: cement, quantity: 5, note: "Test" }, operationKey: "k-cem-5" },
+      { values: { siteId: SITE.villa, warehouseId: siteWh, productId: cement, quantity: 5, note: "Test" }, operationKey: "k-cem-5" },
       USER.luca,
     );
     expect(res.ok).toBe(true);
-    expect(getStock(h.db, cement, WH.central)).toBe(before - 5);
+    expect(getStock(h.db, cement, siteWh)).toBe(before - 5);
+    // chi registra e chi ha usato: il capocantiere stesso
+    const mv = h.db.movements.find((m) => m.operationKey === "consumo:k-cem-5")!;
+    expect(mv.userId).toBe(USER.luca);
+    expect(mv.employeeId).toBe(h.db.users.find((u) => u.id === USER.luca)!.employeeId);
     // stessa chiave operazione: nessun doppio scarico
     const again = h.run(
       registerConsumption,
-      { values: { siteId: SITE.villa, warehouseId: WH.central, productId: cement, quantity: 5, note: "Test" }, operationKey: "k-cem-5" },
+      { values: { siteId: SITE.villa, warehouseId: siteWh, productId: cement, quantity: 5, note: "Test" }, operationKey: "k-cem-5" },
       USER.luca,
     );
     expect(again.ok && again.duplicate).toBe(true);
-    expect(getStock(h.db, cement, WH.central)).toBe(before - 5);
+    expect(getStock(h.db, cement, siteWh)).toBe(before - 5);
+    // stessa chiave, nota diversa: errore, nulla cambia
+    const diff = h.run(
+      registerConsumption,
+      { values: { siteId: SITE.villa, warehouseId: siteWh, productId: cement, quantity: 5, note: "Altro" }, operationKey: "k-cem-5" },
+      USER.luca,
+    );
+    expect(diff.ok).toBe(false);
   });
 
   it("TEST 4 — scarico superiore alla giacenza: bloccato e stato invariato", () => {
@@ -147,9 +168,17 @@ describe("Flussi obbligatori (livello dominio)", () => {
       operationKey: "k-over",
     });
     expect(res.ok).toBe(false);
-    if (!res.ok) expect(res.error).toMatch(/Giacenza insufficiente/);
+    // 0017: dal magazzino fisso lo scarico verso il cantiere è rifiutato prima ancora della giacenza.
+    if (!res.ok) expect(res.error).toMatch(/prima affida il materiale/);
     expect(h.db.movements.length).toBe(movementsBefore);
     expect(getStock(h.db, cement, WH.central)).toBe(stock);
+    // Consumo dal magazzino del cantiere oltre la giacenza: bloccato e stato invariato.
+    const siteWh = entrustToSite(h, SITE.villa, cement, 3);
+    const n = h.db.movements.length;
+    const over = h.run(registerConsumption, { values: { siteId: SITE.villa, warehouseId: siteWh, productId: cement, quantity: 4, note: "" }, operationKey: "k-over-site" }, USER.luca);
+    expect(over.ok).toBe(false);
+    if (!over.ok) expect(over.error).toMatch(/Giacenza insufficiente/);
+    expect(h.db.movements.length).toBe(n);
   });
 
   it("TEST 5 + 6 — richiesta approvata senza scarico; la consegna crea un solo movimento", () => {
@@ -172,7 +201,11 @@ describe("Flussi obbligatori (livello dominio)", () => {
     const delivery = { id, warehouseId: WH.central, lines: [{ itemId: req().items[0].id, quantity: 10 }], note: "", operationKey: "dlv-1" };
     expect(h.run(deliverRequest, delivery).ok).toBe(true);
     expect(h.db.movements.length).toBe(movementsBefore + 1); // TEST 6
-    expect(getStock(h.db, cement)).toBe(stockBefore - 10);
+    // 0017: la consegna è un affidamento al magazzino del cantiere: il totale dell'impresa non cambia.
+    const delivered = h.db.movements[h.db.movements.length - 1];
+    expect(delivered.type).toBe("affidamento");
+    expect(getStock(h.db, cement)).toBe(stockBefore);
+    expect(getStock(h.db, cement, WH.central)).toBe(getStock(createDemoDatabase(NOW), cement, WH.central) - 10);
     expect(req().status).toBe("consegnata");
 
     // doppio invio della stessa consegna: idempotente
@@ -247,20 +280,21 @@ describe("Flussi obbligatori (livello dominio)", () => {
     expect(h.db.purchaseOrders.find((o) => o.id === order.id)!.items[0].quantityReceived).toBe(receivedBefore);
   });
 
-  it("rapportino con materiali da magazzino: scarico all'invio, nessun doppio scarico al reinvio", () => {
+  it("rapportino con materiale affidato: scarico all'invio, nessun doppio scarico al reinvio", () => {
+    const siteWh = entrustToSite(h, SITE.villa, cement, 10);
     const values: ReportInput = {
       siteId: SITE.villa, date: "2026-12-03", weather: "sereno", temperature: null,
       workers: [{ employeeId: h.db.employees[2].id, hours: 8 }],
       works: [{ id: "w1", description: "Massetto", activityId: null, quantity: null, unit: "" }],
-      materials: [{ id: "m1", productId: cement, quantity: 5, source: "magazzino", warehouseId: WH.central, movementId: null }],
+      materials: [{ id: "m1", productId: cement, quantity: 5, source: "affidato", warehouseId: siteWh, employeeId: h.db.employees[2].id, movementId: null }],
       problems: "", delays: "", incident: { occurred: false, description: "" }, notes: "", photoIds: [],
     };
-    const before = getStock(h.db, cement, WH.central);
+    const before = getStock(h.db, cement, siteWh);
     const saved = h.run(saveReportDraft, { values, photos: [] }, USER.luca);
     const id = saved.ok ? saved.value.id : "";
-    expect(getStock(h.db, cement, WH.central)).toBe(before); // la bozza non scarica
+    expect(getStock(h.db, cement, siteWh)).toBe(before); // la bozza non scarica
     h.run(submitReport, { id }, USER.luca);
-    expect(getStock(h.db, cement, WH.central)).toBe(before - 5);
+    expect(getStock(h.db, cement, siteWh)).toBe(before - 5);
     h.run(rejectReport, { id, reason: "Correggere le ore" });
     // cambiare prodotto o magazzino di una riga già scaricata: bloccato
     const posted = h.db.dailyReports.find((r) => r.id === id)!.materials[0];
@@ -271,16 +305,16 @@ describe("Flussi obbligatori (livello dominio)", () => {
     let report = h.db.dailyReports.find((r) => r.id === id)!;
     h.run(saveReportDraft, { id, values: { ...values, materials: report.materials }, photos: [] }, USER.luca);
     h.run(submitReport, { id }, USER.luca);
-    expect(getStock(h.db, cement, WH.central)).toBe(before - 5);
+    expect(getStock(h.db, cement, siteWh)).toBe(before - 5);
     expect(count()).toBe(1);
 
     // correzione 5 → 3: un solo reso di rettifica da 2, non un secondo scarico
     h.run(rejectReport, { id, reason: "Quantità errata" });
     report = h.db.dailyReports.find((r) => r.id === id)!;
     expect(h.run(saveReportDraft, { id, values: { ...values, materials: [{ ...report.materials[0], quantity: 3 }] }, photos: [] }, USER.luca).ok).toBe(true);
-    expect(getStock(h.db, cement, WH.central)).toBe(before - 5); // la bozza non movimenta
+    expect(getStock(h.db, cement, siteWh)).toBe(before - 5); // la bozza non movimenta
     expect(h.run(submitReport, { id }, USER.luca).ok).toBe(true);
-    expect(getStock(h.db, cement, WH.central)).toBe(before - 3);
+    expect(getStock(h.db, cement, siteWh)).toBe(before - 3);
     const adj = h.db.movements.filter((m) => m.sourceId === id && m.operationKey.includes(":rettifica:"));
     expect(adj).toHaveLength(1);
     expect(adj[0]).toMatchObject({ type: "reso_cantiere", quantity: 2 });
@@ -290,7 +324,7 @@ describe("Flussi obbligatori (livello dominio)", () => {
     report = h.db.dailyReports.find((r) => r.id === id)!;
     h.run(saveReportDraft, { id, values: { ...values, materials: report.materials }, photos: [] }, USER.luca);
     h.run(submitReport, { id }, USER.luca);
-    expect(getStock(h.db, cement, WH.central)).toBe(before - 3);
+    expect(getStock(h.db, cement, siteWh)).toBe(before - 3);
     expect(count()).toBe(2);
 
     // correzione 3 → 6 e poi rimozione della riga: rettifiche successive, saldo a zero
@@ -298,12 +332,14 @@ describe("Flussi obbligatori (livello dominio)", () => {
     report = h.db.dailyReports.find((r) => r.id === id)!;
     h.run(saveReportDraft, { id, values: { ...values, materials: [{ ...report.materials[0], quantity: 6 }] }, photos: [] }, USER.luca);
     h.run(submitReport, { id }, USER.luca);
-    expect(getStock(h.db, cement, WH.central)).toBe(before - 6);
+    expect(getStock(h.db, cement, siteWh)).toBe(before - 6);
     h.run(rejectReport, { id, reason: "Materiale non usato" });
     h.run(saveReportDraft, { id, values: { ...values, materials: [] }, photos: [] }, USER.luca);
     h.run(submitReport, { id }, USER.luca);
-    expect(getStock(h.db, cement, WH.central)).toBe(before);
+    expect(getStock(h.db, cement, siteWh)).toBe(before);
     expect(count()).toBe(4);
+    // ogni reso torna all'origine con l'utilizzatore originale
+    for (const m of h.db.movements.filter((m) => m.sourceId === id)) expect(m.employeeId).toBe(h.db.employees[2].id);
     expect(validateDatabaseIntegrity(h.db)).toEqual([]);
   });
 
diff --git a/tests/helpers/entrust.ts b/tests/helpers/entrust.ts
new file mode 100644
index 0000000..da4419b
--- /dev/null
+++ b/tests/helpers/entrust.ts
@@ -0,0 +1,28 @@
+import type { DemoDatabase, ID } from "@/types/domain";
+import type { Action, ActionResult } from "@/lib/domain/core";
+import { registerStockOperation } from "@/features/inventory/operations";
+import { USER, WH } from "@/lib/seed/ids";
+
+let n = 0;
+
+/**
+ * Pacchetto 7: il materiale si consuma solo dopo un affidamento. Affida al magazzino del cantiere (creato se manca,
+ * responsabile il capocantiere) dal Magazzino Centrale e restituisce l'id del magazzino del cantiere.
+ */
+export function entrustToSite(
+  h: { db: DemoDatabase; run<I, T>(action: Action<I, T>, input: I, userId?: string): ActionResult<T> },
+  siteId: ID,
+  productId: ID,
+  quantity: number,
+): ID {
+  const res = h.run(
+    registerStockOperation,
+    {
+      values: { kind: "affidamento", fromWarehouseId: WH.central, toWarehouseId: null, siteId, supplierId: null, employeeId: null, adjustment: null, note: "", reason: "Affidamento di prova", documentRef: "", lines: [{ productId, quantity }] },
+      operationKey: `affida-test-${++n}`,
+    },
+    USER.admin,
+  );
+  if (!res.ok) throw new Error(`Affidamento di prova non riuscito: ${res.error}`);
+  return h.db.warehouses.find((w) => w.kind === "cantiere" && w.active && w.siteId === siteId)!.id;
+}
diff --git a/tests/inventory-domain.test.ts b/tests/inventory-domain.test.ts
index 900e004..461de83 100644
--- a/tests/inventory-domain.test.ts
+++ b/tests/inventory-domain.test.ts
@@ -65,6 +65,8 @@ const movement = (values: Partial<ManualMovementInput>): ManualMovementInput =>
   ...values,
 });
 
+import { entrustToSite } from "./helpers/entrust";
+
 describe("Giacenze: letture pure", () => {
   let h: ReturnType<typeof harness>;
   beforeEach(() => {
@@ -329,9 +331,13 @@ describe("Registrazione movimenti: controlli del servizio", () => {
   });
 
   it("consumo del capocantiere: solo sui propri cantieri, una volta sola", () => {
-    const values = { siteId: SITE.condominio, warehouseId: WH.central, productId: cement, quantity: 2, note: "" };
+    // 0017: dal magazzino fisso mai; dal magazzino del cantiere solo sui propri cantieri.
+    expect(h.run(registerConsumption, { values: { siteId: SITE.villa, warehouseId: WH.central, productId: cement, quantity: 2, note: "" }, operationKey: "cc0" }, USER.luca).ok).toBe(false);
+    const villaWh = entrustToSite(h, SITE.villa, cement, 5);
+    const condoWh = entrustToSite(h, SITE.condominio, cement, 5);
+    const values = { siteId: SITE.condominio, warehouseId: condoWh, productId: cement, quantity: 2, note: "" };
     expect(h.run(registerConsumption, { values, operationKey: "cc1" }, USER.luca).ok).toBe(false);
-    const own = { ...values, siteId: SITE.villa };
+    const own = { ...values, siteId: SITE.villa, warehouseId: villaWh };
     expect(h.run(registerConsumption, { values: own, operationKey: "cc2" }, USER.luca).ok).toBe(true);
     const count = h.db.movements.length;
     const again = h.run(registerConsumption, { values: own, operationKey: "cc2" }, USER.luca);
diff --git a/tests/privacy-dipendenti.test.ts b/tests/privacy-dipendenti.test.ts
index 19fbeae..00d1bf6 100644
--- a/tests/privacy-dipendenti.test.ts
+++ b/tests/privacy-dipendenti.test.ts
@@ -182,8 +182,11 @@ describe("Magazzino: persone di altri cantieri senza errori di validazione", ()
   it("consumo: con il nome di un operaio di un altro cantiere (dall'elenco)", () => {
     const { luca, squadra } = setup();
     expect(luca.employees.some((e) => e.id === EMP.paolo)).toBe(false);
-    expect(error(send(luca, op("consumo", { fromWarehouseId: squadra, siteId: SITE.capannone, employeeId: EMP.paolo }), USER.luca))).toBe("");
-    expect(error(send(luca, op("consumo", { fromWarehouseId: squadra, siteId: SITE.capannone, employeeId: "sconosciuto" }), USER.luca))).toMatch(/non trovato/);
+    // 0017: il capocantiere consuma solo a suo nome, e solo da temporanei di persone autorizzate sul cantiere.
+    // Paolo è assegnato al Condominio: la sua squadra non è ammessa per il Capannone, nemmeno con un nome dall'elenco.
+    expect(error(send(luca, op("consumo", { fromWarehouseId: squadra, siteId: SITE.capannone, employeeId: EMP.paolo }), USER.luca))).toMatch(/che hai usato tu/);
+    expect(error(send(luca, op("consumo", { fromWarehouseId: squadra, siteId: SITE.capannone, employeeId: "sconosciuto" }), USER.luca))).toMatch(/che hai usato tu/);
+    expect(error(send(luca, op("consumo", { fromWarehouseId: squadra, siteId: SITE.capannone }), USER.luca))).toMatch(/puoi usare solo/i);
   });
 
   it("rientro: dalla squadra con responsabile di un altro cantiere", () => {
diff --git a/tests/remote-commands.test.ts b/tests/remote-commands.test.ts
index 7e94cb5..d108430 100644
--- a/tests/remote-commands.test.ts
+++ b/tests/remote-commands.test.ts
@@ -13,7 +13,8 @@ import { importInitialInventory } from "@/features/inventory/import-csv";
 import { createProductCategory } from "@/features/inventory/categories";
 import { registerStockCount } from "@/features/inventory/temporary";
 import { closeWarehouse, createWarehouse, setWarehouseResponsible } from "@/features/inventory/warehouses";
-import { stockCountPayload, warehousePayload } from "@/store/remote-commands";
+import { assignConsumePayload, stockCountPayload, warehousePayload } from "@/store/remote-commands";
+import { entrustToSite } from "./helpers/entrust";
 
 const db = createDemoDatabase(new Date("2026-12-10T08:00:00Z"));
 const product = db.products.find((p) => p.active)!;
@@ -128,13 +129,20 @@ describe("Payload delle scritture verso Supabase", () => {
   });
 
   it("lista bianca: solo magazzino, ubicazioni e rapportino", () => {
-    expect(REMOTE_COMMANDS.size).toBe(17);
+    // 0017: + «Affida e consuma» (in coda) e «Regolarizza reso» (solo online).
+    expect(REMOTE_COMMANDS.size).toBe(19);
     for (const a of [createProduct, updateProduct, registerManualMovement, registerConsumption, saveReportDraft, submitReport] as Action<never, unknown>[]) {
       expect(remoteCommandFor(a)).not.toBeNull();
     }
     expect(remoteCommandFor(approveRequest)).toBeNull();
   });
 
+  it("«Affida e consuma» multi-riga: una sola chiave, tutte le righe in un'unica chiamata", () => {
+    const p = assignConsumePayload({ fromWarehouseId: mainWh.id, toWarehouseId: null, siteId: site.id, employeeId: "e1", reason: "Prova", note: "", documentRef: "", lines: [{ productId: "a", quantity: 2 }, { productId: "b", quantity: 1.5 }] }, KEY);
+    expect(p).toMatchObject({ operation_key: KEY, to_warehouse_id: null, employee_id: "e1", lines: [{ product_id: "a", quantity: 2 }, { product_id: "b", quantity: 1.5 }] });
+    expect(p).not.toHaveProperty("user_id");
+  });
+
   it("errori di permesso e duplicati senza codice EC_*: messaggi comprensibili", () => {
     expect(parseServerError({ message: "new row violates row-level security policy", code: "42501" })?.message).toBe("Non hai i permessi per questa operazione.");
     expect(parseServerError({ message: "duplicate key value", code: "23505" })?.message).toContain("Esiste già");
@@ -173,18 +181,25 @@ describe("Comandi della coda offline", () => {
 
   it("in coda: consumo, movimento manuale, operazione, conta, salvataggio e invio del rapportino; il resto solo online", () => {
     const queued = [...REMOTE_COMMANDS.values()].filter((c) => c.queue).map((c) => c.name).sort();
-    expect(queued).toEqual(["reports.save", "reports.submit", "stock.consumption", "stock.count", "stock.manual", "stock.operation"]);
-    expect(Object.keys(QUEUED_COMMANDS).sort()).toEqual(["register_stock_count", "register_stock_movement", "register_stock_operation", "save_daily_report", "submit_daily_report"]);
+    expect(queued).toEqual(["reports.save", "reports.submit", "stock.assign_consume", "stock.consumption", "stock.count", "stock.manual", "stock.operation"]);
+    expect(Object.keys(QUEUED_COMMANDS).sort()).toEqual(["assign_and_consume", "register_stock_count", "register_stock_movement", "register_stock_operation", "save_daily_report", "submit_daily_report"]);
   });
 
   it("consumo: register_stock_movement con la stessa chiave e l'ora di registrazione del telefono, senza costi né autore", () => {
     const key = "3c0f4c1e-2b7a-4b8e-9f00-0a1b2c3d4e5f";
-    const input = { values: { siteId: site.id, warehouseId: mainWh.id, productId: product.id, quantity: 1, note: "" }, operationKey: key };
+    // 0017: si consuma dal materiale affidato al magazzino del cantiere; il titolare indica chi l'ha usato.
+    let cdb = db;
+    entrustToSite({ get db() { return cdb; }, run: (a, i, u) => { const r = a(cdb, i, { user: cdb.users.find((x) => x.id === (u ?? qAdmin.id))!, now: new Date(), newId: () => crypto.randomUUID() }); if (r.ok) cdb = r.db; return r; } }, site.id, product.id, 2);
+    const siteWh = cdb.warehouses.find((w) => w.kind === "cantiere" && w.siteId === site.id && w.active)!;
+    const used = cdb.employees.find((e) => e.status === "attivo")!;
+    const input = { values: { siteId: site.id, warehouseId: siteWh.id, productId: product.id, quantity: 1, note: "", employeeId: used.id }, operationKey: key };
     const cmd = remoteCommandFor(registerConsumption)!;
-    const ctx = ctxFor(registerConsumption, input);
+    const local = registerConsumption(cdb, input, { user: qAdmin, now: new Date(), newId: () => crypto.randomUUID() });
+    if (!local.ok) throw new Error(local.error);
+    const ctx = { input, local: { db: local.db, value: local.value }, before: cdb, user: qAdmin };
     const call = cmd.queue!.build({ ...ctx, operationKey: key, clientRecordedAt: "2026-12-10T06:45:00.000Z" });
     expect(call.command).toBe("register_stock_movement");
-    expect(call.payload).toMatchObject({ mode: "consumo", operation_key: key, client_recorded_at: "2026-12-10T06:45:00.000Z" });
+    expect(call.payload).toMatchObject({ mode: "consumo", operation_key: key, client_recorded_at: "2026-12-10T06:45:00.000Z", employee_id: used.id, from_warehouse_id: siteWh.id });
     for (const k of ["unit_cost", "user_id", "occurred_at"]) expect(call.payload).not.toHaveProperty(k);
     expect(call.summary).toMatch(new RegExp(`Consumo · .*${product.name}.*${site.name}`));
     expect(call.group).toBeNull();
diff --git a/tests/residuals-precision.test.ts b/tests/residuals-precision.test.ts
index 6a3a007..d9a4451 100644
--- a/tests/residuals-precision.test.ts
+++ b/tests/residuals-precision.test.ts
@@ -52,6 +52,8 @@ const errorOf = (res: { ok: boolean; error?: string }) => (res.ok ? "" : res.err
 // Chiusura dei residui
 // ---------------------------------------------------------------------------
 
+import { entrustToSite } from "./helpers/entrust";
+
 describe("Chiusura del residuo di una richiesta consegnata in parte", () => {
   let h: ReturnType<typeof harness>;
   let id = "";
@@ -251,7 +253,8 @@ describe("Regola unica di precisione per unità", () => {
       operationKey: "m",
     });
     expect(errorOf(manual)).toMatch(/un decimale/);
-    const consumption = h.run(registerConsumption, { values: { siteId: SITE.villa, warehouseId: WH.central, productId: cement, quantity: 1.5, note: "" }, operationKey: "c" }, USER.luca);
+    const villaWh = entrustToSite(h, SITE.villa, cement, 5);
+    const consumption = h.run(registerConsumption, { values: { siteId: SITE.villa, warehouseId: villaWh, productId: cement, quantity: 1.5, note: "" }, operationKey: "c" }, USER.luca);
     expect(errorOf(consumption)).toMatch(/numero intero/);
 
     const product = (unit: Unit, minStock: number) =>
@@ -351,14 +354,18 @@ describe("Doppi scarichi: avvisi sui dati disponibili", () => {
     const itemId = h.db.materialRequests.find((r) => r.id === id)!.items[0].id;
     h.run(deliverRequest, { id, warehouseId: WH.central, lines: [{ itemId, quantity: 10 }], note: "", operationKey: "dd" });
 
+    // 0017: la consegna è un affidamento al magazzino del cantiere: sta in giacenza, non nel saldo «consegnato e non
+    // dichiarato» (che resta per le consegne storiche, scaricate direttamente al cantiere).
     const balance = siteDeliveredBalance(h.db, SITE.villa, cement);
-    expect(balance.unaccounted).toBe(before + 10);
-    expect(balance.lastDeliveryAt).not.toBeNull();
-
-    // Riga «Dal magazzino» nel rapportino: avviso. Una riga «Già presente» nello stesso rapportino riduce il saldo.
-    const lines = [{ id: "a", productId: cement, quantity: 10, source: "magazzino" as const, movementId: null }];
-    expect(deliveredNotDeclaredForLines(h.db, { siteId: SITE.villa, materials: lines }).get("a")?.unaccounted).toBe(before + 10);
-    const declared = [...lines, { id: "b", productId: cement, quantity: before + 10, source: "cantiere" as const, movementId: null }];
+    expect(balance.unaccounted).toBe(before);
+    expect(before).toBeGreaterThan(0);
+    const siteWh = h.db.warehouses.find((w) => w.kind === "cantiere" && w.siteId === SITE.villa && w.active)!.id;
+    expect(getStock(h.db, cement, siteWh)).toBe(10);
+
+    // Riga «Materiale affidato» nel rapportino: avviso sul saldo storico. Una riga «Già presente» lo riduce.
+    const lines = [{ id: "a", productId: cement, quantity: 10, source: "affidato" as const, movementId: null }];
+    expect(deliveredNotDeclaredForLines(h.db, { siteId: SITE.villa, materials: lines }).get("a")?.unaccounted).toBe(before);
+    const declared = [...lines, { id: "b", productId: cement, quantity: before, source: "cantiere" as const, movementId: null }];
     expect(deliveredNotDeclaredForLines(h.db, { siteId: SITE.villa, materials: declared }).has("a")).toBe(false);
 
     // Il servizio non blocca: i dati non dicono se è lo stesso materiale.
@@ -372,7 +379,7 @@ describe("Doppi scarichi: avvisi sui dati disponibili", () => {
           temperature: null,
           workers: [{ employeeId: EMP.giuseppe, hours: 8 }],
           works: [{ id: "w1", description: "Getto massetto", activityId: null, quantity: null, unit: "" }],
-          materials: [{ id: "a", productId: cement, quantity: 10, source: "magazzino", warehouseId: WH.central, movementId: null }],
+          materials: [{ id: "a", productId: cement, quantity: 10, source: "affidato", warehouseId: siteWh, employeeId: EMP.giuseppe, movementId: null }],
           problems: "",
           delays: "",
           incident: { occurred: false, description: "" },
@@ -391,7 +398,8 @@ describe("Doppi scarichi: avvisi sui dati disponibili", () => {
   it("scarichi fuori dalla richiesta dopo la sua data: segnalati prima della consegna", () => {
     const h = harness();
     expect(otherUnloadsSince(h.db, SITE.villa, sand, TODAY)).toBeNull();
-    h.run(registerConsumption, { values: { siteId: SITE.villa, warehouseId: WH.central, productId: sand, quantity: 0.5, note: "" }, operationKey: "cs" }, USER.luca);
+    const siteWh = entrustToSite(h, SITE.villa, sand, 1);
+    expect(h.run(registerConsumption, { values: { siteId: SITE.villa, warehouseId: siteWh, productId: sand, quantity: 0.5, note: "" }, operationKey: "cs" }, USER.luca).ok).toBe(true);
     expect(otherUnloadsSince(h.db, SITE.villa, sand, TODAY)).toEqual({ quantity: 0.5, count: 1 });
     expect(otherUnloadsSince(h.db, SITE.condominio, sand, TODAY)).toBeNull();
   });
diff --git a/tests/stock-operations.test.ts b/tests/stock-operations.test.ts
index 3a39244..beb126a 100644
--- a/tests/stock-operations.test.ts
+++ b/tests/stock-operations.test.ts
@@ -193,7 +193,9 @@ describe("Operazioni di magazzino", () => {
     });
     it("il magazzino di cantiere si consuma solo nel suo cantiere", () => {
       expect(h.op("consumo", { fromWarehouseId: cantiereVilla, siteId: SITE.capannone }).ok).toBe(false);
-      expect(error(h.op("consumo", { fromWarehouseId: cantiereVilla, siteId: SITE.villa }))).toBe("");
+      // 0017: il titolare indica chi ha usato il materiale (senza dipendente collegato è obbligatorio).
+      expect(error(h.op("consumo", { fromWarehouseId: cantiereVilla, siteId: SITE.villa }))).toMatch(/chi ha usato/);
+      expect(error(h.op("consumo", { fromWarehouseId: cantiereVilla, siteId: SITE.villa, employeeId: EMP.giuseppe }))).toBe("");
     });
     it("operaio: dai temporanei di cui è responsabile o del suo cantiere, solo sul suo cantiere e a suo nome", () => {
       expect(error(h.op("consumo", { fromWarehouseId: cantiereVilla, siteId: SITE.villa }, USER.giuseppe))).toBe("");
diff --git a/tests/supabase-mappers.test.ts b/tests/supabase-mappers.test.ts
index e98469d..cef984d 100644
--- a/tests/supabase-mappers.test.ts
+++ b/tests/supabase-mappers.test.ts
@@ -23,6 +23,8 @@ function normalize(db: DemoDatabase): DemoDatabase {
     productCategories: byId(db.productCategories),
     // 0011: la disponibilità è una colonna generata dal server (attivo / assente / non_attivo).
     employees: db.employees.map((e) => ({ ...e, availability: availabilityFromStatus(e.status!) })),
+    // 0017: chi ha usato il materiale della riga; le righe del seed non lo indicano (null dal database).
+    dailyReports: db.dailyReports.map((r) => ({ ...r, materials: r.materials.map((l) => ({ ...l, employeeId: l.employeeId ?? null })) })),
   };
 }
 
diff --git a/tests/work-entry-import.test.ts b/tests/work-entry-import.test.ts
index 5ed77fd..0379cbc 100644
--- a/tests/work-entry-import.test.ts
+++ b/tests/work-entry-import.test.ts
@@ -18,6 +18,7 @@ import {
 } from "@/features/reports/work-entry-import";
 import type { ReportInput } from "@/lib/validation/schemas";
 import { EMP, SITE, USER, WH, p } from "@/lib/seed/ids";
+import { entrustToSite } from "./helpers/entrust";
 
 /**
  * Importazione delle registrazioni degli operai nel rapportino: la logica usata dal form
@@ -98,6 +99,7 @@ const snapshot = (v: ReportInput) => ({ works: v.works, workers: v.workers, prob
 
 describe("Importazione dei lavori degli operai nel rapportino", () => {
   let h: ReturnType<typeof harness>;
+  let siteWh = "";
   const activity = () => h.db.activities.find((a) => a.title === "Muratura nuove partizioni interne")!;
   const entryInput = (over: Partial<WorkEntryInput> = {}): WorkEntryInput => ({
     activityId: activity().id,
@@ -105,7 +107,7 @@ describe("Importazione dei lavori degli operai nel rapportino", () => {
     hours: 6,
     description: "Posati blocchi forati piano terra lato nord",
     materials: [{ productId: CEMENTO, quantity: 4 }],
-    warehouseId: WH.central,
+    warehouseId: siteWh,
     photos: [],
     notes: "",
     operationKey: `op-${++counter}`,
@@ -124,6 +126,8 @@ describe("Importazione dei lavori degli operai nel rapportino", () => {
 
   beforeEach(() => {
     h = harness();
+    // 0017: il materiale del lavoro viene dal magazzino del cantiere, dopo l'affidamento.
+    siteWh = entrustToSite(h, SITE.villa, CEMENTO, 10);
   });
 
   it("un lavoro con 4 sacchi di cemento genera una sola riga da 4 sacchi, senza toccare il magazzino", () => {
@@ -137,7 +141,7 @@ describe("Importazione dei lavori degli operai nel rapportino", () => {
     expect(plan.linkedIds).toEqual([e.id]);
     expect(cementLines(form.values)).toHaveLength(1);
     expect(form.values.materials).toEqual([
-      { id: expect.any(String), productId: CEMENTO, quantity: 4, source: "magazzino", warehouseId: WH.central, movementId: null },
+      { id: expect.any(String), productId: CEMENTO, quantity: 4, source: "affidato", warehouseId: siteWh, employeeId: EMP.giuseppe, movementId: null },
     ]);
     // la riga lavorazione vuota iniziale è sostituita dalla lavorazione importata
     expect(form.values.works).toHaveLength(1);
@@ -227,8 +231,22 @@ describe("Importazione dei lavori degli operai nel rapportino", () => {
     expect(form.values.workers).toEqual([{ employeeId: EMP.giuseppe, hours: 4 }]);
   });
 
+  it("0017: un lavoro dal magazzino fisso si importa come riga storica «Dal magazzino», che l'invio rifiuta", () => {
+    const e = confirmedEntry({ warehouseId: WH.central });
+    const form = memoryForm(newReportValues());
+    applyImportPlan(planWorkEntryImport(h.db, [e], snapshot(form.values), { linkedIds: [], detached: [] }, newId), form.adapter);
+    expect(form.values.materials).toEqual([{ id: expect.any(String), productId: CEMENTO, quantity: 4, source: "magazzino", warehouseId: WH.central, movementId: null }]);
+    const saved = h.run(saveReportDraft, { values: form.values, photos: [], workEntryIds: [e.id] }, USER.luca);
+    expect(saved.ok).toBe(true);
+    const movements0 = h.db.movements.length;
+    const sent = h.run(submitReport, { id: saved.ok ? saved.value.id : "" }, USER.luca);
+    expect(sent.ok).toBe(false);
+    if (!sent.ok) expect(sent.error).toMatch(/Sostituisci la riga con materiale affidato/);
+    expect(h.db.movements.length).toBe(movements0);
+  });
+
   it("flusso completo: registrazione → conferma → importazione → salvataggi → invio = un solo movimento da 4 sacchi", () => {
-    const stock0 = getStock(h.db, CEMENTO, WH.central);
+    const stock0 = getStock(h.db, CEMENTO, siteWh);
     const movements0 = h.db.movements.length;
 
     // 1-2. l'operaio registra 4 sacchi, il capocantiere conferma: nessun movimento
@@ -260,9 +278,9 @@ describe("Importazione dei lavori degli operai nel rapportino", () => {
     // 5. invio: un solo movimento, di 4 sacchi
     expect(h.run(submitReport, { id: reportId }, USER.luca).ok).toBe(true);
     expect(reportMovements(reportId)).toHaveLength(1);
-    expect(reportMovements(reportId)[0]).toMatchObject({ productId: CEMENTO, quantity: 4, type: "scarico_cantiere", fromWarehouseId: WH.central });
+    expect(reportMovements(reportId)[0]).toMatchObject({ productId: CEMENTO, quantity: 4, type: "scarico_cantiere", fromWarehouseId: siteWh });
     expect(h.db.movements.length).toBe(movements0 + 1);
-    expect(getStock(h.db, CEMENTO, WH.central)).toBe(stock0 - 4);
+    expect(getStock(h.db, CEMENTO, siteWh)).toBe(stock0 - 4);
 
     // 6. secondo invio: nessun nuovo movimento
     h.run(submitReport, { id: reportId }, USER.luca);
@@ -287,7 +305,7 @@ describe("Importazione dei lavori degli operai nel rapportino", () => {
     expect(h.run(saveReportDraft, { id: reportId, values: edit.values, photos: [], workEntryIds: relink.linkedIds }, USER.luca).ok).toBe(true);
     expect(h.run(submitReport, { id: reportId }, USER.luca).ok).toBe(true);
     expect(reportMovements(reportId)).toHaveLength(1);
-    expect(getStock(h.db, CEMENTO, WH.central)).toBe(stock0 - 4);
+    expect(getStock(h.db, CEMENTO, siteWh)).toBe(stock0 - 4);
 
     // 9. modifica della quantità a 5: solo la rettifica di +1
     expect(h.run(rejectReport, { id: reportId, reason: "Erano 5" }, USER.admin).ok).toBe(true);
@@ -298,7 +316,7 @@ describe("Importazione dei lavori degli operai nel rapportino", () => {
     expect(h.run(submitReport, { id: reportId }, USER.luca).ok).toBe(true);
     expect(reportMovements(reportId)).toHaveLength(2);
     expect(reportMovements(reportId)[1]).toMatchObject({ productId: CEMENTO, quantity: 1 });
-    expect(getStock(h.db, CEMENTO, WH.central)).toBe(stock0 - 5);
+    expect(getStock(h.db, CEMENTO, siteWh)).toBe(stock0 - 5);
     expect(validateDatabaseIntegrity(h.db)).toEqual([]);
   });
 
diff --git a/tests/worker.test.ts b/tests/worker.test.ts
index 37f9e62..b41da8b 100644
--- a/tests/worker.test.ts
+++ b/tests/worker.test.ts
@@ -20,7 +20,7 @@ import {
 import { deleteReportDraft, rejectReport, saveReportDraft, submitReport } from "@/features/reports/service";
 import { registerConsumption } from "@/features/inventory/service";
 import type { ReportInput } from "@/lib/validation/schemas";
-import { EMP, SITE, USER, WH, p } from "@/lib/seed/ids";
+import { EMP, SITE, USER, p } from "@/lib/seed/ids";
 
 const NOW = new Date("2026-12-03T10:00:00");
 let counter = 0;
@@ -43,6 +43,8 @@ function harness() {
 
 const photo = (id: string) => ({ id, fileName: `${id}.jpg`, sizeBytes: 1000, width: 800, height: 600, caption: "", takenAt: "2026-12-03T09:00:00.000Z" });
 
+import { entrustToSite } from "./helpers/entrust";
+
 describe("Operaio: operazioni semplici", () => {
   let h: ReturnType<typeof harness>;
   const giuseppeActivity = () => h.db.activities.find((a) => a.title === "Muratura nuove partizioni interne")!;
@@ -52,7 +54,7 @@ describe("Operaio: operazioni semplici", () => {
     hours: 6,
     description: "Posati blocchi forati piano terra lato nord",
     materials: [{ productId: p(1), quantity: 4 }],
-    warehouseId: WH.central,
+    warehouseId: siteWh,
     photos: [photo("foto-a")],
     notes: "Manca un bancale di blocchi",
     operationKey: "op-1",
@@ -66,7 +68,7 @@ describe("Operaio: operazioni semplici", () => {
     temperature: null,
     workers: [{ employeeId: EMP.giuseppe, hours: 6 }],
     works: [{ id: "wl-1", description: "Muratura partizioni", activityId: giuseppeActivity().id, quantity: null, unit: "" }],
-    materials: [{ id: "ml-1", productId: p(1), quantity: 4, source: "magazzino", warehouseId: WH.central, movementId: null }],
+    materials: [{ id: "ml-1", productId: p(1), quantity: 4, source: "affidato", warehouseId: siteWh, employeeId: EMP.giuseppe, movementId: null }],
     problems: "",
     delays: "",
     incident: { occurred: false, description: "" },
@@ -74,8 +76,12 @@ describe("Operaio: operazioni semplici", () => {
     photoIds: [],
     ...over,
   });
+  let siteWh = "";
   beforeEach(() => {
     h = harness();
+    // 0017: materiale affidato al magazzino del cantiere (si consuma solo da lì).
+    siteWh = entrustToSite(h, SITE.villa, p(1), 20);
+    entrustToSite(h, SITE.villa, p(2), 20);
   });
 
   it("l'operaio non ha il rapportino giornaliero: il permesso resta invariato", () => {
@@ -88,7 +94,7 @@ describe("Operaio: operazioni semplici", () => {
   });
 
   it("registra lavoro: salva la registrazione da verificare senza movimenti né ore contabilizzate", () => {
-    const before = { stock: getStock(h.db, p(1), WH.central), hours: giuseppeActivity().actualHours, movements: h.db.movements.length };
+    const before = { stock: getStock(h.db, p(1), siteWh), hours: giuseppeActivity().actualHours, movements: h.db.movements.length };
     const res = h.run(registerWork, entry(), USER.giuseppe);
     expect(res.ok).toBe(true);
     const w = registered();
@@ -99,7 +105,7 @@ describe("Operaio: operazioni semplici", () => {
       hours: 6,
       progressAfter: 70,
       status: "da_verificare",
-      warehouseId: WH.central,
+      warehouseId: siteWh,
       photoIds: ["foto-a"],
       notes: "Manca un bancale di blocchi",
       reportId: null,
@@ -108,7 +114,7 @@ describe("Operaio: operazioni semplici", () => {
     expect(w.materials).toEqual([expect.objectContaining({ productId: p(1), quantity: 4 })]);
     // avanzamento dichiarato aggiornato, ma ore e magazzino invariati
     expect(giuseppeActivity()).toMatchObject({ progress: 70, status: "in_corso", actualHours: before.hours });
-    expect(getStock(h.db, p(1), WH.central)).toBe(before.stock);
+    expect(getStock(h.db, p(1), siteWh)).toBe(before.stock);
     expect(h.db.movements.length).toBe(before.movements);
     expect(h.db.photos.find((x) => x.id === "foto-a")).toMatchObject({ siteId: SITE.villa, reportId: null, issueId: null });
     expect(h.db.notifications.some((n) => n.type === "lavoro_registrato" && n.siteId === SITE.villa && n.audience.includes("capocantiere"))).toBe(true);
@@ -157,13 +163,13 @@ describe("Operaio: operazioni semplici", () => {
     expect(workerEntryState(registered())).toBe("inviato");
     expect(h.run(markWorkEntryViewed, { id }, USER.luca).ok).toBe(true);
     expect(workerEntryState(registered())).toBe("in_verifica");
-    const before = { movements: h.db.movements.length, hours: giuseppeActivity().actualHours, stock: getStock(h.db, p(1), WH.central) };
+    const before = { movements: h.db.movements.length, hours: giuseppeActivity().actualHours, stock: getStock(h.db, p(1), siteWh) };
     expect(h.run(confirmWorkEntry, { id }, USER.luca).ok).toBe(true);
     expect(registered()).toMatchObject({ status: "verificato", reviewedBy: USER.luca });
     expect(workerEntryState(registered())).toBe("confermato");
     expect(h.db.movements.length).toBe(before.movements);
     expect(giuseppeActivity().actualHours).toBe(before.hours);
-    expect(getStock(h.db, p(1), WH.central)).toBe(before.stock);
+    expect(getStock(h.db, p(1), siteWh)).toBe(before.stock);
     expect(registered().reviews.map((r) => r.action)).toEqual(["inviata", "vista", "confermata"]);
     // seconda conferma rifiutata
     expect(h.run(confirmWorkEntry, { id }, USER.luca).ok).toBe(false);
@@ -179,7 +185,7 @@ describe("Operaio: operazioni semplici", () => {
     // non si conferma prima della correzione
     expect(h.run(confirmWorkEntry, { id }, USER.luca).ok).toBe(false);
     // solo l'autore corregge
-    const fix = { id, progress: 70, hours: 4, description: "Posati blocchi forati piano terra", materials: [{ productId: p(1), quantity: 3 }], warehouseId: WH.central, notes: "", photos: [photo("foto-z")] };
+    const fix = { id, progress: 70, hours: 4, description: "Posati blocchi forati piano terra", materials: [{ productId: p(1), quantity: 3 }], warehouseId: siteWh, notes: "", photos: [photo("foto-z")] };
     expect(h.run(updateWorkEntry, fix, USER.luca).ok).toBe(false);
     const res = h.run(updateWorkEntry, fix, USER.giuseppe);
     expect(res.ok).toBe(true);
@@ -199,7 +205,7 @@ describe("Operaio: operazioni semplici", () => {
     h.run(confirmWorkEntry, { id }, USER.luca);
     expect(importableWorkEntries(h.db, SITE.villa).map((w) => w.id)).toEqual([id]);
 
-    const stock0 = getStock(h.db, p(1), WH.central);
+    const stock0 = getStock(h.db, p(1), siteWh);
     const movements0 = h.db.movements.length;
     const saved = h.run(saveReportDraft, { values: reportValues(), photos: [], workEntryIds: [id] }, USER.luca);
     expect(saved.ok).toBe(true);
@@ -217,7 +223,7 @@ describe("Operaio: operazioni semplici", () => {
 
     // invio: un solo scarico (dalla riga del rapportino), nessun altro movimento
     expect(h.run(submitReport, { id: reportId }, USER.luca).ok).toBe(true);
-    expect(getStock(h.db, p(1), WH.central)).toBe(stock0 - 4);
+    expect(getStock(h.db, p(1), siteWh)).toBe(stock0 - 4);
     expect(h.db.movements.length).toBe(movements0 + 1);
     // la registrazione collegata non è più correggibile
     expect(h.run(requestWorkEntryCorrection, { id, reason: "Ricontrolla i materiali" }, USER.luca).ok).toBe(false);
@@ -242,7 +248,7 @@ describe("Operaio: operazioni semplici", () => {
   });
 
   it("regressione doppio scarico: materiali dichiarati nel lavoro → rapportino → reinvio e rettifica, un solo movimento per materiale", () => {
-    const stock = (id: string) => getStock(h.db, id, WH.central);
+    const stock = (id: string) => getStock(h.db, id, siteWh);
     const fromReport = (reportId: string) => h.db.movements.filter((m) => m.sourceId === reportId);
     const noNegative = () => {
       for (const prod of h.db.products) for (const wh of h.db.warehouses) expect(getStock(h.db, prod.id, wh.id)).toBeGreaterThanOrEqual(0);
@@ -252,7 +258,7 @@ describe("Operaio: operazioni semplici", () => {
     const movements0 = h.db.movements.length;
 
     // 1. nessuno scarico diretto per l'operaio (vale anche se il dialog venisse aperto)
-    const direct = h.run(registerConsumption, { values: { siteId: SITE.villa, warehouseId: WH.central, productId: p(1), quantity: 4, note: "" }, operationKey: "dir-1" }, USER.giuseppe);
+    const direct = h.run(registerConsumption, { values: { siteId: SITE.villa, warehouseId: siteWh, productId: p(1), quantity: 4, note: "" }, operationKey: "dir-1" }, USER.giuseppe);
     expect(direct.ok).toBe(false);
 
     // 2. materiali dichiarati nel lavoro, poi confermati: nessun movimento
@@ -263,8 +269,8 @@ describe("Operaio: operazioni semplici", () => {
 
     // 3. importazione nella bozza e salvataggi ripetuti (anche con l'id ripetuto): nessun movimento
     const lines = [
-      { id: "ml-1", productId: p(1), quantity: 4, source: "magazzino" as const, warehouseId: WH.central, movementId: null },
-      { id: "ml-2", productId: p(2), quantity: 3, source: "magazzino" as const, warehouseId: WH.central, movementId: null },
+      { id: "ml-1", productId: p(1), quantity: 4, source: "affidato" as const, warehouseId: siteWh, employeeId: EMP.giuseppe, movementId: null },
+      { id: "ml-2", productId: p(2), quantity: 3, source: "affidato" as const, warehouseId: siteWh, employeeId: EMP.giuseppe, movementId: null },
     ];
     const saved = h.run(saveReportDraft, { values: reportValues({ materials: lines }), photos: [], workEntryIds: [id] }, USER.luca);
     expect(saved.ok).toBe(true);
```
## 7b: test adattati
```diff
diff --git a/tests/assistant.test.ts b/tests/assistant.test.ts
index e61cfa1..70aabe8 100644
--- a/tests/assistant.test.ts
+++ b/tests/assistant.test.ts
@@ -7,7 +7,8 @@ import { getStock, lowStockProducts } from "@/lib/domain/inventory";
 import { confirmWorkEntry, registerWork, requestWorkEntryCorrection, type WorkEntryInput } from "@/features/worker/service";
 import { approveRequest } from "@/features/procurement/requests";
 import { answerQuestion, detectIntent, suggestedQuestions, welcomeMessage, type AssistantAnswer } from "@/features/assistant/engine";
-import { EMP, SITE, USER, WH, p } from "@/lib/seed/ids";
+import { EMP, SITE, USER, p } from "@/lib/seed/ids";
+import { entrustToSite } from "./helpers/entrust";
 
 /**
  * Assistente digitale: motore deterministico in sola lettura.
@@ -197,13 +198,15 @@ describe("Assistente digitale (sola lettura)", () => {
 
   it("6. le registrazioni degli operai vengono conteggiate correttamente", () => {
     const activity = h.db.activities.find((a) => a.title === "Muratura nuove partizioni interne")!;
+    // 0018: il lavoro usa solo materiale affidato al cantiere (contesto «lavoro»).
+    const siteWh = entrustToSite(h, activity.siteId!, p(1), 10);
     const input = (key: string): WorkEntryInput => ({
       activityId: activity.id,
       progress: 70,
       hours: 4,
       description: "Posati blocchi",
       materials: [{ productId: p(1), quantity: 4 }],
-      warehouseId: WH.central,
+      warehouseId: siteWh,
       photos: [],
       notes: "",
       operationKey: key,
diff --git a/tests/residuals-precision.test.ts b/tests/residuals-precision.test.ts
index d9a4451..8635dfb 100644
--- a/tests/residuals-precision.test.ts
+++ b/tests/residuals-precision.test.ts
@@ -286,10 +286,12 @@ describe("Regola unica di precisione per unità", () => {
     expect(h.run(saveReportDraft, { values: values(0.25, sand), photos: [] }, USER.luca).ok).toBe(true);
 
     const activity = h.db.activities.find((a) => a.title === "Muratura nuove partizioni interne")!;
+    // 0018: il lavoro usa solo materiale affidato al cantiere.
+    const workWh = entrustToSite(h, activity.siteId!, cement, 10);
     const work = (quantity: number) =>
       h.run(
         registerWork,
-        { activityId: activity.id, progress: 60, hours: 4, description: "Posa blocchi", materials: [{ productId: cement, quantity }], warehouseId: WH.central, photos: [], operationKey: `w-${quantity}` },
+        { activityId: activity.id, progress: 60, hours: 4, description: "Posa blocchi", materials: [{ productId: cement, quantity }], warehouseId: workWh, photos: [], operationKey: `w-${quantity}` },
         USER.giuseppe,
       );
     expect(errorOf(work(2.5))).toMatch(/numero intero/);
diff --git a/tests/work-entry-import.test.ts b/tests/work-entry-import.test.ts
index 0379cbc..c294c29 100644
--- a/tests/work-entry-import.test.ts
+++ b/tests/work-entry-import.test.ts
@@ -232,7 +232,11 @@ describe("Importazione dei lavori degli operai nel rapportino", () => {
   });
 
   it("0017: un lavoro dal magazzino fisso si importa come riga storica «Dal magazzino», che l'invio rifiuta", () => {
-    const e = confirmedEntry({ warehouseId: WH.central });
+    // 0018: un lavoro nuovo dal magazzino fisso è rifiutato già alla registrazione…
+    expect(h.run(registerWork, entryInput({ warehouseId: WH.central, operationKey: "fisso-nuovo" }), USER.giuseppe).ok).toBe(false);
+    // …ma un lavoro storico (registrato prima della 0018) può ancora averlo: lo simuliamo sui dati.
+    const e = confirmedEntry();
+    e.warehouseId = WH.central;
     const form = memoryForm(newReportValues());
     applyImportPlan(planWorkEntryImport(h.db, [e], snapshot(form.values), { linkedIds: [], detached: [] }, newId), form.adapter);
     expect(form.values.materials).toEqual([{ id: expect.any(String), productId: CEMENTO, quantity: 4, source: "magazzino", warehouseId: WH.central, movementId: null }]);
diff --git a/tests/worker.test.ts b/tests/worker.test.ts
index b41da8b..b36b8ba 100644
--- a/tests/worker.test.ts
+++ b/tests/worker.test.ts
@@ -242,6 +242,12 @@ describe("Operaio: operazioni semplici", () => {
     h.run(saveReportDraft, { id: reportId, values: reportValues(), photos: [], workEntryIds: [] }, USER.luca);
     expect(registered().reportId).toBeNull();
     h.run(saveReportDraft, { id: reportId, values: reportValues(), photos: [], workEntryIds: [id] }, USER.luca);
+    // 0018: la bozza con lavori collegati non si elimina (lo scollegamento deve lasciare un evento)…
+    const refused = h.run(deleteReportDraft, { id: reportId }, USER.luca);
+    expect(refused.ok).toBe(false);
+    expect(registered().reportId).toBe(reportId);
+    // …si scollega (evento «scollegato») e poi si elimina: il lavoro torna disponibile.
+    h.run(saveReportDraft, { id: reportId, values: reportValues(), photos: [], workEntryIds: [] }, USER.luca);
     expect(h.run(deleteReportDraft, { id: reportId }, USER.luca).ok).toBe(true);
     expect(registered().reportId).toBeNull();
     expect(validateDatabaseIntegrity(h.db)).toEqual([]);
```
