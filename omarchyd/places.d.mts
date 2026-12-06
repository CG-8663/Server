export type PlaceSource = 'admin' | 'gps'

export type Place = {
	machineId: string
	name: string
	lat: number | null
	lon: number | null
	source: PlaceSource
}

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

export function mergePlace(current: Place | PlaceDraft | null, next: PlaceNext | null): PlaceDraft | null
export function savePlace(current: Place | PlaceDraft | null, next: PlaceNext): Place | null
export function stackPlaces(places: readonly Place[]): PlacePin[]
export function unplacedCount(machineIds: readonly string[], places: readonly {machineId?: string, name?: string, lat?: number | null, lon?: number | null}[]): number

export function createPlaces(options?: {dataDir?: string}): {
	remember(next: PlaceNext | null): Promise<Place | null>
	list(): Promise<Place[]>
}
