-- The confidentiality undertaking each learner signs before their first lesson. Kept exactly as signed (the words,
-- the typed name and the drawn signature); never changed or deleted. A new version is signed as a new row.
create table confidentiality_acks (
  id serial primary key,
  learner_id int not null references learners(id),
  version text not null,
  text text not null,
  full_name text not null,
  signature_png bytea not null check (octet_length(signature_png) between 200 and 400000),
  signed_at timestamptz not null default now(),
  ip text,
  user_agent text,
  unique (learner_id, version)
);

create function confidentiality_acks_guard() returns trigger language plpgsql as $$
begin
  raise exception 'A signed confidentiality undertaking cannot be changed or deleted';
end $$;
create trigger confidentiality_acks_guard before update or delete on confidentiality_acks
  for each row execute function confidentiality_acks_guard();
