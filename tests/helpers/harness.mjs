// Runs real route handlers against an in-memory PostgreSQL with a mocked Razorpay.
// Never touches a network, a real database or real credentials.
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { unaccent } from '@electric-sql/pglite/contrib/unaccent';
import * as esbuild from 'esbuild';
import crypto from 'node:crypto';
import { mkdtempSync, readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (p) => readFileSync(path.join(root, p), 'utf8');

export async function createHarness() {
  const pg = new PGlite({ extensions: { pgcrypto, pg_trgm, unaccent } });
  await pg.exec(read('scripts/test-database.mjs').match(/await pg\.exec\(`([\s\S]*?)`\);/)[1]);
  for (const f of readdirSync(path.join(root, 'supabase/migrations')).sort()) {
    await pg.exec(read(`supabase/migrations/${f}`));
  }

  const wrap = async (fn) => {
    try {
      return { data: await fn(), error: null };
    } catch (e) {
      return { data: null, error: { message: e.message, code: e.code } };
    }
  };
  // Every application query runs as service_role so missing grants fail the test.
  const asService = async (sql, params) => {
    await pg.exec('set role service_role');
    try {
      return await pg.query(sql, params);
    } finally {
      await pg.exec('reset role');
    }
  };

  class Query {
    constructor(table) { this.table = table; this.filters = []; this.op = 'select'; this.cols = '*'; this.sort = ''; }
    select(c) { this.cols = c; return this; }
    insert(v) { this.op = 'insert'; this.values = v; return this; }
    update(v) { this.op = 'update'; this.values = v; return this; }
    eq(k, v) { this.filters.push([k, '=', v]); return this; }
    gte(k, v) { this.filters.push([k, '>=', v]); return this; }
    lte(k, v) { this.filters.push([k, '<=', v]); return this; }
    in(k, v) { this.filters.push([k, 'in', v]); return this; }
    is(k) { this.filters.push([k, 'null']); return this; }
    not(k) { this.filters.push([k, 'notnull']); return this; }
    order(k) { this.sort = ` order by ${k} asc nulls first`; return this; }
    limit(n) { this.max = n; return this; }
    async run() {
      const p = [];
      const bind = (v) => `$${p.push(v)}`;
      let set = '';
      if (this.op === 'update') set = Object.entries(this.values).map(([k, v]) => `${k}=${bind(v)}`).join();
      const where = this.filters.map(([k, o, v]) => {
        if (o === 'null') return `${k} is null`;
        if (o === 'notnull') return `${k} is not null`;
        if (o === 'in') return `${k}::text in (${v.map(bind).join()})`;
        return `${k} ${o} ${bind(v)}`;
      });
      const w = where.length ? ` where ${where.join(' and ')}` : '';
      if (this.op === 'insert') {
        const keys = Object.keys(this.values);
        await asService(`insert into ${this.table}(${keys}) values(${keys.map((k) => bind(this.values[k]))})`, p);
        return [];
      }
      if (this.op === 'update') return (await asService(`update ${this.table} set ${set}${w} returning ${this.cols}`, p)).rows;
      return (await asService(`select ${this.cols} from ${this.table}${w}${this.sort}${this.max ? ` limit ${this.max}` : ''}`, p)).rows;
    }
    then(a, b) { return wrap(() => this.run()).then(a, b); }
    maybeSingle() { return wrap(async () => (await this.run())[0] ?? null); }
    single() { return this.maybeSingle(); }
  }

  const db = {
    from: (t) => new Query(t),
    rpc: (name, args = {}) =>
      wrap(async () => {
        const keys = Object.keys(args);
        const call = `${name}(${keys.map((k, i) => `${k}=>$${i + 1}`)})`;
        return (await asService(`select ${call} as r`, keys.map((k) => args[k]))).rows[0].r;
      }),
  };

  const state = { db, userId: null, after: [], razorpay: {} };
  globalThis.__harness = state;
  globalThis.fetch = async () => { throw new Error('Network access is blocked in tests.'); };
  Object.assign(process.env, {
    RAZORPAY_WEBHOOK_SECRET: 'mock_webhook_secret',
    NEXT_PUBLIC_RAZORPAY_KEY_ID: 'rzp_test_mock',
    RAZORPAY_KEY_SECRET: 'mock_key_secret',
  });

  const stubs = {
    'server-only': '',
    razorpay: `export default class { constructor() { return globalThis.__harness.razorpay; } }`,
    '@/lib/supabase/service': 'export const createServiceClient = () => globalThis.__harness.db;',
    '@/lib/supabase/server': `export const createClient = async () => ({
      auth: { getUser: async () => ({ data: { user: { id: globalThis.__harness.userId } } }) },
      from: (t) => globalThis.__harness.db.from(t) });`,
    'next/server': `export const NextResponse = { json: (b, i) => new Response(JSON.stringify(b), { status: i?.status ?? 200 }) };
      export const after = (fn) => globalThis.__harness.after.push(fn);`,
  };
  const out = mkdtempSync(path.join(tmpdir(), 'eifa-test-'));
  const load = async (entry) => {
    const outfile = path.join(out, `${crypto.randomUUID()}.mjs`);
    await esbuild.build({
      entryPoints: [path.join(root, entry)], bundle: true, platform: 'node', format: 'esm', outfile,
      tsconfig: path.join(root, 'tsconfig.json'), nodePaths: [path.join(root, 'node_modules')], logLevel: 'error',
      banner: { js: `import{createRequire}from'module';const require=createRequire(${JSON.stringify(path.join(root, 'x.js'))});` },
      plugins: [{
        name: 'stubs',
        setup(b) {
          b.onResolve({ filter: /^(server-only|razorpay|next\/server|@\/lib\/supabase\/(service|server))$/ }, (a) => ({ path: a.path, namespace: 'stub' }));
          b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ contents: stubs[a.path], loader: 'js' }));
        },
      }],
    });
    return import(pathToFileURL(outfile));
  };

  const rows = async (sql, params) => (await pg.query(sql, params)).rows;
  const addUser = async (role) => {
    const id = crypto.randomUUID();
    await pg.query('insert into auth.users(id,email) values($1,$2)', [id, `${id}@example.invalid`]);
    await pg.query(
      `insert into profiles(id,display_name,role,is_active) values($1,'t',$2,true)
       on conflict(id) do update set role=excluded.role`, [id, role]);
    return id;
  };
  state.userId = await addUser('customer');
  await addUser('admin');
  let n = 0;
  const addOrder = async (extra = {}) => {
    const o = {
      order_number: `T-${++n}`, user_id: state.userId, status: 'pending', payment_status: 'pending',
      payment_provider: 'razorpay', payment_provider_ref: `order_${n}`, subtotal: 1000, discount: 0,
      shipping_fee: 0, total: 1000, shipping_address: '{}',
      placed_at: new Date(Date.now() - 10 * 60 * 1000).toISOString(), ...extra,
    };
    const keys = Object.keys(o);
    const [row] = await rows(
      `insert into orders(${keys}) values(${keys.map((_, i) => `$${i + 1}`)}) returning *`, keys.map((k) => o[k]));
    return row;
  };

  return { pg, db, state, load, rows, addOrder };
}
