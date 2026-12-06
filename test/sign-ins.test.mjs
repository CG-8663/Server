import assert from 'node:assert/strict'
import {test} from 'node:test'

import {peopleCount, signInsQuery} from '../omarchyd/sign-ins.mjs'
import {peopleReading} from '../web/src/home/people.ts'

const sessions = [
	{machineId: 'this-server', kind: 'server', user: 'chris'},
	{machineId: 'vm-1', kind: 'guest', user: 'ada'},
	{machineId: 'vm-1', kind: 'guest', user: 'grace'},
	{machineId: 'office', kind: 'computer', user: 'ada'},
	{machineId: 'system', kind: 'container', user: 'root'},
]

test('virtual machines and joined computers count, and this server and a system container do not', () => {
	assert.deepEqual(peopleCount(sessions), {count: 3, machineIds: ['vm-1', 'office']})
	assert.deepEqual(peopleReading(sessions), {
		id: 'people',
		label: 'People',
		count: 3,
		caption: null,
		machineIds: ['vm-1', 'office'],
		target: 'machines',
	})
})

test('an empty session list is a count of 0 and the widget hides', async () => {
	assert.deepEqual(peopleCount([]), {count: 0, machineIds: []})
	assert.equal(peopleReading([]), null)
	const none = await signInsQuery({
		machines: [{id: 'office', kind: 'computer'}],
		run: async (_machine, cmd, args) => {
			assert.equal(cmd, 'loginctl')
			assert.deepEqual(args, ['list-sessions', '--no-legend'])
			return ''
		},
	})
	assert.deepEqual(none, [])
	assert.deepEqual(peopleCount(none), {count: 0, machineIds: []})
	assert.equal(peopleReading(none), null)
})

test('the query keeps graphical and shell sessions and skips a machine that does not report', async () => {
	const reports = {
		'this-server': {
			'1': {Name: 'chris', Type: 'wayland', Class: 'user', State: 'active'},
		},
		'vm-1': {
			'2': {Name: 'ada', Type: 'wayland', Class: 'user', State: 'active'},
			'3': {Name: 'grace', Type: 'tty', Class: 'user', State: 'online'},
			'4': {Name: 'gdm', Type: 'wayland', Class: 'greeter', State: 'active'},
			'5': {Name: 'ada', Type: 'tty', Class: 'user', State: 'closing'},
			'9': {Name: 'ada', Type: 'unspecified', Class: 'user', State: 'active'},
		},
		office: {
			'6': {Name: 'ada', Type: 'x11', Class: 'user', State: 'active'},
			'7': {Name: 'ada', Type: 'tty', Class: 'background', State: 'active'},
			'10': {Name: 'ada', Type: 'wayland', Class: 'lock-screen', State: 'active'},
		},
		system: {
			'8': {Name: 'root', Type: 'tty', Class: 'user', State: 'active'},
		},
		quiet: null,
	}
	const seen = []
	const found = await signInsQuery({
		machines: [
			{id: 'this-server', kind: 'server'},
			{id: 'vm-1', kind: 'guest'},
			{id: 'office', kind: 'computer'},
			{id: 'system', kind: 'container'},
			{id: 'quiet', kind: 'computer'},
			{id: 'down', kind: 'guest'},
		],
		run: async (machine, cmd, args) => {
			assert.equal(cmd, 'loginctl')
			seen.push([machine.id, ...args])
			if (machine.id === 'down') throw new Error('unreachable')
			const report = reports[machine.id]
			if (report == null) return null
			if (args[0] === 'list-sessions') {
				assert.deepEqual(args, ['list-sessions', '--no-legend'])
				return Object.keys(report).map((id) => `${id} 0 - - -`).join('\n') + '\n'
			}
			assert.deepEqual(args, ['show-session', args[1], '-p', 'Name', '-p', 'Type', '-p', 'Class', '-p', 'State'])
			const props = report[args[1]]
			assert.ok(props, args[1])
			return Object.entries(props).map(([key, value]) => `${key}=${value}`).join('\n') + '\n'
		},
	})
	assert.deepEqual(
		found.filter((session) => session.kind === 'guest' || session.kind === 'computer'),
		[
			{machineId: 'vm-1', kind: 'guest', user: 'ada'},
			{machineId: 'vm-1', kind: 'guest', user: 'grace'},
			{machineId: 'office', kind: 'computer', user: 'ada'},
		],
	)
	assert.deepEqual(peopleCount(found), {count: 3, machineIds: ['vm-1', 'office']})
	assert.equal(peopleReading(found).count, 3)
	assert.deepEqual(peopleReading(found).machineIds, ['vm-1', 'office'])
	assert.ok(seen.some((call) => call[0] === 'quiet' && call[1] === 'list-sessions'))
	assert.ok(!seen.some((call) => call[0] === 'quiet' && call[1] === 'show-session'))
	assert.ok(seen.some((call) => call[0] === 'down'))
})
