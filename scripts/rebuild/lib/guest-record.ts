// The private names a guest record must not hold, and the one way it is
// written: a run without the names, or a guest that does not say its own, ends
// before there is a record, and a record that holds one stays in scratch.

import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { machinePrivacyContext } from "../../lib/rebuild-data";
import { forbidFromArgs, privateTokenFindings } from "../17-guest-evaluation";
import { writeChecked } from "./checked-write";

/** The guest host's user and name, which a run needs from the command line. */
export function requiredForbid(): string[] {
	const names = forbidFromArgs();
	if (names.length < 2)
		throw new Error("--run needs --forbid <guest-host user>,<guest-host name>");
	return names;
}

/** The guest's own user and host names, from its `identify` step. */
export function guestNames(id: Map<string, string>): string[] {
	const names = [id.get("user") ?? "", id.get("host") ?? ""];
	if (names.includes(""))
		throw new Error(
			"the guest did not say its user and host, so its record cannot be checked for them",
		);
	return names;
}

/** Write one run's record, unless it holds a private token or one of `names`. */
export function writeGuestRecord(
	path: string,
	text: string,
	names: string[],
	scratch: string,
): void {
	const findings = privateTokenFindings(text, {
		privacy: machinePrivacyContext(),
		forbid: names,
	});
	if (findings.length > 0) {
		writeFileSync(join(scratch, "rejected.json"), text);
		throw new Error(
			`record privacy findings: ${findings.map((f) => f.problem).join(", ")}`,
		);
	}
	writeChecked(path, text);
}
