import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { plain } from "./fixtures/cli-bundle";
import { IdeProject } from "./fixtures/ide-project";
import {
	createIdeTemp,
	IDE_CLI_SLOW_TEST_TIMEOUT_MS,
} from "./fixtures/ide-temp";

const { ideTemp } = createIdeTemp();

// `yen ide pr-review` and `pr-notify` by their contracts (_docs/12-commands.md,
// the EIF rows of rebuild/rows/entry-ide-flags.jsonl). GitHub is a stand-in for
// `gh` that records each call, so a test sees what would be posted.

const DIFF = `diff --git a/one.ts b/one.ts
--- a/one.ts
+++ b/one.ts
@@ -1,2 +1,2 @@ first
-old one
+new one
 same
@@ -10,2 +10,3 @@ second
 ten
+eleven
 twelve
diff --git a/two.ts b/two.ts
--- a/two.ts
+++ b/two.ts
@@ -1 +1 @@
-old two
+new two
`;
const META = [
	"7",
	"A title",
	"https://github.com/acme/repo/pull/7",
	"topic",
	"main",
	"deadbeef",
	"alice",
	"2",
	"3",
	"2",
];

let p: IdeProject;
beforeEach(() => {
	p = new IdeProject(ideTemp("yen-ide-review-"));
	p.write({
		"one.ts": "new one\nsame\n",
		"package.json": "{}",
		"two.ts": "new two\n",
	});
	p.commit();
	p.write({ diff: DIFF, meta: `${META.join("\t")}\n`, requests: "" }, p.root);
	p.onPath(
		"gh",
		[
			'case "$1 $2" in',
			'  "repo view") echo acme/repo ;;',
			`  "pr list") cat '${p.root}/requests' ;;`,
			`  "pr view") cat '${p.root}/meta' ;;`,
			`  "pr diff") case "$*" in *--name-only*) printf 'one.ts\\ntwo.ts\\n' ;; *) cat '${p.root}/diff' ;; esac ;;`,
			"esac",
		].join("\n"),
	);
	p.onPath(
		"osascript",
		`printf '%s\\036' "$YEN_IDE_NOTIFY_PAYLOAD" >> '${p.root}/notes'`,
	);
});
afterEach(() => p.remove());

const out = (r: { stdout: string; stderr: string }) =>
	plain(`${r.stdout}${r.stderr}`);
const review = (...args: string[]) => p.ide(["pr-review", "7", ...args]);
/** The gh calls that change something on GitHub. */
const posts = () =>
	p
		.calls()
		.filter(
			(c) =>
				c[0] === "gh" &&
				(["review", "comment"].includes(c[2] as string) ||
					(c[1] === "api" && c.includes("-f"))),
		);
const written = (part: string) => {
	const dir = join(p.state, "evidence");
	return existsSync(dir)
		? readdirSync(dir).filter((n) => n.includes(part))
		: [];
};
const read = (name: string) =>
	readFileSync(join(p.state, "evidence", name), "utf8");

describe("pr-review writes a decision", () => {
	test(
		"with its note, posts nothing, and takes request_changes for request-changes",
		() => {
			const modes: [string, string][] = [
				["approve", "approve"],
				["comment", "comment"],
				["request_changes", "request-changes"],
			];
			for (const [given, mode] of modes) {
				const r = review("--decision", given, "--note", `note for ${mode}`);
				expect([given, r.status]).toEqual([given, 0]);
				const files = written(`decision-${mode}-`);
				expect(files).toHaveLength(1);
				expect(read(files[0] as string)).toContain(mode);
				expect(read(files[0] as string)).toContain(`note for ${mode}`);
			}
			expect(posts()).toEqual([]);
			const bad = review("--decision", "merge");
			expect(bad.status).toBe(1);
			expect(out(bad)).toContain("Invalid decision mode: merge");
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test("and posts it only with --post", () => {
		expect(review("--decision", "approve", "--post").status).toBe(0);
		expect(posts().map((c) => c.slice(1, 5))).toEqual([
			["pr", "review", "7", "--approve"],
		]);
	});
});

describe("pr-review comments on a line", () => {
	test(
		"with --inline-body or --comment-body, to the line's own place and only with --post",
		() => {
			for (const flag of ["--inline-body", "--comment-body"]) {
				p.forget();
				const args = ["--inline", "one.ts:11:RIGHT", flag, `by ${flag}`];
				expect(review(...args).status).toBe(0);
				expect(posts()).toEqual([]);
				expect(review(...args, "--post").status).toBe(0);
				const sent = posts();
				expect(sent).toHaveLength(1);
				const call = sent[0]?.join(" ") ?? "";
				expect(call).toContain("repos/acme/repo/pulls/7/comments");
				for (const part of [
					"path=one.ts",
					"line=11",
					"side=RIGHT",
					"commit_id=deadbeef",
				])
					expect(call).toContain(part);
			}
			const empty = review("--inline", "one.ts:11", "--post");
			expect(empty.status).toBe(1);
			expect(out(empty)).toContain("--post with --inline requires");
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);
});

describe("pr-review shows a part of the change", () => {
	test(
		"one file, the list of its hunks, or one hunk",
		() => {
			const two = out(review("--file", "two.ts"));
			expect(two).toContain("+new two");
			expect(two).not.toContain("new one");
			const list = out(review("--list-hunks", "--file", "one.ts"));
			expect(list.match(/one\.ts:\d+/g)).toHaveLength(2);
			expect(list).not.toContain("two.ts:");
			const hunk = out(review("--hunk", "one.ts:11"));
			expect(hunk).toContain("+eleven");
			expect(hunk).not.toContain("+new one");
			expect(out(review("--hunk", "two.ts:1"))).toContain("+new two");
			expect(out(review("--no-diff"))).not.toContain("+new");
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test(
		"refuses flags that contradict each other",
		() => {
			for (const args of [
				["--hunk", "one.ts:1", "--no-diff"],
				["--list-hunks", "--evidence"],
				["--list-hunks", "--decision", "approve"],
				["--list-hunks", "--inline", "one.ts:1"],
				["--loop-script", "q"],
				["--loop", "--loop-script", "q", "--list-hunks"],
				["--loop", "--loop-script", "q", "--hunk", "one.ts:1"],
			]) {
				const r = review(...args);
				expect([args.join(" "), r.status]).toEqual([args.join(" "), 1]);
			}
			expect(posts()).toEqual([]);
			expect(written("pr-7")).toEqual([]);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test(
		"--pick shows the file that the user's picker returns, and fails on none",
		() => {
			p.onPath("fzf", "cat > /dev/null; echo two.ts");
			const picked = out(p.ideOnTerminal(["pr-review", "7", "--pick"], ""));
			expect(picked).toContain("+new two");
			expect(picked).not.toContain("+new one");
			p.onPath("fzf", "cat > /dev/null; exit 130");
			expect(out(p.ideOnTerminal(["pr-review", "7", "--pick"], ""))).toContain(
				"No file selected.",
			);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);
});

describe("pr-review --loop", () => {
	/** The file in focus before each action of a script. */
	const focus = (script: string) => {
		const r = review("--loop", "--loop-script", script);
		expect([script, r.status]).toEqual([script, 0]);
		return [...out(r).matchAll(/Focused diff \[\d\/2\]: (\S+)/g)].map(
			(m) => m[1],
		);
	};

	test(
		"a key does what its word does, and q or quit ends the loop",
		() => {
			const PAIRS: [string, string, string[]][] = [
				["n,q", "next,quit", ["one.ts", "two.ts"]],
				["p,p,q", "prev,prev,quit", ["one.ts", "two.ts", "one.ts"]],
				["n,n,q", "next,next,quit", ["one.ts", "two.ts", "one.ts"]],
				["q,n", "quit,next", ["one.ts"]],
				["s:2,q", "f:two.ts,quit", ["one.ts", "two.ts"]],
			];
			for (const [keys, words, files] of PAIRS) {
				expect(focus(keys)).toEqual(files);
				expect(focus(words)).toEqual(files);
			}
			// A script cannot answer a picker, so a bare select moves nothing.
			for (const word of ["s", "select"])
				expect(focus(`${word},q`)).toEqual(["one.ts", "one.ts"]);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test(
		"e or evidence writes the bundle, and a, r, request and c write their decision",
		() => {
			for (const key of ["e", "evidence"]) {
				const r = out(review("--loop", "--loop-script", `n,${key},q`));
				const path = /Wrote PR evidence bundle: (\S+)/.exec(r)?.[1] as string;
				expect(readFileSync(path, "utf8")).toContain("two.ts");
			}
			const KEYS: [string, string][] = [
				["a", "approve"],
				["approve", "approve"],
				["c", "comment"],
				["comment", "comment"],
				["r", "request-changes"],
				["request", "request-changes"],
			];
			for (const [key, mode] of KEYS) {
				const r = out(review("--loop", "--loop-script", `${key},q`));
				expect([
					key,
					/Wrote PR decision template: \S+-decision-(\S+)-\d{8}T/.exec(r)?.[1],
				]).toEqual([key, mode]);
			}
			expect(posts()).toEqual([]);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);
});

describe("pr-notify", () => {
	const ask = (...numbers: number[]) =>
		p.write(
			{
				requests: numbers
					.map(
						(n) =>
							`${n}\tTitle ${n}\thttps://github.com/acme/repo/pull/${n}\tnow\n`,
					)
					.join(""),
			},
			p.root,
		);
	const polls = () =>
		p.calls().filter((c) => c[1] === "pr" && c[2] === "list").length;
	/** The pull requests of the notifications sent so far. */
	const notes = () => {
		const file = join(p.root, "notes");
		const sent = existsSync(file) ? readFileSync(file, "utf8") : "";
		return [...sent.matchAll(/acme\/repo #(\d+)/g)].map((m) => m[1]);
	};

	test("--once asks one time, names each request and notifies only of a new one", () => {
		ask(1, 2);
		const r = p.ide(["pr-notify", "--once"]);
		expect(r.status).toBe(0);
		expect(out(r)).toContain("Title 1");
		expect([polls(), notes()]).toEqual([1, ["1", "2"]]);
		p.forget();
		ask(1, 2, 3);
		p.ide(["pr-notify", "--once"]);
		expect([polls(), notes()]).toEqual([1, ["1", "2", "3"]]);
	});

	test(
		"a watch ends after --max-polls and sends at most --max-notify for each poll",
		() => {
			ask(1, 2, 3);
			const start = Date.now();
			const r = p.ide([
				"pr-notify",
				"--watch",
				"--interval",
				"1",
				"--max-polls",
				"2",
				"--max-notify",
				"1",
			]);
			expect(r.status).toBe(0);
			expect(Date.now() - start).toBeGreaterThanOrEqual(1000);
			expect([polls(), notes()]).toEqual([2, ["1"]]);
			expect(p.ide(["pr-notify", "--once", "--max-polls", "2"]).status).toBe(1);
		},
		{ timeout: IDE_CLI_SLOW_TEST_TIMEOUT_MS },
	);

	test("--quiet notifies and prints nothing", () => {
		ask(1);
		const r = p.ide(["pr-notify", "--once", "--quiet"]);
		expect([r.status, r.stdout, r.stderr]).toEqual([0, "", ""]);
		expect(notes()).toEqual(["1"]);
	});
});
