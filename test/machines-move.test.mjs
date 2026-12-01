import assert from 'node:assert/strict'
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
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

const A = 'abc123abc123'
const B = 'def456def456'

function agent(id, extra = {}) {
	return {id, name: id, online: true, allowed: {vms: true}, on: {vms: true}, ...extra}
}

async function moveHarness(machine, {failImport = false, running = false, holdBackup = null} = {}) {
	const root = await mkdtemp(join(os.tmpdir(), 'move-vm-run-'))
	const data = join(root, 'data')
	await mkdir(join(data, 'machines'), {recursive: true})
	await writeFile(join(data, 'machines', 'machines.json'), JSON.stringify({machines: [machine]}))
	const calls = []
	const blobs = {'disk0.qcow2': Buffer.from('disk-bytes'), 'machine.json': Buffer.from('{"ok":true}')}
	const machines = createMachines({
		dataDir: data,
		run: async (cmd) => (cmd === 'virsh' ? '10\n' : ''),
		kvmDevice: join(root, 'no-kvm'),
		connector: {
			list: async () => [agent(A), agent(B)],
			call: async (id, name, args) => {
				calls.push({id, name, args})
				if (name === 'vm-migrate-probe') return {ok: true}
				if (name === 'vm-status') return {libvirt: true, kvm: true, arch: 'amd64', freeGb: 40}
				if (name === 'vm-state') return {'omarchy-abcd1234': running ? 'running' : 'shut off'}
				if (name === 'vm-suspend' || name === 'vm-resume' || name === 'vm-start') return 'ok'
				if (name === 'vm-backup') {
					if (holdBackup) await holdBackup
					return 'ok'
				}
				if (name === 'vm-undefine' || name === 'vm-backup-delete' || name === 'vm-define') return 'ok'
				if (name === 'vm-backup-files') return {files: Object.entries(blobs).map(([file, buf]) => ({name: file, size: buf.length}))}
				if (name === 'vm-backup-chunk') {
					const buf = blobs[args.name]
					const slice = buf.subarray(args.offset, args.offset + args.length)
					return {data: slice.toString('base64'), bytes: slice.length}
				}
				if (name === 'vm-backup-put') return 'ok'
				if (name === 'vm-backup-import') {
					if (failImport) throw new Error('import failed')
					return 'ok'
				}
				if (name === 'vm-read-nixos-config') return {config: '{ config, pkgs, ... }: {\n  system.stateVersion = "24.11";\n}\n', present: true}
				if (name === 'vm-write-nixos-config') return {ok: true}
				throw new Error(`unexpected ${name}`)
			},
		},
	})
	await machines.ready
	return {root, machines, calls}
}

const stopped = {id: 'abcd1234', name: 'Desk', osId: 'debian', cores: 1, memoryGb: 1, diskSizeGb: 8, state: 'stopped', hostId: A, portForwards: [{protocol: 'tcp', hostPort: 40000, guestPort: 22}]}

test('offline move keeps the same id and lands on the destination', async () => {
	const {root, machines, calls} = await moveHarness(stopped)
	try {
		const result = await machines.procedures['machines.move'].run({id: 'abcd1234', hostId: B, mode: 'offline'})
		assert.deepEqual(result, {id: 'abcd1234', hostId: B})
		const saved = JSON.parse(await readFile(join(root, 'data', 'machines', 'machines.json'), 'utf8'))
		const row = saved.machines.find((m) => m.id === 'abcd1234')
		assert.equal(row.hostId, B)
		assert.equal(row.layout.disks.find((d) => d.id === 'disk0').file, 'disk.qcow2')
		assert.equal(row.portForwards[0].hostPort, 40000)
		const imported = calls.find((c) => c.name === 'vm-backup-import')
		assert.equal(imported.id, B)
		assert.equal(imported.args.guestId, 'abcd1234')
		assert.equal(imported.args.backupId, 'move-abcd1234')
		assert.equal(calls.filter((c) => c.name === 'vm-backup-put' && c.id === B).length > 0, true)
		assert.equal(calls.some((c) => c.name === 'vm-undefine' && c.id === A), true)
	} finally {
		await rm(root, {recursive: true, force: true})
	}
})

test('a failed import leaves the machine on the source computer', async () => {
	const {root, machines, calls} = await moveHarness(stopped, {failImport: true})
	try {
		await assert.rejects(() => machines.procedures['machines.move'].run({id: 'abcd1234', hostId: B, mode: 'offline'}), /import failed/)
		const saved = JSON.parse(await readFile(join(root, 'data', 'machines', 'machines.json'), 'utf8'))
		assert.equal(saved.machines.find((m) => m.id === 'abcd1234').hostId, A)
		assert.equal(calls.some((c) => c.name === 'vm-define'), false)
	} finally {
		await rm(root, {recursive: true, force: true})
	}
})

test('movePreview allows Live when both computers can pause and copy', async () => {
	const {root, machines, calls} = await moveHarness(stopped)
	try {
		const preview = await machines.procedures['machines.movePreview'].run({id: 'abcd1234', hostId: B, mode: 'live'})
		assert.equal(preview.live.ok, true)
		assert.equal(preview.offline.ok, true)
		assert.equal(preview.live.reason, undefined)
		assert.deepEqual(
			calls.filter((c) => c.name === 'vm-migrate-probe').map((c) => c.id).sort(),
			[A, B],
		)
	} finally {
		await rm(root, {recursive: true, force: true})
	}
})

test('a live move pauses a running machine and starts it on the destination', async () => {
	const {root, machines, calls} = await moveHarness({...stopped, state: 'running'}, {running: true})
	try {
		const result = await machines.procedures['machines.move'].run({id: 'abcd1234', hostId: B, mode: 'live'})
		assert.deepEqual(result, {id: 'abcd1234', hostId: B})
		const suspend = calls.findIndex((c) => c.name === 'vm-suspend' && c.id === A)
		const backup = calls.findIndex((c) => c.name === 'vm-backup' && c.id === A)
		const start = calls.findIndex((c) => c.name === 'vm-start' && c.id === B)
		assert.equal(suspend >= 0 && backup > suspend && start > backup, true)
		assert.equal(calls.some((c) => c.name === 'vm-resume'), false)
		const saved = JSON.parse(await readFile(join(root, 'data', 'machines', 'machines.json'), 'utf8'))
		assert.equal(saved.machines.find((m) => m.id === 'abcd1234').hostId, B)
	} finally {
		await rm(root, {recursive: true, force: true})
	}
})

test('a failed live move resumes the machine on the source computer', async () => {
	const {root, machines, calls} = await moveHarness({...stopped, state: 'running'}, {running: true, failImport: true})
	try {
		await assert.rejects(() => machines.procedures['machines.move'].run({id: 'abcd1234', hostId: B, mode: 'live'}), /import failed/)
		assert.equal(calls.some((c) => c.name === 'vm-resume' && c.id === A), true)
		assert.equal(calls.some((c) => c.name === 'vm-start'), false)
		const saved = JSON.parse(await readFile(join(root, 'data', 'machines', 'machines.json'), 'utf8'))
		assert.equal(saved.machines.find((m) => m.id === 'abcd1234').hostId, A)
	} finally {
		await rm(root, {recursive: true, force: true})
	}
})

test('a NixOS machine copies its configuration onto the destination', async () => {
	const {root, machines, calls} = await moveHarness({...stopped, osId: 'nixos', nixos: true})
	try {
		await machines.procedures['machines.move'].run({id: 'abcd1234', hostId: B, mode: 'offline'})
		const write = calls.find((c) => c.name === 'vm-write-nixos-config' && c.args?.configuration)
		assert.equal(write.id, B)
		assert.match(write.args.configuration, /stateVersion/)
	} finally {
		await rm(root, {recursive: true, force: true})
	}
})

const remoteLayout = {
	firmware: 'bios',
	machineType: 'q35',
	nic: 'virtio',
	video: 'vga',
	disks: [
		{id: 'disk0', file: 'disk.qcow2', device: 'disk', bus: 'virtio', format: 'qcow2', sizeGb: 8},
		{id: 'seed', role: 'seed', file: 'seed.iso', device: 'cdrom', bus: 'sata', format: 'raw'},
	],
}

test('a move onto this server gives libvirt the disk path', async () => {
	const {root, machines} = await moveHarness({...stopped, layout: remoteLayout, boot: ['disk0']})
	try {
		const result = await machines.procedures['machines.move'].run({id: 'abcd1234', hostId: 'server', mode: 'offline'})
		assert.deepEqual(result, {id: 'abcd1234', hostId: 'server'})
		const dir = join(root, 'data', 'machines', 'vms', 'abcd1234')
		const disk = join(dir, 'disk.qcow2')
		const saved = JSON.parse(await readFile(join(root, 'data', 'machines', 'machines.json'), 'utf8'))
		const row = saved.machines.find((item) => item.id === 'abcd1234')
		assert.equal(row.hostId, 'server')
		assert.equal(row.layout.disks.find((d) => d.id === 'disk0').file, disk)
		assert.equal(row.layout.disks.find((d) => d.id === 'seed').file, join(dir, 'seed.iso'))
		const xml = await readFile(join(dir, 'domain.xml'), 'utf8')
		assert.ok(xml.includes(`<source file='${disk}'/>`))
		assert.ok(xml.includes(`<source startupPolicy='optional' file='${join(dir, 'seed.iso')}'/>`))
	} finally {
		await rm(root, {recursive: true, force: true})
	}
})

test('a server machine saved with a bare disk name is pointed at the file on load', async () => {
	const root = await mkdtemp(join(os.tmpdir(), 'move-vm-anchor-'))
	const data = join(root, 'data')
	await mkdir(join(data, 'machines'), {recursive: true})
	await writeFile(
		join(data, 'machines', 'machines.json'),
		JSON.stringify({machines: [{...stopped, hostId: 'server', layout: {...remoteLayout, disks: [...remoteLayout.disks, {id: 'disk1', file: '..', device: 'disk', bus: 'virtio', format: 'qcow2', sizeGb: 1}]}, boot: ['disk0']}]}),
	)
	const calls = []
	const machines = createMachines({
		dataDir: data,
		run: async (cmd, args) => {
			calls.push([cmd, ...(args ?? [])])
			return cmd === 'virsh' ? '10\n' : ''
		},
		kvmDevice: join(root, 'no-kvm'),
		connector: {list: async () => [], call: async () => ({})},
	})
	try {
		await machines.ready
		const dir = join(data, 'machines', 'vms', 'abcd1234')
		const disk = join(dir, 'disk.qcow2')
		const saved = JSON.parse(await readFile(join(data, 'machines', 'machines.json'), 'utf8'))
		assert.equal(saved.machines[0].layout.disks.find((d) => d.id === 'disk0').file, disk)
		assert.equal(saved.machines[0].layout.disks.find((d) => d.id === 'disk1').file, '..')
		const xml = await readFile(join(dir, 'domain.xml'), 'utf8')
		assert.ok(xml.includes(`<source file='${disk}'/>`))
		assert.equal(calls.some((args) => args[0] === 'virsh' && args.includes('define')), true)
	} finally {
		await rm(root, {recursive: true, force: true})
	}
})

test('a virtual machine move answers before the copy and keeps going', async () => {
	let releaseBackup
	const held = new Promise((resolve) => {
		releaseBackup = resolve
	})
	const {root, machines, calls} = await moveHarness(stopped, {holdBackup: held})
	try {
		const result = await Promise.race([
			machines.procedures['machines.move'].run({id: 'abcd1234', hostId: B, mode: 'offline'}, {req: {}}),
			new Promise((_, reject) => setTimeout(() => reject(new Error('the move waited for the copy')), 200)),
		])
		assert.deepEqual(result, {id: 'abcd1234', hostId: B, jobId: null})
		assert.equal(calls.some((call) => call.name === 'vm-undefine'), false)
		await assert.rejects(() => machines.procedures['machines.move'].run({id: 'abcd1234', hostId: B, mode: 'offline'}, {req: {}}), /busy/)
		releaseBackup()
		const start = Date.now()
		while (!calls.some((call) => call.name === 'vm-undefine')) {
			if (Date.now() - start > 5000) throw new Error('the move did not finish after the screen left')
			await new Promise((resolve) => setTimeout(resolve, 10))
		}
		const saved = JSON.parse(await readFile(join(root, 'data', 'machines', 'machines.json'), 'utf8'))
		assert.equal(saved.machines.find((row) => row.id === 'abcd1234').hostId, B)
	} finally {
		releaseBackup()
		await rm(root, {recursive: true, force: true})
	}
})
