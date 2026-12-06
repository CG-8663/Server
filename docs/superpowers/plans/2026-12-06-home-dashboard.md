# Home dashboard Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Home becomes the data-center dashboard in the spec, with a pencil that shows or hides each widget, and this server's own readings move to System.

**Architecture:** Task 1 and Task 2 land the widget ids, the account preference, and a dashboard shell that Home mounts. Tasks 3 through 9 each add one reading in files only that task owns. Task 10 is the only later task that edits the shell: it registers those widgets, removes the old fact row, and proves every checklist line.

**Tech Stack:** React, TypeScript, existing `query()` RPC, Node test runner, `omarchyd` samplers that already exist.

**Spec:** `docs/superpowers/specs/2026-12-06-home-dashboard.md`

## Global Constraints

- The spec is the authority. If this plan and the spec disagree, follow the spec and record the mismatch.
- Widget ids, exactly: `cpu`, `memory`, `storage`, `network`, `gpu`, `battery`, `machines`, `apps`, `people`, `requests`, `transfers`, `map`.
- Default on: `cpu`, `memory`, `storage`, `gpu`, `battery`, `machines`, `apps`. Default off: `network`, `people`, `requests`, `transfers`, `map`.
- Preference field: `dashboardWidgets`, shape `{on: string[], off: string[]} | null`. Do not store this in `statPicks`.
- Copy, exact: pencil `Choose what Home shows`, sheet title `Dashboard`, empty body `Nothing shown`.
- People excludes this server. Each sign-in counts. Virtual machines and joined computers count. System containers do not.
- GPS stores one current fix. No trail.
- No second history sampler. Use `system.history` and `swarm.history`.
- A guest's processor stays out of the fleet total.
- Do not bump the product version. Do not edit `INSTALLER_REVISION`.
- Commit subjects are sentence case, with no `feat:` prefix. End each commit with `Co-Authored-By: Grok 4.7`.
- Tabs, no semicolons, single quotes, matching the surrounding web code.
- Do not switch, commit, or push the live clone at `/home/joseph/code/omarchy-server`.
- Push only with `git push origin HEAD:BRANCH` after the owner asks. Do not set upstream.
- Tests run as uid 1000 from the worktree: `node --experimental-strip-types --import ./test/retry-rm.mjs --test --test-concurrency=1 <files>`.
- After compaction, read the spec checklist and this plan's ledger before writing code. Do not re-do a task whose commit is already in `git log`.

## Review Focus

These are the misses a reasonable person would hit. Each one has a test on the task that owns it.

1. This server's own sign-in counted in People. Task 5 asserts a server session is excluded and a virtual-machine session is included.
2. A GPS fix appended as a trail. Task 8 asserts the second fix replaces the first and the stored value has one position.
3. Network shows a percent when no link speed exists. Task 4 asserts the reading is a byte rate and the saturated flag is false.
4. Turning off a machine gauge also turns off the Home widget, because the lists were merged. Task 1 asserts `statPicks` and `dashboardWidgets` are separate fields.
5. The old uptime fact still on Home after System gained uptime. Task 10 asserts the Home fact row is gone and System renders the uptime.
6. A dial row on the desktop only switches the phone tab, which is what `openFleetMember` does today. Task 10 asserts the row uses the Manage path: a machine window on the desktop, the machine page on the phone.

## File ownership

Later tasks must not edit a file they do not own. That is what makes the split safe.

| Task | Owns | Must not edit |
| --- | --- | --- |
| 1 | `web/src/home/widgets.ts`, `web/src/ui.tsx` (the one pref field), `web/src/prefsSync.ts` (one key), `test/home-widgets.test.mjs` | `Home.tsx` |
| 2 | `web/src/home/Dashboard.tsx`, `web/src/screens/Home.tsx` (mount only), `test/home-dashboard.test.mjs` | widget modules |
| 3 | `web/src/home/performance.ts`, `web/src/fleet/dayLine.ts`, `test/day-line.test.mjs` | `Dashboard.tsx` |
| 4 | `web/src/home/network.ts`, `omarchyd/link-speed.mjs`, `test/link-speed.test.mjs` | `Dashboard.tsx` |
| 5 | `web/src/home/people.ts`, `omarchyd/sign-ins.mjs`, `test/sign-ins.test.mjs` | `Dashboard.tsx` |
| 6 | `web/src/home/requests.ts`, `omarchyd/app-requests.mjs`, `test/app-requests.test.mjs` | `Dashboard.tsx` |
| 7 | `web/src/home/transfers.ts`, `test/home-transfers.test.mjs` | `TransferJobs.tsx` behavior |
| 8 | `web/src/home/places.ts`, `omarchyd/places.mjs`, `test/places.test.mjs` | `Dashboard.tsx` |
| 9 | `web/src/screens/More.tsx`, `test/system-home-facts.test.mjs` | `Home.tsx` |
| 10 | `web/src/home/registry.ts`, `web/src/home/Dashboard.tsx`, `web/src/screens/Home.tsx` (delete the old fact row only), `test/home-dashboard.test.mjs` | the reading modules' formulas |

## How to split the work

Conversation memory does not survive compaction. Each agent receives a task brief extracted from this file, the spec path, and the interfaces below. It does not receive the chat.

**Wave 0, one agent, before anything else.** Tasks 1 and 2. They create the ids and the shell. Nothing in wave 1 is startable until both commits are on the feature branch.

**Wave 1, seven agents, after wave 0.** Tasks 3, 4, 5, 6, 7, 8, and 9. Give each agent its own git worktree from the wave 0 commit. They do not share files, so they may run at the same time. Each commits only its owned files.

**Wave 2, one integrator.** Task 10. It starts only after every wave 1 commit has been merged onto the feature branch, one branch at a time. It is the only agent allowed to import the widget modules into the shell.

Do not dispatch two agents into the same worktree. Do not let a wave 1 agent "quickly" edit `Dashboard.tsx` or `Home.tsx`.

If a session is compacted mid-wave, the next session reads `git log` and the ledger, marks the finished tasks, and dispatches only the tasks with no commit.

## Ledger

The controller keeps `.superpowers/sdd/<this-plan>/progress.md` (created by the subagent-driven-development skill). The first line is `# SDD ledger — plan: docs/superpowers/plans/2026-12-06-home-dashboard.md`. Each finished task appends `Task N: complete (commits <base>..<head>)`.

---

### Task 1: Widget ids and the account preference

**Files:**
- Create: `web/src/home/widgets.ts`
- Modify: `web/src/ui.tsx` (the `Prefs` type and its cleaner only)
- Modify: `web/src/prefsSync.ts` (add the key)
- Test: `test/home-widgets.test.mjs`

**Interfaces:**
- Consumes: nothing
- Produces:
  - `DashboardWidgetId` union of the twelve ids
  - `DASHBOARD_WIDGETS` in sheet order
  - `DASHBOARD_DEFAULT_ON` set of the seven default-on ids
  - `dashboardShown(id, picks): boolean`
  - `toggleDashboardWidget(picks, id, on)` returning the next picks or `null` when both lists are empty
  - `Prefs['dashboardWidgets']` included in `SYNCED_PREF_KEYS`

- [ ] **Step 1: Write the failing test**

```js
import assert from 'node:assert/strict'
import {dashboardShown, toggleDashboardWidget, DASHBOARD_WIDGETS, DASHBOARD_DEFAULT_ON} from '../web/src/home/widgets.ts'

test('defaults', () => {
  assert.deepEqual(DASHBOARD_WIDGETS.map((w) => w.id), ['cpu', 'memory', 'storage', 'network', 'gpu', 'battery', 'machines', 'apps', 'people', 'requests', 'transfers', 'map'])
  assert.equal(dashboardShown('cpu', null), true)
  assert.equal(dashboardShown('map', null), false)
  assert.equal(DASHBOARD_DEFAULT_ON.has('gpu'), true)
  assert.equal(DASHBOARD_DEFAULT_ON.has('network'), false)
})

test('an explicit off beats the default', () => {
  const picks = toggleDashboardWidget(null, 'cpu', false)
  assert.equal(dashboardShown('cpu', picks), false)
  assert.equal(dashboardShown('memory', picks), true)
})

test('an explicit on shows a default-off widget', () => {
  const picks = toggleDashboardWidget(null, 'people', true)
  assert.equal(dashboardShown('people', picks), true)
})
```

- [ ] **Step 2: Run the test and confirm it fails**

Run: `node --experimental-strip-types --import ./test/retry-rm.mjs --test --test-concurrency=1 test/home-widgets.test.mjs`

Expected: FAIL, module not found.

- [ ] **Step 3: Implement the module and add `dashboardWidgets` beside `statPicks`**

`dashboardShown` follows the spec: `on` wins, then `off`, then the default-on set. Add `dashboardWidgets` to `SYNCED_PREF_KEYS` without removing `statPicks`.

- [ ] **Step 4: Re-run the test**

Expected: PASS. Also assert in the same file that `SYNCED_PREF_KEYS` includes `dashboardWidgets` and still includes `statPicks`.

- [ ] **Step 5: Commit**

Subject: `Remember which Home dashboard widgets an account shows.`

### Task 2: Dashboard shell, pencil, and pins left alone

**Files:**
- Create: `web/src/home/Dashboard.tsx`
- Modify: `web/src/screens/Home.tsx` so the meters mount `Dashboard` and the pinned sections stay in `Home.tsx`
- Test: `test/home-dashboard.test.mjs`

**Interfaces:**
- Consumes: `dashboardShown`, `DASHBOARD_WIDGETS`, `toggleDashboardWidget` from Task 1
- Produces: `Dashboard` renders the four section slots and the pencil. Widget bodies may be empty placeholders until Task 10. The sheet lists every widget by `DASHBOARD_WIDGETS`.

- [ ] **Step 1: Write the failing test**

Assert the pencil's accessible name is `Choose what Home shows`, the sheet title is `Dashboard`, the sheet lists all twelve names, and an account with every widget forced off renders `Nothing shown`. Assert the pinned-machines heading is still rendered by Home when pins exist, and that the sheet source does not contain the word `Pinned`.

- [ ] **Step 2: Run the test and confirm it fails**

- [ ] **Step 3: Implement the shell**

Move the current rings into the Performance slot without changing their numbers yet. Leave the old fact row in place until Task 10, so wave 1 does not depend on its removal. The pencil writes `dashboardWidgets` through the same prefs setter `StatRegion` uses.

- [ ] **Step 4: Re-run `test/home-dashboard.test.mjs` and `test/home-widgets.test.mjs`**

Expected: PASS.

- [ ] **Step 5: Commit**

Subject: `Add the Home dashboard sheet for showing and hiding widgets.`

### Task 3: Performance day lines

**Files:**
- Create: `web/src/fleet/dayLine.ts`
- Create: `web/src/home/performance.ts`
- Test: `test/day-line.test.mjs`

**Interfaces:**
- Consumes: `fleetRings` weights. Point shape from `system.history`: `{t, cpu, memPct, diskPct, netRx, netTx}`. Point shape from `swarm.history`: `{at, cpu, memPct, diskPct, netRx, netTx}`.
- Produces:
  - `fleetDayLine(samples: {id, name, cores, online, points: DayPoint[]}[]): {cpu: number[], memory: number[], storage: number[], busiest: {cpu: string | null, memory: string | null, storage: string | null}}`
  - `swapLine(machines: {name: string, swapUsed: number, swapTotal: number}[]): {name: string, used: number} | null` returning null when every `swapUsed` is 0
  - `orderDialList(rows: {id: string, name: string, value: number | null}[]):` the same rows, highest `value` first, `null` last, name ascending on a tie
  - `performanceReading(id: 'cpu' | 'memory' | 'storage' | 'gpu' | 'battery')` with `label` and `caption`. The dial opens the list. It does not navigate away.

- [ ] **Step 1: Write the failing test**

A host at 50% of 4 cores and a guest at 100% of 2 cores produces a CPU line of 50, not an average that includes the guest. Two machines, memory 10 of 10 and 0 of 10, name the first as busiest. Swap used 0 returns null. Swap used above 0 returns that machine's name. `orderDialList` of 10, null, and 40 returns the 40 first, then the 10, then the null. Two rows at 40 return the one whose name sorts first.

- [ ] **Step 2: Run it and confirm FAIL**

- [ ] **Step 3: Implement the pure functions**

Do not fetch inside `dayLine.ts`. The fetch from `system.history` and `swarm.history` lives in `performance.ts` and is covered by a source assertion that those two method names are the only history calls.

- [ ] **Step 4: Re-run the test**

Expected: PASS.

- [ ] **Step 5: Commit**

Subject: `Add the fleet's last day for processor, memory, and storage.`

### Task 4: Network saturation

**Files:**
- Create: `omarchyd/link-speed.mjs`
- Create: `web/src/home/network.ts`
- Test: `test/link-speed.test.mjs`

**Interfaces:**
- Consumes: current `net.rx` and `net.tx` in bytes per second
- Produces:
  - `linkUtilization({rx, tx, megabits}: {rx: number | null, tx: number | null, megabits: number | null}): {percent: number | null, rate: number | null, saturated: boolean}`
  - `busiestPort(ports): {machineId, name, percent, rate, megabits, line: number[]} | null`
  - `line` is that port's own last day, from the `netRx` and `netTx` already stored on `system.history` or `swarm.history`. It is a percent only where the link speed is known, otherwise a byte rate.
  - Admin speed stored per machine id as a positive integer of megabits, separate from the reported speed. Reported speed wins when it is a positive number. Admin speed is used only when the report is missing.

- [ ] **Step 1: Write the failing test**

`linkUtilization({rx: 50_000_000, tx: 0, megabits: 1000})` is about 40 percent and `saturated` is false. The same rates with `megabits: null` return `percent: null`, `saturated: false`, and the rate. A port at 95 percent of its link is the busiest of a set that also has a faster byte rate on an unknown link.

- [ ] **Step 2: Run it and confirm FAIL**

- [ ] **Step 3: Implement**

`saturated` is true at or above 90 percent of the known link. The widget caption is the machine name plus the link size, for example `nas · 1 Gbps`.

- [ ] **Step 4: Re-run the test**

Expected: PASS.

- [ ] **Step 5: Commit**

Subject: `Show the busiest network port as a percent of its link.`

### Task 5: People

**Files:**
- Create: `omarchyd/sign-ins.mjs`
- Create: `web/src/home/people.ts`
- Test: `test/sign-ins.test.mjs`

**Interfaces:**
- Consumes: a session list `{machineId, kind: 'server' | 'computer' | 'guest' | 'container', user: string}[]`
- Produces:
  - `peopleCount(sessions): {count: number, machineIds: string[]}`
  - `kind: 'server'` and `kind: 'container'` are dropped
  - `kind: 'guest'` and `kind: 'computer'` are kept
  - two sessions on one machine count as two, and the machine id appears once in `machineIds`

- [ ] **Step 1: Write the failing test**

Sessions: one on the server, two on a virtual machine, one on a joined computer, one in a system container. Count is 3. Machine ids are the virtual machine and the joined computer only.

- [ ] **Step 2: Run it and confirm FAIL**

- [ ] **Step 3: Implement the pure count, and a query that reads current graphical and shell sessions**

The query may return an empty list when a machine does not report sessions. An empty list is a count of 0, and the widget hides.

- [ ] **Step 4: Re-run the test**

Expected: PASS.

- [ ] **Step 5: Commit**

Subject: `Count people signed in on virtual machines and joined computers.`

### Task 6: App requests in the last hour

**Files:**
- Create: `omarchyd/app-requests.mjs`
- Create: `web/src/home/requests.ts`
- Test: `test/app-requests.test.mjs`

**Interfaces:**
- Consumes: timestamps of app requests, milliseconds
- Produces:
  - `requestsInLastHour(events: {appId: string, appName: string, at: number}[], now: number): {count: number, busiest: string | null}`
  - Events older than 60 minutes are dropped
  - `busiest` is the app name with the most events in that hour

- [ ] **Step 1: Write the failing test**

Three events for Jellyfin and one for Immich inside the hour, plus one Jellyfin event 61 minutes ago. Count is 4. Busiest is `Jellyfin`.

- [ ] **Step 2: Run it and confirm FAIL**

- [ ] **Step 3: Implement a ring buffer of the last hour on the server, and the pure summary**

Record a request when an installed app's HTTP proxy serves one. Do not count My Own Data Center's own pages.

- [ ] **Step 4: Re-run the test**

Expected: PASS.

- [ ] **Step 5: Commit**

Subject: `Count app requests over the last hour.`

### Task 7: Transfers widget

**Files:**
- Create: `web/src/home/transfers.ts`
- Test: `test/home-transfers.test.mjs`

**Interfaces:**
- Consumes: `TransferJob` from `web/src/transfers/TransferJobs.tsx` (`kind` is `clip` | `file` | `upload` | `guest`, `state` includes `queued`, `running`, `failed`)
- Produces:
  - `transferWidget(jobs): {count: number, failed: number, hide: boolean}`
  - `count` is `queued` plus `running`
  - `failed` is the failed count
  - `hide` is true only when `count` is 0 and `failed` is 0

- [ ] **Step 1: Write the failing test**

One running file move, one queued guest move, one failed clip. Count 2, failed 1, hide false. An empty list hides.

- [ ] **Step 2: Run it and confirm FAIL**

- [ ] **Step 3: Implement the pure function**

The caption `1 failed` is formatted in this module from `failed`. The tap target is the existing transfer list route.

- [ ] **Step 4: Re-run the test**

Expected: PASS.

- [ ] **Step 5: Commit**

Subject: `Summarize transfers that are still in progress.`

### Task 8: Places and the map

**Files:**
- Create: `omarchyd/places.mjs`
- Create: `web/src/home/places.ts`
- Test: `test/places.test.mjs`

**Interfaces:**
- Consumes: a machine id, an optional admin place, an optional GPS fix `{lat, lon, at}`
- Produces:
  - `savePlace(current, next): Place | null` where `Place` is `{machineId, name, lat, lon, source: 'admin' | 'gps'}`
  - a second GPS fix replaces the first. The result has one position.
  - `stackPlaces(places): {name, lat, lon, machineIds: string[]}[]` groups by the same name and the same rounded position
  - `unplacedCount(machineIds, places): number`

- [ ] **Step 1: Write the failing test**

Two GPS fixes for one machine leave one place, and the newer coordinates win. Two machines named `home` at the same position become one pin with two ids. A machine in neither list adds one to `unplacedCount`.

- [ ] **Step 2: Run it and confirm FAIL**

- [ ] **Step 3: Implement storage of one place per machine id**

Admin name plus a GPS fix keeps the admin name and the GPS coordinates. No array of past fixes is written.

- [ ] **Step 4: Re-run the test**

Expected: PASS.

- [ ] **Step 5: Commit**

Subject: `Remember one place for each machine.`

### Task 9: This server's readings on System

**Files:**
- Modify: `web/src/screens/More.tsx`
- Test: `test/system-home-facts.test.mjs`

**Interfaces:**
- Consumes: the uptime, processor, memory, disk, and temperature queries Home already uses (`useUptime`, `useCpu`, `useMemory`, `useDisk`, `useTemp`)
- Produces: System renders those five readings for this server above `Your server`. Home is unchanged in this task.

- [ ] **Step 1: Write the failing test**

The System screen source renders the uptime reading and this server's processor, memory, disk, and temperature. The test loads `More.tsx` the way the existing screen tests load a screen.

- [ ] **Step 2: Run it and confirm FAIL**

- [ ] **Step 3: Add the readings to System**

Use the same format Home uses today for uptime and temperature. Do not remove them from Home in this task.

- [ ] **Step 4: Re-run the test**

Expected: PASS.

- [ ] **Step 5: Commit**

Subject: `Show this server's own readings on System.`

### Task 10: Register the widgets and clear the old facts

**Files:**
- Create: `web/src/home/registry.ts`
- Modify: `web/src/home/Dashboard.tsx`
- Modify: `web/src/screens/Home.tsx` (remove the `.facts` row only)
- Test: `test/home-dashboard.test.mjs`

**Interfaces:**
- Consumes: every `*Reading` export from Tasks 3 through 8, `dashboardShown` from Task 1, System readings from Task 9
- Produces: the dashboard rendered from the registry. Each widget's tap uses the target in the spec table. The old uptime, temperature, apps-running, and swarm-online facts are gone from Home.

- [ ] **Step 1: Extend the failing test**

Assert Home's source no longer contains `Up {duration` or `apps running`. Assert the registry maps every id in `DASHBOARD_WIDGETS` to a section of `performance`, `activity`, or `places`. Assert `map` is the only places widget and `people` is an activity widget. Assert a forced-off CPU does not render its label. Assert four computers online out of five renders `4/5`, and one failed app renders the caption on Apps. Assert two machines in one place render one pin, and the unplaced caption uses the spec's `2 machines have no place` when two machines have none. Assert a performance dial's sheet lists a 90% machine above a 10% machine, includes a link named `Machines`, and a machine row calls the Manage opener (`desk.open('machine', …)` on the desktop, the machine page on the phone) rather than only `openFleetMember`.

- [ ] **Step 2: Run it and confirm FAIL**

- [ ] **Step 3: Wire the registry and delete the fact row**

Pins stay in `Home.tsx` below `Dashboard`. An on-but-empty widget returns null from its reading and is not given a box.

- [ ] **Step 4: Re-run `test/home-dashboard.test.mjs`, `test/home-widgets.test.mjs`, `test/day-line.test.mjs`, `test/link-speed.test.mjs`, `test/sign-ins.test.mjs`, `test/app-requests.test.mjs`, `test/home-transfers.test.mjs`, `test/places.test.mjs`, and `test/system-home-facts.test.mjs`**

Expected: PASS.

- [ ] **Step 5: Walk the spec checklist**

Every checkbox in the spec's compaction checklist is implemented by a test named in this plan. If one is not, add the assertion before committing.

- [ ] **Step 6: Commit**

Subject: `Show the data-center widgets on Home and leave the server's own readings on System.`

## Spec coverage

| Checklist line | Task |
| --- | --- |
| Four sections, pencil, sheet rows, copy, pins excluded, Nothing shown | 2, 10 |
| Defaults and account sync | 1 |
| Hide when empty, stay checked | 7, 10 |
| Day lines, guest CPU, swap, busiest, dial order, GPU, battery | 3 |
| Manage on a dial row, and the Machines link on the sheet | 10 |
| Network percent, admin speed, rate without a percent, network tap | 4 |
| Machines and Apps counts | 10 |
| People rules | 5 |
| Requests | 6 |
| Transfers | 7 |
| Map, admin place, one GPS fix, unplaced count | 8 |
| System readings, Home facts removed | 9, 10 |
