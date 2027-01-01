-- A template knows the project, and its second part can be somewhere else: one customer in the morning, another in the evening.
alter table zt_shift_templates add column if not exists project_id uuid references zt_projects(id) on delete set null;
alter table zt_shift_templates add column if not exists second_location text;
alter table zt_shift_templates add column if not exists second_project_id uuid references zt_projects(id) on delete set null;
