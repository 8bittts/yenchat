import type { ReactNode } from "react";

/**
 * A reference table in the "terminal-window" frame. For copyable command
 * examples use TerminalCodeBlock instead.
 */
export function TerminalPanel({ children }: { children: ReactNode }) {
	return (
		<div className="terminal-window mb-6">
			<div className="terminal-header">
				<div className="terminal-dots" aria-hidden="true">
					<div className="terminal-dot bg-terminal-dot-red" />
					<div className="terminal-dot bg-terminal-dot-yellow" />
					<div className="terminal-dot bg-terminal-dot-green" />
				</div>
			</div>
			<section
				aria-label="Scrollable reference table"
				// biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users scroll wide reference tables with the arrow keys.
				tabIndex={0}
				className="overflow-x-auto"
			>
				{children}
			</section>
		</div>
	);
}
