-- A1: tenant isolation.
-- Removes every policy that let any logged-in user read or write every tenant's rows,
-- adds owner-scoped policies where a table had no other policy, and closes the
-- functions and views that bypassed row-level security.
-- Rollback: supabase/migrations/a1_tenant_isolation_ROLLBACK.sql

-- 1. Drop the allow-everything policies ---------------------------------------------------
drop policy if exists auth_all_boh_staff                 on public.boh_staff;
drop policy if exists auth_all_daily_sales               on public.daily_sales;
drop policy if exists auth_all_foh_hourly_hours          on public.foh_hourly_hours;
drop policy if exists auth_all_foh_hourly_staff          on public.foh_hourly_staff;
drop policy if exists auth_all_foh_salaried_staff        on public.foh_salaried_staff;
drop policy if exists auth_all_food_deliveries           on public.food_deliveries;
drop policy if exists auth_all_food_delivery_attachments on public.food_delivery_attachments;
drop policy if exists auth_all_infrastructure_contacts   on public.infrastructure_contacts;
drop policy if exists auth_all_invoice_line_items        on public.invoice_line_items;
drop policy if exists "auth read ili"                    on public.invoice_line_items;
drop policy if exists "auth write ili"                   on public.invoice_line_items;
drop policy if exists "auth delete ili"                  on public.invoice_line_items;
drop policy if exists auth_all_invoices                  on public.invoices;
drop policy if exists auth_all_location_budgets          on public.location_budgets;
drop policy if exists auth_all_notification_settings     on public.location_notification_settings;
drop policy if exists auth_all_locations                 on public.locations;
drop policy if exists auth_all_monthly_infrastructure    on public.monthly_infrastructure;
drop policy if exists auth_all_monthly_payroll_taxes     on public.monthly_payroll_taxes;
drop policy if exists auth_all_payroll_connections       on public.payroll_connections;
drop policy if exists auth_all_payroll_entries           on public.payroll_entries;
drop policy if exists auth_all_payroll_line_items        on public.payroll_line_items;
drop policy if exists auth_all_pos_connections           on public.pos_connections;
drop policy if exists auth_all_pos_sync_log              on public.pos_sync_log;
drop policy if exists auth_all_safe_cash                 on public.safe_cash_disbursements;
drop policy if exists auth_all_salary_disbursements      on public.salary_disbursements;
drop policy if exists auth_all_user_profiles             on public.user_profiles;
drop policy if exists auth_all_vendors                   on public.vendors;
drop policy if exists phm_read                           on public.price_history_monthly;
drop policy if exists phm_write                          on public.price_history_monthly;
drop policy if exists authenticated_can_read_own_access_requests on public.access_requests;

-- 2. Owner-scoped policies for tables that had no other policy ------------------------------
create policy owner_all_infrastructure_contacts on public.infrastructure_contacts
  for all to authenticated
  using      (location_id in (select id from public.locations where user_id = (select auth.uid())))
  with check (location_id in (select id from public.locations where user_id = (select auth.uid())));

create policy owner_all_invoices on public.invoices
  for all to authenticated
  using      (location_id in (select id from public.locations where user_id = (select auth.uid())))
  with check (location_id in (select id from public.locations where user_id = (select auth.uid())));

create policy owner_all_pos_sync_log on public.pos_sync_log
  for all to authenticated
  using      (location_id in (select id from public.locations where user_id = (select auth.uid())))
  with check (location_id in (select id from public.locations where user_id = (select auth.uid())));

create policy owner_all_safe_cash_disbursements on public.safe_cash_disbursements
  for all to authenticated
  using      (location_id in (select id from public.locations where user_id = (select auth.uid())))
  with check (location_id in (select id from public.locations where user_id = (select auth.uid())));

create policy owner_all_salary_disbursements on public.salary_disbursements
  for all to authenticated
  using      (location_id in (select id from public.locations where user_id = (select auth.uid())))
  with check (location_id in (select id from public.locations where user_id = (select auth.uid())));

create policy owner_all_vendors on public.vendors
  for all to authenticated
  using      (location_id in (select id from public.locations where user_id = (select auth.uid())))
  with check (location_id in (select id from public.locations where user_id = (select auth.uid())));

-- Monthly price roll-ups are written by the cron's service role; owners only read their own.
create policy owner_read_price_history_monthly on public.price_history_monthly
  for select to authenticated
  using (location_id in (select id from public.locations where user_id = (select auth.uid())));

-- A signed-in user may read only the access request filed under their own email.
create policy access_requests_read_own on public.access_requests
  for select to authenticated
  using (lower(email) = lower(auth.jwt() ->> 'email'));

-- 3. Functions that bypassed row-level security ---------------------------------------------
-- These take a location or user id from the caller. Run them with the caller's rights so the
-- policies above apply, and stop anonymous callers from executing them at all.
alter function public.get_contract_violations(uuid)        security invoker;
alter function public.flag_price_violations(uuid)          security invoker;
alter function public.get_gpo_summary(uuid)                security invoker;
alter function public.get_gpo_item_breakdown(uuid, text[]) security invoker;

revoke execute on function public.get_contract_violations(uuid)        from public, anon;
revoke execute on function public.flag_price_violations(uuid)          from public, anon;
revoke execute on function public.get_gpo_summary(uuid)                from public, anon;
revoke execute on function public.get_gpo_item_breakdown(uuid, text[]) from public, anon;
grant  execute on function public.get_contract_violations(uuid)        to authenticated, service_role;
grant  execute on function public.flag_price_violations(uuid)          to authenticated, service_role;
grant  execute on function public.get_gpo_summary(uuid)                to authenticated, service_role;
grant  execute on function public.get_gpo_item_breakdown(uuid, text[]) to authenticated, service_role;

-- Server-only functions: look up a user by email, and the monthly roll-up.
revoke execute on function public.get_user_id_by_email(text)    from public, anon, authenticated;
revoke execute on function public.rollup_price_history(integer) from public, anon, authenticated;
grant  execute on function public.get_user_id_by_email(text)    to service_role;
grant  execute on function public.rollup_price_history(integer) to service_role;

-- Writes to the shared item catalog: signed-in users and the server only.
revoke execute on function public.find_or_create_item(text, text, text) from public, anon;
grant  execute on function public.find_or_create_item(text, text, text) to authenticated, service_role;

-- 4. Views that ran with the owner's rights -------------------------------------------------
alter view public.latest_item_prices   set (security_invoker = true);
alter view public.v_integration_health set (security_invoker = true);
revoke select on public.latest_item_prices   from anon;
revoke select on public.v_integration_health from anon;
