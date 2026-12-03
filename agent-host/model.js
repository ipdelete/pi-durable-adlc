// Model selection and process lifecycle shared by agent servers.
import { ModelRuntime } from '@earendil-works/pi-coding-agent';

/** Pi's model runtime and a model that is available in it; throws with a fix-it message otherwise. */
export async function resolveModel(model) {
  const models = await ModelRuntime.create();
  if (!(await models.getAvailable(model.provider)).some(({ id }) => id === model.modelId)) {
    throw new Error(`${model.provider}/${model.modelId} is unavailable; check Pi's /login and /model`);
  }
  return models;
}

/**
 * Start agents one at a time and close them all on SIGINT/SIGTERM. A signal during start waits for that attempt to
 * finish, then closes everything it opened and starts nothing more.
 */
export async function serveUntilSignal(starts) {
  const running = [];
  let stopping = false;
  const startupDone = Promise.withResolvers();
  let shutdown;
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      stopping = true;
      shutdown ??= startupDone.promise.then(() => Promise.all(running.map((agent) => agent.close())));
      shutdown.then(() => process.exit(0), () => process.exit(1));
    });
  }
  try {
    for (const start of starts) {
      if (stopping) break;
      running.push(await start());
    }
  } catch (error) {
    await Promise.allSettled(running.map((agent) => agent.close()));
    throw error;
  } finally {
    startupDone.resolve();
  }
  return running;
}
