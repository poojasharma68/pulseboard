/**
 * PulseBoard — synthetic analytics data generator.
 *
 * ⚠️  EVERYTHING THIS SCRIPT PRODUCES IS FAKE.
 * It simulates web analytics for a fictional ed-tech platform using @faker-js/faker.
 * No real users, no real traffic, no real revenue. See README.md.
 *
 * Output:
 *   data/events.json         — one row per raw event
 *   data/daily_summary.json  — one row per calendar day (pre-aggregated)
 *   data/meta.json           — generation parameters, for the README / debugging
 *
 * Usage: npm run generate:data
 */

const fs = require('node:fs');
const path = require('node:path');
const { faker } = require('@faker-js/faker');

// Fixed seed => same dataset on every machine, every run. Makes the dashboard
// screenshots reproducible and lets you re-seed the DB without the numbers moving.
const SEED = 20260816;
faker.seed(SEED);

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const DAYS = 90;
const USER_COUNT = 150;

/** Sessions on day 0. Traffic grows toward TRAFFIC_GROWTH by the final day. */
const BASE_SESSIONS_PER_DAY = 48;
const TRAFFIC_GROWTH = 1.6;

const OUT_DIR = path.join(__dirname, '..', 'data');

/**
 * Pages, weighted by how much traffic each one realistically pulls.
 * `intent` drives which follow-up events are plausible on that page.
 */
const PAGES = [
  { path: '/', weight: 20, intent: 'browse' },
  { path: '/courses/mba', weight: 18, intent: 'course' },
  { path: '/courses/data-science', weight: 12, intent: 'course' },
  { path: '/courses/product-management', weight: 9, intent: 'course' },
  { path: '/courses/finance', weight: 6, intent: 'course' },
  { path: '/pricing', weight: 11, intent: 'convert' },
  { path: '/webinars', weight: 9, intent: 'video' },
  { path: '/apply', weight: 7, intent: 'convert' },
  { path: '/scholarships', weight: 4, intent: 'convert' },
  { path: '/faculty', weight: 2, intent: 'browse' },
  { path: '/blog/why-an-mba-in-2026', weight: 2, intent: 'browse' },
];

const DEVICES = [
  { value: 'mobile', weight: 58 },
  { value: 'desktop', weight: 34 },
  { value: 'tablet', weight: 8 },
];

const SOURCES = [
  { value: 'google', weight: 30 },
  { value: 'instagram', weight: 22 },
  { value: 'direct', weight: 18 },
  { value: 'linkedin', weight: 14 },
  { value: 'referral', weight: 9 },
  { value: 'email', weight: 7 },
];

const CITIES = [
  { value: 'Delhi', weight: 16 },
  { value: 'Mumbai', weight: 15 },
  { value: 'Bengaluru', weight: 14 },
  { value: 'Hyderabad', weight: 9 },
  { value: 'Pune', weight: 8 },
  { value: 'Gurugram', weight: 7 },
  { value: 'Chennai', weight: 6 },
  { value: 'Kolkata', weight: 5 },
  { value: 'Ahmedabad', weight: 4 },
  { value: 'Jaipur', weight: 4 },
  { value: 'Noida', weight: 3 },
  { value: 'Indore', weight: 3 },
  { value: 'Kochi', weight: 2 },
  { value: 'Chandigarh', weight: 2 },
  { value: 'Dubai', weight: 1 },
  { value: 'Singapore', weight: 1 },
];

/** Relative traffic by hour of day (0-23) — evening-heavy, as ed-tech tends to be. */
const HOUR_WEIGHTS = [
  2, 1, 1, 1, 1, 2, 4, 7, 11, 14, 16, 17,
  16, 14, 13, 14, 17, 22, 28, 32, 30, 22, 12, 5,
];

/** Sun..Sat multipliers — weekends dip for a B2C education audience. */
const DAY_OF_WEEK_FACTOR = [0.78, 1.06, 1.1, 1.08, 1.05, 0.95, 0.72];

// ---------------------------------------------------------------------------
// Weighted-pick helpers (all randomness routed through the seeded faker RNG)
// ---------------------------------------------------------------------------

function pickWeighted(items) {
  return faker.helpers.weightedArrayElement(
    items.map((item) => ({ value: item, weight: item.weight })),
  );
}

function pickWeightedValue(items) {
  return pickWeighted(items).value;
}

/** Uniform float in [min, max). */
function randFloat(min, max) {
  return faker.number.float({ min, max, fractionDigits: 4 });
}

function randInt(min, max) {
  return faker.number.int({ min, max });
}

/** Returns true with probability p. */
function chance(p) {
  return randFloat(0, 1) < p;
}

function pickHour() {
  return pickWeightedValue(
    HOUR_WEIGHTS.map((weight, hour) => ({ value: hour, weight })),
  );
}

function toDateKey(date) {
  return date.toISOString().slice(0, 10); // YYYY-MM-DD
}

// ---------------------------------------------------------------------------
// Users
// ---------------------------------------------------------------------------

/**
 * Users are sticky: each has a home city and preferred device, so the same
 * person doesn't teleport between Mumbai and Dubai on consecutive events.
 * `activity` makes a few users much heavier than the rest (a realistic long tail).
 */
function buildUsers() {
  return Array.from({ length: USER_COUNT }, () => ({
    userId: faker.string.uuid(),
    city: pickWeightedValue(CITIES),
    device: pickWeightedValue(DEVICES),
    // Favoured acquisition channel — a user usually, but not always, returns the same way.
    source: pickWeightedValue(SOURCES),
    activity: randFloat(0.3, 3.2),
  }));
}

// ---------------------------------------------------------------------------
// Sessions -> events
// ---------------------------------------------------------------------------

/**
 * Builds one browsing session: a short chain of page views with clicks,
 * video plays and (sometimes) a form submit hanging off them.
 */
function buildSession(user, dayStart, events) {
  const device = chance(0.85) ? user.device : pickWeightedValue(DEVICES);
  const source = chance(0.7) ? user.source : pickWeightedValue(SOURCES);
  const city = chance(0.95) ? user.city : pickWeightedValue(CITIES);

  // Session start time, jittered inside the chosen hour.
  let cursor = new Date(dayStart);
  cursor.setUTCHours(pickHour(), randInt(0, 59), randInt(0, 59), 0);

  // Mobile visitors bounce more; desktop visitors browse deeper.
  const depthCeiling = device === 'desktop' ? 5 : 3;
  const pageCount = randInt(1, depthCeiling);

  const push = (eventType, page, durationSeconds) => {
    events.push({
      eventId: faker.string.uuid(),
      userId: user.userId,
      eventType,
      page,
      device,
      city,
      source,
      timestamp: cursor.toISOString(),
      durationSeconds,
    });
    // Advance the clock so events within a session are ordered and spaced.
    cursor = new Date(cursor.getTime() + randInt(3, 90) * 1000);
  };

  for (let i = 0; i < pageCount; i += 1) {
    const page = pickWeighted(PAGES);

    // Every step in the session starts with the page view itself.
    push('page_view', page.path, randInt(5, 420));

    // Clicks: nav, CTAs, accordions. Most page views draw none; a few draw
    // several. Skewing toward zero keeps engagementRate in a believable band
    // instead of every page view spawning a burst of interactions.
    const clickCount = pickWeightedValue([
      { value: 0, weight: page.intent === 'browse' ? 62 : 48 },
      { value: 1, weight: 22 },
      { value: 2, weight: 11 },
      { value: 3, weight: 5 },
      { value: 4, weight: 2 },
    ]);
    for (let c = 0; c < clickCount; c += 1) {
      push('click', page.path, randInt(0, 6));
    }

    // Video plays concentrate on webinar and course pages.
    const videoOdds =
      page.intent === 'video' ? 0.62 : page.intent === 'course' ? 0.22 : 0.03;
    if (chance(videoOdds)) {
      push('video_play', page.path, randInt(25, 1800));
    }

    // Form submits only happen on conversion pages, and rarely — this is the
    // scarce event that makes the "total form submits" card meaningful.
    const formOdds = page.intent === 'convert' ? 0.17 : 0.01;
    if (chance(formOdds)) {
      push('form_submit', page.path, randInt(20, 240));
      break; // converted — session ends here
    }
  }
}

function generateEvents(users) {
  const events = [];

  // Day 0 is (today - 89), so the range covers exactly DAYS calendar days ending today.
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const firstDay = new Date(today);
  firstDay.setUTCDate(firstDay.getUTCDate() - (DAYS - 1));

  for (let dayIndex = 0; dayIndex < DAYS; dayIndex += 1) {
    const dayStart = new Date(firstDay);
    dayStart.setUTCDate(dayStart.getUTCDate() + dayIndex);

    // Linear growth across the window + weekday seasonality + daily noise.
    const growth = 1 + (TRAFFIC_GROWTH - 1) * (dayIndex / (DAYS - 1));
    const weekday = DAY_OF_WEEK_FACTOR[dayStart.getUTCDay()];
    const noise = randFloat(0.82, 1.18);

    // A single mid-window campaign spike, so the AI insight has a real anomaly
    // to find rather than smooth synthetic noise.
    const campaign = dayIndex >= 57 && dayIndex <= 60 ? randFloat(1.5, 1.9) : 1;

    const sessionCount = Math.max(
      1,
      Math.round(BASE_SESSIONS_PER_DAY * growth * weekday * noise * campaign),
    );

    for (let s = 0; s < sessionCount; s += 1) {
      // Weight user selection by their activity level -> realistic long tail.
      const user = faker.helpers.weightedArrayElement(
        users.map((u) => ({ value: u, weight: u.activity })),
      );
      buildSession(user, dayStart, events);
    }
  }

  events.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
  return events;
}

// ---------------------------------------------------------------------------
// Daily aggregation
// ---------------------------------------------------------------------------

/**
 * Rolls raw events up into one row per day.
 *
 * engagementRate = active interactions / all tracked events * 100, where an
 * "active interaction" is a click, video play or form submit (i.e. everything
 * that isn't a passive page view). Bounded 0-100 by construction, which is why
 * it fits NUMERIC(5,2) in the schema.
 *
 * This is a PulseBoard-specific definition, NOT the GA4 metric of the same
 * name — README.md spells that out. The identical formula is reimplemented in
 * SQL in lib/queries.js so filtered views agree with this table.
 */
function buildDailySummary(events) {
  const byDay = new Map();

  for (const event of events) {
    const date = event.timestamp.slice(0, 10);
    let row = byDay.get(date);
    if (!row) {
      row = {
        date,
        pageViews: 0,
        clicks: 0,
        formSubmits: 0,
        videoPlays: 0,
        totalEvents: 0,
        users: new Set(),
      };
      byDay.set(date, row);
    }

    if (event.eventType === 'page_view') row.pageViews += 1;
    else if (event.eventType === 'click') row.clicks += 1;
    else if (event.eventType === 'form_submit') row.formSubmits += 1;
    else if (event.eventType === 'video_play') row.videoPlays += 1;

    row.totalEvents += 1;
    row.users.add(event.userId);
  }

  return [...byDay.values()]
    .map((row) => {
      const interactions = row.clicks + row.videoPlays + row.formSubmits;
      const engagementRate =
        row.totalEvents === 0
          ? 0
          : Math.round((interactions / row.totalEvents) * 10000) / 100;

      return {
        date: row.date,
        pageViews: row.pageViews,
        clicks: row.clicks,
        formSubmits: row.formSubmits,
        uniqueUsers: row.users.size,
        engagementRate,
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function main() {
  console.log('PulseBoard — generating synthetic analytics data…\n');

  const users = buildUsers();
  const events = generateEvents(users);
  const dailySummary = buildDailySummary(events);

  fs.mkdirSync(OUT_DIR, { recursive: true });

  const meta = {
    generatedAt: new Date().toISOString(),
    seed: SEED,
    synthetic: true,
    note: 'All data is fabricated with @faker-js/faker. It does not describe any real website or real people.',
    days: DAYS,
    users: users.length,
    events: events.length,
    dateRange: {
      from: dailySummary[0].date,
      to: dailySummary[dailySummary.length - 1].date,
    },
  };

  fs.writeFileSync(path.join(OUT_DIR, 'events.json'), JSON.stringify(events));
  fs.writeFileSync(
    path.join(OUT_DIR, 'daily_summary.json'),
    JSON.stringify(dailySummary, null, 2),
  );
  fs.writeFileSync(
    path.join(OUT_DIR, 'meta.json'),
    JSON.stringify(meta, null, 2),
  );

  const totalPageViews = dailySummary.reduce((sum, d) => sum + d.pageViews, 0);
  const totalSubmits = dailySummary.reduce((sum, d) => sum + d.formSubmits, 0);

  console.log(`  users            ${meta.users}`);
  console.log(`  events           ${events.length.toLocaleString()}`);
  console.log(`  days             ${dailySummary.length}`);
  console.log(`  date range       ${meta.dateRange.from} → ${meta.dateRange.to}`);
  console.log(`  page views       ${totalPageViews.toLocaleString()}`);
  console.log(`  form submits     ${totalSubmits.toLocaleString()}`);
  console.log(`\nWrote data/events.json, data/daily_summary.json, data/meta.json`);
  console.log('Next: npm run db:migrate && npm run db:seed');
}

main();
