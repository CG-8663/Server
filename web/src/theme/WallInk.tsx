import {useEffect} from 'react'

import {startWallInk} from './wallInkWatch.ts'

/** Keeps phone text that sits on the wallpaper readable as the page scrolls. */
export function WallInk() {
	useEffect(() => startWallInk(), [])
	return null
}
