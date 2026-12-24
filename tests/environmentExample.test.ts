import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

it('documents literal environment lookups in the app and operator scripts', () => {
  const example = readFileSync('.env.example', 'utf8');
  const documented = new Set([...example.matchAll(/^(\w+)=/gm)].map((match) => match[1]));
  // Worker bindings, Vite built-ins and the OS temp directory are not user settings.
  const provided = new Set(['DB', 'ASSETS', 'R2', 'DEV', 'PROD', 'TEMP']);
  const files = [
    ...readdirSync('.').filter((name) => name.endsWith('.ts')),
    ...['api', 'src', 'server', 'scripts'].flatMap((dir) =>
      readdirSync(dir, { recursive: true, encoding: 'utf8' })
        .filter((name) => /\.(tsx?|m?js)$/.test(name))
        .map((name) => join(dir, name)),
    ),
  ];
  const missing: string[] = [];
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    for (const [, key] of source.matchAll(/\b(?:env|salesEnv)(?:\??\.|\??\.?\[['"])([A-Z][A-Z_0-9]+)\b/g)) {
      if (!provided.has(key) && !documented.has(key)) missing.push(file + ' ' + key);
    }
  }
  expect(missing).toEqual([]);
});
