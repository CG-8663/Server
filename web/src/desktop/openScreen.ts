import type {Machine} from '../api'

/** A joined computer's screen id is `agent-` plus that computer's connector id. */
const AGENT_SCREEN_ID = /^agent-([0-9a-f]{12})$/

export function agentScreenId(agentId: string): string {
	return `agent-${agentId}`
}

export function agentIdFromScreen(screenId: string): string | null {
	return AGENT_SCREEN_ID.exec(screenId)?.[1] ?? null
}

/** A joined computer's screen. The machines list and the details page both build it here. */
export function joinedComputerScreen(agentId: string, name: string): Machine {
	return {id: agentScreenId(agentId), name, state: 'running'}
}

export type ScreenWindow = {
	openConsole: (machineId: string, name?: string) => void
}

/**
 * This server (`desktop`) and a virtual machine.
 * A Desktop window when the desktop shell is up, and the same screen full page on a phone.
 */
export function openHostScreen(desk: ScreenWindow | null, machineId: string, onPage?: (machineId: string) => void, name?: string) {
	if (desk) {
		desk.openConsole(machineId, name)
		return
	}
	onPage?.(machineId)
}
