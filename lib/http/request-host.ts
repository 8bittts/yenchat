type HostResolutionInput = {
	forwardedHostHeader?: string | null;
	hostHeader?: string | null;
	nextUrlHost?: string | null;
	requestUrl: string;
};

/** The hostname of a host, a comma-separated host list, or a URL. */
function hostnameOf(raw: string | null | undefined): string | null {
	const firstToken = raw?.split(",")[0]?.trim();
	if (!firstToken) {
		return null;
	}
	try {
		return new URL(
			firstToken.includes("://") ? firstToken : `http://${firstToken}`,
		).hostname.toLowerCase();
	} catch {
		return null;
	}
}

/**
 * The host the platform resolved, and whether a client-supplied host header
 * names another one.
 */
export function resolveRequestHostSignals(input: HostResolutionInput): {
	hasConflict: boolean;
	host: string;
} {
	const host = hostnameOf(input.nextUrlHost) || hostnameOf(input.requestUrl);
	const hasConflict = [input.hostHeader, input.forwardedHostHeader]
		.map(hostnameOf)
		.some((hint) => host && hint && hint !== host);

	return { hasConflict, host: host ?? "" };
}
