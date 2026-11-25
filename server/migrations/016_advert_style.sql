-- Advert house style (master spec §19, owner's examples): a minimum experience that adverts state up front and the
-- application form checks, and an optional email address for applicants who send their CV by email.
alter table vacancies add column if not exists min_experience_years int check (min_experience_years between 1 and 40);
alter table vacancies add column if not exists apply_email text;
