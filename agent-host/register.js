// Gateway registration: publish an agent in the fleet's LiteLLM A2A gateway, or withdraw it.
// Uses LiteLLM's administrative key, which running agents never read.
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { liteLLMRegistry } from 'pi-durable-a2a/litellm';
import { card, listenerToken, stateDirectory, tailscaleAddress } from './index.js';

/**
 * Publish `identity` ({ name, port, description, skills }) or withdraw it. The registration is saved in the agent's
 * state directory so a later publish updates it and a withdrawal can be retried.
 */
export async function register(identity, { withdraw = false, directory = stateDirectory(identity), port = identity.port, host = tailscaleAddress() } = {}) {
  const registry = liteLLMRegistry({
    url: process.env.LITELLM_URL ?? 'http://bigbertha:4000',
    adminKeyFile: process.env.LITELLM_ADMIN_KEY_FILE ?? join(homedir(), '.config/pi-a2a/admin-key'),
    teamId: process.env.LITELLM_TEAM_ID ?? '045b989a-4ed3-4492-b7a4-ca1884cd876f',
    // Grants on the same team must be updated one at a time.
    grantLockDirectory: process.env.LITELLM_GRANT_LOCK ?? join(dirname(directory), 'grant-lock'),
  });
  const agent = { ...card(identity), listener: `http://${host}:${port}`, token: listenerToken(directory) };
  const file = join(directory, 'registration.json');
  let saved;
  try {
    saved = JSON.parse(readFileSync(file, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (withdraw) {
    await registry.withdraw(agent, saved);
    writeFileSync(file, 'null\n', { mode: 0o600 });
    return null;
  }
  return registry.publish(agent, saved ?? undefined, (value) => writeFileSync(file, `${JSON.stringify(value)}\n`, { mode: 0o600 }));
}
