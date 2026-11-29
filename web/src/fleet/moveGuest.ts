export type MoveHost = {
	id: string
	name: string
	grant: boolean
	/** A connector that lives inside a guest, not a computer that can run guests. */
	guest?: boolean
}

export type MovePreview = {
	live: {ok: boolean; reason?: string}
	offline: {ok: boolean; warnings: string[]}
}

/** Computers that can take this guest. The one it is already on is left out. */
export function moveDestinations(hosts: readonly MoveHost[], currentHostId: string): MoveHost[] {
	return hosts.filter((host) => host.id !== currentHostId && host.grant && !host.guest)
}

/** Live is the default only when the preview says both computers can do it. */
export function initialMoveMode(liveOk: boolean): 'live' | 'offline' {
	return liveOk ? 'live' : 'offline'
}

export function canStartMove(mode: 'live' | 'offline', preview: MovePreview | null): boolean {
	if (!preview) return false
	if (mode === 'live') return preview.live.ok
	return preview.offline.ok
}
