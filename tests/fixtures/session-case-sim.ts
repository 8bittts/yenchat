import { sha256 } from "../../scripts/lib/rebuild-data";
import {
	buildRecord,
	type Observed,
} from "../../scripts/rebuild/99-guest-sessions";
import {
	type Fault,
	type OpsAction,
	type PaneCommand,
	UNNAMED_COPY,
	type WatchMode,
} from "../../scripts/rebuild/lib/guest-sessions";
import {
	FLOWS,
	type Steps,
} from "../../scripts/rebuild/lib/guest-sessions-flow";
import type {
	Answer,
	FoundShell,
	InPlace,
	SessionCaseRecord,
	SessionLook,
} from "../../scripts/rebuild/lib/guest-sessions-judge";
import {
	ADOPTION_LIMIT,
	CLI_FACTS,
	expectedHistory,
	INHERITED,
	LOOPBACK_FACTS,
	type Pane,
	SESSION_RUNS,
	type SessionPlan,
	XTVERSION_HEX,
} from "../../scripts/rebuild/lib/guest-sessions-plan";
import type {
	AppKind,
	EndMethod,
} from "../../scripts/rebuild/lib/guest-survival";
import {
	expectedExe,
	type Pins,
} from "../../scripts/rebuild/lib/guest-survival-check";

// A model of one clone for the tests of the session-case rules: an app that
// keeps the contract of `_docs/01-architecture.md` → Persistent sessions. It
// is no evidence for either app; only a run in the guest is.

const ZMX = "zmx-0123456789abcdef";
/** The candidate's own copy, which its reaper makes at a sweep. */
const CANDIDATE_ZMX = "zmx-fedcba9876543210";
const DAY = 86_400;

interface Session {
	label: string;
	id: string;
	persistent: boolean;
	shell: number;
	daemon: number;
	start: number;
	ended: number | null;
	client: boolean;
	socket: boolean;
	zmx: "file" | "absent" | "unreadable" | "malformed";
	records: boolean;
	aged: boolean;
	otherOwner: boolean;
	/** No owner record: a session zmx started with no app, which no copy reopens. */
	ownerless: boolean;
	orphanSince: number | null;
	folder: string;
	text: boolean;
	marked: boolean;
	/** A pane the harness recorded; the others are only found. */
	recorded: boolean;
	/** When a close took it out of its window, while undo can bring it back. */
	closedAt: number | null;
	ownerPid: number;
	locked: boolean;
	found: boolean;
}

const UNDO_SECONDS = 5;
const CLOSE_GRACE_SECONDS = 2;
const SOCKET_LIMIT = 103;
/** The bytes `<home>/.local/state/yen/zmx/<UUID>` adds to the home. */
const SOCKET_TAIL = 58;

const round = (n: number) => Math.round(n * 100) / 100;
const uuidOf = (text: string) =>
	sha256(text)
		.toUpperCase()
		.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, "$1-$2-$3-$4-$5");

class SimulatedClone implements Steps {
	readonly seen: Observed = {
		panes: [],
		launches: [],
		ends: [],
		looks: {},
		answers: {},
		layouts: {},
		watches: {},
		commands: [],
		counters: {},
		environment: {},
		ephemeral: null,
		faults: [],
		apple_events: { requests: 4, prompts: 0 },
		found: {},
		stamps: {},
		loopback: null,
		cli: null,
		builds: {},
		copies: {},
		windows: {},
		config_edits: [],
	};
	private t = 0;
	/** The copies of the bad config line the config file holds. */
	private badLines = 0;
	/** Whether the running app loaded a config with an error, so its Configuration Errors window shows. */
	private errorsShown = false;
	/** The copy the sessions 1.313 started record, removed. */
	private copyGone = false;
	/** A copy under `bin/` no build made: `named` when a record names it. */
	private plant: "unnamed" | "named" | null = null;
	/** Whether a candidate's sweep made its own copy. */
	private candidateCopy = false;
	private pid = 1000;
	private installed: AppKind = "release";
	private app: {
		pid: number;
		start: number;
		sweeps: number;
		reaper: boolean;
	} | null = null;
	private interval: number;
	private grace: number;
	private lastSweep: string | null = null;
	/** When the last sweep of any launch ran, which persists across launches as the app's does. */
	private lastSweepAt: number | null = null;
	private fakeHome: string | null = null;
	private launchFolder: string | null = null;
	private lastPid = 0;
	private on = true;
	private marked = false;
	private windows: string[][] = [];
	private readonly all: Session[] = [];
	private ephemeralSession = false;

	constructor(
		private readonly name: string,
		private readonly plan: SessionPlan,
		private readonly pins: Pins,
	) {
		this.interval = plan.interval ?? 600;
		this.grace = plan.grace ?? DAY;
	}

	private get recorded(): Session[] {
		return this.all.filter((s) => s.recorded);
	}

	private at(label: string): Session {
		const s = this.all.find((x) => x.label === label);
		if (!s) throw new Error(`no simulated session ${label}`);
		return s;
	}

	private place(): InPlace {
		return {
			installed_sha256: expectedExe(this.pins, this.installed),
			running_pid: this.app?.pid ?? null,
		};
	}

	private command(stage: string, label: string, command: string): boolean {
		this.advance(0.5);
		const probe = label.startsWith("probe-");
		const alive = probe || this.at(label).ended === null;
		const asked = command === "history" ? "no-session" : "no-shell";
		this.seen.commands.push({
			...this.place(),
			stage,
			label,
			command,
			asked: alive ? "yes" : asked,
			exit: alive ? 0 : null,
		});
		return alive;
	}

	/** Move the clock, end the closed panes undo can no longer bring back, and run each sweep of the reaper that falls due. */
	private advance(seconds: number): void {
		this.t = round(this.t + seconds);
		for (const s of this.all)
			if (
				s.closedAt !== null &&
				this.t >= s.closedAt + UNDO_SECONDS + CLOSE_GRACE_SECONDS
			)
				this.closeNow(s);
		const every = this.interval;
		const first = Math.min(30, every);
		while (
			this.app?.reaper &&
			this.on &&
			this.t >= this.app.start + first + this.app.sweeps * every
		) {
			this.app.sweeps++;
			this.sweep(this.app.sweeps === 1);
		}
	}

	/** The app ends the session; the reaper removes its records later. */
	private closeNow(s: Session): void {
		s.closedAt = null;
		this.finish(s);
	}

	/** Copies no record names are deleted; the current build's copy is made. */
	private sweepCopies(): void {
		if (this.plant === "unnamed") this.plant = null;
		if (this.installed === "candidate") this.candidateCopy = true;
	}

	private sweep(first: boolean): void {
		this.sweepCopies();
		this.lastSweep = `2030-01-01 00:${String(Math.floor(this.t / 60) % 60).padStart(2, "0")}:${String(Math.floor(this.t) % 60).padStart(2, "0")} +0000`;
		for (const s of this.all) {
			if (s.ended !== null) s.socket = false;
			if (!s.socket && s.aged) s.records = false;
		}
		const orphans = this.all
			.filter((s) => s.ended === null && !s.client && s.persistent)
			.filter((s) => ["file", "absent"].includes(s.zmx))
			.sort((a, b) => (a.id < b.id ? -1 : 1));
		// Only an orphan this copy was showing is reopened.
		const mine = orphans.filter((s) => !s.otherOwner && !s.ownerless);
		const adopt = first ? mine.slice(0, ADOPTION_LIMIT) : [];
		this.adopting = adopt;
		// A sweep more than three intervals after the last restarts observation.
		const watched =
			this.lastSweepAt !== null &&
			this.t - this.lastSweepAt <= 3 * this.interval;
		this.lastSweepAt = this.t;
		this.age(orphans, adopt, watched);
	}

	/** Each orphan not reopened ends a grace after it was first seen, counted again after a gap. */
	private age(orphans: Session[], adopt: Session[], watched: boolean): void {
		for (const s of orphans) {
			if (!watched) s.orphanSince = null;
			if (adopt.includes(s)) continue;
			s.orphanSince ??= this.t;
			if (this.t - s.orphanSince >= this.grace) this.finish(s);
		}
	}

	private adopting: Session[] = [];

	private attachNext(): void {
		const s = this.adopting.shift();
		if (!s) return;
		s.client = true;
		if (!s.locked && this.app) s.ownerPid = this.app.pid;
		this.windows.push([s.label]);
	}

	private finish(s: Session): void {
		s.ended = this.t;
		s.client = false;
		s.socket = false;
	}

	private stopApp(quit = false): void {
		this.app = null;
		this.adopting = [];
		for (const s of this.all) {
			// A quit ends the panes a close took out; a crash runs nothing.
			if (quit && s.closedAt !== null) this.closeNow(s);
			s.client = false;
			if (!s.persistent && s.ended === null) s.ended = this.t;
		}
	}

	sessions(on: boolean): void {
		this.on = on;
	}

	replace(kind: AppKind): void {
		this.installed = kind;
	}

	launch(folder: string | null, env: Record<string, string> = {}): void {
		this.advance(2);
		this.pid += 10;
		this.app = { pid: this.pid, start: this.t, sweeps: 0, reaper: this.on };
		this.errorsShown = this.badLines > 0;
		this.lastPid = this.pid;
		this.marked = env.YEN_SE_MARK === INHERITED;
		this.fakeHome = env.CFFIXED_USER_HOME ?? null;
		this.launchFolder = folder;
		const restores =
			this.seen.launches.length > 0 &&
			!this.plan.config.includes("window-save-state = never");
		this.seen.launches.push({
			app: this.installed,
			pid: this.pid,
			t: this.t,
			restored_state: restores,
		});
		if (restores) this.restore();
		else this.windows = [];
	}

	/** Each window comes back: a live session reattaches, and a pane whose session died gets a new shell in its folder. */
	private restore(): void {
		for (const s of [...this.all]) {
			if (s.ended === null && s.persistent) {
				s.client = true;
				if (!s.locked) s.ownerPid = this.pid;
			}
		}
		for (const label of this.windows.flat()) {
			const s = this.at(label);
			if (s.ended === null) continue;
			this.pid += 3;
			this.all.push({
				...s,
				persistent: this.on,
				shell: this.pid,
				daemon: this.pid - 1,
				start: this.t,
				ended: null,
				client: this.on,
				socket: this.on,
				records: this.on,
				recorded: false,
				found: false,
				ownerPid: this.pid,
			});
		}
	}

	end(method: EndMethod, _lookStage: string): void {
		this.advance(1);
		this.stopApp(method === "quit");
		this.seen.ends.push({ method, ended_by: method });
	}

	open(p: Pane): void {
		if (p.by === "split") this.command("split", p.from ?? "", "script");
		this.advance(3);
		const s = this.newSession(p.label, `work/${p.label}`, this.on, true);
		const window = this.windows.find((w) => w.includes(p.from ?? ""));
		if (window) window.push(p.label);
		else this.windows.push([p.label]);
		this.record(s);
	}

	private record(s: Session): void {
		this.seen.panes.push({
			label: s.label,
			digest: sha256(s.id),
			pid: s.shell,
			session: s.persistent ? s.id : null,
			daemon_pid: s.daemon,
			nonce_type: "scalar",
		});
	}

	private newSession(
		label: string,
		folder: string,
		persistent: boolean,
		recorded: boolean,
	): Session {
		this.pid += 3;
		const s: Session = {
			label,
			id: uuidOf(`${this.name} ${label}`),
			persistent,
			shell: this.pid,
			daemon: this.pid - 1,
			start: this.t - 3,
			ended: null,
			client: persistent && this.app !== null,
			socket: persistent,
			zmx: "file",
			records: persistent,
			aged: false,
			otherOwner: false,
			ownerless: false,
			orphanSince: null,
			folder,
			text: false,
			marked: this.marked,
			recorded,
			closedAt: null,
			ownerPid: this.app?.pid ?? 0,
			locked: false,
			found: false,
		};
		this.all.push(s);
		return s;
	}

	ask(label: string, command: PaneCommand, stage: string, arg = ""): void {
		if (!this.command(stage, label, command)) return;
		const s = this.at(label);
		if (command === "write") s.text = true;
		if (command === "wipe") s.text = false;
		if (command === "cd") s.folder = `work/${arg}`;
		if (command === "exit") this.finish(s);
	}

	private answer(stage: string, label: string): Answer {
		this.seen.answers[stage] ??= {};
		const at = this.seen.answers[stage] as Record<string, Answer>;
		at[label] ??= { info: null, screen: null, history: null };
		return at[label] as Answer;
	}

	info(stage: string, label: string): void {
		const answer = this.answer(stage, label);
		if (!this.command(stage, label, "info")) return;
		const s = this.at(label);
		const login = !this.plan.config.some((l) => l.startsWith("command = "));
		answer.info = {
			folder: s.folder,
			session: s.persistent ? s.id : null,
			surface: s.id,
			marker: "00",
			login,
			interactive: true,
			dash: login,
			tty: `/dev/ttys${s.shell}`,
			cols: 80,
			rows: 24,
		};
	}

	screen(stage: string, label: string): void {
		const answer = this.answer(stage, label);
		if (!this.command(stage, label, "screen")) return;
		answer.screen = this.at(label).client
			? { alt: "1b5b3f313034393b312479", xtversion: XTVERSION_HEX }
			: { alt: "none", xtversion: "none" };
	}

	history(stage: string, label: string): void {
		const answer = this.answer(stage, label);
		if (!this.command(stage, label, "history")) return;
		answer.history = this.at(label).text ? expectedHistory(80) : null;
	}

	layout(stage: string, label: string): void {
		this.command(stage, label, "script");
		this.seen.layouts[stage] = this.windows.map((w) => [
			w.map((l) => this.at(l).id),
		]);
	}

	layoutFromProbe(stage: string, names = false): void {
		this.layout(stage, `probe-${stage}`);
		if (names) this.reading(stage, true);
		this.command(stage, `probe-${stage}`, "exit");
	}

	names(stage: string): void {
		this.reading(stage, false);
	}

	/**
	 * What an app that keeps its windows as the dictionary and the window
	 * server show them gives a pane: the terminal windows by name in the
	 * dictionary, and in the server's list each at the normal level with no
	 * title, as for a reader with no screen capture grant, with the
	 * Configuration Errors window at the pop-up menu level while it shows.
	 */
	private reading(stage: string, probe: boolean): void {
		this.advance(1);
		const probeId = uuidOf(`${this.name} probe ${stage}`);
		const terminals = [
			...this.windows.map((w) => ({
				name: `work/${w[0] ?? "none"}`,
				panes: w.map((l) => this.at(l).id),
				probe: false,
			})),
			...(probe
				? [{ name: `work/probe-${stage}`, panes: [probeId], probe: true }]
				: []),
		];
		const window = (layer: number) => ({
			layer,
			onscreen: true,
			size: layer === 0 ? "800x600" : "480x270",
			name: null,
		});
		this.seen.windows = {
			...this.seen.windows,
			[stage]: {
				...this.place(),
				dictionary: { asked: "yes", exit: 0, status: "ok", windows: terminals },
				server: {
					asked: "yes",
					exit: 0,
					status: "ok",
					pid: this.app?.pid ?? null,
					screen_capture: "no",
					accessibility: "no",
					windows: [
						...terminals.map(() => window(0)),
						...(this.errorsShown ? [window(101)] : []),
					],
				},
			},
		};
	}

	config(line: string, on: boolean): void {
		this.badLines = on ? this.badLines + 1 : 0;
		this.seen.config_edits = [
			...(this.seen.config_edits ?? []),
			{ line, on, count: this.badLines },
		];
	}

	private sessionLook(s: Session): SessionLook {
		this.advance(0.2);
		const n = Math.floor((s.ended ?? this.t) - s.start);
		const clients = s.client ? 1 : 0;
		return {
			...this.processes(s),
			...this.files(s),
			client: {
				count: clients,
				under_app: clients,
				name: s.client ? ZMX : null,
			},
			counter: { n, t: round(s.start + n) },
			t: this.t,
		};
	}

	private processes(
		s: Session,
	): Pick<SessionLook, "shell" | "daemon" | "trap"> {
		if (s.ended !== null) {
			const gone = { alive: false, start: null, name: null };
			return {
				shell: { pid: s.shell, ...gone, ppid: null },
				daemon: { pid: s.daemon, ...gone },
				trap: { answered: false, digest: null, pid: null, t: null },
			};
		}
		const live = { alive: true, start: Math.floor(s.start) };
		return {
			shell: { pid: s.shell, ...live, name: "zsh", ppid: s.daemon },
			daemon: { pid: s.daemon, ...live, name: ZMX },
			trap: { answered: true, digest: sha256(s.id), pid: s.shell, t: this.t },
		};
	}

	private files(
		s: Session,
	): Pick<
		SessionLook,
		"socket" | "records" | "zmx_copy" | "owner" | "tty_path"
	> {
		const socket = s.socket ? "socket" : "absent";
		if (!s.records)
			return {
				socket,
				records: { zmx: "absent", owner: "absent", tty: "absent" },
				zmx_copy: null,
				owner: { id: false, path: false, pid: null },
				tty_path: null,
			};
		return {
			socket,
			records: {
				zmx: s.zmx === "malformed" ? "file" : s.zmx,
				owner: "file",
				tty: "file",
			},
			zmx_copy: s.zmx === "file" ? ZMX : null,
			owner: {
				id: true,
				path: !s.otherOwner,
				pid: s.otherOwner ? 1 : s.ownerPid,
			},
			tty_path: `/dev/ttys${s.shell}`,
		};
	}

	look(stage: string): void {
		this.advance(1);
		const { installed_sha256 } = this.place();
		this.seen.looks[stage] = {
			t: this.t,
			app: {
				pid: this.lastPid,
				alive: this.app !== null,
				start: this.app ? Math.floor(this.app.start) : null,
				exe_sha256: this.app ? installed_sha256 : null,
			},
			installed_sha256,
			modes: { dir: "700", logs: "700", bin: "700" },
			sockets: this.all.filter((s) => s.socket).length,
			crashes: { ips: 0, yencrash: 0 },
			sessions: Object.fromEntries(
				this.recorded.map((s) => [s.label, this.sessionLook(s)]),
			),
		};
	}

	/** The lines a poll prints: each session whose daemon or client changed. */
	private changes(last: Map<string, string>): string[] {
		return this.recorded.flatMap((s) => {
			const now = `daemon=${s.ended === null ? 1 : 0} client=${s.client ? 1 : 0}`;
			if (last.get(s.label) === now) return [];
			last.set(s.label, now);
			return [`${this.t.toFixed(2)} ${s.label} ${now}`];
		});
	}

	watch(stage: string, seconds: number, mode: WatchMode): boolean {
		const place = this.place();
		const until = this.t + seconds;
		const events = [`begin ${this.t.toFixed(2)}`, `${this.t.toFixed(2)} app 1`];
		const last = new Map<string, string>();
		let killed = false;
		while (this.t < until && !killed) {
			this.attachNext();
			events.push(...this.changes(last));
			const live = this.recorded.filter((s) => s.ended === null);
			const held = live.filter((s) => s.client).length;
			if (mode === "all" && held === live.length) break;
			killed = mode === "kill" && held >= 1 && held < live.length;
			if (killed)
				events.push(`killed ${this.t.toFixed(2)} ${held} ${live.length}`);
			else this.advance(0.5);
		}
		if (killed) this.stopApp();
		events.push(`end ${this.t.toFixed(2)}`);
		this.seen.watches[stage] = { ...place, mode, seconds, events };
		return killed;
	}

	fault(label: string, fault: Fault): void {
		const s = this.at(label);
		const apply: Record<Fault, () => string> = {
			"missing-record": () => {
				s.zmx = "absent";
				return "absent";
			},
			"unreadable-record": () => {
				s.zmx = "unreadable";
				return "unreadable";
			},
			"malformed-record": () => {
				s.zmx = "malformed";
				return "malformed";
			},
			"stale-socket": () => {
				s.ended = this.t;
				return "stale";
			},
			"other-owner": () => {
				s.otherOwner = true;
				s.ownerless = false;
				return "other";
			},
			"aged-records": () => {
				s.aged = true;
				return "aged";
			},
			"locked-owner": () => {
				s.locked = true;
				return "locked";
			},
			"own-owner": () => {
				s.otherOwner = false;
				s.ownerless = false;
				s.ownerPid = 1;
				return "own";
			},
			"unnamed-copy": () => {
				this.plant = "unnamed";
				return "unnamed";
			},
			"named-copy": () => {
				this.plant = "named";
				return "named";
			},
			"missing-copy": () => {
				this.copyGone = true;
				return "missing";
			},
		};
		this.seen.faults.push({ label, fault, state: apply[fault]() });
	}

	ephemeral(stage: "open" | "live" | "gone", control = false): void {
		if (stage === "open") this.ephemeralSession = control;
		if (stage !== "gone") return;
		const kept = this.ephemeralSession;
		const id = uuidOf(`${this.name} e`);
		this.seen.ephemeral = {
			found: true,
			session: kept ? id : null,
			surface: id,
			socket: kept ? "socket" : "absent",
			under_app: !kept,
			under_zmx: kept,
			alive_after_app: kept,
		};
	}

	pause(): void {
		this.advance(4);
	}

	backup(): void {
		// The model keeps no record content, so there is nothing to copy.
	}

	repair(label: string): void {
		this.at(label).zmx = "file";
	}

	act(from: string, _action: OpsAction, stage: string, label: string): void {
		if (!this.command(stage, from, "script")) return;
		this.advance(2);
		this.newSession(label, this.at(from).folder, this.on, false);
		const window = this.windows.find((w) => w.includes(from));
		if (window) window.push(label);
		this.find(stage, label, null);
	}

	private layoutNow(stage: string): void {
		this.seen.layouts[stage] = this.windows.map((w) => [
			w.map((l) => this.at(l).id),
		]);
	}

	close(label: string, from: string, stage: string): void {
		if (!this.command(stage, from, "script")) return;
		const s = this.at(label);
		s.closedAt = this.t;
		s.client = false;
		this.windows = this.windows
			.map((w) => w.filter((l) => l !== label))
			.filter((w) => w.length > 0);
		this.layoutNow(stage);
	}

	undo(from: string, stage: string): void {
		if (!this.command(stage, from, "script")) return;
		const back = this.all
			.filter((s) => s.closedAt !== null && this.t < s.closedAt + UNDO_SECONDS)
			.at(-1);
		if (back) {
			back.closedAt = null;
			back.client = true;
			this.windows.find((w) => w.includes(from))?.push(back.label);
		}
		this.layoutNow(stage);
	}

	kill(label: string, stage: string): void {
		this.advance(0.5);
		const s = this.at(label);
		this.finish(s);
		s.records = false;
		this.seen.commands.push({
			...this.place(),
			stage,
			label,
			command: "kill",
			asked: "yes",
			exit: 0,
		});
	}

	find(stage: string, label: string, folder: string | null): void {
		this.advance(1);
		const home = this.fakeHome;
		if (
			folder !== null &&
			folder === this.launchFolder &&
			!this.all.some((s) => s.folder === `work/${folder}` && !s.recorded)
		) {
			const fits = home === null || home.length + SOCKET_TAIL <= SOCKET_LIMIT;
			const s = this.newSession(
				label,
				`work/${folder}`,
				this.on && fits,
				false,
			);
			this.windows.push([label]);
			s.start = this.t;
		}
		const s = this.all.find(
			(x) =>
				!x.recorded &&
				!x.found &&
				x.ended === null &&
				(folder === null || x.folder === `work/${folder}`),
		);
		const shell: FoundShell = s
			? {
					...this.place(),
					found: true,
					pid: s.shell,
					folder: s.folder,
					session: s.persistent ? s.id : null,
					surface: s.id,
					under_app: !s.persistent,
					under_zmx: s.persistent,
					socket: s.persistent ? "socket" : "absent",
					path_bytes: (home?.length ?? 20) + SOCKET_TAIL,
				}
			: {
					...this.place(),
					found: false,
					pid: null,
					folder: "none",
					session: null,
					surface: null,
					under_app: false,
					under_zmx: false,
					socket: "none",
					path_bytes: null,
				};
		if (s) s.found = true;
		this.seen.found = { ...this.seen.found, [`${stage}.${label}`]: shell };
	}

	orphan(label: string): void {
		this.advance(2);
		const s = this.newSession(label, `work/${label}`, true, true);
		s.zmx = "absent";
		s.ownerless = true;
		this.record(s);
	}

	stamp(stage: string): void {
		this.seen.stamps = { ...this.seen.stamps, [stage]: this.lastSweep };
	}

	reaper(interval: number, grace: number): void {
		this.interval = interval;
		this.grace = grace;
	}

	home(): void {
		// The model reads the home from the launch.
	}

	wait(seconds: number): void {
		this.advance(seconds);
	}

	/**
	 * The loopback script's checks as a CLI that keeps the remote attach
	 * contract gives them, and the control's breaks: the trusted key for the
	 * unknown host, the refusing jump host, no session, a live session under
	 * the missing id, and a live socket in the candidate's home.
	 */
	loopback(control: boolean): void {
		this.advance(60);
		const started = control ? "" : String(1_900_000_000 + Math.floor(this.t));
		const broken: Record<string, string> = control
			? {
					"unknown host key under BatchMode": "0",
					"ProxyJump through a jump host": "16",
					"session listed as detached": "",
					"reattach after the link is cut (kill)": "1",
					"reattach after the link is cut (stall)": "1",
					"same session, same start time": "",
					"attach to a session the peer does not have": "142",
					"the attach created no socket on the peer": "socket",
				}
			: {};
		const checks = Object.fromEntries(
			Object.values(LOOPBACK_FACTS)
				.flat()
				.map(({ label, expect }) => {
					const want = expect ?? started;
					return [label, { actual: broken[label] ?? want, expected: want }];
				}),
		);
		const stale = (live: boolean) => ({
			exit: 0,
			state: live ? "detached" : "absent",
			output_sha256: sha256(live ? "live" : "stale"),
			socket_after: live ? "socket" : "absent",
		});
		this.seen.loopback = {
			...this.place(),
			exit: control ? 1 : 0,
			checks,
			stale: { release: stale(false), candidate: stale(control) },
		};
	}

	/**
	 * The CLI contract script as a candidate that keeps every ECA contract
	 * gives it, and the values the control's changed inputs give.
	 */
	cliContracts(control: boolean): void {
		this.advance(40);
		const broken: Record<string, string> = control
			? {
					"init-zsh.handler": "no",
					"init-bare.same": "no",
					"init-bash.handler": "no",
					"fish.only-path-line": "no",
					"tcsh.exit": "0",
					"tcsh.text": "no",
					"zsh-integration.calls": "no",
					"bash-integration.calls": "no",
					"zsh-init.calls": "no",
					"bash-init.calls": "no",
					"fake.never": "no",
					"zsh-unset.exit": "0",
					"zsh-unset.text": "no",
					"bash-unset.exit": "0",
					"bash-unset.text": "no",
					"fastfetch.bundled": "no",
					"btop.bundled": "no",
					"zsh-integration-btop.calls": "no",
					"bash-integration-btop.calls": "no",
					"zsh-init-btop.calls": "no",
					"bash-init-btop.calls": "no",
					"zsh-unset-btop.refused": "0",
					"bash-unset-btop.refused": "0",
					"zsh-integration-fastfetch.calls": "no",
					"bash-integration-fastfetch.calls": "no",
					"zsh-init-fastfetch.calls": "no",
					"bash-init-fastfetch.calls": "no",
					"zsh-unset-fastfetch.refused": "0",
					"bash-unset-fastfetch.refused": "0",
					"zsh-integration-yengit.calls": "no",
					"bash-integration-yengit.calls": "no",
					"zsh-init-yengit.calls": "no",
					"bash-init-yengit.calls": "no",
					"zsh-unset-yengit.refused": "0",
					"bash-unset-yengit.refused": "0",
					"monitor.bundled": "no",
					"resources.bundled": "no",
					"fetch.bundled": "no",
					"fast.bundled": "no",
					"lazygit-route.bundled": "no",
					"gitlazy-route.bundled": "no",
					"gityen-route.bundled": "no",
					"set.zsh-integration": "no",
					"set.bash-integration": "no",
					"set.zsh-init": "no",
					"set.bash-init": "no",
					"help-yen.exit": "1",
					"help-help.exit": "1",
					"help-long.exit": "1",
					"help-short.exit": "1",
					"help-commands.exit": "1",
					"help.listed": "no",
					"usage.exit": "1",
					"usage.text": "no",
					"usage-json.exit": "1",
					"usage-json.same": "no",
					"usage-here.exit": "1",
					"usage-here.text": "no",
					"web.posted": "1",
					"web.sentinel": "0",
					"ssh-list.options": "no",
					"ssh-attach.options": "no",
					"pw-list.exit": "0",
					"pw-list.prompted": "none",
					"pw-list.read": "other",
					"pw-attach.exit": "0",
					"pw-attach.prompted": "no",
					"pw-attach.read": "no",
					"digest.exit": "0",
					"digest.listed": "none",
					"digest.ran": "yes",
					"dirmode.list": "none",
					"dirmode.attach": "none",
					"dirmode.kill": "none",
					"bios-plain.logo": "no",
					"bios-layout.forms": "0",
					"bios-pass.exact": "0",
					"yengit-refused.exit": "0",
					"yengit-refused.text": "no",
					"yengit-fallback.path": "no",
					"browse.routes": "0",
					"floor.exit": "0",
					"floor.text": "no",
					"unknown.exit": "0",
					"unknown.text": "no",
					"help-sessions.text": "no",
					"help-web.text": "no",
					"config.forms": "0",
					"config-bogus.exit": "0",
					"config-bogus.text": "no",
					"reset-n.text": "no",
					"reset-n.kept": "no",
					"reset-y.reload-tried": "no",
					"suggest-sess.out": "",
					"builtins.same": "no",
					"pane-cwd.exit": "1",
					"pane-cwd.report": "no",
					"pane-missing.exit": "0",
					"pane-missing.text": "no",
					"pane-mixed.exit": "0",
					"pane-mixed.text": "no",
					"pane-unknown.exit": "0",
					"pane-unknown.text": "no",
				}
			: {};
		const checks = Object.fromEntries(
			Object.values(CLI_FACTS)
				.flat()
				.map(({ label, expect }) => [label, broken[label] ?? expect]),
		);
		this.seen.cli = { ...this.place(), checks };
	}

	/** What the collected folder gives a real run: each shell's counter and environment. */
	/** The CLI runs the copy the record names, or the bundled zmx when it is gone, whose listing cannot reach the session. */
	build(label: string, stage: string): void {
		this.advance(3);
		const s = this.at(label);
		const ran = this.copyGone ? "zmx" : ZMX;
		this.finish(s);
		s.records = false;
		this.seen.builds = {
			...this.seen.builds,
			[`${stage}.${label}`]: {
				...this.place(),
				copy: ZMX,
				same_as_current: false,
				list_exit: this.copyGone ? 2 : 0,
				listed: this.copyGone ? "unreachable" : "detached",
				attach_client: ran,
				attached_state: "attached",
				daemon_after_attach: true,
				kill_exit: 0,
				said_ended: true,
				kill_ran: ran,
				daemon_after_kill: false,
			},
		};
	}

	copies(stage: string): void {
		this.advance(1);
		const names = [
			...(this.copyGone ? [] : [ZMX]),
			...(this.candidateCopy ? [CANDIDATE_ZMX] : []),
			...(this.plant ? [UNNAMED_COPY] : []),
		].sort();
		this.seen.copies = {
			...this.seen.copies,
			[stage]: { ...this.place(), t: this.t, names },
		};
	}

	collect(): Observed {
		for (const s of this.recorded) {
			const n = Math.floor((s.ended ?? this.t) - s.start);
			this.seen.counters[s.label] = {
				n: 1,
				t: round(s.start + 1),
				ticks: Array.from({ length: Math.max(0, n - 1) }, () => 100).join(" "),
				breaks: 0,
			};
			if (this.plan.family === "contracts")
				this.seen.environment[s.label] = {
					TERM: sha256("xterm-yen"),
					...(s.marked ? { YEN_SE_MARK: sha256(INHERITED) } : {}),
				};
		}
		return this.seen;
	}
}

/** The record a run of `name` would write if both apps kept the contract. */
export function simulatedRecord(name: string, pins: Pins): SessionCaseRecord {
	const plan = SESSION_RUNS[name];
	if (!plan) throw new Error(`no run ${name}`);
	const clone = new SimulatedClone(name, plan, pins);
	clone.replace(plan.start);
	FLOWS[plan.family](clone, plan);
	const apps = [plan.start, ...plan.relaunches.map((r) => r.to)];
	const text = buildRecord(
		name,
		plan,
		clone.collect(),
		apps.includes("candidate") ? pins.candidate : null,
		pins,
		{ cleanup: { deleted: true }, steps: [] },
	);
	return JSON.parse(text) as SessionCaseRecord;
}
