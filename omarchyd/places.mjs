// One current place for a machine. A GPS fix replaces the stored one. Past fixes are not kept.
// A pin groups machines only when the name and the position, to two decimal degrees, both match.
// An admin name stays. The GPS fix, when there is one, is the position.
// A name with no coordinates is still that machine's place. It is not a pin, and it is not unplaced.
// The file stores one object per machine id. It does not keep earlier fixes.
import {mkdir} from 'node:fs/promises'
import {join} from 'node:path'

import {readJsonState, writeAtomic} from './atomic.mjs'

const MACHINE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/

// The public place has no `at`. The time of the current fix is kept here so an older fix cannot win.
const fixAt = new WeakMap()

function cleanId(value) {
	if (typeof value !== 'string' || !MACHINE_ID.test(value)) return null
	return value
}

function cleanName(value) {
	if (typeof value !== 'string') return ''
	return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
}

function pair(lat, lon) {
	if (typeof lat !== 'number' || typeof lon !== 'number') return null
	if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
	if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null
	return {lat, lon}
}

function round2(n) {
	return Math.round(n * 100) / 100
}

function rememberedAt(current) {
	const mapped = fixAt.get(current)
	if (typeof mapped === 'number' && Number.isFinite(mapped)) return mapped
	const at = current.at
	if (typeof at === 'number' && Number.isFinite(at)) return at
	return null
}

function asDraft(current, machineId) {
	if (!current || typeof current !== 'object') return null
	if (current.machineId !== machineId) return null
	const name = typeof current.name === 'string' ? current.name : ''
	const coords = pair(current.lat, current.lon)
	const source = current.source === 'admin' || current.source === 'gps' ? current.source : null
	if (!name && !coords) return null
	return {
		machineId,
		name,
		lat: coords ? coords.lat : null,
		lon: coords ? coords.lon : null,
		source: coords ? source : (name && source === 'admin' ? 'admin' : null),
		at: coords && source === 'gps' ? rememberedAt(current) : null,
	}
}

/** Fold one admin place and one GPS fix onto the current place. The result is still one place. */
export function mergePlace(current, next) {
	const machineId = cleanId(next?.machineId)
	if (!machineId) return null
	const prev = asDraft(current, machineId) ?? {machineId, name: '', lat: null, lon: null, source: null, at: null}
	let {name, lat, lon, source, at} = prev
	const admin = next?.admin && typeof next.admin === 'object' && !Array.isArray(next.admin) ? next.admin : null
	if (admin) {
		const nextName = cleanName(admin.name)
		if (nextName) name = nextName
		if (source !== 'gps') {
			const coords = pair(admin.lat, admin.lon)
			if (coords) {
				lat = coords.lat
				lon = coords.lon
				source = 'admin'
				at = null
			}
		}
		if (name && lat == null && source !== 'gps') source = 'admin'
	}
	const gps = next?.gps && typeof next.gps === 'object' && !Array.isArray(next.gps) ? next.gps : null
	if (gps) {
		const coords = pair(gps.lat, gps.lon)
		const when = typeof gps.at === 'number' && Number.isFinite(gps.at) ? gps.at : null
		if (coords && when != null && (at == null || when >= at)) {
			lat = coords.lat
			lon = coords.lon
			source = 'gps'
			at = when
		}
	}
	if (!name && lat == null) return null
	if (name && lat == null && source !== 'gps') source = 'admin'
	return {machineId, name, lat, lon, source, at}
}

export function savePlace(current, next) {
	const draft = mergePlace(current, next)
	if (!draft) return null
	if (draft.lat == null || draft.lon == null) {
		if (!draft.name) return null
		return {machineId: draft.machineId, name: draft.name, lat: null, lon: null, source: 'admin'}
	}
	if (draft.source !== 'admin' && draft.source !== 'gps') return null
	const place = {machineId: draft.machineId, name: draft.name, lat: draft.lat, lon: draft.lon, source: draft.source}
	if (draft.at != null) fixAt.set(place, draft.at)
	return place
}

export function stackPlaces(places) {
	const groups = new Map()
	const seen = new Set()
	for (const place of places ?? []) {
		if (!place) continue
		const id = typeof place.machineId === 'string' ? place.machineId : ''
		if (!id || seen.has(id)) continue
		const coords = pair(place.lat, place.lon)
		if (!coords) continue
		seen.add(id)
		const name = typeof place.name === 'string' ? place.name : ''
		const lat = round2(coords.lat)
		const lon = round2(coords.lon)
		const key = JSON.stringify([name, lat, lon])
		const pin = groups.get(key)
		if (pin) pin.machineIds.push(id)
		else groups.set(key, {name, lat, lon, machineIds: [id]})
	}
	return [...groups.values()]
}

function namedPlace(place) {
	return typeof place.name === 'string' && place.name.trim() !== ''
}

export function unplacedCount(machineIds, places) {
	const placed = new Set()
	for (const place of places ?? []) {
		if (!place || typeof place.machineId !== 'string') continue
		if (!namedPlace(place) && !pair(place.lat, place.lon)) continue
		placed.add(place.machineId)
	}
	const seen = new Set()
	let count = 0
	for (const id of machineIds ?? []) {
		if (typeof id !== 'string' || seen.has(id)) continue
		seen.add(id)
		if (!placed.has(id)) count += 1
	}
	return count
}

function validRow(row) {
	if (!row || typeof row !== 'object' || Array.isArray(row)) return false
	if ('fixes' in row || Array.isArray(row.lat) || Array.isArray(row.lon)) return false
	if (typeof row.machineId !== 'string' || typeof row.name !== 'string') return false
	if (row.source != null && row.source !== 'admin' && row.source !== 'gps') return false
	const latOk = row.lat == null || (typeof row.lat === 'number' && Number.isFinite(row.lat))
	const lonOk = row.lon == null || (typeof row.lon === 'number' && Number.isFinite(row.lon))
	if (!latOk || !lonOk || (row.lat == null) !== (row.lon == null)) return false
	if (row.at != null && (typeof row.at !== 'number' || !Number.isFinite(row.at) || row.source !== 'gps')) return false
	if (row.lat == null) return row.source === 'admin' && row.name !== ''
	return row.source === 'admin' || row.source === 'gps'
}

function validFile(value) {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false
	if (Array.isArray(value.places) || value.fixes != null) return false
	const places = value.places
	if (!places || typeof places !== 'object' || Array.isArray(places)) return false
	return Object.entries(places).every(([id, row]) => id === row?.machineId && validRow(row))
}

function toPlace(row) {
	if (!row || typeof row.name !== 'string') return null
	const coords = typeof row.lat === 'number' && typeof row.lon === 'number'
	if (!coords) {
		if (row.name === '' || row.source !== 'admin') return null
		return {machineId: row.machineId, name: row.name, lat: null, lon: null, source: 'admin'}
	}
	if (row.source !== 'admin' && row.source !== 'gps') return null
	return {machineId: row.machineId, name: row.name, lat: row.lat, lon: row.lon, source: row.source}
}

function rowFrom(draft) {
	const row = {machineId: draft.machineId, name: draft.name, lat: draft.lat, lon: draft.lon, source: draft.source}
	if (draft.at != null) row.at = draft.at
	return row
}

export function createPlaces({dataDir} = {}) {
	if (!dataDir) throw new Error('A places store needs a data directory')
	const file = join(dataDir, 'places.json')
	let tail = Promise.resolve()
	const exclusive = (fn) => {
		const run = tail.then(fn, fn)
		tail = run.then(() => {}, () => {})
		return run
	}
	async function load() {
		const state = await readJsonState(file, {validate: validFile, label: 'places'})
		if (state.status === 'missing') return Object.create(null)
		if (state.status !== 'ok') throw new Error('Places are damaged and were left unchanged.')
		return state.value.places
	}
	async function remember(next) {
		return exclusive(async () => {
			const places = await load()
			const draft = mergePlace(places[next?.machineId] ?? null, next)
			if (!draft) return null
			places[draft.machineId] = rowFrom(draft)
			await mkdir(dataDir, {recursive: true, mode: 0o700})
			await writeAtomic(file, JSON.stringify({places}, null, '\t'))
			return toPlace(places[draft.machineId])
		})
	}
	async function list() {
		return exclusive(async () => {
			const places = await load()
			const out = []
			for (const row of Object.values(places)) {
				const place = toPlace(row)
				if (place) out.push(place)
			}
			return out
		})
	}
	return {remember, list}
}
