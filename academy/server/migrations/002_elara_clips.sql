-- Elara's recorded lines (her HR voice, recorded once in HR and sent over the signed link).
-- A clip is used only while its `spoken` text matches the current line, so a reworded line asks for a new recording.
create table elara_clips (
  line_id text primary key check (line_id ~ '^[a-z0-9]+$'),
  spoken text not null,
  audio bytea not null check (octet_length(audio) between 1000 and 2000000),
  mime text not null default 'audio/mpeg',
  recorded_by text,
  recorded_at timestamptz not null default now()
);
