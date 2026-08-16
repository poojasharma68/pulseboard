-- PulseBoard — database schema
--
-- All data loaded into these tables is SYNTHETIC, generated with @faker-js/faker.
-- See README.md. Nothing here describes a real website or real people.
--
-- Target: PostgreSQL 13+ (gen_random_uuid() is built in from 13 onward).
-- Apply with:  npm run db:migrate      (or: psql "$DATABASE_URL" -f db/schema.sql)
--
-- This file is idempotent — safe to run repeatedly.

-- ---------------------------------------------------------------------------
-- events — one row per raw tracked interaction
-- ---------------------------------------------------------------------------
--
-- Naming note: the spec calls this field `timestamp`, but `timestamp` is a type
-- name in Postgres and makes some expressions ambiguous to the parser
-- (`SELECT timestamp FROM ...`). The column is `event_timestamp` and every query
-- aliases it back to "timestamp", so the JSON the API returns matches the spec.
-- Same reasoning for daily_summary.summary_date -> "date".

CREATE TABLE IF NOT EXISTS events (
    event_id          UUID         PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id           UUID         NOT NULL,
    event_type        TEXT         NOT NULL
                                   CHECK (event_type IN ('page_view', 'click', 'video_play', 'form_submit')),
    page              TEXT         NOT NULL,
    device            TEXT         NOT NULL
                                   CHECK (device IN ('desktop', 'mobile', 'tablet')),
    city              TEXT         NOT NULL,
    source            TEXT         NOT NULL
                                   CHECK (source IN ('google', 'direct', 'instagram', 'linkedin', 'referral', 'email')),
    event_timestamp   TIMESTAMPTZ  NOT NULL,
    duration_seconds  INTEGER      NOT NULL DEFAULT 0 CHECK (duration_seconds >= 0)
);

-- Required by the spec: timestamp and event_type.
CREATE INDEX IF NOT EXISTS idx_events_timestamp  ON events (event_timestamp);
CREATE INDEX IF NOT EXISTS idx_events_event_type ON events (event_type);

-- Supporting indexes for the dashboard's actual access patterns. Every
-- /api/events query filters on a date range first, then narrows by dimension,
-- so these are leading-column-on-timestamp composites.
CREATE INDEX IF NOT EXISTS idx_events_ts_device ON events (event_timestamp, device);
CREATE INDEX IF NOT EXISTS idx_events_ts_source ON events (event_timestamp, source);
CREATE INDEX IF NOT EXISTS idx_events_ts_city   ON events (event_timestamp, city);

-- Top-pages query: GROUP BY page over page_view rows inside a date window.
CREATE INDEX IF NOT EXISTS idx_events_page_ts   ON events (page, event_timestamp);

-- Unique-user counts.
CREATE INDEX IF NOT EXISTS idx_events_user_id   ON events (user_id);


-- ---------------------------------------------------------------------------
-- daily_summary — pre-aggregated, one row per calendar day
-- ---------------------------------------------------------------------------
--
-- This is the fast path for the unfiltered dashboard view: reading 90 rows
-- beats scanning ~25k events. As soon as a device/city/source filter is
-- applied the API falls back to aggregating `events` directly, because this
-- table has no dimension columns to slice on.
--
-- engagement_rate is (clicks + video plays + form submits) / all events * 100.
-- Bounded 0-100 by construction, hence NUMERIC(5,2). It is a PulseBoard-defined
-- metric, not the GA4 metric of the same name — see README.md.

CREATE TABLE IF NOT EXISTS daily_summary (
    summary_date     DATE          NOT NULL,
    page_views       INTEGER       NOT NULL DEFAULT 0 CHECK (page_views    >= 0),
    clicks           INTEGER       NOT NULL DEFAULT 0 CHECK (clicks        >= 0),
    form_submits     INTEGER       NOT NULL DEFAULT 0 CHECK (form_submits  >= 0),
    unique_users     INTEGER       NOT NULL DEFAULT 0 CHECK (unique_users  >= 0),
    engagement_rate  NUMERIC(5, 2) NOT NULL DEFAULT 0
                                   CHECK (engagement_rate >= 0 AND engagement_rate <= 100),

    -- Required by the spec: one row per day, so re-seeding can UPSERT cleanly.
    CONSTRAINT daily_summary_date_key UNIQUE (summary_date)
);

CREATE INDEX IF NOT EXISTS idx_daily_summary_date ON daily_summary (summary_date);
