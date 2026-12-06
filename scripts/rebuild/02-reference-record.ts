// Generate rebuild/reference.json, the pinned reference (`_docs/16-rebuild.md`).
//
// Reads the release record, tag and vendor baselines from git at the reference
// commits (never the working tree), verifies the engine source archive and the
// latest libghostty-vt SHA256SUMS signature from upstream, and records the
// local compiler, SDK and test machine. Run 01-capture-artifact.ts first: the
// Info.plist build keys and bundled Mach-O facts come from its capture.
//
// Usage: bun scripts/rebuild/02-reference-record.ts --work <scratch dir>
//          --ghostty-repo <clone of ghostty-org/ghostty>

import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	machinePrivacyContext,
	privacyFindings,
	sha256,
} from "../lib/rebuild-data";
import { parseBaselineText } from "../lib/rebuild-reference";
import { zonDependencies } from "../lib/third-party-components";
import {
	argValue,
	checkWorkDir,
	download,
	freshDir,
	git,
	gitShow,
	mustRun,
	REPO_ROOT,
	run,
} from "./lib/host";

const OUTPUT = "rebuild/reference.json";
const ARTIFACT = "rebuild/captures/reference-artifact.json";
const VT_DOCS = "https://lib.ghostty.org/vt";
const VT_FILES = "https://release.files.ghostty.org/libghostty-vt";
const GHOSTTY_GIT = "https://github.com/ghostty-org/ghostty";

type Json = Record<string, unknown>;

interface Artifact {
	release: {
		record_commit: string;
		version: string;
		url: string;
		sha256: string;
		min_os: string;
	};
	dmg: { sha256: string };
	app: {
		info_plist: Json;
		macho: { path: string; uuids: { arch: string; uuid: string }[] }[];
		sparkle_notice_version: string | null;
		sparkle_framework: string;
	};
}

function readArtifact(): Artifact {
	return JSON.parse(
		readFileSync(join(REPO_ROOT, ARTIFACT), "utf8"),
	) as Artifact;
}

function appSection(artifact: Artifact): Json {
	const tag = `v${artifact.release.version}`;
	const commit = git(["rev-parse", `${tag}^{commit}`]);
	const plistCommit = String(artifact.app.info_plist.YENCommit ?? "");
	if (plistCommit.length < 7 || !commit.startsWith(plistCommit)) {
		throw new Error(
			`tag ${tag} is ${commit}, but the app reports ${plistCommit}`,
		);
	}
	return {
		commit,
		evidence: "executed",
		info_plist_commit: plistCommit,
		tag,
	};
}

function releaseSection(artifact: Artifact): Json {
	const commit = artifact.release.record_commit;
	const record = JSON.parse(
		gitShow(commit, "public/stable/version.json"),
	) as Json;
	return {
		dmg_sha256_verified: artifact.dmg.sha256 === record.sha256,
		evidence: "executed",
		min_os: record.minOS,
		record_commit: commit,
		record_path: "public/stable/version.json",
		sha256: record.sha256,
		url: record.url,
		version: record.version,
	};
}

function baselines(commit: string): Record<string, Record<string, string>> {
	const names = git(["ls-tree", "--name-only", commit, "yen-terminal/"])
		.split("\n")
		.filter((path) => /\/\.[a-z0-9]+-baseline$/.test(path));
	if (names.length === 0) throw new Error(`no vendor baselines at ${commit}`);
	const out: Record<string, Record<string, string>> = {};
	for (const path of names) {
		const key = /\.([a-z0-9]+)-baseline$/.exec(path)?.[1] ?? path;
		out[key] = {
			...parseBaselineText(gitShow(commit, path)),
			baseline_path: path,
		};
	}
	return out;
}

function zonPins(text: string, manifest: string): Json[] {
	const rows: Json[] = [];
	for (const [name, body] of zonDependencies(text)) {
		rows.push({
			hash: /\.hash\s*=\s*"([^"]+)"/.exec(body)?.[1] ?? null,
			manifest,
			name,
			path: /\.path\s*=\s*"([^"]+)"/.exec(body)?.[1] ?? null,
			url: /\.url\s*=\s*"([^"]+)"/.exec(body)?.[1] ?? null,
		});
	}
	return rows;
}

function engineSection(work: string, baseline: Record<string, string>): Json {
	const url = baseline.source_archive_url ?? "";
	const archive = download(
		url,
		work,
		"engine-archive",
		baseline.source_archive_sha256,
	);
	const src = freshDir(work, "engine-src");
	mustRun("tar", ["-xzf", archive.path, "-C", src, "--strip-components=1"]);
	const manifests = ["build.zig.zon"];
	for (const name of readdirSync(join(src, "pkg")).sort()) {
		if (existsSync(join(src, "pkg", name, "build.zig.zon"))) {
			manifests.push(`pkg/${name}/build.zig.zon`);
		}
	}
	const dependencies: Json[] = [];
	const digests: Json[] = [];
	for (const manifest of manifests) {
		const text = readFileSync(join(src, manifest), "utf8");
		digests.push({ path: manifest, sha256: sha256(text) });
		dependencies.push(...zonPins(text, manifest));
	}
	const zon = readFileSync(join(src, "build.zig.zon"), "utf8");
	const pbxproj = readFileSync(
		join(src, "macos/Ghostty.xcodeproj/project.pbxproj"),
		"utf8",
	);
	const sparkle =
		/XCRemoteSwiftPackageReference "Sparkle" \*\/ = \{[^}]*requirement = \{\s*kind = (\w+);\s*version = ([^;]+);/.exec(
			pbxproj,
		);
	return {
		archive_bytes: archive.bytes,
		archive_sha256_verified: true,
		baseline_path: baseline.baseline_path,
		commit: baseline.upstream_commit,
		dependencies,
		evidence: "executed",
		manifests: digests,
		minimum_zig_version:
			/\.minimum_zig_version\s*=\s*"([^"]+)"/.exec(zon)?.[1] ?? null,
		package_version: /\.version\s*=\s*"([^"]+)"/.exec(zon)?.[1] ?? null,
		repo: baseline.upstream_repo,
		source_archive_sha256: baseline.source_archive_sha256,
		source_archive_url: url,
		sparkle_spm_requirement: sparkle ? `${sparkle[1]} ${sparkle[2]}` : null,
	};
}

function vtTags(): { version: string; tagObject: string; commit: string } {
	const lines = mustRun("git", ["ls-remote", "--tags", GHOSTTY_GIT, "vt-*"])
		.trim()
		.split("\n");
	const peeled = new Map<string, string>();
	const objects = new Map<string, string>();
	for (const line of lines) {
		const [sha, ref] = line.split("\t");
		const match = /^refs\/tags\/vt-(\d+\.\d+\.\d+)(\^\{\})?$/.exec(ref ?? "");
		if (!match?.[1] || !sha) continue;
		(match[2] ? peeled : objects).set(match[1], sha);
	}
	const versions = [...objects.keys()].sort((a, b) =>
		a.localeCompare(b, undefined, { numeric: true }),
	);
	const version = versions.at(-1);
	if (!version) throw new Error("no vt-* tags upstream");
	const tagObject = objects.get(version) ?? "";
	return { version, tagObject, commit: peeled.get(version) ?? tagObject };
}

function minisignCheck(dir: string, publicKey: string): Json {
	const tool = run("minisign", ["-v"]);
	if (tool.status !== 0) {
		return { status: "unverified", reason: "minisign is not installed" };
	}
	const result = run("minisign", [
		"-V",
		"-P",
		publicKey,
		"-m",
		join(dir, "SHA256SUMS"),
	]);
	const trusted = /Trusted comment: (.+)/.exec(
		result.stdout + result.stderr,
	)?.[1];
	return {
		public_key: publicKey,
		public_key_source: `${VT_DOCS}/installing.html`,
		status: result.status === 0 ? "verified" : "failed",
		tool: tool.stdout.trim() || tool.stderr.trim(),
		trusted_comment: trusted?.trim() ?? null,
	};
}

function vtSection(work: string, repo: string, pin: string): Json {
	const docs = download(`${VT_DOCS}/installing.html`, work, "vt-docs");
	const page = readFileSync(docs.path, "utf8")
		.replace(/<(script|style)[\s\S]*?<\/\1>/g, " ")
		.replace(/<[^>]+>/g, " ")
		.replace(/\s+/g, " ");
	const docsVersion = /libghostty-vt\/(\d+\.\d+\.\d+)\/ghostty-vt-/.exec(
		page,
	)?.[1];
	const publicKey = /minisign -V -P (\S+)/.exec(page)?.[1];
	const tags = vtTags();
	if (docsVersion !== tags.version || !publicKey) {
		throw new Error(`docs name ${docsVersion}, tags name ${tags.version}`);
	}
	const sums = download(
		`${VT_FILES}/${tags.version}/SHA256SUMS`,
		work,
		"vt-sums",
	);
	const dir = join(sums.path, "..");
	mustRun("curl", [
		"-fsSL",
		"--proto",
		"=https",
		"-o",
		join(dir, "SHA256SUMS.minisig"),
		`${VT_FILES}/${tags.version}/SHA256SUMS.minisig`,
	]);
	const artifacts = readFileSync(sums.path, "utf8")
		.trim()
		.split("\n")
		.map((line) => {
			const [digest, name] = line.trim().split(/\s+/);
			return { name, sha256: digest };
		})
		.sort((a, b) => String(a.name).localeCompare(String(b.name)));
	const ancestor = run(
		"git",
		["merge-base", "--is-ancestor", tags.commit, pin],
		{ cwd: repo },
	);
	return {
		artifacts,
		commit: tags.commit,
		docs_version: docsVersion,
		evidence: "executed",
		relation_to_engine_pin: ancestor.status === 0 ? "ancestor" : "not-ancestor",
		release_dir: `${VT_FILES}/${tags.version}/`,
		sha256sums_sha256: sums.sha256,
		signature: minisignCheck(dir, publicKey),
		tag: `vt-${tags.version}`,
		tag_object: tags.tagObject,
		version: tags.version,
	};
}

function zmxSection(
	artifact: Artifact,
	baseline: Record<string, string>,
): Json {
	const bundled = artifact.app.macho.find(
		(m) => m.path === "Contents/Resources/bin/zmx",
	);
	const vendored = join(
		REPO_ROOT,
		"yen-terminal/customizations/vendor/zmx/zmx",
	);
	let vendoredUuid: string | null = null;
	let evidence = "unverified";
	if (
		existsSync(vendored) &&
		sha256(readFileSync(vendored)) === baseline.output_sha256
	) {
		vendoredUuid =
			/UUID: ([0-9A-F-]+)/.exec(
				mustRun("dwarfdump", ["--uuid", vendored]),
			)?.[1] ?? null;
		evidence = "executed";
	}
	const bundledUuid = bundled?.uuids[0]?.uuid ?? null;
	return {
		baseline,
		bundled_uuid: bundledUuid,
		evidence,
		vendored_output_uuid: vendoredUuid,
		vendored_output_uuid_matches_bundle:
			vendoredUuid !== null && vendoredUuid === bundledUuid,
	};
}

function sparkleSection(
	artifact: Artifact,
	appCommit: string,
	engine: Json,
): Json {
	const notice = artifact.app.sparkle_notice_version ?? "";
	const cli = parseBaselineText(gitShow(appCommit, "tools/sparkle/VERSION"));
	return {
		bundled_version: artifact.app.sparkle_framework,
		cli_tools: {
			binary_sha256: cli.sparkle_binary_sha256 ?? null,
			build: cli.sparkle_build ?? null,
			source: cli.sparkle_source ?? null,
			version: cli.sparkle_version ?? null,
		},
		evidence: "executed",
		revision: /\(([0-9a-f]{40})\)/.exec(notice)?.[1] ?? null,
		spm_requirement: engine.sparkle_spm_requirement,
	};
}

function toolchainSection(artifact: Artifact, engine: Json): Json {
	const plist = artifact.app.info_plist;
	const zig = mustRun("zig", ["version"]).trim();
	const xcode = mustRun("xcodebuild", ["-version"]);
	const xcodeBuild = /Build version (\S+)/.exec(xcode)?.[1] ?? null;
	const sdkVersion = mustRun("xcrun", [
		"--sdk",
		"macosx",
		"--show-sdk-version",
	]).trim();
	const sdkBuild = mustRun("xcrun", [
		"--sdk",
		"macosx",
		"--show-sdk-build-version",
	]).trim();
	return {
		bun: mustRun("bun", ["--version"]).trim(),
		evidence: "executed",
		release_info_plist: {
			BuildMachineOSBuild: plist.BuildMachineOSBuild,
			DTSDKBuild: plist.DTSDKBuild,
			DTSDKName: plist.DTSDKName,
			DTXcode: plist.DTXcode,
			DTXcodeBuild: plist.DTXcodeBuild,
		},
		sdk: {
			build: sdkBuild,
			matches_release:
				`macosx${sdkVersion}` === plist.DTSDKName &&
				sdkBuild === plist.DTSDKBuild,
			version: sdkVersion,
		},
		swift:
			/Apple Swift version (.+)/
				.exec(mustRun("swift", ["--version"]))?.[1]
				?.trim() ?? null,
		xcode: {
			build: xcodeBuild,
			matches_release: xcodeBuild === plist.DTXcodeBuild,
			version: /Xcode (\S+)/.exec(xcode)?.[1] ?? null,
		},
		zig: { matches_minimum: zig === engine.minimum_zig_version, version: zig },
	};
}

function sysctl(name: string): string {
	return mustRun("sysctl", ["-n", name]).trim();
}

/** Core clusters as the kernel names them (hw.perflevelN), fastest first. */
function perfLevels(): Json[] {
	const count = Number(sysctl("hw.nperflevels"));
	const levels: Json[] = [];
	for (let level = 0; level < count; level++) {
		levels.push({
			name: sysctl(`hw.perflevel${level}.name`),
			physical_cpus: Number(sysctl(`hw.perflevel${level}.physicalcpu`)),
		});
	}
	return levels;
}

function machineSection(artifact: Artifact): Json {
	const build = mustRun("sw_vers", ["-buildVersion"]).trim();
	return {
		chip: sysctl("machdep.cpu.brand_string"),
		cores: {
			levels: perfLevels(),
			total: Number(sysctl("hw.physicalcpu")),
		},
		evidence: "executed",
		macos: {
			build,
			matches_release_build_machine:
				build === artifact.app.info_plist.BuildMachineOSBuild,
			version: mustRun("sw_vers", ["-productVersion"]).trim(),
		},
		memory_bytes: Number(sysctl("hw.memsize")),
		model: sysctl("hw.model"),
	};
}

function main(): void {
	const work = checkWorkDir(argValue("--work"));
	const repo = argValue("--ghostty-repo");
	if (!repo || !existsSync(join(repo, ".git"))) {
		throw new Error(
			"--ghostty-repo <clone of ghostty-org/ghostty> is required",
		);
	}
	const artifact = readArtifact();
	const app = appSection(artifact);
	const appCommit = String(app.commit);
	const vendorBaselines = baselines(appCommit);
	const engineBaseline = vendorBaselines.ghostty;
	const zmxBaseline = vendorBaselines.zmx;
	if (!engineBaseline || !zmxBaseline)
		throw new Error("engine or zmx baseline missing");
	const engine = engineSection(work, engineBaseline);
	const record = {
		app,
		engine,
		libghostty_vt: vtSection(work, repo, String(engine.commit)),
		machine: machineSection(artifact),
		release: releaseSection(artifact),
		schema: 1,
		sparkle: sparkleSection(artifact, appCommit, engine),
		toolchain: toolchainSection(artifact, engine),
		vendors: vendorBaselines,
		zmx: zmxSection(artifact, zmxBaseline),
	};
	const text = canonicalJson(record);
	const findings = privacyFindings(text, OUTPUT, machinePrivacyContext());
	if (findings.length > 0) {
		throw new Error(
			`refusing to write ${OUTPUT}: ${findings.map((f) => f.problem).join(", ")}`,
		);
	}
	writeFileSync(join(REPO_ROOT, OUTPUT), text);
	console.log(
		`RAN|reference-record|release=${record.release.version} engine=${engine.commit} vt=${record.libghostty_vt.version}`,
	);
}

main();
