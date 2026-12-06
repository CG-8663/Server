import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'

import {rebasePins, removePin, replacePin} from '../web/src/fleet/pins.ts'

const pinButton = readFileSync(new URL('../web/src/fleet/PinButton.tsx', import.meta.url), 'utf8')
const panels = readFileSync(new URL('../web/src/machines/panels.tsx', import.meta.url), 'utf8')
const containers = readFileSync(new URL('../web/src/containers/ContainerDetail.tsx', import.meta.url), 'utf8')

const pins = [
	{kind: 'vm', id: 'abc', computer: 'server'},
	{kind: 'machine', id: 'web', computer: 'server'},
]

test('rebasePins keeps the account pins and applies this browser\'s edit', () => {
	const seen = [{kind: 'app', id: 'jellyfin', computer: 'server'}]
	const next = []
	const account = [
		{kind: 'app', id: 'jellyfin', computer: 'server'},
		{kind: 'machine', id: 'kitchen', computer: ''},
	]
	assert.deepEqual(rebasePins(seen, next, account), [{kind: 'machine', id: 'kitchen', computer: ''}])
	assert.deepEqual(rebasePins(seen, [...seen, {kind: 'app', id: 'home', computer: 'server'}], account), [
		{kind: 'app', id: 'jellyfin', computer: 'server'},
		{kind: 'machine', id: 'kitchen', computer: ''},
		{kind: 'app', id: 'home', computer: 'server'},
	])
})

test('removePin drops the matching guest pin', () => {
	assert.deepEqual(removePin(pins, {kind: 'vm', id: 'abc', computer: 'server'}), [{kind: 'machine', id: 'web', computer: 'server'}])
})

test('removePin leaves the list alone when the pin is absent', () => {
	assert.deepEqual(removePin(pins, {kind: 'vm', id: 'nope', computer: 'server'}), pins)
})

test('usePins saves and drops a pin on the account', () => {
	assert.match(pinButton, /removePin/)
	assert.match(pinButton, /const remove = \(pin: DashboardPin\)/)
	assert.match(pinButton, /return \{pins, toggle, remove/)
	assert.match(pinButton, /saved\.setPins/)
	assert.equal(pinButton.includes('localStorage.setItem'), false)
})

test('deleting a machine drops its dashboard pin after uninstall succeeds', () => {
	assert.match(panels, /machines\.uninstall/)
	assert.match(panels, /kind: 'vm'/)
	assert.match(panels, /remove\(\{kind: 'vm', id: d\.id, computer: SERVER_FLEET_ID\}\)/)
})

test('deleting a container drops its dashboard pin after delete succeeds', () => {
	assert.match(containers, /containers\.delete/)
	assert.match(containers, /id: containerFleetId\(c\)/)
	assert.match(containers, /pins\.remove\(pin\)/)
})

test('a moved container keeps its pin on the computer it runs on now', () => {
	const from = {kind: 'machine', id: 'abcdabcdabcd:web', computer: 'abcdabcdabcd'}
	const to = {kind: 'machine', id: 'web', computer: 'server'}
	assert.deepEqual(replacePin([from, {kind: 'vm', id: 'abc', computer: 'server'}], from, to), [pins[0], to])
	assert.equal(replacePin(pins, from, to), pins)
})
