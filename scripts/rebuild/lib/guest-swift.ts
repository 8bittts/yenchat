// Compile a tool on this Mac for a guest, which has no developer tools.

import { spawnSync } from "node:child_process";

/** What stops such a tool on a Mac that is not a virtual machine. */
export const GUEST_ONLY = "scripts/rebuild/lib/guest-only.swift";

export function compileForGuest(
	out: string,
	sources: string[],
	linked: string[] = [],
): void {
	const built = spawnSync(
		"/usr/bin/xcrun",
		[
			"swiftc",
			"-target",
			"arm64-apple-macos27.0",
			"-o",
			out,
			...sources,
			...linked.flatMap((arg) => ["-Xlinker", arg]),
		],
		{ encoding: "utf8" },
	);
	if (built.status !== 0)
		throw new Error(`the tool does not compile: ${built.stderr.slice(-600)}`);
}
