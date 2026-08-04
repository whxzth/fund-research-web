# Open-source implementation notes

This project uses small, auditable local implementations and keeps the dependency surface narrow.

| Capability | Reference project | License | Integration choice |
| --- | --- | --- | --- |
| SQLite persistence and transactions | [WiseLibs/better-sqlite3](https://github.com/WiseLibs/better-sqlite3) | MIT | Node 26 `node:sqlite` is used here to avoid a native install while retaining SQLite transactions. |
| Structured logging | [pinojs/pino](https://github.com/pinojs/pino) | MIT | `server/lib/logger.js` follows JSON event logging and level filtering. |
| API rate limiting | [express-rate-limit/express-rate-limit](https://github.com/express-rate-limit/express-rate-limit) | MIT | `server/lib/rateLimit.js` provides an in-process limiter for the local service. |
| Offline application shell | [vite-pwa/vite-plugin-pwa](https://github.com/vite-pwa/vite-plugin-pwa) | MIT | A dependency-free service worker and manifest are used because this app has a fixed Vite build. |
| Browser verification | [microsoft/playwright](https://github.com/microsoft/playwright) | Apache-2.0 | `playwright-core` remains available for end-to-end checks when a browser binary is installed. |

The fund data source remains a public Eastmoney endpoint and is marked as unlicensed in API metadata. Cached data is never presented as current without a freshness field and warning.
