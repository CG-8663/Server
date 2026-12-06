# Home dashboard

> **For anyone resuming after compaction:** this file is the design. Do not implement from chat memory. The task list is `docs/superpowers/plans/2026-12-06-home-dashboard.md`. A feature is missing until its line in the checklist below is implemented and tested. Do not drop a widget, a default, a tap target, or an exclusion to save time.

**Status:** agreed in conversation on 2026-12-06. Not implemented. Not a pull request yet.

**Product:** My Own Data Center. Home is the data-center dashboard, on the phone and in the desktop Home window.

**Goal:** Home answers one question: is the whole data center fine, and where do I look if it is not? Each widget opens the screen that explains it. Readings that belong to this server alone move to System.

## Compaction checklist

Every line is a required feature. The plan task that owns it is in parentheses.

- [ ] Five sections. The default order is Performance now, Performance over time, Activity, Places, then Pins. The account can reorder every one of them (Task 2, Task 10)
- [ ] One pencil for the whole dashboard opens a sheet titled Dashboard (Task 2)
- [ ] Sheet rows: CPU, Memory, Storage, Network, GPU, Battery, Power, Machines, Virtual machines, Containers, Apps, People, Requests, Transfers, Map (Task 1)
- [ ] Choice saved on the account and synced, so the phone and the desktop match (Task 1)
- [ ] Pins are not in the sheet (Task 2)
- [ ] Default on: CPU, Memory, Storage, GPU, Battery, Power, Machines, Virtual machines, Containers, Apps (Task 1)
- [ ] Default off: Network, People, Requests, Transfers, Map (Task 1)
- [ ] A widget that is on but has nothing to say hides, and stays checked (Task 10)
- [ ] Every switch off shows the words `Nothing shown` (Task 2)
- [ ] CPU, memory, and storage are fleet totals, with a line for the last day (Task 3)
- [ ] Each last-day graph shows its name, the latest reading, and the words Last day
- [ ] A guest's processor is not counted on top of its host (Task 3, existing `fleetRings` rule)
- [ ] Memory shows a swap line only while some machine is swapping (Task 3)
- [ ] The caption under a performance widget names the busiest machine (Task 3)
- [ ] A performance dial opens the machine list, ordered by that reading, highest first (Task 3, Task 10)
- [ ] A machine in that list opens the same way as Manage on the Machines page (Task 10)
- [ ] That list has a link to the page for the stat. For these dials the page is Machines (Task 10)
- [ ] Network is the busiest port as a percent of its link (Task 4)
- [ ] Link speed comes from the machine when the system reports it, otherwise the admin sets it (Task 4)
- [ ] With no link speed, Home shows the rate and does not show a percent (Task 4)
- [ ] A network dial opens the same machine list, ordered by port use. A row opens that machine the way Manage does (Task 4, Task 10)
- [ ] GPU stays when a computer has one. Battery stays when a laptop is in the set (Task 3)
- [ ] Power adds graphics-card watts and processor package watts from the cpu-energy helper verb. The helper finds that category by the counter's name, on any vendor. A core counter is not added on top of its package. It hides when neither reports. It has a last-day line
- [ ] Machines count is computers online out of computers in the set. Tap opens Machines (Task 10)
- [ ] Virtual machines is running out of virtual machines. Tap opens Machines
- [ ] Containers is running out of system containers. Tap opens Machines
- [ ] Apps count is running out of installed. A failed app is the caption. Tap opens Apps (Task 10)
- [ ] People counts sign-ins on virtual machines and joined computers, not on this server (Task 5)
- [ ] One person at two machines counts as two. Tap opens Machines on the ones with someone there (Task 5)
- [ ] Requests are app requests in the last hour. The caption names the busiest app. Tap opens Apps (Task 6)
- [ ] Transfers counts files, clips, uploads, and machine moves in progress. A failure is the caption. Tap opens the transfer list (Task 7)
- [ ] The map is places you run. Machines at one place stack. A tap opens those machines (Task 8)
- [ ] The admin sets a place for a machine that does not report GPS (Task 8)
- [ ] GPS updates the place a machine belongs to. The map does not draw a path (Task 8)
- [ ] A machine with no place stays off the map and is counted (Task 8)
- [ ] This server's uptime, processor, memory, disk, and temperature are on System (Task 9)
- [ ] Those server-only facts leave Home (Task 10)

## What Home is

Home is the fleet. System is this server.

The rings that Home shows today already add up online computers: processor weighted by cores, memory and storage summed, GPU averaged, battery from laptops. A guest's or system container's processor is already inside its host and must stay out of the total. That rule in `web/src/fleet/aggregate.ts` stays.

Today, under the rings, Home also shows this server's uptime, a temperature, `3/4 apps running`, and sometimes `swarm online`. Those facts become the widgets below, or they move to System. They do not remain as a second row of plain text.

## Sections, top to bottom

### 1. Performance

The page shows this as two sections. Performance now is the current number. Performance over time is the last day. Each can be moved on its own.

Widgets, each with its line for the last 24 hours:

| Widget | What the number is | Caption | Tap |
| --- | --- | --- | --- |
| CPU | Fleet processor, weighted by cores | Busiest computer | The dial list |
| Memory | Fleet memory, summed | Busiest computer. Swap used, only while some machine is swapping | The dial list |
| Storage | Fleet disks, summed | Busiest computer | The dial list |
| Network | Busiest port, percent of its link | That computer's name, and the link size | The dial list |
| GPU | Average of computers that have one | Busiest computer | The dial list |
| Battery | Lowest laptop | That laptop's name | The dial list |
| Power | Graphics-card watts, plus processor package watts when the helper can read them | Processor, graphics cards, or both. The line is the last day | — |

The `cpu-energy` verb on the root helper returns the counters and takes no path. It looks for the processor-package category by the counter's name, so a package, socket, or Esocket counts on any vendor, and a directory is not required to be named for Intel. Two reads become watts. A zone named core, dram, or psys is not added again. A card that does not report watts is left out. When nothing reports, the widget hides and stays checked. Charge and discharge watts from a battery are not added. A virtual machine's package is already inside the computer that hosts it, so it is not added again. The same total is kept with the other day lines.

### The dial list

Clicking a performance dial opens the sheet Home already opens. The sheet stays open until the person chooses something or dismisses it.

The rows are the same machines as today. They are ordered by that dial's reading, highest first. A machine with no reading for that dial goes last. A tie is broken by name.

A row opens that machine the way Manage does on the Machines page, and the sheet closes.

- On the desktop, Manage opens that machine's window (`desk.open('machine', …)`, the `MachineWindow`).
- On the phone, Manage opens that machine's page.

The sheet also has a link named `Machines`. It closes the sheet and opens the Machines page. Every performance dial, including Network, uses that link. The row and the link are different: the row is one machine, the link is the whole page.

Activity counts and the map do not open this list. Their taps still go straight to the page named in the tables below.

The day line is part of the widget. There is no separate switch for the line. Turning CPU on brings CPU's line. The graph shows the widget name, the latest reading, and the words `Last day`. Network and Power use the same words. Touching a graph, or dragging across it, shows the reading at that time until the finger or pointer lifts.

Network is a percent only when a link speed is known. The speed comes from the machine when the operating system reports it. When it does not, the admin sets the speed in megabits, the same kind of fact as a place. Until a speed exists, a turned-on Network widget shows the fastest rate in bytes per second and does not call the port saturated. A fleet with no traffic and no speed hides the widget.

Quiet zeros hide. A swap line at zero is omitted. A network percent is omitted until a port is worth showing, and the widget still hides when it has no rate and no speed.

The last day comes from readings the server already keeps:

- This server: `system.history` with range `24h`, from `omarchyd/stats.mjs` (`cpu`, `memPct`, `diskPct`, `netRx`, `netTx`, about every 10 seconds, kept about 26 hours).
- A joined computer: `swarm.history` with range `24h`, from `omarchyd/connector.mjs` (`recordHistory`: coarse points about once a minute, kept 1440 points).

Do not add a second sampler. Add the fleet total across those points, using the same weights as `fleetRings`. The line is the fleet, not one machine, except Network, which is the busiest port's own line.

### 2. Activity

Counts. Each is one widget.

| Widget | Number | Caption | Tap |
| --- | --- | --- | --- |
| Machines | Computers online, out of computers in the set | — | Machines |
| Virtual machines | Virtual machines running, out of virtual machines | — | Machines |
| Containers | System containers running, out of system containers | — | Machines |
| Apps | Apps running, out of apps installed | A failed or unknown app, when there is one | Apps |
| People | Sign-ins on virtual machines and joined computers | — | Machines, limited to the ones with someone signed in |
| Requests | App requests in the last hour | The busiest app's name | Apps |
| Transfers | Transfers in progress | `1 failed` when one has failed, or the count of failures | The transfer list |

People counts sessions, not distinct accounts. One person signed in at two machines counts as two. A sign-in is a graphical session or a shell on that machine. This server's own sign-ins are not in the count. A virtual machine's sign-ins are in the count. A joined computer's sign-ins are in the count. A system container is not a person.

Requests are not a reading Home has today. Count requests that apps on this server receive, over the last 60 minutes. The caption is the app with the most of those requests.

Transfers are the jobs already in `transfers.list`. The kinds are `clip`, `file`, `upload`, and `guest`. The number is how many are `queued` or `running`. Failed jobs are the caption, not the number. When nothing is in progress and nothing has failed, the widget hides and stays checked.

### 3. Places

A map of the places you run: home, the office, a colo. It is not a trail of a laptop.

- One pin per place. Machines at the same place stack on that pin. The pin's label is the place name and the count.
- A tap opens Machines for the machines on that pin.
- The admin sets a place name, and may set a latitude and longitude, for a machine that does not report a GPS fix.
- A machine that reports GPS stores one current fix and uses it for the pin. A new fix replaces the old one. Past fixes are not kept and are not drawn.
- The admin can name a machine that also has a GPS fix. The name is the place name. The fix is the position.
- A place name without coordinates is listed under that name. Machines that share the name are one row. Coordinates are not required for the row.
- Map opens a sheet. Each machine with a latitude and longitude is drawn on it. Zoom in and zoom out are on the sheet. It opens at the zoom that keeps every one of those machines in view.
- A machine with neither a fix nor an admin place is off the map. The map's caption counts them: `2 machines have no place`.
- When every placed machine is in one place, the map shows that place and its count. It does not zoom out to an empty world.
- Places are per machine id. One current place. No history.

### 4. Pinned

Pinned machines, then pinned applications, as Home shows them today. The pencil lists Pins so it can be moved with the other sections. There is no switch for it. A machine or an application is pinned the same way as before.

## The pencil

One pencil on the dashboard. Its accessible name is `Choose what Home shows`.

The sheet title is `Dashboard`. Each row is one widget: the name, the current reading, and a switch. The order in the sheet is the order in the compaction checklist: CPU, Memory, Storage, Network, GPU, Battery, Power, Machines, Virtual machines, Containers, Apps, People, Requests, Transfers, Map.

Above those switches, the sheet lists the sections Performance now, Performance over time, Activity, Places, and Pins. The account can change that order. Each row can be dragged. Each row also has Move up and Move down, and the drag handle takes Arrow up, Arrow down, Home, and End. The accessible name of each control includes the section name. The saved field is `dashboardSections`: those five ids, or null for that default order. An older list of Performance, Activity, and Places still applies: Performance becomes the two performance sections, in that order, and Pins stays at the end. An empty meter section is still left out. Pins still render. The others keep the saved order.

The choice is a preference on the account, synced the way `statPicks` is synced (`SYNCED_PREF_KEYS` in `web/src/prefsSync.ts`). It is a new field, `dashboardWidgets`. It does not reuse `statPicks`. Machine gauge choices and Home choices are different lists.

Shape: `{on: string[], off: string[]} | null`, same cleaning rules as stat picks (strings, unique, cap 40).

```ts
function dashboardShown(id: DashboardWidgetId, picks: {on: string[]; off: string[]} | null): boolean
```

- Id in `on` → shown.
- Id in `off` → hidden.
- Otherwise → shown only if the id is in the default-on set.

Default on: `cpu`, `memory`, `storage`, `gpu`, `battery`, `power`, `machines`, `vms`, `containers`, `apps`.

Default off: `network`, `people`, `requests`, `transfers`, `map`.

Untouched picks are `null`, which means those defaults.

A hidden widget is absent from the page. A shown widget with nothing to say is also absent, and its switch stays on. Examples: Transfers with no jobs, Network with no rate and no speed, GPU when no computer has one, Battery when no laptop is in the set, Map when nothing has a place (the unplaced count is still "something to say" once any machine exists and lacks a place).

When every visible widget is hidden or empty, the dashboard body says `Nothing shown`. Pins still render below that.

## What moves to System

System keeps this server only:

- Uptime
- This server's processor, memory, and disk
- This server's temperature
- Software update, Settings, sign-out, restart, and shut down (already there)

Home no longer shows uptime, this server's temperature, or the plain fact row those lived in.

## Copy

Use these words. Do not rename them in implementation.

| Place | Words |
| --- | --- |
| Pencil | Choose what Home shows |
| Sheet title | Dashboard |
| Section list | Sections |
| Current performance | Performance now |
| Last day | Performance over time |
| Pinned section | Pins |
| Move a section earlier | Move {name} up |
| Move a section later | Move {name} down |
| Drag handle | Reorder {name} |
| Empty dashboard | Nothing shown |
| Unplaced machines | 2 machines have no place |
| Failed transfers | 1 failed |
| No link speed | the rate in bytes per second, no percent and no word "saturated" |

Widget names in the sheet: CPU, Memory, Storage, Network, GPU, Battery, Power, Machines, Virtual machines, Containers, Apps, People, Requests, Transfers, Map.

## Out of scope

- #1119's uptime button, System tile, and maximised System window. Those are not this design.
- A live trail of a laptop.
- Counting this server's own sign-ins in People.
- A separate switch for the day line.
- A switch that hides Pins. Pins can be moved. They are not turned off.
- A new history sampler beside `system.history` and `swarm.history`.
- Bumping the product version.

## Existing code the work must use

| Fact | Where it lives now |
| --- | --- |
| Fleet rings | `web/src/fleet/aggregate.ts` `fleetRings` |
| Home rings and facts | `web/src/screens/Home.tsx` `Gauges`, the `.facts` row |
| Pencil pattern | `web/src/fleet/StatRegion.tsx`, `web/src/fleet/statView.ts` |
| Synced prefs | `web/src/prefsSync.ts`, `Prefs` in `web/src/ui.tsx` |
| This server's day history | `system.history` in `omarchyd/server.mjs`, stored in `omarchyd/stats.mjs` |
| Joined computer history | `swarm.history` in `omarchyd/connector.mjs` |
| Network rate | `NetworkRate` in `web/src/machines/page/liveBand.tsx`, bytes per second |
| Transfers | `web/src/transfers/TransferJobs.tsx`, kinds `clip` `file` `upload` `guest` |
| Phone Home | `web/src/App.tsx` passes `go` |
| Desktop Home | `web/src/desktop/Desktop.tsx` maps `go('more')` to `desk.open('system')` |
| System screen | `web/src/screens/More.tsx` |
