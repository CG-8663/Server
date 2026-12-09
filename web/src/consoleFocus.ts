// Focus the console on the connect that opened it. A later reconnect focuses only
// when the user is already in that window, so a background reconnect cannot steal
// the keyboard from another window.
export function consoleShouldTakeFocus(opts: {
	firstConnect: boolean
	activeElement: Node | null
	windowEl: {contains: (node: Node) => boolean} | null
}): boolean {
	if (opts.firstConnect) return true
	if (!opts.windowEl || !opts.activeElement) return false
	return opts.windowEl.contains(opts.activeElement)
}

// Mobile layout on a laptop or desktop still has a hardware keyboard, and no
// on-screen keyboard to open. Clicking the picture focuses noVNC so those keys
// reach the machine. A phone keeps the on-screen keyboard: a touch or a pen
// must not steal focus from it.
export function consoleFocusesHardwareKeyboard(opts: {
	embedded: boolean
	pointerType: string
	hardwarePointer: boolean
	keyboardOpen: boolean
}): boolean {
	// A mouse click still focuses the picture. A pen or a finger would close the keyboard.
	if (opts.keyboardOpen && opts.pointerType !== 'mouse') return false
	if (opts.pointerType === 'mouse' || opts.pointerType === 'pen') return opts.embedded || opts.hardwarePointer
	return opts.hardwarePointer
}
