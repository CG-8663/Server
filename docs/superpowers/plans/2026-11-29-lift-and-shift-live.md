# Lift and Shift Live Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Prefer Live relocate when both hosts can converge memory (and disk) with a short final pause; otherwise keep Offline as the working path from the Offline plan.

**Architecture:** New helper migrate verbs on top of `#1171` remote parity and Offline move RPCs. Omarchyd still orchestrates; Live is a mode on the same `machines.move` / `containers.move` RPCs. Session libvirt + passt + no shared storage may leave Live disabled with a plain reason—that is acceptable.

**Tech Stack:** Same as Offline plan; plus libvirt migrate / Incus move research on Omarchy hosts.

**Spec:** `docs/superpowers/specs/2026-11-28-lift-and-shift-design.md` §5 Live engines

**Depends on:** Offline move RPCs + UI (`2026-11-29-lift-and-shift-offline.md`) merged or stacked.

## Global Constraints

- Same repo constraints as Offline plan (no version bumps; stack on `#1171`; owner-only).
- Do not remove Offline fallback.
- Live preflight failures are **hard**; never silently fall through mid-click—offer Offline instead.
- LAN two-node validation required before claiming Live works; CI may remain mocked.

## File map

- Modify: `connector/vm-helper.py` — migrate verbs (probe + run)
- Modify: `connector/lxc-helper.py` — migrate/move verbs when Incus supports it
- Modify: `omarchyd/machines.mjs` / `containers.mjs` — `mode:'live'` branch
- Modify: `omarchyd/guest-move.mjs` — Live capability classification
- Modify: Move UI — enable Live when preview says ok
- Tests: helper unittests + mocked omarchyd sequences

---

### Task 1: VM Live capability probe

**Files:**
- Modify: `connector/vm-helper.py`, `connector/test_vm_helper.py`
- Modify: `omarchyd/guest-move.mjs`, `test/guest-move.test.mjs`

**Interfaces:**
- Produces: `vm-migrate-probe` → `{ok: boolean, reason?: string, needsRamMb?: number}` reflecting session-libvirt reality
- Preview Live uses probe on **both** ends

- [x] **Step 1: Failing helper + preview tests**

- [x] **Step 2: Implement probe** (honest `ok:false` with reason is fine for first commit if migrate isn’t ready)

- [x] **Step 3: Commit** — `Probe whether a VM can live-migrate between hosts`

---

### Task 2: VM Live migrate path

**Files:**
- Modify: `connector/vm-helper.py`, `omarchyd/machines.mjs`, `test/machines-move.test.mjs`

**Interfaces:**
- Produces: `vm-migrate` (or split prepare/iterate/finish verbs) orchestrated by `machines.move` when `mode:'live'`
- Commit `hostId` only after dest running; tear down source; failure → source authoritative if possible

- [x] **Step 1: Document exact libvirt flags chosen in a short comment at the helper entrypoint**

- [x] **Step 2: Failing mocked sequence test**

- [x] **Step 3: Implement** — refuse before any disk copy. `virsh migrate --live --copy-storage-all` is documented and not run: qemu:///session has no migration listener, disks are local, and passt does not migrate.

- [x] **Step 4: LAN manual checklist** in the PR body (two Omarchy PCs) — record it when the PR is opened. Do not claim Live works until two computers show the guest still running on the destination.

- [x] **Step 5: Commit** — covered by the probe commit. There is no successful live-migrate path to ship.

---

### Task 3: LXC Live capability + move

**Files:**
- Modify: `connector/lxc-helper.py`, `omarchyd/containers.mjs`, tests

**Interfaces:**
- Incus move/migrate when both helpers support it; else preview disables Live

- [x] **Step 1: Probe + failing tests**

- [x] **Step 2: Implement or keep disabled with reason** — local Incus is not a remote of the other computer, so Live stays off.

- [x] **Step 3: Commit** — `Live-move a system container when Incus allows it`

---

### Task 4: UI enable Live

**Files:**
- Modify: `web/src/fleet/MoveGuestSheet.tsx`

- [x] **Step 1: Default to Live when `live.ok`; else Offline with reason** — already shipped with the Move sheet (`initialMoveMode`).

- [x] **Step 2: tsc + Commit** — no further UI change. The sheet follows `live.ok` from the preview.
