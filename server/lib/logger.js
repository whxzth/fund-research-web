const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };

function levelValue(value) { return LEVELS[String(value || 'info').toLowerCase()] ?? LEVELS.info; }

export function createLogger({ level = process.env.LOG_LEVEL || 'info', stream = process.stdout } = {}) {
  const threshold = levelValue(level);
  function write(kind, event, fields = {}) {
    if (levelValue(kind) > threshold) return;
    const payload = { time: new Date().toISOString(), level: kind, event, ...fields };
    try { stream.write(`${JSON.stringify(payload)}\n`); } catch { /* logging must never break requests */ }
  }
  return { error: (event, fields) => write('error', event, fields), warn: (event, fields) => write('warn', event, fields), info: (event, fields) => write('info', event, fields), debug: (event, fields) => write('debug', event, fields) };
}
