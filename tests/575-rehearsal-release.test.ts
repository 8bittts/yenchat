// The release the update rehearsal serves, and the server that serves it. An
// installed 1.313 refuses or passes over an update with a wrong signature,
// size, version or minimum system, so the reader must refuse each before a
// guest starts. The keys here are made for the test.

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash, generateKeyPairSync, sign, verify } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { certificateScript } from "../scripts/rebuild/lib/guest-rehearsal";
import {
	buildOf,
	publicKey,
	readRelease,
	releaseUrl,
} from "../scripts/rebuild/lib/rehearsal-release";
import { serve } from "../scripts/rebuild/lib/rehearsal-server";

const root = mkdtempSync(join(tmpdir(), "yen-rehearsal-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const keys = generateKeyPairSync("ed25519");
const other = generateKeyPairSync("ed25519");
const KEY = keys.publicKey
	.export({ format: "der", type: "spki" })
	.subarray(-32)
	.toString("base64");
const signed = (data: Buffer, key = keys.privateKey) =>
	sign(null, data, key).toString("base64");

const DMG = Buffer.alloc(100_000, "image");
const DELTA = Buffer.from("patch");
const PREFIX = "https://github.com/8bittts/yenchat/releases/download/v2.000";
const FEED = `<rss><channel><item>
<sparkle:version>2000</sparkle:version>
<sparkle:shortVersionString>2.000</sparkle:shortVersionString>
<enclosure
  url="${PREFIX}/yen-2000.dmg" length="${DMG.length}" type="application/x-apple-diskimage"
  sparkle:edSignature="${signed(DMG)}" />
<sparkle:deltas xmlns:sparkle="x">
<enclosure url="${PREFIX}/YEN2000-1313.delta" sparkle:deltaFrom="1313" length="${DELTA.length}" sparkle:edSignature="${signed(DELTA)}" />
</sparkle:deltas>
<sparkle:minimumSystemVersion>27.0</sparkle:minimumSystemVersion>
</item></channel></rss>`;

let n = 0;
function folder(feed = FEED, dmg = DMG): string {
	const dir = join(root, `release-${++n}`);
	mkdirSync(dir);
	writeFileSync(join(dir, "appcast.xml"), feed);
	writeFileSync(join(dir, "yen-2000.dmg"), dmg);
	writeFileSync(join(dir, "YEN2000-1313.delta"), DELTA);
	return dir;
}
const read = (dir: string) => readRelease(dir, "2.000", KEY, "27.0");

describe("the release reader", () => {
	test("takes a release that 1.313 can install, and points its files at the guest", () => {
		const r = read(folder());
		expect(r.appcastSha256).toBe(
			createHash("sha256").update(FEED).digest("hex"),
		);
		expect(r.archive.sha256).toBe(
			createHash("sha256").update(DMG).digest("hex"),
		);
		expect(r.deltas.map((d) => d.from)).toEqual(["1313"]);
		expect(r.feeds.shipped).toBe(
			FEED.replaceAll(`${PREFIX}/`, "https://yen.chat/rehearsal/"),
		);
		expect(r.feeds.full).not.toContain("delta");
		expect(r.feeds.full).toContain("yen-2000.dmg");
		expect(releaseUrl("1.284")).toEndWith("/v1.284/yen-1284.dmg");
		expect(() => buildOf("2.0")).toThrow("unsafe version");
	});

	test("signs the control's archive with a key that is not the app's", () => {
		const { wrongkey, full } = read(folder()).feeds;
		const text = /edSignature="([^"]+)"/.exec(wrongkey)?.[1] ?? "";
		const signature = Buffer.from(text, "base64");
		expect(signature.length).toBe(64);
		expect(verify(null, DMG, publicKey(KEY), signature)).toBe(false);
		expect(wrongkey.replace(text, signed(DMG))).toBe(full);
	});

	test.each([
		[
			"another key",
			FEED.replace(signed(DMG), signed(DMG, other.privateKey)),
			"signature of yen-2000.dmg",
		],
		[
			"a delta of another key",
			FEED.replace(signed(DELTA), signed(DELTA, other.privateKey)),
			"signature of YEN2000-1313.delta",
		],
		[
			"no signature",
			FEED.replace(signed(DMG), ""),
			"signature of yen-2000.dmg",
		],
		[
			"another length",
			FEED.replace(`length="${DMG.length}"`, 'length="1"'),
			"is not 1 bytes",
		],
		[
			"the build of 1.313",
			FEED.replace(">2000<", ">1313<"),
			"the item is not 2.000",
		],
		[
			"another version",
			FEED.replace(">2.000<", ">2.001<"),
			"the item is not 2.000",
		],
		[
			"a newer minimum system",
			FEED.replace(">27.0<", ">28.0<"),
			"the minimum system is not 27.0",
		],
		["another host", FEED.replace("github.com", "example.com"), "wrong URL"],
		["another tag", FEED.replace("v2.000/yen", "v1.313/yen"), "wrong URL"],
		[
			"a missing file",
			FEED.replace("YEN2000-1313.delta", "YEN2000-1.delta"),
			"the folder has no",
		],
		["2 items", `${FEED}<item></item>`, "not exactly one item"],
		[
			"no archive",
			FEED.replace(/<enclosure\s+url="[^"]+dmg"[^>]*>/, ""),
			"not exactly one archive",
		],
	])("refuses a feed with %s", (_name, feed, text) => {
		expect(feed).not.toBe(FEED);
		expect(() => read(folder(feed))).toThrow(text);
	});

	test("takes only the archive that version.json names, once it names one", () => {
		const { sha256 } = read(folder()).archive;
		const of = (named: string) =>
			readRelease(folder(), "2.000", KEY, "27.0", named).archive.sha256;
		expect([of(""), of(sha256)]).toEqual([sha256, sha256]);
		expect(() => of("0".repeat(64))).toThrow(
			"yen-2000.dmg is not the archive of version.json",
		);
	});

	test("refuses a changed archive of the same size", () => {
		const changed = Buffer.from(DMG);
		changed[500] = 0;
		expect(() => read(folder(FEED, changed))).toThrow(
			"signature of yen-2000.dmg",
		);
	});
});

describe("the staging server", () => {
	const dir = join(root, "served");
	let port = 0;
	let server: ReturnType<typeof serve>;
	beforeAll(() => {
		for (const d of ["feeds", "files"])
			mkdirSync(join(dir, d), { recursive: true });
		const made = spawnSync("/bin/sh", ["-e"], {
			input: certificateScript(dir),
		});
		expect(made.status).toBe(0);
		for (const f of ["shipped", "short", "cut"])
			writeFileSync(join(dir, "feeds", `${f}.xml`), FEED);
		writeFileSync(join(dir, "files", "yen-2000.dmg"), DMG);
		writeFileSync(join(dir, "secret.txt"), "secret");
		server = serve(dir, 0);
		port = (server.address() as AddressInfo).port;
	}, 60_000);
	afterAll(() => {
		server.close();
	}, 60_000);

	async function get(
		mode: string,
		path: string,
		agent = "YEN/1.313 Sparkle/2.9.6",
	) {
		writeFileSync(join(dir, "mode"), `${mode}\n`);
		const p = Bun.spawn(
			[
				"/usr/bin/curl",
				"-s",
				"--path-as-is",
				"--cacert",
				join(dir, "root.pem"),
				"--resolve",
				`yen.chat:${port}:127.0.0.1`,
				"-A",
				agent,
				"-w",
				"%{stderr}%{http_code}",
				`https://yen.chat:${port}${path}`,
			],
			{ stdout: "pipe", stderr: "pipe" },
		);
		const [body, status] = await Promise.all([
			new Response(p.stdout).bytes(),
			new Response(p.stderr).text(),
		]);
		return { body: Buffer.from(body), status, exit: await p.exited };
	}
	const last = () =>
		readFileSync(join(dir, "requests.txt"), "utf8").trim().split("\n").at(-1);

	test("macOS accepts the certificate for yen.chat, and only by this root", () => {
		const verifyCert = (name: string, ...anchor: string[]) =>
			spawnSync("/usr/bin/security", [
				"verify-cert",
				"-L",
				"-c",
				join(dir, "cert.pem"),
				"-p",
				"ssl",
				"-s",
				name,
				...anchor,
			]).status;
		expect(verifyCert("yen.chat", "-r", join(dir, "root.pem"))).toBe(0);
		expect(verifyCert("example.com", "-r", join(dir, "root.pem"))).not.toBe(0);
		expect(verifyCert("yen.chat")).not.toBe(0);
	});

	test("sends the feed and the whole archive, and logs what it sent to whom", async () => {
		expect((await get("shipped", "/stable/appcast.xml")).body.toString()).toBe(
			FEED,
		);
		expect(last()).toBe(
			`shipped feed 200 ${FEED.length} ${FEED.length} sparkle`,
		);
		const got = await get("shipped", "/rehearsal/yen-2000.dmg", "curl");
		expect(got.body.equals(DMG)).toBe(true);
		expect(last()).toBe(
			`shipped yen-2000.dmg 200 ${DMG.length} ${DMG.length} other`,
		);
	});

	test("short is half an archive that looks complete, and cut is a dropped download", async () => {
		const short = await get("short", "/rehearsal/yen-2000.dmg");
		expect([short.exit, short.body.length]).toEqual([0, DMG.length / 2]);
		const cut = await get("cut", "/rehearsal/yen-2000.dmg");
		expect([cut.exit, cut.body.length]).toEqual([18, DMG.length / 2]);
		expect((await get("cut", "/stable/appcast.xml")).body.toString()).toBe(
			FEED,
		);
	});

	test("a server that has no port writes no pid", async () => {
		const p = Bun.spawn(
			[
				process.execPath,
				"scripts/rebuild/lib/rehearsal-server.ts",
				dir,
				String(port),
			],
			{ stderr: "pipe" },
		);
		expect(await new Response(p.stderr).text()).toContain("EADDRINUSE");
		expect(await p.exited).not.toBe(0);
		expect(existsSync(join(dir, "server.pid"))).toBe(false);
	});

	test("serves nothing else of its folder", async () => {
		for (const path of [
			"/rehearsal/../secret.txt",
			"/rehearsal/..",
			"/key.pem",
			"/rehearsal/none.dmg",
		]) {
			const got = await get("shipped", path);
			expect([got.status, got.body.length]).toEqual(["404", 0]);
		}
	});
});
