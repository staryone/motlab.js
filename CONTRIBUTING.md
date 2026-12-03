# Contributing

## Setup

motlab.js is developed on Node 24 (see `.nvmrc`).

```sh
npm install
```

## Checks

```sh
npm test               # Node tests
npm run typecheck      # JSDoc types, with the core checked without DOM or Node types
npm run test:types     # makes types/ from the JSDoc and compiles a TypeScript user of the package
npm run test:browser   # runs test/browser in headless Chrome or Edge; set BROWSER to pick one
```

CI runs these on every push and pull request to `main`, the browser checks in headless Chrome on Linux, along with
`npm pack --dry-run`, `publint` and `@arethetypeswrong/cli`.

## Layout

| Path | Contents |
|---|---|
| `src/index.js` | The core entry. It never touches the DOM or Node APIs, so it runs in browsers, workers and Node. |
| `src/core/` | Core modules. |
| `src/renderer/` | Renderers, imported as `motlab.js/renderer/<name>`. |
| `src/addons/` | Optional modules, imported as `motlab.js/addons/<name>`. |
| `src/adapters/` | Adapters to libraries you install yourself, imported as `motlab.js/adapters/<name>`. |
| `docs/` | Documents for users. |
| `test/` | Node tests, and in `test/browser` the checks that need a browser. |
| `types/` | Type declarations made by `npm run types` when packing; not kept in the repository. |

## Rules

- `dependencies` in `package.json` stays empty; `test/package.test.js` fails otherwise.
- The libraries the adapters use are optional `peerDependencies`, and `devDependencies` only so the tests can run
  them. An adapter takes its library as an argument instead of importing it.
- Code is plain ES modules with JSDoc types and no build step.
- Every frame must be a pure function of time. New nodes and addons come with tests, and scenes that use them pass
  `verify`.
- Public API changes are written in [llms.txt](llms.txt) and [CHANGELOG.md](CHANGELOG.md), and follow
  [docs/stability.md](docs/stability.md).
