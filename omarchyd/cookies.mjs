// Session cookies for the browser. Secure only when this deployment is HTTPS.
// A browser throws away a Secure cookie that arrived over plain HTTP, which would
// break sign-in on the LAN, so that default stays without Secure.
import {fromLocalProxy} from './tls.mjs'

// Request is TLS, Touch's OMARCHY_SERVER_SECURE_COOKIES flag is set (HTTPS ends at a
// proxy), or omarchyd itself is set to HTTPS. A proxy on this machine is trusted the
// same way Touch trusts one (req.secure); a client on the LAN is not.
export function deploymentHttps(req, {env = process.env, tlsOn = false} = {}) {
	if (env?.OMARCHY_SERVER_SECURE_COOKIES === '1') return true
	if (req?.socket?.encrypted) return true
	if (tlsOn) return true
	if (!fromLocalProxy(req)) return false
	const proto = String(req?.headers?.['x-forwarded-proto'] ?? '')
		.split(',')[0]
		.trim()
		.toLowerCase()
	return proto === 'https'
}

// HttpOnly and SameSite=Strict stay as they are. Secure is added, not swapped in.
export function browserSessionCookie(value, {secure = false} = {}) {
	return `OMARCHY_BROWSER_SESSION=${value}; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}`
}

// Lax, not Strict: the cookie is for this host, and other ports on it still receive it.
export function appSessionCookie(token, {maxAge, secure = false, name = 'OMARCHY_APP_SESSION'} = {}) {
	return `${name}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`
}
