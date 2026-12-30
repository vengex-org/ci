# vengex-org/ci

Shared GitHub Actions for the vengex Nx + bun monorepos. One reusable workflow checks the affected
projects and deploys the affected apps to Coolify. A second one deletes old images from ghcr.

This repository is public because repositories in other organizations call it. It holds no
secrets: callers pass their own.

## Pipeline

```yaml
# .github/workflows/ci.yml in a consumer repo
name: CI
on:
  pull_request:
  push:
    branches: [master]
  workflow_dispatch:
    inputs:
      environment:
        description: Environment to redeploy from master
        type: choice
        options: [staging, production]
        required: true

concurrency:
  # The event is part of the group, so a push never replaces a pending production dispatch.
  group: ci-${{ github.event_name }}-${{ github.event.pull_request.number || github.ref }}
  cancel-in-progress: ${{ github.event_name == 'pull_request' }}

jobs:
  pipeline:
    uses: vengex-org/ci/.github/workflows/nx-pipeline.yml@v1
    permissions:
      contents: write
      packages: write
      actions: read
    with:
      environments: '{"staging":"auto","production":"manual"}'
      dispatch-environment: ${{ inputs.environment }}
      coolify-url: https://coolify.example.com
      postgres: '{"image":"postgres:18-alpine","user":"postgres","password":"postgres","db":"postgres","port":5432}'
      setup: tools/ci-setup.sh
    secrets:
      PACKAGES_TOKEN: ${{ secrets.VENGEX_PACKAGES_TOKEN }}
      COOLIFY_READ_TOKEN: ${{ secrets.COOLIFY_READ_TOKEN }}
      # Only runs on master (push or dispatch) deploy; pull requests and other refs get no deploy token.
      COOLIFY_TOKEN: ${{ github.ref == 'refs/heads/master' && secrets.COOLIFY_TOKEN || '' }}
      SENTRY_AUTH_TOKEN: ${{ github.ref == 'refs/heads/master' && secrets.SENTRY_AUTH_TOKEN || '' }}
      RUNNER_PICKER_TOKEN: ${{ secrets.RUNNER_PICKER_TOKEN }}
```

The deploy tokens have to be repository secrets. A job of a workflow called from another repository
cannot read the caller's environment secrets, so they cannot be scoped to an environment. The
`release` job uses them only for pushes and dispatches on master, and the caller above does not
pass them to pull request runs. Anyone who can open a pull request in the repository could still change the
calling workflow to read them, as with any repository secret.

What one run does:

- `prepare` finds the affected Nx projects. The base is the last green run on master, or the merge
  base for a pull request. With no green run yet, every project counts as affected. It then plans
  which apps to build and deploy.
- `pipeline-checks` runs `inputs.targets` (default `lint format:check typecheck test build`) on the
  affected projects. Repo-specific checks belong in Nx targets, so the workflow stays the same in
  every repo.
- `build` runs for pull requests from the same repository. It builds the image of every affected
  app without pushing it, and checks the app's Coolify resources with a read-only token.
- `release` runs for a push to master or a dispatch on master. It builds the image on a native
  runner and waits for this run's `pipeline-checks` job. Once the checks pass, it pushes
  `<image>:<env>-<sha>`, deploy it to Coolify, wait for the result and the health check, and move
  the git tag `deployed/<env>/<app>`.

Environments:

- `auto`: a push to master deploys the apps changed since `deployed/<env>/<app>`.
- `manual`: only a `workflow_dispatch` on master deploys. A dispatch always rebuilds and
  redeploys every app of the named environment. Use it after changing a repository variable that
  is baked into an image.

A fork pull request gets no secrets, so it builds no image. A deploy is never cancelled halfway.

Inputs are listed with their defaults in `.github/workflows/nx-pipeline.yml`. The caller's `permissions` are the most any job may get: each job of the pipeline asks only for
what it needs, so a pull request run never writes. A dispatch from a branch other than master fails
in `prepare`. The timeouts must
nest: `wait-timeout` must be greater than `checks-timeout`, and `release-timeout` must be at least
`build + wait + deploy`. `prepare` fails when they do not.

## Deployable apps

An app is deployable when its `project.json` declares `metadata.deploy`. Adding an app means adding
this block, with no workflow change:

```json
{
  "metadata": {
    "deploy": {
      "name": "web",
      "image": "ghcr.io/vengex-org/example-web",
      "dockerfile": "apps/web/Dockerfile",
      "context": ".",
      "platform": "linux/arm64",
      "prebuild": "@example/query:generate",
      "secrets": ["packages", "sentry"],
      "environments": {
        "staging": {
          "coolify": "<coolify application uuid>",
          "buildArgs": { "VITE_SERVER_URL": "${vars.STAGING_SERVER_URL}" },
          "health": { "url": "https://staging.example.com/health", "commit": true }
        }
      }
    }
  }
}
```

- `name` is the app's name in tags and logs, matching `[a-z0-9-]+`.
- `platform` is either `linux/arm64` or `linux/amd64`. It is built on the matching native runner,
  never with QEMU.
- `prebuild` is an Nx target run on the runner before `docker build`.
- `secrets` lists the BuildKit secrets the Dockerfile mounts:
  - `packages` is mounted as `vengex_packages_token`.
  - `sentry` is mounted as `sentry_auth_token`. Pull request builds do not mount it, so the
    Dockerfile must treat it as optional and skip the upload without it.
- `cache` (optional, default `max`) sets how the image build uses the BuildKit registry cache
  `<image>:buildcache-<env>`: `max` and `min` read it and write it back (`mode=max` or `mode=min`),
  `read` only reads it, `off` neither reads nor writes it. Pull request builds never write it. Use
  `read` or `off` when exporting or importing the cache costs more than rebuilding the layers.
- Every build gets the build args `BUN_VERSION` (from `packageManager`), `ENVIRONMENT` and
  `GIT_COMMIT`. `${vars.NAME}` reads a repository variable. Never put a secret there: build
  args end up in the image and the logs.
- With `health.commit: true`, the response body must contain the deployed commit as `"commit"`.

## Before the first run

- Every deploy environment exists under Settings > Environments, and its deployment branches are
  limited to `master`.
- `PACKAGES_TOKEN` is a read-only token for the `@vengex-org` packages. Pull requests from the
  repository run their own install scripts and Nx targets with it, so it must not grant more.
- `COOLIFY_READ_TOKEN` is a repository secret holding a read-only Coolify token. Without it, the
  pull request preflight is skipped with a warning.
- Each Coolify resource is a Docker Image application whose image name equals `image`.

## Runners

The first job, `pick-runner`, runs on `ubuntu-latest` and chooses where every other job of the run
(and both jobs of the image cleanup) runs. The self-hosted runner is `self-hosted-runner` (input,
default `gaming-pc`; it has to be a runner of the organization that also carries a label of that name). The
order:

1. The runner is online and runs no job: the self-hosted runner.
2. Otherwise, the hosted minutes the organization used this month are below `ACTIONS_FREE_MINUTES`
   minus `ACTIONS_RESERVE_MINUTES`: GitHub-hosted runners.
3. Otherwise: the self-hosted runner, even when it is offline or busy. The jobs queue until it is free
   (GitHub cancels a job that waited 24 hours).

With `self-hosted-only: true` (input of `nx-pipeline`, default `false`) nothing is chosen: every job,
`pick-runner` included, runs on the self-hosted runner, and the run waits while it is offline. Use it
when GitHub assigns no hosted runners. A caller that passes
`self-hosted-only: ${{ vars.SELF_HOSTED_ONLY == 'true' }}` can switch it with a repository variable.
Fork pull requests then run on that machine too, so never set it in a public repository. An empty
`self-hosted-runner` turns the switch off.

GitHub-hosted means `ubuntu-latest` for `prepare` and `pipeline-checks`, and the native runner of the
app's platform for `build` and `release` (`ubuntu-24.04-arm` for `linux/arm64`, `ubuntu-latest` for
`linux/amd64`).

- `RUNNER_PICKER_TOKEN` is a secret the caller passes. Use a fine-grained personal access token of
  the organization with the organization permissions Self-hosted runners: read and Administration:
  read. The built-in `GITHUB_TOKEN` cannot read either.
- `ACTIONS_FREE_MINUTES` (default 2000) and `ACTIONS_RESERVE_MINUTES` (default 60) are repository
  variables of the caller. GitHub's API reports the minutes used, not the included quota, so the
  quota is configured here. The sum covers all minute items of the month in the organization's usage
  report (`grossQuantity`, before discounts), not only this repository.
- `pick-runner` never fails the run, since a failed first job would skip every other job. When the
  token is missing, an API call fails, or a variable is not a non-negative integer (or the reserve
  is not below the free minutes), it uses GitHub-hosted runners and prints a warning naming the cause.
- A runner of that name that lacks a label of the same name cannot receive jobs: it counts as not
  available, with a warning.

On the self-hosted runner `build` and `release` set up QEMU first, so an x64 machine can build
`linux/arm64` images. An emulated build is several times slower than a native one, so raise
`build-timeout` and `release-timeout` to match. There the release runs as the job
`release-after-checks`, which starts only after `pipeline-checks` passed instead of building while
the checks run. Release jobs that waited on the runner would otherwise keep the checks queued. On
hosted runners the job is `release`.

The bun install cache key includes the runner kind, so a hosted runner never restores the paths of a
self-hosted one.

A self-hosted runner needs Docker for the Postgres the checks start, published on its `localhost`.
When it mounts `/nx`, `actions/setup` keeps the Nx cache and workspace data in
`/nx/<owner>/<repo>/`, so later runs read unchanged targets from the cache. Every job that runs there,
pull requests included, writes to that cache, so give such a runner only to repositories whose
pull requests come from people with write access. On the self-hosted runner, `build` also runs a pull
request's own Dockerfile on that machine, which has QEMU registered in its kernel. `release`
builds its `prebuild` without the Nx cache, so nothing a pull request wrote reaches a pushed image.

On a self-hosted runner `build` and `release` set `DOCKER_CONFIG` to the job's temp directory, so
jobs running side by side on one machine keep their buildx builder and ghcr login apart. Docker's
CLI plugins must then be installed system wide or in `~/.docker/cli-plugins`, which the job links
in. Each job removes its builder at the end; layers come from the registry build cache on the next
run, unless the app sets `cache` to `off`. QEMU stays registered on the machine.

## Image cleanup

```yaml
# .github/workflows/ghcr-cleanup.yml in a consumer repo
on:
  schedule:
    - cron: "0 3 * * 1"
  workflow_dispatch:
jobs:
  cleanup:
    uses: vengex-org/ci/.github/workflows/ghcr-cleanup.yml@v1
    permissions:
      contents: read
      packages: write
    secrets:
      PACKAGES_TOKEN: ${{ secrets.VENGEX_PACKAGES_TOKEN }}
      RUNNER_PICKER_TOKEN: ${{ secrets.RUNNER_PICKER_TOKEN }}
```

- Untagged images are deleted after 1 day.
- Tagged images older than 30 days are deleted, but the newest 10 per package are always kept.
- These images are never deleted:
  - `buildcache-*` tags.
  - The old `staging`, `production` and `latest` tags.
  - Every image a `deployed/<env>/<app>` tag points to.
- With no deployed tag at all the run fails, since it cannot tell which images are live.
- Each package must grant the repository Admin under "Manage Actions access".
- Run with `dry-run: true` first.

## Versions

Callers use `@v1`, a tag that moves with every compatible release. Every release also has a fixed
`v1.x.y` tag. To pin a commit instead, use the commit SHA of a release.
