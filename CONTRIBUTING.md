# Contributing to DocsLit

Thanks for your interest in contributing to DocsLit. Contributions to the CLI,
documentation, web components, importer, and tests are welcome.

## Before you start

- Use Node.js 22.22.0 or later.
- Check the open issues and pull requests before starting unrelated work.
- Keep changes focused and add or update tests for behavior that changes.
- Do not include secrets, credentials, or private project data in commits or
  test fixtures.

## Set up the project

```bash
git clone https://github.com/UmbrellaDocs/docslit-cli.git
cd docslit-cli
npm install
```

## Run the tests

Run the complete test suite:

```bash
npm test
```

Run a focused test by name:

```bash
npx vitest run --reporter=verbose -t "testName"
```

DocsLit runs directly as ESM and has no separate compile step.

## Try the CLI locally

Use the CLI entry point from the repository:

```bash
node bin/docslit.js --help
node bin/docslit.js init ./test-docs
cd test-docs
node ../bin/docslit.js dev
```

## Making changes

- Follow the existing module, naming, and test patterns.
- Update directly related documentation and schemas.
- Add focused regression tests in the existing `*.test.js` or `*.test.ts`
  files rather than creating an unrelated test structure.
- Keep error messages actionable and include stable validation codes where
  the existing validator provides them.
- Reuse bundled assets and existing helpers instead of adding runtime network
  dependencies.

The CLI entry point is [bin/docslit.js](bin/docslit.js). Commands live in
[src/](src/), and the built-in web components are in [src/components/](src/components/).

## Dependencies

DocsLit keeps its runtime dependencies few, to limit what a compromised package
could reach. Before adding one, check whether Node.js built-ins or a small module
in `src/` can do the job.

- Add runtime dependencies at an exact version (`npm install --save-exact`).
- Commit the updated `package-lock.json`.
- `npm pack` and `npm publish` generate `npm-shrinkwrap.json` from the lockfile,
  with dev-only packages removed, so users install the versions you tested. Don't
  commit it: `postpack` deletes it, and `.gitignore` excludes it.

## Releasing

GitHub publishes docslit to npm: nobody runs `npm publish` locally, and no npm token is
stored anywhere. Each version on npm gets a provenance statement linking it to the commit
and workflow run that built it, shown on npmjs.com as "Built and signed on GitHub Actions".

1. Run `npm version <x.y.z> --no-git-tag-version` (it updates `package.json` and `package-lock.json`),
   move the changelog's "Unreleased" entries under the new version, and merge to `main`.
2. On GitHub, create a release with the tag `v<x.y.z>` (matching `package.json`) and publish it.
   Tick "Set as a pre-release" to publish under the npm `next` tag instead of `latest`.
3. [.github/workflows/publish.yml](.github/workflows/publish.yml) checks the tag, runs the tests
   and publishes. Watch it in the repository's Actions tab.

### One-time setup

On npmjs.com, open the docslit package → **Settings** → **Trusted Publisher**, choose
**GitHub Actions**, and enter:

| Field | Value |
|---|---|
| Organization or user | `UmbrellaDocs` |
| Repository | `docslit-cli` |
| Workflow filename | `publish.yml` |
| Environment name | `npm` |
| Allowed actions | tick `npm publish` |

npm checks these only when a publish runs, and a new trusted publisher expires if it isn't
used within 2 days, so set it up shortly before a release. Once one release has published
this way, go to **Settings** → **Publishing access**, choose **Require two-factor
authentication and disallow tokens**, and revoke any old npm tokens. Trusted publishing
keeps working; stolen tokens no longer can.

Optional: in the GitHub repository's **Settings** → **Environments** → **npm**, add yourself
as a required reviewer, so each publish waits for your approval after the tests pass.

## Pull requests

Before opening a pull request:

1. Run `npm test`.
2. Review `git diff` and remove unrelated changes.
3. Describe the problem, implementation, and verification performed.
4. Include screenshots or a short recording for visual changes.
5. Update [CHANGELOG.md](CHANGELOG.md) when the change is notable to users.

Pull requests that fix bugs should include a test that reproduces the issue
when practical. Documentation-only changes do not need test runs unless they
affect generated documentation or scripts.

## Reporting issues

Include the following when reporting a bug:

- DocsLit version
- Node.js version
- Operating system
- Command or configuration used
- Expected behavior
- Actual behavior
- Relevant logs or a minimal reproduction
