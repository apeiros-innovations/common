# Composable lint workflows

Each linter is an independent reusable GitHub Actions workflow. Call only the
workflows needed by a repository and give each its own file scope, additional
dependency paths, and optional configuration override. These workflows run the tools directly. Lefthook is a
separate local Git-hook integration and is not installed, invoked, or read by CI.

| Workflow            | Tool              | Default scope                                                        |
| ------------------- | ----------------- | -------------------------------------------------------------------- |
| `yamllint.yaml`     | yamllint          | Tracked YAML; excludes templates and generated Mise environments     |
| `markdownlint.yaml` | markdownlint-cli2 | Tracked `.md` and `.markdown`; excludes the generated changelog      |
| `shellcheck.yaml`   | ShellCheck        | Shell extensions and shell shebangs, including extensionless scripts |
| `actionlint.yaml`   | Actionlint        | `.github/workflows/*.yaml` and `.yml`                                |
| `zizmor.yaml`       | Zizmor            | Workflows, local action manifests, and Dependabot configuration      |

All default scopes exclude `node_modules`, `vendor`, `.venv`, and `.mise/locks`.
Zizmor uses online audits by default; `offline: true` is an explicit opt-out.

## Compose the checks

After `v1.1.0` is published, replace `<release-commit-sha>` below with its full
commit SHA. The version comment lets Renovate track releases:

```yaml
name: Lint
on:
  pull_request: {}
  merge_group: {}
  push:
    branches: [main]
permissions:
  contents: read
jobs:
  yaml:
    uses: apeiros-innovations/common/.github/workflows/yamllint.yaml@<release-commit-sha> # v1.1.0
    with:
      files: |
        :(glob)deploy/**/*.yaml
        :(glob)deploy/**/*.yml
        :(glob,exclude)deploy/**/templates/**
      config: .yamllint.yaml
  markdown:
    uses: apeiros-innovations/common/.github/workflows/markdownlint.yaml@<release-commit-sha> # v1.1.0
    with:
      files: |
        README.md
        :(glob)docs/**/*.md
      config: .markdownlint-cli2.yaml
```

Both `files` and `config` are optional. Omitting `files` uses the workflow's
default scope. Omitting `config` uses the policy bundled with the selected
Common release. An explicit config must exist; a missing file fails the linter.
Tool-native nested configuration behavior, such as markdownlint-cli2's
per-directory overrides, still applies.

`files` is a newline-separated list of native **Git pathspecs**. `:(glob)` enables
Git's recursive glob syntax, and `:(glob,exclude)` removes matching files. Git
does not expand brace alternatives: use separate lines for `*.yaml` and `*.yml`.
A custom `files` input replaces the entire default list, including exclusions.
Only tracked, existing regular files are passed to a linter. Deleted files,
symlinks, submodules, and untracked build output are omitted from linter arguments.
Deleted and renamed paths still participate in change detection. An empty or
unaffected scope is a successful no-op; no linter tools are installed or run.

The `lint-files` action checks whether a scope was affected, enumerates its
files, and locates the selected Common release. Its bundled `profiles.json`
defines default scopes and config dependencies once for both preflight and lint
execution. Each workflow owns its tool installation and direct linter
command. Filenames are passed through NUL-delimited lists with no shell
evaluation. markdownlint-cli2 receives literal file paths and `--no-globs`, so
configuration cannot widen the file scope through its `globs` option. Formatting
changes fail CI instead of being committed.

## Change detection and required checks

Change detection is built into each reusable workflow. It compares the event's
commits before installing tools. If no selected file or dependency changed, it
skips installation and lint execution. If the scope was affected, it checks
**all existing files in that scope**. This catches effects on unchanged peers,
such as scripts that source a changed shell file or shared Markdown rules.

| Event or change | Behavior |
| --- | --- |
| Pull request | Compare the PR merge base with the current PR head (the full PR diff). |
| Existing-branch push | Compare the event's `before` and `after` commits, including every pushed commit. |
| Merge queue | Compare `merge_group.base_sha` with `merge_group.head_sha`. |
| Config, workflow, local action, or tool-lock change | Recheck the affected linter's complete file scope. |
| Manual, scheduled, tag, or new-branch run | Check the complete scope. |
| Missing commits, shallow history, or unavailable diff | Check the complete scope; never infer a successful skip. |

The default dependency triggers cover `.github/workflows/**` (including Common
SHA updates and `actions.lock`), `.github/actions/**`, `.mise/**`, and Common's
selector tests. Each profile adds its linter's configuration paths, including
nested Markdown configs. The explicit `config` path is also watched, including
its deletion. Add repository-specific dependencies with `trigger-files`, using
the same Git pathspec syntax as `files`, for example:

```yaml
with:
  files: ":(glob)docs/**/*.md"
  trigger-files: |
    rules/markdown/**
    tools/generate-docs.mjs
  config: .markdownlint-cli2.yaml
```

`trigger-files` extends the built-in triggers. `full-scan: true` bypasses change
detection and checks the complete selected scope. Automatic comparison needs
Git history; the workflows use checkout with `fetch-depth: 0`. A preselected
`full-scan` invocation needs only a single-commit checkout.

The PR comparison deliberately includes earlier commits: adding an unrelated
commit must not turn an earlier lint failure into a successful skip. This does
not reuse a previous passing result or promise to skip a rerun of the same PR.
Such reuse would require a separately validated result cache covering source,
configuration, tool versions, and workflow behavior.

### Skip entire jobs with one preflight

An action runs after its job has acquired a runner. To avoid allocating a
separate runner for each unaffected linter, run `lint-files` in one shared
preflight job and use its `any` output in each caller job's `if`. Common performs
this preflight in its existing shared-action test job. The required aggregate
gate checks the same selection decisions, so intended skips pass and unexpected
skips or preflight failures fail.

For a consumer, the Markdown portion of this pattern is:

```yaml
jobs:
  changes:
    runs-on: ubuntu-24.04
    permissions:
      contents: read
    outputs:
      markdownlint: ${{ steps.markdownlint.outputs.any }}
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
          fetch-depth: 0
      - id: markdownlint
        uses: apeiros-innovations/common/.github/actions/lint-files@<release-commit-sha> # v1.1.0
        with:
          linter: markdownlint
  markdownlint:
    needs: changes
    if: needs.changes.outputs.markdownlint == 'true'
    uses: apeiros-innovations/common/.github/workflows/markdownlint.yaml@<release-commit-sha> # v1.1.0
    with:
      full-scan: true
```

Repeat the preflight step for the linters a repository uses. Pass identical
`files`, `config`, and `trigger-files` overrides to preflight and execution, and
pin both to the same Common release. Common uses a YAML anchor for its custom
YAML scope to avoid duplicating that value. Keep the required aggregate gate
running on every PR and `merge_group`, with the preflight job required to succeed
and each linter's selection boolean included in the gate's `expected` map.

Avoid workflow-level `paths` filters on a required workflow: GitHub can leave its
required check pending when that workflow is skipped. Git diff comparison here
uses the local repository rather than GitHub's path-filter file-list limit.

## Security properties

The selector uses JavaScript argument arrays and NUL-delimited file lists; it
never constructs shell commands from filenames or event values. Commit inputs
must be full hexadecimal SHAs. Diff commands disable external diff programs and
text conversion. The selector needs no token, API requests, or write permissions.
It rejects `pull_request_target` and `workflow_run` invocations; linting belongs
in the unprivileged PR, push, and merge-queue workflows.

Checkout keeps `persist-credentials: false`. Lint workflows retain only
`contents: read`, pinned third-party action SHAs, and trusted Common tool locks.
These controls do not make untrusted code safe on an internal self-hosted runner;
the runner access and isolation requirements below still apply.

GitHub's security reference now recommends native action dependency lockfiles
where available. `.github/workflows/actions.lock` covers action dependencies,
including transitive dependencies; reusable workflow calls still need full SHA
pins. Lockfile adoption and its Renovate update path remain separate work. Any
lockfile change already invalidates these lint selections.

## Runner selection

Common's own CI, release, retry and maintenance jobs use the standard
GitHub-hosted `ubuntu-24.04` runner. Standard hosted runner compute is free for
public repositories; larger runners are billed even when the repository is public.

All five reusable linters, the `workflow-lint.yaml` compatibility wrapper, and
the retained `pr-title-check.yaml` accept an optional `runs-on` string input.
The input is JSON representing a Linux runner label, label array, or native
`group`/`labels` mapping. An empty input selects a default using the **calling
repository's** visibility:

| Caller | Default runner |
| ------ | -------------- |
| Public repository | `ubuntu-24.04` |
| Private repository | Group `gha-shared`, label `gha-linux-k8s` |

This preserves existing private Apeiros consumers without moving their jobs to
billable hosted compute. Private consumers outside Apeiros must select their own
runner explicitly. The wrapper forwards the override to every delegated linter
and uses it for its final aggregate job. An invalid JSON input fails workflow
evaluation rather than silently selecting a different runner.

Select a standard hosted runner explicitly:

```yaml
jobs:
  yaml:
    uses: apeiros-innovations/common/.github/workflows/yamllint.yaml@<release-commit-sha> # v1.1.0
    with:
      runs-on: '"ubuntu-24.04"'
```

Select a consumer-owned runner group:

```yaml
jobs:
  workflows:
    uses: apeiros-innovations/common/.github/workflows/workflow-lint.yaml@<release-commit-sha> # v1.1.0
    with:
      runs-on: '{"group":"my-linux-runners","labels":"linux-x64"}'
```

For a label array, use `runs-on: '["self-hosted","linux","x64"]'` with
conventional self-hosted runners. ARC scale sets use their configured labels;
do not add the unsupported `self-hosted` label to an ARC selector. Selected
runners must support these Linux jobs and Common's locked tool platforms.
Consumers can also pass a JSON repository variable through
`runs-on: ${{ vars.COMMON_RUNS_ON }}`. Their own preflight and aggregate jobs
still need their own `runs-on` selection, as shown in the public-runner example above.

GitHub evaluates runner access and hosted-runner billing in the caller's context.
Calling this public repository does not make hosted compute free for a private
caller or grant access to Apeiros self-hosted runners. Existing consumers need
the Common release containing this input before they can pass it; old SHA pins
keep their previous behavior. Foundry's internal `gha-shared` group continues to
disallow public repositories.

See GitHub's [runner access rules](https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations#how-reusable-workflows-use-runners),
[caller context](https://docs.github.com/en/actions/reference/workflows-and-actions/reusing-workflow-configurations#github-context),
[runner selection syntax](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#jobsjob_idruns-on),
[JSON expressions](https://docs.github.com/en/actions/reference/workflows-and-actions/expressions#fromjson),
and [Actions billing](https://docs.github.com/en/billing/concepts/product-billing/github-actions).

## Versions and permissions

The selected Common release owns the linter versions, runtime versions, locks,
and default configuration. Each workflow installs only its tools from Common's
Mise manifest with `--locked`, then runs those installed binaries against the
consumer checkout. The consumer does not need Mise configuration or Lefthook.
The workflow pins the mise CLI separately from the action SHA and selects the
`ci` environment through `mise_env`. Renovate groups both pins in its
`mise setup` PR. Updating the Common workflow SHA brings those pins, tool
versions and defaults to the consumer together.

The workflows require only `contents: read`. Checkout does not persist
credentials. Zizmor receives the read-only token for online audits; other
linters need no token or secrets. No workflow requests OIDC or write access.

`workflow-lint.yaml` remains as a compatibility wrapper for existing callers. It
delegates to the individual Actionlint, ShellCheck, and Zizmor workflows, using
Common's locked tools and defaults. Its final `lint` job preserves the aggregate
check and fails if any delegated job fails or is cancelled. New callers compose
the individual workflows to set independent scopes and configuration overrides.
Common's CI calls the five workflows directly, without running the wrapper again.
Its YAML scope includes the new interfaces and the compatibility wrapper;
expansion to other legacy YAML is a separate cleanup.

### Choosing where to install actionlint and Zizmor

Use the individual workflows when each check has its own required status.
Before removing a consumer's mise pins, check its tasks, scripts and local
hooks. For example, `lefthook.github.yaml` resolves actionlint, ShellCheck and
Zizmor through the consumer's mise environment. Keep those local pins while
the hooks use them.

If a caller needs both tools in one job and has a single required status,
use the following sequence.

1. Run `lint-files` once per profile at the same pinned Common SHA. Keep each
   `any` and `file-list` output separate. Skip setup if both scopes are empty.
2. Select `aqua:kjanat/actionlint` and `aqua:koalaman/shellcheck` for actionlint,
   and `aqua:zizmorcore/zizmor` for Zizmor. Set `MISE_ENABLE_TOOLS` to the
   selected tools and run one locked install from `common-directory`. Use the
   same trust path and CI environment as the [actionlint workflow](../.github/workflows/actionlint.yaml).
3. Run each selected CLI in its own blocking step against its NUL-delimited
   file list and matching configuration. Follow the [Zizmor workflow](../.github/workflows/zizmor.yaml)
   for GitHub annotations and audit mode. Restrict the read-only audit token
   to the online Zizmor step.

To check both CLIs locally from a trusted Common checkout, run the offline
smoke tests below. These tests exercise clean workflows, findings and invalid
configuration. The Node-only selector suite covers empty scopes separately.

```sh
mise install --locked aqua:kjanat/actionlint aqua:koalaman/shellcheck aqua:zizmorcore/zizmor node
mise exec -- node --test tests/lint-files/workflow-cli.mjs
```

### Auditing private action dependencies

GitHub's permission to download a private shared action does not give the
caller's `GITHUB_TOKEN` API access to that repository. Zizmor needs API access
for its online audits. To audit private dependencies, use an existing GitHub
App installed on the required repositories:

```yaml
jobs:
  zizmor:
    uses: apeiros-innovations/common/.github/workflows/zizmor.yaml@<release-commit-sha> # v1.1.0
    with:
      audit-repositories: actions
    secrets:
      audit-app-client-id: ${{ secrets.BOT_CLIENT_ID }}
      audit-app-private-key: ${{ secrets.BOT_APP_PRIVATE_KEY }}
```

The token has only `contents: read` on the named repositories in the caller's
owner and is revoked after the job. It is created only when an online audit
needs to run, after tool installation. Omit `audit-repositories` to use the
default token. Requesting private access without credentials fails the check.

See [Zizmor's private-repository troubleshooting](https://docs.zizmor.sh/troubleshooting/)
and [GitHub App token inputs](https://github.com/actions/create-github-app-token#inputs).

## Releases and Renovate

Release Please owns the changelog, tags, and GitHub releases. The composable
lint workflows target `v1.1.0`, following the existing `v1.0.1` release. A
one-time `Release-As: 1.1.0` commit footer selects this version and supersedes
the earlier 0.x proposal. Existing release tags remain unchanged. The release
manifest continues to describe the last published version until the release PR
updates it. Subsequent releases use normal semantic versioning: fixes increment
patch, features increment minor, and breaking changes increment major. No
permanent `release-as` configuration is used.

Use the [Common Renovate preset](https://github.com/apeiros-innovations/renovate-config/blob/main/docs/common-tooling.md)
after generic tooling presets. It groups Common workflow updates and permits
all update levels to automerge after required CI passes. Existing version-pinned
consumers can move forward from `v1.0.1` to `v1.1.0` through normal Renovate
updates; no historical-version exclusions are needed. Consumers following
`main` need an explicit migration to a release SHA with a version comment.
Adopting the new individual workflow paths is also an explicit migration. Local
Lefthook remotes can be updated independently of the CI workflows.

Publishing a release does not itself schedule the self-hosted Renovate job.
Release-triggered scheduling remains a separate integration.

References: [workflow syntax and diff comparisons](https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax#git-diff-comparisons),
[secure use](https://docs.github.com/en/actions/reference/security/secure-use),
[workflow dependency lockfiles](https://docs.github.com/en/actions/concepts/security/workflow-dependency-lockfiles),
[Git diff](https://git-scm.com/docs/git-diff),
[checkout history](https://github.com/actions/checkout#fetch-all-history-for-all-tags-and-branches),
[Git pathspecs](https://git-scm.com/docs/gitglossary#Documentation/gitglossary.txt-aiddefpathspecapathspec),
[Mise locked tools](https://mise.jdx.dev/dev-tools/mise-lock.html),
[markdownlint-cli2](https://github.com/DavidAnson/markdownlint-cli2),
and [reusing workflows](https://docs.github.com/en/actions/how-tos/reuse-automations/reuse-workflows).
