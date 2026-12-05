// IP addresses the assistant may report. Only address-shaped text is kept, so a
// name or a note from another computer cannot ride along as an address.
const IPV4 = /^(?:25[0-5]|2[0-4]\d|1?\d?\d)(?:\.(?:25[0-5]|2[0-4]\d|1?\d?\d)){3}$/

export function cleanAddress(raw) {
	const s = String(raw ?? '').trim()
	if (IPV4.test(s)) {
		if (s === '0.0.0.0' || s.startsWith('127.')) return ''
		return s
	}
	return ipv6Address(s)
}

// A full IPv6 address. Unspecified, loopback, and link-local (fe80::/10) are left out.
function ipv6Address(raw) {
	const lower = raw.toLowerCase()
	if (lower.length > 45 || !lower.includes(':') || lower.includes('%') || (lower.match(/::/g) ?? []).length > 1) return ''
	const halves = lower.split('::')
	const parts = halves.flatMap((half) => (half ? half.split(':') : []))
	if (parts.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return ''
	if (halves.length === 1 ? parts.length !== 8 : parts.length > 7) return ''
	if (lower === '::' || lower === '::1') return ''
	const first = lower.startsWith('::') ? 0 : Number.parseInt(parts[0], 16)
	if (first >= 0xfe80 && first <= 0xfebf) return ''
	return lower
}

export function cleanAddressList(list) {
	const out = []
	for (const raw of Array.isArray(list) ? list : []) {
		const text = raw && typeof raw === 'object' ? raw.address : raw
		const address = cleanAddress(text)
		if (!address || out.includes(address)) continue
		out.push(address)
		if (out.length >= 16) break
	}
	return out
}

function cleanName(raw) {
	return String(raw ?? '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
}

// One list for the assistant. Joined computers are read only for the owner, so a member
// never receives a guest connector's address. That address fills a virtual machine that
// has not reported its own.
export function shapeFleetAddresses({server = {}, virtualMachines = [], containers = [], computers = [], owner = false} = {}) {
	const byGuest = new Map()
	const physical = []
	if (owner) {
		for (const row of Array.isArray(computers) ? computers : []) {
			const guest = typeof row?.guestOf === 'string' ? row.guestOf : ''
			if (guest) {
				if (!byGuest.has(guest)) byGuest.set(guest, cleanAddressList(row.addresses))
				continue
			}
			if (row?.containerOf) continue
			physical.push(row)
		}
	}
	const out = {
		server: {kind: 'server', name: cleanName(server.name) || 'This server', addresses: cleanAddressList(server.addresses)},
		virtualMachines: (Array.isArray(virtualMachines) ? virtualMachines : []).map((row) => {
			let addresses = cleanAddressList(row?.addresses)
			if (!addresses.length && byGuest.has(row?.id)) addresses = byGuest.get(row.id)
			return {
				kind: 'virtual machine',
				id: String(row?.id ?? ''),
				name: cleanName(row?.name),
				state: cleanName(row?.state),
				hostId: cleanName(row?.hostId) || 'server',
				addresses,
			}
		}),
		containers: (Array.isArray(containers) ? containers : []).map((row) => ({
			kind: 'container',
			name: cleanName(row?.name),
			state: cleanName(row?.state),
			hostId: cleanName(row?.hostId) || 'server',
			addresses: cleanAddressList(row?.addresses),
		})),
	}
	if (owner) {
		out.computers = physical.map((row) => ({
			kind: 'computer',
			id: String(row?.id ?? ''),
			name: cleanName(row?.name),
			online: row?.online === true,
			addresses: cleanAddressList(row?.addresses),
		}))
	}
	return out
}
