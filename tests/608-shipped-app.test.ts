import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { sha256 } from "../scripts/lib/rebuild-data";
import { readBuild } from "../scripts/rebuild/lib/candidate-builds";
import {
	type ShippedFacts,
	shippedFindings,
} from "../scripts/rebuild/lib/shipped-app";
import { signedManifest } from "../scripts/rebuild/lib/signed-candidate";
import { standIn } from "./fixtures/signed-copy";

// The release signs the candidate archive a second time, with secure
// timestamps, for the image that Apple notarizes. The app in that image must be
// the app that the gates judged and the guest ran, apart from its signatures
// (`_docs/16-rebuild.md` → From a commit to a candidate ready for signing).

const ROOT = join(import.meta.dir, "..");
const build = readBuild(ROOT);
const receipt = standIn(ROOT);
const TOOL = "Contents/Resources/bin/zmx";
const SEAL = "Contents/_CodeSignature/CodeResources";

/** What the stand-in's app is after a second signature with secure timestamps. */
function shipped(): ShippedFacts {
	const again = receipt.changed.map((c) => ({
		...c,
		size: c.size + 1,
		sha256: sha256(`timestamped ${c.path}`),
	}));
	return structuredClone({
		manifest: signedManifest(build.receipt.bundle_manifest, again),
		modes_sha256: receipt.modes.archive,
		unsigned: Object.fromEntries(
			receipt.changed.flatMap((c) =>
				c.unsigned_masked_sha256 ? [[c.path, c.unsigned_masked_sha256]] : [],
			),
		),
		items: receipt.items,
		secure_timestamps: receipt.items.length,
		verified: true,
	});
}
const judge = (edit: (f: ShippedFacts) => void) => {
	const facts = shipped();
	edit(facts);
	return shippedFindings(facts, receipt, build);
};
const plain = build.receipt.bundle_manifest.find(
	(e) => e.type === "file" && !receipt.changed.some((c) => c.path === e.path),
)?.path as string;
const entry = (f: ShippedFacts, path: string) => {
	const found = f.manifest.find((e) => e.path === path);
	if (!found) throw new Error(`no entry ${path}`);
	return found;
};

describe("the app in the notarized image is the tested app", () => {
	test("a second signature with timestamps changes nothing else", () => {
		expect(judge(() => undefined)).toEqual([]);
	});
	test("a changed file that no signature touches", () => {
		expect(
			judge((f) => {
				entry(f, plain).sha256 = sha256("other");
			}),
		).toEqual([`${plain}: not the file that was tested`]);
	});
	test("code that differs without its signature", () => {
		expect(
			judge((f) => {
				f.unsigned[TOOL] = sha256("other code");
			}),
		).toEqual([`${TOOL}: other code than was tested`]);
	});
	test("a Mach-O file with no digest of its code", () => {
		expect(
			judge((f) => {
				delete f.unsigned[TOOL];
			}),
		).toEqual([`${TOOL}: other code than was tested`]);
	});
	test("an added file, such as a ticket stapled to the app, and a missing one", () => {
		expect(
			judge((f) => {
				f.manifest.push({
					path: "Contents/CodeResources",
					type: "file",
					size: 1,
					sha256: sha256("ticket"),
				});
				f.manifest = f.manifest.filter((e) => e.path !== plain);
			}),
		).toEqual([
			`${plain}: missing`,
			"Contents/CodeResources: not in the tested app",
		]);
	});
	test("a signature record that became a link", () => {
		expect(
			judge((f) => {
				entry(f, SEAL).type = "link";
			}),
		).toEqual([`${SEAL}: not the file that was tested`]);
	});
	test("another mode, another identity, a missing timestamp and a broken seal", () => {
		expect(
			judge((f) => {
				f.modes_sha256 = sha256("modes of another app");
				(f.items[0] as { team: string }).team = "other";
				f.secure_timestamps -= 1;
				f.verified = false;
			}),
		).toEqual([
			"a file mode differs from the tested app",
			`${receipt.items[0]?.path || "the app"}: other signature facts than the tested app`,
			`${receipt.items.length - 1} of ${receipt.items.length} signatures have a secure timestamp`,
			"codesign refuses the app",
		]);
	});
});
