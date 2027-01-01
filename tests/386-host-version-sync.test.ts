import { afterAll, describe, expect, setDefaultTimeout, test } from "bun:test";
import { execFileSync, spawnSync } from "node:child_process";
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

const TARGETS = ["YEN", "YENTests"];
const CONFIGURATIONS = ["Debug", "Release", "ReleaseLocal"];
const PAIRS = TARGETS.length * CONFIGURATIONS.length;

function projectAt(marketing: string, build: string) {
	return read(root, HOST_PROJECT)
		.replace(
			/^\t+MARKETING_VERSION = \d+\.\d+;$/gm,
			`\t\t\t\tMARKETING_VERSION = ${marketing};`,
		)
		.replace(
			/^\t+CURRENT_PROJECT_VERSION = \d+;$/gm,
			`\t\t\t\tCURRENT_PROJECT_VERSION = ${build};`,
		);
}

function modelAt(marketing: string, build: string) {
	return read(root, MODEL)
		.replace(
			/^\t+"MARKETING_VERSION": "\d+\.\d+",$/gm,
			`\t\t\t\t"MARKETING_VERSION": "${marketing}",`,
		)
		.replace(
			/^\t+"CURRENT_PROJECT_VERSION": "\d+",$/gm,
			`\t\t\t\t"CURRENT_PROJECT_VERSION": "${build}",`,
		);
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
		[HOST_PROJECT]: projectAt("1.313", "1313"),
		[MODEL]: modelAt("1.313", "1313"),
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

function removeFields(
	dir: string,
	target: string,
	field: string,
	count: number,
) {
	const prefix = target === MODEL ? `"${field}":` : `${field} =`;
	let removed = 0;
	const kept = read(dir, target)
		.split("\n")
		.filter((line) => {
			if (removed === count || !line.trimStart().startsWith(prefix))
				return true;
			removed++;
			return false;
		});
	expect(removed).toBe(count);
	put(dir, target, kept.join("\n"));
}

function expectInvalidVersions(dir: string) {
	const project = execFileSync(
		"/usr/bin/plutil",
		["-convert", "json", "-o", "-", join(dir, HOST_PROJECT)],
		{ encoding: "utf8" },
	);
	expect(JSON.parse(project).objects).toBeDefined();
	expect(JSON.parse(read(dir, MODEL)).settings.YEN).toBeDefined();
	const r = sync(dir);
	expect(r.status, r.out).toBe(1);
	expect(r.out).toContain("a version field of the tracked host was not set");
}

describe("02-sync-versions writes the tracked host's version from version.json", () => {
	test("a 2.000 version.json sets every host version field to 2.000 and 2000, and stays as it is", () => {
		const dir = tree("2.000");
		const release = read(dir, "public/stable/version.json");
		expect(
			read(dir, HOST_PROJECT).match(/CURRENT_PROJECT_VERSION = 1313;/g),
		).toHaveLength(PAIRS);
		expect(
			read(dir, HOST_PROJECT).match(/MARKETING_VERSION = 1\.313;/g),
		).toHaveLength(PAIRS);
		expect(
			read(dir, MODEL).match(/"CURRENT_PROJECT_VERSION": "1313"/g),
		).toHaveLength(PAIRS);
		expect(
			read(dir, MODEL).match(/"MARKETING_VERSION": "1\.313"/g),
		).toHaveLength(PAIRS);
		const r = sync(dir);
		expect(r.status, r.out).toBe(0);
		const project = read(dir, HOST_PROJECT);
		expect(project.match(/MARKETING_VERSION = 2\.000;/g)).toHaveLength(PAIRS);
		expect(project.match(/CURRENT_PROJECT_VERSION = 2000;/g)).toHaveLength(
			PAIRS,
		);
		expect(project).toContain("MACOSX_DEPLOYMENT_TARGET = 27.0;");
		expect(project).toBe(projectAt("2.000", "2000"));
		expect(read(dir, MODEL)).toBe(modelAt("2.000", "2000"));
		const model = JSON.parse(read(dir, MODEL));
		for (const target of TARGETS)
			for (const config of CONFIGURATIONS)
				expect(model.settings[target][config]).toMatchObject({
					CURRENT_PROJECT_VERSION: "2000",
					MACOSX_DEPLOYMENT_TARGET: "27.0",
					MARKETING_VERSION: "2.000",
				});
		expect(read(dir, MODEL)).toContain('\t\t\t\t"MARKETING_VERSION": "2.000"');
		expect(r.out).toContain("RAN|file-sync|");
		expect(read(dir, "public/stable/version.json")).toBe(release);
	});

	for (const target of [MODEL, HOST_PROJECT]) {
		for (const field of ["MARKETING_VERSION", "CURRENT_PROJECT_VERSION"]) {
			for (const count of [1, PAIRS]) {
				test(`rejects ${target} missing ${field} in ${count} of ${PAIRS} configurations`, () => {
					const dir = tree("2.000");
					removeFields(dir, target, field, count);
					expectInvalidVersions(dir);
				});
			}
		}
	}

	for (const target of [MODEL, HOST_PROJECT]) {
		test(`rejects a stale build number hidden behind a second assignment in ${target}`, () => {
			const dir = tree("2.000");
			const field =
				target === MODEL
					? '"CURRENT_PROJECT_VERSION": "1313",'
					: "CURRENT_PROJECT_VERSION = 1313;";
			const duplicate = field.replace("1313", "STALE");
			const changed = read(dir, target).replace(
				field,
				`${duplicate}\n\t\t\t\t${field}`,
			);
			expect(changed).toContain(duplicate);
			put(dir, target, changed);
			expectInvalidVersions(dir);
		});
	}

	for (const field of ["targets", "buildConfigurations"]) {
		test(`rejects a dictionary of valid IDs in place of the ${field} array`, () => {
			const dir = tree("2.000");
			const list = new RegExp(`${field} = \\(([^)]*)\\);`, "g");
			const changed = read(dir, HOST_PROJECT).replace(
				list,
				(_, ids: string) => `${field} = {${ids.replaceAll(",", " = 1;")}};`,
			);
			expect(changed).toContain(`${field} = {`);
			put(dir, HOST_PROJECT, changed);
			expectInvalidVersions(dir);
		});
	}

	test("requires both app and test configurations to belong to native targets", () => {
		const dir = tree("2.000");
		const changed = read(dir, HOST_PROJECT).replace(
			"isa = PBXNativeTarget;",
			"isa = PBXAggregateTarget;",
		);
		expect(changed).toContain("isa = PBXAggregateTarget;");
		put(dir, HOST_PROJECT, changed);
		expectInvalidVersions(dir);
	});

	test("rejects a build number moved from a target to project settings despite the same count", () => {
		const dir = tree("2.000");
		const model = JSON.parse(read(dir, MODEL));
		const debug = model.settings.YEN.Debug;
		expect(debug.CURRENT_PROJECT_VERSION).toBe("1313");
		model.settings.project.Debug.CURRENT_PROJECT_VERSION =
			debug.CURRENT_PROJECT_VERSION;
		debug.CURRENT_PROJECT_VERSION = undefined;
		put(dir, MODEL, `${JSON.stringify(model, null, "\t")}\n`);
		expect(
			read(dir, MODEL).match(/"CURRENT_PROJECT_VERSION": "1313"/g),
		).toHaveLength(PAIRS);
		expectInvalidVersions(dir);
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
			removeFields(dir, HOST_PROJECT, "MARKETING_VERSION", PAIRS);
			removeFields(dir, HOST_PROJECT, "CURRENT_PROJECT_VERSION", PAIRS);
		} else if (omit !== HOST_PROJECT) {
			const stale = projectAt("1.300", "1300");
			expect(stale.match(/MARKETING_VERSION = 1\.300;/g)).toHaveLength(PAIRS);
			expect(stale.match(/CURRENT_PROJECT_VERSION = 1300;/g)).toHaveLength(
				PAIRS,
			);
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
		expect(project.match(/MARKETING_VERSION = 1\.313;/g)).toHaveLength(PAIRS);
		expect(project.match(/CURRENT_PROJECT_VERSION = 1313;/g)).toHaveLength(
			PAIRS,
		);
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
		expect(marketing).toHaveLength(PAIRS);
		expect(builds).toHaveLength(PAIRS);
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
		expect(modelBuilds.length).toBe(builds.length);
		expect(new Set(modelVersions)).toEqual(new Set([version]));
		expect(new Set(modelBuilds)).toEqual(new Set([build]));
		expect(JSON.parse(read(root, "package.json")).version).toBe(version);
	});
});
