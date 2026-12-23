// The signed copy of the candidate for the guest runs (`_docs/16-rebuild.md` →
// Candidate root → Signed copy). macOS asks before a program in a pane of an
// ad hoc signed YEN may send it an Apple event, and no one answers in the
// guest. The published release has a team identifier and is not asked about.
//
// `--sign` unpacks the candidate archive into an empty scratch folder, strips
// it with the release's `strip_build_paths`, signs it with the release's own
// signing phase (`lib/signed-candidate-phase.ts`), and packs it. Nothing is
// uploaded, no secure timestamp is asked for and no file of the app runs.
// It writes YEN-signed.tar, YEN-signed.txt and SHA256SUMS into `--out`, and
// the receipt `rebuild/build/candidate/signed.json`.
// `--rehearse` does the same with no certificate. Its receipt goes to `--out`,
// and no guest run accepts the copy.
// `--check` judges the committed receipt offline.
// `--shipped` compares the app of the notarized image with that receipt
// (`lib/shipped-app.ts`); it only reads the app.
//
// Usage:
//   bun scripts/rebuild/09-signed-candidate.ts --rehearse --tar <dir>/YEN-candidate.tar --work <empty dir> --out <new dir>
//   bun scripts/rebuild/09-signed-candidate.ts --sign --tar <dir>/YEN-candidate.tar --work <empty dir> --out <new dir>
//   bun scripts/rebuild/09-signed-candidate.ts --check
//   bun scripts/rebuild/09-signed-candidate.ts --shipped <YEN.app of the mounted image>
// Prints RAN|signed-candidate|... or FAIL and exits 1.

import {
	chmodSync,
	copyFileSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { canonicalJson, sha256 } from "../lib/rebuild-data";
import { unregisterUnder } from "./lib/app-registration";
import { identityOf, requireAudited } from "./lib/candidate-builds";
import { stripCopy } from "./lib/candidate-gates-strip";
import { packTar, unpackApp } from "./lib/candidate-root-build";
import { codeItems, readBundle } from "./lib/code-signatures";
import { diskFreeKb } from "./lib/disk-guard";
import { writeOrCheck } from "./lib/exit-data";
import { argValue, checkWorkDir, REPO_ROOT } from "./lib/host";
import { hostInputs } from "./lib/host-inputs";
import { type ShippedFacts, shippedFindings } from "./lib/shipped-app";
import {
	buildOfTar,
	type ChangedFile,
	publicItem,
	SIGNED_RECEIPT,
	type SignedReceipt,
} from "./lib/signed-candidate";
import {
	checkFindings,
	privateFindings,
	rehearsalFindings,
	signingPolicy,
} from "./lib/signed-candidate-check";
import type { Signer } from "./lib/signed-candidate-phase";
import {
	CODESIGN_SECONDS,
	contentsOf,
	probeSandbox,
	requireIdentity,
	type Stage,
	secureTimestamps,
	signApp,
	unsignedDigests,
	verifies,
	verifyArchive,
	writeTools,
} from "./lib/signed-candidate-run";

/** Two copies of the app, its archive and one image need less than 1 GiB. */
const DISK_FLOOR_KB = 12 * 1024 * 1024;

/** The digests the text file beside the archive names. */
function namedBy(tar: string): Record<string, string> {
	const text = readFileSync(tar.replace(/\.tar$/, ".txt"), "utf8");
	return Object.fromEntries(
		[...text.matchAll(/^(\w+)=(.+)$/gm)].map((m) => [m[1], m[2]]),
	);
}

/** The build of the archive, which must be of this tree's host inputs. */
function sourceOf(tar: string) {
	const digest = sha256(readFileSync(tar));
	if (namedBy(tar).sha256 !== digest)
		throw new Error("the archive is not the one its text file names");
	const build = buildOfTar(REPO_ROOT, digest);
	if (build.receipt.host_inputs.sha256 !== hostInputs(REPO_ROOT).sha256)
		throw new Error("the archive is of other host inputs than this tree holds");
	requireAudited(REPO_ROOT, build.receipt.bundle.manifest_sha256);
	return build;
}

/** `--out` is a new folder outside every checkout: the copy is private. */
function checkOut(out: string | undefined): string {
	if (!out) throw new Error("--out <new folder> is required");
	const full = resolve(out);
	if (!relative(REPO_ROOT, full).startsWith(".."))
		throw new Error("--out must be outside the repository");
	for (let at = full; at !== dirname(at); at = dirname(at))
		if (existsSync(join(at, ".git")))
			throw new Error("--out must be outside every git checkout");
	if (existsSync(full)) throw new Error("--out exists already");
	return full;
}

const signatureKind = (
	items: SignedReceipt["items"],
): SignedReceipt["signature"]["kind"] => {
	const kinds = new Set(items.map((i) => i.signature));
	if (kinds.size !== 1) return "other";
	if (kinds.has("developer-id")) return "Developer ID";
	return kinds.has("adhoc") ? "ad hoc" : "other";
};

/** Make the copy in `work` and return its receipt; `<work>/YEN-signed.tar` is its archive. */
async function makeCopy(
	tar: string,
	work: string,
	signer: Signer,
): Promise<SignedReceipt> {
	const build = sourceOf(tar);
	const identity = identityOf(build);
	const stage: Stage = {
		root: REPO_ROOT,
		scratch: join(work, "signing"),
		tools: join(work, "tools"),
		signer,
	};
	writeTools(stage);
	const sandbox = await probeSandbox(stage);
	if (signer === "release") requireIdentity(stage);

	const app = unpackApp(tar, join(stage.scratch, "app"));
	const before = contentsOf(app);
	if (before.manifest_sha256 !== identity.manifest_sha256)
		throw new Error("the unpacked bundle is not the one the receipt names");
	const { machos } = build;
	const temp = join(stage.scratch, "tmp");
	const built = unsignedDigests(app, machos, temp);
	const { files } = stripCopy(REPO_ROOT, stage.scratch, app);
	const stripped = unsignedDigests(
		app,
		files.map((f) => f.path),
		temp,
	);

	const calls = signApp(stage, app);
	const after = contentsOf(app);
	const unsigned = unsignedDigests(app, machos, temp);
	const old = new Map(before.manifest.map((e) => [e.path, e.sha256]));
	const changed = after.manifest
		.filter((e) => e.type === "file" && e.sha256 !== old.get(e.path))
		.map(
			(e): ChangedFile => ({
				path: e.path,
				kind: machos.includes(e.path) ? "macho" : "signature",
				size: e.size as number,
				sha256: e.sha256 as string,
				...(unsigned[e.path] && {
					unsigned_masked_sha256: unsigned[e.path],
					built_unsigned_masked_sha256: built[e.path],
				}),
			}),
		);
	const paths = codeItems(machos);
	const release = new Map(signingPolicy(REPO_ROOT).map((i) => [i.path, i]));
	const items = readBundle(app, paths).map((i) =>
		publicItem(i, release.get(i.path)),
	);
	const secure = secureTimestamps(app, paths);
	const signatures = calls.filter((c) => c.signs);
	const archive = join(work, "YEN-signed.tar");
	packTar(archive, dirname(app), ["YEN.app"]);
	let unregistered = unregisterUnder(work).length;
	rmSync(stage.scratch, { recursive: true });
	const verified = verifyArchive(archive, work, after, () => {
		unregistered += unregisterUnder(work).length;
	});
	return {
		evidence: "executed",
		source: {
			tar_sha256: identity.tar_sha256,
			manifest_sha256: identity.manifest_sha256,
			commit: identity.commit,
			host_inputs: identity.host_inputs,
		},
		archive: {
			tar_sha256: sha256(readFileSync(archive)),
			manifest_sha256: after.manifest_sha256,
		},
		signature: { kind: signatureKind(items), secure_timestamps: secure },
		changed,
		strip: files.map((f) => ({
			...f,
			unsigned_masked_sha256: stripped[f.path] as string,
		})),
		modes: { source: before.modes_sha256, archive: after.modes_sha256 },
		items,
		order: signatures.map((c) => relative(app, c.target)),
		codesign: {
			calls: calls.length,
			signatures: signatures.length,
			limit_seconds: CODESIGN_SECONDS,
		},
		verified,
		sandbox,
		launch_services: { unregistered, remaining: 0 },
	};
}

/** The three files of the output folder, readable by the user alone. */
function writeOut(out: string, archive: string, r: SignedReceipt): void {
	mkdirSync(out, { recursive: true, mode: 0o700 });
	copyFileSync(archive, join(out, "YEN-signed.tar"));
	writeFileSync(
		join(out, "YEN-signed.txt"),
		`sha256=${r.archive.tar_sha256}\ncommit=${r.source.commit}\nhost_inputs=${r.source.host_inputs.sha256}\nbundle_manifest_sha256=${r.archive.manifest_sha256}\nsource_sha256=${r.source.tar_sha256}\n`,
	);
	if (r.signature.kind !== "Developer ID")
		writeFileSync(join(out, "rehearsal.json"), canonicalJson(r));
	const names = readdirSync(out).sort();
	const sums = names.map(
		(n) => `${sha256(readFileSync(join(out, n)))}  ./${n}`,
	);
	writeFileSync(join(out, "SHA256SUMS"), `${sums.join("\n")}\n`);
	for (const n of [...names, "SHA256SUMS"]) chmodSync(join(out, n), 0o600);
	if (!sums[names.indexOf("YEN-signed.tar")]?.startsWith(r.archive.tar_sha256))
		throw new Error("the archive in --out is not the one the receipt names");
}

async function copyMode(signer: Signer): Promise<void> {
	const tar = argValue("--tar");
	if (!tar) throw new Error("--tar <the candidate archive> is required");
	const out = checkOut(argValue("--out"));
	const work = checkWorkDir(argValue("--work"));
	if (readdirSync(work).length > 0) throw new Error("--work is not empty");
	if (diskFreeKb(work) < DISK_FLOOR_KB)
		throw new Error("less than 12 GiB is free");
	try {
		const r = await makeCopy(resolve(tar), work, signer);
		const text = canonicalJson(r);
		const findings =
			signer === "release"
				? checkFindings(REPO_ROOT, text)
				: [
						...rehearsalFindings(REPO_ROOT, r),
						...privateFindings(REPO_ROOT, text),
					];
		requireNone(findings);
		writeOut(out, join(work, "YEN-signed.tar"), r);
		if (signer === "release")
			writeOrCheck(REPO_ROOT, [[SIGNED_RECEIPT, text]], false);
		console.log(summary(r, signer === "release" ? "signed" : "rehearsed"));
	} finally {
		unregisterUnder(work);
		for (const name of readdirSync(work))
			rmSync(join(work, name), { recursive: true, force: true });
	}
}

function summary(r: SignedReceipt, mode: string): string {
	const count = (kind: string) =>
		r.changed.filter((c) => c.kind === kind).length;
	return `RAN|signed-candidate|${mode} signature="${r.signature.kind}" items=${r.items.length} macho=${count("macho")} records=${count("signature")} secure_timestamps=${r.signature.secure_timestamps} calls=${r.codesign.calls} unregistered=${r.launch_services.unregistered} remaining=${r.launch_services.remaining} source=${r.source.tar_sha256} archive=${r.archive.tar_sha256} findings=0`;
}

/** Print each finding, and stop on one. */
function requireNone(findings: string[]): void {
	for (const f of findings) console.error(`FINDING|signed-candidate|${f}`);
	if (findings.length > 0) throw new Error(`${findings.length} findings`);
}

function provenReceipt(): SignedReceipt {
	const path = join(REPO_ROOT, SIGNED_RECEIPT);
	const text = existsSync(path) ? readFileSync(path, "utf8") : null;
	requireNone(checkFindings(REPO_ROOT, text));
	return JSON.parse(text as string) as SignedReceipt;
}

/** Compare the app that ships with the tested copy that the receipt names. */
function shippedMode(app: string): void {
	const receipt = provenReceipt();
	const build = buildOfTar(REPO_ROOT, receipt.source.tar_sha256);
	const scratch = mkdtempSync(join(tmpdir(), "yen-shipped-"));
	try {
		const paths = codeItems(build.machos);
		const release = new Map(signingPolicy(REPO_ROOT).map((i) => [i.path, i]));
		const { manifest, modes_sha256 } = contentsOf(app);
		const present = new Set(manifest.map((e) => e.path));
		requireNone(
			build.machos.filter((p) => !present.has(p)).map((p) => `${p}: missing`),
		);
		const facts: ShippedFacts = {
			manifest,
			modes_sha256,
			unsigned: unsignedDigests(app, build.machos, scratch),
			items: readBundle(app, paths).map((i) =>
				publicItem(i, release.get(i.path)),
			),
			secure_timestamps: secureTimestamps(app, paths),
			verified: verifies(app),
		};
		requireNone(shippedFindings(facts, receipt, build));
		console.log(
			`RAN|signed-candidate|shipped files=${manifest.filter((e) => e.type === "file").length} macho=${build.machos.length} secure_timestamps=${facts.secure_timestamps} tested=${receipt.archive.tar_sha256} findings=0`,
		);
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

async function main(): Promise<void> {
	const modes = ["--sign", "--rehearse", "--check", "--shipped"].filter((m) =>
		process.argv.includes(m),
	);
	if (modes.length !== 1)
		throw new Error(
			"one of --sign, --rehearse, --check and --shipped is required",
		);
	const app = argValue("--shipped");
	if (modes[0] === "--check") console.log(summary(provenReceipt(), "checked"));
	else if (modes[0] === "--shipped") {
		if (!app) throw new Error("--shipped <YEN.app> is required");
		shippedMode(resolve(app));
	} else await copyMode(modes[0] === "--sign" ? "release" : "ad-hoc");
}

if (import.meta.main) {
	try {
		await main();
	} catch (error) {
		console.error(`FAIL|signed-candidate|${(error as Error).message}`);
		process.exit(1);
	}
}
