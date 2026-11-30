import assert from 'node:assert/strict'
import {test} from 'node:test'

import {canClearTransfer, transferCounts} from '../web/src/transfers/counts.ts'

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
