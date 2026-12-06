import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import test from 'node:test'

import {centerOf, fitZoom, pinPosition, project, unproject, visibleTiles, worldSize} from '../web/src/home/geoMap.ts'

test('the opening zoom keeps every machine in view and stays close when they are near', () => {
	assert.equal(fitZoom([{lat: 0, lon: 0}], 400, 400), 12)
	assert.equal(fitZoom([{lat: 0, lon: 0}, {lat: 0, lon: 10}], 400, 400), 5)
	const near = fitZoom([{lat: 40, lon: -74}, {lat: 40.2, lon: -73.8}], 400, 400)
	const far = fitZoom([{lat: 40, lon: -74}, {lat: 51.5, lon: -0.1}], 400, 400)
	assert.ok(near > far)
})

test('a projected point lands back on the same place', () => {
	const back = unproject(project(37.77, -122.42, 8).x, project(37.77, -122.42, 8).y, 8)
	assert.ok(Math.abs(back.lat - 37.77) < 1e-6)
	assert.ok(Math.abs(back.lon - -122.42) < 1e-6)
})

test('the opening center sits between the machines, and a pin uses that same view', () => {
	const zoom = fitZoom([{lat: 0, lon: 0}, {lat: 0, lon: 10}], 400, 400)
	const center = centerOf([{lat: 0, lon: 0}, {lat: 0, lon: 10}], zoom)
	const left = pinPosition({lat: 0, lon: 0}, zoom, center.x, center.y, 400, 400)
	const right = pinPosition({lat: 0, lon: 10}, zoom, center.x, center.y, 400, 400)
	assert.ok(left.left >= 48 && right.left <= 352)
	assert.ok(left.left < center.x - (center.x - 200) && right.left > left.left)
	const tiles = visibleTiles(center.x, center.y, zoom, 400, 400)
	assert.ok(tiles.length >= 1)
	assert.ok(tiles.every((tile) => tile.x >= 0 && tile.x < 2 ** zoom && tile.y >= 0 && tile.y < 2 ** zoom))
	assert.equal(worldSize(zoom), 256 * 2 ** zoom)
})

test('Home lists places and opens the map sheet with zoom controls', () => {
	const home = readFileSync(new URL('../web/src/screens/Home.tsx', import.meta.url), 'utf8')
	const map = readFileSync(new URL('../web/src/home/PlaceMap.tsx', import.meta.url), 'utf8')
	assert.match(home, /label="Map"/)
	assert.match(home, /<PlaceMap /)
	assert.match(map, /aria-label="Zoom in"/)
	assert.match(map, /aria-label="Zoom out"/)
	assert.match(map, /fitZoom\(points/)
	assert.match(map, /tile\.openstreetmap\.org/)
})
