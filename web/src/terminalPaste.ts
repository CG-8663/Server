// A clipboard paste must be taken once. xterm clears its hidden field but does not cancel the
// paste, so the browser inserts the text there anyway and then keeps delivering the last character.
// An empty or missing clipboard is cancelled too: some phones fire paste on focus with no text,
// and leaving that event alone still inserts a character and then repeats it.
// Insert clipboard text in place of the selection, keeping whatever sits after the caret.
export function pasteInto(value: string, start: number, end: number, text: string): string {
	const len = value.length
	const bound = (n: number) => (Number.isFinite(n) ? Math.max(0, Math.min(len, n)) : len)
	const from = Math.min(bound(start), bound(end))
	const to = Math.max(bound(start), bound(end))
	return value.slice(0, from) + text + value.slice(to)
}

export function terminalPasteDecision(clipboardText: string | null): {prevent: boolean; text: string} {
	if (clipboardText == null || clipboardText === '') return {prevent: true, text: ''}
	return {prevent: true, text: clipboardText}
}

// MODC's clipboard: what tmux last stored (OSC 52, or a copy from another terminal tab).
export type SessionClip = {text: string} | null

// Which clipboard a copy or paste means. Ctrl+Shift picks MODC. Cmd+Shift is left to the
// browser: Chrome opens the developer console on Cmd+Shift+C. Without Shift, the computer
// the browser is on (the Mac, when that is where the page is open).
export type ClipTarget = 'local' | 'modc'

export function terminalClipTarget(e: {key: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean}): ClipTarget | null {
	if (e.altKey) return null
	const k = e.key.toLowerCase()
	if (k !== 'c' && k !== 'v') return null
	if (e.metaKey && e.shiftKey) return null
	if (e.ctrlKey && e.shiftKey) return 'modc'
	if (!e.ctrlKey && !e.metaKey) return null
	return 'local'
}

// ⌘C (no Shift) must not be cancelled. The browser then fires `copy`, and the terminal puts the
// selection on this computer's clipboard. That works on http://. preventDefault skips that event,
// and this computer's clipboard stays as it was. Ctrl+C does not fire `copy` on a Mac.
export function terminalLocalCopyUsesBrowser(e: {metaKey?: boolean; ctrlKey?: boolean; shiftKey?: boolean; altKey?: boolean}): boolean {
	return !!e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey
}

// `local` is the browser clipboard. `modc` is the tmux paste buffer, shared by every terminal tab.
export function terminalPasteText(browserText: string | null, session: SessionClip, source: ClipTarget = 'local'): string {
	if (source === 'modc') return session?.text ?? ''
	return browserText ?? ''
}

function bytesToBase64(bytes: Uint8Array): string {
	let bin = ''
	for (const b of bytes) bin += String.fromCharCode(b)
	return btoa(bin)
}

function base64ToText(payload: string): string {
	const clean = payload.replace(/\s/g, '')
	if (clean === '') return ''
	if (!/^[A-Za-z0-9+/]+={0,2}$/.test(clean)) throw new Error('bad base64')
	const bin = atob(clean)
	const bytes = new Uint8Array(bin.length)
	for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i)
	return new TextDecoder().decode(bytes)
}

// OSC 52 payload after the "52;" (for example "c;aGVsbG8=" or "c;?").
export function osc52Action(data: string): {type: 'set'; text: string} | {type: 'query'} | null {
	const semi = data.indexOf(';')
	if (semi <= 0) return null
	const targets = data.slice(0, semi)
	if (!/^[cps01234567]+$/.test(targets)) return null
	const payload = data.slice(semi + 1)
	if (payload === '?') return {type: 'query'}
	try {
		return {type: 'set', text: base64ToText(payload)}
	} catch {
		return null
	}
}

// Reply a terminal sends when a program asks for the clipboard (OSC 52 query).
export function osc52Reply(text: string): string {
	return `\x1b]52;c;${bytesToBase64(new TextEncoder().encode(text))}\x07`
}

// What a terminal sends back on its own when the screen asks: device attributes (ESC[?…c, ESC[>…c),
// cursor position and status (ESC[…R, ESC[0n), mode reports (ESC[?…$y), its name (DCS >|…), and
// colour answers (OSC 4/10/11/12 …rgb:…). Never something a person types.
const REPLY = [
	/^\x1b\[\??[\d;]*c$/,
	/^\x1b\[>[\d;]*c$/,
	/^\x1b\[\d+;\d+R$/,
	/^\x1b\[\d*n$/,
	/^\x1b\[\?[\d;]*\$y$/,
	/^\x1bP[!>]\|[^\x1b]*\x1b\\$/,
	/^\x1b\](?:4;\d+|1[0-2]);rgb:[0-9a-fA-F/]+(?:\x07|\x1b\\)$/,
]
const ANY_REPLY = new RegExp(`(?:${REPLY.map((r) => r.source.replace(/^\^|\$$/g, '')).join('|')})`, 'g')
// One answer, or several arriving together (the terminal can answer a burst of questions at once).
export function isTerminalReply(data: string): boolean {
	if (!data || data[0] !== '\x1b') return false
	if (REPLY.some((r) => r.test(data))) return true
	return data.replace(ANY_REPLY, '') === ''
}

// The terminal's text as lines a person can select on a phone: history and screen, with lines the
// terminal only wrapped because they were too long joined back together, and the empty rows below the
// last output dropped. `row` (a buffer row, e.g. the one under a finger) maps to its line here.
export type BufferRow = {text: string; wrapped: boolean}
export function selectableLines(rows: BufferRow[], row = rows.length - 1): {lines: string[]; at: number} {
	const lines: string[] = []
	let at = 0
	rows.forEach((r, i) => {
		if (r.wrapped && lines.length) lines[lines.length - 1] += r.text
		else lines.push(r.text)
		if (i === row) at = lines.length - 1
	})
	while (lines.length > 1 && lines[lines.length - 1].trim() === '') lines.pop()
	return {lines: lines.map((l) => l.replace(/\s+$/, '')), at: Math.min(at, Math.max(0, lines.length - 1))}
}
