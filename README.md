# CIB Corporate Banking — Foundation & In-House Payment Simulator

Migrated to Node.js 22 + Express (`server.ts`) + Vite + React + TypeScript so the application runs in a single process on port `3000` (`0.0.0.0`).

**Local development / simulation only.** No real login, authenticated maker-checker, bank connectivity, payment posting, durable business audit, tenant isolation, or funds movement is implemented.

## Features

- **Foundation Status (`/`)**: Displays public capability metadata from `GET /api/platform/capabilities` and planned module statuses.
- **In-House Payment Simulator (`/demo`)**:
  - `GET /api/mock/v1/catalog`: Illustrative Gulf, India, and Asia sample markets and currencies.
  - `POST /api/mock/v1/payments`: Idempotent payment submission (`Idempotency-Key` header, 4096-byte payload limit, bounded to 1000 in-memory records).
  - `GET /api/mock/v1/payments/:id`: Reads current in-memory simulation state.
  - `POST /api/mock/v1/payments/:id/decision`: Simulates maker-checker `APPROVE` or `REJECT` with alias separation and idempotent decision replay.

## Scripts

- `npm run dev` — Starts the Express + Vite middleware server on `0.0.0.0:3000`.
- `npm run build` — Builds the React frontend into `dist/`.
- `npm start` — Runs `node server.ts` serving the built bundle and API routes.
- `npm run lint` — Runs `tsc --noEmit`.
