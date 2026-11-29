# Fleet Pin Cleanup Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** When the owner deletes a VM or system container, remove matching Home dashboard pins so orphan tiles disappear.

**Architecture:** Pins live only in `localStorage` (`web/src/fleet/pins.ts`). After a successful uninstall/delete mutation in the SPA, filter out the pin for that guest. No server RPC.

**Tech Stack:** React, existing `usePins` / `pins.ts`, Vitest or the repo’s preferred web unit style if present; otherwise a small pure-function test file next to `pins.ts`.

**Spec:** `docs/superpowers/specs/2026-11-28-lift-and-shift-design.md` §8

## Global Constraints

- Parallel to lift-and-shift; may land on `main` / fleet tip without waiting for move RPCs.
- Do not bump `package.json` / `OMARCHYD_VERSION` / changelog.
- Tabs, no semicolons, single quotes in JS/TS.
- Pin shapes today: VM → `{kind:'vm', id: machineId, computer: SERVER_FLEET_ID}`; container → `{kind:'machine', id: containerName, computer: SERVER_FLEET_ID}` (see `Containers.tsx` / `Machines.tsx`).
- Commit messages: sentence case, no `feat:` prefix, no trailing period.

## File map

- Modify: `web/src/fleet/pins.ts` — add `removePin` / `withoutGuestPin`
- Modify: `web/src/fleet/PinButton.tsx` — expose remove via `usePins` if needed
- Modify: `web/src/machines/panels.tsx` (delete path calling `machines.uninstall`)
- Modify: `web/src/machines/pveDetail.tsx` if it also deletes
- Modify: `web/src/containers/Containers.tsx` — both delete buttons’ `onSuccess`
- Create: `web/src/fleet/pins.test.ts` (or match existing web test layout)

---

### Task 1: Pure pin removal helper

**Files:**
- Modify: `web/src/fleet/pins.ts`
- Create: `web/src/fleet/pins.test.ts`

**Interfaces:**
- Produces: `export function removePin(pins: readonly DashboardPin[], pin: DashboardPin): DashboardPin[]` — drops rows with the same `pinKey`, idempotent if absent

- [ ] **Step 1: Write the failing test**

```ts
import {removePin, type DashboardPin} from './pins'

const pins: DashboardPin[] = [
	{kind: 'vm', id: 'abc', computer: 'server'},
	{kind: 'machine', id: 'web', computer: 'server'},
]

test('removePin drops matching guest', () => {
	expect(removePin(pins, {kind: 'vm', id: 'abc', computer: 'server'})).toEqual([
		{kind: 'machine', id: 'web', computer: 'server'},
	])
})

test('removePin is idempotent', () => {
	expect(removePin(pins, {kind: 'vm', id: 'nope', computer: 'server'})).toEqual(pins)
})
```

- [ ] **Step 2: Run test — expect fail** (helper missing)

- [ ] **Step 3: Implement `removePin`** mirroring `togglePin`’s key filter

- [ ] **Step 4: Run test — expect pass**

- [ ] **Step 5: Commit** — `Drop dashboard pins when a guest is removed`

---

### Task 2: Wire delete success handlers

**Files:**
- Modify: `web/src/fleet/PinButton.tsx` — `usePins` returns `remove(pin)` that writes `PINS_KEY`
- Modify: `web/src/machines/panels.tsx` — after confirmed `machines.uninstall` success
- Modify: `web/src/containers/Containers.tsx` — after `containers.delete` success (both UI paths)

**Interfaces:**
- Consumes: `removePin`, existing pin shapes for that screen
- Produces: localStorage updated before/with navigation `onBack`

- [ ] **Step 1: Add `remove` to `usePins`**

- [ ] **Step 2: On VM delete success**, call `remove({kind:'vm', id: d.id, computer: SERVER_FLEET_ID})`

- [ ] **Step 3: On container delete success**, call `remove({kind:'machine', id: c.name, computer: SERVER_FLEET_ID})`

- [ ] **Step 4: Manual check** — pin a guest, delete it, Home no longer shows the tile

- [ ] **Step 5: Commit** — `Clear Home pins after VM or container delete`
