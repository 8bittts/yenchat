import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const repoRoot = process.cwd();
const sharedView = readFileSync(
	join(
		repoRoot,
		"yen-terminal/overlays/macos/Sources/Features/GitDrawer/GitDrawerDiffTextView.swift",
	),
	"utf8",
);
const gitReviewTools = readFileSync(
	join(repoRoot, "yen-cli/lib/git-review-tools.sh"),
	"utf8",
);
const nativeSmoke = readFileSync(
	join(repoRoot, "scripts/native/01-macos-smoke.sh"),
	"utf8",
);

describe("native selectable diff surface guardrails", () => {
	test("CLI hunk routing shares prefix handling without ambiguous old-side targets", () => {
		expect(gitReviewTools).not.toContain('index($0, "+++") != 1');
		expect(gitReviewTools).not.toContain('index($0, "---") != 1');
		expect(gitReviewTools).toContain("pending_deletion_new_line");
		expect(gitReviewTools).toContain(
			"location_line = pending_new_start + pending_new_count - 1",
		);
	});

	test("shared view resets for explicit target identity or mode changes", () => {
		expect(sharedView).toContain(
			"renderedAccessibilityLabel != accessibilityLabel",
		);
		expect(sharedView).toContain("renderedIdentity != renderIdentity");
		expect(sharedView).toContain("renderedMode != renderingMode");
		expect(sharedView).toContain("scrollView.contentView.scroll(to: .zero)");
	});

	test("fast native smoke executes the regression suites", () => {
		expect(nativeSmoke).toContain(
			"-only-testing:YENTests/TerminalCommandPalettePresentationTests",
		);
		expect(nativeSmoke).toContain(
			"-only-testing:YENTests/GitDrawerPresentationTests",
		);
	});
});
