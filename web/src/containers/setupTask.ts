// A joined computer's Incus setup. The page counts sudo's password prompts in the task output and
// sends the password only then, as one line, into that task's terminal.

// Colour and cursor codes, and OSC markers (newer sudo and systemd print \e]3008;start=…\e\\ around a session).
const ANSI = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|\u001b\[[0-?]*[ -/]*[@-~]/g
const SUDO_PROMPT = /(?:\[sudo\] password for \S+:[ \t]*|Password:[ \t]*)(?=\r|\n|$)/gi

export function sudoPromptCount(text: string): number {
	const clean = String(text ?? '').replace(ANSI, '')
	return [...clean.matchAll(SUDO_PROMPT)].length
}

/** True when the task's latest output is sudo waiting for a password. */
export function sudoPromptWaiting(text: string): boolean {
	const clean = String(text ?? '')
		.replace(ANSI, '')
		.replace(/[\r\n]+$/g, '')
	return /(?:\[sudo\] password for \S+:[ \t]*|Password:[ \t]*)$/i.test(clean)
}

/** Keep the task's output readable. A carriage return redraws the current line; CR LF is a new line. */
export function appendTaskOutput(prev: string, chunk: string): string {
	const clean = String(chunk ?? '').replace(ANSI, '')
	let out = prev
	let cr = false
	const redraw = () => {
		const nl = out.lastIndexOf('\n')
		out = out.slice(0, nl + 1)
	}
	for (const ch of clean) {
		if (ch === '\r') {
			cr = true
			continue
		}
		if (cr) {
			cr = false
			if (ch !== '\n') redraw()
		}
		if (ch === '\n' || ch === '\t' || ch >= ' ') out += ch
	}
	if (cr) redraw()
	return out.length > 16000 ? out.slice(out.length - 16000) : out
}

export function containerSetupUrl(agentId: string): string {
	if (!/^[0-9a-f]{12}$/.test(agentId)) return ''
	return `/api/terminal?${new URLSearchParams({agentId, setup: '1', cols: '80', rows: '24'})}`
}

const TASKS = new Set(['update', 'screen-share', 'permissions', 'connector', 'app-runtime'])

/** The socket for one named task on a joined computer. An unknown task is not a shell. */
export function connectorTaskUrl(agentId: string, task: string): string {
	if (!/^[0-9a-f]{12}$/.test(agentId) || !TASKS.has(task)) return ''
	return `/api/terminal?${new URLSearchParams({agentId, task, cols: '80', rows: '24'})}`
}

/** Podman on this server. The same password prompt, with no computer id and no shell command. */
export function serverRuntimeTaskUrl(): string {
	return `/api/terminal?${new URLSearchParams({task: 'app-runtime', cols: '80', rows: '24'})}`
}
