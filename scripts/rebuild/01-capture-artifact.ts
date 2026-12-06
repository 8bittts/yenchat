// Capture the facts of the reference release artifact (`_docs/16-rebuild.md`).
//
// Downloads the DMG that public/stable/version.json names at the release
// record commit, requires its SHA-256, mounts it read-only and records
// Info.plist keys, entitlements, the designated requirement, every nested
// signature, Mach-O facts and linked libraries, and one line per bundle path
// with its digest. Raw tool output stays in the scratch work directory.
//
// Usage: bun scripts/rebuild/01-capture-artifact.ts --work <scratch dir>
//          [--release-commit <sha>]

import {
	lstatSync,
	readdirSync,
	readFileSync,
	readlinkSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
	canonicalJson,
	canonicalJsonl,
	machinePrivacyContext,
	privacyFindings,
	sha256,
} from "../lib/rebuild-data";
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

const ARTIFACT_JSON = "rebuild/captures/reference-artifact.json";
const FILES_JSONL = "rebuild/captures/reference-artifact-files.jsonl";
const TEAM_PATTERN = /\(([A-Z0-9]{10})\)\s*$/;

interface Release {
	version: string;
	url: string;
	sha256: string;
	minOS: string;
}

function plistJson(path: string): Record<string, unknown> {
	return JSON.parse(
		mustRun("plutil", ["-convert", "json", "-o", "-", path]),
	) as Record<string, unknown>;
}

function walk(root: string, dir = ""): string[] {
	const out: string[] = [];
	for (const name of readdirSync(join(root, dir)).sort()) {
		const rel = dir ? `${dir}/${name}` : name;
		out.push(rel);
		const stat = lstatSync(join(root, rel));
		if (stat.isDirectory() && !stat.isSymbolicLink())
			out.push(...walk(root, rel));
	}
	return out;
}

function fileRow(app: string, rel: string): Record<string, unknown> {
	const path = join(app, rel);
	const stat = lstatSync(path);
	const mode = (stat.mode & 0o7777).toString(8);
	if (stat.isSymbolicLink()) {
		return { path: rel, type: "symlink", target: readlinkSync(path), mode };
	}
	if (stat.isDirectory()) return { path: rel, type: "dir", mode };
	return {
		path: rel,
		type: "file",
		mode,
		bytes: stat.size,
		sha256: sha256(readFileSync(path)),
	};
}

function isMachO(path: string): boolean {
	return mustRun("file", ["-b", path]).includes("Mach-O");
}

/** Signing authority without the certificate holder's name: role and Team ID only. */
function sanitizeAuthority(line: string): string {
	const role = line.split(":")[0]?.trim() ?? line;
	const team = TEAM_PATTERN.exec(line)?.[1];
	return team ? `${role} (${team})` : role;
}

const SIGNATURE_KEYS = [
	"Identifier",
	"Format",
	"TeamIdentifier",
	"Runtime Version",
	"CDHash",
	"Timestamp",
	"Info.plist entries",
	"Sealed Resources version",
];

function signature(app: string, rel: string): Record<string, unknown> {
	const target = rel ? join(app, rel) : app;
	const result = run("codesign", ["-dv", "--verbose=4", target]);
	if (result.status !== 0) {
		return { path: rel || ".", signed: false };
	}
	const out: Record<string, unknown> = { path: rel || ".", signed: true };
	const authority: string[] = [];
	for (const line of result.stderr.split("\n")) {
		const [key, ...rest] = line.split("=");
		const value = rest.join("=");
		if (key === "Authority") authority.push(sanitizeAuthority(value));
		else if (key && SIGNATURE_KEYS.includes(key)) out[key] = value;
		else if (key === "CodeDirectory v") {
			out.flags = /flags=(\S+)/.exec(line)?.[1] ?? null;
		}
	}
	out.Authority = authority;
	const strict = run("codesign", ["--verify", "--strict", target]);
	out.verify_strict = strict.status === 0 ? "pass" : "fail";
	return out;
}

function machO(app: string, rel: string): Record<string, unknown> {
	const path = join(app, rel);
	const archs = mustRun("lipo", ["-archs", path]).trim().split(/\s+/);
	const uuids = [
		...mustRun("dwarfdump", ["--uuid", path]).matchAll(
			/UUID: ([0-9A-F-]+) \((\w+)\)/g,
		),
	].map((match) => ({ arch: match[2], uuid: match[1] }));
	const build = mustRun("vtool", ["-show-build", path]);
	const linked = mustRun("otool", ["-L", path])
		.split("\n")
		.slice(1)
		.map((line) => line.trim())
		.filter((line) => line.length > 0 && !line.endsWith(":"))
		.map((line) => {
			const match =
				/^(\S.*?) \(compatibility version [^,]+, current version ([^)]+)\)/.exec(
					line,
				);
			return match ? `${match[1]} ${match[2]}` : line;
		});
	return {
		path: rel,
		archs,
		uuids,
		minos: /minos (\S+)/.exec(build)?.[1] ?? null,
		sdk: /sdk (\S+)/.exec(build)?.[1] ?? null,
		linked: [...new Set(linked)].sort(),
	};
}

function nestedCode(app: string, paths: string[]): string[] {
	return paths.filter(
		(rel) =>
			/\.(framework|xpc|app|plugin)$/.test(rel) &&
			!lstatSync(join(app, rel)).isSymbolicLink(),
	);
}

function entitlements(app: string): Record<string, unknown> {
	const xml = mustRun("codesign", ["-d", "--entitlements", "-", "--xml", app]);
	if (!xml.includes("<plist")) throw new Error("no entitlements on the app");
	const json = run("plutil", ["-convert", "json", "-o", "-", "-"], {
		input: xml,
	});
	if (json.status !== 0) throw new Error(`plutil failed: ${json.stderr}`);
	return JSON.parse(json.stdout) as Record<string, unknown>;
}

function sparkleNotice(app: string): string | null {
	const text = readFileSync(
		join(app, "Contents/Resources/Notices/ThirdPartyComponents.txt"),
		"utf8",
	);
	const at = text.indexOf("Sparkle (update framework)");
	if (at < 0) return null;
	return /Version: (.+)/.exec(text.slice(at))?.[1]?.trim() ?? null;
}

function appFacts(app: string, paths: string[]): Record<string, unknown> {
	const requirement = /designated => (.+)/.exec(
		run("codesign", ["-d", "-r-", app]).stdout,
	)?.[1];
	const gatekeeper = run("spctl", ["-a", "-t", "exec", "-vv", app]);
	const machoPaths = paths.filter((rel) => {
		const stat = lstatSync(join(app, rel));
		return stat.isFile() && isMachO(join(app, rel));
	});
	return {
		info_plist: plistJson(join(app, "Contents/Info.plist")),
		entitlements: entitlements(app),
		designated_requirement: requirement ?? null,
		gatekeeper: {
			accepted: gatekeeper.status === 0,
			source: /source=(.+)/.exec(gatekeeper.stderr)?.[1] ?? null,
		},
		signatures: [".", ...nestedCode(app, paths), ...machoPaths]
			.filter((rel, index, all) => all.indexOf(rel) === index)
			.map((rel) => signature(app, rel === "." ? "" : rel)),
		macho: machoPaths.map((rel) => machO(app, rel)),
		sparkle_notice_version: sparkleNotice(app),
		sparkle_framework: plistJson(
			join(
				app,
				"Contents/Frameworks/Sparkle.framework/Versions/B/Resources/Info.plist",
			),
		).CFBundleShortVersionString,
	};
}

function writeChecked(path: string, text: string): void {
	const findings = privacyFindings(text, path, machinePrivacyContext());
	if (findings.length > 0) {
		throw new Error(
			`refusing to write ${path}: ${findings.map((f) => f.problem).join(", ")}`,
		);
	}
	writeFileSync(join(REPO_ROOT, path), text);
}

function main(): void {
	const work = checkWorkDir(argValue("--work"));
	const recordCommit =
		argValue("--release-commit") ??
		git(["log", "-1", "--format=%H", "--", "public/stable/version.json"]);
	const release = JSON.parse(
		gitShow(recordCommit, "public/stable/version.json"),
	) as Release;
	const dmg = download(release.url, work, "dmg", release.sha256);
	const mount = freshDir(work, "mnt");
	mustRun("hdiutil", [
		"attach",
		"-readonly",
		"-nobrowse",
		"-noautoopen",
		"-mountpoint",
		mount,
		dmg.path,
	]);
	try {
		const app = join(mount, "YEN.app");
		const paths = walk(app);
		const files = paths.map((rel) => fileRow(app, rel));
		const filesText = canonicalJsonl(files, "path");
		writeChecked(FILES_JSONL, filesText);
		const record = {
			capture: {
				evidence: "executed",
				kind: "artifact",
				provisional: true,
				script: "scripts/rebuild/01-capture-artifact.ts",
			},
			release: {
				min_os: release.minOS,
				record_commit: recordCommit,
				sha256: release.sha256,
				url: release.url,
				version: release.version,
			},
			dmg: {
				bytes: dmg.bytes,
				sha256: dmg.sha256,
				sha256_matches_release: true,
			},
			app: appFacts(app, paths),
			files: {
				count: files.length,
				manifest: FILES_JSONL,
				manifest_sha256: sha256(filesText),
			},
		};
		writeChecked(ARTIFACT_JSON, canonicalJson(record));
		console.log(
			`RAN|capture-artifact|version=${release.version} files=${files.length} sha256=${dmg.sha256}`,
		);
	} finally {
		mustRun("hdiutil", ["detach", mount]);
	}
}

main();
