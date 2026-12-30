import { randomInt, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync, type SQLInputValue, type SQLOutputValue } from 'node:sqlite';
import type {
  Coverage,
  Evidence,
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
/** Dependencies can change, so a result with nothing suspicious is only reused for a week. */
export const REUSE_FOR_MS = 7 * DAY;

export type Trigger = 'user' | 'preset' | 'admin';
export type User = {
  id: string;
  workosUserId: string;
  email: string;
  emailVerified: boolean;
  name: string | null;
};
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
export type ScanRequest = PackageDetails & {
  trigger: Trigger;
  userId: string | null;
  /** Skip saved results and test again. */
  fresh: boolean;
  /** New scans this user may start per day. Null means no limit. */
  dailyLimit: number | null;
};
export type RequestResult =
  | { kind: 'saved' | 'joined' | 'created'; scan: ScanSummary }
  | { kind: 'limit'; limit: number; retryAt: number };

export type FinishedScan = {
  installVerdict: Verdict;
  usageVerdict: Verdict;
  verdict: Verdict;
  score: number;
  summary: string;
  explanation: string | null;
  coverage: Coverage | null;
  notTested: string[];
};
export type NewStep = Omit<Step, 'id'>;
export type NewEvidence = Omit<Evidence, 'id' | 'phase'>;
export type PackageFilter = { query?: string; verdict?: Verdict; page: number; pageSize: number };
export type Page<T> = { items: T[]; total: number; page: number; pageSize: number };
export type AdminScan = ScanSummary & { trigger: Trigger; error: string | null; requestedBy: string[] };
export type UserScan = ScanSummary & { requestedAt: number };

type Row = Record<string, SQLOutputValue>;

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

  // --- Users -------------------------------------------------------------

  saveUser(user: Omit<User, 'id'>, now = Date.now()): User {
    this.#run(
      `INSERT INTO users (id, workos_user_id, email, email_verified, name, created_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT (workos_user_id) DO UPDATE SET
         email = excluded.email, email_verified = excluded.email_verified, name = excluded.name`,
      [randomUUID(), user.workosUserId, user.email.toLowerCase(), user.emailVerified ? 1 : 0, user.name, now],
    );
    const saved = this.findUser(user.workosUserId);
    if (!saved) throw new Error('The user could not be saved.');
    return saved;
  }

  findUser(workosUserId: string): User | null {
    const row = this.#get('SELECT * FROM users WHERE workos_user_id = ?', [workosUserId]);
    return row
      ? {
          id: text(row.id),
          workosUserId: text(row.workos_user_id),
          email: text(row.email),
          emailVerified: row.email_verified === 1,
          name: maybeText(row.name),
        }
      : null;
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
        if (saved) {
          this.#link(request.userId, saved.id, false, now);
          return { kind: 'saved', scan: saved };
        }
      }

      const active = this.#get(
        `SELECT * FROM scans WHERE package = ? AND version = ? AND rules_version = ? AND status IN ('queued', 'running')`,
        [request.package, request.version, this.#rulesVersion],
      );
      if (active) {
        const scan = toSummary(active);
        this.#link(request.userId, scan.id, false, now);
        return { kind: 'joined', scan };
      }

      if (request.userId && request.dailyLimit !== null) {
        const used = this.#all(
          `SELECT scans.created_at FROM user_scans JOIN scans ON scans.id = user_scans.scan_id
           WHERE user_id = ? AND started = 1 AND scans.created_at > ? ORDER BY scans.created_at`,
          [request.userId, now - DAY],
        );
        if (used.length >= request.dailyLimit) {
          const oldest = used[used.length - request.dailyLimit];
          return { kind: 'limit', limit: request.dailyLimit, retryAt: number(oldest?.created_at) + DAY };
        }
      }

      const id = newScanId();
      this.#run(
        `INSERT INTO scans (id, package, version, rules_version, status, trigger, demo, description, published_at,
           install_scripts, created_at)
         VALUES (?, ?, ?, ?, 'queued', ?, ?, ?, ?, ?, ?)`,
        [
          id,
          request.package,
          request.version,
          this.#rulesVersion,
          request.trigger,
          request.demo ? 1 : 0,
          request.description,
          request.publishedAt,
          JSON.stringify(request.installScripts),
          now,
        ],
      );
      this.#link(request.userId, id, true, now);
      return { kind: 'created', scan: this.#summary(id) };
    });
  }

  /** A saved result matches on package, exact version and rules version. Failed scans are never reused. */
  findReusable(name: string, version: string, now = Date.now()): ScanSummary | null {
    const row = this.#get(
      `SELECT * FROM scans
       WHERE package = ? AND version = ? AND rules_version = ? AND status = 'done'
         AND (verdict IN ('yellow', 'red') OR finished_at > ?)
       ORDER BY finished_at DESC LIMIT 1`,
      [name, version, this.#rulesVersion, now - REUSE_FOR_MS],
    );
    return row ? toSummary(row) : null;
  }

  /** When a visitor who is not signed in last started a live run of a preset. */
  lastPresetRun(): number | null {
    const row = this.#get(`SELECT max(created_at) AS at FROM scans WHERE trigger = 'preset'`);
    return maybeNumber(row?.at);
  }

  // --- Queue -------------------------------------------------------------

  /** Scans that were still waiting when the rules changed will be judged by the rules of today. */
  adoptWaiting(): void {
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
        `SELECT id FROM scans WHERE status = 'queued' ORDER BY created_at, rowid LIMIT 1`,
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
          `INSERT INTO events (scan_id, step_id, phase, type, target, process, blocked, points, note)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [scanId, e.stepId, phase, e.type, e.target, e.process, e.blocked ? 1 : 0, e.points, e.note],
        );
      }
    });
  }

  finishScan(id: string, result: FinishedScan, now = Date.now()): void {
    this.#run(
      `UPDATE scans SET status = 'done', stage = 'finished', install_verdict = ?, usage_verdict = ?, verdict = ?, score = ?,
         summary = ?, explanation = ?, coverage = ?, not_tested = ?, error = NULL, finished_at = ?
       WHERE id = ? AND status = 'running'`,
      [
        result.installVerdict,
        result.usageVerdict,
        result.verdict,
        result.score,
        result.summary,
        result.explanation,
        result.coverage ? JSON.stringify(result.coverage) : null,
        JSON.stringify(result.notTested),
        now,
        id,
      ],
    );
  }

  /** A failed scan keeps its evidence but never has a verdict. */
  failScan(id: string, error: string, now = Date.now()): void {
    this.#run(
      `UPDATE scans SET status = 'failed', stage = 'finished', verdict = NULL, install_verdict = NULL, usage_verdict = NULL,
         score = NULL, error = ?, finished_at = ?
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

  // --- Reading results ----------------------------------------------------

  /** Everything a public report shows. It never includes who asked for the scan. */
  report(id: string): ScanReport | null {
    const row = this.#get('SELECT * FROM scans WHERE id = ?', [id]);
    if (!row) return null;
    const ahead =
      row.status === 'queued'
        ? number(
            this.#get(`SELECT count(*) AS n FROM scans WHERE status = 'queued' AND created_at < ?`, [
              number(row.created_at),
            ])?.n,
          )
        : null;
    return {
      ...toSummary(row),
      stage: text(row.stage) as Stage,
      queuePosition: ahead,
      score: maybeNumber(row.score),
      explanation: maybeText(row.explanation),
      error: maybeText(row.error),
      coverage: row.coverage ? (JSON.parse(text(row.coverage)) as Coverage) : null,
      notTested: JSON.parse(text(row.not_tested)) as string[],
      description: maybeText(row.description),
      publishedAt: maybeNumber(row.published_at),
      installScripts: JSON.parse(text(row.install_scripts)) as string[],
      startedAt: maybeNumber(row.started_at),
      steps: this.#all('SELECT * FROM steps WHERE scan_id = ? ORDER BY id', [id]).map(toStep),
      evidence: this.#all('SELECT * FROM events WHERE scan_id = ? ORDER BY points DESC, id', [id]).map(
        toEvidence,
      ),
    };
  }

  /** The newest finished scan of one version. */
  latest(name: string, version: string): ScanSummary | null {
    const row = this.#get(
      `SELECT * FROM scans WHERE package = ? AND version = ? AND status = 'done' ORDER BY finished_at DESC LIMIT 1`,
      [name, version],
    );
    return row ? toSummary(row) : null;
  }

  /** The newest finished scan of any version. */
  latestOf(name: string): ScanSummary | null {
    const row = this.#get(
      `SELECT * FROM scans WHERE package = ? AND status = 'done' ORDER BY finished_at DESC LIMIT 1`,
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
        FROM scans WHERE status = 'done'
      ) WHERE ${where.join(' AND ')}`;
    const rows = this.#all(`SELECT * ${from} ORDER BY finished_at DESC LIMIT ? OFFSET ?`, [
      ...values,
      filter.pageSize,
      (filter.page - 1) * filter.pageSize,
    ]);
    const total = number(this.#get(`SELECT count(*) AS n ${from}`, values)?.n);
    return { items: rows.map(toSummary), total, page: filter.page, pageSize: filter.pageSize };
  }

  scansFor(userId: string, limit = 100): UserScan[] {
    return this.#all(
      `SELECT scans.*, user_scans.requested_at FROM user_scans JOIN scans ON scans.id = user_scans.scan_id
       WHERE user_scans.user_id = ? ORDER BY user_scans.requested_at DESC LIMIT ?`,
      [userId, limit],
    ).map((row) => ({ ...toSummary(row), requestedAt: number(row.requested_at) }));
  }

  /** New scans this user started in the last 24 hours. */
  startedToday(userId: string, now = Date.now()): number {
    return number(
      this.#get(
        `SELECT count(*) AS n FROM user_scans JOIN scans ON scans.id = user_scans.scan_id
         WHERE user_id = ? AND started = 1 AND scans.created_at > ?`,
        [userId, now - DAY],
      )?.n,
    );
  }

  /** For the admin page only: this is the one query that shows who asked for a scan. */
  adminScans(limit = 200): AdminScan[] {
    return this.#all(
      `SELECT scans.*, (
         SELECT json_group_array(users.email) FROM user_scans JOIN users ON users.id = user_scans.user_id
         WHERE user_scans.scan_id = scans.id
       ) AS emails
       FROM scans ORDER BY created_at DESC LIMIT ?`,
      [limit],
    ).map((row) => ({
      ...toSummary(row),
      trigger: text(row.trigger) as Trigger,
      error: maybeText(row.error),
      requestedBy: JSON.parse(text(row.emails)) as string[],
    }));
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

  #summary(id: string): ScanSummary {
    const row = this.#get('SELECT * FROM scans WHERE id = ?', [id]);
    if (!row) throw new Error(`Scan ${id} does not exist.`);
    return toSummary(row);
  }

  #link(userId: string | null, scanId: string, started: boolean, now: number): void {
    if (!userId) return;
    this.#run(
      `INSERT INTO user_scans (user_id, scan_id, requested_at, started) VALUES (?, ?, ?, ?)
       ON CONFLICT (user_id, scan_id) DO UPDATE SET requested_at = excluded.requested_at`,
      [userId, scanId, now, started ? 1 : 0],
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
    points: number(row.points),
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
