-- Ask Eli daily limit counter. Run once, only when Pastor Shawn turns on the full Ask Eli.
create table if not exists public.ask_eli_usage (day date primary key, n int not null default 0);
alter table public.ask_eli_usage enable row level security; -- no public access; only the server function uses it
create or replace function public.bump_ask_eli(max_per_day int) returns boolean
language plpgsql security definer set search_path = public as $$
declare c int;
begin
  insert into ask_eli_usage(day, n) values (current_date, 1)
  on conflict (day) do update set n = ask_eli_usage.n + 1 returning n into c;
  return c <= max_per_day;
end $$;
revoke all on function public.bump_ask_eli(int) from public, anon, authenticated;
