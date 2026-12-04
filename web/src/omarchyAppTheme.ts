// The app's Omarchy theme: in step with the desktop (the default), or standalone. In step, the app
// shows the theme the Omarchy desktop has on, and choosing one in the app switches the desktop too.
// Standalone, the app keeps its own Omarchy theme: choosing one changes only the app (for this
// account, on every device), and the desktop changing its theme leaves the app as it is.

export type OmarchySync = 'desktop' | 'standalone'
export const OMARCHY_SLUG = /^[a-z0-9_][a-z0-9._+-]{0,80}$/

type Colors = Record<string, unknown> | null | undefined
type Group = {theme: string; items: {id: string}[]}
export type OmarchyAppPrefs = {omarchySync?: 'standalone' | null; omarchyTheme?: string | null; omarchyBackground?: string | null}

export const omarchySyncOf = (p: OmarchyAppPrefs | null | undefined): OmarchySync => (p?.omarchySync === 'standalone' ? 'standalone' : 'desktop')

// What is saved: 'standalone' or null (in step with the desktop), and a theme slug or null.
export function cleanOmarchyApp(p: {omarchySync?: unknown; omarchyTheme?: unknown} | null | undefined): {omarchySync: 'standalone' | null; omarchyTheme: string | null} {
	return {
		omarchySync: p?.omarchySync === 'standalone' ? 'standalone' : null,
		omarchyTheme: typeof p?.omarchyTheme === 'string' && OMARCHY_SLUG.test(p.omarchyTheme) ? p.omarchyTheme : null,
	}
}

// The Omarchy theme the app shows: standalone, the one chosen for the app (the desktop's until one is).
export function appOmarchySlug(p: OmarchyAppPrefs, desktopSlug: string | null | undefined): string | null {
	return omarchySyncOf(p) === 'standalone' ? (p.omarchyTheme ?? desktopSlug ?? null) : (desktopSlug ?? null)
}

// The app's Omarchy colours: standalone, the chosen theme's (once known); otherwise the desktop's.
export function appOmarchyColors<C extends Colors>(p: OmarchyAppPrefs, desktop: C, own: {slug: string; colors: C} | null | undefined): C {
	if (omarchySyncOf(p) !== 'standalone' || !p.omarchyTheme) return desktop
	return own?.slug === p.omarchyTheme && own.colors ? own.colors : desktop
}

// Which Omarchy background the app shows: one picked by id; standalone, the chosen theme's first
// background; otherwise null, the desktop's background right now.
export function appOmarchyBackground(p: OmarchyAppPrefs, groups: readonly Group[] | null | undefined): string | null {
	if (p.omarchyBackground) return p.omarchyBackground
	if (omarchySyncOf(p) !== 'standalone' || !p.omarchyTheme) return null
	return groups?.find((g) => g.theme === p.omarchyTheme)?.items[0]?.id ?? null
}

// Switch between in step and standalone. Going standalone starts from the theme the desktop has on,
// so nothing changes on screen until another theme is chosen.
export function withOmarchySync<P extends OmarchyAppPrefs>(p: P, sync: OmarchySync, desktopSlug: string | null | undefined): P {
	if (sync === 'standalone') return {...p, omarchySync: 'standalone', omarchyTheme: p.omarchyTheme ?? desktopSlug ?? null}
	return {...p, omarchySync: null, omarchyBackground: null}
}

// Choose a theme for the app alone (standalone). The app shows it, with its own first background.
export function withAppOmarchyTheme<P extends OmarchyAppPrefs & {theme?: string; pictureTheme?: string; solidColor?: string | null}>(p: P, slug: string): P {
	return {...p, omarchySync: 'standalone', omarchyTheme: slug, omarchyBackground: null, theme: 'omarchy', pictureTheme: 'omarchy', solidColor: null}
}
