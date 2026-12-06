// One current place for a machine. A GPS fix replaces the stored one. Past fixes are not kept.
// A pin groups machines only when the name matches and the position matches to two decimal degrees.
// An admin name stays. The GPS fix, when there is one, is the position.
// A name with no coordinates is still that machine's place. It is not a pin, and it is not unplaced.

export type PlaceSource = 'admin' | 'gps'

export type Place = {
	machineId: string
	name: string
	lat: number | null
	lon: number | null
	source: PlaceSource
}

/** Name remembered before a position exists. Not a pin until lat and lon are numbers. */
export type PlaceDraft = {
	machineId: string
	name: string
	lat: number | null
	lon: number | null
	source: PlaceSource | null
	at: number | null
}

export type AdminPlace = {
	name?: string
	lat?: number | null
	lon?: number | null
}

export type GpsFix = {
	lat: number
	lon: number
	at: number
}

export type PlaceNext = {
	machineId: string
	admin?: AdminPlace | null
	gps?: GpsFix | null
}

export type PlacePin = {
	name: string
	lat: number
	lon: number
	machineIds: string[]
}

const MACHINE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,79}$/

// The public place has no `at`. The time of the current fix is kept here so an older fix cannot win.
const fixAt = new WeakMap<Place, number>()

function cleanId(value: unknown): string | null {
	if (typeof value !== 'string' || !MACHINE_ID.test(value)) return null
	return value
}

function cleanName(value: unknown): string {
	if (typeof value !== 'string') return ''
	return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80)
}

function pair(lat: unknown, lon: unknown): {lat: number, lon: number} | null {
	if (typeof lat !== 'number' || typeof lon !== 'number') return null
	if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null
	if (lat < -90 || lat > 90 || lon < -180 || lon > 180) return null
	return {lat, lon}
}

function round2(n: number): number {
	return Math.round(n * 100) / 100
}

function rememberedAt(current: object): number | null {
	const mapped = fixAt.get(current as Place)
	if (typeof mapped === 'number' && Number.isFinite(mapped)) return mapped
	const at = (current as {at?: unknown}).at
	if (typeof at === 'number' && Number.isFinite(at)) return at
	return null
}

function asDraft(current: Place | PlaceDraft | null, machineId: string): PlaceDraft | null {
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
export function mergePlace(current: Place | PlaceDraft | null, next: PlaceNext | null): PlaceDraft | null {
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

export function savePlace(current: Place | PlaceDraft | null, next: PlaceNext): Place | null {
	const draft = mergePlace(current, next)
	if (!draft) return null
	if (draft.lat == null || draft.lon == null) {
		if (!draft.name) return null
		return {machineId: draft.machineId, name: draft.name, lat: null, lon: null, source: 'admin'}
	}
	if (draft.source !== 'admin' && draft.source !== 'gps') return null
	const place: Place = {machineId: draft.machineId, name: draft.name, lat: draft.lat, lon: draft.lon, source: draft.source}
	if (draft.at != null) fixAt.set(place, draft.at)
	return place
}

export function stackPlaces(places: readonly Place[]): PlacePin[] {
	const groups = new Map<string, PlacePin>()
	const seen = new Set<string>()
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

function namedPlace(place: {name?: unknown}): boolean {
	return typeof place.name === 'string' && place.name.trim() !== ''
}

export function unplacedCount(machineIds: readonly string[], places: readonly {machineId?: string, name?: string, lat?: number | null, lon?: number | null}[]): number {
	const placed = new Set<string>()
	for (const place of places ?? []) {
		if (!place || typeof place.machineId !== 'string') continue
		if (!namedPlace(place) && !pair(place.lat, place.lon)) continue
		placed.add(place.machineId)
	}
	const seen = new Set<string>()
	let count = 0
	for (const id of machineIds ?? []) {
		if (typeof id !== 'string' || seen.has(id)) continue
		seen.add(id)
		if (!placed.has(id)) count += 1
	}
	return count
}
