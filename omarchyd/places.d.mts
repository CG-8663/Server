import type {Place, PlaceNext} from './placeRules.mjs'

export function createPlaces(options?: {dataDir?: string}): {
	remember(next: PlaceNext | null): Promise<Place | null>
	list(): Promise<Place[]>
}
