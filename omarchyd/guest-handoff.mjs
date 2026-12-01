// A guest move that arrived on an HTTP request answers as soon as its transfer
// row exists. The copy keeps running after the browser leaves that screen.
// A call with no request, such as a test, still waits until the move finishes.

export function startGate() {
	let opened = false
	let release
	let fail
	const ready = new Promise((resolve, reject) => {
		release = (value) => {
			if (opened) return
			opened = true
			resolve(value)
		}
		fail = (error) => {
			if (opened) return
			opened = true
			reject(error)
		}
	})
	// Tests do not await this. A failure before the row exists must not be unhandled.
	ready.catch(() => {})
	return {ready, release, fail}
}

export function handOff(ctx, task, ready) {
	if (!ctx?.req) return task
	task.catch((error) => {
		console.error('[omarchyd] guest move', error instanceof Error ? error.message : error)
	})
	return ready
}
