import assert from 'node:assert/strict'
import test from 'node:test'

import {createSudoGate, detectServerRuntimeCommand, serverRuntimeCommandFor} from '../omarchyd/runtimeTask.mjs'

test('this server installs Podman with a fixed command', async () => {
	assert.match(serverRuntimeCommandFor('pacman'), /podman docker-compose/)
	assert.match(serverRuntimeCommandFor('apt'), /^sudo DEBIAN_FRONTEND=noninteractive apt-get install -y podman docker-compose$/)
	assert.equal(serverRuntimeCommandFor('evil'), '')
	assert.doesNotMatch(serverRuntimeCommandFor('pacman'), /evil/)
	const command = await detectServerRuntimeCommand(async (bin) => bin === 'pacman')
	assert.equal(command, serverRuntimeCommandFor('pacman'))
	assert.equal(await detectServerRuntimeCommand(async () => false), '')
})

test('a password is written only while sudo is asking', () => {
	const gate = createSudoGate()
	assert.equal(gate.input('secret\n'), null)
	assert.equal(gate.input('rm -rf /\n'), null)
	gate.output('starting\n[sudo] password for joseph: ')
	assert.equal(gate.input('secret'), null)
	assert.equal(gate.input('\n'), 'secret\n')
	assert.equal(gate.input('again\n'), null)
	gate.output('\nPassword: ')
	assert.equal(gate.input('second\n'), 'second\n')
	const noisy = createSudoGate()
	noisy.output('\u001b[1m[sudo] password for joseph: ')
	assert.equal(noisy.input('typed\n'), 'typed\n')
})
