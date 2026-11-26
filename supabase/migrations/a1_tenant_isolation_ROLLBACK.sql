-- Rollback for a1_tenant_isolation.sql.
-- WARNING: running this re-opens every tenant's data to any logged-in user.
-- Use only if a legitimate screen is broken and cannot be fixed forward.

drop policy if exists owner_all_infrastructure_contacts on public.infrastructure_contacts;
drop policy if exists owner_all_invoices                on public.invoices;
drop policy if exists owner_all_pos_sync_log            on public.pos_sync_log;
drop policy if exists owner_all_safe_cash_disbursements on public.safe_cash_disbursements;
drop policy if exists owner_all_salary_disbursements    on public.salary_disbursements;
drop policy if exists owner_all_vendors                 on public.vendors;
drop policy if exists owner_read_price_history_monthly  on public.price_history_monthly;
drop policy if exists access_requests_read_own          on public.access_requests;

create policy authenticated_can_read_own_access_requests on public.access_requests as permissive for select to authenticated using (true);
create policy auth_all_boh_staff on public.boh_staff as permissive for all to authenticated using (true) with check (true);
create policy auth_all_daily_sales on public.daily_sales as permissive for all to authenticated using (true) with check (true);
create policy auth_all_foh_hourly_hours on public.foh_hourly_hours as permissive for all to authenticated using (true) with check (true);
create policy auth_all_foh_hourly_staff on public.foh_hourly_staff as permissive for all to authenticated using (true) with check (true);
create policy auth_all_foh_salaried_staff on public.foh_salaried_staff as permissive for all to authenticated using (true) with check (true);
create policy auth_all_food_deliveries on public.food_deliveries as permissive for all to authenticated using (true) with check (true);
create policy auth_all_food_delivery_attachments on public.food_delivery_attachments as permissive for all to authenticated using (true) with check (true);
create policy auth_all_infrastructure_contacts on public.infrastructure_contacts as permissive for all to authenticated using (true) with check (true);
create policy "auth delete ili" on public.invoice_line_items as permissive for delete to authenticated using (true);
create policy "auth read ili" on public.invoice_line_items as permissive for select to authenticated using (true);
create policy "auth write ili" on public.invoice_line_items as permissive for insert to authenticated with check (true);
create policy auth_all_invoice_line_items on public.invoice_line_items as permissive for all to authenticated using (true) with check (true);
create policy auth_all_invoices on public.invoices as permissive for all to authenticated using (true) with check (true);
create policy auth_all_location_budgets on public.location_budgets as permissive for all to authenticated using (true) with check (true);
create policy auth_all_notification_settings on public.location_notification_settings as permissive for all to authenticated using (true) with check (true);
create policy auth_all_locations on public.locations as permissive for all to authenticated using (true) with check (true);
create policy auth_all_monthly_infrastructure on public.monthly_infrastructure as permissive for all to authenticated using (true) with check (true);
create policy auth_all_monthly_payroll_taxes on public.monthly_payroll_taxes as permissive for all to authenticated using (true) with check (true);
create policy auth_all_payroll_connections on public.payroll_connections as permissive for all to authenticated using (true) with check (true);
create policy auth_all_payroll_entries on public.payroll_entries as permissive for all to authenticated using (true) with check (true);
create policy auth_all_payroll_line_items on public.payroll_line_items as permissive for all to authenticated using (true) with check (true);
create policy auth_all_pos_connections on public.pos_connections as permissive for all to authenticated using (true) with check (true);
create policy auth_all_pos_sync_log on public.pos_sync_log as permissive for all to authenticated using (true) with check (true);
create policy phm_read on public.price_history_monthly as permissive for select to authenticated using (true);
create policy phm_write on public.price_history_monthly as permissive for all to authenticated using (true) with check (true);
create policy auth_all_safe_cash on public.safe_cash_disbursements as permissive for all to authenticated using (true) with check (true);
create policy auth_all_salary_disbursements on public.salary_disbursements as permissive for all to authenticated using (true) with check (true);
create policy auth_all_user_profiles on public.user_profiles as permissive for all to authenticated using (true) with check (true);
create policy auth_all_vendors on public.vendors as permissive for all to authenticated using (true) with check (true);

alter function public.get_contract_violations(uuid)        security definer;
alter function public.flag_price_violations(uuid)          security definer;
alter function public.get_gpo_summary(uuid)                security definer;
alter function public.get_gpo_item_breakdown(uuid, text[]) security definer;
grant execute on function public.get_contract_violations(uuid), public.flag_price_violations(uuid),
  public.get_gpo_summary(uuid), public.get_gpo_item_breakdown(uuid, text[]),
  public.get_user_id_by_email(text), public.rollup_price_history(integer),
  public.find_or_create_item(text, text, text) to public, anon, authenticated;

alter view public.latest_item_prices   reset (security_invoker);
alter view public.v_integration_health reset (security_invoker);
grant select on public.latest_item_prices, public.v_integration_health to anon;
