import assert from 'node:assert/strict'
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
				throw new Error(`unexpected ${verb}`)
			},
		},
	})
	await assert.rejects(() => containers.procedures['containers.move'].run({name: 'web', hostId: A, toHostId: B, mode: 'offline'}), /import failed/)
	assert.equal(calls.some((c) => c.verb === 'lxc-delete'), false)
})
