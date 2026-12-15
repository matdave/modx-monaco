import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const source = resolve(root, 'node_modules/monaco-themes/themes');
const destination = resolve(root, 'assets/components/monaco/themes');

if (!existsSync(source)) {
  console.error(`Theme source directory not found: ${source}`);
  process.exit(1);
}

mkdirSync(destination, { recursive: true });

for (const entry of readdirSync(source)) {
  if (entry === '.gitignore') continue;
  cpSync(resolve(source, entry), resolve(destination, entry), { recursive: true, force: true });
}
