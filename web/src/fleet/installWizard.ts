// Pages of the App Store install sheet.
// About the app, then where it goes, then settings only when the app asks for some, then Install Now.

import type {InstallReview} from '../api.ts'
import {installNeedsReview} from '../installReview.ts'

export type InstallWizardPage = 'about' | 'destination' | 'settings' | 'install'

/** Folders, permissions, a GPU, one-time setup, or shared sign-in. A plain install skips this page. */
export function installHasSettings(review: InstallReview | null | undefined) {
	return installNeedsReview(review) || Boolean(review?.oidc?.supported)
}

export function installWizardPages(hasSettings: boolean): InstallWizardPage[] {
	return hasSettings ? ['about', 'destination', 'settings', 'install'] : ['about', 'destination', 'install']
}

export function installWizardMove(pages: readonly InstallWizardPage[], page: InstallWizardPage, dir: 1 | -1): InstallWizardPage {
	const index = pages.indexOf(page)
	if (index < 0) return page
	return pages[index + dir] ?? page
}
