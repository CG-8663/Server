import assert from 'node:assert/strict'
import {test} from 'node:test'

import {cellOf, noteMouseEncoding, noteTerminalReset, stepsFromCarry, swipeKind, wheelReports} from '../web/src/termScroll.ts'

test('a program that asked for SGR cells gets a wheel, and every other program keeps its swipe', () => {
	assert.equal(swipeKind('any', 'sgr', false), 'wheel')
	assert.equal(swipeKind('drag', 'sgr', true), 'wheel')
	assert.equal(swipeKind('vt200', 'sgr', false), 'wheel')
	assert.equal(swipeKind('none', 'sgr', false), 'viewport')
	assert.equal(swipeKind('none', 'none', true), 'arrows')
	assert.equal(swipeKind('none', 'none', false), 'viewport')
	assert.equal(swipeKind('x10', 'sgr', true), 'arrows')
	assert.equal(swipeKind('any', 'pixels', false), 'viewport')
	assert.equal(swipeKind('any', 'none', true), 'arrows')
})

test('a full reset clears the encoding, so the next program keeps its own swipe', () => {
	assert.equal(noteTerminalReset(), 'none')
	assert.equal(swipeKind('vt200', noteTerminalReset(), false), 'viewport')
	assert.equal(swipeKind('any', noteTerminalReset(), true), 'arrows')
	assert.equal(swipeKind('drag', 'sgr', true), 'wheel')
})

test('mouse mode tracks the last cell or pixel request', () => {
	let encoding = 'none'
	encoding = noteMouseEncoding(encoding, 'l', [1006, 1000, 1002, 1003])
	encoding = noteMouseEncoding(encoding, 'h', [1006])
	assert.equal(encoding, 'sgr')
	encoding = noteMouseEncoding(encoding, 'h', [1016])
	assert.equal(encoding, 'pixels')
	encoding = noteMouseEncoding(encoding, 'l', [1016])
	assert.equal(encoding, 'none')
	encoding = noteMouseEncoding('sgr', 'l', [1000])
	assert.equal(encoding, 'sgr')
})

test('a wheel report names the cell and the direction, one report per row', () => {
	assert.equal(wheelReports(2, 4, 9), '\x1b[<65;4;9M\x1b[<65;4;9M')
	assert.equal(wheelReports(-1, 1, 1), '\x1b[<64;1;1M')
	assert.equal(wheelReports(0, 1, 1), '')
	const at = cellOf(25, 45, 10, 10, 10, 20, 80, 24)
	assert.deepEqual(at, {col: 2, row: 2})
	assert.deepEqual(cellOf(0, 0, 10, 10, 10, 20, 80, 24), {col: 1, row: 1})
	assert.deepEqual(cellOf(900, 900, 0, 0, 10, 20, 80, 24), {col: 80, row: 24})
})

test('pixel drag becomes whole rows and keeps the remainder', () => {
	const first = stepsFromCarry(0, 25, 20)
	assert.equal(first.steps, 1)
	assert.equal(first.carry, 5)
	const second = stepsFromCarry(first.carry, 10, 20)
	assert.equal(second.steps, 0)
	assert.equal(second.carry, 15)
	const back = stepsFromCarry(0, -50, 20)
	assert.equal(back.steps, -2)
	assert.equal(back.carry, -10)
})
