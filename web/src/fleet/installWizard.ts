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

/** A step that dropped out of the wizard (settings, once the review no longer needs it) lands on the step before it. */
export function installWizardSettle(pages: readonly InstallWizardPage[], page: InstallWizardPage): InstallWizardPage {
	if (pages.includes(page)) return page
	if (page === 'install' || page === 'settings') return pages.includes('destination') ? 'destination' : (pages[0] ?? 'about')
	return pages[0] ?? 'about'
}

export function installWizardMove(pages: readonly InstallWizardPage[], page: InstallWizardPage, dir: 1 | -1): InstallWizardPage {
	const index = pages.indexOf(page)
	if (index < 0) {
		const settled = installWizardSettle(pages, page)
		if (dir < 0) return settled
		const at = pages.indexOf(settled)
		return pages[at + 1] ?? settled
	}
	return pages[index + dir] ?? page
}

/** Next on the destination step waits for a successful review. An error stays on this step so it can be tried again. */
export function destinationCanContinue(chosenReady: boolean, review: 'pending' | 'success' | 'error'): boolean {
	return chosenReady && review === 'success'
}

/** The machine lists have answered, including a failure. This server can still take the install. */
export function installListsSettled(machinesPending: boolean, computersPending: boolean): boolean {
	return !machinesPending && !computersPending
}

/** A failed review poll keeps the settings step. A successful review can add it or remove it. Another machine starts over. */
export function keepSettingsStep(kept: boolean, machineChanged: boolean, reviewSucceeded: boolean, reviewHasSettings: boolean): boolean {
	if (machineChanged) return reviewSucceeded && reviewHasSettings
	if (reviewSucceeded) return reviewHasSettings
	return kept
}

/** The machine and the settings step change together. Remembering the machine first would look like a failed poll and keep the previous step. */
export function settingsAfterMachine(kept: boolean, rememberedMachine: string, machineKey: string, reviewSucceeded: boolean, reviewHasSettings: boolean): {machine: string; kept: boolean; clearChoice: boolean} {
	if (rememberedMachine !== machineKey) return {machine: machineKey, kept: reviewSucceeded && reviewHasSettings, clearChoice: true}
	return {machine: rememberedMachine, kept: keepSettingsStep(kept, false, reviewSucceeded, reviewHasSettings), clearChoice: false}
}

/** 0 is the front window. 1 and 2 stay partly in view behind it. Anything older is off the stack. */
export function installWizardDepth(pages: readonly InstallWizardPage[], current: InstallWizardPage, id: InstallWizardPage): 0 | 1 | 2 | null {
	const at = pages.indexOf(current)
	const index = pages.indexOf(id)
	if (at < 0 || index < 0) return null
	const depth = at - index
	if (depth < 0 || depth > 2) return null
	return depth as 0 | 1 | 2
}
