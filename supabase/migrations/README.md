# Supabase Migrations — Yida Computers

Apply migrations in numeric order inside a staging/test project first, then (only after explicit approval) in production (`yida-computers`, `tygtyrfvefnjnlhhyzid`).

| Order | File | Purpose |
|---|---|---|
| Base | `../schema.sql` | Initial consolidated schema (reference only — do **not** re-run on production). |
| `001` | `001_customers_security.sql` | Restricts customer `UPDATE` column grants, adds `private.guard_customer_protected_fields()` trigger, and adds `public.update_customer_profile()` RPC. |
| `002` | `002_order_payment_coupon_hardening.sql` | Adds `payment_audit_logs`, `offers.valid_from`, `payment_settings.unpaid_order_timeout_minutes`, atomic stock restoration on `customer_cancel_order()`, `expire_unpaid_orders()`, coupon date checks, payment proof path ownership validation, `Cancelled+Verified` block, and `payment_settings.enabled` enforcement. |
| `003` | `003_ai_rate_limit.sql` | Adds `public.ai_usage_limits` table and `public.check_and_increment_ai_quota()` RPC for persistent multi-instance AI rate limiting. |

## Optional Scheduler Setup (Unpaid Order Expiration)

Once `002_order_payment_coupon_hardening.sql` is applied in production and `pg_cron` is enabled under **Supabase Dashboard → Database → Extensions**, schedule hourly or every-15-minute expiration:

```sql
select cron.schedule(
  'yida-expire-unpaid-orders',
  '*/15 * * * *',
  $$ select public.expire_unpaid_orders(); $$
);
```

Verify active cron jobs with:

```sql
select jobid, jobname, schedule, active from cron.job;
```
