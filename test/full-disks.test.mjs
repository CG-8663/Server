// A disk the owner has said is meant to be full. Its full-disk alert stays quiet, and comes
// back when the disk gets fuller than it was when they said so.
import assert from 'node:assert/strict'
import {createHash, randomBytes} from 'node:crypto'
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises'
import http from 'node:http'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'

import WebSocket from 'ws'

import {createConnector} from '../omarchyd/connector.mjs'
import {createFullDisks} from '../omarchyd/full-disks.mjs'
import {expectedFull, fullDiskKey, pruneFullDisks, saveFullDisk} from '../omarchyd/full-disk.mjs'

test('a disk is remembered by its computer and its mount', () => {
	const key = fullDiskKey('94a158864b0e', '/mnt/kiwix')
	assert.equal(key, '94a158864b0e\u0000/mnt/kiwix')
	assert.notEqual(key, fullDiskKey('94a158864b0e', '/mnt/other'))
	assert.notEqual(key, fullDiskKey('5bfcc1ba8ea0', '/mnt/kiwix'))
	// A key needs both halves. An empty mount would silence every disk on the computer.
	assert.equal(fullDiskKey('', '/mnt/kiwix'), '')
	assert.equal(fullDiskKey('94a158864b0e', ''), '')
	assert.equal(fullDiskKey('   ', '/mnt/kiwix'), '')
	assert.equal(fullDiskKey('94a158864b0e', 'x'.repeat(5000)), '')
})

test('the alert stays quiet at the fullness the owner accepted, and returns when it grows', () => {
	const accepted = {atPercent: 99, at: 1}
	assert.equal(expectedFull(accepted, 99), true, 'the disk has not moved')
	assert.equal(expectedFull(accepted, 98), true, 'a little was freed, still accepted')
	assert.equal(expectedFull(accepted, 90), true, 'still over the alert line, still accepted')
	assert.equal(expectedFull(accepted, 100), false, 'fuller than accepted: say so')
	// Nothing accepted yet, so nothing is quiet.
	assert.equal(expectedFull(undefined, 99), false)
	assert.equal(expectedFull({}, 99), false)
	// Junk never silences a real alert.
	assert.equal(expectedFull({atPercent: 'lots'}, 99), false)
	assert.equal(expectedFull({atPercent: 99}, null), false)
	assert.equal(expectedFull({atPercent: 140}, 99), false)
})

test('one disk is accepted, others are left alone, and a null clears one', () => {
	const one = saveFullDisk(null, {machineId: 'm1', mount: '/mnt/kiwix', percent: 99, at: 500})
	assert.deepEqual(one, {[fullDiskKey('m1', '/mnt/kiwix')]: {atPercent: 99, at: 500}})

	const two = saveFullDisk(one, {machineId: 'm2', mount: '/', percent: 91, at: 600})
	assert.equal(Object.keys(two).length, 2)
	assert.deepEqual(two[fullDiskKey('m1', '/mnt/kiwix')], {atPercent: 99, at: 500})

	const cleared = saveFullDisk(two, {machineId: 'm1', mount: '/mnt/kiwix', percent: null})
	assert.deepEqual(Object.keys(cleared), [fullDiskKey('m2', '/')])
	assert.equal(saveFullDisk(cleared, {machineId: 'm2', mount: '/', percent: null}), null)

	// A bad percent is not an acceptance, and it does not disturb what is already there.
	assert.deepEqual(saveFullDisk(two, {machineId: 'm1', mount: '/mnt/kiwix', percent: 'full'}), two)
	assert.deepEqual(saveFullDisk(two, {machineId: 'm1', mount: '/mnt/kiwix', percent: 101}), two)
	// Without both halves there is nothing to remember.
	assert.deepEqual(saveFullDisk(two, {machineId: '', mount: '/mnt/kiwix', percent: 99}), two)
})

test('damaged entries are dropped instead of being trusted', () => {
	const kept = saveFullDisk({[fullDiskKey('m1', '/a')]: {atPercent: 'x'}, [fullDiskKey('m2', '/b')]: {atPercent: 95, at: 7}}, {machineId: '', mount: '', percent: 0})
	assert.deepEqual(Object.keys(kept), [fullDiskKey('m2', '/b')])
})

test('pruning drops disks that are no longer live or removed, leaving live ones alone', () => {
	const live = fullDiskKey('m1', '/mnt/archive')
	const gone = fullDiskKey('m1', '/mnt/gone')
	const removed = fullDiskKey('m2', '/')
	const current = {
		[live]: {atPercent: 99, at: 1},
		[gone]: {atPercent: 95, at: 2},
		[removed]: {atPercent: 92, at: 3},
	}
	assert.deepEqual(pruneFullDisks(current, new Set([live])), {[live]: {atPercent: 99, at: 1}})
	assert.equal(pruneFullDisks(current, new Set()), null)
	assert.deepEqual(pruneFullDisks({...current, [live]: {atPercent: 'bad'}}, new Set([live])), null)
})

test('the store keeps an accepted disk across a restart, and silences only that disk', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'full-disks-'))
	// The same two steps the connector takes before it raises a disk alert.
	const quiet = async (store, machineId, mount, percent) => expectedFull((await store.list())[fullDiskKey(machineId, mount)], percent)
	try {
		const store = createFullDisks({dataDir: dir})
		assert.deepEqual(await store.list(), {})

		await store.set({machineId: 'm1', mount: '/mnt/kiwix', percent: 99})
		assert.equal(await quiet(store, 'm1', '/mnt/kiwix', 99), true)
		assert.equal(await quiet(store, 'm1', '/mnt/kiwix', 100), false, 'it got fuller')
		assert.equal(await quiet(store, 'm1', '/', 99), false, 'another disk on the same computer')
		assert.equal(await quiet(store, 'm2', '/mnt/kiwix', 99), false, 'another computer')

		// A second instance reads the same file back, so a restart does not lose it.
		const reopened = createFullDisks({dataDir: dir})
		assert.equal(await quiet(reopened, 'm1', '/mnt/kiwix', 99), true)
		const saved = JSON.parse(await readFile(join(dir, 'full-disks.json'), 'utf8'))
		assert.deepEqual(Object.keys(saved), ['disks'])

		await reopened.set({machineId: 'm1', mount: '/mnt/kiwix', percent: 99})
		await reopened.prune(new Set([fullDiskKey('m1', '/mnt/kiwix')]))
		assert.equal(await quiet(reopened, 'm1', '/mnt/kiwix', 99), true)
		await reopened.prune(new Set())
		assert.deepEqual(await reopened.list(), {})
		await reopened.set({machineId: 'm1', mount: '/mnt/kiwix', percent: null})
		assert.equal(await quiet(reopened, 'm1', '/mnt/kiwix', 99), false)
	} finally {
		await rm(dir, {recursive: true, force: true})
	}
})

test('a damaged store is refused rather than read as empty', async () => {
	const dir = await mkdtemp(join(tmpdir(), 'full-disks-bad-'))
	try {
		await writeFile(join(dir, 'full-disks.json'), '{"disks": {"m1": "not a row"}}')
		const store = createFullDisks({dataDir: dir})
		await assert.rejects(() => store.list(), /damaged/)
		// Refused on read means it is left exactly as the owner left it.
		assert.equal(await readFile(join(dir, 'full-disks.json'), 'utf8'), '{"disks": {"m1": "not a row"}}')
	} finally {
		await rm(dir, {recursive: true, force: true})
	}
})

// The alert itself, through a real connector with a computer connected. A copied or synthetic
// swarm.json is not enough: an agent only counts as online while it is actually connected.
async function withConnectedAgent(disks, run) {
	const dataDir = await mkdtemp(join(tmpdir(), 'full-disks-alert-'))
	const id = 'aabbccddeeff'
	const key = randomBytes(32).toString('base64url')
	const keyHash = createHash('sha256').update(key).digest('hex')
	const allowed = {terminal: true, desktop: false, manage: false, storage: false, backup: false, files: false}
	const metrics = {at: 1, cpu: 5, cores: 4, mem: {total: 1000, used: 100}, swap: {total: 0, used: 0}, disks, net: {rx: 0, tx: 0}, uptime: 10}
	await writeFile(join(dataDir, 'swarm.json'), JSON.stringify({
		agents: [{id, name: 'kept-host', keyHash, allowed, on: {...allowed}, enrolledAt: 1, lastSeen: null, info: {hostname: 'kept-host'}, metrics}],
	}))
	const fullDisks = createFullDisks({dataDir})
	const c = createConnector({dataDir, tlsDir: dataDir, fullDisks})
	const server = http.createServer()
	server.on('upgrade', (req, socket, head) => {
		c.upgradeAgent(req, socket, head).catch(() => socket.destroy())
	})
	await new Promise((r) => server.listen(0, '127.0.0.1', r))
	const ws = new WebSocket(`ws://127.0.0.1:${server.address().port}/`, {headers: {authorization: `Bearer ${id}:${key}`}})
	const until = async (fn, ms = 2000) => {
		const end = Date.now() + ms
		for (;;) {
			const found = await fn()
			if (found) return found
			if (Date.now() > end) return found
			await new Promise((r) => setTimeout(r, 10))
		}
	}
	try {
		await new Promise((resolve, reject) => (ws.once('open', resolve), ws.once('error', reject)))
		const live = await until(async () => (await c.getAlerts(), true))
		assert.ok(live)
		await run({c, fullDisks, id, ws, until})
	} finally {
		ws.terminate()
		c.close()
		await new Promise((r) => server.close(r))
		await rm(dataDir, {recursive: true, force: true})
	}
}

test('an accepted full disk stops alerting while every other disk still reports', async () => {
	await withConnectedAgent(
		[
			{mount: '/mnt/archive', total: 1000, used: 990}, // 99%
			{mount: '/', total: 1000, used: 920}, // 92%
		],
		async ({c, fullDisks, id}) => {
			const before = (await c.getAlerts()).filter((a) => a.kind === 'disk')
			assert.deepEqual(before.map((a) => a.message).sort(), ['kept-host disk / is 92% full', 'kept-host disk /mnt/archive is 99% full'])
			assert.equal(before.find((a) => a.message.includes('/mnt/archive')).severity, 'critical')

			await fullDisks.set({machineId: id, mount: '/mnt/archive', percent: 99})
			const after = (await c.getAlerts()).filter((a) => a.kind === 'disk')
			assert.deepEqual(after.map((a) => a.message), ['kept-host disk / is 92% full'], 'the other disk still reports')
		},
	)
})

test('accepting a disk below its current fullness does not silence it', async () => {
	await withConnectedAgent([{mount: '/mnt/archive', total: 1000, used: 990}], async ({c, fullDisks, id}) => {
		await fullDisks.set({machineId: id, mount: '/mnt/archive', percent: 95})
		const alerts = (await c.getAlerts()).filter((a) => a.kind === 'disk')
		assert.equal(alerts.length, 1, 'it grew past what was accepted, so it still reports')
		assert.equal(alerts[0].severity, 'critical')
	})
})

test('clearing the acceptance brings the alert back', async () => {
	await withConnectedAgent([{mount: '/mnt/archive', total: 1000, used: 990}], async ({c, fullDisks, id}) => {
		await fullDisks.set({machineId: id, mount: '/mnt/archive', percent: 99})
		assert.equal((await c.getAlerts()).filter((a) => a.kind === 'disk').length, 0)
		await fullDisks.set({machineId: id, mount: '/mnt/archive', percent: null})
		assert.equal((await c.getAlerts()).filter((a) => a.kind === 'disk').length, 1)
	})
})

test('a disk that drops below the alert line clears its acceptance, and removed computers are pruned', async () => {
	await withConnectedAgent([{mount: '/mnt/archive', total: 1000, used: 990}], async ({c, fullDisks, id, ws, until}) => {
		await fullDisks.set({machineId: id, mount: '/mnt/archive', percent: 99})
		await fullDisks.set({machineId: 'removed-machine', mount: '/mnt/old', percent: 96})
		assert.equal(Object.keys(await fullDisks.list()).length, 2)
		const metrics = (used) => ({at: 2, cpu: 5, cores: 4, mem: {total: 1000, used: 100}, swap: {total: 0, used: 0}, disks: [{mount: '/mnt/archive', total: 1000, used}], net: {rx: 0, tx: 0}, uptime: 10})
		ws.send(JSON.stringify({op: 'metrics', metrics: metrics(800)}))
		await until(async () => {
			const list = await c.procedures['swarm.list'].run()
			return list.find((a) => a.id === id)?.metrics?.disks?.[0]?.used === 800
		})
		assert.equal((await c.getAlerts()).filter((a) => a.kind === 'disk').length, 0)
		assert.deepEqual(await fullDisks.list(), {}, 'below the alert line and removed computers leave nothing behind')
		ws.send(JSON.stringify({op: 'metrics', metrics: metrics(990)}))
		await until(async () => {
			const list = await c.procedures['swarm.list'].run()
			return list.find((a) => a.id === id)?.metrics?.disks?.[0]?.used === 990
		})
		const alerts = (await c.getAlerts()).filter((a) => a.kind === 'disk')
		assert.equal(alerts.length, 1, 'growing again after dropping below the line alerts normally')
	})
})
