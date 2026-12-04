import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'

import {nextStorageFilter, poolUnhealthy, storageSlots, visibleStorage} from '../web/src/storageFilter.ts'

const rows = [
	{kind: 'drive', name: 'Samsung 990', mounted: true, unhealthy: false},
	{kind: 'drive', name: 'WD Red', mounted: false, unhealthy: true},
	{kind: 'pool', name: 'media', mounted: true, unhealthy: false},
	{kind: 'import', name: 'old-tank', mounted: false, unhealthy: true},
]

test('storage filters keep the name rule and one slot at a time', () => {
	assert.deepEqual(visibleStorage(rows, 'all', '  red ').map((row) => row.name), ['WD Red'])
	assert.deepEqual(visibleStorage(rows, 'drives', '').map((row) => row.name), ['Samsung 990', 'WD Red'])
	assert.deepEqual(visibleStorage(rows, 'pools', '').map((row) => row.name), ['media', 'old-tank'])
	assert.deepEqual(visibleStorage(rows, 'mounted', '').map((row) => row.name), ['Samsung 990', 'media'])
	assert.deepEqual(visibleStorage(rows, 'unmounted', '').map((row) => row.name), ['WD Red', 'old-tank'])
	assert.deepEqual(visibleStorage(rows, 'unhealthy', '').map((row) => row.name), ['WD Red', 'old-tank'])
	assert.deepEqual(visibleStorage(rows, 'healthy', 'media').map((row) => row.name), ['media'])
	assert.deepEqual(
		storageSlots('drives').map((slot) => [slot.label, slot.pressed]),
		[
			['All', false],
			['Drives', true],
			['Unmounted', false],
			['Unhealthy', false],
		],
	)
	assert.equal(nextStorageFilter('drives', 'kind'), 'pools')
	assert.equal(nextStorageFilter('pools', 'kind'), 'drives')
	assert.equal(nextStorageFilter('all', 'kind'), 'drives')
	assert.equal(nextStorageFilter('unmounted', 'mount'), 'mounted')
	assert.equal(nextStorageFilter('mounted', 'mount'), 'unmounted')
	assert.equal(nextStorageFilter('all', 'mount'), 'unmounted')
	assert.equal(nextStorageFilter('unhealthy', 'health'), 'healthy')
	assert.equal(nextStorageFilter('healthy', 'health'), 'unhealthy')
	assert.equal(nextStorageFilter('drives', 'all'), 'all')
	assert.deepEqual(
		storageSlots('healthy').map((slot) => [slot.label, slot.pressed]),
		[
			['All', false],
			['Drives', false],
			['Unmounted', false],
			['Healthy', true],
		],
	)
	assert.equal(poolUnhealthy({mounted: false, errors: 0, scrub: null}), true)
	assert.equal(poolUnhealthy({mounted: true, errors: 0, health: 'DEGRADED', scrub: null}), true)
	assert.equal(poolUnhealthy({mounted: true, errors: 0, health: 'ONLINE', scrub: {errors: ''}}), false)
})

test('the storage page uses the shared filter bar and the small refresh button', () => {
	const src = readFileSync(new URL('../web/src/screens/Storage.tsx', import.meta.url), 'utf8')
	assert.match(src, /<FilterBar/)
	assert.match(src, /queryLabel="Find a drive or pool"/)
	assert.match(src, /placeholder="Name"/)
	assert.match(src, /slots=\{storageSlots\(filter\)\}/)
	assert.match(src, /nextStorageFilter\(current, slot\)/)
	assert.match(src, /aria-label="Refresh"/)
	assert.match(src, /className="btn small stores-btn"/)
	assert.match(src, /filter !== 'drives' && \(/)
	assert.match(src, /filter !== 'pools' && \(/)
	assert.doesNotMatch(src, /scan-btn/)
	assert.doesNotMatch(src, />\s*Refresh\s*</)
})
