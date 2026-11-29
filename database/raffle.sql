begin;
create extension if not exists pgcrypto with schema extensions;
create schema if not exists raffle;
revoke all on schema raffle from public,anon,authenticated;
create sequence raffle.ticket_number as bigint;
create table raffle.events(id uuid primary key,name text not null,event_date date not null,active boolean not null default true,archived_at timestamptz,created_at timestamptz not null default now());
create unique index raffle_single_active on raffle.events(active) where active;
create table raffle.rounds(event_id uuid references raffle.events,number int check(number in (1,2)),closed boolean not null default false,primary key(event_id,number));
create table raffle.sales(id uuid primary key,event_id uuid not null,round int not null,gymnast text,buyer text,email text,quantity int not null check(quantity between 1 and 500),free int not null,amount int not null,actor uuid not null,staff_name text not null,created_at timestamptz not null default now(),void_reason text,voided_at timestamptz,email_state text not null default 'pending',email_attempts int not null default 0,email_updated timestamptz,email_claim uuid,foreign key(event_id,round) references raffle.rounds);
create table raffle.tickets(number bigint primary key default nextval('raffle.ticket_number'),sale_id uuid not null references raffle.sales);
create index raffle_sale_tickets on raffle.tickets(sale_id,number);
create index raffle_round_sales on raffle.sales(event_id,round,created_at);
create table raffle.draws(id uuid primary key,event_id uuid not null,round int not null,ticket bigint not null unique references raffle.tickets(number),actor uuid not null,created_at timestamptz not null default now(),collected_at timestamptz,foreign key(event_id,round) references raffle.rounds);
create table raffle.audit(id bigint generated always as identity primary key,actor uuid not null,action text not null,target uuid,created_at timestamptz not null default now());
create index raffle_audit_rate on raffle.audit(actor,created_at);
create view raffle.winners as select d.*,s.gymnast,s.buyer from raffle.draws d join raffle.tickets t on t.number=d.ticket join raffle.sales s on s.id=t.sale_id;
create table raffle.auth_attempts(key text primary key, bucket bigint not null, attempts int not null);
alter table raffle.auth_attempts enable row level security;
create function raffle.receipt(sid uuid) returns jsonb language sql stable set search_path='' as $$
select (to_jsonb(s)-'email_claim')||jsonb_build_object('tickets',coalesce((select jsonb_agg(t.number::text order by t.number) from raffle.tickets t where t.sale_id=s.id),'[]')) from raffle.sales s where s.id=sid
$$;
create function public.dynamo_raffle(p_action text,p_actor uuid,p_body jsonb) returns jsonb language plpgsql security invoker set search_path='' as $$
declare eid uuid; rid int; op uuid; e raffle.events; s raffle.sales; d raffle.draws; qty int; paid int; n bigint; slot bigint; rng bigint; bytes bytea; chosen bigint; closed boolean; payload jsonb; fresh boolean:=false;
begin
 if p_action='auth' then
  slot:=floor(extract(epoch from now())/900);
  insert into raffle.auth_attempts as a(key,bucket,attempts) values(p_body->>'key',slot,1)
   on conflict(key) do update set bucket=excluded.bucket,attempts=case when a.bucket=excluded.bucket then least(1000,a.attempts+1) else 1 end returning attempts into qty;
  return jsonb_build_object('allowed',qty<=8);
 end if;
 -- Shared lock serializes sales, draws, voids and event changes. No SMTP inside this transaction.
 if p_action not in ('state','manage','receipt') then
  perform pg_catalog.pg_advisory_xact_lock(621488,12421);
  if (select count(*) from raffle.audit where actor=p_actor and created_at>now()-interval '1 minute')>=120 then raise exception 'RAFFLE_RATE_LIMIT'; end if;
 end if;
 eid:=nullif(p_body->>'eventId','')::uuid; rid:=nullif(p_body->>'round','')::int; op:=nullif(p_body->>'id','')::uuid;
 if p_action='sale' then
  select * into s from raffle.sales where id=op;
  if found then
   if s.actor<>p_actor or s.event_id<>eid or s.round<>rid or s.quantity<>(p_body->>'quantity')::int or s.amount<>(p_body->>'amount')::int or s.gymnast is distinct from p_body->>'gymnast' or s.buyer is distinct from p_body->>'buyer' or s.email is distinct from p_body->>'email' then raise exception 'RAFFLE_CONFLICT';end if;
   return raffle.receipt(op);
  end if;
  select r.closed into closed from raffle.rounds r join raffle.events ev on ev.id=r.event_id where r.event_id=eid and r.number=rid and ev.active and ev.event_date=(now() at time zone 'Europe/London')::date;
  if not found or closed then raise exception 'RAFFLE_CLOSED';end if;
  qty:=(p_body->>'quantity')::int; paid:=qty/15*10+least(qty%15,10);
  if qty not between 1 and 500 or paid*100 is distinct from (p_body->>'amount')::int then raise exception 'RAFFLE_PRICE';end if;
  insert into raffle.sales(id,event_id,round,gymnast,buyer,email,quantity,free,amount,actor,staff_name) values(op,eid,rid,p_body->>'gymnast',p_body->>'buyer',p_body->>'email',qty,qty-paid,paid*100,p_actor,p_body->>'staffName');
  insert into raffle.tickets(sale_id) select op from generate_series(1,qty);
  payload:=raffle.receipt(op);
 elsif p_action='draw' then
  select * into d from raffle.draws where id=op;
  if found then
   if d.event_id<>eid or d.round<>rid or d.actor<>p_actor then raise exception 'RAFFLE_CONFLICT';end if;
   return (select to_jsonb(w)||jsonb_build_object('ticket',w.ticket::text) from raffle.winners w where id=op);
  end if;
  if not exists(select 1 from raffle.events where id=eid and active) then raise exception 'RAFFLE_CLOSED'; end if;
  if (select count(*) from raffle.draws where event_id=eid and round=rid) is distinct from (p_body->>'expectedWinners')::bigint then raise exception 'RAFFLE_DRAW_CHANGED';end if;
  select count(*) into n from raffle.tickets t join raffle.sales a on a.id=t.sale_id where a.event_id=eid and a.round=rid and a.voided_at is null and not exists(select 1 from raffle.draws x where x.ticket=t.number);
  if n=0 then raise exception 'RAFFLE_EMPTY';end if;
  -- Rejection sampling of 48 uniformly random bits avoids modulo bias.
  loop
   bytes:=extensions.gen_random_bytes(6);
   rng:=0;
   for i in 0..5 loop rng:=rng*256+get_byte(bytes,i);end loop;
   exit when rng<281474976710656-(281474976710656%n);
  end loop;
  slot:=rng%n;
  select t.number into chosen from raffle.tickets t join raffle.sales a on a.id=t.sale_id where a.event_id=eid and a.round=rid and a.voided_at is null and not exists(select 1 from raffle.draws x where x.ticket=t.number) order by t.number offset slot limit 1;
  update raffle.rounds set closed=true where event_id=eid and number=rid;
  insert into raffle.draws(id,event_id,round,ticket,actor) values(op,eid,rid,chosen,p_actor);
  select to_jsonb(w)||jsonb_build_object('ticket',w.ticket::text) into payload from raffle.winners w where id=op;
 elsif p_action='create' then
  if exists(select 1 from raffle.events where id=op and name=p_body->>'name' and event_date=(p_body->>'date')::date) then return '{"ok":true}'::jsonb;end if;
  if exists(select 1 from raffle.events where active) then raise exception 'RAFFLE_ACTIVE';end if;
  insert into raffle.events(id,name,event_date) values(op,p_body->>'name',(p_body->>'date')::date);
  insert into raffle.rounds(event_id,number) values(op,1),(op,2);
 elsif p_action='archive' then
  update raffle.events set active=false,archived_at=now() where id=eid and active;
  update raffle.rounds set closed=true where event_id=eid;
 elsif p_action='void' then
  if exists(select 1 from raffle.tickets t join raffle.draws w on w.ticket=t.number where t.sale_id=op) then raise exception 'RAFFLE_WINNING_SALE';end if;
  if exists(select 1 from raffle.sales a join raffle.rounds r on r.event_id=a.event_id and r.number=a.round where a.id=op and r.closed) then raise exception 'RAFFLE_CLOSED';end if;
  update raffle.sales set voided_at=now(),void_reason=p_body->>'reason' where id=op and voided_at is null and email_state<>'sending';
  if not found then raise exception 'RAFFLE_CONFLICT';end if;
 elsif p_action='collected' then
  update raffle.draws set collected_at=now() where id=op and collected_at is null;
 elsif p_action='redact' then
  if not exists(select 1 from raffle.events where id=eid and not active) then raise exception 'RAFFLE_CONFLICT';end if;
  update raffle.sales set gymnast=null,buyer=null,email=null where event_id=eid and email_state<>'sending';
 elsif p_action in ('email_claim','receipt') then
  select * into s from raffle.sales where id=op and (actor=p_actor or p_body->>'admin'='true');
  if not found then raise exception 'RAFFLE_NOT_FOUND';end if;
  if p_action='receipt' then return raffle.receipt(op);end if;
  if s.voided_at is not null or s.email is null then raise exception 'RAFFLE_CONFLICT';end if;
  if s.email_state='sending' and s.email_updated<now()-interval '5 minutes' then
   update raffle.sales set email_state='uncertain' where id=op;
  elsif (s.email_state in ('pending','failed') or (s.email_state='sent' and p_body->>'resend'='true' and p_body->>'admin'='true')) and s.email_attempts<10 and (s.email_updated is null or s.email_updated<now()-interval '10 seconds') then
   update raffle.sales set email_state='sending',email_attempts=email_attempts+1,email_updated=now(),email_claim=(p_body->>'claim')::uuid where id=op;
   fresh:=true;
  end if;
  payload:=raffle.receipt(op)||jsonb_build_object('claimed',fresh);
 elsif p_action='email_finish' then
  update raffle.sales set email_state=p_body->>'state',email_updated=now(),email_claim=null where id=op and email_state='sending' and email_claim=(p_body->>'claim')::uuid;
  payload:=raffle.receipt(op);
 elsif p_action in ('state','manage') then
  if p_action='manage' and eid is not null then select * into e from raffle.events where id=eid;
  else select * into e from raffle.events where active;end if;
  payload:=jsonb_build_object('event',to_jsonb(e),'rounds',coalesce((select jsonb_agg(jsonb_build_object('number',r.number,'closed',r.closed or not e.active or e.event_date<>(now() at time zone 'Europe/London')::date,'sold',coalesce(a.sold,0),'raised',coalesce(a.raised,0),'free',coalesce(a.free,0),'purchases',a.purchases,'winners',w.n,'eligible',coalesce(a.sold,0)-w.n) order by r.number)
   from raffle.rounds r cross join lateral(select sum(quantity) sold,sum(amount) raised,sum(free) free,count(*) purchases from raffle.sales z where z.event_id=e.id and z.round=r.number and z.voided_at is null)a cross join lateral(select count(*) n from raffle.draws z where z.event_id=e.id and z.round=r.number)w where r.event_id=e.id),'[]'));
  if p_action='manage' then
   payload:=payload||jsonb_build_object('staff',(select coalesce(jsonb_agg(to_jsonb(f) order by f.raised desc),'[]') from (select staff_name,count(*) purchases,sum(amount) raised,sum(quantity) tickets from raffle.sales where event_id=e.id and voided_at is null group by actor,staff_name) f));
   payload:=payload||jsonb_build_object('events',(select coalesce(jsonb_agg(to_jsonb(ev) order by ev.created_at desc),'[]') from raffle.events ev),'sales',(select coalesce(jsonb_agg(raffle.receipt(z.id) order by z.created_at desc),'[]') from raffle.sales z where z.event_id=e.id));
  end if;
  if p_action='manage' or p_body->>'draw'='true' then
   payload:=payload||jsonb_build_object('winners',(select coalesce(jsonb_agg(to_jsonb(w)||jsonb_build_object('ticket',w.ticket::text) order by w.created_at desc),'[]') from raffle.winners w where w.event_id=e.id));
  end if;
  return payload;
 else raise exception 'RAFFLE_INVALID';
 end if;
 insert into raffle.audit(actor,action,target) values(p_actor,p_action,coalesce(op,eid));
 return coalesce(payload,'{"ok":true}'::jsonb);
end
$$;
revoke all on function public.dynamo_raffle(text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.dynamo_raffle(text,uuid,jsonb) to service_role;
grant usage on schema raffle to service_role;
grant select,insert,update on all tables in schema raffle to service_role;
grant usage on all sequences in schema raffle to service_role;
alter table raffle.events enable row level security;
alter table raffle.rounds enable row level security;
alter table raffle.sales enable row level security;
alter table raffle.tickets enable row level security;
alter table raffle.draws enable row level security;
alter table raffle.audit enable row level security;
commit;
