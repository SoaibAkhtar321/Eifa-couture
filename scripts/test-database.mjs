// Isolated in-memory PostgreSQL, NEVER a remote or production database.
// Supabase auth and storage service schemas are fixture stubs, not live services.
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import { readFileSync,readdirSync } from 'node:fs';
const pg = new PGlite({extensions:{pgcrypto,pg_trgm,unaccent}});
await pg.exec(`
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth; create schema storage;
create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb default '{}',is_anonymous boolean default false,last_sign_in_at timestamptz,created_at timestamptz default now());
create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);
create table storage.objects(id uuid primary key default gen_random_uuid(),bucket_id text,name text);
alter table storage.objects enable row level security;
grant usage on schema auth,storage to anon,authenticated,service_role;
alter default privileges in schema public grant all on tables to anon,authenticated,service_role;
alter default privileges in schema public grant all on sequences to anon,authenticated,service_role;
`);
const root = new URL('../supabase/',import.meta.url);
for(const file of readdirSync(new URL('migrations/',root)).sort()) {
  try { await pg.exec(readFileSync(new URL('migrations/'+file,root),'utf8')); console.log('PASS',file); }
  catch(e) {console.error('MIGRATION FAILED',file,e.message, e.code); process.exit(1);}
}
try {await pg.exec(readFileSync(new URL('tests/launch_hardening.sql',root),'utf8')); console.log('PASS SQL fixture tests');}
catch(e){console.error('FIXTURE FAILED',e.message,e.code,e.where);process.exit(2);}
try {await pg.exec(readFileSync(new URL('tests/payment_reliability.sql',root),'utf8')); console.log('PASS payment reliability SQL tests');}
catch(e){console.error('PAYMENT RELIABILITY TEST FAILED',e.message,e.code,e.where);process.exit(3);}
await pg.close();
