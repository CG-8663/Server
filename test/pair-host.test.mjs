import assert from 'node:assert/strict'
import {test} from 'node:test'

import {defaultPairHost} from '../web/src/swarm/pairHost.ts'

const addresses = [
	{address: '192.168.25.80', tailscale: false},
	{address: '100.101.102.103', tailscale: true},
]

test('the install command uses an address a computer can join through', () => {
	// Opened through Cloud Connect (or any other name): the home-network address, not that name.
	assert.equal(defaultPairHost('mini.myowndatacenter.com', addresses), '192.168.25.80')
	// Opened on one of the server's own addresses, or a .local name: that one.
	assert.equal(defaultPairHost('192.168.25.80', addresses), '192.168.25.80')
	assert.equal(defaultPairHost('100.101.102.103', addresses), '100.101.102.103')
	assert.equal(defaultPairHost('nobilis.local', addresses), 'nobilis.local')
	// On the server itself: its home-network address.
	assert.equal(defaultPairHost('localhost', addresses), '192.168.25.80')
	// Through a Tailscale name: the Tailscale address.
	assert.equal(defaultPairHost('nobilis.tail1234.ts.net', addresses), '100.101.102.103')
	// Nothing known: as it was opened.
	assert.equal(defaultPairHost('mini.myowndatacenter.com', []), 'mini.myowndatacenter.com')
})
