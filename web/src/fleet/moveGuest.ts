export type MoveHost = {
	id: string
	name: string
	grant: boolean
	/** A connector that lives inside a guest, not a computer that can run guests. */
	guest?: boolean
}

export type MoveLent = {
	id: string
	kind: 'folder' | 'usb' | 'disk'
	label: string
	path: string
	copyable: boolean
}

export type MovePreview = {
	live: {ok: boolean; reason?: string}
	offline: {ok: boolean; warnings: string[]}
	/** Set when the destination needs a connector update or Podman before the move can start. */
	setup?: {hostId: string; name: string; kind: 'connector' | 'runtime'; missing?: string[]} | null
	/** Storage this computer is lending the guest. Empty keeps today's move sheet. */
	lent?: MoveLent[]
	/** Saved folder paths on a joined computer, so cancel can confirm they are unchanged. */
	libraries?: Record<string, string>
	/** Set when the sheet has chosen what to do with lent storage. Ready comes from both computers. */
	storage?: {
		ready: boolean
		rows: {id: string; ready: boolean; bytes: number | null; freeBytes: number | null; reason: string}[]
		attachments: {id: string; path?: string; device?: string}[]
	}
	/** A new approval on the destination. The old grant does not count. */
	grants?: {id: string; label: string; detail?: string; what?: string[]}[]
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

/** Offline copies a guest that is shut down. A running one is asked to shut down first. One already shutting down is waited on. */
export function offlineShutdownPlan(mode: 'live' | 'offline', state: string | undefined): 'ready' | 'ask' | 'wait' {
	if (mode !== 'offline') return 'ready'
	if (state === 'running') return 'ask'
	if (state === 'stopping') return 'wait'
	return 'ready'
}
