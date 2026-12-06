import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'

import {SYNCED_PREF_KEYS} from '../web/src/prefsSync.ts'
import {cleanDashboardSections, DASHBOARD_SECTIONS, moveDashboardSection, moveDashboardSectionTo, placeDashboardSection, sectionOrder} from '../web/src/home/sections.ts'

const ui = readFileSync(new URL('../web/src/ui.tsx', import.meta.url), 'utf8')
const region = readFileSync(new URL('../web/src/fleet/StatRegion.tsx', import.meta.url), 'utf8')
const app = readFileSync(new URL('../server/app.mjs', import.meta.url), 'utf8')

test('the three sections default to Performance, Activity, Places', () => {
	assert.deepEqual(
		DASHBOARD_SECTIONS.map((section) => section.name),
		['Performance', 'Activity', 'Places'],
	)
	assert.deepEqual(sectionOrder(null), ['performance', 'activity', 'places'])
	assert.deepEqual(sectionOrder(undefined), ['performance', 'activity', 'places'])
	assert.equal(cleanDashboardSections(null), null)
	assert.equal(cleanDashboardSections(['performance', 'activity', 'places']), null)
	assert.deepEqual(cleanDashboardSections(['places', 'activity', 'performance']), ['places', 'activity', 'performance'])
	assert.equal(cleanDashboardSections(['places']), null)
	assert.equal(cleanDashboardSections(['places', 'places', 'activity']), null)
	assert.equal(cleanDashboardSections(['nope', 'activity', 'places']), null)
	assert.equal(cleanDashboardSections('places'), null)
	assert.equal(DASHBOARD_SECTIONS.some((section) => section.id === 'pins'), false)
})

test('move, drop, and jump reorder, and the default is stored as null', () => {
	assert.deepEqual(moveDashboardSection(null, 'activity', -1), ['activity', 'performance', 'places'])
	assert.equal(moveDashboardSection(['activity', 'performance', 'places'], 'activity', 1), null)
	assert.equal(moveDashboardSection(null, 'performance', -1), null)
	assert.deepEqual(moveDashboardSection(['activity', 'performance', 'places'], 'activity', -1), ['activity', 'performance', 'places'])
	assert.deepEqual(moveDashboardSection(null, 'places', -1), ['performance', 'places', 'activity'])
	assert.deepEqual(placeDashboardSection(null, 'performance', 'places'), ['activity', 'places', 'performance'])
	assert.deepEqual(placeDashboardSection(null, 'places', 'performance'), ['places', 'performance', 'activity'])
	assert.equal(placeDashboardSection(null, 'activity', 'activity'), null)
	assert.deepEqual(moveDashboardSectionTo(null, 'places', 0), ['places', 'performance', 'activity'])
	assert.equal(moveDashboardSectionTo(['places', 'performance', 'activity'], 'places', 2), null)
	assert.equal(moveDashboardSectionTo(null, 'performance', 0), null)
})

test('section order syncs on the account, apart from the widget switches', () => {
	assert.ok(SYNCED_PREF_KEYS.includes('dashboardSections'))
	assert.ok(SYNCED_PREF_KEYS.includes('dashboardWidgets'))
	assert.match(ui, /dashboardSections\?: DashboardSectionId\[\] \| null/)
	assert.match(ui, /cleanDashboardSections\(p\?\.dashboardSections\)/)
	assert.match(ui, /dashboardWidgets, dashboardSections/)
	assert.match(region, /const setDashboardSections = \(next: Prefs\['dashboardSections'\]\) => \{\n\t\tsetPrefs\(\(current\) => \(\{\.\.\.current, dashboardSections: next \?\? null\}\)\)\n\t\}/)
	assert.match(region, /dashboardSections: prefs\.dashboardSections \?\? null, setDashboardSections/)
	assert.match(app, /Bad dashboard order/)
	assert.match(app, /DASHBOARD_SECTION_IDS = \['performance', 'activity', 'places'\]/)
	const start = app.indexOf('if (dashboardSections !== undefined)')
	const block = app.slice(start, app.indexOf('if (tempPicks !== undefined)', start))
	assert.equal(block.includes('dashboardWidgets'), false)
	assert.equal(block.includes('statPicks'), false)
})
