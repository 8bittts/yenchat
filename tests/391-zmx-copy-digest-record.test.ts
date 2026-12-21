import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// The first persistent pane after each launch used to map and hash the whole
// bundled zmx to name its digest copy. The digest is now recorded with the
// bundled file's size and modification time (and its path and file number),
// so a launch needs one stat of the bundled file and one small read; the file
// is hashed again only when one of them differs. Nothing compiles here, so
// these are source contracts; PersistentSessionsTests proves the behavior.

const repoRoot = process.cwd();
const sessionsSwift = join(
	repoRoot,
	"yen-terminal/overlays/macos/Sources/Features/Sessions/PersistentSessions.swift",
);
const sessionsTests = join(
	repoRoot,
	"yen-terminal/overlays/macos/Tests/Sessions/PersistentSessionsTests.swift",
);

function bodyOf(source: string, signature: string): string {
	const start = source.indexOf(signature);
	expect(start).toBeGreaterThanOrEqual(0);
	return source.slice(start, source.indexOf("\n    }\n", start));
}

describe("zmx digest copy record", () => {
	const source = readFileSync(sessionsSwift, "utf8");

	test("the record key is the bundled file's path, file number, size and modification time", () => {
		const key = bodyOf(source, "nonisolated static func binaryCopyKey(");
		expect(key).toContain("[.size]");
		expect(key).toContain("[.modificationDate]");
		expect(key).toContain("[.systemFileNumber]");
		expect(key).toContain("bundled");
	});

	test("a launch reads the record before it would hash, and hashes only on a mismatch", () => {
		const current = bodyOf(
			source,
			"nonisolated static func currentBinaryCopy(",
		);
		expect(current).toContain("binaryCopyKey(");
		expect(current).toContain("recordedBinaryCopy(");
		expect(current.indexOf("recordedBinaryCopy(")).toBeLessThan(
			current.indexOf("makeBinaryCopy("),
		);
		expect(current).not.toContain("SHA256.hash");
		const record = bodyOf(source, "nonisolated static func recordedCopyName(");
		expect(record).toContain("key");
		expect(record).toContain("isBinaryCopyName(");
	});

	test("native tests cover the record hit, the mismatch and a bad record", () => {
		const tests = readFileSync(sessionsTests, "utf8");
		expect(tests).toContain(
			"func aRecordedDigestCopyIsUsedWithoutHashingTheBundledBuild()",
		);
		expect(tests).toContain(
			"func aChangedBundledBuildIsHashedAgainAndRecorded()",
		);
		expect(tests).toContain(
			"func aDigestRecordOnlyMatchesItsOwnKeyAndACopyName()",
		);
	});
});
