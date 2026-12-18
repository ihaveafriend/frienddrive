const I18N = window.FriendDriveI18n;
const VIEWS = ['photos', 'large', 'dedupe', 'drives'];
const STATUSES = ['active', 'expiring', 'pro_ended', 'free_ended', 'evacuate'];

const state = {
  lang: localStorage.getItem('frienddrive.lang') || 'zh',
  view: 'photos',
  loading: true,
  error: '',
  demoEnabled: true,
  drives: [],
  library: [],
  large: [],
  dedupe: { groups: [], reclaimableBytes: 0, groupCount: 0 },
  oauth: { configured: false, clientIdMasked: '', redirectUri: '' },
  filters: { kind: 'all', driveId: '' },
  selecting: false,
  selected: new Set(),
  viewer: null,
  sheet: null,
  secret: false,
  draft: { clientId: '', clientSecret: '' },
  counts: { library: 0, groups: 0, reclaimable: 0 },
};

const $ = (id) => document.getElementById(id);
let toastTimer = 0;

function t(key) {
  const parts = key.split('.');
  let node = I18N[state.lang] || I18N.zh;
  for (const part of parts) node = node?.[part];
  return node ?? key;
}

function tf(key, vars) {
  return t(key).replace(/\{(\w+)\}/g, (_, name) => vars[name] ?? '');
}

function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));
}

function safeColor(color) {
  return /^#[0-9a-fA-F]{6}$/.test(color || '') ? color : '#0A84FF';
}

function formatBytes(bytes) {
  if (bytes == null || Number.isNaN(Number(bytes))) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let value = Number(bytes);
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const text = value >= 100 || index === 0
    ? value.toFixed(0)
    : value.toFixed(1).replace(/\.0$/, '');
  return `${text} ${units[index]}`;
}

function formatDuration(ms) {
  if (ms == null) return '';
  const total = Math.max(0, Math.round(Number(ms) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

function formatDay(iso) {
  if (!iso) return state.lang === 'zh' ? '未知日期' : 'Unknown date';
  const [year, month, day] = iso.slice(0, 10).split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (state.lang === 'zh') {
    const weeks = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'];
    return `${month}月${day}日 ${weeks[date.getUTCDay()]}`;
  }
  return date.toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
}

function formatStamp(iso) {
  if (!iso) return '—';
  const [year, month, day] = iso.slice(0, 10).split('-').map(Number);
  if (state.lang === 'zh') return `${year}年${month}月${day}日`;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

function toast(message) {
  const node = $('toast');
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), 2400);
}

async function request(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      ...(options.headers || {}),
    },
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(data.error?.message || t('failed'));
    error.code = data.error?.code;
    throw error;
  }
  return data;
}

function icon(name) {
  const common = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"';
  const paths = {
    photos: '<rect x="4" y="4" width="7" height="7" rx="1.6"/><rect x="13" y="4" width="7" height="7" rx="1.6"/><rect x="4" y="13" width="7" height="7" rx="1.6"/><rect x="13" y="13" width="7" height="7" rx="1.6"/>',
    large: '<path d="M4 7h16M4 12h12M4 17h8"/>',
    dedupe: '<rect x="7" y="7" width="12" height="12" rx="2"/><rect x="4" y="4" width="12" height="12" rx="2"/>',
    drives: '<path d="M4 8.5 12 4l8 4.5v7L12 20l-8-4.5v-7Z"/><path d="M12 12.2 20 8.5M12 12.2 4 8.5M12 12.2V20"/>',
  };
  return `<svg ${common} aria-hidden="true">${paths[name]}</svg>`;
}

function viewFromHash() {
  const name = location.hash.replace('#', '');
  return VIEWS.includes(name) ? name : 'photos';
}

function applyLang() {
  document.documentElement.lang = state.lang === 'zh' ? 'zh-CN' : 'en';
  document.title = `${t(state.view)} · FriendDrive`;
}

function render() {
  applyLang();
  $('topbar').innerHTML = renderHeader();
  $('main').innerHTML = renderMain();
  $('tabbar').innerHTML = renderTabs();
  renderLightbox();
  renderSheet();
}

function renderHeader() {
  const meta = {
    photos: tf('photosMeta', { count: state.counts.library, drives: state.drives.length }),
    large: t('largeMeta'),
    dedupe: t('dedupeMeta'),
    drives: t('drivesMeta'),
  }[state.view];
  return `
    <div class="brand-row">
      <p class="brand">FriendDrive</p>
      <div class="lang" role="group" aria-label="${esc(t('language'))}">
        <button type="button" data-action="lang" data-lang="zh" aria-pressed="${state.lang === 'zh'}">中</button>
        <button type="button" data-action="lang" data-lang="en" aria-pressed="${state.lang === 'en'}">EN</button>
      </div>
    </div>
    <h1>${esc(t(state.view))}</h1>
    <p class="meta">${esc(meta)}</p>
  `;
}

function renderTabs() {
  return VIEWS.map((view) => `
    <button type="button" class="tab" data-action="nav" data-view="${view}" aria-current="${state.view === view ? 'page' : 'false'}">
      ${icon(view)}
      <span>${esc(t(view))}</span>
    </button>
  `).join('');
}

function renderMain() {
  if (state.loading) return `<p class="loading">${esc(t('loading'))}</p>`;
  if (state.error) return `<p class="empty">${esc(state.error)}</p>`;
  if (state.view === 'photos') return renderPhotos();
  if (state.view === 'large') return renderLarge();
  if (state.view === 'dedupe') return renderDedupe();
  return renderDrives();
}

function renderPhotos() {
  if (!state.library.length) return `<p class="empty">${esc(t('emptyPhotos'))}</p>`;
  const groups = [];
  for (const file of state.library) {
    const day = (file.modifiedTime || '').slice(0, 10);
    const last = groups[groups.length - 1];
    if (!last || last.day !== day) groups.push({ day, files: [file] });
    else last.files.push(file);
  }
  return groups.map((group) => `
    <h2 class="day">${esc(formatDay(group.day))}</h2>
    <div class="grid">
      ${group.files.map((file) => `
        <button type="button" class="tile" data-action="open" data-id="${esc(file.id)}" data-scope="library">
          <img src="${esc(file.thumbUrl)}" alt="${esc(file.name)}" />
          <i class="dot" style="background:${safeColor(file.driveColor)}"></i>
          ${file.mediaKind === 'video' ? `<em class="dur">${esc(formatDuration(file.videoDurationMs))}</em>` : ''}
        </button>
      `).join('')}
    </div>
  `).join('');
}

function renderLarge() {
  const kinds = ['all', 'video', 'photo', 'other'];
  const drivePills = [{ id: '', label: t('allDrives') }, ...state.drives.map((drive) => ({ id: drive.id, label: drive.label }))];
  const bar = state.selecting && state.selected.size
    ? `<div class="actionbar">
        <button type="button" class="btn danger" data-action="trash-selected">${esc(t('trash'))}</button>
        <button type="button" class="btn primary" data-action="move-selected">${esc(t('move'))}</button>
      </div>`
    : '';
  return `
    <div class="pad">
      <div class="filters" role="tablist">
        ${kinds.map((kind) => `<button type="button" class="pill ${state.filters.kind === kind ? 'active' : ''}" data-action="kind" data-kind="${kind}">${esc(t(kind))}</button>`).join('')}
      </div>
      <div class="filters">
        ${drivePills.map((drive) => `<button type="button" class="pill ${state.filters.driveId === drive.id ? 'active' : ''}" data-action="drive-filter" data-id="${esc(drive.id)}">${esc(drive.label)}</button>`).join('')}
      </div>
      <div class="toolbar">
        <span class="meta">${esc(tf('items', { count: state.large.length }))}</span>
        <button type="button" class="text-btn" data-action="toggle-select">${esc(state.selecting ? t('done') : t('select'))}</button>
      </div>
    </div>
    ${state.large.length ? `<div class="file-list">${state.large.map(renderFileRow).join('')}</div>` : `<p class="empty">${esc(t('emptyLarge'))}</p>`}
    ${bar}
  `;
}

function renderFileRow(file) {
  const check = state.selecting
    ? `<input class="check" type="checkbox" data-action="check" data-id="${esc(file.id)}" ${state.selected.has(file.id) ? 'checked' : ''} aria-label="${esc(file.name)}" />`
    : '';
  return `
    <div class="file${state.selecting ? ' selecting' : ''}">
      ${check}
      <button type="button" class="thumb-btn" data-action="open" data-id="${esc(file.id)}" data-scope="large" style="border:0;padding:0;background:transparent">
        <img class="thumb" src="${esc(file.thumbUrl)}" alt="" />
      </button>
      <button type="button" data-action="open" data-id="${esc(file.id)}" data-scope="large" style="border:0;background:transparent;text-align:left;padding:0;min-width:0">
        <div class="file-name">${esc(file.name)}</div>
        <div class="file-sub"><span class="drive-pill"><i style="background:${safeColor(file.driveColor)}"></i>${esc(file.driveLabel)}</span></div>
      </button>
      <div class="size">${esc(formatBytes(file.sizeBytes))}</div>
    </div>
  `;
}

function renderDedupe() {
  const summary = state.dedupe;
  if (!summary.groups.length) return `<p class="empty">${esc(t('emptyDedupe'))}</p>`;
  return `
    <section class="hero">
      <p class="eyebrow">${esc(t('reclaimLabel'))}</p>
      <p class="hero-num">${esc(formatBytes(summary.reclaimableBytes))}</p>
      <p class="sub">${esc(tf('heroGroups', { count: summary.groupCount }))} · ${esc(t('exact'))}</p>
      <button type="button" class="btn primary" data-action="keep-all">${esc(t('cleanAll'))}</button>
    </section>
    ${summary.groups.map((group) => `
      <article class="group">
        <div class="group-head">
          <img src="${esc(group.thumbUrl)}" alt="" />
          <div>
            <h3>${esc(group.name)}</h3>
            <p class="sub">${esc(tf('groupMeta', { count: group.count }))} · ${esc(formatBytes(group.reclaimableBytes))}</p>
          </div>
        </div>
        ${group.copies.map((copy) => `
          <div class="copy">
            <div>
              <div class="who">${esc(copy.driveLabel)}${copy.recommended ? `<span class="tag">${esc(t('recommended'))}</span>` : ''}</div>
              <div class="sub">${esc(t(`status.${copy.driveStatus}`))} · ${esc(formatBytes(copy.sizeBytes))}</div>
            </div>
            ${copy.recommended
              ? `<button type="button" class="text-btn" data-action="keep-best" data-md5="${esc(group.md5)}">${esc(t('keepBest'))}</button>`
              : `<button type="button" class="text-btn" data-action="keep-one" data-md5="${esc(group.md5)}" data-id="${esc(copy.id)}">${esc(t('keepThis'))}</button>`}
          </div>
        `).join('')}
      </article>
    `).join('')}
    <p class="hint pad">${esc(t('prefer'))}</p>
  `;
}

function renderDrives() {
  const cards = state.drives.map((drive) => {
    const pct = drive.quotaBytes ? Math.max(0, Math.min(100, (drive.usedBytes / drive.quotaBytes) * 100)) : 0;
    const hot = pct >= 92;
    const bar = hot ? '#ff453a' : safeColor(drive.color);
    return `
      <article class="drive">
        <div class="drive-top">
          <h3><i class="swatch" style="background:${safeColor(drive.color)}"></i>${esc(drive.label)}</h3>
          <button type="button" class="badge ${esc(drive.status)}" data-action="status" data-id="${esc(drive.id)}">${esc(t(`status.${drive.status}`))}</button>
        </div>
        <p class="mail">${esc(drive.email)} · ${esc(t(`provider.${drive.provider}`))}</p>
        <div class="meter" aria-hidden="true"><span style="width:${pct.toFixed(1)}%;background:${bar}"></span></div>
        <div class="meter-label"><span>${esc(formatBytes(drive.usedBytes))} / ${esc(formatBytes(drive.quotaBytes))}</span><span class="${hot ? 'hot' : ''}">${Math.round(pct)}%</span></div>
        <div class="drive-actions">
          <label class="date">${esc(t('expires'))}
            <input type="date" data-action="expires" data-id="${esc(drive.id)}" value="${esc(drive.expiresAt || '')}" />
          </label>
          <button type="button" class="btn ghost danger" data-action="evacuate" data-id="${esc(drive.id)}">${esc(t('evacuate'))}</button>
        </div>
        ${drive.provider === 'googleDrive' ? `<div class="toolbar"><button type="button" class="text-btn" data-action="sync" data-id="${esc(drive.id)}">${esc(t('sync'))}</button><button type="button" class="text-btn danger" data-action="disconnect" data-id="${esc(drive.id)}">${esc(t('disconnect'))}</button></div>` : ''}
      </article>
    `;
  }).join('');
  return `
    <div class="switch-row">
      <div>
        <strong>${esc(t('demoTitle'))}</strong>
        <p>${esc(t('demoHint'))}</p>
      </div>
      <button type="button" class="switch" role="switch" aria-checked="${state.demoEnabled}" data-action="toggle-demo" aria-label="${esc(t('demoTitle'))}"><i></i></button>
    </div>
    ${cards || `<p class="empty">${esc(t('emptyDrives'))}</p>`}
    ${renderWizard()}
  `;
}

function renderWizard() {
  const configured = state.oauth.configured
    ? `<p class="hint">${esc(tf('configured', { id: state.oauth.clientIdMasked }))}</p>`
    : '';
  return `
    <section class="wizard">
      <h2>${esc(t('oauthTitle'))}</h2>
      <p class="lead">${esc(t('oauthLead'))}</p>
      <ol>
        <li>${esc(t('step1'))}</li>
        <li>${esc(t('step2'))}</li>
        <li>${esc(t('step3'))}</li>
        <li>${esc(t('step4'))}</li>
        <li>${esc(t('step5'))}</li>
      </ol>
      <div class="uri">
        <input id="redirect-uri" readonly value="${esc(state.oauth.redirectUri || '')}" aria-label="Redirect URI" />
        <button type="button" class="text-btn" data-action="copy-uri">${esc(t('copy'))}</button>
      </div>
      ${configured}
      <label class="field">${esc(t('clientId'))}
        <input data-field="clientId" autocomplete="off" value="${esc(state.draft.clientId)}" />
      </label>
      <label class="field">${esc(t('clientSecret'))}
        <span class="secret-row">
          <input data-field="clientSecret" autocomplete="off" type="${state.secret ? 'text' : 'password'}" value="${esc(state.draft.clientSecret)}" />
          <button type="button" class="text-btn" data-action="toggle-secret">${esc(state.secret ? t('hide') : t('show'))}</button>
        </span>
      </label>
      <div class="stack">
        <button type="button" class="btn primary" data-action="save-oauth">${esc(t('save'))}</button>
        ${state.oauth.configured
          ? `<a class="btn primary" href="/api/oauth/google/start" style="text-align:center;text-decoration:none">${esc(t('connect'))}</a>`
          : `<button type="button" class="btn primary" disabled>${esc(t('connect'))}</button>`}
      </div>
    </section>
  `;
}

function renderLightbox() {
  const node = $('lightbox');
  if (!state.viewer) {
    node.hidden = true;
    node.innerHTML = '';
    return;
  }
  const file = state.viewer.items[state.viewer.index];
  if (!file) {
    node.hidden = true;
    return;
  }
  const stage = file.mediaKind === 'video'
    ? `<video controls autoplay playsinline preload="auto" src="${esc(file.streamUrl)}"></video>`
    : `<img src="${esc(file.mediaKind === 'photo' ? file.streamUrl : file.thumbUrl)}" alt="${esc(file.name)}" />`;
  node.hidden = false;
  node.innerHTML = `
    <div class="lb-top">
      <button type="button" data-action="close-view" aria-label="${esc(t('close'))}">✕</button>
      <div class="lb-title">${esc(file.name)}<small>${state.viewer.index + 1} / ${state.viewer.items.length}</small></div>
      <span style="width:36px"></span>
    </div>
    <div class="stage" id="stage">
      <button type="button" class="nav-arrow" data-action="prev" aria-label="${esc(t('prev'))}">‹</button>
      ${stage}
      <button type="button" class="nav-arrow" data-action="next" aria-label="${esc(t('next'))}">›</button>
    </div>
    <div class="lb-bottom">
      <div class="lb-meta"><b style="color:${safeColor(file.driveColor)}">●</b> ${esc(file.driveLabel)} · ${esc(t(`status.${file.driveStatus}`))}<br />${esc(formatBytes(file.sizeBytes))}${file.mediaKind === 'video' ? ` · ${esc(formatDuration(file.videoDurationMs))}` : ''}</div>
      <div class="lb-meta">${esc(t('modified'))}<br /><b>${esc(formatStamp(file.modifiedTime))}</b></div>
    </div>
  `;
  const stageEl = node.querySelector('#stage');
  let startX = 0;
  stageEl.addEventListener('touchstart', (event) => { startX = event.changedTouches[0].clientX; }, { passive: true });
  stageEl.addEventListener('touchend', (event) => {
    const delta = event.changedTouches[0].clientX - startX;
    if (delta > 48) stepViewer(-1);
    else if (delta < -48) stepViewer(1);
  });
  const video = node.querySelector('video');
  if (video) {
    const start = video.play();
    if (start) start.catch(() => {});
  }
}

function renderSheet() {
  const node = $('sheet');
  if (!state.sheet) {
    node.hidden = true;
    node.innerHTML = '';
    return;
  }
  node.hidden = false;
  if (state.sheet.type === 'status') {
    node.innerHTML = `
      <button type="button" class="scrim" data-action="close-sheet" aria-label="${esc(t('cancel'))}"></button>
      <div class="sheet" role="dialog">
        ${STATUSES.map((status) => `<button type="button" class="option" data-action="pick-status" data-status="${status}">${esc(t(`status.${status}`))}</button>`).join('')}
        <button type="button" class="option" data-action="close-sheet">${esc(t('cancel'))}</button>
      </div>
    `;
    return;
  }
  node.innerHTML = `
    <button type="button" class="scrim" data-action="close-sheet" aria-label="${esc(t('cancel'))}"></button>
    <div class="sheet" role="dialog">
      <h3>${esc(t('moveTitle'))}</h3>
      <p class="hint">${esc(t('moveHint'))}</p>
      ${state.drives.map((drive) => `<button type="button" class="option" data-action="pick-target" data-id="${esc(drive.id)}">${esc(drive.label)} · ${esc(drive.email)}</button>`).join('')}
      <button type="button" class="option" data-action="close-sheet">${esc(t('cancel'))}</button>
    </div>
  `;
}

function itemsFor(scope) {
  if (scope === 'large') return state.large;
  if (scope === 'dedupe') return state.dedupe.groups.flatMap((group) => group.copies);
  return state.library;
}

function openViewer(id, scope) {
  const items = itemsFor(scope);
  const index = Math.max(0, items.findIndex((file) => file.id === id));
  state.viewer = { items, index };
  renderLightbox();
}

function stepViewer(delta) {
  if (!state.viewer) return;
  const count = state.viewer.items.length;
  state.viewer.index = (state.viewer.index + delta + count) % count;
  renderLightbox();
}

async function refreshLarge() {
  const params = new URLSearchParams();
  if (state.filters.kind && state.filters.kind !== 'all') params.set('kind', state.filters.kind);
  if (state.filters.driveId) params.set('driveId', state.filters.driveId);
  const data = await request(`/api/large-files?${params.toString()}`);
  state.large = data.files;
}

async function refresh() {
  const [boot, library, dedupe] = await Promise.all([
    request('/api/bootstrap'),
    request('/api/library'),
    request('/api/dedupe'),
  ]);
  state.demoEnabled = boot.demoEnabled;
  state.drives = boot.drives;
  state.oauth = boot.oauth;
  state.counts = { library: boot.libraryCount, groups: boot.duplicateGroups, reclaimable: boot.reclaimableBytes };
  state.library = library.files;
  state.dedupe = dedupe;
  await refreshLarge();
  state.loading = false;
  state.error = '';
}

async function reload(scroll) {
  const y = scroll ? 0 : window.scrollY;
  try {
    await refresh();
  } catch (error) {
    state.loading = false;
    state.error = error.message;
  }
  render();
  window.scrollTo(0, y);
}

document.body.addEventListener('click', async (event) => {
  const el = event.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  try {
    if (action === 'nav') {
      location.hash = el.dataset.view;
      return;
    }
    if (action === 'lang') {
      state.lang = el.dataset.lang;
      localStorage.setItem('frienddrive.lang', state.lang);
      render();
      return;
    }
    if (action === 'open') {
      openViewer(el.dataset.id, el.dataset.scope || 'library');
      return;
    }
    if (action === 'close-view') {
      state.viewer = null;
      renderLightbox();
      return;
    }
    if (action === 'prev') return stepViewer(-1);
    if (action === 'next') return stepViewer(1);
    if (action === 'kind') {
      state.filters.kind = el.dataset.kind;
      await refreshLarge();
      render();
      return;
    }
    if (action === 'drive-filter') {
      state.filters.driveId = el.dataset.id;
      await refreshLarge();
      render();
      return;
    }
    if (action === 'toggle-select') {
      state.selecting = !state.selecting;
      if (!state.selecting) state.selected.clear();
      render();
      return;
    }
    if (action === 'trash-selected') {
      await request('/api/trash', { method: 'POST', body: JSON.stringify({ ids: [...state.selected] }) });
      state.selected.clear();
      state.selecting = false;
      toast(t('trashed'));
      await reload(false);
      return;
    }
    if (action === 'move-selected') {
      state.sheet = { type: 'move' };
      renderSheet();
      return;
    }
    if (action === 'close-sheet') {
      state.sheet = null;
      renderSheet();
      return;
    }
    if (action === 'pick-target') {
      const results = await request('/api/transfer', {
        method: 'POST',
        body: JSON.stringify({ ids: [...state.selected], targetDriveId: el.dataset.id }),
      });
      const ok = results.results.filter((item) => item.ok).length;
      const bad = results.results.length - ok;
      state.sheet = null;
      state.selected.clear();
      state.selecting = false;
      toast(bad ? tf('movePartial', { ok, bad }) : tf('moved', { ok }));
      await reload(false);
      return;
    }
    if (action === 'keep-best' || action === 'keep-one') {
      await request('/api/dedupe/keep', {
        method: 'POST',
        body: JSON.stringify({ md5: el.dataset.md5, keepId: action === 'keep-one' ? el.dataset.id : null }),
      });
      toast(t('kept'));
      await reload(false);
      return;
    }
    if (action === 'keep-all') {
      await request('/api/dedupe/keep-all', { method: 'POST', body: '{}' });
      toast(t('keptAll'));
      await reload(false);
      return;
    }
    if (action === 'toggle-demo') {
      const enabled = !state.demoEnabled;
      await request('/api/demo', { method: 'POST', body: JSON.stringify({ enabled }) });
      toast(enabled ? t('demoOn') : t('demoOff'));
      await reload(false);
      return;
    }
    if (action === 'status') {
      state.sheet = { type: 'status', driveId: el.dataset.id };
      renderSheet();
      return;
    }
    if (action === 'pick-status') {
      await request(`/api/drives/${state.sheet.driveId}`, {
        method: 'PATCH',
        body: JSON.stringify({ status: el.dataset.status }),
      });
      state.sheet = null;
      toast(t('statusSaved'));
      await reload(false);
      return;
    }
    if (action === 'evacuate') {
      await request(`/api/drives/${el.dataset.id}/evacuate`, { method: 'POST', body: '{}' });
      state.filters.driveId = el.dataset.id;
      state.view = 'large';
      location.hash = 'large';
      toast(t('evacuated'));
      await reload(true);
      return;
    }
    if (action === 'sync') {
      await request(`/api/drives/${el.dataset.id}/sync`, { method: 'POST', body: '{}' });
      toast(t('sync'));
      await reload(false);
      return;
    }
    if (action === 'disconnect') {
      await request(`/api/drives/${el.dataset.id}/disconnect`, { method: 'POST', body: '{}' });
      await reload(false);
      return;
    }
    if (action === 'save-oauth') {
      const saved = await request('/api/oauth/google', {
        method: 'POST',
        body: JSON.stringify(state.draft),
      });
      state.oauth.configured = true;
      state.oauth.clientIdMasked = saved.clientIdMasked;
      state.draft.clientSecret = '';
      toast(t('saved'));
      render();
      return;
    }
    if (action === 'toggle-secret') {
      state.secret = !state.secret;
      render();
      return;
    }
    if (action === 'copy-uri') {
      const value = state.oauth.redirectUri || '';
      try {
        await navigator.clipboard.writeText(value);
      } catch {
        const input = document.getElementById('redirect-uri');
        input?.select();
      }
      toast(t('copied'));
    }
  } catch (error) {
    toast(error.message || t('failed'));
  }
});

document.body.addEventListener('change', async (event) => {
  const el = event.target;
  if (el.dataset.action === 'check') {
    if (el.checked) state.selected.add(el.dataset.id);
    else state.selected.delete(el.dataset.id);
    render();
    return;
  }
  if (el.dataset.action === 'expires') {
    try {
      await request(`/api/drives/${el.dataset.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ expiresAt: el.value }),
      });
      toast(t('statusSaved'));
      await reload(false);
    } catch (error) {
      toast(error.message || t('failed'));
    }
  }
});

document.body.addEventListener('input', (event) => {
  const el = event.target;
  if (el.dataset.field === 'clientId') state.draft.clientId = el.value;
  if (el.dataset.field === 'clientSecret') state.draft.clientSecret = el.value;
});

document.addEventListener('keydown', (event) => {
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  if (!state.viewer) return;
  if (event.key === 'Escape') {
    state.viewer = null;
    renderLightbox();
  } else if (event.key === 'ArrowLeft') stepViewer(-1);
  else if (event.key === 'ArrowRight') stepViewer(1);
});

window.addEventListener('hashchange', () => {
  state.view = viewFromHash();
  state.viewer = null;
  render();
  window.scrollTo(0, 0);
});

state.view = viewFromHash();
if (!location.hash) history.replaceState(null, '', '#photos');
render();
reload(false).then(() => {
  const params = new URLSearchParams(location.search);
  if (params.get('oauth') === 'connected') toast(state.lang === 'zh' ? 'Google 账号已连接' : 'Google account connected');
  if (params.get('oauth') === 'error') toast(state.lang === 'zh' ? 'Google 连接没有完成' : 'Google connection did not finish');
  if (params.get('oauth')) history.replaceState(null, '', `${location.pathname}${location.hash}`);
});
