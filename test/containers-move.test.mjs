import assert from 'node:assert/strict'
import {test} from 'node:test'

import {createContainers} from '../omarchyd/containers.mjs'

const A = 'aaaaaaaaaaaa'
const B = 'bbbbbbbbbbbb'
const WEB = {name: 'web', type: 'container', status: 'Stopped', config: {}, devices: {}, expanded_devices: {root: {type: 'disk', path: '/', size: '8GiB'}}}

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
