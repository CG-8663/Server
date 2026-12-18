// Extra guest monitors are real virtio heads, each on its own VNC socket.
// They are chosen while the machine is off. This QEMU cannot add a head after start.
import assert from 'node:assert/strict'
import {mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import net from 'node:net'
import os from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'

import {createMachines} from '../omarchyd/machines.mjs'

const id = 'abcd1234'

function listen(path) {
	return new Promise((resolve) => {
		const server = net.createServer()
		server.listen(path, () => resolve(server))
	})
}

test('a stopped machine can have up to four virtio monitors, each with its own screen socket', async () => {
	const root = await mkdtemp(join(os.tmpdir(), 'omarchyd-monitors-'))
	const servers = []
	try {
		const dataDir = join(root, 'data')
		const vm = join(dataDir, 'machines', 'vms', id)
		await mkdir(vm, {recursive: true})
		await writeFile(
			join(dataDir, 'machines', 'machines.json'),
			JSON.stringify({
				machines: [{
					id,
					name: 'Desk',
					osId: 'x',
					cores: 1,
					memoryGb: 1,
					memoryMb: 1024,
					diskSizeGb: 10,
					portForwards: [],
					createdAt: 1,
					mac: '52:54:00:11:22:33',
					boot: ['disk0'],
					layout: {firmware: 'bios', machineType: 'q35', nic: 'virtio', video: 'vga', disks: []},
				}],
			}),
		)
		let xml = ''
		let running = false
		const run = async (cmd, args = []) => {
			if (cmd === 'qemu-system-x86_64') return 'name "virtio-vga", bus PCI\n'
			if (cmd !== 'virsh') return ''
			const a = args[0] === '-c' ? args.slice(2) : args
			if (a[0] === 'define') xml = await readFile(a[1], 'utf8')
			if (a[0] === 'start') running = true
			if (a[0] === 'list') return running ? ` Id   Name   State\n------------------\n -    omarchy-${id}   running\n` : ' Id   Name   State\n------------------\n'
			if (a[0] === 'domuuid') throw new Error('no domain')
			return ''
		}
		const machines = createMachines({dataDir, run, kvmDevice: join(root, 'no-kvm')})
		await machines.ready
		await assert.rejects(machines.procedures['machines.updateHardware'].run({id, monitors: 5}), /between 1 and 4/)
		await machines.procedures['machines.updateHardware'].run({id, monitors: 3})
		assert.match(xml, /<video><model type='virtio' heads='3'\/><\/video>/)
		assert.match(xml, new RegExp(`<graphics type='vnc' socket='[^']*${id}/vnc\\.sock'/>`))
		assert.match(xml, /vnc=unix:[^']*vnc-1\.sock,head=1/)
		assert.match(xml, /vnc=unix:[^']*vnc-2\.sock,head=2/)
		assert.doesNotMatch(xml, /vnc-3\.sock/)
		const saved = JSON.parse(await readFile(join(dataDir, 'machines', 'machines.json'), 'utf8')).machines[0]
		assert.equal(saved.monitors, 3)
		assert.equal(saved.layout.video, 'virtio')
		const details = await machines.procedures['machines.details'].run({id})
		assert.equal(details.hardware.monitors, 3)
		const listed = (await machines.procedures['machines.list'].run()).find((row) => row.id === id)
		assert.equal(listed.monitors, 3)
		servers.push(await listen(join(vm, 'vnc.sock')), await listen(join(vm, 'vnc-1.sock')), await listen(join(vm, 'vnc-2.sock')))
		assert.equal(await machines.vncSocket(id), join(vm, 'vnc.sock'))
		assert.equal(await machines.vncSocket(`${id}.2`), join(vm, 'vnc-1.sock'))
		assert.equal(await machines.vncSocket(`${id}.3`), join(vm, 'vnc-2.sock'))
		await assert.rejects(machines.vncSocket(`${id}.4`), /isn’t running|doesn’t exist/)
		await machines.procedures['machines.start'].run({id})
		await assert.rejects(machines.procedures['machines.updateHardware'].run({id, monitors: 2}), /Shut down Desk first/)
		assert.equal(JSON.parse(await readFile(join(dataDir, 'machines', 'machines.json'), 'utf8')).machines[0].monitors, 3)
	} finally {
		for (const server of servers) server.close()
		await rm(root, {recursive: true, force: true})
	}
})
