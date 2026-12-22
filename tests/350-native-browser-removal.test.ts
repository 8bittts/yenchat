import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
	MANIFEST_TSV,
	parseManifestTsv,
} from "../scripts/rebuild/lib/host-inherited";
import { applyDiff, gitBlobId } from "../scripts/rebuild/lib/tracked-diff";

// Version 2.000 has no browser inside the terminal: a link opens in the user's
// default browser. These are the native contracts of that removal, read from
// the sources because nothing compiles here: no native source names a browser
// preview type, the `yen web` listener, a browser link setting or the reply
// files; the engine patch plan carries no browser link patch and no focus
// deferral that only the browser window needed; and the run lists name no
// browser suite.

const repoRoot = process.cwd();
function read(rel: string): string {
	return readFileSync(join(repoRoot, rel), "utf8");
}

/** The pinned upstream blob of an inherited copy in the tracked host. */
function pinnedUpstreamBlob(path: string): string {
	const entry = parseManifestTsv(read(MANIFEST_TSV)).entries.find(
		(e) => e.host === `yen-app/inherited/${path}`,
	);
	expect(entry, `${path} is in the host list`).toBeDefined();
	return entry?.blob ?? "";
}

describe("native browser removal", () => {
	test("a terminal link opens with the default application in the tracked host", () => {
		const app = read("yen-app/inherited/macos/Sources/YEN/Ghostty.App.swift");
		const openURL = app.slice(
			app.indexOf("private static func openURL("),
			app.indexOf("private static func openUntrustedURL("),
		);
		expect(openURL).toContain("if action.kind == .osc8 {");
		expect(openURL).toMatch(
			/if action\.kind == \.osc8 \{\n\s+return openUntrustedURL\(action\.url\)\n\s+\}/,
		);
		expect(openURL).toMatch(
			/\n\s+\/\/ Open with the default application for the URL\n\s+NSWorkspace\.shared\.open\(url\)\n\s+return true\n\s+\}\s*$/,
		);
	});

	test("each edited inherited copy still reverses to its pinned upstream blob", () => {
		for (const [path, upstreamPath] of [
			["macos/Sources/YEN/Ghostty.App.swift", "Ghostty.App.swift"],
			[
				"macos/Sources/Features/Terminal/BaseTerminalController.swift",
				"BaseTerminalController.swift",
			],
		] as const) {
			const copy = read(`yen-app/inherited/${path}`);
			const diff = read(`yen-app/derivations/${path}.diff`);
			const upstream = applyDiff(copy, diff, true);
			expect(gitBlobId(Buffer.from(upstream, "utf8")), upstreamPath).toBe(
				pinnedUpstreamBlob(path),
			);
		}
	});
});
