---
date: 2026-06-27T00:00:00+03:00
researcher: Dale Hough
git_commit: 8e8f4fb85e1492c3965d8b123b1fc32dd58c6162
branch: main
repository: Fellowship-overlay
topic: "Overlay functionality architecture (as-is) to plan extensions"
tags: [research, codebase, electron, overlay, combat-log-parser, renderer, game-data]
status: complete
last_updated: 2026-06-27
last_updated_by: Dale Hough
---

# Research: Overlay Functionality Architecture (as-is)

**Date**: 2026-06-27
**Researcher**: Dale Hough
**Git Commit**: 8e8f4fb85e1492c3965d8b123b1fc32dd58c6162
**Branch**: main
**Repository**: Fellowship-overlay (https://github.com/aovzerk/Fellowship-overlay)

## Research Question
Document the current architecture of the overlay functionality so we can plan how to extend it.

## Summary

Fellowship Overlay is an **Electron + TypeScript** desktop app (v1.6.0) that renders a transparent, always-on-top, click-through HUD over the game. It works entirely by **tailing the game's "Advanced Combat Log" text files** — it never touches game memory or network. The architecture has four clean layers:

1. **Main process** (`src/main/index.ts` + services) — owns the BrowserWindow, global hotkeys, tray, settings persistence, game-window tracking, file watching, and the parser.
2. **Combat-log parser** (`src/main/services/parser-*.ts`) — runs in a worker thread, incrementally tails the newest log file, recognizes pipe-delimited events, accumulates per-player/dungeon/pull state, and emits a single serializable `FinalizedState` snapshot.
3. **Game-data layer** (`game-data/` JSON + `game-database.ts`/`skill-catalog.ts`) — lazily-loaded static lookup tables for relics, skills, dungeons (mob scores for pack %), heroes, weapons, mounts, plus their icon assets.
4. **Renderer/UI** (`src/renderer/`) — a vanilla-JS (IIFE module) HUD that receives `FinalizedState` over IPC and draws draggable player cards, a pull-info panel, and a recent-skills panel, with per-second cooldown ticking.

The contract gluing it together is **`OverlayApi`** (the `window.api` contextBridge surface in `src/main/preload.ts`) and the **`FinalizedState`** type in `src/types/overlay.ts`. **Any new feature data flows the same path: parse a new log event → accumulate state → add to `FinalizedState` → expose via type → render in the card/panel.**

## Detailed Findings

### Layer 1 — Electron Main Process

**Window** (`src/main/index.ts:579-631`): single `BrowserWindow` sized to the full primary display, `frame:false`, `transparent:true`, `alwaysOnTop:true` (elevated to `'screen-saver'` level), `skipTaskbar`, `setIgnoreMouseEvents(true,{forward:true})` (click-through by default). Loads `src/renderer/index.html`. Hides to tray on close instead of quitting (`index.ts:617-623`).

**Lock/unlock & hotkeys** (`index.ts:181-193`, `633-663`): single `clickThroughEnabled` flag is the source of truth. `setClickThrough()` toggles `setIgnoreMouseEvents` and pushes an `overlay-mode` event to the renderer. Four user-configurable global shortcuts (defaults `overlay-settings.ts:44-49`): **F8** toggle lock, **F9** pick log dir, **F10** toggle visibility, **F11** open settings. Re-registered after any settings save that includes `hotkeys`.

**Game-window tracking** (`index.ts:323-496`): a 1 s `setInterval` runs a PowerShell probe to find the game window rect/foreground exe, then resizes the overlay to match (full-monitor when the game covers ≥85% of the screen) and pushes `hud-activity` to the renderer. Supports `autoHideWithGameWindow`.

**Tray** (`src/main/ui/tray.ts`): left-click toggles show/hide; right-click menu = Show/Hide, Settings, Exit. Built via dependency injection (`TrayManagerDeps`).

**Settings persistence** (`src/main/config/overlay-settings.ts:288-361`): `settings.json` written next to the portable EXE (`PORTABLE_EXECUTABLE_DIR`) or in the project root in dev. Loaded synchronously at startup; every field is clamped/normalized on read and write (`normalizeSettings`). Partial saves shallow-merge nested `panelPositions`/`visibilitySettings`.

**IPC surface** is the key extension seam — see "Architecture Documentation" below.

### Layer 2 — Combat-Log Parser Pipeline

**File watching** (`src/main/services/log-directory.ts`): watches a *directory*, always selects the newest `.txt`/`.log` file by `birthtimeMs`. `fs.watch` on the active file → debounced (100-120 ms) `scheduleParse` → single-flight `parseAndSend` (only one parse in flight; newest pending path coalesced). On success calls `sendLogData({ ok, filePath, data: FinalizedState, updatedAt })` → `webContents.send('log-data', …)`.

**Threading** (`parser-runner.ts` + `parser-worker.ts`): each parse spawns a fresh `Worker` from `parser-worker.js`, which calls `parseCombatLog(filePath)` and posts back `{ok, data}`. Falls back to in-process parse on worker error.

**Incremental tailing** (`parser.ts:519-537`, `parser-file.ts`): a module-level `parserCache` keyed by file path stores `{identity (dev:ino), offset, leftover, state}`. Only newly-appended bytes are read each tick. On first parse it backward-scans the tail (up to 64 MB) for `|DUNGEON_START|`/`|ZONE_CHANGE|` markers and starts at the 2nd-most-recent dungeon.

**Line format** (`parser-state.ts:52-86`): pipe-delimited (`|`), bracket/quote-aware split. `parts[0]`=ISO timestamp, `parts[1]`=event type, rest event-specific. Recognized events include `DUNGEON_START/END`, `ZONE_CHANGE`, `COMBATANT_INFO` (player class, stones, relics), `ENCOUNTER_START/END`, `ABILITY_ACTIVATED`, `ABILITY_DAMAGE`/`HEAL`/`SWING_DAMAGE`/`PERIODIC_*`, `EFFECT_APPLIED/REFRESHED/REMOVED`, `UNIT_DEATH`, `UNIT_DESTROYED`. Full field-index map in the parser analysis (see Code References).

**State model** (`parser-state.ts`, types in `overlay.ts:344-359`): `ParserState` holds a `Map` of players (keyed `id::name`), the current dungeon, encounters (cap 2), npc deaths, the **current pull** (`CurrentPullState`), boss-fight state, and recent skill activations (cap 30). Player identity by `Player-` prefix; class IDs mapped at `parser-state.ts:30-43` (e.g. 22=Helena, 13=Meiko, 9=Gunde).

**Domain-specific computations:**
- **Spirit** (`parser-state.ts:445-516`, `parser.ts:60-136`): extracted from resource tuples where resourceType `4`; special handling for Rising Spirit (id 3115, stacking) and Bloodbound Spirit (id 2296). `spiritRegenPerSecond = 0.3 + spiritStat/100`. Max cap from blue stone (100/110/130).
- **Relics** (`parser-relics.ts`): discovered by scanning `COMBATANT_INFO` for item IDs → canonicalized via `relics.json` `item_mapping` → `RELICS`. Cooldown modifier from white stone (0.76 / 0.92 / 1.0). Use detected on `ABILITY_ACTIVATED`; reset on `DUNGEON_END`; remaining recomputed at finalize.
- **Pack %** (`parser-dungeon.ts`): NPC template ID (`Npc-…-<id>`) looked up in `dng.json` `mobs[id].percent`; summed into `dungeon.completedPercent` per non-chickenized, non-boss-spawned kill. Includes HP-underflow death detection, current-pull tracking with 8 s reset, boss-summon exclusion, and chickenize tracking.

**Output**: `finalizeState()` (`parser-finalize.ts`) converts all `Map`/`Set` to arrays and emits **`FinalizedState`** (`overlay.ts:366-386`) — the single serializable snapshot the renderer consumes.

### Layer 3 — Game-Data Layer

`src/main/services/game-database.ts` is the only JSON I/O module; everything lazy-loads into module-level caches. Helpers anchor to repo root via `project-paths.ts` (`fromProjectRoot` = `__dirname/../../..`).

`game-data/` subfolders:
- **catalogs/relics.json** — `{ relics: {<id>:{name,base_cooldown,icon}}, item_mapping: {<itemId>:<relicId>} }`.
- **catalogs/skills.json** — `{ <classId>: { <abilityId>: <cooldownSeconds> } }`.
- **dungeons/`<id>_<Name>`/dng.json** — `{ map, zone_id, killcount, bossesID:[…], mobs:{<templateId>:{name,score,percent}} }`. Drives pack %.
- **heroes/`<classId>_<Name>`/`<abilityId>_<name>.jpg`** — ability icons (filesystem-scanned, no JSON).
- **weapons/`<abilityId>_<name>.jpg`** — weapon ability icons.
- **mounts/mounts.json** — flat array of mount ability IDs (used to suppress mount casts from recent-skills); no icon files present.
- **relics/`<Name>.jpg`** — relic icons referenced by `relics.json`.

`skill-catalog.ts` joins `skills.json` + hero folders into a `SkillCatalog` ({classes:[{id,name,abilities:[{id,cooldown,name,icon}]}]}) served once via `get-skill-catalog` IPC. Icon resolution chain (`getBestAbilityAsset`): hero → weapon → mount.

### Layer 4 — Renderer / UI

**Module loading** (`index.html:213-221`): plain `<script>` IIFEs publishing to `window.OverlayRenderer*`; `index.ts` is the coordinator. **No framework, no bundler** beyond `tsc`.

**Data flow** (`index.ts:852-870`): `window.api.onLogData` stores `FinalizedState` in `latestData`, calls `renderPlayers`. On first data, starts a 1 s `cooldownTimer` → `tickCooldowns()` recomputes relic/skill remaining and re-renders cards + pull + recent skills.

**Player cards** (`player-cards.ts`): one draggable `.party-group` containing per-player `.player-card`s. Each card shows player name/class, **spirit** (extrapolated live by regen rate, with blue-stone glow thresholds; Gunde shows `-`), and a **relics block** of icon chips with conic-gradient cooldown sweeps + countdown text. Tracked **skills** chosen by the user are interleaved with relics via an ordered token list where `'__relics__'` marks the relics' position. Sort: role (tank/DPS/healer) then party slot.

**Panels & layout** (`panels.ts`, `layout.ts`): three draggable surfaces (party group, `#pullInfo`, `#recentSkillsPanel`), only draggable when overlay is *locked* (the readme's "locked = click-through" — drag uses the in-page mousedown while click-through forwards). Positions persisted via `save-overlay-settings`/`save-player-positions`. Pull panel shows completed/alive/projected %; recent-skills panel shows last N ability icons.

**Settings store** (`settings-store.ts`): renderer-side controller bootstraps synchronously via `getOverlaySettingsSync()`, caches, and writes patches via `saveOverlaySettings`. No `localStorage` — all persistence routes through main.

**Skills modal** (`skills-modal.ts`): per-class checkbox grid + drag-to-reorder list choosing which abilities each class tracks and their order relative to relics. Selections saved to `selectedSkillsByClass` and re-render cards immediately.

**i18n** (`i18n.ts`): flat `en`/`ru` string maps with `t(lang,key)` 3-level fallback; `applyTranslations` re-labels the whole settings DOM and triggers re-renders.

## Code References

- `src/main/index.ts:579-631` — overlay BrowserWindow creation/options
- `src/main/index.ts:181-193`, `633-663` — click-through lock + global hotkey registration
- `src/main/index.ts:670-727` — **all IPC handlers** (the main extension seam)
- `src/main/preload.ts:14-37` — `window.api` contextBridge surface (`OverlayApi`)
- `src/main/ui/tray.ts:17-53` — tray + context menu
- `src/main/config/overlay-settings.ts:44-49`, `238-361` — hotkey defaults, settings shape, persistence
- `src/main/services/log-directory.ts:57-201` — directory/file watching, newest-file selection, parse dispatch
- `src/main/services/parser-runner.ts:21-70` / `parser-worker.ts:20-45` — worker threading + fallback
- `src/main/services/parser.ts:237-517` — `processLine()` event switch (where new events get parsed)
- `src/main/services/parser-state.ts:30-43`, `134-183` — class map, state/player init
- `src/main/services/parser-relics.ts` — relic discovery, cooldown modifiers, use detection
- `src/main/services/parser-dungeon.ts` — pack %, current-pull tracking, boss/chickenize exclusion
- `src/main/services/parser-finalize.ts:19-128` — builds `FinalizedState`
- `src/main/services/game-database.ts:115-283` — lazy JSON loaders + asset resolution
- `src/main/services/skill-catalog.ts` — `SkillCatalog` assembly
- `src/types/overlay.ts:344-416` — `ParserState`, `FinalizedState`, `LogDataPayload`, **`OverlayApi`**
- `src/renderer/index.ts:852-870` — renderer data-arrival handler + cooldown loop
- `src/renderer/modules/player-cards.ts:235-452` — card render/update/tick
- `src/renderer/modules/panels.ts:34-163` — pull + recent-skills panels
- `src/renderer/modules/skills-modal.ts:67-155` — skill selection/order UI

## Architecture Documentation

**The end-to-end data contract (and the path any new feature follows):**

```
game .txt log
  └─(fs.watch, debounce, single-flight)─> log-directory.ts
        └─> parser-runner (Worker) ─> parser.ts processLine() [recognize event]
              └─> parser-state / parser-relics / parser-dungeon [accumulate state]
                    └─> parser-finalize.ts ─> FinalizedState (serializable)
                          └─(IPC 'log-data')─> renderer index.ts (latestData)
                                └─> player-cards / panels [render] + 1s tick
```

**IPC channels** (defined `index.ts:670-727`, typed `OverlayApi` in `overlay.ts:394-416`, bridged `preload.ts`):
- Push (main→renderer): `log-data`, `watch-status`, `overlay-mode`, `hud-activity`, `language-changed`, `open-settings`, `request-close-settings`.
- Invoke (renderer→main): `pick-log-file`, `reload-current-file`, `toggle-overlay-lock`, `toggle-overlay-visibility`, `set-settings-modal-open`, `close-interactive-modal`, `get-current-file`, `get-skill-catalog`, `get-language`, `set-language`, `save-player-positions`, `save-overlay-settings`.
- Sync (renderer→main): `get-player-positions-sync`, `get-overlay-settings-sync`.

**Conventions to match when extending:**
- New persisted setting → add to `OverlaySettings` (`overlay.ts:34-53`), to `DEFAULT_*`/`normalizeSettings` (`overlay-settings.ts`), to the renderer `RendererConstantsApi`/`settings-store.ts` controller, and (if user-facing) to the settings DOM + i18n maps.
- New parsed datum → recognize the event in `parser.ts processLine()`, accumulate in `parser-state.ts`, expose in a type in `overlay.ts`, serialize in `parser-finalize.ts`, render in `player-cards.ts`/`panels.ts`.
- New static game data → add a JSON file / folder under `game-data/`, a lazy loader + accessor in `game-database.ts`, and include it in the electron-builder `files` allowlist (already globs `game-data/**/*`).
- New IPC → add handler in `index.ts`, method in `preload.ts`, and type in `OverlayApi`.
- TS is compiled with `strict:false`, `noImplicitAny:false`; renderer modules are IIFEs sharing types via `globals.d.ts` global re-exports (no `import` in renderer). Electron/node modules are `any`-shimmed (`module-shims.d.ts`).

## Historical Context (from thoughts/)
No pre-existing `thoughts/` directory existed before this research; this is the first document. Recent git history shows active work on relics and Gunde/spirit handling (commits `625cec2 fix: relic use`, `787aa64`, `418f6c4 fix: relic cd and spirit gunde`, `de6da47 Feat: relics and Gunde data`).

## Related Research
None yet — this is the first research document in `thoughts/shared/research/`.

## Open Questions
- What specific overlay extension is targeted next (new tracker type, new panel, new data source)? The architecture supports several directions; the exact feature will determine which seam(s) above to touch.
