// Talk to a running guest through virsh qemu-agent-command. `run` is the transport
// so tests and a later swarm caller can swap it without this module knowing about machines.

const LIBVIRT = 'qemu:///session'

function decodeOutput(value) {
	if (!value) return ''
	return Buffer.from(value, 'base64').toString('utf8')
}

export function createQemuAgent({run, domain}) {
	async function agentCommand(payload) {
		const json = JSON.stringify(payload)
		const stdout = await run('virsh', ['-c', LIBVIRT, 'qemu-agent-command', domain, json])
		const text = String(stdout ?? '').trim()
		if (!text) return {}
		return JSON.parse(text)
	}

	return {
		async ping() {
			await agentCommand({execute: 'guest-ping'})
		},
		async interfaces() {
			const reply = await agentCommand({execute: 'guest-network-get-interfaces'})
			return Array.isArray(reply.return) ? reply.return : []
		},
		async routes() {
			const reply = await agentCommand({execute: 'guest-network-get-route'})
			return Array.isArray(reply.return) ? reply.return : []
		},
		async exec({path, args, input, capture} = {}) {
			const ga = {path}
			if (args !== undefined) ga.arg = args
			if (capture !== false) ga['capture-output'] = true
			if (typeof input === 'string') ga['input-data'] = Buffer.from(input, 'utf8').toString('base64')
			const reply = await agentCommand({execute: 'guest-exec', arguments: ga})
			return {pid: reply.return.pid}
		},
		/** Read a file inside the guest in pieces, handing each to onChunk. Returns the byte count. */
		async readFile(path, onChunk, {chunk = 3 * 1024 * 1024, maxBytes = 1024 * 1024 * 1024} = {}) {
			const opened = await agentCommand({execute: 'guest-file-open', arguments: {path, mode: 'r'}})
			const handle = opened.return
			if (!Number.isInteger(handle)) throw new Error(`Couldn’t open ${path} in the guest`)
			let total = 0
			try {
				for (;;) {
					const reply = await agentCommand({execute: 'guest-file-read', arguments: {handle, count: chunk}})
					const r = reply.return ?? {}
					const buf = Buffer.from(r['buf-b64'] ?? '', 'base64')
					total += buf.length
					if (total > maxBytes) throw new Error(`${path} is bigger than expected`)
					if (buf.length) await onChunk(buf)
					if (r.eof || !buf.length) break
				}
			} finally {
				await agentCommand({execute: 'guest-file-close', arguments: {handle}}).catch(() => {})
			}
			return total
		},
		async status(pid) {
			const reply = await agentCommand({execute: 'guest-exec-status', arguments: {pid}})
			const result = reply.return ?? {}
			return {
				exited: result.exited,
				exitcode: result.exitcode,
				out: decodeOutput(result['out-data']),
				err: decodeOutput(result['err-data']),
			}
		},
	}
}
