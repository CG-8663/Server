// Your own images for network boot: a virtual machine on this server, published, then started on
// real computers over the network. Each published image can:
// - run from the server ("diskless"): the computer's disk is a small layer on this server that
//   keeps only its own changes, on top of the image (qcow2 backing file), shared over NBD;
// - install onto the computer's own disk: an installer step in the image's start-up copies it,
//   after the person at that computer names the disk and types ERASE.
//
// Publishing (with the owner's go-ahead) prepares the machine through its guest agent
// (omarchyd/netboot-prepare.sh), copies its kernel and initrd out, shuts it down, copies its disk,
// and starts it again. The machine itself is otherwise left as it was.
//
// Served while network boot is on, to the home network only:
// - NBD (qemu-storage-daemon, as this user, port 10809): one read-only export per published version
//   for installs, one writable export per computer that runs an image. Each export's name is a
//   random token that only that computer's start script carries.
// - HTTP (port 8069): only the published kernels and initrds, by image and version.
import {spawn, execFile} from 'node:child_process'
import {randomBytes} from 'node:crypto'
import {createReadStream, createWriteStream} from 'node:fs'
import {mkdir, readdir, rename, rm, stat} from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import {join} from 'node:path'

import {readJsonState, writeAtomic} from './atomic.mjs'
import {PREPARE_SCRIPT, parsePrepare} from './netboot-guest.mjs'
import {RpcError} from './rpc.mjs'

export const IMAGE_ID = /^[0-9a-f]{10}$/
const TOKEN = /^[0-9a-f]{32}$/
const token = () => randomBytes(16).toString('hex')
const NAME = /^[\p{L}\p{N} ._'()+&-]{1,40}$/u

/** A computer name from a person's label: letters, digits and dashes, as a hostname allows. */
export function hostName(label, mac) {
	const clean = String(label ?? '')
		.toLowerCase()
		.normalize('NFKD')
		.replace(/[\u0300-\u036f]/g, '')
		.replace(/[^a-z0-9-]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 40)
		.replace(/-+$/, '')
	return clean || `modc-${String(mac ?? '').replace(/:/g, '').slice(-6) || 'computer'}`
}

/** A name safe on an iPXE menu line: printable ASCII, nothing iPXE would expand. */
export const menuLabel = (name) =>
	String(name ?? '')
		.normalize('NFKD')
		.replace(/[^\x20-\x7e]/g, '')
		.replace(/[${}\\]/g, '')
		.replace(/\s+/g, ' ')
		.trim()
		.slice(0, 40) || 'Image'

/**
 * The iPXE script that starts an image: its kernel and initrd over HTTP from this server, its disk
 * over NBD. mode is 'run' (the computer's own layer) or 'install' (the image, read-only).
 */
export function imageScript({serverIp, httpPort, nbdPort, imageId, version, exportName, root, args = [], mode, name, id, label}) {
	const base = `http://${serverIp}:${httpPort}/i/${imageId}/${version}`
	const words = ['initrd=initrd.img', `root=${root}`, 'ro', ...args, 'ip=dhcp', `nbdroot=${serverIp}:${nbdPort}/${exportName}`, 'nbddev=/dev/nbd0', 'nbd.max_part=16', `modc.mode=${mode}`, `modc.id=${id}`, `modc.name=${name}`]
	if (mode === 'install') words.push(`modc.label=${menuLabel(label).replace(/ /g, '_')}`, 'plymouth.enable=0')
	return [
		'#!ipxe',
		`# Made by My Own Data Center: ${mode === 'run' ? 'run an image from this server' : 'install an image on this computer'}.`,
		`echo Loading ${menuLabel(label)} from ${serverIp}...`,
		`kernel ${base}/vmlinuz ${words.join(' ')} || goto failed`,
		`initrd ${base}/initrd.img || goto failed`,
		'boot || goto failed',
		':failed',
		'echo This server did not send the image. Check that network boot is on.',
		'prompt --timeout 15000 Press any key to go back ||',
		'exit 1',
		'',
	].join('\n')
}

// ---- QMP: talking to qemu-storage-daemon -----------------------------------------------------

export function createQmp(path) {
	let sock = null
	let buf = ''
	let ready = null
	const waiting = []
	function connect() {
		ready ??= new Promise((resolve, reject) => {
			sock = net.connect(path)
			let greeted = false
			sock.on('error', (e) => {
				ready = null
				reject(e)
				while (waiting.length) waiting.shift().reject(e)
			})
			sock.on('close', () => {
				ready = null
				const e = new Error('The disk sharing service closed')
				while (waiting.length) waiting.shift().reject(e)
			})
			sock.on('data', (d) => {
				buf += d.toString('utf8')
				let i
				while ((i = buf.indexOf('\n')) >= 0) {
					const line = buf.slice(0, i).trim()
					buf = buf.slice(i + 1)
					if (!line) continue
					let msg
					try {
						msg = JSON.parse(line)
					} catch {
						continue
					}
					if (msg.QMP && !greeted) {
						greeted = true
						send({execute: 'qmp_capabilities'}).then(() => resolve(), reject)
						continue
					}
					if (msg.event) continue
					const w = waiting.shift()
					if (!w) continue
					if (msg.error) w.reject(Object.assign(new Error(msg.error.desc ?? 'QMP error'), {qmpClass: msg.error.class}))
					else w.resolve(msg.return)
				}
			})
		})
		return ready
	}
	function send(cmd) {
		return new Promise((resolve, reject) => {
			waiting.push({resolve, reject})
			sock.write(`${JSON.stringify(cmd)}\n`)
		})
	}
	return {
		async run(execute, args) {
			await connect()
			return send(args ? {execute, arguments: args} : {execute})
		},
		close() {
			try {
				sock?.destroy()
			} catch {
				/* closed */
			}
			ready = null
		},
	}
}

// ---- the service ------------------------------------------------------------------------------

function execP(cmd, args, {timeout = 60 * 60_000} = {}) {
	return new Promise((resolve, reject) => {
		execFile(cmd, args, {timeout, maxBuffer: 4 * 1024 * 1024, env: {...process.env, LC_ALL: 'C'}}, (error, stdout, stderr) => {
			if (error) {
				error.message = `${cmd}: ${(stderr || error.message).toString().trim().split('\n').slice(-2).join(' ')}`
				return reject(error)
			}
			resolve(stdout.toString())
		})
	})
}

const sleep = (ms) =>
	new Promise((r) => {
		const t = setTimeout(r, ms)
		t.unref?.()
	})

function cleanState(raw) {
	const s = raw && typeof raw === 'object' ? raw : {}
	const images = (Array.isArray(s.images) ? s.images : [])
		.filter((i) => IMAGE_ID.test(i?.id) && typeof i.name === 'string')
		.map((i) => ({
			id: i.id,
			name: i.name,
			machineId: typeof i.machineId === 'string' ? i.machineId : null,
			os: typeof i.os === 'string' ? i.os : 'Linux',
			firmware: i.firmware === 'bios' ? 'bios' : 'efi',
			versions: (Array.isArray(i.versions) ? i.versions : []).filter((v) => Number.isInteger(v?.v) && v.v > 0 && TOKEN.test(v.token) && typeof v.root === 'string' && Array.isArray(v.args)),
		}))
		.filter((i) => i.versions.length)
	const disks = (Array.isArray(s.disks) ? s.disks : []).filter((d) => /^[0-9a-f]{12}$/.test(d?.mac) && IMAGE_ID.test(d.imageId) && Number.isInteger(d.v) && TOKEN.test(d.token))
	return {images, disks}
}

export function createNetbootImages({
	dataDir,
	machineSource = null, // async (machineId) => {name, state(), firmware, disk: {file}, agent, shutdown(), start()}
	ports = {nbd: 10809, http: 8069},
	run = execP,
	spawnImpl = spawn,
	log = (m) => console.error(m),
	now = () => Date.now(),
	waitMs = {shutdown: 5 * 60_000, prepare: 30 * 60_000, poll: 2_000},
}) {
	const root = join(dataDir, 'netboot', 'images')
	const disksDir = join(dataDir, 'netboot', 'disks')
	const stateFile = join(dataDir, 'netboot', 'images.json')
	const qmpPath = join(dataDir, 'netboot', 'disks.qmp')
	let state = {images: [], disks: []}
	let loaded = null
	let daemon = null
	let qmp = null
	let httpServer = null
	let serving = false
	let stopping = false
	const exported = new Set()
	let job = null // {imageId?, machineId, name, phase, percent, error, done}

	const load = () =>
		(loaded ??= (async () => {
			const r = await readJsonState(stateFile, {label: 'netboot images', log})
			if (r.status === 'ok') state = cleanState(r.value)
		})())
	const save = () => writeAtomic(stateFile, () => JSON.stringify(state))
	const versionDir = (id, v) => join(root, id, `v${v}`)
	const diskFile = (d) => join(disksDir, `${d.mac}-${d.imageId}.qcow2`)
	const image = (id) => state.images.find((i) => i.id === id)
	const latest = (img) => img.versions[img.versions.length - 1]

	// ---- sharing ----

	async function startDaemon() {
		await mkdir(join(dataDir, 'netboot'), {recursive: true, mode: 0o700})
		await rm(qmpPath, {force: true})
		const child = spawnImpl('qemu-storage-daemon', ['--nbd-server', `addr.type=inet,addr.host=0.0.0.0,addr.port=${ports.nbd},max-connections=128`, '--chardev', `socket,id=qmp,path=${qmpPath},server=on,wait=off`, '--monitor', 'chardev=qmp'], {stdio: ['ignore', 'ignore', 'pipe']})
		let errText = ''
		child.stderr?.on('data', (d) => (errText = (errText + d.toString()).slice(-600)))
		const exited = new Promise((resolve) => child.once('exit', resolve))
		child.once('error', (e) => {
			errText = e.code === 'ENOENT' ? 'qemu-storage-daemon isn’t installed. Install QEMU on this server.' : e.message
		})
		daemon = child
		exported.clear()
		for (let i = 0; i < 50; i++) {
			if (child.exitCode != null || child.signalCode) break
			if (await stat(qmpPath).catch(() => null)) break
			await sleep(100)
		}
		if (child.exitCode != null || child.signalCode || !(await stat(qmpPath).catch(() => null))) {
			daemon = null
			throw new Error(errText.trim().split('\n').pop() || 'The disk sharing service didn’t start')
		}
		qmp = createQmp(qmpPath)
		exited.then(async () => {
			qmp?.close()
			qmp = null
			daemon = null
			exported.clear()
			if (serving && !stopping) {
				log(`[netboot] disk sharing stopped (${errText.trim().split('\n').pop() ?? ''}); starting it again`)
				await sleep(3000)
				if (serving && !stopping) await startDaemon().then(shareAll).catch((e) => log(`[netboot] disk sharing: ${e.message}`))
			}
		})
	}

	async function addExport(name, file, writable) {
		if (exported.has(name)) return
		if (!qmp) throw new Error('Disk sharing isn’t running')
		const node = `n${name.slice(-28)}`
		await qmp.run('blockdev-add', {driver: 'qcow2', 'node-name': node, 'read-only': !writable, file: {driver: 'file', filename: file}})
		await qmp.run('block-export-add', {type: 'nbd', id: node, 'node-name': node, name, writable})
		exported.add(name)
	}

	async function dropExport(name) {
		if (!exported.has(name) || !qmp) return exported.delete(name)
		const node = `n${name.slice(-28)}`
		await qmp.run('block-export-del', {id: node, mode: 'hard'}).catch(() => {})
		for (let i = 0; i < 50; i++) {
			try {
				await qmp.run('blockdev-del', {'node-name': node})
				break
			} catch {
				await sleep(100)
			}
		}
		exported.delete(name)
	}

	const baseExport = (v) => `img-${v.token}`
	const diskExport = (d) => `run-${d.token}`

	async function shareAll() {
		for (const img of state.images) for (const v of img.versions) await addExport(baseExport(v), join(versionDir(img.id, v.v), 'disk.qcow2'), false).catch((e) => log(`[netboot] ${img.name} v${v.v}: ${e.message}`))
		for (const d of state.disks) await addExport(diskExport(d), diskFile(d), true).catch((e) => log(`[netboot] disk ${d.mac}: ${e.message}`))
	}

	function startHttp() {
		return new Promise((resolve, reject) => {
			const server = http.createServer(async (req, res) => {
				const m = /^\/i\/([0-9a-f]{10})\/v(\d{1,6})\/(vmlinuz|initrd\.img)$/.exec(req.url ?? '')
				const img = m && image(m[1])
				const v = img?.versions.find((x) => x.v === Number(m[2]))
				if (!v || (req.method !== 'GET' && req.method !== 'HEAD')) {
					res.writeHead(404, {'content-type': 'text/plain'}).end('Not found\n')
					return
				}
				const file = join(versionDir(img.id, v.v), m[3])
				const st = await stat(file).catch(() => null)
				if (!st?.isFile()) return void res.writeHead(404).end()
				res.writeHead(200, {'content-type': 'application/octet-stream', 'content-length': st.size, 'cache-control': 'no-store'})
				if (req.method === 'HEAD') return void res.end()
				createReadStream(file).on('error', () => res.destroy()).pipe(res)
			})
			server.once('error', reject)
			server.listen(ports.http, '0.0.0.0', () => {
				server.removeListener('error', reject)
				httpServer = server
				resolve()
			})
		})
	}

	/** Start sharing (network boot turned on). Throws with a message when it can't. */
	async function startServing() {
		await load()
		if (serving) return
		stopping = false
		serving = true
		try {
			await startHttp()
			await startDaemon()
			await shareAll()
		} catch (e) {
			await stopServing()
			if (e?.code === 'EADDRINUSE') throw new Error(`Something else on this server already uses port ${e.port ?? ports.http}.`)
			throw e
		}
	}

	async function stopServing() {
		stopping = true
		serving = false
		qmp?.close()
		qmp = null
		if (daemon) {
			const d = daemon
			daemon = null
			d.kill('SIGTERM')
		}
		exported.clear()
		await new Promise((r) => (httpServer ? httpServer.close(() => r()) : r()))
		httpServer?.closeAllConnections?.()
		httpServer = null
	}

	// ---- boot scripts ----

	/**
	 * The start script for one computer: tftp name modc/run/<image>/<mac>.ipxe or
	 * modc/install/<image>/<mac>.ipxe. `who` says whether that computer is answered and its name.
	 */
	async function script(name, {serverIp, who}) {
		await load()
		const m = /^modc\/(run|install)\/([0-9a-f]{10})\/([0-9a-f]{12})\.ipxe$/.exec(name)
		if (!m || !serving || !serverIp) return null
		const [, mode, imageId, machex] = m
		const mac = machex.match(/../g).join(':')
		const allowed = who(mac)
		if (!allowed) return null
		const img = image(imageId)
		if (!img) return null
		const host = hostName(allowed.name, mac)
		if (mode === 'install') {
			const v = latest(img)
			await addExport(baseExport(v), join(versionDir(img.id, v.v), 'disk.qcow2'), false)
			return imageScript({serverIp, httpPort: ports.http, nbdPort: ports.nbd, imageId, version: `v${v.v}`, exportName: baseExport(v), root: v.root, args: v.args, mode, name: host, id: token().slice(0, 16), label: img.name})
		}
		let d = state.disks.find((x) => x.mac === machex && x.imageId === imageId)
		if (!d) {
			const v = latest(img)
			d = {mac: machex, imageId, v: v.v, token: token(), at: now()}
			await mkdir(disksDir, {recursive: true, mode: 0o700})
			await run('qemu-img', ['create', '-q', '-f', 'qcow2', '-b', join(versionDir(img.id, v.v), 'disk.qcow2'), '-F', 'qcow2', diskFile(d)], {timeout: 60_000})
			state.disks.push(d)
			await save()
			log(`[netboot] ${mac} runs ${img.name} from this server`)
		}
		const v = img.versions.find((x) => x.v === d.v) ?? latest(img)
		await addExport(diskExport(d), diskFile(d), true)
		return imageScript({serverIp, httpPort: ports.http, nbdPort: ports.nbd, imageId, version: `v${v.v}`, exportName: diskExport(d), root: v.root, args: v.args, mode, name: host, id: d.token.slice(0, 16), label: img.name})
	}

	// ---- publishing ----

	async function guestRun(agent, script) {
		const started = await agent.exec({path: '/bin/sh', args: ['-s'], input: script})
		if (!started?.pid) throw new RpcError('BAD_GATEWAY', 'The machine didn’t start the preparing step')
		const until = now() + waitMs.prepare
		while (now() < until) {
			const r = await agent.status(started.pid)
			if (r.exited) return `${r.out ?? ''}\n${r.err ?? ''}`
			await sleep(waitMs.poll)
		}
		throw new RpcError('GATEWAY_TIMEOUT', 'Preparing the machine took too long')
	}

	async function copyOut(agent, from, to) {
		const out = createWriteStream(to, {mode: 0o644})
		const done = new Promise((resolve, reject) => (out.on('finish', resolve), out.on('error', reject)))
		const read = await agent.readFile(from, (chunk) => new Promise((ok, bad) => out.write(chunk, (e) => (e ? bad(e) : ok()))))
		out.end()
		await done
		return read
	}

	function setJob(patch) {
		job = {...job, ...patch}
	}

	async function publishJob({machineId, imageId, name}) {
		const src = await machineSource(machineId)
		const img = imageId ? image(imageId) : null
		const id = img?.id ?? randomBytes(5).toString('hex')
		const v = (img ? latest(img).v : 0) + 1
		const dir = versionDir(id, v)
		const part = `${dir}.part`
		await rm(part, {recursive: true, force: true})
		await mkdir(part, {recursive: true, mode: 0o755})
		let wasRunning = false
		try {
			setJob({phase: 'preparing', message: `Preparing ${src.name}: adding network start-up (a few minutes)`})
			if ((await src.state()) !== 'running') throw new RpcError('PRECONDITION_FAILED', `Start ${src.name} first: it’s prepared while it runs.`)
			wasRunning = true
			await src.agent.ping().catch(() => {
				throw new RpcError('PRECONDITION_FAILED', `${src.name}’s guest agent isn’t answering. Install qemu-guest-agent in it and try again.`)
			})
			const prep = parsePrepare(await guestRun(src.agent, PREPARE_SCRIPT))
			if (!prep.ok) throw new RpcError('PRECONDITION_FAILED', prep.message)
			setJob({phase: 'files', message: 'Copying its kernel and start-up files'})
			await copyOut(src.agent, prep.kernel, join(part, 'vmlinuz'))
			await copyOut(src.agent, prep.initrd, join(part, 'initrd.img'))
			setJob({phase: 'stopping', message: `Shutting down ${src.name} to copy its disk`})
			await src.shutdown()
			const until = now() + waitMs.shutdown
			while ((await src.state()) !== 'stopped') {
				if (now() > until) throw new RpcError('GATEWAY_TIMEOUT', `${src.name} didn’t shut down. Shut it down yourself and publish again.`)
				await sleep(waitMs.poll)
			}
			setJob({phase: 'copying', message: 'Copying its disk'})
			await run('qemu-img', ['convert', '-O', 'qcow2', src.disk.file, join(part, 'disk.qcow2')], {timeout: 6 * 60 * 60_000})
			await rm(dir, {recursive: true, force: true})
			await rename(part, dir)
			const entry = {v, at: now(), token: token(), root: prep.root, args: prep.args}
			if (img) {
				img.versions.push(entry)
				img.os = prep.os
				img.firmware = src.firmware === 'bios' ? 'bios' : 'efi'
			} else state.images.push({id, name, machineId, os: prep.os, firmware: src.firmware === 'bios' ? 'bios' : 'efi', versions: [entry]})
			await save()
			await pruneVersions(id)
			if (serving) await addExport(baseExport(entry), join(dir, 'disk.qcow2'), false).catch((e) => log(`[netboot] ${e.message}`))
			setJob({imageId: id, phase: 'starting', message: `Starting ${src.name} again`})
		} catch (e) {
			await rm(part, {recursive: true, force: true})
			throw e
		} finally {
			if (wasRunning && (await src.state().catch(() => null)) === 'stopped') await src.start().catch((e) => log(`[netboot] start ${src.name}: ${e.message}`))
		}
	}

	async function publish(input = {}) {
		await load()
		if (!machineSource) throw new RpcError('PRECONDITION_FAILED', 'Virtual machines aren’t available on this server')
		if (job && !job.done) throw new RpcError('CONFLICT', 'An image is already being published')
		const machineId = String(input.machineId ?? '')
		const img = input.imageId ? image(input.imageId) : null
		if (input.imageId && !img) throw new RpcError('NOT_FOUND', 'That image is gone')
		const name = String(input.name ?? img?.name ?? '').trim()
		if (!img && !NAME.test(name)) throw new RpcError('BAD_REQUEST', 'Give the image a name of up to 40 letters and numbers')
		if (!img && state.images.some((i) => i.name.toLowerCase() === name.toLowerCase())) throw new RpcError('CONFLICT', 'There’s already an image with that name')
		const ticket = token()
		job = {ticket, machineId, imageId: img?.id ?? null, name: img?.name ?? name, phase: 'starting', message: 'Starting', at: now(), done: false, error: null}
		publishJob({machineId, imageId: img?.id, name})
			.then(() => {
				if (job?.ticket === ticket) setJob({done: true, phase: 'done', message: 'Published'})
			})
			.catch((e) => {
				if (job?.ticket === ticket) setJob({done: true, phase: 'failed', error: String(e?.message ?? e)})
				log(`[netboot] publish: ${e?.message ?? e}`)
			})
		return status()
	}

	// Keep the newest version and any version a computer's own disk still builds on.
	async function pruneVersions(id) {
		const img = image(id)
		if (!img) return
		const keep = new Set([latest(img).v, ...state.disks.filter((d) => d.imageId === id).map((d) => d.v)])
		const gone = img.versions.filter((v) => !keep.has(v.v))
		img.versions = img.versions.filter((v) => keep.has(v.v))
		for (const v of gone) {
			await dropExport(baseExport(v)).catch(() => {})
			await rm(versionDir(id, v.v), {recursive: true, force: true})
		}
		if (gone.length) await save()
	}

	async function remove(input = {}) {
		await load()
		const img = image(String(input.imageId ?? ''))
		if (!img) throw new RpcError('NOT_FOUND', 'That image is gone')
		if (job && !job.done && job.imageId === img.id) throw new RpcError('CONFLICT', 'That image is being published')
		for (const d of state.disks.filter((x) => x.imageId === img.id)) await forgetDisk(d)
		for (const v of img.versions) await dropExport(baseExport(v)).catch(() => {})
		state.images = state.images.filter((i) => i !== img)
		await save()
		await rm(join(root, img.id), {recursive: true, force: true})
		return status()
	}

	async function forgetDisk(d) {
		await dropExport(diskExport(d)).catch(() => {})
		state.disks = state.disks.filter((x) => x !== d)
		await save()
		await rm(diskFile(d), {force: true})
	}

	/** Delete one computer's own layer: its next start from the server is fresh, on the newest version. */
	async function resetDisk(input = {}) {
		await load()
		const mac = String(input.mac ?? '')
			.toLowerCase()
			.replace(/[^0-9a-f]/g, '')
		const d = state.disks.find((x) => x.mac === mac && x.imageId === input.imageId)
		if (!d) throw new RpcError('NOT_FOUND', 'That computer has no disk on this server for that image')
		await forgetDisk(d)
		await pruneVersions(d.imageId)
		return status()
	}

	async function rename_(input = {}) {
		await load()
		const img = image(String(input.imageId ?? ''))
		if (!img) throw new RpcError('NOT_FOUND', 'That image is gone')
		const name = String(input.name ?? '').trim()
		if (!NAME.test(name)) throw new RpcError('BAD_REQUEST', 'Give the image a name of up to 40 letters and numbers')
		img.name = name
		await save()
		return status()
	}

	const sizeOf = async (file) => (await stat(file).catch(() => null))?.blocks * 512 || 0

	async function status() {
		await load()
		const images = []
		for (const img of state.images) {
			const v = latest(img)
			images.push({
				id: img.id,
				name: img.name,
				machineId: img.machineId,
				os: img.os,
				firmware: img.firmware,
				version: v.v,
				publishedAt: v.at,
				bytes: await sizeOf(join(versionDir(img.id, v.v), 'disk.qcow2')),
			})
		}
		const disks = []
		for (const d of state.disks) {
			const img = image(d.imageId)
			disks.push({mac: d.mac.match(/../g).join(':'), imageId: d.imageId, version: d.v, behind: img ? latest(img).v > d.v : false, at: d.at, bytes: await sizeOf(diskFile(d))})
		}
		return {images, disks, job: job && {...job, ticket: undefined}, serving, ports}
	}

	/** Menu entries: id, label, firmware. */
	const menuImages = () => state.images.map((i) => ({id: i.id, name: menuLabel(i.name), firmware: i.firmware}))

	/** Files nobody points at any more, left by a stop part way through. */
	async function sweep() {
		await load()
		for (const id of await readdir(root).catch(() => [])) {
			if (!image(id)) {
				if (job && !job.done) continue
				await rm(join(root, id), {recursive: true, force: true})
				continue
			}
			for (const v of await readdir(join(root, id)).catch(() => [])) if (v.endsWith('.part') && !(job && !job.done)) await rm(join(root, id, v), {recursive: true, force: true})
		}
	}

	return {load, status, publish, remove, rename: rename_, resetDisk, startServing, stopServing, script, menuImages, sweep, ports, isServing: () => serving}
}
