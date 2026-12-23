# Contributing

## Releases

The `version` in `package.json` decides the release. To release, bump it in a
pull request, with `npm version <major|minor|patch> --no-git-tag-version` so that
`package-lock.json` matches. When the pull request is merged, the `release` job in
`.github/workflows/release.yml` sees a version with no GitHub release yet,
publishes it to npm, tags the commit `vX.Y.Z`, and creates the GitHub release
with generated notes and the system packages. A merge that does not change the
version releases nothing, so several pull requests can share one release.

Choose the version by [semantic versioning](https://semver.org/): a breaking
change bumps the major version (the minor version while it is `0.x`), a new
capability the minor version, and a fix the patch version. A version lower than
the one on npm fails the release. Do not push `v*` tags by hand; the release job
creates them. The `verify` check fails when `package-lock.json` has a different
version from `package.json`.

To retry a failed release, or to check one without publishing, run the workflow
by hand on `main` from the Actions tab. With `dry_run` checked (the default), it
builds the package and the system packages and runs `npm publish --dry-run`
(unless the version is already on npm), and publishes nothing. A version already
on npm is not published again, so a retry only does what is missing. If only
the website, Homebrew or apt/yum notification failed, use "Re-run failed jobs" on the
original run instead: a new run sees the release and stops.

Each release also attaches system packages to the GitHub release, built by
`scripts/release-package.py`: a `.deb` and an `.rpm` for each of amd64 and arm64, a
`tar.gz` for Homebrew, the Homebrew formula, and `SHA256SUMS`. The `.deb` and `.rpm` carry
the Node.js release pinned in `distribution/node.lock.json`, so they need nothing else
installed. Update that file when Node.js has a new release. The `packages` job builds
the packages on every pull request and installs them in clean Ubuntu, Debian, and Rocky
Linux containers. To do the same locally, with `nfpm` and Docker installed:

```
python3 scripts/release-package.py --version v0.0.0 --output /tmp/packages
scripts/check-packages.sh /tmp/packages
```

After the system packages are built, `scripts/package-browser.sh` adds
`ts-rc-profiler_v<version>_browser.tar.gz` and appends its digest to `SHA256SUMS`.
The Node 24 verification job checks the archive against the tested browser build.

Before enabling website notifications, register the profiler in the
[Pages configuration](https://github.com/runtimeconditions/runtimeconditions.github.io/blob/main/tooling/wasm/profilers.json)
with ID `typescript`, repository `runtimeconditions/ts-rc-profiler`, archive
`ts-rc-profiler_{tag}_browser.tar.gz`, checksums `SHA256SUMS` and module `profiler.js`.
Configure `DOCS_REPO_DISPATCH_TOKEN` with permission to dispatch events to
`runtimeconditions/runtimeconditions.github.io`. After publication, `notify-docs`
sends the existing `wasm-release-published` event with the profiler ID and tag.
If the secret is missing, the job logs a notice and skips the notification.

After the release, the `notify-homebrew` and `notify-linux-packages` jobs tell the
homebrew-tools and packages repositories. They need the `package-distribution`
environment and a `HOMEBREW_REPO_DISPATCH_TOKEN` secret, and skip with a notice when
the token is missing.

## Local checks

```
npm ci
npm test
npm run build
```

## Test fixtures

`test/fixtures/node_modules` holds the resources of two real generated binding
packages, `@runtimeconditions/common-integrations` and
`@runtimeconditions/env-configuration`, produced by `ci/generate-typescript.py` in
`runtimeconditions/extensions` against core profile schema 0.4.0. Only the files an
installed package carries are copied: `package.json`, the file manifest, and the
`runtimeconditions/` resources. Refresh them together, and the expected profiles under
`test/fixtures/expected` only after reviewing the change. Each workload under
`test/fixtures/workloads` either has an expected profile or is a named rejection in
`test/profiler.test.ts`.

## Maintainer setup

- The release job runs only in `runtimeconditions/ts-rc-profiler`, so a fork or a personal copy never tries to publish.
- Require the `verify` check on `main`.
- npm publishing uses trusted publishing, so no npm token is stored. On
  npmjs.com, the package's settings under "Trusted publishing" name GitHub Actions,
  organization `runtimeconditions`, repository `ts-rc-profiler`, and workflow
  `release.yml`. Renaming the workflow file breaks this. Once a release has gone
  through, set "Require two-factor authentication and disallow tokens" there,
  and delete the old `NPM_TOKEN` repository secret.
