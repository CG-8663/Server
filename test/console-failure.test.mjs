// A screen that never comes up says why, instead of "Reconnecting…" forever.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import {test} from 'node:test'

import {consoleFailureMessage, desktopOperationNotice, nextViewerAction, seatCaptureOrder} from '../web/src/consoleHelpers.ts'

test('the computer’s reason is shown, or a plain one when there is none', () => {
	assert.equal(consoleFailureMessage(' The screen sharing program (wayvnc) stopped straight away: x '), 'The screen sharing program (wayvnc) stopped straight away: x')
	assert.match(consoleFailureMessage(''), /didn’t come up/)
})

test('the viewer stops retrying when the screen never appeared, and keeps reconnecting once it has', async () => {
	const src = await readFile(new URL('../web/src/Console.tsx', import.meta.url), 'utf8')
	assert.match(src, /nextViewerAction/)
	assert.match(src, /setMessage\(consoleFailureMessage\(closeReason\)\)/)
	assert.match(src, /setHoldFrame/)
	const view = await readFile(new URL('../web/src/HyprlandView.tsx', import.meta.url), 'utf8')
	assert.match(view, /onStreamFailedRef/)
})

test('a failed direct picture moves to screen sharing, and a dead screen program is opened again', () => {
	const desktop = seatCaptureOrder({machineId: 'desktop', webCodecs: true, hyprlandAvailable: true})
	assert.deepEqual(desktop, ['direct', 'vnc'])
	assert.deepEqual(seatCaptureOrder({machineId: 'agent-abcdef', webCodecs: true, hyprlandAvailable: true}), ['vnc'])
	const base = {order: desktop, failed: [], everShown: true, shown: true, closeReason: '', closeCode: 1000, failedStarts: 0}
	assert.equal(nextViewerAction({...base, current: 'direct'}).action, 'reconnect')
	assert.deepEqual(nextViewerAction({...base, current: 'direct', closeReason: 'Hyprland stream ended.'}), {action: 'switch', to: 'vnc'})
	assert.deepEqual(nextViewerAction({...base, current: 'direct', everShown: false, shown: false, closeReason: 'This browser does not support WebCodecs hardware video decoding.'}), {action: 'switch', to: 'vnc'})
	assert.equal(nextViewerAction({...base, current: 'vnc', closeReason: 'The screen sharing ended'}).action, 'reconnect')
	assert.equal(nextViewerAction({...base, current: 'vnc', order: ['vnc'], everShown: false, shown: false, closeReason: 'The screen didn’t come up.', closeCode: 1011}).action, 'error')
	assert.equal(nextViewerAction({...base, current: 'vnc', everShown: false, shown: false, closeReason: '', failedStarts: 1}).action, 'reconnect')
	assert.equal(nextViewerAction({...base, current: 'vnc', everShown: false, shown: false, closeReason: '', failedStarts: 3}).action, 'error')
	assert.equal(nextViewerAction({...base, current: 'vnc', everShown: false, shown: false, closeReason: 'The screen sharing ended', closeCode: 1000, failedStarts: 1}).action, 'reconnect')
	assert.equal(nextViewerAction({...base, current: 'vnc', everShown: false, shown: false, closeReason: 'The screen sharing ended', closeCode: 1000, failedStarts: 3}).action, 'error')
	assert.equal(nextViewerAction({...base, current: 'vnc', failed: ['direct'], closeReason: 'Lost connection to the Hyprland GPU stream.'}).action, 'reconnect')
})

test('a desktop that cannot do everything says what is missing', async () => {
	const software = desktopOperationNotice({capture: 'software'})
	assert.match(software.text, /Mouse and keyboard/)
	assert.match(software.text, /CPU/)
	assert.match(desktopOperationNotice({capture: 'portal'}).text, /someone at the computer has to allow it/)
	assert.match(desktopOperationNotice({capture: 'macos'}).text, /main display/)
	assert.equal(desktopOperationNotice({capture: 'desktop'}), null)
	assert.equal(desktopOperationNotice({capture: 'x11'}), null)
	assert.equal(desktopOperationNotice({encoder: 'h264_vaapi'}), null)
	assert.match(desktopOperationNotice({encoder: 'libx264'}).text, /encoded on the CPU/)
	assert.match(desktopOperationNotice({handoff: true}).text, /only the picture/)
	assert.doesNotMatch(desktopOperationNotice({handoff: true}).text, /screen sharing/)
	assert.match(desktopOperationNotice({capture: 'software', handoff: true, encoder: 'libx264'}).text, /Mouse and keyboard/)
	const view = await readFile(new URL('../web/src/Console.tsx', import.meta.url), 'utf8')
	assert.match(view, /desktopname/)
	assert.match(view, /Opening the picture another way/)
	assert.doesNotMatch(view, /Switching to screen sharing/)
	assert.match(view, /DesktopLimitBanner/)
	const direct = await readFile(new URL('../web/src/HyprlandView.tsx', import.meta.url), 'utf8')
	assert.match(direct, /DesktopLimitBanner/)
	const banner = await readFile(new URL('../web/src/DesktopLimitBanner.tsx', import.meta.url), 'utf8')
	assert.match(banner, /sessionStorage/)
})

test('every wayvnc MODC starts has its own control socket', async () => {
	for (const file of ['../omarchyd/server.mjs', '../install.sh']) {
		const src = await readFile(new URL(file, import.meta.url), 'utf8')
		assert.match(src, /wayvnc --max-fps=30 -S %t\/omarchy-server\/wayvncctl --unix-socket/, file)
	}
	const server = await readFile(new URL('../omarchyd/server.mjs', import.meta.url), 'utf8')
	assert.match(server, /'\/usr\/bin\/wayvnc', '--max-fps=30', '-S'/)
	const agent = await readFile(new URL('../connector/agent.py', import.meta.url), 'utf8')
	assert.match(agent, /\["wayvnc", "--max-fps=30", "-S"/)
})
