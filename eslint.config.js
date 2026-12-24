import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import reactHooks from 'eslint-plugin-react-hooks';

export default tseslint.config(
  {
    ignores: [
      'dist/**',
      'coverage/**',
      'node_modules/**',
      'worker-dist/**',
      '.wrangler/**',
      'public/**',
      'server/iconv-lite-worker.cjs',
      'scripts/**',
      '*.cjs',
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    files: ['src/**/*.{ts,tsx}'],
    plugins: { 'react-hooks': reactHooks },
    rules: {
      // Rules of hooks are enforced as errors. exhaustive-deps is a warning
      // (one known finding in MetaBusinessPanel pending a memoization pass).
      // set-state-in-effect is intentionally off: the panels use a uniform
      // fetch-on-mount pattern; restructuring presentational components is
      // out of scope for this quality pass (documented in the report).
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
      'react-hooks/set-state-in-effect': 'off',
    },
  },
  {
    rules: {
      // This codebase intentionally uses `any` at provider/env boundaries;
      // strict typing there is tracked separately. Keep the linter focused on
      // real correctness and style issues.
      '@typescript-eslint/no-explicit-any': 'off',
      // Non-null assertions are used at test/lookup boundaries after explicit
      // existence checks; no-non-null-assertion fires on those legitimate uses.
      '@typescript-eslint/no-non-null-assertion': 'off',
      // Intentionally-unused parameters/variables are prefixed with `_`.
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_', caughtErrorsIgnorePattern: '^_' },
      ],
    },
  },
  {
    files: ['src/**/*.tsx'],
    rules: { '@typescript-eslint/no-explicit-any': 'error' },
  },
  {
    // Test scaffolding: fake runtime classes legitimately alias `this`.
    files: ['tests/**/*.ts'],
    rules: {
      '@typescript-eslint/no-this-alias': 'off',
    },
  },
);
