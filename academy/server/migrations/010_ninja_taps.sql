-- Water Ninja: the tokens tapped in each wave of a play (wave → [option, ...]), so every tap is judged once.
alter table case_attempts add column if not exists taps jsonb not null default '{}';
