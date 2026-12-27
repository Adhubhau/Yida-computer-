# Supabase Migrations — Yida Computers

Apply migrations in numeric order inside a staging/test project first, then (only after explicit approval) in production (`yida-computers`, `tygtyrfvefnjnlhhyzid`).

| Order | File | Purpose |
|---|---|---|
| Base | `../schema.sql` | Initial consolidated schema (reference only — do **not** re-run on production). |
| `001` | `001_customers_security.sql` | Restricts customer `UPDATE` column grants, adds `private.guard_customer_protected_fields()` trigger, and adds `public.update_customer_profile()` RPC. |
| `002` | `002_order_payment_coupon_hardening.sql` | Adds `payment_audit_logs`, `offers.valid_from`, `payment_settings.unpaid_order_timeout_minutes`, atomic stock restoration on `customer_cancel_order()`, `expire_unpaid_orders()`, coupon date checks, payment proof path ownership validation, `Cancelled+Verified` block, and `payment_settings.enabled` enforcement. |
| `003` | `003_ai_rate_limit.sql` | Adds `public.ai_usage_limits` table and `public.check_and_increment_ai_quota()` RPC for persistent multi-instance AI rate limiting. |
| `004` | `004_constraints_proof_existence_state_machine.sql` | Adds `'Refund Pending'` to `orders.payment_status`, `payments.status`, and `order_tracking.payment_status` CHECK constraints, adds `storage.objects` existence & extension check in `validate_payment_proof_path()`, hardens `admin_verify_payment()` and `admin_update_order()` state machine & sync, and adds `cleanup_old_ai_usage_limits()`. |

## Optional Scheduler Setup (Unpaid Order Expiration)

Once `002_order_payment_coupon_hardening.sql` (and `004`) is applied in production and `pg_cron` is enabled under **Supabase Dashboard → Database → Extensions**, schedule every-15-minute expiration:

```sql
select cron.schedule(
  'yida-expire-unpaid-orders',
  '*/15 * * * *',
  $$ select public.expire_unpaid_orders(); $$
);
```

Verify active cron jobs and recent execution history with:

```sql
select jobid, jobname, schedule, active from cron.job;
select jobid, status, return_message, start_time, end_time
from cron.job_run_details
order by start_time desc
limit 20;
```
