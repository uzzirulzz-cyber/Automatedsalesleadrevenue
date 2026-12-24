import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { once } from 'node:events';

// Run the actual development entry point. Deliberately leave all provider
// credentials, npm config and NODE_OPTIONS out of the child environment.
for (const file of ['.env', '.env.local', '.env.development', '.env.development.local']) {
  if (existsSync(file)) throw new Error('Run smoke:local in a clean checkout without ' + file);
}
const baseEnv = Object.fromEntries(
  Object.entries(process.env).filter(([key]) => /^(PATH|SystemRoot|ComSpec|TEMP|TMP|TMPDIR)$/i.test(key)),
);

async function check(mockMode) {
  const data = mkdtempSync(join(tmpdir(), 'playbeat-smoke-'));
  const child = spawn(process.execPath, ['--import', 'tsx', 'server.ts'], {
    env: {
      ...baseEnv,
      NODE_ENV: 'development',
      PORT: '0',
      PLAYBEAT_DATA_DIR: data,
      DISABLE_HMR: 'true',
      ...(mockMode ? { MOCK_MODE: 'true' } : {}),
    },
    stdio: ['ignore', 'pipe', 'inherit'],
    windowsHide: true,
  });
  const closed = once(child, 'close');
  const timeout = setTimeout(() => child.kill(), 60000);
  try {
    let origin;
    const lines = createInterface({ input: child.stdout });
    for await (const line of lines) {
      const match = line.match(/server running on (http:\/\/127\.0\.0\.1:\d+)$/);
      if (match) {
        origin = match[1];
        break;
      }
    }
    assert.ok(origin, 'Development server did not start on loopback in 60s');
    async function get(path) {
      const response = await fetch(origin + path, { signal: AbortSignal.timeout(10000), redirect: 'error' });
      assert.equal(response.status, 200, path + ' returned ' + response.status);
      return response;
    }
    const health = await (await get('/api/health')).json();
    assert.equal(health.dbReady, true);
    assert.equal(health.mockMode, mockMode);
    const { principal } = await (await get('/api/tenant/me')).json();
    assert.equal(principal.via, 'dev-fallback');
    const workspace = await (await get('/api/state')).json();
    assert.ok(Array.isArray(workspace.leads));
    assert.ok(workspace.settings.organization);
    assert.match(await (await get('/')).text(), /id="root"/);
    assert.match((await get('/src/main.tsx')).headers.get('content-type') ?? '', /javascript/);
    console.log('Local startup passed with MOCK_MODE ' + (mockMode ? 'enabled' : 'unset'));
  } finally {
    clearTimeout(timeout);
    child.kill();
    await closed;
    rmSync(data, { recursive: true, force: true, maxRetries: 3 });
  }
}
await check(false);
await check(true);
