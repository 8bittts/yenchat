# Growth

Discovery and measurement for yen.chat.

## Measurement

YEN has no product analytics, accounts, license server, or revenue.
`/download` redirects to the current DMG on GitHub Releases and records nothing.
The website runs Vercel Web Analytics and Speed Insights only; the custom events are listed in [09-quality.md](09-quality.md).
Never add a download counter, a growth database, or an owner report without an explicit operator request and a privacy-policy update in the same change.

## Public discovery

The homepage contains the product overview and complete field guide.
Terms combines the terms of service, privacy policy, and cookie policy.
The sitemap lists these two pages.
The separate blog hosts articles and release notes.
Retired comparison, use-case, Tunes and library pages redirect to the homepage.
The [app links](10-gtm.md#sources-of-truth) keep their specific destinations.

The optional desktop token menu reads local tool records.
A Cursor API key the user connects goes to Cursor only, and Claude Code fetches its own usage ([04-security.md](04-security.md) → Optional local usage and wallpaper sources).
Its readings never enter website analytics.
Remote sessions connect the user's own Macs with ssh and send nothing to YEN, so they never enter website analytics either.
