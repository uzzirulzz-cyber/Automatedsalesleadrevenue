// Scoped post-release check for the one PlayBeat CRM Worker. Read-only by default.
// --apply requires an already-approved release version and never modifies domains, DB or secrets.
import { pathToFileURL } from 'node:url';

export const WORKER = 'playbeat-global-ecosystem';
export const ACCOUNT = '334b708ffc14a0b4d48ebfa47634b423';
export const D1 = 'd9d386c6-d1aa-4a28-8de7-f49a86f4221d';
export const HOURLY = '0 * * * *';

const scriptPath = `/workers/scripts/${WORKER}`;
const workerPath = `/workers/workers/${WORKER}`;

function activeVersion(deployments) {
  const versions = deployments?.deployments?.[0]?.versions;
  if (!Array.isArray(versions) || versions.length !== 1 || versions[0].percentage !== 100) {
    throw new Error('Expected exactly one active version at 100% traffic.');
  }
  return versions[0].version_id;
}

/** @param {Function} api @param {{apply?: boolean, expectedVersion?: string}} [options] */
export async function verifyCrmRelease(api, options = {}) {
  const { apply = false, expectedVersion } = options;
  if (apply && !expectedVersion) throw new Error('Explicit expected production version required for repair.');
  const version = activeVersion(await api('GET', `${scriptPath}/deployments`));
  if (expectedVersion && version !== expectedVersion) throw new Error('Active version changed; stop.');
  const metadata = await api('GET', `${scriptPath}/versions/${encodeURIComponent(version)}`);
  const bindings = metadata?.resources?.bindings ?? metadata?.bindings ?? [];
  if (
    !bindings.some((b) => b.name === 'DB' && b.type === 'd1' && b.id === D1) ||
    !bindings.some((b) => b.name === 'PLAYBEAT_PIN' && b.type === 'secret_text') ||
    !bindings.some((b) => b.name === 'ADMIN_TOKEN' && b.type === 'secret_text')
  ) {
    throw new Error('CRM bindings do not match known production identity.');
  }
  if (!bindings.some((b) => b.name === 'LEGACY_RECONCILIATION_ENABLED' && b.text === 'true')) {
    throw new Error('Live reconciliation flag is not enabled; do not apply cron.');
  }
  const readSchedules = async () => {
    const result = await api('GET', `${scriptPath}/schedules`);
    if (!Array.isArray(result?.schedules)) throw new Error('Unexpected cron response.');
    return result.schedules.map((s) => s.cron);
  };
  let schedules = await readSchedules();
  if (schedules.some((s) => s !== HOURLY) || schedules.length > 1) {
    throw new Error('Unexpected existing cron configuration; do not overwrite it.');
  }
  let worker = await api('GET', workerPath);
  if (worker?.name !== WORKER) throw new Error('Unexpected Worker identity.');
  const logsReady = () =>
    worker?.observability?.enabled === true &&
    worker?.observability?.logs?.enabled === true &&
    worker?.observability?.logs?.persist !== false;
  if (apply) {
    if (activeVersion(await api('GET', `${scriptPath}/deployments`)) !== version) {
      throw new Error('Deployment changed during preflight.');
    }
    if (!logsReady()) {
      // Turn on only console logs. Keep unrelated Worker settings and any existing traces.
      await api('PATCH', workerPath, {
        observability: {
          ...worker.observability,
          enabled: true,
          redact_query_string: true,
          logs: {
            ...worker.observability?.logs,
            enabled: true,
            persist: true,
            invocation_logs: false,
            head_sampling_rate: 1,
          },
        },
      });
      worker = await api('GET', workerPath);
    }
    if (!logsReady()) throw new Error('Console log persistence not confirmed; do not label cron verified.');
    if (!schedules.length) {
      if (activeVersion(await api('GET', `${scriptPath}/deployments`)) !== version)
        throw new Error('Active version changed during repair.');
      if ((await readSchedules()).length !== 0) throw new Error('Cron changed during repair; stop.');
      await api('PUT', `${scriptPath}/schedules`, [{ cron: HOURLY }]);
      schedules = await readSchedules();
    }
  }
  return {
    version,
    scheduleVerified: schedules.length === 1 && schedules[0] === HOURLY,
    consoleLogsVerified: logsReady(),
  };
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.some((a) => a !== '--apply' && !a.startsWith('--version=')))
    throw new Error('Use [--apply --version=<verified version UUID>].');
  const expectedVersion = argv.find((a) => a.startsWith('--version='))?.slice(10);
  if (expectedVersion && !/^[0-9a-f-]{36}$/i.test(expectedVersion)) throw new Error('Invalid version UUID.');
  const token = process.env.CLOUDFLARE_API_TOKEN;
  if (!token) throw new Error('Use a Worker-scoped Cloudflare API token from secure environment storage.');
  const api = async (method, path, body) => {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${ACCOUNT}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(20000),
    });
    const data = await response.json();
    if (!response.ok || !data.success)
      throw new Error(
        `Cloudflare request failed (HTTP ${response.status}; codes ${(data.errors || []).map((e) => e.code).join(',')}).`,
      );
    return data.result;
  };
  const result = await verifyCrmRelease(api, { apply: argv.includes('--apply'), expectedVersion });
  console.log(JSON.stringify(result));
  if (!result.scheduleVerified || !result.consoleLogsVerified) process.exitCode = 2;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
