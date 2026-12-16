# TypeScript dependency

[Docs](../README.md) › Architecture

## Rules

- `typescript` is a regular dependency with a wide range, `>=5.0.0 <7`.
- Only `src/lib/typescript` imports it: the providers behind the opt-in `./typescript` entry point,
  once an adapter calls one of their factories, and `fromTsConfig` from `./config`, once normalize
  awaits its `get()`. Every entry point loads without it, and calling `fromTsConfig(...)` in a
  config loads nothing.
- 5.0 is the lowest version that has the module resolution core relies on. TypeScript 7 ships
  without the JS API.
- CI runs the typecheck and the suite a second time with the lowest version of the range
  installed, so the floor is tested, not assumed: core's source and specs must typecheck on the
  floor as well as on the version the lockfile pins. Raising the floor is a deliberate change to
  the range.
- It is imported as `import ts from 'typescript'`, never `* as ts`: below 5.5 Node finds no named
  exports in it. The suite imports CommonJS packages as Node does, so the floor run catches this.

## Why

- Adapters pass the navigator and analysis providers; the `./typescript` ones read tsconfig files,
  list imports and read exports with TypeScript's API, the way the compiler does. The imports of an
  installed plain JavaScript file are read with `es-module-lexer`, which is much faster than a
  parse, unless the lexer cannot read the file (`tryLexSpecifiers` in `src/lib/typescript/navigator.ts`). Core itself asks
  only the provider contracts, so another provider can replace TypeScript without a change to
  core.
- Workspaces that install core already have their own TypeScript, often pinned by their
  framework. Core must not decide which compiler a workspace uses, and it must not fail an install
  because the workspace's version differs from core's.
- Within the range, npm and pnpm reuse the workspace's copy. Outside it, a second copy is
  installed, which costs disk space but does not break anything.

## Rejected

- A peer dependency: npm fails an install when a peer range does not match instead of installing
  a second copy, which would block workspaces on another TypeScript version.

## Limits

- A TypeScript API newer than the floor fails the floor typecheck when core's own source calls it;
  an API reached in another way fails the floor run only as far as the suite covers it.
- Supporting TypeScript 7 needs another provider (an oxc-based one is the 5.x option), not a wider
  range.

Enforced by: `.github/workflows/verify.yml`, `eslint.config.mts`, `src/entry-points.spec.ts`
Issues: core#133, core#158, core#229
History: core#133 runtime dependency at ~6.0.0 (peer range rejected) → core#158 range >=5.0.0 <7 →
core#229 floor installed in CI, not aliased → 5.0 only the `./typescript` provider imports it
(core#163) → 5.0 `fromTsConfig(...).get()` loads it too
Related: [Shared mappings](shared-mappings.md), [Public API](public-api.md)
