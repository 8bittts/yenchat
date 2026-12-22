// The tree that a candidate record is judged against.

export function recordTree(root: string, _records: string[]) {
	return { root, [Symbol.dispose]: () => undefined };
}
