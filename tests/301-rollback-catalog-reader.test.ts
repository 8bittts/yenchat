// A catalog digest depends on the reader that made the dump, so two digests
// made by different readers do not compare (`_docs/16-rebuild.md` → Rollback
// archive). In 07's checkout comparison, a reference file whose bytes are the
// release file's is the release file: the offline-versus-release result of
// `bundles.json` stands for it. Nothing else substitutes. The requirement
// changed: the snapshot is now read on another macOS than `bundles.json`.

import { describe, expect, test } from "bun:test";
import type { SnapEntry } from "../scripts/rebuild/57-host-bundle";
import {
	checkoutSide,
	compareWith,
} from "../scripts/rebuild/lib/rollback-compare";

const CAR = "Contents/Resources/Assets.car";
const KNOWN = new Set([CAR]);

const car = (sha256: string, catalog: string, reader?: string): SnapEntry => ({
	path: CAR,
	type: "file",
	sha256,
	catalog_sha256: catalog,
	...(reader ? { catalog_reader: reader } : {}),
});

/** The checkout comparison as 07 judges it. */
const checkout = (
	offline: SnapEntry,
	reference: SnapEntry,
	release: SnapEntry,
) =>
	compareWith([offline], checkoutSide([reference], [offline], [release]), KNOWN)
		.findings;

describe("07's checkout comparison of an asset catalog", () => {
	test("the release's bytes with another reader's digest stand on the record's offline-versus-release result", () => {
		expect(
			checkout(
				car("offline", "old-reader-digest"),
				car("release", "new-reader-digest", "1011.5"),
				car("release", "old-reader-digest"),
			),
		).toEqual([]);
	});

	test("other bytes than the release's with another reader's digest are a finding, even when the digests agree", () => {
		expect(
			checkout(
				car("offline", "old-reader-digest"),
				car("other", "old-reader-digest", "1011.5"),
				car("release", "old-reader-digest"),
			),
		).toEqual([`content:${CAR}`]);
	});

	test("an offline-versus-release failure still fails the checkout comparison", () => {
		expect(
			checkout(
				car("offline", "offline-digest"),
				car("release", "new-reader-digest", "1011.5"),
				car("release", "old-reader-digest"),
			),
		).toEqual([`content:${CAR}`]);
	});

	test("the same reader on both sides compares the digests as before", () => {
		expect(
			checkout(
				car("offline", "digest", "1011.5"),
				car("other", "digest", "1011.5"),
				car("release", "digest", "1011.5"),
			),
		).toEqual([]);
	});
});
