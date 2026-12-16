-- Restore the missing time-of-first-contact aggregate without modifying client data.
-- Older installations may already have the equivalent name/value RPC.
DO $migration$
BEGIN
  IF to_regprocedure('public.get_time_band_counts(date,date)') IS NULL THEN
    EXECUTE $ddl$
create function public.get_time_band_counts(
  date_from date default null,
  date_to date default null
)
returns table(label text, count bigint)
language sql
stable
security invoker
set search_path = ''
as $function$
  select band, count(*) from (
    select case
      when extract(hour from first_contact_time) between 6 and 11 then 'Morning'
      when extract(hour from first_contact_time) between 12 and 13 then 'Lunch'
      when extract(hour from first_contact_time) between 14 and 17 then 'Afternoon'
      when extract(hour from first_contact_time) between 18 and 20 then 'Evening'
      when extract(hour from first_contact_time) between 21 and 23 then 'Night'
      else 'Early Hours'
    end as band
    from public.phsa_clients
    where first_contact_time is not null
      and (date_from is null or first_contact_date >= date_from)
      and (date_to is null or first_contact_date <= date_to)
  ) as bands
  group by band
  order by count(*) desc;
$function$
$ddl$;
    REVOKE EXECUTE ON FUNCTION public.get_time_band_counts(date,date) FROM public, anon;
    GRANT EXECUTE ON FUNCTION public.get_time_band_counts(date,date) TO authenticated, service_role;
  END IF;
END
$migration$;
