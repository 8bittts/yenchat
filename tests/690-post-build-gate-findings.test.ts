// What 05-detect-failures.sh prints and counts for its credential and URL scan.
// Its output goes into release logs, so a finding names the file and the place
// and never the value; and a scan that read nothing is not a pass.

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
	mkdirSync,
	mkdtempSync,
	readFileSync,
	realpathSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A shell of its own per case passes 5 s beside other work.
setDefaultTimeout(60_000);

const repoRoot = join(import.meta.dir, "..");
const gate = readFileSync(
	join(repoRoot, "scripts/05-detect-failures.sh"),
	"utf8",
);
const FUNCTIONS = [
	"fail",
	"summarize_output",
	"to_lowercase",
	"repo_relative_path",
	"is_domain_allowlisted",
	"extract_urls_from_text_artifact",
	"run_artifact_credential_url_scan",
	"write_parallel_gate_result",
	"read_parallel_gate_result",
	"apply_parallel_gate_result",
	"run_artifact_url_scan_gate",
];
const source = FUNCTIONS.map((name) => {
	const body = gate.match(
		new RegExp(`^${name}\\(\\) \\{\\n[\\s\\S]*?^\\}`, "m"),
	);
	if (!body) throw new Error(`05-detect-failures.sh defines no ${name}`);
	return body[0];
}).join("\n");

let dir = "";
beforeAll(() => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "yen-gate-findings-")));
	mkdirSync(join(dir, "gates"));
	writeFileSync(join(dir, "allowed.txt"), "^yen\\.chat$\n");
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const bash = (script: string) => {
	const r = spawnSync(
		"/bin/bash",
		["-c", `set -euo pipefail\n${source}\n${script}`],
		{
			cwd: dir,
			encoding: "utf8",
			env: {
				...process.env,
				REPO_ROOT: dir,
				PARALLEL_GATE_DIR: join(dir, "gates"),
				ARTIFACT_URL_SCAN_GATE_MODE: "enforce",
				ARTIFACT_URL_ALLOWLIST_FILE: join(dir, "allowed.txt"),
				VERSION_JSON: join(dir, "version.json"),
				APPCAST_XML: join(dir, "appcast.xml"),
				INFO_PLIST: join(dir, "Info.plist"),
			},
		},
	);
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
};

const clean = () => {
	writeFileSync(join(dir, "version.json"), '{"url": "https://yen.chat/a"}\n');
	writeFileSync(join(dir, "appcast.xml"), '<?xml version="1.0"?>\n<rss/>\n');
	writeFileSync(join(dir, "Info.plist"), '<?xml version="1.0"?>\n<plist/>\n');
};
/** The outcome line and the message of the whole scan. */
const scan = () =>
	bash(
		'run_artifact_url_scan_gate "$REPO_ROOT/result"; cat "$REPO_ROOT/result"',
	).out;

describe("a finding of the credential and URL scan", () => {
	const token = `ghp_${"a1B2".repeat(9)}`;

	test("gives the line of a credential and not the credential", () => {
		clean();
		writeFileSync(join(dir, "version.json"), `{\n"note": "${token}"\n}\n`);
		const out = scan();
		expect(out).toContain("credential-pattern|version.json|line 2");
		expect(out).not.toContain(token);
	});

	test.each([
		["a password", `https://user:${token}@yen.chat/a`, "url-contains-userinfo"],
		["a lone token", `https://${token}@yen.chat/a`, "url-contains-userinfo"],
		[
			"a query value",
			"https://yen.chat/a?x=1&access_token=hunter2hunter2",
			"url-contains-sensitive-query",
		],
	])("gives the host of a URL that holds %s, not the URL", (_, url, kind) => {
		clean();
		writeFileSync(join(dir, "version.json"), `{"url": "${url}"}\n`);
		const out = scan();
		expect(out).toContain(`${kind}|version.json|yen.chat`);
		expect(out).not.toContain(token);
		expect(out).not.toContain("hunter2");
	});

	test("judges the host after the user part, not the user part", () => {
		clean();
		writeFileSync(
			join(dir, "version.json"),
			'{"url": "https://yen.chat:x@elsewhere.example/a"}\n',
		);
		expect(scan()).toContain(
			"unexpected-url-domain|version.json|elsewhere.example",
		);
	});
});

describe("the credential and URL scan", () => {
	test("passes with the number of files it read", () => {
		clean();
		expect(scan()).toBe("pass\nfiles=3\n");
	});

	test("fails on a file that is absent and on one it cannot read as text", () => {
		clean();
		rmSync(join(dir, "appcast.xml"));
		expect(scan()).toMatch(/^fail\n.*unread-artifact\|appcast\.xml\|absent/);
		clean();
		writeFileSync(
			join(dir, "Info.plist"),
			Buffer.from("bplist00\u0000\u0001\u0002", "latin1"),
		);
		expect(scan()).toMatch(/^fail\n.*unread-artifact\|Info\.plist\|/);
	});
});

describe("the result of a parallel gate", () => {
	const apply = (text: string) => {
		writeFileSync(join(dir, "outcome"), text);
		return bash(
			'DETAILS=""; FAILED=0; apply_parallel_gate_result "$REPO_ROOT/outcome"; echo "failed=$FAILED"',
		).out;
	};

	test("fails when it is empty", () => {
		expect(apply("pass\n\n")).toBe("failed=0\n");
		expect(apply("")).toBe("failed=1\n");
		expect(apply("\n\n")).toBe("failed=1\n");
	});
});

test("the receipts of the two scans carry the measured outcome", () => {
	const receipts = gate.match(
		/^apply_parallel_gate_result "\$ARTIFACT_URL_RESULT_FILE"\n[\s\S]*?^gate_unit_ran fingerprint-gate .*$/m,
	)?.[0];
	writeFileSync(join(dir, "scanned"), "pass\nfiles=3\n");
	const { out } = bash(`DETAILS=""; FAILED=0; FINGERPRINT_GATE_MODE=enforce
ARTIFACT_URL_RESULT_FILE="$REPO_ROOT/absent"; FINGERPRINT_RESULT_FILE="$REPO_ROOT/scanned"
gate_unit_ran() { echo "$1|$2"; }
${receipts}`);
	expect(out).toBe(
		"url-scan-gate|outcome=none mode=enforce\nfingerprint-gate|outcome=pass mode=enforce files=3\n",
	);
});
