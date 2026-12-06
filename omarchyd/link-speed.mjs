// Admin link speed per machine id, in megabits. Separate from the speed the machine reports.
// A reported positive number wins. Admin megabits are used only when that report is missing.

function positiveInt(value) {
	if (typeof value !== 'number' || !Number.isInteger(value) || value <= 0) return null
	return value
}

function cleanId(id) {
	if (typeof id !== 'string') return ''
	const trimmed = id.trim()
	if (!trimmed || trimmed.length > 200) return ''
	return trimmed
}

/** Reported speed when it is a positive number, otherwise the admin's positive integer, otherwise none. */
export function linkMegabits(reported, admin) {
	if (typeof reported === 'number' && Number.isFinite(reported) && reported > 0) return reported
	const stored = positiveInt(admin)
	return stored == null ? null : stored
}

/** Next admin map. A positive integer sets that machine. Null clears it. Anything else leaves it. */
export function saveLinkSpeed(current, {machineId, megabits} = {}) {
	const next = {}
	if (current && typeof current === 'object' && !Array.isArray(current)) {
		for (const [id, speed] of Object.entries(current)) {
			const keptId = cleanId(id)
			const kept = positiveInt(speed)
			if (keptId && kept != null) next[keptId] = kept
		}
	}
	const id = cleanId(machineId)
	if (!id) return Object.keys(next).length ? next : null
	if (megabits === null) delete next[id]
	else {
		const speed = positiveInt(megabits)
		if (speed != null) next[id] = speed
	}
	return Object.keys(next).length ? next : null
}
