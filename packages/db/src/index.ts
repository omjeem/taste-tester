import { randomInt } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from 'node:sqlite';
import type {
  Comparison,
  Coverage,
  Evidence,
  PackageFacts,
  Phase,
  ScanReport,
  ScanStatus,
  ScanSummary,
  Stage,
  Step,
  Verdict,
} from '@taste/shared';
import { migrations } from './migrations.ts';

const DAY = 24 * 60 * 60 * 1000;
/** Dependencies can change, so a result with nothing unusual is only reused for a week. */
export const REUSE_FOR_MS = 7 * DAY;

/** Why a Sprite that is ready is not used here for now. */
const LENT = 'Lent to another computer.';

export type SpriteStatus = 'unprepared' | 'free' | 'busy' | 'broken';
export type SpriteRow = {
  name: string;
  status: SpriteStatus;
  cleanCheckpointId: string | null;
  scanId: string | null;
  lastError: string | null;
  updatedAt: number;
};

export type PackageDetails = {
  package: string;
  version: string;
  description: string | null;
  publishedAt: number | null;
  installScripts: string[];
  demo: boolean;
};
export type ScanLimits = {
  /** New scans in 24 hours. */
  perVisitor: number;
  perAddress: number;
  forEveryone: number;
  /** Scans of one visitor or one address that are not finished yet. */
  atOnce: number;
  /** Scans of everyone that wait for a test machine. */
  waiting: number;
};
export type Asker = {
  visitor: string;
  /** Null when the address is not known. */
  address: string | null;
  limits: ScanLimits;
};
export type ScanRequest = PackageDetails & {
  /** Skip saved results and test again. */
  fresh: boolean;
  /** Null for our own scripts, which have no limits. */
  by: Asker | null;
};
export type LimitName = 'visitor' | 'address' | 'everyone' | 'at_once' | 'waiting' | 'no_machine';
export type RequestResult =
  | { kind: 'saved' | 'joined' | 'created'; scan: ScanSummary }
  | { kind: 'limit'; which: LimitName; retryAt: number | null };

export type FinishedScan = {
  installVerdict: Verdict;
  usageVerdict: Verdict;
  verdict: Verdict;
  tags: string[];
  summary: string;
  explanation: string | null;
  coverage: Coverage | null;
  notTested: string[];
  /** An older version to compare with. Only used when there is a tag, because otherwise nothing can be new. */
  compareWith: string | null;
};
export type RaisedVerdicts = Pick<ScanSummary, 'verdict' | 'installVerdict' | 'usageVerdict' | 'summary'>;
export type NewStep = Omit<Step, 'id'>;
export type NewEvidence = Omit<Evidence, 'id' | 'phase'>;
export type PackageFilter = { query?: string; verdict?: Verdict; page: number; pageSize: number };
export type Page<T> = { items: T[]; total: number; page: number; pageSize: number };
export type VisitorScan = ScanSummary & { requestedAt: number };

type Row = Record<string, SQLOutputValue>;

/** Finished results from before there were tags are not shown any more. */
const SHOWN = `(status <> 'done' OR tags IS NOT NULL)`;
/** Lists do not mention a version that we only tested to compare it, unless a visitor asked for it too. */
const LISTED = `(compare_for IS NULL OR EXISTS (SELECT 1 FROM visitor_scans WHERE scan_id = scans.id))`;

export class Store {
  readonly #db: DatabaseSync;
  readonly #rulesVersion: number;

  constructor(path: string, rulesVersion: number) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
    this.#db = new DatabaseSync(path);
    this.#rulesVersion = rulesVersion;
    this.#db.exec(
      'PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;',
    );
    this.#migrate();
  }

  close(): void {
    this.#db.close();
  }

  healthy(): boolean {
    return this.#get('SELECT 1 AS ok')?.ok === 1;
  }

  // --- Asking for a scan -------------------------------------------------

  /**
   * Returns a saved result, joins a scan that is already waiting or running, or queues a new one.
   * It runs as one transaction, so two identical requests can never create two scans.
   */
  requestScan(request: ScanRequest, now = Date.now()): RequestResult {
    return this.#transaction(() => {
      if (!request.fresh) {
        const saved = this.findReusable(request.package, request.version, now);
        if (saved) return { kind: 'saved', scan: saved };
      }

      const active = this.#get(
        `SELECT * FROM scans WHERE package = ? AND version = ? AND rules_version = ? AND status IN ('queued', 'running')`,
        [request.package, request.version, this.#rulesVersion],
      );
      if (active) {
        const scan = toSummary(active);
        // Somebody wants to know about a version that we only meant to compare. Then it becomes an ordinary test.
        this.#run(`UPDATE scans SET compare_for = NULL WHERE id = ? AND status = 'queued'`, [scan.id]);
        this.#link(request.by, scan.id, false, now);
        return { kind: 'joined', scan };
      }

      const limit = request.by && this.#limit(request.by, now);
      if (limit) return limit;

      const id = this.#insert(request, null, now);
      this.#link(request.by, id, true, now);
      return { kind: 'created', scan: this.#summary(id) };
    });
  }

  /** A saved result matches on package, exact version and rules version. Failed scans are never reused. */
  findReusable(name: string, version: string, now = Date.now()): ScanSummary | null {
    const row = this.#get(
      `SELECT * FROM scans
       WHERE package = ? AND version = ? AND rules_version = ? AND status = 'done' AND compare_for IS NULL
         AND (verdict IN ('yellow', 'red') OR finished_at > ?)
       ORDER BY finished_at DESC, rowid DESC LIMIT 1`,
      [name, version, this.#rulesVersion, now - REUSE_FOR_MS],
    );
    return row ? toSummary(row) : null;
  }

  // --- Queue -------------------------------------------------------------

  /** Scans that were still waiting when the rules changed will be judged by the rules of today. */
  adoptWaiting(): void {
    // Two versions can only be compared when the same rules looked at both of them.
    this.#run(
      `UPDATE scans SET comparison = json_set(comparison, '$.state', 'failed')
       WHERE comparison ->> '$.state' = 'running' AND rules_version <> ?`,
      [this.#rulesVersion],
    );
    this.#run(
      `UPDATE OR IGNORE scans SET rules_version = ? WHERE status IN ('queued', 'running') AND rules_version <> ?`,
      [this.#rulesVersion, this.#rulesVersion],
    );
  }

  /** Takes the oldest waiting scan and a free test Sprite together, or nothing at all. */
  claimNext(now = Date.now()): { scan: ScanReport; sprite: SpriteRow } | null {
    return this.#transaction(() => {
      const sprite = this.#get(`SELECT * FROM sprites WHERE status = 'free' ORDER BY updated_at LIMIT 1`);
      const scan = this.#get(
        // Visitors come first. Older versions that we only compare can wait.
        `SELECT id FROM scans WHERE status = 'queued' ORDER BY compare_for IS NOT NULL, created_at, rowid LIMIT 1`,
      );
      if (!sprite || !scan) return null;
      const id = text(scan.id);
      const name = text(sprite.name);
      this.#run(
        `UPDATE scans SET status = 'running', stage = 'resetting', attempts = attempts + 1, started_at = ? WHERE id = ?`,
        [now, id],
      );
      this.#run(`UPDATE sprites SET status = 'busy', scan_id = ?, updated_at = ? WHERE name = ?`, [
        id,
        now,
        name,
      ]);
      const report = this.report(id);
      const row = this.sprite(name);
      if (!report || !row) throw new Error('The claimed scan disappeared.');
      return { scan: report, sprite: row };
    });
  }

  setStage(id: string, stage: Stage): void {
    this.#run(`UPDATE scans SET stage = ? WHERE id = ? AND status = 'running'`, [stage, id]);
  }

  addStep(scanId: string, step: NewStep): number {
    const result = this.#run(
      `INSERT INTO steps (scan_id, phase, tool, reason, script, exit_code, timed_out, duration_ms)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        scanId,
        step.phase,
        step.tool,
        step.reason,
        step.script,
        step.exitCode,
        step.timedOut ? 1 : 0,
        Math.round(step.durationMs),
      ],
    );
    return Number(result.lastInsertRowid);
  }

  /** Replaces the evidence of one phase. The rules look at the whole phase again after every step. */
  setEvidence(scanId: string, phase: Phase, items: NewEvidence[]): void {
    this.#transaction(() => {
      this.#run('DELETE FROM events WHERE scan_id = ? AND phase = ?', [scanId, phase]);
      for (const e of items) {
        this.#run(
          `INSERT INTO events (scan_id, step_id, phase, type, target, process, blocked, tag, note)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [scanId, e.stepId, phase, e.type, e.target, e.process, e.blocked ? 1 : 0, e.tag, e.note],
        );
      }
    });
  }

  finishScan(id: string, result: FinishedScan, now = Date.now()): void {
    const { compareWith: version, tags } = result;
    const compares: Comparison | null =
      version && tags.length > 0 ? { version, state: 'running', news: [], lines: [], only: null } : null;
    this.#run(
      `UPDATE scans SET status = 'done', stage = 'finished', install_verdict = ?, usage_verdict = ?, verdict = ?, tags = ?,
         summary = ?, explanation = ?, coverage = ?, not_tested = ?, comparison = ?, error = NULL, finished_at = ?
       WHERE id = ? AND status = 'running'`,
      [
        result.installVerdict,
        result.usageVerdict,
        result.verdict,
        JSON.stringify(result.tags),
        result.summary,
        result.explanation,
        result.coverage ? JSON.stringify(result.coverage) : null,
        JSON.stringify(result.notTested),
        compares ? JSON.stringify(compares) : null,
        now,
        id,
      ],
    );
  }

  /** A failed scan keeps its evidence but never has a verdict. */
  failScan(id: string, error: string, now = Date.now()): void {
    this.#run(
      `UPDATE scans SET status = 'failed', stage = 'finished', verdict = NULL, install_verdict = NULL, usage_verdict = NULL,
         tags = NULL, error = ?, finished_at = ?
       WHERE id = ? AND status IN ('queued', 'running')`,
      [error, now, id],
    );
  }

  /** Puts a scan back in the queue with nothing left over from the earlier attempt. */
  requeue(id: string): boolean {
    return this.#transaction(() => {
      const row = this.#get('SELECT * FROM scans WHERE id = ?', [id]);
      if (!row || row.status === 'queued' || row.status === 'done') return false;
      const other = this.#get(
        `SELECT id FROM scans WHERE package = ? AND version = ? AND rules_version = ? AND id <> ?
           AND status IN ('queued', 'running')`,
        [text(row.package), text(row.version), this.#rulesVersion, id],
      );
      if (other) return false;
      this.#run('DELETE FROM events WHERE scan_id = ?', [id]);
      this.#run('DELETE FROM steps WHERE scan_id = ?', [id]);
      this.#run(
        `UPDATE scans SET status = 'queued', stage = 'waiting', rules_version = ?, error = NULL, started_at = NULL,
           finished_at = NULL WHERE id = ?`,
        [this.#rulesVersion, id],
      );
      return true;
    });
  }

  runningOrQueued(): number {
    return number(this.#get(`SELECT count(*) AS n FROM scans WHERE status IN ('queued', 'running')`)?.n);
  }

  /** Scans that were running when the server stopped. */
  interrupted(): { id: string; attempts: number }[] {
    return this.#all(`SELECT id, attempts FROM scans WHERE status = 'running'`).map((row) => ({
      id: text(row.id),
      attempts: number(row.attempts),
    }));
  }

  // --- Comparing with an older version --------------------------------------

  /** Scans that wait to hear what this version did. Without a version: all that wait for anything. */
  waitingToCompare(older?: { package: string; version: string }): string[] {
    const only = older ? `AND package = ? AND comparison ->> '$.version' = ?` : '';
    return this.#all(
      `SELECT id FROM scans WHERE comparison ->> '$.state' = 'running' AND rules_version = ? ${only}`,
      older ? [this.#rulesVersion, older.package, older.version] : [this.#rulesVersion],
    ).map((row) => text(row.id));
  }

  /** The newest finished scan of a version by the rules of today, also one that no list shows. */
  resultOf(name: string, version: string): ScanReport | null {
    const row = this.#get(
      `SELECT id FROM scans WHERE package = ? AND version = ? AND rules_version = ? AND status = 'done' AND ${SHOWN}
       ORDER BY finished_at DESC, rowid DESC LIMIT 1`,
      [name, version, this.#rulesVersion],
    );
    return row ? this.report(text(row.id)) : null;
  }

  /** The scan of the older version that was started for this one. */
  comparisonScan(id: string): { id: string; status: ScanStatus } | null {
    const row = this.#get(
      'SELECT id, status FROM scans WHERE compare_for = ? ORDER BY created_at DESC, rowid DESC LIMIT 1',
      [id],
    );
    return row ? { id: text(row.id), status: text(row.status) as ScanStatus } : null;
  }

  /** Queues a scan of an older version. False when that version is being tested already, so wait for that one. */
  requestComparison(older: PackageDetails, id: string, now = Date.now()): boolean {
    return this.#transaction(() => {
      const active = this.#get(
        `SELECT 1 FROM scans WHERE package = ? AND version = ? AND rules_version = ? AND status IN ('queued', 'running')`,
        [older.package, older.version, this.#rulesVersion],
      );
      if (active) return false;
      this.#insert(older, id, now);
      return true;
    });
  }

  /** Saves what is new. That can raise the result, because a new install script is a reason to ask. */
  saveComparison(id: string, comparison: Comparison, raised: RaisedVerdicts): void {
    this.#run(
      `UPDATE scans SET comparison = ?, verdict = ?, install_verdict = ?, usage_verdict = ?, summary = ?
       WHERE id = ? AND status = 'done'`,
      [
        JSON.stringify(comparison),
        raised.verdict,
        raised.installVerdict,
        raised.usageVerdict,
        raised.summary,
        id,
      ],
    );
  }

  // --- Reading results ----------------------------------------------------

  /** Everything a public report shows. It never includes who asked for the scan. */
  report(id: string): ScanReport | null {
    const row = this.#get(`SELECT * FROM scans WHERE id = ? AND ${SHOWN}`, [id]);
    if (!row) return null;
    const ahead =
      row.status === 'queued'
        ? number(
            this.#get(
              `SELECT count(*) AS n FROM scans WHERE status = 'queued' AND compare_for IS NULL AND created_at < ?`,
              [number(row.created_at)],
            )?.n,
          )
        : null;
    const newer = row.compare_for
      ? this.#get('SELECT id, version FROM scans WHERE id = ?', [text(row.compare_for)])
      : null;
    return {
      ...toSummary(row),
      comparedFor: newer ? { id: text(newer.id), version: text(newer.version) } : null,
      stage: text(row.stage) as Stage,
      queuePosition: ahead,
      testMachines: row.status === 'queued' ? this.machines() : null,
      explanation: maybeText(row.explanation),
      error: maybeText(row.error),
      coverage: row.coverage ? (JSON.parse(text(row.coverage)) as Coverage) : null,
      notTested: JSON.parse(text(row.not_tested)) as string[],
      description: maybeText(row.description),
      publishedAt: maybeNumber(row.published_at),
      installScripts: JSON.parse(text(row.install_scripts)) as string[],
      startedAt: maybeNumber(row.started_at),
      steps: this.#all('SELECT * FROM steps WHERE scan_id = ? ORDER BY id', [id]).map(toStep),
      evidence: this.#all('SELECT * FROM events WHERE scan_id = ? ORDER BY id', [id]).map(toEvidence),
    };
  }

  /** The newest finished scan of one version, and one that a visitor asked for when there is a choice. */
  latest(name: string, version: string): ScanSummary | null {
    const row = this.#get(
      `SELECT * FROM scans WHERE package = ? AND version = ? AND status = 'done' AND ${SHOWN}
       ORDER BY compare_for IS NOT NULL, finished_at DESC, rowid DESC LIMIT 1`,
      [name, version],
    );
    return row ? toSummary(row) : null;
  }

  /** The newest finished scan of any version. */
  latestOf(name: string): ScanSummary | null {
    const row = this.#get(
      `SELECT * FROM scans WHERE package = ? AND status = 'done' AND ${SHOWN} AND ${LISTED}
       ORDER BY finished_at DESC, rowid DESC LIMIT 1`,
      [name],
    );
    return row ? toSummary(row) : null;
  }

  /** One row per package version: its newest finished scan. */
  packages(filter: PackageFilter): Page<ScanSummary> {
    const where = ['newest = 1'];
    const values: SQLInputValue[] = [];
    if (filter.query) {
      where.push(`package LIKE ? ESCAPE '\\'`);
      values.push(`%${filter.query.replace(/[\\%_]/g, '\\$&')}%`);
    }
    if (filter.verdict) {
      where.push('verdict = ?');
      values.push(filter.verdict);
    }
    const from = `FROM (
        SELECT *, row_number() OVER (PARTITION BY package, version ORDER BY finished_at DESC) AS newest
        FROM scans WHERE status = 'done' AND ${SHOWN} AND ${LISTED}
      ) WHERE ${where.join(' AND ')}`;
    const rows = this.#all(`SELECT * ${from} ORDER BY finished_at DESC LIMIT ? OFFSET ?`, [
      ...values,
      filter.pageSize,
      (filter.page - 1) * filter.pageSize,
    ]);
    const total = number(this.#get(`SELECT count(*) AS n ${from}`, values)?.n);
    return { items: rows.map(toSummary), total, page: filter.page, pageSize: filter.pageSize };
  }

  /** What one visitor asked for, newest first. */
  scansFor(visitor: string, most = 100): VisitorScan[] {
    return this.#all(
      `SELECT scans.*, visitor_scans.requested_at FROM visitor_scans JOIN scans ON scans.id = visitor_scans.scan_id
       WHERE visitor = ? AND ${SHOWN} ORDER BY visitor_scans.requested_at DESC LIMIT ?`,
      [visitor, most],
    ).map((row) => ({ ...toSummary(row), requestedAt: number(row.requested_at) }));
  }

  /** New scans this visitor started in the last 24 hours. */
  startedToday(visitor: string, now = Date.now()): number {
    return this.#started('visitor', visitor, now).length;
  }

  // --- What npm knows ------------------------------------------------------

  /** True when somebody asked for a test of this package before. */
  knows(name: string): boolean {
    return this.#get('SELECT 1 FROM scans WHERE package = ? LIMIT 1', [name]) !== undefined;
  }

  facts(name: string): (PackageFacts & { checkedAt: number }) | null {
    const row = this.#get('SELECT * FROM packages WHERE name = ?', [name]);
    if (!row) return null;
    return {
      weeklyDownloads: maybeNumber(row.weekly_downloads),
      firstPublishedAt: maybeNumber(row.first_published_at),
      checkedAt: number(row.checked_at),
    };
  }

  /** Saves what was found out. Something that is not known now does not erase what was known before. */
  saveFacts(name: string, facts: PackageFacts, checkedAt = 0): void {
    this.#run(
      `INSERT INTO packages (name, first_published_at, weekly_downloads, checked_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (name) DO UPDATE SET
         first_published_at = coalesce(excluded.first_published_at, first_published_at),
         weekly_downloads = coalesce(excluded.weekly_downloads, weekly_downloads),
         checked_at = max(excluded.checked_at, checked_at)`,
      [name, facts.firstPublishedAt, facts.weeklyDownloads, checkedAt],
    );
  }

  // --- Test Sprites -------------------------------------------------------

  /** Adds Sprites from the settings that the database does not know yet. */
  addSprites(names: string[], now = Date.now()): void {
    for (const name of names) {
      this.#run(
        `INSERT INTO sprites (name, status, updated_at) VALUES (?, 'unprepared', ?) ON CONFLICT DO NOTHING`,
        [name, now],
      );
    }
  }

  sprite(name: string): SpriteRow | null {
    const row = this.#get('SELECT * FROM sprites WHERE name = ?', [name]);
    return row ? toSprite(row) : null;
  }

  sprites(): SpriteRow[] {
    return this.#all('SELECT * FROM sprites ORDER BY name').map(toSprite);
  }

  /**
   * Lets another computer use a Sprite, because two servers must never use the same one. Null while it is in use here, so
   * ask again a little later. Asking twice is fine.
   */
  lend(name: string, now = Date.now()): string | null {
    this.#run(
      `UPDATE sprites SET status = 'unprepared', last_error = ?, updated_at = ?
       WHERE name = ? AND status = 'free' AND clean_checkpoint_id IS NOT NULL`,
      [LENT, now, name],
    );
    return this.isLent(name) ? (this.sprite(name)?.cleanCheckpointId ?? null) : null;
  }

  /** Every scan starts with a reset, so nothing that happened elsewhere can stay on it. */
  takeBack(name: string, now = Date.now()): boolean {
    if (!this.isLent(name)) return false;
    this.setSprite(name, 'free', null, now);
    return true;
  }

  isLent(name: string): boolean {
    return this.sprite(name)?.lastError === LENT;
  }

  /** Whether there is a test Sprite that will take a waiting scan sooner or later. */
  machines(): 'ready' | 'broken' | 'none' {
    const all = this.sprites().map((sprite) => sprite.status);
    if (all.some((status) => status === 'free' || status === 'busy')) return 'ready';
    return all.includes('broken') ? 'broken' : 'none';
  }

  setSprite(name: string, status: SpriteStatus, lastError: string | null = null, now = Date.now()): void {
    this.#run(
      `UPDATE sprites SET status = ?, last_error = ?, scan_id = CASE WHEN ? = 'busy' THEN scan_id ELSE NULL END,
         updated_at = ? WHERE name = ?`,
      [status, lastError, status, now, name],
    );
  }

  setCleanCheckpoint(name: string, checkpointId: string, now = Date.now()): void {
    this.addSprites([name], now);
    this.#run(
      `UPDATE sprites SET clean_checkpoint_id = ?, status = 'free', scan_id = NULL, last_error = NULL, updated_at = ?
       WHERE name = ?`,
      [checkpointId, now, name],
    );
  }

  // --- Internals ----------------------------------------------------------

  #insert(details: PackageDetails, compareFor: string | null, now: number): string {
    const id = newScanId();
    this.#run(
      `INSERT INTO scans (id, package, version, rules_version, status, demo, description, published_at,
         install_scripts, compare_for, created_at)
       VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?)`,
      [
        id,
        details.package,
        details.version,
        this.#rulesVersion,
        details.demo ? 1 : 0,
        details.description,
        details.publishedAt,
        JSON.stringify(details.installScripts),
        compareFor,
        now,
      ],
    );
    return id;
  }

  #summary(id: string): ScanSummary {
    const row = this.#get('SELECT * FROM scans WHERE id = ?', [id]);
    if (!row) throw new Error(`Scan ${id} does not exist.`);
    return toSummary(row);
  }

  /** The first limit that a new scan would break, or null when there is room. */
  #limit({ visitor, address, limits }: Asker, now: number): RequestResult | null {
    // Better to say so at once than to let somebody wait for nothing.
    if (this.machines() === 'none') return { kind: 'limit', which: 'no_machine', retryAt: null };
    const daily: [LimitName, number[], number][] = [
      ['visitor', this.#started('visitor', visitor, now), limits.perVisitor],
      ['address', address ? this.#started('address', address, now) : [], limits.perAddress],
      ['everyone', this.#started(null, null, now), limits.forEveryone],
    ];
    for (const [which, times, most] of daily) {
      // There is room again when the oldest scans of the last 24 hours no longer count.
      const oldest = times[times.length - most];
      if (times.length >= most) return { kind: 'limit', which, retryAt: (oldest ?? now) + DAY };
    }
    const unfinished = number(
      this.#get(
        `SELECT count(*) AS n FROM visitor_scans JOIN scans ON scans.id = visitor_scans.scan_id
         WHERE started = 1 AND status IN ('queued', 'running') AND (visitor = ? OR address = ?)`,
        [visitor, address],
      )?.n,
    );
    if (unfinished >= limits.atOnce) return { kind: 'limit', which: 'at_once', retryAt: null };
    const waiting = number(
      this.#get(`SELECT count(*) AS n FROM scans WHERE status = 'queued' AND compare_for IS NULL`)?.n,
    );
    return waiting >= limits.waiting ? { kind: 'limit', which: 'waiting', retryAt: null } : null;
  }

  /** When scans were started in the last 24 hours, oldest first: by one visitor, one address, or anyone. */
  #started(who: 'visitor' | 'address' | null, value: string | null, now: number): number[] {
    return this.#all(
      `SELECT requested_at FROM visitor_scans WHERE started = 1 AND requested_at > ? ${who ? `AND ${who} = ?` : ''}
       ORDER BY requested_at`,
      who ? [now - DAY, value] : [now - DAY],
    ).map((row) => number(row.requested_at));
  }

  #link(by: Asker | null, scanId: string, started: boolean, now: number): void {
    if (!by) return;
    this.#run(
      `INSERT INTO visitor_scans (visitor, scan_id, requested_at, started, address) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT DO NOTHING`,
      [by.visitor, scanId, now, started ? 1 : 0, by.address],
    );
  }

  #migrate(): void {
    const done = number(this.#get('PRAGMA user_version')?.user_version);
    if (done > migrations.length) {
      throw new Error('This database was created by a newer version of the app.');
    }
    for (let i = done; i < migrations.length; i++) {
      this.#transaction(() => {
        this.#db.exec(migrations[i] ?? '');
        this.#db.exec(`PRAGMA user_version = ${i + 1}`);
      });
    }
  }

  #transaction<T>(work: () => T): T {
    if (this.#db.isTransaction) return work();
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  #get(sql: string, values: SQLInputValue[] = []): Row | undefined {
    return this.#db.prepare(sql).get(...values) as Row | undefined;
  }

  #all(sql: string, values: SQLInputValue[] = []): Row[] {
    return this.#db.prepare(sql).all(...values) as Row[];
  }

  #run(sql: string, values: SQLInputValue[] = []) {
    return this.#db.prepare(sql).run(...values);
  }
}

function toSummary(row: Row): ScanSummary {
  return {
    id: text(row.id),
    package: text(row.package),
    version: text(row.version),
    status: text(row.status) as ScanStatus,
    verdict: maybeText(row.verdict) as Verdict | null,
    installVerdict: maybeText(row.install_verdict) as Verdict | null,
    usageVerdict: maybeText(row.usage_verdict) as Verdict | null,
    tags: row.tags ? (JSON.parse(text(row.tags)) as string[]) : [],
    comparison: row.comparison ? (JSON.parse(text(row.comparison)) as Comparison) : null,
    summary: maybeText(row.summary),
    demo: row.demo === 1,
    createdAt: number(row.created_at),
    finishedAt: maybeNumber(row.finished_at),
  };
}

function toStep(row: Row): Step {
  return {
    id: number(row.id),
    phase: text(row.phase) as Step['phase'],
    tool: text(row.tool) as Step['tool'],
    reason: text(row.reason),
    script: maybeText(row.script),
    exitCode: maybeNumber(row.exit_code),
    timedOut: row.timed_out === 1,
    durationMs: number(row.duration_ms),
  };
}

function toEvidence(row: Row): Evidence {
  return {
    id: number(row.id),
    stepId: maybeNumber(row.step_id),
    phase: text(row.phase) as Evidence['phase'],
    type: text(row.type) as Evidence['type'],
    target: text(row.target),
    process: text(row.process),
    blocked: row.blocked === 1,
    tag: maybeText(row.tag),
    note: text(row.note),
  };
}

function toSprite(row: Row): SpriteRow {
  return {
    name: text(row.name),
    status: text(row.status) as SpriteStatus,
    cleanCheckpointId: maybeText(row.clean_checkpoint_id),
    scanId: maybeText(row.scan_id),
    lastError: maybeText(row.last_error),
    updatedAt: number(row.updated_at),
  };
}

const text = (value: SQLOutputValue | undefined): string => String(value ?? '');
const maybeText = (value: SQLOutputValue | undefined): string | null =>
  value == null ? null : String(value);
const number = (value: SQLOutputValue | undefined): number => Number(value ?? 0);
const maybeNumber = (value: SQLOutputValue | undefined): number | null =>
  value == null ? null : Number(value);

/** Appears in public links, so it is random rather than counted. */
function newScanId(): string {
  const letters = '0123456789abcdefghijklmnopqrstuvwxyz';
  return Array.from({ length: 14 }, () => letters[randomInt(letters.length)]).join('');
}
