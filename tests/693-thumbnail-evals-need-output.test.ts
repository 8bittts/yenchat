// The evals and the soak of the thumbnail helpers judge what a run wrote and
// measured. A helper that reports success and writes nothing fails, also when
// an earlier run left its image; so does a soak that measured nothing. The
// helper, the fixture generator and `sips` are stubs.

import {
	afterAll,
	beforeAll,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

// Each case runs a whole script with several processes per fixture.
setDefaultTimeout(120_000);

const repoRoot = join(import.meta.dir, "..");
let dir = "";
const at = (path: string) => join(dir, path);
const put = (path: string, text: string, mode = 0o644) => {
	mkdirSync(dirname(at(path)), { recursive: true });
	writeFileSync(at(path), text, { mode });
};

/** Renders each `ok` fixture of 1 page or 1.5 s, and refuses the others. */
const HELPER = `#!/bin/bash
in="$1" out="$2" page=0
case "$out" in
	--pages) echo 1; exit 0 ;;
	--duration) echo 1.5; exit 0 ;;
esac
while [ $# -gt 0 ]; do [ "$1" = --page ] && page="$2"; shift; done
case "$in" in
	*/ok*)
		[ "$page" = 0 ] || exit 1
		[ "$HELPER" = silent ] || { mkdir -p "$(dirname "$out")"; echo png > "$out"; } ;;
	*)
		[ "$HELPER" = leaves-a-file ] && echo png > "$out"
		exit 1 ;;
esac
`;

beforeAll(() => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "yen-thumb-evals-")));
	mkdirSync(at("scripts"));
	for (const name of ["36-eval-pdfthumb.sh", "38-eval-vidthumb.sh"])
		copyFileSync(join(repoRoot, "scripts", name), at(`scripts/${name}`));
	put(
		"bin/swiftc",
		`#!/bin/bash
while [ $# -gt 0 ]; do [ "$1" = -o ] && out="$2"; shift; done
printf '#!/bin/bash\\nfor f in ok1 ok2 ok3 ok4 bad; do echo x > "$1/$f"; done\\n' > "$out"
chmod +x "$out"
`,
		0o755,
	);
	put(
		"bin/sips",
		'#!/bin/bash\n[ -s "$3" ] || exit 1\ncase "$2" in *Width) echo " $2: 640" ;; *) echo " $2: 360" ;; esac\n',
		0o755,
	);
	for (const [folder, columns] of [
		["yen-pdfthumb", "1,landscape"],
		["yen-vidthumb", "landscape,1.5"],
	] as const) {
		put(`${folder}/${folder}`, HELPER, 0o755);
		put(`${folder}/make-fixtures.swift`, "");
		put(
			`${folder}/fixtures/manifest.csv`,
			[
				"fixture,category,policy",
				...[1, 2, 3, 4].map((n) => `ok${n},c,render_ok,${columns},`),
				"bad,c,expected_failure,,,",
				"",
			].join("\n"),
		);
	}
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

function run(script: string, env: Record<string, string>) {
	const r = spawnSync("/bin/bash", [at(script)], {
		encoding: "utf8",
		env: {
			...process.env,
			HELPER: "good",
			MAX_DIMENSION: "640",
			PATH: `${at("bin")}:${process.env.PATH}`,
			REBUILD: "0",
			...env,
		},
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

describe.each([["36-eval-pdfthumb.sh"], ["38-eval-vidthumb.sh"]])(
	"%s",
	(name) => {
		const evaluate = (helper: string) =>
			run(`scripts/${name}`, { HELPER: helper });

		test("fails a helper that writes no image after a run that did", () => {
			const good = evaluate("good");
			expect(good.status, good.out).toBe(0);
			const silent = evaluate("silent");
			expect(silent.out).toContain("output PNG empty or missing");
			expect(silent.status).toBe(1);
		});

		test("fails a refusal that leaves a file", () => {
			const r = evaluate("leaves-a-file");
			expect(r.out).toContain("bad [c/expected_failure] FAIL");
			expect(r.status).toBe(1);
		});
	},
);

describe("31-soak-svgthumb.sh", () => {
	const soak = (measured: string) => {
		put(
			"bin/time",
			`#!/bin/bash\nshift\n"$@"\ns=$?\n${measured}exit $s\n`,
			0o755,
		);
		put(
			"scripts/31-soak-svgthumb.sh",
			readFileSync(
				join(repoRoot, "scripts/31-soak-svgthumb.sh"),
				"utf8",
			).replaceAll("/usr/bin/time", at("bin/time")),
		);
		put("yen-svgthumb/yen-svgthumb", HELPER, 0o755);
		put("yen-svgthumb/fixtures/ok.svg", "x\n");
		put(
			"yen-svgthumb/fixtures/manifest.csv",
			"fixture,category,policy,notes\nok.svg,c,render_ok,\n",
		);
		return run("scripts/31-soak-svgthumb.sh", { ROUNDS: "2" });
	};
	const TIME = 'echo "        0.01 real" >&2\n';
	const MEMORY = 'echo "  1000  maximum resident set size" >&2\n';

	test("passes with a time and a size for each render", () => {
		const r = soak(TIME + MEMORY);
		expect(r.status, r.out).toBe(0);
	});

	test.each([
		["time", MEMORY, /Latency gate .*: FAIL/],
		["size", TIME, /Memory drift gate .*: FAIL/],
	])("fails when no %s was measured", (_, measured, line) => {
		const r = soak(measured);
		expect(r.out).toMatch(line);
		expect(r.status).toBe(1);
	});
});
