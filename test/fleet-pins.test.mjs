import assert from 'node:assert/strict'
import {test} from 'node:test'

import {removePin} from '../web/src/fleet/pins.ts'

const pins = [
	{kind: 'vm', id: 'abc', computer: 'server'},
	{kind: 'machine', id: 'web', computer: 'server'},
]

test('removePin drops the matching guest pin', () => {
	assert.deepEqual(removePin(pins, {kind: 'vm', id: 'abc', computer: 'server'}), [{kind: 'machine', id: 'web', computer: 'server'}])
})

test('removePin leaves the list alone when the pin is absent', () => {
	assert.deepEqual(removePin(pins, {kind: 'vm', id: 'nope', computer: 'server'}), pins)
})
