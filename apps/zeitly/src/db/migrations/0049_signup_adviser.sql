-- Whoever does the wages for other companies invites them with a link: that link, if the company that registers wants to
-- give them access.
alter table zt_signups add column if not exists adviser text;
