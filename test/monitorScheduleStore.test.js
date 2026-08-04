import test, { after } from 'node:test';
import assert from 'node:assert/strict';
import { rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { closeDatabase } from '../server/data/database.js';
import { runScheduledMonitor, startDailyMonitorScheduler } from '../server/services/monitorScheduler.js';
import {
  claimMonitorRun,
  completeMonitorRun,
  getDailyMonitorReport,
  getMonitorSchedule,
  isMonitorScheduleDue,
  listDailyMonitorReports,
  markMonitorRunError,
  saveMonitorSchedule,
  storeDailyMonitorReport,
} from '../server/services/monitorScheduleStore.js';

const files = new Set();

function databaseFile(label) {
  const filename = path.join(os.tmpdir(), 'fund-monitor-' + label + '-' + process.pid + '-' + Date.now() + '.sqlite');
  files.add(filename);
  return filename;
}

function makeReport(reportDate, generatedAt, status = 'ready', marker = status) {
  return { reportDate, generatedAt, status, marker, policies: { items: [] }, markdown: '# ' + marker };
}

after(() => {
  closeDatabase();
  for (const filename of files) {
    for (const suffix of ['', '-shm', '-wal']) rmSync(filename + suffix, { force: true });
  }
});

test('legacy monitor schedule tables are migrated in place', () => {
  const filename = databaseFile('migration');
  closeDatabase();
  const legacy = new DatabaseSync(filename);
  legacy.exec([
    'CREATE TABLE monitor_schedule (',
    'user_id TEXT PRIMARY KEY, enabled INTEGER NOT NULL DEFAULT 1, run_time TEXT NOT NULL,',
    'weekdays_only INTEGER NOT NULL DEFAULT 1, last_run_date TEXT, last_started_at TEXT,',
    'last_completed_at TEXT, last_status TEXT, last_error TEXT, updated_at TEXT NOT NULL);',
    "INSERT INTO monitor_schedule (user_id, enabled, run_time, weekdays_only, last_status, updated_at) VALUES ('local', 1, '08:00', 1, 'never', '2026-08-04T00:00:00.000Z');",
  ].join(' '));
  legacy.close();

  const migrated = getMonitorSchedule({ filename });
  assert.equal(migrated.attemptCount, 0);
  assert.equal(migrated.nextAttemptAt, null);
  assert.equal(migrated.leaseExpiresAt, null);
  const claim = claimMonitorRun({ filename, now: new Date('2026-08-04T01:00:00Z') });
  assert.equal(claim.attemptCount, 1);
  assert.ok(claim.leaseToken);
});
test('schedule uses Shanghai weekdays and a recoverable lease', () => {
  const filename = databaseFile('lease');
  closeDatabase();
  const initial = getMonitorSchedule({ filename });
  assert.equal(initial.enabled, true);
  assert.equal(initial.runTime, '08:30');
  assert.equal(initial.attemptCount, 0);
  assert.equal(initial.nextAttemptAt, null);
  assert.equal(initial.leaseExpiresAt, null);
  assert.equal('leaseToken' in initial, false);
  assert.equal(isMonitorScheduleDue(initial, new Date('2026-08-04T00:31:00Z')), true);
  assert.equal(isMonitorScheduleDue(initial, new Date('2026-08-08T01:00:00Z')), false);
  assert.throws(() => saveMonitorSchedule({ runTime: '25:00' }, { filename }), /HH:mm/);

  const configured = saveMonitorSchedule({ enabled: true, runTime: '09:15', weekdaysOnly: true }, { filename });
  assert.equal(isMonitorScheduleDue(configured, new Date('2026-08-04T01:14:00Z')), false);
  const first = claimMonitorRun({ filename, now: new Date('2026-08-04T01:16:00Z'), leaseMs: 1_000 });
  assert.equal(first.lastStatus, 'running');
  assert.equal(first.lastRunDate, null);
  assert.equal(first.attemptCount, 1);
  assert.ok(first.leaseToken);
  assert.equal(claimMonitorRun({ filename, now: new Date('2026-08-04T01:16:00.500Z'), leaseMs: 1_000 }), null);

  const recovered = claimMonitorRun({ filename, now: new Date('2026-08-04T01:16:01.001Z'), leaseMs: 1_000 });
  assert.equal(recovered.attemptCount, 2);
  assert.notEqual(recovered.leaseToken, first.leaseToken);
  assert.match(recovered.lastError, /lease expired/i);
  assert.throws(
    () => completeMonitorRun(makeReport('2026-08-04', '2026-08-04T01:16:01.002Z'), {
      filename,
      now: new Date('2026-08-04T01:16:01.002Z'),
      leaseToken: first.leaseToken,
    }),
    /lease is no longer active/,
  );
  completeMonitorRun(makeReport('2026-08-04', '2026-08-04T01:16:01.003Z'), {
    filename,
    now: new Date('2026-08-04T01:16:01.003Z'),
    leaseToken: recovered.leaseToken,
  });
  assert.equal(getMonitorSchedule({ filename }).lastStatus, 'ready');
});

test('manual history storage never consumes or completes the automatic schedule', () => {
  const filename = databaseFile('manual');
  closeDatabase();
  saveMonitorSchedule({ enabled: true, runTime: '09:00', weekdaysOnly: true }, {
    filename,
    now: new Date('2026-08-04T01:00:00Z'),
  });
  storeDailyMonitorReport(makeReport('2026-08-04', '2026-08-04T01:10:00.000Z', 'ready', 'manual'), {
    filename,
    now: new Date('2026-08-04T01:10:00Z'),
  });
  const untouched = getMonitorSchedule({ filename });
  assert.equal(untouched.lastRunDate, null);
  assert.equal(untouched.lastStatus, 'never');
  assert.equal(untouched.attemptCount, 0);

  const claim = claimMonitorRun({ filename, now: new Date('2026-08-04T01:11:00Z') });
  assert.ok(claim);
  storeDailyMonitorReport(makeReport('2026-08-04', '2026-08-04T01:12:00.000Z', 'ready', 'manual-newer'), {
    filename,
    now: new Date('2026-08-04T01:12:00Z'),
  });
  const stillRunning = getMonitorSchedule({ filename });
  assert.equal(stillRunning.lastStatus, 'running');
  assert.equal(stillRunning.attemptCount, 1);
  assert.equal(stillRunning.lastRunDate, null);
  assert.equal(stillRunning.leaseExpiresAt, claim.leaseExpiresAt);
  assert.equal('leaseToken' in stillRunning, false);
});

test('report UPSERT is monotonic and protects ready reports from degradation', () => {
  const filename = databaseFile('upsert');
  closeDatabase();
  const partial = makeReport('2026-08-04', '2026-08-04T01:20:00.000Z', 'partial', 'partial-newer');
  storeDailyMonitorReport(partial, { filename, now: new Date('2026-08-04T01:20:00Z') });
  storeDailyMonitorReport(makeReport('2026-08-04', '2026-08-04T01:19:00.000Z', 'ready', 'older-ready'), {
    filename,
    now: new Date('2026-08-04T01:21:00Z'),
  });
  assert.equal(getDailyMonitorReport('2026-08-04', { filename }).marker, 'partial-newer');

  storeDailyMonitorReport(makeReport('2026-08-04', '2026-08-04T01:22:00.000Z', 'ready', 'ready'), {
    filename,
    now: new Date('2026-08-04T01:22:00Z'),
  });
  storeDailyMonitorReport(makeReport('2026-08-04', '2026-08-04T01:23:00.000Z', 'unavailable', 'degraded'), {
    filename,
    now: new Date('2026-08-04T01:23:00Z'),
  });
  const retained = getDailyMonitorReport('2026-08-04', { filename });
  assert.equal(retained.status, 'ready');
  assert.equal(retained.marker, 'ready');
  assert.equal(retained.generatedAt, '2026-08-04T01:22:00.000Z');
  assert.equal(listDailyMonitorReports({ filename })[0].status, 'ready');
});

test('storage rejects impossible calendar dates and invalid generated timestamps', () => {
  const filename = databaseFile('dates');
  closeDatabase();
  assert.throws(
    () => storeDailyMonitorReport(makeReport('2026-02-30', '2026-02-28T01:00:00.000Z'), { filename }),
    /valid calendar date/,
  );
  assert.throws(
    () => storeDailyMonitorReport(makeReport('2026-02-28-extra', '2026-02-28T01:00:00.000Z'), { filename }),
    /YYYY-MM-DD/,
  );
  assert.throws(
    () => storeDailyMonitorReport(makeReport('2026-02-28', 'not-a-timestamp'), { filename }),
    /generatedAt must be a valid date/,
  );
  assert.throws(() => getDailyMonitorReport('2026-02-30', { filename }), /valid calendar date/);
});

test('scheduler retries unavailable, partial, and errors with bounded backoff', async () => {
  const filename = databaseFile('retry');
  closeDatabase();
  saveMonitorSchedule({ enabled: true, runTime: '08:00', weekdaysOnly: true }, { filename });
  let calls = 0;
  const generateReport = async ({ now }) => {
    calls += 1;
    if (calls === 3) throw new Error('upstream failed');
    const status = calls === 1 ? 'unavailable' : calls === 2 ? 'partial' : 'ready';
    return makeReport('2026-08-05', now.toISOString(), status, 'attempt-' + calls);
  };

  const first = await runScheduledMonitor({
    filename,
    now: new Date('2026-08-05T01:00:00Z'),
    generateReport,
  });
  assert.equal(first.status, 'retry_scheduled');
  assert.equal(first.schedule.attemptCount, 1);
  assert.equal(first.schedule.nextAttemptAt, '2026-08-05T01:05:00.000Z');
  assert.equal(first.schedule.lastRunDate, null);

  const early = await runScheduledMonitor({
    filename,
    now: new Date('2026-08-05T01:04:59Z'),
    generateReport,
  });
  assert.equal(early.status, 'skipped');
  assert.equal(calls, 1);

  const second = await runScheduledMonitor({
    filename,
    now: new Date('2026-08-05T01:05:00Z'),
    generateReport,
  });
  assert.equal(second.status, 'retry_scheduled');
  assert.equal(second.schedule.attemptCount, 2);
  assert.equal(second.schedule.nextAttemptAt, '2026-08-05T01:20:00.000Z');

  const third = await runScheduledMonitor({
    filename,
    now: new Date('2026-08-05T01:20:00Z'),
    generateReport,
  });
  assert.equal(third.status, 'error');
  assert.equal(third.schedule.attemptCount, 3);
  assert.equal(third.schedule.nextAttemptAt, '2026-08-05T02:05:00.000Z');

  const fourth = await runScheduledMonitor({
    filename,
    now: new Date('2026-08-05T02:05:00Z'),
    generateReport,
  });
  assert.equal(fourth.status, 'completed');
  assert.equal(fourth.schedule.attemptCount, 4);
  assert.equal(fourth.schedule.lastRunDate, '2026-08-05');
  assert.equal(fourth.schedule.lastStatus, 'ready');
  assert.equal(fourth.schedule.nextAttemptAt, null);
  assert.equal(calls, 4);

  const duplicate = await runScheduledMonitor({
    filename,
    now: new Date('2026-08-05T03:00:00Z'),
    generateReport,
  });
  assert.equal(duplicate.status, 'skipped');
  assert.equal(calls, 4);
});

test('scheduler stops after the bounded daily retry limit', async () => {
  const filename = databaseFile('exhausted');
  closeDatabase();
  saveMonitorSchedule({ enabled: true, runTime: '08:00', weekdaysOnly: true }, { filename });
  let calls = 0;
  const generateReport = async ({ now }) => {
    calls += 1;
    return makeReport('2026-08-06', now.toISOString(), 'unavailable', 'attempt-' + calls);
  };
  const options = { filename, generateReport, maxAttempts: 2, retryBackoffMs: [1_000] };
  const first = await runScheduledMonitor({ ...options, now: new Date('2026-08-06T01:00:00Z') });
  assert.equal(first.status, 'retry_scheduled');
  const second = await runScheduledMonitor({ ...options, now: new Date('2026-08-06T01:00:01Z') });
  assert.equal(second.status, 'exhausted');
  assert.equal(second.schedule.lastRunDate, '2026-08-06');
  assert.equal(second.schedule.nextAttemptAt, null);
  assert.match(second.schedule.lastError, /after 2 attempts/);
  const third = await runScheduledMonitor({ ...options, now: new Date('2026-08-06T02:00:00Z') });
  assert.equal(third.status, 'skipped');
  assert.equal(calls, 2);
});

test('markMonitorRunError schedules retry only for the active lease', () => {
  const filename = databaseFile('errors');
  closeDatabase();
  saveMonitorSchedule({ runTime: '08:00' }, { filename });
  const claim = claimMonitorRun({ filename, now: new Date('2026-08-07T01:00:00Z') });
  assert.throws(
    () => markMonitorRunError(new Error('wrong owner'), { filename, now: new Date('2026-08-07T01:01:00Z') }),
    /active monitor lease requires/,
  );
  const failed = markMonitorRunError(new Error('network unavailable'), {
    filename,
    now: new Date('2026-08-07T01:01:00Z'),
    leaseToken: claim.leaseToken,
  });
  assert.equal(failed.lastStatus, 'error');
  assert.match(failed.lastError, /retry scheduled/);
  assert.equal(failed.nextAttemptAt, '2026-08-07T01:06:00.000Z');
});

test('scheduler shutdown waits for an in-flight monitor task', async () => {
  const filename = databaseFile('shutdown');
  closeDatabase();
  saveMonitorSchedule({ runTime: '08:00' }, { filename });

  let announceStarted;
  const started = new Promise((resolve) => { announceStarted = resolve; });
  let releaseReport;
  const gate = new Promise((resolve) => { releaseReport = resolve; });
  const fixedNow = new Date('2026-08-10T01:00:00Z');
  const stop = startDailyMonitorScheduler({
    filename,
    initialDelayMs: 1,
    intervalMs: 10_000,
    nowProvider: () => fixedNow,
    generateReport: async () => {
      announceStarted();
      return gate;
    },
  });

  await started;
  let stopped = false;
  const stopPromise = stop().then(() => { stopped = true; });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(stopped, false);
  releaseReport(makeReport('2026-08-10', fixedNow.toISOString(), 'ready', 'shutdown'));
  await stopPromise;
  assert.equal(stopped, true);
  assert.equal(getMonitorSchedule({ filename }).lastStatus, 'ready');
});