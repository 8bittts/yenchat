// Read the owners of each pane's surface from the text that `leaks` and `heap`
// printed in the clone (`lib/guest-holders.ts`). A record holds class and field
// names, counts and owner chains: no address and no contents.

/** One chain: what refers to the surface, what refers to that, up to a root. */
export type Chain = string[];

export interface Trace {
	address: string;
	chains: Chain[];
	/** The tool ended with an error, or its output was cut. */
	partial: boolean;
}

export interface Graph {
	name: string;
	/** `<address> <class>` of the surfaces, their engine models, controllers and windows. */
	objects: { address: string; kind: string }[];
	traces: Trace[];
}

const short = (kind: string) => kind.split(".").at(-1) ?? kind;

/** One line of the tree without its address, size and offsets: `Class.field`, or the root's name. */
export function nodeOf(text: string): string {
	const block = text.match(
		/^(?:<(.+?)(?: 0x[0-9a-f]+)?>|0x[0-9a-f]+) \[\d+\](.*)$/,
	);
	if (!block)
		return text
			.replace(/ -->.*$/, "")
			.replace(/ \+ \d+/g, "")
			.replace(/ ?0x[0-9a-f]+/g, "")
			.trim();
	const kind = block[1] ?? "unnamed block";
	const field = (block[2] ?? "")
		.match(/\+\d+: (.*?) ?0x[0-9a-f]+\s*$/)?.[1]
		?.replace(/^__strong ?/, "")
		.trim();
	return field ? `${kind}.${field}` : kind;
}

/** The chains of a reverse reference tree. Where each line's number starts gives its depth, two places a level. */
export function chainsOf(tree: string): Chain[] {
	const lines = tree.split("\n").flatMap((line) => {
		const m = line.match(/^([\s+!:|]*)\d+ (<.+|0x.+|Region .+|[A-Z].*)$/);
		return m ? [{ start: m[1]?.length ?? 0, node: nodeOf(m[2] ?? "") }] : [];
	});
	const top = lines[0]?.start ?? 0;
	const path: string[] = [];
	const out: Chain[] = [];
	lines.forEach((line, i) => {
		const depth = (line.start - top) / 2;
		path.length = depth;
		path[depth] = line.node;
		const next = lines[i + 1];
		if (depth > 0 && (!next || next.start <= line.start))
			out.push(path.slice(1));
	});
	return out;
}

/** Split the file of `readScript` into graphs. */
export function graphsOf(text: string): Graph[] {
	const graphs: Graph[] = [];
	for (const part of text.split(/^== (?=graph |trace )/m).slice(1)) {
		const [head = "", ...rest] = part.split("\n");
		const [what, name = "", address = ""] = head.split(" ");
		if (what === "graph") {
			const objects = rest.flatMap((l) => {
				const m = l.match(/^object (0x[0-9a-f]+) (.+)$/);
				return m ? [{ address: m[1] ?? "", kind: m[2] ?? "" }] : [];
			});
			graphs.push({ name, objects, traces: [] });
			continue;
		}
		const graph = graphs.find((g) => g.name === name);
		if (!graph) throw new Error(`a trace of no graph: ${name}`);
		const body = rest.join("\n");
		const end = body.match(/^== end (\d+) (\d+)$/m);
		const tree = body.slice(0, end?.index ?? body.length);
		graph.traces.push({
			address,
			chains: chainsOf(tree),
			partial: end?.[1] !== "0" || Number(end[2]) > tree.length,
		});
	}
	return graphs;
}

// ---- what a graph says ----

export interface Holding {
	graph: string;
	/** Panes with a running program, and the terminals the app holds with none, before and after the graph. */
	panes: number;
	kept: [number, number];
	surfaces: number;
	models: number;
	/** `kept`, `let go`, `below the surface` or why the graph cannot be judged. */
	result: string;
	/** The owners of each kept surface that both graphs of one count show; from one graph only where there is no second. */
	owners: {
		chains: Chain[];
		more: number;
		/** Chains that end on a stack, which prove no owner. */
		stack_only: number;
		graphs: number;
		partial: boolean;
	}[];
}

const SHOWN = 40;
const size = (list: string) => (list === "none" ? 0 : list.split(",").length);
/** A value that an old stack frame or a register still has is no proof of an owner. */
const onStack = (c: Chain) =>
	/^Region Stack|^Region Register/.test(c.at(-1) ?? "");
const key = (c: Chain) => c.join(" <- ");
const byLength = (a: Chain, b: Chain) =>
	a.length - b.length || key(a).localeCompare(key(b));

const surfacesOf = (g: Graph) =>
	g.objects
		.filter((o) => short(o.kind) === "SurfaceView")
		.map((o) => o.address);

/** The other graph of the same count: `middle-2` for `middle-1`. */
const twinOf = (g: Graph, all: Graph[]) =>
	all.find((x) => x !== g && x.name.slice(0, -2) === g.name.slice(0, -2));

function ownersOf(address: string, g: Graph, twin: Graph | undefined) {
	const of = (x: Graph | undefined) =>
		x?.traces.find((t) => t.address === address);
	const [here, there] = [of(g), of(twin)];
	const also = there && new Set(there.chains.map(key));
	const chains = (here?.chains ?? [])
		.filter((c) => !onStack(c) && (!also || also.has(key(c))))
		.sort(byLength);
	const unique = [...new Map(chains.map((c) => [key(c), c])).values()];
	return {
		chains: unique.slice(0, SHOWN),
		more: Math.max(0, unique.length - SHOWN),
		stack_only: (here?.chains ?? []).filter(onStack).length,
		graphs: also ? 2 : 1,
		partial: (here?.partial ?? true) || (there?.partial ?? false),
	};
}

/** Whether every pane that stayed open shows a window among its owners; without that the reading is void. */
export function windowsSeen(graphs: Graph[]): boolean {
	const open = stayed(graphs);
	return (
		open.length > 0 &&
		graphs.every((g) =>
			open.every((a) =>
				g.traces
					.find((t) => t.address === a)
					?.chains.some((c) =>
						c.some((n) =>
							/Window\b|WindowController\b|TerminalController\b/.test(n),
						),
					),
			),
		)
	);
}

/** The surfaces that every graph has: the panes that stayed open. */
const stayed = (graphs: Graph[]): string[] =>
	graphs
		.map(surfacesOf)
		.reduce(
			(a, b) => a.filter((x) => b.includes(x)),
			surfacesOf(graphs[0] ?? { name: "", objects: [], traces: [] }),
		);

function resultOf(h: Omit<Holding, "result" | "owners">, passing: number) {
	const extra = h.surfaces - h.panes;
	if (h.kept[0] !== h.kept[1]) return "the count changed during the graph";
	if (extra < 0) return "fewer surfaces than panes";
	if (h.kept[0] === 0)
		return extra === 0 ? "let go" : "a surface with no terminal";
	if (extra === 0) return "below the surface";
	return passing === extra ? "kept" : "kept, not told from the open panes";
}

/** Judge each graph against the terminals of the looks around it. */
export function holdings(
	graphs: Graph[],
	seen: Record<string, string>,
): Holding[] {
	const open = new Set(stayed(graphs));
	return graphs.map((g) => {
		const look = (when: string) => {
			const [, held = "none", kept = "none"] = (
				seen[`${when}_${g.name}`] ?? ""
			).split("|");
			return { held: size(held), kept: size(kept) };
		};
		const [from, to] = [look("from"), look("to")];
		const all = surfacesOf(g);
		const passing = all.filter((a) => !open.has(a));
		const facts = {
			graph: g.name,
			panes: from.held - from.kept,
			kept: [from.kept, to.kept] as [number, number],
			surfaces: all.length,
			models: g.objects.filter((o) => short(o.kind) === "Surface").length,
		};
		const result = resultOf(facts, passing.length);
		const which = result === "kept" ? passing : [];
		return {
			...facts,
			result,
			owners: which.map((a) => ownersOf(a, g, twinOf(g, graphs))),
		};
	});
}
