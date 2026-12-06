// Watts from Intel RAPL package zones. A zone named core or dram is inside the package, so it is not added again.
// `seconds` is the time between the two counter reads. energy is microjoules.

export function packageWatts(prev, next, seconds) {
	if (!Array.isArray(prev) || !Array.isArray(next) || !(seconds > 0)) return null
	const prior = new Map()
	for (const zone of prev) {
		if (zone && typeof zone.name === 'string' && zone.name.startsWith('package-')) prior.set(zone.name, zone)
	}
	let sum = 0
	let any = false
	for (const zone of next) {
		if (!zone || typeof zone.name !== 'string' || !zone.name.startsWith('package-')) continue
		const was = prior.get(zone.name)
		if (!was) continue
		const energy = zone.energy
		const before = was.energy
		const max = zone.max
		if (!Number.isSafeInteger(energy) || !Number.isSafeInteger(before) || energy < 0 || before < 0) continue
		let delta = energy - before
		if (delta < 0) {
			if (!Number.isSafeInteger(max) || max <= before) continue
			delta = max - before + energy
		}
		if (delta < 0) continue
		const watts = delta / 1e6 / seconds
		if (!Number.isFinite(watts) || watts < 0 || watts > 1000) continue
		sum += watts
		any = true
	}
	if (!any) return null
	return Math.round(sum * 10) / 10
}
