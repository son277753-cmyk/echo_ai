/* Echo front-end: a small dependency-free single-page app. */
(() => {
  'use strict';

  // ---------- utilities ----------
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };

  const pad = (n) => String(n).padStart(2, '0');
  const isoToday = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const dayDiff = (iso) => {
    const [y, m, d] = iso.split('-').map(Number);
    const [ty, tm, td] = isoToday().split('-').map(Number);
    return Math.round((Date.UTC(y, m - 1, d) - Date.UTC(ty, tm - 1, td)) / 86400000);
  };
  const fmtDue = (iso) => {
    if (!iso) return '';
    const d = dayDiff(iso);
    if (d === 0) return 'Today';
    if (d === 1) return 'Tomorrow';
    if (d === -1) return 'Yesterday';
    if (d < 0) return `${-d} days ago`;
    if (d < 7) return new Date(iso + 'T00:00').toLocaleDateString(undefined, { weekday: 'long' });
    return new Date(iso + 'T00:00').toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  };
  const fmtDate = (ts) => new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

  const ICONS = {
    home: '<path d="M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z"/>',
    tasks: '<path d="M9 6h11M9 12h11M9 18h11"/><path d="m3.5 6 1.5 1.5L7.5 5M3.5 12l1.5 1.5L7.5 11M3.5 18l1.5 1.5L7.5 17"/>',
    notes: '<path d="M6 3h9l4 4v13a1 1 0 0 1-1 1H6a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z"/><path d="M14 3v5h5M8.5 12.5h7M8.5 16.5h5"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>',
    chart: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/>',
    check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
    edit: '<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/>',
    trash: '<path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    x: '<path d="M6 6l12 12M18 6 6 18"/>',
    logout: '<path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 17l5-5-5-5M15 12H3"/>',
    spark: '<path d="M12 3v4M12 17v4M3 12h4M17 12h4M5.6 5.6l2.8 2.8M15.6 15.6l2.8 2.8M5.6 18.4l2.8-2.8M15.6 8.4l2.8-2.8"/>',
    pin: '<path d="M9 4h6l-1 6 3 3H7l3-3zM12 13v8"/>',
    brain: '<path d="M9 4a3 3 0 0 0-3 3 3 3 0 0 0-2 5 3 3 0 0 0 2 5 3 3 0 0 0 6 1V5a2 2 0 0 0-3-1zM15 4a3 3 0 0 1 3 3 3 3 0 0 1 2 5 3 3 0 0 1-2 5 3 3 0 0 1-6 1"/>',
  };
  const icon = (name, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" ${extra}>${ICONS[name]}</svg>`;

  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => el.classList.remove('show'), 2400);
  }

  // ---------- API client ----------
  const store = {
    get token() { return localStorage.getItem('echo.token'); },
    set token(v) { v ? localStorage.setItem('echo.token', v) : localStorage.removeItem('echo.token'); },
  };
  let me = null;
  let META = { categories: [], priorities: ['low', 'medium', 'high', 'urgent'] };

  async function api(path, { method = 'GET', body } = {}) {
    const res = await fetch(`/api${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(store.token ? { Authorization: `Bearer ${store.token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401 && path !== '/auth/login') {
      store.token = null; me = null; renderAuth();
      throw new Error('Please sign in again');
    }
    if (res.status === 204) return null;
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
    return data;
  }

  // ---------- shared renderers ----------
  const priorityPill = (p) => (p === 'urgent' || p === 'high') ? `<span class="pill p-${p}">${p === 'urgent' ? '⚡ ' : ''}${p}</span>` : `<span class="pill">${esc(p)}</span>`;
  function duePill(t) {
    if (!t.due_date) return '';
    const d = dayDiff(t.due_date);
    if (t.status !== 'done' && d < 0) return `<span class="pill overdue">⚠ Overdue · ${esc(fmtDue(t.due_date))}</span>`;
    if (t.status !== 'done' && d === 0) return '<span class="pill today">● Due today</span>';
    return `<span class="pill">📅 ${esc(fmtDue(t.due_date))}</span>`;
  }
  function taskItem(t, { compact = false } = {}) {
    return `<li class="task ${t.status === 'done' ? 'done' : ''}" data-id="${t.id}">
      <button class="check ${t.status === 'done' ? 'on' : ''}" data-act="toggle" aria-label="${t.status === 'done' ? 'Mark as not done' : 'Mark as done'}">${t.status === 'done' ? icon('check') : ''}</button>
      <div class="body">
        <div class="title">${esc(t.title)}</div>
        ${!compact && t.description ? `<div class="desc">${esc(t.description)}</div>` : ''}
        <div class="meta">
          <span class="pill cat">${esc(t.category)}</span>
          ${priorityPill(t.priority)}
          ${duePill(t)}
          ${t.estimate_minutes ? `<span class="pill">⏱ ${t.estimate_minutes} min</span>` : ''}
          ${!compact ? (t.tags || []).map((g) => `<span class="pill">#${esc(g)}</span>`).join('') : ''}
        </div>
      </div>
      <div class="actions">
        <button class="icon-btn" data-act="edit" aria-label="Edit task">${icon('edit')}</button>
        ${compact ? '' : `<button class="icon-btn" data-act="delete" aria-label="Delete task">${icon('trash')}</button>`}
      </div>
    </li>`;
  }
  const emptyState = (title, sub) => `<div class="empty"><strong>${esc(title)}</strong>${esc(sub)}</div>`;

  /** Wire task-list actions inside a container; `refresh` re-renders afterwards. */
  function bindTaskActions(container, tasksById, refresh) {
    container.addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-act]');
      const li = e.target.closest('.task');
      if (!btn || !li) return;
      const id = Number(li.dataset.id);
      const task = tasksById.get(id);
      try {
        if (btn.dataset.act === 'toggle') {
          const done = task.status !== 'done';
          await api(`/tasks/${id}/complete`, { method: 'POST', body: { done } });
          toast(done ? 'Nice work, task completed ✓' : 'Task reopened');
          refresh();
        } else if (btn.dataset.act === 'edit') {
          openTaskModal(task, refresh);
        } else if (btn.dataset.act === 'delete') {
          if (!confirm(`Delete "${task.title}"?`)) return;
          await api(`/tasks/${id}`, { method: 'DELETE' });
          toast('Task deleted');
          refresh();
        }
      } catch (err) { toast(err.message); }
    });
  }

  // ---------- charts (inline SVG, single axis, hover tooltips) ----------
  const tip = (() => {
    let el;
    return {
      show(text, x, y) {
        el ||= Object.assign(document.body.appendChild(document.createElement('div')), { className: 'tooltip' });
        el.textContent = text;
        el.style.left = `${Math.min(x + 12, window.innerWidth - el.offsetWidth - 8)}px`;
        el.style.top = `${y - 34}px`;
        el.style.opacity = 1;
      },
      hide() { if (el) el.style.opacity = 0; },
    };
  })();
  function bindTips(root) {
    $$('[data-tip]', root).forEach((n) => {
      n.addEventListener('mousemove', (e) => tip.show(n.dataset.tip, e.clientX, e.clientY));
      n.addEventListener('mouseleave', tip.hide);
    });
  }

  /**
   * Vertical bar chart for one series. Returns a placeholder; hydrateCharts()
   * renders the SVG at the container's real pixel width so text never scales.
   * data: [{label, value, tip}]
   */
  const chartData = new Map();
  let chartSeq = 0;
  function barChart(data, opts = {}) {
    const id = `c${++chartSeq}`;
    chartData.set(id, { data, opts });
    return `<div class="bar-chart" data-chart="${id}" style="height:${opts.height || 170}px"></div>`;
  }
  function hydrateCharts(root = document) {
    $$('.bar-chart', root).forEach((el) => {
      const spec = chartData.get(el.dataset.chart);
      if (!spec) return;
      el.innerHTML = renderBars(spec.data, { ...spec.opts, width: el.clientWidth || 600 });
      bindTips(el);
    });
  }
  window.addEventListener('resize', debounce(() => hydrateCharts(), 150));

  function renderBars(data, { height = 170, width = 600, unit = '' } = {}) {
    const W = width, H = height, padL = 26, padB = 22, padT = 10;
    const max = Math.max(1, ...data.map((d) => d.value));
    const step = Math.max(1, Math.ceil(max / 4));
    const top = step * Math.ceil(max / step);
    const innerW = W - padL, innerH = H - padB - padT;
    const bw = innerW / data.length;
    const barW = Math.max(3, Math.min(28, bw * 0.62));
    // Thin out x labels so they never collide (~44px per label).
    const labelEvery = Math.max(1, Math.ceil(44 / bw));
    let grid = '';
    for (let v = 0; v <= top; v += step) {
      const y = padT + innerH - (v / top) * innerH;
      grid += `<line class="grid-line" x1="${padL}" x2="${W}" y1="${y}" y2="${y}"/><text class="axis-label" x="${padL - 6}" y="${y + 4}" text-anchor="end">${v}</text>`;
    }
    const bars = data.map((d, i) => {
      const x = padL + i * bw + (bw - barW) / 2;
      const h = (d.value / top) * innerH;
      const y = padT + innerH - h;
      const r = Math.min(4, h / 2, barW / 2);
      // Rounded data end, square baseline.
      const path = h > 0
        ? `M${x},${padT + innerH} V${y + r} Q${x},${y} ${x + r},${y} H${x + barW - r} Q${x + barW},${y} ${x + barW},${y + r} V${padT + innerH} Z`
        : '';
      const fromEnd = data.length - 1 - i;
      const label = fromEnd % labelEvery === 0
        ? `<text class="axis-label" x="${x + barW / 2}" y="${H - 5}" text-anchor="middle">${esc(d.label)}</text>` : '';
      return `<g data-tip="${esc(d.tip || `${d.label}: ${d.value}${unit}`)}">
        <rect class="hit" x="${padL + i * bw}" y="${padT}" width="${bw}" height="${innerH}"/>
        ${path ? `<path class="bar" d="${path}"/>` : ''}${label}</g>`;
    }).join('');
    return `<svg class="chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Bar chart, see table view for values">${grid}${bars}</svg>`;
  }

  function tableView(headers, rows) {
    return `<details class="table-view"><summary>Show as table</summary><table class="data"><thead><tr>${headers.map((h, i) => `<th class="${i ? 'n' : ''}">${esc(h)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td class="${i ? 'n' : ''}">${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></details>`;
  }

  // ---------- shell & routing ----------
  const ROUTES = [
    { path: 'dashboard', label: 'Dashboard', icon: 'home' },
    { path: 'tasks', label: 'Tasks', icon: 'tasks' },
    { path: 'notes', label: 'Notes', icon: 'notes' },
    { path: 'search', label: 'Search', icon: 'search' },
    { path: 'analytics', label: 'Analytics', icon: 'chart' },
  ];
  const currentRoute = () => (location.hash.replace(/^#\/?/, '').split('?')[0] || 'dashboard');
  const routeParams = () => new URLSearchParams(location.hash.split('?')[1] || '');

  function renderShell() {
    const r = currentRoute();
    $('#app').innerHTML = `
      <div class="shell">
        <aside class="sidebar">
          <div class="brand"><span class="brand-mark">${icon('brain', 'width="18" height="18"')}</span>Echo</div>
          ${ROUTES.map((x) => `<a class="nav-link ${r === x.path ? 'active' : ''}" href="#/${x.path}">${icon(x.icon)}${x.label}</a>`).join('')}
          <div class="spacer"></div>
          <div class="user-chip">
            <div class="avatar">${esc((me.name || '?')[0].toUpperCase())}</div>
            <div class="who"><div><b>${esc(me.name)}</b></div><div class="muted small">${esc(me.email)}</div></div>
            <button class="icon-btn" id="logout" aria-label="Sign out" title="Sign out">${icon('logout')}</button>
          </div>
        </aside>
        <main class="main" id="view"></main>
        <nav class="bottom-nav">
          ${ROUTES.map((x) => `<a class="${r === x.path ? 'active' : ''}" href="#/${x.path}">${icon(x.icon)}${x.label}</a>`).join('')}
        </nav>
      </div>`;
    $('#logout').onclick = logout;
  }

  function topbar(title, subtitle = '', extra = '') {
    return `<div class="topbar">
      <div><h1>${title}</h1>${subtitle ? `<div class="muted">${subtitle}</div>` : ''}</div>
      ${extra}
    </div>`;
  }
  const globalSearch = () => `<form id="gsearch" role="search"><div class="search-input">${icon('search')}<input class="input" name="q" placeholder="Ask anything… e.g. “money stuff due this week”" aria-label="Smart search"></div></form>`;
  function bindGlobalSearch() {
    const f = $('#gsearch');
    if (f) f.onsubmit = (e) => { e.preventDefault(); const q = f.q.value.trim(); if (q) location.hash = `#/search?q=${encodeURIComponent(q)}`; };
  }

  async function route() {
    if (!me) return renderAuth();
    const r = currentRoute();
    if (!ROUTES.some((x) => x.path === r)) { location.hash = '#/dashboard'; return; }
    renderShell();
    const view = $('#view');
    view.innerHTML = '<div class="empty">Loading…</div>';
    try {
      await VIEWS[r](view);
      bindTips(view);
      hydrateCharts(view);
    } catch (err) {
      view.innerHTML = emptyState('Something went wrong', err.message);
    }
    window.scrollTo(0, 0);
  }

  // ---------- auth ----------
  function renderAuth(mode = 'login') {
    $('#app').innerHTML = `
      <div class="auth-wrap">
        <section class="auth-hero">
          <div class="brand" style="padding:0"><span class="brand-mark" style="background:rgba(255,255,255,.2)">${icon('brain', 'width="18" height="18"')}</span>Echo</div>
          <h1>Your tasks, notes and priorities, in one calm place.</h1>
          <p style="opacity:.9;margin:0">Echo learns what matters to you and helps you decide what to do next.</p>
          <ul>
            <li><span class="ico">${icon('search', 'width="18"')}</span><div><b>Smart search</b>Ask “money stuff due this week” and get the right things, even without the exact words.</div></li>
            <li><span class="ico">${icon('spark', 'width="18"')}</span><div><b>Auto-organised</b>Every task and note is categorised and prioritised as you type.</div></li>
            <li><span class="ico">${icon('chart', 'width="18"')}</span><div><b>What next?</b>A recommendation engine ranks your work by urgency, importance and effort.</div></li>
          </ul>
        </section>
        <section class="auth-panel">
          <form class="auth-card" id="auth-form" novalidate>
            <div class="tabs" role="tablist">
              <button type="button" role="tab" aria-selected="${mode === 'login'}" class="${mode === 'login' ? 'active' : ''}" data-mode="login">Sign in</button>
              <button type="button" role="tab" aria-selected="${mode === 'register'}" class="${mode === 'register' ? 'active' : ''}" data-mode="register">Create account</button>
            </div>
            <h2 style="font-size:1.4rem">${mode === 'login' ? 'Welcome back' : 'Get started for free'}</h2>
            ${mode === 'register' ? '<label class="field">Name<input class="input" name="name" autocomplete="name" required maxlength="80"></label>' : ''}
            <label class="field">Email<input class="input" name="email" type="email" autocomplete="email" required></label>
            <label class="field">Password<input class="input" name="password" type="password" autocomplete="${mode === 'login' ? 'current-password' : 'new-password'}" required minlength="8" placeholder="${mode === 'register' ? 'At least 8 characters' : ''}"></label>
            <div class="error" id="auth-error"></div>
            <button class="btn primary" type="submit">${mode === 'login' ? 'Sign in' : 'Create account'}</button>
          </form>
        </section>
      </div>`;
    $$('.tabs button').forEach((b) => (b.onclick = () => renderAuth(b.dataset.mode)));
    const form = $('#auth-form');
    form.onsubmit = async (e) => {
      e.preventDefault();
      const btn = form.querySelector('[type=submit]');
      btn.disabled = true;
      try {
        const body = Object.fromEntries(new FormData(form));
        const data = await api(`/auth/${mode}`, { method: 'POST', body });
        store.token = data.token;
        me = data.user;
        if (mode === 'register') await seedWelcome();
        location.hash = '#/dashboard';
        route();
      } catch (err) {
        $('#auth-error').textContent = err.message;
        btn.disabled = false;
      }
    };
  }

  /** Give new accounts a couple of starter items so the app isn't empty. */
  async function seedWelcome() {
    const items = [
      { title: 'Explore Echo: try the smart search', description: 'Search for “money stuff” or “anything health related”.', estimate_minutes: 5 },
      { title: 'Add your first real task', description: 'Type naturally, e.g. “Pay rent by Friday” and watch it get categorised.', estimate_minutes: 2 },
    ];
    for (const body of items) await api('/tasks', { method: 'POST', body }).catch(() => {});
  }

  async function logout() {
    try { await api('/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
    store.token = null; me = null;
    location.hash = '';
    renderAuth();
  }

  // ---------- modals ----------
  function modal(html, onMount) {
    const wrap = document.createElement('div');
    wrap.className = 'modal-backdrop';
    wrap.innerHTML = `<div class="modal" role="dialog" aria-modal="true">${html}</div>`;
    const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = (e) => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onKey);
    wrap.addEventListener('mousedown', (e) => { if (e.target === wrap) close(); });
    document.body.appendChild(wrap);
    $$('[data-close]', wrap).forEach((b) => (b.onclick = close));
    onMount(wrap, close);
    const first = wrap.querySelector('input, textarea');
    if (first) first.focus();
  }
  const catOptions = (sel, auto = true) => `${auto ? '<option value="">✨ Auto-detect</option>' : ''}${META.categories.map((c) => `<option ${c === sel ? 'selected' : ''}>${esc(c)}</option>`).join('')}`;

  function openTaskModal(task, onSaved) {
    const isNew = !task;
    const t = task || { title: '', description: '', priority: '', category: '', due_date: '', estimate_minutes: '', tags: [] };
    modal(`
      <form id="task-form">
        <div class="modal-head"><h2>${isNew ? 'New task' : 'Edit task'}</h2><button type="button" class="icon-btn" data-close aria-label="Close">${icon('x')}</button></div>
        <div class="form-grid">
          <label class="field full">Title<input class="input" name="title" required maxlength="200" value="${esc(t.title)}"></label>
          <label class="field full">Details<textarea class="input" name="description" maxlength="5000" style="min-height:80px">${esc(t.description)}</textarea></label>
          <div class="ai-preview full" id="ai-preview"></div>
          <label class="field">Category<select class="input" name="category">${catOptions(isNew ? '' : t.category, isNew || t.category_source === 'auto')}</select></label>
          <label class="field">Priority<select class="input" name="priority">${isNew ? '<option value="">✨ Suggest</option>' : ''}${META.priorities.map((p) => `<option ${p === t.priority ? 'selected' : ''}>${p}</option>`).join('')}</select></label>
          <label class="field">Due date<input class="input" type="date" name="due_date" value="${esc(t.due_date || '')}"></label>
          <label class="field">Estimate (minutes)<input class="input" type="number" min="1" max="1440" name="estimate_minutes" value="${esc(t.estimate_minutes || '')}"></label>
          <label class="field full">Tags<input class="input" name="tags" placeholder="comma, separated" value="${esc((t.tags || []).join(', '))}"></label>
        </div>
        <div class="error" id="task-error"></div>
        <div class="modal-foot">
          ${isNew ? '' : '<button type="button" class="btn danger" id="del-task">Delete</button>'}
          <div class="right"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">${isNew ? 'Add task' : 'Save'}</button></div>
        </div>
      </form>`, (root, close) => {
      const form = $('#task-form', root);
      if (!isNew && t.category_source === 'auto') form.category.value = '';
      const preview = debounce(async () => {
        const text = `${form.title.value} ${form.description.value}`.trim();
        const box = $('#ai-preview', root);
        if (text.length < 3) { box.innerHTML = ''; return; }
        try {
          const c = await api('/classify', { method: 'POST', body: { text } });
          box.innerHTML = aiPreviewHtml(c);
        } catch { /* ignore */ }
      }, 300);
      form.title.oninput = preview;
      form.description.oninput = preview;
      if (t.title) preview();
      form.onsubmit = async (e) => {
        e.preventDefault();
        const f = Object.fromEntries(new FormData(form));
        const body = {
          title: f.title, description: f.description, tags: f.tags,
          due_date: f.due_date || null,
          estimate_minutes: f.estimate_minutes ? Number(f.estimate_minutes) : null,
        };
        if (f.category) body.category = f.category;
        if (f.priority) body.priority = f.priority;
        if (isNew && !f.due_date) delete body.due_date; // let Echo infer "by Friday" etc.
        try {
          const res = isNew ? await api('/tasks', { method: 'POST', body }) : await api(`/tasks/${t.id}`, { method: 'PATCH', body });
          close();
          toast(isNew ? `Added to ${res.task.category}` : 'Task saved');
          onSaved && onSaved();
        } catch (err) { $('#task-error', root).textContent = err.message; }
      };
      const del = $('#del-task', root);
      if (del) del.onclick = async () => {
        if (!confirm(`Delete "${t.title}"?`)) return;
        await api(`/tasks/${t.id}`, { method: 'DELETE' });
        close(); toast('Task deleted'); onSaved && onSaved();
      };
    });
  }

  function aiPreviewHtml(c) {
    return `<span class="pill ai">✨ Echo suggests</span>
      <span class="pill cat" title="confidence ${Math.round(c.confidence * 100)}%">${esc(c.category)} · ${Math.round(c.confidence * 100)}%</span>
      ${priorityPill(c.suggestedPriority)}
      ${c.suggestedDueDate ? `<span class="pill">📅 ${esc(fmtDue(c.suggestedDueDate))}</span>` : ''}
      <span class="muted">${esc(c.priorityReason)}</span>`;
  }

  function openNoteModal(note, onSaved) {
    const isNew = !note;
    const n = note || { title: '', content: '', category: '', tags: [], pinned: false };
    modal(`
      <form id="note-form">
        <div class="modal-head"><h2>${isNew ? 'New note' : 'Edit note'}</h2><button type="button" class="icon-btn" data-close aria-label="Close">${icon('x')}</button></div>
        <div class="form-grid">
          <label class="field full">Title<input class="input" name="title" required maxlength="200" value="${esc(n.title)}"></label>
          <label class="field full">Content<textarea class="input" name="content" maxlength="20000" style="min-height:180px">${esc(n.content)}</textarea></label>
          <div class="ai-preview full" id="ai-preview"></div>
          <label class="field">Category<select class="input" name="category">${catOptions(n.category, true)}</select></label>
          <label class="field">Tags<input class="input" name="tags" placeholder="comma, separated" value="${esc((n.tags || []).join(', '))}"></label>
          <label class="row full small"><input type="checkbox" name="pinned" ${n.pinned ? 'checked' : ''}> Pin to top</label>
        </div>
        <div class="error" id="note-error"></div>
        <div class="modal-foot">
          ${isNew ? '' : '<button type="button" class="btn danger" id="del-note">Delete</button>'}
          <div class="right"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">${isNew ? 'Save note' : 'Save'}</button></div>
        </div>
      </form>`, (root, close) => {
      const form = $('#note-form', root);
      if (isNew || n.category_source === 'auto') form.category.value = '';
      const preview = debounce(async () => {
        const text = `${form.title.value} ${form.content.value}`.trim();
        const box = $('#ai-preview', root);
        if (text.length < 3) { box.innerHTML = ''; return; }
        try {
          const c = await api('/classify', { method: 'POST', body: { text } });
          box.innerHTML = `<span class="pill ai">✨ Auto category</span><span class="pill cat">${esc(c.category)} · ${Math.round(c.confidence * 100)}%</span>
            ${c.alternatives.map((a) => `<span class="pill">${esc(a.category)} ${Math.round(a.confidence * 100)}%</span>`).join('')}
            ${c.keywords.length ? `<span class="muted">from: ${c.keywords.map(esc).join(', ')}</span>` : ''}`;
        } catch { /* ignore */ }
      }, 300);
      form.title.oninput = preview;
      form.content.oninput = preview;
      if (n.title) preview();
      form.onsubmit = async (e) => {
        e.preventDefault();
        const f = Object.fromEntries(new FormData(form));
        const body = { title: f.title, content: f.content, tags: f.tags, pinned: !!f.pinned };
        if (f.category) body.category = f.category;
        try {
          const res = isNew ? await api('/notes', { method: 'POST', body }) : await api(`/notes/${n.id}`, { method: 'PATCH', body });
          close();
          toast(isNew ? `Note filed under ${res.note.category}` : 'Note saved');
          onSaved && onSaved();
        } catch (err) { $('#note-error', root).textContent = err.message; }
      };
      const del = $('#del-note', root);
      if (del) del.onclick = async () => {
        if (!confirm(`Delete "${n.title}"?`)) return;
        await api(`/notes/${n.id}`, { method: 'DELETE' });
        close(); toast('Note deleted'); onSaved && onSaved();
      };
    });
  }

  // ---------- views ----------
  const VIEWS = {
    async dashboard(view) {
      const d = await api('/dashboard');
      const all = [...d.overdue, ...d.dueToday, ...d.upcoming];
      const byId = new Map(all.map((t) => [t.id, t]));
      const recs = d.recommendations;
      const weekdays = d.week.map((w) => ({
        label: new Date(w.date + 'T00:00').toLocaleDateString(undefined, { weekday: 'short' }),
        value: w.completed,
        tip: `${fmtDate(w.date + 'T00:00')}: ${w.completed} completed`,
      }));
      view.innerHTML = `
        ${topbar(`${esc(d.greeting)}, ${esc(d.user.name.split(' ')[0])}`, new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }), globalSearch())}
        <div class="stats">
          <div class="stat"><div class="label">Open tasks</div><div class="value">${d.totals.open}</div><div class="sub">${d.totals.openMinutes ? `~${Math.round(d.totals.openMinutes / 6) / 10} h estimated` : 'across all categories'}</div></div>
          <div class="stat ${d.totals.dueToday ? '' : ''}"><div class="label">Due today</div><div class="value">${d.totals.dueToday}</div><div class="sub">${d.dueToday.length ? 'stay on it' : 'nothing pressing'}</div></div>
          <div class="stat ${d.totals.overdue ? 'alert' : ''}"><div class="label">${d.totals.overdue ? '⚠ ' : ''}Overdue</div><div class="value">${d.totals.overdue}</div><div class="sub">${d.totals.overdue ? 'needs attention' : 'all clear'}</div></div>
          <div class="stat"><div class="label">Done this week</div><div class="value">${d.totals.completedLast7}</div><div class="sub">${d.totals.streak ? `🔥 ${d.totals.streak}-day streak` : `${d.totals.completionRate}% completion rate`}</div></div>
          <div class="stat"><div class="label">Notes</div><div class="value">${d.totals.notes}</div><div class="sub">auto-categorised</div></div>
        </div>
        <div class="grid cols-2 section-gap">
          <div class="grid" style="align-content:start">
            <section class="card focus">
              <div class="card-head"><h2>${icon('spark', 'width="16" style="vertical-align:-2px"')} What to do next</h2><a class="btn sm" href="#/tasks?plan=1">Plan my time</a></div>
              <p class="muted" style="margin:0 0 4px">${esc(recs.focus)}</p>
              ${recs.recommendations.map((r, i) => `<div class="rec"><span class="rank">${i + 1}</span><div><div><b>${esc(r.title)}</b></div><div class="why">${r.reasons.map(esc).join(' · ')}</div></div></div>`).join('')}
            </section>
            <section class="card">
              <div class="card-head"><h2>Today & overdue</h2><button class="btn sm" id="dash-add">${icon('plus', 'width="15"')} Task</button></div>
              ${d.overdue.length + d.dueToday.length
                ? `<ul class="task-list" id="dash-today">${[...d.overdue, ...d.dueToday].map((t) => taskItem(t, { compact: true })).join('')}</ul>`
                : emptyState('Nothing due today', 'Enjoy the breathing room, or pull something forward.')}
              ${d.upcoming.length ? `<h2 class="section-gap" style="font-size:.9rem;color:var(--text-2)">Coming up</h2><ul class="task-list" id="dash-upcoming">${d.upcoming.map((t) => taskItem(t, { compact: true })).join('')}</ul>` : ''}
            </section>
          </div>
          <div class="grid" style="align-content:start">
            <section class="card">
              <div class="card-head"><h2>Completed, last 7 days</h2><a href="#/analytics" class="small">Analytics →</a></div>
              ${barChart(weekdays, { height: 150 })}
              ${tableView(['Day', 'Completed'], d.week.map((w) => [w.date, w.completed]))}
            </section>
            <section class="card">
              <div class="card-head"><h2>Insights</h2></div>
              ${d.insights.length ? `<ul class="insights">${d.insights.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>` : emptyState('No insights yet', 'Complete a few tasks and Echo will spot patterns.')}
            </section>
            <section class="card">
              <div class="card-head"><h2>Recent notes</h2><a href="#/notes" class="small">All notes →</a></div>
              ${d.recentNotes.length ? d.recentNotes.map((n) => `<div class="rec" style="padding:9px 0"><div style="min-width:0"><b>${esc(n.title)}</b> <span class="pill cat">${esc(n.category)}</span><div class="why" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(n.content)}</div></div></div>`).join('') : emptyState('No notes yet', 'Capture ideas, meeting notes or anything worth remembering.')}
            </section>
          </div>
        </div>`;
      bindGlobalSearch();
      const refresh = () => VIEWS.dashboard(view).then(() => { bindTips(view); hydrateCharts(view); });
      $('#dash-add').onclick = () => openTaskModal(null, refresh);
      ['#dash-today', '#dash-upcoming'].forEach((s) => { const el = $(s, view); if (el) bindTaskActions(el, byId, refresh); });
    },

    async tasks(view) {
      const params = routeParams();
      const state = VIEWS.tasks.state ||= { status: 'todo', category: '' };
      const { tasks } = await api('/tasks');
      const byId = new Map(tasks.map((t) => [t.id, t]));
      const cats = [...new Set(tasks.map((t) => t.category))].sort();

      const filtered = tasks
        .filter((t) => state.status === 'all' || t.status === state.status)
        .filter((t) => !state.category || t.category === state.category)
        .sort((a, b) => {
          if (a.status !== b.status) return a.status === 'done' ? 1 : -1;
          if (a.status === 'done') return String(b.completed_at).localeCompare(String(a.completed_at));
          const pr = { urgent: 0, high: 1, medium: 2, low: 3 };
          return (a.due_date || '9999').localeCompare(b.due_date || '9999') || pr[a.priority] - pr[b.priority];
        });
      const counts = { todo: tasks.filter((t) => t.status === 'todo').length, done: tasks.filter((t) => t.status === 'done').length };

      view.innerHTML = `
        ${topbar('Tasks', `${counts.todo} open · ${counts.done} completed`, `<button class="btn primary" id="new-task">${icon('plus', 'width="16"')} New task</button>`)}
        <section class="card">
          <form class="quick-add" id="quick-add" autocomplete="off">
            <input class="input" name="title" placeholder="Quick add: “Call the dentist tomorrow” or “Submit expense report ASAP”" aria-label="Quick add task" maxlength="200">
            <button class="btn primary" type="submit">Add</button>
          </form>
          <div class="ai-preview" id="qa-preview"><span class="muted">Echo categorises, prioritises and spots due dates as you type.</span></div>
        </section>
        <section class="card section-gap" id="plan-card" ${params.get('plan') ? '' : 'hidden'}>
          <div class="card-head"><h2>${icon('spark', 'width="16" style="vertical-align:-2px"')} Plan my time</h2></div>
          <div class="row"><span class="muted">I have</span>
            ${[15, 30, 60, 120].map((m) => `<button class="chip" data-min="${m}">${m < 60 ? `${m} min` : `${m / 60} h`}</button>`).join('')}
          </div>
          <div id="plan-out"></div>
        </section>
        <div class="toolbar section-gap">
          <div class="chips" role="group" aria-label="Status filter">
            ${[['todo', 'Open'], ['done', 'Completed'], ['all', 'All']].map(([v, l]) => `<button class="chip ${state.status === v ? 'active' : ''}" data-status="${v}">${l}</button>`).join('')}
          </div>
          <div class="row">
            <button class="btn sm" id="toggle-plan">${icon('spark', 'width="14"')} Plan my time</button>
            <select class="input" id="cat-filter" style="width:auto" aria-label="Category filter"><option value="">All categories</option>${cats.map((c) => `<option ${c === state.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
          </div>
        </div>
        <section class="card">
          ${filtered.length ? `<ul class="task-list" id="task-list">${filtered.map((t) => taskItem(t)).join('')}</ul>` : emptyState(state.status === 'done' ? 'Nothing completed yet' : 'No tasks here', 'Use quick add above to capture something.')}
        </section>`;

      const refresh = () => VIEWS.tasks(view);
      $('#new-task').onclick = () => openTaskModal(null, refresh);
      $$('[data-status]', view).forEach((b) => (b.onclick = () => { state.status = b.dataset.status; refresh(); }));
      $('#cat-filter').onchange = (e) => { state.category = e.target.value; refresh(); };
      const list = $('#task-list', view);
      if (list) bindTaskActions(list, byId, refresh);

      const qa = $('#quick-add');
      const qaPreview = debounce(async () => {
        const text = qa.title.value.trim();
        if (text.length < 3) { $('#qa-preview').innerHTML = '<span class="muted">Echo categorises, prioritises and spots due dates as you type.</span>'; return; }
        try { $('#qa-preview').innerHTML = aiPreviewHtml(await api('/classify', { method: 'POST', body: { text } })); } catch { /* ignore */ }
      }, 250);
      qa.title.oninput = qaPreview;
      qa.onsubmit = async (e) => {
        e.preventDefault();
        const title = qa.title.value.trim();
        if (!title) return;
        try {
          const { task } = await api('/tasks', { method: 'POST', body: { title } });
          toast(`Added to ${task.category} · ${task.priority} priority${task.due_date ? ` · due ${fmtDue(task.due_date).toLowerCase()}` : ''}`);
          refresh();
        } catch (err) { toast(err.message); }
      };

      $('#toggle-plan').onclick = () => { const c = $('#plan-card'); c.hidden = !c.hidden; };
      $$('[data-min]', view).forEach((b) => (b.onclick = async () => {
        $$('[data-min]', view).forEach((x) => x.classList.toggle('active', x === b));
        const r = await api(`/recommendations?minutes=${b.dataset.min}`);
        const p = r.plan;
        $('#plan-out').innerHTML = p.tasks.length
          ? `<p class="muted small" style="margin:12px 0 0">Best use of ${p.minutes} min (${p.used} min planned; tasks without an estimate count as 30 min):</p>
             ${p.tasks.map((t, i) => `<div class="rec"><span class="rank">${i + 1}</span><div><b>${esc(t.title)}</b> <span class="pill">⏱ ${t.estimate_minutes} min</span><div class="why">${t.reasons.map(esc).join(' · ')}</div></div></div>`).join('')}`
          : emptyState('Nothing fits', 'Try a longer slot or add estimates to your tasks.');
      }));
      if (params.get('plan')) $('[data-min="60"]', view).click();
    },

    async notes(view) {
      const state = VIEWS.notes.state ||= { category: '' };
      const { notes } = await api('/notes');
      const cats = [...new Set(notes.map((n) => n.category))].sort();
      const shown = notes.filter((n) => !state.category || n.category === state.category);
      view.innerHTML = `
        ${topbar('Notes', `${notes.length} note${notes.length === 1 ? '' : 's'}, filed automatically`, `<button class="btn primary" id="new-note">${icon('plus', 'width="16"')} New note</button>`)}
        <div class="toolbar">
          <div class="chips">
            <button class="chip ${!state.category ? 'active' : ''}" data-cat="">All</button>
            ${cats.map((c) => `<button class="chip ${state.category === c ? 'active' : ''}" data-cat="${esc(c)}">${esc(c)} · ${notes.filter((n) => n.category === c).length}</button>`).join('')}
          </div>
        </div>
        ${shown.length ? `<div class="notes-grid">${shown.map((n) => `
          <button class="card note" data-id="${n.id}">
            <div class="row" style="justify-content:space-between;flex-wrap:nowrap"><b style="overflow-wrap:anywhere">${esc(n.title)}</b>${n.pinned ? `<span class="muted" title="Pinned">${icon('pin', 'width="15"')}</span>` : ''}</div>
            <div class="content">${esc(n.content)}</div>
            <div class="foot"><span class="pill cat">${esc(n.category)}</span><span class="muted small">${fmtDate(n.updated_at)}</span></div>
          </button>`).join('')}</div>`
          : `<section class="card">${emptyState('No notes yet', 'Meeting notes, ideas, recipes: Echo files them for you.')}</section>`}`;
      const refresh = () => VIEWS.notes(view);
      $('#new-note').onclick = () => openNoteModal(null, refresh);
      $$('[data-cat]', view).forEach((b) => (b.onclick = () => { state.category = b.dataset.cat; refresh(); }));
      const byId = new Map(notes.map((n) => [n.id, n]));
      $$('.note', view).forEach((el) => (el.onclick = () => openNoteModal(byId.get(Number(el.dataset.id)), refresh)));
    },

    async search(view) {
      const q0 = routeParams().get('q') || '';
      const examples = ['money stuff', 'health appointments', 'urgent work due this week', 'overdue', 'things to buy', 'notes about learning', 'meetng'];
      view.innerHTML = `
        ${topbar('Smart search', 'Search by meaning, not just matching words. Typos and plain English welcome.')}
        <form id="search-form" role="search"><div class="search-input search-hero">${icon('search')}<input class="input" name="q" value="${esc(q0)}" placeholder="Try “money stuff” or “urgent work due this week”" aria-label="Search" autocomplete="off"></div></form>
        <div class="chips section-gap">${examples.map((e) => `<button class="chip" data-q="${esc(e)}">${esc(e)}</button>`).join('')}</div>
        <div id="results"></div>`;
      const form = $('#search-form');
      const run = async (q) => {
        const out = $('#results');
        if (!q.trim()) { out.innerHTML = ''; return; }
        try {
          const r = await api(`/search?q=${encodeURIComponent(q)}`);
          const understood = [
            ...r.understood.map((u) => `<span class="pill ai">${esc(u)}</span>`),
            ...r.concepts.map((c) => `<span class="pill cat">~ ${esc(c)}</span>`),
          ];
          out.innerHTML = `
            ${understood.length ? `<div class="understood">Understood as: ${understood.join('')}</div>` : ''}
            <div class="muted small" style="margin-top:8px">${r.total} result${r.total === 1 ? '' : 's'}</div>
            ${r.results.length ? r.results.map((x) => `
              <button class="result" data-type="${x.type}" data-id="${x.id}">
                <div class="row" style="justify-content:space-between;flex-wrap:nowrap">
                  <div class="row" style="min-width:0"><span class="pill">${x.type === 'task' ? '☑ Task' : '📝 Note'}</span><b style="overflow-wrap:anywhere">${esc(x.title)}</b></div>
                  <div class="score-bar" title="Relevance ${Math.round(x.score * 100)}%"><span style="width:${Math.min(100, Math.round(x.score * 100))}%"></span></div>
                </div>
                ${x.snippet ? `<div class="muted small" style="margin-top:4px">${esc(x.snippet)}</div>` : ''}
                <div class="row" style="margin-top:6px"><span class="pill cat">${esc(x.category)}</span>${x.type === 'task' ? `${priorityPill(x.priority)}${duePill(x)}${x.status === 'done' ? '<span class="pill">✓ done</span>' : ''}` : ''}</div>
                ${x.why.length ? `<div class="why">Why: ${x.why.map(esc).join(' · ')}</div>` : ''}
              </button>`).join('') : emptyState('No matches', 'Try different words; Echo also understands related concepts.')}`;
          $$('.result', out).forEach((el) => (el.onclick = async () => {
            const id = Number(el.dataset.id);
            if (el.dataset.type === 'task') {
              const { task } = await api(`/tasks/${id}`);
              openTaskModal(task, () => run(form.q.value));
            } else {
              const { notes } = await api('/notes');
              openNoteModal(notes.find((n) => n.id === id), () => run(form.q.value));
            }
          }));
        } catch (err) { out.innerHTML = emptyState('Search failed', err.message); }
      };
      const live = debounce(() => {
        history.replaceState(null, '', `#/search?q=${encodeURIComponent(form.q.value)}`);
        run(form.q.value);
      }, 250);
      form.q.oninput = live;
      form.onsubmit = (e) => { e.preventDefault(); run(form.q.value); };
      $$('[data-q]', view).forEach((b) => (b.onclick = () => { form.q.value = b.dataset.q; live(); }));
      form.q.focus();
      if (q0) run(q0);
    },

    async analytics(view) {
      const days = VIEWS.analytics.days || 14;
      const a = await api(`/analytics?days=${days}`);
      const T = a.totals;
      const timeline = a.timeline.map((d) => ({
        label: fmtDate(d.date + 'T00:00'),
        value: d.completed,
        tip: `${fmtDate(d.date + 'T00:00')}: ${d.completed} completed, ${d.created} created`,
      }));
      const maxCat = Math.max(1, ...a.byCategory.map((c) => c.open + c.done));
      const maxPri = Math.max(1, ...a.byPriority.map((p) => p.open + p.done));
      const hbars = (rows, max) => rows.map((r) => `
        <div class="hbar" data-tip="${esc(`${r.name}: ${r.open} open, ${r.done} completed`)}">
          <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.name)}</span>
          <div class="track">
            ${r.open ? `<div class="seg s1" style="width:${(r.open / max) * 100}%"></div>` : ''}
            ${r.done ? `<div class="seg s2" style="width:${(r.done / max) * 100}%"></div>` : ''}
          </div>
          <span class="num">${r.open + r.done}</span>
        </div>`).join('');
      const legend = '<div class="legend"><span><i style="background:var(--series-1)"></i>Open</span><span><i style="background:var(--series-2)"></i>Completed</span></div>';

      view.innerHTML = `
        ${topbar('Analytics', 'How your work is flowing', `<div class="chips">${[7, 14, 30, 90].map((d) => `<button class="chip ${d === days ? 'active' : ''}" data-days="${d}">${d} days</button>`).join('')}</div>`)}
        <div class="stats">
          <div class="stat"><div class="label">Completion rate</div><div class="value">${T.completionRate}%</div><div class="sub">${T.completed} of ${T.tasks} tasks</div></div>
          <div class="stat"><div class="label">This week</div><div class="value">${T.completedLast7}</div><div class="sub">${T.completedLast7 >= T.completedPrev7 ? '▲' : '▼'} vs ${T.completedPrev7} last week</div></div>
          <div class="stat"><div class="label">On-time rate</div><div class="value">${T.onTimeRate === null ? '—' : `${T.onTimeRate}%`}</div><div class="sub">tasks with deadlines</div></div>
          <div class="stat"><div class="label">Avg. time to finish</div><div class="value">${T.avgCompletionHours === null ? '—' : T.avgCompletionHours < 48 ? `${Math.round(T.avgCompletionHours)}h` : `${Math.round(T.avgCompletionHours / 24)}d`}</div><div class="sub">from creation to done</div></div>
          <div class="stat"><div class="label">Streak</div><div class="value">${T.streak}</div><div class="sub">consecutive days</div></div>
        </div>
        <section class="card section-gap">
          <div class="card-head"><h2>Tasks completed per day</h2><span class="muted small">last ${days} days</span></div>
          ${barChart(timeline, { height: 200 })}
          ${tableView(['Date', 'Completed', 'Created'], a.timeline.map((d) => [d.date, d.completed, d.created]))}
        </section>
        <div class="grid cols-2-even section-gap">
          <section class="card">
            <div class="card-head"><h2>By category</h2>${legend}</div>
            ${a.byCategory.length ? hbars(a.byCategory.filter((c) => c.open + c.done).map((c) => ({ name: c.category, ...c })), maxCat) : emptyState('No data yet', '')}
            ${tableView(['Category', 'Open', 'Completed', 'Notes'], a.byCategory.map((c) => [c.category, c.open, c.done, c.notes]))}
          </section>
          <section class="card">
            <div class="card-head"><h2>By priority</h2>${legend}</div>
            ${hbars(a.byPriority.map((p) => ({ name: p.priority[0].toUpperCase() + p.priority.slice(1), ...p })), maxPri)}
            ${tableView(['Priority', 'Open', 'Completed'], a.byPriority.map((p) => [p.priority, p.open, p.done]))}
          </section>
          <section class="card">
            <div class="card-head"><h2>Completions by weekday</h2></div>
            ${barChart(a.byWeekday.map((w) => ({ label: w.day, value: w.completed })), { height: 160 })}
            ${tableView(['Weekday', 'Completed'], a.byWeekday.map((w) => [w.day, w.completed]))}
          </section>
          <section class="card">
            <div class="card-head"><h2>Insights</h2></div>
            ${a.insights.length ? `<ul class="insights">${a.insights.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>` : emptyState('Not enough data yet', 'Insights appear as you complete tasks.')}
          </section>
        </div>`;
      $$('[data-days]', view).forEach((b) => (b.onclick = () => { VIEWS.analytics.days = Number(b.dataset.days); VIEWS.analytics(view).then(() => { bindTips(view); hydrateCharts(view); }); }));
    },
  };

  // ---------- boot ----------
  window.addEventListener('hashchange', route);
  (async () => {
    try { META = await api('/meta'); } catch { /* defaults */ }
    if (store.token) {
      try { me = (await api('/auth/me')).user; } catch { me = null; }
    }
    route();
  })();
})();
