import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'

import {backgroundFitClass, backgroundFitOf, tileBackgroundSize} from '../web/src/backgroundFit.ts'

test('an unknown picture fit is Fit, and the others name their own class', () => {
	assert.equal(backgroundFitOf(undefined), 'fit')
	assert.equal(backgroundFitOf('cover'), 'fit')
	assert.equal(backgroundFitOf('letterbox'), 'letterbox')
	assert.equal(backgroundFitClass(null), '')
	assert.equal(backgroundFitClass('fit'), '')
	assert.equal(backgroundFitClass('stretch'), 'bg-stretch')
	assert.equal(backgroundFitClass('letterbox'), 'bg-letterbox')
	assert.equal(backgroundFitClass('tile'), 'bg-tile')
	assert.equal(backgroundFitClass('center'), 'bg-center')
	assert.equal(tileBackgroundSize({width: 200, height: 140}, {width: 1920, height: 1080}), 'auto')
	assert.equal(tileBackgroundSize({width: 0, height: 100}, {width: 1920, height: 1080}), 'auto')
	// A wallpaper larger than the screen would otherwise show only its corner.
	assert.equal(tileBackgroundSize({width: 4335, height: 2990}, {width: 1920, height: 1080}), '783px 540px')
	assert.match(readFileSync(new URL('../web/src/ui.tsx', import.meta.url), 'utf8'), /tileBackgroundSize\(/)
	assert.match(readFileSync(new URL('../web/src/desktop/Desktop.tsx', import.meta.url), 'utf8'), /tileBackgroundSize\(/)
})

test('Appearance offers the picture fit, and both walls use it', () => {
	const appearance = readFileSync(new URL('../web/src/desktop/Personalize.tsx', import.meta.url), 'utf8')
	const backdrop = readFileSync(new URL('../web/src/ui.tsx', import.meta.url), 'utf8')
	const desk = readFileSync(new URL('../web/src/desktop/Desktop.tsx', import.meta.url), 'utf8')
	const css = readFileSync(new URL('../web/src/styles.css', import.meta.url), 'utf8')
	assert.match(appearance, /label="Picture fit"/)
	assert.match(appearance, /BACKGROUND_FIT_LABEL/)
	assert.match(backdrop, /backgroundFitClass\(prefs\.backgroundFit\)/)
	assert.match(desk, /backgroundFitClass\(prefs\.backgroundFit\)/)
	assert.match(css, /\.backdrop \.wall\.bg-letterbox[\s\S]*background-size:\s*contain/)
	assert.match(css, /\.wall-layer\.bg-stretch[\s\S]*background-size:\s*100% 100%/)
	assert.match(css, /\.backdrop \.wall\.bg-tile[\s\S]*background-repeat:\s*repeat/)
	assert.match(css, /\.wall-layer\.bg-center[\s\S]*background-size:\s*auto/)
})
