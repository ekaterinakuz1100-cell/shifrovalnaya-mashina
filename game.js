/* ============================================================================
   ШИФРОВАЛЬНАЯ МАШИНА — игровая логика
   ----------------------------------------------------------------------------
   Структура файла:
     1. Константы и состояние
     2. Утилиты (время, нормализация ввода, localStorage)
     3. Экраны и навигация
     4. Дорожная карта (рендер узлов, SVG-маршрут, тултип)
     5. Уровень (шифртекст, справка, ячейки, проверка, успех)
     6. Таймер и подсказки
     7. Завершение игры
     8. Модалки, тосты, конфетти, «атака по словарю»
     9. Инициализация
   ============================================================================ */

(() => {
  'use strict';

  /* ======================== 1. КОНСТАНТЫ И СОСТОЯНИЕ ===================== */

  const STORAGE_KEY = 'cipher-machine-progress-v1';
  const MAIN_COUNT = 10;               // основная миссия
  const LEVEL_COUNT = LEVELS.length;   // всего, включая хардкор
  const HINT1_MS = 15 * 60 * 1000;     // первая подсказка — через 15 минут
  const HINT2_MS = 25 * 60 * 1000;     // вторая — через 25 минут

  /* Латинские буквы, похожие на кириллические: помогаем при неверной раскладке. */
  const LATIN_TO_CYR = {
    A: 'А', B: 'В', C: 'С', E: 'Е', H: 'Н', K: 'К', M: 'М',
    O: 'О', P: 'Р', T: 'Т', X: 'Х', Y: 'У'
  };

  const STATUS_LABEL = {
    locked: 'Заблокирован',
    current: 'Текущий',
    solved: 'Пройден'
  };

  /* Слова-кандидаты для комичной «атаки по словарю» на финальном уровне. */
  const BRUTE_FILLERS = ['ПАРОЛЬ', 'МАССИВ', 'ЭКРАН', 'СЕТЬ', 'КЭШ', 'ХЭШ'];

  const state = {
    progress: null,
    screen: 'start',
    levelIndex: 0,
    sessions: new Map(),
    cells: [],
    roadmapReturn: 'start',
    popoverIndex: null,
    popoverPinned: false,
    popoverHovered: false,
    popoverHideTimer: 0,
    toastTimer: 0,
    confirmCallback: null,
    confettiRaf: 0,
    tickerId: 0,
    bruteTimer: 0,
    bruteToken: 0
  };

  const $ = (selector, root = document) => root.querySelector(selector);
  const $$ = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  /* ============================= 2. УТИЛИТЫ ============================== */

  function pad(n) {
    return String(n).padStart(2, '0');
  }

  /** Миллисекунды -> MM:SS (или H:MM:SS для длинных забегов). */
  function formatTime(ms) {
    const total = Math.max(0, Math.floor(ms / 1000));
    const hours = Math.floor(total / 3600);
    const minutes = Math.floor((total % 3600) / 60);
    const seconds = total % 60;
    if (hours > 0) return `${hours}:${pad(minutes)}:${pad(seconds)}`;
    return `${pad(minutes)}:${pad(seconds)}`;
  }

  function escapeHtml(value) {
    return String(value).replace(/[&<>"']/g, (ch) => ({
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    }[ch]));
  }

  /**
   * Оставляет только русские буквы, приводит к верхнему регистру,
   * заменяет Ё на Е и исправляет частые латинские двойники.
   */
  function sanitizeLetters(raw) {
    if (!raw) return [];
    return Array.from(String(raw).toUpperCase())
      .map((ch) => LATIN_TO_CYR[ch] || ch)
      .filter((ch) => /[А-ЯЁ]/.test(ch))
      .map((ch) => (ch === 'Ё' ? 'Е' : ch));
  }

  function debounce(fn, delay) {
    let timer = 0;
    return (...args) => {
      clearTimeout(timer);
      timer = setTimeout(() => fn(...args), delay);
    };
  }

  /** Псевдо-хэш для анимации перебора: 32 hex-символа, детерминированный. */
  function pseudoHash(word) {
    let hash = 0x811c9dc5;
    for (const ch of word) {
      hash ^= ch.codePointAt(0);
      hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    let out = '';
    let x = hash;
    for (let i = 0; i < 4; i += 1) {
      x = Math.imul(x ^ (x >>> 13), 0x5bd1e995) >>> 0;
      out += x.toString(16).padStart(8, '0');
    }
    return out;
  }

  function createProgress() {
    return {
      version: 2,
      levels: LEVELS.map(() => ({ solved: false, bestMs: null, hints: [] })),
      updatedAt: Date.now()
    };
  }

  /* --------------------- Индексы и статусы прогресса --------------------- */

  function getMainSolvedCount() {
    return state.progress.levels.slice(0, MAIN_COUNT).filter((r) => r.solved).length;
  }

  function getHardSolvedCount() {
    return state.progress.levels.slice(MAIN_COUNT).filter((r) => r.solved).length;
  }

  function getSolvedCount() {
    return state.progress.levels.filter((record) => record.solved).length;
  }

  /** Текущий узел основной миссии: индекс несданного или MAIN_COUNT. */
  function getMainCurrentIndex() {
    const index = state.progress.levels
      .slice(0, MAIN_COUNT)
      .findIndex((record) => !record.solved);
    return index === -1 ? MAIN_COUNT : index;
  }

  /** Текущий узел хардкора; null, пока основная миссия не пройдена. */
  function getHardCurrentIndex() {
    if (getMainSolvedCount() < MAIN_COUNT) return null;
    const offset = state.progress.levels
      .slice(MAIN_COUNT)
      .findIndex((record) => !record.solved);
    return offset === -1 ? LEVEL_COUNT : MAIN_COUNT + offset;
  }

  /** Первый доступный для входа уровень (для кнопки «Продолжить»). */
  function getCurrentLevelIndex() {
    const main = getMainCurrentIndex();
    if (main < MAIN_COUNT) return main;
    const hard = getHardCurrentIndex();
    return hard === null ? MAIN_COUNT : hard;
  }

  function isHardUnlocked() {
    return getMainSolvedCount() >= MAIN_COUNT;
  }

  function getNodeStatus(index) {
    const record = state.progress.levels[index];
    if (!record) return 'locked';
    if (record.solved) return 'solved';

    if (index < MAIN_COUNT) {
      return index === getMainCurrentIndex() ? 'current' : 'locked';
    }

    const hard = getHardCurrentIndex();
    return hard !== null && index === hard ? 'current' : 'locked';
  }

  function getTotalHints() {
    return state.progress.levels.reduce((sum, level) => sum + level.hints.length, 0);
  }

  function getTotalBestMs(from = 0, to = LEVEL_COUNT) {
    let sum = 0;
    for (let index = from; index < to; index += 1) {
      const best = state.progress.levels[index].bestMs;
      if (Number.isFinite(best)) sum += best;
    }
    return sum;
  }

  function loadProgress() {
    const fresh = createProgress();
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return fresh;

      const data = JSON.parse(raw);
      if (!data || typeof data !== 'object' || !Array.isArray(data.levels)) {
        return fresh;
      }

      // Совместимо и со старым форматом (10 уровней), и с новым (15).
      data.levels.slice(0, LEVEL_COUNT).forEach((item, index) => {
        if (!item || typeof item !== 'object') return;

        const hints = Array.isArray(item.hints)
          ? Array.from(new Set(
              item.hints
                .map((hint) => Number(hint))
                .filter((hint) => hint === 15 || hint === 25)
            )).sort((a, b) => a - b)
          : [];

        fresh.levels[index] = {
          solved: Boolean(item.solved),
          bestMs: Number.isFinite(item.bestMs) && item.bestMs > 0 ? item.bestMs : null,
          hints
        };
      });

      // Хардкор нельзя держать полуоткрытым: если основная миссия не пройдена,
      // прогресс по уровням сложности откатывается.
      if (fresh.levels.slice(0, MAIN_COUNT).some((record) => !record.solved)) {
        for (let index = MAIN_COUNT; index < LEVEL_COUNT; index += 1) {
          fresh.levels[index] = { solved: false, bestMs: null, hints: [] };
        }
      }

      return fresh;
    } catch (error) {
      console.warn('Не удалось загрузить прогресс:', error);
      return fresh;
    }
  }

  function saveProgress() {
    if (!state.progress) return;
    state.progress.updatedAt = Date.now();

    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state.progress));
    } catch (error) {
      console.warn('Не удалось сохранить прогресс:', error);
    }
  }

  /* ========================= 3. ЭКРАНЫ И НАВИГАЦИЯ ======================== */

  function showScreen(name, options = {}) {
    if (!options.skipPause && state.screen === 'level' && name !== 'level') {
      saveCurrentInput();
      pauseAllSessions();
    }

    state.screen = name;
    $$('.screen').forEach((screen) => {
      screen.classList.toggle('active', screen.id === `screen-${name}`);
    });

    // Хардкорный режим перекрашивает интерфейс в оранжевый: на уровнях
    // сложности и на финальном экране, когда пройдены все 15.
    const hardScreen =
      (name === 'level' && isHardLevel(state.levelIndex)) ||
      (name === 'complete' && getHardSolvedCount() === LEVEL_COUNT - MAIN_COUNT);
    document.body.classList.toggle('hard-mode', hardScreen);

    hideNodePopover();
    if (name !== 'level') stopBruteForce();
    window.scrollTo({ top: 0, behavior: 'auto' });
  }

  function isHardLevel(index) {
    return Boolean(LEVELS[index]) && LEVELS[index].theme === 'hard';
  }

  function pauseAllSessions() {
    state.sessions.forEach((session) => {
      if (session.runningSince) {
        session.elapsedMs += Date.now() - session.runningSince;
        session.runningSince = null;
      }
    });
  }

  function sessionElapsed(session) {
    if (!session) return 0;
    return session.elapsedMs + (session.runningSince ? Date.now() - session.runningSince : 0);
  }

  function createSession(index) {
    return {
      index,
      elapsedMs: 0,
      runningSince: Date.now(),
      hints: [],
      solved: false,
      finalMs: 0,
      input: Array(LEVELS[index].length).fill('')
    };
  }

  function openRoadmap(from) {
    state.roadmapReturn = from;
    hideSuccessOverlay();
    showScreen('roadmap'); // при уходе с уровня таймер ставится на паузу
    renderRoadmap();
  }

  function onRoadmapBack() {
    if (state.roadmapReturn === 'level') {
      showScreen('level');
      const session = state.sessions.get(state.levelIndex);
      if (session && !session.solved && !session.runningSince) {
        session.runningSince = Date.now();
      }
      updateTimerDisplay(session ? (session.solved ? session.finalMs : sessionElapsed(session)) : 0);
      updateHintStatus();
    } else if (state.roadmapReturn === 'complete') {
      renderCompletion();
      showScreen('complete', { skipPause: true });
    } else {
      renderStart();
      showScreen('start');
    }
  }

  /* ========================= 4. ДОРОЖНАЯ КАРТА =========================== */

  function renderStart() {
    const mainSolved = getMainSolvedCount();
    const hardSolved = getHardSolvedCount();
    const solved = getSolvedCount();
    const hints = getTotalHints();
    const total = getTotalBestMs(0, MAIN_COUNT);
    const hardTotal = getTotalBestMs(MAIN_COUNT, LEVEL_COUNT);

    const chips = [
      `<span class="stat-chip ${mainSolved === MAIN_COUNT ? 'green' : ''}">
         Пройдено <strong>${mainSolved}/${MAIN_COUNT}</strong>
       </span>`,
      hardSolved > 0 || isHardUnlocked()
        ? `<span class="stat-chip ${hardSolved === LEVEL_COUNT - MAIN_COUNT ? 'orange' : ''}">
             Хардкор <strong>${hardSolved}/${LEVEL_COUNT - MAIN_COUNT}</strong>
           </span>`
        : '',
      `<span class="stat-chip">Подсказки <strong>${hints}</strong></span>`,
      `<span class="stat-chip">Время <strong>${mainSolved > 0 ? formatTime(total) : '—'}</strong></span>`,
      hardSolved > 0
        ? `<span class="stat-chip orange">Хардкор-время <strong>${formatTime(hardTotal)}</strong></span>`
        : ''
    ];
    $('#startStats').innerHTML = chips.filter(Boolean).join('');

    const playButton = $('#btnPlay');
    if (solved === LEVEL_COUNT) {
      playButton.textContent = '↻ Пройти заново';
    } else if (mainSolved < MAIN_COUNT) {
      playButton.textContent = mainSolved === 0
        ? '▶ Играть'
        : `▶ Продолжить · уровень ${pad(getMainCurrentIndex() + 1)}`;
    } else {
      playButton.textContent = `⚡ Повышенная сложность · ${pad(getHardCurrentIndex() - MAIN_COUNT + 1)}`;
    }

    const progressBox = $('#startProgress');
    if (solved > 0) {
      const percent = Math.round((solved / LEVEL_COUNT) * 100);
      let text;
      if (solved === LEVEL_COUNT) {
        text = 'Все 15 шифров взломаны · абсолютный максимум';
      } else if (mainSolved === MAIN_COUNT) {
        text = `Основная миссия пройдена · хардкор ${hardSolved}/${LEVEL_COUNT - MAIN_COUNT}`;
      } else {
        text = `Маршрут пройден на ${percent}% · следующий уровень ${pad(getMainCurrentIndex() + 1)} из ${MAIN_COUNT}`;
      }

      progressBox.innerHTML = `
        <div class="sp-bar"><span style="width:${percent}%"></span></div>
        <p>${text}</p>
        <button class="btn btn-ghost btn-reset-progress" id="btnResetProgress" type="button">Сбросить прогресс</button>
      `;

      $('#btnResetProgress').addEventListener('click', () => {
        confirmReset();
      });
    } else {
      progressBox.innerHTML = '';
    }
  }

  function confirmReset() {
    openConfirm({
      title: 'Сбросить прогресс?',
      text: 'Все уровни, лучшее время и подсказки будут удалены.',
      ok: 'Сбросить',
      onOk: () => {
        resetProgress();
        renderStart();
        showScreen('start', { skipPause: true });
        toast('Прогресс сброшен.');
      }
    });
  }

  /** Строит список узлов для указанного диапазона уровней. */
  function renderNodeGroup(wrap, from, to) {
    wrap.innerHTML = '';

    for (let index = from; index < to; index += 1) {
      const level = LEVELS[index];
      const record = state.progress.levels[index];
      const status = getNodeStatus(index);
      const isHard = level.theme === 'hard';

      const button = document.createElement('button');
      button.type = 'button';
      button.className = `node node-${status}${isHard ? ' node-hard' : ''}`;
      button.dataset.index = String(index);
      button.setAttribute(
        'aria-label',
        `Уровень ${index + 1}: ${level.title}. ${STATUS_LABEL[status]}.`
      );

      button.innerHTML = `
        <span class="node-status" aria-hidden="true">${
          status === 'solved' ? '✓' : status === 'current' ? '▶' : '🔒'
        }</span>
        <span class="node-num">${pad(index + 1)}</span>
        <span class="node-title">${escapeHtml(level.title)}</span>
        <span class="theme-badge theme-${level.theme}">${THEMES[level.theme].short}</span>
        ${record.hints.length ? '<span class="hint-badge" title="Подсказка получена">💡</span>' : ''}
      `;

      button.addEventListener('mouseenter', () => {
        clearTimeout(state.popoverHideTimer);
        showNodePopover(index, false);
      });
      button.addEventListener('mouseleave', schedulePopoverHide);
      button.addEventListener('focus', () => showNodePopover(index, false));
      button.addEventListener('blur', schedulePopoverHide);

      button.addEventListener('click', (event) => {
        event.stopPropagation();
        const nodeStatus = getNodeStatus(index);

        // На устройствах с мышью карточка уже видна при наведении — клик входит.
        // На тач-устройствах первый тап открывает карточку с кнопкой действия.
        if (window.matchMedia('(hover: hover)').matches && nodeStatus !== 'locked') {
          hideNodePopover();
          enterLevel(index);
        } else {
          showNodePopover(index, true);
        }
      });

      button.addEventListener('keydown', (event) => {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        if (getNodeStatus(index) === 'locked') {
          showNodePopover(index, true);
        } else {
          hideNodePopover();
          enterLevel(index);
        }
      });

      wrap.appendChild(button);
    }
  }

  function renderRoadmap() {
    const mainSolved = getMainSolvedCount();
    const hardSolved = getHardSolvedCount();
    const hints = getTotalHints();
    const total = getTotalBestMs();
    const unlocked = isHardUnlocked();

    renderNodeGroup($('#roadmapNodes'), 0, MAIN_COUNT);
    renderNodeGroup($('#roadmapNodesBonus'), MAIN_COUNT, LEVEL_COUNT);

    $('#roadmapSummary').innerHTML = `
      <span>Миссия <strong>${mainSolved}/${MAIN_COUNT}</strong></span>
      <span>Хардкор <strong>${hardSolved}/${LEVEL_COUNT - MAIN_COUNT}</strong></span>
      <span>Подсказки <strong>${hints}</strong></span>
      <span>Время <strong>${mainSolved > 0 ? formatTime(total) : '—'}</strong></span>
    `;

    const bonusPanel = $('#roadmapMapHard');
    bonusPanel.classList.toggle('is-locked-hard', !unlocked);

    const bonusNote = $('#bonusNote');
    if (!unlocked) {
      bonusNote.textContent = 'откроется после 10 уровней';
      bonusNote.className = 'bonus-note locked';
    } else if (hardSolved === LEVEL_COUNT - MAIN_COUNT) {
      bonusNote.textContent = 'все уровни сложности пройдены';
      bonusNote.className = 'bonus-note done';
    } else {
      bonusNote.textContent = `${hardSolved} из ${LEVEL_COUNT - MAIN_COUNT} пройдено`;
      bonusNote.className = 'bonus-note active';
    }

    const backButton = $('#btnRoadmapBack');
    backButton.textContent = state.roadmapReturn === 'level'
      ? '← К уровню'
      : state.roadmapReturn === 'complete'
        ? '← К итогам'
        : '← На старт';

    const continueButton = $('#btnRoadmapContinue');
    const current = getCurrentLevelIndex();
    if (state.roadmapReturn === 'level' && state.sessions.has(state.levelIndex)) {
      continueButton.textContent = `← К уровню ${pad(state.levelIndex + 1)}`;
    } else if (mainSolved === MAIN_COUNT && hardSolved === LEVEL_COUNT - MAIN_COUNT) {
      continueButton.textContent = 'К экрану завершения →';
    } else if (mainSolved === MAIN_COUNT) {
      continueButton.textContent = `⚡ Хардкор · уровень ${pad(current + 1)}`;
    } else {
      continueButton.textContent = `Продолжить · уровень ${pad(current + 1)}`;
    }

    $('#btnRoadmapReset').classList.toggle('hidden', getSolvedCount() === 0 && hints === 0);

    requestAnimationFrame(() => requestAnimationFrame(() => {
      drawRoute($('#roadmapMap'));
      drawRoute($('#roadmapMapHard'));
    }));
  }

  /**
   * Рисует SVG-маршрут через центры узлов конкретной карты
   * и заполняет его по фактическим длинам пройденных сегментов.
   */
  function drawRoute(mapEl) {
    if (!mapEl) return;

    const svg = $('.route-svg', mapEl);
    const basePath = $('.route-base', mapEl);
    const fillPath = $('.route-fill', mapEl);
    const nodes = $$('.node', mapEl);
    if (!svg || !basePath || !fillPath || !nodes.length) return;

    const mapRect = mapEl.getBoundingClientRect();
    const width = mapEl.clientWidth;
    const height = mapEl.clientHeight;
    if (width < 20 || height < 20) return;

    svg.setAttribute('viewBox', `0 0 ${width} ${height}`);

    const points = nodes.map((node) => {
      const rect = node.getBoundingClientRect();
      return {
        x: rect.left - mapRect.left + rect.width / 2,
        y: rect.top - mapRect.top + rect.height / 2
      };
    });

    const d = points
      .map((point, index) => `${index === 0 ? 'M' : 'L'} ${point.x.toFixed(1)} ${point.y.toFixed(1)}`)
      .join(' ');

    basePath.setAttribute('d', d);
    fillPath.setAttribute('d', d);

    const pointsLength = fillPath.getTotalLength();
    if (!pointsLength) return;

    const firstIndex = Number(nodes[0].dataset.index);
    const solvedInGroup = state.progress.levels
      .slice(firstIndex, firstIndex + nodes.length)
      .filter((record) => record.solved).length;

    let covered = 0;
    for (let i = 0; i < solvedInGroup && i < points.length - 1; i += 1) {
      covered += Math.hypot(
        points[i + 1].x - points[i].x,
        points[i + 1].y - points[i].y
      );
    }

    const fraction = Math.min(1, covered / pointsLength);

    fillPath.style.strokeDasharray = String(pointsLength);
    fillPath.style.strokeDashoffset = String(pointsLength * (1 - fraction));
  }

  function showNodePopover(index, pinned) {
    const level = LEVELS[index];
    const record = state.progress.levels[index];
    const status = getNodeStatus(index);
    const node = $(`.node[data-index="${index}"]`);
    if (!level || !node) return;

    state.popoverIndex = index;
    state.popoverPinned = Boolean(pinned);

    $('#popEyebrow').textContent = `УРОВЕНЬ ${pad(index + 1)} / ${LEVEL_COUNT}`;
    $('#popTitle').textContent = level.title;

    $('#popBadges').innerHTML = `
      <span class="theme-badge theme-${level.theme}">${THEMES[level.theme].short}</span>
      <span class="pop-status status-${status}">${STATUS_LABEL[status]}</span>
    `;

    const hintsText = record.hints.length
      ? record.hints.map((hint) => `💡 ${hint}:00`).join(' · ')
      : '—';

    $('#popGrid').innerHTML = `
      <div><span>Длина</span><strong>${level.length} букв</strong></div>
      <div><span>Лучшее время</span><strong>${record.bestMs ? formatTime(record.bestMs) : '—'}</strong></div>
      <div><span>Подсказки</span><strong>${hintsText}</strong></div>
      <div><span>Статус</span><strong>${STATUS_LABEL[status]}</strong></div>
    `;

    const action = $('#popAction');
    action.disabled = status === 'locked';
    action.classList.toggle('btn-hard', level.theme === 'hard' && status !== 'locked');
    action.textContent = status === 'locked'
      ? '🔒 Заблокирован'
      : status === 'solved'
        ? '↻ Переиграть'
        : '▶ Играть';

    const popover = $('#nodePopover');
    popover.classList.remove('hidden');

    // На широком экране ставим карточку рядом с узлом; на мобильном — снизу (CSS).
    if (!window.matchMedia('(max-width: 900px)').matches) {
      const rect = node.getBoundingClientRect();
      const popWidth = popover.offsetWidth;
      const popHeight = popover.offsetHeight;
      let left = rect.left + rect.width / 2 - popWidth / 2;
      left = Math.max(8, Math.min(left, window.innerWidth - popWidth - 8));

      let top = rect.bottom + 10;
      if (top + popHeight > window.innerHeight - 8) {
        top = Math.max(8, rect.top - popHeight - 10);
      }

      popover.style.left = `${left}px`;
      popover.style.top = `${top}px`;
    }
  }

  function schedulePopoverHide() {
    clearTimeout(state.popoverHideTimer);
    state.popoverHideTimer = window.setTimeout(() => {
      // Не прячем карточку, если фокус перешёл внутрь неё (кнопка действия).
      const popover = $('#nodePopover');
      if (popover && popover.contains(document.activeElement)) return;
      if (!state.popoverPinned && !state.popoverHovered) hideNodePopover();
    }, 240);
  }

  function hideNodePopover() {
    const popover = $('#nodePopover');
    if (popover) popover.classList.add('hidden');
    clearTimeout(state.popoverHideTimer);
    state.popoverIndex = null;
    state.popoverPinned = false;
    state.popoverHovered = false;
  }

  function onPopoverAction() {
    const index = state.popoverIndex;
    if (index === null) return;

    if (getNodeStatus(index) === 'locked') {
      toast(index >= MAIN_COUNT
        ? 'Сначала пройди все 10 уровней основной миссии.'
        : 'Сначала пройди предыдущий уровень.');
      return;
    }

    hideNodePopover();
    enterLevel(index);
  }

  /* ============================== 5. УРОВЕНЬ ============================= */

  function enterLevel(index) {
    const level = LEVELS[index];
    if (!level) return;

    if (getNodeStatus(index) === 'locked') {
      toast(index >= MAIN_COUNT
        ? 'Уровни сложности откроются после основной миссии.'
        : 'Этот уровень ещё заблокирован.');
      return;
    }

    hideNodePopover();
    hideSuccessOverlay();
    stopBruteForce();
    pauseAllSessions();

    // Пройденный уровень при повторном входе начинается с чистого листа,
    // а незавершённая попытка продолжается с тем же таймером и вводом.
    let session = state.sessions.get(index);
    if (!session || session.solved) {
      session = createSession(index);
      state.sessions.set(index, session);
    } else if (!session.runningSince) {
      session.runningSince = Date.now();
    }

    state.levelIndex = index;
    state.sessions.set(index, session);

    renderLevel(index, session);
    showScreen('level', { skipPause: true });
    updateTimerDisplay(session.solved ? session.finalMs : sessionElapsed(session));
    updateHintStatus();

    if (!session.solved && window.matchMedia('(hover: hover)').matches) {
      focusCell(0);
    }
  }

  function renderLevel(index, session) {
    const level = LEVELS[index];
    const isHard = level.theme === 'hard';

    $('#levelCounter').textContent = `УРОВЕНЬ ${pad(index + 1)} / ${LEVEL_COUNT}`;
    $('#levelName').textContent = level.title;

    const themeBadge = $('#levelTheme');
    themeBadge.textContent = THEMES[level.theme].short;
    themeBadge.className = `theme-badge theme-${level.theme}`;

    $('#cipherNote').textContent = level.cipher === 'hash'
      ? 'необратимый отпечаток'
      : isHard
        ? 'повышенная сложность'
        : `длина: ${level.length}`;

    renderCipher(level);
    $('#ruleText').textContent = level.rule;
    renderReference(level);

    $('#answerLen').textContent = `${level.length} букв`;
    buildCells(level, session);

    const nextButton = $('#btnNext');
    const record = state.progress.levels[index];
    // Если уровень уже был пройден раньше, «Следующий» доступен и при переигрывании.
    nextButton.disabled = !(session.solved || record.solved);
    nextButton.textContent = nextLabel(index);

    const checkButton = $('#btnCheck');
    const resetButton = $('#btnReset');
    checkButton.disabled = session.solved;
    resetButton.disabled = session.solved;

    // Кнопка «атака по словарю» — только для финального хэш-уровня.
    const bruteButton = $('#btnBrute');
    const showBrute = level.cipher === 'hash';
    bruteButton.classList.toggle('hidden', !showBrute);
    bruteButton.disabled = session.solved;
    $('#bruteLog').classList.add('hidden');

    if (session.solved) {
      state.cells.forEach((cell) => {
        cell.readOnly = true;
        cell.classList.add('correct');
      });
      setFeedback('Верно! Уровень пройден.', 'success');
    } else {
      setFeedback('');
    }

    renderHints(session);
    updateHintStatus();
    renderMiniMap();
    hideSuccessOverlay();
  }

  function nextLabel(index) {
    if (index === MAIN_COUNT - 1) return 'Уровни сложности →';
    if (index === LEVEL_COUNT - 1) return 'Финал →';
    return 'Следующий уровень →';
  }

  function renderCipher(level) {
    const cipher = $('#cipherText');
    cipher.className = 'cipher-text';
    cipher.innerHTML = '';

    // Хардкорные уровни получают оранжевую подсветку шифртекста.
    if (level.theme === 'hard') cipher.classList.add('cipher-hard');

    if (level.display === 'blocks') {
      cipher.classList.add('cipher-blocks');
      const tokens = level.encrypted.split(/\s+/);
      // Длинные блоки (байты, hex) делаем компактнее, чтобы строка не рвалась.
      if (level.encrypted.replace(/\s/g, '').length > 18) {
        cipher.classList.add('cipher-dense');
      }
      tokens.forEach((part) => {
        const token = document.createElement('span');
        token.className = 'cipher-token';
        token.textContent = part;
        cipher.appendChild(token);
      });
      return;
    }

    cipher.textContent = level.encrypted;
    if (level.encrypted.length > 40) {
      cipher.classList.add('cipher-long');
    } else if (level.encrypted.length > 20) {
      cipher.classList.add('cipher-mid');
    }
  }

  /* ------------------------- Справка уровня ------------------------------ */

  /** Собирает блоки справки: карточки алфавита, клавиатуру, таблицы, шаги. */
  function renderReference(level) {
    const refBox = $('#refBox');
    const body = $('#refBody');
    const blocks = Array.isArray(level.reference) ? level.reference : [];

    if (!blocks.length) {
      refBox.style.display = 'none';
      body.innerHTML = '';
      return;
    }

    refBox.style.display = '';
    refBox.open = false;
    body.innerHTML = blocks.map(renderRefBlock).join('');
  }

  function renderRefBlock(block) {
    if (!block) return '';

    const title = block.title
      ? `<div class="ref-title">${escapeHtml(block.title)}</div>`
      : '';

    switch (block.type) {
      case 'cards':
        return `<section class="ref-section">${title}
          <div class="ref-cards">
            ${block.items.map((item) => `
              <div class="ref-card">
                <span class="ref-card-small">${escapeHtml(item.small)}</span>
                <span class="ref-card-big">${escapeHtml(item.big)}</span>
              </div>
            `).join('')}
          </div>
        </section>`;

      case 'keyboard':
        return `<section class="ref-section">${title}
          ${renderKeyboard(block.title)}
        </section>`;

      case 'bits':
        return `<section class="ref-section">${title}
          <div class="bits-table">
            ${block.weights.map((weight, index) => `
              <div class="bit-cell">
                <span class="bit-weight">${weight}</span>
                <span class="bit-value">${block.example.bits[index]}</span>
              </div>
            `).join('')}
          </div>
          <div class="bits-example">
            <span class="bits-calc">${escapeHtml(block.example.calc)}</span>
            <span class="bits-arrow">→</span>
            <span class="bits-letter">${escapeHtml(block.example.letter)}</span>
          </div>
        </section>`;

      case 'chips':
        return `<section class="ref-section">${title}
          <div class="ref-chips">
            ${block.items.map((item) => `<span class="ref-chip">${escapeHtml(item)}</span>`).join('')}
          </div>
        </section>`;

      case 'steps':
        return `<section class="ref-section">${title}
          <ol class="ref-steps">
            ${block.items.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}
          </ol>
        </section>`;

      case 'note':
        return `<section class="ref-section">
          <p class="ref-note">${escapeHtml(block.text)}</p>
        </section>`;

      default:
        return '';
    }
  }

  /** Клавиатура ЙЦУКЕН в виде схемы: ряды со сдвигом, как у настоящей. */
  function renderKeyboard() {
    const rows = [
      { keys: KEYBOARD_ROWS[0], offset: 0 },
      { keys: KEYBOARD_ROWS[1], offset: 14 },
      { keys: KEYBOARD_ROWS[2], offset: 32 }
    ];

    const html = rows.map((row) => `
      <div class="kbd-row" style="padding-left:${row.offset}px">
        ${Array.from(row.keys).map((key) => `<span class="kbd-key">${escapeHtml(key)}</span>`).join('')}
      </div>
    `).join('');

    return `<div class="kbd-wrap">
      <div class="kbd-frame">${html}</div>
      <div class="kbd-caption">
        <span><b>Шифр:</b> сосед справа →</span>
        <span><b>Расшифровка:</b> ← сосед слева</span>
      </div>
    </div>`;
  }

  function buildCells(level, session) {
    const wrap = $('#answerCells');
    wrap.innerHTML = '';
    state.cells = [];

    for (let index = 0; index < level.length; index += 1) {
      const input = document.createElement('input');
      input.type = 'text';
      input.className = 'cell';
      input.maxLength = 1;
      input.autocomplete = 'off';
      input.spellcheck = false;
      input.inputMode = 'text';
      input.dataset.index = String(index);
      input.setAttribute('aria-label', `Буква ${index + 1} из ${level.length}`);
      input.value = (session.input && session.input[index]) || '';

      if (session.solved) {
        input.readOnly = true;
        input.classList.add('correct');
      }

      input.addEventListener('input', onCellInput);
      input.addEventListener('keydown', onCellKeyDown);
      input.addEventListener('paste', onCellPaste);
      input.addEventListener('focus', () => input.select());

      wrap.appendChild(input);
      state.cells.push(input);
    }
  }

  function focusCell(index) {
    if (!state.cells.length) return;
    const safeIndex = Math.max(0, Math.min(index, state.cells.length - 1));
    const cell = state.cells[safeIndex];
    if (!cell) return;
    cell.focus({ preventScroll: true });
    cell.select();
  }

  function saveCurrentInput() {
    const session = state.sessions.get(state.levelIndex);
    if (!session || !state.cells.length) return;
    session.input = state.cells.map((cell) => cell.value);
  }

  function clearCellMarks() {
    state.cells.forEach((cell) => cell.classList.remove('correct', 'wrong', 'shake'));
  }

  function setFeedback(text, type = '') {
    const element = $('#feedback');
    element.textContent = text || '';
    element.className = `feedback${type ? ` ${type}` : ''}`;
  }

  function onCellInput(event) {
    const input = event.target;
    const index = Number(input.dataset.index);
    const session = state.sessions.get(state.levelIndex);
    if (!session || session.solved) return;

    const raw = input.value;
    input.value = '';
    const letters = sanitizeLetters(raw);

    if (!letters.length) {
      clearCellMarks();
      saveCurrentInput();
      return;
    }

    let position = index;
    letters.forEach((letter) => {
      if (position >= state.cells.length) return;
      state.cells[position].value = letter;
      position += 1;
    });

    clearCellMarks();
    saveCurrentInput();
    focusCell(Math.min(position, state.cells.length - 1));
  }

  function onCellKeyDown(event) {
    const input = event.target;
    const index = Number(input.dataset.index);
    const session = state.sessions.get(state.levelIndex);
    if (!session || session.solved) return;

    // Не мешаем системным сочетаниям (вставка, копирование и т. п.).
    if (event.ctrlKey || event.metaKey || event.altKey) return;

    if (event.key === 'Enter') {
      event.preventDefault();
      checkAnswer();
      return;
    }

    if (event.key === 'Backspace') {
      if (!input.value && index > 0) {
        event.preventDefault();
        state.cells[index - 1].value = '';
        clearCellMarks();
        saveCurrentInput();
        focusCell(index - 1);
      } else {
        // После стандартного удаления нужно снять пометки проверки.
        window.setTimeout(() => {
          clearCellMarks();
          saveCurrentInput();
        }, 0);
      }
      return;
    }

    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      focusCell(index - 1);
      return;
    }

    if (event.key === 'ArrowRight') {
      event.preventDefault();
      focusCell(index + 1);
      return;
    }

    if (event.key === 'Home') {
      event.preventDefault();
      focusCell(0);
      return;
    }

    if (event.key === 'End') {
      event.preventDefault();
      focusCell(state.cells.length - 1);
      return;
    }

    if (event.key === 'Delete') {
      event.preventDefault();
      input.value = '';
      clearCellMarks();
      saveCurrentInput();
      return;
    }

    if (event.key === ' ') {
      event.preventDefault();
      return;
    }

    if (event.key.length === 1) {
      const letters = sanitizeLetters(event.key);
      if (!letters.length) {
        event.preventDefault();
        setFeedback('Можно вводить только русские буквы.', 'warn');
        return;
      }

      event.preventDefault();
      state.cells[index].value = letters[0];
      clearCellMarks();
      saveCurrentInput();

      if (index < state.cells.length - 1) {
        focusCell(index + 1);
      }
    }
  }

  function onCellPaste(event) {
    event.preventDefault();
    const session = state.sessions.get(state.levelIndex);
    if (!session || session.solved) return;

    const clipboard = event.clipboardData || window.clipboardData;
    const text = clipboard ? clipboard.getData('text') : '';
    const letters = sanitizeLetters(text);

    if (!letters.length) {
      setFeedback('В буфере обмена нет русских букв.', 'warn');
      return;
    }

    const start = Number(event.target.dataset.index) || 0;
    let position = start;

    letters.forEach((letter) => {
      if (position >= state.cells.length) return;
      state.cells[position].value = letter;
      position += 1;
    });

    clearCellMarks();
    saveCurrentInput();
    focusCell(Math.min(position, state.cells.length - 1));
  }

  function resetInput() {
    const session = state.sessions.get(state.levelIndex);
    if (!session || session.solved) return;

    state.cells.forEach((cell) => {
      cell.value = '';
      cell.classList.remove('correct', 'wrong', 'shake');
    });

    saveCurrentInput();
    setFeedback('');
    focusCell(0);
  }

  function checkAnswer(options = {}) {
    const session = state.sessions.get(state.levelIndex);
    if (!session || session.solved) return;

    const level = LEVELS[state.levelIndex];
    const values = state.cells.map((cell) => cell.value);
    const emptyCount = values.filter((value) => !value).length;

    if (emptyCount > 0) {
      setFeedback(
        `Заполни все ячейки — осталось ${emptyCount} из ${level.length}.`,
        'error'
      );
      state.cells.forEach((cell, index) => {
        if (!values[index]) {
          cell.classList.add('shake');
          window.setTimeout(() => cell.classList.remove('shake'), 450);
        }
      });
      const firstEmpty = values.findIndex((value) => !value);
      if (firstEmpty >= 0) focusCell(firstEmpty);
      return;
    }

    let wrong = 0;
    let firstWrong = -1;

    values.forEach((value, index) => {
      const isCorrect = value === level.answer[index];
      state.cells[index].classList.toggle('correct', isCorrect);
      state.cells[index].classList.toggle('wrong', !isCorrect);
      if (!isCorrect) {
        wrong += 1;
        if (firstWrong === -1) firstWrong = index;
      }
    });

    if (wrong === 0) {
      solveLevel(session, level, options);
      return;
    }

    if (wrong === 1) {
      setFeedback('Почти! Не совпала ровно одна буква.', 'warn');
    } else if (wrong === level.length) {
      setFeedback('Пока ни одна буква не на месте. Попробуй ещё раз.', 'error');
    } else {
      setFeedback(
        `Не совпало ${wrong} из ${level.length}. На месте ${level.length - wrong}.`,
        'error'
      );
    }

    if (firstWrong >= 0) focusCell(firstWrong);
  }

  function solveLevel(session, level, options = {}) {
    const index = state.levelIndex;
    const elapsed = sessionElapsed(session);

    session.elapsedMs = elapsed;
    session.runningSince = null;
    session.solved = true;
    session.finalMs = elapsed;
    saveCurrentInput();
    stopBruteForce();

    const record = state.progress.levels[index];
    record.solved = true;

    const isNewBest = !record.bestMs || elapsed < record.bestMs;
    if (isNewBest) record.bestMs = elapsed;

    // Подсказки фиксируются в прогрессе в момент выдачи, но продублируем
    // на случай восстановления старой сессии.
    session.hints.forEach((hint) => {
      if (!record.hints.includes(hint)) record.hints.push(hint);
    });
    record.hints.sort((a, b) => a - b);

    saveProgress();

    state.cells.forEach((cell) => {
      cell.readOnly = true;
      cell.classList.remove('wrong');
      cell.classList.add('correct');
    });

    $('#btnCheck').disabled = true;
    $('#btnReset').disabled = true;
    $('#btnBrute').disabled = true;

    const nextButton = $('#btnNext');
    nextButton.disabled = false;
    nextButton.textContent = nextLabel(index);

    updateTimerDisplay(elapsed);
    renderHints(session);
    updateHintStatus();
    renderMiniMap();
    setFeedback('Верно! Шифр взломан.', 'success');

    showSuccess(index, elapsed, session.hints.length, record.bestMs, isNewBest, options);
    fireConfetti(level.theme === 'hard');
  }

  function showSuccess(index, elapsed, hintsCount, bestMs, isNewBest, options = {}) {
    const level = LEVELS[index];
    const isHard = level.theme === 'hard';

    $('#successEyebrow').textContent = `УРОВЕНЬ ${pad(index + 1)} / ${LEVEL_COUNT} ПРОЙДЕН`;
    $('#successTitle').textContent = options.viaBrute ? 'Взломано перебором!' : 'Верно!';
    $('#successWord').textContent = level.answer;
    $('#successTime').textContent = formatTime(elapsed);
    $('#successHints').textContent = String(hintsCount);
    $('#successBest').textContent = formatTime(bestMs);
    $('#successRecord').classList.toggle('hidden', !isNewBest);

    const card = $('.success-card');
    card.classList.toggle('success-card-hard', isHard);

    const nextButton = $('#btnSuccessNext');
    nextButton.textContent = nextLabel(index);
    nextButton.classList.toggle('btn-hard', isHard);

    $('#successOverlay').classList.remove('hidden');
    window.setTimeout(() => nextButton.focus({ preventScroll: true }), 60);
  }

  function hideSuccessOverlay() {
    const overlay = $('#successOverlay');
    if (overlay) overlay.classList.add('hidden');
  }

  function goNext() {
    hideSuccessOverlay();

    const mainSolved = getMainSolvedCount();
    const hardSolved = getHardSolvedCount();
    const next = state.levelIndex + 1;

    // Все уровни пройдены — финальный экран.
    if (mainSolved === MAIN_COUNT && hardSolved === LEVEL_COUNT - MAIN_COUNT) {
      showCompletion();
      return;
    }

    // Только что закрыт десятый уровень — объявляем хардкор.
    if (state.levelIndex === MAIN_COUNT - 1 && mainSolved === MAIN_COUNT && hardSolved === 0) {
      showCompletion();
      return;
    }

    // Следующий уровень уже открыт (включая первый уровень сложности).
    if (next < LEVEL_COUNT && getNodeStatus(next) !== 'locked') {
      enterLevel(next);
      return;
    }

    // Иначе — на карту: там видно, что осталось.
    openRoadmap('level');
  }

  function renderMiniMap() {
    const miniMap = $('#miniMap');
    if (!miniMap) return;

    const current = getCurrentLevelIndex();
    miniMap.innerHTML = '';

    LEVELS.forEach((level, index) => {
      const record = state.progress.levels[index];
      const dot = document.createElement('span');
      dot.className = 'mm-dot';

      if (index === MAIN_COUNT) {
        const sep = document.createElement('span');
        sep.className = 'mm-sep';
        sep.setAttribute('aria-hidden', 'true');
        miniMap.appendChild(sep);
      }

      if (level.theme === 'hard') dot.classList.add('hard');
      if (record.solved) dot.classList.add('solved');
      else if (index === current) dot.classList.add('current');
      if (record.hints.length) dot.classList.add('has-hint');
      dot.title = `Уровень ${index + 1}: ${level.title}`;
      miniMap.appendChild(dot);
    });
  }

  /* ========================= 6. ТАЙМЕР И ПОДСКАЗКИ ======================= */

  function updateTimerDisplay(elapsed) {
    const timerValue = $('#timerValue');
    const timerBox = $('#timerBox');
    if (!timerValue || !timerBox) return;

    timerValue.textContent = formatTime(elapsed);
    timerBox.classList.toggle('warn', elapsed >= 10 * 60 * 1000 && elapsed < HINT1_MS);
    timerBox.classList.toggle('danger', elapsed >= HINT1_MS);
  }

  function renderHints(session) {
    const list = $('#hintList');
    if (!list) return;
    list.innerHTML = '';

    if (!session || !session.hints.length) {
      const empty = document.createElement('p');
      empty.className = 'hint-empty';
      empty.textContent = session && session.solved
        ? 'Подсказки не понадобились — отличная работа.'
        : 'Пока подсказок нет. Если застрянешь, машина подскажет через 15 минут.';
      list.appendChild(empty);
      return;
    }

    session.hints.forEach((hint) => {
      const level = LEVELS[state.levelIndex];
      const text = hint === 15 ? level.hint15 : level.hint25;
      if (!text) return;

      const item = document.createElement('div');
      item.className = 'hint-item';
      item.innerHTML = `
        <div class="hint-label">ПОДСКАЗКА ${hint === 15 ? '1' : '2'} · ${hint}:00</div>
        <p>${escapeHtml(text)}</p>
      `;
      list.appendChild(item);
    });
  }

  function updateHintStatus() {
    const status = $('#hintStatus');
    const meter = $('#hintMeterFill');
    if (!status || !meter) return;

    const session = state.sessions.get(state.levelIndex);
    if (!session) {
      status.textContent = '';
      meter.style.width = '0%';
      return;
    }

    if (session.solved) {
      status.textContent = 'Уровень пройден — таймер остановлен.';
      meter.style.width = '100%';
      return;
    }

    const elapsed = sessionElapsed(session);

    if (!session.hints.includes(15)) {
      const remaining = Math.max(0, HINT1_MS - elapsed);
      status.textContent = `Подсказка откроется через ${formatTime(remaining)}.`;
      meter.style.width = `${Math.min(100, (elapsed / HINT1_MS) * 100)}%`;
      return;
    }

    if (!session.hints.includes(25) && LEVELS[state.levelIndex].hint25) {
      const remaining = Math.max(0, HINT2_MS - elapsed);
      status.textContent = `Вторая подсказка через ${formatTime(remaining)}.`;
      meter.style.width = `${Math.min(100, ((elapsed - HINT1_MS) / (HINT2_MS - HINT1_MS)) * 100)}%`;
      return;
    }

    status.textContent = 'Все подсказки получены.';
    meter.style.width = '100%';
  }

  function revealHint(which) {
    const session = state.sessions.get(state.levelIndex);
    if (!session || session.solved || session.hints.includes(which)) return;

    const level = LEVELS[state.levelIndex];
    const text = which === 15 ? level.hint15 : level.hint25;
    if (!text) return;

    session.hints.push(which);
    session.hints.sort((a, b) => a - b);

    const record = state.progress.levels[state.levelIndex];
    if (!record.hints.includes(which)) {
      record.hints.push(which);
      record.hints.sort((a, b) => a - b);
      saveProgress();
    }

    renderHints(session);
    updateHintStatus();
    renderMiniMap();

    toast(which === 15
      ? '⏱ 15 минут — открыта первая подсказка'
      : '💡 Открыта вторая подсказка');
  }

  function tick() {
    if (state.screen !== 'level') return;

    const session = state.sessions.get(state.levelIndex);
    if (!session || session.solved) return;

    const elapsed = sessionElapsed(session);
    updateTimerDisplay(elapsed);

    if (elapsed >= HINT1_MS && !session.hints.includes(15)) {
      revealHint(15);
    }
    if (elapsed >= HINT2_MS && !session.hints.includes(25)) {
      revealHint(25);
    }

    updateHintStatus();
  }

  /* ============================ 7. ЗАВЕРШЕНИЕ ============================ */

  function showCompletion() {
    const mainSolved = getMainSolvedCount();
    if (mainSolved < MAIN_COUNT) {
      toast(`Сначала пройди все ${MAIN_COUNT} уровней основной миссии.`);
      openRoadmap('start');
      return;
    }

    hideSuccessOverlay();
    hideNodePopover();
    stopBruteForce();
    pauseAllSessions();
    renderCompletion();
    showScreen('complete', { skipPause: true });
    fireConfetti(true);
  }

  function renderCompletion() {
    const mainSolved = getMainSolvedCount();
    const hardSolved = getHardSolvedCount();
    const allDone = mainSolved === MAIN_COUNT && hardSolved === LEVEL_COUNT - MAIN_COUNT;
    const hardTotal = getTotalBestMs(MAIN_COUNT, LEVEL_COUNT);
    const mainTotal = getTotalBestMs(0, MAIN_COUNT);
    const hints = getTotalHints();

    const title = $('#completeTitle');
    const eyebrow = $('#completeEyebrow');
    const lead = $('#completeLead');
    const hardButton = $('#btnHardcore');

    if (allDone) {
      eyebrow.textContent = 'АБСОЛЮТНЫЙ МАКСИМУМ';
      title.innerHTML = 'Все 15 уровней<br>пройдены';
      lead.textContent =
        'Пять шифров повышенной сложности позади. Финальный хэш так и остался ' +
        'необратимым — но ты всё равно его взломал.';
      hardButton.classList.add('hidden');
    } else {
      eyebrow.textContent = 'МИССИЯ ВЫПОЛНЕНА';
      title.innerHTML = 'Основная миссия<br>завершена';
      lead.textContent =
        'Десять шифров от Цезаря до протоколов взломаны. Но машина приготовила ' +
        'пять уровней повышенной сложности — с оранжевой полосой опасности.';
      hardButton.classList.remove('hidden');
      hardButton.textContent = '⚡ Повышенная сложность';
    }

    const statCards = [
      {
        label: 'Время основной миссии',
        value: formatTime(mainTotal),
        className: 'green'
      },
      {
        label: 'Время хардкора',
        value: hardSolved > 0 ? formatTime(hardTotal) : '—',
        className: 'orange'
      },
      { label: 'Подсказок получено', value: String(hints), className: '' }
    ];

    $('#completeStats').innerHTML = statCards.map((item) => `
      <div class="complete-stat">
        <span>${item.label}</span>
        <strong class="${item.className}">${item.value}</strong>
      </div>
    `).join('');

    const rowHtml = (from, to) => {
      let html = '';
      for (let index = from; index < to; index += 1) {
        const level = LEVELS[index];
        const record = state.progress.levels[index];
        const hintsMark = record.hints.length ? `💡 ${record.hints.length}` : '—';
        html += `
          <div class="complete-row${level.theme === 'hard' ? ' complete-row-hard' : ''}">
            <span class="cr-num">${pad(index + 1)}</span>
            <span class="cr-title">${escapeHtml(level.title)}</span>
            <span class="cr-time">${record.bestMs ? formatTime(record.bestMs) : '—'}</span>
            <span class="cr-hints">${hintsMark}</span>
          </div>
        `;
      }
      return html;
    };

    $('#completeRows').innerHTML = `
      ${rowHtml(0, MAIN_COUNT)}
      <div class="complete-row complete-divider">
        <span class="cr-num">⚡</span>
        <span class="cr-title">Повышенная сложность</span>
        <span class="cr-time"></span>
        <span class="cr-hints"></span>
      </div>
      ${rowHtml(MAIN_COUNT, LEVEL_COUNT)}
    `;
  }

  function resetProgress() {
    state.progress = createProgress();
    state.sessions.clear();
    state.roadmapReturn = 'start';
    stopBruteForce();
    document.body.classList.remove('hard-mode');
    saveProgress();
    renderStart();
  }

  function restartGame() {
    resetProgress();
    enterLevel(0);
  }

  /* ======================= 8. МОДАЛКИ, ТОСТЫ, КОНФЕТТИ =================== */

  function openConfirm({ title, text, ok, onOk }) {
    hideNodePopover();
    $('#confirmTitle').textContent = title;
    $('#confirmText').textContent = text;
    $('#btnConfirmOk').textContent = ok;
    state.confirmCallback = typeof onOk === 'function' ? onOk : null;
    $('#confirmOverlay').classList.remove('hidden');
    window.setTimeout(() => $('#btnConfirmOk').focus({ preventScroll: true }), 60);
  }

  function closeConfirm() {
    $('#confirmOverlay').classList.add('hidden');
    state.confirmCallback = null;
  }

  function onConfirmOk() {
    const callback = state.confirmCallback;
    closeConfirm();
    if (callback) callback();
  }

  function toast(message) {
    const element = $('#toast');
    element.textContent = message;
    element.classList.add('show');
    clearTimeout(state.toastTimer);
    state.toastTimer = window.setTimeout(() => {
      element.classList.remove('show');
    }, 2800);
  }

  function fireConfetti(hard = false) {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;

    const canvas = $('#confettiCanvas');
    const context = canvas.getContext('2d');
    if (!context) return;

    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const width = window.innerWidth;
    const height = window.innerHeight;

    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    canvas.style.width = `${width}px`;
    canvas.style.height = `${height}px`;
    context.setTransform(dpr, 0, 0, dpr, 0, 0);

    const colors = hard
      ? ['#ff9a3c', '#ffc46b', '#ff6a00', '#fff4e6', '#ffd7a8']
      : ['#57e389', '#5ad1ff', '#ffb454', '#f2fff9', '#ff6b6b'];
    const particles = [];

    for (let index = 0; index < 150; index += 1) {
      particles.push({
        x: width * (0.5 + (Math.random() - 0.5) * 0.6),
        y: height * 0.32 + Math.random() * 50,
        vx: (Math.random() - 0.5) * 10,
        vy: -Math.random() * 11 - 3,
        width: 4 + Math.random() * 7,
        height: 3 + Math.random() * 5,
        rotation: Math.random() * Math.PI,
        rotationSpeed: (Math.random() - 0.5) * 0.32,
        color: colors[Math.floor(Math.random() * colors.length)],
        life: 0,
        ttl: 130 + Math.random() * 90
      });
    }

    cancelAnimationFrame(state.confettiRaf);

    function frame() {
      context.clearRect(0, 0, width, height);
      let alive = false;

      particles.forEach((particle) => {
        particle.life += 1;
        if (particle.life > particle.ttl) return;

        alive = true;
        particle.vy += 0.27;
        particle.vx *= 0.995;
        particle.x += particle.vx;
        particle.y += particle.vy;
        particle.rotation += particle.rotationSpeed;

        context.save();
        context.translate(particle.x, particle.y);
        context.rotate(particle.rotation);
        context.globalAlpha = Math.max(0, 1 - particle.life / particle.ttl);
        context.fillStyle = particle.color;
        context.fillRect(
          -particle.width / 2,
          -particle.height / 2,
          particle.width,
          particle.height
        );
        context.restore();
      });

      if (alive) {
        state.confettiRaf = requestAnimationFrame(frame);
      } else {
        context.clearRect(0, 0, width, height);
        state.confettiRaf = 0;
      }
    }

    state.confettiRaf = requestAnimationFrame(frame);
  }

  /* -------------------- Атака по словарю (финальный уровень) ------------- */

  function stopBruteForce() {
    clearInterval(state.bruteTimer);
    state.bruteTimer = 0;
    state.bruteToken += 1;
  }

  function runBruteForce() {
    const index = state.levelIndex;
    const level = LEVELS[index];
    const session = state.sessions.get(index);
    if (!level || level.cipher !== 'hash' || !session || session.solved) return;

    const log = $('#bruteLog');
    const button = $('#btnBrute');
    const token = ++state.bruteToken;

    log.classList.remove('hidden');
    log.innerHTML = '';
    button.disabled = true;

    const addLine = (text, kind = '') => {
      const line = document.createElement('div');
      line.className = `brute-line${kind ? ` ${kind}` : ''}`;
      line.textContent = text;
      log.appendChild(line);
      log.scrollTop = log.scrollHeight;
    };

    let step = 0;
    const candidates = [...BRUTE_FILLERS, level.answer];

    addLine('> sha256(word) → сравниваю с хэшем уровня', 'dim');

    state.bruteTimer = window.setInterval(() => {
      if (token !== state.bruteToken) return;

      if (step >= candidates.length) {
        clearInterval(state.bruteTimer);
        state.bruteTimer = 0;
        addLine(`✓ ${level.answer} → ${level.encrypted.slice(0, 16)}… СОВПАЛО`, 'hit');
        addLine('> пароль найден, хэш взломан перебором', 'dim');

        window.setTimeout(() => {
          if (token !== state.bruteToken) return;
          state.cells.forEach((cell, position) => {
            cell.value = level.answer[position];
          });
          saveCurrentInput();
          checkAnswer({ viaBrute: true });
        }, 600);
        return;
      }

      const word = candidates[step];
      const isHit = step === candidates.length - 1;
      const digest = isHit
        ? level.encrypted.slice(0, 32)
        : pseudoHash(word);

      addLine(`${pad(step + 1)}. ${word.padEnd(10, ' ')} ${digest.slice(0, 16)}… ${isHit ? '✓' : '✗'}`,
        isHit ? 'hit' : 'miss');

      step += 1;
    }, 420);
  }

  /* ========================== 9. ИНИЦИАЛИЗАЦИЯ =========================== */

  function bindEvents() {
    $('#btnPlay').addEventListener('click', () => {
      if (getSolvedCount() === LEVEL_COUNT) {
        openConfirm({
          title: 'Начать заново?',
          text: 'Все уровни уже пройдены. Сбросить прогресс и пройти маршрут снова?',
          ok: 'Начать заново',
          onOk: restartGame
        });
        return;
      }
      enterLevel(getCurrentLevelIndex());
    });

    $('#btnRoadmapStart').addEventListener('click', () => openRoadmap('start'));
    $('#btnRoadmapBack').addEventListener('click', onRoadmapBack);
    $('#btnRoadmapContinue').addEventListener('click', () => {
      if (state.roadmapReturn === 'level' && state.sessions.has(state.levelIndex)) {
        onRoadmapBack();
        return;
      }
      if (getSolvedCount() === LEVEL_COUNT) {
        showCompletion();
        return;
      }
      enterLevel(getCurrentLevelIndex());
    });

    $('#btnLevelRoadmap').addEventListener('click', () => openRoadmap('level'));
    $('#miniMap').addEventListener('click', () => openRoadmap('level'));

    $('#btnRoadmapReset').addEventListener('click', () => {
      openConfirm({
        title: 'Сбросить прогресс?',
        text: 'Все уровни, лучшее время и подсказки будут удалены.',
        ok: 'Сбросить',
        onOk: () => {
          resetProgress();
          showScreen('start', { skipPause: true });
          toast('Прогресс сброшен.');
        }
      });
    });

    $('#btnCheck').addEventListener('click', () => checkAnswer());
    $('#btnReset').addEventListener('click', resetInput);
    $('#btnNext').addEventListener('click', goNext);
    $('#btnBrute').addEventListener('click', runBruteForce);

    $('#btnSuccessNext').addEventListener('click', goNext);
    $('#btnSuccessRoadmap').addEventListener('click', () => {
      hideSuccessOverlay();
      openRoadmap('level');
    });
    $('#btnSuccessClose').addEventListener('click', hideSuccessOverlay);

    $('#btnRestart').addEventListener('click', () => {
      openConfirm({
        title: 'Пройти заново?',
        text: 'Прогресс, лучшее время и подсказки будут сброшены.',
        ok: 'Начать заново',
        onOk: restartGame
      });
    });
    $('#btnCompleteRoadmap').addEventListener('click', () => openRoadmap('complete'));

    // Переход к уровням повышенной сложности с экрана завершения.
    $('#btnHardcore').addEventListener('click', () => {
      const hard = getHardCurrentIndex();
      if (hard === null) return;
      enterLevel(hard);
    });

    $('#btnConfirmOk').addEventListener('click', onConfirmOk);
    $('#btnConfirmCancel').addEventListener('click', closeConfirm);
    $('#confirmOverlay').addEventListener('click', (event) => {
      if (event.target === event.currentTarget) closeConfirm();
    });

    $('#btnPopClose').addEventListener('click', hideNodePopover);
    $('#popAction').addEventListener('click', onPopoverAction);

    const popover = $('#nodePopover');
    popover.addEventListener('mouseenter', () => {
      state.popoverHovered = true;
      clearTimeout(state.popoverHideTimer);
    });
    popover.addEventListener('mouseleave', () => {
      state.popoverHovered = false;
      schedulePopoverHide();
    });

    $('#successOverlay').addEventListener('click', (event) => {
      if (event.target === event.currentTarget) hideSuccessOverlay();
    });

    document.addEventListener('click', (event) => {
      if (event.target.closest('#nodePopover') || event.target.closest('.node')) return;
      hideNodePopover();
    });

    document.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape') return;

      if (!$('#confirmOverlay').classList.contains('hidden')) {
        closeConfirm();
      } else if (!$('#successOverlay').classList.contains('hidden')) {
        hideSuccessOverlay();
      } else {
        hideNodePopover();
      }
    });

    window.addEventListener('resize', debounce(() => {
      hideNodePopover();
      if (state.screen === 'roadmap') {
        drawRoute($('#roadmapMap'));
        drawRoute($('#roadmapMapHard'));
      }
    }, 120));

    if ('ResizeObserver' in window) {
      const observer = new ResizeObserver(() => {
        if (state.screen !== 'roadmap') return;
        drawRoute($('#roadmapMap'));
        drawRoute($('#roadmapMapHard'));
      });
      [$('#roadmapMap'), $('#roadmapMapHard')].forEach((map) => {
        if (map) observer.observe(map);
      });
    }
  }

  function init() {
    state.progress = loadProgress();
    bindEvents();
    renderStart();
    showScreen('start', { skipPause: true });
    state.tickerId = window.setInterval(tick, 500);
  }

  document.addEventListener('DOMContentLoaded', init);
})();
