/* 神降计划 · PVP 等待对局全局悬浮条
 *
 * - 20 分钟等待截止时间以服务端 wait_deadline 为准
 * - 离开等待页后仍在所有页面显示
 * - 点击返回对应对局；超时仅创建者收到销毁弹窗
 */
(function (global) {
  "use strict";

  const STORE_KEY = "sdj_pvp_waiting_v1";
  const NOTIFY_KEY = "sdj_pvp_waiting_notified_v1";
  const LOBBY_KEY = "sdj_pvp_lobby_v1";
  const WAIT_MS = 20 * 60 * 1000;

  let state = null;
  let session = null;
  let bar = null;
  let tickTimer = null;
  let refreshTimer = null;
  let expiring = false;
  let recovering = false;
  let lastRefreshAt = 0;

  function readJSON(key, fallback) {
    try {
      const raw = JSON.parse(localStorage.getItem(key) || "null");
      return raw == null ? fallback : raw;
    } catch (e) { return fallback; }
  }
  function writeJSON(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* ignore */ }
  }
  function removeKey(key) {
    try { localStorage.removeItem(key); } catch (e) { /* ignore */ }
  }
  function loadState() {
    const s = readJSON(STORE_KEY, null);
    return s && s.matchId && s.username ? s : null;
  }
  function saveState(next) {
    state = next;
    if (next) writeJSON(STORE_KEY, next);
    else removeKey(STORE_KEY);
  }
  function usernameOf(sess) {
    return sess && (sess.username || sess.displayName) || "";
  }
  function isCreatorOf(m, name) {
    return !!(m && m.creator && m.creator.username === name);
  }
  function timeLeft() {
    if (!state || !state.waitDeadline) return 0;
    const now = Date.now() + (Number(state.serverOffset) || 0);
    return Math.max(0, Number(state.waitDeadline) - now);
  }
  function fmtLeft(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const mm = String(Math.floor(total / 60)).padStart(2, "0");
    const ss = String(total % 60).padStart(2, "0");
    return mm + ":" + ss;
  }
  function barText() {
    return state && state.isCreator
      ? "您创建的对局正在等待中...点击此处可回到对局页面"
      : "您加入的对局正在等待中...点击此处可回到对局页面";
  }

  // 等待条自带对局快照：本地大厅被清理或云端暂不可用时，点击仍能恢复等待页
  function ensureLobbySnapshot() {
    if (!state || !state.match || state.match.id !== state.matchId) return false;
    const data = readJSON(LOBBY_KEY, {});
    const matches = data && data.matches && typeof data.matches === "object" ? data.matches : {};
    if (matches[state.matchId]) return true;
    matches[state.matchId] = state.match;
    writeJSON(LOBBY_KEY, { matches: matches });
    return true;
  }

  function ensureBar() {
    if (!bar) {
      bar = document.createElement("div");
      bar.id = "sdjPvpWaitingBar";
      bar.className = "sdj-pvp-waiting-bar";
      bar.setAttribute("role", "status");
      bar.innerHTML = '<span class="sdj-pvp-wait-dot"></span>' +
        '<span class="sdj-pvp-wait-text"></span>' +
        '<span class="sdj-pvp-wait-time"></span>' +
        '<span class="sdj-pvp-wait-arrow">→</span>';
      bar.addEventListener("click", openMatch);
      document.body.appendChild(bar);
    }
    bar.querySelector(".sdj-pvp-wait-text").textContent = barText();
    bar.querySelector(".sdj-pvp-wait-time").textContent = fmtLeft(timeLeft());
    bar.classList.add("show");
    document.body.classList.add("sdj-pvp-waiting-open");
    return bar;
  }
  function hideBar() {
    if (bar) bar.classList.remove("show");
    document.body.classList.remove("sdj-pvp-waiting-open");
  }
  function openMatch() {
    if (!state) return;
    const id = state.matchId;
    const T = global.SDJPvpTraining;
    const onTraining = location.hash.indexOf("#/training-pvp") === 0;
    ensureLobbySnapshot();
    if (onTraining && T) {
      // 已在训练场：直接打开；本地大厅没有该对局时由 openMatchDeep 回退云端读取
      if (typeof T.openMatchDeep === "function") {
        T.openMatchDeep(id);
      } else if (typeof T.openMatch === "function") {
        T.openMatch(id);
      }
      return;
    }
    // 其他页面：交给路由跳转，训练场初始化时消费 sdj_pvp_open_match_v1
    writeJSON("sdj_pvp_open_match_v1", { id: id, at: Date.now() });
    location.hash = "#/training-pvp";
  }

  function markNotified(matchId) {
    const list = readJSON(NOTIFY_KEY, []);
    if (!Array.isArray(list)) return [];
    if (list.indexOf(matchId) < 0) {
      list.push(matchId);
      writeJSON(NOTIFY_KEY, list.slice(-50));
    }
    return list;
  }
  function wasNotified(matchId) {
    const list = readJSON(NOTIFY_KEY, []);
    return Array.isArray(list) && list.indexOf(matchId) >= 0;
  }
  function notifyCreator(matchId, creator) {
    const isCreator = creator == null ? !!(state && state.isCreator) : !!creator;
    if (!isCreator || wasNotified(matchId)) return;
    markNotified(matchId);
    const overlay = document.createElement("div");
    overlay.className = "sdj-pvp-timeout-overlay";
    overlay.innerHTML = '<div class="sdj-pvp-timeout-box">' +
      '<div class="sdj-pvp-timeout-title">对局已自动销毁</div>' +
      '<p>您创建的对局超20分钟未开始，已自动销毁。</p>' +
      '<button type="button">知道了</button></div>';
    overlay.addEventListener("click", function (e) {
      if (e.target === overlay || e.target.tagName === "BUTTON") overlay.remove();
    });
    document.body.appendChild(overlay);
  }

  function localMatch() {
    if (!state) return null;
    const data = readJSON(LOBBY_KEY, {});
    return data && data.matches ? data.matches[state.matchId] || null : null;
  }
  function removeLocalMatch() {
    const data = readJSON(LOBBY_KEY, null);
    if (!data || !data.matches) return;
    delete data.matches[state.matchId];
    writeJSON(LOBBY_KEY, data);
  }

  function adopt(m, serverNow) {
    if (!m) return false;
    const name = usernameOf(session);
    const creator = isCreatorOf(m, name);
    const inTeam = ["A", "B"].some(function (team) {
      return (m.teams && m.teams[team] || []).some(function (p) { return p.username === name; });
    });
    if (!creator && !inTeam) return false;
    const waitDeadline = Number(m.waitDeadline) ||
      (m.createdAt ? Number(m.createdAt) + WAIT_MS : 0);
    saveState({
      matchId: m.id,
      matchName: m.name || "对局",
      username: name,
      isCreator: creator,
      waitDeadline: waitDeadline,
      serverOffset: serverNow
        ? (new Date(serverNow).getTime() - Date.now())
        : (Number(m.serverOffset) || 0),
      match: m,
      updatedAt: Date.now()
    });
    ensureBar();
    return true;
  }

  async function refresh() {
    if (!state) return;
    lastRefreshAt = Date.now();
    const AUTH = global.SDJPvpAuthority;
    if (AUTH && AUTH.available && AUTH.get) {
      const ok = await AUTH.available();
      if (ok) {
        const r = await AUTH.get(state.matchId);
        if (!r.ok) { clear(); return; }
        const m = AUTH.toLocal ? AUTH.toLocal(r.match, null) : r.match;
        if (!m) { clear(); return; }
        if (m.status !== "waiting") {
          const reason = m.cancelledReason || (m.publicState && m.publicState.reason) || "";
          const wasCreator = state.isCreator;
          const id = state.matchId;
          if (wasCreator && reason === "waiting_timeout") notifyCreator(id, true);
          clear();
          return;
        }
        adopt(m, r.serverNow);
        return;
      }
    }
    const local = localMatch();
    if (!local) { clear(); return; }
    if (local.status !== "waiting") {
      const reason = local.cancelledReason || (local.publicState && local.publicState.reason) || "";
      const wasCreator = state.isCreator;
      const id = state.matchId;
      if (wasCreator && reason === "waiting_timeout") notifyCreator(id, true);
      clear();
      return;
    }
    adopt(local, null);
  }

  async function expire() {
    if (expiring || !state) return;
    expiring = true;
    const id = state.matchId;
    const wasCreator = state.isCreator;
    const AUTH = global.SDJPvpAuthority;
    try {
      if (AUTH && AUTH.available && typeof AUTH.expireWaiting === "function") {
        const ok = await AUTH.available();
        if (ok) {
          await AUTH.expireWaiting();
          const r = await AUTH.get(id);
          if (r.ok) {
            const m = AUTH.toLocal ? AUTH.toLocal(r.match, null) : r.match;
            if (m && m.status === "waiting") {
              // 服务端仍认为未到时间（时钟偏差），按服务端截止时间重新同步
              adopt(m, r.serverNow);
              return;
            }
            const reason = m && (m.cancelledReason || (m.publicState && m.publicState.reason)) || "";
            if (wasCreator && reason === "waiting_timeout") notifyCreator(id, true);
            clear();
            return;
          }
        }
      }
      const local = localMatch();
      if (local && local.status === "waiting") {
        const deadline = Number(local.waitDeadline) || (Number(local.createdAt) + WAIT_MS);
        if (Date.now() < deadline) {
          saveState(Object.assign({}, state, { waitDeadline: deadline }));
          ensureBar();
          return;
        }
        local.status = "cancelled";
        local.phase = "done";
        local.cancelledReason = "waiting_timeout";
        local.publicState = Object.assign({}, local.publicState || {}, { reason: "waiting_timeout" });
        const data = readJSON(LOBBY_KEY, {});
        if (data && data.matches) {
          data.matches[local.id] = local;
          writeJSON(LOBBY_KEY, data);
        }
      }
      if (wasCreator) notifyCreator(id, true);
      clear();
    } finally {
      expiring = false;
    }
  }

  function tick() {
    if (!state) return;
    const left = timeLeft();
    if (bar) bar.querySelector(".sdj-pvp-wait-time").textContent = fmtLeft(left);
    if (left <= 0) {
      expire();
      return;
    }
    // 每 5 秒与服务端对齐一次；页面重新可见时立即对齐
    if (Date.now() - lastRefreshAt > 5000) refresh();
  }

  function start(sess) {
    session = sess || null;
    const name = usernameOf(session);
    if (!name) { stop(); return; }
    if (!state) {
      state = loadState();
      if (!state || state.username !== name) {
        if (state && state.username !== name) saveState(null);
        hideBar();
        recover(name);
        return;
      }
    }
    if (state.username !== name) { stop(); return; }
    ensureBar();
    if (!tickTimer) tickTimer = setInterval(tick, 1000);
    if (!refreshTimer) refreshTimer = setInterval(refresh, 15000);
    refresh();
  }

  function track(match, sess, forceCreator) {
    session = sess || session;
    if (!match || !match.id) return;
    const name = usernameOf(session);
    if (!name) return;
    const creator = forceCreator == null ? isCreatorOf(match, name) : !!forceCreator;
    const inTeam = ["A", "B"].some(function (team) {
      return (match.teams && match.teams[team] || []).some(function (p) { return p.username === name; });
    });
    if (!creator && !inTeam) return;
    const waitDeadline = Number(match.waitDeadline) ||
      (match.createdAt ? Number(match.createdAt) + WAIT_MS : Date.now() + WAIT_MS);
    saveState({
      matchId: match.id,
      matchName: match.name || "对局",
      username: name,
      isCreator: creator,
      waitDeadline: waitDeadline,
      serverOffset: Number(match.serverOffset) || 0,
      match: match,
      updatedAt: Date.now()
    });
    ensureBar();
    if (!tickTimer) tickTimer = setInterval(tick, 1000);
    if (!refreshTimer) refreshTimer = setInterval(refresh, 15000);
    refresh();
  }

  function clear() {
    saveState(null);
    hideBar();
  }

  function stop() {
    clear();
    session = null;
    if (tickTimer) { clearInterval(tickTimer); tickTimer = null; }
    if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
    if (bar) { bar.remove(); bar = null; }
  }

  // 没有本地等待状态时，从本地大厅/云端恢复：
  // 旧版本创建的对局没有等待条状态，也必须在 20 分钟后销毁。
  function recover(name) {
    if (recovering) return;
    recovering = true;
    const data = readJSON(LOBBY_KEY, {});
    const matches = data && data.matches ? data.matches : {};
    let active = null;
    let changed = false;
    Object.keys(matches).forEach(function (id) {
      const m = matches[id];
      if (!m || m.status !== "waiting") return;
      const creator = isCreatorOf(m, name);
      const member = ["A", "B"].some(function (team) {
        return (m.teams && m.teams[team] || []).some(function (p) { return p.username === name; });
      });
      if (!creator && !member) return;
      const deadline = Number(m.waitDeadline) || (Number(m.createdAt) + WAIT_MS);
      if (Date.now() > deadline) {
        m.status = "cancelled";
        m.phase = "done";
        m.cancelledReason = "waiting_timeout";
        m.publicState = Object.assign({}, m.publicState || {}, { reason: "waiting_timeout" });
        changed = true;
        if (creator) notifyCreator(m.id, true);
      } else if (!active) {
        active = m;
      }
    });
    if (changed) writeJSON(LOBBY_KEY, data);
    if (active) {
      track(active, session);
      recovering = false;
      return;
    }
    const AUTH = global.SDJPvpAuthority;
    if (AUTH && AUTH.available && AUTH.list) {
      AUTH.available().then(function (ok) {
        if (!ok) { recovering = false; return; }
        return AUTH.list(null).then(function (r) {
          recovering = false;
          if (!r.ok) return;
          const hit = (r.data || []).find(function (server) {
            if (server.status !== "waiting") return false;
            if (server.creator === name) return true;
            return ["A", "B"].some(function (team) {
              return (server.teams && server.teams[team] || []).some(function (p) { return p.username === name; });
            });
          });
          if (hit) {
            const m = AUTH.toLocal ? AUTH.toLocal(hit, matches[hit.id] || null) : hit;
            if (!m) return;
            // 把云端恢复出的对局写回本地大厅，保证点击等待条能直接在训练场打开
            const lobby = readJSON(LOBBY_KEY, {});
            lobby.matches = lobby.matches && typeof lobby.matches === "object" ? lobby.matches : {};
            lobby.matches[m.id] = m;
            writeJSON(LOBBY_KEY, lobby);
            track(m, session);
          }
        });
      }).catch(function () { recovering = false; });
    } else {
      recovering = false;
    }
  }

  function activeMatchId() {
    return state && state.matchId || "";
  }

  global.SDJPvpWaitingBar = {
    start: start,
    track: track,
    clear: clear,
    stop: stop,
    refresh: refresh,
    expire: expire,
    activeMatchId: activeMatchId,
    timeLeft: timeLeft,
    _state: function () { return state ? Object.assign({}, state) : null; }
  };
})(window);
