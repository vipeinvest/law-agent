-- Fairhours schema v3, second part: reopened months and deleted history.

-- Contract and rules of the approval a month was reopened from. The month is calculated with them until it is
-- approved again, unless the admin chose today's contract when reopening.
alter table zt_periods add column if not exists terms jsonb;

-- Where the time account starts after the retention run deleted the months before:
-- {year, month, balance, openingBalance} = first month left, its balance at the start, and the opening balance of
-- the account this was calculated with.
alter table zt_users add column if not exists history_cut jsonb;

-- Retention runs before this column existed: the account starts with the first month left.
update zt_users u
   set history_cut = jsonb_build_object('year', p.year, 'month', p.month, 'balance', p.balance_start, 'openingBalance', coalesce(u.employment->'openingBalanceMinutes', '0'::jsonb))
  from (select distinct on (user_id) user_id, year, month, balance_start from zt_periods where status <> 'open' order by user_id, year, month) p
 where p.user_id = u.id and u.history_cut is null
   and exists (
     select 1 from zt_audit_log a
      where a.org_id = u.org_id and a.action = 'retention.run'
        and coalesce(nullif(u.employment->>'startDate', ''), to_char(u.created_at, 'YYYY-MM-DD')) <= a.after->>'cutoffDate'
        and to_char(make_date(p.year, p.month, 1), 'YYYY-MM-DD') > a.after->>'cutoffDate');
