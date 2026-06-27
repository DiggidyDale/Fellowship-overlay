(() => {
  const { escapeHtml, formatDurationMs, toAssetSrc } = window.OverlayRendererFormatters;

  type DisplayIcon = PlayerRelicState & {
    key: string;
    originalCooldown?: number;
  };

  const RELICS_ORDER_TOKEN = '__relics__';
  const TANK_CLASS_IDS = new Set([22, 13, 25]);
  const HEALER_CLASS_IDS = new Set([24, 14, 20]);
  const GUNDE_CLASS_ID = 9;

  function updateIconNodes(container: HTMLElement, items: DisplayIcon[]): void {
    const existing = new Map<string, HTMLElement>();
    container.querySelectorAll<HTMLElement>('.relic-chip').forEach((node) => {
      existing.set(String(node.dataset.key || ''), node);
    });

    const fragment = document.createDocumentFragment();

    for (const item of items) {
      const key = String(item.key || item.id);
      let row = existing.get(key);
      if (!row) {
        row = document.createElement('div');
        row.className = 'relic-chip';
        row.dataset.key = key;
        row.innerHTML = `
          <img class="relic-icon" alt="" />
          <div class="relic-cooldown-mask"></div>
          <div class="relic-cooldown-hand"></div>
          <div class="relic-timer"></div>
        `;
      }
      row.classList.toggle('ready', item.isReady);
      row.classList.toggle('cooldown', !item.isReady);

      const icon = row.querySelector<HTMLImageElement>('.relic-icon');
      const timer = row.querySelector<HTMLElement>('.relic-timer');
      if (!icon || !timer) continue;

      icon.src = toAssetSrc(item.icon || 'game-data/relics/empty.jpg');
      icon.alt = escapeHtml(item.name);
      row.title = item.name || '';

      const baseCooldownMs = Math.max(0, Number(item.effectiveCooldown || item.baseCooldown || 0) * 1000);
      const remainingMs = Math.max(0, Number(item.cooldownRemainingMs || 0));
      const progress = item.isReady || !baseCooldownMs ? 1 : Math.max(0, Math.min(1, 1 - (remainingMs / baseCooldownMs)));
      const angle = progress * 360;

      row.style.setProperty('--cooldown-progress', `${angle}deg`);
      timer.textContent = item.isReady ? '' : formatDurationMs(remainingMs);

      fragment.appendChild(row);
      existing.delete(key);
    }

    container.innerHTML = '';
    container.appendChild(fragment);
  }

  function getEffectiveNowMs(latestData: FinalizedState | null): number {
    const correctedClientNowMs = Date.now() + Number(latestData?.timeCorrectionMs || 0);
    const latestLogTsMs = Date.parse(String(latestData?.latestLogTs || ''));
    return Math.max(correctedClientNowMs, Number.isFinite(latestLogTsMs) ? latestLogTsMs : 0);
  }

  function isGundeClass(player: PlayerState): boolean {
    return Number(player?.classId || 0) === GUNDE_CLASS_ID
      || String(player?.className || '').trim().toLowerCase() === 'gunde';
  }

  function getSpiritMaxByBlueStone(blueStone: unknown): number {
    const blue = Number(blueStone || 0);
    if (blue >= 600) return 130;
    if (blue >= 100) return 110;
    return 100;
  }

  function buildDisplayedSpiritSnapshot(player: PlayerState, spiritSnapshot: SpiritSnapshot | null, nowMs: number): SpiritSnapshot | null {
    if (!spiritSnapshot) return null;

    const spiritRegenPerSecond = Number(player?.spiritRegenPerSecond || 0);
    const snapshotTsMs = Date.parse(String(spiritSnapshot.ts || ''));
    const spiritMax = getSpiritMaxByBlueStone(player?.stones?.blue);
    if (!Number.isFinite(snapshotTsMs)) {
      return {
        ...spiritSnapshot,
        max: spiritMax,
        current: Math.min(spiritMax, Number(spiritSnapshot.current || 0)),
      };
    }

    if (spiritRegenPerSecond <= 0) {
      return {
        ...spiritSnapshot,
        max: spiritMax,
        current: Math.min(spiritMax, Number(spiritSnapshot.current || 0)),
      };
    }

    const elapsedMs = Math.max(0, nowMs - snapshotTsMs);
    if (!elapsedMs) {
      return {
        ...spiritSnapshot,
        max: spiritMax,
        current: Math.min(spiritMax, Number(spiritSnapshot.current || 0)),
      };
    }

    const estimatedCurrent = Math.min(
      spiritMax,
      Number(spiritSnapshot.current || 0) + ((elapsedMs / 1000) * spiritRegenPerSecond),
    );

    if (!Number.isFinite(estimatedCurrent) || estimatedCurrent <= Number(spiritSnapshot.current || 0)) {
      return {
        ...spiritSnapshot,
        max: spiritMax,
        current: Math.min(spiritMax, Number(spiritSnapshot.current || 0)),
      };
    }

    return {
      ...spiritSnapshot,
      max: spiritMax,
      current: estimatedCurrent,
    };
  }

  function getSpiritHighlight(player: PlayerState, spiritSnapshot: SpiritSnapshot | null): string {
    if (isGundeClass(player)) return '';

    const currentSpirit = Number(spiritSnapshot?.current || 0);
    const blueStone = Number(player?.stones?.blue || 0);

    if (blueStone >= 1500 && currentSpirit >= 85) return 'spirit-glow-blue';
    if (blueStone >= 450 && blueStone < 2640 && currentSpirit >= 95) return 'spirit-glow-blue';
    if (blueStone < 450 && currentSpirit >= 100) return 'spirit-glow-blue';
    return '';
  }

  function formatSpiritTotal(player: PlayerState, spiritSnapshot: SpiritSnapshot | null, formatNumber: (value: unknown) => string): string {
    if (isGundeClass(player)) {
      const spiritMax = Number(spiritSnapshot?.max || getSpiritMaxByBlueStone(player?.stones?.blue));
      return `- / ${formatNumber(spiritMax)}`;
    }

    return spiritSnapshot ? `${formatNumber(spiritSnapshot.current)} / ${formatNumber(spiritSnapshot.max)}` : '-';
  }

  function getSelectedSkillEntriesForClass(skillCatalog: SkillCatalog, selectedSkillsByClass: SkillSelectionMap, classId: number | null): SkillCatalogAbility[] {
    const orderedTokens = getOrderedTokensForClass(selectedSkillsByClass, classId).filter((token) => token !== RELICS_ORDER_TOKEN);
    if (!orderedTokens.length) return [];
    const normalizedClassId = String(Number(classId || 0));
    const classEntry = (skillCatalog.classes || []).find((entry) => String(entry.id) === normalizedClassId);
    if (!classEntry) return [];
    const abilityMap = new Map((classEntry.abilities || []).map((ability) => [String(ability.id), ability]));
    return orderedTokens.map((token) => abilityMap.get(token)).filter((ability): ability is SkillCatalogAbility => !!ability);
  }

  function getOrderedTokensForClass(selectedSkillsByClass: SkillSelectionMap, classId: number | null): string[] {
    const normalizedClassId = String(Number(classId || 0));
    const raw = Array.isArray(selectedSkillsByClass[normalizedClassId]) ? selectedSkillsByClass[normalizedClassId] : [];
    const seen = new Set<string>();
    const tokens: string[] = [];

    raw.forEach((token) => {
      const normalizedToken = String(token) === RELICS_ORDER_TOKEN ? RELICS_ORDER_TOKEN : String(Number(token));
      if (!normalizedToken || normalizedToken === 'NaN' || seen.has(normalizedToken)) return;
      seen.add(normalizedToken);
      tokens.push(normalizedToken);
    });

    if (!seen.has(RELICS_ORDER_TOKEN)) tokens.push(RELICS_ORDER_TOKEN);
    return tokens;
  }

  function getSkillCooldownModifier(player: PlayerState): number {
    const greenStone = Number(player?.stones?.green || 0);
    if (greenStone >= 1500) return 0.88;
    if (greenStone >= 600) return 0.96;
    return 1;
  }

  function buildTrackedSkillCooldowns(player: PlayerState, skillCatalog: SkillCatalog, selectedSkillsByClass: SkillSelectionMap, nowMs: number): DisplayIcon[] {
    const selectedSkills = getSelectedSkillEntriesForClass(skillCatalog, selectedSkillsByClass, player.classId);
    if (!selectedSkills.length) return [];

    const abilityList = Array.isArray(player.abilities) ? player.abilities : [];
    const abilityMap = new Map(abilityList.map((ability) => [String(Number(ability.id)), ability]));
    const now = nowMs;
    const cooldownModifier = getSkillCooldownModifier(player);

    return selectedSkills.map((skill) => {
      const ability = abilityMap.get(String(skill.id));
      const activationTimestamps = Array.isArray(ability?.activationTimestamps) ? ability.activationTimestamps : [];
      const lastActivation = ability?.lastActivationTs || (activationTimestamps.length ? activationTimestamps[activationTimestamps.length - 1] : null);
      const lastUsedMs = lastActivation ? Date.parse(lastActivation) : NaN;
      const adjustedCooldownSeconds = Number(skill.cooldown || 0) * cooldownModifier;
      const cooldownEndsAt = Number.isFinite(lastUsedMs) ? lastUsedMs + adjustedCooldownSeconds * 1000 : null;
      const cooldownRemainingMs = cooldownEndsAt ? Math.max(0, cooldownEndsAt - now) : 0;

      return {
        key: `skill-${player.classId}-${skill.id}`,
        id: skill.id,
        name: skill.name,
        icon: skill.icon,
        baseCooldown: adjustedCooldownSeconds,
        originalCooldown: Number(skill.cooldown || 0),
        cooldownModifier,
        effectiveCooldown: adjustedCooldownSeconds,
        cooldownRemainingMs,
        lastUsedAt: lastActivation,
        cooldownEndsAt: cooldownEndsAt ? new Date(cooldownEndsAt).toISOString() : null,
        isReady: cooldownRemainingMs <= 0,
      };
    }).sort((a, b) => {
      if (a.isReady !== b.isReady) return a.isReady ? 1 : -1;
      return a.id - b.id;
    });
  }

  function getRolePriority(player: PlayerState): number {
    const classId = Number(player?.classId || 0);
    if (TANK_CLASS_IDS.has(classId)) return 0;
    if (HEALER_CLASS_IDS.has(classId)) return 2;
    return 1;
  }

  function getRoleBaseKey(player: PlayerState): 'tank' | 'healer' | 'dps' {
    const classId = Number(player?.classId || 0);
    if (TANK_CLASS_IDS.has(classId)) return 'tank';
    if (HEALER_CLASS_IDS.has(classId)) return 'healer';
    return 'dps';
  }

  function tickRelicCooldowns(player: PlayerState, nowMs: number): void {
    (player.relics || []).forEach((relic) => {
      if (!relic.cooldownEndsAt) return;
      const endMs = Date.parse(relic.cooldownEndsAt);
      relic.cooldownRemainingMs = Number.isFinite(endMs) ? Math.max(0, endMs - nowMs) : 0;
      relic.isReady = relic.cooldownRemainingMs <= 0;
    });
  }

  function updateCardBody(hostEl: HTMLElement, player: PlayerState, opts: UpdateCardBodyOpts): void {
    const {
      selectionMap,
      skillCatalog,
      cardScale,
      iconsPerRow,
      nowMs,
      formatNumber,
      t,
      applyCardLayout,
      getScaledMetrics,
      includeRelics = true,
    } = opts;

    const history = Array.isArray(player.spiritHistory) ? player.spiritHistory : [];
    const last = player.spirit || history[history.length - 1] || null;
    const classColor = player.classColor || '#6b7280';
    const displaySpirit = buildDisplayedSpiritSnapshot(player, last, nowMs);
    const trackedSkills = buildTrackedSkillCooldowns(player, skillCatalog, selectionMap, nowMs);
    const trackedSkillMap = new Map(trackedSkills.map((skill) => [String(skill.id), skill]));
    const relicIcons = includeRelics ? (player.relics || []).map((relic) => ({ ...relic, key: `relic-${relic.id}` })) : [];
    const displayIcons: DisplayIcon[] = [];
    let relicsInserted = false;

    getOrderedTokensForClass(selectionMap, player.classId).forEach((token) => {
      if (token === RELICS_ORDER_TOKEN) {
        displayIcons.push(...relicIcons);
        relicsInserted = true;
        return;
      }
      const trackedSkill = trackedSkillMap.get(token);
      if (trackedSkill) displayIcons.push(trackedSkill);
    });

    if (!relicsInserted) displayIcons.push(...relicIcons);
    applyCardLayout(hostEl, cardScale, displayIcons.length, iconsPerRow);

    // Name/class/spirit elements are optional: the grouped panel has them all,
    // the focus panels omit the spirit row (and gate the name via CSS).
    const playerName = hostEl.querySelector<HTMLElement>('.player-name');
    const playerClass = hostEl.querySelector<HTMLElement>('.player-class');
    const spiritEl = hostEl.querySelector<HTMLElement>('.spirit-total');
    const relicsBlock = hostEl.querySelector<HTMLElement>('.relics-block');
    if (!relicsBlock) return;

    if (playerName) playerName.textContent = player.name || t('unknown');
    if (playerClass) {
      playerClass.textContent = player.className || t('unknown');
      playerClass.style.color = classColor;
    }
    if (spiritEl) {
      spiritEl.textContent = formatSpiritTotal(player, displaySpirit, formatNumber);
      spiritEl.classList.remove('spirit-glow-blue');
      const spiritHighlightClass = getSpiritHighlight(player, displaySpirit);
      if (spiritHighlightClass) spiritEl.classList.add(spiritHighlightClass);
    }
    const { iconSize, iconGap } = getScaledMetrics(cardScale);
    const columnCount = Math.max(1, Math.min(iconsPerRow, displayIcons.length || 0));
    const rowCount = Math.max(1, Math.ceil((displayIcons.length || 0) / columnCount));
    relicsBlock.style.setProperty('--tracked-columns', String(columnCount));
    relicsBlock.style.setProperty('--tracked-rows', String(rowCount));
    relicsBlock.style.width = `${(columnCount * iconSize) + (Math.max(0, columnCount - 1) * iconGap)}px`;
    relicsBlock.style.maxWidth = '100%';
    relicsBlock.style.margin = '0 auto';
    updateIconNodes(relicsBlock, displayIcons);
  }

  window.OverlayRendererCardContent = {
    TANK_CLASS_IDS,
    HEALER_CLASS_IDS,
    getRolePriority,
    getRoleBaseKey,
    getEffectiveNowMs,
    tickRelicCooldowns,
    updateCardBody,
  };
})();
