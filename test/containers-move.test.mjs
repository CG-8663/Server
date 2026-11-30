import assert from 'node:assert/strict'
import {mkdtemp, rm, writeFile} from 'node:fs/promises'
import os from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'

import {createContainers} from '../omarchyd/containers.mjs'

const A = 'aaaaaaaaaaaa'
const B = 'bbbbbbbbbbbb'
const WEB = {name: 'web', type: 'container', status: 'Stopped', config: {}, devices: {}, expanded_devices: {root: {type: 'disk', path: '/', size: '8GiB'}}}
const WEB_RUNNING = {...WEB, status: 'Running'}

function mod(agents, remote = {}) {
	return createContainers({
		run: async (args) => {
			if (args[0] === 'list') return '[]'
			if (args[0] === 'info') return JSON.stringify({environment: {server_version: '6.8'}})
			return ''
		},
		connector: {
			list: async () => agents,
			call: async (id, verb) => {
				if (verb === 'lxc-list') return JSON.stringify(remote[id] ?? [])
				if (verb === 'lxc-status') return JSON.stringify({available: true, version: '6.8'})
				if (verb === 'lxc-migrate-probe') return JSON.stringify({ok: true})
				return ''
			},
		},
	})
}

const ready = (id, extra = {}) => ({id, name: id, online: true, allowed: {containers: true}, on: {containers: true}, ...extra})

test('movePreview asks which computer when the same container name exists twice', async () => {
	const containers = createContainers({
		run: async (args) => {
			if (args[0] === 'list') return JSON.stringify([WEB])
			if (args[0] === 'info') return JSON.stringify({environment: {server_version: '6.8'}})
			return ''
		},
		connector: {
			list: async () => [ready(A)],
			call: async (_id, verb) => (verb === 'lxc-list' ? JSON.stringify([WEB]) : JSON.stringify({available: true})),
		},
	})
	await assert.rejects(
		() => containers.procedures['containers.movePreview'].run({name: 'web', toHostId: B}),
		(error) => error.code === 'CONFLICT',
	)
})

test('movePreview blocks a computer that cannot run containers', async () => {
	const containers = mod([ready(A), {id: B, name: 'PC', online: true, allowed: {containers: false}, on: {containers: false}}], {[A]: [WEB]})
	const preview = await containers.procedures['containers.movePreview'].run({name: 'web', hostId: A, toHostId: B, mode: 'offline'})
	assert.equal(preview.grantOk, false)
	assert.equal(preview.offline.ok, false)
})

test('movePreview blocks a stale connector on the destination', async () => {
	const containers = mod([ready(A), ready(B, {updateAvailable: true})], {[A]: [WEB]})
	const preview = await containers.procedures['containers.movePreview'].run({name: 'web', hostId: A, toHostId: B, mode: 'offline'})
	assert.equal(preview.connectorCurrent, false)
	assert.equal(preview.offline.ok, false)
	assert.match(preview.live.reason, /connector/i)
})

test('movePreview allows Live for a container when both computers can pause and copy', async () => {
	const calls = []
	const containers = createContainers({
		run: async (args) => (args[0] === 'list' ? '[]' : args[0] === 'info' ? JSON.stringify({environment: {server_version: '6.8'}}) : ''),
		connector: {
			list: async () => [ready(A), ready(B)],
			call: async (id, verb) => {
				calls.push({id, verb})
				if (verb === 'lxc-list') return JSON.stringify(id === A ? [WEB] : [])
				if (verb === 'lxc-status') return JSON.stringify({available: true, version: '6.8'})
				if (verb === 'lxc-migrate-probe') return JSON.stringify({ok: true})
				if (verb === 'lxc-allow-backups') return JSON.stringify({ok: true})
				throw new Error(`unexpected ${verb}`)
			},
		},
	})
	const preview = await containers.procedures['containers.movePreview'].run({name: 'web', hostId: A, toHostId: B, mode: 'live'})
	assert.equal(preview.live.ok, true)
	assert.equal(preview.offline.ok, true)
	assert.equal(preview.live.reason, undefined)
	assert.deepEqual(calls.filter((c) => c.verb === 'lxc-migrate-probe').map((c) => c.id).sort(), [A, B])
})

test('a live container move pauses it and starts it on the destination', async () => {
	const calls = []
	const blob = Buffer.from('export-bytes')
	const containers = createContainers({
		run: async (args) => (args[0] === 'list' ? '[]' : ''),
		connector: {
			list: async () => [ready(A), ready(B)],
			call: async (id, verb, args) => {
				calls.push({id, verb, args})
				if (verb === 'lxc-list') return JSON.stringify(id === A ? [WEB_RUNNING] : [])
				if (verb === 'lxc-status') return JSON.stringify({available: true})
				if (verb === 'lxc-migrate-probe') return JSON.stringify({ok: true})
				if (verb === 'lxc-pause' || verb === 'lxc-start') return JSON.stringify({ok: true})
				if (verb === 'lxc-backup') return JSON.stringify({file: args.file})
				if (verb === 'lxc-backup-stat') return JSON.stringify({size: blob.length})
				if (verb === 'lxc-backup-chunk') {
					const slice = blob.subarray(args.offset, args.offset + args.length)
					return JSON.stringify({data: slice.toString('base64'), bytes: slice.length})
				}
				if (verb === 'lxc-backup-put' || verb === 'lxc-restore-backup' || verb === 'lxc-delete' || verb === 'lxc-delete-backup') return JSON.stringify({ok: true})
				if (verb === 'lxc-allow-backups') return JSON.stringify({ok: true})
				throw new Error(`unexpected ${verb}`)
			},
		},
	})
	const result = await containers.procedures['containers.move'].run({name: 'web', hostId: A, toHostId: B, mode: 'live'})
	assert.deepEqual(result, {name: 'web', hostId: B})
	const pause = calls.findIndex((c) => c.verb === 'lxc-pause' && c.id === A)
	const backup = calls.findIndex((c) => c.verb === 'lxc-backup' && c.id === A)
	const start = calls.findIndex((c) => c.verb === 'lxc-start' && c.id === B)
	assert.equal(pause >= 0 && backup > pause && start > backup, true)
	assert.equal(calls.some((c) => c.verb === 'lxc-delete' && c.id === A), true)
	assert.equal(calls.some((c) => c.verb === 'lxc-stop'), false)
})

test('a failed live container move wakes it on the source computer', async () => {
	const calls = []
	const blob = Buffer.from('expo')
	const containers = createContainers({
		run: async (args) => (args[0] === 'list' ? '[]' : ''),
		connector: {
			list: async () => [ready(A), ready(B)],
			call: async (id, verb, args) => {
				calls.push({id, verb})
				if (verb === 'lxc-list') return JSON.stringify(id === A ? [WEB_RUNNING] : [])
				if (verb === 'lxc-status') return JSON.stringify({available: true})
				if (verb === 'lxc-migrate-probe') return JSON.stringify({ok: true})
				if (verb === 'lxc-pause' || verb === 'lxc-start' || verb === 'lxc-delete-backup') return JSON.stringify({ok: true})
				if (verb === 'lxc-backup') return JSON.stringify({file: args.file})
				if (verb === 'lxc-backup-stat') return JSON.stringify({size: blob.length})
				if (verb === 'lxc-backup-chunk') return JSON.stringify({data: blob.toString('base64'), bytes: blob.length})
				if (verb === 'lxc-backup-put') return JSON.stringify({ok: true})
				if (verb === 'lxc-restore-backup') throw new Error('import failed')
				if (verb === 'lxc-allow-backups') return JSON.stringify({ok: true})
				throw new Error(`unexpected ${verb}`)
			},
		},
	})
	await assert.rejects(() => containers.procedures['containers.move'].run({name: 'web', hostId: A, toHostId: B, mode: 'live'}), /import failed/)
	assert.equal(calls.some((c) => c.verb === 'lxc-start' && c.id === A), true)
	assert.equal(calls.some((c) => c.verb === 'lxc-delete'), false)
})

test('offline move keeps the container name and removes it from the source', async () => {
	const calls = []
	const blob = Buffer.from('export-bytes')
	const containers = createContainers({
		run: async (args) => (args[0] === 'list' ? '[]' : args[0] === 'info' ? JSON.stringify({environment: {server_version: '6.8'}}) : ''),
		connector: {
			list: async () => [ready(A), ready(B)],
			call: async (id, verb, args) => {
				calls.push({id, verb, args})
				if (verb === 'lxc-list') return JSON.stringify(id === A ? [WEB] : [])
				if (verb === 'lxc-status') return JSON.stringify({available: true, version: '6.8'})
				if (verb === 'lxc-migrate-probe') return JSON.stringify({ok: true})
				if (verb === 'lxc-backup') return JSON.stringify({file: args.file})
				if (verb === 'lxc-backup-stat') return JSON.stringify({size: blob.length})
				if (verb === 'lxc-backup-chunk') {
					const slice = blob.subarray(args.offset, args.offset + args.length)
					return JSON.stringify({data: slice.toString('base64'), bytes: slice.length})
				}
				if (verb === 'lxc-backup-put' || verb === 'lxc-restore-backup' || verb === 'lxc-delete' || verb === 'lxc-delete-backup') return JSON.stringify({ok: true})
				if (verb === 'lxc-allow-backups') return JSON.stringify({ok: true})
				throw new Error(`unexpected ${verb}`)
			},
		},
	})
	const result = await containers.procedures['containers.move'].run({name: 'web', hostId: A, toHostId: B, mode: 'offline'})
	assert.deepEqual(result, {name: 'web', hostId: B})
	const restored = calls.find((c) => c.verb === 'lxc-restore-backup')
	assert.equal(restored.id, B)
	assert.equal(restored.args.as, 'web')
	assert.equal(calls.some((c) => c.verb === 'lxc-delete' && c.id === A), true)
	assert.equal(calls.some((c) => c.verb === 'lxc-delete' && c.id === B), false)
})

test('a failed container import leaves the source in place', async () => {
	const calls = []
	const containers = createContainers({
		run: async (args) => (args[0] === 'list' ? '[]' : ''),
		connector: {
			list: async () => [ready(A), ready(B)],
			call: async (id, verb, args) => {
				calls.push({id, verb})
				if (verb === 'lxc-list') return JSON.stringify(id === A ? [WEB] : [])
				if (verb === 'lxc-status') return JSON.stringify({available: true})
				if (verb === 'lxc-migrate-probe') return JSON.stringify({ok: true})
				if (verb === 'lxc-backup') return JSON.stringify({file: args.file})
				if (verb === 'lxc-backup-stat') return JSON.stringify({size: 4})
				if (verb === 'lxc-backup-chunk') return JSON.stringify({data: Buffer.from('expo').toString('base64'), bytes: 4})
				if (verb === 'lxc-backup-put' || verb === 'lxc-delete-backup') return JSON.stringify({ok: true})
				if (verb === 'lxc-restore-backup') throw new Error('import failed')
				if (verb === 'lxc-allow-backups') return JSON.stringify({ok: true})
				throw new Error(`unexpected ${verb}`)
			},
		},
	})
	await assert.rejects(() => containers.procedures['containers.move'].run({name: 'web', hostId: A, toHostId: B, mode: 'offline'}), /import failed/)
	assert.equal(calls.some((c) => c.verb === 'lxc-delete'), false)
})

test('moving a container off this server allows backups before it stops the container', async () => {
	const order = []
	const dir = await mkdtemp(join(os.tmpdir(), 'ct-move-allow-'))
	const blob = Buffer.from('export-bytes')
	try {
		const containers = createContainers({
			backupsDir: dir,
			allowBackups: async () => {
				order.push('allow')
			},
			run: async (args) => {
				order.push(args[0])
				if (args[0] === 'list') return JSON.stringify([WEB_RUNNING])
				if (args[0] === 'export') {
					await writeFile(args[2], blob)
					return ''
				}
				return ''
			},
			connector: {
				list: async () => [ready(B)],
				call: async (id, verb, args) => {
					order.push(verb)
					if (verb === 'lxc-list') return '[]'
					if (verb === 'lxc-status') return JSON.stringify({available: true})
					if (verb === 'lxc-migrate-probe') return JSON.stringify({ok: true})
					if (verb === 'lxc-allow-backups' || verb === 'lxc-backup-put' || verb === 'lxc-restore-backup' || verb === 'lxc-delete-backup') return JSON.stringify({ok: true})
					if (verb === 'lxc-allow-backups') return JSON.stringify({ok: true})
				throw new Error(`unexpected ${verb}`)
				},
			},
		})
		const result = await containers.procedures['containers.move'].run({name: 'web', toHostId: B, mode: 'offline'})
		assert.deepEqual(result, {name: 'web', hostId: B})
		const allow = order.indexOf('allow')
		const stop = order.indexOf('stop')
		const exported = order.indexOf('export')
		assert.equal(allow >= 0 && stop > allow && exported > stop, true)
	} finally {
		await rm(dir, {recursive: true, force: true})
	}
})

test('a blocked backup leaves the container running', async () => {
	const order = []
	const dir = await mkdtemp(join(os.tmpdir(), 'ct-move-block-'))
	const containers = createContainers({
		backupsDir: dir,
		allowBackups: async () => {
			order.push('allow')
			throw new Error('Unknown action: incus-allow-backups')
		},
		run: async (args) => {
			order.push(args[0])
			if (args[0] === 'list') return JSON.stringify([WEB_RUNNING])
			if (args[0] === 'export') throw Object.assign(new Error('incus exited 1'), {stderr: 'Error: Fetch instance backup file: Project "user-1000" doesn\'t allow for backup creation'})
			return ''
		},
		connector: {
			list: async () => [ready(B)],
			call: async (_id, verb) => {
				order.push(verb)
				if (verb === 'lxc-list') return '[]'
				if (verb === 'lxc-status') return JSON.stringify({available: true})
				if (verb === 'lxc-migrate-probe') return JSON.stringify({ok: true})
				if (verb === 'lxc-allow-backups') return JSON.stringify({ok: true})
				throw new Error(`unexpected ${verb}`)
			},
		},
	})
	await assert.rejects(
		() => containers.procedures['containers.move'].run({name: 'web', toHostId: B, mode: 'offline'}),
		/machines-add-lxc/,
	)
	assert.equal(order.includes('stop'), false)
	assert.equal(order.includes('pause'), false)
	assert.equal(order.includes('export'), false)
})

test('a computer that cannot allow backups is refused before the container stops', async () => {
	const calls = []
	const containers = createContainers({
		run: async (args) => (args[0] === 'list' ? '[]' : ''),
		connector: {
			list: async () => [ready(A), ready(B)],
			call: async (id, verb) => {
				calls.push({id, verb})
				if (verb === 'lxc-list') return JSON.stringify(id === A ? [WEB_RUNNING] : [])
				if (verb === 'lxc-status') return JSON.stringify({available: true})
				if (verb === 'lxc-migrate-probe') return JSON.stringify({ok: true})
				if (verb === 'lxc-allow-backups' && id === B) throw new Error('Run machines-add-lxc again on this computer so containers can be moved.')
				if (verb === 'lxc-allow-backups') return JSON.stringify({ok: true})
				throw new Error(`unexpected ${verb}`)
			},
		},
	})
	await assert.rejects(
		() => containers.procedures['containers.move'].run({name: 'web', hostId: A, toHostId: B, mode: 'offline'}),
		/machines-add-lxc/,
	)
	assert.equal(calls.some((c) => c.verb === 'lxc-stop'), false)
	assert.equal(calls.some((c) => c.verb === 'lxc-pause'), false)
	assert.equal(calls.some((c) => c.verb === 'lxc-backup'), false)
})
