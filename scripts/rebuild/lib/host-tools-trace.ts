// The candidate root's host-tools trace (`86-candidate-root.ts --trace-tools`,
// `_docs/16-rebuild.md` → Candidate root): the same steps as the trace of
// `24-clean-root.ts`, which wrote the 1.313 list. 24 keeps its own copy,
// because the unregister-run record (`59`) binds the digest of its source.

import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
	fileDigest,
	type RootLayout,
	traceCandidates,
	tracedNames,
	writeTraceFolder,
} from "./build-root";

/** The log every trace wrapper appends its name to. */
export function traceLog(layout: RootLayout): string {
	return join(layout.logs, "host-tools.log");
}

/** The first line a tool prints for --version, or a note when it prints none. */
function versionLine(path: string): string {
	const r = spawnSync(path, ["--version"], {
		encoding: "utf8",
		timeout: 10_000,
		env: { NODE_ENV: "production", PATH: "/usr/bin:/bin" },
	});
	const line = `${r.stdout ?? ""}\n${r.stderr ?? ""}`
		.split("\n")
		.map((l) => l.trim())
		.find((l) => l.length > 0);
	return line ?? "(no --version output)";
}

/** Prove the trace wrappers log: one wrapper run in the root's temp folder must leave its name. */
export function traceSelfTest(layout: RootLayout): void {
	const dir = join(layout.tmp, "trace-self-test");
	const log = join(dir, "log");
	writeTraceFolder(join(dir, "bin"), log, [
		{ name: "probe", real: "/usr/bin/true" },
	]);
	spawnSync("/bin/bash", ["-c", "probe"], {
		env: { NODE_ENV: "production", PATH: join(dir, "bin") },
	});
	if (!existsSync(log) || tracedNames(readFileSync(log, "utf8")).probe !== 1)
		throw new Error("host-tools: the trace wrapper did not log its run");
	rmSync(dir, { recursive: true, force: true });
}

/** The trace build's record: the tools the build ran, each pinned by name, file, version line and digest. */
export function traceRecord(layout: RootLayout): Record<string, unknown> {
	const log = traceLog(layout);
	const calls = tracedNames(existsSync(log) ? readFileSync(log, "utf8") : "");
	const candidates = traceCandidates();
	const tools = Object.keys(calls).map((name) => {
		const c = candidates.find((x) => x.name === name);
		if (!c)
			throw new Error(`host-tools: traced ${name} is no longer on this Mac`);
		return {
			name,
			path: c.real,
			sha256: fileDigest(c.real) ?? "",
			version: versionLine(c.real),
		};
	});
	return {
		calls,
		evidence: "executed",
		not_seen:
			"A call by absolute path bypasses the wrappers, and Xcode runs its own tools from its folders; a system tool outside the listed ones is not logged.",
		system_tools_listed: traceCandidates("/nonexistent").map((c) => c.real),
		tools,
		wrapped: candidates.length,
	};
}
