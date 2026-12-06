// Busiest port as a percent of its link. No speed means a byte rate, and no new sampler.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'

import {linkMegabits, saveLinkSpeed} from '../omarchyd/link-speed.mjs'
import {busiestPort, linkUtilization, networkCaption, networkReading} from '../web/src/home/network.ts'

const network = readFileSync(new URL('../web/src/home/network.ts', import.meta.url), 'utf8')
const speed = readFileSync(new URL('../omarchyd/link-speed.mjs', import.meta.url), 'utf8')

test('1000 megabits at 50 MB/s is about 40 percent and not saturated', () => {
	const used = linkUtilization({rx: 50_000_000, tx: 0, megabits: 1000})
	assert.ok(used.percent != null && Math.abs(used.percent - 40) < 0.1)
	assert.equal(used.saturated, false)
	assert.equal(used.rate, 50_000_000)
	const split = linkUtilization({rx: 50_000_000, tx: 25_000_000, megabits: 1000})
	assert.equal(split.rate, 50_000_000)
	assert.ok(split.percent != null && Math.abs(split.percent - 40) < 0.1)
})

test('no speed returns the rate, with no percent and not saturated', () => {
	const used = linkUtilization({rx: 50_000_000, tx: 0, megabits: null})
	assert.equal(used.percent, null)
	assert.equal(used.saturated, false)
	assert.equal(used.rate, 50_000_000)
	const idle = linkUtilization({rx: null, tx: null, megabits: 1000})
	assert.deepEqual(idle, {percent: null, rate: null, saturated: false})
})

test('saturated is true at 90 percent of a known link and false below', () => {
	const at = linkUtilization({rx: 112_500_000, tx: 0, megabits: 1000})
	assert.ok(at.percent != null && at.percent >= 90 && Math.abs(at.percent - 90) < 0.1)
	assert.equal(at.saturated, true)
	const below = linkUtilization({rx: 111_250_000, tx: 0, megabits: 1000})
	assert.ok(below.percent != null && below.percent < 90)
	assert.equal(below.saturated, false)
})

test('a reported speed wins, and admin megabits are used only when the report is missing', () => {
	assert.equal(linkMegabits(1000, 100), 1000)
	assert.equal(linkMegabits(2.5, 1000), 2.5)
	assert.equal(linkMegabits(null, 1000), 1000)
	assert.equal(linkMegabits(undefined, 100), 100)
	assert.equal(linkMegabits(0, 100), 100)
	assert.equal(linkMegabits(-5, 2500), 2500)
	assert.equal(linkMegabits(Number.NaN, 100), 100)
	assert.equal(linkMegabits('1000', 100), 100)
	assert.equal(linkMegabits(null, null), null)
	assert.equal(linkMegabits(null, 0), null)
	assert.equal(linkMegabits(null, 1.5), null)
	assert.equal(linkMegabits(null, -1000), null)
	const cases = [
		[1000, 100],
		[null, 1000],
		[0, 100],
		[-1, 2500],
		[null, null],
		[1.5, 100],
		[null, 1.5],
	]
	for (const [reported, admin] of cases) {
		const resolved = linkMegabits(reported, admin)
		const port = busiestPort([
			{
				machineId: 'm',
				name: 'nas',
				rx: 50_000_000,
				tx: 0,
				reportedMegabits: typeof reported === 'number' ? reported : null,
				adminMegabits: typeof admin === 'number' ? admin : null,
				points: [],
			},
		])
		assert.equal(port?.megabits ?? null, resolved)
	}
	const reported = busiestPort([
		{
			machineId: 'nas',
			name: 'nas',
			rx: 50_000_000,
			tx: 0,
			reportedMegabits: 1000,
			adminMegabits: 100,
			points: [],
		},
	])
	assert.ok(reported.percent != null && Math.abs(reported.percent - 40) < 0.1)
	assert.equal(reported.megabits, 1000)
	assert.equal(reported.saturated, false)
})

test('admin speed is stored per machine id as a positive integer of megabits', () => {
	const one = saveLinkSpeed(null, {machineId: 'nas', megabits: 1000})
	assert.deepEqual(one, {nas: 1000})
	const two = saveLinkSpeed(one, {machineId: 'desk', megabits: 100})
	assert.deepEqual(two, {nas: 1000, desk: 100})
	assert.deepEqual(saveLinkSpeed(two, {machineId: 'desk', megabits: 100.5}), two)
	assert.deepEqual(saveLinkSpeed(two, {machineId: 'desk', megabits: 0}), two)
	assert.deepEqual(saveLinkSpeed(two, {machineId: 'desk', megabits: -100}), two)
	assert.equal(saveLinkSpeed(one, {machineId: 'nas', megabits: null}), null)
	const kept = saveLinkSpeed(two, {machineId: 'nas', megabits: null})
	assert.deepEqual(kept, {desk: 100})
	assert.deepEqual(one, {nas: 1000})
	assert.deepEqual(saveLinkSpeed({nas: 1000, bad: 1.5, '': 10}, {machineId: 'other', megabits: 'no'}), {nas: 1000})
})

test('95 percent of a known link beats a faster byte rate on an unknown link', () => {
	const port = busiestPort([
		{
			machineId: 'fast',
			name: 'fast',
			rx: 400_000_000,
			tx: 0,
			reportedMegabits: null,
			adminMegabits: null,
			points: [{netRx: 400_000_000, netTx: 0}],
		},
		{
			machineId: 'nas',
			name: 'nas',
			rx: 118_750_000,
			tx: 0,
			reportedMegabits: null,
			adminMegabits: 1000,
			points: [
				{t: 1, cpu: 10, netRx: 118_750_000, netTx: 0},
				{t: 2, netRx: null, netTx: null},
				{t: 3, netRx: 0, netTx: 0},
				{at: 4, netRx: 50_000_000, netTx: 10_000_000},
			],
		},
	])
	assert.equal(port.machineId, 'nas')
	assert.equal(port.name, 'nas')
	assert.ok(port.percent != null && Math.abs(port.percent - 95) < 0.1)
	assert.equal(port.saturated, true)
	assert.equal(port.rate, 118_750_000)
	assert.equal(port.megabits, 1000)
	assert.deepEqual(port.line, [95, 0, 40])
	assert.equal(networkCaption(port.name, port.megabits), 'nas · 1 Gbps')
	const reading = networkReading([
		{
			machineId: 'nas',
			name: 'nas',
			rx: 118_750_000,
			tx: 0,
			reportedMegabits: 1000,
			adminMegabits: null,
			points: [{netRx: 118_750_000, netTx: 0}],
		},
	])
	assert.equal(reading.caption, 'nas · 1 Gbps')
	assert.equal(reading.label.includes('saturated'), false)
	assert.match(reading.label, /95/)
})

test('with no link speed the fastest rate is shown and the line stays bytes per second', () => {
	const port = busiestPort([
		{
			machineId: 'slow',
			name: 'slow',
			rx: 1000,
			tx: 0,
			reportedMegabits: null,
			adminMegabits: null,
			points: [{netRx: 1000, netTx: 0}],
		},
		{
			machineId: 'fast',
			name: 'fast',
			rx: 400_000_000,
			tx: 50,
			reportedMegabits: null,
			adminMegabits: null,
			points: [
				{netRx: 400_000_000, netTx: 50},
				{netRx: null, netTx: null},
				{netRx: 8, netTx: null},
			],
		},
	])
	assert.equal(port.machineId, 'fast')
	assert.equal(port.percent, null)
	assert.equal(port.saturated, false)
	assert.equal(port.rate, 400_000_000)
	assert.equal(port.megabits, null)
	assert.deepEqual(port.line, [400_000_000, 8])
	assert.equal(networkCaption(port.name, port.megabits), 'fast')
	const reading = networkReading([
		{
			machineId: 'fast',
			name: 'fast',
			rx: 400_000_000,
			tx: 0,
			reportedMegabits: null,
			adminMegabits: null,
			points: [],
		},
	])
	assert.equal(reading.percent, null)
	assert.equal(reading.label.includes('%'), false)
	assert.equal(reading.label.toLowerCase().includes('saturated'), false)
	assert.equal(reading.rate, 400_000_000)
	assert.equal(busiestPort([]), null)
	assert.equal(
		busiestPort([
			{machineId: 'nas', name: 'nas', rx: 0, tx: 0, reportedMegabits: 1000, adminMegabits: null, points: [{netRx: 0, netTx: 0}]},
		]),
		null,
	)
	assert.equal(networkReading([]), null)
})

test('the day line comes from history already stored, not a new sampler', () => {
	assert.match(network, /system\.history/)
	assert.match(network, /swarm\.history/)
	assert.match(network, /netRx/)
	assert.match(network, /netTx/)
	assert.equal(/\bsetInterval\b|\bcreateSampler\b|\bnoteHistory\b/.test(`${network}\n${speed}`), false)
	assert.equal(networkCaption('nas', 100), 'nas · 100 Mbps')
	assert.equal(networkCaption('nas', 2500), 'nas · 2.5 Gbps')
})
