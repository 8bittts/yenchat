// List every upstream commit between the latest libghostty-vt release tag and
// the engine pin that touches the VT library paths (`_docs/16-rebuild.md`).
//
// Reads both endpoints from rebuild/reference.json. When the tag is not an
// ancestor of the pin, both sides of the merge base are listed. Merge commits
// whose own resolution changes a VT path are listed separately, because their
// change is in no single-parent commit. Each listed commit needs a row in
// rebuild/rows/upstream-vt.jsonl, which tests/190 enforces offline.
//
// Usage: bun scripts/rebuild/03-upstream-vt-commits.ts
//          --ghostty-repo <clone of ghostty-org/ghostty>

import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalJson } from "../lib/rebuild-data";
import { argValue, git, REPO_ROOT, run } from "./lib/host";

const OUTPUT = "rebuild/upstream-vt-commits.json";
const VT_PATHS = [
	"include/ghostty/vt",
	"src/input",
	"src/simd",
	"src/terminal",
	"src/unicode",
];

interface Reference {
	engine: { commit: string };
	libghostty_vt: { commit: string; tag: string };
}

function lines(text: string): string[] {
	return text.split("\n").filter((line) => line.length > 0);
}

function landingMap(
	repo: string,
	base: string,
	end: string,
): Map<string, string> {
	const landing = new Map<string, string>();
	for (const first of lines(
		git(["rev-list", "--first-parent", `${base}..${end}`], repo),
	)) {
		const parents = git(
			["rev-list", "--parents", "-n", "1", first],
			repo,
		).split(" ");
		const members =
			parents.length > 2
				? lines(git(["rev-list", "--no-merges", `${first}^1..${first}`], repo))
				: [first];
		for (const member of members) {
			if (!landing.has(member)) landing.set(member, first);
		}
	}
	return landing;
}

function touched(repo: string, commit: string, extra: string[] = []): string[] {
	return lines(
		git(
			[
				"diff-tree",
				"--no-commit-id",
				"--name-only",
				"-r",
				...extra,
				commit,
				"--",
				...VT_PATHS,
			],
			repo,
		),
	).sort();
}

function sideRows(
	repo: string,
	base: string,
	end: string,
	side: string,
): Record<string, unknown>[] {
	const landing = landingMap(repo, base, end);
	const commits = lines(
		git(
			[
				"rev-list",
				"--full-history",
				"--no-merges",
				`${base}..${end}`,
				"--",
				...VT_PATHS,
			],
			repo,
		),
	);
	return commits.map((commit) => {
		const all = lines(
			git(["diff-tree", "--no-commit-id", "--name-only", "-r", commit], repo),
		);
		const land = landing.get(commit) ?? null;
		return {
			commit,
			landing: land,
			landing_subject: land
				? git(["log", "-1", "--format=%s", land], repo)
				: null,
			other_paths: all.length - touched(repo, commit).length,
			paths: touched(repo, commit),
			side,
			subject: git(["log", "-1", "--format=%s", commit], repo),
		};
	});
}

function mergeResolutions(
	repo: string,
	base: string,
	end: string,
	side: string,
): Record<string, unknown>[] {
	const out: Record<string, unknown>[] = [];
	for (const merge of lines(
		git(["rev-list", "--merges", `${base}..${end}`], repo),
	)) {
		const paths = touched(repo, merge, ["--cc"]);
		if (paths.length > 0) {
			out.push({
				commit: merge,
				paths,
				side,
				subject: git(["log", "-1", "--format=%s", merge], repo),
			});
		}
	}
	return out;
}

function main(): void {
	const repo = argValue("--ghostty-repo");
	if (!repo || !existsSync(join(repo, ".git"))) {
		throw new Error(
			"--ghostty-repo <clone of ghostty-org/ghostty> is required",
		);
	}
	const reference = JSON.parse(
		readFileSync(join(REPO_ROOT, "rebuild/reference.json"), "utf8"),
	) as Reference;
	const tag = reference.libghostty_vt.commit;
	const pin = reference.engine.commit;
	git(["cat-file", "-e", `${tag}^{commit}`], repo);
	git(["cat-file", "-e", `${pin}^{commit}`], repo);
	const base = git(["merge-base", tag, pin], repo);
	const ancestor =
		run("git", ["merge-base", "--is-ancestor", tag, pin], { cwd: repo })
			.status === 0;
	const sides: [string, string][] = [["pin-only", pin]];
	if (!ancestor) sides.push(["release-only", tag]);
	const commits = sides.flatMap(([side, end]) =>
		sideRows(repo, base, end, side),
	);
	const merges = sides.flatMap(([side, end]) =>
		mergeResolutions(repo, base, end, side),
	);
	const record = {
		commits,
		count: commits.length,
		endpoints: {
			merge_base: base,
			pin,
			relation: ancestor ? "release-tag-is-ancestor-of-pin" : "diverged",
			release_commit: tag,
			release_tag: reference.libghostty_vt.tag,
		},
		evidence: "executed",
		merge_resolution_count: merges.length,
		merge_resolutions: merges,
		method:
			"git rev-list --full-history --no-merges <merge-base>..<end> -- <paths>, plus merges whose --cc diff touches <paths>",
		paths: VT_PATHS,
	};
	writeFileSync(join(REPO_ROOT, OUTPUT), canonicalJson(record));
	console.log(
		`RAN|upstream-vt-commits|relation=${record.endpoints.relation} commits=${commits.length} merge_resolutions=${merges.length}`,
	);
}

if (import.meta.main) main();
