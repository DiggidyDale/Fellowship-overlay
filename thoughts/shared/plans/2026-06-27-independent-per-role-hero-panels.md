# Independent Per-Role Hero Panels — Implementation Plan

## Overview

Add a **second, independent set of hero panels** to the overlay that coexists with the existing grouped party panel. Each new panel is free-floating, individually draggable, individually hideable, bound to a **party role/slot** (Tank / Healer / DPS 1‑3), and shows a **separate per-class skill/relic selection** ("focus" selection) from the grouped panel. Both panel sets render simultaneously.

The grouped `.party-group` panel and its existing `selectedSkillsByClass` selection remain **unchanged**.

## Current State Analysis

The overlay is an Electron + TypeScript app. Renderer modules are IIFEs publishing to `window.OverlayRenderer*`; `index.ts` is the coordinator. The parser emits a single `FinalizedState` over IPC `log-data`; settings persist through `save-overlay-settings` into `settings.json`.

Key facts confirmed by reading the code:

- **One grouped panel today.** `player-cards.ts` builds a single `.party-group` (`player-cards.ts:260-315`) containing all player cards; the group drags as a unit. Cards are sorted by role then party slot (`player-cards.ts:399-431`). Per-player card body (spirit, relics, tracked skills, cooldown sweep) is built in `updateCard` (`player-cards.ts:350-397`) using private helpers (`updateIconNodes`, `buildDisplayedSpiritSnapshot`, `formatSpiritTotal`, `getSpiritHighlight`, `buildTrackedSkillCooldowns`, `getOrderedTokensForClass`, `getEffectiveNowMs`).
- **Role is already derivable.** `TANK_CLASS_IDS = {22,13,25}`, `HEALER_CLASS_IDS = {24,14,20}`, else DPS (`player-cards.ts:12-13,228-233`). Slot order comes from `FinalizedState.partyPlayerIds` via `getPartySlotIndex` (`index.ts:263-268`).
- **Two normalization layers exist** and BOTH must learn the new fields:
  - Main process: `normalizeSettings` / `mergeSettings` (`overlay-settings.ts:238-286`).
  - Renderer: `normalizeOverlaySettings` / `mergeOverlaySettings` (`settings-store.ts:170-208`) + `DEFAULT_OVERLAY_SETTINGS` (`constants.ts:39-58`).
  - `mergeSettings`/`mergeOverlaySettings` replace map fields (`selectedSkillsByClass`, `playerPositions`) **wholesale** with an explicit `partial.X === undefined ? base.X : partial.X` guard. New map fields need the same guard or partial saves clobber them.
- **Settings persistence is centralized.** The renderer `OverlaySettingsController` (`settings-store.ts:224-365`) exposes paired `normalize*`/`load*`/`save*` methods; every `save*` calls `saveOverlaySettingsPatch` → `api.saveOverlaySettings`. No `localStorage`.
- **Cooldown ticking.** `index.ts` starts a 1 s `setInterval(tickCooldowns, 1000)` on first `log-data` (`index.ts:869`); `tickCooldowns` delegates to `playerCardRenderer.tickCooldowns()` (`index.ts:552-554`). The relic tick recomputes `cooldownRemainingMs` from `relic.cooldownEndsAt` and is **idempotent** (`player-cards.ts:444-449`) — safe to run from two renderers over the same shared `player.relics`.
- **Panel dragging.** `layout.ts` `makePanelDraggable`/`initializePanel` (`layout.ts:80-134`) drag a panel by a handle, only when overlay is locked. Used for `#pullInfo` and `#recentSkillsPanel` (`index.ts:735-749`).
- **Skills modal** (`skills-modal.ts`) edits whatever `selectedSkillsByClass` map it is handed via `RenderSkillsModalArgs` (`overlay.ts:710-718`); it has no built-in notion of which selection set it edits — so a "Group/Focus" switch can be driven entirely from `index.ts` by passing a different map + save callback.

### Key Discoveries
- The feature is **renderer + settings only** — no parser change, no new IPC channel; new settings ride existing `save-overlay-settings`.
- Reusing `player.relics` objects across two renderers is safe because the relic tick is idempotent (recomputes from `cooldownEndsAt`).
- The skills modal can support dual selection with near-zero changes to `skills-modal.ts` by switching the map/save-fn from `index.ts`.

## Desired End State

- A new settings section "Hero panels" lists Tank / Healer / DPS 1 / DPS 2 / DPS 3 with a show/hide checkbox each (default OFF).
- Enabling a slot shows a floating, draggable panel for whoever currently fills that role/slot, displaying that player's class **focus** selection (spirit + chosen skills/relics) with live cooldown sweeps.
- The skills modal has a "Group / Focus" switch; in Focus mode the per-class checkboxes/order edit `focusSelectedSkillsByClass`.
- Panel positions and visibility persist by role-slot key across runs (the "tank panel" returns to its spot whoever tanks).
- The existing grouped panel and its selection are visually and behaviorally unchanged. Both sets can show at once.
- Verify: `npm run build` and `npm run lint` pass; manual `npm start` shows both sets, drag/persist works, focus selection is independent.

## What We're NOT Doing
- Not changing the parser, `FinalizedState`, or any IPC channel.
- Not removing or restyling the existing grouped `.party-group` panel.
- Not adding an in-overlay per-panel hide button (settings toggles only, per locked decision).
- Not adding a grouped-vs-independent "mode switch" — both render together.
- Not binding panels to player id or character name (role/slot binding only).
- Not supporting more than 2 of a role beyond a documented fallback (extra duplicate-role players get auto-keys with no toggle; see Phase 2).

## Implementation Approach

Five phases, each independently buildable. Phase 0 is a pure refactor (extract shared card-body rendering) that de-risks Phases 2. Phase 1 adds the data model across both normalization layers. Phase 2 adds the renderer. Phase 3 adds the UI (highest risk — dual-selection modal). Phase 4 wires and polishes.

Canonical role-slot keys: `tank1`, `healer1`, `dps1`, `dps2`, `dps3` (standard 5-person comp). Keys are computed by numbering players within each role in party-slot order.

---

## Phase 0: Extract a shared card-body renderer

### Overview
Move the per-player card-body logic out of `player-cards.ts` into a new shared module so both the grouped renderer and the focus renderer use identical spirit/cooldown/icon logic.

### Changes Required

#### 1. New module `src/renderer/modules/card-content.ts`
**Changes**: New IIFE publishing `window.OverlayRendererCardContent`. Move these functions verbatim from `player-cards.ts`: `updateIconNodes`, `getEffectiveNowMs`, `isGundeClass`, `getSpiritMaxByBlueStone`, `buildDisplayedSpiritSnapshot`, `getSpiritHighlight`, `formatSpiritTotal`, `getSelectedSkillEntriesForClass`, `getOrderedTokensForClass`, `getSkillCooldownModifier`, `buildTrackedSkillCooldowns`, plus the role sets/`getRolePriority`. Expose a single high-level helper plus the role utilities:

```ts
// card-content.ts (sketch)
window.OverlayRendererCardContent = {
  TANK_CLASS_IDS, HEALER_CLASS_IDS,
  getRolePriority,                 // (player) => 0|1|2
  getRoleBaseKey,                  // (player) => 'tank'|'healer'|'dps'
  getEffectiveNowMs,
  tickRelicCooldowns,             // (player, nowMs) mutate player.relics in place (idempotent)
  // Build the displayIcons + write spirit/relics DOM into a host element:
  updateCardBody,                  // (hostEl, player, opts) => void
};
```

`updateCardBody(hostEl, player, opts)` encapsulates the body of the current `updateCard` (`player-cards.ts:350-397`) but takes the selection map and formatting deps via `opts`:

```ts
interface UpdateCardBodyOpts {
  selectionMap: SkillSelectionMap;   // group OR focus map
  skillCatalog: SkillCatalog;
  cardScale: number;
  iconsPerRow: number;
  nowMs: number;
  formatNumber: (v: unknown) => string;
  t: (key: string) => string;
  applyCardLayout: (el: HTMLElement, scale: number, count: number, perRow: number) => void;
  getScaledMetrics: (scale: number) => { iconSize: number; iconGap: number };
}
```

It expects `hostEl` to contain `.player-name`, `.player-class`, `.spirit-total`, `.relics-block` (same markup `createCard` builds).

#### 2. `src/renderer/modules/player-cards.ts`
**Changes**: Delete the moved helpers; consume `window.OverlayRendererCardContent`. `updateCard` becomes a thin wrapper calling `updateCardBody(card, player, {... selectionMap: getSelectedSkillsByClass() ...})`. `tickCooldowns` calls `tickRelicCooldowns(player, now)` then `updateCard`. Behavior must be byte-for-byte identical for the grouped panel.

#### 3. `src/renderer/index.html`
**Changes**: Add `<script src="../../dist/renderer/modules/card-content.js"></script>` **before** `player-cards.js` (after `layout.js`, line 218).

#### 4. `src/types/overlay.ts` + `src/types/globals.d.ts`
**Changes**: Add `RendererCardContentApi` interface in `overlay.ts`; add `OverlayRendererCardContent: import('./overlay').RendererCardContentApi` to the `Window` augmentation (`globals.d.ts:19-29`) and a global re-export.

### Success Criteria

#### Automated Verification:
- [x] Type check / build passes: `npm run build`
- [x] Lint passes: `npm run lint`

#### Manual Verification:
- [ ] `npm start`: grouped party panel renders **exactly** as before (spirit value/glow, relic + skill icons, cooldown sweep, timers, drag).
- [ ] No console errors about missing `OverlayRendererCardContent`.

**Implementation Note**: Pause for manual confirmation that the grouped panel is unchanged before proceeding.

---

## Phase 1: Settings data model (both normalization layers)

### Overview
Add three settings fields and normalize/default them in the main process, renderer constants, and renderer settings store.

New fields on `OverlaySettings`:
- `focusSelectedSkillsByClass: SkillSelectionMap` — per-class focus selection (mirror of `selectedSkillsByClass`).
- `focusPanelPositions: Record<string, Point>` — keyed by role-slot (`tank1`…`dps3`).
- `focusPanelVisibility: Record<string, boolean>` — keyed by role-slot; default missing = `false`.

### Changes Required

#### 1. `src/types/overlay.ts`
**Changes**: Add the three optional fields to `OverlaySettings` (`overlay.ts:34-53`). Add a `FocusPanelVisibility = Record<string, boolean>` type alias. Extend `OverlaySettingsController` (`overlay.ts:589-636`) with `normalize/load/save` methods for the three fields. Extend `RendererConstantsApi` (`overlay.ts:418-452`) with `DEFAULT_FOCUS_PANEL_VISIBILITY` and the canonical role-slot list constant.

#### 2. `src/main/config/overlay-settings.ts`
**Changes**: Add normalizers mirroring existing ones:
```ts
function normalizeFocusPanelVisibility(value: unknown): Record<string, boolean> {
  const source = asRecord(value);
  const out: Record<string, boolean> = {};
  Object.entries(source).forEach(([k, v]) => { if (typeof v === 'boolean') out[String(k)] = v; });
  return out;
}
// reuse normalizePlayerPositions for focusPanelPositions; reuse normalizeSkillSelections for focusSelectedSkillsByClass
```
Add the three fields to the object returned by `normalizeSettings` (`overlay-settings.ts:244-263`). In `mergeSettings` (`overlay-settings.ts:266-286`) add wholesale-replace guards:
```ts
focusSelectedSkillsByClass: partial.focusSelectedSkillsByClass === undefined ? base.focusSelectedSkillsByClass : partial.focusSelectedSkillsByClass,
focusPanelPositions: partial.focusPanelPositions === undefined ? base.focusPanelPositions : partial.focusPanelPositions,
focusPanelVisibility: partial.focusPanelVisibility === undefined ? base.focusPanelVisibility : partial.focusPanelVisibility,
```

#### 3. `src/renderer/modules/constants.ts`
**Changes**: Add `DEFAULT_FOCUS_PANEL_VISIBILITY = {}`, `FOCUS_ROLE_SLOTS = ['tank1','healer1','dps1','dps2','dps3']`, and the three fields to `DEFAULT_OVERLAY_SETTINGS` (`constants.ts:39-58`); export them on `window.OverlayRendererConstants`.

#### 4. `src/renderer/modules/settings-store.ts`
**Changes**: Add `normalizeFocusPanelVisibility`, reuse `normalizePlayerPositions`/`normalizeSkillSelections` for the other two. Add the three fields to `normalizeOverlaySettings` (`settings-store.ts:170-189`) and the wholesale-replace guards to `mergeOverlaySettings` (`settings-store.ts:191-208`). Add controller methods: `loadFocusSkillSelections`, `saveFocusSkillSelections`, `loadFocusPanelPositions`, `saveFocusPanelPositions`, `loadFocusPanelVisibility`, `saveFocusPanelVisibility`, plus `normalizeFocusPanelVisibility`.

### Success Criteria

#### Automated Verification:
- [x] Build passes: `npm run build`
- [x] Lint passes: `npm run lint`

#### Manual Verification:
- [ ] `npm start`, change an existing setting, confirm `settings.json` now contains `focusSelectedSkillsByClass`, `focusPanelPositions`, `focusPanelVisibility` keys with default empty values.
- [ ] Existing settings still load and persist unchanged.

---

## Phase 2: Focus-panel renderer

### Overview
New renderer module that computes role-slot keys for live players and renders one floating `.focus-panel` per occupied + visible slot, reusing `updateCardBody` with the focus selection map and hooking into the cooldown tick.

### Changes Required

#### 1. New module `src/renderer/modules/focus-panels.ts`
**Changes**: New IIFE publishing `window.OverlayRendererFocusPanels.createFocusPanelRenderer(deps)` returning `{ renderPanels, tickCooldowns }`.

Role-slot assignment (deterministic, party-slot order):
```ts
function assignRoleSlotKeys(players) {
  const ordered = [...players]
    .map((player, index) => ({ player, index }))
    .sort((a, b) => {
      const r = getRolePriority(a.player) - getRolePriority(b.player);
      return r !== 0 ? r : getPartySlotIndex(a.player, a.index) - getPartySlotIndex(b.player, b.index);
    });
  const counters = { tank: 0, healer: 0, dps: 0 };
  const byKey = new Map(); // key -> player
  ordered.forEach(({ player }) => {
    const base = getRoleBaseKey(player);      // 'tank' | 'healer' | 'dps'
    const key = `${base}${++counters[base]}`; // tank1, dps1, dps2 ...
    byKey.set(key, player);
  });
  return byKey;
}
```

Each panel:
- A `div.panel.focus-panel.interactive` with `dataset.slotKey`, containing the same inner markup `createCard` builds (header + spirit-inline + relics-block), created in `playersContainer`.
- Positioned absolutely from `focusPanelPositions[key]` or a staggered default (e.g. `{ x: 320, y: 64 + slotIndex*122 }`).
- Shown only when `focusPanelVisibility[key] === true` AND the slot is occupied (`byKey.has(key)`); otherwise `.hidden`.
- Body filled via `updateCardBody(panelEl, player, { selectionMap: getFocusSelectedSkillsByClass(), ... })`.
- Draggable via `makePanelDraggable({ panel, getDragHandle: () => panel, getOverlayLocked, savePosition: (p) => saveFocusPanelPosition(key, p) })`.

`tickCooldowns()` recomputes via `tickRelicCooldowns(player, now)` (idempotent) and re-runs `updateCardBody` for each visible panel.

Reconciliation: keep a `Map<slotKey, HTMLElement>`; remove panels whose slot is unoccupied or toggled off.

Edge case — duplicate roles beyond canonical slots (e.g. a 2nd tank → `tank2`): such keys have no settings toggle; default them **visible = true** only if explicitly present in `focusPanelVisibility`, else hidden (keeps upgrade clean). Document this in code comments.

#### 2. `src/renderer/index.html`
**Changes**: Add `<script src="../../dist/renderer/modules/focus-panels.js"></script>` after `player-cards.js`, before `index.js` (line 219-220).

#### 3. `src/renderer/styles.css`
**Changes**: Add `.focus-panel` rules (reuse `.player-card`/`.floating-card` look; `position: absolute`). Ensure it respects `--card-scale`, `--panel-bg-alpha`. Hidden via existing `.hidden`.

#### 4. `src/types/overlay.ts` + `globals.d.ts`
**Changes**: Add `FocusPanelRenderer`, `FocusPanelRendererDeps`, `RendererFocusPanelsApi` interfaces; add the `Window.OverlayRendererFocusPanels` augmentation + global re-export.

### Success Criteria

#### Automated Verification:
- [x] Build passes: `npm run build`
- [x] Lint passes: `npm run lint`

#### Manual Verification:
- [ ] Temporarily defaulting a slot's visibility true, `npm start` shows a floating panel for the matching role with spirit + focus icons and live cooldown sweeps.
- [ ] Dragging the panel (overlay locked) moves it; position persists across restart by role-slot.
- [ ] Panel disappears when its slot is unoccupied; reappears for the new occupant of that role next run.
- [ ] Grouped panel still unaffected.

---

## Phase 3: Settings UI + i18n (dual-selection modal — highest risk)

### Overview
Add per-role show/hide toggles in settings, and a Group/Focus switch in the skills modal that retargets the per-class editor to `focusSelectedSkillsByClass`.

### Changes Required

#### 1. `src/renderer/index.html`
**Changes**:
- New settings section after the Overlay group (after line 64): "Hero panels" with five `settings-toggle` checkboxes `focusTankToggle`, `focusHealerToggle`, `focusDps1Toggle`, `focusDps2Toggle`, `focusDps3Toggle` (+ label spans), following the existing `showPartyToggle` markup (`index.html:50-63`).
- Skills modal header (after line 205): a Group/Focus segmented control:
```html
<div class="skills-mode-switch interactive">
  <button id="skillsModeGroupBtn" class="active" type="button">Group</button>
  <button id="skillsModeFocusBtn" type="button">Focus</button>
</div>
```

#### 2. `src/renderer/index.ts`
**Changes**:
- Add element refs + `focusPanelVisibility`/`focusSelectedSkillsByClass` state loaded from the controller.
- Add `setFocusPanelVisibility(slotKey, enabled)` → updates map, `settingsController.saveFocusPanelVisibility`, re-render focus panels.
- Construct `focusPanelRenderer = createFocusPanelRenderer({...})` mirroring the `createPlayerCardRenderer` deps (`index.ts:711-733`) but with `getFocusSelectedSkillsByClass`, `loadFocusPanelPositions`, `saveFocusPanelPosition`, `getFocusPanelVisibility`.
- In `renderPlayers` and `tickCooldowns`, also call `focusPanelRenderer.renderPanels(players)` / `focusPanelRenderer.tickCooldowns()`.
- Add `skillsModalMode: 'group' | 'focus'`. `renderSkillsModal()` passes the active map + active save fn:
```ts
const activeMap = skillsModalMode === 'focus' ? focusSelectedSkillsByClass : selectedSkillsByClass;
const activeSave = skillsModalMode === 'focus'
  ? () => settingsController.saveFocusSkillSelections(focusSelectedSkillsByClass)
  : saveSkillSelections;
renderSkillsModalShared({ latestData: () => latestData, renderPlayers: () => { renderPlayers(...); }, saveSkillSelections: activeSave, selectedSkillsByClass: activeMap, skillCatalog, skillsCatalogEl, t });
```
  When in focus mode, after save also call `focusPanelRenderer.renderPanels(latestData?.players || [])`.
- Wire the mode buttons to flip `skillsModalMode`, toggle `.active` class, and re-render the modal.
- Wire the five focus toggles to `setFocusPanelVisibility`.

#### 3. `src/renderer/modules/i18n.ts`
**Changes**: Add `en`/`ru` keys: `heroPanels`, `focusTank`, `focusHealer`, `focusDps1`, `focusDps2`, `focusDps3`, `skillsModeGroup`, `skillsModeFocus`, `focusSkillsSubtitle`. Apply them in `applyTranslations` (extend `ApplyTranslationsContext` with the new element refs and set their `textContent`/`checked`).

#### 4. `src/types/overlay.ts`
**Changes**: Extend `ApplyTranslationsContext` (`overlay.ts:464-530`) with the new toggle/label/mode-button element fields and their `focusPanelVisibility` state.

### Success Criteria

#### Automated Verification:
- [x] Build passes: `npm run build`
- [x] Lint passes: `npm run lint`

#### Manual Verification:
- [ ] Settings shows "Hero panels" with 5 toggles; toggling one shows/hides the matching floating panel immediately and persists.
- [ ] Skills modal Group/Focus switch flips the editor; checking abilities in Focus mode changes the floating panels only, and Group mode still drives the grouped panel.
- [ ] The two selections are fully independent per class.
- [ ] Switching language relabels all new controls (en/ru).

**Implementation Note**: This is the highest-risk phase; verify the Group/Focus switch does not cross-contaminate the two maps before proceeding.

---

## Phase 4: Wiring & polish

### Overview
Finalize persistence, default positioning, hide-when-empty, and re-render triggers.

### Changes Required

#### 1. `src/renderer/index.ts`
**Changes**:
- Ensure `focusPanelRenderer.renderPanels` runs on: `onLogData` success (`index.ts:866`), `onOverlayMode` (lock changes drag affordance, `index.ts:840`), and after any focus-selection/visibility/position change.
- `saveFocusPanelPosition(slotKey, point)` merges into the existing `focusPanelPositions` map and calls `settingsController.saveFocusPanelPositions(map)` (whole-map save, consistent with `savePositions`).
- Default focus-panel positions staggered to avoid overlapping the group (e.g. start at `x: 320`).
- On `onLogData` error (`index.ts:855-862`), clear focus panels too.

#### 2. `src/renderer/modules/focus-panels.ts`
**Changes**: Final reconciliation polish — drop panels for slots that become unoccupied/hidden; guard against missing class/selection (empty selection → spirit + relics only).

### Success Criteria

#### Automated Verification:
- [x] Build passes: `npm run build`
- [x] Lint passes: `npm run lint`

#### Manual Verification:
- [ ] Full session: enable Tank + Healer panels, set distinct focus selections, drag both, restart — both return to position with correct content.
- [ ] Locking/unlocking overlay toggles drag on focus panels just like the group.
- [ ] Switching dungeons/parties reassigns panels to the new role occupants without stale panels.
- [ ] No regressions in grouped panel, pull panel, recent-skills panel, or settings.

---

## Testing Strategy

### Manual Testing Steps
1. `npm start` with a real/advanced combat log directory selected.
2. Confirm grouped panel unchanged (Phase 0/1 regression check).
3. Open Settings → Hero panels → enable Tank and one DPS.
4. Open Skills → switch to Focus → pick a small subset for the tank's class and the DPS class.
5. Confirm floating panels show only those abilities + relics + spirit, with ticking cooldowns.
6. Drag each panel; restart app; confirm positions and visibility persisted by role-slot.
7. Toggle a panel off; confirm it hides and persists.
8. Switch language; confirm new labels translate.
9. Load a log with a different party comp; confirm panels bind to the new role occupants.

### Edge Cases
- Empty focus selection → panel shows spirit + relics only.
- Duplicate role (2 tanks) → `tank2` panel appears only if explicitly enabled; no crash.
- Unoccupied slot with visibility on → no panel (and no empty box).
- Gunde in a focus panel → spirit shows `- / max` (same rule as grouped).

## Performance Considerations
Two renderers over the same `FinalizedState` double the per-tick DOM work, but player counts are tiny (≤5) and the relic tick is idempotent. The 1 s interval is unchanged. No measurable impact expected.

## Migration Notes
Purely additive settings. Old `settings.json` files load fine — new fields default to empty maps (all panels off), so existing users see no change until they opt in. No data migration needed.

## References
- Architecture research: `thoughts/shared/research/2026-06-27-overlay-architecture.md`
- Grouped renderer: `src/renderer/modules/player-cards.ts:235-458`
- Skills modal: `src/renderer/modules/skills-modal.ts:67-156`
- Settings normalization (main): `src/main/config/overlay-settings.ts:238-286`
- Settings normalization (renderer): `src/renderer/modules/settings-store.ts:170-365`, `src/renderer/modules/constants.ts:39-58`
- Panel dragging: `src/renderer/modules/layout.ts:80-134`
- Renderer coordinator: `src/renderer/index.ts:711-749, 852-870`
- Type contracts: `src/types/overlay.ts:34-53, 418-722`
