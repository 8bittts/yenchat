// A simulated record of the reference-test run (`scripts/rebuild/lib/guest-tests.ts`):
// the contract passes every test on the candidate manifest's product files, and
// the control fails its named tests of tests/176 on a copy with one changed file.

import { join } from "node:path";
import { expectOf } from "../../scripts/rebuild/119-guest-tests";
import {
	CONTROL_FAILS,
	CONTROL_FILE,
	GT_FILES,
	type GtExpect,
	type GtRecord,
	PRODUCT_ROOTS,
	productDigest,
	stepNames,
} from "../../scripts/rebuild/lib/guest-tests";

const ROOT = join(import.meta.dir, "../..");
const BUN = "b".repeat(64);
export const F176 = "tests/176-cli-sessions-remote-contract.test.ts";

export function simulated(
	run: "gt-candidate" | "gt-control",
	EXPECT: GtExpect = expectOf(ROOT),
): GtRecord {
	const control = run === "gt-control";
	const product = Object.fromEntries(
		EXPECT.product.map((p) => [p.tree, p.sha256]),
	);
	if (control) product[CONTROL_FILE] = "c".repeat(64);
	const markers: Record<string, Record<string, string>> = {
		"gt-tools": {
			manifest: "verified",
			manifest_files: "18",
			yen_before: "absent",
			bun_sha256: BUN,
			bun_version: "1.5.0",
		},
		"gt-devtools": { developer_dir: "absent", installer_before: "0" },
		"gt-stage": {
			archive_sha256: "verified",
			codesign: "verified",
			executable_sha256: EXPECT.candidate.executable_sha256,
		},
		"gt-control-copy": { control_sha256: "c".repeat(64) },
		"gt-tree": {},
		"gt-tests": { samples: "200", installer_seen: "0", install_flag_seen: "0" },
		"gt-collect": {},
		"gt-after": {
			installer_after: "0",
			install_flag_after: "absent",
			developer_dir_after: "absent",
			yen_after: "absent",
		},
	};
	const steps = Object.fromEntries(
		stepNames(run).map((name) => [name, { ...markers[name], marker: name }]),
	);
	return {
		id: run,
		control,
		candidate: {
			...EXPECT.candidate,
			tar_sha256: "d".repeat(64),
			archive_sha256: "e".repeat(64),
		},
		bun: { sha256: BUN, version: "1.5.0" },
		tools: {
			sha256: "a".repeat(64),
			manifest_sha256: "f".repeat(64),
			files: 18,
			bun_sha256: BUN,
		},
		product,
		product_after_sha256: productDigest(product, PRODUCT_ROOTS),
		files: Object.entries(GT_FILES).map(([file, roots]) => ({
			file,
			exit: control && file === F176 ? 1 : 0,
			seconds: 5,
			product_sha256: productDigest(product, roots),
			tests: [
				{ name: `${file} > one`, result: "passed" as const },
				...(file === F176
					? CONTROL_FAILS.map((name) => ({
							name,
							result: control ? ("failed" as const) : ("passed" as const),
						}))
					: []),
			],
		})),
		steps,
	};
}
