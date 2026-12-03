import assert from 'node:assert/strict';
import { test } from 'node:test';
import { existsSync, readFileSync } from 'node:fs';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { createModels } from '@earendil-works/pi-ai/models';
import { fauxAssistantMessage, fauxProvider, fauxToolCall } from '@earendil-works/pi-ai/providers/faux';
import { createRegistry, Harness, MemoryStorage } from '@earendil-works/pi-durable';
import { NodeExecutionEnv } from '@earendil-works/pi-durable/env/node';
import { createCodingTools } from '@earendil-works/pi-durable/tools';
import { checkCall, pathGuard, shellWrites } from './path-guard.js';

test('shellWrites finds redirections and file-writing commands, and refuses what it cannot read', () => {
  assert.deepEqual(shellWrites('ls | grep x > /dev/null').writes, []);
  assert.deepEqual(shellWrites('echo hi >> /p/log 2>&1').writes, [{ path: '/p/log', append: true }]);
  assert.deepEqual(shellWrites('tee -a /p/out < x').writes, [{ path: '/p/out', append: true }]);
  assert.deepEqual(shellWrites('cp a /p/dst').writes, [{ path: '/p/dst', append: false }]);
  assert.deepEqual(shellWrites('sed -i s/a/b/ /p/f').writes, [{ path: '/p/f', append: false }]);
  assert.deepEqual(shellWrites('sed -n 1p /p/f').writes, []);
  assert.match(shellWrites('cat x > $F').unknown, /not a literal/);
  assert.match(shellWrites('cd /x && echo y > z').unknown, /after cd/);
  assert.match(shellWrites('curl -o f http://x').unknown, /may write files/);
});

test('policy: writes, read-only, append-only records, and host rules', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'path-guard-'));
  try {
    await writeFile(join(dir, 'log.jsonl'), '{"a":1}\n');
    const policy = {
      writes: [`${dir}/work/**`], records: [`${dir}/log.jsonl`], readOnly: [`${dir}/work/brief.md`],
      check: (path) => (path.endsWith('wall.md') ? 'walls belong to their owner' : undefined),
    };
    const call = (name, args) => checkCall(policy, { name, arguments: args }, dir);
    assert.equal(call('write', { path: 'work/a.md' }), undefined);
    assert.match(call('write', { path: 'work/brief.md' }), /read-only/);
    assert.match(call('write', { path: 'other.md' }), /may not write/);
    assert.match(call('write', { path: 'work/wall.md' }), /owner/);
    assert.match(call('write', { path: 'log.jsonl' }), /record/);
    assert.equal(call('edit', { path: 'log.jsonl', edits: [{ oldText: '{"a":1}\n', newText: '{"a":1}\n{"b":2}\n' }] }), undefined);
    assert.equal(call('bash', { command: `echo x >> ${dir}/log.jsonl` }), undefined);
    assert.match(call('bash', { command: `echo x > ${dir}/log.jsonl` }), /record/);
    assert.match(call('bash', { command: `cp a ${dir}/other.md` }), /may not write/);
    assert.equal(call('bash', { command: 'ls -la' }), undefined);
    assert.equal(call('read', { path: 'other.md' }), undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('Durable blocks a guarded bash write before it runs and reports it', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'path-guard-'));
  const models = createModels();
  const faux = fauxProvider();
  models.setProvider(faux.provider);
  faux.setResponses([
    fauxAssistantMessage(fauxToolCall('bash', { command: `echo bad > ${dir}/outside.md` }), { stopReason: 'toolUse' }),
    fauxAssistantMessage(fauxToolCall('bash', { command: `echo ok > ${dir}/work.md` }), { stopReason: 'toolUse' }),
    fauxAssistantMessage('done'),
  ]);
  const blocked = [];
  const registry = createRegistry();
  registry.install(createCodingTools());
  registry.install(pathGuard({ writes: [`${dir}/work.md`] }, { cwd: dir, onBlock: (call, reason) => blocked.push(reason) }));
  const harness = await Harness.open(new MemoryStorage(), { models, registry, env: () => new NodeExecutionEnv({ cwd: dir }) }, context);
  try {
    const model = faux.getModel();
    const root = await harness.root(context, { agent: { model: { provider: model.provider, modelId: model.id } } });
    const settled = await (await root.submit({ type: 'input', content: 'write files' }, context)).wait(context);
    assert.equal(settled.status, 'done');
    assert.equal(existsSync(join(dir, 'outside.md')), false);
    assert.equal(readFileSync(join(dir, 'work.md'), 'utf8'), 'ok\n');
    assert.equal(blocked.length, 1);
  } finally {
    await harness.close(context);
    await rm(dir, { recursive: true, force: true });
  }
});
