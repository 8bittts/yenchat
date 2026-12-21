/**
 * Returns the brace-delimited body that follows the first `marker` in a Swift
 * source, including both braces. Throws when the marker or a matching brace is
 * missing, so a renamed symbol fails the caller instead of passing on "".
 * Braces inside string literals are counted too; the callers only scan
 * declarations whose bodies keep their braces balanced.
 */
export function swiftBlock(source: string, marker: string): string {
	const start = source.indexOf(marker);
	if (start < 0) throw new Error(`marker not found: ${marker}`);
	const open = source.indexOf("{", start + marker.length);
	if (open < 0) throw new Error(`no body after: ${marker}`);
	let depth = 0;
	for (let index = open; index < source.length; index++) {
		const character = source[index];
		if (character === "{") depth++;
		if (character === "}") {
			depth--;
			if (depth === 0) return source.slice(open, index + 1);
		}
	}
	throw new Error(`unbalanced body after: ${marker}`);
}
