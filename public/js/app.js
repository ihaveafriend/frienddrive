/**
* 职责：前端单页应用：相册、大文件、去重、网盘四个标签页，全屏查看器，底部操作面板，Google 连接向导。
* Purpose: frontend SPA: Photos, Large Files, Dedupe, Drives tabs, fullscreen viewer, bottom sheets, Google connect wizard.
* 依赖 / Dependencies: window.FriendDriveI18n (i18n.js), /api/* JSON 接口, index.html 中的容器 / containers in index.html.
* 约束：无框架，render() 整体重写 innerHTML；所有事件用 data-action 委托到 document.body，所以重渲染后事件仍有效。
* Invariants: no framework, render() rewrites innerHTML; events are delegated on document.body via data-action, so they survive re-renders.
* 注意：所有插入 HTML 的动态文本必须经过 esc()，颜色必须经过 safeColor()，防止 XSS。文件 id 都是本地 files.id。
* Note: every dynamic value put into HTML must pass esc(), colors safeColor(), to prevent XSS. File ids are local files.id.
*/
const I18N = window.FriendDriveI18n;
// 标签页 = URL hash / Tabs = URL hash
// 网盘状态，顺序即状态面板顺序 / Drive statuses, order = status sheet order
const VIEWS = ['photos', 'large', 'dedupe', 'drives'];
const STATUSES = ['active', 'expiring', 'pro_ended', 'free_ended', 'evacuate'];

/**
* 全局状态 / Global state:
* lang 语言（localStorage 'frienddrive.lang'）/ language; view 当前标签 / current tab;
* library 相册, large 大文件, dedupe 去重汇总, drives 网盘 / data from API;
* filters 大文件筛选 {kind, driveId}; selecting/selected 多选 / multi-select;
* viewer 查看器 {items, index} 或 null; sheet 面板 {type:'status'|'move'} 或 null;
* secret 是否显示密钥; draft OAuth 输入草稿; counts 标题统计 / header counts.
*/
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
  photoSelecting: false,
  photoSelected: new Set(),
  deleting: null,
  viewer: null,
  sheet: null,
  secret: false,
  draft: { clientId: '', clientSecret: '' },
  counts: { library: 0, groups: 0, reclaimable: 0 },
};

const $ = (id) => document.getElementById(id);
let toastTimer = 0;

/** 取当前语言文案，支持 'status.active' 点号路径；缺失返回 key。/ Get a string for the current language, supports dotted paths; missing returns the key. */
function t(key) {
  const parts = key.split('.');
  let node = I18N[state.lang] || I18N.zh;
  for (const part of parts) node = node?.[part];
  return node ?? key;
}

/** 取文案并替换 {name} 占位符。/ Get a string and replace {name} placeholders. */
function tf(key, vars) {
  return t(key).replace(/\{(\w+)\}/g, (_, name) => vars[name] ?? '');
}

/** HTML 转义（防 XSS）。/ Escape HTML (XSS protection). */
function esc(value) {
  return String(value ?? '').replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[char]));
}

/** 只允许 #RRGGBB 颜色，否则用默认蓝（防止样式注入）。/ Allow only #RRGGBB colors, else default blue (prevents style injection). */
function safeColor(color) {
  return /^#[0-9a-fA-F]{6}$/.test(color || '') ? color : '#0A84FF';
}

/** 字节 → 人类可读（1024 进制）；空值显示 —。/ Bytes to human readable (base 1024); empty shows —. */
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

/** 毫秒 → m:ss 或 h:mm:ss。/ Milliseconds to m:ss or h:mm:ss. */
function formatDuration(ms) {
  if (ms == null) return '';
  const total = Math.max(0, Math.round(Number(ms) / 1000));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;
  return `${minutes}:${String(seconds).padStart(2, '0')}`;
}

/** 日期分组标题（按 UTC 日期，避免时区偏移一天）。/ Day group header (UTC date, avoids timezone off-by-one). */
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

/** 查看器中的修改日期。/ Modified date shown in the viewer. */
function formatStamp(iso) {
  if (!iso) return '—';
  const [year, month, day] = iso.slice(0, 10).split('-').map(Number);
  if (state.lang === 'zh') return `${year}年${month}月${day}日`;
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

/** 底部提示，2.4 秒后消失。/ Bottom toast, hides after 2.4s. Side effect: DOM + timer. */
function toast(message) {
  const node = $('toast');
  node.textContent = message;
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), 2400);
}

/**
* 调用 JSON API；有 body 时自动加 Content-Type；非 2xx 抛出带 code 的 Error。
* Call the JSON API; sets Content-Type when a body exists; non-2xx throws an Error with code.
*/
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

/** 标签栏 SVG 图标 / Tab bar SVG icons. */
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

/** 从 URL hash 得到当前标签，无效时默认 photos。/ Current tab from URL hash, defaults to photos. */
function viewFromHash() {
  const name = location.hash.replace('#', '');
  return VIEWS.includes(name) ? name : 'photos';
}

/** 设置 <html lang> 和页面标题。/ Set <html lang> and document title. */
function applyLang() {
  document.documentElement.lang = state.lang === 'zh' ? 'zh-CN' : 'en';
  document.title = `${t(state.view)} · FriendDrive`;
}

/** 整体重绘：标题栏、主区域、标签栏、查看器、面板。/ Full redraw: header, main, tabs, viewer, sheet. */
function render() {
  applyLang();
  $('topbar').innerHTML = renderHeader();
  $('main').innerHTML = renderMain();
  $('tabbar').innerHTML = renderTabs();
  renderSelectBar();
  renderLightbox();
  renderSheet();
}

/** 标题栏：品牌、语言切换、当前页标题与副标题。/ Header: brand, language switch, page title and subtitle. */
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
    <div class="title-row">
      <h1>${esc(t(state.view))}</h1>
      ${state.view === 'photos' && state.library.length ? `
        <button type="button" class="select-toggle${state.photoSelecting ? ' active' : ''}" data-action="photo-select-toggle" ${state.deleting ? 'disabled' : ''}>
          ${esc(state.photoSelecting ? t('cancel') : t('select'))}
        </button>` : ''}
    </div>
    <p class="meta">${esc(state.view === 'photos' && state.photoSelecting ? tf('selected', { count: state.photoSelected.size }) : meta)}</p>
  `;
}

/** 标签栏按钮，当前页 aria-current=page。/ Tab buttons, current one has aria-current=page. */
function renderTabs() {
  return VIEWS.map((view) => `
    <button type="button" class="tab" data-action="nav" data-view="${view}" aria-current="${state.view === view ? 'page' : 'false'}">
      ${icon(view)}
      <span>${esc(t(view))}</span>
    </button>
  `).join('');
}

/** 主区域：加载中/错误提示，或按当前标签渲染。/ Main area: loading/error message, or the current tab. */
function renderMain() {
  if (state.loading) return `<p class="loading">${esc(t('loading'))}</p>`;
  if (state.error) return `<p class="empty">${esc(state.error)}</p>`;
  if (state.view === 'photos') return renderPhotos();
  if (state.view === 'large') return renderLarge();
  if (state.view === 'dedupe') return renderDedupe();
  return renderDrives();
}

/** 相册：按修改日期分组的网格；角上圆点颜色表示所属网盘，视频显示时长。/ Photos: grid grouped by day; corner dot color = drive, videos show duration. */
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
        <button type="button" class="tile${state.photoSelecting ? ' selectable' : ''}${state.photoSelecting && state.photoSelected.has(file.id) ? ' picked' : ''}"
          data-action="${state.photoSelecting ? 'photo-pick' : 'open'}" data-id="${esc(file.id)}" data-scope="library"
          ${state.photoSelecting ? 'aria-pressed="' + state.photoSelected.has(file.id) + '"' : ''}>
          <img src="${esc(file.thumbUrl)}" alt="${esc(file.name)}" loading="lazy" />
          ${state.photoSelecting ? '<span class="pick" aria-hidden="true">' + (state.photoSelected.has(file.id) ? '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>' : '') + '</span>' : ''}
          <i class="dot" style="background:${safeColor(file.driveColor)}"></i>
          ${file.mediaKind === 'video' ? `<em class="dur">${esc(formatDuration(file.videoDurationMs))}</em>` : ''}
        </button>
      `).join('')}
    </div>
  `).join('');
}

/** 大文件：类型和网盘筛选、文件列表；多选且有选中项时显示底部“回收站/迁移”操作栏。/ Large files: kind and drive filters, list; shows bottom trash/move bar when selecting with items checked. */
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

/** 大文件列表中的一行。/ One row in the large-file list. */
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

/** 去重：顶部可回收总量 + 每个重复组；推荐副本显示“推荐”和“保留最佳”，其他副本显示“保留这份”。/ Dedupe: reclaimable hero + each group; recommended copy shows tag and 'keep best', others show 'keep this'. */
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

/** 网盘：演示开关、每个盘的状态徽章/容量条（≥92% 变红）/到期日/迁出按钮；Google 盘另有同步和断开。/ Drives: demo switch, per-drive status badge, meter (red at >=92%), expiry, evacuate; Google drives also sync/disconnect. */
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

/** Google OAuth 连接向导：步骤说明、回调地址、客户端 ID/密钥输入；未保存凭据时连接按钮禁用。/ Google OAuth wizard: steps, redirect URI, client id/secret inputs; connect disabled until credentials saved. */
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

/**
* 全屏查看器：视频用 streamUrl 播放，照片用 streamUrl 原图，其他类型显示缩略图；支持左右滑动切换。
* Fullscreen viewer: videos play streamUrl, photos use full streamUrl, others show thumbnail; swipe left/right to navigate.
* 自动播放可能被浏览器拦截，所以忽略 play() 的失败。/ Autoplay may be blocked, so play() rejection is ignored.
*/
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

/** 底部面板：status = 选择网盘状态；move = 选择迁移目标盘。/ Bottom sheet: status = pick drive status; move = pick transfer target. */
function renderSelectBar() {
  let node = $('selectbar');
  if (!node) {
    node = document.createElement('div');
    node.id = 'selectbar';
    document.body.appendChild(node);
  }
  const show = state.view === 'photos' && state.photoSelecting && !state.loading;
  if (!show) {
    node.hidden = true;
    node.innerHTML = '';
    document.body.classList.remove('photo-selecting');
    return;
  }
  document.body.classList.add('photo-selecting');
  node.hidden = false;
  const total = state.library.length;
  const count = state.photoSelected.size;
  const allSelected = total > 0 && count >= total;
  const busy = Boolean(state.deleting);
  node.innerHTML = '<div class="selectbar" role="toolbar">'
    + '<button type="button" class="text-btn" data-action="photo-select-all" ' + (busy ? 'disabled' : '') + '>' + esc(allSelected ? t('deselectAll') : t('selectAll')) + '</button>'
    + '<span class="selectbar-count">' + esc(busy ? tf('deleting', state.deleting) : tf('selected', { count })) + '</span>'
    + '<button type="button" class="btn danger solid" data-action="photo-trash" ' + (count && !busy ? '' : 'disabled') + '>' + esc(t('delete')) + '</button>'
    + '</div>';
}

function renderSheet() {
  const node = $('sheet');
  if (!state.sheet) {
    node.hidden = true;
    node.innerHTML = '';
    return;
  }
  if (state.sheet.type === 'trash-confirm') {
    const count = state.sheet.ids.length;
    node.hidden = false;
    node.innerHTML = '<button type="button" class="scrim" data-action="close-sheet" aria-label="' + esc(t('cancel')) + '"></button>'
      + '<div class="sheet confirm" role="dialog" aria-modal="true">'
      + '<h3>' + esc(tf('deleteConfirmTitle', { count })) + '</h3>'
      + '<p class="hint">' + esc(t('deleteConfirmBody')) + '</p>'
      + '<button type="button" class="option destructive" data-action="confirm-trash">' + esc(tf('deleteConfirmAction', { count })) + '</button>'
      + '<button type="button" class="option cancel-option" data-action="close-sheet">' + esc(t('cancel')) + '</button>'
      + '</div>';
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

/** 查看器的数据来源：large / dedupe / 默认 library。/ Viewer source list: large / dedupe / default library. */
function itemsFor(scope) {
  if (scope === 'large') return state.large;
  if (scope === 'dedupe') return state.dedupe.groups.flatMap((group) => group.copies);
  return state.library;
}

/** 打开查看器并定位到该文件。/ Open the viewer at the given file. */
function openViewer(id, scope) {
  const items = itemsFor(scope);
  const index = Math.max(0, items.findIndex((file) => file.id === id));
  state.viewer = { items, index };
  renderLightbox();
}

/** 查看器前后切换（循环）。/ Step viewer forward/back (wraps around). */
function stepViewer(delta) {
  if (!state.viewer) return;
  const count = state.viewer.items.length;
  state.viewer.index = (state.viewer.index + delta + count) % count;
  renderLightbox();
}

/** 按当前筛选重新请求大文件列表。/ Refetch large files with current filters. */
function exitPhotoSelect() {
  state.photoSelecting = false;
  state.photoSelected.clear();
}

function prunePhotoSelection() {
  const live = new Set(state.library.map((file) => file.id));
  for (const id of [...state.photoSelected]) if (!live.has(id)) state.photoSelected.delete(id);
}

async function trashInChunks(ids) {
  const chunkSize = 20;
  const trashed = [];
  const failed = [];
  for (let start = 0; start < ids.length; start += chunkSize) {
    const chunk = ids.slice(start, start + chunkSize);
    try {
      const data = await request('/api/trash', { method: 'POST', body: JSON.stringify({ ids: chunk }) });
      const okIds = data.trashed || [];
      trashed.push(...okIds);
      if (Array.isArray(data.failed)) failed.push(...data.failed);
      else {
        const okSet = new Set(okIds);
        failed.push(...chunk.filter((id) => !okSet.has(id)).map((id) => ({ id })));
      }
    } catch (error) {
      failed.push(...chunk.map((id) => ({ id, code: error.code, message: error.message })));
    }
    state.deleting = { done: Math.min(ids.length, start + chunk.length), total: ids.length };
    renderSelectBar();
  }
  return { trashed, failed };
}

async function runConfirmedTrash() {
  const sheet = state.sheet;
  const ids = [...sheet.ids];
  const fromPhotos = sheet.source === 'photos';
  state.sheet = null;
  renderSheet();
  state.deleting = { done: 0, total: ids.length };
  render();
  const { trashed, failed } = await trashInChunks(ids);
  state.deleting = null;
  const gone = new Set(trashed);
  state.library = state.library.filter((file) => !gone.has(file.id));
  state.large = state.large.filter((file) => !gone.has(file.id));
  if (fromPhotos) {
    state.photoSelected = new Set(failed.map((item) => item.id));
    if (!failed.length) exitPhotoSelect();
  } else {
    state.selected = new Set(failed.map((item) => item.id));
    if (!failed.length) {
      state.selected.clear();
      state.selecting = false;
    }
  }
  if (!failed.length) toast(trashed.length === 1 ? t('trashed') : tf('trashedCount', { count: trashed.length }));
  else if (trashed.length) toast(tf('trashPartial', { ok: trashed.length, bad: failed.length }));
  else toast(failed[0]?.message || t('trashFailed'));
  await reload(false);
  prunePhotoSelection();
  render();
}

async function refreshLarge() {
  const params = new URLSearchParams();
  if (state.filters.kind && state.filters.kind !== 'all') params.set('kind', state.filters.kind);
  if (state.filters.driveId) params.set('driveId', state.filters.driveId);
  const data = await request(`/api/large-files?${params.toString()}`);
  state.large = data.files;
}

/** 并行请求 bootstrap、library、dedupe，再请求大文件，写入 state。/ Fetch bootstrap, library, dedupe in parallel, then large files, into state. */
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

/** 刷新数据并重绘；scroll=true 回到顶部，否则保持滚动位置；失败时显示错误。/ Reload data and redraw; scroll=true goes to top, else keeps position; shows error on failure. */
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

/**
* 全局点击委托：按 data-action 分发。/ Global click delegation, dispatched by data-action.
* nav 切标签(改 hash) | lang 切语言 | open/close-view/prev/next 查看器 | kind/drive-filter 筛选 |
* toggle-select/trash-selected/move-selected 多选 | pick-target 执行迁移 | keep-best/keep-one/keep-all 去重 |
* toggle-demo | status/pick-status 状态 | evacuate 迁出并跳到大文件页按该盘筛选 | sync/disconnect | save-oauth/toggle-secret/copy-uri.
*/
document.body.addEventListener('click', async (event) => {
  const el = event.target.closest('[data-action]');
  if (!el) return;
  const action = el.dataset.action;
  try {
    if (action === 'nav') {
      if (el.dataset.view !== 'photos' && state.photoSelecting && !state.deleting) exitPhotoSelect();
      location.hash = el.dataset.view;
      return;
    }
    if (action === 'photo-select-toggle') {
      if (state.deleting) return;
      if (state.photoSelecting) exitPhotoSelect();
      else state.photoSelecting = true;
      render();
      return;
    }
    if (action === 'photo-pick') {
      if (state.deleting) return;
      const id = el.dataset.id;
      if (state.photoSelected.has(id)) state.photoSelected.delete(id);
      else state.photoSelected.add(id);
      render();
      return;
    }
    if (action === 'photo-select-all') {
      if (state.deleting) return;
      const allSelected = state.library.length > 0 && state.photoSelected.size >= state.library.length;
      state.photoSelected = allSelected ? new Set() : new Set(state.library.map((file) => file.id));
      render();
      return;
    }
    if (action === 'photo-trash') {
      if (!state.photoSelected.size || state.deleting) return;
      state.sheet = { type: 'trash-confirm', source: 'photos', ids: [...state.photoSelected] };
      renderSheet();
      return;
    }
    if (action === 'confirm-trash') {
      await runConfirmedTrash();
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
      if (!state.selected.size || state.deleting) return;
      state.sheet = { type: 'trash-confirm', source: 'large', ids: [...state.selected] };
      renderSheet();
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

/** change 事件：多选框勾选；到期日输入后 PATCH 保存。/ change events: checkbox selection; expiry date input saved via PATCH. */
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

/** input 事件：记录 OAuth 输入草稿，重绘时不丢失。/ input events: keep OAuth draft so re-renders don't lose typed values. */
document.body.addEventListener('input', (event) => {
  const el = event.target;
  if (el.dataset.field === 'clientId') state.draft.clientId = el.value;
  if (el.dataset.field === 'clientSecret') state.draft.clientSecret = el.value;
});

/** 键盘：查看器打开时 Esc 关闭、左右方向键切换；输入框聚焦时不处理。/ Keyboard: Esc closes viewer, arrows navigate; ignored while typing in inputs. */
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

/** hash 变化（含浏览器后退）时切换标签并关闭查看器。/ On hash change (incl. back button) switch tab and close viewer. */
window.addEventListener('hashchange', () => {
  state.view = viewFromHash();
  state.viewer = null;
  if (state.view !== 'photos' && state.photoSelecting && !state.deleting) exitPhotoSelect();
  render();
  window.scrollTo(0, 0);
});

// 启动：确定标签、首次渲染、加载数据，并处理 OAuth 回调带回的 ?oauth=connected|error 提示。
// Startup: pick tab, first render, load data, and show ?oauth=connected|error toast from the OAuth callback.
state.view = viewFromHash();
if (!location.hash) history.replaceState(null, '', '#photos');
render();
reload(false).then(() => {
  const params = new URLSearchParams(location.search);
  if (params.get('oauth') === 'connected') toast(state.lang === 'zh' ? 'Google 账号已连接' : 'Google account connected');
  if (params.get('oauth') === 'error') toast(state.lang === 'zh' ? 'Google 连接没有完成' : 'Google connection did not finish');
  if (params.get('oauth')) history.replaceState(null, '', `${location.pathname}${location.hash}`);
});
