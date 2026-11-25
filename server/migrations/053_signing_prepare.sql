-- 052 (the owner, 10 Nov 2026: "some section i want candidates to choose and sign … as well as for me to select what i
-- want to fill in e.g. date, witness … before i send final contract either single or in bulk for signing"; asked, they
-- chose a witness per document, remembered box layouts that HR checks, and any PDF in the file).

-- Any PDF or Word file in a personnel file can go out to sign, not only HR's own contracts, forms and letters.
alter table signing_items drop constraint if exists signing_items_kind_check;
alter table signing_items add constraint signing_items_kind_check check (kind in ('contract', 'hrdoc', 'letter', 'file'));

-- Where HR placed the boxes on a kind of document (a contract template, an HR form, a letter template, one uploaded
-- file), so the next one starts with them there. Boxes only: what HR typed in is kept for plain text (a witness's
-- name), never a signature.
create table if not exists signing_layouts (
  key text primary key,
  boxes jsonb not null default '[]',
  updated_by int references users(id) on delete set null,
  updated_at timestamptz not null default now()
);
