/**
 * PulseBoard — PostgreSQL connection pool.
 *
 * One shared `pg` Pool for the whole app. In dev, Next.js hot-reloads modules
 * on every edit; without the globalThis cache below you'd leak a new pool (and
 * its sockets) on each reload until Postgres refuses connections.
 */

import { Pool } from 'pg';

const connectionString = process.env.DATABASE_URL;

/**
 * Supabase (and most hosted Postgres) require TLS, but hand out certificates
 * signed by a CA that isn't in Node's default trust store, so strict
 * verification fails. Local Postgres normally has no TLS at all.
 *
 * Heuristic: enable relaxed SSL for anything that isn't localhost. Override
 * explicitly with PGSSLMODE=disable / PGSSLMODE=require.
 */
function resolveSsl(url) {
  const mode = process.env.PGSSLMODE;
  if (mode === 'disable') return false;
  if (mode === 'require' || mode === 'no-verify') {
    return { rejectUnauthorized: false };
  }

  const isLocal = /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url ?? '');
  return isLocal ? false : { rejectUnauthorized: false };
}

function createPool() {
  if (!connectionString) {
    throw new Error(
      'DATABASE_URL is not set. Copy .env.example to .env.local and add your ' +
        'Postgres connection string (see README.md → Setup).',
    );
  }

  // Serverless changes the maths on pool sizing. Locally there is one process,
  // so a pool of 8 is fine. On Vercel every concurrent lambda gets its OWN
  // pool, so `max: 8` across 20 warm instances would try to open 160 Postgres
  // connections and exhaust Supabase's limit. With the transaction pooler in
  // front (port 6543), each lambda only needs one connection — the pooler
  // multiplexes them server-side.
  const isServerless = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);

  const pool = new Pool({
    connectionString,
    ssl: resolveSsl(connectionString),
    max: Number(process.env.PGPOOL_MAX ?? (isServerless ? 1 : 8)),
    // Release idle sockets quickly in serverless: a frozen lambda holding a
    // connection open is a connection nobody else can use.
    idleTimeoutMillis: isServerless ? 10_000 : 30_000,
    connectionTimeoutMillis: 10_000,
    // Bound query time so a hung connection returns a 500 instead of hanging
    // until the platform's function timeout.
    statement_timeout: 15_000,
  });

  // A pool-level error (dropped backend, network blip) is emitted on the pool,
  // not on any single query. Without a listener Node treats it as unhandled and
  // takes the process down.
  pool.on('error', (err) => {
    console.error('[db] idle client error:', err.message);
  });

  return pool;
}

const globalForDb = globalThis;

/**
 * Resolve the shared pool, creating it on first use.
 *
 * Deliberately lazy rather than created at module load: `next build` imports
 * every route module to collect its config, and a top-level createPool() would
 * throw "DATABASE_URL is not set" and fail the build on any machine without a
 * database configured. Deferring to the first query means a missing env var
 * surfaces as a handled 500 at request time, where the API route can return a
 * useful setup message.
 *
 * The globalThis cache also survives Next's dev hot-reload, which would
 * otherwise leak a new pool (and its sockets) on every edit.
 */
function getPool() {
  if (!globalForDb.__pulseboardPool) {
    globalForDb.__pulseboardPool = createPool();
  }
  return globalForDb.__pulseboardPool;
}

/**
 * Run a parameterised query.
 *
 * @param {string} text  SQL with $1, $2, … placeholders. Never interpolate
 *                       user input into this string — pass it via `params`.
 * @param {unknown[]} params
 * @returns {Promise<import('pg').QueryResult>}
 */
export function query(text, params = []) {
  return getPool().query(text, params);
}

export { getPool };
