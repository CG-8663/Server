// The address an app opens at. Kept free of imports so it can be tested on its own.
export type UrlApp = {port?: number | null; viewPort?: number | null; internalPort?: number | null; path?: string | null; requiresHttps?: boolean; remote?: boolean}

// Most apps sit behind My Own Data Center's gateway on their port, which answers http:// and https://
// alike (My Own Data Center's own certificate). https is used when this page is https (a page on https
// can't show an http one) or when the app needs a secure page.
//
// An app that holds its own port (host network, e.g. Home Assistant on 8123) speaks only its own
// plain http there, so https://…:8123 can never work. When https is needed, such an app is opened
// through its view gateway instead (viewPort), which answers https and sits behind the sign-in.
export function appUrl(app: UrlApp, host: string, pageIsHttps = typeof location !== 'undefined' && location.protocol === 'https:') {
	// An app on another computer is shown through a view gateway on this server. Its own port is over there.
	if (app.remote) {
		if (!app.viewPort) return null
		const remoteSecure = !!app.requiresHttps || pageIsHttps
		return new URL(app.path ?? '', `${remoteSecure ? 'https:' : 'http:'}//${host}:${app.viewPort}`).href
	}
	if (!app.port) return null
	const secure = !!app.requiresHttps || pageIsHttps
	const ownPortOnly = !app.internalPort && !!app.viewPort
	const port = secure && ownPortOnly ? app.viewPort : app.port
	const base = new URL(`${secure ? 'https:' : 'http:'}//${host}:${port}`)
	// A listing path is only a path on this host and port. An absolute URL (https://…) or a
	// scheme-relative one (//…, or /\… which parses the same way) would replace the app's origin.
	return new URL(sameOriginPath(app.path, base), base).href
}

function sameOriginPath(raw: string | null | undefined, base: URL) {
	if (typeof raw !== 'string' || raw === '') return ''
	let url: URL
	try {
		url = new URL(raw, base)
	} catch {
		return ''
	}
	if (url.origin !== base.origin) return ''
	const path = `${url.pathname}${url.search}${url.hash}`
	// Keep a path that stays a path when parsed again. "//host" is scheme-relative.
	if (!path.startsWith('/') || path.startsWith('//')) return ''
	try {
		if (new URL(path, base).origin !== base.origin) return ''
	} catch {
		return ''
	}
	return path
}
