# Open-source implementation notes

Reviewed on 2026-08-04. This project keeps its dependency surface narrow. "Native implementation" means the repository was reviewed for concepts and tests, but no source code or package was copied into this project.

| Capability | Reference project | License | Use type | Local mapping and decision |
| --- | --- | --- | --- | --- |
| SQLite persistence and transactions | [WiseLibs/better-sqlite3](https://github.com/WiseLibs/better-sqlite3) | MIT | Native implementation | `server/data/database.js` uses the Node runtime's `node:sqlite` API, available in the supported Node >=22.12 environment; this avoids a native addon while retaining transactions. |
| Structured logging | [pinojs/pino](https://github.com/pinojs/pino) | MIT | Native implementation | `server/lib/logger.js` follows structured JSON event logging and level filtering without importing Pino. |
| API rate limiting | [express-rate-limit/express-rate-limit](https://github.com/express-rate-limit/express-rate-limit) | MIT | Native implementation | `server/lib/rateLimit.js` implements an in-process limiter for a local-only service. |
| Offline application shell | [vite-pwa/vite-plugin-pwa](https://github.com/vite-pwa/vite-plugin-pwa) | MIT | Native implementation | `public/sw.js` and the manifest keep the fixed Vite shell dependency-free. |
| Browser verification | [microsoft/playwright](https://github.com/microsoft/playwright) | Apache-2.0 | Direct dependency | `playwright-core` runs desktop/mobile smoke checks against an installed Edge or Chrome binary. |
| Professional metrics | [ranaroussi/quantstats](https://github.com/ranaroussi/quantstats) | Apache-2.0 | Native implementation | `server/analytics/professionalMetrics.js` uses return-period metric concepts with explicit null/unavailable behavior; 8 fixed-sample tests verify local formulas. |
| Portfolio optimization | [PyPortfolio/PyPortfolioOpt](https://github.com/PyPortfolio/PyPortfolioOpt) | MIT | Evaluated, not imported | Efficient-frontier, covariance shrinkage and HRP were reviewed. They are not claimed as implemented because current inputs cannot support stable covariance estimation; `portfolioProfessional.js` instead emits an auditable constrained projection. |
| Research backtesting | [AI4Finance-Foundation/FinRL](https://github.com/AI4Finance-Foundation/FinRL) | MIT | Evaluated, not imported | Reinforcement learning was rejected for the core chain because it would add opaque training and deployment requirements outside the approved local research scope. |

The fund data source remains a public Eastmoney endpoint and is marked as unlicensed in API metadata. Cached data is never presented as current without a freshness field and warning. Upstream project names and licenses remain those of their owners; consult each linked repository before redistribution. The application itself currently has no separate public license grant.
