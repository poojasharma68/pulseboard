/**
 * PulseBoard — apply db/schema.sql to the database in DATABASE_URL.
 *
 * A tiny convenience wrapper so you don't need psql installed locally:
 *   npm run db:migrate
 *
 * schema.sql is idempotent (CREATE TABLE / INDEX ... IF NOT EXISTS), so this is
 * safe to run repeatedly.
 */

const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

loadEnv();

const SCHEMA_PATH = path.join(__dirname, 'schema.sql');

/** Load .env.local first (Next.js convention), then .env as a fallback. */
function loadEnv() {
  const root = path.join(__dirname, '..');
  for (const file of ['.env.local', '.env']) {
    const full = path.join(root, file);
    if (fs.existsSync(full)) {
      require('dotenv').config({ path: full });
    }
  }
}

function sslConfig(url) {
  const mode = process.env.PGSSLMODE;
  if (mode === 'disable') return false;
  if (mode === 'require' || mode === 'no-verify') return { rejectUnauthorized: false };
  return /@(localhost|127\.0\.0\.1|\[::1\])[:/]/.test(url) ? false : { rejectUnauthorized: false };
}

async function main() {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error(
      'DATABASE_URL is not set.\n' +
        'Copy .env.example to .env.local and paste your Postgres connection string.',
    );
    process.exit(1);
  }

  const sql = fs.readFileSync(SCHEMA_PATH, 'utf8');
  const client = new Client({ connectionString, ssl: sslConfig(connectionString) });

  console.log('PulseBoard — applying db/schema.sql…');
  await client.connect();

  try {
    await client.query(sql);

    const { rows } = await client.query(
      `SELECT table_name
         FROM information_schema.tables
        WHERE table_schema = 'public'
          AND table_name IN ('events', 'daily_summary')
        ORDER BY table_name`,
    );

    console.log(`  tables ready: ${rows.map((r) => r.table_name).join(', ') || '(none)'}`);
    console.log('\nSchema applied. Next: npm run db:seed');
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('\nMigration failed:', err.message);
  process.exit(1);
});
