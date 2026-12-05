import assert from 'node:assert/strict'
import os from 'node:os'
import {test} from 'node:test'

import {ipAddresses} from '../omarchyd/system.mjs'

test('bridge addresses are not this server’s own addresses', () => {
	const prev = os.networkInterfaces
	os.networkInterfaces = () => ({
		lo: [{family: 'IPv4', internal: true, address: '127.0.0.1'}],
		docker0: [{family: 'IPv4', internal: false, address: '172.17.0.1'}],
		podman0: [{family: 'IPv4', internal: false, address: '10.88.0.1'}],
		cni0: [{family: 'IPv4', internal: false, address: '10.89.0.1'}],
		incusbr0: [{family: 'IPv4', internal: false, address: '10.140.0.1'}],
		lxcbr0: [{family: 'IPv4', internal: false, address: '10.0.3.1'}],
		tailscale0: [{family: 'IPv4', internal: false, address: '100.64.1.8'}],
		enp3s0: [{family: 'IPv4', internal: false, address: '192.168.1.20'}],
	})
	try {
		assert.deepEqual(ipAddresses(), ['100.64.1.8', '192.168.1.20'])
	} finally {
		os.networkInterfaces = prev
	}
})
