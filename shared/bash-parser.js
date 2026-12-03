// One tree-sitter Bash parser shared by the guards that inspect shell commands.
import { fileURLToPath } from 'node:url';
import treeSitter from '@vscode/tree-sitter-wasm';

const { Parser, Language } = treeSitter;
await Parser.init();
export const parser = new Parser();
parser.setLanguage(await Language.load(fileURLToPath(
  import.meta.resolve('@vscode/tree-sitter-wasm/wasm/tree-sitter-bash.wasm'),
)));

/** A literal word or quoted string without escapes or expansions; undefined otherwise. */
export function literal(node) {
  if (!node) return undefined;
  if (node.type === 'word' || node.type === 'number') return node.text.includes('\\') ? undefined : node.text;
  if (node.type === 'raw_string') return node.text.slice(1, -1);
  if (node.type === 'string' && node.namedChildren.every((child) => child.type === 'string_content')) {
    const text = node.text.slice(1, -1);
    return text.includes('\\') ? undefined : text;
  }
  return undefined;
}
