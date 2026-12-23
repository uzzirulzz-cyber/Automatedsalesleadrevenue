import dotenv from 'dotenv';
// Load Neon env vars (.env.local is written by `neon link`/`deploy`), then .env.
dotenv.config({ path: ['.env.local', '.env'], override: false });
import path from 'path';
import { pathToFileURL } from 'node:url';

/**
 * server.ts is now a thin composition entry point. The Express application,
 * route table and startup logic live in domain modules under server/ and
 * server/routes/. This file preserves the historical import contract
 * (`import { getExpressApp } from './server.ts'` — used by worker.ts,
 * api/index.ts and the test suite) and the local Node entry-point behavior.
 */
export { getExpressApp, startLocalServer, PORT, isProd } from './server/app.ts';

// Local Node entry point only. Importing server.ts for tests or embeddings must
// not open a listening socket.
const entrypointUrl = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if ((process.env as any).CLOUDFLARE_WORKER !== 'true' && import.meta.url === entrypointUrl) {
  const { startLocalServer } = await import('./server/app.ts');
  startLocalServer().catch((err) => {
    console.error('Failed to start PlayBeat server:', err);
    process.exit(1);
  });
}
