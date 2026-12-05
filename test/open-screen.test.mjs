import assert from 'node:assert/strict'
import {test} from 'node:test'

import {agentIdFromScreen, agentScreenId, joinedComputerScreen, openHostScreen} from '../web/src/desktop/openScreen.ts'

test('a joined computer’s screen has one id', () => {
	assert.equal(agentScreenId('0123456789ab'), 'agent-0123456789ab')
	assert.equal(agentIdFromScreen('agent-0123456789ab'), '0123456789ab')
	assert.equal(agentIdFromScreen('agent-0123456789abextra'), null)
	assert.equal(agentIdFromScreen('agent-xyz'), null)
	assert.equal(agentIdFromScreen('desktop'), null)
	assert.equal(agentIdFromScreen('vm-1'), null)
	assert.deepEqual(joinedComputerScreen('0123456789ab', 'Jules'), {id: 'agent-0123456789ab', name: 'Jules', state: 'running'})
})

test('this server and a virtual machine open a Desktop window, or a full page on a phone', () => {
	const opened = []
	const pages = []
	const desk = {openConsole: (id, name) => opened.push([id, name ?? null])}
	openHostScreen(desk, 'desktop', (id) => pages.push(id))
	openHostScreen(desk, 'vm-1', (id) => pages.push(id), 'Ubuntu')
	openHostScreen(null, 'desktop', (id) => pages.push(id))
	openHostScreen(null, 'vm-1', (id) => pages.push(id))
	openHostScreen(null, 'desktop')
	assert.deepEqual(opened, [
		['desktop', null],
		['vm-1', 'Ubuntu'],
	])
	assert.deepEqual(pages, ['desktop', 'vm-1'])
})
