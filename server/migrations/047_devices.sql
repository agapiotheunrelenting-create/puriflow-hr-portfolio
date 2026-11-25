-- Only registered devices (the owner, 4 November 2026, for Ops, HR and Expansion alike): a phone or computer HR has not
-- registered sees only "Sorry, you don't have access." until a one-time code from a Senior Manager is typed on it.
-- Candidates' test links and the careers pages are never locked. Only hashes are kept.
create table if not exists devices (
  id              serial primary key,
  token_hash      text not null unique,
  name            text not null default '',
  kind            text not null default '',
  via             text not null check (via in ('code', 'signed-in', 'rescue')),
  registered_by   int references users(id),
  registered_at   timestamptz not null default now(),
  last_seen_at    timestamptz not null default now(),
  removed_at      timestamptz,
  removed_by      int references users(id),
  removed_why     text
);

-- The same device's key on HR's other address (puriflow-hr.onrender.com and hr.puriflow.co.za are two sites to a
-- browser, each with its own cookie): set when a registered device is sent on to the new address.
alter table devices add column if not exists alt_token_hash text unique;

create table if not exists device_codes (
  id            serial primary key,
  code_hash     text not null unique,
  name          text not null,
  made_by       int not null references users(id),
  made_at       timestamptz not null default now(),
  expires_at    timestamptz not null,
  used_at       timestamptz,
  device_id     int references devices(id),
  cancelled_at  timestamptz
);

create table if not exists device_users (
  device_id  int not null references devices(id) on delete cascade,
  user_id    int not null references users(id) on delete cascade,
  last_at    timestamptz not null default now(),
  primary key (device_id, user_id)
);

alter table sessions add column if not exists device_id int references devices(id);
