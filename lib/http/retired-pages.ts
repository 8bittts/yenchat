import { BLOG_URL } from "@/lib/blog";

/* Old bookmarks land on the homepage, preserving a manual section fragment. */
export const RETIRED_PAGES = [
	"/docs",
	"/library",
	"/tunes",
	"/yeni",
	"/alternatives",
	"/use-cases",
	"/alternatives/warp",
	"/alternatives/wave",
	"/alternatives/ghostty",
	"/alternatives/iterm2",
	"/alternatives/wezterm",
	"/alternatives/kitty",
	"/alternatives/alacritty",
	"/alternatives/tabby",
	"/alternatives/cursor",
	"/alternatives/zed",
	"/alternatives/vscode",
	"/alternatives/jetbrains-ai",
	"/alternatives/devin-desktop",
	"/alternatives/claude-code",
	"/alternatives/codex-cli",
	"/use-cases/macos-terminal-with-speech-to-text",
	"/use-cases/terminal-with-native-browser-preview",
	"/use-cases/terminal-git-diff-drawer",
	"/use-cases/terminal-ide-local-workflows",
	"/use-cases/privacy-focused-ai-terminal",
	"/use-cases/fast-gpu-terminal-for-macos",
	"/whitepaper.pdf",
] as const;

const APP_LINKS: Readonly<Record<string, string>> = {
	"/docs/config": "https://yen.chat/#guide",
	"/docs/config/reference": "https://yen.chat/#guide",
};

/** Released apps keep opening these addresses, so they never stop redirecting. */
export function appLinkTarget(pathname: string): string | undefined {
	if (/^\/docs\/install\/release-notes\/[\w.-]+$/.test(pathname))
		return `${BLOG_URL}/releases`;
	return Object.hasOwn(APP_LINKS, pathname) ? APP_LINKS[pathname] : undefined;
}
