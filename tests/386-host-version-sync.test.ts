import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
	cpSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

setDefaultTimeout(60_000);

const root = join(import.meta.dir, "..");
const MODEL = "rebuild/tracked/project-model.json";
const HOST_PROJECT = "yen-app/YEN.xcodeproj/project.pbxproj";
const dirs: string[] = [];
afterAll(() => {
	for (const d of dirs) rmSync(d, { recursive: true, force: true });
});

function put(dir: string, rel: string, text: string): void {
	mkdirSync(dirname(join(dir, rel)), { recursive: true });
	writeFileSync(join(dir, rel), text);
}

/** A tree with the sync script, its libraries, the host project and its model, at 1.313. */
function tree(version: string, omit: string[] = []): string {
	const dir = mkdtempSync(join(tmpdir(), "yen-386-"));
	dirs.push(dir);
	for (const rel of [
		"scripts/02-sync-versions.sh",
		"scripts/lib/gate-receipt.sh",
		"scripts/lib/version-utils.sh",
		"scripts/lib/python-utils.sh",
		"scripts/lib/json-utils.py",
		"scripts/lib/units/02-sync-versions.units",
	])
		cpSync(join(root, rel), join(dir, rel));
	const files: Record<string, string> = {
		"public/stable/version.json": `{\n  "version": "${version}",\n  "url": "https://example.invalid/yen-1313.dmg",\n  "sha256": "x"\n}\n`,
		"package.json": '{\n  "name": "x",\n  "version": "1.313"\n}\n',
		[HOST_PROJECT]:
			"\t\t\t\tCURRENT_PROJECT_VERSION = 1313;\n\t\t\t\tMARKETING_VERSION = 1.313;\n\t\t\t\tCURRENT_PROJECT_VERSION = 1313;\n\t\t\t\tMARKETING_VERSION = 1.313;\n\t\t\t\tMACOSX_DEPLOYMENT_TARGET = 27.0;\n",
		[MODEL]:
			'{\n\t"settings": {\n\t\t"YEN": {\n\t\t\t"Debug": {\n\t\t\t\t"CURRENT_PROJECT_VERSION": "1313",\n\t\t\t\t"MACOSX_DEPLOYMENT_TARGET": "27.0",\n\t\t\t\t"MARKETING_VERSION": "1.313"\n\t\t\t},\n\t\t\t"Release": {\n\t\t\t\t"CURRENT_PROJECT_VERSION": "1313",\n\t\t\t\t"MARKETING_VERSION": "1.313"\n\t\t\t}\n\t\t}\n\t}\n}\n',
	};
	for (const [rel, text] of Object.entries(files))
		if (!omit.includes(rel)) put(dir, rel, text);
	return dir;
}

function scratchEnv(dir: string): NodeJS.ProcessEnv {
	return {
		NODE_ENV: "test",
		HOME: dir,
		PATH: process.env.PATH,
		YEN_HOST_WORK: join(dir, "work"),
	};
}

function sync(dir: string, optOut = false) {
	const r = spawnSync("/bin/bash", ["scripts/02-sync-versions.sh"], {
		cwd: dir,
		env: {
			...scratchEnv(dir),
			YEN_ALLOW_MISSING_VENDOR_TREE: optOut ? "1" : undefined,
		},
		encoding: "utf8",
		timeout: 60_000,
	});
	return { status: r.status, out: `${r.stdout}${r.stderr}` };
}

const read = (dir: string, rel: string) => readFileSync(join(dir, rel), "utf8");

describe("02-sync-versions writes the tracked host's version from version.json", () => {
	test("a 2.000 version.json sets every host version field to 2.000 and 2000, and stays as it is", () => {
		const dir = tree("2.000");
		const release = read(dir, "public/stable/version.json");
		const r = sync(dir);
		expect(r.status, r.out).toBe(0);
		const project = read(dir, HOST_PROJECT);
		expect(project.match(/MARKETING_VERSION = 2\.000;/g)?.length).toBe(2);
		expect(project.match(/CURRENT_PROJECT_VERSION = 2000;/g)?.length).toBe(2);
		expect(project).toContain("MACOSX_DEPLOYMENT_TARGET = 27.0;");
		const model = JSON.parse(read(dir, MODEL));
		expect(model.settings.YEN.Debug).toEqual({
			CURRENT_PROJECT_VERSION: "2000",
			MACOSX_DEPLOYMENT_TARGET: "27.0",
			MARKETING_VERSION: "2.000",
		});
		expect(model.settings.YEN.Release).toEqual({
			CURRENT_PROJECT_VERSION: "2000",
			MARKETING_VERSION: "2.000",
		});
		expect(read(dir, MODEL)).toContain('\t\t\t\t"MARKETING_VERSION": "2.000"');
		expect(r.out).toContain("RAN|file-sync|");
		expect(read(dir, "public/stable/version.json")).toBe(release);
	});

	test("a missing host project or model fails, with or without the generated-tree opt-out", () => {
		for (const missing of [MODEL, HOST_PROJECT])
			for (const optOut of [false, true]) {
				const r = sync(tree("2.000", [missing]), optOut);
				expect(r.status, r.out).not.toBe(0);
				expect(r.out).toContain(`${missing} is missing`);
			}
	});
});

describe("the build's second phase", () => {
	const declarations = ["yen-app/engine.json", "yen-app/share.json"];

	function prepare(
		withoutEngine: boolean,
		{ omit, unversioned }: { omit?: string; unversioned?: boolean } = {},
	) {
		const dir = tree("1.313", omit ? [omit] : []);
		for (const rel of ["build-cleanup.sh", "host-app.sh", "upstream.sh"])
			cpSync(join(root, "scripts/lib", rel), join(dir, "scripts/lib", rel));
		for (const rel of declarations) if (rel !== omit) put(dir, rel, "{}\n");
		if (unversioned) {
			put(dir, HOST_PROJECT, "MACOSX_DEPLOYMENT_TARGET = 27.0;\n");
		} else if (omit !== HOST_PROJECT) {
			const stale = read(dir, HOST_PROJECT)
				.replaceAll("1.313", "1.300")
				.replaceAll("1313", "1300");
			expect(stale.match(/MARKETING_VERSION = 1\.300;/g)).toHaveLength(2);
			expect(stale.match(/CURRENT_PROJECT_VERSION = 1300;/g)).toHaveLength(2);
			put(dir, HOST_PROJECT, stale);
		}
		const r = spawnSync(
			"/bin/bash",
			[
				"-c",
				`set -eo pipefail
REPO_ROOT="$PWD"
LOCAL_BUILD=true
WITHOUT_ENGINE=${withoutEngine}
source scripts/lib/version-utils.sh
source scripts/lib/upstream.sh
source "$1"
printf 'NEXT_PHASE %s %s\\n' "$VERSION" "$VERSION_SEMVER"`,
				"_",
				join(root, "scripts/lib/build-release-phases/02-prepare.sh"),
			],
			{ cwd: dir, env: scratchEnv(dir), encoding: "utf8", timeout: 60_000 },
		);
		return { dir, status: r.status, out: `${r.stdout}${r.stderr}` };
	}

	function expectSynced(dir: string) {
		const project = read(dir, HOST_PROJECT);
		expect(project).not.toContain("1.300");
		expect(project.match(/MARKETING_VERSION = 1\.313;/g)).toHaveLength(2);
		expect(project.match(/CURRENT_PROJECT_VERSION = 1313;/g)).toHaveLength(2);
	}

	test("syncs a host project that alone has another version before refusing a missing engine", () => {
		const { dir, status, out } = prepare(false);
		expect(status, out).toBe(1);
		expect(out).toContain("ghostty/ directory not found");
		expectSynced(dir);
	});

	test("--without-engine syncs both project versions and passes the release version to the next phase", () => {
		const { dir, status, out } = prepare(true);
		expect(status, out).toBe(0);
		expect(out).toContain("RAN|file-sync|");
		expect(out).toContain("NEXT_PHASE 1.313 1.0.313");
		expectSynced(dir);
	});

	test("both modes stop when the project is missing", () => {
		for (const withoutEngine of [false, true]) {
			const { status, out } = prepare(withoutEngine, { omit: HOST_PROJECT });
			expect(status, out).toBe(1);
			expect(out).toContain(`${HOST_PROJECT} is missing`);
			expect(out).not.toContain("ghostty/ directory not found");
		}
	});

	test("--without-engine refuses a project without version fields", () => {
		const { status, out } = prepare(true, { unversioned: true });
		expect(status, out).toBe(1);
		expect(out).toContain("a version field of the tracked host was not set");
	});

	test("--without-engine still requires each host declaration after syncing", () => {
		for (const omit of declarations) {
			const { dir, status, out } = prepare(true, { omit });
			expect(status, out).toBe(1);
			expect(out).toContain(`${omit} is missing or empty`);
			expectSynced(dir);
		}
	});
});

describe("the committed tree has one version", () => {
	const version = JSON.parse(read(root, "public/stable/version.json"))
		.version as string;
	const build = String(Number(version.replace(".", "")));

	test("every host version field equals version.json", () => {
		const project = read(root, HOST_PROJECT);
		const marketing = [...project.matchAll(/MARKETING_VERSION = ([^;]+);/g)];
		const builds = [...project.matchAll(/CURRENT_PROJECT_VERSION = ([^;]+);/g)];
		expect(marketing.length).toBeGreaterThan(0);
		expect(builds.length).toBeGreaterThan(0);
		expect(new Set(marketing.map((m) => m[1]))).toEqual(new Set([version]));
		expect(new Set(builds.map((m) => m[1]))).toEqual(new Set([build]));
		const model = read(root, MODEL);
		const modelVersions = [
			...model.matchAll(/"MARKETING_VERSION": "([^"]+)"/g),
		].map((m) => m[1]);
		const modelBuilds = [
			...model.matchAll(/"CURRENT_PROJECT_VERSION": "([^"]+)"/g),
		].map((m) => m[1]);
		expect(modelVersions.length).toBe(marketing.length);
		expect(new Set(modelVersions)).toEqual(new Set([version]));
		expect(new Set(modelBuilds)).toEqual(new Set([build]));
		expect(JSON.parse(read(root, "package.json")).version).toBe(version);
	});
});
