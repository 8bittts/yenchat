// One process's windows as the window server lists them, read from outside
// the app with CGWindowListCopyWindowInfo through JXA's ObjC bridge.
// The listing reads only owner pid, layer, bounds and the on-screen flag:
// it asks for no window name, sends no Apple Event and posts no event.
import { spawnSync } from "node:child_process";

export const WINDOW_LIST_JXA = `ObjC.import("CoreGraphics");
function run(argv) {
  const pid = Number(argv[0]);
  const info = ObjC.castRefToObject($.CGWindowListCopyWindowInfo(0, 0));
  const out = [];
  for (let i = 0; i < info.count; i++) {
    const d = info.objectAtIndex(i);
    if (Number(d.objectForKey("kCGWindowOwnerPID").js) !== pid) continue;
    const b = d.objectForKey("kCGWindowBounds");
    const on = d.objectForKey("kCGWindowIsOnscreen");
    out.push([
      Number(d.objectForKey("kCGWindowLayer").js),
      Math.round(b.objectForKey("X").js),
      Math.round(b.objectForKey("Y").js),
      Math.round(b.objectForKey("Width").js),
      Math.round(b.objectForKey("Height").js),
      on.isNil() ? 0 : on.js ? 1 : 0,
    ].join(" "));
  }
  return out.join("\\n");
}`;

export interface ListedWindow {
	layer: number;
	x: number;
	y: number;
	width: number;
	height: number;
	onScreen: boolean;
}

export function parseWindowList(text: string): ListedWindow[] {
	return text
		.split("\n")
		.map((line) => line.trim())
		.filter((line) => line.length > 0)
		.map((line) => {
			const parts = line.split(" ").map(Number);
			if (parts.length !== 6 || parts.some((n) => !Number.isInteger(n)))
				throw new Error(`window list line is not six integers: ${line}`);
			const [layer, x, y, width, height, on] = parts as [
				number,
				number,
				number,
				number,
				number,
				number,
			];
			return { layer, x, y, width, height, onScreen: on === 1 };
		});
}

export function windowListSummary(list: ListedWindow[]): string {
	const layer0 = list.filter((w) => w.layer === 0);
	const items = list
		.map(
			(w) =>
				`${w.layer}:${w.x},${w.y},${w.width}x${w.height}:${w.onScreen ? "on" : "off"}`,
		)
		.join(";");
	return `windows=${list.length} layer0=${layer0.length} layer0_on_screen=${layer0.filter((w) => w.onScreen).length} list=${items || "none"}`;
}

/** The windows of `pid`; throws when the listing does not run. */
export function listWindows(pid: number): ListedWindow[] {
	const result = spawnSync(
		"/usr/bin/osascript",
		["-l", "JavaScript", "-e", WINDOW_LIST_JXA, String(pid)],
		{ encoding: "utf8", timeout: 15000 },
	);
	if (result.status !== 0)
		throw new Error(
			`window list failed: ${(result.stderr || "").trim() || result.status}`,
		);
	return parseWindowList(result.stdout);
}
