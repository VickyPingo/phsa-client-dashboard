begin;
alter table public.phsa_clients
  add column if not exists country text,
  add column if not exists locality text;
comment on column public.phsa_clients.country is 'Client country of residence; null when unknown.';
comment on column public.phsa_clients.locality is 'Client city, town, county or region, including locations outside South Africa.';
notify pgrst, 'reload schema';
commit;
