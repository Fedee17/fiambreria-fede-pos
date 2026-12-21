-- Cierre de caja. Each business chooses how it works: shifts that open with a counted fund or one
-- closing a day, one shared drawer or one per owner, which cash movements are recorded besides
-- sales, and how the closing is counted.
--
-- A period starts where the previous closing of its drawer ended and is delimited by entry
-- numbers, not by time: a closing locks sales, returns and movements while it reads them, so
-- anything registered later (an offline sale included) falls in the next period and a closed
-- period never changes.

alter table pos_private.sale_returns add column entry_number bigint generated always as identity unique;

create table pos_private.cash_settings (
  id boolean primary key default true check (id),
  mode text not null default 'shift' check (mode in ('shift', 'daily')),
  scope text not null default 'shared' check (scope in ('shared', 'owner')),
  movements text[] not null default array['withdrawal', 'supplier_payment', 'expense', 'income']
    check (movements <@ array['withdrawal', 'supplier_payment', 'expense', 'income']),
  cash_count text not null default 'total' check (cash_count in ('total', 'bills')),
  check_methods boolean not null default false,
  -- Where the periods of the current scope start.
  scope_since timestamptz not null default now(),
  since_sale bigint not null,
  since_return bigint not null,
  since_movement bigint not null,
  revision bigint not null default 1,
  updated_by uuid references pos_private.staff (user_id),
  updated_at timestamptz not null default now()
);

create table pos_private.cash_movements (
  id uuid primary key default gen_random_uuid(),
  entry_number bigint generated always as identity unique,
  operator_id uuid not null references pos_private.staff (user_id),
  request_id uuid not null,
  owner_slot smallint not null check (owner_slot between 1 and 3),
  kind text not null check (kind in ('withdrawal', 'supplier_payment', 'expense', 'income')),
  amount_cents bigint not null check (amount_cents between 1 and 100000000000),
  note text not null default '' check (char_length(note) <= 120),
  created_at timestamptz not null default now(),
  voided_at timestamptz,
  voided_by uuid references pos_private.staff (user_id),
  unique (operator_id, request_id)
);

create table pos_private.cash_sessions (
  id uuid primary key default gen_random_uuid(),
  -- null: the shared drawer; 1 to 3: the drawer of that owner.
  owner_slot smallint check (owner_slot between 1 and 3),
  opened_at timestamptz not null default now(),
  opened_by uuid references pos_private.staff (user_id),
  open_request_id uuid,
  opening_cents bigint not null check (opening_cents between 0 and 100000000000),
  carried_cents bigint not null check (carried_cents >= 0),
  closed_at timestamptz,
  closed_by uuid references pos_private.staff (user_id),
  closed_owner_slot smallint check (closed_owner_slot between 1 and 3),
  close_request_id uuid,
  start_sale bigint, end_sale bigint,
  start_return bigint, end_return bigint,
  start_movement bigint, end_movement bigint,
  figures jsonb,
  counted_cents bigint check (counted_cents between 0 and 100000000000),
  bills jsonb,
  methods jsonb,
  left_cents bigint,
  difference_cents bigint,
  check (closed_at is null or (counted_cents is not null and left_cents between 0 and counted_cents
    and end_sale is not null and end_return is not null and end_movement is not null)),
  unique (closed_by, close_request_id),
  unique (opened_by, open_request_id)
);
create unique index cash_sessions_one_open_idx on pos_private.cash_sessions (coalesce(owner_slot, 0)) where closed_at is null;
create index cash_sessions_closed_idx on pos_private.cash_sessions (closed_at desc) where closed_at is not null;

alter table pos_private.cash_settings enable row level security;
alter table pos_private.cash_movements enable row level security;
alter table pos_private.cash_sessions enable row level security;
revoke all on pos_private.cash_settings, pos_private.cash_movements, pos_private.cash_sessions
  from public, anon, authenticated, service_role;

-- What happened before this migration belongs to no period.
insert into pos_private.cash_settings (since_sale, since_return, since_movement)
select coalesce((select max(sale_number) from pos_private.sales), 0),
  coalesce((select max(entry_number) from pos_private.sale_returns), 0), 0;

create function pos_private.require_staff()
returns uuid
language plpgsql stable security definer set search_path = ''
as $$
begin
  if auth.uid() is null or not pos_private.is_staff() then
    raise exception 'Acceso de Caja requerido.' using errcode = '42501';
  end if;
  return auth.uid();
end;
$$;

create function pos_private.cash_bill_values()
returns integer[] language sql immutable set search_path = ''
as $$ select array[20000, 10000, 2000, 1000, 500, 200, 100, 50, 20, 10]; $$;

-- The drawer an owner works with: their own, or the shared one.
create function pos_private.cash_drawer(p_owner_slot smallint)
returns smallint
language plpgsql stable security definer set search_path = ''
as $$
begin
  if p_owner_slot is null or p_owner_slot not between 1 and 3 then
    raise exception 'Elegí el dueño.' using errcode = '22023';
  end if;
  return case when (select scope from pos_private.cash_settings) = 'owner' then p_owner_slot end;
end;
$$;

-- Where the current period of a drawer starts and the fund it started with.
create function pos_private.cash_period(p_drawer smallint)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  settings pos_private.cash_settings%rowtype;
  previous pos_private.cash_sessions%rowtype;
  current_session pos_private.cash_sessions%rowtype;
begin
  select * into settings from pos_private.cash_settings;
  select * into previous from pos_private.cash_sessions s
  where s.closed_at is not null and s.owner_slot is not distinct from p_drawer and s.closed_at >= settings.scope_since
  order by s.closed_at desc limit 1;
  select * into current_session from pos_private.cash_sessions s where s.closed_at is null and s.owner_slot is not distinct from p_drawer;
  return jsonb_build_object(
    'session_id', current_session.id,
    'started_at', coalesce(previous.closed_at, settings.scope_since),
    'opened_at', current_session.opened_at,
    'carried_cents', coalesce(previous.left_cents, 0),
    'opening_cents', coalesce(current_session.opening_cents, previous.left_cents, 0),
    'start_sale', coalesce(previous.end_sale, settings.since_sale),
    'start_return', coalesce(previous.end_return, settings.since_return),
    'start_movement', coalesce(previous.end_movement, settings.since_movement)
  );
end;
$$;

-- Expected cash and the totals of a period. The ends are null while it is open.
create function pos_private.cash_figures(p_drawer smallint, p_period jsonb, p_end_sale bigint, p_end_return bigint, p_end_movement bigint)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  with sales as (
    select s.id, s.owner_slot, s.total_cents from pos_private.sales s
    where s.sale_number > (p_period->>'start_sale')::bigint and (p_end_sale is null or s.sale_number <= p_end_sale)
      and (p_drawer is null or s.owner_slot = p_drawer)
      and exists (select from pos_private.sale_items i where i.sale_id = s.id and not i.is_test)
  ), paid as (
    select p.method, sum(p.payable_cents) as cents from sales s join pos_private.sale_payments p on p.sale_id = s.id group by p.method
  ), refunds as (
    select rp.method, sum(rp.amount_cents) as cents
    from pos_private.sale_returns r join pos_private.sale_return_payments rp on rp.return_id = r.id
    where r.entry_number > (p_period->>'start_return')::bigint and (p_end_return is null or r.entry_number <= p_end_return)
      and (p_drawer is null or r.owner_slot = p_drawer)
    group by rp.method
  ), moves as (
    select m.kind, sum(m.amount_cents) as cents from pos_private.cash_movements m
    where m.entry_number > (p_period->>'start_movement')::bigint and (p_end_movement is null or m.entry_number <= p_end_movement)
      and m.voided_at is null and (p_drawer is null or m.owner_slot = p_drawer)
    group by m.kind
  )
  select jsonb_build_object(
    'opening_cents', (p_period->>'opening_cents')::bigint,
    'sales', (select count(*) from sales),
    'sales_cents', coalesce((select sum(total_cents) from sales), 0),
    'methods', coalesce((select jsonb_agg(jsonb_build_object('method', m.method,
        'paid_cents', coalesce(pa.cents, 0), 'refunded_cents', coalesce(re.cents, 0)) order by m.position)
      from unnest(array['cash', 'transfer', 'debit', 'credit', 'qr']) with ordinality as m(method, position)
      left join paid pa on pa.method = m.method left join refunds re on re.method = m.method
      where pa.cents is not null or re.cents is not null), '[]'),
    'movements', coalesce((select jsonb_object_agg(kind, cents) from moves), '{}'),
    'owners', coalesce((select jsonb_agg(jsonb_build_object('owner_slot', owner_slot, 'sales', sales, 'sales_cents', cents) order by owner_slot)
      from (select owner_slot, count(*) as sales, sum(total_cents) as cents from sales group by owner_slot) o), '[]'),
    'expected_cash_cents', (p_period->>'opening_cents')::bigint
      + coalesce((select cents from paid where method = 'cash'), 0) - coalesce((select cents from refunds where method = 'cash'), 0)
      + coalesce((select cents from moves where kind = 'income'), 0)
      - coalesce((select sum(cents) from moves where kind in ('withdrawal', 'supplier_payment', 'expense')), 0)
  );
$$;

create function pos_private.cash_session_json(s pos_private.cash_sessions)
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object('id', s.id, 'owner_slot', s.owner_slot, 'started_at', s.opened_at, 'closed_at', s.closed_at,
    'closed_owner_slot', s.closed_owner_slot, 'figures', s.figures, 'counted_cents', s.counted_cents, 'bills', s.bills,
    'methods', s.methods, 'left_cents', s.left_cents, 'difference_cents', s.difference_cents);
$$;

create function pos_private.cash_settings_json()
returns jsonb
language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object('mode', mode, 'scope', scope, 'movements', to_jsonb(movements), 'cash_count', cash_count,
    'check_methods', check_methods, 'revision', revision, 'bill_values', to_jsonb(pos_private.cash_bill_values()))
  from pos_private.cash_settings;
$$;

create function pos_private.cash_status(p_owner_slot smallint)
returns jsonb
language plpgsql stable security definer set search_path = ''
as $$
declare
  drawer smallint;
  period jsonb;
begin
  perform pos_private.require_staff();
  drawer := pos_private.cash_drawer(p_owner_slot);
  period := pos_private.cash_period(drawer);
  return jsonb_build_object(
    'settings', pos_private.cash_settings_json(),
    'drawer', drawer,
    'period', period - 'start_sale' - 'start_return' - 'start_movement',
    'figures', pos_private.cash_figures(drawer, period, null, null, null),
    'movements', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'owner_slot', m.owner_slot, 'kind', m.kind,
        'amount_cents', m.amount_cents, 'note', m.note, 'created_at', m.created_at, 'voided', m.voided_at is not null)
        order by m.entry_number desc)
      from pos_private.cash_movements m
      where m.entry_number > (period->>'start_movement')::bigint and (drawer is null or m.owner_slot = drawer)), '[]'),
    'closings', coalesce((select jsonb_agg(c.closing order by c.closed_at desc)
      from (select pos_private.cash_session_json(s) as closing, s.closed_at from pos_private.cash_sessions s
        where s.closed_at is not null and s.owner_slot is not distinct from drawer order by s.closed_at desc limit 30) c), '[]')
  );
end;
$$;

-- Counting the fund at the start of a shift. Without it the period starts with what was left.
create function pos_private.open_cash(p_request_id uuid, p_owner_slot smallint, p_opening_cents bigint)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := pos_private.require_staff();
  drawer smallint;
  period jsonb;
  saved pos_private.cash_sessions%rowtype;
begin
  if p_request_id is null or p_opening_cents is null or p_opening_cents not between 0 and 100000000000 then
    raise exception 'Revisá el fondo inicial.' using errcode = '22023';
  end if;
  perform from pos_private.cash_settings for share;
  drawer := pos_private.cash_drawer(p_owner_slot);
  select * into saved from pos_private.cash_sessions where opened_by = actor and open_request_id = p_request_id;
  if found then
    if saved.opening_cents is distinct from p_opening_cents or saved.owner_slot is distinct from drawer then
      raise exception 'La solicitud identifica otra apertura.' using errcode = '23505';
    end if;
    return jsonb_build_object('id', saved.id);
  end if;
  period := pos_private.cash_period(drawer);
  if period->>'session_id' is not null then
    raise exception 'La caja ya está abierta.' using errcode = 'P1601';
  end if;
  insert into pos_private.cash_sessions (owner_slot, opened_by, open_request_id, opening_cents, carried_cents)
  values (drawer, actor, p_request_id, p_opening_cents, (period->>'carried_cents')::bigint)
  returning * into saved;
  return jsonb_build_object('id', saved.id);
end;
$$;

create function pos_private.add_cash_movement(p_request_id uuid, p_owner_slot smallint, p_kind text, p_amount_cents bigint, p_note text)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := pos_private.require_staff();
  note text := btrim(coalesce(p_note, ''));
  saved pos_private.cash_movements%rowtype;
begin
  if p_request_id is null or p_owner_slot is null or p_owner_slot not between 1 and 3 or p_amount_cents is null
    or p_amount_cents not between 1 and 100000000000 or char_length(note) > 120 then
    raise exception 'Revisá el movimiento.' using errcode = '22023';
  end if;
  select * into saved from pos_private.cash_movements where operator_id = actor and request_id = p_request_id;
  if found then
    if (saved.owner_slot, saved.kind, saved.amount_cents, saved.note) is distinct from (p_owner_slot, p_kind, p_amount_cents, note) then
      raise exception 'La solicitud identifica otro movimiento.' using errcode = '23505';
    end if;
    return jsonb_build_object('id', saved.id);
  end if;
  if not exists (select from pos_private.cash_settings s where p_kind = any (s.movements)) then
    raise exception 'Ese movimiento no está habilitado.' using errcode = 'P1602';
  end if;
  insert into pos_private.cash_movements (operator_id, request_id, owner_slot, kind, amount_cents, note)
  values (actor, p_request_id, p_owner_slot, p_kind, p_amount_cents, note)
  returning * into saved;
  return jsonb_build_object('id', saved.id);
end;
$$;

-- A mistaken movement is voided while its period is open; a closed period never changes.
create function pos_private.void_cash_movement(p_id uuid, p_owner_slot smallint)
returns void
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := pos_private.require_staff();
  drawer smallint;
  movement pos_private.cash_movements%rowtype;
begin
  -- Waits for a closing in progress, so the period read next is the current one.
  lock table pos_private.cash_movements in row exclusive mode;
  drawer := pos_private.cash_drawer(p_owner_slot);
  select * into movement from pos_private.cash_movements where id = p_id for update;
  if not found or (drawer is not null and movement.owner_slot <> drawer) then
    raise exception 'No se encontró el movimiento.' using errcode = 'P1603';
  end if;
  if movement.voided_at is not null then
    return;
  end if;
  if movement.entry_number <= (pos_private.cash_period(drawer)->>'start_movement')::bigint then
    raise exception 'Ese movimiento ya quedó en un cierre.' using errcode = 'P1604';
  end if;
  update pos_private.cash_movements set voided_at = now(), voided_by = actor where id = p_id;
end;
$$;

create function pos_private.close_cash(
  p_request_id uuid, p_owner_slot smallint, p_expected_cents bigint, p_counted_cents bigint,
  p_bills jsonb, p_methods jsonb, p_left_cents bigint
)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := pos_private.require_staff();
  settings pos_private.cash_settings%rowtype;
  drawer smallint;
  period jsonb;
  saved pos_private.cash_sessions%rowtype;
  v_end_sale bigint;
  v_end_return bigint;
  v_end_movement bigint;
  v_figures jsonb;
  bill record;
  counted bigint := 0;
  method record;
begin
  if p_request_id is null or p_counted_cents is null or p_counted_cents not between 0 and 100000000000
    or p_left_cents is null or p_left_cents not between 0 and p_counted_cents or p_expected_cents is null then
    raise exception 'Revisá el conteo.' using errcode = '22023';
  end if;
  select * into saved from pos_private.cash_sessions where closed_by = actor and close_request_id = p_request_id;
  if found then
    if (saved.closed_owner_slot, saved.counted_cents, saved.left_cents) is distinct from (p_owner_slot, p_counted_cents, p_left_cents) then
      raise exception 'La solicitud identifica otro cierre.' using errcode = '23505';
    end if;
    return pos_private.cash_session_json(saved);
  end if;

  select * into settings from pos_private.cash_settings for update;
  drawer := pos_private.cash_drawer(p_owner_slot);
  -- Sales, returns and movements in progress finish first; new ones wait for the closing.
  lock table pos_private.sales, pos_private.sale_returns, pos_private.cash_movements in share mode;
  period := pos_private.cash_period(drawer);
  select coalesce(max(sale_number), 0) into v_end_sale from pos_private.sales;
  select coalesce(max(entry_number), 0) into v_end_return from pos_private.sale_returns;
  select coalesce(max(entry_number), 0) into v_end_movement from pos_private.cash_movements;
  v_figures := pos_private.cash_figures(drawer, period, v_end_sale, v_end_return, v_end_movement);
  if (v_figures->>'expected_cash_cents')::bigint <> p_expected_cents then
    raise exception 'Hubo movimientos nuevos en la caja. Revisá el cierre.' using errcode = 'P1605';
  end if;

  if settings.cash_count = 'bills' then
    if jsonb_typeof(p_bills) is distinct from 'object' then
      raise exception 'Contá los billetes.' using errcode = '22023';
    end if;
    for bill in select key, value from jsonb_each(p_bills) loop
      if jsonb_typeof(bill.value) <> 'number' or (bill.value #>> '{}')::numeric not between 0 and 100000000000
        or (bill.value #>> '{}')::numeric % 1 <> 0
        or (bill.key <> 'coins' and (bill.key !~ '^[0-9]{1,6}$' or bill.key::integer <> all (pos_private.cash_bill_values()))) then
        raise exception 'Revisá el conteo de billetes.' using errcode = '22023';
      end if;
      counted := counted + case when bill.key = 'coins' then (bill.value #>> '{}')::bigint
        else (bill.value #>> '{}')::bigint * bill.key::bigint * 100 end;
    end loop;
    if counted <> p_counted_cents then
      raise exception 'Revisá el conteo de billetes.' using errcode = '22023';
    end if;
  elsif p_bills is not null then
    raise exception 'Revisá el conteo.' using errcode = '22023';
  end if;

  if settings.check_methods then
    if jsonb_typeof(p_methods) is distinct from 'object' then
      raise exception 'Completá los demás medios de pago.' using errcode = '22023';
    end if;
    for method in select m->>'method' as name from jsonb_array_elements(v_figures->'methods') m where m->>'method' <> 'cash' loop
      if jsonb_typeof(p_methods->method.name) is distinct from 'number' or (p_methods->>method.name)::numeric < 0
        or (p_methods->>method.name)::numeric % 1 <> 0 then
        raise exception 'Completá los demás medios de pago.' using errcode = '22023';
      end if;
    end loop;
    if exists (select from jsonb_object_keys(p_methods) k
      where k not in (select m->>'method' from jsonb_array_elements(v_figures->'methods') m where m->>'method' <> 'cash')) then
      raise exception 'Revisá los demás medios de pago.' using errcode = '22023';
    end if;
  elsif p_methods is not null then
    raise exception 'Revisá el conteo.' using errcode = '22023';
  end if;

  if period->>'session_id' is null then
    insert into pos_private.cash_sessions (owner_slot, opened_at, opening_cents, carried_cents)
    values (drawer, (period->>'started_at')::timestamptz, (period->>'opening_cents')::bigint, (period->>'carried_cents')::bigint)
    returning * into saved;
  else
    select * into saved from pos_private.cash_sessions where id = (period->>'session_id')::uuid;
  end if;
  update pos_private.cash_sessions set
    closed_at = clock_timestamp(), closed_by = actor, closed_owner_slot = p_owner_slot, close_request_id = p_request_id,
    start_sale = (period->>'start_sale')::bigint, end_sale = v_end_sale,
    start_return = (period->>'start_return')::bigint, end_return = v_end_return,
    start_movement = (period->>'start_movement')::bigint, end_movement = v_end_movement,
    figures = v_figures, counted_cents = p_counted_cents, bills = p_bills, methods = p_methods,
    left_cents = p_left_cents, difference_cents = p_counted_cents - p_expected_cents
  where id = saved.id
  returning * into saved;
  return pos_private.cash_session_json(saved);
end;
$$;

create function pos_private.save_cash_settings(p_revision bigint, p_form jsonb)
returns jsonb
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  settings pos_private.cash_settings%rowtype;
  v_scope text := p_form->>'scope';
  v_movements text[];
  drawer smallint;
  period jsonb;
  figures jsonb;
begin
  perform pos_private.require_manager();
  if jsonb_typeof(p_form) is distinct from 'object' or p_form->>'mode' not in ('shift', 'daily')
    or v_scope not in ('shared', 'owner') or p_form->>'cash_count' not in ('total', 'bills')
    or jsonb_typeof(p_form->'check_methods') is distinct from 'boolean'
    or jsonb_typeof(p_form->'movements') is distinct from 'array' then
    raise exception 'Revisá la configuración.' using errcode = '22023';
  end if;
  select array_agg(distinct m order by m) into v_movements from jsonb_array_elements_text(p_form->'movements') m;
  v_movements := coalesce(v_movements, '{}');
  if not v_movements <@ array['withdrawal', 'supplier_payment', 'expense', 'income'] then
    raise exception 'Revisá la configuración.' using errcode = '22023';
  end if;

  select * into settings from pos_private.cash_settings for update;
  if settings.revision <> p_revision then
    raise exception 'La configuración cambió. Volvé a abrirla.' using errcode = 'P1606';
  end if;
  if v_scope <> settings.scope then
    lock table pos_private.sales, pos_private.sale_returns, pos_private.cash_movements in share mode;
    -- Every drawer of the current way of working has to be closed first.
    for drawer in select unnest(case when settings.scope = 'owner' then array[1, 2, 3]::smallint[] else array[null]::smallint[] end) loop
      period := pos_private.cash_period(drawer);
      figures := pos_private.cash_figures(drawer, period, null, null, null);
      if period->>'session_id' is not null or (figures->>'sales')::integer > 0 or jsonb_array_length(figures->'methods') > 0
        or figures->'movements' <> '{}'::jsonb then
        raise exception 'Cerrá la caja antes de cambiar esta opción.' using errcode = 'P1607';
      end if;
    end loop;
    update pos_private.cash_settings set scope_since = now(),
      since_sale = coalesce((select max(sale_number) from pos_private.sales), 0),
      since_return = coalesce((select max(entry_number) from pos_private.sale_returns), 0),
      since_movement = coalesce((select max(entry_number) from pos_private.cash_movements), 0);
  end if;
  update pos_private.cash_settings set mode = p_form->>'mode', scope = v_scope,
    movements = v_movements, cash_count = p_form->>'cash_count',
    check_methods = (p_form->>'check_methods')::boolean, revision = revision + 1, updated_by = actor, updated_at = now();
  return pos_private.cash_settings_json();
end;
$$;

create function public.pos_cash_status(p_owner_slot smallint)
returns jsonb language sql stable security invoker set search_path = ''
as $$ select pos_private.cash_status(p_owner_slot); $$;

create function public.pos_open_cash(p_request_id uuid, p_owner_slot smallint, p_opening_cents bigint)
returns jsonb language sql security invoker set search_path = ''
as $$ select pos_private.open_cash(p_request_id, p_owner_slot, p_opening_cents); $$;

create function public.pos_add_cash_movement(p_request_id uuid, p_owner_slot smallint, p_kind text, p_amount_cents bigint, p_note text)
returns jsonb language sql security invoker set search_path = ''
as $$ select pos_private.add_cash_movement(p_request_id, p_owner_slot, p_kind, p_amount_cents, p_note); $$;

create function public.pos_void_cash_movement(p_id uuid, p_owner_slot smallint)
returns void language sql security invoker set search_path = ''
as $$ select pos_private.void_cash_movement(p_id, p_owner_slot); $$;

create function public.pos_close_cash(
  p_request_id uuid, p_owner_slot smallint, p_expected_cents bigint, p_counted_cents bigint,
  p_bills jsonb, p_methods jsonb, p_left_cents bigint
)
returns jsonb language sql security invoker set search_path = ''
as $$ select pos_private.close_cash(p_request_id, p_owner_slot, p_expected_cents, p_counted_cents, p_bills, p_methods, p_left_cents); $$;

create function public.pos_save_cash_settings(p_revision bigint, p_form jsonb)
returns jsonb language sql security invoker set search_path = ''
as $$ select pos_private.save_cash_settings(p_revision, p_form); $$;

revoke all on function
  pos_private.require_staff(), pos_private.cash_bill_values(), pos_private.cash_drawer(smallint),
  pos_private.cash_period(smallint), pos_private.cash_figures(smallint, jsonb, bigint, bigint, bigint),
  pos_private.cash_session_json(pos_private.cash_sessions), pos_private.cash_settings_json(),
  pos_private.cash_status(smallint), pos_private.open_cash(uuid, smallint, bigint),
  pos_private.add_cash_movement(uuid, smallint, text, bigint, text), pos_private.void_cash_movement(uuid, smallint),
  pos_private.close_cash(uuid, smallint, bigint, bigint, jsonb, jsonb, bigint), pos_private.save_cash_settings(bigint, jsonb),
  public.pos_cash_status(smallint), public.pos_open_cash(uuid, smallint, bigint),
  public.pos_add_cash_movement(uuid, smallint, text, bigint, text), public.pos_void_cash_movement(uuid, smallint),
  public.pos_close_cash(uuid, smallint, bigint, bigint, jsonb, jsonb, bigint),
  public.pos_save_cash_settings(bigint, jsonb)
from public, anon, authenticated, service_role;
grant execute on function
  pos_private.cash_status(smallint), pos_private.open_cash(uuid, smallint, bigint),
  pos_private.add_cash_movement(uuid, smallint, text, bigint, text), pos_private.void_cash_movement(uuid, smallint),
  pos_private.close_cash(uuid, smallint, bigint, bigint, jsonb, jsonb, bigint), pos_private.save_cash_settings(bigint, jsonb),
  public.pos_cash_status(smallint), public.pos_open_cash(uuid, smallint, bigint),
  public.pos_add_cash_movement(uuid, smallint, text, bigint, text), public.pos_void_cash_movement(uuid, smallint),
  public.pos_close_cash(uuid, smallint, bigint, bigint, jsonb, jsonb, bigint),
  public.pos_save_cash_settings(bigint, jsonb)
to authenticated;
