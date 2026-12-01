import { execFileSync } from 'node:child_process';
import { CopilotClient } from '@github/copilot-sdk';
import { normalizeModelCatalog } from '../sdk-executor.mjs';

const AUTHORIZED_HOSTS = ['github.com', 'https://github.com'];

// Clients use the SDK-bundled runtime resolved from this checkout, never an inherited CLI override.
export function runtimeEnv(env = process.env) {
  const result = { ...env };
  delete result.COPILOT_CLI_PATH;
  return result;
}

async function withClient(Client, options, action, label) {
  const client = new Client(options);
  let value, failure, errors;
  try {
    await client.start();
    value = await action(client);
  } catch (error) { failure = error; }
  try { errors = await client.stop(); } catch (error) { errors = [error]; }
  if (failure) throw failure;
  if (errors?.length) throw new Error(`${label} cleanup failed`);
  return value;
}

export function ghToken(login) {
  return execFileSync('gh', ['auth', 'token', '--hostname', 'github.com', '--user', login],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 30000 }).trim();
}

// Reuses the already-authenticated Copilot identity's existing gh credential; never adds or switches accounts.
export async function currentIdentityOptions({ identity, token = ghToken, Client = CopilotClient } = {}) {
  identity ??= await withClient(Client, { env: runtimeEnv() }, (client) => client.getAuthStatus(),
    'Identity preflight');
  if (!identity?.isAuthenticated || !identity.login || !AUTHORIZED_HOSTS.includes(identity.host)) {
    throw new Error('Current approved Copilot identity is not available on the authorized host');
  }
  let value;
  try { value = token(identity.login); } catch {
    throw new Error('Existing authenticated credentials for the current Copilot identity are unavailable');
  }
  if (!value) throw new Error('Existing authenticated credential was empty');
  return { gitHubToken: value, useLoggedInUser: false };
}

// Catalog preflight lists models only; it creates no session and sends no model request.
export async function liveModelCatalog({ authentication, Client = CopilotClient } = {}) {
  authentication ??= await currentIdentityOptions({ Client });
  return withClient(Client, { env: runtimeEnv(), ...authentication },
    async (client) => normalizeModelCatalog(await client.listModels()), 'Catalog preflight');
}
