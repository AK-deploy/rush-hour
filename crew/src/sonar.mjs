// SonarQube has the last word on whether a fix may be merged.
import { cfg as defaultCfg } from './config.mjs';

const realSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const STATUS_NAMES = { OK: 'passed', ERROR: 'failed' };

function failingConditions(projectStatus) {
  return (projectStatus.conditions ?? [])
    .filter((condition) => condition.status === 'ERROR')
    .map((condition) => ({
      metric: condition.metricKey,
      actual: condition.actualValue,
      limit: condition.errorThreshold,
    }));
}

export async function gateFor({ pr }, deps = {}) {
  const config = deps.cfg ?? defaultCfg;
  const fetchUrl = deps.fetch ?? fetch;
  const query = new URLSearchParams({ projectKey: config.sonarProject, pullRequest: String(pr) });
  const response = await fetchUrl(`${config.sonarHost}/api/qualitygates/project_status?${query}`);

  // 404 is how SonarQube says it has not seen this pull request yet.
  if (response.status === 404) return { status: 'none', conditions: [] };
  if (!response.ok) throw new Error(`SonarQube answered ${response.status} for pull request ${pr}`);

  const { projectStatus = {} } = await response.json();
  const status = STATUS_NAMES[projectStatus.status] ?? 'none';
  return { status, conditions: status === 'failed' ? failingConditions(projectStatus) : [] };
}

// A busy or unreachable server is the same as "not yet": keep waiting until the time is up.
async function tryGate(pr, deps) {
  try {
    return await gateFor({ pr }, deps);
  } catch {
    return { status: 'none', conditions: [] };
  }
}

export async function waitForGate({ pr, minutes, everySec = 20 }, deps = {}) {
  const config = deps.cfg ?? defaultCfg;
  const now = deps.now ?? Date.now;
  const sleep = deps.sleep ?? realSleep;
  const deadline = now() + (minutes ?? config.gateWaitMinutes) * 60_000;

  for (;;) {
    const gate = await tryGate(pr, deps);
    if (gate.status !== 'none') return gate;
    if (now() >= deadline) return { status: 'no-answer', conditions: [] };
    await sleep(everySec * 1000);
  }
}
