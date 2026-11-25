-- Elara keeps every chat (the owner, 25 Oct 2026: "there's memory and record of every chat, just as they have you do
-- it in Claude and ChatGPT. Each new chat has its own heading... and you can always go back to it."). Chats are no
-- longer cleared after 30 days or tied to the day they started; each gets a title (sealed, like the chat) and stays
-- until its owner deletes it.
alter table elara_conversations add column if not exists title_enc text;
create index if not exists elara_conversations_recent on elara_conversations(user_id, updated_at desc);
