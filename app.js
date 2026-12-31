(function () {
  const LS_STATE = 'jlist_mobile_state_v2';
  const LS_SYNC = 'jlist_mobile_sync_cfg_v1';
  const STICKY_COLORS = ['#fef5cf', '#fde4ec', '#e0f3fc', '#efe7fb'];

  const pad = (n) => String(n).padStart(2, '0');
  const toDateKey = (d = new Date()) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  const uid = (p) => `${p}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const diffDays = (a, b) => {
    if (!a || !b) return 9999;
    const [ay, am, ad] = a.split('-').map(Number);
    const [by, bm, bd] = b.split('-').map(Number);
    return Math.round((new Date(ay, am - 1, ad) - new Date(by, bm - 1, bd)) / 86400000);
  };

  function defaultState() {
    const now = new Date().toISOString();
    return {
      schemaVersion: 2,
      updatedAt: now,
      settings: {
        appearance: { accentColor: '#38b2a6', selectionColor: '#faedf0' },
        avatar: { type: 'text', text: '锦', bgColor: '#f7dae2', textColor: '#9b4458', imageDataUrl: '' },
        modules: { quadrant: true, interviews: true, reports: true },
        sound: { completeSound: 'ding', volume: 0.75 }
      },
      lists: [
        { id: 'work', name: '工作任务', kind: 'todo', includeInReport: true, color: '#8f6b58', order: 0 },
        { id: 'memo', name: '备忘录', kind: 'memo', includeInReport: false, color: '#9c7ec4', order: 1 }
      ],
      sections: [
        { id: 'sec_current', listId: 'work', name: '当月工作', order: 0, collapsed: false },
        { id: 'sec_future', listId: 'work', name: '次月及以后', order: 1, collapsed: false },
        { id: 'sec_monthly', listId: 'work', name: '每月重复性工作', order: 2, collapsed: false }
      ],
      tasks: [],
      memos: [],
      events: [],
      interviews: [],
      notifiedKeys: {}
    };
  }

  function loadLocalState() {
    try {
      const raw = JSON.parse(localStorage.getItem(LS_STATE) || 'null');
      return raw && raw.lists ? raw : defaultState();
    } catch { return defaultState(); }
  }

  function loadSyncCfg() {
    try {
      return JSON.parse(localStorage.getItem(LS_SYNC) || 'null') || { endpoint: '', token: '' };
    } catch { return { endpoint: '', token: '' }; }
  }

  function parsePairingText(raw) {
    const str = String(raw || '').trim();
    if (!str) return null;
    const idx = str.indexOf('#sync=');
    const tokenPart = idx >= 0 ? str.slice(idx + 6).trim() : str;
    try {
      const b64 = tokenPart.replace(/-/g, '+').replace(/_/g, '/');
      const padded = b64 + '='.repeat((4 - (b64.length % 4)) % 4);
      const json = decodeURIComponent(escape(atob(padded)));
      const cfg = JSON.parse(json);
      if (cfg && cfg.endpoint && cfg.token) {
        return { endpoint: String(cfg.endpoint).trim(), token: String(cfg.token).trim() };
      }
    } catch {}
    return null;
  }

  // Support 1-scan URL hash pairing: #sync=<base64url json>
  function consumeHashPairing() {
    const h = window.location.hash || '';
    if (!h.startsWith('#sync=')) return false;
    const parsed = parsePairingText(h);
    if (parsed) {
      localStorage.setItem(LS_SYNC, JSON.stringify(parsed));
      history.replaceState(null, '', window.location.pathname + window.location.search);
      return true;
    }
    return false;
  }

  // Item-level merge matching src/sync.cjs
  const parseTs = (iso) => { const t = Date.parse(iso || ''); return Number.isNaN(t) ? 0 : t; };
  function mergeById(a = [], b = []) {
    const map = new Map();
    const order = [];
    for (const x of a) { if (x?.id) { map.set(x.id, x); order.push(x.id); } }
    for (const x of b) {
      if (!x?.id) continue;
      if (!map.has(x.id)) { map.set(x.id, x); order.push(x.id); }
      else {
        const cur = map.get(x.id);
        const tc = parseTs(cur.updatedAt), tx = parseTs(x.updatedAt);
        if (tx > tc || (tx === tc && (x.version || 1) >= (cur.version || 1))) map.set(x.id, x);
      }
    }
    return order.map((id) => map.get(id));
  }
  function mergeStates(local, remote) {
    if (!remote) return local;
    const rNewer = parseTs(remote.updatedAt) >= parseTs(local.updatedAt);
    return {
      ...local,
      ...remote,
      updatedAt: new Date(Math.max(parseTs(local.updatedAt), parseTs(remote.updatedAt), Date.now())).toISOString(),
      settings: rNewer ? { ...(local.settings || {}), ...(remote.settings || {}) } : { ...(remote.settings || {}), ...(local.settings || {}) },
      lists: mergeById(local.lists, remote.lists).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
      sections: mergeById(local.sections, remote.sections).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
      tasks: mergeById(local.tasks, remote.tasks),
      memos: mergeById(local.memos, remote.memos),
      events: mergeById(local.events, remote.events),
      interviews: mergeById(local.interviews, remote.interviews),
      notifiedKeys: { ...(remote.notifiedKeys || {}), ...(local.notifiedKeys || {}) }
    };
  }

  // Acoustic chime + mini confetti
  let audioCtx = null;
  function playDing() {
    const s = state.settings?.sound || {};
    if (s.completeSound === 'none') return;
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    try {
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      const t0 = audioCtx.currentTime;
      const osc = audioCtx.createOscillator();
      const amp = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(1046.5, t0);
      amp.gain.setValueAtTime(0.0001, t0);
      amp.gain.linearRampToValueAtTime(0.22 * (s.volume ?? 0.75), t0 + 0.008);
      amp.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.26);
      osc.connect(amp); amp.connect(audioCtx.destination);
      osc.start(t0); osc.stop(t0 + 0.28);
    } catch {}
  }

  const confettiCanvas = document.getElementById('confettiCanvas');
  const cctx = confettiCanvas.getContext('2d');
  let particles = [];
  function celebrate(x, y) {
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    confettiCanvas.width = window.innerWidth * dpr;
    confettiCanvas.height = window.innerHeight * dpr;
    cctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const colors = ['#38b2a6', '#f29eb0', '#f6c86b', '#8ec22c', '#98ccf0'];
    for (let i = 0; i < 16; i++) {
      const a = Math.random() * Math.PI * 2;
      const sp = 2 + Math.random() * 4.5;
      particles.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 2.5, r: 3 + Math.random() * 2.5, color: colors[i % colors.length], life: 1 });
    }
    if (particles.length <= 16) requestAnimationFrame(stepConfetti);
  }
  function stepConfetti() {
    cctx.clearRect(0, 0, window.innerWidth, window.innerHeight);
    particles = particles.filter((p) => p.life > 0.02);
    for (const p of particles) {
      p.x += p.vx; p.y += p.vy; p.vy += 0.18; p.life -= 0.028;
      cctx.globalAlpha = Math.max(0, p.life);
      cctx.fillStyle = p.color;
      cctx.beginPath(); cctx.arc(p.x, p.y, p.r, 0, Math.PI * 2); cctx.fill();
    }
    cctx.globalAlpha = 1;
    if (particles.length) requestAnimationFrame(stepConfetti);
  }

  // Diagonal 45-degree peel-off animation for sticky notes
  function peelOffCard(cardEl, color, onDone) {
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (!cardEl || reduced) { onDone(); return; }
    const rect = cardEl.getBoundingClientRect();
    const W = Math.max(40, rect.width), H = Math.max(40, rect.height);
    const p = Math.ceil(Math.max(W, H) * 0.9);
    const totalD = W + H, startD = 18;
    const stage = document.createElement('div');
    stage.style.cssText = `position:fixed;left:${rect.left - p}px;top:${rect.top - p}px;width:${W + p * 2}px;height:${H + p * 2}px;pointer-events:none;z-index:9500;filter:drop-shadow(-4px -4px 8px rgba(58,44,38,0.22));`;
    const flap = document.createElement('div');
    flap.style.cssText = `position:absolute;inset:0;background:linear-gradient(135deg,rgba(255,255,255,0.92) 0%,rgba(255,253,248,0.78) 46%,rgba(0,0,0,0.05) 54%,rgba(255,255,255,0.65) 100%),${color};border-radius:6px;`;
    stage.appendChild(flap); document.body.appendChild(stage);

    const cardFrames = [], flapFrames = [];
    for (let i = 0; i <= 14; i++) {
      const t = i / 14;
      const d = Math.min(totalD, startD + (totalD - startD) * Math.min(1, t / 0.86));
      const C = W + H - d;
      const ptrX = d <= H ? W : Math.max(0, C), ptrY = d <= H ? Math.max(0, H - d) : 0;
      const pblX = d <= W ? Math.max(0, W - d) : 0, pblY = d <= W ? H : Math.max(0, C);
      cardFrames.push({
        clipPath: `polygon(0px 0px,${(d <= H ? W : ptrX).toFixed(1)}px 0px,${ptrX.toFixed(1)}px ${ptrY.toFixed(1)}px,${pblX.toFixed(1)}px ${pblY.toFixed(1)}px,0px ${(d <= W ? H : pblY).toFixed(1)}px)`,
        opacity: t > 0.85 ? 0 : 1, offset: t
      });
      const pt = (x, y) => `${(x + p).toFixed(1)}px ${(y + p).toFixed(1)}px`;
      const liftT = Math.max(0, (t - 0.72) / 0.28);
      flapFrames.push({
        clipPath: `polygon(${pt(ptrX, ptrY)},${pt(d <= H ? ptrX : C, d <= H ? ptrY : C - W)},${pt(W - d, H - d)},${pt(d <= W ? pblX : C - H, d <= W ? pblY : C)},${pt(pblX, pblY)})`,
        transform: `translate3d(${(-22 * liftT).toFixed(1)}px,${(-28 * liftT).toFixed(1)}px,0) rotate(${(-7 * liftT).toFixed(1)}deg)`,
        opacity: t < 0.76 ? 0.98 : Math.max(0, 1 - (t - 0.76) / 0.24), offset: t
      });
    }
    const timing = { duration: 500, easing: 'cubic-bezier(0.32, 0.72, 0, 1)', fill: 'forwards' };
    cardEl.animate(cardFrames, timing);
    const fa = flap.animate(flapFrames, timing);
    fa.onfinish = () => { stage.remove(); onDone(); };
  }

  // App state
  const pairedFromHash = consumeHashPairing();
  let state = loadLocalState();
  let syncCfg = loadSyncCfg();
  let tab = 'todo';       // todo | calendar | memo | more
  let todoFilter = 'today'; // today | next7 | list:<id>
  let moreSub = 'quadrant'; // quadrant | interviews | report
  let calMonth = { y: new Date().getFullYear(), m: new Date().getMonth() + 1 };
  let calSelDate = toDateKey();
  const expandedSubs = new Set();
  let syncTimer = null;
  let syncing = false;

  const mainEl = document.getElementById('mMain');
  const syncLine = document.getElementById('mSyncLine');
  const btnSyncNow = document.getElementById('btnSyncNow');
  const sheetBackdrop = document.getElementById('sheetBackdrop');
  const sheetBox = document.getElementById('sheetBox');

  function openSheet(html) {
    sheetBox.innerHTML = html;
    sheetBackdrop.classList.add('open');
  }
  function closeSheet() { sheetBackdrop.classList.remove('open'); }
  sheetBackdrop.addEventListener('click', (e) => { if (e.target === sheetBackdrop) closeSheet(); });

  function saveLocal(scheduleCloud = true) {
    state.updatedAt = new Date().toISOString();
    localStorage.setItem(LS_STATE, JSON.stringify(state));
    if (scheduleCloud && syncCfg.endpoint && syncCfg.token) {
      clearTimeout(syncTimer);
      syncTimer = setTimeout(() => syncNow(false), 1200);
    }
  }

  async function syncNow(manual = false) {
    if (!syncCfg.endpoint || !syncCfg.token) {
      syncLine.className = 'm-sync-line';
      syncLine.textContent = '未配对云同步 · 点右上角齿轮连接 Mac';
      if (manual) openSyncSettings();
      return;
    }
    if (syncing) return;
    syncing = true;
    btnSyncNow.classList.add('spinning');
    syncLine.className = 'm-sync-line';
    syncLine.textContent = '正在与云端同步...';
    try {
      const base = syncCfg.endpoint.replace(/\/+$/, '');
      const url = base.endsWith('/api/sync') ? base : `${base}/api/sync`;
      const resp = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Sync-Token': syncCfg.token },
        body: JSON.stringify({ client: 'iphone-pwa', state })
      });
      if (resp.status === 401) throw new Error('口令不正确');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      if (data.ok && data.state) {
        state = mergeStates(state, data.state);
        localStorage.setItem(LS_STATE, JSON.stringify(state));
        const now = new Date();
        syncLine.className = 'm-sync-line ok';
        syncLine.textContent = `已与 Mac 同步 · ${pad(now.getHours())}:${pad(now.getMinutes())}`;
        render();
      }
    } catch (err) {
      syncLine.className = 'm-sync-line err';
      syncLine.textContent = `离线暂存（${err.message || '网络未连接'}）`;
    } finally {
      syncing = false;
      btnSyncNow.classList.remove('spinning');
    }
  }

  function applyThemeAndAvatar() {
    const ap = state.settings?.appearance || {};
    if (ap.accentColor) document.documentElement.style.setProperty('--accent', ap.accentColor);
    if (ap.selectionColor) document.documentElement.style.setProperty('--blush', ap.selectionColor);
    const av = state.settings?.avatar || {};
    const el = document.getElementById('mAvatar');
    if (av.type === 'image' && av.imageDataUrl) {
      el.innerHTML = `<img src="${av.imageDataUrl}" alt="头像" />`;
      el.style.background = 'transparent';
    } else {
      el.textContent = av.text || '锦';
      el.style.background = av.bgColor || '#f7dae2';
      el.style.color = av.textColor || '#9b4458';
    }
  }

  function activeTasks() { return (state.tasks || []).filter((t) => !t.trashedAt); }
  function activeMemos() { return (state.memos || []).filter((m) => !m.trashedAt); }
  function activeEvents() { return (state.events || []).filter((e) => !e.trashedAt); }
  function activeInterviews() { return (state.interviews || []).filter((i) => !i.trashedAt); }

  function formatDueShort(t, today) {
    if (!t.due) return { label: '', overdue: false };
    const d = diffDays(t.due, today);
    const time = t.time ? ` ${t.time}` : '';
    if (d === 0) return { label: `今天${time}`, overdue: false };
    if (d === 1) return { label: `明天${time}`, overdue: false };
    if (d === -1) return { label: `昨天${time}`, overdue: true };
    const [, mo, da] = t.due.split('-').map(Number);
    return { label: `${mo}月${da}日${time}`, overdue: d < 0 };
  }

  function toggleTask(task, ev) {
    const today = toDateKey();
    const wasDone = task.done;
    task.done = !task.done;
    task.doneDate = task.done ? today : '';
    task.updatedAt = new Date().toISOString();
    task.version = (task.version || 1) + 1;
    if (!wasDone) {
      playDing();
      if (ev) {
        const r = ev.currentTarget.getBoundingClientRect();
        celebrate(r.left + r.width / 2, r.top + r.height / 2);
      }
    }
    saveLocal(); render();
  }

  function toggleSub(task, sub, ev) {
    const today = toDateKey();
    const wasDone = sub.done;
    sub.done = !sub.done;
    sub.doneDate = sub.done ? today : '';
    task.updatedAt = new Date().toISOString();
    task.version = (task.version || 1) + 1;
    if (!wasDone) {
      playDing();
      if (ev) {
        const r = ev.currentTarget.getBoundingClientRect();
        celebrate(r.left + r.width / 2, r.top + r.height / 2);
      }
    }
    saveLocal(); render();
  }

  function openTaskSheet(task) {
    const todoLists = (state.lists || []).filter((l) => l.kind === 'todo');
    const today = toDateKey();
    openSheet(`
      <div class="f-stack">
        <div style="display:flex;justify-content:space-between;align-items:center">
          <strong style="font-size:16px">待办详情</strong>
          <button type="button" id="shClose" class="btn-sec" style="padding:6px 12px">完成</button>
        </div>
        <input id="edTitle" class="f-inp" value="${esc(task.text)}" placeholder="任务名称" />
        <div class="f-row">
          <input id="edDue" type="date" class="f-inp" value="${esc(task.due || '')}" />
          <input id="edTime" type="time" class="f-inp" value="${esc(task.time || '')}" />
        </div>
        <div class="f-row">
          <select id="edList" class="f-sel">
            ${todoLists.map((l) => `<option value="${esc(l.id)}" ${task.listId === l.id ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}
          </select>
          <select id="edPri" class="f-sel">
            <option value="0" ${!task.priority ? 'selected' : ''}>IV 不重要不紧急</option>
            <option value="1" ${task.priority === 1 ? 'selected' : ''}>III 不重要但紧急</option>
            <option value="2" ${task.priority === 2 ? 'selected' : ''}>II 重要不紧急</option>
            <option value="3" ${task.priority === 3 ? 'selected' : ''}>I 重要且紧急</option>
          </select>
        </div>
        <textarea id="edNote" class="f-ta" rows="2" placeholder="备注说明">${esc(task.note || '')}</textarea>
        <div>
          <div style="font-size:12px;color:var(--ink-3);margin-bottom:6px">子项目</div>
          <div id="edSubs" class="f-stack" style="gap:6px;margin-bottom:8px"></div>
          <form id="edSubForm" class="f-row">
            <input id="edSubInp" class="f-inp" placeholder="添加子项目..." />
            <button type="submit" class="btn-sec" style="flex:none">+ 加</button>
          </form>
        </div>
        <form id="edProgForm" class="f-row">
          <input id="edProgInp" class="f-inp" placeholder="记一句今日进展（同步日报）..." />
          <button type="submit" class="btn-sec" style="flex:none">记录</button>
        </form>
        <div style="display:flex;justify-content:space-between;padding-top:4px">
          <button type="button" id="edDel" class="btn-del">删除待办</button>
          <button type="button" id="edSave" class="btn-pri">保存修改</button>
        </div>
      </div>
    `);

    const renderSubs = () => {
      const box = sheetBox.querySelector('#edSubs');
      box.innerHTML = '';
      (task.subtasks || []).forEach((s, idx) => {
        const r = document.createElement('div');
        r.className = 'f-row';
        r.innerHTML = `
          <button type="button" class="chk ${s.done ? 'sub-checked' : ''}"><svg viewBox="0 0 14 14"><path d="M2.6 7.3L5.6 10.2L11.4 3.8"/></svg></button>
          <span style="flex:1;font-size:14px;${s.done ? 'text-decoration:line-through;color:#9e9797' : ''}">${esc(s.text)}</span>
          <button type="button" class="btn-sec" style="padding:4px 9px;font-size:12px">删</button>
        `;
        r.querySelector('.chk').addEventListener('click', (e) => { toggleSub(task, s, e); renderSubs(); });
        r.querySelector('.btn-sec').addEventListener('click', () => { task.subtasks.splice(idx, 1); task.updatedAt = new Date().toISOString(); saveLocal(); renderSubs(); render(); });
        box.appendChild(r);
      });
    };
    renderSubs();

    sheetBox.querySelector('#edSubForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = sheetBox.querySelector('#edSubInp');
      if (!inp.value.trim()) return;
      task.subtasks = task.subtasks || [];
      task.subtasks.push({ id: uid('sub'), text: inp.value.trim(), due: '', dueEnd: '', time: '', remind: '', repeat: '', done: false, doneDate: '' });
      task.updatedAt = new Date().toISOString();
      inp.value = ''; saveLocal(); renderSubs(); render();
    });
    sheetBox.querySelector('#edProgForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const inp = sheetBox.querySelector('#edProgInp');
      if (!inp.value.trim()) return;
      const now = new Date();
      task.progress = task.progress || [];
      task.progress.push({ id: uid('p'), date: today, time: `${pad(now.getHours())}:${pad(now.getMinutes())}`, text: inp.value.trim() });
      task.updatedAt = new Date().toISOString();
      inp.value = ''; saveLocal(); closeSheet(); render();
    });

    const commit = () => {
      const t = sheetBox.querySelector('#edTitle').value.trim();
      if (t) task.text = t;
      task.due = sheetBox.querySelector('#edDue').value;
      task.time = sheetBox.querySelector('#edTime').value;
      task.listId = sheetBox.querySelector('#edList').value;
      task.priority = Number(sheetBox.querySelector('#edPri').value || 0);
      task.note = sheetBox.querySelector('#edNote').value;
      task.updatedAt = new Date().toISOString();
      task.version = (task.version || 1) + 1;
      saveLocal(); closeSheet(); render();
    };
    sheetBox.querySelector('#edSave').addEventListener('click', commit);
    sheetBox.querySelector('#shClose').addEventListener('click', commit);
    sheetBox.querySelector('#edDel').addEventListener('click', () => {
      task.trashedAt = new Date().toISOString();
      task.updatedAt = new Date().toISOString();
      saveLocal(); closeSheet(); render();
    });
  }

  function openQuickAdd() {
    const today = toDateKey();
    if (tab === 'memo') {
      openSheet(`
        <form id="qaForm" class="f-stack">
          <strong style="font-size:16px">贴一张新便利贴</strong>
          <input id="qaTitle" class="f-inp" placeholder="便利贴标题" required />
          <textarea id="qaBody" class="f-ta" rows="3" placeholder="随手记几行..."></textarea>
          <button type="submit" class="btn-pri">贴上去</button>
        </form>
      `);
      sheetBox.querySelector('#qaTitle').focus();
      sheetBox.querySelector('#qaForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const now = new Date().toISOString();
        const memoList = (state.lists || []).find((l) => l.kind === 'memo') || { id: 'memo' };
        state.memos.unshift({
          id: uid('memo'), listId: memoList.id,
          title: sheetBox.querySelector('#qaTitle').value.trim(),
          content: sheetBox.querySelector('#qaBody').value,
          color: STICKY_COLORS[state.memos.length % STICKY_COLORS.length],
          pinned: false, trashedAt: null, version: 1, createdAt: now, updatedAt: now
        });
        saveLocal(); closeSheet(); render();
      });
      return;
    }

    const todoLists = (state.lists || []).filter((l) => l.kind === 'todo');
    const defList = todoFilter.startsWith('list:') ? todoFilter.slice(5) : (todoLists[0]?.id || 'work');
    const defDue = tab === 'calendar' ? calSelDate : (todoFilter === 'today' ? today : '');

    openSheet(`
      <form id="qaForm" class="f-stack">
        <strong style="font-size:16px">${tab === 'calendar' ? `添加到 ${calSelDate}` : '新建待办'}</strong>
        ${tab === 'calendar' ? `
          <select id="qaKind" class="f-sel">
            <option value="task">事项（需要打勾）</option>
            <option value="event">日程（行程安排，不打勾）</option>
          </select>
        ` : ''}
        <input id="qaTitle" class="f-inp" placeholder="输入内容..." required />
        <div class="f-row">
          <input id="qaDue" type="date" class="f-inp" value="${esc(defDue)}" />
          <input id="qaTime" type="time" class="f-inp" />
        </div>
        <select id="qaList" class="f-sel">
          ${todoLists.map((l) => `<option value="${esc(l.id)}" ${l.id === defList ? 'selected' : ''}>${esc(l.name)}</option>`).join('')}
        </select>
        <button type="submit" class="btn-pri">添加</button>
      </form>
    `);
    sheetBox.querySelector('#qaTitle').focus();
    sheetBox.querySelector('#qaForm').addEventListener('submit', (e) => {
      e.preventDefault();
      const now = new Date().toISOString();
      const title = sheetBox.querySelector('#qaTitle').value.trim();
      const due = sheetBox.querySelector('#qaDue').value;
      const time = sheetBox.querySelector('#qaTime').value;
      const kind = sheetBox.querySelector('#qaKind')?.value || 'task';
      if (kind === 'event') {
        state.events.unshift({
          id: uid('ev'), title, date: due || calSelDate, startTime: time, endTime: '', remind: time ? '提前15分钟' : '',
          location: '', note: '', color: '#fdece8', trashedAt: null, version: 1, createdAt: now, updatedAt: now
        });
      } else {
        const listId = sheetBox.querySelector('#qaList').value;
        state.tasks.unshift({
          id: uid('task'), listId, sectionId: listId === 'work' ? 'sec_current' : '',
          text: title, note: '', due, dueEnd: '', time, remind: time ? '提前15分钟' : '', repeat: '',
          repeatAnchorDay: null, priority: 0, done: false, doneDate: '', trashedAt: null,
          progress: [], subtasks: [], version: 1, createdAt: now, updatedAt: now
        });
      }
      saveLocal(); closeSheet(); render();
    });
  }

  function openSyncSettings() {
    openSheet(`
      <form id="syncForm" class="f-stack">
        <strong style="font-size:16px">连接你的 Mac 同步数据</strong>
        <div style="font-size:12.5px;color:var(--ink-2);line-height:1.55">
          <strong>最简单方法：</strong>把发到微信文件传输助手的那条「一键配对链接」长按复制，粘贴到下面框里点「立即连接」就行！
        </div>
        <textarea id="syPaste" class="f-ta" rows="2" placeholder="直接粘贴那条一键配对链接（自动识别地址和口令）..."></textarea>
        <button type="button" id="syPasteGo" class="btn-pri">粘贴好后点这里 · 立即连接 Mac</button>
        <div id="syErr" style="font-size:12px;color:var(--danger);display:none"></div>
        <details style="margin-top:4px">
          <summary style="font-size:12px;color:var(--ink-3);cursor:pointer">或者手动查看 / 修改地址与口令</summary>
          <div class="f-stack" style="margin-top:10px">
            <input id="syUrl" class="f-inp" placeholder="同步地址（https://...）" value="${esc(syncCfg.endpoint || '')}" />
            <input id="syTok" type="password" class="f-inp" placeholder="个人同步口令" value="${esc(syncCfg.token || '')}" />
            <div class="f-row">
              <button type="button" id="syClose" class="btn-sec" style="flex:1">取消</button>
              <button type="submit" class="btn-pri" style="flex:1">保存并同步</button>
            </div>
          </div>
        </details>
      </form>
    `);
    const errEl = sheetBox.querySelector('#syErr');
    sheetBox.querySelector('#syPasteGo').addEventListener('click', () => {
      const parsed = parsePairingText(sheetBox.querySelector('#syPaste').value);
      if (!parsed) {
        errEl.style.display = 'block';
        errEl.textContent = '没识别到配对链接，请确认粘贴的是完整的 #sync= 链接';
        return;
      }
      syncCfg = parsed;
      localStorage.setItem(LS_SYNC, JSON.stringify(syncCfg));
      closeSheet();
      syncNow(true);
    });
    sheetBox.querySelector('#syClose').addEventListener('click', closeSheet);
    sheetBox.querySelector('#syncForm').addEventListener('submit', (e) => {
      e.preventDefault();
      syncCfg = {
        endpoint: sheetBox.querySelector('#syUrl').value.trim(),
        token: sheetBox.querySelector('#syTok').value.trim()
      };
      localStorage.setItem(LS_SYNC, JSON.stringify(syncCfg));
      closeSheet();
      syncNow(true);
    });
  }

  function renderTodo() {
    const today = toDateKey();
    const todoLists = (state.lists || []).filter((l) => l.kind === 'todo');
    const all = activeTasks();
    const curList = todoFilter.startsWith('list:') ? todoLists.find((l) => l.id === todoFilter.slice(5)) : null;
    document.getElementById('mPageTitle').textContent = todoFilter === 'today' ? '今天' : todoFilter === 'next7' ? '最近 7 天' : (curList?.name || '待办');

    let items = [];
    if (todoFilter === 'today') items = all.filter((t) => !t.done && t.due && diffDays(t.due, today) <= 0);
    else if (todoFilter === 'next7') items = all.filter((t) => !t.done && t.due && diffDays(t.due, today) <= 7);
    else items = all.filter((t) => !t.done && t.listId === todoFilter.slice(5));

    const doneToday = todoFilter === 'today' ? all.filter((t) => t.done && t.doneDate === today) : [];

    mainEl.innerHTML = `
      <div class="chip-bar">
        <button type="button" data-f="today" class="chip-btn ${todoFilter === 'today' ? 'active' : ''}">今天</button>
        <button type="button" data-f="next7" class="chip-btn ${todoFilter === 'next7' ? 'active' : ''}">最近 7 天</button>
        ${todoLists.map((l) => `<button type="button" data-f="list:${esc(l.id)}" class="chip-btn ${todoFilter === 'list:' + l.id ? 'active' : ''}"><i class="chip-dot" style="background:${esc(l.color)}"></i>${esc(l.name)}</button>`).join('')}
      </div>
      <div id="mTaskList" class="task-list"></div>
    `;
    mainEl.querySelectorAll('.chip-btn').forEach((b) => b.addEventListener('click', () => { todoFilter = b.dataset.f; renderTodo(); }));

    const host = mainEl.querySelector('#mTaskList');
    const renderItem = (t) => {
      const due = formatDueShort(t, today);
      const subs = t.subtasks || [];
      const subDone = subs.filter((s) => s.done).length;
      const isExp = subs.length > 0 && expandedSubs.has(t.id);
      const row = document.createElement('div');
      row.className = `t-row ${t.done ? 'is-done' : ''}`;
      row.innerHTML = `
        <div class="t-main">
          <button type="button" class="chk ${t.done ? 'checked' : ''} ${t.priority ? 'p' + t.priority : ''}"><svg viewBox="0 0 14 14"><path d="M2.6 7.3L5.6 10.2L11.4 3.8"/></svg></button>
          <div class="t-body">
            <div class="t-title">${esc(t.text)}</div>
            ${due.label || t.repeat ? `<div class="t-meta">${due.label ? `<span class="due ${due.overdue && !t.done ? 'overdue' : ''}">${esc(due.label)}</span>` : ''}${t.repeat ? `<span>${esc(t.repeat)}</span>` : ''}</div>` : ''}
          </div>
          ${subs.length ? `<button type="button" class="sub-pill ${isExp ? 'open' : ''}">${subDone}/${subs.length} ${isExp ? '⌄' : '›'}</button>` : ''}
        </div>
      `;
      row.querySelector('.chk').addEventListener('click', (e) => { e.stopPropagation(); toggleTask(t, e); });
      row.querySelector('.t-body').addEventListener('click', () => openTaskSheet(t));
      row.querySelector('.sub-pill')?.addEventListener('click', (e) => {
        e.stopPropagation();
        if (expandedSubs.has(t.id)) expandedSubs.delete(t.id); else expandedSubs.add(t.id);
        renderTodo();
      });
      if (isExp) {
        const sl = document.createElement('div');
        sl.className = 'sub-list';
        subs.forEach((s) => {
          const sr = document.createElement('div');
          sr.className = `sub-row ${s.done ? 'is-done' : ''}`;
          sr.innerHTML = `<button type="button" class="chk ${s.done ? 'sub-checked' : ''}"><svg viewBox="0 0 14 14"><path d="M2.6 7.3L5.6 10.2L11.4 3.8"/></svg></button><span>${esc(s.text)}</span>`;
          sr.querySelector('.chk').addEventListener('click', (e) => { e.stopPropagation(); toggleSub(t, s, e); });
          sl.appendChild(sr);
        });
        row.appendChild(sl);
      }
      return row;
    };

    if (!items.length && !doneToday.length) {
      if (!syncCfg.endpoint || !syncCfg.token) {
        host.innerHTML = `
          <div class="empty-msg" style="padding-top:36px">
            <div style="margin-bottom:14px;color:var(--ink-2)">还没有连上你的 Mac 数据哦</div>
            <button type="button" id="btnPromptPair" class="btn-pri">粘贴配对链接 · 1 秒同步 Mac 数据</button>
          </div>
        `;
        host.querySelector('#btnPromptPair').addEventListener('click', openSyncSettings);
      } else {
        host.innerHTML = `<div class="empty-msg">这里很清净，点右下角 + 随时记一条</div>`;
      }
      return;
    }
    items.forEach((t) => host.appendChild(renderItem(t)));
    if (doneToday.length) {
      const lbl = document.createElement('div');
      lbl.className = 'sec-label';
      lbl.textContent = `今日已完成 · ${doneToday.length}`;
      host.appendChild(lbl);
      doneToday.forEach((t) => host.appendChild(renderItem(t)));
    }
  }

  function renderCalendar() {
    const today = toDateKey();
    const { y, m } = calMonth;
    document.getElementById('mPageTitle').textContent = `${y}年${m}月`;
    const first = new Date(y, m - 1, 1).getDay();
    const days = new Date(y, m, 0).getDate();
    const prevDays = new Date(y, m - 1, 0).getDate();
    const cells = [];
    for (let i = first - 1; i >= 0; i--) { const pm = m === 1 ? 12 : m - 1, py = m === 1 ? y - 1 : y; cells.push({ y: py, m: pm, d: prevDays - i, cur: false }); }
    for (let d = 1; d <= days; d++) cells.push({ y, m, d, cur: true });
    while (cells.length < 42) { const nm = m === 12 ? 1 : m + 1, ny = m === 12 ? y + 1 : y; cells.push({ y: ny, m: nm, d: cells.length - first - days + 1, cur: false }); }

    const tasks = activeTasks(), events = activeEvents(), ivs = activeInterviews();
    mainEl.innerHTML = `
      <div class="cal-top">
        <strong style="font-size:15px">${y}年${m}月</strong>
        <div class="cal-nav">
          <button type="button" id="cPrev">‹</button>
          <button type="button" id="cToday">今天</button>
          <button type="button" id="cNext">›</button>
        </div>
      </div>
      <div class="cal-wk"><span>日</span><span>一</span><span>二</span><span>三</span><span>四</span><span>五</span><span>六</span></div>
      <div id="cDays" class="cal-days"></div>
      <div id="cAgenda" class="cal-day-agenda"></div>
    `;
    mainEl.querySelector('#cPrev').addEventListener('click', () => { calMonth = m === 1 ? { y: y - 1, m: 12 } : { y, m: m - 1 }; renderCalendar(); });
    mainEl.querySelector('#cNext').addEventListener('click', () => { calMonth = m === 12 ? { y: y + 1, m: 1 } : { y, m: m + 1 }; renderCalendar(); });
    mainEl.querySelector('#cToday').addEventListener('click', () => { const n = new Date(); calMonth = { y: n.getFullYear(), m: n.getMonth() + 1 }; calSelDate = today; renderCalendar(); });

    const dHost = mainEl.querySelector('#cDays');
    cells.forEach((c) => {
      const key = `${c.y}-${pad(c.m)}-${pad(c.d)}`;
      const hasT = tasks.some((t) => !t.done && t.due === key);
      const hasE = events.some((e) => e.date === key);
      const hasI = ivs.some((iv) => iv.date === key);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `cal-d ${c.cur ? '' : 'other'} ${key === today ? 'today' : ''} ${key === calSelDate ? 'sel' : ''}`;
      btn.innerHTML = `<span class="num">${c.d}</span><span class="dots">${hasT ? '<i style="background:#38b2a6"></i>' : ''}${hasE ? '<i style="background:#e45842"></i>' : ''}${hasI ? '<i style="background:#a662b8"></i>' : ''}</span>`;
      btn.addEventListener('click', () => { calSelDate = key; renderCalendar(); });
      dHost.appendChild(btn);
    });

    const ag = mainEl.querySelector('#cAgenda');
    const dayE = events.filter((e) => e.date === calSelDate);
    const dayI = ivs.filter((iv) => iv.date === calSelDate);
    const dayT = tasks.filter((t) => t.due === calSelDate);
    ag.innerHTML = `<div class="sec-label" style="padding-top:0">${calSelDate} 安排</div>`;
    if (!dayE.length && !dayI.length && !dayT.length) {
      ag.innerHTML += `<div class="empty-msg" style="padding:24px 0">这一天暂无安排，点右下角 + 添加</div>`;
      return;
    }
    dayE.forEach((ev) => {
      ag.innerHTML += `<div style="padding:8px 10px;border-radius:10px;background:#fdece8;color:#8f3b2a;font-size:13.5px;margin-bottom:6px;display:flex;justify-content:space-between"><span>• ${esc(ev.title)}</span><span>${esc(ev.startTime || '')}</span></div>`;
    });
    dayI.forEach((iv) => {
      ag.innerHTML += `<div style="padding:8px 10px;border-radius:10px;background:#f6e9f2;color:#873a68;font-size:13.5px;margin-bottom:6px;display:flex;justify-content:space-between"><span>面试 · ${esc(iv.name)}（${esc(iv.role)}）</span><span>${esc(iv.time || iv.stage)}</span></div>`;
    });
    dayT.forEach((t) => {
      const row = document.createElement('div');
      row.className = `t-row ${t.done ? 'is-done' : ''}`;
      row.innerHTML = `<div class="t-main"><button type="button" class="chk ${t.done ? 'checked' : ''}"><svg viewBox="0 0 14 14"><path d="M2.6 7.3L5.6 10.2L11.4 3.8"/></svg></button><div class="t-body"><div class="t-title">${esc(t.text)}</div></div></div>`;
      row.querySelector('.chk').addEventListener('click', (e) => toggleTask(t, e));
      row.querySelector('.t-body').addEventListener('click', () => openTaskSheet(t));
      ag.appendChild(row);
    });
  }

  function renderMemo() {
    document.getElementById('mPageTitle').textContent = '便利贴';
    const memos = activeMemos().sort((a, b) => Number(b.pinned) - Number(a.pinned) || (b.updatedAt || '').localeCompare(a.updatedAt || ''));
    if (!memos.length) {
      mainEl.innerHTML = `<div class="empty-msg">还没有便利贴，点右下角 + 贴一张</div>`;
      return;
    }
    mainEl.innerHTML = `<div id="mStickies" class="sticky-wrap"></div>`;
    const host = mainEl.querySelector('#mStickies');
    memos.forEach((m) => {
      const col = m.color || STICKY_COLORS[0];
      const card = document.createElement('article');
      card.className = 'm-sticky';
      card.style.background = col;
      card.innerHTML = `
        <div class="m-sticky-head">
          <input class="m-sticky-title" value="${esc(m.title)}" placeholder="便利贴标题" />
          <button type="button" class="m-tear-btn">撕掉</button>
        </div>
        <textarea class="m-sticky-body" rows="2" placeholder="随手记...">${esc(m.content || '')}</textarea>
        <button type="button" class="m-peel-curl" aria-label="从右下角撕掉"></button>
      `;
      const ta = card.querySelector('.m-sticky-body');
      const resize = () => { ta.style.height = 'auto'; ta.style.height = `${Math.max(44, ta.scrollHeight)}px`; };
      requestAnimationFrame(resize);
      card.querySelector('.m-sticky-title').addEventListener('change', (e) => { m.title = e.target.value; m.updatedAt = new Date().toISOString(); saveLocal(); });
      ta.addEventListener('input', () => { resize(); m.content = ta.value; m.updatedAt = new Date().toISOString(); saveLocal(); });
      const doTear = (e) => {
        e.stopPropagation();
        const r = card.getBoundingClientRect();
        celebrate(r.left + 26, r.top + 18);
        peelOffCard(card, col, () => {
          m.trashedAt = new Date().toISOString();
          m.updatedAt = new Date().toISOString();
          saveLocal(); renderMemo();
        });
      };
      card.querySelector('.m-tear-btn').addEventListener('click', doTear);
      card.querySelector('.m-peel-curl').addEventListener('click', doTear);
      host.appendChild(card);
    });
  }

  function renderMore() {
    document.getElementById('mPageTitle').textContent = moreSub === 'quadrant' ? '四象限' : moreSub === 'interviews' ? '面试记录' : '今日日报';
    mainEl.innerHTML = `
      <div class="sub-seg">
        <button type="button" data-ms="quadrant" class="${moreSub === 'quadrant' ? 'active' : ''}">四象限</button>
        <button type="button" data-ms="interviews" class="${moreSub === 'interviews' ? 'active' : ''}">面试记录</button>
        <button type="button" data-ms="report" class="${moreSub === 'report' ? 'active' : ''}">今日日报</button>
      </div>
      <div id="mMoreHost"></div>
    `;
    mainEl.querySelectorAll('[data-ms]').forEach((b) => b.addEventListener('click', () => { moreSub = b.dataset.ms; renderMore(); }));
    const host = mainEl.querySelector('#mMoreHost');

    if (moreSub === 'quadrant') {
      const open = activeTasks().filter((t) => !t.done);
      const qs = [
        { p: 3, r: 'I', t: '重要且紧急', c: '#e45842' },
        { p: 2, r: 'II', t: '重要不紧急', c: '#e5a128' },
        { p: 1, r: 'III', t: '不重要但紧急', c: '#4a80e8' },
        { p: 0, r: 'IV', t: '不重要不紧急', c: '#2ca880' }
      ];
      const grid = document.createElement('div');
      grid.className = 'q-grid';
      qs.forEach((q) => {
        const items = open.filter((t) => Number(t.priority || 0) === q.p);
        const card = document.createElement('div');
        card.className = 'q-card';
        card.innerHTML = `<div class="q-head" style="color:${q.c}"><span class="q-badge" style="background:${q.c}">${q.r}</span><span>${q.t}</span><span style="color:#9e9797;font-weight:400">${items.length}</span></div>`;
        if (!items.length) card.innerHTML += `<div style="font-size:12.5px;color:#b5aeae;padding:6px 0">没有任务</div>`;
        items.forEach((t) => {
          const r = document.createElement('div');
          r.className = 't-row';
          r.innerHTML = `<div class="t-main"><button type="button" class="chk ${q.p ? 'p' + q.p : ''}"><svg viewBox="0 0 14 14"><path d="M2.6 7.3L5.6 10.2L11.4 3.8"/></svg></button><div class="t-body"><div class="t-title">${esc(t.text)}</div></div></div>`;
          r.querySelector('.chk').addEventListener('click', (e) => toggleTask(t, e));
          r.querySelector('.t-body').addEventListener('click', () => openTaskSheet(t));
          card.appendChild(r);
        });
        grid.appendChild(card);
      });
      host.appendChild(grid);
    } else if (moreSub === 'interviews') {
      const stages = ['已预约', '已一面', '已约二面', '已二面', '试岗', '已发Offer', '已入职', '未通过'];
      const list = activeInterviews().sort((a, b) => (b.date || '').localeCompare(a.date || ''));
      const wrap = document.createElement('div');
      wrap.style.padding = '10px 16px';
      wrap.innerHTML = `
        <form id="mIvForm" class="f-stack" style="margin-bottom:14px">
          <div class="f-row">
            <input id="mIvDate" type="date" class="f-inp" value="${toDateKey()}" />
            <input id="mIvTime" type="time" class="f-inp" />
          </div>
          <div class="f-row">
            <input id="mIvName" class="f-inp" placeholder="候选人姓名" required />
            <input id="mIvRole" class="f-inp" placeholder="应聘岗位" required />
          </div>
          <button type="submit" class="btn-pri">+ 登记面试</button>
        </form>
        <div id="mIvRows"></div>
      `;
      wrap.querySelector('#mIvForm').addEventListener('submit', (e) => {
        e.preventDefault();
        const now = new Date().toISOString();
        const tm = wrap.querySelector('#mIvTime').value;
        state.interviews.unshift({
          id: uid('iv'), date: wrap.querySelector('#mIvDate').value || toDateKey(), time: tm, remind: tm ? '提前30分钟' : '',
          name: wrap.querySelector('#mIvName').value.trim(), role: wrap.querySelector('#mIvRole').value.trim(),
          stage: '已预约', note: '', trashedAt: null, version: 1, createdAt: now, updatedAt: now
        });
        saveLocal(); renderMore();
      });
      const rows = wrap.querySelector('#mIvRows');
      list.forEach((iv) => {
        const d = document.createElement('div');
        d.className = 't-row';
        d.innerHTML = `
          <div class="f-row" style="justify-content:space-between">
            <div><strong>${esc(iv.name)}</strong> <span style="color:#686262">${esc(iv.role)}</span><div style="font-size:12px;color:#9e9797">${esc(iv.date)} ${esc(iv.time || '')}</div></div>
            <select class="f-sel" style="width:auto;padding:6px 10px;font-size:13px">${stages.map((s) => `<option ${iv.stage === s ? 'selected' : ''}>${s}</option>`).join('')}</select>
          </div>
        `;
        d.querySelector('select').addEventListener('change', (e) => { iv.stage = e.target.value; iv.updatedAt = new Date().toISOString(); saveLocal(); });
        rows.appendChild(d);
      });
      host.appendChild(wrap);
    } else {
      const today = toDateKey();
      const repListIds = new Set((state.lists || []).filter((l) => l.kind === 'todo' && l.includeInReport).map((l) => l.id));
      const workTasks = activeTasks().filter((t) => repListIds.has(t.listId));
      const done = workTasks.filter((t) => t.done && t.doneDate === today);
      const lines = [`【${today} 工作日报】`, ''];
      if (done.length) {
        lines.push('一、今日完成');
        done.forEach((t, i) => lines.push(`${i + 1}. ${t.text}`));
        lines.push('');
      }
      const prog = [];
      workTasks.filter((t) => !t.done).forEach((t) => {
        const ds = (t.subtasks || []).filter((s) => s.done && s.doneDate === today).map((s) => `已完成「${s.text}」`);
        const dp = (t.progress || []).filter((p) => p.date === today).map((p) => p.text);
        if (ds.length || dp.length) prog.push(`${t.text}：${[...ds, ...dp].join('；')}`);
      });
      if (prog.length) {
        lines.push('二、推进中');
        prog.forEach((p, i) => lines.push(`${i + 1}. ${p}`));
        lines.push('');
      }
      const text = done.length || prog.length ? lines.join('\n').trim() : `${today} 暂无已勾选的工作完成项`;
      host.innerHTML = `<div class="rep-box">${esc(text)}</div><div style="padding:0 16px"><button type="button" id="mCopyRep" class="btn-pri" style="width:100%">一键复制今日日报</button></div>`;
      host.querySelector('#mCopyRep').addEventListener('click', async (e) => {
        try { await navigator.clipboard.writeText(text); e.target.textContent = '已复制 ✓'; setTimeout(() => { e.target.textContent = '一键复制今日日报'; }, 1500); } catch {}
      });
    }
  }

  function render() {
    applyThemeAndAvatar();
    document.querySelectorAll('.m-tabbar button').forEach((b) => b.classList.toggle('active', b.dataset.tab === tab));
    document.getElementById('mFab').style.display = tab === 'more' ? 'none' : 'flex';
    if (tab === 'todo') renderTodo();
    else if (tab === 'calendar') renderCalendar();
    else if (tab === 'memo') renderMemo();
    else renderMore();
  }

  document.querySelectorAll('.m-tabbar button').forEach((b) => b.addEventListener('click', () => { tab = b.dataset.tab; render(); }));
  document.getElementById('mFab').addEventListener('click', openQuickAdd);
  btnSyncNow.addEventListener('click', () => syncNow(true));
  document.getElementById('btnSyncCfg').addEventListener('click', openSyncSettings);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && syncCfg.endpoint && syncCfg.token) syncNow(false);
  });

  if ('serviceWorker' in navigator && location.protocol.startsWith('http')) {
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  }

  render();
  if (syncCfg.endpoint && syncCfg.token) syncNow(false);
  else if (!pairedFromHash) syncLine.textContent = '未配对云同步 · 点右上角齿轮连接 Mac';
})();
