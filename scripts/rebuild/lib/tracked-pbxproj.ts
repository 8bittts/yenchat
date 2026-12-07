// Read and write the old-style property list of an Xcode project
// (`project.pbxproj`) for the tracked host (`_docs/16-rebuild.md` → Tracked
// host). The reader accepts what Xcode writes: dictionaries, arrays, quoted
// and bare strings, and comments. The writer emits the same layout Xcode uses,
// one section per `isa`, so the tracked project stays reviewable as text.

export type PValue = string | PValue[] | PDict;
export interface PDict {
	[key: string]: PValue;
}

class Reader {
	private i = 0;
	constructor(private readonly text: string) {}

	/** Skip one comment at the cursor; false when there is none. */
	private comment(): boolean {
		if (this.text.startsWith("/*", this.i)) {
			const end = this.text.indexOf("*/", this.i + 2);
			if (end < 0) throw new Error("unterminated comment");
			this.i = end + 2;
			return true;
		}
		if (this.text.startsWith("//", this.i)) {
			const end = this.text.indexOf("\n", this.i);
			this.i = end < 0 ? this.text.length : end + 1;
			return true;
		}
		return false;
	}

	private skip(): void {
		for (;;) {
			const c = this.text[this.i];
			if (c === undefined) return;
			if (/\s/.test(c)) this.i += 1;
			else if (!this.comment()) return;
		}
	}

	private expect(c: string): void {
		this.skip();
		if (this.text[this.i] !== c)
			throw new Error(
				`expected ${c} at offset ${this.i}, found ${this.text[this.i]}`,
			);
		this.i += 1;
	}

	private quoted(): string {
		this.i += 1;
		let out = "";
		for (;;) {
			const c = this.text[this.i];
			if (c === undefined) throw new Error("unterminated string");
			this.i += 1;
			if (c === '"') return out;
			if (c !== "\\") {
				out += c;
				continue;
			}
			const e = this.text[this.i] ?? "";
			this.i += 1;
			out += e === "n" ? "\n" : e === "t" ? "\t" : e;
		}
	}

	private bare(): string {
		const m = /^[A-Za-z0-9_$./:+-]+/.exec(this.text.slice(this.i));
		if (!m) throw new Error(`unexpected character at offset ${this.i}`);
		this.i += m[0].length;
		return m[0];
	}

	value(): PValue {
		this.skip();
		const c = this.text[this.i];
		if (c === "{") return this.dict();
		if (c === "(") return this.array();
		if (c === '"') return this.quoted();
		return this.bare();
	}

	private dict(): PDict {
		this.expect("{");
		const out: PDict = {};
		for (;;) {
			this.skip();
			if (this.text[this.i] === "}") {
				this.i += 1;
				return out;
			}
			const key = this.text[this.i] === '"' ? this.quoted() : this.bare();
			this.expect("=");
			out[key] = this.value();
			this.expect(";");
		}
	}

	private array(): PValue[] {
		this.expect("(");
		const out: PValue[] = [];
		for (;;) {
			this.skip();
			if (this.text[this.i] === ")") {
				this.i += 1;
				return out;
			}
			out.push(this.value());
			this.skip();
			if (this.text[this.i] === ",") this.i += 1;
		}
	}

	end(): void {
		this.skip();
		if (this.i !== this.text.length)
			throw new Error(`trailing text at offset ${this.i}`);
	}
}

export function parsePbxproj(text: string): PDict {
	const body = text.replace(/^\/\/ !\$\*UTF8\*\$!\n/, "");
	const r = new Reader(body);
	const v = r.value();
	r.end();
	if (typeof v !== "object" || Array.isArray(v))
		throw new Error("project root is not a dictionary");
	return v;
}

/** The objects table of a parsed project. */
export function objectsOf(project: PDict): Record<string, PDict> {
	const objects = project.objects;
	if (!objects || typeof objects !== "object" || Array.isArray(objects))
		throw new Error("project has no objects table");
	return objects as Record<string, PDict>;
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
