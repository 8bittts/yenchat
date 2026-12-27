// The Sparkle tools sign the feed and read the signing key. A release runs only
// the tools whose digests `tools/sparkle/VERSION` names, and it stops before it
// runs any of them. The finalizer's case is in tests/546.

import {
	afterEach,
	beforeEach,
	describe,
	expect,
	setDefaultTimeout,
	test,
} from "bun:test";
import { spawnSync } from "node:child_process";
import {
	appendFileSync,
	chmodSync,
	cpSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { outerEnvironment } from "./fixtures/outer-environment";
import { pinSparkleTools, SPARKLE_TOOLS } from "./fixtures/sparkle-pins";

// A case starts a shell for each fault of each tool.
setDefaultTimeout(60_000);

const repoRoot = join(import.meta.dir, "..");
const LIBRARY = "scripts/lib/sparkle-tools.sh";
let root = "";
const at = (path: string) => join(root, path);
beforeEach(() => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "yen-sparkle-")));
	cpSync(join(repoRoot, "tools/sparkle"), at("tools/sparkle"), {
		recursive: true,
	});
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function check(folder = root) {
	const r = spawnSync(
		"/bin/bash",
		[
			"-c",
			'set -e; source "$1"; require_pinned_sparkle_tools "$2"',
			"_",
			join(repoRoot, LIBRARY),
			folder,
		],
		{ encoding: "utf8" },
	);
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}
function refused(...reasons: string[]) {
	const r = check();
	for (const reason of reasons) expect(r.out).toContain(reason);
	expect(r.out).not.toContain("are the pinned ones");
	expect(r.status).toBe(1);
}
const each = (reason: string) =>
	SPARKLE_TOOLS.map((name) => `tools/sparkle/bin/${name} ${reason}`);
const VERSION = "tools/sparkle/VERSION";
const editPins = (from: RegExp, to: string) =>
	writeFileSync(
		at(VERSION),
		readFileSync(at(VERSION), "utf8").replace(from, to),
	);

describe("the pins of the Sparkle tools", () => {
	test("hold for the tools of this checkout", () => {
		const r = check(repoRoot);
		expect(r.out).toContain(
			`  Sparkle tools are the pinned ones: ${SPARKLE_TOOLS.join(" ")}\n`,
		);
		expect(r.status).toBe(0);
	});

	test("refuse a changed tool, and name each one", () => {
		for (const name of SPARKLE_TOOLS)
			appendFileSync(at(`tools/sparkle/bin/${name}`), "x");
		refused(...each("is not the pinned one"));
	});

	test("refuse a tool that is missing or cannot run, and name each one", () => {
		const [first = "", ...others] = SPARKLE_TOOLS;
		chmodSync(at(`tools/sparkle/bin/${first}`), 0o644);
		for (const name of others) rmSync(at(`tools/sparkle/bin/${name}`));
		refused(...each("is missing or not executable"));
	});

	test("refuse a tool without a pin", () => {
		editPins(/^\w+ +sign_update\n/m, "");
		refused("tools/sparkle/VERSION has no SHA-256 of sign_update");
		editPins(/^\w+(?= +generate_keys$)/m, "");
		refused("tools/sparkle/VERSION has no SHA-256 of generate_keys");
		rmSync(at(VERSION));
		refused("tools/sparkle/VERSION has no SHA-256 of BinaryDelta");
	});
});

describe("the build of a release", () => {
	const put = (path: string, text: string) => {
		mkdirSync(dirname(at(path)), { recursive: true });
		writeFileSync(at(path), text, { mode: 0o755 });
	};
	/** The first phase, up to the vendor gate that follows it. */
	const preflight = () => {
		const r = spawnSync(
			"/bin/bash",
			[
				"-c",
				'set -e; REPO_ROOT="$1"; BUILD_ONLY=false; SKIP_VENDOR=true; source "$1/scripts/lib/build-release-phases/01-preflight.sh"',
				"_",
				root,
			],
			{
				cwd: root,
				encoding: "utf8",
				env: { ...outerEnvironment(), PATH: `${at("bin")}:/usr/bin:/bin` },
			},
		);
		return { status: r.status, out: `${r.stdout}${r.stderr}` };
	};
	beforeEach(() => {
		cpSync(join(repoRoot, "scripts/lib"), at("scripts/lib"), {
			recursive: true,
		});
		for (const name of ["clang", "codesign"]) put(`bin/${name}`, "#!/bin/sh\n");
		put("bin/xcrun", "#!/bin/sh\necho history\n");
		put("customizations/validate-environment.sh", "exit 0\n");
		put("scripts/01-verify-release-target.sh", "exit 0\n");
		for (const name of SPARKLE_TOOLS)
			put(
				`tools/sparkle/bin/${name}`,
				`#!/bin/sh\necho "${name} $*" >> "${at("calls")}"\n`,
			);
		pinSparkleTools(root);
	});

	test("asks the key tool when the tools are the pinned ones", () => {
		expect(preflight().out).toContain("Release credentials verified");
		expect(readFileSync(at("calls"), "utf8")).toBe("generate_keys -p\n");
	});

	test("does not judge a variable of the terminal that runs the tests", () => {
		process.env.YEN_TEST_INHERITED = "1";
		try {
			expect(preflight().out).toContain("Release credentials verified");
		} finally {
			delete process.env.YEN_TEST_INHERITED;
		}
	});

	test("stops before it runs a tool that is not the pinned one", () => {
		appendFileSync(at("tools/sparkle/bin/generate_appcast"), "x");
		const r = preflight();
		expect(r.out).toContain("bin/generate_appcast is not the pinned one");
		expect(r.out).not.toContain("Release credentials verified");
		expect(r.status).toBe(1);
		expect(existsSync(at("calls"))).toBe(false);
	});
});
