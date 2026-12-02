// Which machines belong on each Orchestrator tab. The screen renders this. It does not decide it.

export type OrchKind = 'server' | 'computer' | 'guest' | 'container'
export type OrchTab = 'terminals' | 'connector' | 'os' | 'backup' | 'snapshot' | 'move'

export const ORCHESTRATOR_TABS: readonly {id: OrchTab; label: string}[] = [
	{id: 'terminals', label: 'Terminals'},
	{id: 'connector', label: 'Connector updates'},
	{id: 'os', label: 'OS updates'},
	{id: 'backup', label: 'Backup'},
	{id: 'snapshot', label: 'Snapshot'},
	{id: 'move', label: 'Move to'},
]

export type OrchFacts = {
	kind: OrchKind
	/** This signed-in user can open a shell on this server. */
	serverShell?: boolean
	/** A computer or virtual machine whose connector granted a terminal, or a container that can open one. */
	terminal?: boolean
	hasConnector?: boolean
	/** A Linux guest or container that can take a connector and does not have one. */
	canInstallConnector?: boolean
	/** The connector offers an operating-system update. */
	osUpdate?: boolean
	canBackup?: boolean
	canSnapshot?: boolean
	canMove?: boolean
}

export function onOrchestratorTab(tab: OrchTab, facts: OrchFacts): boolean {
	if (tab === 'terminals') {
		if (facts.kind === 'server') return !!facts.serverShell
		return !!facts.terminal
	}
	if (tab === 'connector') return facts.kind !== 'server' && (!!facts.hasConnector || !!facts.canInstallConnector)
	if (tab === 'os') return !!facts.osUpdate
	if (tab === 'backup') return !!facts.canBackup
	if (tab === 'snapshot') return !!facts.canSnapshot
	return !!facts.canMove
}
