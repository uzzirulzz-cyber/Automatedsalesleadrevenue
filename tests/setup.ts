import { mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { afterAll } from 'vitest';

const dataDirectory = mkdtempSync(path.join(tmpdir(), 'playbeat-tests-'));
process.env.PLAYBEAT_DATA_DIR = dataDirectory;
// Parallel HTTP suites use Vite middleware but must not compete for its HMR socket.
process.env.DISABLE_HMR = 'true';

/**
 * Hermeticity: server.ts calls dotenv at import time, so a developer's local .env
 * leaks provider credentials into the suite before any beforeAll hook can delete
 * them. Tests that assert unconfigured degradation read these names at module load
 * (server/ai.ts captures NVIDIA_API_KEY when the module is first imported), so the
 * values must already be pinned here — setup files run before test-file imports.
 * Tests that need a credential set it explicitly with vi.stubEnv.
 */
for (const name of ['NVIDIA_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET']) {
  process.env[name] = '';
}

afterAll(async () => {
  // Imported lazily: server modules read PLAYBEAT_DATA_DIR at module load, so a static
  // import here would resolve the workspace paths before this file assigns the variable.
  const { closeRelationalDatabases } = await import('../server/db/relational.ts');
  // The tenant store keeps an open SQLite handle inside PLAYBEAT_DATA_DIR; on Windows the
  // directory cannot be removed until it is closed, so close first and retry briefly.
  closeRelationalDatabases();
  for (let attempt = 0; attempt < 5; attempt += 1) {
    try {
      rmSync(dataDirectory, { recursive: true, force: true });
      return;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }
});
