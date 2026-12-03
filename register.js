// Operator step: publish an agent in the fleet's LiteLLM A2A gateway, or withdraw it.
//   node register.js <intake|investigator> [--withdraw]
import { register } from './agent-host/register.js';
import { identity as intake } from './agents/intake/index.js';
import { identity as investigator } from './agents/investigator/index.js';

const identities = { intake, investigator };
const identity = identities[process.argv.slice(2).find((arg) => !arg.startsWith('-'))];
if (!identity) throw new Error(`Usage: node register.js <${Object.keys(identities).join('|')}> [--withdraw]`);

if (process.argv.includes('--withdraw')) {
  await register(identity, { withdraw: true });
  console.log(`Withdrew ${identity.name} from the gateway`);
} else {
  const registration = await register(identity);
  console.log(`Published ${registration.name} (${registration.id})`);
}
