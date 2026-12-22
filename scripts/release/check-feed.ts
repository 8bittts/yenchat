// Judge a release folder as an installed YEN judges it. The folder holds the
// files of this release and no other. The feed holds one item of the version,
// the minimum system of the app, and for the image and each delta the GitHub
// address, the length and the signature, each where Sparkle reads it; an element
// or attribute that YEN does not write can hide the update, so none passes. The
// checksum file holds the image's digest, and version.sig signs version.json,
// whose date lies between the commit of the app and today.
//
//   bun scripts/release/check-feed.ts <release folder> <YEN.app>

import { spawnSync } from "node:child_process";
import { verify } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { plistValue } from "../rebuild/lib/capture-input";
import {
	buildOf,
	publicKey,
	readRelease,
	releaseUrl,
} from "../rebuild/lib/rehearsal-release";

/** How often the feed may hold each element; 0 is any number. */
const ELEMENTS: Record<string, number> = {
	rss: 1,
	channel: 1,
	title: 2,
	description: 2,
	language: 1,
	item: 1,
	link: 1,
	pubDate: 1,
	enclosure: 0,
	"sparkle:version": 1,
	"sparkle:shortVersionString": 1,
	"sparkle:minimumSystemVersion": 1,
	"sparkle:deltas": 1,
};
const ATTRIBUTES = new Set([
	"url",
	"length",
	"type",
	"sparkle:edSignature",
	"sparkle:deltaFrom",
	"sparkle:deltaFromSparkleExecutableSize",
	"sparkle:deltaFromSparkleLocales",
]);

const SPARKLE = "http://www.andymatuschak.org/xml-namespaces/sparkle";
const ITEM = "/rss/channel/item";
const ORIGIN = "@*[name()='sparkle:deltaFrom']";

/** Each XPath and what it must give for the feed to hold its parts in place. */
const places = (version: string, minOS: string, deltas: number) => ({
	"count(//processing-instruction())": "0",
	"count(//channel)": "1",
	[`count(${ITEM})`]: "1",
	[`string(${ITEM}/*[name()='sparkle:version'])`]: buildOf(version),
	[`string(${ITEM}/*[name()='sparkle:shortVersionString'])`]: version,
	[`string(${ITEM}/*[name()='sparkle:minimumSystemVersion'])`]: minOS,
	"count(//enclosure)": `${deltas + 1}`,
	[`count(${ITEM}/enclosure[not(${ORIGIN})])`]: "1",
	[`count(${ITEM}/*[name()='sparkle:deltas']/enclosure[${ORIGIN}])`]: `${deltas}`,
	[`count((//*|//@*)[starts-with(name(),'sparkle:') and namespace-uri()!='${SPARKLE}'])`]:
		"0",
	"count(//*[not(contains(name(),':')) and namespace-uri()!=''])": "0",
});

function requirePlaces(file: string, expected: Record<string, string>) {
	const paths = Object.keys(expected);
	const r = spawnSync("/usr/bin/xmllint", [
		"--xpath",
		`concat(${paths.join(",'|',")})`,
		file,
	]);
	const found = r.stdout.toString().trimEnd().split("|");
	for (const [i, path] of paths.entries())
		if (r.status !== 0 || found[i] !== expected[path])
			throw new Error(
				`appcast.xml: a part is not in its place: ${path} is ${found[i]}, not ${expected[path]}`,
			);
}

function requireShape(file: string, feed: string) {
	const need = (ok: boolean, what: string) => {
		if (!ok) throw new Error(`appcast.xml: ${what}`);
	};
	const lint = spawnSync("/usr/bin/xmllint", ["--noout", file]);
	need(lint.status === 0, "the feed is no whole XML");
	const bare = feed.replace(/<!\[CDATA\[[\s\S]*?\]\]>/g, "");
	need(!bare.includes("<!"), "the feed holds a comment or a declaration");
	const names = [...bare.matchAll(/<([\w:]+)/g)].map((m) => m[1] ?? "");
	const count = (name: string) => names.filter((n) => n === name).length;
	need(count("item") === 1, "not exactly one item");
	for (const name of new Set(names)) {
		const most = ELEMENTS[name];
		need(most !== undefined, `unexpected ${name}`);
		need(most === 0 || count(name) <= (most ?? 0), `more than one ${name}`);
	}
	const enclosures = [...bare.matchAll(/<enclosure\b([^>]*?)\/>/g)];
	need(
		enclosures.length === count("enclosure"),
		"an enclosure that the judge did not read",
	);
	for (const [, text = ""] of enclosures) {
		const rest = text.replace(/([\w:]+)="[^"]*"/g, (_, name) => {
			need(ATTRIBUTES.has(name), `unexpected ${name}`);
			return "";
		});
		need(rest.trim() === "", "an enclosure that the judge did not read");
	}
}

/** The day, in this Mac's time, of the commit the app was built from. */
function commitDay(app: string): string {
	const commit = plistValue(app, "YENCommit") ?? "";
	const args = ["show", "-s", "--format=%cd", "--date=format-local:%Y-%m-%d"];
	const r = /^[0-9a-f]{7,40}$/.test(commit)
		? spawnSync("git", ["-C", import.meta.dir, ...args, commit])
		: undefined;
	const day = r?.status === 0 ? r.stdout.toString().trim() : "";
	if (!DAY.test(day)) throw new Error(`no commit ${commit} for the app`);
	return day;
}

const DAY = /^\d{4}-\d\d-\d\d$/;
const isDay = (text: unknown): text is string => {
	if (typeof text !== "string" || !DAY.test(text)) return false;
	const time = Date.parse(`${text}T00:00:00Z`);
	return !Number.isNaN(time) && new Date(time).toISOString().startsWith(text);
};

function requireVersionFile(
	folder: string,
	app: string,
	record: Record<string, string>,
	minOS: string,
	key: string,
) {
	const need = (ok: boolean, what: string) => {
		if (!ok) throw new Error(`version.json: ${what}`);
	};
	need(record.minOS === minOS, `minimum system ${record.minOS}, not ${minOS}`);
	need(record.url === releaseUrl(record.version ?? ""), "another address");
	const day: unknown = record.releaseDate;
	if (!isDay(day)) throw new Error("version.json: no release date");
	const first = commitDay(app);
	const today = new Date().toLocaleDateString("sv");
	need(
		first <= day && day <= today,
		`the release date ${day} is not from ${first} to ${today}`,
	);
	const signature = readFileSync(join(folder, "version.sig"), "utf8");
	if (
		!verify(
			null,
			readFileSync(join(folder, "version.json")),
			publicKey(key),
			Buffer.from(signature, "base64"),
		)
	)
		throw new Error("version.sig is not the signature of version.json");
}

function judge(folder: string, app: string): string {
	const text = (name: string) => readFileSync(join(folder, name), "utf8");
	const key = plistValue(app, "SUPublicEDKey") ?? "";
	const minOS = plistValue(app, "LSMinimumSystemVersion") ?? "";
	const record = JSON.parse(text("version.json"));
	const { version, sha256 } = record;
	if (!/^[0-9a-f]{64}$/.test(sha256))
		throw new Error("version.json names no image digest");
	const release = readRelease(folder, version, key, minOS, sha256);
	requireShape(join(folder, "appcast.xml"), text("appcast.xml"));
	const build = buildOf(version);
	if (new Set(release.deltas.map((d) => d.name)).size !== release.deltas.length)
		throw new Error("appcast.xml: a delta more than once");
	requirePlaces(
		join(folder, "appcast.xml"),
		places(version, minOS, release.deltas.length),
	);
	for (const { from, name } of release.deltas)
		if (name !== `YEN${build}-${from}.delta`)
			throw new Error(`appcast.xml: ${name} is not from build ${from}`);

	const checksum = `${release.archive.name}.sha256`;
	const files = new Set([
		"appcast.xml",
		"version.json",
		"version.sig",
		release.archive.name,
		checksum,
		...release.deltas.map((d) => d.name),
	]);
	for (const entry of readdirSync(folder, { withFileTypes: true }))
		if (!entry.isFile() || !files.has(entry.name))
			throw new Error(`${entry.name} is no file of this release`);
	if (text(checksum).trim() !== sha256)
		throw new Error(`${checksum} is not the digest of the image`);
	requireVersionFile(folder, app, record, minOS, key);
	return `RAN|release-feed|build=${build} files=${release.deltas.length + 1}`;
}

try {
	const [folder = "", app = ""] = process.argv.slice(2);
	console.log(judge(folder, app));
} catch (error) {
	console.log(
		`  ERROR: ${error instanceof Error ? error.message : String(error)}`,
	);
	process.exit(1);
}
