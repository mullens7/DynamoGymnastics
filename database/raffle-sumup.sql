begin;
create table raffle.card_attempts (
 id uuid primary key,
 event_id uuid not null,
 round int not null,
 actor uuid not null,
 amount int not null check (amount>0),
 merchant text not null,
 draft jsonb,
 platform text not null check(platform in ('android','ios')),
 status text not null default 'pending' check(status in ('pending','approved','failed','released')),
 provider_transaction text unique,
 created_at timestamptz not null default now(),
 resolved_at timestamptz,
 foreign key(event_id,round) references raffle.rounds
);
create unique index raffle_card_per_seller on raffle.card_attempts(actor) where status='pending';
create index raffle_card_open_round on raffle.card_attempts(event_id,round) where status='pending';
alter table raffle.card_attempts enable row level security;
grant select,insert,update on raffle.card_attempts to service_role;

-- The existing sale and draw RPC also holds this advisory lock. An in-flight card
-- payment must settle (or be checked by an organiser) before its round can close.
create function raffle.guard_card_round() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if old.closed=false and new.closed=true then
  perform pg_catalog.pg_advisory_xact_lock(621488,12421);
  if exists(select 1 from raffle.card_attempts where event_id=old.event_id and round=old.number and status='pending') then
   raise exception 'RAFFLE_CARD_PENDING';
  end if;
 end if;
 return new;
end
$$;
create trigger raffle_guard_card_round before update of closed on raffle.rounds
 for each row execute function raffle.guard_card_round();

-- Even if a browser reloads or loses its response, do not let the same
-- seller record a cash sale while an earlier card charge is unresolved.
create function raffle.guard_card_sale() returns trigger language plpgsql security invoker set search_path='' as $$
begin
 if exists(select 1 from raffle.card_attempts where actor=new.actor and status='pending') then
  raise exception 'RAFFLE_CARD_PENDING';
 end if;
 return new;
end
$$;
create trigger raffle_guard_card_sale before insert on raffle.sales
 for each row execute function raffle.guard_card_sale();

create function public.dynamo_raffle_card(p_action text,p_actor uuid,p_body jsonb)
 returns jsonb language plpgsql security invoker set search_path='' as $$
declare
 a raffle.card_attempts;
 op uuid:=nullif(p_body->>'id','')::uuid;
 eid uuid:=nullif(p_body->>'eventId','')::uuid;
 rid int:=nullif(p_body->>'round','')::int;
 can_manage boolean:=coalesce(p_body->>'admin'='true',false);
 qty int;
 cost int;
 out jsonb;
begin
 if p_action='list' and can_manage then
  return coalesce((select jsonb_agg(jsonb_build_object('id',id,'round',round,'amount',amount,'created_at',created_at,'staff',draft->>'staffName') order by created_at)
   from raffle.card_attempts where event_id=eid and status='pending'),'[]'::jsonb);
 end if;
 perform pg_catalog.pg_advisory_xact_lock(621488,12421);
 if p_action='recover' then
  select * into a from raffle.card_attempts where actor=p_actor and status='pending';
  return coalesce(jsonb_build_object('id',a.id),'{}'::jsonb);
 end if;
 select * into a from raffle.card_attempts where id=op;
 if found and a.actor<>p_actor and not can_manage then raise exception 'RAFFLE_NOT_FOUND'; end if;
 if p_action='begin' then
  if a.id is not null then
   if a.status<>'pending' or a.actor<>p_actor or a.draft is distinct from p_body->'draft' or a.platform is distinct from p_body->>'platform' or a.merchant is distinct from p_body->>'merchant' then
    raise exception 'RAFFLE_CONFLICT';
   end if;
  else
   if exists(select 1 from raffle.card_attempts where actor=p_actor and status='pending') then raise exception 'RAFFLE_CARD_PENDING'; end if;
   if (select count(*) from raffle.card_attempts where actor=p_actor and created_at>now()-interval '1 minute')>=10 then raise exception 'RAFFLE_RATE_LIMIT'; end if;
   if not exists(select 1 from raffle.rounds r join raffle.events e on e.id=r.event_id
    where e.id=eid and r.number=rid and not r.closed and e.active and e.event_date=(now() at time zone 'Europe/London')::date) then
    raise exception 'RAFFLE_CLOSED';
   end if;
   qty:=(p_body->'draft'->>'quantity')::int;
   cost:=100*(qty/15*10+least(qty%15,10));
   if qty not between 1 and 500 or cost is distinct from (p_body->'draft'->>'amount')::int then raise exception 'RAFFLE_PRICE'; end if;
   insert into raffle.card_attempts(id,event_id,round,actor,amount,merchant,platform,draft)
    values(op,eid,rid,p_actor,cost,p_body->>'merchant',p_body->>'platform',p_body->'draft') returning * into a;
   insert into raffle.audit(actor,action,target) values(p_actor,'card_begin',op);
  end if;
 elsif a.id is null then
  raise exception 'RAFFLE_NOT_FOUND';
 elsif p_action='approve' then
  if a.status='approved' then
   return public.dynamo_raffle('receipt',a.actor,jsonb_build_object('id',op));
  end if;
  if a.status<>'pending' then raise exception 'RAFFLE_CONFLICT'; end if;
  update raffle.card_attempts set status='approved',provider_transaction=p_body->>'transaction',draft=null,resolved_at=now() where id=op;
  out:=public.dynamo_raffle('sale',a.actor,a.draft);
  insert into raffle.audit(actor,action,target) values(p_actor,'card_approve',op);
  return out;
 elsif p_action in ('fail','release') then
  if p_action='release' and not can_manage then raise exception 'RAFFLE_INVALID'; end if;
  if a.status='pending' then
   update raffle.card_attempts set status=case when p_action='fail' then 'failed' else 'released' end,
    draft=null,resolved_at=now() where id=op returning * into a;
   insert into raffle.audit(actor,action,target) values(p_actor,'card_'||p_action,op);
  end if;
 elsif p_action<>'get' then
  raise exception 'RAFFLE_INVALID';
 end if;
 return jsonb_build_object('id',a.id,'amount',a.amount,'status',a.status,'merchant',a.merchant,'draft',a.draft);
end
$$;
revoke all on function public.dynamo_raffle_card(text,uuid,jsonb) from public,anon,authenticated;
grant execute on function public.dynamo_raffle_card(text,uuid,jsonb) to service_role;
commit;
