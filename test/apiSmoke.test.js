import test from 'node:test';
import assert from 'node:assert/strict';
import { rm } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

const databasePath = path.join(os.tmpdir(), `fund-research-api-${process.pid}.sqlite`);
process.env.FUND_RESEARCH_DB = databasePath;
const { createApp } = await import('../server/app.js');
const { closeDatabase } = await import('../server/data/database.js');

function request(server, route, options = {}) {
  const address = server.address();
  return fetch(`http://127.0.0.1:${address.port}${route}`, options);
}

function assertNoStore(response) {
  assert.equal(response.headers.get('cache-control'), 'no-store');
}

test('HTTP API exposes secure persistence, backup, reminder, and performance routes', async () => {
  let manualMonitorCalls = 0;
  const manualReport = {
    reportDate: '2026-08-04',
    generatedAt: '2026-08-04T01:00:00.000Z',
    status: 'ready',
    markdown: '# manual monitor',
  };
  const server = http.createServer(createApp({
    apiOptions: {
      generateMonitor: async ({ forceRefresh }) => {
        manualMonitorCalls += 1;
        assert.equal(forceRefresh, true);
        return manualReport;
      },
    },
  }));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const health = await request(server, '/api/health');
    assert.equal(health.status, 200);
    assert.equal(health.headers.get('x-frame-options'), 'DENY');
    assert.match(health.headers.get('content-security-policy'), /frame-ancestors/);
    const sources = await request(server, '/api/data/sources');
    assert.equal((await sources.json()).data.sources.length, 3);

    const unauthorizedState = await request(server, '/api/portfolio/state');
    assert.equal(unauthorizedState.status, 401);
    assert.equal((await unauthorizedState.json()).error.code, 'SESSION_REQUIRED');

    const unauthorizedSchedule = await request(server, '/api/monitor/schedule');
    assert.equal(unauthorizedSchedule.status, 401);

    const session = await request(server, '/api/session');
    assert.equal(session.status, 200);
    assertNoStore(session);
    const token = (await session.json()).data.token;
    const authHeaders = { 'content-type': 'application/json', 'x-fund-research-token': token };
    const tokenHeaders = { 'x-fund-research-token': token };
    const initialSchedule = await request(server, '/api/monitor/schedule', { headers: tokenHeaders });
    assert.equal(initialSchedule.status, 200);
    assertNoStore(initialSchedule);
    assert.equal((await initialSchedule.json()).data.enabled, true);
    const configuredSchedule = await request(server, '/api/monitor/schedule', {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({ enabled: false, runTime: '09:05', weekdaysOnly: true }),
    });
    assert.equal(configuredSchedule.status, 200);
    assertNoStore(configuredSchedule);
    assert.equal((await configuredSchedule.json()).data.runTime, '09:05');
    const scheduleBeforeManual = await request(server, '/api/monitor/schedule', { headers: tokenHeaders });
    const beforeManual = (await scheduleBeforeManual.json()).data;
    assert.equal('leaseToken' in beforeManual, false);
    assert.equal(beforeManual.attemptCount, 0);
    const manualMonitor = await request(server, '/api/monitor/daily?refresh=true', { headers: tokenHeaders });
    assert.equal(manualMonitor.status, 200);
    assertNoStore(manualMonitor);
    assert.equal((await manualMonitor.json()).data.status, 'ready');
    assert.equal(manualMonitorCalls, 1);
    const scheduleAfterManual = await request(server, '/api/monitor/schedule', { headers: tokenHeaders });
    const afterManual = (await scheduleAfterManual.json()).data;
    assert.deepEqual(afterManual, beforeManual);
    assert.equal(afterManual.lastRunDate, null);
    assert.equal(afterManual.lastStatus, 'never');
    const monitorHistory = await request(server, '/api/monitor/history', { headers: tokenHeaders });
    assert.equal(monitorHistory.status, 200);
    assertNoStore(monitorHistory);
    const historyReports = (await monitorHistory.json()).data.reports;
    assert.equal(historyReports.length, 1);
    assert.equal(historyReports[0].status, 'ready');
    const historicalReport = await request(server, '/api/monitor/history/2026-08-04', { headers: tokenHeaders });
    assert.equal(historicalReport.status, 200);
    assert.equal((await historicalReport.json()).data.markdown, '# manual monitor');
    const invalidHistoryDate = await request(server, '/api/monitor/history/2026-02-30', { headers: tokenHeaders });
    assert.equal(invalidHistoryDate.status, 400);
    const save = await request(server, '/api/portfolio/state', {
      method: 'PUT',
      headers: authHeaders,
      body: JSON.stringify({
        holdings: [{ code: '017437', shares: 1, cost: 1, latestNav: 1 }],
        reminders: [{ id: 'r1', code: '017437', date: '2020-01-01' }],
      }),
    });
    assert.equal(save.status, 200);
    assertNoStore(save);
    const savedState = (await save.json()).data;
    const staleEtag = save.headers.get('etag');
    assert.equal(staleEtag, `"${savedState.revision}"`);

    const matchedSave = await request(server, '/api/portfolio/state', {
      method: 'PUT',
      headers: { ...authHeaders, 'if-match': staleEtag },
      body: JSON.stringify({ settings: { cash: 1000 } }),
    });
    assert.equal(matchedSave.status, 200);
    assertNoStore(matchedSave);
    const matchedState = (await matchedSave.json()).data;
    const currentEtag = matchedSave.headers.get('etag');
    assert.equal(matchedState.revision, savedState.revision + 1);

    const staleSave = await request(server, '/api/portfolio/state', {
      method: 'PUT',
      headers: { ...authHeaders, 'if-match': staleEtag },
      body: JSON.stringify({ settings: { cash: 2000 } }),
    });
    assert.equal(staleSave.status, 409);
    assert.match((await staleSave.json()).error.message, /revision conflict/i);

    const exported = await request(server, '/api/portfolio/export', { headers: tokenHeaders });
    assert.equal(exported.status, 200);
    assertNoStore(exported);
    const exportedState = (await exported.json()).data;
    assert.equal(exportedState.revision, matchedState.revision);

    const advancedSave = await request(server, '/api/portfolio/state', {
      method: 'PUT',
      headers: { ...authHeaders, 'if-match': currentEtag },
      body: JSON.stringify({ holdings: [{ code: '017437', shares: 3, cost: 1, latestNav: 1 }] }),
    });
    assert.equal(advancedSave.status, 200);
    assertNoStore(advancedSave);
    const advancedState = (await advancedSave.json()).data;
    assert.ok(exportedState.revision < advancedState.revision);

    const imported = await request(server, '/api/portfolio/import', {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify(exportedState),
    });
    assert.equal(imported.status, 200);
    assertNoStore(imported);
    const importedState = (await imported.json()).data;
    assert.equal(importedState.holdings[0].shares, 1);
    assert.ok(importedState.revision > advancedState.revision);

    const backups = await request(server, '/api/portfolio/backups', { headers: tokenHeaders });
    assert.equal(backups.status, 200);
    assertNoStore(backups);
    const backupList = (await backups.json()).data.backups;
    const importBackup = backupList.find((backup) => backup.revision === advancedState.revision);
    assert.ok(importBackup);
    assert.equal(importBackup.payload.holdings[0].shares, 3);

    const restored = await request(server, `/api/portfolio/backups/${importBackup.id}/restore`, {
      method: 'POST',
      headers: tokenHeaders,
    });
    assert.equal(restored.status, 200);
    assertNoStore(restored);
    const restoredState = (await restored.json()).data;
    assert.equal(restoredState.holdings[0].shares, 3);
    assert.ok(restoredState.revision > importedState.revision);

    const state = await request(server, '/api/portfolio/state', { headers: tokenHeaders });
    assert.equal(state.status, 200);
    assertNoStore(state);
    const currentState = (await state.json()).data;
    assert.equal(currentState.holdings[0].code, '017437');
    assert.equal(currentState.holdings[0].shares, 3);
    const due = await request(server, '/api/portfolio/reminders/due?date=2020-01-02', { headers: tokenHeaders });
    assert.equal((await due.json()).data.reminders.length, 1);
    const performance = await request(server, '/api/performance/forecasts', { headers: tokenHeaders });
    assert.equal((await performance.json()).data.samples, 0);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    closeDatabase();
    await Promise.all([rm(databasePath, { force: true }), rm(`${databasePath}-shm`, { force: true }), rm(`${databasePath}-wal`, { force: true })]);
  }
});
