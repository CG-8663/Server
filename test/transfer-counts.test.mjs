import assert from 'node:assert/strict'
import {test} from 'node:test'

import {canClearTransfer, transferCounts, transferPercent} from '../web/src/transfers/counts.ts'

const job = (state, over = {}) => ({state, progress: {done: 1, total: 1}, ...over})

test('the title counts work in progress and failures, and a finished transfer can be deleted', () => {
	const counts = transferCounts([
		job('running'),
		job('queued'),
		job('paused'),
		job('failed'),
		job('done', {progress: {done: 1, total: 2}}),
		job('done'),
		job('cancelled'),
	])
	assert.deepEqual(counts, {progress: 3, failed: 2, all: 7})
	assert.equal(canClearTransfer(job('done')), true)
	assert.equal(canClearTransfer(job('failed')), true)
	assert.equal(canClearTransfer(job('cancelled')), true)
	assert.equal(canClearTransfer(job('running')), false)
	assert.equal(canClearTransfer(job('paused')), false)
})

test('a transfer percent is the share of the total, and stays hidden until a total exists', () => {
	assert.equal(transferPercent(0, 0), null)
	assert.equal(transferPercent(0, 4), 0)
	assert.equal(transferPercent(1, 4), 25)
	assert.equal(transferPercent(3, 4), 75)
	assert.equal(transferPercent(4, 4), 100)
	assert.equal(transferPercent(9, 4), 100)
	assert.equal(transferPercent(Number.NaN, 4), null)
})
