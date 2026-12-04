// Which address goes into a connector's install command by default. A computer joins by reaching this
// server directly, on the home network or over Tailscale: not through Cloud Connect (the server turns
// connectors away on that route) or another name that may lead somewhere else from that computer. So
// unless the page was opened on one of the server's own addresses, the home-network one is used.
export type ServerAddress = {address: string; tailscale: boolean}

const IP = /^(\d{1,3}\.){3}\d{1,3}$|^\[?[0-9a-f:]+\]?$/i

export function defaultPairHost(here: string, addresses: ServerAddress[]): string {
	const home = addresses.find((a) => !a.tailscale)?.address
	const tailnet = addresses.find((a) => a.tailscale)?.address
	const local = here === 'localhost' || here === '127.0.0.1' || here === '::1' || here === '[::1]'
	if (local) return home ?? tailnet ?? here
	if (addresses.some((a) => a.address === here) || IP.test(here) || here.endsWith('.local')) return here
	// A Tailscale name (MagicDNS): the computer is likely on the tailnet too.
	if (here.endsWith('.ts.net')) return tailnet ?? here
	return home ?? tailnet ?? here
}
