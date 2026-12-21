// The link-variant rule on two real builds (`_docs/16-rebuild.md` → Clean-root
// builds and maps → Candidate root → Second build). It writes nothing to the
// repository; it reads two executables or two candidate archives and prints
// what the rule of `lib/link-variant.ts` and `resealedIsFirst`
// (`lib/candidate-builds.ts`) admit.
//
// `--first <exe> --later <exe>` judges two executables byte by byte; a signed
// one is judged as a scratch copy without its signature
// (`codesign --remove-signature`), and both link forms are printed.
// `--first-tar <tar> --later-tar <tar> --dir <empty dir>` unpacks
// `Contents/Info.plist`, the app's signature record and its executable from
// each archive (`tar --no-mac-metadata`, under a folder with no `.app` name,
// so the system does not register it), judges the executables without their
// signatures, records both builds' link forms as `49 --bundle` does, and
// judges the later executable with the first build's record digest placed,
// as the equality rule does. The unpacked files are removed.
//
// Usage:
//   bun scripts/rebuild/107-link-variant.ts --first <exe> --later <exe>
//   bun scripts/rebuild/107-link-variant.ts --first-tar <tar> --later-tar <tar> --dir <empty dir>
// Prints RAN|link-variant|... and exits 0 when the later build is admitted;
// prints FINDING lines and exits 1 otherwise.

import { spawnSync } from "node:child_process";
import {
	copyFileSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { sha256 } from "../lib/rebuild-data";
import { linksOf, resealedIsFirst, sealOf } from "./lib/candidate-builds";
import { argValue } from "./lib/host";
import { type LinkProof, linkForm, linkVariantProof } from "./lib/link-variant";

const EXE = "Contents/MacOS/yen";
const SEAL = "Contents/_CodeSignature/CodeResources";
const PLIST = "Contents/Info.plist";
const UNPACKED = "app";

function unsigned(full: string, scratch: string, name: string): Buffer {
	const copy = join(scratch, name);
	copyFileSync(full, copy);
	const signed = spawnSync("/usr/bin/codesign", ["-d", copy], {
		encoding: "utf8",
	});
	if (/not signed at all/.test(signed.stderr)) return readFileSync(copy);
	const r = spawnSync("/usr/bin/codesign", ["--remove-signature", copy], {
		encoding: "utf8",
	});
	if (r.status !== 0)
		throw new Error(`codesign --remove-signature ${name}: ${r.stderr}`);
	return readFileSync(copy);
}

function printProof(proof: LinkProof): string[] {
	const f = proof.facts;
	console.log(
		`RAN|link-variant|unsigned size=${f.size} differing=${f.differing_bytes} uuid=${f.uuid_bytes} stub_loads=${f.stub_load_bytes} stubs_examined=${f.stubs.__stubs.examined}+${f.stubs.__objc_stubs.examined} stubs_differing=${f.stubs.__stubs.differing}+${f.stubs.__objc_stubs.differing}`,
	);
	for (const s of f.slots)
		console.log(
			`RAN|link-variant|slots first=${s.first} later=${s.later} stubs=${s.stubs} binding=${s.binding}`,
		);
	return proof.findings;
}

function filesMode(first: string, later: string): string[] {
	const scratch = mkdtempSync(join(tmpdir(), "yen-107-"));
	try {
		const a = unsigned(first, scratch, "first");
		const b = unsigned(later, scratch, "later");
		const findings = printProof(linkVariantProof(a, b));
		for (const [name, file] of [
			["first", first],
			["later", later],
		] as const) {
			const signed = linkForm(readFileSync(file));
			const plain = linkForm(name === "first" ? a : b);
			console.log(
				`RAN|link-variant|${name} link_sha256=${plain.sha256} signed_link_sha256=${signed.sha256} stubs=${plain.stubs} code_pages=${signed.code_pages}`,
			);
		}
		return findings;
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

/** Unpack the three files of one archive under `<dir>/<name>/app`. */
function unpack(tar: string, dir: string, name: string): string {
	const into = join(dir, name);
	mkdirSync(into);
	const r = spawnSync(
		"/usr/bin/tar",
		[
			"--no-mac-metadata",
			"-xf",
			tar,
			"-C",
			into,
			"-s",
			`/^YEN\\.app/${UNPACKED}/`,
			`YEN.app/${PLIST}`,
			`YEN.app/${SEAL}`,
			`YEN.app/${EXE}`,
		],
		{ env: { NODE_ENV: "production", PATH: "/usr/bin:/bin" } },
	);
	if (r.status !== 0) throw new Error(`tar -xf ${name} exited ${r.status}`);
	return join(into, UNPACKED);
}

function tarsMode(first: string, later: string, dir: string): string[] {
	mkdirSync(dir, { recursive: true });
	if (readdirSync(dir).length > 0) throw new Error(`${dir} is not empty`);
	try {
		const a = unpack(first, dir, "first");
		const b = unpack(later, dir, "later");
		const scratch = mkdtempSync(join(dir, "scratch-"));
		const findings = printProof(
			linkVariantProof(
				unsigned(join(a, EXE), scratch, "first"),
				unsigned(join(b, EXE), scratch, "later"),
			),
		);
		const entries = [{ path: EXE, type: "macho" }];
		const firstLink = linksOf(a, entries, scratch)[EXE];
		const againLink = linksOf(b, entries, scratch)[EXE];
		const record = sha256(readFileSync(join(a, SEAL)));
		const seal = sealOf(b, SEAL, record);
		const firstExe = sha256(readFileSync(join(a, EXE)));
		console.log(
			`RAN|link-variant|links first=${JSON.stringify(firstLink)} later=${JSON.stringify(againLink)}`,
		);
		console.log(
			`RAN|link-variant|seal slots=${seal.slots} resealed_is_first_bytes=${seal.resealed_sha256 === firstExe} resealed_link_sha256=${seal.resealed_link_sha256}`,
		);
		const sealed = resealedIsFirst(seal, {
			record,
			executable: firstExe,
			firstLink,
			againLink,
		});
		if (!sealed)
			findings.push(
				"the first build's executable is not the later one with the first build's record sealed",
			);
		return findings;
	} finally {
		for (const n of readdirSync(dir))
			rmSync(join(dir, n), { recursive: true, force: true });
	}
}

function main(): void {
	const first = argValue("--first");
	const later = argValue("--later");
	const firstTar = argValue("--first-tar");
	const laterTar = argValue("--later-tar");
	const dir = argValue("--dir");
	let findings: string[];
	if (first && later) findings = filesMode(first, later);
	else if (firstTar && laterTar && dir)
		findings = tarsMode(firstTar, laterTar, dir);
	else
		throw new Error(
			"usage: --first <exe> --later <exe>, or --first-tar <tar> --later-tar <tar> --dir <empty dir>",
		);
	if (findings.length > 0) {
		for (const f of findings) console.error(`FINDING|link-variant|${f}`);
		throw new Error(`${findings.length} findings`);
	}
	console.log("RAN|link-variant|admitted findings=0");
}

if (import.meta.main) {
	try {
		main();
	} catch (error) {
		console.error(`FAIL|link-variant|${(error as Error).message}`);
		process.exit(1);
	}
}
