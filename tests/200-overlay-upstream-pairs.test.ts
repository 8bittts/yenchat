import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// An overlay that replaces an upstream file must be in the pair manifest, or a
// vendor bump that edits the upstream file is discarded with no signal.
// ColorizedYENIcon.swift was the one replaced file with no row, because its
// overlay name differs from the upstream name it replaces.

const repoRoot = process.cwd();
const libPath = join(repoRoot, "scripts/lib/overlay-upstream-pairs.sh");
const manifestPath = join(repoRoot, "yen-terminal/.overlay-upstream-pairs.txt");
const vendorScript = join(repoRoot, "scripts/10-update-ghostty.sh");

type ManifestRow = { overlay: string; sha: string; upstream: string };

function manifestRows(text: string): ManifestRow[] {
	return text
		.split("\n")
		.filter((line) => line.trim() && !line.startsWith("#"))
		.map((line) => {
			const [overlay = "", sha = "", upstream] = line.split("\t");
			return { overlay, sha, upstream: upstream ?? overlay };
		});
}

function sha256(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

type CheckResult = {
	status: number;
	pairs: number;
	lost: number;
	drift: number;
	repin: string;
	output: string;
};

// Runs overlay_pairs_check under the system bash 3.2 against a fixture tree.
function runCheck(files: {
	manifest: string | null;
	overlays: Record<string, string>;
	upstream: Record<string, string>;
}): CheckResult {
	const dir = mkdtempSync(join(tmpdir(), "yen-overlay-pairs-"));
	try {
		const write = (path: string, body: string) => {
			mkdirSync(dirname(path), { recursive: true });
			writeFileSync(path, body);
		};
		for (const [rel, body] of Object.entries(files.overlays)) {
			write(join(dir, "overlays", rel), body);
		}
		for (const [rel, body] of Object.entries(files.upstream)) {
			write(join(dir, "ghostty", rel), body);
		}
		mkdirSync(join(dir, "overlays"), { recursive: true });
		mkdirSync(join(dir, "ghostty"), { recursive: true });
		if (files.manifest !== null) {
			write(join(dir, "pairs.txt"), files.manifest);
		}
		const script = [
			`source "${libPath}"`,
			"status=0",
			"overlay_pairs_check pairs.txt overlays ghostty || status=$?",
			'printf "@status=%s pairs=%s lost=%s drift=%s\\n" "$status" "$OVERLAY_PAIR_COUNT" "$OVERLAY_LOST_COUNT" "$OVERLAY_DRIFT_COUNT"',
			'printf "@repin\\n%s@end\\n" "$OVERLAY_REPIN"',
		].join("\n");
		const res = spawnSync("/bin/bash", ["-c", script], {
			cwd: dir,
			encoding: "utf8",
		});
		const out = res.stdout ?? "";
		const match = out.match(/@status=(\d+) pairs=(\d+) lost=(\d+) drift=(\d+)/);
		if (!match) {
			throw new Error(`no status line:\n${out}\n${res.stderr}`);
		}
		return {
			status: Number(match[1]),
			pairs: Number(match[2]),
			lost: Number(match[3]),
			drift: Number(match[4]),
			repin: out.slice(out.indexOf("@repin\n") + 7, out.indexOf("@end")),
			output: `${out}\n${res.stderr ?? ""}`,
		};
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
}

const renamedOverlay =
	"macos/Sources/Features/Custom App Icon/ColorizedYENIcon.swift";
const renamedUpstream =
	"macos/Sources/Features/Custom App Icon/ColorizedGhosttyIcon.swift";
const upstreamBody = "struct ColorizedGhosttyIcon {}\n";

describe("overlay_pairs_check", () => {
	test("passes when every pinned upstream file is present and unchanged", () => {
		const result = runCheck({
			manifest: `# header\nbuild.zig\t${sha256("upstream build\n")}\n${renamedOverlay}\t${sha256(upstreamBody)}\t${renamedUpstream}\n`,
			overlays: { "build.zig": "yen build\n", [renamedOverlay]: "yen icon\n" },
			upstream: {
				"build.zig": "upstream build\n",
				[renamedUpstream]: upstreamBody,
			},
		});
		expect(result.output).not.toContain("ERROR");
		expect(result).toMatchObject({ status: 0, pairs: 2, lost: 0, drift: 0 });
		// A re-pin keeps the renamed row's upstream path.
		expect(result.repin).toBe(
			`build.zig\t${sha256("upstream build\n")}\n${renamedOverlay}\t${sha256(upstreamBody)}\t${renamedUpstream}\n`,
		);
	});

	test("fails when upstream changed a renamed file YEN replaces", () => {
		const result = runCheck({
			manifest: `${renamedOverlay}\t${sha256(upstreamBody)}\t${renamedUpstream}\n`,
			overlays: { [renamedOverlay]: "yen icon\n" },
			upstream: {
				[renamedUpstream]: "struct ColorizedGhosttyIcon { var edited = 1 }\n",
			},
		});
		expect(result).toMatchObject({ status: 1, pairs: 1, lost: 0, drift: 1 });
		expect(result.output).toContain(
			"CHANGED files that YEN replaces wholesale",
		);
		expect(result.output).toContain(renamedUpstream);
	});

	test("fails when the upstream path is gone", () => {
		const result = runCheck({
			manifest: `${renamedOverlay}\t${sha256(upstreamBody)}\t${renamedUpstream}\n`,
			overlays: { [renamedOverlay]: "yen icon\n" },
			// Upstream kept a file at the overlay's own name; the pair must still
			// look at the recorded upstream path, not fall back to this one.
			upstream: { [renamedOverlay]: upstreamBody },
		});
		expect(result).toMatchObject({ status: 1, pairs: 1, lost: 1, drift: 0 });
		expect(result.output).toContain("upstream counterparts vanished");
	});

	test("fails when the overlay file is gone", () => {
		const result = runCheck({
			manifest: `build.zig\t${sha256("upstream build\n")}\n`,
			overlays: {},
			upstream: { "build.zig": "upstream build\n" },
		});
		expect(result).toMatchObject({ status: 1, lost: 1 });
		expect(result.output).toContain("overlay that no longer exists");
	});

	test("fails closed on a missing or row-less manifest", () => {
		expect(
			runCheck({ manifest: null, overlays: {}, upstream: {} }).status,
		).toBe(2);
		expect(
			runCheck({ manifest: "# only a header\n", overlays: {}, upstream: {} })
				.status,
		).toBe(2);
	});

	test("the [3a/5] phase runs this function and fails on its result", () => {
		const script = readFileSync(vendorScript, "utf8");
		expect(script).toContain(
			'source "$REPO_ROOT/scripts/lib/overlay-upstream-pairs.sh"',
		);
		const phase = script.slice(
			script.indexOf("[3a/5] Pre-overlay structural diff (upstream"),
		);
		expect(phase).toContain(
			'overlay_pairs_check "$OVERLAY_PAIRS" overlays ghostty || OVERLAY_PAIRS_STATUS=$?',
		);
		expect(phase).toMatch(/OVERLAY_LOST_COUNT" -gt 0 \][\s\S]*?exit 1/);
		expect(phase).toMatch(/OVERLAY_DRIFT_COUNT" -gt 0 \][\s\S]*?exit 1/);
		expect(phase).toMatch(/OVERLAY_PAIRS_STATUS" -eq 2 \][\s\S]*?exit 1/);
	});
});

describe("pair manifest coverage", () => {
	// The pristine upstream tree is untracked, so the recorded fact for which
	// overlays replace an upstream file is rebuild/rows/change-inputs.jsonl at
	// the reference release: copy_effect "replaced" means the overlay copy
	// overwrote a file that the upstream tree (after renames) already had.
	const replaced = readFileSync(
		join(repoRoot, "rebuild/rows/change-inputs.jsonl"),
		"utf8",
	)
		.split("\n")
		.filter(Boolean)
		.map((line) => JSON.parse(line) as Record<string, unknown>)
		.filter(
			(row) => row.kind === "overlay-file" && row.copy_effect === "replaced",
		)
		.map((row) => row.target as string);

	test("the recorded fact still lists replaced overlays", () => {
		// A schema change that empties this set would turn the next test green.
		expect(replaced.length).toBeGreaterThan(30);
		expect(replaced).toContain(renamedOverlay);
	});

	test("every replaced overlay that still exists has a pair row", () => {
		const listed = new Set(
			manifestRows(readFileSync(manifestPath, "utf8")).map((r) => r.overlay),
		);
		const unpaired = replaced.filter(
			(rel) =>
				existsSync(join(repoRoot, "yen-terminal/overlays", rel)) &&
				!listed.has(rel),
		);
		expect(unpaired).toEqual([]);
	});

	test("the colorized icon row pins the upstream file it replaces", () => {
		const row = manifestRows(readFileSync(manifestPath, "utf8")).find(
			(r) => r.overlay === renamedOverlay,
		);
		expect(row?.upstream).toBe(renamedUpstream);
		expect(row?.sha).toMatch(/^[0-9a-f]{64}$/);
	});
});
