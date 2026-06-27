(() => {
  const { escapeHtml } = window.OverlayRendererFormatters;
  const { getScaledMetrics } = window.OverlayRendererLayout;
  const {
    getRolePriority,
    getEffectiveNowMs,
    tickRelicCooldowns,
    updateCardBody,
  } = window.OverlayRendererCardContent;

  const PARTY_GROUP_KEY = 'party-group';

  function createPlayerCardRenderer(deps: PlayerCardRendererDeps) {
    const {
      applyCardLayout,
      cardMap,
      formatNumber,
      getCardScale,
      getDefaultPosition,
      getFrameGap,
      getIconsPerRow,
      getLayoutDirection,
      getLatestData,
      getOverlayLocked,
      getPartySlotIndex,
      getSelectedSkillsByClass,
      getSkillCatalog,
      loadPositions,
      playersContainer,
      renderPullInfo,
      renderRecentSkillsPanel,
      savePositions,
      t,
    } = deps;

    let partyGroupEl: HTMLElement | null = null;

    function ensurePartyGroup(): HTMLElement {
      if (partyGroupEl?.isConnected) return partyGroupEl;
      const positions = loadPositions();
      const savedPosition = positions[PARTY_GROUP_KEY] || getDefaultPosition(0);
      const group = document.createElement('div');
      group.className = 'party-group layout-vertical';
      group.style.left = `${savedPosition.x}px`;
      group.style.top = `${savedPosition.y}px`;
      playersContainer.appendChild(group);
      partyGroupEl = group;

      let dragging = false;
      let startMouseX = 0;
      let startMouseY = 0;
      let startLeft = 0;
      let startTop = 0;

      const onMove = (event: MouseEvent): void => {
        if (!dragging || !partyGroupEl) return;
        const dx = event.clientX - startMouseX;
        const dy = event.clientY - startMouseY;
        const left = Math.max(0, startLeft + dx);
        const top = Math.max(0, startTop + dy);
        partyGroupEl.style.left = `${left}px`;
        partyGroupEl.style.top = `${top}px`;
      };

      const onUp = (): void => {
        if (!dragging || !partyGroupEl) return;
        dragging = false;
        const nextPositions = loadPositions();
        nextPositions[PARTY_GROUP_KEY] = {
          x: parseFloat(partyGroupEl.style.left || '0'),
          y: parseFloat(partyGroupEl.style.top || '0'),
        };
        savePositions(nextPositions);
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      };

      group.addEventListener('mousedown', (event: MouseEvent) => {
        if (!getOverlayLocked()) return;
        if (event.target instanceof HTMLElement && event.target.closest('button, input, select, label')) return;
        dragging = true;
        startMouseX = event.clientX;
        startMouseY = event.clientY;
        startLeft = parseFloat(group.style.left || '0');
        startTop = parseFloat(group.style.top || '0');
        window.addEventListener('mousemove', onMove);
        window.addEventListener('mouseup', onUp);
        event.preventDefault();
        event.stopPropagation();
      });

      return group;
    }

    function updatePartyGroupLayout(): void {
      const group = ensurePartyGroup();
      const layoutDirection = getLayoutDirection();
      group.classList.toggle('layout-horizontal', layoutDirection === 'horizontal');
      group.classList.toggle('layout-vertical', layoutDirection !== 'horizontal');
      group.classList.toggle('drag-enabled', getOverlayLocked());
      group.style.setProperty('--party-gap', `${getFrameGap()}px`);
    }

    function createCard(player: PlayerState): HTMLElement {
      const card = document.createElement('div');
      card.className = 'panel player-card interactive floating-card';
      card.dataset.playerId = player.id || '';
      card.innerHTML = `
        <div class="player-header">
          <div class="player-title-block">
            <div class="player-name"></div>
            <div class="player-class"></div>
          </div>
        </div>
        <div class="player-info-row">
          <div class="spirit-inline">
            <span class="spirit-label">${escapeHtml(t('spirit'))}</span>
            <span class="spirit-total">-</span>
          </div>
          <div class="relics-block"></div>
        </div>
      `;
      ensurePartyGroup().appendChild(card);
      cardMap.set(player.id, card);
      return card;
    }

    function updateCard(card: HTMLElement, player: PlayerState): void {
      updateCardBody(card, player, {
        selectionMap: getSelectedSkillsByClass(),
        skillCatalog: getSkillCatalog(),
        cardScale: getCardScale(),
        iconsPerRow: getIconsPerRow(),
        nowMs: getEffectiveNowMs(getLatestData()),
        formatNumber,
        t,
        applyCardLayout,
        getScaledMetrics,
      });
    }

    function renderPlayers(players: PlayerState[] = []): void {
      const group = ensurePartyGroup();
      updatePartyGroupLayout();
      const orderedPlayers = [...players]
        .map((player, index) => ({ player, index }))
        .sort((a, b) => {
          const roleDiff = getRolePriority(a.player) - getRolePriority(b.player);
          if (roleDiff !== 0) return roleDiff;
          return getPartySlotIndex(a.player, a.index) - getPartySlotIndex(b.player, b.index);
        })
        .map(({ player }) => player);
      const activeIds = new Set(orderedPlayers.map((player) => player.id));

      for (const [playerId, card] of cardMap.entries()) {
        if (!activeIds.has(playerId)) {
          card.remove();
          cardMap.delete(playerId);
        }
      }

      const latestData = getLatestData();
      renderPullInfo(latestData?.currentPull, latestData?.dungeon);
      renderRecentSkillsPanel(latestData?.recentSkills || []);

      orderedPlayers.forEach((player) => {
        let card = cardMap.get(player.id);
        if (!card) {
          card = createCard(player);
        }
        updateCard(card, player);
        group.appendChild(card);
      });
    }

    function tickCooldowns(): void {
      const latestData = getLatestData();
      if (!latestData?.players?.length) {
        renderPullInfo(latestData?.currentPull, latestData?.dungeon);
        renderRecentSkillsPanel(latestData?.recentSkills || []);
        return;
      }
      const now = getEffectiveNowMs(latestData);
      latestData.players.forEach((player) => {
        const card = cardMap.get(player.id);
        if (!card) return;
        tickRelicCooldowns(player, now);
        updateCard(card, player);
      });
    }

    return {
      renderPlayers,
      tickCooldowns,
    };
  }

  window.OverlayRendererPlayerCards = {
    createPlayerCardRenderer,
  };
})();
