import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { publishedRows } from "../scripts/rebuild/lib/published-rows";

const image = "a".repeat(64);
const live = {
	version: "2.000",
	sha256: image,
	url: "https://github.com/8bittts/yenchat/releases/download/v2.000/yen-2000.dmg",
};
const gates = { version: live.version, image_sha256: image };
const links =
	"RECEIPT gate=06-verify-download-links ran=2 skipped=0 declared=2 result=PASS";

test("both publication rows require the reviewed image, feed and rendered download links", () => {
	const proof = {
		gates,
		live,
		staged: live,
		feed: "current",
		stagedFeed: "current",
		links,
		exit: 0,
	};
	expect(publishedRows(proof)).toEqual([
		"EPV-signing-notarization",
		"EPV-download-route",
	]);
	for (const change of [
		{ live: { ...live, version: "1.313" } },
		{ live: { ...live, sha256: "b".repeat(64) } },
		{ live: { ...live, url: "other" } },
		{ gates: { ...gates, image_sha256: "" } },
		{ feed: "changed" },
		{ links: "" },
		{ links: links.replace("ran=2 skipped=0", "ran=1 skipped=1") },
		{ exit: 1 },
	])
		expect(() => publishedRows({ ...proof, ...change })).toThrow();
});

test("only a rehearsed release requires the two candidate rows on the live site", () => {
	const liveCheck = (file: string) =>
		readFileSync(`.agents/skills/update-yen/references/${file}.md`, "utf8")
			.split("\n")
			.find((line) => line.startsWith("| RL-06 |"));
	expect(liveCheck("zip-publish")).toContain(
		"YEN_VERIFY_PUBLISHED_ROWS=1 bun run test:prod",
	);
	expect(liveCheck("zip-release")).toContain("bun run test:prod");
	expect(liveCheck("zip-release")).not.toContain("YEN_VERIFY_PUBLISHED_ROWS");
});
