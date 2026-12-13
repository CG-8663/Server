import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'

import {SYNCED_PREF_KEYS} from '../web/src/prefsSync.ts'
import {cleanDashboardWidgets, dashboardShown, toggleDashboardWidget, DASHBOARD_WIDGETS, DASHBOARD_DEFAULT_ON} from '../web/src/home/widgets.ts'

const DEFAULT_ON = ['cpu', 'memory', 'storage', 'gpu', 'battery', 'power', 'machines', 'vms', 'containers', 'apps']
const DEFAULT_OFF = ['network', 'people', 'requests', 'transfers', 'map']

test('defaults', () => {
	assert.deepEqual(DASHBOARD_WIDGETS.map((w) => w.id), ['cpu', 'memory', 'storage', 'network', 'gpu', 'battery', 'power', 'machines', 'vms', 'containers', 'apps', 'people', 'requests', 'transfers', 'map'])
	assert.deepEqual(DASHBOARD_WIDGETS.map((w) => w.name), ['CPU', 'Memory', 'Storage', 'Network', 'GPU', 'Battery', 'Power', 'Machines', 'Virtual machines', 'Containers', 'Apps', 'People', 'Requests', 'Transfers', 'Map'])
	assert.equal(dashboardShown('cpu', null), true)
	assert.equal(dashboardShown('map', null), false)
	assert.equal(DASHBOARD_DEFAULT_ON.has('gpu'), true)
	assert.equal(DASHBOARD_DEFAULT_ON.has('network'), false)
	for (const id of DEFAULT_ON) assert.equal(dashboardShown(id, null), true, id)
	for (const id of DEFAULT_OFF) assert.equal(dashboardShown(id, null), false, id)
})

test('an explicit off beats the default', () => {
	const picks = toggleDashboardWidget(null, 'cpu', false)
	assert.equal(dashboardShown('cpu', picks), false)
	assert.equal(dashboardShown('memory', picks), true)
})

test('an explicit on shows a default-off widget', () => {
	const picks = toggleDashboardWidget(null, 'people', true)
	assert.equal(dashboardShown('people', picks), true)
})

test('on wins over off, and an empty choice is forgotten', () => {
	const picks = {on: ['map'], off: ['map', 'cpu']}
	assert.equal(dashboardShown('map', picks), true)
	assert.equal(dashboardShown('cpu', picks), false)
	assert.equal(dashboardShown('network', picks), false)
	assert.equal(toggleDashboardWidget(toggleDashboardWidget(null, 'cpu', false), 'cpu', true), null)
	assert.equal(toggleDashboardWidget(toggleDashboardWidget(null, 'people', true), 'people', false), null)
	assert.equal(toggleDashboardWidget(null, 'cpu', true), null)
	assert.equal(toggleDashboardWidget(null, 'network', false), null)
})

test('cleaning keeps strings, unique, at most 40, and drops an empty choice', () => {
	const many = Array.from({length: 45}, (_, i) => `w${i}`)
	const cleaned = cleanDashboardWidgets({on: ['cpu', 'cpu', 'not an id', ...many], off: ['cpu', 'map', 'map']})
	assert.equal(cleaned.on.length, 40)
	assert.equal(cleaned.on[0], 'cpu')
	assert.equal(cleaned.on.includes('not an id'), false)
	assert.deepEqual(cleaned.off, ['map'])
	assert.equal(cleanDashboardWidgets({on: [], off: []}), null)
	assert.equal(cleanDashboardWidgets(null), null)
	assert.equal(cleanDashboardWidgets([]), null)
	assert.deepEqual(cleanDashboardWidgets({on: ['cpu'], off: ['cpu']}), {on: ['cpu'], off: []})
})

test('the account syncs dashboard widgets apart from machine stat picks', () => {
	assert.ok(SYNCED_PREF_KEYS.includes('dashboardWidgets'))
	assert.ok(SYNCED_PREF_KEYS.includes('statPicks'))
	const ui = readFileSync(new URL('../web/src/ui.tsx', import.meta.url), 'utf8')
	assert.match(ui, /dashboardWidgets\?: \{on: string\[\]; off: string\[\]\} \| null/)
	assert.match(ui, /cleanDashboardWidgets\(p\?\.dashboardWidgets\)/)
	assert.match(ui, /statPicks, dashboardWidgets/)
})
