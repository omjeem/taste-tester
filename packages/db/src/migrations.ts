/** Each entry runs once, in order. Never edit one that has been released: add a new one instead. */
export const migrations: string[] = [
  `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    workos_user_id TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL,
    email_verified INTEGER NOT NULL DEFAULT 0,
    name TEXT,
    created_at INTEGER NOT NULL
  ) STRICT;

  CREATE TABLE scans (
    id TEXT PRIMARY KEY,
    package TEXT NOT NULL,
    version TEXT NOT NULL,
    rules_version INTEGER NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'done', 'failed')),
    stage TEXT NOT NULL DEFAULT 'waiting',
    trigger TEXT NOT NULL CHECK (trigger IN ('user', 'preset', 'admin')),
    demo INTEGER NOT NULL DEFAULT 0,
    install_verdict TEXT,
    usage_verdict TEXT,
    verdict TEXT,
    score INTEGER,
    summary TEXT,
    explanation TEXT,
    coverage TEXT,
    not_tested TEXT NOT NULL DEFAULT '[]',
    description TEXT,
    published_at INTEGER,
    install_scripts TEXT NOT NULL DEFAULT '[]',
    error TEXT,
    created_at INTEGER NOT NULL,
    started_at INTEGER,
    finished_at INTEGER,
    -- A failed or unfinished scan can never carry a verdict.
    CHECK (status = 'done' OR verdict IS NULL)
  ) STRICT;

  -- Two requests for the same version at the same time can only ever create one scan.
  CREATE UNIQUE INDEX scans_one_active ON scans (package, version, rules_version)
    WHERE status IN ('queued', 'running');
  CREATE INDEX scans_by_package ON scans (package, version, finished_at);
  CREATE INDEX scans_by_status ON scans (status, created_at);

  CREATE TABLE steps (
    id INTEGER PRIMARY KEY,
    scan_id TEXT NOT NULL REFERENCES scans (id) ON DELETE CASCADE,
    phase TEXT NOT NULL CHECK (phase IN ('install', 'usage')),
    tool TEXT NOT NULL,
    reason TEXT NOT NULL,
    script TEXT,
    exit_code INTEGER,
    timed_out INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX steps_by_scan ON steps (scan_id, id);

  CREATE TABLE events (
    id INTEGER PRIMARY KEY,
    scan_id TEXT NOT NULL REFERENCES scans (id) ON DELETE CASCADE,
    step_id INTEGER REFERENCES steps (id) ON DELETE CASCADE,
    phase TEXT NOT NULL CHECK (phase IN ('install', 'usage')),
    type TEXT NOT NULL,
    target TEXT NOT NULL,
    process TEXT NOT NULL,
    blocked INTEGER NOT NULL DEFAULT 0,
    points INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL
  ) STRICT;
  CREATE INDEX events_by_scan ON events (scan_id, id);

  CREATE TABLE user_scans (
    user_id TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
    scan_id TEXT NOT NULL REFERENCES scans (id) ON DELETE CASCADE,
    requested_at INTEGER NOT NULL,
    -- 1 when this request started a new scan, which counts towards the daily limit.
    started INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, scan_id)
  ) STRICT;
  CREATE INDEX user_scans_by_time ON user_scans (user_id, requested_at);

  CREATE TABLE sprites (
    name TEXT PRIMARY KEY,
    status TEXT NOT NULL CHECK (status IN ('unprepared', 'free', 'busy', 'broken')),
    clean_checkpoint_id TEXT,
    scan_id TEXT REFERENCES scans (id) ON DELETE SET NULL,
    last_error TEXT,
    updated_at INTEGER NOT NULL
  ) STRICT;
  `,
  `
  -- How often a scan was started, so one that keeps bringing the server down is not tried forever.
  ALTER TABLE scans ADD COLUMN attempts INTEGER NOT NULL DEFAULT 0;
  `,
  `
  -- There are no accounts any more. A visitor is a random number in a cookie, and only its hash is kept.
  DROP TABLE user_scans;
  DROP TABLE users;
  ALTER TABLE scans DROP COLUMN trigger;

  CREATE TABLE visitor_scans (
    visitor TEXT NOT NULL,
    scan_id TEXT NOT NULL REFERENCES scans (id) ON DELETE CASCADE,
    requested_at INTEGER NOT NULL,
    -- 1 when this request started a new scan, which counts towards the limits.
    started INTEGER NOT NULL DEFAULT 0,
    -- A scrambled network address. It cannot be turned back into the real one.
    address TEXT,
    PRIMARY KEY (visitor, scan_id)
  ) STRICT;
  CREATE INDEX visitor_scans_by_time ON visitor_scans (requested_at) WHERE started = 1;
  `,
  `
  -- A result says what a package does in tags, instead of counting points. Older results have no tags. They are kept,
  -- but not shown any more until somebody tests that version again.
  ALTER TABLE scans DROP COLUMN score;
  ALTER TABLE scans ADD COLUMN tags TEXT;
  ALTER TABLE events DROP COLUMN points;
  ALTER TABLE events ADD COLUMN tag TEXT;

  -- What npm knows about a package, so it does not have to be asked every time.
  CREATE TABLE packages (
    name TEXT PRIMARY KEY,
    first_published_at INTEGER,
    weekly_downloads INTEGER,
    -- When npm was last asked for the downloads.
    checked_at INTEGER NOT NULL DEFAULT 0
  ) STRICT;
  `,
  `
  -- What is new compared with an older version, as JSON.
  ALTER TABLE scans ADD COLUMN comparison TEXT;
  -- For a scan that we started ourselves, only to compare an older version with this newer one.
  ALTER TABLE scans ADD COLUMN compare_for TEXT;
  CREATE INDEX scans_by_comparison ON scans (compare_for) WHERE compare_for IS NOT NULL;
  `,
];
