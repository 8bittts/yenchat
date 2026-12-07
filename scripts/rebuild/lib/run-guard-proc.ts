// Kernel facts about a process, read through libproc (`_docs/16-rebuild.md` →
// Run guards). `ps -o comm=` reports argv[0] after an exec, so it cannot say
// which executable a pid runs; `proc_pidpath` returns the kernel's path of the
// running image, and `proc_pidinfo(PROC_PIDTBSDINFO)` the parent and the start
// time to the microsecond, which changes when a pid is reused.

import { dlopen, FFIType, ptr } from "bun:ffi";

const PROC_PIDTBSDINFO = 3;
// struct proc_bsdinfo in <sys/proc_info.h>: 136 bytes, pbi_ppid at 16,
// pbi_uid at 20, pbi_start_tvsec at 120 and pbi_start_tvusec at 128.
const BSDINFO_SIZE = 136;
const PATH_MAX_SIZE = 4 * 1024;

const lib = dlopen("/usr/lib/libSystem.B.dylib", {
	proc_listallpids: { args: [FFIType.ptr, FFIType.i32], returns: FFIType.i32 },
	proc_pidinfo: {
		args: [FFIType.i32, FFIType.i32, FFIType.u64, FFIType.ptr, FFIType.i32],
		returns: FFIType.i32,
	},
	proc_pidpath: {
		args: [FFIType.i32, FFIType.ptr, FFIType.u32],
		returns: FFIType.i32,
	},
});

export interface ProcInfo {
	pid: number;
	ppid: number;
	uid: number;
	/** Seconds and microseconds since the epoch, as `<sec>.<usec>`. */
	start: string;
	/** The running image's path, or null when the kernel does not say. */
	executable: string | null;
}

/** The executable of a running pid, or null when it is gone or hidden. */
export function pidPath(pid: number): string | null {
	const buffer = new Uint8Array(PATH_MAX_SIZE);
	const length = lib.symbols.proc_pidpath(pid, ptr(buffer), PATH_MAX_SIZE);
	if (length <= 0) return null;
	return new TextDecoder().decode(buffer.subarray(0, length));
}

/** The parent, owner, start time and executable of a pid, or null when it is gone. */
export function procInfo(pid: number): ProcInfo | null {
	if (!Number.isInteger(pid) || pid <= 0) return null;
	const buffer = new Uint8Array(BSDINFO_SIZE);
	const read = lib.symbols.proc_pidinfo(
		pid,
		PROC_PIDTBSDINFO,
		0n,
		ptr(buffer),
		BSDINFO_SIZE,
	);
	if (read !== BSDINFO_SIZE) return null;
	const view = new DataView(buffer.buffer);
	const usec = String(view.getBigUint64(128, true)).padStart(6, "0");
	return {
		pid,
		ppid: view.getUint32(16, true),
		uid: view.getUint32(20, true),
		start: `${view.getBigUint64(120, true)}.${usec}`,
		executable: pidPath(pid),
	};
}

// struct proc_vnodepathinfo: two vnode_info_path of 152 + 1024 bytes; the
// working folder's path starts at byte 152.
const PROC_PIDVNODEPATHINFO = 9;
const VNODEPATHINFO_SIZE = 2 * (152 + 1024);

/** The working folder of a pid, or null when it is gone or hidden. */
export function processCwd(pid: number): string | null {
	const buffer = new Uint8Array(VNODEPATHINFO_SIZE);
	const read = lib.symbols.proc_pidinfo(
		pid,
		PROC_PIDVNODEPATHINFO,
		0n,
		ptr(buffer),
		VNODEPATHINFO_SIZE,
	);
	if (read !== VNODEPATHINFO_SIZE) return null;
	const path = buffer.subarray(152, 152 + 1024);
	const end = path.indexOf(0);
	const text = new TextDecoder().decode(path.subarray(0, end < 0 ? 1024 : end));
	return text.length > 0 ? text : null;
}

/** Every pid the kernel lists. Throws when the list is empty, which never happens on a live system. */
export function allPids(): number[] {
	const buffer = new Int32Array(16384);
	const count = lib.symbols.proc_listallpids(ptr(buffer), buffer.byteLength);
	if (count <= 0) throw new Error("proc_listallpids returned no processes");
	return [...buffer.subarray(0, count)].filter((pid) => pid > 0);
}

/** Every process of this user that the kernel describes. */
export function userProcesses(
	uid: number = process.getuid?.() ?? -1,
): ProcInfo[] {
	const out: ProcInfo[] = [];
	for (const pid of allPids()) {
		const info = procInfo(pid);
		if (info && info.uid === uid) out.push(info);
	}
	if (out.length === 0) throw new Error(`no process of uid ${uid} is listed`);
	return out;
}

/** The pids below `root` in the parent tree, from one process listing. */
export function descendantsOf(root: number, table: ProcInfo[]): ProcInfo[] {
	const found: ProcInfo[] = [];
	let frontier = new Set([root]);
	while (frontier.size > 0) {
		const next = table.filter(
			(p) => frontier.has(p.ppid) && !found.includes(p),
		);
		found.push(...next);
		frontier = new Set(next.map((p) => p.pid));
	}
	return found;
}
