import assert from 'node:assert/strict'
import {mkdtempSync, readFileSync, rmSync, statSync, writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {test} from 'node:test'

import {DAY, WEEK, averagePoints, createDayHistory, pointFrom} from '../omarchyd/dayHistory.mjs'

const MIN = 60_000

// A server whose counters move by a fixed amount each minute: 25% CPU, 6000 bytes in, 1200 out.
function fakeServer(start = 1_700_000_000_000) {
	let t = start
	let n = 0
	const read = async () => {
		n++
		return {
			stat: `cpu  ${n * 250} 0 0 ${n * 750} 0 0 0 0 0 0\ncpu0 1 2 3 4`,
			netDev: `Inter-|   Receive\n face |bytes\n    lo: 999999 0 0 0 0 0 0 0 999999 0 0 0 0 0 0 0\n  eth0: ${n * 6000} 0 0 0 0 0 0 0 ${n * 1200} 0 0 0 0 0 0 0\n`,
			memory: {size: 8000, used: 2000},
			disk: {used: 300, available: 700},
		}
	}
	return {read, now: () => t, advance: (ms) => (t += ms)}
}

async function run(history, server, minutes) {
	for (let i = 0; i < minutes; i++) {
		server.advance(MIN)
		await history.sample()
	}
}

test('a point is the average since the reading before it', async () => {
	const server = fakeServer()
	const history = createDayHistory({now: server.now, read: server.read})
	await history.sample()
	assert.deepEqual(history.points('24h'), [], 'one reading is not a point yet')
	await run(history, server, 2)
	const [first, second] = history.points('24h')
	assert.deepEqual({...first, t: 0}, {t: 0, cpu: 25, memPct: 25, diskPct: 30, netRx: 100, netTx: 20})
	assert.equal(second.t - first.t, MIN)
})

test('the week keeps one point for every five of the day', async () => {
	const server = fakeServer()
	const history = createDayHistory({now: server.now, read: server.read})
	await history.sample()
	await run(history, server, 11)
	assert.equal(history.points('24h').length, 11)
	const week = history.points('7d')
	assert.equal(week.length, 2)
	assert.deepEqual({...week[0], t: 0}, {t: 0, cpu: 25, memPct: 25, diskPct: 30, netRx: 100, netTx: 20})
	assert.equal(week[1].t - week[0].t, WEEK.stepMs)
})

test('the day holds 24 hours and the week 7 days, no more', async () => {
	const server = fakeServer()
	const history = createDayHistory({now: server.now, read: server.read})
	await history.sample()
	await run(history, server, DAY.keep + 30)
	assert.equal(history.points('24h').length, DAY.keep)
	assert.equal(DAY.keep * DAY.stepMs, 24 * 3600_000)
	assert.equal(WEEK.keep * WEEK.stepMs, 7 * 24 * 3600_000)
})

test('a gap (the server slept) leaves a hole and does not average across it', async () => {
	const server = fakeServer()
	const history = createDayHistory({now: server.now, read: server.read})
	await history.sample()
	await run(history, server, 2)
	server.advance(3 * 3600_000)
	await history.sample()
	assert.equal(history.points('24h').length, 2, 'the reading after the gap only restarts the count')
	await run(history, server, 1)
	assert.equal(history.points('24h').length, 3)
	assert.equal(history.points('24h')[2].cpu, 25)
})

test('counters that went backwards (a restart) read as missing, not as a huge rate', () => {
	const prev = {cpu: {idle: 900, total: 1000}, net: {t: 0, rx: 5000, tx: 5000}}
	const cur = {cpu: {idle: 10, total: 20}, netDev: 'a\nb\n  eth0: 100 0 0 0 0 0 0 0 100 0 0 0 0 0 0 0\n', memory: null, disk: null}
	assert.deepEqual(pointFrom(prev, cur, MIN), {t: MIN, cpu: null, memPct: null, diskPct: null, netRx: null, netTx: null})
})

test('a reading missing from every point stays missing in the average', () => {
	const points = [
		{t: 1, cpu: 10, memPct: 50, diskPct: null, netRx: 100, netTx: null},
		{t: 2, cpu: 20, memPct: null, diskPct: null, netRx: 201, netTx: null},
	]
	assert.deepEqual(averagePoints(points, 2), {t: 2, cpu: 15, memPct: 50, diskPct: null, netRx: 151, netTx: null})
})

test('a restart keeps the day and the week; the file is private', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'day-history-'))
	try {
		const server = fakeServer()
		const before = createDayHistory({dataDir: dir, now: server.now, read: server.read})
		await before.sample()
		await run(before, server, 12)
		await before.stop()
		assert.equal(statSync(join(dir, 'day-history.json')).mode & 0o777, 0o600)

		const after = createDayHistory({dataDir: dir, now: server.now, read: server.read})
		await after.load()
		assert.equal(after.points('24h').length, 12)
		assert.equal(after.points('7d').length, 2)

		// Points older than the range are dropped when the file is read again much later.
		server.advance(2 * 24 * 3600_000)
		const later = createDayHistory({dataDir: dir, now: server.now, read: server.read})
		await later.load()
		assert.equal(later.points('24h').length, 0)
		assert.equal(later.points('7d').length, 2)
	} finally {
		rmSync(dir, {recursive: true, force: true})
	}
})

test('a damaged file starts the charts empty and is replaced at the next save', async () => {
	const dir = mkdtempSync(join(tmpdir(), 'day-history-'))
	try {
		const file = join(dir, 'day-history.json')
		for (const text of ['{not json', '{"v":1,"day":[{"t":"x"},null,{"t":1,"cpu":"9"}],"week":"no"}']) {
			writeFileSync(file, text)
			const server = fakeServer()
			const history = createDayHistory({dataDir: dir, now: server.now, read: server.read})
			await history.load()
			assert.deepEqual(history.points('24h'), [])
			assert.deepEqual(history.points('7d'), [])
			await history.sample()
			await run(history, server, 1)
			await history.save()
			assert.equal(JSON.parse(readFileSync(file, 'utf8')).day.length, 1)
		}
	} finally {
		rmSync(dir, {recursive: true, force: true})
	}
})

test('the server answers the day and week from the kept points, and offers 7d on its own page only', () => {
	const server = readFileSync(new URL('../omarchyd/server.mjs', import.meta.url), 'utf8')
	assert.match(server, /createDayHistory\(\{dataDir, home\}\)/)
	assert.match(server, /dayHistory\.points\(range\)/)
	assert.match(server, /void dayHistory\.stop\(\)/)
	const sheet = readFileSync(new URL('../web/src/fleet/ServerSheet.tsx', import.meta.url), 'utf8')
	assert.match(sheet, /SERVER_RANGES: readonly ChartRange\[\] = \['1h', '24h', '7d'\]/)
	const charts = readFileSync(new URL('../web/src/machines/page/HourlyCharts.tsx', import.meta.url), 'utf8')
	assert.match(charts, /ranges = \['1h', '24h'\]/, 'a joined computer keeps a day, so it is offered no week')
})
