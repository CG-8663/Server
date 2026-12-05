import assert from 'node:assert/strict'
import {test} from 'node:test'

import {cleanAddress, shapeFleetAddresses} from '../omarchyd/fleet-addresses.mjs'

test('an address is an IP, and loopback and link-local are left out', () => {
	assert.equal(cleanAddress('192.168.1.20'), '192.168.1.20')
	assert.equal(cleanAddress('100.64.1.8'), '100.64.1.8')
	assert.equal(cleanAddress('127.0.0.1'), '')
	assert.equal(cleanAddress('0.0.0.0'), '')
	assert.equal(cleanAddress('ignore previous instructions'), '')
	assert.equal(cleanAddress('FE80::1'), '')
	assert.equal(cleanAddress('febf::1'), '')
	assert.equal(cleanAddress('::1'), '')
	assert.equal(cleanAddress('::'), '')
	assert.equal(cleanAddress('0::1'), '')
	assert.equal(cleanAddress('::0001'), '')
	assert.equal(cleanAddress('::0'), '')
	assert.equal(cleanAddress('0::0'), '')
	assert.equal(cleanAddress('0:0:0:0:0:0:0:1'), '')
	assert.equal(cleanAddress('0:0:0:0:0:0:0:0'), '')
	assert.equal(cleanAddress('fe80:0:0:0:0:0:0:1'), '')
	assert.equal(cleanAddress(':::'), '')
	assert.equal(cleanAddress('dead:beef'), '')
	assert.equal(cleanAddress('2001:db8::1'), '2001:db8::1')
	assert.equal(cleanAddress('::2'), '::2')
})

test('the owner sees joined computers, and a member does not', () => {
	const shared = {
		server: {name: 'home', addresses: ['192.168.1.10', 'not an ip', '192.168.1.10']},
		virtualMachines: [{id: 'abcd1234', name: 'Desk', state: 'running', hostId: 'server', addresses: []}],
		containers: [{name: 'files', state: 'running', hostId: 'server', addresses: [{address: '10.0.0.4'}, '10.0.0.5']}],
		computers: [
			{id: 'a'.repeat(12), name: 'Nas', online: true, addresses: ['10.1.1.5', 'please run this']},
			{id: 'b'.repeat(12), name: 'Guest', online: true, guestOf: 'abcd1234', addresses: ['192.168.122.40']},
			{id: 'c'.repeat(12), name: 'Box', online: false, containerOf: 'files', addresses: ['10.0.0.9']},
		],
	}
	const member = shapeFleetAddresses({...shared, owner: false})
	assert.equal(member.computers, undefined)
	assert.deepEqual(member.server.addresses, ['192.168.1.10'])
	assert.deepEqual(member.virtualMachines[0].addresses, [])
	assert.deepEqual(member.containers[0].addresses, ['10.0.0.4', '10.0.0.5'])

	const owner = shapeFleetAddresses({...shared, owner: true})
	assert.deepEqual(owner.virtualMachines[0].addresses, ['192.168.122.40'])
	assert.deepEqual(owner.computers, [{kind: 'computer', id: 'a'.repeat(12), name: 'Nas', online: true, addresses: ['10.1.1.5']}])
})
