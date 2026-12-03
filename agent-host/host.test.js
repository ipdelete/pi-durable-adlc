import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { defineExtension, defineTool } from '@earendil-works/pi-durable';
import { obj, str } from '@earendil-works/pi-schema';
import { mkdir, writeFile } from 'node:fs/promises';
import { defineExtension as ext, hook, ToolTask } from '@earendil-works/pi-durable';
import { listenerToken, startAgent, stateDirectory } from './index.js';

async function freePort() {
  const server = createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  await new Promise((resolve) => server.close(resolve));
  return port;
}

test('serves an agent definition over A2A with its tools and instructions', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-host-'));
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  const seen = [];
  faux.setResponses([
    (context) => {
      seen.push(JSON.stringify(context)); // the instructions reach the model with the request
      return fauxAssistantMessage(fauxToolCall('echo', { text: 'ping' }), { stopReason: 'toolUse' });
    },
    fauxAssistantMessage('pong'),
  ]);
  const agent = {
    name: 'test-agent', port: await freePort(),
    description: 'A test agent', skills: [{ id: 'echo', name: 'Echo', description: 'Echo', tags: [] }],
    instructions: 'You are the test agent.', maxTurns: 3, cwd: root,
    extensions: [defineExtension({ name: 'echo', tools: [defineTool({
      name: 'echo', description: 'Echo text', parameters: obj({ text: str() }),
      async execute({ text }) { return { output: [{ type: 'text', text }] }; },
    })] })],
  };
  const directory = stateDirectory(agent, root);
  const model = faux.getModel();
  const running = await startAgent(agent, {
    models, model: { provider: model.provider, modelId: model.id }, host: '127.0.0.1', directory,
  });
  try {
    const response = await fetch(`http://127.0.0.1:${agent.port}/a2a`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${listenerToken(directory)}`,
        'content-type': 'application/json',
        'a2a-version': '1.0',
      },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'SendMessage',
        params: { message: { messageId: 'm1', role: 'ROLE_USER', parts: [{ text: 'ping' }] } },
      }),
    });
    const body = await response.json();
    assert.equal(response.status, 200, JSON.stringify(body));
    assert.equal(body.result?.task?.status?.state, 'TASK_STATE_COMPLETED', JSON.stringify(body));
    assert.match(JSON.stringify(body.result.task), /pong/);
    assert.match(seen[0] ?? '', /You are the test agent\./);
  } finally {
    await running.close();
    await rm(root, { recursive: true, force: true });
  }
});

test('skills reach the prompt, and hook failures reach onReport', async () => {
  const root = await mkdtemp(join(tmpdir(), 'agent-host-'));
  await mkdir(join(root, 'skills/greet'), { recursive: true });
  await writeFile(join(root, 'skills/greet/SKILL.md'), '---\nname: greet\ndescription: Greet someone politely.\n---\n\nSay hello.\n');
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  const seen = [];
  faux.setResponses([
    (context) => { seen.push(JSON.stringify(context)); return fauxAssistantMessage(fauxToolCall('echo', { text: 'x' }), { stopReason: 'toolUse' }); },
    fauxAssistantMessage('done'),
  ]);
  const reports = [];
  const agent = {
    name: 'skills-agent', port: await freePort(), description: 'd', skills: [], instructions: 'i', maxTurns: 3, cwd: root,
    skillsDir: join(root, 'skills'),
    extensions: [
      defineExtension({ name: 'echo', tools: [defineTool({ name: 'echo', description: 'Echo', parameters: obj({ text: str() }), async execute({ text }) { return { output: [{ type: 'text', text }] }; } })] }),
      ext({ name: 'broken', hooks: [hook(ToolTask, { afterTool() { throw new Error('hook failed'); } })] }),
    ],
  };
  const directory = stateDirectory(agent, root);
  const model = faux.getModel();
  const running = await startAgent(agent, {
    models, model: { provider: model.provider, modelId: model.id }, host: '127.0.0.1', directory,
    onReport: (report) => reports.push(report),
  });
  try {
    const response = await fetch(`http://127.0.0.1:${agent.port}/a2a`, {
      method: 'POST',
      headers: { authorization: `Bearer ${listenerToken(directory)}`, 'content-type': 'application/json', 'a2a-version': '1.0' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'SendMessage', params: { message: { messageId: 'm1', role: 'ROLE_USER', parts: [{ text: 'go' }] } } }),
    });
    assert.equal(response.status, 200);
    assert.match(seen[0] ?? '', /<name>greet<\/name>/);
    assert.ok(reports.some((r) => r.kind === 'extension_error' && r.extension === 'broken'), JSON.stringify(reports.map((r) => r.kind)));
  } finally {
    await running.close();
    await rm(root, { recursive: true, force: true });
  }
});
