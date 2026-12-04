// How a background picture is drawn. Fit is the look the app already used: fill the screen, keep the shape.
// Saved on the account with the other appearance choices. Null means Fit.

export const BACKGROUND_FITS = ['fit', 'stretch', 'letterbox', 'tile', 'center'] as const
export type BackgroundFit = (typeof BACKGROUND_FITS)[number]

export const BACKGROUND_FIT_LABEL: Record<BackgroundFit, string> = {
	fit: 'Fit',
	stretch: 'Stretch',
	letterbox: 'Letterbox',
	tile: 'Tiled',
	center: 'Center',
}

export function backgroundFitOf(value: unknown): BackgroundFit {
	return (BACKGROUND_FITS as readonly string[]).includes(value as string) ? (value as BackgroundFit) : 'fit'
}

/** Extra class on the picture layer. Fit stays on the existing cover rules. */
export function backgroundFitClass(value: unknown): string {
	const fit = backgroundFitOf(value)
	return fit === 'fit' ? '' : `bg-${fit}`
}

/**
 * Size of one tile. A picture larger than the screen is scaled down, keeping its shape,
 * so at least two copies fit across and two fit down. A smaller picture keeps its own size.
 * `auto` is the CSS intrinsic size.
 */
export function tileBackgroundSize(image: {width: number; height: number}, screen: {width: number; height: number}): string {
	const iw = image.width
	const ih = image.height
	const sw = screen.width
	const sh = screen.height
	if (!(iw > 0) || !(ih > 0) || !(sw > 0) || !(sh > 0)) return 'auto'
	if (iw <= sw && ih <= sh) return 'auto'
	const scale = Math.min(sw / 2 / iw, sh / 2 / ih)
	const w = Math.max(1, Math.round(iw * scale))
	const h = Math.max(1, Math.round(ih * scale))
	return `${w}px ${h}px`
}

/** One crossfade layer on the desktop wall. Size belongs to this URL only. */
export type WallLayer = {url: string; size?: {width: number; height: number}}

/** Keep the previous layer for the fade, and store the new picture's own size (or none). */
export function nextWallLayers(layers: readonly WallLayer[], url: string, size?: {width: number; height: number}): WallLayer[] {
	return [...layers.filter((layer) => layer.url !== url).slice(-1), {url, size}]
}

/** After the fade: only the picture on top stays (the same array when there's nothing to drop). */
export function settledWallLayers(layers: WallLayer[]): WallLayer[] {
	return layers.length > 1 ? layers.slice(-1) : layers
}

/** Per-layer tile size so a crossfade never shares one picture size across layers. */
export function wallLayerBackgroundSize(fitClass: string, size: {width: number; height: number} | undefined, screen: {width: number; height: number}): string | undefined {
	if (fitClass !== 'bg-tile' || !size) return undefined
	return tileBackgroundSize(size, screen)
}
