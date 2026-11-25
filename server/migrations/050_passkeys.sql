-- Passkeys (the owner, 7 Nov 2026: "add passkey so I don't have to always type the authorization code"): a Senior
-- Manager's fingerprint, face or device PIN stands in for the authorisation code (password resets, Senior Manager and
-- Director changes). Adding one needs the code once. Only the passkey's public key is kept; it works on the address it
-- was made on (rp_id), as browsers require.
create table if not exists passkeys (
  id             serial primary key,
  user_id        int not null references users(id) on delete cascade,
  credential_id  text not null unique,
  public_key     bytea not null,
  counter        bigint not null default 0,
  transports     text[] not null default '{}',
  rp_id          text not null,
  name           text not null default '',
  created_at     timestamptz not null default now(),
  last_used_at   timestamptz
);
create index if not exists passkeys_user on passkeys (user_id);
