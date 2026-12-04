// Sandbox and permission policy for an iframe that loads an installed app.
// The address comes from appUrl, or from the app relay: another port or host, so the
// frame is normally cross-origin and allow-same-origin keeps that port's own cookies.
// allow-scripts together with allow-same-origin is unsafe when the frame is same-origin
// (the page could remove the sandbox), so that case still gets scripts, forms, popups,
// and downloads, but not allow-same-origin. Top-level navigation stays blocked.
// Compare origins the way appUrl builds them (new URL): https://host:443 is the page's origin.

const APP_FRAME_ALLOW = 'clipboard-read; clipboard-write; fullscreen; camera; microphone; display-capture'
const APP_FRAME_SANDBOX = 'allow-scripts allow-forms allow-popups allow-downloads'

export function appFramePolicy(frameUrl: string, pageUrl: string): {sandbox: string; allow: string} {
	const same = frameSameOrigin(frameUrl, pageUrl)
	return {
		sandbox: same ? APP_FRAME_SANDBOX : `${APP_FRAME_SANDBOX} allow-same-origin`,
		allow: APP_FRAME_ALLOW,
	}
}

function frameSameOrigin(frameUrl: string, pageUrl: string): boolean {
	try {
		const page = new URL(pageUrl)
		return new URL(frameUrl, page).origin === page.origin
	} catch {
		// Unparseable: do not grant both allow-scripts and allow-same-origin.
		return true
	}
}
