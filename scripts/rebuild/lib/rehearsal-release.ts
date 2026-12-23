// The release the update rehearsal serves (`_docs/16-rebuild.md` → Update
// rehearsal): the archive and the feed as the release step left them, judged
// here the way 1.313's updater will judge them, and the feeds of each case.
// Only the public key is read. The control's other key is made for one run and
// kept nowhere.

import {
	createPublicKey,
	generateKeyPairSync,
	type KeyObject,
	sign,
	verify,
} from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { sha256 } from "../../lib/rebuild-data";

const DOWNLOADS = "https://github.com/8bittts/yenchat/releases/download";
/** Where the guest's server holds the files of the release. */
export const STAGED_URL = "https://yen.chat/rehearsal/";
export const FEEDS = ["shipped", "full", "wrongkey", "short", "cut"] as const;
export type Feed = (typeof FEEDS)[number];

/** `2.000` → `2000`, the build number and the number in each file name. */
export function buildOf(version: string): string {
	const m = /^([1-9])\.(\d{3})$/.exec(version);
	if (!m) throw new Error(`unsafe version ${version}`);
	return `${m[1]}${m[2]}`;
}

export function releaseUrl(version: string): string {
	return `${DOWNLOADS}/v${version}/yen-${buildOf(version)}.dmg`;
}

/** An Ed25519 public key from the base64 text of `SUPublicEDKey`. */
export function publicKey(base64: string): KeyObject {
	const raw = Buffer.from(base64, "base64");
	if (raw.length !== 32) throw new Error("the public key is not 32 bytes");
	const der = Buffer.concat([
		Buffer.from("302a300506032b6570032100", "hex"),
		raw,
	]);
	return createPublicKey({ key: der, format: "der", type: "spki" });
}

interface Enclosure {
	url: string;
	length: number;
	signature: string;
	deltaFrom: string | undefined;
}

function enclosures(feed: string): Enclosure[] {
	return [...feed.matchAll(/<enclosure\b([^>]*?)\/>/g)].map((m) => {
		const at = new Map(
			[...(m[1] ?? "").matchAll(/([\w:]+)="([^"]*)"/g)].map((a) => [
				a[1],
				a[2],
			]),
		);
		return {
			url: at.get("url") ?? "",
			length: Number(at.get("length")),
			signature: at.get("sparkle:edSignature") ?? "",
			deltaFrom: at.get("sparkle:deltaFrom"),
		};
	});
}

const element = (feed: string, name: string) =>
	new RegExp(`<${name}>([^<]*)</${name}>`).exec(feed)?.[1];

export interface Release {
	appcastSha256: string;
	version: string;
	archive: { name: string; data: Buffer; sha256: string };
	/** The patches of the feed, by the build each one starts from. */
	deltas: { from: string; name: string; data: Buffer }[];
	feeds: Record<Feed, string>;
}

/**
 * Read `yen-<build>.dmg`, `appcast.xml` and the deltas of `folder`. Throws on
 * anything that would make an installed 1.313 pass over or refuse the update,
 * and on another archive than the digest `named`, when there is one.
 */
export function readRelease(
	folder: string,
	version: string,
	keyText: string,
	minOS: string,
	named = "",
): Release {
	const source = readFileSync(join(folder, "appcast.xml"));
	const appcastSha256 = sha256(source);
	const feed = source.toString("utf8");
	const key = publicKey(keyText);
	const need = (ok: boolean, what: string) => {
		if (!ok) throw new Error(`appcast.xml: ${what}`);
	};
	need(feed.split("<item>").length === 2, "not exactly one item");
	need(
		element(feed, "sparkle:version") === buildOf(version) &&
			element(feed, "sparkle:shortVersionString") === version,
		`the item is not ${version}`,
	);
	need(
		element(feed, "sparkle:minimumSystemVersion") === minOS,
		`the minimum system is not ${minOS}`,
	);
	const read = (e: Enclosure) => {
		const name = e.url.split("/").pop() ?? "";
		need(e.url === `${DOWNLOADS}/v${version}/${name}`, `wrong URL ${e.url}`);
		need(existsSync(join(folder, name)), `the folder has no ${name}`);
		const data = readFileSync(join(folder, name));
		need(data.length === e.length, `${name} is not ${e.length} bytes`);
		need(
			verify(null, data, key, Buffer.from(e.signature, "base64")),
			`the signature of ${name} is not by the key of the installed app`,
		);
		return { name, data };
	};
	const all = enclosures(feed);
	const fulls = all.filter((e) => e.deltaFrom === undefined);
	const [full] = fulls;
	if (!full || fulls.length !== 1)
		throw new Error("appcast.xml: not exactly one archive");
	need(full.url === releaseUrl(version), `wrong URL ${full.url}`);
	const archive = read(full);
	const digest = sha256(archive.data);
	if (named !== "" && named !== digest)
		throw new Error(`${archive.name} is not the archive of version.json`);
	const deltas = all
		.filter((e) => e.deltaFrom !== undefined)
		.map((e) => ({ from: e.deltaFrom ?? "", ...read(e) }));
	const shipped = feed.replaceAll(`${DOWNLOADS}/v${version}/`, STAGED_URL);
	const whole = shipped.replace(/<sparkle:deltas[\s\S]*<\/sparkle:deltas>/, "");
	const other = generateKeyPairSync("ed25519").privateKey;
	return {
		version,
		appcastSha256,
		archive: { ...archive, sha256: digest },
		deltas,
		feeds: {
			shipped,
			full: whole,
			wrongkey: whole.replace(
				full.signature,
				sign(null, archive.data, other).toString("base64"),
			),
			short: whole,
			cut: whole,
		},
	};
}
