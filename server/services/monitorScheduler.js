import { generateDailyMonitor } from './dailyMonitor.js';
import {
  claimMonitorRun,
  completeMonitorRun,
  markMonitorRunError,
  MONITOR_LEASE_MS,
  MONITOR_MAX_DAILY_ATTEMPTS,
  MONITOR_RETRY_BACKOFF_MS,
} from './monitorScheduleStore.js';

const silentLogger = { info() {}, error() {} };

export async function runScheduledMonitor({
  userId = 'local',
  filename,
  now = new Date(),
  generateReport = generateDailyMonitor,
  logger = silentLogger,
  leaseMs = MONITOR_LEASE_MS,
  maxAttempts = MONITOR_MAX_DAILY_ATTEMPTS,
  retryBackoffMs = MONITOR_RETRY_BACKOFF_MS,
  completionNowProvider = () => now,
} = {}) {
  let claim;
  try {
    claim = claimMonitorRun({ userId, filename, now, leaseMs, maxAttempts });
  } catch (error) {
    logger.error('monitor.schedule.claim_failed', { message: String(error?.message || error) });
    return { status: 'error', error };
  }
  if (!claim) return { status: 'skipped' };

  try {
    const report = await generateReport({ forceRefresh: true, now });
    const completion = completeMonitorRun(report, {
      userId,
      filename,
      now: completionNowProvider(),
      leaseToken: claim.leaseToken,
      maxAttempts,
      retryBackoffMs,
    });
    const status = completion.retryScheduled ? 'retry_scheduled' : completion.exhausted ? 'exhausted' : 'completed';
    logger.info('monitor.schedule.' + status, {
      reportDate: report.reportDate,
      reportStatus: completion.report.status,
      attemptCount: completion.schedule.attemptCount,
      nextAttemptAt: completion.schedule.nextAttemptAt,
    });
    return { status, report: completion.report, schedule: completion.schedule };
  } catch (error) {
    let schedule = null;
    try {
      schedule = markMonitorRunError(error, {
        userId,
        filename,
        now: completionNowProvider(),
        leaseToken: claim.leaseToken,
        maxAttempts,
        retryBackoffMs,
      });
    } catch (finalizeError) {
      logger.error('monitor.schedule.finalize_failed', {
        message: String(finalizeError?.message || finalizeError),
        originalMessage: String(error?.message || error),
      });
    }
    logger.error('monitor.schedule.failed', {
      message: String(error?.message || error),
      nextAttemptAt: schedule?.nextAttemptAt || null,
    });
    return { status: 'error', error, schedule };
  }
}

export function startDailyMonitorScheduler({
  intervalMs = 60_000,
  initialDelayMs = 5_000,
  nowProvider = () => new Date(),
  logger = silentLogger,
  userId = 'local',
  filename,
  generateReport = generateDailyMonitor,
  leaseMs = MONITOR_LEASE_MS,
  maxAttempts = MONITOR_MAX_DAILY_ATTEMPTS,
  retryBackoffMs = MONITOR_RETRY_BACKOFF_MS,
} = {}) {
  const safeInterval = Math.max(10_000, Number(intervalMs) || 60_000);
  const safeInitialDelay = Math.max(0, Number(initialDelayMs) || 0);
  let stopped = false;
  let currentTask = null;

  function tick() {
    if (stopped || currentTask) return currentTask;
    currentTask = runScheduledMonitor({
      userId,
      filename,
      now: nowProvider(),
      generateReport,
      logger,
      leaseMs,
      maxAttempts,
      retryBackoffMs,
      completionNowProvider: nowProvider,
    }).catch((error) => {
      logger.error('monitor.schedule.tick_failed', { message: String(error?.message || error) });
      return { status: 'error', error };
    }).finally(() => {
      currentTask = null;
    });
    return currentTask;
  }

  const initialTimer = setTimeout(() => void tick(), safeInitialDelay);
  const intervalTimer = setInterval(() => void tick(), safeInterval);
  initialTimer.unref?.();
  intervalTimer.unref?.();

  return async function stopDailyMonitorScheduler() {
    stopped = true;
    clearTimeout(initialTimer);
    clearInterval(intervalTimer);
    const task = currentTask;
    if (task) await task;
  };
}