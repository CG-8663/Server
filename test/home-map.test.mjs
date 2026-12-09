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

test('machines on opposite sides of the date line open together, and a pin stays with the view', () => {
	const points = [{lat: 0, lon: 179}, {lat: 0, lon: -179}]
	const wide = fitZoom([{lat: 0, lon: 0}, {lat: 0, lon: 170}], 400, 400)
	const zoom = fitZoom(points, 400, 400)
	assert.ok(zoom > wide)
	const center = centerOf(points, zoom)
	const middle = unproject(center.x, center.y, zoom)
	assert.ok(Math.abs(Math.abs(middle.lon) - 180) < 1)
	const left = pinPosition(points[0], zoom, center.x, center.y, 400, 400)
	const right = pinPosition(points[1], zoom, center.x, center.y, 400, 400)
	assert.ok(left.left >= 48 && left.left <= 352)
	assert.ok(right.left >= 48 && right.left <= 352)
	const wrapped = project(0, 180, zoom)
	const across = pinPosition({lat: 0, lon: -179}, zoom, wrapped.x, wrapped.y, 400, 400)
	assert.ok(across.left > 0 && across.left < 400)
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
	assert.match(map, /referrerPolicy="strict-origin-when-cross-origin"/)
})
