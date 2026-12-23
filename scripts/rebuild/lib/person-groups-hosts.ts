// The steps of the Hosts groups of person checks (`_docs/16-rebuild.md` →
// Person checks): a private sshd on 127.0.0.1 stands in for the other Mac.
// Group 7 alone reaches a real second Mac, and only at the address it is given.

import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { mustRun, run } from "./host";
import { pause, waitFor } from "./interrupt";
import { type Copy, type LaunchOptions, PALETTE_FIELD } from "./person-copy";
import { count, headers, theCopy } from "./person-groups";
import { MACS, Peer, tailscaleStatus } from "./person-peer";
import type { Notes, Steps } from "./person-run";
import { pidsWithToken } from "./run-guard-leftover";
import { pidPath } from "./run-guard-proc";

const B = 11;
const D = 2;
const U = 32;
const CLOSED = "=Hosts";

async function open(
	copy: Copy,
	peer: Peer,
	options: LaunchOptions = {},
	mode: "persistent" | "transient" = "persistent",
): Promise<void> {
	copy.setPref("tabSidebarEnabled", "-bool", "true");
	copy.setPref("tabSidebarPresentationMode", mode);
	copy.setPref("tabSidebarPersistentVisible", "-bool", "true");
	await copy.launch({ ...options, env: peer.launchEnv() });
}

const tabs = (copy: Copy): number =>
	Number(copy.tell("get count of tabs of window 1"));
const section = (copy: Copy): string =>
	copy.tree("AXButton", CLOSED)[0]?.value ?? "no Hosts row";

/**
 * The palette's Hosts rows whose own words hold the text. A row's help text names
 * its Mac while that Mac is still listed, and the sidebar has a row of the session
 * too, so neither counts.
 */
const hostRows = (copy: Copy, row: string): string[] =>
	copy
		.tree("AXButton", "Hosts: ")
		.map((e) => e.title || e.label)
		.filter((words) => words.startsWith("Hosts: ") && words.includes(row));

/** Open the palette on its Hosts rows and wait until the Macs have answered. */
async function findHost(copy: Copy, row: string, ms: number): Promise<void> {
	await copy.palette("hosts", "Hosts: ");
	if (!(await waitFor(() => hostRows(copy, row).length > 0, ms, 150)))
		throw new Error(`the palette shows no Hosts row "${row}"`);
}

/** Choose the row of the palette that names the text, once the Macs have answered. */
export async function chooseHost(
	copy: Copy,
	row: string,
	ms = 15_000,
): Promise<void> {
	await findHost(copy, row, ms);
	// The row says how long its session runs and is drawn again each second, so
	// it is named without that, and a press that met an old row is done again.
	const [words = ""] = (hostRows(copy, row)[0] ?? "").split(" · ");
	const closed = () => copy.tree("AXTextField", PALETTE_FIELD).length === 0;
	for (let left = 3; left > 0; left--) {
		if (copy.tries("press", "AXButton", words)) return pause(300);
		if (await waitFor(closed, 1500, 150)) return;
	}
	throw new Error(`the palette did not take the row "${row}"`);
}

/** Open the stand-in's session in a tab and wait until the link is up. */
async function attach(copy: Copy, peer: Peer): Promise<string> {
	const before = tabs(copy);
	await chooseHost(copy, `on ${MACS.loop[0]}`);
	await waitFor(() => tabs(copy) > before, 5000, 150);
	if (!(await waitFor(() => peer.state() === "attached", 15_000, 500)))
		throw new Error("the session on the other Mac was not attached");
	return copy.focused();
}

/** The command line of the attach under the copy, from the word sessions on. */
const attachCommand = (copy: Copy): string =>
	attachIn(
		run("/bin/ps", ["-A", "-ww", "-o", "pid=,ppid=,command="]).stdout,
		copy.pid,
	);

/** The attach command that runs below `pid` in this process table. `yen` ends in an exec of its `core/sessions`. */
export function attachIn(table: string, pid: number): string {
	const lines = table
		.split("\n")
		.map((l) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(l))
		.filter((m): m is RegExpExecArray => m !== null);
	const below = new Set([String(pid)]);
	for (let size = 0; size !== below.size; ) {
		size = below.size;
		for (const [, pid = "", ppid = ""] of lines)
			if (below.has(ppid)) below.add(pid);
	}
	const runs =
		/^.*\/(?:bin\/yen|core\/sessions)(?: sessions)? (attach --host )/;
	const found = lines
		.filter(([, pid = ""]) => below.has(pid))
		.map(([, , , command = ""]) => command)
		.find((c) => runs.test(c) && !/exec|\$/.test(c));
	return found?.replace(runs, "yen sessions $1").trim() ?? "none";
}

// Groups 5a, 5e and 5f.

const discovery: Steps = async (notes) => {
	const copy = theCopy();
	const peer = new Peer(copy);
	copy.config();
	await peer.make("loop");
	await peer.up();
	await notes.row("EPV-discovery-on-request", async () => {
		await open(copy, peer);
		await copy.find("AXButton", CLOSED);
		await pause(6000);
		notes.see("looks.closed", peer.runs().length);
		await copy.press("AXButton", CLOSED);
		const from = Date.now();
		await waitFor(() => peer.runs().length > 0, 3000);
		await pause(1500);
		notes.see("looks.first", peer.runs().length);
		await pause(63_000);
		const all = peer.runs();
		const seconds = Math.round((Date.now() - from) / 1000);
		notes.see("looks.open", `${all.length} in ${seconds} s`);
		const ours = all.every((pid) => pid === copy.pid);
		notes.see("looks.parent", ours ? "the copy" : "another process");
	});
};

/**
 * When the Hosts section of a sidebar looks for Macs. `wait` is the clock, so a
 * test can run these minutes in no time.
 */
export async function sectionLooks(
	notes: Notes,
	copy: Copy,
	peer: Pick<Peer, "runs">,
	kind: "section" | "floating",
	wait: (ms: number) => Promise<void> = pause,
): Promise<void> {
	const see = (key: string, value: string | number) =>
		notes.see(`${kind}.${key}`, value);
	const runs = () => peer.runs().length;
	const state = () => `${section(copy)}, ${count(runs(), "run")}`;
	const until = async (check: () => boolean, ms: number, every = 100) => {
		for (let left = ms; left > 0 && !check(); left -= every) await wait(every);
	};
	/** More than one refresh long, so an open section would run once more. */
	const quiet = async () => {
		await wait(1000);
		const before = runs();
		await wait(35_000);
		return `${count(runs() - before, "run")} in 35 s`;
	};
	/** Collapsed first, then open, then with a second tab in front. */
	const start = async () => {
		await copy.find("AXButton", CLOSED);
		await wait(2000);
		see("new", state());
		await copy.press("AXButton", CLOSED);
		await until(() => runs() > 0, 3000);
		await wait(1000);
		see("expanded", state());
		copy.tell("new tab in window 1");
		await copy.ready();
	};
	const firstTab = async (): Promise<string> => {
		copy.tell("select tab (tab 1 of window 1)");
		await wait(1000);
		return copy.window().title;
	};
	const minimize = async (title: string, to: "on" | "off") => {
		copy.ax("minimize", title, to);
		if (to === "off") await wait(1500);
	};
	/** A new window in full screen hides the first one behind its own Space. */
	let covering = "";
	const cover = async () => {
		copy.tell("new window");
		await copy.ready();
		covering = copy.focused();
		copy.ax("full", copy.window().title, "on");
		await until(() => copy.windows().some((w) => w.full), 5000, 200);
	};
	const uncover = async () => {
		const full = copy.windows().find((w) => w.full);
		if (!full) throw new Error("no window is in full screen");
		copy.ax("full", full.title, "off");
		await until(() => !copy.windows().some((w) => w.full), 5000, 200);
		await wait(1500);
		// Either window can be in front now, so the new one is named by its pane.
		copy.tell(`close terminal id "${covering}"`);
	};
	if (kind === "section") {
		await start();
		see("background", await quiet());
		const title = await firstTab();
		await minimize(title, "on");
		see("minimized", await quiet());
		await minimize(title, "off");
		await cover();
		see("space", await quiet());
		await uncover();
		const before = runs();
		await until(() => runs() > before, 36_000, 500);
		see("back", runs() - before);
		return;
	}
	/** The runs while the panel is out of sight, and those just after it is back. */
	const away = async (
		key: string,
		leave: () => Promise<void>,
		back: () => Promise<void>,
	) => {
		await leave();
		const looked = await quiet();
		const before = runs();
		await back();
		await until(() => runs() > before, 5000);
		see(key, `${looked}, then ${count(runs() - before, "run")}`);
	};
	// The floating panel opens only when it is asked for.
	await copy.front();
	copy.key(B, "command", "shift");
	await wait(1000);
	await start();
	// The app has 1 floating panel, and it goes with the front tab.
	const looked = await quiet();
	const sections = copy.tree("AXButton", CLOSED).length;
	see("tab", `${count(sections, "section")}, ${looked}`);
	await away(
		"background",
		async () => {
			copy.ax("hide", "on");
			await until(() => !copy.status().front, 4000);
			if (copy.status().front) throw new Error("the copy did not go behind");
		},
		async () => {
			copy.ax("hide", "off");
			await copy.front();
		},
	);
	const title = await firstTab();
	await away(
		"minimized",
		() => minimize(title, "on"),
		() => minimize(title, "off"),
	);
	await away(
		"settings",
		async () => {
			await copy.settings();
			const pane = copy.settingsTitle();
			if (!copy.windows().some((w) => w.main && w.title === pane))
				throw new Error("Settings is not the key window");
		},
		async () => {
			copy.ax("close", copy.settingsTitle());
		},
	);
	await away("space", cover, uncover);
}

const sectionRow =
	(kind: "section" | "floating"): Steps =>
	async (notes) => {
		const copy = theCopy();
		const peer = new Peer(copy);
		copy.config();
		await peer.make("loop");
		await peer.up();
		await notes.row("ESS-hosts-sidebar-section", async () => {
			const mode = kind === "floating" ? "transient" : "persistent";
			await open(copy, peer, {}, mode);
			await sectionLooks(notes, copy, peer, kind);
		});
	};

// Group 5b.

async function listeners(notes: Notes, copy: Copy): Promise<void> {
	const zmx = pidsWithToken(copy.token).filter((pid) =>
		/zmx/i.test(pidPath(pid) ?? ""),
	);
	const listening = (pids: number[]): number =>
		[["-iTCP", "-sTCP:LISTEN"], ["-iUDP"]]
			.map((what) =>
				run("/usr/sbin/lsof", ["-nP", "-a", "-p", pids.join(","), ...what]),
			)
			.flatMap(({ stdout }) => stdout.trim().split("\n").slice(1)).length;
	const own = Bun.listen({
		hostname: "127.0.0.1",
		port: 0,
		socket: { data: () => undefined },
	});
	const control = listening([process.pid]);
	own.stop(true);
	notes.see("listen.zmx", `${zmx.length} of zmx, 1 of the copy`);
	notes.see("listen.control", control);
	notes.see("listen.found", listening([copy.pid, ...zmx]));
}

async function reconnects(notes: Notes, copy: Copy, peer: Peer): Promise<void> {
	const mark = (): string => {
		const row = copy.tree("", MACS.loop[0]).map((e) => e.label);
		const all = row
			.join(" ")
			.match(/(Remote session on|Reconnecting to) Loop Mac/);
		return all?.[0] ?? "no mark";
	};
	const until = async (start: string) => {
		await waitFor(() => mark().startsWith(start), 20_000, 250);
		return mark();
	};
	notes.see("mark.before", await until("Remote session"));
	peer.down();
	notes.see("mark.lost", await until("Reconnecting"));
	notes.see("mark.bar", copy.tree("AXProgressIndicator").length);
	await peer.up();
	notes.see("mark.after", await until("Remote session"));
	await copy.close();
	copy.config("progress-style = false");
	await open(copy, peer);
	await attach(copy, peer);
	peer.down();
	await pause(8000);
	if (peer.state() === "attached") throw new Error("the link was not cut");
	const text = mark();
	notes.see("mark.quiet", text.startsWith("Reconnecting") ? text : "no mark");
	await peer.up();
}

const remotePane: Steps = async (notes) => {
	const copy = theCopy();
	const peer = new Peer(copy);
	copy.config();
	copy.setPref("persistentSessions", "-bool", "true");
	await peer.make("loop");
	await peer.up();
	await peer.start();
	await open(copy, peer);
	let remote = "";
	await notes.row("ESS-remote-pane-open-or-focus", async () => {
		const before = tabs(copy);
		remote = await attach(copy, peer);
		notes.see(
			"attach.first",
			`${count(before, "tab")} > ${count(tabs(copy), "tab")}`,
		);
		notes.see("attach.command", attachCommand(copy));
		copy.tell("select tab (tab 1 of window 1)");
		await pause(500);
		await chooseHost(copy, `on ${MACS.loop[0]}`);
		await waitFor(() => copy.focused() === remote, 4000, 200);
		const same = copy.focused() === remote ? "the same" : "another";
		notes.see("attach.second", `${count(tabs(copy), "tab")}, ${same} pane`);
	});
	if (remote) {
		await notes.row("EPV-no-listener", async () => {
			if (section(copy) === "Collapsed") await copy.press("AXButton", CLOSED);
			await listeners(notes, copy);
		});
		await notes.row("ESS-remote-pane-split-is-local", async () => {
			await copy.front();
			const known = copy.panes();
			copy.key(D, "command");
			await waitFor(() => copy.panes().length > known.length, 4000, 150);
			const added = copy.panes().find((id) => !known.includes(id));
			if (!added) throw new Error("Command + D made no pane");
			await copy.ready(added);
			const shell = pidPath(copy.shell(added).pid) ?? "";
			notes.see("split.shell", `local ${shell.split("/").at(-1)}`);
			const all = headers(copy);
			const plain = all.filter((h) => !h.includes(MACS.loop[0]));
			notes.see(
				"split.label",
				all.length === 2 && plain.length === 1 ? "no host" : all.join("; "),
			);
			copy.tell(`close terminal id "${added}"`);
		});
		await notes.row("ESS-reconnecting-mark-tab", () =>
			reconnects(notes, copy, peer),
		);
	} else {
		for (const row of [
			"EPV-no-listener",
			"ESS-remote-pane-split-is-local",
			"ESS-reconnecting-mark-tab",
		])
			await notes.row(row, async () => {
				throw new Error("no remote pane opened");
			});
	}
};

// Group 5c.

const quitAndRestore: Steps = async (notes) => {
	const copy = theCopy();
	const peer = new Peer(copy);
	// The question of a quit is on here, so a remote pane that asked would show it.
	copy.config("confirm-close-surface = true");
	await peer.make("loop");
	await peer.up();
	await peer.start();
	const only = async () => {
		await open(copy, peer);
		const local = copy.focused();
		await attach(copy, peer);
		copy.tell(`close terminal id "${local}"`);
		await waitFor(() => tabs(copy) === 1, 4000, 200);
		// The state of the windows is saved a moment after they change.
		await pause(2000);
	};
	await notes.row("ESS-quit-skips-remote-pane", async () => {
		await only();
		notes.see("quit.asked", await copy.quitAsks());
		await waitFor(() => peer.state() !== "attached", 5000, 300);
		notes.see("quit.peer", peer.state());
	});
	if (copy.pid) await copy.close();
	await notes.row("ESS-remote-pane-restore", async () => {
		peer.down();
		const from = Date.now();
		await open(copy, peer, { restore: true, noPrompt: true });
		const retries = () => attachCommand(copy).includes("--retry-unreachable");
		await waitFor(retries, 8000, 300);
		notes.see("restore.command", attachCommand(copy));
		await pause(Math.max(0, 20_000 - (Date.now() - from)));
		const waited = Math.round((Date.now() - from) / 1000);
		const early = peer.state() === "attached";
		await peer.up();
		notes.see(
			"restore.waited",
			early ? "a peer at once" : `${waited} s without a peer`,
		);
		await waitFor(() => peer.state() === "attached", 20_000, 500);
		notes.see("restore.attached", peer.state());
		notes.see(
			"restore.window",
			`${count(Number(copy.tell("get count of windows")), "window")}, ${count(tabs(copy), "tab")}`,
		);
	});
};

// Group 5g.

/** Choose an item of the File menu that closes something, and say what the copy asked and what is left of it. */
async function closes(
	copy: Copy,
	item: string,
	left: () => string,
): Promise<string> {
	const before = left();
	const cancel = () => copy.tree("AXButton", "=Cancel").length > 0;
	copy.item("File", item);
	await waitFor(() => cancel() || left() !== before, 4000, 150);
	// A question can come after the close began.
	await pause(700);
	const asked = cancel();
	if (asked) await copy.press("AXButton", "=Cancel");
	return `${asked ? "a question" : "no question"}, ${before} > ${left()}`;
}

const remoteCloses: Steps = async (notes) => {
	const copy = theCopy();
	const peer = new Peer(copy);
	copy.config("confirm-close-surface = true");
	await peer.make("loop");
	await peer.up();
	await peer.start();
	const detached = async () => {
		await waitFor(() => peer.state() !== "attached", 6000, 300);
		return peer.state();
	};
	const tabsLeft = () => count(tabs(copy), "tab");
	await notes.row("ESS-remote-close-no-confirmation", async () => {
		await open(copy, peer);
		await copy.front();
		await attach(copy, peer);
		notes.see("closing.tab", await closes(copy, "Close Tab", tabsLeft));
		notes.see("closing.session", await detached());
		const remote = await attach(copy, peer);
		const local = await copy.split(remote, "right");
		// It runs until the end, so that the copy then quits without a question.
		const over = join(copy.home, "out/over");
		copy.type(local, `until [[ -e ${over} ]]; do sleep 0.2; done`);
		await pause(1000);
		notes.see("closing.mixed", await closes(copy, "Close Tab", tabsLeft));
		copy.tell(`focus terminal id "${remote}"`);
		await pause(300);
		const panes = () => count(copy.panes().length, "pane");
		notes.see("closing.pane", await closes(copy, "Close", panes));
		await detached();
		copy.tell("new window");
		await copy.ready();
		const first = copy.focused();
		await attach(copy, peer);
		copy.tell(`close terminal id "${first}"`);
		await waitFor(() => tabs(copy) === 1, 4000, 200);
		const windows = () => count(copy.windows().length, "window");
		notes.see("closing.window", await closes(copy, "Close Window", windows));
		writeFileSync(over, "");
		await pause(1000);
	});
};

// Group 5d.

const typedRows: Steps = async (notes) => {
	const copy = theCopy();
	const peer = new Peer(copy);
	copy.config();
	await peer.make("loop", "trust", "key", "approve", "broken");
	await peer.up();
	await peer.start();
	await notes.row("ESS-hosts-action-rows-type-only", async () => {
		await open(copy, peer);
		const pane = copy.focused();
		const log = join(copy.home, "out/ran");
		const ran = () =>
			existsSync(log) ? readFileSync(log, "utf8").split("\n").length : 0;
		const before = ran();
		const prompt = () => {
			const text =
				copy.terminals()[0]?.value.trimEnd().split("\n").at(-1) ?? "";
			return text.replace(/^ready> ?/, "").trim();
		};
		for (const [key, row] of [
			["trust", `Trust the Host Key of ${MACS.trust[0]}`],
			["key", `Set Up Key Sign-In for ${MACS.key[0]}`],
			["approve", `Approve ${MACS.approve[0]} in Tailscale`],
			["failed", `Could Not List Sessions on ${MACS.broken[0]}`],
		] as const) {
			await chooseHost(copy, row);
			await waitFor(() => prompt() !== "", 3000, 150);
			notes.see(`typed.${key}`, prompt() || "nothing");
			await copy.front();
			copy.key(U, "control");
			await waitFor(() => prompt() === "", 2000, 100);
		}
		notes.see("typed.ran", ran() - before);
		if (copy.focused() !== pane) throw new Error("a row opened another pane");
		await attach(copy, peer);
		await chooseHost(copy, `Trust the Host Key of ${MACS.trust[0]}`);
		await pause(2000);
		notes.see("typed.remote", peer.typed().trim() || "nothing");
	});
};

// Group 7.

/** The folder of this run on the second Mac; only a name of this form is ever removed. */
const STAGE = /^\/tmp\/yen-person\.[A-Za-z0-9]{8}$/;
const SAFE_TARGET = /^[A-Za-z0-9._@:-]+$/;
/** Ask nothing, and add no key of the second Mac to the operator's known hosts. */
const QUIET = ["-o", "BatchMode=yes", "-o", "UpdateHostKeys=no"];
const PIECES = ["bin/yen", "bin/zmx", "lib", "commands", "yen"];

/**
 * Run a command that reaches the second Mac and return its output. A group file
 * keeps the reason of a failure, so the reason leaves the arguments and the
 * program's words out: both can hold the address.
 */
export function onSecondMac(tool: string, args: string[]): string {
	const r = run(tool, args);
	if (r.status === 0) return r.stdout.trim();
	console.error(r.stderr.trim());
	throw new Error(`${basename(tool)} to the second Mac exited ${r.status}`);
}

const secondMac: Steps = async (notes) => {
	const copy = theCopy();
	const address = process.env.YEN_PERSON_PEER ?? "";
	if (!SAFE_TARGET.test(address) || address.startsWith("-"))
		throw new Error("YEN_PERSON_PEER names no second Mac");
	const ssh = (command: string): string =>
		onSecondMac("/usr/bin/ssh", [...QUIET, address, command]);
	const stage = ssh("mktemp -d /tmp/yen-person.XXXXXXXX");
	if (!STAGE.test(stage)) throw new Error("the second Mac made no folder");
	const app = `${stage}/YEN.app`;
	const session = randomUUID().toUpperCase();
	const zmx = `env HOME=${stage} ZMX_DIR=${stage}/.local/state/yen/zmx ${app}/Contents/Resources/bin/zmx`;
	copy.config();
	await notes.row("ESS-two-mac-end-to-end", async () => {
		try {
			const contents = join(copy.bundle, "Contents");
			const parts = PIECES.map((p) => `Resources/${p}`);
			const tar = join(copy.work, "stage.tar");
			mustRun("/usr/bin/tar", [
				"-cf",
				tar,
				"-C",
				contents,
				"Info.plist",
				...parts,
			]);
			onSecondMac("/usr/bin/scp", [
				"-q",
				...QUIET,
				tar,
				`${address}:${stage}/`,
			]);
			// The staged CLI keeps its sessions in the staged folder, not in that user's.
			const bin = `${app}/Contents/Resources/bin`;
			ssh(
				[
					`mkdir -p ${app}/Contents ${stage}/.local/state/yen/zmx`,
					`chmod 700 ${stage}/.local/state/yen/zmx`,
					`tar -xf ${stage}/stage.tar -C ${app}/Contents`,
					`mkdir -p ${stage}/Wrap.app/Contents/Resources/bin`,
					`printf '#!/bin/bash\\nexport HOME=${stage}\\nexec ${bin}/yen "$@"\\n' > ${stage}/Wrap.app/Contents/Resources/bin/yen`,
					`chmod 755 ${stage}/Wrap.app/Contents/Resources/bin/yen`,
				].join(" && "),
			);
			notes.see(
				"peer.commit",
				ssh(`plutil -extract YENCommit raw ${app}/Contents/Info.plist`),
			);
			ssh(`${zmx} run ${session} -d /bin/bash --norc -c 'sleep 600'`);
			const dir = join(copy.home, "p");
			mkdirSync(dir);
			const status = join(dir, "status.json");
			writeFileSync(
				status,
				JSON.stringify(tailscaleStatus([["Second Mac", address]])),
			);
			const command = join(dir, "tailscale");
			writeFileSync(command, `#!/bin/bash\nexec /bin/cat ${status}\n`, {
				mode: 0o755,
			});
			const client = join(dir, "ssh");
			writeFileSync(
				client,
				`#!/bin/bash\nexec /usr/bin/ssh ${QUIET.join(" ")} "$@"\n`,
				{ mode: 0o755 },
			);
			await copy.launch({
				env: {
					YEN_TAILSCALE_BIN: command,
					YEN_SSH_BIN: client,
					YEN_REMOTE_APP: `${stage}/Wrap.app`,
				},
			});
			await findHost(copy, "on Second Mac", 20_000);
			const rows = hostRows(copy, "on Second Mac").length;
			notes.see("peer.listed", count(rows, "row"));
			const before = tabs(copy);
			await chooseHost(copy, "on Second Mac");
			await waitFor(() => tabs(copy) > before, 5000, 150);
			notes.see(
				"peer.attached",
				`${count(before, "tab")} > ${count(tabs(copy), "tab")}`,
			);
			await pause(4000);
			const serving = ssh(
				`ps -A -ww -o command= | grep ${session} | grep -v grep | grep attach`,
			);
			const staged = serving
				.split("\n")
				.every((l) => l.includes(stage) && !l.includes("/Applications/"));
			notes.see(
				"peer.program",
				staged ? "the staged one" : "the installed one",
			);
		} finally {
			if (copy.pid) await copy.close();
			run("/usr/bin/ssh", [...QUIET, address, `${zmx} kill ${session}`]);
			ssh(`rm -r ${stage}`);
			const left = ssh(`test -e ${stage} && echo left || echo removed`);
			notes.see("peer.removed", left);
		}
	});
};

export const HOST_STEPS: Record<string, Steps> = {
	"5a": discovery,
	"5b": remotePane,
	"5c": quitAndRestore,
	"5d": typedRows,
	"5e": sectionRow("section"),
	"5f": sectionRow("floating"),
	"5g": remoteCloses,
	"7": secondMac,
};
