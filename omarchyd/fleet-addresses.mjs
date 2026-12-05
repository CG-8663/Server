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

// Eight hextets, with "::" filled in. Null when the text is not one IPv6 address.
function ipv6Groups(lower) {
	if ((lower.match(/::/g) ?? []).length > 1) return null
	const halves = lower.split('::')
	const read = (half) => (half ? half.split(':') : [])
	let text
	if (halves.length === 1) {
		text = read(halves[0])
		if (text.length !== 8) return null
	} else {
		const head = read(halves[0])
		const tail = read(halves[1])
		if (head.length + tail.length > 7) return null
		text = [...head, ...Array(8 - head.length - tail.length).fill('0'), ...tail]
	}
	if (text.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null
	return text.map((group) => Number.parseInt(group, 16))
}

// A full IPv6 address. Unspecified, loopback, and link-local (fe80::/10) are left out,
// including every other way of writing them.
function ipv6Address(raw) {
	const lower = raw.toLowerCase()
	if (lower.length > 45 || !lower.includes(':') || lower.includes('%')) return ''
	const groups = ipv6Groups(lower)
	if (!groups) return ''
	if (groups.every((n) => n === 0)) return ''
	if (groups[7] === 1 && groups.slice(0, 7).every((n) => n === 0)) return ''
	const first = groups[0]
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
