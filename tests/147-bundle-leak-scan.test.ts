import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
	htmlEscapeAttributeString,
	htmlEscapeJsonString,
} from "next/dist/shared/lib/htmlescape";
import { renderToStaticMarkup } from "react-dom/server";
import {
	parseEnvFile,
	scanArtifacts,
	unlistedEnvFileCredentials,
} from "../scripts/46-scan-bundle-leaks";

const REPO_ROOT = join(import.meta.dir, "..");
const SCRIPT = "scripts/46-scan-bundle-leaks.ts";
let root: string;
function put(path: string, text: string) {
	mkdirSync(dirname(join(root, path)), { recursive: true });
	writeFileSync(join(root, path), text);
}
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "yen-bundle-leaks-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("bun run build runs the scan, after the build", () => {
	const { scripts } = JSON.parse(
		readFileSync(join(REPO_ROOT, "package.json"), "utf8"),
	) as { scripts: Record<string, string> };
	expect(scripts.build).toMatch(
		/44-build-web-csp\.ts && .*46-scan-bundle-leaks\.ts$/,
	);
});

// The scan reads the tree it stands in, so a copy of it reads a fixture.
describe("the scan of a build", () => {
	const VALUE = "tok-abcdef0123456789";
	const client = () =>
		put(".next/static/app.js", "export const greeting = 'hello';");
	const page = () => put(".next/server/app/index.html", "<p>hello</p>");
	function build() {
		client();
		page();
	}
	const scan = (env: Record<string, string> = { RESEND_API_KEY: VALUE }) => {
		const run = spawnSync(process.execPath, [join(root, SCRIPT)], {
			cwd: root,
			encoding: "utf8",
			env: { NODE_ENV: "test", PATH: process.env.PATH, ...env },
		});
		return { status: run.status, out: `${run.stdout}${run.stderr}` };
	};
	beforeEach(() => {
		mkdirSync(join(root, "scripts"));
		copyFileSync(join(REPO_ROOT, SCRIPT), join(root, SCRIPT));
	});

	function refuses(reason: string, env?: Record<string, string>) {
		const { out, status } = scan(env);
		expect(out).toContain(reason);
		expect(status).toBe(1);
	}

	test("rejects a missing build", () => refuses("no build output"));
	test("rejects a client bundle without a prerendered page", () => {
		client();
		refuses("no prerendered browser artifacts");
	});
	test("rejects a prerendered page without a client bundle", () => {
		page();
		refuses("no client bundle files");
	});
	test("rejects a build without a credential", () => {
		build();
		refuses("no credential values resolved", {});
	});
	test("scans both artifacts against the credential", () => {
		build();
		const { out, status } = scan();
		expect(out).toContain("scanned 1 credentials against 2 artifacts");
		expect(status).toBe(0);
	});

	// Vercel's build adapter moves the prerendered pages to route-cache.
	test.each([
		".next/static/chunks/leak.js",
		".next/server/app/leak.rsc",
		".next/server/route-cache/leak.html",
	])("names the credential and %s, and not the value", (path) => {
		build();
		put(path, `const t="${VALUE}";`);
		const { out, status } = scan();
		expect(out).toContain(`LEAK RESEND_API_KEY -> ${path} (raw)`);
		expect(out).not.toContain(VALUE);
		expect(status).toBe(1);
	});

	test("takes each name of a local env file, a public one too, except build data", () => {
		build();
		put(
			".env.local",
			`NEXT_PUBLIC_NEW_KEY=a-local-value\nRESEND_API_KEY=not-this-one\nCRON_SECRET=short\nVERCEL_GIT_COMMIT_SHA=${"c".repeat(40)}\n`,
		);
		put(
			".next/static/env.js",
			`const a="a-local-value", b="not-this-one", c="${"c".repeat(40)}";`,
		);
		const { out, status } = scan();
		// The environment wins over the file: it is what the build read.
		expect([...new Set(out.match(/LEAK .*(?= \()/g))]).toEqual([
			"LEAK NEXT_PUBLIC_NEW_KEY -> .next/static/env.js",
		]);
		expect(out).toMatch(/unscanned in CI: NEXT_PUBLIC_NEW_KEY$/m);
		expect(out).toMatch(/not scannable: CRON_SECRET$/m);
		expect(status).toBe(1);
	});
});

// A form that escapes only some characters holds neither the raw value nor one
// with every character escaped.
const value = `p&ss<w0rd>'q"0123`;
const each = (write: (code: number) => string) =>
	[...value].map((c) => write(c.charCodeAt(0))).join("");
const upper = (code: number, width: number) =>
	code.toString(16).toUpperCase().padStart(width, "0");
test.each([
	["as it is", value],
	["as the text React writes", renderToStaticMarkup(value)],
	["as the attribute Next writes", htmlEscapeAttributeString(value)],
	["in JSON", JSON.stringify(value)],
	[
		"in the inline JSON Next writes",
		htmlEscapeJsonString(JSON.stringify(value)),
	],
	["in Flight data", JSON.stringify(JSON.stringify(value))],
	[
		"in the inline Flight data Next writes",
		htmlEscapeJsonString(JSON.stringify(JSON.stringify(value))),
	],
	["in an address", encodeURIComponent(value)],
	["in base64", Buffer.from(value).toString("base64")],
	["in \\u escapes", each((c) => `\\u${c.toString(16).padStart(4, "0")}`)],
	["in \\x escapes", each((c) => `\\x${c.toString(16).padStart(2, "0")}`)],
	["in \\u escapes with capital digits", each((c) => `\\u${upper(c, 4)}`)],
	["in \\x escapes with capital digits", each((c) => `\\x${upper(c, 2)}`)],
	["in decimal entities", each((c) => `&#${c};`)],
	["in hexadecimal entities", each((c) => `&#x${c.toString(16)};`)],
	[
		"in hexadecimal entities with capital digits",
		each((c) => `&#x${upper(c, 1)};`),
	],
])("the scan finds a value %s", (_, text) => {
	put("artifact.html", `<p>${text}</p>`);
	const read = (secret: string) =>
		scanArtifacts(
			[join(root, "artifact.html")],
			[{ name: "KEY", value: secret }],
		);
	expect(read(value).length).toBeGreaterThan(0);
	expect(read("another-value-0123")).toEqual([]);
});

test("an env file gives each name its value, without comments and quotes", () => {
	const text = `# comment\n\nA=one\nB = two \nC="quoted"\nD='single'\nE=key=with=equals\nMALFORMED\n=orphan\n`;
	expect(Object.fromEntries(parseEnvFile(text))).toEqual({
		A: "one",
		B: "two",
		C: "quoted",
		D: "single",
		E: "key=with=equals",
	});
});

test("the scan's list names every credential of this checkout's env files", () => {
	// Vercel has no env file, so a name that is only in the file is not scanned there.
	expect(unlistedEnvFileCredentials()).toEqual([]);
});
