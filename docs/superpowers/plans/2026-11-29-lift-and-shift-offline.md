# Lift and Shift Offline Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Owner can Offline-move a VM or system container between this server and any capable joined computer, keeping the same inventory id/name, streaming bytes via connector primitives already shipped in `#1171`.

**Architecture:** Omarchyd orchestrates. Offline path reuses host-local **backup/export → cross-host stream → import under the same id → delete source → flip `hostId`**. Do not reuse `adoptOnHost` / `machines.clone` as-is (they allocate a **new** id and stay same-host). Live migrate is out of scope here (see the Live plan). Stack on **`feat/connector-refresh` (#1171)** / tip `c3509e2` or later.

**Tech Stack:** Node ESM omarchyd, `vm-helper` / `lxc-helper`, connector `call` + swarm file copy, React Move sheet, `node --test`, Python unittest.

**Spec:** `docs/superpowers/specs/2026-11-28-lift-and-shift-design.md` (revised 2026-11-29)

## Global Constraints

- Worktree: rebase/stack `feat/lift-and-shift` onto merged `#1171` (or `feat/connector-refresh` while open). Do not re-implement remote snapshot/backup/clone parity.
- No `package.json` / `OMARCHYD_VERSION` / changelog bumps.
- Tabs, no semicolons, single quotes (JS); Python 4-space in `connector/`.
- Owner-only mutations. RpcError codes: `PRECONDITION_FAILED`, `CONFLICT`, `NOT_FOUND`, `FORBIDDEN`, `BAD_REQUEST`, `BAD_GATEWAY`.
- NixOS 9p domain XML must keep **`driver type='path'`** (never `virtio-9p`).
- Offline soft-warns on space; does not hard-block unless destination grant/runtime missing or connectors stale for required verbs.
- Commit messages: sentence case, no `feat:` prefix, no trailing period.
- Tests: fake `call` / helpers; no real two-node CI required for Offline unit coverage.
- Known host failures unrelated to this branch are not your bugs.

## File map

Shared / preview:

- Create: `omarchyd/guest-move.mjs` — pure preview helpers (bytes estimate, soft/hard classification, connector freshness check inputs)
- Create: `test/guest-move.test.mjs`
- Modify: `omarchyd/server.mjs` — register RPCs; pass `call` / swarm status into machines/containers
- Modify: `server/app.mjs` — allow new procedure names if required by the allow list pattern

VM Offline:

- Modify: `omarchyd/machines.mjs` — `movePreview`, `move`; same-id adopt; cross-host backup transfer; commit `hostId`
- Modify: `connector/vm-helper.py` — only if transfer needs a new verb (e.g. `backup-send` / import-from-path); prefer orchestrating existing `vm-backup`, `vm-backup-import`, `vm-guest-copy` plus swarm file copy
- Modify: `connector/test_vm_helper.py` — only if helper verbs change
- Create: `test/machines-move.test.mjs`

LXC Offline:

- Modify: `omarchyd/containers.mjs` — `movePreview`, `move`; same name on dest; stream export
- Modify: `connector/lxc-helper.py` — only if export path / receive path needs a verb
- Create: `test/containers-move.test.mjs`

UI (can ship after one engine works, or with shared preview):

- Create: `web/src/fleet/MoveGuestSheet.tsx` — host picker, Live disabled reason, Offline, preflight text
- Modify: `web/src/machines/pveDetail.tsx` / `web/src/screens/Machines.tsx` — Move action
- Modify: `web/src/containers/Containers.tsx` — Move action
- Modify: `web/src/machines/api.ts` / containers API hooks
- Modify: `web/src/api.ts` — procedure allow lists if present

Do not modify: remote parity paths from `#1171` except to call them; do not start Live migrate verbs here.

**PR slices:** Tasks 1–2 → shared preview PR. Tasks 3–5 → VM Offline PR. Tasks 6–7 → LXC Offline PR. Task 8 → UI PR (or fold UI into each Offline PR).

---

### Task 1: Preview pure helpers

**Files:**
- Create: `omarchyd/guest-move.mjs`
- Create: `test/guest-move.test.mjs`

**Interfaces:**
- Produces:
  - `classifySpace({requiredBytes, freeBytes, mode})` → `{ok: boolean, hard: boolean, reason?: string}` — Live hard when free &lt; required; Offline soft warning only
  - `requireConnectorCurrent({updateAvailable, helperUpdateAvailable, mode})` → `{ok, reason?}` — hard for both modes when helpers lack verbs
  - `estimateVmBackupBytes(disks: {sizeBytes?: number}[])` → number

- [ ] **Step 1: Write failing tests** for soft vs hard space and stale connector

- [ ] **Step 2: Run** `node --test --test-concurrency=1 test/guest-move.test.mjs` — expect fail

- [ ] **Step 3: Implement helpers**

- [ ] **Step 4: Run tests — pass**

- [ ] **Step 5: Commit** — `Add guest move preview helpers`

---

### Task 2: Wire `movePreview` stubs on machines and containers

**Files:**
- Modify: `omarchyd/machines.mjs`
- Modify: `omarchyd/containers.mjs`
- Modify: `omarchyd/server.mjs` / `server/app.mjs` as needed
- Create or extend: `test/machines-move.test.mjs`, `test/containers-move.test.mjs` (preview-only cases)

**Interfaces:**
- Produces RPCs:
  - `machines.movePreview({id, hostId, mode})` → `{live: {ok, reason?}, offline: {ok, warnings[]}, bytes?, freeBytes?, destOnline, grantOk, connectorCurrent}`
  - `containers.movePreview({name, hostId?, toHostId, mode})` — same shape; `CONFLICT` without source `hostId` when names collide (reuse existing find logic)

- [ ] **Step 1: Failing tests** — missing dest grant; stale connector; ambiguous container name

- [ ] **Step 2: Implement preview** using swarm agent info (`vms`/`containers` abilities), `updateAvailable` / helper freshness from connector status, disk size sums

- [ ] **Step 3: Register procedures** owner-only mutations/queries matching nearby patterns (`movePreview` as query)

- [ ] **Step 4: Tests pass**

- [ ] **Step 5: Commit** — `Add machines and containers movePreview`

---

### Task 3: VM Offline — same-id import on destination (no transfer yet)

**Files:**
- Modify: `omarchyd/machines.mjs`
- Modify: `test/machines-move.test.mjs`

**Interfaces:**
- Consumes: existing `remoteCall` / `vm-backup-import` / `define` / NixOS write helpers from `#1171`
- Produces: internal `relocateOnHost(m, {hostId, backupId})` that:
  - Keeps **`m.id`** (unlike `adoptOnHost`)
  - Rewrites layout paths for dest host
  - Imports disks under same guest id
  - Redefines domain; restores NixOS config with `driver type='path'`
  - Does **not** yet flip `hostId` until verify (caller commits)

- [ ] **Step 1: Failing test** — after relocate helpers run with fake `call`, guest still has old `hostId` until commit; layout basenames correct

- [ ] **Step 2: Implement relocate without deleting source**

- [ ] **Step 3: Tests pass**

- [ ] **Step 4: Commit** — `Adopt a VM on another host under the same id`

---

### Task 4: VM Offline — cross-host backup stream + commit

**Files:**
- Modify: `omarchyd/machines.mjs`
- Possibly: `omarchyd/connector.mjs` / swarm files copy helpers already used by clips/transfers
- Modify: `test/machines-move.test.mjs`

**Interfaces:**
- Produces: `machines.move({id, hostId, mode:'offline'})` async busy task:
  1. Re-preview; soft warnings OK
  2. Ensure stopped **or** document live-backup-then-stop (prefer **stopped** for v1 Offline unless live backup already proven for that host)
  3. `vm-backup` on source host (or local backup dir when source is server)
  4. Stream backup directory to destination host data dir (server as relay: source→server→dest, or direct agent APIs if already exist — prefer existing `swarm.files.copyToServer` / `copyFromServer` patterns; do not invent a third transfer stack)
  5. `vm-backup-import` + define on dest
  6. Verify domain exists / can start (start if it was running before Offline stop)
  7. Flip `hostId`; persist
  8. Undefine/delete source disks + temp backup
  9. On failure before commit: delete dest partials; leave source

- [ ] **Step 1: Failing integration-style unit test** with fake `call` sequence and fake file copy

- [ ] **Step 2: Implement orchestration**

- [ ] **Step 3: Failure-path test** — error before commit leaves source `hostId`

- [ ] **Step 4: Commit** — `Move a virtual machine to another computer offline`

---

### Task 5: VM Offline — NixOS share + port-forward note

**Files:**
- Modify: `omarchyd/machines.mjs`
- Modify: `test/machines-move.test.mjs`

**Interfaces:**
- After import, copy NixOS configuration via `vm-read-nixos-config` / `vm-write-nixos-config` (same-host clone already does this in `adoptOnHost`)
- Port forwards remain on inventory; re-apply live forwards on dest if the product already has an apply helper; else leave for UI note only

- [ ] **Step 1: Test** that NixOS config write is invoked on dest for NixOS guests

- [ ] **Step 2: Implement**

- [ ] **Step 3: Commit** — `Preserve NixOS config when a VM moves`

---

### Task 6: LXC Offline — export / import same name

**Files:**
- Modify: `omarchyd/containers.mjs`
- Modify: `test/containers-move.test.mjs`

**Interfaces:**
- Produces: `containers.move({name, hostId?, toHostId, mode:'offline'})`
  1. Resolve source with same ambiguity rules as other container RPCs
  2. Stop if needed; `lxc-backup` / export on source
  3. Stream export file to dest (server relay)
  4. `lxc-restore-backup` / import **as the same name** on dest (inventory name unchanged)
  5. Re-apply published ports / resources / NixOS share from existing apply paths
  6. Flip routing/`hostId` fields the registry uses for that container
  7. Delete source instance + temp export
  8. Failure → source authoritative

- [ ] **Step 1: Failing tests** for happy path sequence and conflict without `hostId`

- [ ] **Step 2: Implement**

- [ ] **Step 3: Commit** — `Move a system container to another computer offline`

---

### Task 7: LXC Offline — grant / Incus readiness gates

**Files:**
- Modify: `omarchyd/containers.mjs`, `test/containers-move.test.mjs`

**Interfaces:**
- Preview and move refuse when dest lacks `containers` ability or Incus not ready (reuse fleet LXC status probes from `#1170`/`#1171`)

- [ ] **Step 1: Tests** for missing grant

- [ ] **Step 2: Implement**

- [ ] **Step 3: Commit** — `Refuse container move when the destination can’t run containers`

---

### Task 8: Move UI sheet

**Files:**
- Create: `web/src/fleet/MoveGuestSheet.tsx`
- Modify: machine detail + container detail action menus
- Modify: API hooks

**Interfaces:**
- Consumes: `*.movePreview` then `*.move`
- Live toggle shown but disabled when `live.ok === false`, reason text from preview
- Host picker: physical hosts + this server with correct grant, excluding current host

- [ ] **Step 1: Sheet with Offline default when Live disabled**

- [ ] **Step 2: Wire machines**

- [ ] **Step 3: Wire containers**

- [ ] **Step 4:** `npx tsc --noEmit -p web`

- [ ] **Step 5: Commit** — `Add Move to… for machines and containers`

---

### Task 9: Regression smoke against #1171 behaviors

**Files:** none new

- [ ] **Step 1: Run** existing remote backup/clone/snapshot tests that ship on `feat/connector-refresh`

- [ ] **Step 2: Run** `test/machines-move.test.mjs` `test/containers-move.test.mjs` `test/guest-move.test.mjs`

- [ ] **Step 3: Confirm** define XML fixtures still assert `driver type='path'` for NixOS shares

- [ ] **Step 4: Commit only if fixes needed** — `Keep remote guest actions working after move work`
