// Path guard: an agent may write only the paths it is given. Covers the write and edit tools and the write targets
// of bash commands (redirections and file-writing commands). Bash that the guard cannot read with confidence, such as
// a write to a variable or a command it does not know, is blocked rather than trusted.
import { homedir } from 'node:os';
import { isAbsolute, matchesGlob, resolve } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { defineExtension, hook, ToolTask } from '@earendil-works/pi-durable';
import { literal, parser } from './bash-parser.js';

const expand = (path, cwd) => resolve(cwd, path.startsWith('~/') ? homedir() + path.slice(1) : path);

// Commands whose file arguments are written: each returns the targets among its literal arguments.
const writers = {
  tee: (args) => args.filter((a) => !a.startsWith('-')),
  touch: (args) => args.filter((a) => !a.startsWith('-')),
  mkdir: () => [], // creating a directory writes no file
  cp: (args) => args.filter((a) => !a.startsWith('-')).slice(-1),
  mv: (args) => { const files = args.filter((a) => !a.startsWith('-')); return [...files.slice(0, -1), ...files.slice(-1)]; },
  rm: (args) => args.filter((a) => !a.startsWith('-')),
  ln: (args) => args.filter((a) => !a.startsWith('-')).slice(-1),
  truncate: (args) => args.filter((a) => !a.startsWith('-') && !/^\d/.test(a)),
};
const inPlace = { sed: /^-[a-zA-Z]*i/, perl: /^-[a-zA-Z]*i/ };

/**
 * Files a bash command writes, as `{ path, append }` with the path as written, or `{ unknown }` when a write target is
 * not literal. Not covered: programs that write files as a side effect (git, npm, compilers); the guard is for an
 * agent's documents, not a sandbox.
 * Reading commands, pipelines and `/dev/null` redirections write nothing.
 */
export function shellWrites(command) {
  const tree = parser.parse(command);
  try {
    if (tree.rootNode.hasError) return { unknown: 'Could not parse the Bash command' };
    const writes = [];
    let changesDir = false;
    const visit = (node) => {
      if (node.type === 'file_redirect') {
        const op = node.children.find((c) => !c.isNamed)?.type ?? '';
        const target = node.namedChildren.at(-1);
        if (/>/.test(op) && op !== '>&' && target?.type !== 'number') {
          const path = literal(target);
          if (path === undefined) return `Redirection target ${target?.text} is not a literal path`;
          if (path !== '/dev/null') writes.push({ path, append: op === '>>' });
        }
      }
      if (node.type === 'command') {
        const name = literal(node.childForFieldName('name')?.firstNamedChild ?? node.childForFieldName('name'));
        if (name === 'cd') changesDir = true;
        const args = node.childrenForFieldName('argument').map(literal);
        if (name && (writers[name] || inPlace[name])) {
          if (args.some((a) => a === undefined)) return `${name} has non-literal arguments`;
          const append = name === 'tee' && args.some((a) => a === '-a' || a === '--append');
          if (writers[name]) writes.push(...writers[name](args).map((path) => ({ path, append })));
          else if (args.some((a) => inPlace[name].test(a))) writes.push(...args.filter((a) => !a.startsWith('-')).slice(1).map((path) => ({ path, append: false })));
        }
        if (name === 'install' || name === 'rsync' || name === 'dd' && args.some((a) => a === undefined || a.startsWith('of='))
            || (name === 'curl' || name === 'wget') && args.some((a) => a === undefined || /^(?:-o|-O|--output)/.test(a))) {
          return `${name} may write files; use the write tool`;
        }
      }
      for (const child of node.children) {
        const reason = visit(child);
        if (reason) return reason;
      }
    };
    const reason = visit(tree.rootNode);
    if (reason) return { unknown: reason };
    // After a cd the shell's directory differs from the agent's, so relative targets cannot be resolved.
    if (changesDir && writes.some(({ path }) => !isAbsolute(path) && !path.startsWith('~/'))) return { unknown: 'Relative write target after cd' };
    return { writes };
  } finally {
    tree.delete();
  }
}

/**
 * Why `policy` refuses this path, or undefined. `policy`: { writes, records, readOnly } as globs, and an optional
 * `check(path, tool)` for host rules (for example, per-document owners). `records` may be created and appended to,
 * never rewritten.
 */
export function checkPath(policy, path, { tool, edits } = {}) {
  const matches = (globs = []) => globs.some((glob) => matchesGlob(path, glob));
  if (matches(policy.readOnly)) return `${path} is read-only for this agent`;
  const custom = policy.check?.(path, tool);
  if (custom !== undefined) return custom || undefined;
  if (matches(policy.records)) {
    if (!existsSync(path)) return undefined;
    if (tool === 'edit' && edits?.every((e) => e.newText.startsWith(e.oldText))) return undefined;
    if (tool === 'bash-append') return undefined;
    return `${path} is a record: append to it, never rewrite it`;
  }
  if (matches(policy.writes)) return undefined;
  return `This agent may not write ${path}`;
}

/** Every write this tool call would make, checked against `policy`; the first refusal, or undefined. */
export function checkCall(policy, call, cwd) {
  const args = call.arguments ?? {};
  if ((call.name === 'write' || call.name === 'edit') && typeof args.path === 'string') {
    return checkPath(policy, expand(args.path, cwd), { tool: call.name, edits: args.edits });
  }
  if (call.name === 'bash' && typeof args.command === 'string') {
    const found = shellWrites(args.command);
    if (found.unknown) return `${found.unknown}; the path guard cannot check it`;
    for (const { path, append } of found.writes) {
      const reason = checkPath(policy, expand(path, cwd), { tool: append ? 'bash-append' : 'bash' });
      if (reason) return reason;
    }
  }
  return undefined;
}

/** A Durable extension that blocks writes outside `policy`. `onBlock(call, reason)` observes each refusal. */
export function pathGuard(policy, { cwd, onBlock = () => {} }) {
  return defineExtension({
    name: 'path-guard',
    hooks: [hook(ToolTask, {
      beforeTool(call) {
        const reason = checkCall(policy, call, cwd);
        if (!reason) return undefined;
        onBlock(call, reason);
        return { block: `${reason}. Ask the owner of that file, or report it.` };
      },
    })],
  });
}
