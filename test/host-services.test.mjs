import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'

import {parseContainers, parseSystemdUnits} from '../omarchyd/host-services.mjs'
import {nextServiceFilter, serviceSlots, visibleServices} from '../web/src/swarm/serviceFilter.ts'

test('systemd list-units lines keep the description', () => {
	const rows = parseSystemdUnits('omarchyd.service loaded active running My Own Data Center\nnot a unit\n', 'user')
	assert.deepEqual(rows, [{name: 'omarchyd.service', scope: 'user', load: 'loaded', active: 'active', sub: 'running', description: 'My Own Data Center'}])
})

test('container json is one array or one object per line', () => {
	const fromArray = parseContainers('[{"Id":"abc1234567890xyz","Names":["web"],"Image":"nginx","State":"running","Status":"Up"}]', 'podman')
	assert.equal(fromArray[0].name, 'web')
	assert.equal(fromArray[0].state, 'running')
	const fromLines = parseContainers('{"Name":"/db","Id":"def","Image":"postgres","State":"exited","Status":"Exited"}\n', 'docker')
	assert.equal(fromLines[0].name, 'db')
	assert.equal(fromLines[0].engine, 'docker')
})

test('the service list uses the shared name filter', () => {
	const rows = [
		{scope: 'user', name: 'omarchyd.service', active: 'active', sub: 'running'},
		{scope: 'user', name: 'broken.service', active: 'failed', sub: 'failed'},
		{scope: 'user', name: 'idle.service', active: 'inactive', sub: 'dead'},
		{scope: 'container', name: 'web', active: 'running', sub: 'running'},
		{scope: 'container', name: 'old', active: 'exited', sub: 'exited'},
		{scope: 'system', name: 'nginx.service', active: 'failed', sub: 'failed'},
	]
	assert.deepEqual(visibleServices(rows, 'all', '  WEB ').map((row) => row.name), ['web'])
	assert.deepEqual(visibleServices(rows, 'user', '').map((row) => row.name), ['omarchyd.service', 'broken.service', 'idle.service'])
	assert.deepEqual(visibleServices(rows, 'failed', '').map((row) => row.name), ['broken.service', 'nginx.service'])
	assert.deepEqual(visibleServices(rows, 'failed', 'nginx').map((row) => row.name), ['nginx.service'])
	assert.deepEqual(visibleServices(rows, 'dead', '').map((row) => row.name), ['idle.service'])
	assert.deepEqual(visibleServices(rows, 'running', '').map((row) => row.name), ['omarchyd.service', 'web'])
	assert.deepEqual(visibleServices(rows, 'stopped', '').map((row) => row.name), ['idle.service', 'old'])
	assert.deepEqual(visibleServices(rows, 'container', 'omarchy'), [])
	assert.deepEqual(
		serviceSlots('user').map((slot) => [slot.label, slot.pressed]),
		[
			['All', false],
			['User', true],
			['Running', false],
			['Failed', false],
		],
	)
	assert.equal(nextServiceFilter('failed', 'health'), 'dead')
	assert.equal(nextServiceFilter('dead', 'health'), 'failed')
	assert.equal(nextServiceFilter('running', 'reach'), 'stopped')
	assert.equal(nextServiceFilter('stopped', 'reach'), 'running')
	assert.equal(nextServiceFilter('user', 'kind'), 'container')
	assert.equal(nextServiceFilter('container', 'kind'), 'user')
	assert.deepEqual(
		serviceSlots('dead').map((slot) => [slot.label, slot.pressed]),
		[
			['All', false],
			['User', false],
			['Running', false],
			['Dead', true],
		],
	)
	const src = readFileSync(new URL('../web/src/swarm/AgentServices.tsx', import.meta.url), 'utf8')
	assert.match(src, /<FilterBar/)
	assert.match(src, /placeholder="Name"/)
	assert.match(src, /queryLabel="Find a service"/)
	assert.doesNotMatch(src, /className="chips"/)
})

test('service actions sit in the more menu', () => {
	const src = readFileSync(new URL('../web/src/swarm/AgentServices.tsx', import.meta.url), 'utf8')
	assert.match(src, /<MoreMenu/)
	assert.match(src, /label: 'Restart'/)
	assert.match(src, /label: 'Stop'/)
	assert.match(src, /label: 'Start'/)
	assert.match(src, /label: 'Logs'/)
	assert.equal(src.match(/className="btn small"/g)?.length ?? 0, 1)
	assert.match(src, />\s*Close\s*</)
})
