import assert from 'node:assert/strict'
import {test} from 'node:test'

import {transferWidget} from '../web/src/home/transfers.ts'

const job = (kind, state, over = {}) => ({kind, state, ...over})

test('one running file move, one queued guest move, and one failed clip', () => {
	const summary = transferWidget([
		job('file', 'running', {mode: 'move'}),
		job('guest', 'queued', {mode: 'move'}),
		job('clip', 'failed'),
	])
	assert.deepEqual(summary, {count: 2, failed: 1, hide: false, caption: '1 failed'})
})

test('an empty list hides', () => {
	assert.deepEqual(transferWidget([]), {count: 0, failed: 0, hide: true, caption: null})
})

test('only queued and running count, and the caption is the failed count', () => {
	assert.deepEqual(transferWidget([
		job('upload', 'running'),
		job('file', 'paused'),
		job('file', 'done'),
		job('clip', 'cancelled'),
		job('guest', 'done', {progress: {done: 1, total: 2}}),
	]), {count: 1, failed: 0, hide: false, caption: null})
	assert.deepEqual(transferWidget([
		job('clip', 'failed'),
		job('upload', 'failed'),
		job('file', 'done'),
	]), {count: 0, failed: 2, hide: false, caption: '2 failed'})
})
