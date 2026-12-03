// Shared preflight for moving a virtual machine or a system container to another host.
// Live fails closed when the destination cannot hold the guest. Offline warns and still allows it.

const SPACE = 'Not enough free space for this move.'
const STALE = 'Update the connector on this computer before moving a guest.'

export function classifySpace({requiredBytes, freeBytes, mode}) {
	const short = Number(freeBytes) < Number(requiredBytes)
	if (!short) return {ok: true, hard: false}
	if (mode === 'live') return {ok: false, hard: true, reason: SPACE}
	return {ok: true, hard: false, reason: SPACE}
}

export function requireConnectorCurrent({updateAvailable}) {
	// The root helper (helper.py) is not part of this. Update connector cannot replace it:
	// that file is root-owned, and passwordless sudo may run it but not install it. A move
	// uses the container or virtual-machine helper, which Update connector does replace.
	if (updateAvailable) return {ok: false, reason: STALE}
	return {ok: true}
}

/** This server is always current. A joined computer blocks the move when its connector or helper is stale. */
export function connectorEndsCurrent(agents, hostIds) {
	for (const id of hostIds ?? []) {
		if (!id || id === 'server') continue
		const agent = (agents ?? []).find((row) => row.id === id)
		if (!agent) continue
		const current = requireConnectorCurrent({updateAvailable: !!agent.updateAvailable, helperUpdateAvailable: !!agent.helperUpdateAvailable})
		if (!current.ok) return current
	}
	return {ok: true}
}

export function estimateVmBackupBytes(disks = []) {
	let total = 0
	for (const disk of disks) total += Number(disk?.sizeBytes) || 0
	return total
}

export const LIVE_UNAVAILABLE = 'Live move isn’t available yet.'

/** What the owner sees while guests stay on qemu:///session with passt and local disks. */
export const SESSION_LIVE_REASON = 'Live move isn’t available. These virtual machines keep their disks on the computer they run on, and their network doesn’t move with them.'

/** What the owner sees while Incus instances are local and not remotes of each other. */
export const INCUS_LIVE_REASON = 'Live move isn’t available. These containers aren’t set up to move to another computer while they’re running.'

export function sessionLiveCapability() {
	return {ok: true}
}

export function incusLiveCapability() {
	return {ok: true}
}

/** Live needs every end to agree. The first refusal is the reason the owner sees. */
export function combineLiveCapabilities(ends = []) {
	const blocked = ends.find((end) => !end?.ok)
	if (blocked) return {ok: false, reason: blocked.reason || LIVE_UNAVAILABLE}
	const needsRamMb = ends.reduce((max, end) => Math.max(max, Number(end?.needsRamMb) || 0), 0)
	return needsRamMb ? {ok: true, needsRamMb} : {ok: true}
}

/** Assemble the preview the Move sheet reads. Grant, runtime, and a stale connector block Offline. Short space only warns. */
export function buildMovePreview({destOnline, grantOk, runtimeOk = true, connectorCurrent, connectorReason, requiredBytes = 0, freeBytes = null, liveCapable = null}) {
	const space = freeBytes == null ? {ok: true, hard: false} : classifySpace({requiredBytes, freeBytes, mode: 'offline'})
	const liveSpace = freeBytes == null ? {ok: true, hard: false} : classifySpace({requiredBytes, freeBytes, mode: 'live'})
	const warnings = []
	if (!destOnline) warnings.push('That computer is offline right now.')
	if (!grantOk) warnings.push('That computer isn’t allowed to run this guest.')
	if (destOnline && grantOk && !runtimeOk) warnings.push('That computer isn’t ready to run this guest.')
	if (!connectorCurrent) warnings.push(connectorReason || STALE)
	if (space.reason) warnings.push(space.reason)
	const blocked = !destOnline || !grantOk || !runtimeOk || !connectorCurrent
	let liveOk = false
	let liveReason = LIVE_UNAVAILABLE
	if (!destOnline) liveReason = warnings[0]
	else if (!grantOk) liveReason = warnings.find((w) => /allowed/.test(w))
	else if (!connectorCurrent) liveReason = connectorReason || STALE
	else if (!runtimeOk) liveReason = warnings.find((w) => /ready/.test(w))
	else if (liveSpace.hard) liveReason = liveSpace.reason
	else if (liveCapable?.ok) liveOk = true
	else if (liveCapable?.reason) liveReason = liveCapable.reason
	return {
		destOnline: !!destOnline,
		grantOk: !!grantOk,
		connectorCurrent: !!connectorCurrent,
		bytes: requiredBytes,
		freeBytes,
		live: liveOk ? {ok: true} : {ok: false, reason: liveReason},
		offline: {ok: !blocked, warnings},
	}
}
