create table if not exists users (
  id bigserial primary key,
  username text not null,
  username_key text not null unique,
  email text not null,
  email_key text not null unique,
  password_hash text not null,
  balance bigint not null default 0 check (balance >= 0),
  spent bigint not null default 0,
  banned boolean not null default false,
  reseller_status text check (reseller_status in ('pending', 'approved', 'suspended', 'revoked')),
  reseller_applied_at timestamptz,
  created_at timestamptz not null default now()
);

create table if not exists reseller_log (
  id bigserial primary key,
  user_id bigint not null references users (id) on delete cascade,
  status text not null,
  created_at timestamptz not null default now()
);

create table if not exists products (
  id bigserial primary key,
  name text not null,
  game text not null,
  description text not null default '',
  img_data text,
  hot boolean not null default false,
  hidden boolean not null default false,
  in_drop boolean not null default false,
  status text not null default 'working' check (status in ('working', 'updating', 'down')),
  status_message text not null default '',
  status_eta text not null default '',
  sold integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists plans (
  id bigserial primary key,
  product_id bigint not null references products (id) on delete cascade,
  label text not null default '',
  price bigint not null check (price > 0),
  reseller_price bigint not null default 0 check (reseller_price >= 0),
  position integer not null default 0
);
create index if not exists plans_product_idx on plans (product_id);

create table if not exists stock_keys (
  id bigserial primary key,
  plan_id bigint not null references plans (id) on delete cascade,
  value text not null,
  created_at timestamptz not null default now(),
  unique (plan_id, value)
);

create table if not exists orders (
  id text primary key,
  user_id bigint references users (id) on delete set null,
  username text not null,
  product_id bigint references products (id) on delete set null,
  product_name text not null,
  game text not null default '',
  plan_label text not null default '',
  price bigint not null,
  paid bigint not null,
  customer_type text not null default 'customer',
  coupon text not null default '',
  key_value text not null,
  created_at timestamptz not null default now()
);
create index if not exists orders_user_idx on orders (user_id, created_at desc);
create index if not exists orders_recent_idx on orders (created_at desc);
create index if not exists orders_product_key_idx on orders (product_id, key_value);

create table if not exists topup_requests (
  id text primary key,
  user_id bigint not null references users (id) on delete cascade,
  username text not null,
  amount bigint not null check (amount > 0),
  screenshot text not null,
  status text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  created_at timestamptz not null default now(),
  decided_at timestamptz
);
create index if not exists topups_status_idx on topup_requests (status, created_at desc);

create table if not exists transactions (
  id bigserial primary key,
  user_id bigint not null references users (id) on delete cascade,
  title text not null,
  amount bigint not null,
  pending boolean not null default false,
  rejected boolean not null default false,
  topup_id text,
  created_at timestamptz not null default now()
);
create index if not exists transactions_user_idx on transactions (user_id, created_at desc);

create table if not exists coupons (
  code text primary key,
  type text not null check (type in ('percent', 'fixed')),
  value bigint not null check (value > 0),
  min_order bigint not null default 0,
  max_uses integer not null default 0,
  expires_at timestamptz,
  once_per_user boolean not null default true,
  scope bigint[] not null default '{}',
  active boolean not null default true,
  used integer not null default 0,
  created_at timestamptz not null default now()
);

create table if not exists coupon_uses (
  id bigserial primary key,
  code text not null references coupons (code) on delete cascade on update cascade,
  user_id bigint not null references users (id) on delete cascade,
  created_at timestamptz not null default now()
);
create index if not exists coupon_uses_idx on coupon_uses (code, user_id);

create table if not exists settings (
  key text primary key,
  value jsonb not null
);

alter table users enable row level security;
alter table reseller_log enable row level security;
alter table products enable row level security;
alter table plans enable row level security;
alter table stock_keys enable row level security;
alter table orders enable row level security;
alter table topup_requests enable row level security;
alter table transactions enable row level security;
alter table coupons enable row level security;
alter table coupon_uses enable row level security;
alter table settings enable row level security;
