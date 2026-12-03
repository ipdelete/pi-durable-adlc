// Starts the agents over A2A.
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { startAgent } from './agent-host/index.js';
import { resolveModel, serveUntilSignal } from './agent-host/model.js';
import { createIntake } from './agents/intake/index.js';
import { createInvestigator } from './agents/investigator/index.js';
import { githubClient } from './shared/github.js';

const model = {
  provider: process.env.PI_PROVIDER ?? 'github-copilot',
  modelId: process.env.AGENT_MODEL ?? process.env.PI_MODEL ?? 'gpt-6.2-sol',
};
const models = await resolveModel(model);
process.umask(0o077);

const github = githubClient(execFileSync('gh', ['auth', 'token', '--hostname', 'github.com'], { encoding: 'utf8' }).trim());
const agents = [
  createIntake({ github }),
  createInvestigator({
    workspace: process.env.INVESTIGATOR_WORKSPACE ?? fileURLToPath(new URL('.agents/investigator/workspace/', import.meta.url)),
  }),
];

await serveUntilSignal(agents.map((agent) => () => startAgent(agent, { models, model })));
