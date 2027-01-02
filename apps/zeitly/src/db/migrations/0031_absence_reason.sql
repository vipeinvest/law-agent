-- Why a request was turned down; the person sees it with the request.
alter table zt_absences add column if not exists decision_note text;
