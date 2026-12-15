// Your own images for network boot (omarchyd/netboot-images.mjs, netboot-guest.mjs): publishing a
// machine, versions, the start scripts, and sharing. The sharing test runs only where QEMU's
// qemu-storage-daemon and qemu-img are installed.
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {execFileSync} from 'node:child_process'
import {copyFile, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import net from 'node:net'

import {createNetbootImages, hostName, imageScript, menuLabel} from '../omarchyd/netboot-images.mjs'
import {PREPARE_SCRIPT, parsePrepare} from '../omarchyd/netboot-guest.mjs'
import {bootScript} from '../omarchyd/netboot.mjs'

const has = (cmd) => {
	try {
		execFileSync(cmd, ['--version'], {stdio: 'ignore'})
		return true
	} catch {
		return false
	}
}

async function withDir(fn) {
	const dir = await mkdtemp(join(tmpdir(), 'modc-nbimg-'))
	try {
		return await fn(dir)
	} finally {
		await rm(dir, {recursive: true, force: true})
	}
}

const PREP_OK = 'modc-os Ubuntu 24.04 LTS\nmodc-kernel /boot/vmlinuz-6.8.0-31-generic\nmodc-initrd /boot/initrd.img-6.8.0-31-generic\nmodc-root UUID=6f1a2b3c-4d5e-4f60-8a1b-2c3d4e5f6a7b\nmodc-args console=tty0 quiet "evil $(x)" root=/dev/sdz\nmodc-ok\n'

/** A machine whose guest agent answers like a prepared Ubuntu machine. */
function fakeMachine(dir, {prep = PREP_OK, running = true} = {}) {
	const calls = []
	let state = running ? 'running' : 'stopped'
	const files = {'/boot/vmlinuz-6.8.0-31-generic': Buffer.alloc(5000, 1), '/boot/initrd.img-6.8.0-31-generic': Buffer.alloc(7 * 1024 * 1024, 2)}
	const src = {
		name: 'Lab desktop VM',
		firmware: 'efi',
		disk: {file: join(dir, 'vm-disk.qcow2')},
		agent: {
			ping: async () => calls.push('ping'),
			exec: async ({path, args, input}) => (calls.push(['exec', path, args, input?.slice(0, 9)]), {pid: 7}),
			status: async () => ({exited: true, exitcode: 0, out: prep, err: ''}),
			readFile: async (path, onChunk) => {
				calls.push(['read', path])
				const buf = files[path]
				for (let i = 0; i < buf.length; i += 3 * 1024 * 1024) await onChunk(buf.subarray(i, i + 3 * 1024 * 1024))
				return buf.length
			},
		},
		state: async () => state,
		shutdown: async () => (calls.push('shutdown'), (state = 'stopped')),
		start: async () => (calls.push('start'), (state = 'running')),
	}
	return {src, calls, files, setState: (s) => (state = s)}
}

// qemu-img stand-in: convert copies, create writes a small file.
const fakeRun = (log = []) => async (cmd, args) => {
	log.push([cmd, ...args])
	if (cmd === 'qemu-img' && args[0] === 'convert') await copyFile(args.at(-2), args.at(-1))
	if (cmd === 'qemu-img' && args[0] === 'create') await writeFile(args[args.indexOf('-F') + 2], 'overlay')
	return ''
}

async function waitJob(images) {
	for (let i = 0; i < 200; i++) {
		const s = await images.status()
		if (s.job?.done) return s
		await new Promise((r) => setTimeout(r, 10))
	}
	throw new Error('the job didn’t finish')
}

test('names: hostnames from labels, menu labels without anything iPXE would expand', () => {
	assert.equal(hostName('Desk One', 'aa:bb:cc:00:11:22'), 'desk-one')
	assert.equal(hostName('Kid’s PC!!', 'aa:bb:cc:00:11:22'), 'kid-s-pc')
	assert.equal(hostName('', 'aa:bb:cc:00:11:22'), 'modc-001122')
	assert.equal(hostName('Ünïcode', 'x'), 'unicode')
	assert.equal(menuLabel('Lab ${evil} \\ desktop — new'), 'Lab evil desktop  new'.replace('  ', ' '))
	assert.equal(menuLabel(''), 'Image')
})

test('the prepare script is plain sh for Debian and Ubuntu, and its answer is read strictly', () => {
	assert.match(PREPARE_SCRIPT, /^#!\/bin\/sh\n/)
	execFileSync('sh', ['-n'], {input: PREPARE_SCRIPT})
	assert.match(PREPARE_SCRIPT, /scripts\/local-top\/modc-netboot/)
	assert.match(PREPARE_SCRIPT, /Type ERASE to continue/)
	assert.match(PREPARE_SCRIPT, /\[ "\$mode" = install \] \|\| exit 0/, 'the installer does nothing unless asked')
	const ok = parsePrepare(PREP_OK)
	assert.equal(ok.ok, true)
	assert.equal(ok.root, 'UUID=6f1a2b3c-4d5e-4f60-8a1b-2c3d4e5f6a7b')
	assert.deepEqual(ok.args, ['console=tty0', 'quiet'], 'only plain words, and never root= or other boot settings')
	assert.equal(parsePrepare('modc-error unsupported fedora').message, 'Only Debian and Ubuntu machines can be published so far.')
	assert.equal(parsePrepare('modc-error apt-update').ok, false)
	assert.equal(parsePrepare('half way').message, 'Preparing didn’t finish.')
	assert.equal(parsePrepare(PREP_OK.replace('UUID=6f1a2b3c-4d5e-4f60-8a1b-2c3d4e5f6a7b', 'UUID=x;reboot')).ok, false)
	assert.equal(parsePrepare(PREP_OK.replace('/boot/vmlinuz', '/etc/shadow')).ok, false)
})

test('the start script: kernel and initrd over HTTP, the disk over NBD, the install words only to install', () => {
	const common = {serverIp: '192.168.25.80', httpPort: 8069, nbdPort: 10809, imageId: '0123456789', version: 'v2', root: 'UUID=abc', args: ['console=tty0'], name: 'desk-one', id: 'f00d', label: 'Lab ${x} desktop'}
	const runScript = imageScript({...common, mode: 'run', exportName: 'run-aa'})
	assert.match(runScript, /^kernel http:\/\/192\.168\.25\.80:8069\/i\/0123456789\/v2\/vmlinuz initrd=initrd\.img root=UUID=abc ro console=tty0 ip=dhcp nbdroot=192\.168\.25\.80:10809\/run-aa nbddev=\/dev\/nbd0 nbd\.max_part=16 modc\.mode=run modc\.id=f00d modc\.name=desk-one \|\| goto failed$/m)
	assert.match(runScript, /^initrd http:\/\/192\.168\.25\.80:8069\/i\/0123456789\/v2\/initrd\.img \|\| goto failed$/m)
	assert.doesNotMatch(runScript, /modc\.label|\$\{x\}/)
	const inst = imageScript({...common, mode: 'install', exportName: 'img-bb'})
	assert.match(inst, /modc\.mode=install .*modc\.label=Lab_x_desktop plymouth\.enable=0/)
	// On the menu: run on any 64-bit PC, install only where the firmware matches.
	const menu = bootScript({images: [{id: '0123456789', name: 'Lab desktop', firmware: 'bios'}]})
	assert.match(menu, /^iseq \$\{arch\} x86_64 && item modc_run_0123456789 \$\{space\} Lab desktop: run from this server \|\|$/m)
	assert.match(menu, /^iseq \$\{arch\} x86_64 && iseq \$\{platform\} pcbios && item modc_install_0123456789 /m)
	assert.match(menu, /^chain modc\/run\/0123456789\/\$\{netX\/mac:hexraw\}\.ipxe \|\| goto modc_failed$/m)
	assert.doesNotMatch(bootScript({images: [{id: '../etc', name: 'x'}]}), /etc/, 'ids are checked')
	assert.match(bootScript({pick: 'install:0123456789', images: [{id: '0123456789', name: 'L', firmware: 'efi'}]}), /^set modc_pick modc_install_0123456789\ngoto modc_go$/m)
})

test('publishing prepares the machine, copies its start-up files and disk, and starts it again', async () => {
	await withDir(async (dataDir) => {
		await writeFile(join(dataDir, 'vm-disk.qcow2'), 'the disk')
		const m = fakeMachine(dataDir)
		const ran = []
		const images = createNetbootImages({dataDir, machineSource: async () => m.src, run: fakeRun(ran), log: () => {}, waitMs: {shutdown: 1000, prepare: 1000, poll: 1}})
		await assert.rejects(images.publish({machineId: 'vm1', name: ''}), /name/)
		await images.publish({machineId: 'vm1', name: 'Lab desktop'})
		const s = await waitJob(images)
		assert.equal(s.job.error, null)
		assert.equal(s.images.length, 1)
		const img = s.images[0]
		assert.match(img.id, /^[0-9a-f]{10}$/)
		assert.deepEqual([img.name, img.os, img.firmware, img.version], ['Lab desktop', 'Ubuntu 24.04 LTS', 'efi', 1])
		assert.deepEqual(m.calls.slice(0, 2), ['ping', ['exec', '/bin/sh', ['-s'], '#!/bin/sh']])
		assert.deepEqual(
			m.calls.filter((c) => typeof c === 'string').slice(1),
			['shutdown', 'start'],
			'shut down to copy, started again',
		)
		const dir = join(dataDir, 'netboot', 'images', img.id, 'v1')
		assert.equal((await stat(join(dir, 'initrd.img'))).size, m.files['/boot/initrd.img-6.8.0-31-generic'].length)
		assert.equal(await readFile(join(dir, 'disk.qcow2'), 'utf8'), 'the disk')
		assert.deepEqual(ran[0], ['qemu-img', 'convert', '-O', 'qcow2', join(dataDir, 'vm-disk.qcow2'), join(`${dir}.part`, 'disk.qcow2')])
		await assert.rejects(images.publish({machineId: 'vm1', name: 'lab DESKTOP'}), /already an image/)

		// A new version replaces the old one, which nothing uses.
		await images.publish({machineId: 'vm1', imageId: img.id})
		const s2 = await waitJob(images)
		assert.equal(s2.images[0].version, 2)
		await assert.rejects(stat(join(dataDir, 'netboot', 'images', img.id, 'v1')))
		assert.ok(await stat(join(dataDir, 'netboot', 'images', img.id, 'v2', 'disk.qcow2')))

		await images.rename({imageId: img.id, name: 'Lab'})
		assert.equal((await images.status()).images[0].name, 'Lab')
		await images.remove({imageId: img.id})
		assert.deepEqual((await images.status()).images, [])
		await assert.rejects(stat(join(dataDir, 'netboot', 'images', img.id)))
	})
})

test('a machine that can’t be prepared is left running and untouched', async () => {
	await withDir(async (dataDir) => {
		await writeFile(join(dataDir, 'vm-disk.qcow2'), 'the disk')
		const m = fakeMachine(dataDir, {prep: 'modc-error unsupported fedora\n'})
		const images = createNetbootImages({dataDir, machineSource: async () => m.src, run: fakeRun(), log: () => {}, waitMs: {shutdown: 1000, prepare: 1000, poll: 1}})
		await images.publish({machineId: 'vm1', name: 'Fedora box'})
		const s = await waitJob(images)
		assert.equal(s.job.error, 'Only Debian and Ubuntu machines can be published so far.')
		assert.equal(m.calls.includes('shutdown'), false)
		assert.deepEqual(s.images, [])
		const stopped = fakeMachine(dataDir, {running: false})
		const images2 = createNetbootImages({dataDir, machineSource: async () => stopped.src, run: fakeRun(), log: () => {}, waitMs: {shutdown: 1000, prepare: 1000, poll: 1}})
		await images2.publish({machineId: 'vm1', name: 'Off box'})
		assert.match((await waitJob(images2)).job.error, /Start Lab desktop VM first/)
	})
})

test('a machine that won’t shut down isn’t forced, and is left running', async () => {
	await withDir(async (dataDir) => {
		const m = fakeMachine(dataDir)
		m.src.shutdown = async () => m.calls.push('shutdown')
		const images = createNetbootImages({dataDir, machineSource: async () => m.src, run: fakeRun(), log: () => {}, waitMs: {shutdown: 30, prepare: 1000, poll: 5}})
		await images.publish({machineId: 'vm1', name: 'Stubborn'})
		assert.match((await waitJob(images)).job.error, /didn’t shut down/)
		assert.equal(m.calls.includes('start'), false, 'still running: nothing to start')
	})
})

const freePort = () =>
	new Promise((resolve) => {
		const s = net.createServer().listen(0, '127.0.0.1', () => {
			const p = s.address().port
			s.close(() => resolve(p))
		})
	})

test('sharing: each computer gets its own disk on this server, the image is read-only, HTTP serves only kernels and initrds', {skip: !has('qemu-storage-daemon') || !has('qemu-img')}, async () => {
	await withDir(async (dataDir) => {
		execFileSync('qemu-img', ['create', '-q', '-f', 'qcow2', join(dataDir, 'vm-disk.qcow2'), '64M'])
		const m = fakeMachine(dataDir)
		const ports = {nbd: await freePort(), http: await freePort()}
		const run = (cmd, args) => Promise.resolve(execFileSync(cmd, args).toString())
		const images = createNetbootImages({dataDir, machineSource: async () => m.src, ports, run, log: () => {}, waitMs: {shutdown: 1000, prepare: 1000, poll: 1}})
		try {
			await images.publish({machineId: 'vm1', name: 'Lab desktop'})
			const {images: list} = await waitJob(images)
			const id = list[0].id
			await images.startServing()
			const allowed = (mac) => (mac === 'aa:bb:cc:00:11:22' ? {name: 'Desk One'} : null)
			assert.equal(await images.script(`modc/run/${id}/112233445566.ipxe`, {serverIp: '127.0.0.1', who: allowed}), null, 'not an allowed computer')
			const runText = await images.script(`modc/run/${id}/aabbcc001122.ipxe`, {serverIp: '127.0.0.1', who: allowed})
			const exportName = /nbdroot=127\.0\.0\.1:\d+\/(run-[0-9a-f]{32})/.exec(runText)[1]
			assert.match(runText, /modc\.name=desk-one/)
			const again = await images.script(`modc/run/${id}/aabbcc001122.ipxe`, {serverIp: '127.0.0.1', who: allowed})
			assert.ok(again.includes(exportName), 'the same disk next time')
			const info = JSON.parse(execFileSync('qemu-img', ['info', '--output=json', `nbd://127.0.0.1:${ports.nbd}/${exportName}`]).toString())
			assert.equal(info['virtual-size'], 64 * 1024 * 1024)
			// The image itself is shared read-only for installs.
			const inst = await images.script(`modc/install/${id}/aabbcc001122.ipxe`, {serverIp: '127.0.0.1', who: allowed})
			const base = /nbdroot=127\.0\.0\.1:\d+\/(img-[0-9a-f]{32})/.exec(inst)[1]
			if (has('qemu-io')) {
				let refused = ''
				try {
					execFileSync('qemu-io', ['-f', 'raw', '-c', 'write 0 512', `nbd://127.0.0.1:${ports.nbd}/${base}`], {stdio: 'pipe'})
				} catch (e) {
					refused = String(e.stderr ?? e.message)
				}
				assert.match(refused, /read.only|not permitted|Permission/i, 'the image itself is read-only')
			}
			const st = await images.status()
			assert.deepEqual(
				st.disks.map((d) => [d.mac, d.imageId, d.version]),
				[['aa:bb:cc:00:11:22', id, 1]],
			)
			// HTTP.
			const get = async (path) => {
				const r = await fetch(`http://127.0.0.1:${ports.http}${path}`)
				return [r.status, r.status === 200 ? (await r.arrayBuffer()).byteLength : 0]
			}
			assert.deepEqual(await get(`/i/${id}/v1/vmlinuz`), [200, 5000])
			assert.deepEqual(await get(`/i/${id}/v1/disk.qcow2`), [404, 0])
			assert.deepEqual(await get(`/i/${id}/v1/../../images.json`), [404, 0])
			assert.deepEqual(await get(`/i/${id}/v9/vmlinuz`), [404, 0])
			// A new version keeps the old one while a computer's disk builds on it; starting fresh lets it go.
			await images.publish({machineId: 'vm1', imageId: id})
			await waitJob(images)
			assert.ok(await stat(join(dataDir, 'netboot', 'images', id, 'v1', 'disk.qcow2')))
			assert.equal((await images.status()).disks[0].behind, true)
			await images.resetDisk({mac: 'aa:bb:cc:00:11:22', imageId: id})
			await assert.rejects(stat(join(dataDir, 'netboot', 'images', id, 'v1')))
			assert.deepEqual((await images.status()).disks, [])
		} finally {
			await images.stopServing()
		}
	})
})
