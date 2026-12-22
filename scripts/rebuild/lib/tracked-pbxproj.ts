// Read and write the old-style property list of an Xcode project
// (`project.pbxproj`) for the tracked host (`_docs/16-rebuild.md` → Tracked
// host). The reader accepts what Xcode writes: dictionaries, arrays, quoted
// and bare strings, and comments. The writer emits the same layout Xcode uses,
// one section per `isa`, so the tracked project stays reviewable as text.

export type PValue = string | PValue[] | PDict;
export interface PDict {
	[key: string]: PValue;
}

export function str(v: PValue | undefined): string {
	return typeof v === "string" ? v : "";
}

export function list(v: PValue | undefined): string[] {
	return Array.isArray(v) ? v.map((x) => (typeof x === "string" ? x : "")) : [];
}

function quote(s: string): string {
	if (/^[A-Za-z0-9_./]+$/.test(s)) return s;
	return `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n")}"`;
}

const ONE_LINE = new Set([
	"PBXBuildFile",
	"PBXFileReference",
	"PBXFileSystemSynchronizedRootGroup",
]);

function keyOrder(a: string, b: string): number {
	if (a === "isa") return -1;
	if (b === "isa") return 1;
	return a < b ? -1 : a > b ? 1 : 0;
}

function inline(v: PValue): string {
	if (typeof v === "string") return quote(v);
	if (Array.isArray(v)) return `(${v.map((x) => `${inline(x)}, `).join("")})`;
	return `{${Object.keys(v)
		.sort(keyOrder)
		.map((k) => `${quote(k)} = ${inline(v[k] as PValue)}; `)
		.join("")}}`;
}

function block(v: PValue, depth: number, names: Map<string, string>): string {
	const pad = "\t".repeat(depth);
	if (typeof v === "string") {
		const name = names.get(v);
		return name ? `${quote(v)} /* ${name} */` : quote(v);
	}
	if (Array.isArray(v)) {
		const items = v.map((x) => `${pad}\t${block(x, depth + 1, names)},\n`);
		return `(\n${items.join("")}${pad})`;
	}
	const lines = Object.keys(v)
		.sort(keyOrder)
		.map(
			(k) =>
				`${pad}\t${quote(k)} = ${block(v[k] as PValue, depth + 1, names)};\n`,
		);
	return `{\n${lines.join("")}${pad}}`;
}

/**
 * Write a project in Xcode's layout. `names` gives the comment Xcode prints
 * after an object identifier; it changes no value.
 */
export function writePbxproj(
	root: { rootObject: string; objectVersion: string },
	objects: Record<string, PDict>,
	names: Map<string, string>,
): string {
	const byIsa = new Map<string, string[]>();
	for (const [id, obj] of Object.entries(objects)) {
		const isa = str(obj.isa);
		const ids = byIsa.get(isa) ?? [];
		ids.push(id);
		byIsa.set(isa, ids);
	}
	let out = `// !$*UTF8*$!\n{\n\tarchiveVersion = 1;\n\tclasses = {\n\t};\n\tobjectVersion = ${root.objectVersion};\n\tobjects = {\n`;
	for (const isa of [...byIsa.keys()].sort()) {
		out += `\n/* Begin ${isa} section */\n`;
		for (const id of (byIsa.get(isa) ?? []).sort()) {
			const obj = objects[id] as PDict;
			const name = names.get(id);
			const head = name ? `${id} /* ${name} */` : id;
			out += ONE_LINE.has(isa)
				? `\t\t${head} = ${inline(obj)};\n`
				: `\t\t${head} = ${block(obj, 2, names)};\n`;
		}
		out += `/* End ${isa} section */\n`;
	}
	out += `\t};\n\trootObject = ${root.rootObject} /* Project object */;\n}\n`;
	return out;
}
