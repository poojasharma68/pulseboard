/**
 * PulseBoard — load the generated JSON into Postgres.
 *
 *   npm run generate:data   # writes data/*.json
 *   npm run db:migrate      # creates the tables
 *   npm run db:seed         # <- this file
 *
 * ⚠️  The data being loaded is SYNTHETIC (see scripts/generate-data.js).
 *
 * Every INSERT below is parameterised — values travel as bind parameters
 * ($1, $2, …), never string-concatenated into SQL.
 *
 * Re-running is safe: `events` is truncated first, and `daily_summary` upserts
 * on its unique date constraint.
 */

const fs = require('node:fs');
const path = require('node:path');
const { Client } = require('pg');

loadEnv();

const DATA_DIR = path.join(__dirname, '..', 'data');

/** Rows per multi-row INSERT. Postgres caps a statement at 65535 bind params;
 *  1000 rows x 9 columns = 9000, comfortably under, and keeps memory flat. */
const BATCH_SIZE = 1000;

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

function readJson(name) {
  const full = path.join(DATA_DIR, name);
  if (!fs.existsSync(full)) {
    console.error(
      `Missing ${path.relative(process.cwd(), full)}.\n` +
        'Run `npm run generate:data` first.',
    );
    process.exit(1);
  }
  return JSON.parse(fs.readFileSync(full, 'utf8'));
}

/**
 * Builds `($1,$2,...),($10,$11,...)` placeholder groups for a multi-row INSERT.
 * Only the *shape* is built here — every actual value stays a bind parameter.
 */
function placeholders(rowCount, columnCount) {
  const groups = [];
  for (let r = 0; r < rowCount; r += 1) {
    const start = r * columnCount;
    const group = Array.from({ length: columnCount }, (_, c) => `$${start + c + 1}`);
    groups.push(`(${group.join(', ')})`);
  }
  return groups.join(', ');
}

async function seedEvents(client, events) {
  const COLUMNS = 9;

  // Fresh load — the generator is deterministic, so re-seeding reproduces the
  // same dataset rather than duplicating it.
  await client.query('TRUNCATE TABLE events');

  let inserted = 0;
  for (let offset = 0; offset < events.length; offset += BATCH_SIZE) {
    const batch = events.slice(offset, offset + BATCH_SIZE);

    const params = [];
    for (const e of batch) {
      params.push(
        e.eventId,
        e.userId,
        e.eventType,
        e.page,
        e.device,
        e.city,
        e.source,
        e.timestamp,
        e.durationSeconds,
      );
    }

    await client.query(
      `INSERT INTO events (
         event_id, user_id, event_type, page, device, city, source,
         event_timestamp, duration_seconds
       )
       VALUES ${placeholders(batch.length, COLUMNS)}
       ON CONFLICT (event_id) DO NOTHING`,
      params,
    );

    inserted += batch.length;
    process.stdout.write(`\r  events        ${inserted.toLocaleString()} / ${events.length.toLocaleString()}`);
  }
  process.stdout.write('\n');
  return inserted;
}

async function seedDailySummary(client, days) {
  const COLUMNS = 6;

  const params = [];
  for (const d of days) {
    params.push(
      d.date,
      d.pageViews,
      d.clicks,
      d.formSubmits,
      d.uniqueUsers,
      d.engagementRate,
    );
  }

  // Upsert so a re-seed refreshes the numbers instead of erroring on the
  // unique(date) constraint.
  await client.query(
    `INSERT INTO daily_summary (
       summary_date, page_views, clicks, form_submits, unique_users, engagement_rate
     )
     VALUES ${placeholders(days.length, COLUMNS)}
     ON CONFLICT (summary_date) DO UPDATE SET
       page_views      = EXCLUDED.page_views,
       clicks          = EXCLUDED.clicks,
       form_submits    = EXCLUDED.form_submits,
       unique_users    = EXCLUDED.unique_users,
       engagement_rate = EXCLUDED.engagement_rate`,
    params,
  );

  console.log(`  daily_summary ${days.length} / ${days.length}`);
  return days.length;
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

  const events = readJson('events.json');
  const dailySummary = readJson('daily_summary.json');

  console.log('PulseBoard — seeding Postgres with synthetic data…\n');

  const client = new Client({ connectionString, ssl: sslConfig(connectionString) });
  await client.connect();

  const startedAt = Date.now();

  try {
    await client.query('BEGIN');
    await seedEvents(client, events);
    await seedDailySummary(client, dailySummary);
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    await client.end();
  }

  const seconds = ((Date.now() - startedAt) / 1000).toFixed(1);
  console.log(`\nSeeded in ${seconds}s.`);
  console.log('Next: npm run dev  →  http://localhost:3000');
}

main().catch((err) => {
  console.error('\nSeed failed:', err.message);
  if (err.code === '42P01') {
    console.error('Table does not exist — run `npm run db:migrate` first.');
  }
  process.exit(1);
});
