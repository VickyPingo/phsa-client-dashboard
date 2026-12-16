alter table public.phsa_clients
  add column if not exists contact_channel text
  check (contact_channel in ('Facebook','WhatsApp'));
comment on column public.phsa_clients.contact_channel is 'Messaging channel used for initial contact, independent of referral source.';
