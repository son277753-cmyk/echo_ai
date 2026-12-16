/* Echo front end. No framework, no build step. */
(() => {
  'use strict';

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const debounce = (fn, ms) => { let t; return (...a) => { clearTimeout(t); t = setTimeout(() => fn(...a), ms); }; };
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);

  const pad = (n) => String(n).padStart(2, '0');
  const isoToday = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const parseDay = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d); };
  const dayDiff = (iso) => Math.round((parseDay(iso) - parseDay(isoToday())) / 86400000);
  const fmtDay = (iso) => parseDay(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  function fmtDue(iso) {
    const d = dayDiff(iso);
    if (d === 0) return 'today';
    if (d === 1) return 'tomorrow';
    if (d === -1) return 'yesterday';
    if (d > 1 && d < 7) return parseDay(iso).toLocaleDateString(undefined, { weekday: 'short' });
    return fmtDay(iso);
  }
  const fmtMinutes = (m) => (m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? ` ${m % 60}m` : ''}` : `${m}m`);

  function toast(msg) {
    const el = $('#toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => el.classList.remove('show'), 2000);
  }

  // ---------- API (HTTP when served, in-process in the packaged apps) ----------
  const store = {
    get token() { return localStorage.getItem('echo.token'); },
    set token(v) { v ? localStorage.setItem('echo.token', v) : localStorage.removeItem('echo.token'); },
  };
  let me = null;
  let META = { categories: [], priorities: ['low', 'medium', 'high', 'urgent'] };

  async function request(path, method, body) {
    if (window.EchoLocal) {
      const url = new URL(path, 'http://local');
      return window.EchoLocal.handle({
        method,
        path: url.pathname,
        query: Object.fromEntries(url.searchParams),
        body: body ? JSON.parse(JSON.stringify(body)) : undefined,
        token: store.token,
      });
    }
    const res = await fetch(`/api${path}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(store.token ? { Authorization: `Bearer ${store.token}` } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: res.status === 204 ? null : await res.json().catch(() => ({})) };
  }

  async function api(path, { method = 'GET', body } = {}) {
    const { status, body: data } = await request(path, method, body);
    if (status === 401 && !path.startsWith('/auth/login')) {
      store.token = null; me = null; renderAuth();
      throw new Error('Please sign in again');
    }
    if (status >= 400) throw new Error((data && data.error) || `Request failed (${status})`);
    return data;
  }

  // ---------- shared pieces ----------
  function taskTags(t) {
    const tags = [`<span class="tag">${esc(t.category)}</span>`];
    if (t.priority !== 'medium') tags.push(`<span class="tag ${t.priority}">${cap(t.priority)}</span>`);
    if (t.due_date) {
      const d = dayDiff(t.due_date);
      if (t.status !== 'done' && d < 0) tags.push(`<span class="tag overdue">Overdue, due ${esc(fmtDue(t.due_date))}</span>`);
      else if (t.status !== 'done' && d === 0) tags.push('<span class="tag today">Due today</span>');
      else tags.push(`<span class="tag">Due ${esc(fmtDue(t.due_date))}</span>`);
    }
    if (t.estimate_minutes) tags.push(`<span class="tag">${fmtMinutes(t.estimate_minutes)}</span>`);
    return tags.join('');
  }

  function taskItem(t, { compact = false } = {}) {
    return `<li class="task ${t.status === 'done' ? 'done' : ''}" data-id="${t.id}">
      <input type="checkbox" data-act="toggle" ${t.status === 'done' ? 'checked' : ''} aria-label="Done">
      <div class="body">
        <div class="title">${esc(t.title)}</div>
        ${!compact && t.description ? `<div class="desc">${esc(t.description)}</div>` : ''}
        <div class="meta">${taskTags(t)}${!compact ? (t.tags || []).map((g) => `<span class="tag">#${esc(g)}</span>`).join('') : ''}</div>
      </div>
      <div class="actions">
        <button class="btn link" data-act="edit">Edit</button>
        ${compact ? '' : '<button class="btn link" data-act="delete">Delete</button>'}
      </div>
    </li>`;
  }
  const empty = (text) => `<div class="empty">${esc(text)}</div>`;

  function bindTaskActions(container, tasksById, refresh) {
    container.addEventListener('click', async (e) => {
      const el = e.target.closest('[data-act]');
      const li = e.target.closest('.task');
      if (!el || !li) return;
      const task = tasksById.get(Number(li.dataset.id));
      try {
        if (el.dataset.act === 'toggle') {
          const done = el.checked;
          await api(`/tasks/${task.id}/complete`, { method: 'POST', body: { done } });
          toast(done ? 'Task completed' : 'Task reopened');
          refresh();
        } else if (el.dataset.act === 'edit') {
          openTaskModal(task, refresh);
        } else if (el.dataset.act === 'delete') {
          if (!confirm(`Delete "${task.title}"?`)) return;
          await api(`/tasks/${task.id}`, { method: 'DELETE' });
          toast('Task deleted');
          refresh();
        }
      } catch (err) { toast(err.message); }
    });
  }

  // ---------- charts ----------
  const tip = (() => {
    let el;
    return {
      show(text, x, y) {
        el ||= Object.assign(document.body.appendChild(document.createElement('div')), { className: 'tooltip' });
        el.textContent = text;
        el.style.left = `${Math.min(x + 12, window.innerWidth - el.offsetWidth - 8)}px`;
        el.style.top = `${y - 30}px`;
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

  // Charts render at the container's real pixel width so text never scales.
  const chartData = new Map();
  let chartSeq = 0;
  function barChart(data, height = 160) {
    const id = `c${++chartSeq}`;
    chartData.set(id, data);
    return `<div class="bar-chart" data-chart="${id}" style="height:${height}px"></div>`;
  }
  function hydrateCharts(root = document) {
    $$('.bar-chart', root).forEach((el) => {
      const data = chartData.get(el.dataset.chart);
      if (!data) return;
      el.innerHTML = renderBars(data, el.clientWidth || 600, el.clientHeight || 160);
      bindTips(el);
    });
  }
  window.addEventListener('resize', debounce(() => hydrateCharts(), 150));

  function renderBars(data, W, H) {
    const padL = 24, padB = 20, padT = 8;
    const max = Math.max(1, ...data.map((d) => d.value));
    const step = Math.max(1, Math.ceil(max / 4));
    const top = step * Math.ceil(max / step);
    const innerW = W - padL, innerH = H - padB - padT;
    const bw = innerW / data.length;
    const barW = Math.max(3, Math.min(26, bw * 0.6));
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
      const r = Math.min(3, h / 2, barW / 2);
      const path = h > 0 ? `M${x},${padT + innerH} V${y + r} Q${x},${y} ${x + r},${y} H${x + barW - r} Q${x + barW},${y} ${x + barW},${y + r} V${padT + innerH} Z` : '';
      const label = (data.length - 1 - i) % labelEvery === 0
        ? `<text class="axis-label" x="${x + barW / 2}" y="${H - 4}" text-anchor="middle">${esc(d.label)}</text>` : '';
      return `<g data-tip="${esc(d.tip || `${d.label}: ${d.value}`)}"><rect class="hit" x="${padL + i * bw}" y="${padT}" width="${bw}" height="${innerH}"/>${path ? `<path class="bar" d="${path}"/>` : ''}${label}</g>`;
    }).join('');
    return `<svg class="chart" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" role="img" aria-label="Bar chart; values in the table below">${grid}${bars}</svg>`;
  }

  function tableView(headers, rows) {
    return `<details class="table-view"><summary>Show table</summary><table class="data"><thead><tr>${headers.map((h, i) => `<th class="${i ? 'n' : ''}">${esc(h)}</th>`).join('')}</tr></thead>
      <tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td class="${i ? 'n' : ''}">${esc(c)}</td>`).join('')}</tr>`).join('')}</tbody></table></details>`;
  }

  // ---------- shell & routing ----------
  const ROUTES = [
    { path: 'dashboard', label: 'Today' },
    { path: 'tasks', label: 'Tasks' },
    { path: 'notes', label: 'Notes' },
    { path: 'search', label: 'Search' },
    { path: 'analytics', label: 'Stats' },
  ];
  const currentRoute = () => (location.hash.replace(/^#\/?/, '').split('?')[0] || 'dashboard');
  const routeParams = () => new URLSearchParams(location.hash.split('?')[1] || '');

  function renderShell() {
    const r = currentRoute();
    $('#app').innerHTML = `
      <div class="shell">
        <aside class="sidebar">
          <div class="brand">Echo</div>
          ${ROUTES.map((x) => `<a class="nav-link ${r === x.path ? 'active' : ''}" href="#/${x.path}">${x.label}</a>`).join('')}
          <div class="spacer"></div>
          <div class="account">
            <div class="name">${esc(me.name)}</div>
            <div class="email">${esc(me.email)}</div>
            <button class="btn sm" data-logout>Sign out</button>
          </div>
        </aside>
        <main class="main" id="view"></main>
        <nav class="bottom-nav">${ROUTES.map((x) => `<a class="${r === x.path ? 'active' : ''}" href="#/${x.path}">${x.label}</a>`).join('')}</nav>
      </div>`;
  }

  const topbar = (title, subtitle = '', extra = '') => `<div class="topbar">
      <div><h1>${title}</h1>${subtitle ? `<div class="muted small">${subtitle}</div>` : ''}</div>${extra}</div>`;

  async function route() {
    if (!me) return renderAuth();
    const r = currentRoute();
    if (!ROUTES.some((x) => x.path === r)) { location.hash = '#/dashboard'; return; }
    renderShell();
    const view = $('#view');
    view.innerHTML = empty('Loading…');
    try {
      await VIEWS[r](view);
      afterRender(view);
    } catch (err) {
      view.innerHTML = empty(`Could not load this page: ${err.message}`);
    }
    window.scrollTo(0, 0);
  }
  function afterRender(view) {
    bindTips(view);
    hydrateCharts(view);
    $$('[data-logout]').forEach((b) => (b.onclick = logout));
  }
  const rerender = (name, view) => () => VIEWS[name](view).then(() => afterRender(view));

  // ---------- auth ----------
  function renderAuth(mode = 'login') {
    const login = mode === 'login';
    $('#app').innerHTML = `
      <div class="auth">
        <form id="auth-form" novalidate>
          <div class="brand">Echo</div>
          <div class="muted">${login ? 'Sign in to your account.' : 'Create an account.'}</div>
          ${login ? '' : '<label class="field">Name<input class="input" name="name" autocomplete="name" required maxlength="80"></label>'}
          <label class="field">Email<input class="input" name="email" type="email" autocomplete="email" required></label>
          <label class="field">Password<input class="input" name="password" type="password" autocomplete="${login ? 'current-password' : 'new-password'}" required minlength="8" ${login ? '' : 'placeholder="At least 8 characters"'}></label>
          <div class="error" id="auth-error"></div>
          <button class="btn primary" type="submit">${login ? 'Sign in' : 'Create account'}</button>
          <div class="switch">${login ? 'No account yet?' : 'Already have an account?'} <a href="#" id="switch-mode">${login ? 'Create one' : 'Sign in'}</a></div>
          ${window.EchoLocal ? '<div class="muted small">Accounts and data are stored on this device only.</div>' : ''}
        </form>
      </div>`;
    $('#switch-mode').onclick = (e) => { e.preventDefault(); renderAuth(login ? 'register' : 'login'); };
    const form = $('#auth-form');
    form.onsubmit = async (e) => {
      e.preventDefault();
      const btn = form.querySelector('[type=submit]');
      btn.disabled = true;
      try {
        const data = await api(`/auth/${mode}`, { method: 'POST', body: Object.fromEntries(new FormData(form)) });
        store.token = data.token;
        me = data.user;
        if (location.hash && location.hash !== '#/dashboard') location.hash = '#/dashboard';
        else route();
      } catch (err) {
        $('#auth-error').textContent = err.message;
        btn.disabled = false;
      }
    };
    $('input', form).focus();
  }

  async function logout() {
    try { await api('/auth/logout', { method: 'POST' }); } catch { /* ignore */ }
    store.token = null; me = null;
    history.replaceState(null, '', location.pathname);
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
  const catOptions = (selected) => `<option value="">Automatic</option>${META.categories.map((c) => `<option ${c === selected ? 'selected' : ''}>${esc(c)}</option>`).join('')}`;

  function detectedText(c) {
    const parts = [`${c.category} (${Math.round(c.confidence * 100)}%)`, `${c.suggestedPriority} priority`];
    if (c.suggestedDueDate) parts.push(`due ${fmtDue(c.suggestedDueDate)}`);
    return `Detected: ${parts.map(esc).join(', ')}`;
  }

  function livePreview(root, fields, box, render) {
    const run = debounce(async () => {
      const text = fields.map((f) => f.value).join(' ').trim();
      if (text.length < 3) { box.textContent = ''; return; }
      try { box.innerHTML = render(await api('/classify', { method: 'POST', body: { text } })); } catch { /* ignore */ }
    }, 300);
    fields.forEach((f) => f.addEventListener('input', run));
    run();
  }

  function openTaskModal(task, onSaved) {
    const isNew = !task;
    const t = task || { title: '', description: '', priority: '', category: '', due_date: '', estimate_minutes: '', tags: [] };
    const auto = isNew || t.category_source === 'auto';
    modal(`
      <form id="task-form">
        <div class="modal-head"><h2>${isNew ? 'New task' : 'Edit task'}</h2><button type="button" class="btn link" data-close>Close</button></div>
        <div class="form-grid">
          <label class="field full">Title<input class="input" name="title" required maxlength="200" value="${esc(t.title)}"></label>
          <label class="field full">Details<textarea class="input" name="description" maxlength="5000" style="min-height:70px">${esc(t.description)}</textarea></label>
          <div class="detected full" id="detected"></div>
          <label class="field">Category<select class="input" name="category">${catOptions(auto ? '' : t.category)}</select></label>
          <label class="field">Priority<select class="input" name="priority">${isNew ? '<option value="">Automatic</option>' : ''}${META.priorities.map((p) => `<option value="${p}" ${p === t.priority ? 'selected' : ''}>${cap(p)}</option>`).join('')}</select></label>
          <label class="field">Due date<input class="input" type="date" name="due_date" value="${esc(t.due_date || '')}"></label>
          <label class="field">Estimate (minutes)<input class="input" type="number" min="1" max="1440" name="estimate_minutes" value="${esc(t.estimate_minutes || '')}"></label>
          <label class="field full">Tags<input class="input" name="tags" placeholder="comma separated" value="${esc((t.tags || []).join(', '))}"></label>
        </div>
        <div class="error" id="form-error"></div>
        <div class="modal-foot">
          ${isNew ? '' : '<button type="button" class="btn danger" id="delete">Delete</button>'}
          <div class="right"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Save</button></div>
        </div>
      </form>`, (root, close) => {
      const form = $('#task-form', root);
      livePreview(root, [form.title, form.description], $('#detected', root), detectedText);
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
        if (isNew && !f.due_date) delete body.due_date; // let the title set it ("by Friday")
        try {
          if (isNew) await api('/tasks', { method: 'POST', body });
          else await api(`/tasks/${t.id}`, { method: 'PATCH', body });
          close();
          toast(isNew ? 'Task added' : 'Task saved');
          onSaved && onSaved();
        } catch (err) { $('#form-error', root).textContent = err.message; }
      };
      const del = $('#delete', root);
      if (del) del.onclick = async () => {
        if (!confirm(`Delete "${t.title}"?`)) return;
        await api(`/tasks/${t.id}`, { method: 'DELETE' });
        close(); toast('Task deleted'); onSaved && onSaved();
      };
    });
  }

  function openNoteModal(note, onSaved) {
    const isNew = !note;
    const n = note || { title: '', content: '', category: '', tags: [], pinned: false };
    const auto = isNew || n.category_source === 'auto';
    modal(`
      <form id="note-form">
        <div class="modal-head"><h2>${isNew ? 'New note' : 'Edit note'}</h2><button type="button" class="btn link" data-close>Close</button></div>
        <div class="form-grid">
          <label class="field full">Title<input class="input" name="title" required maxlength="200" value="${esc(n.title)}"></label>
          <label class="field full">Text<textarea class="input" name="content" maxlength="20000" style="min-height:170px">${esc(n.content)}</textarea></label>
          <div class="detected full" id="detected"></div>
          <label class="field">Category<select class="input" name="category">${catOptions(auto ? '' : n.category)}</select></label>
          <label class="field">Tags<input class="input" name="tags" placeholder="comma separated" value="${esc((n.tags || []).join(', '))}"></label>
          <label class="check-row full"><input type="checkbox" name="pinned" ${n.pinned ? 'checked' : ''}> Pin to top</label>
        </div>
        <div class="error" id="form-error"></div>
        <div class="modal-foot">
          ${isNew ? '' : '<button type="button" class="btn danger" id="delete">Delete</button>'}
          <div class="right"><button type="button" class="btn" data-close>Cancel</button><button class="btn primary" type="submit">Save</button></div>
        </div>
      </form>`, (root, close) => {
      const form = $('#note-form', root);
      livePreview(root, [form.title, form.content], $('#detected', root),
        (c) => esc(`Detected category: ${c.category} (${Math.round(c.confidence * 100)}%)`));
      form.onsubmit = async (e) => {
        e.preventDefault();
        const f = Object.fromEntries(new FormData(form));
        const body = { title: f.title, content: f.content, tags: f.tags, pinned: !!f.pinned };
        if (f.category) body.category = f.category;
        try {
          if (isNew) await api('/notes', { method: 'POST', body });
          else await api(`/notes/${n.id}`, { method: 'PATCH', body });
          close();
          toast('Note saved');
          onSaved && onSaved();
        } catch (err) { $('#form-error', root).textContent = err.message; }
      };
      const del = $('#delete', root);
      if (del) del.onclick = async () => {
        if (!confirm(`Delete "${n.title}"?`)) return;
        await api(`/notes/${n.id}`, { method: 'DELETE' });
        close(); toast('Note deleted'); onSaved && onSaved();
      };
    });
  }

  function nextUpList(recs) {
    if (!recs.recommendations.length) return empty('No open tasks.');
    return `<ol class="next">${recs.recommendations.map((r) => `<li><div>${esc(r.title)}</div><div class="muted small">${r.reasons.map(esc).join(', ')}</div></li>`).join('')}</ol>`;
  }

  // ---------- views ----------
  const VIEWS = {
    async dashboard(view) {
      const d = await api('/dashboard');
      const listed = [...d.overdue, ...d.dueToday, ...d.upcoming];
      const byId = new Map(listed.map((t) => [t.id, t]));
      const T = d.totals;
      view.innerHTML = `
        ${topbar('Today', esc(new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' })),
          `<form id="gsearch" role="search"><input class="input" name="q" placeholder="Search tasks and notes" aria-label="Search"></form>`)}
        <div class="stats">
          <div class="stat"><div class="label">Open tasks</div><div class="value">${T.open}</div>${T.openMinutes ? `<div class="sub">about ${fmtMinutes(T.openMinutes)} estimated</div>` : ''}</div>
          <div class="stat"><div class="label">Due today</div><div class="value">${T.dueToday}</div></div>
          <div class="stat ${T.overdue ? 'alert' : ''}"><div class="label">Overdue</div><div class="value">${T.overdue}</div></div>
          <div class="stat"><div class="label">Done, last 7 days</div><div class="value">${T.completedLast7}</div><div class="sub">${T.completedPrev7} the week before</div></div>
        </div>
        <div class="grid cols-2 section-gap">
          <div class="grid" style="align-content:start">
            <section class="card">
              <div class="card-head"><h2>Due</h2><button class="btn sm" id="add-task">New task</button></div>
              ${d.overdue.length + d.dueToday.length
                ? `<ul class="task-list" id="due-now">${[...d.overdue, ...d.dueToday].map((t) => taskItem(t, { compact: true })).join('')}</ul>`
                : empty('Nothing due today.')}
              ${d.upcoming.length ? `<h2 class="section-gap muted">Coming up</h2><ul class="task-list" id="upcoming">${d.upcoming.map((t) => taskItem(t, { compact: true })).join('')}</ul>` : ''}
            </section>
            <section class="card">
              <div class="card-head"><h2>Suggested order</h2><a class="small" href="#/tasks?plan=1">Plan a time slot</a></div>
              ${nextUpList(d.recommendations)}
            </section>
          </div>
          <div class="grid" style="align-content:start">
            <section class="card">
              <div class="card-head"><h2>Completed per day</h2><a class="small" href="#/analytics">All stats</a></div>
              ${barChart(d.week.map((w) => ({ label: parseDay(w.date).toLocaleDateString(undefined, { weekday: 'short' }), value: w.completed, tip: `${fmtDay(w.date)}: ${w.completed}` })), 140)}
              ${tableView(['Day', 'Completed'], d.week.map((w) => [w.date, w.completed]))}
            </section>
            <section class="card">
              <div class="card-head"><h2>Recent notes</h2><a class="small" href="#/notes">All notes</a></div>
              ${d.recentNotes.length ? d.recentNotes.map((n) => `<div class="list-row"><div>${esc(n.title)} <span class="tag">${esc(n.category)}</span></div><div class="sub" style="white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(n.content)}</div></div>`).join('') : empty('No notes yet.')}
            </section>
            <div class="small muted mobile-only" style="text-align:right">${esc(me.email)} &middot; <button class="btn link small" data-logout>Sign out</button></div>
          </div>
        </div>`;
      const refresh = rerender('dashboard', view);
      const f = $('#gsearch', view);
      f.onsubmit = (e) => { e.preventDefault(); const q = f.q.value.trim(); if (q) location.hash = `#/search?q=${encodeURIComponent(q)}`; };
      $('#add-task', view).onclick = () => openTaskModal(null, refresh);
      ['#due-now', '#upcoming'].forEach((s) => { const el = $(s, view); if (el) bindTaskActions(el, byId, refresh); });
    },

    async tasks(view) {
      const params = routeParams();
      const state = VIEWS.tasks.state ||= { status: 'todo', category: '' };
      const { tasks } = await api('/tasks');
      const byId = new Map(tasks.map((t) => [t.id, t]));
      const cats = [...new Set(tasks.map((t) => t.category))].sort();
      const rank = { urgent: 0, high: 1, medium: 2, low: 3 };
      const shown = tasks
        .filter((t) => state.status === 'all' || t.status === state.status)
        .filter((t) => !state.category || t.category === state.category)
        .sort((a, b) => {
          if (a.status !== b.status) return a.status === 'done' ? 1 : -1;
          if (a.status === 'done') return String(b.completed_at).localeCompare(String(a.completed_at));
          return (a.due_date || '9999').localeCompare(b.due_date || '9999') || rank[a.priority] - rank[b.priority];
        });
      const open = tasks.filter((t) => t.status === 'todo').length;

      view.innerHTML = `
        ${topbar('Tasks', `${open} open, ${tasks.length - open} done`, '<button class="btn primary" id="new-task">New task</button>')}
        <section class="card">
          <form class="quick-add" id="quick-add" autocomplete="off">
            <input class="input" name="title" placeholder="Add a task, e.g. Pay rent by Friday" aria-label="Add a task" maxlength="200">
            <button class="btn primary" type="submit">Add</button>
          </form>
          <div class="detected" id="qa-detected"></div>
        </section>
        <section class="card section-gap" id="plan" ${params.get('plan') ? '' : 'hidden'}>
          <div class="card-head"><h2>Plan a time slot</h2></div>
          <div class="row"><span class="muted small">Time available:</span>${[15, 30, 60, 120].map((m) => `<button class="chip" data-min="${m}">${fmtMinutes(m)}</button>`).join('')}</div>
          <div id="plan-out"></div>
        </section>
        <div class="toolbar section-gap">
          <div class="chips">${[['todo', 'Open'], ['done', 'Done'], ['all', 'All']].map(([v, l]) => `<button class="chip ${state.status === v ? 'active' : ''}" data-status="${v}">${l}</button>`).join('')}</div>
          <div class="row">
            <button class="btn sm" id="toggle-plan">Plan a time slot</button>
            <select class="input" id="cat-filter" style="width:auto" aria-label="Category"><option value="">All categories</option>${cats.map((c) => `<option ${c === state.category ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select>
          </div>
        </div>
        <section class="card">
          ${shown.length ? `<ul class="task-list" id="task-list">${shown.map((t) => taskItem(t)).join('')}</ul>` : empty(state.status === 'done' ? 'No completed tasks.' : 'No tasks.')}
        </section>`;

      const refresh = rerender('tasks', view);
      $('#new-task', view).onclick = () => openTaskModal(null, refresh);
      $$('[data-status]', view).forEach((b) => (b.onclick = () => { state.status = b.dataset.status; refresh(); }));
      $('#cat-filter', view).onchange = (e) => { state.category = e.target.value; refresh(); };
      const list = $('#task-list', view);
      if (list) bindTaskActions(list, byId, refresh);

      const qa = $('#quick-add', view);
      livePreview(view, [qa.title], $('#qa-detected', view), detectedText);
      qa.onsubmit = async (e) => {
        e.preventDefault();
        const title = qa.title.value.trim();
        if (!title) return;
        try {
          const { task } = await api('/tasks', { method: 'POST', body: { title } });
          toast(`Added to ${task.category}`);
          refresh();
        } catch (err) { toast(err.message); }
      };

      $('#toggle-plan', view).onclick = () => { const c = $('#plan', view); c.hidden = !c.hidden; };
      $$('[data-min]', view).forEach((b) => (b.onclick = async () => {
        $$('[data-min]', view).forEach((x) => x.classList.toggle('active', x === b));
        const { plan } = await api(`/recommendations?minutes=${b.dataset.min}`);
        $('#plan-out', view).innerHTML = plan.tasks.length
          ? `<div class="muted small" style="margin:10px 0 4px">${fmtMinutes(plan.used)} of ${fmtMinutes(plan.minutes)} planned. Tasks without an estimate count as 30m.</div>
             <ol class="next">${plan.tasks.map((t) => `<li><div>${esc(t.title)} <span class="tag">${fmtMinutes(t.estimate_minutes)}</span></div><div class="muted small">${t.reasons.map(esc).join(', ')}</div></li>`).join('')}</ol>`
          : empty('Nothing fits in that time.');
      }));
      if (params.get('plan')) $('[data-min="60"]', view).click();
    },

    async notes(view) {
      const state = VIEWS.notes.state ||= { category: '' };
      const { notes } = await api('/notes');
      const cats = [...new Set(notes.map((n) => n.category))].sort();
      const shown = notes.filter((n) => !state.category || n.category === state.category);
      view.innerHTML = `
        ${topbar('Notes', `${notes.length} note${notes.length === 1 ? '' : 's'}`, '<button class="btn primary" id="new-note">New note</button>')}
        ${cats.length > 1 ? `<div class="toolbar"><div class="chips">
          <button class="chip ${!state.category ? 'active' : ''}" data-cat="">All</button>
          ${cats.map((c) => `<button class="chip ${state.category === c ? 'active' : ''}" data-cat="${esc(c)}">${esc(c)} (${notes.filter((n) => n.category === c).length})</button>`).join('')}
        </div></div>` : ''}
        ${shown.length ? `<div class="notes-grid">${shown.map((n) => `
          <button class="card note" data-id="${n.id}">
            <b style="overflow-wrap:anywhere">${esc(n.title)}</b>
            <div class="content">${esc(n.content)}</div>
            <div class="foot"><span>${esc(n.category)}${n.pinned ? ' &middot; pinned' : ''}</span><span>${fmtDay(n.updated_at.slice(0, 10))}</span></div>
          </button>`).join('')}</div>`
          : `<section class="card">${empty('No notes yet.')}</section>`}`;
      const refresh = rerender('notes', view);
      $('#new-note', view).onclick = () => openNoteModal(null, refresh);
      $$('[data-cat]', view).forEach((b) => (b.onclick = () => { state.category = b.dataset.cat; refresh(); }));
      const byId = new Map(notes.map((n) => [n.id, n]));
      $$('.note', view).forEach((el) => (el.onclick = () => openNoteModal(byId.get(Number(el.dataset.id)), refresh)));
    },

    async search(view) {
      const q0 = routeParams().get('q') || '';
      view.innerHTML = `
        ${topbar('Search', 'Matches related words and typos, and understands phrases like "overdue", "due this week" or "urgent".')}
        <form id="search-form" role="search" class="search-big"><input class="input" name="q" value="${esc(q0)}" placeholder="Search tasks and notes" aria-label="Search" autocomplete="off"></form>
        <div id="results"></div>`;
      const form = $('#search-form', view);
      const run = async (q) => {
        const out = $('#results', view);
        if (!q.trim()) { out.innerHTML = ''; return; }
        try {
          const r = await api(`/search?q=${encodeURIComponent(q)}`);
          const filters = r.understood.length ? ` Filters: ${r.understood.join(', ')}.` : '';
          out.innerHTML = `
            <div class="muted small" style="margin-top:10px">${r.total} result${r.total === 1 ? '' : 's'}.${esc(filters)}</div>
            ${r.results.length ? r.results.map((x) => `
              <button class="result" data-type="${x.type}" data-id="${x.id}">
                <div class="kind">${x.type === 'task' ? (x.status === 'done' ? 'Task, done' : 'Task') : 'Note'}</div>
                <div style="overflow-wrap:anywhere">${esc(x.title)}</div>
                ${x.snippet ? `<div class="muted small">${esc(x.snippet)}</div>` : ''}
                <div class="matched">${esc(x.category)}${x.why.length ? ` &middot; ${x.why.map(esc).join('; ')}` : ''}</div>
              </button>`).join('') : empty('No matches.')}`;
          $$('.result', out).forEach((el) => (el.onclick = async () => {
            const id = Number(el.dataset.id);
            const again = () => run(form.q.value);
            if (el.dataset.type === 'task') openTaskModal((await api(`/tasks/${id}`)).task, again);
            else openNoteModal((await api('/notes')).notes.find((n) => n.id === id), again);
          }));
        } catch (err) { out.innerHTML = empty(err.message); }
      };
      form.q.oninput = debounce(() => {
        history.replaceState(null, '', `#/search?q=${encodeURIComponent(form.q.value)}`);
        run(form.q.value);
      }, 250);
      form.onsubmit = (e) => { e.preventDefault(); run(form.q.value); };
      form.q.focus();
      if (q0) run(q0);
    },

    async analytics(view) {
      const days = VIEWS.analytics.days || 14;
      const a = await api(`/analytics?days=${days}`);
      const T = a.totals;
      const avg = T.avgCompletionHours === null ? '–' : T.avgCompletionHours < 48 ? `${Math.round(T.avgCompletionHours)}h` : `${Math.round(T.avgCompletionHours / 24)}d`;
      const hbars = (rows) => {
        const max = Math.max(1, ...rows.map((r) => r.open + r.done));
        return rows.map((r) => `
          <div class="hbar" data-tip="${esc(`${r.name}: ${r.open} open, ${r.done} done`)}">
            <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(r.name)}</span>
            <div class="track">${r.open ? `<div class="seg s1" style="width:${(r.open / max) * 100}%"></div>` : ''}${r.done ? `<div class="seg s2" style="width:${(r.done / max) * 100}%"></div>` : ''}</div>
            <span class="num">${r.open + r.done}</span>
          </div>`).join('');
      };
      const legend = '<div class="legend"><span><i style="background:var(--series-1)"></i>Open</span><span><i style="background:var(--series-2)"></i>Done</span></div>';
      const cats = a.byCategory.filter((c) => c.open + c.done);

      view.innerHTML = `
        ${topbar('Stats', '', `<div class="chips">${[7, 14, 30, 90].map((d) => `<button class="chip ${d === days ? 'active' : ''}" data-days="${d}">${d} days</button>`).join('')}</div>`)}
        <div class="stats">
          <div class="stat"><div class="label">Completion rate</div><div class="value">${T.completionRate}%</div><div class="sub">${T.completed} of ${T.tasks} tasks</div></div>
          <div class="stat"><div class="label">Done, last 7 days</div><div class="value">${T.completedLast7}</div><div class="sub">${T.completedPrev7} the week before</div></div>
          <div class="stat"><div class="label">On time</div><div class="value">${T.onTimeRate === null ? '–' : `${T.onTimeRate}%`}</div><div class="sub">of tasks with a due date</div></div>
          <div class="stat"><div class="label">Average time to finish</div><div class="value">${avg}</div></div>
          <div class="stat"><div class="label">Streak</div><div class="value">${T.streak}</div><div class="sub">days in a row with a completion</div></div>
        </div>
        <section class="card section-gap">
          <div class="card-head"><h2>Completed per day</h2></div>
          ${barChart(a.timeline.map((d) => ({ label: fmtDay(d.date), value: d.completed, tip: `${fmtDay(d.date)}: ${d.completed} done, ${d.created} added` })), 190)}
          ${tableView(['Date', 'Done', 'Added'], a.timeline.map((d) => [d.date, d.completed, d.created]))}
        </section>
        <div class="grid cols-2-even section-gap">
          <section class="card">
            <div class="card-head"><h2>By category</h2>${legend}</div>
            ${cats.length ? hbars(cats.map((c) => ({ name: c.category, ...c }))) : empty('No tasks yet.')}
            ${tableView(['Category', 'Open', 'Done', 'Notes'], a.byCategory.map((c) => [c.category, c.open, c.done, c.notes]))}
          </section>
          <section class="card">
            <div class="card-head"><h2>By priority</h2>${legend}</div>
            ${hbars(a.byPriority.map((p) => ({ name: cap(p.priority), ...p })))}
            ${tableView(['Priority', 'Open', 'Done'], a.byPriority.map((p) => [p.priority, p.open, p.done]))}
          </section>
          <section class="card">
            <div class="card-head"><h2>Completed by weekday</h2></div>
            ${barChart(a.byWeekday.map((w) => ({ label: w.day, value: w.completed })), 150)}
            ${tableView(['Weekday', 'Done'], a.byWeekday.map((w) => [w.day, w.completed]))}
          </section>
          <section class="card">
            <div class="card-head"><h2>Summary</h2></div>
            ${a.insights.length ? `<ul class="plain">${a.insights.map((i) => `<li>${esc(i)}</li>`).join('')}</ul>` : empty('Not enough data yet.')}
          </section>
        </div>`;
      $$('[data-days]', view).forEach((b) => (b.onclick = () => { VIEWS.analytics.days = Number(b.dataset.days); rerender('analytics', view)(); }));
    },
  };

  // ---------- start ----------
  window.addEventListener('hashchange', route);

  // Android back button (Capacitor App plugin): close a dialog, else go back, else exit.
  const nativeApp = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.App;
  if (nativeApp) {
    nativeApp.addListener('backButton', ({ canGoBack }) => {
      if ($('.modal-backdrop')) document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      else if (canGoBack) history.back();
      else nativeApp.exitApp();
    });
  }
  (async () => {
    try { META = await api('/meta'); } catch { /* use defaults */ }
    if (store.token) {
      try { me = (await api('/auth/me')).user; } catch { me = null; }
    }
    route();
  })();
})();
