// System keeps this server's own readings. The test reads the screen source, same as the other screen tests.
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'

const more = readFileSync(new URL('../web/src/screens/More.tsx', import.meta.url), 'utf8')

test("System renders this server's uptime, processor, memory, disk, and temperature above Your server", () => {
	const start = more.indexOf('export function More')
	assert.ok(start !== -1)
	const screen = more.slice(start)
	const heading = screen.indexOf('<h2>Your server</h2>')
	assert.ok(heading > 0)
	const above = screen.slice(0, heading)

	assert.match(above, /useUptime\(\)/)
	assert.match(above, /useCpu\(\)/)
	assert.match(above, /useMemory\(\)/)
	assert.match(above, /useDisk\(\)/)
	assert.match(above, /useTemp\(\)/)
	assert.match(above, /className="facts"/)
	assert.match(above, /Up \{duration\(uptime\.data\)\}/)
	assert.match(above, /temp\.data\?\.temperature != null/)
	assert.match(above, /formatTemp\(temp\.data\.temperature, tempUnit\)/)
	assert.match(above, /Processor \{cpu\.data \? `\$\{Math\.round\(cpu\.data\.totalUsed\)\}%`/)
	assert.match(above, /Memory \{mem\.data \? `\$\{bytes\(mem\.data\.totalUsed, 1, 1024\)\} of \$\{bytes\(mem\.data\.size, 0, 1024\)\}`/)
	assert.match(above, /diskAll\(disk\.data\)/)
	assert.match(above, /Disk \{space \? `\$\{bytes\(space\.used, 1\)\} of \$\{bytes\(diskTotal, 0\)\}`/)

	const uptimeAt = above.indexOf('Up {duration(uptime.data)}')
	const processorAt = above.indexOf('Processor ')
	const memoryAt = above.indexOf('Memory ')
	const diskAt = above.indexOf('Disk ')
	const tempAt = above.indexOf('formatTemp(temp.data.temperature, tempUnit)')
	assert.ok(uptimeAt !== -1 && processorAt > uptimeAt && memoryAt > processorAt && diskAt > memoryAt && tempAt > diskAt)
})
