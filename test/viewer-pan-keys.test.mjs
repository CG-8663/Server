// A zoomed photo in the file viewer is panned with the arrow keys instead of switching files (#517).
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'

import {PAN_STEP, panDeltaForKey} from '../web/src/screens/viewer/panKeys.ts'

test('arrow keys move the picture opposite to the way the view moves', () => {
	assert.deepEqual(panDeltaForKey('ArrowRight'), {x: -PAN_STEP, y: 0})
	assert.deepEqual(panDeltaForKey('ArrowLeft'), {x: PAN_STEP, y: 0})
	assert.deepEqual(panDeltaForKey('ArrowDown'), {x: 0, y: -PAN_STEP})
	assert.deepEqual(panDeltaForKey('ArrowUp'), {x: 0, y: PAN_STEP})
	assert.equal(panDeltaForKey('a'), null)
})

test('opening a picture uses the read-only view and can copy a region', () => {
	const files = readFileSync(new URL('../web/src/screens/Files.tsx', import.meta.url), 'utf8')
	const view = readFileSync(new URL('../web/src/screens/FileReadView.tsx', import.meta.url), 'utf8')
	assert.match(files, /FileReadView/)
	assert.equal(files.includes('FileViewer'), false)
	assert.match(view, /Copy region/)
	assert.equal(view.includes('There’s no viewer for this kind of file yet'), false)
})
