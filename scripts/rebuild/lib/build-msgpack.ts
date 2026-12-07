// A minimal MessagePack reader for Xcode's build description task store
// (`XCBuildData/<id>.xcbuilddata/task-store.msgpack`), which holds the command
// lines of compile tasks that manifest.json lists without arguments. It reads
// a sequence of values and returns every array whose elements are all
// strings, the shape of a command line (`_docs/16-rebuild.md` → Clean-root
// builds and maps).

type Value =
	| null
	| boolean
	| number
	| string
	| Uint8Array
	| Value[]
	| Map<Value, Value>;

class Reader {
	at = 0;
	constructor(readonly buf: Buffer) {}

	more(): boolean {
		return this.at < this.buf.length;
	}

	private take(n: number): Buffer {
		if (this.at + n > this.buf.length)
			throw new Error("msgpack: truncated value");
		const out = this.buf.subarray(this.at, this.at + n);
		this.at += n;
		return out;
	}

	private uint(n: 1 | 2 | 4 | 8): number {
		const b = this.take(n);
		if (n === 1) return b.readUInt8(0);
		if (n === 2) return b.readUInt16BE(0);
		if (n === 4) return b.readUInt32BE(0);
		return Number(b.readBigUInt64BE(0));
	}

	private int(n: 1 | 2 | 4 | 8): number {
		const b = this.take(n);
		if (n === 1) return b.readInt8(0);
		if (n === 2) return b.readInt16BE(0);
		if (n === 4) return b.readInt32BE(0);
		return Number(b.readBigInt64BE(0));
	}

	private str(n: number): string {
		return this.take(n).toString("utf8");
	}

	private array(n: number): Value[] {
		const out: Value[] = [];
		for (let i = 0; i < n; i++) out.push(this.value());
		return out;
	}

	private map(n: number): Map<Value, Value> {
		const out = new Map<Value, Value>();
		for (let i = 0; i < n; i++) out.set(this.value(), this.value());
		return out;
	}

	private ext(n: number): Uint8Array {
		this.take(1);
		return this.take(n);
	}

	/** The fixed-size forms: positive and negative fixints, fixmap, fixarray, fixstr. */
	private fixed(b: number): Value | undefined {
		if (b <= 0x7f) return b;
		if (b >= 0xe0) return b - 0x100;
		if (b <= 0x8f) return this.map(b & 0x0f);
		if (b <= 0x9f) return this.array(b & 0x0f);
		if (b <= 0xbf) return this.str(b & 0x1f);
		return undefined;
	}

	private readonly tagged: Record<number, () => Value> = {
		192: () => null,
		194: () => false,
		195: () => true,
		196: () => this.take(this.uint(1)),
		197: () => this.take(this.uint(2)),
		198: () => this.take(this.uint(4)),
		199: () => this.ext(this.uint(1)),
		200: () => this.ext(this.uint(2)),
		201: () => this.ext(this.uint(4)),
		202: () => this.take(4).readFloatBE(0),
		203: () => this.take(8).readDoubleBE(0),
		204: () => this.uint(1),
		205: () => this.uint(2),
		206: () => this.uint(4),
		207: () => this.uint(8),
		208: () => this.int(1),
		209: () => this.int(2),
		210: () => this.int(4),
		211: () => this.int(8),
		212: () => this.ext(1),
		213: () => this.ext(2),
		214: () => this.ext(4),
		215: () => this.ext(8),
		216: () => this.ext(16),
		217: () => this.str(this.uint(1)),
		218: () => this.str(this.uint(2)),
		219: () => this.str(this.uint(4)),
		220: () => this.array(this.uint(2)),
		221: () => this.array(this.uint(4)),
		222: () => this.map(this.uint(2)),
		223: () => this.map(this.uint(4)),
	};

	value(): Value {
		const b = this.uint(1);
		const f = this.fixed(b);
		if (f !== undefined) return f;
		const read = this.tagged[b];
		if (!read)
			throw new Error(`msgpack: unknown type byte 0x${b.toString(16)}`);
		return read();
	}
}

function collect(v: Value, out: string[][]): void {
	if (Array.isArray(v)) {
		if (v.length > 0 && v.every((x) => typeof x === "string"))
			out.push(v as string[]);
		for (const x of v) collect(x, out);
		return;
	}
	if (v instanceof Map)
		for (const [k, x] of v) {
			collect(k, out);
			collect(x, out);
		}
}

/** Every all-string array in a MessagePack byte sequence of one or more values. */
export function stringArrays(buf: Buffer): string[][] {
	const r = new Reader(buf);
	const out: string[][] = [];
	while (r.more()) collect(r.value(), out);
	return out;
}
