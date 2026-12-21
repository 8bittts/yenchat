# YEN Tests

Behavior and release verification tests for YEN.

## Running Tests

```bash
bun run test
bun run test:policy
bun run test:prod
bun run test:ide-integration
```

## Test Surfaces

- `bun run test`: deterministic local behavior/runtime regressions in `tests/*.test.ts` and `tests/*.test.tsx`.
  It is `bun test --parallel=8`, which spreads the files over eight worker processes; plain `bun test` runs the same files one after another in one process and takes about five times as long.
  Eight workers leave cores free for a native build that runs beside the tests.
  A file must not read state another file leaves behind, and a fixed port or a fixed path under the home folder is shared by every worker.
- `bun run test:policy`: editorial and shipped-data policy gates that should not run on every default test pass.
  Documentation-copy contracts live in `tests/154-documentation-contracts.policy.ts`.
- `bun run test:prod`: live production probes against `https://yen.chat` and the GitHub Release it points to.
- `bun run test:ide-integration`: opt-in managed-debugger, remote, and devcontainer IDE integration coverage in `tests/*.integration.ts`; it is not part of default `bun test` or `/update-yen`.

## Key Live Suites

- `tests/10-production.prod.ts`: download/update pipeline smoke checks.

## Philosophy

Only test silent breakage. If you'd notice it by visiting the site or from a failed workflow, it doesn't need a test.

Any test whose assertions live inside a loop over a discovered set — themes, personas, files, routes — must assert the set is non-empty before the loop.
Without that floor an input that goes missing or stops parsing collapses every assertion to zero and the test still reports PASS, which is worse than having no test.
`tests/76-theme-contrast-gates.test.ts` and `tests/125-lint-swift-view-modifiers.test.ts` carry the pattern.
The same rule applies to scripts that scan a tree: see the scanned-file floor in `scripts/41-lint-swift-view-modifiers.sh`.

Do not use `bun test` for source-text/doc-copy parity checks, editorial policy checks, or live production probes. Keep those in purpose-built verification scripts or separate entrypoints so the default suite stays focused on local behavior regressions.

The one carve-out is a **process guardrail**: a test that reads a shipped doc in order to prove a _gate_ still exists and still fails closed, not to police its wording.
`tests/119`/`tests/120` spawn the real vendor and release scripts and assert non-zero exits; the doc reads there exist because the `/update-yen` skill files ARE the executable procedure.
The line is intent — asserting a gate's behavior is in scope, asserting prose is not.
Two rules keep that carve-out honest: mirror-parity proves copies match each other and never that they match reality, so `tests/120` also resolves every `tests/` path those surfaces advertise against the real directory; and every such scan needs a per-surface non-empty floor, because one global counter lets a surface go silently empty.

Use `.integration.ts` only for process-spawning IDE coverage that is too slow or environment-sensitive for the default lane. Keep cheap unit/contract coverage in `.test.ts`.

`yen ide` tests create temps through `tests/fixtures/ide-temp.ts` (`createIdeTemp()`), never `mkdtempSync(join(tmpdir(), ...))`.
The harness deletes those directories after each test and tears down any process whose argv contains the path.
`tests/146-ide-temp-harness.test.ts` fails the suite if an ide test file goes back to raw `mkdtemp`.
The same call sets the time limits for the file: a 30-second default for each test and each cleanup hook, because Bun's 5-second default fails healthy CLI tests on a loaded machine.
A test that chains many CLI calls or waits on a daemon passes `IDE_CLI_SLOW_TEST_TIMEOUT_MS` as its `timeout`, never a number; `tests/170-cli-test-limits.test.ts` proves the limits and refuses a numeric one.

A test process never holds a live provider credential.
`bun test` skips `.env.local` but inherits the shell, and the operator shell exports `RESEND_API_KEY`; `tests/01-preload.ts` strips every credential-shaped variable before any file loads, and `tests/160-credential-strip.test.ts` asserts that strip.
A test that needs a provider injects a fake client, and a test whose behavior depends on `new Date()` pins the clock with `setSystemTime` — guarding only the assertion still runs the side effect, which is how a Monday run once sent a real production email.

A test process never writes into the home directory of whoever runs the suite.
`tests/01-preload.ts` creates a scratch directory and points `YEN_IDE_STATE_DIR`, `YEN_AGENTS_STATE_DIR`, `HISTFILE`, `GH_CONFIG_DIR` and the npm cache and user config into it.
Under `--parallel` the preload runs again for each file, so each file gets its own directory, removed after that file; without it, every file in the run shares one.
A test that asserts on IDE state still passes its own `YEN_IDE_STATE_DIR`.
It also puts two kinds of shim first on `PATH`: a `gh` that always fails, so a test does not reach GitHub, and Go tool wrappers that run the real tool with a scratch `HOME`, `GOTOOLCHAIN=local` and `GOPROXY=off`.
A test that needs `gh` puts its own fake earlier on `PATH`.
Two spawn forms look past the shims: `Bun.spawn` and `Bun.spawnSync` without `env` find the command on the `PATH` the process started with, and a login shell (`bash -lc`) reorders `PATH` through `path_helper`.
Spawn such a tool through `node:child_process` or pass `env`, and give a login-shell step a scratch `HOME`.
The variables reach every child in every form, so a real `gh` reached that way still finds no login.
`tests/201-test-home-isolation.test.ts` runs the IDE commands and tools with an empty `HOME` and fails if any file lands there.

`bun test` evaluates JavaScript in UTC, while a child process it starts, such as `date` or a shell script, uses the machine's local time.
A test that builds a date tag a shell script will resolve takes it from the same `date` command the script uses, never from `new Date()`; `dateTag()` in `tests/119-vendor-process-guardrails.test.ts` is the pattern.
Pinning the clock does not help there, because the child never sees the pinned time.

At a test's time limit Bun sends `SIGTERM` to a `spawnSync` child, so the call returns `status: null`; read that as the limit, not as the command's own result.
Under Claude Code (`CLAUDECODE=1`) `bun test` prints failures and totals only; add `--reporter=junit --reporter-outfile=<file>` for a line and a time per test.

Before removing copy or metadata from a page, search `tests/` for each removed phrase, because many guardrails assert on page source.
The `test:prod` lane reads the live site, so a phrase removed there fails only after the next deploy.
