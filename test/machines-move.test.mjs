import assert from 'node:assert/strict'
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises'
import os from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'

import {createMachines} from '../omarchyd/machines.mjs'

const HOST = 'abc123abc123'

async function harness({agent, call} = {}) {
	const root = await mkdtemp(join(os.tmpdir(), 'move-vm-'))
	const data = join(root, 'data')
	await mkdir(join(data, 'machines'), {recursive: true})
	await writeFile(
		join(data, 'machines', 'machines.json'),
		JSON.stringify({machines: [{id: 'abcd1234', name: 'Desk', osId: 'debian', cores: 1, memoryGb: 1, diskSizeGb: 8, state: 'stopped', hostId: 'server'}]}),
	)
	const machines = createMachines({
		dataDir: data,
		run: async (cmd) => (cmd === 'virsh' ? '10\n' : ''),
		kvmDevice: join(root, 'no-kvm'),
		connector: {
			list: async () => [agent],
			call: call ?? (async () => ({libvirt: true, freeGb: 40})),
		},
	})
	await machines.ready
	return {root, machines}
}

test('movePreview blocks a computer that cannot run virtual machines', async () => {
	const {root, machines} = await harness({agent: {id: HOST, name: 'PC', online: true, allowed: {vms: false}, on: {vms: false}}})
	try {
		const preview = await machines.procedures['machines.movePreview'].run({id: 'abcd1234', hostId: HOST, mode: 'offline'})
		assert.equal(preview.grantOk, false)
		assert.equal(preview.offline.ok, false)
		assert.equal(preview.live.ok, false)
	} finally {
		await rm(root, {recursive: true, force: true})
	}
})

test('movePreview blocks a computer whose connector is stale', async () => {
	const {root, machines} = await harness({
		agent: {id: HOST, name: 'PC', online: true, allowed: {vms: true}, on: {vms: true}, updateAvailable: true},
	})
	try {
		const preview = await machines.procedures['machines.movePreview'].run({id: 'abcd1234', hostId: HOST, mode: 'offline'})
		assert.equal(preview.connectorCurrent, false)
		assert.equal(preview.offline.ok, false)
		assert.match(preview.live.reason, /connector/i)
	} finally {
		await rm(root, {recursive: true, force: true})
	}
})

test('movePreview allows Offline when the destination can hold the machine', async () => {
	const {root, machines} = await harness({
		agent: {id: HOST, name: 'PC', online: true, allowed: {vms: true}, on: {vms: true}},
	})
	try {
		const preview = await machines.procedures['machines.movePreview'].run({id: 'abcd1234', hostId: HOST, mode: 'offline'})
		assert.equal(preview.offline.ok, true)
		assert.equal(preview.live.ok, false)
		assert.equal(preview.grantOk, true)
		assert.ok(preview.bytes > 0)
	} finally {
		await rm(root, {recursive: true, force: true})
	}
})
