import type { WebviewFragment } from '../../input/composition';

/**
 * History-row run-status rendering.
 *
 * The Host projects exactly one status per conversation; this fragment only turns
 * that projection into a marker on the row. It never decides order, selection or
 * capability — the marker is a hint placed beside the favourite star, and the
 * colour mapping is the contract the list relies on: red = failed, orange
 * (breathing, with a halo) = running, green = completed.
 *
 * The same projection also decides what the row's time cell means: a row that
 * records a run shows that run's length alone (the usage panel's "本次时间", named
 * in the tooltip rather than spelled out in the cell) while an idle row keeps the
 * date it has always shown. A running row's time breathes together with its
 * marker, so one glance says "still working".
 *
 * It is a separate fragment because the list fragment owns layout, while "what a
 * status looks like" is a rendering concern of its own that must stay out of the
 * ordering rules.
 */
export const conversationsSessionStatusFragment: WebviewFragment = {
  id: 'conversations.session-status',
  source: `
    /**
     * Creation timestamp with the same total order the Host uses. Two orders are
     * available, and the order switch owns the choice in this Webview's memory:
     * creation (the default, the record of what the user started) and the last
     * moment a round finished. Browsing, streaming, saving or favouriting a
     * conversation must never move a row under either key. The single exception
     * is the user's 'move to top' click, which outranks both in the current list
     * only — it writes no session header, so a reload restores creation order.
     */
    function getSessionCreatedTimestamp(session) {
      var timestamp = Date.parse(session.createdAt || session.updatedAt || '');
      if (Number.isFinite(timestamp)) return timestamp;
      return getSessionTimestamp(session);
    }

    /** Where the user put this row with 'move to top'. Rows the user never moved
     * are absent from the list and rank last, so the active order still decides
     * for them. */
    function sessionTopRank(sessionId) {
      var rank = sessionMovedToTopIds.indexOf(String(sessionId || ''));
      return rank < 0 ? Number.MAX_SAFE_INTEGER : rank;
    }

    function compareSessionsByCreation(a, b) {
      var byRank = sessionTopRank(a.id) - sessionTopRank(b.id);
      if (byRank) return byRank;
      var delta = getSessionCreatedTimestamp(b) - getSessionCreatedTimestamp(a);
      if (delta) return delta;
      var leftId = String(a.id || '');
      var rightId = String(b.id || '');
      return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
    }

    /** The Host's resting point for a row: its last accepted send or its last
     * fully finished run. A row without the field sorts as 0, so it lands after
     * every dated row instead of pretending to be recent. */
    function getSessionLastCompletedTimestamp(session) {
      var timestamp = Date.parse(session.lastCompletedAt || '');
      return Number.isFinite(timestamp) ? timestamp : 0;
    }

    /** Same rank rule as the creation order, then the resting point newest first.
     * The id still breaks ties, so equal timestamps never depend on the order the
     * engine's sort happened to keep. */
    function compareSessionsByLastCompleted(a, b) {
      var byRank = sessionTopRank(a.id) - sessionTopRank(b.id);
      if (byRank) return byRank;
      var delta = getSessionLastCompletedTimestamp(b) - getSessionLastCompletedTimestamp(a);
      if (delta) return delta;
      var leftId = String(a.id || '');
      var rightId = String(b.id || '');
      return leftId < rightId ? -1 : leftId > rightId ? 1 : 0;
    }

    /** One tooltip that explains both why the row sits where it does and when it
     * was last touched. A row that records a run leads with the run's length, the
     * same number its time cell shows. */
    function formatSessionActivityTitle(session) {
      var parts = [];
      var created = formatSessionTime(session.createdAt);
      var lastActive = formatSessionTime(session.updatedAt);
      if (created) parts.push(t('sessionCreatedAt', { time: created }));
      if (lastActive) parts.push(t('sessionLastActiveAt', { time: lastActive }));
      var elapsed = formatSessionRunElapsed(sessionRunCurrentMs(sessionRunStatusEntry(session.id)));
      if (elapsed && sessionRunStatusKind(sessionRunStatusEntry(session.id)) !== 'idle') {
        parts.unshift(t('sessionRunCurrentTime') + ' ' + elapsed);
      }
      return parts.join(' · ');
    }

    /** The run's measured duration, in the usage panel's own clock format, so the
     * two surfaces can never disagree about what "本次时间" looks like. */
    function formatSessionRunElapsed(value) {
      if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return '';
      var totalSeconds = Math.floor(value / 1000);
      var days = Math.floor(totalSeconds / 86400);
      var clock = [Math.floor(totalSeconds / 3600) % 24, Math.floor(totalSeconds / 60) % 60, totalSeconds % 60]
        .map(function(part) { return String(part).padStart(2, '0'); }).join(':');
      return days ? t(days === 1 ? 'usageDurationDay' : 'usageDurationDays', { days: days }) + ' ' + clock : clock;
    }

    function sessionRunCurrentMs(entry) {
      var value = entry && entry.currentMs;
      return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined;
    }

    /** What the row's time cell says, and whether it breathes with the marker.
     *
     * Idle is the one state that asks for a date: nothing is running, so "when was
     * this last touched" is the useful fact. Every state that records a run shows
     * the run's length alone — the cell is a clock, and the tooltip is what names
     * it "本次时间". A legacy row with no measured duration keeps the date rather
     * than an empty cell; its next save records the value. */
    function sessionRunTimeView(session) {
      var date = formatSessionTime(session.updatedAt || session.createdAt);
      var kind = sessionRunStatusKind(sessionRunStatusEntry(session.id));
      if (kind === 'idle') return { text: date, live: false };
      var elapsed = formatSessionRunElapsed(sessionRunCurrentMs(sessionRunStatusEntry(session.id)));
      // The clock alone: "本次时间" is the tooltip's word for it, not row text.
      return elapsed
        ? { text: elapsed, live: kind === 'running' }
        : { text: date, live: false };
    }

    /** Patch one time cell in place. The class is only written when it changes, so
     * a per-second refresh never restarts the breathing animation mid-phase. */
    function applySessionRunTimeNode(node, session) {
      var view = sessionRunTimeView(session);
      if (node.textContent !== view.text) node.textContent = view.text;
      var className = 'session-menu-item-time' + (view.live ? ' is-live' : '');
      if (node.className !== className) node.className = className;
      node.dataset.sessionTimeId = session.id;
      return node;
    }

    function sessionRunStatusEntry(sessionId) {
      var statuses = state.sessionRunStatuses;
      if (!statuses || typeof statuses !== 'object') return null;
      var entry = statuses[sessionId];
      return entry && typeof entry.kind === 'string' ? entry : null;
    }

    /** Unknown and missing kinds both mean "no run recorded", never a guess. */
    function sessionRunStatusKind(entry) {
      var kind = entry && entry.kind ? entry.kind : '';
      return ['running', 'waiting', 'failed', 'stopped', 'completed'].indexOf(kind) >= 0 ? kind : 'idle';
    }

    /** A row has a run when the Host projected a conclusion for it. An unprojected
     * or unknown kind is the hollow idle ring, so it must not claim a run. */
    function sessionHasRun(sessionId) {
      return sessionRunStatusKind(sessionRunStatusEntry(sessionId)) !== 'idle';
    }

    function sessionRunStatusLabel(kind) {
      if (kind === 'running') return t('sessionStatusRunning');
      if (kind === 'waiting') return t('sessionStatusWaiting');
      if (kind === 'failed') return t('sessionStatusFailed');
      if (kind === 'stopped') return t('sessionStatusStopped');
      if (kind === 'completed') return t('sessionStatusCompleted');
      return t('sessionStatusIdle');
    }

    function applyRunStatusBadge(badge, entry) {
      var kind = sessionRunStatusKind(entry);
      var label = sessionRunStatusLabel(kind);
      var detail = entry && typeof entry.detail === 'string' ? entry.detail.trim() : '';
      var text = detail ? label + ': ' + detail : label;
      badge.className = 'session-status-badge is-' + kind;
      badge.title = text;
      badge.setAttribute('aria-label', text);
      badge.setAttribute('role', 'img');
      return badge;
    }

    /** Always returns a marker, so the row grid keeps its status column even for
     * a conversation the Host has no observation for. */
    function renderRunStatusBadge(sessionId) {
      var badge = document.createElement('span');
      badge.dataset.sessionStatusId = sessionId;
      return applyRunStatusBadge(badge, sessionRunStatusEntry(sessionId));
    }

    /** Only a live run or a session waiting for the user needs a confirmation. */
    function sessionRunStopsLiveWork(sessionId) {
      var kind = sessionRunStatusKind(sessionRunStatusEntry(sessionId));
      return kind === 'running' || kind === 'waiting';
    }

    /** Hollow square: leave a finished run. Solid square: stop a live one first. */
    function applyRunStopButton(button, sessionId) {
      var live = sessionRunStopsLiveWork(sessionId);
      var label = live ? t('sessionRunDismissActive') : t('sessionRunDismissIdle');
      var hint = live ? t('sessionRunDismissActiveHint') : t('sessionRunDismissIdleHint');
      button.dataset.runStopShape = live ? 'solid' : 'hollow';
      button.setAttribute('aria-label', label);
      button.title = hint ? label + ': ' + hint : label;
      button.innerHTML = live
        ? '<svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><rect x="2.5" y="2.5" width="11" height="11" rx="1.5" fill="currentColor"/></svg>'
        : '<svg width="12" height="12" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><rect x="2.5" y="2.5" width="11" height="11" rx="1.5" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
      return button;
    }

    /** A row with no run keeps the stop column as an inert spacer: no action,
     * nothing focusable, and the row grid never shifts when a status arrives. */
    function renderSessionRunStopButton(sessionId) {
      if (!sessionHasRun(sessionId)) {
        var spacer = document.createElement('span');
        spacer.className = 'session-menu-run-stop is-empty';
        spacer.setAttribute('aria-hidden', 'true');
        spacer.dataset.sessionStopId = sessionId;
        return spacer;
      }
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'session-menu-run-stop';
      button.dataset.sessionAction = 'dismissSessionRun';
      button.dataset.sessionId = sessionId;
      button.dataset.sessionStopId = sessionId;
      return applyRunStopButton(button, sessionId);
    }

    /** Patch the markers in place: a live status change must never rebuild the
     * panel and steal the caret out of a rename input. */
    function syncSessionStatusBadges(sessions) {
      if (!sessionMenu || !sessionMenuOpen) return;
      for (var i = 0; i < sessions.length; i++) {
        var sessionId = sessions[i].id;
        var badge = sessionMenu.querySelector('[data-session-status-id="' + cssEscape(sessionId) + '"]');
        if (badge instanceof HTMLElement) applyRunStatusBadge(badge, sessionRunStatusEntry(sessionId));
        // The time cell is part of the same live band: its seconds advance while a
        // run works, and a running row breathes together with the marker above.
        var timeNode = sessionMenu.querySelector('[data-session-time-id="' + cssEscape(sessionId) + '"]');
        if (timeNode instanceof HTMLElement) applySessionRunTimeNode(timeNode, sessions[i]);
        // The stop square is part of the same live surface: patch its shape and
        // labels instead of rebuilding the row under an open rename input. Idle
        // rows carry a spacer, so the button selector deliberately misses them.
        var stopButton = sessionMenu.querySelector('button[data-session-stop-id="' + cssEscape(sessionId) + '"]');
        if (stopButton instanceof HTMLElement) applyRunStopButton(stopButton, sessionId);
      }
    }`.slice(1)
};