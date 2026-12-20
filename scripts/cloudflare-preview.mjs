// Local, read-only test data. Never contacts the production Supabase project.
import { createServer } from 'node:http';
import { readdirSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { previewRows } from './storefront-preview-fixture.mjs';

const mode = process.argv[2];
if (!['build', 'preview'].includes(mode)) {
  console.error('Usage: node scripts/cloudflare-preview.mjs build|preview');
  process.exit(1);
}

// OpenNext reads dotenv files independently of the child process env.
// Refuse to build in a checkout containing any real environment files.
const envFiles = readdirSync('.').filter((name) =>
  (/^\.env(?:\.|$)/.test(name) && name !== '.env.example') ||
  /^\.dev\.vars(?:\.|$)/.test(name));
if (envFiles.length) {
  console.error('Use a clean, separate local checkout without environment or secret files for this preview.');
  process.exit(1);
}

const mock = createServer((request, response) => {
  const headers = {
    'Content-Type': 'application/json',
    'Content-Range': '*/0',
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Allow-Methods': 'GET, HEAD, OPTIONS',
  };
  if (request.method === 'OPTIONS') {
    response.writeHead(204, headers).end();
  } else if (!['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(405, headers).end();
  } else {
    const { total, rows } = previewRows(new URL(request.url, 'http://127.0.0.1'));
    headers['Content-Range'] = rows.length ? `0-${rows.length - 1}/${total}` : '*/0';
    const single = request.headers.accept?.includes('application/vnd.pgrst.object+json');
    if (single && rows.length !== 1) {
      response.writeHead(406, headers).end(JSON.stringify({
        code: 'PGRST116', message: 'Expected one row in the local preview fixture',
        details: 'The result did not contain exactly one row', hint: null,
      }));
    } else {
      response.writeHead(200, headers).end(JSON.stringify(single ? rows[0] : rows));
    }
  }
});

await new Promise((resolve, reject) => {
  mock.once('error', reject);
  mock.listen(54321, '127.0.0.1', resolve);
});

const env = {
  ...process.env,
  NEXT_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321',
  NEXT_PUBLIC_SUPABASE_ANON_KEY: 'storefront-preview-placeholder',
  NEXT_PUBLIC_SITE_URL: 'https://eifacouture.com',
  NEXT_TELEMETRY_DISABLED: '1',
  CLOUDFLARE_LOAD_DEV_VARS_FROM_DOT_ENV: 'false',
  CLOUDFLARE_INCLUDE_PROCESS_ENV: 'false',
};
// Override any existing values, including values in Next's .env files.
for (const key of [
  'SUPABASE_SERVICE_ROLE_KEY', 'NEXT_PUBLIC_RAZORPAY_KEY_ID',
  'RAZORPAY_KEY_SECRET', 'RAZORPAY_WEBHOOK_SECRET',
  'NOTIFICATION_WEBHOOK_SECRET', 'RESEND_API_KEY',
  'UPSTASH_REDIS_REST_URL', 'UPSTASH_REDIS_REST_TOKEN',
  'NEXT_PUBLIC_TURNSTILE_SITE_KEY', 'ADMIN_ALERT_EMAIL',
  'EMAIL_FROM', 'EMAIL_REPLY_TO',
]) env[key] = '';

const command = mode === 'build'
  ? ['node_modules/@opennextjs/cloudflare/dist/cli/index.js', 'build']
  : ['node_modules/wrangler/bin/wrangler.js', 'dev', '--local', '--ip', '127.0.0.1', '--port', '8787'];
const child = spawn(process.execPath, command, { env, stdio: 'inherit' });
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, () => child.kill(signal));
}
child.once('error', (error) => {
  console.error(error);
  mock.close();
  process.exitCode = 1;
});
child.once('exit', (code) => {
  mock.close();
  process.exitCode = code ?? 1;
});
