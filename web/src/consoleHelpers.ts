export const BTN = {left: 1, middle: 2, right: 4, wheelUp: 8, wheelDown: 16, wheelLeft: 32, wheelRight: 64}

export type DisconnectAction = 'ignore' | 'superseded' | 'reconnect'

// Decide what the console should do when noVNC fires a disconnect event.
export function consoleDisconnectAction({disposed, superseded}: {disposed: boolean; superseded: boolean; clean?: boolean}): DisconnectAction {
	if (disposed) return 'ignore'
	if (superseded) return 'superseded'
	return 'reconnect'
}

/** Why a screen never appeared: what the server or computer said, or a plain fallback. */
export function consoleFailureMessage(reason: string): string {
	const said = reason.trim()
	return said || 'The screen didn’t come up. The computer may be asleep, signed out of its desktop, or its screen sharing isn’t running.'
}

export type DesktopLimit = {id: string; text: string}

// What a connected desktop cannot do, and the short reason. A full picture with a pointer has none.
const DESKTOP_LIMITS: Record<string, string> = {
	software: 'Mouse and keyboard aren’t available. The screen is copied on the CPU because the usual screen sharing program isn’t running.',
	portal: 'Mouse and keyboard aren’t available. This desktop can only share a picture, and someone at the computer has to allow it.',
	macos: 'Mouse and keyboard aren’t available, and only the main display is shown.',
	'cpu-encode': 'Hardware encoding isn’t available, so the picture is encoded on the CPU.',
	'screen-sharing': 'Desktop audio isn’t on this connection. The graphics stream stopped, so this is screen sharing.',
}

export function desktopOperationNotice(input: {capture?: string | null; encoder?: string | null; handoff?: boolean}): DesktopLimit | null {
	const capture = input.capture || ''
	if (capture === 'software' || capture === 'portal' || capture === 'macos') return {id: capture, text: DESKTOP_LIMITS[capture]}
	if (input.handoff) return {id: 'screen-sharing', text: DESKTOP_LIMITS['screen-sharing']}
	if (input.encoder === 'libx264') return {id: 'cpu-encode', text: DESKTOP_LIMITS['cpu-encode']}
	return null
}

export type SeatCapture = 'direct' | 'vnc'

// This server's Hyprland can draw with the GPU first. Everything else, including a virtual
// machine, is one screen-sharing socket; the computer chooses the program behind it.
export function seatCaptureOrder(input: {machineId: string; webCodecs: boolean; hyprlandAvailable: boolean}): SeatCapture[] {
	if (input.machineId === 'desktop' && input.webCodecs && input.hyprlandAvailable) return ['direct', 'vnc']
	return ['vnc']
}

export type ViewerNext = {action: 'reconnect'} | {action: 'switch'; to: SeatCapture} | {action: 'error'}

// What to do when the picture's current program stops.
// A close with no reason after a picture is a dropped connection: open the same program again.
// A direct GPU failure moves forward to screen sharing. Screen sharing reconnects so the computer
// can start its next program. A 1011 that never showed a picture means that chain already finished.
export function nextViewerAction(input: {
	order: SeatCapture[]
	current: SeatCapture
	failed: SeatCapture[]
	everShown: boolean
	shown: boolean
	closeReason: string
	closeCode?: number
	failedStarts: number
}): ViewerNext {
	const reason = input.closeReason.trim()
	const pictured = input.shown || input.everShown
	const next = input.order.find((kind, index) => index > input.order.indexOf(input.current) && !input.failed.includes(kind))
	if (input.current === 'direct') {
		if (pictured && reason === '') return {action: 'reconnect'}
		return next ? {action: 'switch', to: next} : {action: 'error'}
	}
	if (!input.shown && input.closeCode === 1011) return {action: 'error'}
	if (!pictured && reason === '' && input.failedStarts >= 3) return {action: 'error'}
	return {action: 'reconnect'}
}

// Map browser wheel deltas to VNC mouse wheel button masks.
export function wheelButtons(deltaX: number, deltaY: number): number[] {
	const out: number[] = []
	if (deltaY > 0) out.push(BTN.wheelDown)
	else if (deltaY < 0) out.push(BTN.wheelUp)
	if (deltaX > 0) out.push(BTN.wheelRight)
	else if (deltaX < 0) out.push(BTN.wheelLeft)
	return out
}

export type LocalDateLike = Pick<Date, 'getFullYear' | 'getMonth' | 'getDate' | 'getHours' | 'getMinutes' | 'getSeconds'>

// Build a screenshot filename keeping Unicode letters and using local wall-clock time.
export function screenshotFilename(name: string, now: LocalDateLike = new Date()): string {
	const base = name.normalize('NFC').replace(/[^\p{L}\p{N}\p{M}._-]+/gu, '-').replace(/^[-.]+|[-.]+$/g, '') || 'desktop'
	const pad = (n: number) => String(n).padStart(2, '0')
	const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}-${pad(now.getHours())}-${pad(now.getMinutes())}-${pad(now.getSeconds())}`
	return `${base}-${stamp}.png`
}

export type ConsoleWheelEvent = {
	ctrlKey: boolean
	clientX: number
	clientY: number
	deltaX: number
	deltaY: number
	preventDefault: () => void
}

// Handle wheel zoom and scroll events in the console touch layer.
export function handleConsoleWheel(
	e: ConsoleWheelEvent,
	opts: {
		connected: boolean
		onZoom: (deltaY: number, p: {x: number; y: number}) => void
		onScroll: (buttons: number[], p: {x: number; y: number}) => void
	},
) {
	const p = {x: e.clientX, y: e.clientY}
	if (e.ctrlKey) {
		e.preventDefault()
		if (opts.connected) opts.onZoom(e.deltaY, p)
		return
	}
	if (!opts.connected) return
	const buttons = wheelButtons(e.deltaX, e.deltaY)
	if (!buttons.length) return
	e.preventDefault()
	opts.onScroll(buttons, p)
}

// Register a native wheel listener with passive: false so preventDefault works.
export function bindConsoleWheel(
	el: Pick<HTMLElement, 'addEventListener' | 'removeEventListener'>,
	onWheel: (e: WheelEvent) => void,
) {
	el.addEventListener('wheel', onWheel, {passive: false})
	return () => el.removeEventListener('wheel', onWheel)
}

export type ConsoleScale = 'fit' | 'actual' | 'remote'

// Saved Resize VM stays selected until we know the machine cannot resize. Then the picture is fitted.
export function effectiveConsoleScale(saved: ConsoleScale, canResize: boolean | null): ConsoleScale {
	if (saved === 'remote' && canResize === false) return 'fit'
	return saved
}

// Phones: when only the height of the screen area changed (the on-screen keyboard or the address bar
// coming or going) and noVNC rescaled the picture from `before` to `after`, the zoom to multiply by so
// the picture stays the size it was on screen (no shrinking into black bars). null: refit as usual.
export function keepSizeZoom(widthBefore: number, widthAfter: number, before: number | undefined, after: number | undefined): number | null {
	if (Math.abs(widthAfter - widthBefore) >= 1) return null
	if (!before || !after || !Number.isFinite(before) || !Number.isFinite(after)) return null
	if (Math.abs(after - before) <= 0.001) return null
	return before / after
}

// Phone typing: an input event mid-IME is not committed text. compositionend is.
export function shouldSendConsoleInput(event: {type: 'input' | 'compositionend'; isComposing: boolean}): boolean {
	if (event.type === 'compositionend') return true
	return !event.isComposing
}

// Read the current framebuffer size and whether the remote desktop supports resizing.
export function readConsoleMetrics(rfb: {_fbWidth?: number; _fbHeight?: number; _supportsSetDesktopSize?: boolean} | null | undefined) {
	const res = rfb?._fbWidth && rfb?._fbHeight ? {w: rfb._fbWidth, h: rfb._fbHeight} : null
	return {res, canResize: !!rfb?._supportsSetDesktopSize}
}

export type Pt = {x: number; y: number}
export type Rect = {left: number; top: number; right: number; bottom: number; width: number; height: number}
export type Size = {w: number; h: number}

// Convert a screen coordinate to a framebuffer pixel, returning null outside the picture unless clamp is set.
export function pointToFb(p: Pt, rect: Rect | null, fb: Size | null, {clamp = true}: {clamp?: boolean} = {}): Pt | null {
	if (!fb || !rect || !rect.width || !rect.height) return null
	if (!clamp && (p.x < rect.left || p.x > rect.right || p.y < rect.top || p.y > rect.bottom)) return null
	return {
		x: Math.round(Math.min(fb.w - 1, Math.max(0, ((p.x - rect.left) / rect.width) * fb.w))),
		y: Math.round(Math.min(fb.h - 1, Math.max(0, ((p.y - rect.top) / rect.height) * fb.h))),
	}
}

export type SuperKey = 'meta' | 'altright' | 'ctrlright'

// Resolve the Super key setting without hijacking Right Alt / AltGr by default.
export function resolveSuperKey(stored: string | null | undefined): SuperKey {
	return stored === 'altright' || stored === 'ctrlright' || stored === 'meta' ? stored : 'meta'
}

export type TouchReleaseInput = {
	cancelled: boolean
	mode: 'touch' | 'mouse'
	kind: 'none' | 'one' | 'two' | 'mouse'
	wasCount: number
	remaining: number
	moved: boolean
	held: boolean
	dragging: boolean
	quick: boolean
	maxPointers: number
}

export type TouchReleaseOutcome =
	| {action: 'none'}
	| {action: 'release-drag'}
	| {action: 'click'; target: 'start' | 'cursor' | 'mid'; button: number; haptic: number; updateLastTap: boolean}

// Decide what a touch release or pointercancel should do at the end of a gesture.
export function touchReleaseAction(input: TouchReleaseInput): TouchReleaseOutcome {
	if (input.kind === 'one' && input.wasCount === 1) {
		if (input.dragging) return {action: 'release-drag'}
		if (!input.cancelled && !input.moved) {
			if (input.mode === 'touch') return {action: 'click', target: 'start', button: input.held ? BTN.right : BTN.left, haptic: 5, updateLastTap: false}
			if (input.quick) return {action: 'click', target: 'cursor', button: BTN.left, haptic: 5, updateLastTap: true}
		}
		return {action: 'none'}
	}
	if (input.kind === 'two' && input.remaining === 0 && !input.cancelled && !input.moved && input.quick) {
		return {action: 'click', target: 'mid', button: input.maxPointers >= 3 ? BTN.middle : BTN.right, haptic: 10, updateLastTap: false}
	}
	return {action: 'none'}
}

export type TwoFingerType = 'undecided' | 'pinch' | 'scroll'

// A phone pinch often slides a little before the fingers spread. Locking that slide into
// "scroll" for the rest of the gesture is why zoom seems to stop. A later spread can still
// become a pinch. The baseline is taken again (rebase) so the picture does not jump.
const PINCH_START = 0.08
const SCROLL_TRAVEL = 24
const PINCH_PROMOTE = 0.12

export function nextTwoFingerGesture(
	type: TwoFingerType,
	startDist: number,
	startMid: Pt,
	dist: number,
	mid: Pt,
	scrollDist: number,
): {type: TwoFingerType; rebase: boolean} {
	if (type === 'pinch') return {type: 'pinch', rebase: false}
	const base = type === 'scroll' ? scrollDist : startDist
	const ratio = dist / Math.max(1, base)
	if (type === 'undecided') {
		if (Math.abs(ratio - 1) > PINCH_START) return {type: 'pinch', rebase: false}
		if (Math.hypot(mid.x - startMid.x, mid.y - startMid.y) > SCROLL_TRAVEL) return {type: 'scroll', rebase: false}
		return {type: 'undecided', rebase: false}
	}
	if (Math.abs(ratio - 1) > PINCH_PROMOTE) return {type: 'pinch', rebase: true}
	return {type: 'scroll', rebase: false}
}

// Touch.identifier and PointerEvent.pointerId usually match. When they do, drop ids the
// screen is no longer touching. When they don't, only drop extras by age: wiping the
// whole gesture would cancel a live pinch.
export function reconcilePointerIds(trackedOldestFirst: number[], liveTouchIds: number[]): number[] | null {
	if (liveTouchIds.length === 0) return trackedOldestFirst.length === 0 ? null : []
	const live = new Set(liveTouchIds)
	const tracked = new Set(trackedOldestFirst)
	const idsMatch = trackedOldestFirst.every((id) => live.has(id)) || liveTouchIds.every((id) => tracked.has(id))
	if (idsMatch) {
		const kept = trackedOldestFirst.filter((id) => live.has(id))
		return kept.length === trackedOldestFirst.length ? null : kept
	}
	if (trackedOldestFirst.length <= liveTouchIds.length) return null
	return trackedOldestFirst.slice(trackedOldestFirst.length - liveTouchIds.length)
}

// A new primary pointer while older ids are still tracked means those older touches
// never sent pointerup (iOS drops them after capture, the keyboard, or an app switch).
export function stalePointersOnPrimary(isPrimary: boolean, tracked: number): boolean {
	return isPrimary && tracked > 0
}

// Fit at 1. Past that, keep the picture inside the view: x and y are translations of a
// scale about the top-left, so both stay <= 0 and >= size * (1 - z).
export function clampZoom(z: number, x: number, y: number, width: number, height: number, min = 1, max = 5) {
	const zz = Math.min(max, Math.max(min, z))
	if (zz <= 1 || width <= 0 || height <= 0) return {z: 1, x: 0, y: 0}
	return {
		z: zz,
		x: Math.min(0, Math.max(width * (1 - zz), x)),
		y: Math.min(0, Math.max(height * (1 - zz), y)),
	}
}

export type PasteKeyStep = {keysym: number; code: string; down: boolean}

// Build the V keystroke sequence for delayed clipboard paste, ensuring Ctrl/Shift are held if already released.
export function pasteKeySequence({
	meta,
	shift = false,
	ctrlHeld,
	shiftHeld = false,
}: {
	meta: boolean
	shift?: boolean
	ctrlHeld: boolean
	shiftHeld?: boolean
}): {releaseSuper: boolean; keys: PasteKeyStep[]} {
	const needCtrl = meta || !ctrlHeld
	const needShift = shift && !shiftHeld
	const keys: PasteKeyStep[] = []
	if (needCtrl) keys.push({keysym: 0xffe3, code: 'ControlLeft', down: true})
	if (needShift) keys.push({keysym: 0xffe1, code: 'ShiftLeft', down: true})
	const vSym = shift ? 0x56 : 0x76
	keys.push({keysym: vSym, code: 'KeyV', down: true})
	keys.push({keysym: vSym, code: 'KeyV', down: false})
	if (needShift) keys.push({keysym: 0xffe1, code: 'ShiftLeft', down: false})
	if (needCtrl) keys.push({keysym: 0xffe3, code: 'ControlLeft', down: false})
	return {releaseSuper: meta, keys}
}

// Characters a US keyboard types with Shift. The keysym is the character itself; Shift is
// what makes QEMU's keyboard produce it instead of the unshifted key.
const NEEDS_SHIFT = /^[A-Z~!@#$%^&*()_+{}|:"<>?]$/
export const PASTE_SHIFT = 0xffe1
export const PASTE_ENTER = 0xff0d
export const PASTE_TAB = 0xff09

export function keysymOfChar(ch: string): number {
	const cp = ch.codePointAt(0) ?? 0
	return cp < 0x100 ? cp : (0x01000000 | cp)
}

// One typed character as key down then key up, with Shift around it when the character needs it.
export function charKeySteps(ch: string, shiftHeld = false): {keysym: number; down: boolean}[] {
	const keysym = ch === '\n' ? PASTE_ENTER : ch === '\t' ? PASTE_TAB : keysymOfChar(ch)
	const shift = !shiftHeld && ch !== '\n' && ch !== '\t' && NEEDS_SHIFT.test(ch)
	const steps: {keysym: number; down: boolean}[] = []
	if (shift) steps.push({keysym: PASTE_SHIFT, down: true})
	steps.push({keysym, down: true}, {keysym, down: false})
	if (shift) steps.push({keysym: PASTE_SHIFT, down: false})
	return steps
}

// Gap between key events of a paste. QEMU's keyboard queue is 16 bytes and it does not
// let the guest run while it drains one burst. The guest terminal pauses when the cursor
// reaches the right edge, the queue drops the next key-up, and that character repeats.
export const PASTE_STEP_MS = 20

// Every key-down and key-up of a paste, in order. The sender must wait PASTE_STEP_MS
// between steps so each key-up lands before the next character.
export function pasteKeySteps(text: string): {keysym: number; down: boolean}[] {
	const steps: {keysym: number; down: boolean}[] = []
	for (const ch of text.replace(/\r\n?/g, '\n')) steps.push(...charKeySteps(ch))
	return steps
}

// Map DOM mouse button numbers (0..2) to VNC button masks; ignore extra buttons like Back/Forward.
export function mouseButtonFromEvent(button: number): number | null {
	if (button === 0) return BTN.left
	if (button === 1) return BTN.middle
	if (button === 2) return BTN.right
	return null
}
