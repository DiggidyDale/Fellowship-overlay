(() => {
  const { applyCardLayout, getScaledMetrics, initializePanel } = window.OverlayRendererLayout;
  const {
    getRolePriority,
    getRoleBaseKey,
    getEffectiveNowMs,
    tickRelicCooldowns,
    updateCardBody,
  } = window.OverlayRendererCardContent;
  const { FOCUS_ROLE_SLOTS } = window.OverlayRendererConstants;

  function createFocusPanelRenderer(deps: FocusPanelRendererDeps): FocusPanelRenderer {
    const {
      formatNumber,
      getFocusCardScale,
      getFocusIconsPerRow,
      getFocusPanelOpacity,
      getFocusPanelVisibility,
      getFocusSelectedSkillsByClass,
      getFocusShowBackground,
      getFocusShowName,
      getFocusShowRelics,
      getLatestData,
      getOverlayLocked,
      getPartySlotIndex,
      getSkillCatalog,
      loadFocusPanelPositions,
      playersContainer,
      saveFocusPanelPosition,
      t,
    } = deps;

    // slotKey ('tank1' | 'healer1' | 'dps1'…) -> panel element.
    const panelMap = new Map<string, HTMLElement>();

    // Number players within each role in party-slot order, producing canonical
    // role-slot keys (tank1, healer1, dps1, dps2, dps3, and tank2/healer2/… for
    // duplicate roles beyond the standard comp).
    function assignRoleSlotKeys(players: PlayerState[]): Map<string, PlayerState> {
      const ordered = [...players]
        .map((player, index) => ({ player, index }))
        .sort((a, b) => {
          const roleDiff = getRolePriority(a.player) - getRolePriority(b.player);
          if (roleDiff !== 0) return roleDiff;
          return getPartySlotIndex(a.player, a.index) - getPartySlotIndex(b.player, b.index);
        });
      const counters: Record<string, number> = { tank: 0, healer: 0, dps: 0 };
      const byKey = new Map<string, PlayerState>();
      ordered.forEach(({ player }) => {
        const base = getRoleBaseKey(player);
        const key = `${base}${(counters[base] = (counters[base] || 0) + 1)}`;
        byKey.set(key, player);
      });
      return byKey;
    }

    function getDefaultFocusPosition(slotIndex: number): Point {
      // Staggered to the right of the grouped party panel so the two sets do not overlap.
      return { x: 320, y: 64 + slotIndex * 122 };
    }

    // Canonical slots default OFF unless explicitly enabled. Duplicate-role slots
    // beyond the canonical comp (e.g. tank2) have no settings toggle, so they only
    // appear when explicitly present and true in the saved visibility map.
    function isSlotVisible(slotKey: string, occupied: boolean): boolean {
      if (!occupied) return false;
      return getFocusPanelVisibility()[slotKey] === true;
    }

    function createPanel(slotKey: string, slotIndex: number): HTMLElement {
      const panel = document.createElement('div');
      panel.className = 'panel player-card focus-panel interactive floating-card';
      panel.dataset.slotKey = slotKey;
      // No spirit row on focus panels. The name header is present but gated by CSS
      // (focus-show-name) and lives in the background layer (hidden with focus-no-bg).
      panel.innerHTML = `
        <div class="player-header">
          <div class="player-title-block">
            <div class="player-name"></div>
            <div class="player-class"></div>
          </div>
        </div>
        <div class="player-info-row">
          <div class="relics-block"></div>
        </div>
      `;
      playersContainer.appendChild(panel);

      const positions = loadFocusPanelPositions();
      const savedPosition = positions[slotKey] || getDefaultFocusPosition(slotIndex);
      initializePanel({
        panel,
        position: savedPosition,
        getDragHandle: () => panel,
        getOverlayLocked,
        savePosition: (position: Point) => saveFocusPanelPosition(slotKey, position),
      });

      panelMap.set(slotKey, panel);
      return panel;
    }

    function updatePanel(panel: HTMLElement, player: PlayerState): void {
      const cardScale = getFocusCardScale();
      panel.style.setProperty('--card-scale', String(cardScale));
      panel.style.setProperty('--panel-bg-alpha', String(getFocusPanelOpacity()));
      panel.classList.toggle('focus-show-name', getFocusShowName());
      panel.classList.toggle('focus-no-bg', !getFocusShowBackground());
      updateCardBody(panel, player, {
        selectionMap: getFocusSelectedSkillsByClass(),
        skillCatalog: getSkillCatalog(),
        cardScale,
        iconsPerRow: getFocusIconsPerRow(),
        nowMs: getEffectiveNowMs(getLatestData()),
        formatNumber,
        t,
        applyCardLayout,
        getScaledMetrics,
        includeRelics: getFocusShowRelics(),
      });
    }

    function renderPanels(players: PlayerState[] = []): void {
      const byKey = assignRoleSlotKeys(players);
      const consideredKeys = new Set<string>([...FOCUS_ROLE_SLOTS, ...byKey.keys()]);

      // Drop panels for slot keys that are no longer relevant, plus any whose
      // element was detached out-of-band (e.g. the players container was wiped on
      // a parse error) so they get recreated cleanly instead of reused as orphans.
      for (const [slotKey, panel] of panelMap.entries()) {
        if (!consideredKeys.has(slotKey) || !panel.isConnected) {
          panel.remove();
          panelMap.delete(slotKey);
        }
      }

      let slotIndex = 0;
      consideredKeys.forEach((slotKey) => {
        const player = byKey.get(slotKey) || null;
        const visible = isSlotVisible(slotKey, !!player);
        let panel = panelMap.get(slotKey);

        if (!visible || !player) {
          if (panel) panel.classList.add('hidden');
          slotIndex += 1;
          return;
        }

        if (!panel) panel = createPanel(slotKey, slotIndex);
        panel.classList.remove('hidden');
        updatePanel(panel, player);
        slotIndex += 1;
      });
    }

    function tickCooldowns(): void {
      const latestData = getLatestData();
      if (!latestData?.players?.length) return;
      const byKey = assignRoleSlotKeys(latestData.players);
      const now = getEffectiveNowMs(latestData);
      for (const [slotKey, panel] of panelMap.entries()) {
        if (panel.classList.contains('hidden')) continue;
        const player = byKey.get(slotKey);
        if (!player) continue;
        tickRelicCooldowns(player, now);
        updatePanel(panel, player);
      }
    }

    function clear(): void {
      for (const [slotKey, panel] of panelMap.entries()) {
        panel.remove();
        panelMap.delete(slotKey);
      }
    }

    return {
      renderPanels,
      tickCooldowns,
      clear,
    };
  }

  window.OverlayRendererFocusPanels = {
    createFocusPanelRenderer,
  };
})();
