// ForHuman Academy & Operations – Oberfläche (ohne Build-Schritt, reine ES-Module).
import { icon, ICONS } from './icons.js';
import { t, LANG_NAMES, SPEECH, RTL } from './i18n.js';
import { classifyCode } from '/shared/codes.js';
import * as Drafts from './drafts.js';
import {openPhotoCamera,capturePhoto,stopPhotoCamera} from './photo-controls.js';

const $app = document.getElementById('app');
const S = {
  config: null, me: null,
  lang: localStorage.getItem('fh_lang') || 'de',
  branch: Number(localStorage.getItem('fh_branch')) || null,
  shift: localStorage.getItem('fh_shift') || 'open',
  photo: null, // { id } nach Upload – oder { blob, offline: true } ohne Netz
  photos: {}, // mehrere Fotos je Formular (z. B. Tank + Innenraum)
  drafts: { pending: 0, rejected: 0 },
  flash: null,
};
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const tr = (k) => t(k, S.lang);
const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString('de-DE', { timeZone: 'Europe/Berlin', dateStyle: 'short', timeStyle: 'short' }) : '–');

// --- API -----------------------------------------------------------------
class ApiError extends Error { constructor(status, body) { super(body?.message || 'Fehler'); this.status = status; this.body = body; } }
async function api(method, path, body, raw) {
  let res;
  try {
    res = await fetch(path, {
      method, credentials: 'same-origin',
      headers: raw ? { 'x-fh-request': '1', 'content-type': raw } : { 'x-fh-request': '1', 'content-type': 'application/json' },
      body: raw ? body : body ? JSON.stringify(body) : undefined,
    });
  } catch {
    throw new ApiError(0, { error: 'offline', message: tr('not_saved_offline') });
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data);
  return data;
}
const get = (p) => api('GET', p);
const post = (p, b) => api('POST', p, b || {});
const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v != null && v !== '')).toString();

async function uploadPhoto(file, purpose) {
  const blob = file.type === 'application/pdf' ? file : await shrinkImage(file);
  return api('POST', `/api/media?${qs({ branch: S.branch, purpose })}`, blob, blob.type || 'application/octet-stream');
}
async function shrinkImage(file) {
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, 1600 / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.round(bmp.width * scale); c.height = Math.round(bmp.height * scale);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise((r) => c.toBlob((b) => r(b || file), 'image/jpeg', 0.82));
  } catch { return file; }
}

// --- Grundgerüst -------------------------------------------------------------
function setLang(l) {
  S.lang = l; localStorage.setItem('fh_lang', l);
  document.documentElement.lang = l;
  document.documentElement.dir = RTL.has(l) ? 'rtl' : 'ltr';
  if (S.me) api('PUT', '/api/me/lang', { lang: l }).catch(() => {});
}
function roles() { return S.me?.branches.find((b) => b.id === S.branch)?.roles || []; }
const isManager = () => roles().some((r) => ['manager', 'admin'].includes(r));
const isTrainer = () => roles().some((r) => ['trainer', 'admin'].includes(r));
const isShiftLead = () => roles().some((r) => ['shift_lead', 'manager', 'admin'].includes(r));
const levelLabel = (l) => tr('level_' + l);

function shell(content, { tabs = true } = {}) {
  const demo = S.config?.demo ? `<div class="demo-banner" role="status">${esc(tr('demo_banner'))}</div>` : '';
  const off = `<div id="offline-banner" class="offline" role="alert" ${navigator.onLine ? 'hidden' : ''}>${esc(tr('offline'))}</div>`;
  // Meldung bleibt sichtbar, bis die Person die nächste Aktion ausführt (kein Verschwinden durch Neuaufbau).
  const flash = S.flash ? `<div class="flash ${S.flash.type}" role="status">${esc(S.flash.text)}</div>` : '';
  const dr = S.drafts.pending + S.drafts.rejected;
  const sync = S.me && dr ? `<a class="sync-banner ${S.drafts.rejected ? 'bad' : ''}" href="#/drafts" role="status">${icon('cloud')} ${esc(tr('drafts_unsent'))}: ${dr}${S.drafts.rejected ? ` · ${esc(tr('drafts_rejected'))}: ${S.drafts.rejected}` : ''}</a>` : '';
  const r = location.hash;
  // Zwei Bereiche in einer App: Aufgaben und Akademie (dazu „Mehr“ und für Leitung „Leitung“)
  const ACADEMY_ROUTES = ['#/academy', '#/train', '#/final', '#/texam', '#/learn', '#/exam', '#/help', '#/handbook', '#/welcome', '#/allergens', '#/chem', '#/sop'];
  const TASK_ROUTES = ['#/photocontrols','#/shift', '#/tasks', '#/task', '#/cleaning', '#/timer', '#/control', '#/drive', '#/taskhelp', '#/problem', '#/pest', '#/drafts', '#/report', '#/hold', '#/waste', '#/quality', '#/devices', '#/myproblems'];
  const active = (href) => (href === '#/academy' ? ACADEMY_ROUTES : href === '#/shift' ? TASK_ROUTES : [href]).some((x) => r.startsWith(x)) || (href === '#/shift' && (r === '' || r === '#/'));
  const tab = (href, ic, label) => `<a href="${href}" class="tab ${active(href) ? 'on' : ''}">${icon(ic)}<span>${esc(label)}</span></a>`;
  // Zusätzliche Links nur in der Seitenleiste (Computer/Tablet); unten auf dem Handy bleiben 4–5 Punkte
  const side = (href, ic, label) => `<a href="${href}" class="side-link ${r === href ? 'on' : ''}">${icon(ic)}<span>${esc(label)}</span></a>`;
  const nav = tabs && S.me ? `<nav class="tabs" aria-label="Navigation">
      <div class="side-brand"><img src="/logo-512.png" alt="ForHuman" width="112" height="112"></div>
      ${tab('#/home', 'home', tr('tab_home'))}${tab('#/shift', 'clip', tr('tab_tasks'))}${tab('#/academy', 'school', tr('tab_academy'))}
      ${side('#/me', 'user', tr('my_area'))}${side('#/train', 'list', tr('train_areas'))}${side('#/train/certs', 'award', tr('certificates'))}${side('#/handbook', 'book', tr('handbook'))}${side('#/help', 'help', tr('help_title'))}
      ${tab('#/more', 'apps', tr('tab_more'))}
      ${isManager() || isTrainer() || isShiftLead() ? tab('#/manage', 'settings', tr('tab_manage')) : ''}
      <a class="side-cert" href="#/train/certs">${icon('award')}<span>${esc(tr('my_certificates'))}</span>${icon('chev', 'rtl-flip')}</a></nav>` : '';
  const branchName = S.me?.branches.find((b) => b.id === S.branch)?.name;
  const initial = (S.me?.display_name || '?').trim().charAt(0).toUpperCase();
  const head = S.me ? `<header class="top">
      <div class="brand"><img src="/logo-192.png" alt="" width="44" height="44"><div class="wordmark"><b>FORHUMAN</b><span class="acad">ACADEMY</span><small>${esc(tr('app_name'))}</small></div></div>
      <div class="top-right">
        ${S.me.branches.length > 1 ? `<select data-change="branch" aria-label="${esc(tr('branch'))}">${S.me.branches.map((b) => `<option value="${b.id}" ${b.id === S.branch ? 'selected' : ''}>${esc(S.me.branches.some((x) => x.id !== b.id && x.name === b.name) ? branchLabel(b) : b.name)}</option>`).join('')}</select>` : `<span class="pill">${icon('store')} ${esc(branchName || '')}</span>`}
        <select data-change="lang" aria-label="${esc(tr('choose_lang'))}">${Object.keys(LANG_NAMES).map((k) => `<option value="${k}" ${k === S.lang ? 'selected' : ''}>${k.toUpperCase()}</option>`).join('')}</select>
        <span class="user-chip" title="${esc(S.me.display_name || '')}"><span class="avatar">${esc(initial)}</span><span class="uname">${esc(S.me.display_name || '')}</span></span>
        <button class="icon-btn" data-action="logout" title="${esc(tr('logout'))}" aria-label="${esc(tr('logout'))}">${icon('logout')}</button>
      </div></header>` : '';
  document.body.classList.toggle('with-side', !!nav);
  stopPhotoCamera();
  // nosemgrep – fremde Texte laufen durch esc(); geprüft von e2e/einschleusen.mjs
  $app.innerHTML = `${demo}${off}${head}${sync}<main id="main" tabindex="-1">${flash}${content}</main>${nav}`;
  // Balken und Fortschrittsring per Skript setzen (die Sicherheitsrichtlinie erlaubt keine style-Attribute im HTML)
  $app.querySelectorAll('[data-w]').forEach((el) => { el.style.width = Math.max(0, Math.min(100, Number(el.dataset.w) || 0)) + '%'; });
  $app.querySelectorAll('[data-p]').forEach((el) => { el.style.setProperty('--p', Number(el.dataset.p) || 0); });
}

// Nur das Ergebnis des zuletzt gestarteten Seitenaufbaus anzeigen (verhindert, dass langsame Antworten neuere Eingaben überschreiben)
let renderSeq = 0;
const render = (seq, ...args) => { if (seq === renderSeq) shell(...args); };

function speak(text) {
  if (!('speechSynthesis' in window)) return;
  speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(text);
  u.lang = SPEECH[S.lang] || 'de-DE';
  speechSynthesis.speak(u);
}
const canSpeak = () => 'speechSynthesis' in window;

function errorBox(e) {
  if (S.flash && S.flash.text === (e?.body?.message || e?.message)) return '';
  return `<div class="flash error" role="alert">${esc(e?.body?.message || e?.message || tr('error'))}</div>`;
}
function showError(e) {
  S.flash = { type: 'error', text: e?.body?.message || e?.message || tr('error') };
  if (e?.body?.error === 'daily_incomplete') S.flash.text = `${tr('daily_missing')}: ${S.flash.text.split(': ').slice(1).join(': ')}`;
  if (e?.status === 0 || (e?.status === 400 && document.querySelector('main form[data-submit]'))) {
    // Offline oder Angabe fehlt: Bildschirm (und Eingaben) behalten, nur die Fehlermeldung zeigen. Nichts wurde gespeichert.
    document.querySelectorAll('main .flash').forEach((f) => f.remove());
    document.getElementById('main')?.insertAdjacentHTML('afterbegin', `<div class="flash error" role="alert">${esc(S.flash.text)}</div>`);
    document.querySelectorAll('button[data-busy]').forEach((b) => { b.disabled = false; delete b.dataset.busy; }); // nur beim Absenden gesperrte, nie fachlich gesperrte
    window.scrollTo(0, 0);
    if (e.status !== 0) S.flash = null;
    return;
  }
  route();
}

// --- Start / Anmeldung -------------------------------------------------------------
function viewStart() {
  const langs = Object.entries(LANG_NAMES).map(([k, v]) => `<button class="lang-btn ${k === S.lang ? 'on' : ''}" data-action="set-lang" data-lang="${k}" lang="${k}">${v}</button>`).join('');
  const demo = S.config.demo ? `<section class="card"><h2>${esc(tr('try_demo_as'))}</h2><div class="persona-grid">
      ${['employee_halle', 'employee_leuna', 'shift_lead_halle', 'driver_halle', 'manager_halle', 'manager_leuna', 'trainer', 'admin'].map((p) => `<button class="big-btn" data-action="demo" data-persona="${p}">${icon(p.startsWith('employee') ? 'user' : p === 'admin' ? 'settings' : p === 'trainer' ? 'school' : p.startsWith('shift_lead') ? 'star' : p.startsWith('driver') ? 'car' : 'dash')}<span>${esc(tr('persona_' + p))}</span></button>`).join('')}
    </div></section>` : `<section class="card"><h2>${esc(tr('login'))}</h2>
      ${S.config.has_admin ? '' : `<p class="note">${esc(tr('no_admin_yet'))}</p>`}
      <form data-submit="login" class="form">
        <label>${esc(tr('username'))}<input name="username" autocomplete="username" required></label>
        <label>${esc(tr('password'))}<input name="password" type="password" autocomplete="current-password" required></label>
        <button class="primary">${esc(tr('login'))}</button>
      </form></section>`;
  const activationCode = /^#\/activate\/([A-Z2-9-]{14})$/.exec(location.hash)?.[1] || '';
  const verifyToken = /^#\/verify-registration\/([A-Za-z0-9_-]{43})$/.exec(location.hash)?.[1] || '';
  const registration = S.config.registration_enabled ? `<details class="card"><summary>${icon('user')} ${esc(tr('registration_personal'))}</summary>
    <form data-submit="self-registration" class="form"><p>${esc(tr('registration_intro'))}</p>
      <label>${esc(tr('registration_name'))}<input name="name" autocomplete="name" maxlength="80" minlength="2" required></label>
      <label>${esc(tr('registration_email'))}<input name="email" type="email" autocomplete="email" maxlength="254" required></label>
      <button class="primary">${esc(tr('registration_send'))}</button></form></details>` : '';
  const verification = verifyToken ? `<section class="card"><h2>${esc(tr('registration_verify'))}</h2><form data-submit="verify-registration" class="form">
    <button class="primary">${esc(tr('registration_verify'))}</button></form></section>` : '';
  const inviteForm = `<details class="card" ${activationCode ? 'open' : ''}><summary>${icon('lock')} ${esc(tr('invite_login'))}</summary>
      <form data-submit="redeem" class="form"><label>${esc(tr('invite_code'))}<input name="code" autocomplete="one-time-code" required placeholder="XXXX-XXXX-XXXX" value="${esc(activationCode)}"></label>
        <label>${esc(tr('new_password'))}<input name="password" type="password" autocomplete="new-password" minlength="10" required></label>
        <label>${esc(tr('repeat_password'))}<input name="password2" type="password" autocomplete="new-password" minlength="10" required></label>
        <button class="primary">${esc(tr('set_password'))}</button></form></details>`;
  shell(`<div class="start">
      <div class="hero"><img src="/logo-192.png" alt="" width="84" height="84"><h1>ForHuman Fried Chicken</h1><p>${esc(tr('app_name'))}</p></div>
      <section class="card"><h2>${icon('lang')} ${esc(tr('choose_lang'))}</h2><div class="lang-grid">${langs}</div></section>
      ${verification}${demo}${registration}${inviteForm}</div>`, { tabs: false });
}

// --- Mitarbeiter: eine Aufgabe pro Bildschirm -----------------------------------------
// Farbzone der Utensilien und freigegebenes Reinigungsmittel (nur freigegebene Angaben aus Etikett/Sicherheitsdatenblatt)
function cleaningBox(n) {
  if (!n.zone && !n.product) return '';
  const zone = n.zone ? `<p class="zone-line"><span class="zone-dot ${n.zone_color ? 'c-' + n.zone_color : 'c-none'}"></span>${esc(tr('utensils'))}: <b>${esc(n.zone_color ? tr('color_' + n.zone_color) : tr('color_unset'))}</b> · ${esc(tr('zone_' + n.zone))}</p>` : '';
  const p = n.product;
  const prod = p ? `<div class="product-box">${p.image_media_id ? `<img src="/api/media/${p.image_media_id}" alt="" class="product-img">` : ''}<div>
      <b>${icon('spray')} ${esc(p.name)}</b>
      ${p.approved ? `<dl class="facts"><dt>${esc(tr('cp_application'))}</dt><dd>${esc(p.application)}</dd><dt>${esc(tr('dosage'))}</dt><dd>${esc(p.dosage)}</dd>
        <dt>${esc(tr('contact_time'))}</dt><dd>${esc(p.contact_time)}</dd><dt>${esc(tr('ppe'))}</dt><dd>${esc(p.ppe)}</dd></dl>
        <a href="${esc(p.sds_url)}" target="_blank" rel="noopener">${esc(tr('sds'))}</a>` : `<p class="bad-text">${icon('warn')} ${esc(tr('cp_not_approved'))}</p>`}</div></div>` : '';
  return `<section class="clean-box">${zone}${prod}</section>`;
}

// Material zur Aufgabe (vom Betreiber zugeordnet); Foto nur, wenn freigegeben
const MAT_ICON = { cloth: 'clean', brush: 'clean', bucket: 'box', sponge: 'clean', scraper: 'build', gloves: 'hands', bottle: 'spray', other: 'box' };
function materialBox(n) {
  if (!n.materials?.length) return '';
  return `<section class="mat-box"><h3>${icon('box')} ${esc(tr('materials'))}</h3><ul class="mat-list">${n.materials.map((m) => `<li>
    ${m.image_media_id ? `<img src="/api/media/${m.image_media_id}" alt="" class="mat-img">` : `<span class="mat-ico">${icon(MAT_ICON[m.kind] || 'box')}</span>`}
    <span><b>${m.color ? `<span class="zone-dot c-${m.color}"></span>` : ''}${esc(m.name)}</b>${m.note ? `<small>${esc(m.note)}</small>` : ''}${m.supplier || m.article_no ? `<small>${esc([m.supplier, m.article_no].filter(Boolean).join(' · '))}</small>` : ''}</span></li>`).join('')}</ul></section>`;
}

function taskCard(n) {
  const sayText = `${n.title}. ${n.hint || ''}`;
  return `<article class="task-card ${n.status === 'rework' ? 'rework' : ''}" data-task="${n.id}">
        ${n.status === 'rework' ? `<div class="tag warn">${icon('history')} ${esc(tr('rework'))}</div>` : `<div class="tag">${esc(tr('next_task'))}</div>`}
        <div class="station-tag">${n.station ? esc(n.station) : esc(tr('general'))}</div>
        ${n.overdue ? `<div class="tag warn">${icon('warn')} ${esc(tr('overdue'))} · ${esc(new Date(n.work_date).toLocaleDateString('de-DE'))}</div>` : ''}
        ${n.cleaning_agent && !n.product ? `<p class="note">${esc(tr('cleaning_agent'))}: <b>${esc(n.cleaning_agent)}</b></p>` : ''}
        <div class="task-icon">${icon(n.icon, 'huge')}</div>
        <h1 class="task-title">${esc(n.title)}</h1>
        ${n.hint ? `<p class="task-hint">${esc(n.hint)}</p>` : ''}
        ${cleaningBox(n)}
        ${materialBox(n)}
        ${checklistBox(n)}
        ${n.measure_unit ? `<label class="value-input">${esc(tr('enter_value'))}<span><input id="value" inputmode="decimal" type="number" step="0.1" aria-label="${esc(tr('enter_value'))}"> ${esc(n.measure_unit)}</span></label>` : ''}
        ${n.photo_control ? `<section class="card"><b>${esc(tr('pc_required'))}</b><p>${esc(tr('pc_'+n.photo_control.status))} · ${n.photo_control.slots.length} ${icon('camera')}</p><button class="primary block" data-action="pc-start" data-id="${n.id}">${icon('camera')} ${esc(tr('pc_title'))}</button></section>` : n.photo_pair ? `${photoField('before', tr('photo_before'))}${photoField('evidence', tr('photo_after'))}` : n.requires_photo ? photoField('evidence', tr('photo_required')) : ''}
        <div class="actions">
          ${canSpeak() ? `<button class="act" data-action="speak" data-text="${esc(sayText)}">${icon('speak')}<span>${esc(tr('btn_speak'))}</span></button>` : ''}
          <a class="act" href="#/taskhelp/${n.id}">${icon('book')}<span>${esc(tr('btn_guide_task'))}</span></a>
          ${n.training ? `<a class="act" href="#/train/${n.training.id}">${icon('school')}<span>${esc(tr('btn_training'))}</span></a>` : ''}
          ${n.link === 'inventory' ? `<a class="act" href="#/inventory">${icon('box')}<span>${esc(tr('open_inventory'))}</span></a>` : ''}
          ${n.link === 'daily_early' || n.link === 'daily_late' ? `<a class="act" href="#/daily/${n.link === 'daily_early' ? 'early' : 'late'}">${icon('box')}<span>${esc(tr('daily_inventory'))}</span></a>` : ''}
          ${n.link === 'pest_check' ? `<a class="act" href="#/pest">${icon('bug')}<span>${esc(tr('pest_check'))}</span></a>` : ''}
          ${n.link === 'marinade' ? `<a class="act" href="#/marinade">${icon('prep')}<span>${esc(tr('marinade'))}</span></a>` : ''}
          ${n.link === 'goods' ? `<a class="act" href="#/goods">${icon('scan')}<span>${esc(tr('tab_goods'))}</span></a>` : ''}
          ${n.link === 'oil_check' || n.link === 'oil_change' ? `<a class="act" href="#/oil">${icon('oil')}<span>${esc(tr('tab_oil'))}</span></a>` : ''}
          <a class="act warn" href="#/problem/${n.id}">${icon('warn')}<span>${esc(tr('btn_problem'))}</span></a>
        </div>
        <button class="done-btn ${n.checklist && (S.checked?.[n.id] || []).length < n.checklist.steps.length ? 'waiting' : ''}" data-action="complete" data-id="${n.id}" ${n.photo_control && n.photo_control.status !== 'approved' ? 'disabled' : ''}>${icon('check')}<span>${esc(tr('btn_done'))}</span></button>
      </article>`;
}

async function viewShift() {
  const __seq = renderSeq;
  const shiftBtns = ['open', 'run', 'close'].map((s) => `<button class="seg ${S.shift === s ? 'on' : ''}" data-action="set-shift" data-shift="${s}">${icon(s === 'open' ? 'sun' : s === 'run' ? 'run' : 'moon')}<span>${esc(tr('shift_' + s))}</span></button>`).join('');
  let d;
  try { d = await get(`/api/shift/next?${qs({ branch: S.branch, shift: S.shift, lang: S.lang })}`); }
  catch (e) { return render(__seq, `<div class="segs">${shiftBtns}</div>${errorBox(e)}`); }
  if (d.locked) return render(__seq, `<div class="segs">${shiftBtns}</div>${await lockedCard(d.gate)}`);
  const pct = d.total ? Math.round((d.done / d.total) * 100) : 0;
  const mine = await get(`/api/my-stations?${qs({ branch: S.branch, shift: S.shift, lang: S.lang })}`).catch(() => []);
  const stationHead = mine.length
    ? `<section class="station-head"><small>${esc(tr('my_station_today'))}</small><div class="chips">${mine.map((m) => `<span class="chip on">${icon(m.icon)} ${esc(m.name)}${m.training ? ` · ${esc(tr('in_training'))}` : ''}</span>`).join('')}</div></section>`
    : d.personal ? '' : `<p class="note center">${esc(tr('no_plan'))}</p>`;
  const groups = `<div class="groups">${d.groups.map((g) => `<div class="group ${g.done === g.total ? 'complete' : ''}"><span>${g.station_id ? esc(g.station) : esc(tr('general'))}</span><b>${g.done}/${g.total}</b></div>`).join('')}</div>`;
  const progress = `${stationHead}<div class="progress"><span>${d.done} ${esc(tr('of'))} ${d.total}</span><progress max="100" value="${pct}" aria-label="${pct}%"></progress></div>${groups}${d.other_station_tasks ? `<p class="note center">${esc(tr('other_station_tasks'))} (${d.other_station_tasks})</p>` : ''}`;
  const presence = d.personal
    ? `<p class="personal-head">${icon('user')} <b>${esc(tr('my_tasks'))}</b>${d.team_open ? ` · ${d.team_open} ${esc(tr('team_open'))}` : ''}</p>`
    : `<button class="secondary block" data-action="presence">${icon('user')} ${esc(tr('i_work_this_shift'))}</button>`;
  let body;
  const n = d.next;
  if (!n) {
    body = d.photo_pending ? '' : `<section class="card center done-card">${icon('check', 'huge ok')}<h2>${esc(tr('all_done'))}</h2>${d.problems ? `<p>${esc(tr('problem_open_wait'))}</p>` : ''}</section>`;
  } else {
    S.current = n;
    body = `${taskCard(n)}
      <a class="pest-link" href="#/pest">${icon('bug')} ${esc(tr('pest_found'))}</a>`;
  }
  const trainings = d.open_trainings?.length ? `<section class="card banner-card">${icon('school')} <b>${esc(tr('open_trainings'))}</b>
      <ul class="plain">${d.open_trainings.map((o) => `<li><a href="#/learn/${o.course_id}">${esc(o.title)}</a>${o.expired ? ` <small class="badge warn">${esc(tr('expired_training'))}</small>` : ''}</li>`).join('')}</ul></section>` : '';
  const blocked = d.blocked.length ? `<section class="card muted"><h3>${icon('lock')} ${esc(tr('blocked_tasks'))}</h3>
      <ul class="plain">${d.blocked.map((b) => `<li>${icon(b.icon)} ${esc(b.title)}${b.station ? ` <small>(${esc(b.station)})</small>` : ''} ${b.reason === 'course' ? `<a href="#/learn/${b.required_course_id}">${esc(tr('tab_learn'))} →</a>` : `<small class="badge warn">${esc(tr('needs_station_check'))}</small>`}</li>`).join('')}</ul></section>` : '';
  const ctl = await get(`/api/controls/mine?branch=${S.branch}`).catch(() => ({ runs: [], reminders: [] }));
  const ctlOpen = ctl.runs.filter((r) => r.state !== 'done' && r.state !== 'late_done');
  const controls = (ctl.reminders.length || ctlOpen.length) ? `<section class="card banner-card controls-card">
      ${ctl.reminders.map((m) => `<p class="reminder">${icon('warn')} ${esc(m.message)} <button class="small" data-action="note-read" data-id="${m.id}">${esc(tr('dismiss'))}</button></p>`).join('')}
      ${ctlOpen.map((r) => `<a class="ctl-row ${r.state}" href="#/control/${r.id}">${icon(r.marinated ? 'prep' : 'box')} <b>${esc(r.list)}</b>
        <span>${esc(tr('control_due'))} ${esc(r.due_time)}</span><span class="badge ${r.state === 'overdue' || r.state === 'rework' ? 'change' : 'warn'}">${esc(tr('ctl_' + r.state))}</span></a>`).join('')}</section>` : '';
  const [ov, drv, myp] = await Promise.all([get(`/api/tasks/overview?${qs({ branch: S.branch, lang: S.lang })}`).catch(() => null), get(`/api/drivers/me?branch=${S.branch}`).catch(() => ({ driver: false })), get(`/api/problems/mine?branch=${S.branch}`).catch(() => [])]);
  const periods = ov && !ov.locked ? `<div class="period-tiles">${['daily', 'weekly', 'monthly'].map((p) => `<a class="period-tile ${ov.open[p] ? 'has-open' : 'all-ok'}" href="#/tasks/${p}">
      <b>${esc(tr(p))}</b><span>${ov.open[p] ? `${ov.open[p]} ${esc(tr('open_short'))}` : `${icon('check')} ${esc(tr('all_ok_short'))}`}</span></a>`).join('')}</div>` : '';
  const tool = (href, ic, label) => `<a class="tool-btn" href="${href}">${icon(ic)}<span>${esc(label)}</span></a>`;
  const tools = `<div class="tool-row">${tool('#/cleaning', 'spray', tr('tab_cleaning'))}${tool('#/controls', 'box', tr('control_lists'))}${tool('#/timer', 'history', tr('tab_timer'))}${drv.driver ? tool('#/drive', 'car', tr('drive_title')) : ''}${tool('#/report', 'warn', tr('report_hub'))}</div>`;
  const myProb = myp.length ? `<a class="banner warn-banner" href="#/myproblems">${icon('warn')} ${esc(tr('my_problems'))}: <b>${myp.length}</b></a>` : '';
  const topProg = d.total ? `<div class="shift-prog"><span class="sp-txt"><b>${d.done}</b> ${esc(tr('of'))} ${d.total} ${esc(tr('done_short'))}</span><span class="bar"><i data-w="${pct}"></i></span><span class="sp-pct">${pct}%</span></div>` : '';
  render(__seq, `<div class="segs">${shiftBtns}</div>${topProg}${myProb}${d.photo_pending ? `<a class="banner" href="#/photocontrols">${esc(tr('pc_wait'))} (${d.photo_pending})</a>` : ''}${body}${periods}${controls}${tools}${presence}${trainings}${progress}${blocked}`);
}

// --- Ware sperren, Kontrollstellen, Produktqualität (Mitarbeiter) ----------------------------------
function viewReportHub() {
  const b = (href, ic, label) => `<a class="big-btn" href="${href}">${icon(ic)}<span>${esc(label)}</span></a>`;
  shell(`<a class="back-link" href="#/shift">${icon('back')} ${esc(tr('tab_tasks'))}</a><h1 class="page-title">${icon('warn')} ${esc(tr('report_hub'))}</h1>
    <div class="persona-grid more-grid">${b('#/problem/', 'warn', tr('btn_problem'))}${b('#/devices', 'settings', tr('device_defect'))}${b('#/hold', 'lock', tr('hold_title'))}
      ${b('#/waste', 'trash', tr('waste_title'))}${b('#/quality', 'star', tr('quality_title'))}${b('#/pestpoints', 'bug', tr('pest_points'))}${b('#/photocontrols', 'camera', tr('pc_title'))}</div>`);
}
async function viewHold() {
  const __seq = renderSeq;
  let items, holds;
  try { [items, holds] = await Promise.all([get('/api/items'), get(`/api/holds?branch=${S.branch}`)]); } catch (e) { return render(__seq, errorBox(e)); }
  render(__seq, `<a class="back-link" href="#/shift">${icon('back')} ${esc(tr('tab_tasks'))}</a>
    <form data-submit="hold" class="card form"><h1>${icon('lock')} ${esc(tr('hold_title'))}</h1><p class="note">${esc(tr('hold_intro'))}</p>
      <label>${esc(tr('waste_item'))}<select name="item_id"><option value="">${esc(tr('waste_other_item'))}</option>${items.map((i) => `<option value="${i.id}">${esc(i.name)} (${esc(i.unit)})</option>`).join('')}</select></label>
      <label>${esc(tr('waste_free'))}<input name="item_name" maxlength="80"></label><label>${esc(tr('waste_qty'))}<input name="qty" inputmode="decimal"></label>
      <label>${esc(tr('hold_reason'))}<select name="source"><option value="temperature">${esc(tr('hs_temperature'))}</option><option value="goods">${esc(tr('hs_goods'))}</option><option value="quality">${esc(tr('hs_quality'))}</option><option value="manual">${esc(tr('hs_manual'))}</option></select></label>
      <label>${esc(tr('describe_problem'))}<input name="reason" required maxlength="300"></label>${photoField('evidence', tr('take_photo'))}
      <button class="primary block">${icon('lock')} ${esc(tr('hold_btn'))}</button></form>
    <h2>${esc(tr('hold_open'))}</h2><ul class="plain">${holds.map((h) => `<li><b>${esc(h.item_name)}</b>${h.qty ? ` · ${h.qty} ${esc(h.unit || '')}` : ''} · ${esc(h.reason)} <small>${fmtTime(h.created_at)}</small></li>`).join('') || `<li>${esc(tr('none'))}</li>`}</ul>`);
}
async function viewPestPoints() {
  const __seq = renderSeq;
  let pts;
  let cfg; try { [pts,cfg] = await Promise.all([get(`/api/pest/points?branch=${S.branch}`),get(`/api/photo-controls/config?branch=${S.branch}`)]); } catch (e) { return render(__seq, errorBox(e)); }
  render(__seq, `<a class="back-link" href="#/shift">${icon('back')} ${esc(tr('tab_tasks'))}</a><h1 class="page-title">${icon('bug')} ${esc(tr('pest_points'))}</h1>
    <p class="note">${esc(tr('pest_points_intro'))}</p>
    ${pts.map((p) => `<form data-submit="pest-point" data-id="${p.id}" class="card form"><b>${esc(p.code)} · ${esc(p.location)}</b><small>${p.last_at ? `${esc(tr('last'))}: ${fmtTime(p.last_at)} · ${esc(tr('pr_' + p.last_result))}` : ''}</small>
      <div class="yn-opts">${['ok', 'activity', 'damaged', 'missing'].map((r) => `<label class="option"><input type="radio" name="result" value="${r}" ${r === 'ok' ? 'checked' : ''}><span>${esc(tr('pr_' + r))}</span></label>`).join('')}</div>
      ${cfg.enabled ? `<button type="button" class="secondary" data-action="pc-point" data-id="${p.id}">${icon('camera')} ${esc(tr('pc_required'))}</button>` : ''}${photoField('problem', tr('take_photo'))}<input name="note" maxlength="300" placeholder="${esc(tr('note'))}"><button class="primary">${esc(tr('save'))}</button></form>`).join('') || `<p class="note">${esc(tr('pest_points_none'))}</p>`}`);
}
async function viewQuality() {
  const __seq = renderSeq;
  let st;
  try { st = await get('/api/quality/standards'); } catch (e) { return render(__seq, errorBox(e)); }
  render(__seq, `<a class="back-link" href="#/shift">${icon('back')} ${esc(tr('tab_tasks'))}</a><h1 class="page-title">${icon('star')} ${esc(tr('quality_title'))}</h1>
    ${st.length ? `<ul class="plain task-list">${st.map((x) => `<li><a class="task-row" href="#/quality/${x.id}">${x.image_media_id ? `<img class="mini" src="/api/media/${x.image_media_id}" alt="">` : icon('star', 'big')}<div><b>${esc(x.name)}</b></div></a></li>`).join('')}</ul>`
      : `<p class="banner">${esc(tr('quality_none'))}</p>`}`);
}
async function viewQualityCheck(id) {
  const __seq = renderSeq;
  let st;
  try { st = await get('/api/quality/standards'); } catch (e) { return render(__seq, errorBox(e)); }
  const x = st.find((s) => s.id === Number(id));
  if (!x) return render(__seq, errorBox({ message: tr('error') }));
  render(__seq, `<a class="back-link" href="#/quality">${icon('back')} ${esc(tr('quality_title'))}</a>
    <section class="card"><h1>${esc(x.name)}</h1>${x.image_media_id ? `<img class="step-photo" src="/api/media/${x.image_media_id}" alt="">` : ''}
      ${x.portion ? `<p><b>${esc(tr('portion'))}:</b> ${esc(x.portion)}</p>` : ''}<p>${esc(x.criteria || '')}</p></section>
    <form data-submit="quality-check" data-id="${x.id}" class="card form"><div class="yn-opts"><label class="option"><input type="radio" name="result" value="ok" checked><span>${esc(tr('q_ok'))}</span></label><label class="option"><input type="radio" name="result" value="deviation"><span>${esc(tr('q_dev'))}</span></label></div>
      <label>${esc(tr('q_what'))}<input name="deviation" maxlength="300"></label><label>${esc(tr('q_fix'))}<input name="correction" maxlength="300"></label>
      ${photoField('evidence', tr('photo_required'))}<button class="primary block">${esc(tr('save'))}</button></form>`);
}

// --- Gerät defekt melden ------------------------------------------------------------------------
async function viewDevices() {
  const __seq = renderSeq;
  let list;
  try { list = await get(`/api/devices?branch=${S.branch}`); } catch (e) { return render(__seq, errorBox(e)); }
  render(__seq, `<a class="back-link" href="#/shift">${icon('back')} ${esc(tr('tab_tasks'))}</a><h1 class="page-title">${icon('settings')} ${esc(tr('device_defect'))}</h1>
    <p class="note">${esc(tr('device_pick'))}</p>
    <ul class="plain task-list">${list.map((d) => `<li><a class="task-row ${d.blocked ? 'st-missed' : ''}" href="#/devices/${d.id}">${icon(d.kind === 'fryer' ? 'fryer' : d.kind === 'cooling' || d.kind === 'freezer' ? 'snow' : 'settings', 'big')}<div><b>${esc(d.name)}</b><small>${esc(d.location || '')}</small></div>
      ${d.blocked ? `<span class="badge change">${esc(tr('dv_blocked'))}</span>` : ''}</a></li>`).join('') || `<li class="note">${esc(tr('none'))}</li>`}</ul>`);
}
async function viewDeviceDefect(id) {
  const __seq = renderSeq;
  let list;
  try { list = await get(`/api/devices?branch=${S.branch}`); } catch (e) { return render(__seq, errorBox(e)); }
  const d = list.find((x) => x.id === Number(id));
  if (!d) return render(__seq, errorBox({ message: tr('error') }));
  render(__seq, `<a class="back-link" href="#/devices">${icon('back')} ${esc(tr('device_defect'))}</a>
    ${d.blocked ? `<div class="banner bad-text">${icon('warn')} ${esc(tr('device_blocked_hint'))}: ${esc(d.blocked_reason || '')}</div>` : ''}
    <form data-submit="device-defect" data-id="${d.id}" class="card form"><h1>${icon('settings')} ${esc(d.name)}</h1>
      <label>${esc(tr('device_what'))}<textarea name="description" rows="3" required minlength="3"></textarea></label>
      <label class="check"><input type="checkbox" name="safety"> ${esc(tr('device_safety'))}</label>
      ${photoField('problem', tr('photo_required'))}
      <button class="primary block">${icon('check')} ${esc(tr('send'))}</button></form>`);
}

// --- Warenverlust erfassen (ohne Preise für Mitarbeiter) ---------------------------------------
const WASTE_REASONS = ['expired', 'spoiled', 'overproduction', 'dropped', 'quality', 'returned', 'cooling_failure', 'other'];
async function viewWaste() {
  const __seq = renderSeq;
  let items, mine;
  try { [items, mine] = await Promise.all([get('/api/items'), get(`/api/waste?branch=${S.branch}`)]); } catch (e) { return render(__seq, errorBox(e)); }
  render(__seq, `<a class="back-link" href="#/shift">${icon('back')} ${esc(tr('tab_tasks'))}</a>
    <form data-submit="waste-entry" class="card form"><h1>${icon('trash')} ${esc(tr('waste_title'))}</h1>
      <label>${esc(tr('waste_item'))}<select name="item_id"><option value="">${esc(tr('waste_other_item'))}</option>${items.map((i) => `<option value="${i.id}">${esc(i.name)} (${esc(i.unit)})</option>`).join('')}</select></label>
      <label>${esc(tr('waste_free'))}<input name="item_name" maxlength="80"></label>
      <div class="grid2"><label>${esc(tr('waste_qty'))}<input name="qty" inputmode="decimal" required></label><label>${esc(tr('waste_unit'))}<input name="unit" maxlength="20" placeholder="${esc(tr('waste_unit_hint'))}"></label></div>
      <label>${esc(tr('waste_reason'))}<select name="reason" required>${WASTE_REASONS.map((r) => `<option value="${r}">${esc(tr('wr_' + r))}</option>`).join('')}</select></label>
      <p class="note">${esc(tr('waste_photo_hint'))}</p>${photoField('evidence', tr('take_photo'))}
      <label>${esc(tr('note'))}<input name="note" maxlength="300"></label>
      <button class="primary block">${icon('check')} ${esc(tr('save'))}</button></form>
    <h2>${esc(tr('waste_today'))}</h2><ul class="plain">${mine.map((w) => `<li>${fmtTime(w.created_at)} · <b>${w.qty} ${esc(w.unit)} ${esc(w.item_name)}</b> · ${esc(tr('wr_' + w.reason))}</li>`).join('') || `<li>${esc(tr('none'))}</li>`}</ul>`);
}

// --- Mir zugewiesene Störungen ---------------------------------------------------------------
async function viewMyProblems() {
  const __seq = renderSeq;
  let list;
  try { list = await get(`/api/problems/mine?branch=${S.branch}`); } catch (e) { return render(__seq, errorBox(e)); }
  render(__seq, `<a class="back-link" href="#/shift">${icon('back')} ${esc(tr('tab_tasks'))}</a><h1 class="page-title">${icon('warn')} ${esc(tr('my_problems'))}</h1>
    ${list.map((p) => `<section class="card ${p.priority === 'critical' ? 'crit' : ''}"><p>${p.priority === 'critical' ? `<span class="badge change">${esc(tr('critical'))}</span> ` : ''}<small>${esc(tr('pc_' + (p.category || 'other')))}${p.due_at ? ` · ${esc(tr('due_until'))} ${fmtTime(p.due_at)}` : ''}</small></p>
      <p><b>${esc(p.description)}</b></p>${p.media_id ? `<img class="evidence" src="/api/media/${p.media_id}" alt="" loading="lazy">` : ''}${p.manager_note ? `<p class="note">${esc(p.manager_note)}</p>` : ''}
      <form data-submit="problem-fix" data-id="${p.id}" class="form"><label>${esc(tr('what_done'))}<input name="note" required minlength="2"></label>${photoField('problem', tr('take_photo'))}
      <button class="primary block">${icon('check')} ${esc(tr('fix_done'))}</button></form></section>`).join('') || `<p class="note">${esc(tr('no_problems_mine'))}</p>`}`);
}

// --- Aufgaben-Liste: Täglich / Wöchentlich / Monatlich ----------------------------------------
const WEEKDAY = (date) => new Date(date + 'T12:00:00Z').toLocaleDateString(S.lang === 'ar' ? 'ar' : S.lang === 'tr' ? 'tr-TR' : S.lang === 'en' ? 'en-GB' : 'de-DE', { weekday: 'long', day: '2-digit', month: '2-digit', timeZone: 'UTC' });
async function viewTaskList(period) {
  const __seq = renderSeq;
  if (!['daily', 'weekly', 'monthly'].includes(period)) period = 'daily';
  let d;
  try { d = await get(`/api/tasks/overview?${qs({ branch: S.branch, lang: S.lang })}`); } catch (e) { return render(__seq, errorBox(e)); }
  if (d.locked) return render(__seq, await lockedCard(d.gate));
  const list = d[period];
  const BADGE = { done: 'ok', open: 'warn', rework: 'change', problem: 'change', missed: 'change', upcoming: '', skipped: '' };
  const row = (t) => {
    const canDo = t.id && ['open', 'rework'].includes(t.status) && t.date <= d.today;
    const inner = `${icon(t.status === 'done' ? 'check' : t.icon, 'big')}<div><b>${esc(t.title)}</b>
      <small>${esc(tr('shift_' + t.shift))}${t.done_by ? ` · ${icon('check')} ${esc(t.done_by)} ${fmtTime(t.done_at)}` : ''}</small></div>
      <span class="badge ${BADGE[t.status] ?? ''}">${esc(tr('status_' + t.status))}</span>`;
    return canDo ? `<li><a class="task-row st-${t.status}" href="#/task/${t.id}">${inner}</a></li>` : `<li><div class="task-row st-${t.status}">${inner}</div></li>`;
  };
  const groups = period === 'daily'
    ? ['open', 'run', 'close'].map((sh) => [tr('shift_' + sh), list.filter((t) => t.shift === sh)])
    : [...new Set(list.map((t) => t.date))].map((dt) => [`${WEEKDAY(dt)}${dt === d.today ? ` · ${tr('today')}` : ''}`, list.filter((t) => t.date === dt)]);
  const segs = ['daily', 'weekly', 'monthly'].map((p) => `<a class="seg ${p === period ? 'on' : ''}" href="#/tasks/${p}"><span>${esc(tr(p))}</span>${d.open[p] ? ` <b class="count">${d.open[p]}</b>` : ''}</a>`).join('');
  render(__seq, `<a class="back-link" href="#/shift">${icon('back')} ${esc(tr('tab_tasks'))}</a>
    <div class="segs three">${segs}</div>
    ${list.length ? groups.filter(([, arr]) => arr.length).map(([h, arr]) => `<h2 class="list-head">${esc(h)}</h2><ul class="plain task-list">${arr.map(row).join('')}</ul>`).join('')
      : `<section class="card center">${icon('check', 'huge ok')}<p>${esc(tr('no_tasks_period'))}</p></section>`}`);
}

// --- Start (Design 2.0): Begrüßung, Schulung fortsetzen, heutige Aufgaben, Prüfungen, Zertifikate, Fortschritt ---
function areaProgress(a) { const done = a.levels.filter((l) => l.state === 'certified').length; return { done, total: a.levels.length, pct: Math.round((done / (a.levels.length || 1)) * 100) }; }
function nextLesson(areas) {
  for (const st of ['needs_practical', 'preparing', 'open']) for (const a of areas) { const l = a.levels.find((x) => x.state === st); if (l) return { area: a, level: l }; }
  return null;
}
async function viewHome() {
  const __seq = renderSeq;
  let areas = [], certs = [], tasks = null, metro = null;
  try {
    [areas, certs, tasks, metro] = await Promise.all([get(`/api/train?${qs({ branch: S.branch, lang: S.lang })}`), get(`/api/train/certificates?lang=${S.lang}`),
      get(`/api/tasks/overview?${qs({ branch: S.branch, lang: S.lang })}`).catch(() => null), get(`/api/metro?branch=${S.branch}`).catch(() => null)]);
  } catch (e) { return render(__seq, errorBox(e)); }
  const levels = areas.flatMap((a) => a.levels);
  const cert = levels.filter((l) => l.state === 'certified').length;
  const ready = levels.filter((l) => ['open', 'preparing'].includes(l.state)).length;
  const nx = nextLesson(areas);
  const daily = tasks && !tasks.locked ? tasks.daily.filter((t) => t.date === tasks.today || !t.date) : null;
  const tOpen = daily ? daily.filter((t) => t.status !== 'done').length : 0;
  const pct = levels.length ? Math.round((cert / levels.length) * 100) : 0;
  const first = (S.me.display_name || '').split(' ')[0];
  const go = icon('chev', 'rtl-flip');
  const tile = (href, ic, title, sub, cls = '', badge = 0) => `<a class="tile ${cls}" href="${href}"><span class="tile-ico">${icon(ic)}</span>
    <span class="tile-txt"><b>${esc(title)}</b><small>${esc(sub)}</small></span>${badge ? `<span class="tile-badge">${badge}</span>` : ''}<span class="tile-go">${go}</span></a>`;
  render(__seq, `<section class="home-hero">
      <div class="hh-text"><h1>${esc(tr('welcome_name'))}, ${esc(first)}!</h1><p>${esc(tr('academy_hero_sub'))}</p><span class="hh-line"></span></div>
      <div class="ring" data-p="${pct}"><b>${pct}%</b><span>${esc(tr('learning_progress'))}</span></div>
      <div class="hh-art" aria-hidden="true">${icon('school')}</div>
    </section>
    <section class="prog-card"><div class="pc-head"><h2>${esc(tr('your_progress'))}</h2><b>${pct} %</b></div><span class="bar thick"><i data-w="${pct}"></i></span>
      <div class="pc-stats"><div>${icon('school')}<span><b>${cert} ${esc(tr('of'))} ${levels.length}</b><small>${esc(tr('levels_done'))}</small></span></div>
        <div>${icon('play')}<span><b>${ready}</b><small>${esc(tr('exams_ready'))}</small></span></div>
        <div>${icon('award')}<span><b>${certs.length}</b><small>${esc(tr('certificates'))}</small></span></div></div></section>
    <a class="next-card" href="${nx ? '#/train/' + nx.level.id : '#/train'}"><span class="nc-thumb">${icon(nx?.area.icon || 'school', 'nc-bg')}${icon('play', 'nc-play')}</span>
      <span class="nc-body"><small>${esc(tr('next_lesson'))}</small><b>${nx ? esc(nx.area.title) : esc(tr('all_certified'))}</b>${nx ? `<span>${nx.level.level} · ${esc(nx.level.label)}</span>` : ''}
      <span class="nc-btn">${esc(tr('start_lesson'))} ${icon('chev', 'rtl-flip')}</span></span></a>
    <div class="tile-grid">
      ${tile('#/me', 'user', tr('my_area'), tr('my_area_sub'))}
      ${tile('#/train', 'school', tr('tab_academy'), tr('tile_academy_sub'))}
      ${tile('#/welcome', 'shield', tr('health_title'), metro?.assignment ? tr('metro_' + metro.assignment.state) : tr('metro_resources'), '', metro?.assignment && metro.assignment.state !== 'complete' ? 1 : 0)}
      ${tile('#/tasks/daily', 'clip', tr('tab_tasks'), daily ? `${daily.length - tOpen} ${tr('tasks_done_of')} ${daily.length}` : tr('academy_first'), '', tOpen)}
      ${tile('#/train', 'shield', tr('exams'), `${ready} ${tr('exams_ready')}`)}
      ${tile('#/train/certs', 'award', tr('certificates'), certs[0] ? certs[0].title : tr('tile_certs_sub'), 'gold')}
      ${tile('#/final', 'award', tr('final_exam'), pct === 100 ? tr('final_ready') : `${pct} % · ${tr('final_need_100')}`, 'gold')}
      ${tile('#/more', 'apps', tr('tab_more'), tr('tile_more_sub'))}
    </div>
    <h2 class="sec-title">${icon('report')} ${esc(tr('learning_progress'))}</h2>
    <div class="progress-list">${areas.map((a) => { const p = areaProgress(a); return `<a class="prog-row" href="#/train">${icon(a.icon)}<span class="nm">${esc(a.title)}</span>
      <span class="bar"><i data-w="${p.pct}"></i></span><span class="num">${p.done}/${p.total}</span></a>`; }).join('')}</div>`);
}

// --- Akademie: alles zum Lernen an einem Ort ----------------------------------------------------
async function viewAcademy() {
  const __seq = renderSeq;
  let r;
  try { r = await get(`/api/readiness/me?branch=${S.branch}`); } catch (e) { return render(__seq, errorBox(e)); }
  const lead = isManager() || isTrainer() || isShiftLead();
  const ac = r.items.find((i) => i.key === 'academy')?.academy || { total: 0, done: 0, modules: [] };
  const LINK = { ifsg43: '#/welcome', employer_instruction: '#/welcome', onboarding: '#/handbook', trainings: '#/learn' };
  const ST = { certified: ['ok', tr('st_certified')], needs_practical: ['warn', tr('st_needs_practical')], open: ['', tr('st_open')] };
  const todo = r.items.filter((i) => i.blocking && !i.ok && i.key !== 'academy');
  const first = !r.released && !lead ? `<section class="card academy-first">
      <h1>${icon('school')} ${esc(tr('academy_first'))}</h1><p>${esc(tr('academy_first_text'))}</p>
      <div class="progress"><span>${ac.done} ${esc(tr('of'))} ${ac.total}</span><progress max="${ac.total || 1}" value="${ac.done}"></progress></div>
      <ol class="path">${ac.modules.map((m) => `<li class="${m.state}"><a href="#/train/${m.id}">${icon(m.state === 'certified' ? 'check' : 'school')}<span>${esc(m.title[S.lang] || m.title.de)}</span><span class="badge ${ST[m.state][0]}">${esc(ST[m.state][1])}</span></a></li>`).join('')}
        ${todo.map((i) => `<li class="open"><a href="${LINK[i.key] || '#/welcome'}">${icon('warn')}<span>${esc(tr('ready_' + i.key))}</span><span class="badge">${esc(tr('st_open'))}</span></a></li>`).join('')}</ol>
      ${r.ready ? `<p class="banner">${esc(tr('wait_release'))}</p>` : ''}</section>`
    : `<section class="card academy-ok">${icon('check', 'big ok')} <b>${esc(tr('academy_released'))}</b><a class="secondary" href="#/shift">${esc(tr('go_tasks'))}</a></section>`;
  const tile = (href, ic, label) => `<a class="big-btn" href="${href}">${icon(ic)}<span>${esc(label)}</span></a>`;
  render(__seq, `<h1 class="page-title">${icon('school')} ${esc(tr('tab_academy'))}</h1>${first}
    <div class="persona-grid more-grid">${tile('#/train', 'school', tr('train_areas'))}${tile('#/final', 'award', tr('final_exam'))}${tile('#/learn', 'star', tr('courses'))}${tile('#/handbook', 'book', tr('handbook'))}
      ${tile('#/help', 'help', tr('help_title'))}${tile('#/allergens', 'book', tr('allergens_title'))}${tile('#/chem', 'spray', tr('cleaning_agents'))}${tile('#/welcome', 'shield', tr('health_title'))}</div>`);
}

// --- Sperre: Einarbeitung / Hygiene-Check ---------------------------------------------------
async function lockedCard(gate) {
  if (gate.reason === 'not_released') {
    const r = await get(`/api/readiness/me?branch=${S.branch}`);
    const ac = r.items.find((i) => i.key === 'academy')?.academy;
    return `<section class="card lock-card center"><h1>${icon('school')} ${esc(tr('academy_first'))}</h1><p>${esc(tr('academy_locked_text'))}</p>
      ${ac ? `<div class="progress"><span>${ac.done} ${esc(tr('of'))} ${ac.total}</span><progress max="${ac.total || 1}" value="${ac.done}"></progress></div>` : ''}
      ${r.ready ? `<p class="banner">${esc(tr('wait_release'))}</p>` : ''}
      <a class="primary block big" href="#/academy">${icon('school')} ${esc(tr('go_academy'))}</a></section>`;
  }
  if (gate.reason === 'hygiene_check_required') {
    const items = ['clothes', 'shoes', 'hair', 'beard', 'nails', 'no_polish', 'jewelry', 'hands', 'wounds', 'no_ban', 'private_items', 'rules'];
    return `<form data-submit="hygiene" data-draft class="card form"><h1>${icon('shield')} ${esc(tr('hygiene_title'))}</h1><p class="note">${esc(tr('hygiene_intro'))}</p>
      ${items.map((k) => `<fieldset class="yn"><legend>${esc(tr('hy_' + k))}</legend><div class="yn-opts">
        <label class="option"><input type="radio" name="${k}" value="yes" required><span>${esc(tr('yes'))}</span></label>
        <label class="option"><input type="radio" name="${k}" value="no"><span>${esc(tr('no'))}</span></label></div></fieldset>`).join('')}
      <button class="primary block">${icon('check')} ${esc(tr('send'))}</button></form>`;
  }
  return `<section class="card lock-card"><h1>${icon('shield')} ${esc(tr('hygiene_title'))}</h1><p class="banner">${esc(gate.message)}</p></section>`;
}

// --- Kontrolllisten (Ist-Mengen, keine Warenwirtschaft) ------------------------------------
async function viewControls() {
  const __seq = renderSeq;
  let d;
  try { d = await get(`/api/controls/mine?branch=${S.branch}`); } catch (e) { return render(__seq, errorBox(e)); }
  const lists = await get(`/api/controls/lists?branch=${S.branch}`).catch(() => []);
  render(__seq, `<h1 class="page-title">${icon('box')} ${esc(tr('my_controls'))}</h1>
    <a class="secondary block" href="#/receive">${icon('scan')} ${esc(tr('goods_in'))}</a>
    ${d.runs.length ? `<div class="course-list">${d.runs.map((r) => `<a class="course" href="#/control/${r.id}">${icon(r.marinated ? 'prep' : 'box', 'big')}
      <div><b>${esc(r.list)}</b><small>${esc(tr('control_due'))} ${esc(r.due_time)}${r.assigned_name ? ' · ' + esc(r.assigned_name) : ''}</small></div>
      <span class="badge ${['done', 'late_done'].includes(r.state) ? 'ok' : r.state === 'open' ? 'warn' : 'change'}">${esc(tr('ctl_' + r.state))}</span></a>`).join('')}</div>`
      : `<p class="note">${esc(tr('no_controls'))}</p>`}
    <h2>${icon('add')} ${esc(tr('extra_check'))}</h2><p class="note">${esc(tr('extra_hint'))}</p>
    <div class="extra-list">${lists.map((l) => `<button class="secondary" data-action="ctl-extra" data-id="${l.id}">${icon(l.marinated ? 'prep' : 'box')} ${esc(l.name)}</button>`).join('')}</div>`);
}

async function viewChem() {
  const __seq = renderSeq;
  let list;
  try { list = await get(`/api/cleaning-products?branch=${S.branch}`); } catch (e) { return render(__seq, errorBox(e)); }
  list = list.filter((p) => p.status === 'approved');
  render(__seq, `<h1 class="page-title">${icon('spray')} ${esc(tr('cleaning_agents'))}</h1>
    ${list.map((p) => `<section class="card"><h2>${esc(p.name)}</h2>${p.manufacturer ? `<small>${esc(p.manufacturer)}</small>` : ''}
      <dl class="facts"><dt>${esc(tr('application'))}</dt><dd>${esc(p.application)}</dd><dt>${esc(tr('dosage'))}</dt><dd>${esc(p.dosage)}</dd>
      <dt>${esc(tr('contact_time'))}</dt><dd>${esc(p.contact_time)}</dd><dt>${esc(tr('ppe'))}</dt><dd>${esc(p.ppe)}</dd>${p.material_notes ? `<dt>!</dt><dd>${esc(p.material_notes)}</dd>` : ''}</dl>
      <a class="secondary" href="${esc(p.sds_url)}" target="_blank" rel="noopener noreferrer">${icon('book')} ${esc(tr('sds'))}</a></section>`).join('') || `<p class="note">${esc(tr('no_agents'))}</p>`}`);
}

async function viewReceive() {
  const __seq = renderSeq;
  let orders;
  try { orders = await get(`/api/stock/orders/open?branch=${S.branch}`); } catch (e) { return render(__seq, errorBox(e)); }
  render(__seq, `<a class="back-link" href="#/controls">${icon('back')} ${esc(tr('my_controls'))}</a><h1 class="page-title">${icon('scan')} ${esc(tr('goods_in'))}</h1>
    ${orders.map((o) => `<form data-submit="receive" data-id="${o.id}" class="card form">
      <div class="ctl-name">${o.image_media_id ? `<img class="thumb" src="/api/media/${o.image_media_id}" alt="">` : ''}<b>${esc(o.name)}</b>
        <small>${esc(tr('ordered'))}: ${o.qty_ordered} ${esc(o.unit)}${o.qty_received ? ` · ${esc(tr('qty_received'))}: ${o.qty_received}` : ''}${o.supplier ? ' · ' + esc(o.supplier) : ''}${o.expected_on ? ' · ' + esc(o.expected_on) : ''}</small></div>
      <div class="grid2"><label>${esc(tr('qty_received'))} (${esc(o.unit)})<input name="qty" type="number" inputmode="decimal" step="0.01" min="0.01" required></label>
        <label>${esc(tr('stock_after'))}<input name="stock_after" type="number" inputmode="decimal" step="0.01" min="0" required></label></div>
      <p class="note">${esc(tr('zero_ok'))}</p><button class="primary block">${icon('check')} ${esc(tr('send'))}</button></form>`).join('') || `<p class="note">${esc(tr('no_orders'))}</p>`}`);
}

async function viewControl(id) {
  const __seq = renderSeq;
  let r;
  try { r = await get(`/api/controls/runs/${id}`); } catch (e) { return render(__seq, errorBox(e)); }
  const done = ['done', 'late_done'].includes(r.state);
  const nowLocal = () => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(new Date()).map((x) => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}T${p.hour}:${p.minute}`; };
  const row = (i) => `<li class="ctl-item ${i.reorder ? 'below' : ''}"><div class="ctl-name">${i.image_media_id ? `<img class="thumb" src="/api/media/${i.image_media_id}" alt="">` : ''}<b>${esc(i.name)}</b>${i.critical ? ' <span class="badge warn">!</span>' : ''}
      <small>${i.unit === 'offen' ? esc(tr('unit_open')) : esc(i.unit)}${i.pack_info ? ' · ' + esc(i.pack_info) : ''} · ${i.min_qty == null ? esc(tr('min_open')) : `${esc(tr('min_qty'))} ${i.min_qty}`}</small>
      ${i.reorder ? `<span class="badge change">${esc(tr('below_min'))}</span>` : ''}</div>
      <input name="qty_${i.id}" type="number" inputmode="decimal" step="0.01" min="0" required value="${i.qty ?? ''}" ${done ? 'disabled' : ''} aria-label="${esc(tr('qty_actual'))} ${esc(i.name)}">
      ${r.marinated ? `<label class="ctl-sub">${esc(tr('marinated_at'))}<input name="mat_${i.id}" type="datetime-local" value="${esc(i.marinated_at || '')}" max="${nowLocal()}" ${done ? 'disabled' : ''}></label>
        ${i.use_by ? `<small>${esc(tr('use_by_short'))} ${fmtTime(i.use_by)}</small>` : ''}` : ''}</li>`;
  render(__seq, `<a class="back-link" href="#/controls">${icon('back')} ${esc(tr('my_controls'))}</a>
    <form data-submit="control" data-draft data-id="${r.id}" data-label="${esc(r.list)}" class="card form"><h1>${icon(r.marinated ? 'prep' : 'box')} ${esc(r.list)}</h1>
      <p><span class="badge ${done ? 'ok' : r.state === 'open' ? 'warn' : 'change'}">${esc(tr('ctl_' + r.state))}</span> ${esc(tr('control_due'))} <b>${esc(r.due_time)}</b>${r.assigned_name ? ' · ' + esc(r.assigned_name) : ''}</p>
      ${r.review_note ? `<div class="banner">${icon('warn')} ${esc(r.review_note)}</div>` : ''}
      <p class="note">${esc(tr('zero_ok'))}</p>
      <ul class="plain ctl-list">${r.items.map(row).join('')}</ul>
      ${r.marinated ? `<label>${esc(tr('temperature_c'))} · max. ${r.temp_max} °C<input name="temperature" type="number" inputmode="decimal" step="0.1" required value="${r.temperature ?? ''}" ${done ? 'disabled' : ''}></label>
        ${r.temp_alarm ? `<div class="banner bad-text">${icon('warn')} ${esc(tr('temp_too_high'))}: ${r.temperature} °C</div>` : ''}
        ${r.use_within_hours ? '' : `<p class="note">${esc(tr('use_by_open'))}</p>`}` : ''}
      ${done ? '' : `${r.photo_required ? photoField('evidence', tr('take_photo')) : photoField('evidence', tr('take_photo') + ' (optional)')}
      <button class="primary block">${icon('check')} ${esc(tr('send'))}</button>`}
    </form>`);
}

// (Kontrolllisten-Ende)


function photoField(purpose, label) {
  const p = S.photos[purpose] || (S.photo && S.photo.purpose === purpose ? S.photo : null);
  const ready = !!p;
  return `<div class="photo-field ${ready ? 'ready' : ''}">
      <label class="photo-btn">${icon('camera')}<span>${esc(ready ? (p.offline ? tr('photo_offline') : tr('photo_ok')) : label || tr('take_photo'))}</span>
      <input type="file" accept="image/*${purpose === 'receipt' || purpose === 'certificate' ? ',application/pdf' : ''}" ${purpose === 'certificate' ? '' : 'capture="environment"'} data-change="photo" data-purpose="${purpose}" hidden></label>
      ${ready && p.preview ? `<img class="thumb" src="${p.preview}" alt="">` : ''}</div>`;
}

// Richtig/Falsch-Beispiel: grüner Haken / rotes X; ohne Foto ein Platzhalter (Foto folgt nach Freigabe)
function exampleBox(x) {
  if (!x.good_id && !x.bad_id && !x.good_note && !x.bad_note) return '';
  const fig = (k, ok) => (x[k + '_id'] || x[k + '_note'] ? `<figure class="ex ${ok ? 'ex-good' : 'ex-bad'}">
      ${x[k + '_id'] ? `<img src="/api/media/${x[k + '_id']}" alt="" loading="lazy">` : `<span class="ex-ph">${icon('camera')}<small>${esc(tr('photo_follows'))}</small></span>`}
      <span class="ex-mark" aria-hidden="true">${ok ? '✓' : '✗'}</span>
      <figcaption><b>${esc(tr(ok ? 'ex_right' : 'ex_wrong'))}</b>${x[k + '_note'] ? ` · ${esc(x[k + '_note'])}` : ''}</figcaption></figure>` : '');
  return `<div class="examples">${fig('good', true)}${fig('bad', false)}</div>`;
}
function stepMedia(x) {
  return `${exampleBox(x)}${x.media_id ? `<img class="step-photo" src="/api/media/${x.media_id}" alt="" loading="lazy">` : ''}${x.video_id ? `<video class="step-video" src="/api/media/${x.video_id}" controls preload="metadata" playsinline></video>` : ''}`;
}
// Pflichtschritte aus der freigegebenen Anleitung: jeder einzeln abhaken (der Server prüft es beim Abschluss)
function checklistBox(n) {
  if (!n.checklist) return '';
  return `<fieldset class="checklist"><legend>${icon('list')} ${esc(tr('checklist_title'))}</legend>
    ${n.checklist.steps.map((x, i) => `<label class="check-step"><input type="checkbox" data-change="check-step" data-task="${n.id}" data-step="${i}" ${(S.checked?.[n.id] || []).includes(i) ? 'checked' : ''}><span class="num">${i + 1}</span><span class="txt">${esc(x.text)}</span></label>${stepMedia(x)}`).join('')}
    <p class="note">${esc(tr('checklist_note'))}</p></fieldset>`;
}
function videoField(purpose, label) {
  const p = S.photos[purpose] || (S.photo && S.photo.purpose === purpose ? S.photo : null);
  return `<div class="photo-field ${p ? 'ready' : ''}"><label class="photo-btn">${icon('camera')}<span>${esc(p ? tr('video_ok') : label)}</span>
    <input type="file" accept="video/mp4,video/webm,video/quicktime" data-change="photo" data-purpose="${purpose}" hidden></label></div>`;
}

async function completeTask(id) {
  const n = S.current;
  const body = {};
  if (n?.measure_unit) body.value = document.getElementById('value')?.value;
  if (S.photos.evidence?.id) body.media_id = S.photos.evidence.id; else if (S.photo?.purpose === 'evidence') body.media_id = S.photo.id;
  if (n?.photo_pair && S.photos.before?.id) body.before_media_id = S.photos.before.id;
  if (n?.checklist) body.checked = [...document.querySelectorAll('.checklist input[data-step]:checked')].map((x) => Number(x.dataset.step));
  try {
    const r = await post(`/api/tasks/${id}/complete`, body);
    S.photo = null; S.photos = {}; if (S.checked) delete S.checked[id];
    S.flash = { type: r.deviation ? 'error' : 'ok', text: r.deviation ? 'Grenzwert verletzt – Leitung ist informiert.' : tr('saved') };
    if (location.hash.startsWith('#/task/')) { history.back(); return; }
    route();
  } catch (e) { showError(e); }
}

const PROBLEM_CATS = ['other', 'hygiene', 'cooling', 'equipment', 'power', 'fire', 'glass', 'pest', 'injury', 'allergy', 'spoiled', 'cleaning', 'vehicle', 'goods'];
function viewProblem(taskId) {
  shell(`<section class="card"><h1>${icon('warn')} ${esc(tr('btn_problem'))}</h1>
      <form data-submit="problem" data-task="${taskId || ''}" class="form">
        <label>${esc(tr('problem_kind'))}<select name="category">${PROBLEM_CATS.map((c) => `<option value="${c}">${esc(tr('pc_' + c))}</option>`).join('')}</select></label>
        <label>${esc(tr('describe_problem'))}<textarea name="description" rows="3" required minlength="2"></textarea></label>
        <label class="check"><input type="checkbox" name="critical"> ${esc(tr('problem_critical'))}</label>
        ${photoField('problem', tr('take_photo'))}
        <div class="row"><a class="secondary" href="#/shift">${esc(tr('cancel'))}</a><button class="primary">${esc(tr('send'))}</button></div>
      </form></section>`);
}

async function viewSop(id) {
  const __seq = renderSeq;
  let s;
  try { s = await get(`/api/sops/${id}?lang=${S.lang}`); } catch (e) { return render(__seq, errorBox(e)); }
  if (!s.published) return render(__seq, `<section class="card">${esc(tr('sop_not_published'))}</section><a class="secondary" href="#/shift">${esc(tr('back'))}</a>`);
  const all = s.steps.map((x) => x.text).join(' ');
  render(__seq, `<section class="card sop">
      ${s.safety_review === 'pending' ? `<div class="banner danger">${icon('warn')} ${esc(tr('draft_not_for_use'))}</div>` : ''}
      ${!s.translation_reviewed ? `<div class="banner">${esc(tr('translation_unreviewed'))}</div>` : ''}
      <h1>${icon(s.icon)} ${esc(s.title)}</h1><p class="meta">${esc(s.code)} · Version ${s.version}</p>
      ${canSpeak() ? `<button class="act" data-action="speak" data-text="${esc(s.title + '. ' + all)}">${icon('speak')}<span>${esc(tr('btn_speak'))}</span></button>` : ''}
      <ol class="steps">${s.steps.map((x, i) => `<li><span class="num">${i + 1}</span><span class="step-ico">${icon(x.icon)}</span><p>${esc(x.text)}</p>${stepMedia(x)}</li>`).join('')}</ol>
      <button class="secondary" data-action="back">${esc(tr('back'))}</button></section>`);
}



// --- Hilfe direkt bei der Aufgabe (DE + AR nebeneinander) -----------------------------------
const ALLERGENS = ['gluten', 'crustaceans', 'eggs', 'fish', 'peanuts', 'soy', 'milk', 'nuts', 'celery', 'mustard', 'sesame', 'sulphites', 'lupin', 'molluscs'];
async function viewTaskHelp(id) {
  const __seq = renderSeq;
  let h;
  try { h = await get(`/api/tasks/${id}/help`); } catch (e) { return render(__seq, errorBox(e)); }
  const col = (L, title, hint, sop) => `<section class="card help-col" lang="${L}" dir="${L === 'ar' ? 'rtl' : 'ltr'}">
      <small class="lang-tag">${L === 'ar' ? 'العربية' : 'Deutsch'}</small>
      <h2>${esc(title || '–')}</h2>${hint ? `<p>${esc(hint)}</p>` : ''}
      ${sop ? `<h3>${icon('book')} ${esc(sop.title)}</h3><ol class="steps">${sop.steps.map((x, i) => `<li><span class="num">${i + 1}</span><span class="step-ico">${icon(x.icon)}</span><p>${esc(x.text)}</p>${stepMedia(x)}</li>`).join('')}</ol>` : ''}
      ${canSpeak() ? `<button class="act" data-action="speak-lang" data-lang="${L}" data-text="${esc([title, hint, ...(sop ? sop.steps.map((x) => x.text) : [])].filter(Boolean).join('. '))}">${icon('speak')}<span>${esc(tr('btn_speak'))}</span></button>` : ''}</section>`;
  const sop = h.sop && h.sop.de ? h.sop : null;
  render(__seq, `<button class="back-link linklike" data-action="back">${icon('back')} ${esc(tr('back'))}</button>
    <h1 class="page-title">${icon('help')} ${esc(tr('btn_help'))}</h1>
    ${h.device ? `<p class="meta">${icon('fryer')} ${esc(tr(h.device.type === 'pressure' ? 'fryer_pressure' : 'fryer_open'))}</p>` : ''}
    ${h.device && !h.device.approved ? `<div class="banner danger">${icon('lock')} ${esc(tr('device_no_guide'))}</div>` : ''}
    ${sop?.safety_review === 'pending' ? `<div class="banner danger">${icon('warn')} ${esc(tr('draft_not_for_use'))}</div>` : ''}
    ${h.sop && !sop ? `<p class="note">${esc(tr('sop_not_published'))}</p>` : ''}${!h.sop ? `<p class="note">${esc(tr('no_sop_yet'))}</p>` : ''}
    <div class="help-grid">${col('de', h.task.de.title, h.task.de.hint, sop?.de)}${col('ar', h.task.ar.title || h.task.de.title, h.task.ar.hint, sop?.ar)}</div>
    ${sop && sop.ar && !sop.ar_reviewed ? `<p class="note">${esc(tr('translation_unreviewed'))}</p>` : ''}
    ${sop && !sop.ar ? `<p class="note">${esc(tr('no_ar_sop'))}</p>` : ''}
    <a class="act warn" href="#/problem/${esc(id)}">${icon('warn')}<span>${esc(tr('btn_problem'))}</span></a>`);
}
async function viewAllergens() {
  const __seq = renderSeq;
  let d;
  try { d = await get(`/api/allergens?branch=${S.branch}`); } catch (e) { return render(__seq, errorBox(e)); }
  render(__seq, `<h1 class="page-title">${icon('book')} ${esc(tr('allergens_title'))}</h1>
    <p class="banner">${esc(tr('allergens_intro'))}</p>
    ${d.marinades.map((m) => `<section class="card"><h2>${esc(m.name)} <small>v${m.version}</small></h2>
      ${m.allergen_codes.length ? `<ul class="alg-chips">${m.allergen_codes.map((c) => `<li class="alg-chip">${esc(tr('alg_' + c))}${S.lang !== 'ar' ? ` <span lang="ar" dir="rtl">· ${esc(t('alg_' + c, 'ar'))}</span>` : ''}</li>`).join('')}</ul>` : `<p class="note">${esc(tr('allergens_not_set'))}</p>`}
      ${m.allergens ? `<p><small>${esc(m.allergens)}</small></p>` : ''}</section>`).join('') || `<p class="note">${esc(tr('allergens_not_set'))}</p>`}
    <h2>${esc(tr('allergens_all14'))}</h2><ul class="alg-chips">${d.codes.map((c) => `<li class="alg-chip muted">${esc(tr('alg_' + c))}</li>`).join('')}</ul>`);
}

// --- Offline-Entwürfe ---------------------------------------------------------------------
async function refreshDrafts() {
  if (!S.me || !Drafts.available()) { S.drafts = { pending: 0, rejected: 0 }; return []; }
  const list = await Drafts.listDrafts(S.me.id).catch(() => []);
  S.drafts = { pending: list.filter((d) => d.status === 'pending').length, rejected: list.filter((d) => d.status === 'rejected').length };
  return list;
}
let syncing = false;
async function syncNow(manual = false) {
  if (syncing || !S.me || !Drafts.available()) return;
  syncing = true;
  try {
    const r = await Drafts.syncDrafts(S.me.id, {
      upload: (blob, purpose, branch) => api('POST', `/api/media?${qs({ branch, purpose })}`, blob, blob.type || 'image/jpeg'),
      post: (url, body) => post(url, body),
    });
    await refreshDrafts();
    if (r.sent) S.flash = { type: 'ok', text: `${tr('drafts_sent')}: ${r.sent}` };
    else if (manual && r.pending) S.flash = { type: 'error', text: tr('not_saved_offline') };
    if (r.sent || r.rejected || manual) route();
  } finally { syncing = false; }
}
/** Abgabe senden; ohne Netz als Entwurf speichern (gilt NICHT als erledigt). photos: { feld: fotoState } */
async function sendOrDraft({ kind, label, url, body, photos = {} }) {
  const offlinePhotos = Object.fromEntries(Object.entries(photos).filter(([, p]) => p?.offline).map(([f, p]) => [f, { blob: p.blob, purpose: p.apiPurpose || 'evidence' }]));
  const full = { ...body };
  for (const [f, p] of Object.entries(photos)) if (p && !p.offline) full[f] = p.id;
  const draft = async () => {
    await Drafts.saveDraft({ user_id: S.me.id, branch: S.branch, kind, label, url, body: full, photos: offlinePhotos });
    await refreshDrafts();
    S.flash = { type: 'warn', text: tr('draft_saved') };
    return { draft: true };
  };
  if (Object.keys(offlinePhotos).length && !navigator.onLine) return draft();
  try {
    const send = { ...full };
    for (const [f, p] of Object.entries(offlinePhotos)) send[f] = (await api('POST', `/api/media?${qs({ branch: S.branch, purpose: p.purpose })}`, p.blob, p.blob.type || 'image/jpeg')).id;
    return await post(url, send);
  } catch (e) {
    if (e?.status === 0 && Drafts.available()) return draft();
    throw e;
  }
}
async function viewDrafts() {
  const __seq = renderSeq;
  const list = await refreshDrafts();
  render(__seq, `<h1 class="page-title">${icon('cloud')} ${esc(tr('drafts_title'))}</h1>
    <p class="banner">${esc(tr('drafts_intro'))}</p>
    ${list.length ? `<button class="primary block" data-action="sync-now">${icon('cloud')} ${esc(tr('sync_now'))}</button>
      <ul class="plain draft-list">${list.map((d) => `<li class="card draft ${d.status}"><b>${esc(d.label)}</b>
        <small>${esc(tr('draft_saved_at'))} ${fmtTime(d.saved_at)}${Object.keys(d.photos || {}).length ? ` · ${Object.keys(d.photos).length} ${esc(tr('photos'))}` : ''}</small>
        <span class="badge ${d.status === 'pending' ? 'warn' : 'change'}">${esc(tr(d.status === 'pending' ? 'draft_pending' : 'draft_rejected'))}</span>
        ${d.error ? `<p class="bad-text">${esc(d.error)}</p><p class="note">${esc(tr('draft_redo'))}</p>` : ''}
        <button class="secondary small" data-action="draft-discard" data-id="${esc(d.id)}">${esc(tr('draft_discard_btn'))}</button></li>`).join('')}</ul>`
      : `<p class="note">${esc(tr('drafts_none'))}</p>`}`);
}

// --- Fahrer & Fahrzeuge ---------------------------------------------------------------------
const berlinHour = () => Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', hour: '2-digit', hourCycle: 'h23' }).format(new Date()));
async function viewDrive() {
  const __seq = renderSeq;
  let d;
  try { d = await get(`/api/drivers/me?branch=${S.branch}`); } catch (e) { return render(__seq, errorBox(e)); }
  if (!d.driver) return render(__seq, `<h1 class="page-title">${icon('car')} ${esc(tr('drive_title'))}</h1><p class="note">${esc(tr('not_driver'))}</p>`);
  const sh = S.driveShift || (berlinHour() < 15 ? 'early' : 'late');
  S.driveShift = sh;
  const card = (v) => {
    const x = v.shifts[sh];
    const status = v.blocked ? ['change', tr('dv_blocked')] : x.ended ? ['ok', tr('dv_done')] : x.started ? ['warn', `${tr('dv_in_use')}: ${x.driver}`] : ['', tr('dv_free')];
    return `<section class="card vehicle ${v.blocked ? 'blocked' : ''}"><div class="ctl-name">${icon('car', 'big')}<b>${esc(v.label)}</b>${v.plate ? `<small>${esc(v.plate)}</small>` : ''}</div>
      <span class="badge ${status[0]}">${esc(status[1])}</span>
      ${v.blocked ? `<p class="bad-text">${icon('warn')} ${esc(tr('dv_blocked_hint'))}${v.blocked_reason ? `: ${esc(v.blocked_reason)}` : ''}</p>` : ''}
      ${!v.blocked && !x.started && d.licence.ok ? `<a class="primary block" href="#/drive/${v.id}/start">${icon('check')} ${esc(tr('dv_start'))}</a>` : ''}
      ${x.mine && x.started && !x.ended ? `<a class="primary block" href="#/drive/${v.id}/end">${icon('check')} ${esc(tr('dv_end'))}</a>` : ''}</section>`;
  };
  render(__seq, `<h1 class="page-title">${icon('car')} ${esc(tr('drive_title'))}</h1>
    ${d.licence.ok ? '' : `<div class="banner bad-text">${icon('warn')} ${esc(tr(d.licence.reason === 'licence_due' ? 'licence_due' : 'licence_unchecked'))}</div>`}
    <div class="segs two"><button class="seg ${sh === 'early' ? 'on' : ''}" data-action="drive-shift" data-shift="early">${icon('sun')}<span>${esc(tr('early_shift'))}</span></button><button class="seg ${sh === 'late' ? 'on' : ''}" data-action="drive-shift" data-shift="late">${icon('moon')}<span>${esc(tr('late_shift'))}</span></button></div>
    <p class="note">${esc(tr('dv_intro'))}</p>
    ${d.vehicles.map(card).join('') || `<p class="note">${esc(tr('no_vehicles'))}</p>`}`);
}
async function viewDriveCheck(vehicleId, kind) {
  const __seq = renderSeq;
  let d;
  try { d = await get(`/api/drivers/me?branch=${S.branch}`); } catch (e) { return render(__seq, errorBox(e)); }
  const v = d.vehicles?.find((x) => x.id === Number(vehicleId));
  if (!v || !['start', 'end'].includes(kind)) return render(__seq, errorBox({ message: tr('error') }));
  const sh = S.driveShift || (berlinHour() < 15 ? 'early' : 'late');
  const keys = kind === 'start' ? d.items.start : d.items.end;
  render(__seq, `<a class="back-link" href="#/drive">${icon('back')} ${esc(tr('drive_title'))}</a>
    <form data-submit="vehicle" data-draft data-vehicle="${v.id}" data-label="${esc(v.label)}" data-kind="${kind}" data-shift="${sh}" data-keys="${keys.join(',')}" class="card form">
      <h1>${icon('car')} ${esc(v.label)} · ${esc(tr(kind === 'start' ? 'dv_start' : 'dv_end'))}</h1>
      <p class="note">${esc(tr(sh === 'early' ? 'early_shift' : 'late_shift'))} · ${esc(tr('dv_yes_ok'))}</p>
      ${keys.map((k) => `<fieldset class="yn"><legend>${esc(tr('dv_' + k))}${d.items.safety.includes(k) ? ` <span class="badge change">${esc(tr('dv_safety'))}</span>` : ''}</legend><div class="yn-opts">
        <label class="option"><input type="radio" name="${k}" value="yes" required><span>${esc(tr('yes'))}</span></label>
        <label class="option"><input type="radio" name="${k}" value="no"><span>${esc(tr('no'))}</span></label></div></fieldset>`).join('')}
      <label>${esc(tr('dv_fuel'))}<select name="fuel_level"><option value="">–</option>${d.items.fuel.map((f) => `<option value="${f}">${esc(tr('fuel_' + f))}</option>`).join('')}</select></label>
      ${photoField('fuel', tr('dv_photo_fuel'))}${photoField('interior', tr('dv_photo_interior'))}
      <label>${esc(tr('dv_note'))}<textarea name="note" rows="2" maxlength="400"></textarea></label>
      ${kind === 'start' ? `<p class="note">${esc(tr('dv_safety_hint'))}</p>` : ''}
      <button class="primary block">${icon('check')} ${esc(tr('send'))}</button></form>`);
}

async function mDrivers() {
  const d = await get(`/api/drivers?branch=${S.branch}`);
  const vname = (id) => d.vehicles.find((v) => v.id === id)?.label || id;
  const LIC = { licence_unchecked: 'Führerscheinkontrolle fehlt', licence_due: 'Führerscheinkontrolle fällig' };
  return `<h1>${icon('car')} Fahrer & Fahrzeuge</h1>
    <p class="note">Fahrer machen Start- und Endkontrolle selbst (Tank- und Innenraumfoto). Ein „Nein“ bei Licht, Reifen, Bremsen oder Warnleuchten sperrt das Fahrzeug, bis die Leitung die Behebung einträgt. Gespeichert werden nur Führerscheinklasse, Prüfdatum und prüfende Person – keine Kopie und keine Nummer.</p>
    ${d.vehicles.filter((v) => v.blocked).map((v) => `<form data-submit="vehicle-unblock" data-id="${v.id}" class="card form alert-row"><b>${icon('warn')} ${esc(v.label)} gesperrt</b>
      <small>${esc(v.blocked_reason || '')} · ${fmtTime(v.blocked_at)}</small><label>Wie wurde der Mangel behoben?<input name="note" required maxlength="300"></label>
      <button class="primary">Wieder freigeben</button></form>`).join('')}
    <h2>Heute (${esc(d.date)})</h2>
    <ul class="plain">${d.checks.map((c) => `<li>${fmtTime(c.created_at)} · <b>${esc(vname(c.vehicle_id))}</b> · ${c.shift === 'early' ? 'Früh' : 'Spät'} · ${c.kind === 'start' ? 'Start' : 'Ende'} · ${esc(c.display_name)}
      ${c.fuel_level ? ` · Tank ${esc(tr('fuel_' + c.fuel_level))}` : ''}${c.safety_defect ? ' <span class="badge change">Sicherheitsmangel</span>' : ''}${c.note ? `<br><small>${esc(c.note)}</small>` : ''}
      <span class="thumbs"><a href="/api/media/${c.fuel_media_id}" target="_blank" rel="noopener">Tank</a> · <a href="/api/media/${c.interior_media_id}" target="_blank" rel="noopener">Innenraum</a></span></li>`).join('') || '<li>Noch keine Kontrolle.</li>'}</ul>
    <h2>Fahrer</h2>
    <ul class="plain">${d.drivers.map((p) => `<li>${p.active ? '' : '<s>'}<b>${esc(p.name)}</b>${p.active ? '' : '</s>'} · Klasse ${esc(p.licence_class || '–')} · geprüft ${p.licence_checked_on ? `${esc(p.licence_checked_on)} von ${esc(p.checked_by || '')}` : '–'}
      ${p.licence.ok ? '<span class="badge ok">OK</span>' : `<span class="badge change">${LIC[p.licence.reason]}</span>`}
      ${p.active ? ` <button class="secondary small" data-action="driver-off" data-id="${p.user_id}">Austragen</button>` : ''}</li>`).join('') || '<li>Noch keine Fahrer eingetragen.</li>'}</ul>
    <form data-submit="driver-add" class="card form"><h3>Fahrer eintragen / Führerschein geprüft</h3>
      <label>Person<select name="user_id" required>${d.staff.map((u) => `<option value="${u.id}">${esc(u.display_name)}</option>`).join('')}</select></label>
      <div class="grid2"><label>Klasse<input name="licence_class" maxlength="20" placeholder="z. B. B"></label><label>Original gesehen am<input name="licence_checked_on" type="date"></label></div>
      <label>Notiz (optional, keine Führerscheinnummer)<input name="licence_note" maxlength="200"></label>
      <p class="note">Ohne Prüfdatum ist die Person eingetragen, kann aber noch keine Fahrzeugkontrolle starten. Eigene Prüfung ist nicht möglich.</p>
      <button class="primary">Speichern</button></form>
    <form data-submit="driver-settings" class="card form"><h3>Prüfintervall Führerschein</h3>
      <label>Alle … Monate erneut prüfen (leer = kein Intervall)<input name="licence_check_months" type="number" min="1" max="36" value="${d.licence_check_months ?? ''}"></label>
      <p class="note">Das Intervall legt der Betreiber fest – die App gibt keinen Wert vor.</p><button class="primary">Speichern</button></form>
    <h2>Fahrzeuge</h2>
    ${d.vehicles.map((v) => `<form data-submit="vehicle-edit" data-id="${v.id}" class="card form"><div class="grid2"><label>Bezeichnung<input name="label" required maxlength="60" value="${esc(v.label)}"></label>
      <label>Kennzeichen<input name="plate" maxlength="20" value="${esc(v.plate || '')}"></label></div>
      <label class="check"><input type="checkbox" name="active" ${v.active ? 'checked' : ''}> aktiv</label><button class="secondary">Speichern</button></form>`).join('')}
    <form data-submit="vehicle-new" class="card form"><h3>Fahrzeug hinzufügen</h3><div class="grid2"><label>Bezeichnung<input name="label" required maxlength="60"></label><label>Kennzeichen<input name="plate" maxlength="20"></label></div>
      <button class="primary">Hinzufügen</button></form>`;
}

// --- Academy --------------------------------------------------------------------
async function viewLearn() {
  const __seq = renderSeq;
  let list, st;
  try { [list, st] = await Promise.all([get(`/api/courses?${qs({ branch: S.branch, lang: S.lang })}`), get(`/api/stations?${qs({ branch: S.branch, lang: S.lang })}`)]); } catch (e) { return render(__seq, errorBox(e)); }
  const ladder = ['new', 'crew', 'allrounder', 'trainer', 'shift_lead'];
  render(__seq, `<section class="card level-card"><small>${esc(tr('level'))}</small>
      <div class="ladder">${ladder.map((l, i) => `<span class="rung ${i < st.level.rank ? 'on' : ''} ${l === st.level.level ? 'current' : ''}">${i + 1}<small>${esc(levelLabel(l))}</small></span>`).join('')}</div>
      <p><b>${esc(levelLabel(st.level.level))}</b> · ${st.level.certified}/${st.level.total} ${esc(tr('my_stations'))}</p></section>
    <a class="primary block" href="#/train">${icon('school')} ${esc(tr('train_areas'))}</a>
    <a class="secondary block" href="#/help">${icon('book')} ${esc(tr('help_title'))}</a>
    <a class="secondary block" href="#/welcome">${icon('shield')} ${esc(tr('health_title'))}</a>
    <a class="secondary block" href="#/handbook">${icon('book')} ${esc(tr('handbook'))}</a>
    <h2>${icon('store')} ${esc(tr('my_stations'))}</h2>
    <div class="course-list">${st.stations.map((x) => `<div class="course">${icon(x.icon, 'big')}<div><b>${esc(x.name)}</b>${x.sop_id ? `<small><a href="#/sop/${x.sop_id}">${esc(tr('btn_guide'))} →</a></small>` : ''}</div>
      ${x.certified ? `<span class="badge ok">${esc(tr('certified'))}</span>` : `<span class="badge">${esc(tr('not_certified'))}</span>`}</div>`).join('')}</div>
    <h1 class="page-title">${icon('school')} ${esc(tr('courses'))}</h1>
    <div class="course-list">${list.map((c) => {
      const state = c.ok ? `<span class="badge ok">${esc(tr('qualified'))}</span>` : c.exam && c.needsPractical ? `<span class="badge warn">${esc(tr('needs_practical'))}</span>` : `<span class="badge">${esc(tr('not_started'))}</span>`;
      const st2 = c.expired ? `<span class="badge warn">${esc(tr('expired_training'))}</span>` : state;
      return `<a class="course" href="#/learn/${c.id}">${icon(c.icon, 'big')}<div><b>${esc(c.title)}</b><small>${c.steps_done}/${c.steps} ${esc(tr('step'))} ${c.safety_critical ? '· ' + icon('shield') : ''}${c.expires_at && !c.expired ? ` · ${esc(tr('valid_until'))} ${new Date(c.expires_at).toLocaleDateString('de-DE')}` : ''}</small></div>${st2}</a>`;
    }).join('')}</div>`);
}

async function viewCourse(id) {
  const __seq = renderSeq;
  let c;
  try { c = await get(`/api/courses/${id}?${qs({ branch: S.branch, lang: S.lang })}`); } catch (e) { return render(__seq, errorBox(e)); }
  // 1) Sprache selbst wählen (vor Beginn, jederzeit vor der Prüfung änderbar)
  const langPick = `<div class="lang-grid small">${c.langs.map((l) => `<button class="lang-btn ${l === c.lang ? 'on' : ''}" data-action="set-lang" data-lang="${l}" lang="${l}">${LANG_NAMES[l]}</button>`).join('')}</div>`;
  const i = Math.min(c.steps_done, c.steps.length - 1);
  const allDone = c.steps_done >= c.steps.length;
  const stepsHtml = c.steps.map((s, k) => `<li class="${k < c.steps_done ? 'done' : k === c.steps_done ? 'current' : 'todo'}"><span class="num">${k < c.steps_done ? icon('check') : k + 1}</span><span class="step-ico">${icon(s.icon)}</span><p>${esc(s.text)}</p></li>`).join('');
  const cur = c.steps[i];
  render(__seq, `<section class="card course-view">
      <a href="#/learn" class="back-link">${icon('back')} ${esc(tr('courses'))}</a>
      <h1>${icon(c.icon)} ${esc(c.title)}</h1>
      <p>${esc(c.intro || '')}</p>
      ${!c.translation_reviewed ? `<div class="banner">${esc(tr('translation_unreviewed'))}</div>` : ''}
      <h3>${esc(tr('choose_lang'))}</h3>${langPick}
      <progress max="${c.steps.length}" value="${c.steps_done}"></progress>
      ${!allDone ? `<div class="learn-step"><div class="task-icon">${icon(cur.icon, 'huge')}</div><p class="learn-text">${esc(tr('step'))} ${i + 1}/${c.steps.length}: ${esc(cur.text)}</p>
        <div class="actions">${canSpeak() ? `<button class="act" data-action="speak" data-text="${esc(cur.text)}">${icon('speak')}<span>${esc(tr('btn_speak'))}</span></button>` : ''}</div>
        <button class="done-btn" data-action="learn-step" data-id="${c.id}" data-step="${c.steps_done}" data-lang="${c.lang}">${icon('check')}<span>${esc(tr('understood'))}</span></button></div>` : ''}
      <ol class="steps">${stepsHtml}</ol>
      ${c.safety_critical ? `<p class="note">${icon('shield')} ${esc(tr('practical_hint'))}</p>` : ''}
      ${allDone ? `<a class="primary block" href="#/exam/${c.id}">${icon('school')} ${esc(tr('start_exam'))}</a>` : `<button class="primary block" disabled>${icon('lock')} ${esc(tr('exam_locked'))}</button>`}
    </section>`);
}

async function viewExam(id) {
  const __seq = renderSeq;
  let e;
  try { e = await get(`/api/courses/${id}/exam?lang=${S.lang}`); } catch (err) { return render(__seq, errorBox(err) + `<a class="secondary" href="#/learn/${id}">${esc(tr('back'))}</a>`); }
  render(__seq, `<section class="card exam"><h1>${icon('school')} ${esc(tr('start_exam'))}</h1>
      ${!e.translation_reviewed ? `<div class="banner">${esc(tr('translation_unreviewed'))}</div>` : ''}
      <form data-submit="exam" data-id="${id}" data-lang="${e.lang}">
      ${e.questions.map((q) => `<fieldset><legend>${q.index + 1}. ${esc(q.q)}</legend>${q.image ? `<div class="q-image">${icon(q.image, 'huge')}</div>` : ''}
        ${q.options.map((o, k) => `<label class="option"><input type="radio" name="q${q.index}" value="${k}" required><span>${esc(o)}</span></label>`).join('')}</fieldset>`).join('')}
      <button class="primary block">${esc(tr('submit_exam'))}</button></form></section>`);
}

function viewExamResult(id, r, questions) {
  shell(`<section class="card exam-result ${r.passed ? 'ok' : 'fail'}">
      ${icon(r.passed ? 'check' : 'warn', 'huge')}<h1>${esc(r.passed ? tr('passed') : tr('failed'))}</h1>
      <p class="score">${r.score} / ${r.total}</p>
      <ol class="plain results">${r.results.map((x, i) => `<li class="${x.correct ? 'ok' : 'bad'}">${icon(x.correct ? 'check' : 'warn')} ${esc(questions[i]?.q || '')} – <b>${esc(x.correct ? tr('correct') : tr('wrong'))}</b>${!x.correct ? `<br><small>✓ ${esc(questions[i]?.options[x.correct_option] || '')}</small>` : ''}</li>`).join('')}</ol>
      ${r.passed && r.needs_practical && !r.practical ? `<div class="banner">${icon('shield')} ${esc(tr('needs_practical'))}. ${esc(tr('practical_hint'))}</div>` : ''}
      <div class="row">${!r.passed ? `<a class="primary" href="#/learn/${id}">${esc(tr('repeat'))}</a>` : ''}<a class="secondary" href="#/learn">${esc(tr('courses'))}</a></div>
    </section>`);
}

// --- Schulungsbereiche (10 × 3 Stufen) ----------------------------------------------------
const TST = { open: '', locked: '', preparing: 'warn', needs_practical: 'warn', certified: 'ok' };
async function viewTrain(toCerts = false) {
  const __seq = renderSeq;
  let areas, certs;
  try { [areas, certs] = await Promise.all([get(`/api/train?${qs({ branch: S.branch, lang: S.lang })}`), get(`/api/train/certificates?lang=${S.lang}`)]); } catch (e) { return render(__seq, errorBox(e)); }
  render(__seq, `<h1 class="page-title">${icon('school')} ${esc(tr('train_areas'))}</h1><p class="note">${esc(tr('train_intro'))}</p>
    <a class="secondary block" href="#/help">${icon('book')} ${esc(tr('help_title'))}</a>
    <div class="area-list">${areas.map((a) => { const p = areaProgress(a); return `<section class="card area ${p.done === p.total ? 'complete' : ''}"><div class="area-head"><span class="area-ico">${icon(a.icon)}</span><div><h2>${esc(a.title)}</h2>
      <div class="bar"><i data-w="${p.pct}"></i></div><small>${p.done}/${p.total} ${esc(tr('levels_done'))}</small></div>${p.done === p.total ? `<span class="cert-seal" title="${esc(tr('certificates'))}">${icon('star')}</span>` : ''}</div>
      ${a.stations.length ? `<small class="note">${icon('store')} ${a.stations.map(esc).join(', ')}</small>` : ''}
      <div class="levels">${a.levels.map((l) => `<a class="level-pill ${l.state}" href="#/train/${l.id}"><b>${l.level}</b><span>${esc(l.label)}</span>
        <span class="badge ${TST[l.state]}">${esc(tr('st_' + l.state))}</span><small>${l.pool}/${l.pool_target} ${esc(tr('questions_pool'))}</small></a>`).join('')}</div></section>`; }).join('')}</div>
    <h2 class="sec-title" id="certs">${icon('star')} ${esc(tr('my_certificates'))}</h2><div class="cert-grid">${certs.map((c) => `<div class="cert-card">${icon('star', 'tile-ico')}<b>${esc(c.title)}</b><small>${new Date(c.issued_at).toLocaleDateString('de-DE')} · <code>${esc(c.code)}</code>${c.signed_by ? ` · ${esc(c.signed_by)}` : ''}</small></div>`).join('') || `<p class="note">–</p>`}</div>`);
  if (toCerts) document.getElementById('certs')?.scrollIntoView();
}

async function viewTrainModule(id) {
  const __seq = renderSeq;
  let m, areas = [];
  try { [m, areas] = await Promise.all([get(`/api/train/modules/${id}?${qs({ branch: S.branch, lang: S.lang })}`), get(`/api/train?${qs({ branch: S.branch, lang: S.lang })}`).catch(() => [])]); }
  catch (e) { return render(__seq, errorBox(e)); }
  const canStart = m.unlocked && m.exam_ready && m.state !== 'certified' && m.learned;
  const needLearn = m.unlocked && m.exam_ready && m.state !== 'certified' && !m.learned;
  const area = areas.find((a) => a.code === m.area_code);
  const p = area ? areaProgress(area) : null;
  const stIco = (l) => (l.state === 'certified' ? icon('check') : l.id === m.id ? icon('play') : l.state === 'locked' ? icon('lock') : icon('chev', 'rtl-flip'));
  render(__seq, `<nav class="crumbs" aria-label="Pfad"><a href="#/academy">${icon('home')}</a>${icon('chev', 'rtl-flip')}<a href="#/train">${esc(tr('train_areas'))}</a>${icon('chev', 'rtl-flip')}<b>${esc(m.area)}</b></nav>
    <div class="course-head"><span class="ch-ico">${icon(area?.icon || 'shield')}</span><div><h1>${esc(m.area)}</h1><p>${m.level} · ${esc(m.level_label)}</p></div></div>
    <div class="course-layout"><div class="course-main">
      ${m.video_url ? `<a class="media-panel" href="${esc(m.video_url)}" target="_blank" rel="noopener noreferrer">${icon('play', 'mp-play')}<span>${esc(tr('watch_video'))}</span></a>`
        : `<div class="media-panel empty">${icon('play', 'mp-play')}<span>${esc(tr('no_video'))}</span></div>`}
      ${!m.translation_reviewed ? `<div class="banner">${esc(tr('translation_unreviewed'))}</div>` : ''}
      ${!m.content_approved ? `<div class="banner">${icon('warn')} ${esc(tr('content_unapproved'))}</div>` : ''}
      <h2 class="sec-title">${icon('list')} ${esc(tr('step_by_step'))}</h2>
      ${needLearn ? `<div class="learn-done card"><p>${icon('list')} ${esc(tr('learn_first_text'))}</p><span class="bar thick"><i data-w="${Math.round((m.steps_done.length * 100) / (m.steps_total || 1))}"></i></span>
        <small>${m.steps_done.length} ${esc(tr('of'))} ${m.steps_total} ${esc(tr('steps_learned'))}</small></div>` : ''}
      <ol class="step-cards">${m.steps.map((s, k) => { const done = m.steps_done.includes(k); return `<li class="${done ? 'done' : ''}"><span class="sc-num">${done ? '✓' : k + 1}</span><p>${esc(s)}</p>
        ${m.unlocked && m.state !== 'certified' && k < m.steps_total ? (done ? `<span class="badge ok">${icon('check')} ${esc(tr('step_learned'))}</span>`
          : `<button class="secondary block step-btn" data-action="train-step" data-id="${m.id}" data-i="${k}">${icon('check')} ${esc(tr('step_learn_btn'))}</button>`) : ''}</li>`; }).join('')}</ol>
      ${canSpeak() ? `<div class="actions"><button class="act" data-action="speak" data-text="${esc(m.steps.join('. '))}">${icon('speak')}<span>${esc(tr('btn_speak'))}</span></button></div>` : ''}
      ${m.haccp_notes?.length ? `<section class="card"><h2>${esc(tr('haccp_study'))}</h2><ul class="plain">${m.haccp_notes.map(n=>`<li>${esc(n)}</li>`).join('')}</ul>
        ${canSpeak() ? `<button class="secondary" data-action="speak" data-text="${esc(m.haccp_notes.join('. '))}">${icon('speak')} ${esc(tr('btn_speak'))}</button>` : ''}</section>` : ''}
      ${m.haccp_required && !m.haccp_active ? `<div class="banner">${esc(tr('haccp_questions_missing'))}</div>` : ''}
      ${m.learned && m.state !== 'certified' ? `<p class="badge ok">${icon('check')} ${esc(tr('learned_done'))}</p>` : ''}
      ${m.open_points.length ? `<div class="banner">${icon('warn')} <b>${esc(tr('open_points'))}:</b><ul>${m.open_points.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></div>` : ''}
      ${m.state === 'needs_practical' ? `<div class="banner">${icon('shield')} ${esc(tr('practical_hint'))}</div>` : ''}
    </div>
    <aside class="course-side">
      ${p ? `<section class="side-card"><div class="pc-head"><h3>${esc(tr('course_progress'))}</h3><b class="gold-num">${p.pct} %</b></div>
        <span class="bar gold"><i data-w="${p.pct}"></i></span><small>${p.done} ${esc(tr('of'))} ${p.total} ${esc(tr('levels_done'))}</small></section>
      <section class="side-card"><h3>${esc(tr('course_modules'))}</h3><ol class="mod-list">${area.levels.map((l) => `<li class="${l.state} ${l.id === m.id ? 'cur' : ''}"><a href="#/train/${l.id}"><span class="mi">${stIco(l)}</span><span>${l.level}. ${esc(l.label)}</span></a></li>`).join('')}</ol></section>` : ''}
      <section class="side-card exam-card"><h3>${icon('clip')} ${esc(tr('stage_exam'))}</h3>
        <p class="note">${m.pool} ${esc(tr('questions_pool'))} · ${esc(tr('pass_mark'))}: ${m.pass_percent} %</p>
        <span class="badge ${TST[m.state]}">${esc(tr('st_' + m.state))}</span>
        ${m.last_attempt ? `<p class="note">${m.last_attempt.score}/${m.last_attempt.total} · ${esc(m.last_attempt.passed ? tr('passed') : tr('failed'))}</p>` : ''}
        ${needLearn ? `<p class="note">${icon('lock')} ${esc(tr('learn_first_short'))}</p>` : ''}
        ${canStart ? `<button class="primary block" data-action="train-start" data-id="${m.id}">${icon('play')} ${esc(m.last_attempt && !m.last_attempt.passed ? tr('repeat') : tr('start_test'))}</button>` : ''}</section>
      <section class="side-card cert-status">${icon('award', 'cs-ico')}<div><h3>${esc(tr('cert_status'))}</h3>
        ${m.certificate ? `<span class="badge ok">${icon('check')} ${esc(tr('st_certified'))}</span><small><code>${esc(m.certificate.code)}</code></small>` : `<span class="badge">${icon('check')} ${esc(tr('cert_after_exam'))}</span>`}</div></section>
    </aside></div>`);
}

// --- Kumulative Abschlussprüfung: erst bei 100 % der Pflichtbereiche, Gesamtzertifikat ------------------------------
async function viewFinal() {
  const __seq = renderSeq;
  let f;
  try { f = await get(`/api/train/final?${qs({ branch: S.branch, lang: S.lang })}`); } catch (e) { return render(__seq, errorBox(e)); }
  render(__seq, `<nav class="crumbs"><a href="#/academy">${icon('home')}</a>${icon('chev', 'rtl-flip')}<b>${esc(tr('final_exam'))}</b></nav>
    <div class="course-head"><span class="ch-ico">${icon('award')}</span><div><h1>${esc(tr('final_exam'))}</h1><p>${esc(tr('final_sub'))}</p></div></div>
    <section class="prog-card final-card"><div class="pc-head"><h2>${esc(tr('your_progress'))}</h2><b>${f.percent} %</b></div><span class="bar thick ${f.unlocked ? 'gold' : ''}"><i data-w="${f.percent}"></i></span>
      <p class="note">${f.done} ${esc(tr('of'))} ${f.total} ${esc(tr('final_areas_done'))} · ${f.per_area} ${esc(tr('final_per_area'))} · ${esc(tr('pass_mark'))}: ${f.pass_percent} %</p></section>
    ${f.certificate ? `<section class="side-card cert-status">${icon('award', 'cs-ico')}<div><h3>${esc(tr('final_cert'))}</h3><span class="badge ok">${icon('check')} ${esc(tr('st_certified'))}</span><small><code>${esc(f.certificate.code)}</code> · ${new Date(f.certificate.issued_at).toLocaleDateString('de-DE')}</small></div></section>` : ''}
    ${f.last_attempt && !f.certificate ? `<p class="note">${f.last_attempt.score}/${f.last_attempt.total} · ${esc(f.last_attempt.passed ? tr('passed') : tr('failed'))}</p>` : ''}
    ${f.unlocked ? (!f.certificate ? `<button class="primary block big" data-action="final-start">${icon('play')} ${esc(tr('start_test'))}</button>` : '')
      : `<section class="side-card"><h3>${icon('lock')} ${esc(tr('final_open'))}</h3><ul class="mod-list">${f.open.map((x) => `<li><a href="#/train/${x.id}"><span class="mi">${icon(x.state === 'unapproved' ? 'warn' : 'chev', x.state === 'unapproved' ? '' : 'rtl-flip')}</span><span>${esc(x.title)}${x.state === 'unapproved' ? ` · <small>${esc(tr('content_unapproved_short'))}</small>` : ''}</span></a></li>`).join('')}</ul></section>`}`);
}
async function viewFinalExam(id) {
  const __seq = renderSeq;
  let e;
  try { e = await get(`/api/train/final/attempts/${id}?lang=${S.lang}`); } catch (err) { return render(__seq, errorBox(err) + `<a class="secondary" href="#/final">${esc(tr('back'))}</a>`); }
  render(__seq, `<section class="card exam"><h1>${icon('award')} ${esc(tr('final_exam'))}</h1><p class="note">${e.questions.length} · ${esc(tr('pass_mark'))}: ${e.pass_percent} %</p>
    <form data-submit="final-exam" data-id="${e.id}">
    ${e.questions.map((q) => `<fieldset><legend>${q.index + 1}. ${esc(q.q)} ${q.safety ? `<span class="badge warn">${icon('shield')} ${esc(tr('safety_q'))}</span>` : ''}</legend>
      ${q.options.map((o, k) => `<label class="option"><input type="radio" name="q${q.index}" value="${k}" required><span>${esc(o)}</span></label>`).join('')}</fieldset>`).join('')}
    <button class="primary block">${esc(tr('submit_exam'))}</button></form></section>`);
}
function viewFinalResult(r) {
  shell(`<section class="card exam-result ${r.passed ? 'ok' : 'fail'}">${icon(r.passed ? 'award' : 'warn', 'huge')}<h1>${esc(r.passed ? tr('passed') : tr('failed'))}</h1>
    <p class="score">${r.score} / ${r.total} (${r.percent} %)</p>
    ${!r.safety_ok ? `<div class="banner">${icon('shield')} ${esc(tr('safety_failed'))}</div>` : ''}
    ${r.certificate ? `<p class="badge ok">${icon('award')} ${esc(tr('final_cert'))} · ${esc(r.certificate)}</p>` : ''}
    <ol class="plain results">${r.results.filter((x) => !x.correct).map((x) => `<li class="bad">${icon('warn')} ${esc(x.q)}<br><small>${esc(tr('your_answer'))}: ${esc(x.given)}</small><br><small>✓ ${esc(tr('right_answer'))}: <b>${esc(x.right)}</b></small>${x.explain ? `<p class="note">${esc(x.explain)}</p>` : ''}</li>`).join('')}</ol>
    <div class="row">${!r.passed ? `<button class="primary" data-action="final-start">${esc(tr('repeat'))}</button>` : ''}<a class="secondary" href="#/final">${esc(tr('final_exam'))}</a></div></section>`);
}

async function viewTrainExam(id) {
  const __seq = renderSeq;
  let e;
  try { e = await get(`/api/train/attempts/${id}?lang=${S.lang}`); } catch (err) { return render(__seq, errorBox(err) + `<a class="secondary" href="#/train">${esc(tr('back'))}</a>`); }
  render(__seq, `<section class="card exam"><h1>${icon('school')} ${esc(e.title)}</h1>
    ${!e.translation_reviewed ? `<div class="banner">${esc(tr('translation_unreviewed'))}</div>` : ''}
    <form data-submit="train-exam" data-id="${e.id}" data-module="${e.module_id}">
    ${e.questions.map((q) => `<fieldset><legend>${q.index + 1}. ${esc(q.q)} ${q.safety ? `<span class="badge warn">${icon('shield')} ${esc(tr('safety_q'))}</span>` : ''}</legend>
      ${q.options.map((o, k) => `<label class="option"><input type="radio" name="q${q.index}" value="${k}" required><span>${esc(o)}</span></label>`).join('')}</fieldset>`).join('')}
    <button class="primary block">${esc(tr('submit_exam'))}</button></form></section>`);
}

function viewTrainResult(moduleId, r) {
  shell(`<section class="card exam-result ${r.passed ? 'ok' : 'fail'}">
    ${icon(r.passed ? 'check' : 'warn', 'huge')}<h1>${esc(r.passed ? tr('passed') : tr('failed'))}</h1>
    <p class="score">${r.score} / ${r.total} (${r.percent} %)</p>
    ${!r.safety_ok ? `<div class="banner">${icon('shield')} ${esc(tr('safety_failed'))}</div>` : ''}
    ${r.needs_practical ? `<div class="banner">${icon('shield')} ${esc(tr('needs_practical'))}. ${esc(tr('practical_hint'))}</div>` : ''}
    ${r.certificate ? `<p class="badge ok">${icon('star')} ${esc(tr('st_certified'))} · ${esc(r.certificate)}</p>` : ''}
    <ol class="plain results">${r.results.filter((x) => !x.correct).map((x) => `<li class="bad">${icon('warn')} ${esc(x.q)}${x.safety ? ` <span class="badge warn">${esc(tr('safety_q'))}</span>` : ''}
      <br><small>${esc(tr('your_answer'))}: ${esc(x.given)}</small><br><small>✓ ${esc(tr('right_answer'))}: <b>${esc(x.right)}</b></small>${x.explain ? `<p class="note">${esc(x.explain)}</p>` : ''}</li>`).join('')}</ol>
    <div class="row">${!r.passed ? `<button class="primary" data-action="train-start" data-id="${moduleId}">${esc(tr('repeat'))}</button>` : ''}<a class="secondary" href="#/train">${esc(tr('train_areas'))}</a></div>
  </section>`);
}

async function viewHelp() {
  const __seq = renderSeq;
  const q = S.helpQ || '';
  let res = { results: [] };
  if (q) { try { res = await get(`/api/help?${qs({ q, lang: S.lang })}`); } catch (e) { return render(__seq, errorBox(e)); } }
  const kind = { training: ['school', tr('train_areas')], handbook: ['book', tr('handbook')], guide: ['list', tr('btn_guide')] };
  render(__seq, `<h1 class="page-title">${icon('book')} ${esc(tr('help_title'))}</h1>
    <form data-submit="help" class="form card"><label>${esc(tr('help_title'))}<input name="q" value="${esc(q)}" placeholder="${esc(tr('help_placeholder'))}" required></label>
      <button class="primary">${esc(tr('search'))}</button></form>
    ${q ? (res.results.length ? `<div class="course-list">${res.results.map((r) => `<a class="course" href="${esc(r.link)}">${icon(kind[r.kind][0], 'big')}<div><b>${esc(r.title)}</b><small>${esc(r.snippet)}</small></div><span class="badge">${esc(kind[r.kind][1])}</span></a>`).join('')}</div>`
      : `<p class="note">${esc(tr('no_results'))}</p>`) : ''}`);
}

// --- Timer (Haltezeiten) -------------------------------------------------------------
let timerTick = null, beeped = new Set();
function fmtRemain(sec) {
  const a = Math.abs(sec), m = Math.floor(a / 60), r = a % 60;
  return `${sec < 0 ? '+' : ''}${m}:${String(r).padStart(2, '0')}`;
}
function beep() {
  try { navigator.vibrate?.([300, 150, 300]); const ac = new AudioContext(); const o = ac.createOscillator(); o.frequency.value = 880; o.connect(ac.destination); o.start(); o.stop(ac.currentTime + 0.4); } catch { /* ohne Ton */ }
}
async function viewTimer() {
  const __seq = renderSeq;
  let products, data;
  try { [products, data] = await Promise.all([get(`/api/products?${qs({ branch: S.branch, lang: S.lang })}`), get(`/api/timers?${qs({ branch: S.branch, lang: S.lang })}`)]); } catch (e) { return render(__seq, errorBox(e)); }
  const offset = Date.parse(data.now) - Date.now(); // Serverzeit maßgeblich
  render(__seq, `<h1 class="page-title">${icon('history')} ${esc(tr('tab_timer'))}</h1>
    <section class="card"><h2>${esc(tr('running_timers'))}</h2>
      <div class="timers">${data.timers.map((t) => `<div class="timer ${t.state}" data-ends="${esc(t.ends_at)}" data-id="${t.id}" data-kind="${t.kind}">
        <div class="timer-main">${icon(t.product.icon, 'big')}<div><b>${esc(t.product.name)}</b><small>${esc(t.kind === 'hold' ? tr('hold') : tr('cook'))} · ${esc(t.started_by)}</small></div>
        <span class="countdown">${fmtRemain(t.remaining_s)}</span></div>
        <div class="row"><button class="secondary" data-action="timer-end" data-id="${t.id}" data-end="done" ${t.state === 'expired' && t.kind === 'hold' ? 'disabled' : ''}>${icon('check')} ${esc(tr('used'))}</button>
        <button class="danger" data-action="timer-end" data-id="${t.id}" data-end="discarded">${icon('trash')} ${esc(tr('discarded'))}</button></div>
        <p class="expired-label">${icon('warn')} ${esc(tr('expired'))}</p></div>`).join('') || '<p class="note">–</p>'}</div></section>
    <div class="product-grid">${products.filter((p) => p.active).map((p) => `<div class="product ${p.hold_minutes || p.cook_seconds ? '' : 'disabled'}">
      ${icon(p.icon, 'big')}<b>${esc(p.name)}</b>
      ${p.hold_minutes ? `<button class="primary" data-action="timer-start" data-id="${p.id}" data-kind="hold">${esc(tr('start_hold'))} · ${p.hold_minutes} ${esc(tr('min'))}</button>` : ''}
      ${p.cook_seconds ? `<button class="secondary" data-action="timer-start" data-id="${p.id}" data-kind="cook">${esc(tr('start_cook'))} · ${fmtRemain(p.cook_seconds)}</button>` : ''}
      ${!p.hold_minutes && !p.cook_seconds ? `<small class="note">${esc(tr('no_time_set'))}</small>` : ''}
      ${p.value_source ? `<small class="source">${esc(p.value_source)}</small>` : ''}</div>`).join('')}</div>`);
  clearInterval(timerTick);
  const tick = () => {
    if (!location.hash.startsWith('#/timer')) return clearInterval(timerTick);
    document.querySelectorAll('.timer[data-ends]').forEach((el) => {
      const rem = Math.round((Date.parse(el.dataset.ends) - (Date.now() + offset)) / 1000);
      el.querySelector('.countdown').textContent = fmtRemain(rem);
      if (rem <= 0 && !el.classList.contains('expired')) {
        el.classList.add('expired');
        const usedBtn = el.querySelector('[data-end=done]');
        if (usedBtn && el.dataset.kind === 'hold') usedBtn.disabled = true;
        if (!beeped.has(el.dataset.id)) { beeped.add(el.dataset.id); beep(); }
      }
    });
  };
  tick();
  timerTick = setInterval(tick, 1000);
}

// --- Wareneingang ---------------------------------------------------------------------
let scanState = null;
async function viewGoods() {
  const __seq = renderSeq;
  const items = await get('/api/items').catch(() => []);
  const sc = scanState;
  let result = '';
  if (sc) {
    const kindLabel = sc.kind === 'gtin' ? tr('code_gtin') : sc.kind === 'metro_article' ? tr('code_metro') : sc.kind === 'url' ? tr('code_url') : tr('code_unknown');
    result = `<div class="scan-result">
        <p><b>${esc(kindLabel)}</b>${sc.gtin ? ` · GTIN ${esc(sc.gtin)}` : ''}${sc.batch ? ` · ${esc(tr('batch'))} ${esc(sc.batch)}` : ''}${sc.bestBefore ? ` · ${esc(tr('best_before'))} ${esc(sc.bestBefore)}` : ''}</p>
        ${sc.kind === 'url' ? (sc.open_allowed ? `<button class="secondary" data-action="open-link" data-url="${esc(sc.url)}">${icon('link')} ${esc(tr('open_link'))} (${esc(sc.host)})</button>` : `<p class="note">${esc(tr('link_untrusted'))}: ${esc(sc.host || '')}</p>`) : ''}
        ${sc.item ? `<p class="match">${icon('check')} ${esc(sc.item.name)}</p>` : sc.unknown_id ? `<p class="note">${esc(tr('code_unknown'))}</p>` : ''}
      </div>`;
  }
  const sel = sc?.item?.id;
  const needsTemp = sc?.item?.needs_temperature;
  render(__seq, `<h1 class="page-title">${icon('scan')} ${esc(tr('tab_goods'))}</h1>
    <div class="quick-grid">
      <a class="secondary" href="#/daily/early">${icon('sun')} ${esc(tr('daily_inventory'))} ${esc(tr('early_shift'))}</a>
      <a class="secondary" href="#/daily/late">${icon('moon')} ${esc(tr('daily_inventory'))} ${esc(tr('late_shift'))}</a>
      <a class="secondary" href="#/inventory">${icon('box')} ${esc(tr('inventory'))}</a>
      <a class="secondary" href="#/pest">${icon('bug')} ${esc(tr('pest_check'))}</a>
      <a class="secondary" href="#/marinade">${icon('prep')} ${esc(tr('marinade'))}</a></div>
    <section class="card">
      <form data-submit="scan" class="form scan-form">
        <label>${esc(tr('scan_or_type'))}<input name="code" autocomplete="off" inputmode="text" value="${esc(sc?.raw || '')}"></label>
        <div class="row"><button type="button" class="secondary" data-action="camera-scan">${icon('camera')} ${esc(tr('camera_scan'))}</button><button class="primary">${esc(tr('check_code'))}</button></div>
      </form>
      <video id="scanvideo" class="scanvideo" playsinline muted hidden></video>
      ${result}
    </section>
    <section class="card">
      <form data-submit="receipt" class="form">
        <label>${esc(tr('item'))}<select name="item_id" required><option value="">–</option>${items.map((i) => `<option value="${i.id}" data-temp="${i.needs_temperature}" ${i.id === sel ? 'selected' : ''}>${esc(i.name)} (${esc(i.unit)})</option>`).join('')}</select></label>
        <div class="grid2">
          <label>${esc(tr('quantity'))}<input name="quantity" type="number" step="0.01" min="0.01" required></label>
          <label>${esc(tr('batch'))}<input name="batch" value="${esc(sc?.batch || '')}"></label>
          <label>${esc(tr('best_before'))}<input name="best_before" type="date" value="${esc(sc?.bestBefore || '')}"></label>
          <label>${esc(tr('temperature'))}${needsTemp ? ' *' : ''}<input name="temperature" type="number" step="0.1" ${needsTemp ? 'required' : ''}></label>
        </div>
        <label class="check"><input type="checkbox" name="condition_ok" checked> ${esc(tr('condition_ok'))}</label>
        <label>${esc(tr('reject_reason'))}<input name="reject_reason"></label>
        ${photoField('goods', tr('photo_required'))}
        <div class="row"><button class="danger" name="decision" value="rejected">${esc(tr('reject'))}</button><button class="primary" name="decision" value="accepted">${esc(tr('accept'))}</button></div>
      </form>
    </section>
    <section class="card"><h2>${icon('box')} ${esc(tr('stock'))}</h2><div id="stock">…</div></section>`);
  try {
    const stock = await get(`/api/stock?branch=${S.branch}`);
    const el = document.getElementById('stock');
    // nosemgrep – fremde Texte laufen durch esc(); geprüft von e2e/einschleusen.mjs
    if (el) el.innerHTML = stockTable(stock, false);
  } catch { /* Anzeige bleibt */ }
}

function stockTable(stock, manage) {
  return `<table class="tbl"><thead><tr><th>${esc(tr('item'))}</th><th>${esc(tr('stock'))}</th><th>${esc(tr('min_stock'))}</th>${manage ? '<th></th>' : ''}</tr></thead><tbody>
    ${stock.map((s) => `<tr class="${s.below_min ? 'low' : ''}"><td>${esc(s.name)}${s.metro_article_no ? `<br><small>METRO ${esc(s.metro_article_no)}</small>` : ''}</td><td>${s.qty} ${esc(s.unit)}${s.below_min ? ` <span class="badge warn">${esc(tr('reorder'))}</span>` : ''}</td><td>${s.min_qty}</td>
      ${manage ? `<td><form data-submit="count" data-item="${s.id}" class="inline"><input name="counted" type="number" step="0.01" min="0" placeholder="gezählt" aria-label="Gezählt"><button class="small">Inventur</button></form>
        <form data-submit="waste" data-item="${s.id}" class="inline"><input name="quantity" type="number" step="0.01" min="0.01" placeholder="Menge" aria-label="Menge"><input name="note" placeholder="Grund" aria-label="Grund"><button class="small">${esc(tr('waste'))}</button></form></td>` : ''}</tr>`).join('')}</tbody></table>`;
}

async function startCameraScan() {
  if (!('BarcodeDetector' in window) || !navigator.mediaDevices?.getUserMedia) { S.flash = { type: 'error', text: tr('scanner_unsupported') }; return route(); }
  const video = document.getElementById('scanvideo');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
  } catch (e) { return showError(e); }
  video.hidden = false; video.srcObject = stream; await video.play();
  // eslint-disable-next-line no-undef
  const det = new BarcodeDetector({ formats: ['qr_code', 'ean_13', 'ean_8', 'upc_a', 'upc_e', 'code_128', 'data_matrix'] });
  const stop = () => { stream.getTracks().forEach((tk) => tk.stop()); video.hidden = true; };
  const loop = async () => {
    if (video.hidden) return;
    try {
      const codes = await det.detect(video);
      if (codes.length) { stop(); return doScan(codes[0].rawValue); }
    } catch { /* weiter versuchen */ }
    requestAnimationFrame(loop);
  };
  loop();
  setTimeout(stop, 30000);
}

async function doScan(code) {
  // Lokale Vorprüfung (gleiche Logik wie Server) für sofortige Anzeige; der Server entscheidet verbindlich.
  void classifyCode(code, S.config.trusted_hosts);
  try { scanState = await post('/api/goods/scan', { branch: S.branch, code }); route(); } catch (e) { showError(e); }
}

// --- Tagesinventur (Früh/Spät mit Frist) ---------------------------------------------------
async function viewDaily(shift) {
  const __seq = renderSeq;
  const sh = shift === 'late' ? 'late' : 'early';
  let d;
  try { d = await get(`/api/daily?${qs({ branch: S.branch, shift: sh })}`); } catch (e) { return render(__seq, errorBox(e)); }
  const done = ['on_time', 'late_done'].includes(d.state);
  const badge = { open: 'warn', on_time: 'ok', late_done: 'change', missed: 'change' }[d.state];
  const filled = d.items.filter((i) => i.counted != null).length;
  let cat = '';
  render(__seq, `<h1 class="page-title">${icon('box')} ${esc(tr('daily_inventory'))}</h1>
    <div class="segs two"><a class="seg ${sh === 'early' ? 'on' : ''}" href="#/daily/early">${icon('sun')}<span>${esc(tr('early_shift'))}</span></a><a class="seg ${sh === 'late' ? 'on' : ''}" href="#/daily/late">${icon('moon')}<span>${esc(tr('late_shift'))}</span></a></div>
    <section class="card inv-head state-${d.state === 'missed' ? 'overdue' : d.state}"><b>${esc(new Date(d.date).toLocaleDateString('de-DE'))} · ${esc(tr('deadline'))} ${esc(d.deadline)} Uhr</b>
      <span class="badge ${badge}">${esc(tr('state_' + d.state))}${d.by ? ` · ${esc(d.by)} ${fmtTime(d.submitted_at)}` : ''}</span>
      <progress max="${d.items.length}" value="${filled}"></progress><small>${filled}/${d.items.length} · ${esc(tr('daily_rule'))}</small></section>
    ${d.source === 'pos' ? `<p class="note">${esc(tr('daily_pos'))}</p>` : ''}
    <form data-submit="daily" data-shift="${sh}" data-source="${d.source}" data-date="${esc(d.date)}" ${d.pos_mark ? `data-mark="${esc(d.pos_mark)}"` : ''} class="form daily-form">
      ${d.items.map((i) => { const head = i.category !== cat ? `<h3>${esc((cat = i.category))}</h3>` : '';
        return `${head}<div class="daily-row ${i.meat ? 'meat' : ''}"><label class="daily-name">${esc(i.name)} <small>(${esc(i.unit)})</small>${i.recount != null ? ` <small class="bad-text">${esc(tr('daily_recount'))} (${i.recount})</small>` : ''}
          <input name="c${i.item_id}" type="number" inputmode="${i.stock_version == null ? 'decimal' : 'numeric'}" step="${i.stock_version == null ? '0.01' : '1'}" min="0" value="${i.counted ?? ''}" ${i.stock_version == null ? '' : `data-version="${i.stock_version}"`} ${done ? 'disabled' : ''}></label>
          ${i.meat ? `<label>${esc(tr('marinated'))}<input name="m${i.item_id}" type="number" inputmode="decimal" step="${i.stock_version == null ? '0.01' : '1'}" min="0" value="${i.marinated ?? ''}" ${done ? 'disabled' : ''}></label>` : ''}
          <label>${esc(tr('unusable'))}<input name="u${i.item_id}" type="number" inputmode="decimal" step="${i.stock_version == null ? '0.01' : '1'}" min="0" value="${i.unusable ?? ''}" ${done ? 'disabled' : ''}></label></div>`; }).join('')}
      ${done ? '' : `<div class="row wrap"><button class="secondary" name="act" value="save">${esc(tr('save_draft'))}</button><button class="primary" name="act" value="submit">${icon('check')} ${esc(tr('submit_daily'))}</button></div>`}
    </form>
    <a class="secondary block" href="#/problem/">${icon('warn')} ${esc(tr('btn_problem'))}</a>`);
}

// --- Strict camera evidence -------------------------------------------------------------
const pcText=o=>o?.[S.lang]||o?.en||o?.de||'';
async function photoControlList(){
 const [cfg,runs]=await Promise.all([get(`/api/photo-controls/config?branch=${S.branch}`),get(`/api/photo-controls?branch=${S.branch}`)]);
 return `<h1 class="page-title">${icon('camera')} ${esc(tr('pc_title'))}</h1>
   <p class="note">${esc(tr('pc_ai'))}</p>
   ${S.me.is_admin?`<form data-submit="pc-config" class="card form"><p>${esc(tr('pc_activation_note'))}</p>
     <label>${esc(tr('pc_views'))}<input type="number" min="2" max="4" name="views" value="${cfg.views}" required></label>
     <button class="primary">${esc(tr('pc_activate'))}</button></form>`:''}
   ${!cfg.enabled?`<p class="banner">${esc(tr('pc_disabled'))}</p>`:''}
   <ul class="plain task-list">${runs.map(r=>`<li><a class="task-row" href="#/photocontrols/${r.id}">${icon('camera','big')}<div><b>${esc(pcText(r.title))}</b><small>${esc(r.owner)} · ${r.work_date} · ${r.evidence.length}/${r.slots.length}</small></div><span class="badge ${r.status==='approved'?'ok':'warn'}">${esc(tr('pc_'+r.status))}</span></a></li>`).join('')||'<li>–</li>'}</ul>`;
}
async function viewPhotoControls(){
 const seq=renderSeq;try{render(seq,await photoControlList());}catch(e){render(seq,errorBox(e));}
}
async function viewPhotoControl(id){
 const seq=renderSeq;let r;try{r=await get('/api/photo-controls/'+id);}catch(e){return render(seq,errorBox(e));}
 const mine=Number(S.me.id)===r.owner_id,edit=mine&&['open','rework'].includes(r.status);
 const next=r.slots.findIndex((s,i)=>!r.evidence.some(e=>e.slot===i));
 const camera=edit&&next>=0?`<section class="card form"><h2>${esc(tr('pc_'+r.slots[next].phase))} · ${esc(pcText(r.slots[next].text))}</h2>
   <label><input id="pc-privacy" type="checkbox"> ${esc(tr('pc_privacy'))}</label><button class="secondary" data-action="pc-open-camera">${icon('camera')} ${esc(tr('pc_camera'))}</button>
   <video id="pc-video" hidden class="step-video" autoplay muted playsinline></video>
   <button id="pc-take" class="primary" data-action="pc-take" data-id="${r.id}" data-slot="${next}" disabled>${esc(tr('pc_capture'))}</button></section>`:'';
 const photos=r.slots.map((s,i)=>{const e=r.evidence.find(x=>x.slot===i);return `<div class="card"><b>${esc(tr('pc_'+s.phase))} · ${esc(pcText(s.text))}</b>
   ${e&&!e.purged_at?`<img class="step-photo" src="/api/media/${e.media_id}" alt="${esc(pcText(s.text))}" loading="lazy"><small>${fmtTime(e.created_at)}</small>${e.ai_result?`<p class="badge warn">${esc(tr('pc_ai_'+e.ai_result))}</p>`:''}
   ${isShiftLead()&&!mine&&r.status==='pending'&&r.ai_status==='available'&&!e.ai_result&&!e.ai_done?`<form data-submit="pc-ai" data-id="${r.id}" data-slot="${i}" class="form"><label><input type="checkbox" name="no_people" required> ${esc(tr('pc_review_privacy'))}</label><button class="secondary">${esc(tr('pc_ai_run'))}</button></form>`:''}`:`<span class="badge warn">${esc(tr('pc_open'))}</span>`}</div>`;}).join('');
 const submit=edit&&next<0?`<form data-submit="pc-submit" data-id="${r.id}" class="card form">
   <label><input type="radio" name="result" value="clear" required> ${esc(tr('pc_clear'))}</label>
   <label><input type="radio" name="result" value="suspect" required> ${esc(tr('pc_suspect'))}</label>
   <label>${esc(tr('note'))}<textarea name="note" maxlength="500"></textarea></label>
   <button class="primary">${esc(tr('pc_submit'))}</button></form>`:'';
 const review=isShiftLead()&&!mine&&r.status==='pending'?`<form data-submit="pc-review" data-id="${r.id}" class="card form">
   <label>${esc(tr('note'))}<textarea name="note" maxlength="500"></textarea></label>
   <label><input type="checkbox" name="no_people"> ${esc(tr('pc_review_privacy'))}</label>
   <button class="primary" value="approved" ${r.finding?'disabled':''}>${esc(tr('pc_approve'))}</button><button class="secondary" value="rework">${esc(tr('pc_reject'))}</button></form>`:'';
 render(seq,`<a class="back-link" href="#/photocontrols">${esc(tr('pc_title'))}</a><h1>${esc(pcText(r.title))}</h1><p>${esc(r.owner)} · ${r.work_date} · ${r.evidence.length}/${r.slots.length}</p>
   <p class="badge warn">${esc(tr('pc_'+r.status))}</p><p class="note">${esc(tr(r.ai_status==='available'?'pc_ai_ready':'pc_ai'))}</p>${r.review_note?`<p class="banner">${esc(r.review_note)}</p>`:''}
   ${r.finding?`<p class="banner danger">${esc(tr('pc_suspect'))}: ${esc(r.finding)}</p>`:''}
   <a class="secondary block" href="#/problem/">${esc(tr('btn_problem'))}</a>
   ${camera}<div class="grid2">${photos}</div>${submit}${review}
   ${isManager()&&r.status!=='approved'?`<details class="card"><summary>${esc(tr('pc_reset'))}</summary><form data-submit="pc-reset" data-id="${r.id}" class="form"><label>${esc(tr('note'))}<input name="note" required maxlength="500"></label><label>${esc(tr('assigned_to'))} (ID)<input name="owner_id" inputmode="numeric" type="number" min="1" value="${r.owner_id}" required></label><button class="secondary">${esc(tr('pc_reset'))}</button></form></details>`:''}
   ${mine&&r.status==='approved'?`<a class="primary block" href="${r.occurrence_id?'#/task/'+r.occurrence_id:'#/pestpoints'}">${esc(tr('pc_task_back'))}</a>`:''}`);
}

// --- Schädlingskontrolle ------------------------------------------------------------------
async function viewPest() {
  const __seq = renderSeq;
  let d;
  try { d = await get(`/api/pest?branch=${S.branch}`); } catch (e) { return render(__seq, errorBox(e)); }
  const list = (arr) => `<ul class="bullets">${arr.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;
  render(__seq, `<h1 class="page-title">${icon('bug')} ${esc(tr('pest_check'))}</h1>
    <section class="card danger-card"><h2>${icon('warn')} ${esc(tr('pest_if_found'))}</h2><ol class="numbered">${d.guide.found.map((x) => `<li>${esc(x)}</li>`).join('')}</ol></section>
    <details class="card"><summary>${esc(tr('pest_watch'))}</summary>${list(d.guide.watch)}</details>
    <details class="card"><summary>${esc(tr('pest_prevent'))}</summary>${list(d.guide.prevent)}</details>
    <form data-submit="pest" class="form card"><h2>${icon('list')} ${esc(tr('pest_check'))}</h2>
      ${d.areas.map((a, k) => `<fieldset class="pest-area"><legend>${esc(a)}</legend>
        <div class="yn"><label class="yes"><input type="radio" name="f${k}" value="0" required> ✓ nichts gefunden</label><label class="no"><input type="radio" name="f${k}" value="1"> ✗ ${esc(tr('finding'))}</label></div>
        <div class="grid2"><label>Was gefunden?<input name="n${k}"></label><label>${esc(tr('measure'))}<input name="m${k}"></label></div>
        <label class="check"><input type="checkbox" name="d${k}"> ${esc(tr('done_short'))}</label></fieldset>`).join('')}
      <label class="check"><input type="checkbox" name="exterminator"> ${esc(tr('exterminator'))}</label>
      <label>${esc(tr('remarks'))}<textarea name="remarks" rows="2"></textarea></label>
      ${photoField('problem', tr('take_photo') + ' (Pflicht bei Befall)')}
      <button class="primary block">${icon('check')} ${esc(tr('save_check'))}</button></form>
    <h2>${icon('history')} Verlauf</h2><ul class="plain">${d.history.map((h) => `<li>${fmtTime(h.created_at)} · ${esc(h.by)} · ${h.infestation ? `<b class="bad-text">Befall: ${esc(h.areas.filter((a) => a.finding).map((a) => a.area).join(', '))}</b>` : 'kein Befall'}${h.exterminator_needed ? ' · Schädlingsbekämpfer erforderlich' : ''}</li>`).join('') || '<li>–</li>'}</ul>`);
}

// --- Passwort ändern (erzwungen bei Startpasswort) ----------------------------------------
function viewPassword() {
  shell(`<section class="card"><h1>${icon('lock')} ${esc(tr('set_password'))}</h1><p class="banner">${esc(tr('must_change'))}</p>
    <form data-submit="change-password" class="form"><label>${esc(tr('old_password'))}<input name="old_password" type="password" autocomplete="current-password" required></label>
      <label>${esc(tr('new_password'))}<input name="new_password" type="password" autocomplete="new-password" minlength="10" required></label>
      <label>${esc(tr('repeat_password'))}<input name="new_password2" type="password" autocomplete="new-password" minlength="10" required></label>
      <button class="primary block">${esc(tr('set_password'))}</button></form>
    <button class="secondary" data-action="logout">${esc(tr('logout'))}</button></section>`, { tabs: false });
}

// --- Willkommen & Nachweise --------------------------------------------------------------
async function viewWelcome() {
  const __seq = renderSeq;
  let w, metro, r;
  try { [w, metro, r] = await Promise.all([get(`/api/welcome?branch=${S.branch}`),get(`/api/metro?branch=${S.branch}`),get(`/api/readiness/me?branch=${S.branch}`)]); } catch (e) { return render(__seq, errorBox(e)); }
  const stBadge = (state) => `<span class="badge ${state === 'approved' ? 'ok' : state === 'pending' ? 'warn' : 'change'}">${esc(tr('st_' + state))}</span>`;
  const required = r.items.filter(i => i.blocking);
  const completed = required.filter(i => i.ok).length;
  const actions = { academy: '#/train', onboarding: '#/handbook', trainings: '#/learn' };
  const labels = { academy: 'health_academy', ifsg43: 'health_pass', employer_instruction: 'ready_employer_instruction', onboarding: 'ready_onboarding', trainings: 'ready_trainings', annual_hygiene: 'health_annual' };
  const healthLink = w.links.ifsg43;
  render(__seq, `<h1 class="page-title">${icon('shield')} ${esc(tr('health_title'))}, ${esc(w.name)}</h1>
    <section class="card"><h2>${esc(tr('health_pass'))}</h2>
      <p>${stBadge(w.ifsg43.state)}${w.ifsg43.issued_on ? ' · ' + esc(tr('issued_on')) + ' ' + esc(w.ifsg43.issued_on) : ''}</p>
      ${w.ifsg43.review_note ? `<p class="bad-text">${esc(w.ifsg43.review_note)}</p>` : ''}
      <p>${esc(tr('health_existing'))}</p>
      ${healthLink.url ? `<a class="secondary block" href="${esc(healthLink.url)}" target="_blank" rel="noopener noreferrer">${icon('link')} ${esc(tr('health_apply'))}${healthLink.authority ? ' · ' + esc(healthLink.authority) : ''}</a>` : `<p class="note">${esc(tr('health_no_link'))}</p>`}
      <p class="note">${esc(tr('health_authority'))}</p>
      ${healthLink.text ? `<p class="note">${esc(healthLink.text)}</p>` : ''}
      <button class="primary block" type="button" data-action="health-upload" data-type="ifsg43">${icon('camera')} ${esc(tr('cert_upload'))} (Foto/PDF)</button>
      <p class="note">${esc(tr('health_review'))}</p>
      <a href="https://www.gesetze-im-internet.de/ifsg/__43.html" target="_blank" rel="noopener noreferrer">§43 IfSG</a></section>
    <section class="card"><h2>${esc(tr('health_checklist'))}</h2>
      <div class="progress"><span>${completed} / ${required.length} ${esc(tr('health_done'))}</span><progress max="${required.length || 1}" value="${completed}"></progress></div>
      <ul class="plain welcome-list">${r.items.map(i => `<li class="welcome-item"><div><b>${esc(tr(labels[i.key]))}</b> ${stBadge(i.ok ? 'approved' : i.state === 'approved' ? 'expired' : i.state || 'missing')}
        ${i.key === 'annual_hygiene' ? `<small> · ${esc(tr('health_internal'))}</small>` : ''}
        ${i.key === 'academy' ? `<small> · ${i.academy.done}/${i.academy.total}</small>` : ''}
        ${i.issued_on ? `<p class="note">${esc(tr('issued_on'))}: ${esc(i.issued_on)}</p>` : ''}
        ${i.due_on ? `<p class="note">${esc(tr('health_next'))}: ${esc(i.due_on)}</p>` : ''}
        ${i.key === 'employer_instruction' && !i.ok ? `<p class="note">${esc(tr('health_contact_lead'))}</p>` : ''}
        ${actions[i.key] && !i.ok ? `<a class="secondary small" href="${actions[i.key]}">${esc(tr('health_open'))}</a>` : ''}
        </div></li>`).join('')}</ul>
      <p class="note">${esc(tr('health_followup'))}</p>
      ${r.ready && !r.released ? `<p class="banner">${esc(tr('wait_release'))}</p>` : ''}
      ${!r.ready && r.released ? `<p class="banner">${esc(tr('health_recheck'))}</p>` : ''}
    </section>
    <section class="card"><h2>${esc(tr('metro_course'))}</h2>
      ${metro.assignment ? `<p><span class="badge ${metro.assignment.state==='complete'?'ok':'warn'}">${esc(tr('metro_' + metro.assignment.state))}</span> ${metro.assignment.overdue ? esc(tr('metro_overdue')) : ''}</p>
        <p>${esc(tr('metro_due'))}: ${esc(metro.assignment.due_on)}${metro.assignment.expires_on ? ' · '+esc(tr('metro_expiry'))+': '+esc(metro.assignment.expires_on):''}</p>` : `<p>${esc(tr('metro_unassigned'))}</p>`}
      <p class="note">${esc(tr('metro_proof_required'))}</p>
      <ul class="plain">${Object.entries(metro.resources).filter(([,url])=>url).map(([k,url])=>`<li><a href="${esc(url)}" target="_blank" rel="noopener noreferrer">${esc(tr('metro_link_'+k))}</a></li>`).join('')}</ul></section>
    <form data-submit="certificate" id="health-upload" class="form card"><h2>${icon('camera')} ${esc(tr('cert_upload'))}</h2>
      <label>Art<select name="type" required><option value="ifsg43">${esc(tr('cert_ifsg43'))}</option><option value="metro_hygiene">${esc(tr('cert_metro'))}</option><option value="other">${esc(tr('cert_other'))}</option></select></label>
      <div class="grid2"><label>${esc(tr('issued_on'))}<input name="issued_on" type="date" required></label><label>${esc(tr('valid_until_opt'))}<input name="valid_until" type="date"></label></div>
      ${photoField('certificate', tr('cert_upload') + ' (Foto/PDF)')}
      <button class="primary block">${esc(tr('send'))}</button></form>
    <h2>${icon('history')} Meine Nachweise</h2><ul class="plain">${w.certificates.map((c) => `<li>${esc(c.type_label)} · ${esc(c.issued_on || '')} · ${esc(tr('st_' + c.status))}${c.review_note ? ' – ' + esc(c.review_note) : ''}${c.media_id ? ` · <a href="/api/media/${c.media_id}" target="_blank" rel="noopener">ansehen</a>` : ''}</li>`).join('') || '<li>–</li>'}</ul>`);
}

// --- Mehr ---------------------------------------------------------------------------------
function viewMore() {
  const __seq = renderSeq;
  const b = (href, ic, label) => `<a class="big-btn" href="${href}">${icon(ic)}<span>${esc(label)}</span></a>`;
  render(__seq, `<h1 class="page-title">${icon('dash')} ${esc(tr('tab_more'))}</h1><div class="persona-grid more-grid">
    ${b('#/me', 'user', tr('my_area'))}${b('#/goods', 'scan', tr('tab_goods'))}${b('#/daily/early', 'sun', tr('daily_inventory') + ' ' + tr('early_shift'))}${b('#/daily/late', 'moon', tr('daily_inventory') + ' ' + tr('late_shift'))}
    ${b('#/inventory', 'box', tr('inventory'))}${b('#/oil', 'oil', tr('tab_oil'))}${b('#/marinade', 'prep', tr('marinade'))}${b('#/pest', 'bug', tr('pest_check'))}${b('#/photocontrols', 'camera', tr('pc_title'))}
    ${b('#/controls', 'box', tr('control_lists'))}${b('#/problem/', 'warn', tr('btn_problem'))}${b('#/drive', 'car', tr('drive_title'))}${b('#/drafts', 'cloud', tr('drafts_title'))}</div>`);
}

// --- Mein Bereich (A1): eigener Dienstplan, eigene Aufgaben, Urlaub -------------------------------
const VAC_CLS = { requested: 'warn', approved: 'ok', rejected: 'change', withdrawn: '', cancelled: 'change' };
const fmtDay = (d, lang = S.lang) => new Date(`${d}T12:00:00Z`).toLocaleDateString(SPEECH[lang] || 'de-DE', { timeZone: 'Europe/Berlin', weekday: 'short', day: '2-digit', month: '2-digit', year: 'numeric', numberingSystem: 'latn', calendar: 'gregory' });
const fmtClock = (iso) => new Date(iso).toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' });
const vacRange = (v, lang) => `<bdi>${esc(fmtDay(v.from, lang))}</bdi>${v.to === v.from ? '' : ` – <bdi>${esc(fmtDay(v.to, lang))}</bdi>`}`;
async function viewMyArea() {
  const __seq = renderSeq;
  let d;
  try { d = await get(`/api/my/area?${qs({ branch: S.branch, lang: S.lang })}`); } catch (e) { return render(__seq, errorBox(e)); }
  const p = d.shift_plan, several = S.me.branches.length > 1, draft = S.vacDraft?.uid === S.me.id ? S.vacDraft : {}; S.vacDraft = null;
  const shifts = p.shifts.length ? `${p.shifts.map((s) => `<article class="card"><b>${esc(fmtDay(s.date))}</b><br><bdi>${fmtClock(s.starts_at)} – ${fmtClock(s.ends_at)}</bdi>${s.position ? ` · ${esc(s.position)}` : ''}${several ? `<br><small>${esc(s.branch)}</small>` : ''}</article>`).join('')}${p.fetched_at ? `<p class="note">${esc(tr('my_shifts_state'))} <bdi>${fmtTime(p.fetched_at)}</bdi></p>` : ''}`
    : `<p class="note">${esc(tr('my_shifts_none'))}</p>`;
  const tasks = `${d.tasks.locked ? `<p class="banner">${esc(tr('my_tasks_locked'))}</p>` : ''}${d.tasks.open.length ? `<ul class="plain my-list">${d.tasks.open.map((t) => `<li><a class="ctl-row" href="#/task/${t.id}">${icon(t.icon || 'clip')} <b>${esc(t.title)}</b><span>${esc(tr('shift_' + t.shift))}</span>${t.rework ? `<span class="badge change">${esc(tr('task_rework'))}</span>` : t.overdue ? `<span class="badge warn">${esc(tr('task_late'))}</span>` : ''}</a></li>`).join('')}</ul>` : d.tasks.locked ? '' : `<p class="note">${esc(tr('my_tasks_none'))}</p>`}
    <p><a href="#/shift">${esc(tr('my_tasks_all'))} →</a></p>`;
  const v = d.vacation;
  const form = v.can_request ? `<form data-submit="vacation-new" class="form card"><h3>${esc(tr('vac_new'))}</h3>
      <label>${esc(tr('vac_from'))}<input name="from" type="date" required min="${d.today}" value="${esc(draft.from || '')}"></label><label>${esc(tr('vac_to'))}<input name="to" type="date" required min="${d.today}" value="${esc(draft.to || '')}"></label>
      <label>${esc(tr('vac_note'))}<textarea name="note" maxlength="300" rows="2">${esc(draft.note || '')}</textarea></label><p class="note">${esc(tr('vac_note_hint'))}</p><button class="primary">${esc(tr('vac_send'))}</button></form>` : '';
  const list = v.requests.length ? v.requests.map((x) => `<article class="card vac-row"><p><b>${vacRange(x)}</b> · ${x.days} ${esc(tr('vac_days'))} <span class="badge ${VAC_CLS[x.status]}">${esc(tr('vac_' + x.status))}</span></p>${several ? `<small>${esc(x.branch)}</small>` : ''}
      ${x.note ? `<p class="note">${esc(x.note)}</p>` : ''}${x.decision_note ? `<p>${esc(tr('vac_reason'))}: ${esc(x.decision_note)}</p>` : ''}${x.status === 'requested' ? `<button class="small secondary" data-action="vacation-withdraw" data-id="${x.id}">${esc(tr('vac_withdraw'))}</button>` : ''}</article>`).join('') : `<p class="note">${esc(tr('vac_none'))}</p>`;
  render(__seq, `<h1 class="page-title">${icon('user')} ${esc(tr('my_area'))}</h1><h2>${icon('history')} ${esc(tr('my_time'))}</h2>${timeSection(d.time)}<h2>${icon('history')} ${esc(tr('my_shifts'))}</h2>${shifts}<h2>${icon('clip')} ${esc(tr('my_tasks'))}</h2>${tasks}<h2 id="vacation">${icon('sun')} ${esc(tr('vacation'))}</h2>${form}${list}<h2>${icon('lock')} ${esc(tr('complaints'))}</h2><p class="note">${esc(tr('cmp_sub'))}</p><p><a class="secondary" href="#/complaints">${esc(tr('complaints'))} →</a></p>`);
}
/** Leitung: Urlaubsanträge dieser Filiale */
async function mVacation() {
  const { requests } = await get(`/api/vacations?branch=${S.branch}`), ST = { approved: 'genehmigt', rejected: 'abgelehnt', withdrawn: 'zurückgezogen', cancelled: 'zurückgenommen' };
  const head = (v) => `<p><b>${esc(v.name)}</b> · ${vacRange(v, 'de')} · ${v.days} Kalendertage</p>${v.note ? `<p class="note">${esc(v.note)}</p>` : ''}`;
  const open = requests.filter((v) => v.status === 'requested'), rest = requests.filter((v) => v.status !== 'requested');
  return `<h1>${icon('sun')} Urlaub</h1><p class="note">Anspruch und Resttage rechnet die App nicht aus. Genehmigter Urlaub ändert einen schon geschriebenen Dienstplan nicht, die Person bekommt an diesen Tagen aber nicht mehr automatisch Aufgaben.</p>
    <h2>Offene Anträge (${open.length})</h2>${open.map((v) => `<form data-submit="vacation-decide" data-id="${v.id}" data-who="${esc(`${v.name}: ${fmtDay(v.from, 'de')} – ${fmtDay(v.to, 'de')}`)}" class="card form">${head(v)}
      <p>${v.others_off ? `<b class="bad-text">${v.others_off} ${v.others_off === 1 ? 'andere Person hat' : 'andere Personen haben'} in dieser Zeit Urlaub.</b>` : 'In dieser Zeit hat sonst niemand genehmigten Urlaub.'}${v.planned_shifts ? ` <b class="bad-text">Schon für ${v.planned_shifts} ${v.planned_shifts === 1 ? 'Schicht' : 'Schichten'} eingeplant: Bitte den Dienstplan ändern.</b>` : v.plan_complete ? '' : ' Bitte prüfen, ob der Dienstplan für diese Zeit schon fertig ist.'}</p>
      ${v.can_decide ? `<label>Grund (bei Ablehnung Pflicht)<textarea name="reason" maxlength="300" rows="2"></textarea></label><div class="grid2"><button class="primary" value="approved">Genehmigen</button><button class="secondary" value="rejected">Ablehnen</button></div>` : `<p class="note">Darüber entscheidet jemand anderes: bei Leitungen der Betreiber oder der Admin der Gesellschaft, sonst die Leitung der Filiale „${esc(v.branch)}“.</p>`}</form>`).join('') || '<p class="note">Keine offenen Anträge.</p>'}
    <h2>Entschieden</h2>${rest.map((v) => `<article class="card">${head(v)}<p><span class="badge ${VAC_CLS[v.status]}">${ST[v.status]}</span>${v.decided_by ? ` ${esc(v.decided_by)}` : ''} · ${fmtTime(v.decided_at)}</p>${v.decision_note ? `<p>Grund: ${esc(v.decision_note)}</p>` : ''}
      ${v.status === 'approved' && v.can_decide ? `<details><summary>Genehmigung zurücknehmen</summary><p class="note">Hat der Urlaub schon begonnen, endet er mit dem gestrigen Tag. Ab heute kann die Person wieder eingeteilt werden.</p><form data-submit="vacation-cancel" data-id="${v.id}" class="form"><label>Grund<input name="reason" required maxlength="300"></label><button class="secondary">Zurücknehmen</button></form></details>` : ''}</article>`).join('') || '<p class="note">Noch nichts entschieden.</p>'}`;
}

// --- Arbeitszeit und Dienstplan ohne Kasse (A4) ------------------------------------------------------
const hhmm = (m) => `${Math.floor(m / 60)}:${String(m % 60).padStart(2, '0')} h`;
const timeRange = (e) => `<bdi>${fmtClock(e.started_at)} – ${e.ended_at ? fmtClock(e.ended_at) : '?'}</bdi>`;
function timeSection(t) {
  const o = t.open, btn = (action, label, cls = 'secondary') => `<button class="${cls} block" data-action="time-stamp" data-do="${action}">${esc(tr(label))}</button>`;
  const now = o ? `<section class="card time-card"><p><b>${esc(tr('time_since'))} <bdi>${fmtClock(o.started_at)}</bdi></b>${S.me.branches.length > 1 ? ` · ${esc(o.branch)}` : ''}</p>${o.break_since ? `<p class="banner">${esc(tr('time_on_break'))} <bdi>${fmtClock(o.break_since)}</bdi></p>` : ''}
      ${o.break_since ? btn('break_end', 'time_break_end', 'primary') : btn('break_start', 'time_break_start')}${btn('end', 'time_end')}</section>`
    : t.can_start ? btn('start', 'time_start', 'primary') : t.mode === 'pos' ? `<p class="note">${esc(tr('time_pos'))}</p>` : '';
  const row = (e) => `<article class="card"><p><b>${esc(fmtDay(e.date))}</b><br>${timeRange(e)} · ${esc(tr('time_break'))} ${e.break_minutes} min${e.state === 'closed' ? ` · <b><bdi>${hhmm(e.work_minutes)}</bdi></b>` : ` <span class="badge change">${esc(tr('time_' + e.state))}</span>`}</p>
      ${e.changes.map((c) => `<p class="note">${esc(tr('time_changed'))} ${esc(c.by)}, <bdi>${fmtTime(c.created_at)}</bdi>: ${esc(c.reason)}</p>`).join('')}</article>`;
  return `${now}${t.entries.length ? `<details><summary>${esc(tr('time_last'))} (${t.entries.length})</summary>${t.entries.map(row).join('')}<p class="note">${esc(tr('time_wrong'))}</p></details>` : t.mode === 'own' ? `<p class="note">${esc(tr('time_none'))}</p>` : ''}`;
}
const HINTS = { break45: 'Über 9 Stunden: weniger als 45 Minuten Pause', break30: 'Über 6 Stunden: weniger als 30 Minuten Pause', over10: 'Mehr als 10 Stunden Arbeit', rest11: 'Weniger als 11 Stunden Ruhe zum Vortag oder Folgetag', long: 'Sehr lange Schicht', vacation: 'Genehmigter Urlaub', clash: 'In dieser Zeit doppelt eingeplant', gone: 'Nicht mehr in dieser Filiale' };
const hintList = (h) => (h?.length ? `<p class="bad-text">${h.map((x) => esc(HINTS[x])).join(' · ')}</p>` : '');
const berlinToday = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });
const plusDays = (d, n) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); };
// Zeitumstellung im Herbst: Die Stunde von 2 bis 3 Uhr gibt es zweimal. Dann (und nur dann) fragt das Formular, welche gemeint ist
const fallBack = (d) => /^\d{4}-10-(2[5-9]|3[01])$/.test(d) && new Date(`${d}T12:00:00Z`).getUTCDay() === 0, twice = (d, t) => fallBack(d) && /^02:/.test(t);
const foldOf = (iso) => { if (!iso) return ''; const d = new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' }); return twice(d, fmtClock(iso)) ? (new Date(iso).getUTCHours() === 0 ? 'first' : 'second') : ''; };
const foldFields = (from, to) => [['start_fold', 'Beginn', foldOf(from)], ['end_fold', 'Ende', foldOf(to)]].map(([name, label, v]) => `<label ${v ? '' : 'hidden'}>${label}: Diese Uhrzeit gibt es in dieser Nacht zweimal<select name="${name}" required ${v ? '' : 'disabled'}><option value="">Bitte auswählen</option><option value="first" ${v === 'first' ? 'selected' : ''}>Erste Stunde (Sommerzeit)</option><option value="second" ${v === 'second' ? 'selected' : ''}>Zweite Stunde (Winterzeit)</option></select></label>`).join('');
function syncFold(form) {
  const date = form.elements.date?.value || form.dataset.date || '', start = form.elements.start.value, end = form.elements.end.value, endDay = end && end < start && !(twice(date, start) && twice(date, end)) ? plusDays(date, 1) : date;
  for (const [name, on] of [['start_fold', twice(date, start)], ['end_fold', twice(endDay, end)]]) { const el = form.elements[name]; el.disabled = !on; el.closest('label').hidden = !on; if (!on) el.value = ''; }
}
const timeFields = (e = {}) => `<div class="grid2"><label>Datum (Beginn)<input name="date" type="date" required max="${berlinToday()}" value="${esc(e.date || '')}"></label><label>Pause (Minuten)<input name="break_minutes" type="number" inputmode="numeric" min="0" max="900" required value="${e.break_minutes ?? 0}"></label>
      <label>Beginn<input name="start" type="time" required value="${e.started_at ? fmtClock(e.started_at) : ''}"></label><label>Ende<input name="end" type="time" required value="${e.ended_at ? fmtClock(e.ended_at) : ''}"></label></div>${foldFields(e.started_at, e.ended_at)}<label>Grund<input name="reason" required minlength="3" maxlength="300"></label>`;
/** Leitung: Arbeitszeiten eines Monats */
async function mTime(arg) {
  const d = await get(`/api/time?${qs({ branch: S.branch, month: /^\d{4}-\d{2}$/.test(arg || '') ? arg : '' })}`);
  const ym = (n) => { const [y, m] = d.month.split('-').map(Number), x = new Date(Date.UTC(y, m - 1 + n, 1)); return x.toISOString().slice(0, 7); }, name = new Date(`${d.month}-15T12:00:00Z`).toLocaleDateString('de-DE', { month: 'long', year: 'numeric' });
  const tagZeit = (iso) => `${new Date(iso).toLocaleDateString('de-DE', { timeZone: 'Europe/Berlin', day: '2-digit', month: '2-digit', year: 'numeric' })} ${fmtClock(iso)}`, TZ = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'Europe/Berlin' });
  const was = (c) => (c.before.started_at ? ` (vorher ${tagZeit(c.before.started_at)}–${c.before.ended_at ? (TZ(c.before.ended_at) === TZ(c.before.started_at) ? fmtClock(c.before.ended_at) : tagZeit(c.before.ended_at)) : '?'}, Pause ${c.before.break_minutes} min${c.before.state === 'unclear' ? ', Ende fehlte' : ''})` : '');
  const entry = (p, e) => `<article class="time-row"><p><b>${esc(fmtDay(e.date, 'de'))}</b> · ${timeRange(e)} · Pause ${e.break_minutes} min · ${e.state === 'closed' ? `<b>${hhmm(e.work_minutes)}</b>` : `<span class="badge ${e.state === 'open' ? 'ok' : 'change'}">${{ open: 'läuft', unclear: 'Ende fehlt', void: 'ungültig' }[e.state]}</span>`}</p>
      ${e.changes.map((c) => `<p class="note">${c.before.started_at ? 'Geändert' : 'Nachgetragen'} von ${esc(c.by)}, ${fmtTime(c.created_at)}: ${esc(c.reason)}${was(c)}</p>`).join('')}
      ${p.can_edit && ['closed', 'unclear'].includes(e.state) ? `<details><summary>${e.state === 'unclear' ? 'Ende nachtragen' : 'Ändern'}</summary><form data-submit="time-correct" data-id="${e.id}" data-seen="${e.changes.length}" class="form">${timeFields(e)}<button class="primary">Speichern</button></form>
        <form data-submit="time-void" data-id="${e.id}" data-seen="${e.changes.length}" class="form"><label>Grund<input name="reason" required minlength="3" maxlength="300"></label><button class="secondary">Als ungültig markieren</button></form></details>` : ''}</article>`;
  return `<h1>${icon('history')} Arbeitszeiten</h1>${d.mode === 'pos' ? '<p class="banner">Diese Filiale ist mit der Kasse verbunden. Neue Arbeitszeiten erfasst die Kasse. Hier stehen nur früher in der Academy erfasste Zeiten.</p>' : ''}
    <div class="segs"><a class="seg" href="#/manage/time/${ym(-1)}">← zurück</a><span class="seg on">${esc(name)}</span><a class="seg" href="#/manage/time/${ym(1)}">weiter →</a></div>
    <p><a class="secondary" href="/api/time.csv?${qs({ branch: S.branch, month: d.month })}" download>${icon('box')} Excel (CSV)</a></p>
    <p class="note">Die Hinweise zu Pausen und Ruhezeiten helfen beim Prüfen und ersetzen keine Rechtsberatung. Ausnahmen, Jugendliche und Tarifverträge kennt die App nicht. Hier zählen nur die Zeiten dieser Filiale: Arbeitet jemand auch in einer anderen, bitte dort mitprüfen.</p>
    ${d.people.map((p) => `<details class="card"><summary><b>${esc(p.name)}</b> · ${hhmm(p.total_minutes)}${p.unclear ? ` <span class="badge change">${p.unclear} ohne Ende</span>` : ''}${Object.keys(p.hints).length ? ` <span class="badge warn">${Object.keys(p.hints).length} ${Object.keys(p.hints).length === 1 ? 'Hinweis' : 'Hinweise'}</span>` : ''}</summary>
      ${Object.entries(p.hints).map(([day, h]) => `<p class="bad-text">${esc(fmtDay(day, 'de'))}: ${h.map((x) => esc(HINTS[x])).join(' · ')}</p>`).join('')}${p.entries.map((e) => entry(p, e)).join('')}${p.can_edit ? '' : '<p class="note">Ändern kann hier nur der Betreiber oder der Admin der Gesellschaft, nie die Person selbst.</p>'}</details>`).join('') || '<p class="note">In diesem Monat gibt es keine Arbeitszeiten.</p>'}
    ${d.mode === 'own' ? `<form data-submit="time-add" class="form card"><h2>Arbeitszeit nachtragen</h2><label>Person<select name="user_id" required><option value="">Bitte auswählen</option>${d.staff.map((p) => `<option value="${p.id}">${esc(p.name)}${p.left ? ' (nicht mehr in dieser Filiale)' : p.inactive ? ' (gesperrt)' : ''}</option>`).join('')}</select></label>${timeFields()}<button class="primary">Nachtragen</button></form>` : ''}`;
}
/** Leitung: Dienstplan einer Woche */
async function mPlan(arg) {
  const d = await get(`/api/plan?${qs({ branch: S.branch, week: /^\d{4}-\d{2}-\d{2}$/.test(arg || '') ? arg : '' })}`), today = berlinToday();
  if (d.mode === 'pos') return `<h1>${icon('history')} Dienstplan</h1><p class="banner">Der Dienstplan dieser Filiale wird in der Kasse geführt. Unter „Mein Bereich“ sehen die Mitarbeiter ihre Schichten.</p>`;
  const fields = (s, date) => `<label>Person<select name="user_id" required><option value="">Bitte auswählen</option>${d.staff.map((p) => `<option value="${p.id}" ${p.id === s?.user_id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label><div class="grid2"><label>Beginn<input name="start" type="time" required value="${s ? fmtClock(s.starts_at) : ''}"></label><label>Ende<input name="end" type="time" required value="${s ? fmtClock(s.ends_at) : ''}"></label></div>${foldFields(s?.starts_at, s?.ends_at)}
      <label>Position (freiwillig)<input name="position" maxlength="80" value="${esc(s?.position || '')}"></label>${s ? `<label>Datum<input name="date" type="date" required min="${today}" value="${date}"></label>` : ''}`;
  const day = (date) => { const list = d.shifts.filter((s) => s.date === date), past = date < today;
    return `<section class="card"><h3>${esc(fmtDay(date, 'de'))}</h3>${list.map((s) => `<article class="time-row"><p><b>${esc(s.name)}</b> · ${fmtClock(s.starts_at)} – ${fmtClock(s.ends_at)}${s.position ? ` · ${esc(s.position)}` : ''}${s.published ? '' : ' <span class="badge warn">Entwurf</span>'}</p>${hintList(s.hints)}
      ${d.can_edit && !past ? `<details><summary>Ändern</summary><form data-submit="plan-shift" data-id="${s.id}" class="form">${fields(s, date)}<button class="primary">Speichern</button></form><button class="small secondary" data-action="shift-remove" data-id="${s.id}" data-who="${esc(`${s.name}, ${fmtDay(date, 'de')}`)}">Schicht entfernen</button></details>` : d.can_edit && !s.published ? `<button class="small secondary" data-action="shift-remove" data-id="${s.id}" data-who="${esc(`${s.name}, ${fmtDay(date, 'de')}`)}">Abgelaufenen Entwurf entfernen</button>` : ''}</article>`).join('') || '<p class="note">Keine Schicht.</p>'}
      ${d.can_edit && !past ? `<details><summary>${icon('add')} Schicht eintragen</summary><form data-submit="plan-shift" data-date="${date}" class="form">${fields(null, date)}<button class="primary">Eintragen</button></form></details>` : ''}</section>`; };
  return `<h1>${icon('history')} Dienstplan</h1><div class="segs"><a class="seg" href="#/manage/plan/${plusDays(d.week, -7)}">← zurück</a><span class="seg on">${esc(d.week.split('-').reverse().join('.'))}</span><a class="seg" href="#/manage/plan/${plusDays(d.week, 7)}">weiter →</a></div>
    ${d.can_edit ? `<div class="grid2"><button class="secondary" data-action="plan-copy" data-week="${d.week}">Vorwoche übernehmen</button><button class="primary" data-action="plan-publish" data-week="${d.week}" ${d.drafts ? '' : 'disabled'}>Veröffentlichen (${d.drafts})</button></div><p class="note">Mitarbeiter sehen Schichten erst nach dem Veröffentlichen. Liegt das Ende vor dem Beginn, endet die Schicht am nächsten Tag. Spätere Änderungen an veröffentlichten Schichten gelten sofort, die Person bekommt eine Meldung.</p>` : ''}
    ${[0, 1, 2, 3, 4, 5, 6].map((n) => day(plusDays(d.week, n))).join('')}`;
}

/** Abgelehnt: Formular mit dem langen Text stehen lassen statt die Seite neu aufzubauen */
const keepForm = (p) => p.catch((e) => { if (e.status === 409) e.status = 400; throw e; });
const cmpChosen = (form) => { const o = form.querySelector('[name=level]:checked')?.dataset; return { readers: (o?.readers || '').split(',').filter(Boolean).map(Number), mark: o?.mark }; };
/** Angefangener Text bleibt bei Sprachwechsel und Zurück stehen (nicht nach dem Abmelden), aber nur im Speicher und nur für dieses Konto */
const cmpDraft = (key) => (S.cmpDraft?.uid === S.me.id && S.cmpDraft.key === key ? S.cmpDraft.text : '');
document.addEventListener('input', (ev) => { const f = ev.target.closest?.('form[data-draft]'); if (f && ev.target.name === 'text') S.cmpDraft = { uid: S.me?.id, key: f.dataset.draft, text: ev.target.value }; });
// --- Beschwerden (A5) -------------------------------------------------------------------------------
const CMP_CLS = { open: 'warn', in_progress: 'ok', closed: '' };
const cmpBadge = (c) => `<span class="badge ${CMP_CLS[c.status]}">${esc(tr('cmp_st_' + c.status))}</span>`;
/** Auswahl der Stufe, abhängig vom Thema, mit den Namen der Lesenden */
const cmpLevels = (list) => list.map((o) => `<label class="check cmp-level"><input type="radio" name="level" value="${o.level}" data-readers="${o.reader_ids.join(',')}" data-mark="${esc(o.mark)}" required><span><b>${esc(tr('cmp_' + o.level))}</b><br><small>${esc(tr('cmp_reads'))}: ${o.readers.map(esc).join(', ')}</small></span></label>`).join('');
async function viewComplaints(id) {
  const __seq = renderSeq;
  try {
    if (id) return render(__seq, `<p><a href="#/complaints">← ${esc(tr('cmp_mine'))}</a></p>${await complaintThread(id)}`);
    const d = await get(`/api/my/complaints?branch=${S.branch}`); S.cmpOptions = d.options;
    render(__seq, `<h1 class="page-title">${icon('lock')} ${esc(tr('complaints'))}</h1><p class="banner">${esc(tr('cmp_danger'))}</p>
      ${d.can_send ? `<form data-submit="complaint-new" data-draft="new" class="form card" autocomplete="off"><h2>${esc(tr('cmp_new'))}</h2><label>${esc(tr('cmp_about'))}<select name="category" data-change="complaint-category" required><option value="">–</option>${d.categories.map((k) => `<option value="${k}">${esc(tr('cmp_' + k))}</option>`).join('')}</select></label>
        <fieldset id="cmp-levels" hidden><legend>${esc(tr('cmp_who'))}</legend><div></div><p class="note">${esc(tr('cmp_fixed'))}</p></fieldset><p class="note">${esc(tr('cmp_not_anon'))}</p><label>${esc(tr('cmp_text'))}<textarea name="text" rows="6" required minlength="10" maxlength="4000">${esc(cmpDraft('new'))}</textarea></label><button class="primary">${esc(tr('cmp_send'))}</button></form>` : ''}
      <h2>${esc(tr('cmp_mine'))}</h2>${d.list.map((c) => `<a class="card cmp-row" href="#/complaints/${esc(c.id)}"><b>${esc(tr('cmp_' + c.category))}</b> ${cmpBadge(c)}${c.orphan ? ` <span class="badge change">!</span><br><small>${esc(tr('cmp_orphan'))}</small>` : ''}<br><small><bdi>${fmtTime(c.created_at)}</bdi> · ${esc(tr('cmp_' + c.level))}</small></a>`).join('') || `<p class="note">${esc(tr('cmp_none'))}</p>`}<p class="note">${esc(tr('cmp_hidden'))}</p>`);
  } catch (e) { render(__seq, errorBox(e)); }
}
async function complaintThread(id) {
  const c = await get(`/api/complaints/${encodeURIComponent(id)}`), L = c.mine ? tr : (k) => t(k, 'de');
  const msg = (m) => (m.kind === 'raised' ? `<p class="note">${esc(L('cmp_raised'))}: ${esc(L('cmp_' + m.body))} · <bdi>${fmtTime(m.created_at)}</bdi></p>` : `<article class="cmp-msg ${m.own ? 'own' : ''}"><small>${m.kind === 'closed' ? `<b>${esc(L('cmp_closed_by'))}</b> · ` : ''}${esc(m.by)} · <bdi>${fmtTime(m.created_at)}</bdi></small><p>${esc(m.body)}</p></article>`);
  const closed = c.status === 'closed';
  return `<h1>${icon('lock')} ${esc(L('cmp_' + c.category))} <span class="badge ${CMP_CLS[c.status]}">${esc(L('cmp_st_' + c.status))}</span></h1>
    <p class="note">${c.mine ? '' : `Von <b>${esc(c.name)}</b>, ${esc(c.branch)} · `}${esc(L('cmp_reads'))}: ${c.readers.map(esc).join(', ') || '–'}${c.mine ? ` · ${c.seen_at ? `${esc(tr('cmp_seen'))}: <bdi>${fmtTime(c.seen_at)}</bdi>` : esc(tr('cmp_unseen'))}` : ''}</p>
    ${c.orphan ? `<p class="banner">${esc(tr('cmp_orphan'))}</p>` : ''}${c.messages.map(msg).join('')}
    ${c.author_state === 'inactive' ? '<p class="banner">Das Konto der Person ist gesperrt. Sie kann Antworten hier nicht lesen.</p>' : c.author_state === 'locked' ? `<section class="banner"><p>Der Zugang der Person wurde neu gesetzt. Zum Schutz sieht sie diese Beschwerde und deine Antworten gerade nicht. Bitte zuerst <b>persönlich</b> klären, dass sie ihren Code selbst eingelöst und danach ihr Passwort geändert hat. Dann freigeben.</p><button class="small secondary" data-action="complaint-unlock" data-id="${esc(c.id)}" data-mark="${c.author_mark}">Wieder freigeben</button></section>` : ''}
    ${closed && !c.mine ? '<p class="note">Abgeschlossen. Schreibt die Person noch einmal, ist die Sache wieder offen.</p>' : `${closed ? `<p class="note">${esc(tr('cmp_reopen'))}</p>` : ''}<form data-submit="complaint-message" data-id="${esc(c.id)}" data-seen="${c.messages.length}" data-draft="${esc(c.id)}" class="form card" autocomplete="off"><label>${esc(L('cmp_reply'))}<textarea name="text" rows="4" required maxlength="4000">${esc(cmpDraft(c.id))}</textarea></label><button class="primary" value="send">${esc(L('cmp_send'))}</button>${c.mine ? '' : '<button class="secondary" value="close">Antworten und abschließen</button>'}</form>`}
    ${c.raise_to.length ? `<details class="card"><summary>${esc(tr('cmp_raise'))}</summary><form data-submit="complaint-raise" data-id="${esc(c.id)}" class="form">${cmpLevels(c.raise_to)}<p class="note">${esc(tr('cmp_raise_note'))}</p><button class="secondary">${esc(tr('cmp_raise'))}</button></form></details>` : ''}`;
}
/** Leitung: Beschwerden, die diese Person lesen darf */
async function mComplaints(id) {
  if (id) return `<p><a href="#/manage/complaints">← Alle Beschwerden</a></p>${await complaintThread(id)}`;
  const { list } = await get('/api/complaints'), row = (c) => `<a class="card cmp-row" href="#/manage/complaints/${esc(c.id)}"><b>${esc(t('cmp_' + c.category, 'de'))}</b> <span class="badge ${CMP_CLS[c.status]}">${esc(t('cmp_st_' + c.status, 'de'))}</span>${c.seen_at ? '' : ' <span class="badge change">neu</span>'}${c.locked ? ' <span class="badge warn">Zugang der Person prüfen</span>' : ''}<br>${esc(c.name)} · ${esc(c.branch)}<br><small>${fmtTime(c.updated_at)} · ${esc(t('cmp_' + c.level, 'de'))}</small></a>`;
  const open = list.filter((c) => c.status !== 'closed'), done = list.filter((c) => c.status === 'closed');
  return `<h1>${icon('lock')} Beschwerden</h1><p class="note">Hier steht nur, was an dich gerichtet ist. Bitte vertraulich behandeln und nicht mit Unbeteiligten besprechen. Schichtführung und Trainer sehen diese Seite nicht.</p><h2>Offen (${open.length})</h2>${open.map(row).join('') || '<p class="note">Nichts offen.</p>'}${done.length ? `<details><summary>Abgeschlossen (${done.length})</summary>${done.map(row).join('')}</details>` : ''}`;
}

// --- Reinigungsplan ------------------------------------------------------------------------
async function viewCleaning() {
  const __seq = renderSeq;
  let d;
  try { d = await get(`/api/cleaning?${qs({ branch: S.branch, lang: S.lang })}`); } catch (e) { return render(__seq, errorBox(e)); }
  const badge = { open: '', in_progress: 'warn', done: 'ok', overdue: 'change', rework: 'change', problem: 'change' };
  const row = (t) => `<li class="clean-row st-${t.status}"><div class="clean-main">${icon(t.icon, 'big')}<div><b>${t.zone ? `<span class="zone-dot ${t.zone_color ? "c-" + t.zone_color : "c-none"}" title="${esc(tr("zone_" + t.zone))}"></span>` : ""}${esc(t.title)}</b>
      <small>${esc(tr('shift_' + t.shift))}${t.assigned ? ` · ${esc(tr('assigned_to'))}: ${esc(t.assigned)}` : ''}${t.cleaning_agent ? ` · ${esc(t.cleaning_agent)}` : ''}</small>
      ${t.status === 'done' ? `<small>${icon('check')} ${esc(t.completed_by || '')} ${fmtTime(t.completed_at)}</small>` : ''}${t.status === 'in_progress' ? `<small>${esc(t.started_by || '')} · ${fmtTime(t.started_at)}</small>` : ''}
      ${t.status === 'rework' && t.note ? `<small class="bad-text">${esc(t.note)}</small>` : ''}</div>
      <span class="badge ${badge[t.status]}">${esc(tr('status_' + t.status))}</span></div>
      ${['open', 'overdue', 'rework', 'in_progress'].includes(t.status) ? `<div class="row">${t.status !== 'in_progress' ? `<button class="small" data-action="task-start" data-id="${t.id}">${esc(tr('start_task'))}</button>` : ''}<a class="small primary" href="#/task/${t.id}">${esc(tr('do_task'))}</a></div>` : ''}</li>`;
  const groups = ['daily', 'weekly', 'monthly'].map((f) => [f, d.tasks.filter((t) => (t.frequency === f) || (f === 'daily' && !['weekly', 'monthly'].includes(t.frequency)))]);
  const openCount = d.tasks.filter((t) => t.status !== 'done').length;
  render(__seq, `<h1 class="page-title">${icon('spray')} ${esc(tr('tab_cleaning'))}</h1>
    <p class="note">${d.tasks.length - openCount}/${d.tasks.length} ${esc(tr('status_done'))} · ${d.tasks.filter((t) => t.status === 'overdue').length} ${esc(tr('status_overdue'))}</p>
    ${groups.filter(([, arr]) => arr.length).map(([f, arr]) => `<h2>${esc(tr(f))}</h2><ul class="clean-list">${arr.sort((a, b) => ['overdue', 'rework', 'in_progress', 'open', 'problem', 'done'].indexOf(a.status) - ['overdue', 'rework', 'in_progress', 'open', 'problem', 'done'].indexOf(b.status)).map(row).join('')}</ul>`).join('')}
    <h2>${icon('check')} ${esc(tr('after_use'))}</h2>
    <div class="event-grid">${d.event_areas.map((a) => `<button class="secondary" data-action="clean-log" data-area="${esc(a.area)}">${esc(a.area)}<small>${a.last ? `${esc(a.last.by)} · ${fmtTime(a.last.created_at)}` : '–'}</small></button>`).join('')}</div>`);
}

async function viewTask(id) {
  const __seq = renderSeq;
  let n;
  try { n = await get(`/api/tasks/${id}?lang=${S.lang}`); } catch (e) { return render(__seq, errorBox(e)); }
  S.current = n;
  if (!['open', 'rework'].includes(n.status)) return render(__seq, `<section class="card center">${icon('check', 'huge ok')}<h2>${esc(n.title)}</h2><p>${esc(tr('status_done'))} · ${esc(n.completed_by || '')} ${fmtTime(n.completed_at)}</p></section><button class="secondary block" data-action="back">${esc(tr('back'))}</button>`);
  render(__seq, `${taskCard(n)}<button class="secondary block" data-action="back">${esc(tr('back'))}</button>`);
}

// --- Marinaden-Protokoll -----------------------------------------------------------------
let marinadeSel = {}, lastBatch = null;
function batchLabel(b) {
  return `<div class="label-card"><b>${esc(b.batch_code)}</b><span>${esc(b.marinade)}</span><span>${esc(b.meat)} · ${b.meat_kg} kg</span>
    <span>${fmtTime(b.created_at)} · ${esc(b.by)}</span>${b.use_by ? `<span><b>${esc(tr('use_by'))} ${fmtTime(b.use_by)}</b></span>` : ''}${b.allergens ? `<span>${esc(tr('allergens'))}: ${esc(b.allergens)}</span>` : ''}</div>`;
}
async function viewMarinade() {
  const __seq = renderSeq;
  let d;
  try { d = await get(`/api/marinades?branch=${S.branch}`); } catch (e) { return render(__seq, errorBox(e)); }
  const r = d.recipes.find((x) => x.id === Number(marinadeSel.recipe)) || d.recipes[0];
  const kg = Number(marinadeSel.kg) || 0;
  const tgt = (ing) => Math.round(ing.per_kg * kg * 1000) / 1000;
  render(__seq, `<h1 class="page-title">${icon('prep')} ${esc(tr('marinade'))}</h1>
    ${lastBatch ? `<section class="card ok-card"><h2>${icon('check')} ${esc(tr('label'))}</h2><p class="note">Diese Angaben auf den Behälter schreiben bzw. Etikett drucken.</p>${batchLabel(lastBatch)}<button class="secondary" data-action="print">Drucken</button></section>` : ''}
    ${!d.recipes.length ? '<section class="card">Noch keine Rezeptur hinterlegt. Der Betreiber legt Rezepturen unter Leitung → Rezepturen an.</section>' : `
    <form data-submit="batch" class="form card">
      <div class="banner">${icon('book')} ${esc(tr('recipe_fixed'))}</div>
      <div class="grid2"><label>${esc(tr('recipe'))}<select name="marinade_id" data-change="marinade-recipe">${d.recipes.map((x) => `<option value="${x.id}" ${x.id === r.id ? 'selected' : ''}>${esc(x.name)} (v${x.version})</option>`).join('')}</select></label>
        <label>${esc(tr('meat_type'))}<select name="meat_item_id" required>${d.meat_items.map((m) => `<option value="${m.id}" ${m.id === Number(marinadeSel.meat) ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>
        <label>${esc(tr('meat_kg'))}<input name="meat_kg" type="number" inputmode="decimal" step="0.01" min="0.01" value="${kg || ''}" data-change="marinade-kg" required></label></div>
      ${r.allergens ? `<p><b>${esc(tr('allergens'))}:</b> ${esc(r.allergens)}</p>` : ''}
      ${kg ? `<table class="tbl"><thead><tr><th>Zutat</th><th>${esc(tr('target'))}</th><th>${esc(tr('weighed'))}</th></tr></thead><tbody>
        ${r.ingredients.map((ing, i) => `<tr><td>${esc(ing.name)}</td><td><b>${tgt(ing)} ${esc(ing.unit)}</b></td><td><input name="a${i}" type="number" inputmode="decimal" step="0.1" min="0" required aria-label="${esc(ing.name)}"> ${esc(ing.unit)}</td></tr>`).join('')}</tbody></table>
        <p class="note">${r.tolerance_percent != null ? `Erlaubte Abweichung: ${r.tolerance_percent} %.` : 'Abweichungen werden der Leitung gemeldet.'} ${r.use_within_hours ? `Verwendbar ${r.use_within_hours} Std. (${esc(r.use_source)}).` : ''}</p>
        <label>Notiz<input name="note"></label><button class="primary block">${icon('check')} ${esc(tr('create_batch'))}</button>` : '<p class="note">Erst Fleischmenge eingeben – dann werden die Zutatenmengen berechnet.</p>'}
    </form>`}
    <h2>${icon('box')} ${esc(tr('active_batches'))}</h2>
    ${d.active.map((b) => `<section class="card batch ${b.expired ? 'expired-batch' : ''}">${batchLabel(b)}${b.expired ? `<p class="bad-text"><b>${icon('warn')} Frist abgelaufen – entsorgen</b></p>` : ''}
      <p>${esc(tr('rest_kg'))}: <b>${b.remaining_kg ?? b.meat_kg}</b>${b.deviations ? ` · <span class="badge warn">${b.deviations} Abweichung(en)</span>` : ''}</p>
      <form data-submit="batch-rest" data-id="${b.id}" class="inline">${!b.expired ? `<input name="remaining_kg" type="number" step="0.01" min="0" max="${b.meat_kg}" placeholder="${esc(tr('rest_kg'))}" aria-label="${esc(tr('rest_kg'))}"><button class="small" name="act" value="rest">Rest speichern</button>` : ''}
        <input name="reason" placeholder="Grund" aria-label="Grund"><button class="small danger" name="act" value="discard">${esc(tr('discard'))}</button></form></section>`).join('') || '<p class="note">–</p>'}
    <details><summary>${icon('history')} Verlauf</summary><ul class="plain">${d.recent.map((b) => `<li>${esc(b.batch_code)} · ${esc(b.marinade)} · ${esc(b.meat)} ${b.meat_kg} kg · ${b.status === 'used' ? 'aufgebraucht' : 'entsorgt: ' + esc(b.discard_reason || '')}</li>`).join('') || '<li>–</li>'}</ul></details>`);
}

// --- Mitarbeiter-Handbuch ---------------------------------------------------------------
async function viewHandbook() {
  const __seq = renderSeq;
  let h;
  try { h = await get(`/api/handbook?branch=${S.branch}`); } catch (e) { return render(__seq, errorBox(e)); }
  const items = (arr) => `<ul class="checks">${arr.map((x) => `<li>${icon('check')} ${esc(x)}</li>`).join('')}</ul>`;
  const c = h.confirmation;
  render(__seq, `<h1 class="page-title">${icon('book')} ${esc(tr('handbook'))}</h1>
    <p class="note">Verbindliche Arbeits-, Hygiene- und Kontrollvorgaben · Version ${h.version}</p>
    ${S.lang !== 'de' ? `<div class="banner">${esc(tr('translation_unreviewed'))}</div>` : ''}
    ${h.chapters.map((ch) => `<details class="card chapter"><summary>${esc(ch.title)}</summary>${ch.intro ? `<p>${esc(ch.intro)}</p>` : ''}
      ${ch.items ? items(ch.items) : ''}${(ch.groups || []).map((g) => `<h3>${esc(g.title)}</h3>${items(g.items)}`).join('')}
      ${ch.steps ? `<ol class="numbered">${ch.steps.map((x) => `<li>${esc(x)}</li>`).join('')}</ol>` : ''}${ch.rule ? `<p class="banner">${esc(ch.rule)}</p>` : ''}</details>`).join('')}
    <section class="card"><h2>${icon('shield')} 13. ${esc(tr('onboarding'))}</h2>
      ${!c ? `<p class="note">${esc(tr('onboarding_waiting'))}</p>` : `<p>Eingewiesen durch <b>${esc(c.trainer)}</b> am ${fmtTime(c.trainer_confirmed_at)}:</p>${items(c.areas)}
        <p>${esc(h.statement)}</p>
        ${c.employee_confirmed_at ? `<p class="banner ok">${icon('check')} Bestätigt am ${fmtTime(c.employee_confirmed_at)}</p>` : `<button class="primary block" data-action="onboarding-confirm">${icon('check')} ${esc(tr('confirm_onboarding'))}</button>`}`}</section>`);
}

// --- Wöchentliche Inventur --------------------------------------------------------------
async function viewInventory() {
  const __seq = renderSeq;
  let d;
  try { d = await get(`/api/inventory?branch=${S.branch}`); } catch (e) { return render(__seq, errorBox(e)); }
  const stateLabel = { due: tr('inventory_due'), overdue: tr('inventory_overdue'), upcoming: `${tr('inventory_upcoming')} ${new Date(d.due_date).toLocaleDateString('de-DE')}`, done: tr('inventory_done') }[d.state];
  const done = d.state === 'done';
  const canFinish = isShiftLead();
  const counted = d.items.filter((i) => i.counted != null).length;
  render(__seq, `<h1 class="page-title">${icon('box')} ${esc(tr('inventory'))}</h1>
    <section class="card inv-head state-${d.state}"><b>${esc(d.week)}</b> <span class="badge ${d.state === 'done' ? 'ok' : d.state === 'overdue' ? 'change' : 'warn'}">${esc(stateLabel)}</span>
      <progress max="${d.items.length}" value="${counted}"></progress><small>${counted}/${d.items.length} ${esc(tr('counted'))}</small></section>
    <form data-submit="inventory" class="form"><table class="tbl inv"><thead><tr><th>${esc(tr('item'))}</th><th>${esc(tr('expected'))}</th><th>${esc(tr('counted'))}</th></tr></thead><tbody>
      ${d.items.map((i) => `<tr class="${i.counted != null && i.expected != null && Math.abs(i.counted - i.expected) > 0.0001 ? 'low' : ''}"><td>${esc(i.name)}<br><small>${esc(i.unit)}</small></td><td>${i.expected ?? '–'}</td>
        <td><input name="c${i.item_id}" type="number" inputmode="decimal" step="0.01" min="0" value="${i.counted ?? ''}" ${done ? 'disabled' : ''} aria-label="${esc(i.name)}"></td></tr>`).join('')}</tbody></table>
      ${done ? '' : `<div class="row wrap"><button class="secondary" name="act" value="save">${esc(tr('save_draft'))}</button>${canFinish ? `<button class="primary" name="act" value="submit">${icon('check')} ${esc(tr('finish_inventory'))}</button>` : ''}</div>`}
    </form>
    ${isManager() ? `<form data-submit="inventory-weekday" class="form inline card"><label>Inventur-Tag<select name="weekday">${['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'].map((w, k) => `<option value="${k + 1}" ${k + 1 === d.weekday ? 'selected' : ''}>${w}</option>`).join('')}</select></label><button class="small primary">Speichern</button></form>` : ''}
    <h2>${icon('history')} Verlauf</h2><ul class="plain">${d.history.map((h) => `<li>${esc(h.week)} · ${h.status === 'submitted' ? `${esc(tr('inventory_done'))} ${fmtTime(h.submitted_at)} · ${esc(h.by || '')} · ${h.diff_items} Abweichungen` : 'begonnen'}</li>`).join('') || '<li>–</li>'}</ul>`);
}

// --- Ölmanager ------------------------------------------------------------------------
async function viewOil() {
  const __seq = renderSeq;
  let fryers;
  try { fryers = await get(`/api/oil?branch=${S.branch}`); } catch (e) { return render(__seq, errorBox(e)); }
  const guides = {};
  await Promise.all(fryers.map(async (f) => { try { guides[f.id] = (await get(`/api/fryers/${f.id}/guide`)).guide; } catch { guides[f.id] = null; } }));
  const guideLine = (f) => { const g = guides[f.id]; if (!g) return '';
    return `<p class="meta">${icon('fryer')} <b>${esc(f.fryer_type ? tr(f.fryer_type === 'pressure' ? 'fryer_pressure' : 'fryer_open') : '–')}</b></p>
      ${g.approved ? `<a class="secondary" href="#/sop/${g.sop_id}">${icon('book')} ${esc(tr('device_guide'))}</a>` : `<div class="banner danger">${icon('lock')} ${esc(tr('device_no_guide'))}</div>`}`; };
  const stateLabel = (f) => ({ ok: tr('oil_ok'), warn: tr('oil_warn'), change: tr('oil_change_now'), unknown: tr('oil_unknown') }[f.state]);
  const reason = (f) => ({ no_limit: tr('oil_no_limit'), no_measurement: tr('oil_no_measure'), not_measured_today: tr('oil_not_today') }[f.reason] || '');
  const changeInfo = (f) => f.next_change_due ? `${esc(tr('next_change'))}: <b>${new Date(f.next_change_due).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' })}</b>${f.change_state === 'overdue' ? ` <span class="badge change">${esc(tr('overdue'))}</span>` : f.change_state === 'due' ? ` <span class="badge warn">${esc(tr('inventory_due'))}</span>` : ''}` : f.change_interval_days ? `${esc(tr('next_change'))}: –` : '';
  const evLabel = { tpm: 'Prüfung', filter: tr('oil_filter'), topup: tr('oil_topup'), change: tr('oil_change') };
  render(__seq, `<h1 class="page-title">${icon('oil')} ${esc(tr('tab_oil'))}</h1>
    ${fryers.map((f) => `<section class="card fryer state-${f.state}">
      <h2>${icon('fryer')} ${esc(f.name)} <span class="badge ${f.state}">${esc(stateLabel(f))}</span></h2>
      ${f.blocked ? `<div class="banner danger">${icon('lock')} ${esc(tr('blocked_fryer'))}<br><small>${esc(f.blocked_reason || '')}</small></div>` : ''}
      <p class="meta">${esc(f.manufacturer || '')} ${esc(f.model || '')}${f.model_verified ? '' : ' · Modell nicht verifiziert'} · ${esc(f.oil_product || '')}</p>
      ${guideLine(f)}
      <p>${f.last_tpm != null ? `TPM ${f.last_tpm} %` : ''}${f.last_temperature != null ? ` · ${f.last_temperature} °C` : ''}${f.last_measured_at ? ` · ${fmtTime(f.last_measured_at)}` : ''} ${f.tpm_limit != null ? `· Grenzwert ${f.tpm_limit} % (${esc(f.limit_source || '')})` : ''}</p>
      <p>${changeInfo(f)}</p>
      ${reason(f) && !f.blocked ? `<p class="note">${esc(reason(f))}</p>` : ''}
      ${!f.blocked ? `<form data-submit="oil" data-id="${f.id}" class="form"><h3>${esc(tr('oil_check'))}</h3>
        <div class="grid2"><label>TPM %<input name="tpm" type="number" inputmode="decimal" step="0.5" min="0" max="100"></label><label>${esc(tr('temperature_c'))}<input name="temperature" type="number" inputmode="decimal" step="1"></label></div>
        <div class="yn"><label class="yes"><input type="radio" name="quality_ok" value="1"> ✓ ${esc(tr('quality_ok'))}</label><label class="no"><input type="radio" name="quality_ok" value="0"> ✗ ${esc(tr('quality_bad'))}</label></div>
        ${photoField('oil-' + f.id, tr('photo_required'))}
        <div class="row wrap"><button class="primary" name="type" value="tpm">${icon('check')} ${esc(tr('oil_check'))}</button><button class="secondary" name="type" value="filter">${esc(tr('oil_filter'))}</button><button class="secondary" name="type" value="topup">${esc(tr('oil_topup'))}</button></div>
      </form>` : ''}
      <form data-submit="oil-change" data-id="${f.id}" class="form change-form"><h3>${icon('oil')} ${esc(tr('oil_change'))}</h3>
        <div class="grid2">${f.blocked ? `<p>${esc(tr('oil_reason'))}: <b>${esc(tr('reason_quality'))}</b></p>` : `<label>${esc(tr('oil_reason'))}<select name="reason" required><option value="">–</option><option value="planned">${esc(tr('reason_planned'))}</option><option value="early">${esc(tr('reason_early'))}</option><option value="quality">${esc(tr('reason_quality'))}</option></select></label>`}
          <label>${esc(tr('liters'))}<input name="quantity_l" type="number" inputmode="decimal" step="0.5" min="0.5"></label>
          <label>TPM % (neu)<input name="tpm" type="number" step="0.5" min="0" max="100"></label><label>${esc(tr('temperature_c'))}<input name="temperature" type="number" step="1"></label></div>
        ${photoField('oilchange-' + f.id, tr('take_photo') + ' (optional)')}
        <button class="${f.blocked ? 'primary' : 'secondary'} block">${icon('check')} ${esc(tr('oil_change'))}</button></form>
      <details><summary>${icon('history')} Verlauf</summary><ul class="plain">${f.history.map((h) => `<li>${fmtTime(h.at)} · <b>${esc(evLabel[h.type])}</b>${h.reason ? ` (${esc(tr('reason_' + h.reason))})` : ''}${h.tpm != null ? ` · TPM ${h.tpm} %` : ''}${h.temperature != null ? ` · ${h.temperature} °C` : ''}${h.quality_ok === 0 ? ' · <b class="bad-text">unzulässig</b>' : h.quality_ok === 1 ? ' · zulässig' : ''}${h.quantity_l ? ` · ${h.quantity_l} L` : ''} · ${esc(h.by)}${h.source === 'test' ? ' · <span class="badge warn">TESTDATEN</span>' : h.source === 'import' ? ' · Import' : ''}</li>`).join('') || '<li>–</li>'}</ul></details>
    </section>`).join('') || '<p>–</p>'}`);
}

// --- Leitung ----------------------------------------------------------------------------
function manageNav(active) {
  const items = [['ops', 'dash', 'Betreiber-Übersicht'], ['dayreport', 'report', 'Tagesbericht'], ['dashboard', 'dash', 'Übersicht'], ['positions', 'store', 'Positionsplan'], ['observe', 'eye', 'Stationscheck'], ['stations', 'star', 'Stationen & Stufen'],
    ['staff', 'lock', 'Mitarbeiter & Zugänge' + (S.me.registration_pending ? ' (' + S.me.registration_pending + ')' : '')], ['certs', 'shield', 'Nachweise (§43/METRO)'], ['vacation', 'sun', 'Urlaub'], ['plan', 'history', 'Dienstplan'], ['time', 'history', 'Arbeitszeiten'], ['complaints', 'lock', 'Beschwerden'], ['staffing', 'user', 'Besetzung & Verteilung'], ['week', 'report', 'Wochenbericht'], ['daily', 'box', 'Tagesinventur'], ['onboarding', 'shield', 'Einarbeitung'], ['problems', 'warn', 'Störungen'], ['haccp', 'thermo', 'HACCP & Sperren'], ['inspect', 'shield', 'Inspektion'], ['pestctl', 'bug', 'Schädlingskontrolle'], ['photocontrols','camera',tr('pc_title')], ['devices', 'settings', 'Wartung & Geräte'], ['waste', 'trash', 'Warenverlust'], ['prices', 'box', 'Einkaufspreise'], ['retrain', 'school', 'Nachschulung'], ['report', 'report', 'Schichtbericht'], ['templates', 'list', 'Aufgaben-Vorlagen'], ['products', 'history', 'Haltezeiten'],
    ['readiness', 'shield', 'Einarbeitung & Hygiene'], ['chem', 'spray', 'Reinigungsmittel'], ['controls', 'box', 'Kontrolllisten'], ['reorder', 'box', 'Nachbestellliste'], ['lager', 'report', 'Lagerbestand & Reichweite'], ['academy', 'school', 'Schulungsbereiche'], ['drivers', 'car', 'Fahrer & Fahrzeuge'], ['training', 'school', 'Schulung & Freigaben'], ['stock', 'box', 'Bestand & Codes'], ['oil', 'oil', 'Öl-Grenzwerte'], ['audit', 'history', 'Protokoll']];
  if (S.me.is_admin) items.push(['standards', 'star', 'Sollvorgaben Produkte'], ['recipes', 'prep', 'Rezepturen (Marinaden)'], ['sops', 'book', 'Anleitungen (SOP)'], ['media', 'camera', 'Medien (Fotos & Videos)'], ['materials', 'clean', 'Material'], ['missing', 'warn', 'Fehlende Unterlagen'], ['users', 'user', 'Benutzer & Filialen'], ['sign', 'edit', 'Digitale Unterschrift']);
  const allowed = { dashboard: true, plan: isShiftLead(), staffing: isShiftLead(), week: isShiftLead(), daily: isShiftLead(), onboarding: isTrainer(), positions: isShiftLead(), observe: isTrainer(), stations: isShiftLead() || isTrainer(), training: isTrainer() || isManager() };
  const visible = items.filter(([k]) => isManager() || allowed[k]);
  const GROUPS = [
    ['Überblick', 'dash', ['ops', 'dashboard', 'dayreport', 'report', 'week', 'problems', 'audit']],
    ['Team & Schulung', 'user', ['staff', 'vacation', 'plan', 'time', 'complaints', 'staffing', 'positions', 'observe', 'stations', 'onboarding', 'readiness', 'training', 'retrain', 'academy', 'certs', 'drivers']],
    ['Aufgaben & Inhalte', 'list', ['templates', 'sops', 'media', 'materials', 'standards', 'recipes', 'products', 'missing']],
    ['Ware & Bestellung', 'box', ['daily', 'controls', 'reorder', 'lager', 'stock', 'prices', 'waste']],
    ['Hygiene & Geräte', 'shield', ['haccp', 'pestctl', 'photocontrols', 'inspect', 'chem', 'devices', 'oil']],
    ['Einstellungen', 'settings', ['users', 'sign']],
  ];
  const byKey = Object.fromEntries(visible.map((x) => [x[0], x]));
  const used = new Set(GROUPS.flatMap((g) => g[2]));
  const rest = visible.filter(([k]) => !used.has(k)).map(([k]) => k);
  const groups = [...GROUPS, ['Weitere', 'apps', rest]].map(([title, gi, keys]) => [title, gi, keys.filter((k) => byKey[k])]).filter((g) => g[2].length);
  const cur = byKey[active];
  const open = !cur || (active === 'dashboard' && window.matchMedia('(min-width: 900px)').matches);
  return `<details class="mgr-menu" ${open ? 'open' : ''}><summary>${icon('apps')}<span><small>Leitung</small><b>${cur ? esc(cur[2]) : 'Bereiche'}</b></span><span class="mm-hint">Alle Bereiche</span></summary>
    <div class="mm-groups">${groups.map(([title, gi, keys]) => `<section class="mm-group"><h3>${icon(gi)} ${title}</h3><div class="mm-links">${keys.map((k) => { const [, ic, l] = byKey[k];
      return `<a href="#/manage/${k}" class="${active === k ? 'on' : ''}">${icon(ic)}<span>${l}</span></a>`; }).join('')}</div></section>`).join('')}</div></details>`;
}

async function viewManage(sub = 'dashboard', arg) {
  const __seq = renderSeq;
  try {
    const fn = { complaints: mComplaints, plan: mPlan, time: mTime, vacation: mVacation, photocontrols: photoControlList, haccp: mHaccp, inspect: mInspect, inspection: mInspection, pestctl: mPestCtl, standards: mStandards, devices: mDevices, device: mDevice, waste: mWaste, prices: mPrices, lager: mLager, order: mOrder, tpl: mTpl, materials: mMaterials, ops: mOps, dayreport: mDayReport, retrain: mRetrain, dashboard: mDashboard, drivers: mDrivers, readiness: mReadiness, chem: mChem, controls: mControls, reorder: mReorder, academy: mAcademy, staff: mStaff, certs: mCerts, staffing: mStaffing, week: mWeek, recipes: mRecipes, daily: mDaily, onboarding: mOnboarding, positions: mPositions, observe: mObserve, stations: mStations, products: mProducts, problems: mProblems, report: mReport, templates: mTemplates, training: mTraining, stock: mStock, oil: mOil, audit: mAudit, sops: mSops, media: mMedia, missing: mMissing, users: mUsers, sign: mSign }[sub] || mDashboard;
    const html = await fn(arg);
    render(__seq, `${manageNav(sub)}<div class="manage">${html}</div>`);
  } catch (e) { render(__seq, `${manageNav(sub)}${errorBox(e)}`); }
}

const SHIFT_DE = { open: 'Öffnung', run: 'Betrieb', close: 'Schließung' };
const STATUS_DE = { open: 'offen', done: 'erledigt', problem: 'Problem', rework: 'Nacharbeit', approved: 'freigegeben' };
async function mDashboard() {
  const list = await get(`/api/dashboard?branch=${S.branch}`);
  return list.map((d) => `<h1>${icon('store')} ${esc(d.branch.name)} · ${esc(d.date)}</h1>
    <div class="stats">
      ${['open', 'run', 'close'].map((s) => { const x = d.shifts[s] || { open: 0, done: 0, problem: 0 }; return `<article class="stat"><small>${SHIFT_DE[s]}</small><b>${x.done}/${x.open + x.done + x.problem}</b><span>${x.open} offen · ${x.problem} Problem</span></article>`; }).join('')}
      <article class="stat ${d.overdue ? 'bad' : ''}"><small>Überfällig</small><b>${d.overdue}</b><span>aus Vortagen</span></article>
      <article class="stat ${d.open_problems ? 'bad' : ''}"><small>Offene Probleme</small><b>${d.open_problems}</b><span><a href="#/manage/problems">ansehen →</a></span></article>
      <article class="stat"><small>Fotos heute</small><b>${d.photos_today}</b><span>Nachweise</span></article>
      <article class="stat"><small>Schulung</small><b>${d.training.qualified}/${d.training.learners * d.training.courses}</b><span>Qualifikationen</span></article>
      <article class="stat ${['overdue', 'due'].includes(d.inventory.state) ? 'bad' : ''}"><small>Inventur ${esc(d.inventory.week)}</small><b>${esc({ done: 'erledigt', due: 'heute', overdue: 'überfällig', upcoming: 'offen' }[d.inventory.state])}</b><span><a href="#/inventory">öffnen →</a> · fällig ${new Date(d.inventory.due_date).toLocaleDateString('de-DE')}</span></article>
      ${['early', 'late'].map((k) => `<article class="stat ${['missed', 'late_done'].includes(d.daily[k].state) ? 'bad' : ''}"><small>Tagesinventur ${k === 'early' ? 'Früh' : 'Spät'} (bis ${esc(d.daily[k].deadline)})</small><b>${esc(DSTATE[d.daily[k].state][0])}</b><span>${d.daily[k].by ? esc(d.daily[k].by) : '<a href="#/manage/daily">ansehen →</a>'}</span></article>`).join('')}
      <article class="stat ${d.certificates.missing_ifsg43 ? 'bad' : ''}"><small>§43-Nachweis fehlt</small><b>${d.certificates.missing_ifsg43}</b><span>${d.certificates.pending} zur Prüfung · <a href="#/manage/certs">ansehen →</a></span></article>
      <article class="stat ${d.marinade_batches.expired ? 'bad' : ''}"><small>Marinaden-Chargen offen</small><b>${d.marinade_batches.n}</b><span>${d.marinade_batches.expired || 0} Frist abgelaufen · <a href="#/marinade">ansehen →</a></span></article>
      <article class="stat ${d.last_pest_check?.infestation ? 'bad' : ''}"><small>Schädlingskontrolle</small><b>${d.last_pest_check ? (d.last_pest_check.infestation ? 'Befall!' : 'ohne Befund') : '–'}</b><span>${d.last_pest_check ? fmtTime(d.last_pest_check.created_at) : 'noch keine'}</span></article>
      <article class="stat ${d.open_trainings.length ? 'bad' : ''}"><small>Offene Pflichtschulungen</small><b>${d.open_trainings.length}</b><span><a href="#/manage/training">ansehen →</a></span></article>
      <article class="stat ${d.timers_expired ? 'bad' : ''}"><small>Timer</small><b>${d.timers_running}</b><span>${d.timers_expired} abgelaufen, nicht entsorgt</span></article>
      <article class="stat ${d.position_plans_today.length < 3 ? 'bad' : ''}"><small>Positionsplan heute</small><b>${d.position_plans_today.length}/3</b><span><a href="#/manage/positions">planen →</a></span></article>
      <article class="stat ${d.stock_below_min ? 'bad' : ''}"><small>Unter Mindestbestand</small><b>${d.stock_below_min}</b><span>${d.unknown_codes} unbekannte Codes</span></article>
    </div>
    <h2>${icon('oil')} Öl</h2><div class="stats">${d.oil.map((o) => `<article class="stat state-${o.state}"><small>${esc(o.name)}</small><b>${o.last_tpm ?? '–'} %</b><span>${esc({ ok: 'OK', warn: 'Prüfen', change: 'Wechsel nötig', unknown: o.reason === 'no_limit' ? 'Kein Grenzwert' : 'Keine Messung' }[o.state])}</span></article>`).join('')}</div>
    <h2>${icon('warn')} Benachrichtigungen (in der App)</h2>
    <p class="note">Externe Kanäle (E-Mail/Push): ${S.config.notification_channels.length ? esc(S.config.notification_channels.join(', ')) : 'keine konfiguriert – Meldungen erscheinen nur hier.'}</p>
    <ul class="plain">${d.notifications.map((n) => `<li>${fmtTime(n.created_at)} · ${esc(n.message)}</li>`).join('') || '<li>–</li>'}</ul>`).join('');
}

const DSTATE = { none: ['–', ''], open: ['offen', ''], on_time: ['rechtzeitig', 'ok'], late_done: ['verspätet', 'change'], missed: ['Frist verpasst', 'change'] };
async function mDaily() {
  const [r, counts] = await Promise.all([get(`/api/daily/report?branch=${S.branch}`), get(`/api/pos/counts?branch=${S.branch}`)]);
  const CS = { pending: ['wird noch gesendet', 'warn'], sent: ['an die Kasse übergeben – übernommen wird dort', 'ok'], rejected: ['von der Kasse abgelehnt', 'change'] };
  const CE = { pos_conflict: 'Zu viele offene Zählungen in der Kasse oder schon vorhanden', replaced: 'durch eine neue Zählung ersetzt – falls sie in der Kasse noch offen ist, dort bitte ablehnen', pos_unknown: 'Artikel, Filiale oder Person gilt in der Kasse nicht mehr', pos_invalid: 'Angaben ungültig',
    store_changed: 'Zuordnung zur Kasse geändert – bitte neu zählen', store_changed_unknown: 'Zuordnung zur Kasse geändert: Bitte in der Kasse der bisherigen POS-Filiale prüfen und dort ablehnen, dann neu zählen' };
  // Umgekoppelt: nicht von der Kasse abgelehnt, sondern gestoppt, unklar oder noch in der bisherigen Filiale angekommen
  const badge = (c) => c.error === 'store_changed_unknown' ? ['unklar, ob angekommen', 'change'] : c.error === 'store_changed' ? [c.status === 'sent' ? 'in der bisherigen POS-Filiale angekommen – dort ablehnen' : 'nicht gesendet', 'change'] : CS[c.status];
  const cell = (x) => `<td><span class="badge ${DSTATE[x.state][1]}">${DSTATE[x.state][0]}</span>${x.by ? `<br><small>${esc(x.by)} · ${new Date(x.submitted_at).toLocaleTimeString('de-DE', { timeZone: 'Europe/Berlin', hour: '2-digit', minute: '2-digit' })}</small>` : ''}</td>`;
  return `<h1>${icon('box')} Tagesinventur – wer hat rechtzeitig abgegeben?</h1>
    <table class="tbl"><thead><tr><th>Datum</th><th>Frühschicht (bis ${esc(r.deadlines.early)})</th><th>Spätschicht (bis ${esc(r.deadlines.late)})</th></tr></thead><tbody>
    ${r.days.map((d) => `<tr><td>${new Date(d.date).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' })}</td>${cell(d.early)}${cell(d.late)}</tr>`).join('')}</tbody></table>
    ${r.meat ? `<h2>Fleisch-Inventur (letzte Abgabe: ${esc(new Date(r.meat.date).toLocaleDateString('de-DE'))}, ${r.meat.shift === 'early' ? 'Früh' : 'Spät'})</h2>
      <table class="tbl"><thead><tr><th>Fleischart</th><th>Anfang</th><th>Zugang</th><th>Verbrauch</th><th>Rest</th><th>mariniert</th><th>nicht verwendbar</th></tr></thead><tbody>
      ${r.meat.lines.map((l) => `<tr><td>${esc(l.item)}</td><td>${l.start ?? '–'}</td><td>${l.incoming ?? '–'}</td><td><b>${l.usage ?? '–'}</b></td><td>${l.rest} ${esc(l.unit)}</td><td>${l.marinated ?? '–'}</td><td>${l.unusable ?? '–'}</td></tr>`).join('')}</tbody></table>
      <p class="note">Verbrauch = Anfangsbestand + Zugang (Wareneingang) − Restbestand − nicht verwendbare Ware.</p>` : ''}
    ${r.unusable.length ? `<h2>Nicht verwendbar (letzte Abgabe)</h2><ul class="plain">${r.unusable.map((l) => `<li>${esc(l.name)}: <b>${l.unusable} ${esc(l.unit)}</b></li>`).join('')}</ul>` : ''}
    ${r.pos.length && isManager() ? `<h2>Heute mit Kassenartikeln gezählt</h2>${r.pos.map((p) => `<form data-submit="daily-reopen" data-shift="${p.shift}" class="card form"><p>${p.shift === 'early' ? 'Frühschicht' : 'Spätschicht'}: ${p.result === 'sent' ? 'an die Kasse übergeben' : p.result === 'pending' ? 'wird noch gesendet' : p.result === 'store_changed' ? '<span class="bad-text">Zuordnung zur Kasse geändert – bitte neu zählen</span>' : '<span class="bad-text">nicht in der Kasse angekommen</span>'}</p><p class="note">Hat die Kasse die Zählung nicht übernommen, z. B. weil inzwischen verkauft wurde? Dann neu öffnen und noch einmal zählen.</p><button class="secondary">Zählung neu öffnen</button></form>`).join('')}` : ''}
    ${counts.length ? `<h2>Zählungen an die Kasse</h2><ul class="plain">${counts.slice(0, 14).map((c) => `<li class="card"><b>${fmtTime(c.created_at)}</b> · ${c.lines} Artikel <span class="badge ${badge(c)[1]}">${badge(c)[0]}</span>${CE[c.error] ? `<br><small>${CE[c.error]}</small>` : ''}${c.status === 'pending' ? `<form data-submit="pos-count-retry" data-id="${c.id}" class="inline"><button class="small secondary">Jetzt senden</button></form>` : ''}</li>`).join('')}</ul>` : ''}
    ${isManager() ? `<h2>Fristen</h2><form data-submit="daily-settings" class="inline card"><label>Frühschicht bis<input name="early" type="time" value="${esc(r.deadlines.early)}"></label><label>Spätschicht bis<input name="late" type="time" value="${esc(r.deadlines.late)}"></label><button class="small primary">Speichern</button></form>` : ''}`;
}

async function mControls() {
  const [d, alerts] = await Promise.all([get(`/api/controls?branch=${S.branch}`), get(`/api/stock/alerts?branch=${S.branch}`)]);
  const st = { open: ['offen', 'warn'], overdue: ['überfällig', 'change'], done: ['erledigt', 'ok'], late_done: ['verspätet', 'warn'], rework: ['Nacharbeit', 'change'] };
  const wd = ['', 'Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
  const rhythm = (l) => l.schedule === 'daily' ? 'täglich' : l.schedule === 'weekly' ? `wöchentlich (${wd[l.weekday]})` : `alle ${l.interval_days} Tage ab ${l.start_date}`;
  const runRow = (r) => `<tr><td>${esc(r.list)}</td><td>${esc(r.due_time)}</td><td><span class="badge ${st[r.state][1]}">${st[r.state][0]}</span>${r.reviewed ? ' ✓' : ''}${r.temp_alarm ? ` <span class="badge change">${r.temperature} °C zu warm</span>` : ''}</td>
    <td>${['done', 'late_done'].includes(r.state) ? esc(r.completed_name || '') : `<select data-change="ctl-assign" data-id="${r.id}" aria-label="Verantwortlich"><option value="">${r.assigned_name ? esc(r.assigned_name) : '– nicht zugewiesen –'}</option>${d.staff.map((p) => `<option value="${p.id}">${esc(p.display_name)}</option>`).join('')}</select>`}</td>
    <td>${['done', 'late_done'].includes(r.state) && !r.reviewed ? `<form data-submit="ctl-review" data-id="${r.id}" class="inline"><input name="note" placeholder="Notiz" aria-label="Notiz"><button class="small primary" value="ok">ok</button><button class="small" value="rework">Nacharbeit</button></form>` : ''} <a href="#/control/${r.id}">ansehen</a></td></tr>`;
  return `<h1>${icon('box')} Kontrolllisten</h1>
    <p class="note">Einfache Ist-Mengen-Kontrolle als persönliche Aufgabe – keine Buchungen, keine Preise, keine automatischen Bestellungen. Erinnerung: 10 Min. vorher, bei Fälligkeit und +5 Min. an die verantwortliche Person, +10 Min. an die Filialleitung. Kein automatischer Anruf.</p>
    <h2>Heute (${esc(d.date)})</h2><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Liste</th><th>Fällig</th><th>Status</th><th>Verantwortlich</th><th></th></tr></thead><tbody>${d.runs.map(runRow).join('') || '<tr><td colspan="5">Heute keine Kontrolle fällig.</td></tr>'}</tbody></table></div>
    <h2>${icon('warn')} Offene Bestandsalarme</h2>${alerts.map((a) => `<div class="card alert-row ${a.level}"><b>${a.level === 'zero' ? 'KRITISCH – 0' : a.level === 'urgent' ? 'dringend' : 'unter Minimum'}</b>
      ${esc(a.name)}: ${a.qty} ${esc(a.unit)}${a.min_qty != null ? ` / min. ${a.min_qty} · Fehlmenge ${a.shortfall}` : ' · Minimum offen'}<br><small>${esc(a.reported_name || '')} · ${fmtTime(a.created_at)}${a.ack_name ? ` · bestätigt von ${esc(a.ack_name)}` : ''}</small>
      ${a.status === 'open' ? `<button class="small primary" data-action="alert-ack" data-id="${a.id}">Bestätigen</button>` : ''}</div>`).join('') || '<p class="note">Keine offenen Alarme.</p>'}
    <p><a class="secondary" href="#/manage/reorder">${icon('box')} Zur Nachbestellliste</a></p>
    <h2>Unter Mindestbestand (letzte Kontrolle)</h2><ul class="plain">${d.below.map((b) => `<li>${icon('warn')} <b>${esc(b.name)}</b>: ${b.qty} / min. ${b.min_qty} ${esc(b.unit)} <small>(${esc(b.list)}, ${fmtTime(b.completed_at)})</small></li>`).join('') || '<li>Nichts unter Mindestbestand.</li>'}</ul>
    ${d.missing_min ? `<p class="banner">${icon('warn')} ${d.missing_min} Artikel ohne Mindestwert – unten eintragen (leer = offen, wird nicht erfunden).</p>` : ''}
    <h2>Temperatur-Alarm mariniertes Fleisch</h2>
    <form data-submit="ctl-temp" class="form card inline"><label>Höchstwert °C<input name="temp_max" type="number" step="0.1" min="-5" max="10" value="${d.temp_max}"></label>
      <label>Quelle<input name="temp_source" value="${esc(d.temp_source)}" required></label><button class="primary">Speichern</button></form>
    <p class="note">Liegt die eingetragene Kühltemperatur darüber, geht sofort eine Meldung an die Filialleitung.</p>
    <h2>Verbrauchsfrist mariniertes Fleisch</h2>
    <form data-submit="ctl-settings" class="form card inline"><label>Stunden (aus freigegebenem HACCP-Plan, leer = offen)<input name="use_within_hours" type="number" min="1" max="168" value="${d.use_within_hours ?? ''}"></label>
      <label>Quelle<input name="source" placeholder="z. B. HACCP-Plan, Version/Datum"></label><button class="primary">Speichern</button></form>
    <h2>Listen & Artikel</h2><div class="card">${photoField('product', 'Produktbild aufnehmen')}</div>
    ${d.lists.map((l) => `<details class="card"><summary><b>${esc(l.name)}</b> · ${esc(rhythm(l))} · ${esc(l.due_times)} Uhr${l.active ? '' : ' · inaktiv'}</summary>
      <form data-submit="ctl-list" data-id="${l.id}" class="form"><div class="grid2">
        <label>Rhythmus<select name="schedule"><option value="daily" ${l.schedule === 'daily' ? 'selected' : ''}>täglich</option><option value="weekly" ${l.schedule === 'weekly' ? 'selected' : ''}>wöchentlich</option><option value="interval" ${l.schedule === 'interval' ? 'selected' : ''}>alle N Tage</option></select></label>
        <label>Wochentag (bei wöchentlich)<select name="weekday">${[1, 2, 3, 4, 5, 6, 7].map((n) => `<option value="${n}" ${l.weekday === n ? 'selected' : ''}>${wd[n]}</option>`).join('')}</select></label>
        <label>Alle N Tage<input name="interval_days" type="number" min="2" max="60" value="${l.interval_days ?? 3}"></label><label>Startdatum<input name="start_date" type="date" value="${esc(l.start_date || '')}"></label>
        <label>Fällig um (HH:MM, mehrere mit Komma)<input name="due_times" value="${esc(l.due_times)}" required></label></div>
        <label class="check"><input type="checkbox" name="photo_required" ${l.photo_required ? 'checked' : ''}> Foto Pflicht</label><label class="check"><input type="checkbox" name="active" ${l.active ? 'checked' : ''}> aktiv</label>
        <button class="primary">Liste speichern</button></form>
      <form data-submit="ctl-import" data-id="${l.id}" class="form card import-card"><h3>${icon('up')} Artikelliste hochladen (CSV)</h3>
        <p class="note">Spalten (Kopfzeile, Trennzeichen ; ): Artikel; Einheit; Minimum; Ziel; Lieferant; Artikelnummer; EAN; Gebinde; Lagerort; Reichweite Tage. Pflicht: Artikel und Einheit. Vorhandene Artikel (gleiche Artikelnummer oder gleicher Name) werden aktualisiert, leere Zellen ändern nichts. Keine Preise.</p>
        <label>Datei<input type="file" name="file" accept=".csv,text/csv"></label><label>oder Text einfügen<textarea name="csv" rows="3" placeholder="Artikel;Einheit;Minimum;Ziel;Lieferant;Artikelnummer"></textarea></label>
        <button class="secondary">Importieren</button></form>
      <table class="tbl"><thead><tr><th>Artikel</th><th>Einheit</th><th>Mindestwert</th><th></th></tr></thead><tbody>
      ${l.items.map((i) => `<tr><td>${i.image_media_id ? `<img class="thumb" src="/api/media/${i.image_media_id}" alt="">` : ''}${esc(i.name)}${i.critical ? ' <span class="badge warn">zeitkritisch</span>' : ''}${i.supplier ? ` <small>${esc(i.supplier)}</small>` : ''}</td>
        <td colspan="3"><details><summary>${esc(i.unit)} · min. ${i.min_qty ?? 'offen'}${i.urgent_below != null ? ` · dringend unter ${i.urgent_below}` : ''}</summary>
        <form data-submit="ctl-item" data-id="${i.id}" class="form"><div class="grid2"><label>Einheit<input name="unit" value="${esc(i.unit)}"></label>
        <label>Mindestwert (leer = offen)<input name="min_qty" type="number" step="0.01" min="0" value="${i.min_qty ?? ''}"></label>
        <label>Dringend unter<input name="urgent_below" type="number" step="0.01" min="0" value="${i.urgent_below ?? ''}"></label><label>Zielbestand<input name="target_qty" type="number" step="0.01" min="0" value="${i.target_qty ?? ''}"></label>
        <label>Lieferant<input name="supplier" value="${esc(i.supplier || '')}" placeholder="z. B. METRO"></label><label>Artikelnummer (nur verifiziert)<input name="article_no" value="${esc(i.article_no || '')}"></label>
        <label>Gebinde laut Etikett<input name="pack_info" value="${esc(i.pack_info || '')}"></label>
        <label>EAN (Barcode)<input name="ean" inputmode="numeric" value="${esc(i.ean || '')}"></label>
        <label>Bestellung soll reichen für (Tage, leer = Filialwert)<input name="cover_days" type="number" min="1" max="60" value="${i.cover_days ?? ''}"></label></div>
        <label class="check"><input type="checkbox" name="critical" ${i.critical ? 'checked' : ''}> zeitkritisch</label>
        <p class="note">Produktbild: oben „Produktbild aufnehmen“, dann hier speichern.</p><button class="small primary">speichern</button></form></details></td></tr>`).join('')}</tbody></table>
      <form data-submit="ctl-item-new" data-id="${l.id}" class="inline"><input name="name" placeholder="Neuer Artikel" required aria-label="Neuer Artikel"><input name="unit" placeholder="Einheit" aria-label="Einheit" size="8"><input name="min_qty" type="number" step="0.01" min="0" placeholder="min." aria-label="Mindestwert" size="6"><button class="small primary">hinzufügen</button></form>
    </details>`).join('')}`;
}

async function mChem() {
  if (!S.me.is_admin) return '<p class="note">Reinigungsmittel pflegt der Betreiber.</p>';
  const list = await get('/api/cleaning-products');
  const f = (p, k, label, area) => `<label>${label}${area ? `<textarea name="${k}" rows="2">${esc(p[k] || '')}</textarea>` : `<input name="${k}" value="${esc(p[k] || '')}">`}</label>`;
  return `<h1>${icon('spray')} Reinigungsmittel</h1>
    <p class="note">Dosierung, Einwirkzeit, Schutzausrüstung und Anwendung nur aus Etikett bzw. Sicherheitsdatenblatt übernehmen – nichts schätzen. Mitarbeiter sehen nur freigegebene Einträge. Jede Änderung setzt den Eintrag auf Entwurf zurück. Anleitungen je Bereich: unter „Anleitungen“ als Entwürfe (Fotos/Videos/Werte ergänzen, dann freigeben).</p>
    ${list.map((p) => `<details class="card"><summary><b>${esc(p.name)}</b> · <span class="badge ${p.status === 'approved' ? 'ok' : 'warn'}">${p.status === 'approved' ? 'freigegeben' : 'Entwurf'}</span></summary>
      <form data-submit="chem-edit" data-id="${p.id}" class="form">${f(p, 'name', 'Name')}${f(p, 'manufacturer', 'Hersteller')}${f(p, 'supplier', 'Bezugsquelle (z. B. METRO)')}${f(p, 'product_url', 'Produktlink (https)')}${f(p, 'article_no', 'Artikelnummer (verifiziert)')}
        ${f(p, 'application', 'Anwendung', true)}${f(p, 'dosage', 'Dosierung')}${f(p, 'contact_time', 'Einwirkzeit')}${f(p, 'ppe', 'Schutzausrüstung')}${f(p, 'material_notes', 'Materialverträglichkeit / Hinweise', true)}
        ${f(p, 'sds_url', 'Sicherheitsdatenblatt (https)')}${f(p, 'sop_code', 'Zugehörige Anleitung (Code)')}
        <div class="sop-photo">${p.image_media_id ? `<img class="thumb" src="/api/media/${p.image_media_id}" alt="">` : ''}${photoField('sopchem-' + p.id, 'Produktfoto (ohne Personen)')}</div>
        <div class="row"><button class="primary">Speichern</button>${p.status !== 'approved' ? `<button type="button" class="secondary" data-action="chem-approve" data-id="${p.id}">Freigeben</button>` : ''}</div></form></details>`).join('')}
    <form data-submit="chem-new" class="form card inline"><input name="name" placeholder="Neues Reinigungsmittel" required aria-label="Name"><input name="manufacturer" placeholder="Hersteller" aria-label="Hersteller"><button class="primary">Hinzufügen</button></form>`;
}

async function mReadiness() {
  const d = await get(`/api/readiness?branch=${S.branch}`);
  const label = { clothes: 'Kleidung', shoes: 'Schuhe', hair: 'Haare', beard: 'Bart', nails: 'Nägel', no_polish: 'Nagellack/künstliche Nägel', jewelry: 'Schmuck', hands: 'Hände', wounds: 'Wunden', no_ban: 'mögliches Tätigkeitsverbot', private_items: 'private Gegenstände', rules: 'Regeln' };
  const short = { academy: 'Akademie', ifsg43: '§43', employer_instruction: 'AG-Belehrung', onboarding: 'Einweisung', trainings: 'Schulungen', annual_hygiene: 'Hygiene 12 M.' };
  return `<h1>${icon('shield')} Einarbeitung & Hygiene</h1><a class="secondary block" href="#/manage/certs">Gesundheitspässe und Folgebelehrungen prüfen</a>
    <p class="note">Reguläre Aufgaben und Kontrolllisten erst nach Freigabe. Lernen, Handbuch und Nachweise bleiben offen. Belehrung nach §43 IfSG vor erster Tätigkeit (höchstens 3 Monate alt), Arbeitgeberbelehrung bei Aufnahme und alle 2 Jahre. Kein Rechtsrat – Fristen bitte mit Fachberatung bestätigen.</p>
    <form data-submit="readiness-settings" class="form card inline"><label class="check"><input type="checkbox" name="gate_release" ${d.gate_release ? 'checked' : ''}> Sperre bis Freigabe</label>
      <label class="check"><input type="checkbox" name="gate_hygiene" ${d.gate_hygiene ? 'checked' : ''}> Hygiene-Check vor jeder Schicht</label>
      <p class="note">${icon('lock')} Stationscheck immer erst nach bestandener Stationsprüfung (Akademie) – nicht abschaltbar.</p>
      <label>Antworten löschen nach (Tagen)<input name="retention_days" type="number" min="1" max="365" value="${d.retention_days}"></label><button class="primary">Speichern</button></form>
    <h2>Hygiene-Check: Rückfragen (${d.pending.length})</h2>
    ${d.pending.map((p) => `<form data-submit="hygiene-review" data-id="${p.id}" class="card form"><b>${esc(p.name)}</b> · ${esc(p.work_date)} · ${esc(p.shift)}
      <p>Nein bei: ${p.no.map((k) => esc(label[k] || k)).join(', ')}</p>
      ${p.can_clear ? '' : '<p class="banner">Mögliches Tätigkeitsverbot: keine Arbeit mit Lebensmitteln. Klärung nach Vorgabe (IfSG, ggf. Gesundheitsamt).</p>'}
      <div class="row">${p.can_clear ? '<button class="primary" value="cleared">Geklärt – darf arbeiten</button>' : ''}<button class="danger" value="blocked">Heute nicht mit Lebensmitteln</button></div></form>`).join('') || '<p class="note">Keine offenen Rückfragen.</p>'}
    <h2>Mitarbeiter</h2><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Name</th>${Object.values(short).map((x) => `<th>${x}</th>`).join('')}<th>Freigabe</th></tr></thead><tbody>
    ${d.people.map((p) => `<tr><td>${esc(p.display_name)}</td>${p.items.map((i) => `<td class="${i.ok ? 'ok-cell' : ''}">${i.ok ? '✓' : i.blocking ? '✗' : '–'}</td>`).join('')}
      <td>${p.released ? `${p.ready ? '✓' : '<span class="badge change">Nachprüfung nötig</span>'} <small>${esc(p.release.released_name)}</small><form data-submit="revoke" data-user="${p.id}" class="inline"><input name="note" placeholder="Grund" aria-label="Grund"><button class="small">entziehen</button></form>`
        : p.ready ? `<form data-submit="release" data-user="${p.id}" class="inline"><label class="check"><input type="checkbox" name="prior_activity"> früher rechtzeitig aufgenommen</label><input name="note" placeholder="Notiz" aria-label="Notiz"><button class="small primary">freigeben</button></form>` : '<small>noch nicht bereit</small>'}</td></tr>`).join('')}</tbody></table></div>`;
}

async function mReorder() {
  const d = await get(`/api/stock/reorder?branch=${S.branch}`);
  const lvl = { zero: ['0 – kritisch', 'change'], urgent: ['dringend', 'change'], below: ['unter Minimum', 'warn'], cover: ['reicht nicht lange genug', 'warn'] };
  const sup = Object.keys(d.groups).sort((a, b) => (a === 'METRO' ? -1 : b === 'METRO' ? 1 : a.localeCompare(b)));
  return `<h1>${icon('box')} Nachbestellliste</h1>
    ${d.purchasing ? '' : `<p class="note">${icon('lock')} Modul „Inventur → Bestellliste“ ist für diese Filiale aus (Betreiber schaltet es unter Lagerbestand ein).</p>`}
    <section class="card order-sup-grid ${d.purchasing ? '' : 'hidden'}">${sup.length ? sup.map((g) => `<a class="tile" href="#/manage/order/${encodeURIComponent(g)}"><span class="tile-ico">${icon('clip')}</span><span class="tile-txt"><b>Bestellliste ${esc(g)}</b><small>${d.groups[g].filter((r) => r.suggest == null || r.suggest > 0).length} Positionen · weiterleiten per E-Mail oder WhatsApp</small></span><span class="tile-go">${icon('chev', 'rtl-flip')}</span></a>`).join('') : '<p class="note">Nach der nächsten Inventur erscheinen hier die Bestelllisten je Lieferant.</p>'}</section>
    <p class="note">Vorschlag aus der letzten Kontrolle bzw. Bestandsbestätigung: Zielbestand (sonst Minimum) minus Ist minus bereits bestellt. Es wird <b>nichts automatisch bestellt</b>; keine Preise. Eine Bestellung schließt keinen Alarm – erst ein bestätigter Bestand.</p>
    <a class="secondary" href="/api/stock/reorder?branch=${S.branch}&format=csv">${icon('box')} Einkaufsliste als CSV</a>
    ${sup.map((g) => `<h2>${esc(g)}</h2>${d.groups[g].map((r) => `<form data-submit="order" data-item="${r.item_id}" class="card form">
      <div class="ctl-name">${r.image_media_id ? `<img class="thumb" src="/api/media/${r.image_media_id}" alt="">` : ''}<b>${esc(r.name)}</b> <span class="badge ${lvl[r.level][1]}">${lvl[r.level][0]}</span>${r.critical ? ' <span class="badge warn">zeitkritisch</span>' : ''}
        <small>${esc(r.list)} · Ist ${r.qty} ${esc(r.unit)}${r.days_left != null ? ` · reicht ca. ${String(r.days_left).replace('.', ',')} Tage` : ''} · min. ${r.min_qty ?? 'offen'}${r.target_qty != null ? ` · Ziel ${r.target_qty}` : ''}${r.outstanding ? ` · bereits bestellt ${r.outstanding}` : ''}${r.pack_info ? ' · ' + esc(r.pack_info) : ''}${r.article_no ? ' · Art. ' + esc(r.article_no) : ''}</small></div>
      <div class="grid2"><label>Bestellmenge (${esc(r.unit)})<input name="qty" type="number" step="0.01" min="0.01" value="${r.suggest || ''}" required></label>
        <label>Lieferant<input name="supplier" value="${esc(r.supplier || '')}"></label><label>Erwartet am<input name="expected_on" type="date"></label></div>
      <button class="small primary">Als bestellt erfassen</button></form>`).join('')}`).join('') || '<p class="note">Nichts nachzubestellen.</p>'}
    <h2>Offene Bestellungen</h2><table class="tbl"><thead><tr><th>Artikel</th><th>Menge</th><th>Lieferant</th><th>Status</th><th></th></tr></thead><tbody>
    ${d.orders.map((o) => `<tr><td>${esc(o.name)}</td><td>${o.qty_received}/${o.qty_ordered} ${esc(o.unit)}</td><td>${esc(o.supplier || '–')}${o.expected_on ? '<br><small>' + esc(o.expected_on) + '</small>' : ''}</td>
      <td>${o.status === 'partial' ? 'Teillieferung' : 'bestellt'}<br><small>${esc(o.ordered_name)} · ${esc(o.ordered_on)}</small></td><td><button class="small" data-action="order-cancel" data-id="${o.id}">stornieren</button></td></tr>`).join('') || '<tr><td colspan="5">Keine.</td></tr>'}</tbody></table>`;
}

// Bestellliste je Lieferant: Text zum Weiterleiten (E-Mail, WhatsApp/Teilen, Kopieren, Drucken), danach als bestellt erfassen
async function mOrder(arg) {
  const supplier = decodeURIComponent(arg || '');
  const d = await get(`/api/stock/orderlist?${qs({ branch: S.branch, supplier })}`);
  const sup = d.supplier;
  S.orderText = d.text; S.orderSubject = d.subject; S.orderEmail = sup.email || '';
  return `<a class="back-link" href="#/manage/reorder">${icon('back')} Nachbestellliste</a>
    <h1>${icon('clip')} Bestellliste ${esc(supplier)}</h1>
    <p class="note">Die App bestellt nicht selbst. Liste prüfen, Mengen anpassen und weiterleiten – danach „Als bestellt erfassen“, damit der Wareneingang die Lieferung zuordnen kann. Keine Preise.</p>
    ${d.lines.length ? `<form data-submit="order-bulk" data-supplier="${esc(supplier)}" class="card form">
      <table class="tbl"><thead><tr><th>Artikel</th><th>Ist</th><th>Menge</th></tr></thead><tbody>
      ${d.lines.map((r) => `<tr><td><b>${esc(r.name)}</b><br><small>${r.article_no ? 'Art.-Nr. ' + esc(r.article_no) : 'Art.-Nr. offen'}${r.pack_info ? ' · ' + esc(r.pack_info) : ''}</small></td>
        <td>${r.qty} ${esc(r.unit)}${r.days_left != null ? `<br><small>reicht ca. ${String(r.days_left).replace('.', ',')} T.</small>` : ''}</td>
        <td><input name="q${r.item_id}" type="number" step="0.01" min="0" value="${r.suggest ?? ''}" placeholder="${r.suggest == null ? 'Menge?' : ''}" aria-label="Menge ${esc(r.name)}" class="qty-in"> <small>${esc(r.unit)}</small></td></tr>`).join('')}</tbody></table>
      <label>Erwartet am<input name="expected_on" type="date"></label>
      <button class="primary block">${icon('check')} Alle als bestellt erfassen</button></form>
      <section class="card"><h2>${icon('book')} Text zum Weiterleiten</h2><pre class="order-text" id="order-text">${esc(d.text)}</pre>
        <div class="tool-row">
          <button class="tool-btn" data-action="order-mail">${icon('cloud')}<span>E-Mail${sup.email ? '' : ' (Adresse fehlt)'}</span></button>
          <button class="tool-btn" data-action="order-share">${icon('link')}<span>Teilen / WhatsApp</span></button>
          <button class="tool-btn" data-action="order-copy">${icon('list')}<span>Kopieren</span></button>
          <button class="tool-btn" data-action="print">${icon('report')}<span>Drucken</span></button>
          <a class="tool-btn" href="/api/stock/reorder?branch=${S.branch}&format=csv">${icon('box')}<span>CSV</span></a></div></section>`
      : '<p class="note">Für diesen Lieferanten ist gerade nichts nachzubestellen.</p>'}
    <form data-submit="supplier-save" class="card form"><h2>${icon('store')} Kontakt ${esc(supplier)}</h2><input type="hidden" name="name" value="${esc(supplier)}">
      <div class="grid2"><label>E-Mail für Bestellungen<input name="email" type="email" value="${esc(sup.email || '')}"></label>
        <label>Telefon<input name="phone" value="${esc(sup.phone || '')}"></label>
        <label>Kundennummer<input name="customer_no" value="${esc(sup.customer_no || '')}"></label>
        <label>Schlusssatz der Bestellung<input name="order_note" value="${esc(sup.order_note || '')}" placeholder="Bitte Liefertermin bestätigen. Vielen Dank!"></label></div>
      <p class="note">Kundennummer und Kontakt stehen nur in der App-Datenbank, nicht im Code.</p>
      <button class="secondary">${esc(tr('save'))}</button></form>`;
}

// Lagerbestand: Ist aus der letzten Inventur, Minimum/Ziel, Verbrauch pro Tag und Reichweite (Schätzung aus echten Zählungen)
async function mLager() {
  const mod = await get(`/api/purchasing/module?branch=${S.branch}`);
  const toggle = S.me.is_admin ? `<section class="card ${mod.on ? 'ok-card' : 'banner-card'}"><b>Modul „Inventur → Bestellliste“: ${mod.on ? 'an' : 'aus'}</b>
    <p class="note">Je Filiale ein- oder ausschaltbar. Aus: keine Lagerübersicht, keine Bestelllisten, kein Artikel-Import – Kontrolllisten und Wareneingang laufen weiter.</p>
    <button class="${mod.on ? 'secondary' : 'primary'}" data-action="purchasing-module" data-on="${mod.on ? 0 : 1}">${mod.on ? 'Ausschalten' : 'Einschalten'}</button></section>` : '';
  if (!mod.on) return `<h1>${icon('report')} Lagerbestand & Reichweite</h1>${toggle}${S.me.is_admin ? '' : '<p class="note">Dieses Modul ist für die Filiale ausgeschaltet. Der Betreiber kann es einschalten.</p>'}`;
  const [d, pos] = await Promise.all([get(`/api/stock/overview?branch=${S.branch}`), get(`/api/pos/stock?branch=${S.branch}`)]);
  const posCard = pos.items.length ? `<section class="card"><h2>Bestand aus der Kasse</h2><p class="note">Stand ${fmtTime(pos.fetched_at)}. Bei verbundener Kasse gilt dieser Bestand. Gebucht wird nur im POS.</p>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Artikel</th><th>Bestand</th><th>Minimum</th><th>Bestellt</th><th>Vorschlag</th></tr></thead><tbody>${pos.items.map((i) => `<tr class="${i.below_min ? 'low' : ''}"><td>${esc(i.name)}</td><td>${i.counted ? `${i.quantity} ${esc(i.unit)}` : 'noch nicht gezählt'}</td><td>${i.min_quantity ?? '–'}</td><td>${i.on_order || '–'}</td><td>${i.reorder_quantity || '–'}</td></tr>`).join('')}</tbody></table></div>
    <form data-submit="pos-stock-refresh"><button class="secondary">Bestand neu holen</button></form></section>` : '';
  const LV = { zero: ['0', 'change'], urgent: ['dringend', 'change'], below: ['unter Minimum', 'warn'], unknown: ['noch nicht gezählt', ''] };
  const f = (n) => (n == null ? '–' : String(n).replace('.', ','));
  return `<h1>${icon('report')} Lagerbestand & Reichweite</h1>${toggle}${posCard}${posCard ? '<h2>Eigene Zählungen der Academy</h2>' : ''}
    <p class="note">Ist-Mengen aus der letzten Inventur bzw. dem letzten Wareneingang. „Verbrauch/Tag“ und „reicht noch“ sind Schätzungen aus mindestens zwei Zählungen (vorher + geliefert − nachher). Ohne genug Zählungen steht „–“ – es wird nichts erfunden.</p>
    <form data-submit="stock-settings" class="card form inline"><label>Bestellung soll reichen für (Tage, leer = nur Mindestbestand)<input name="cover_days" type="number" min="1" max="60" value="${d.cover_days ?? ''}"></label><button class="primary">${esc(tr('save'))}</button></form>
    <div class="tbl-wrap"><table class="tbl lager"><thead><tr><th>Artikel</th><th>Ist</th><th>Min / Ziel</th><th>Verbrauch/Tag</th><th>Reicht noch</th><th>Bestellt</th></tr></thead><tbody>
    ${d.items.map((i) => { const low = i.days_left != null && i.cover_days && i.days_left < i.cover_days; const lv = i.level ? LV[i.level] : null;
      return `<tr class="${lv && lv[1] === 'change' ? 'st-problem' : lv || low ? 'low' : ''}"><td><b>${esc(i.name)}</b><br><small>${esc(i.list)}${i.supplier ? ' · ' + esc(i.supplier) : ''}</small></td>
      <td>${f(i.qty)} ${esc(i.unit)}${i.counted_at ? `<br><small>${fmtTime(i.counted_at)}</small>` : ''}${lv ? `<br><span class="badge ${lv[1]}">${lv[0]}</span>` : ''}</td>
      <td>${f(i.min_qty)} / ${f(i.target_qty)}</td><td>${f(i.per_day)}${i.based_on_days ? `<br><small>aus ${f(i.based_on_days)} T.</small>` : ''}</td>
      <td>${i.days_left != null ? `<b>${f(i.days_left)} Tage</b>` : '–'}${low ? '<br><span class="badge warn">zu kurz</span>' : ''}</td><td>${i.outstanding ? f(i.outstanding) : '–'}</td></tr>`; }).join('')}</tbody></table></div>
    <p><a class="primary" href="#/manage/reorder">${icon('clip')} Zu den Bestelllisten</a></p>`;
}

async function mAcademy(arg) {
  const d = await get(`/api/train/overview?branch=${S.branch}`);
  let html = `<h1>${icon('school')} Schulungsbereiche</h1>
    <p class="note">${d.areas.length} Bereiche × 3 Stufen. Ziel: ${d.pool_target} Fragen je Stufe; prüfbar ab ${d.exam_min} freigegebenen Fragen. Bestanden ab 80 % und alle Sicherheitsfragen richtig. Danach praktische Freigabe durch Trainer/Leitung → Zertifikat.</p>
    <h2>Praktische Freigabe offen (${d.pending.length})</h2>
    ${d.pending.map((p) => `<form data-submit="train-signoff" data-module="${p.module_id}" data-user="${p.user_id}" class="card form"><b>${esc(p.name)}</b> · ${esc(p.title)} <small>Theorie bestanden ${fmtTime(p.passed_at)}</small>
      ${d.can_sign ? `<label>Notiz<input name="note" placeholder="z. B. Station sauber gezeigt"></label><button class="primary">Praktisch freigeben</button>` : '<p class="note">Freigabe nur durch Trainer oder Leitung.</p>'}</form>`).join('') || '<p class="note">Keine offenen Freigaben.</p>'}
    <h2>Stand je Mitarbeiter (höchste zertifizierte Stufe)</h2><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Mitarbeiter</th>${d.areas.map((a) => `<th title="${esc(a.title)}">${esc(a.title)}</th>`).join('')}</tr></thead><tbody>
    ${d.people.map((p) => `<tr><td>${esc(p.display_name)}</td>${d.areas.map((a) => `<td class="${p.levels[a.id] ? 'ok-cell' : ''}">${p.levels[a.id] ? '★'.repeat(p.levels[a.id]) : '–'}</td>`).join('')}</tr>`).join('')}</tbody></table></div>
    <h2>Fragenpool & offene Punkte</h2><table class="tbl"><thead><tr><th>Bereich</th><th>Stationen</th><th>Stufe 1</th><th>Stufe 2</th><th>Stufe 3</th></tr></thead><tbody>
    ${d.areas.map((a) => `<tr><td>${esc(a.title)}</td><td>${a.stations.map(esc).join(', ') || '–'}</td>${a.modules.map((m) => `<td><span class="badge ${m.active >= d.pool_target ? 'ok' : m.active >= d.exam_min ? 'warn' : 'change'}">${m.active}/${d.pool_target}</span>${m.open_points ? ` <small>${m.open_points} offen</small>` : ''}${S.me.is_admin ? ` <a href="#/manage/academy/${m.id}">bearbeiten</a>` : ''}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
  if (arg && S.me.is_admin) html += await academyEditor(Number(arg));
  return html;
}

async function academyEditor(id) {
  const m = await get(`/api/train/modules/${id}/edit`);
  const st = (L) => (m.content[L]?.steps || []).join('\n');
  const qForm = (q) => {
    const c = q?.content || {};
    const f = (L) => { const x = c[L] || { options: [] }; return `<fieldset><legend>${L.toUpperCase()}${L === 'de' ? ' (Pflicht)' : ' (optional, sonst Deutsch)'}</legend>
      <label>Frage<input name="${L}_q" value="${esc(x.q || '')}" ${L === 'de' ? 'required' : ''} ${L === 'ar' ? 'dir="rtl"' : ''}></label>
      <label>Richtige Antwort<input name="${L}_a" value="${esc(x.options[0] || '')}" ${L === 'de' ? 'required' : ''} ${L === 'ar' ? 'dir="rtl"' : ''}></label>
      <div class="grid2"><label>Falsch 1<input name="${L}_b" value="${esc(x.options[1] || '')}" ${L === 'ar' ? 'dir="rtl"' : ''}></label><label>Falsch 2<input name="${L}_c" value="${esc(x.options[2] || '')}" ${L === 'ar' ? 'dir="rtl"' : ''}></label></div>
      <label>Erklärung bei Fehler<input name="${L}_x" value="${esc(x.explain || '')}" ${L === 'ar' ? 'dir="rtl"' : ''}></label></fieldset>`; };
    return `<details class="card"><summary>${q ? `${esc(c.de?.q || '')} ${q.safety ? '🛡' : ''} <small>(${esc(q.status)})</small>` : `${icon('add')} Neue Frage`}</summary>
      <form data-submit="train-question" ${q ? `data-id="${q.id}"` : `data-module="${m.id}"`} class="form">${f('de')}${f('en')}${f('ar')}
      <label class="check"><input type="checkbox" name="safety" ${q?.safety ? 'checked' : ''}> Sicherheits-/Hygienefrage (muss richtig sein)</label>
      <label>Status<select name="status"><option value="active" ${q?.status === 'active' || !q ? 'selected' : ''}>aktiv (in der Prüfung)</option><option value="open" ${q?.status === 'open' ? 'selected' : ''}>offen (wartet auf Inhalte)</option>${q ? '<option value="archived">archivieren</option>' : ''}</select></label>
      <button class="primary">Speichern</button></form></details>`;
  };
  return `<h2 id="editor">${icon('edit')} ${esc(m.title)} bearbeiten <small>(Version ${m.version})</small></h2>
    <section class="card ${m.content_status === 'approved' ? 'ok-card' : 'banner-card'}"><b>${icon(m.content_status === 'approved' ? 'check' : 'warn')} Inhalt ${m.content_status === 'approved' ? `freigegeben (${fmtTime(m.content_approved_at)})` : 'nicht freigegeben – Zertifikate zählen erst nach Freigabe'}</b>
      <p class="note">Freigabe nur mit Lernschritten, mindestens 5 aktiven Prüfungsfragen und ohne offene Punkte. Jede Inhaltsänderung setzt die Freigabe zurück.</p>
      <button class="${m.content_status === 'approved' ? 'secondary' : 'primary'}" data-action="train-approval" data-id="${m.id}" data-val="${m.content_status === 'approved' ? 0 : 1}">${m.content_status === 'approved' ? 'Freigabe zurücknehmen' : 'Inhalt freigeben'}</button></section>
    <form data-submit="train-module" data-id="${m.id}" class="form card">
      <label>Lernschritte DE (eine Zeile je Schritt)<textarea name="steps_de" rows="5" required>${esc(st('de'))}</textarea></label>
      <label>Lernschritte EN<textarea name="steps_en" rows="4">${esc(st('en'))}</textarea></label>
      <label>Lernschritte AR<textarea name="steps_ar" rows="4" dir="rtl">${esc(st('ar'))}</textarea></label>
      <label>Video-Link (https, optional)<input name="video_url" value="${esc(m.video_url)}" placeholder="https://"></label>
      <label>Offene Punkte (eine Zeile je Punkt)<textarea name="open_points" rows="3">${esc(m.open_points.join('\n'))}</textarea></label>
      <label class="check"><input type="checkbox" name="practical_required" ${m.practical_required ? 'checked' : ''}> Praktische Freigabe erforderlich</label>
      <label class="check"><input type="checkbox" name="rev_en" ${m.reviewed_langs.includes('en') ? 'checked' : ''}> Englisch fachlich geprüft</label>
      <label class="check"><input type="checkbox" name="rev_ar" ${m.reviewed_langs.includes('ar') ? 'checked' : ''}> Arabisch fachlich geprüft</label>
      <button class="primary">Inhalte speichern</button></form>
    <h3>Fragen (${m.questions.filter((q) => q.status === 'active').length} aktiv)</h3>${qForm(null)}${m.questions.map(qForm).join('')}`;
}

async function mStaff() {
  const list = await get(`/api/staff?branch=${S.branch}`);
  const registrations = S.me.is_admin ? await get('/api/admin/registrations') : [];
  const registrationPanel = S.me.is_admin ? `<section class="card"><h2>Konten beantragt (${registrations.length})</h2>
    ${registrations.length ? registrations.map((r) => `<article class="card"><h3>${esc(r.display_name)}</h3><p>${esc(r.email)} · ${fmtTime(r.created_at)}</p>
      <p>${r.verified_at ? 'E-Mail bestätigt' : 'E-Mail noch nicht bestätigt'} · ${esc({sent:'E-Mail an Versand übergeben',failed:'E-Mail-Versand fehlgeschlagen',sending:'Versand läuft'}[r.delivery_state] || '–')}</p>
      ${r.status === 'approved' ? `<p>Mitarbeiternummer: <b>${esc(r.employee_no)}</b> · Passwort noch nicht gesetzt</p>
        <form data-submit="registration-resend" data-id="${r.id}"><button class="secondary">Aktivierungslink erneut senden</button></form>` :
        S.regPos?.id === r.id && S.regPos.pos ? `<form data-submit="registration-approve" data-id="${r.id}" class="form"><p class="note">Diese Gesellschaft ist mit der Kasse verbunden. Name, Rolle und Filialen kommen aus dem POS.</p><input type="hidden" name="branch" value="${S.regPos.branch}">
          <label>Mitarbeiter im POS<select name="staff_ref" required><option value="">Bitte auswählen</option>${S.regPos.people.map((p) => `<option value="${esc(p.staff_ref)}">${esc(p.name)}${p.locked ? ' (gesperrtes Konto gleichen Namens)' : ''}</option>`).join('')}</select></label>
          ${S.regPos.people.some((p) => p.locked) ? '<label class="check"><input type="checkbox" name="confirm_locked"> Es gibt ein gesperrtes Konto gleichen Namens: Das ist eine andere Person, bitte neues Konto anlegen</label>' : ''}
          ${S.regPos.people.length ? '' : '<p class="bad-text">Im POS gibt es niemanden ohne Academy-Konto. Bitte die Person zuerst im POS anlegen.</p>'}
          ${r.verified_at ? '<button class="primary">Zuordnen & Aktivierungslink senden</button>' : '<p class="note">Freigabe erst nach E-Mail-Bestätigung.</p>'}</form><button type="button" class="secondary" data-action="registration-back">Andere Filiale wählen</button><form data-submit="registration-reject" data-id="${r.id}"><button class="secondary">Antrag ablehnen</button></form>` :
        !(S.regPos?.id === r.id) ? `<form data-submit="registration-pos" data-id="${r.id}" class="form"><label>Filiale<select name="branch" required>${branchOptions(S.me.branches)}</select></label><button class="primary">Weiter</button></form><form data-submit="registration-reject" data-id="${r.id}"><button class="secondary">Antrag ablehnen</button></form>` :
        `<form data-submit="registration-approve" data-id="${r.id}" class="form"><label>Mitarbeiternummer<input name="employee_no" required pattern="[A-Za-z0-9._-]{3,40}" maxlength="40"></label>
          <label>Filiale<select name="branch" required>${branchOptions(S.me.branches, S.regPos.branch)}</select></label>
          <label>Rolle<select name="role"><option value="employee">Mitarbeiter</option><option value="shift_lead">Schichtführer</option><option value="trainer">Trainer</option><option value="manager">Filialleitung</option></select></label>
          ${r.verified_at ? '<button class="primary">Freigeben & Aktivierungslink senden</button>' : '<p class="note">Freigabe erst nach E-Mail-Bestätigung.</p>'}</form><button type="button" class="secondary" data-action="registration-back">Andere Filiale wählen</button>
        <form data-submit="registration-reject" data-id="${r.id}"><button class="secondary">Antrag ablehnen</button></form>`}</article>`).join('') : '<p>Keine offenen Anträge.</p>'}</section>` : '';
  const inv = S.lastInvite; S.lastInvite = null;
  const roleBox = (p, r, label) => `<label class="check"><input type="checkbox" data-change="staff-role" value="${r}" ${p.roles.includes(r) ? 'checked' : ''} ${p.roles.includes('manager') && !S.me.is_admin ? 'disabled' : ''}> ${label}</label>`;
  const st = { approved: 'ok', pending: 'warn' };
  return `<h1>${icon('lock')} Mitarbeiter & Zugänge</h1>
    <p class="note">Jeder Mitarbeiter bekommt einen eigenen Zugang – keine Sammelkonten. Statt eines Passworts erhält die Person einen Einladungscode (7 Tage gültig) und legt ihr Passwort selbst fest.</p>
    ${registrationPanel}
    ${inv ? `<section class="card invite-card"><h2>${icon('lock')} Einladungscode für ${esc(inv.name || inv.username || '')}</h2><p class="invite-code">${esc(inv.invite_code)}</p>
      <p class="note">Benutzer: <b>${esc(inv.username || '')}</b> · gültig bis ${fmtTime(inv.expires_at)}. Persönlich übergeben. Anmeldung: Startseite → „Mit Einladungscode anmelden“. Der Code wird nicht noch einmal angezeigt.</p></section>` : ''}
    <form data-submit="staff-new" class="form card"><h2>${icon('add')} Neuer Mitarbeiter</h2><div class="grid2">
      <label>Name<input name="display_name" required></label><label>Benutzername<input name="username" required pattern="[A-Za-z0-9._-]{3,40}" placeholder="vorname.nachname"></label>
      <label>Rolle<select name="role"><option value="employee">Mitarbeiter</option><option value="shift_lead">Schichtführer</option><option value="trainer">Trainer</option>${S.me.is_admin ? '<option value="manager">Filialleitung</option>' : ''}</select></label></div>
      <button class="primary">Konto anlegen & Code erzeugen</button></form>
    <table class="tbl"><thead><tr><th>Mitarbeiter</th><th>Rollen</th><th>Zugang</th><th>§43 / METRO</th><th></th></tr></thead><tbody>
    ${list.map((p) => `<tr data-user="${p.id}" class="${p.active ? '' : 'inactive-row'}"><td>${esc(p.display_name)}<br><small>${esc(p.username)}</small></td>
      <td>${roleBox(p, 'employee', 'Mitarbeiter')}${roleBox(p, 'shift_lead', 'Schichtführer')}${roleBox(p, 'trainer', 'Trainer')}${p.roles.includes('manager') ? '<small>Filialleitung</small>' : ''}</td>
      <td>${!p.active ? '<span class="badge change">deaktiviert</span>' : p.has_password ? '<span class="badge ok">aktiv</span>' : `<span class="badge warn">Einladung offen</span>${p.invite ? `<br><small>bis ${fmtTime(p.invite.expires_at)}</small>` : ''}`}</td>
      <td><span class="badge ${st[p.ifsg43] || 'change'}">§43 ${esc({ approved: 'ok', pending: 'Prüfung', missing: 'fehlt', rejected: 'abgelehnt', expired: 'abgelaufen' }[p.ifsg43])}</span> <span class="badge ${st[p.metro_hygiene] || ''}">METRO ${esc({ approved: 'ok', pending: 'Prüfung', missing: 'fehlt', rejected: 'abgelehnt', expired: 'abgelaufen' }[p.metro_hygiene])}</span></td>
      <td>${p.id !== S.me.id && !p.roles.includes('manager') ? `<button class="small" data-action="staff-reset" data-id="${p.id}" data-name="${esc(p.display_name)}">Passwort zurücksetzen</button>
        <button class="small" data-action="staff-active" data-id="${p.id}" data-val="${p.active ? 0 : 1}">${p.active ? 'deaktivieren' : 'aktivieren'}</button>` : ''}</td></tr>`).join('')}</tbody></table>`;
}

async function mCerts() {
  const [d, metro, assigned, checklists] = await Promise.all([get(`/api/certificates?branch=${S.branch}`),get(`/api/metro?branch=${S.branch}`),get(`/api/metro/assignments?branch=${S.branch}`),get(`/api/readiness?branch=${S.branch}`)]);
  const followup = (id) => checklists.people.find(p => p.id === id)?.items.find(i => i.key==='employer_instruction');
  const lbl = { approved: ['bestätigt', 'ok'], pending: ['in Prüfung', 'warn'], missing: ['fehlt', 'change'], rejected: ['abgelehnt', 'change'], expired: ['abgelaufen', 'change'] };
  const b = (st) => `<span class="badge ${lbl[st.state][1]}">${lbl[st.state][0]}</span>${st.valid_until ? `<br><small>bis ${new Date(st.valid_until).toLocaleDateString('de-DE')}</small>` : ''}`;
  return `<h1>${icon('shield')} Gesundheitspässe & Nachweise</h1>
    <a class="secondary block" href="#/manage/readiness">Persönliche Checklisten der Mitarbeiter</a>
    ${d.links.ifsg43.url ? `<a class="secondary block" href="${esc(d.links.ifsg43.url)}" target="_blank" rel="noopener noreferrer">Gesundheitszeugnis beantragen${d.links.ifsg43.authority ? ' · ' + esc(d.links.ifsg43.authority) : ''}</a>` : ''}
    <p class="note">Gesetzliche Tätigkeitsvoraussetzung: Belehrung nach §43 IfSG vor der ersten Tätigkeit mit Lebensmitteln. Die METRO-Schulung ersetzt sie nicht. Folgebelehrungen durch den Betrieb hier dokumentieren. Fristen bitte mit Ihrem Fachberater festlegen.</p>
    <section class="card"><h2>METRO-Schulung zuweisen</h2><form data-submit="metro-assign" class="form">
      <label>Mitarbeiter<select name="user_id" required><option value="">Bitte auswählen</option>${d.people.filter(p=>!assigned.some(a=>a.user_id===p.id)).map(p=>`<option value="${p.id}">${esc(p.display_name)}</option>`).join('')}</select></label>
      <label>Frist<input type="date" name="due_on" required></label><label>Wiederholung (Monate)<input type="number" name="renewal_months" min="1" max="36" required></label>
      <button class="primary">Persönlich zuweisen</button></form>
      ${assigned.map(a=>`<article class="card"><b>${esc(a.display_name)}</b><p>${esc(tr('metro_'+a.state))} · Frist ${esc(a.due_on)} · ${a.renewal_months} Monate ${a.expires_on?' · Ablauf '+esc(a.expires_on):''} ${a.overdue?' · <strong>Überfällig</strong>':''}</p>
        <form data-submit="metro-cancel" data-id="${a.id}"><button class="secondary">Zuweisung aufheben</button></form></article>`).join('') || '<p>Keine Zuweisungen</p>'}</section>
    <h2>Zur Prüfung (${d.pending.length})</h2>
    ${d.pending.map((c) => `<form data-submit="cert-review" data-id="${c.id}" class="card form"><h3>${esc(c.user)} · ${esc(c.type_label)}</h3>
      <p>Ausgestellt ${esc(c.issued_on || '–')}${c.valid_until ? ' · gültig bis ' + esc(c.valid_until) : ''} · hochgeladen ${fmtTime(c.uploaded_at)}</p>
      <a class="secondary" href="/api/media/${c.media_id}" target="_blank" rel="noopener">${icon('eye')} Dokument ansehen</a>
      <label>Notiz (Pflicht bei Ablehnung)<input name="note"></label>
      <div class="row"><button class="danger" name="act" value="rejected">Ablehnen</button><button class="primary" name="act" value="approved">Bestätigen</button></div></form>`).join('') || '<p class="note">Nichts zu prüfen.</p>'}
    <h2>Übersicht</h2><table class="tbl"><thead><tr><th>Mitarbeiter</th><th>§43 IfSG</th><th>METRO</th><th>Letzte Folgebelehrung</th></tr></thead><tbody>
    ${d.people.map((p) => `<tr><td>${esc(p.display_name)}</td><td>${b(p.ifsg43)}${p.ifsg43.media_id ? `<br><a href="/api/media/${p.ifsg43.media_id}" target="_blank" rel="noopener noreferrer">Nachweis ansehen</a>` : ''}</td><td>${b(p.metro_hygiene)}</td>
      <td>${p.last_followup ? esc(p.last_followup) : '–'}${followup(p.id)?.due_on ? `<br><span class="badge ${followup(p.id).ok ? 'ok' : 'change'}">Fällig bis ${esc(followup(p.id).due_on)}</span>` : ''}<form data-submit="cert-followup" data-user="${p.id}" class="inline"><input name="issued_on" type="date" required aria-label="Datum"><button class="small">eintragen</button></form></td></tr>`).join('')}</tbody></table>
    ${S.me.is_admin ? `<h2>Hinweise & offizielle Links (Betreiber, aktuelle Filiale; METRO global)</h2><form data-submit="cert-links" class="form card">
      <label>§43: Hinweistext<textarea name="ifsg_text" rows="2">${esc(d.links.ifsg43.text)}</textarea></label><label>§43: Link für diese Filiale (https; leer = Standard)<input name="ifsg_url" value="${esc(d.links.ifsg43.url)}"></label>
      <label>METRO: Hinweistext<textarea name="metro_text" rows="2">${esc(d.links.metro_hygiene.text)}</textarea></label><label>METRO: Link (https)<input name="metro_url" value="${esc(d.links.metro_hygiene.url)}"></label>
      <button class="primary">Speichern</button></form>
      <form data-submit="metro-resources" class="form card"><h3>Weitere externe METRO-Ressourcen</h3>
      ${['checklist','training','cleaning'].map(k=>`<label>${esc(tr('metro_link_'+k))}<input name="${k}" type="url" value="${esc(metro.resources[k])}"></label>`).join('')}
      <button class="primary">Links speichern</button></form>` : ''}`;
}

async function mStaffing(arg) {
  const sh = ['open', 'run', 'close'].includes(arg) ? arg : S.shift;
  const [p, tasks] = await Promise.all([get(`/api/presence?${qs({ branch: S.branch, shift: sh })}`), get(`/api/shift/tasks?${qs({ branch: S.branch, shift: sh })}`)]);
  const present = p.people.filter((x) => x.present);
  const statusDE = { open: 'offen', rework: 'Nacharbeit', done: 'erledigt', approved: 'freigegeben', problem: 'Problem' };
  return `<h1>${icon('user')} Besetzung & Aufgabenverteilung</h1>
    <div class="segs">${['open', 'run', 'close'].map((s) => `<a class="seg ${s === sh ? 'on' : ''}" href="#/manage/staffing/${s}">${SHIFT_DE[s]}</a>`).join('')}</div>
    <p class="note">Keine Zeiterfassung – nur wer in dieser Schicht eingeteilt ist. Aufgaben werden automatisch und gleichmäßig an eingeteilte, qualifizierte Personen verteilt. Bei Abwesenheit wird neu verteilt.</p>
    <table class="tbl"><thead><tr><th>Person</th><th>Status</th><th>offen</th><th>erledigt</th><th></th></tr></thead><tbody>
    ${p.people.map((x) => `<tr><td>${esc(x.display_name)}</td><td>${x.status === 'absent' ? '<span class="badge change">abwesend</span>' : x.present ? '<span class="badge ok">eingeteilt</span>' : '–'}</td><td>${x.open_tasks}</td><td>${x.done_tasks}</td>
      <td>${x.present ? `<button class="small" data-action="presence-set" data-shift="${sh}" data-user="${x.id}" data-status="absent">abwesend</button>` : `<button class="small primary" data-action="presence-set" data-shift="${sh}" data-user="${x.id}" data-status="present">einteilen</button>`}</td></tr>`).join('')}</tbody></table>
    <h2>Aufgaben dieser Schicht</h2>
    <table class="tbl"><thead><tr><th>Aufgabe</th><th>Status</th><th>Zuständig</th></tr></thead><tbody>
    ${tasks.map((t) => `<tr class="st-${t.status}"><td>${icon(t.icon)} ${esc(t.title)}${t.overdue ? ' <span class="badge change">überfällig</span>' : ''}${t.role === 'shift_lead' ? ' <small>(Schichtführer)</small>' : ''}</td><td>${esc(statusDE[t.status] || t.status)}${t.completed_by ? `<br><small>${esc(t.completed_by)} ${fmtTime(t.completed_at)}</small>` : ''}</td>
      <td>${['open', 'rework'].includes(t.status) ? `<select class="small-select" data-change="task-assign" data-id="${t.id}"><option value="">– nicht zugewiesen –</option>${present.map((x) => `<option value="${x.id}" ${x.id === t.assigned_to ? 'selected' : ''}>${esc(x.display_name)}</option>`).join('')}</select>${t.assignment_mode === 'manual' ? ' <small>manuell</small>' : ''}`
        : ['done', 'approved'].includes(t.status) ? `<input id="return-${t.id}" class="small-select" placeholder="Grund"><button class="small" data-action="task-return" data-id="${t.id}">zurückgeben</button>` : ''}</td></tr>`).join('')}</tbody></table>`;
}

async function mWeek(arg) {
  const w = await get(`/api/reports/week?${qs({ branch: S.branch, week: arg })}`);
  const ds = { none: '–', open: 'offen', on_time: '✓', late_done: 'verspätet', missed: '✗' };
  return `<h1>${icon('report')} Wochenbericht ${esc(w.branch)} · ${esc(w.week)}</h1><p class="note">${new Date(w.from).toLocaleDateString('de-DE')} – ${new Date(w.to).toLocaleDateString('de-DE')}</p>
    <table class="tbl"><thead><tr><th>Tag</th><th>erledigt</th><th>offen</th><th>Problem</th><th>Tagesinv. Früh</th><th>Spät</th></tr></thead><tbody>
    ${w.days.map((d) => `<tr><td>${new Date(d.date).toLocaleDateString('de-DE', { weekday: 'short', day: '2-digit', month: '2-digit' })}</td><td>${d.done}/${d.total}</td><td>${d.open}</td><td>${d.problem}</td><td>${ds[d.daily_early]}</td><td>${ds[d.daily_late]}</td></tr>`).join('')}</tbody></table>
    <div class="stats"><article class="stat"><small>Reinigung</small><b>${w.cleaning.done}/${w.cleaning.total}</b></article><article class="stat"><small>Probleme</small><b>${w.problems.opened}</b><span>${w.problems.resolved} gelöst</span></article>
      <article class="stat ${w.weekly_inventory !== 'submitted' ? 'bad' : ''}"><small>Wochen-Inventur</small><b>${w.weekly_inventory === 'submitted' ? 'erledigt' : 'offen'}</b></article><article class="stat ${w.pest.infestations ? 'bad' : ''}"><small>Schädlingskontrollen</small><b>${w.pest.checks}</b><span>${w.pest.infestations} mit Befund</span></article></div>
    <h2>Erledigt je Person</h2><ul class="plain">${w.people.map((p) => `<li>${esc(p.name)}: ${p.n}</li>`).join('') || '<li>–</li>'}</ul>
    <h2>Offen je Verantwortlichem</h2><ul class="plain">${w.open_assigned.map((p) => `<li>${esc(p.name)}: ${p.n}</li>`).join('') || '<li>–</li>'}</ul>
    <h2>Überfällig</h2><ul class="plain">${w.overdue.map((o) => `<li>${new Date(o.work_date).toLocaleDateString('de-DE')} · ${esc(o.title)}${o.assigned ? ' · ' + esc(o.assigned) : ''}</li>`).join('') || '<li>–</li>'}</ul>
    <h2>Öl (Wechsel/Filtern)</h2><ul class="plain">${w.oil.map((o) => `<li>${fmtTime(o.at)} · ${esc(o.name)} · ${o.type === 'change' ? 'Wechsel' : 'Filtern'}${o.reason ? ' (' + esc({ planned: 'planmäßig', early: 'vorzeitig', quality: 'Qualität' }[o.reason]) + ')' : ''} · ${esc(o.by)}</li>`).join('') || '<li>–</li>'}</ul>
    <button class="secondary" data-action="print">Drucken / PDF</button>`;
}

async function mRecipes(arg) {
  const list = await get('/api/admin/marinades');
  const r = arg === 'neu' ? null : list.find((x) => x.id === Number(arg));
  if (arg) {
    const ing = r?.ingredients || [];
    return `<h1>${icon('prep')} ${r ? esc(r.name) + ' – neue Version' : 'Neue Rezeptur'}</h1>
      <p class="note">Rezepturen werden nur in der Datenbank gespeichert, nicht im Code-Repository. Jede Änderung ist eine neue Version; bestehende Chargen behalten ihre Version.</p>
      <form data-submit="recipe" ${r ? `data-id="${r.id}"` : ''} class="form">
        ${r ? '' : '<label>Name<input name="name" required></label>'}
        <h3>Zutaten je 1 kg Fleisch</h3>
        ${[0, 1, 2, 3, 4, 5, 6, 7].map((k) => `<div class="grid3"><input name="in${k}" placeholder="Zutat ${k + 1}" value="${esc(ing[k]?.name || '')}" aria-label="Zutat ${k + 1}">
          <input name="ip${k}" type="number" step="0.01" min="0" placeholder="Menge" value="${ing[k]?.per_kg ?? ''}" aria-label="Menge ${k + 1}">
          <select name="iu${k}" aria-label="Einheit ${k + 1}">${['g', 'kg', 'ml', 'L', 'Stück'].map((u) => `<option ${(ing[k]?.unit || 'g') === u ? 'selected' : ''}>${u}</option>`).join('')}</select></div>`).join('')}
        <fieldset class="allergen-pick"><legend>Allergene (14 Hauptallergene, LMIV Anhang II) – nur laut Spezifikation/Allergenliste ankreuzen</legend>
          ${ALLERGENS.map((c) => `<label class="check"><input type="checkbox" name="allergen_codes" value="${c}" ${(r?.allergen_codes || []).includes(c) ? 'checked' : ''}> ${esc(t('alg_' + c, 'de'))}</label>`).join('')}</fieldset>
        <label>Hinweis zu Allergenen (optional, z. B. Spuren laut Lieferant)<input name="allergens" value="${esc(r?.allergens || '')}"></label>
        <div class="grid2"><label>Erlaubte Abweichung beim Abwiegen (%, leer = nur melden)<input name="tolerance_percent" type="number" step="0.5" min="0" max="50" value="${r?.tolerance_percent ?? ''}"></label>
        <label>Verwendbar (Stunden, leer = keine Frist)<input name="use_within_hours" type="number" min="1" max="336" value="${r?.use_within_hours ?? ''}"></label>
        <label>Quelle der Frist (Pflicht bei Frist)<input name="use_source" value="${esc(r?.use_source || '')}"></label></div>
        <button class="primary">Speichern</button></form>`;
  }
  return `<h1>${icon('prep')} Rezepturen (Marinaden)</h1><p class="note">Nur der Betreiber sieht und ändert diese Seite.</p>
    ${list.map((m) => `<section class="card"><h2>${esc(m.name)} <small>v${m.version}</small></h2><ul class="plain">${m.ingredients.map((i) => `<li>${esc(i.name)}: ${i.per_kg} ${esc(i.unit)} je kg</li>`).join('')}</ul>
      <a class="secondary" href="#/manage/recipes/${m.id}">${icon('edit')} Neue Version</a></section>`).join('') || '<p>Noch keine Rezeptur.</p>'}
    <a class="primary" href="#/manage/recipes/neu">${icon('add')} Neue Rezeptur</a>`;
}

async function mOnboarding() {
  const d = await get(`/api/onboarding?branch=${S.branch}`);
  return `<h1>${icon('shield')} Einarbeitungsbestätigung (Handbuch v${d.version})</h1>
    <p class="note">Trainer trägt die Bereiche der Einweisung ein, danach bestätigt der Mitarbeiter selbst in der App.</p>
    ${d.people.map((p) => { const c = p.confirmation;
      return `<form data-submit="onboarding-trainer" data-user="${p.id}" class="card form"><h2>${esc(p.display_name)} ${c ? (c.employee_confirmed_at ? '<span class="badge ok">bestätigt</span>' : '<span class="badge warn">Mitarbeiter muss bestätigen</span>') : '<span class="badge">offen</span>'}</h2>
        ${c ? `<p class="note">Eingewiesen durch ${esc(c.trainer)} am ${fmtTime(c.trainer_confirmed_at)}${c.employee_confirmed_at ? ` · bestätigt ${fmtTime(c.employee_confirmed_at)}` : ''}</p>` : ''}
        <div class="area-grid">${d.areas.map((a) => `<label class="check"><input type="checkbox" name="area" value="${esc(a)}" ${c?.areas.includes(a) ? 'checked' : ''}> ${esc(a)}</label>`).join('')}</div>
        <button class="small primary">Einweisung eintragen</button></form>`; }).join('')}`;
}

let planDraft = null;
async function mPositions(arg) {
  const [shiftArg] = (arg || '').split('/');
  const sh = ['open', 'run', 'close'].includes(shiftArg) ? shiftArg : S.shift;
  // Lokale Änderungen am Entwurf ohne neue Serverabfrage anzeigen (schnell, keine verlorenen Eingaben)
  const local = S.planLocal && planDraft?.data && planDraft.shift === sh;
  S.planLocal = false;
  const d = local ? planDraft.data : await get(`/api/positions?${qs({ branch: S.branch, shift: sh })}`);
  const key = `${S.branch}/${d.date}/${sh}`;
  if (!planDraft || planDraft.key !== key) planDraft = { key, shift: sh, list: d.stations.flatMap((s) => s.assigned.map((a) => ({ station_id: s.id, user_id: a.user_id, training: a.training }))) };
  planDraft.data = d;
  const name = (id) => d.staff.find((p) => p.id === id)?.display_name || '?';
  return `<h1>${icon('store')} Positionsplan · ${esc(d.date)}</h1>
    <div class="segs">${['open', 'run', 'close'].map((s) => `<a class="seg ${s === sh ? 'on' : ''}" href="#/manage/positions/${s}">${SHIFT_DE[s]}</a>`).join('')}</div>
    <p class="note">Nur Personen mit bestandenem Stationscheck. Neue Leute nur als „Einarbeitung“ zusammen mit einer freigegebenen Person.${d.updated_at ? ' Zuletzt gespeichert: ' + fmtTime(d.updated_at) : ' Noch nicht gespeichert.'}</p>
    <div class="plan">${d.stations.map((s) => { const here = planDraft.list.filter((a) => a.station_id === s.id);
      return `<section class="card plan-station"><h2>${icon(s.icon)} ${esc(s.name)} <small>${here.length ? '' : '<span class="badge warn">nicht besetzt</span>'}</small></h2>
        <ul class="plain">${here.map((a) => `<li>${esc(name(a.user_id))} ${a.training ? '<span class="badge warn">Einarbeitung</span>' : '<span class="badge ok">freigegeben</span>'}
          <button class="small" data-action="plan-remove" data-station="${s.id}" data-user="${a.user_id}" aria-label="entfernen">✕</button></li>`).join('')}</ul>
        <form data-submit="plan-add" data-station="${s.id}" class="inline"><select name="user_id" required><option value="">Person wählen</option>
          ${d.staff.map((p) => `<option value="${p.id}">${s.certified_people.includes(p.id) ? '✓ ' : '○ '}${esc(p.display_name)}</option>`).join('')}</select>
          <label class="check"><input type="checkbox" name="training"> Einarbeitung</label><button class="small">${icon('add')} Hinzufügen</button></form></section>`; }).join('')}</div>
    <button class="primary block" data-action="plan-save" data-shift="${sh}" data-date="${d.date}">${icon('check')} Plan speichern</button>`;
}

let observeSel = {};
async function mObserve() {
  const st = await get(`/api/stations?branch=${S.branch}`);
  const sid = Number(observeSel.station) || st.stations[0]?.id;
  const cl = sid ? await get(`/api/stations/${sid}/checklist`) : null;
  return `<h1>${icon('eye')} Stationscheck</h1><p class="note">Mitarbeiter an der Station beobachten und jeden Punkt bewerten. Kritische Punkte müssen erfüllt sein, sonst ist der Check nicht bestanden.</p>
    <label>Station<select data-change="observe-station">${st.stations.map((x) => `<option value="${x.id}" ${x.id === sid ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select></label>
    ${cl ? `<form data-submit="observe" data-station="${sid}" class="form">
      <label>Mitarbeiter<select name="user_id" required><option value="">wählen</option>${cl.people.map((p) => `<option value="${p.id}" ${p.course_ok ? '' : 'disabled'}>${esc(p.display_name)}${p.certified ? ' (bereits freigegeben)' : ''}${p.course_ok ? '' : ' – Schulung fehlt'}</option>`).join('')}</select></label>
      <ol class="checklist">${cl.items.map((i) => `<li class="${i.critical ? 'critical' : ''}"><p>${esc(i.text)} ${i.critical ? '<span class="badge change">kritisch</span>' : ''}</p>
        <div class="yn"><label class="yes"><input type="radio" name="i${i.id}" value="1" required> ✓ erfüllt</label><label class="no"><input type="radio" name="i${i.id}" value="0"> ✗ nicht erfüllt</label></div></li>`).join('')}</ol>
      <label>Notiz / Feedback<textarea name="note" rows="2"></textarea></label>
      <button class="primary block">${icon('check')} Stationscheck speichern</button></form>` : ''}`;
}

async function mStations() {
  const m = await get(`/api/stations/matrix?branch=${S.branch}`);
  return `<h1>${icon('star')} Stationen & Stufen</h1>
    <p class="note">Stufen: 1 Neu · 2 Crew (mind. eine Station) · 3 Allrounder (alle Stationen) · 4 Trainer · 5 Schichtführer</p>
    <table class="tbl matrix"><thead><tr><th>Mitarbeiter</th><th>Stufe</th>${m.stations.map((s) => `<th title="${esc(s.name)}">${icon(s.icon)}<br><small>${esc(s.name)}</small></th>`).join('')}</tr></thead><tbody>
    ${m.people.map((p) => `<tr><td>${esc(p.display_name)}</td><td><span class="badge ${p.rank >= 3 ? 'ok' : ''}">${p.rank} ${esc(levelLabel(p.level))}</span></td>
      ${m.stations.map((s) => `<td class="cell ${p.stations[s.id] ? 'yes' : 'no'}">${p.stations[s.id] ? '✓' : '–'}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

async function mProducts() {
  const [products, st] = await Promise.all([get(`/api/products?branch=${S.branch}`), get(`/api/stations?branch=${S.branch}`)]);
  return `<h1>${icon('history')} Produkte & Haltezeiten</h1><p class="note">Zeiten nur aus Herstellerangabe, freigegebener Rezeptur oder HACCP-Plan – mit Quelle. Ohne Zeit kann kein Timer gestartet werden.</p>
    ${products.map((p) => `<form data-submit="product" data-id="${p.id}" class="card form"><h2>${icon(p.icon)} ${esc(p.name_de)} <small>${esc(st.stations.find((x) => x.id === p.station_id)?.name || '')}</small></h2>
      <div class="grid2"><label>Haltezeit (Minuten)<input name="hold_minutes" type="number" min="1" max="720" value="${p.hold_minutes ?? ''}"></label>
      <label>Garzeit/Programm (Sekunden)<input name="cook_seconds" type="number" min="10" max="7200" value="${p.cook_seconds ?? ''}"></label>
      <label>Quelle (Pflicht bei Werten)<input name="value_source" value="${esc(p.value_source || '')}"></label></div><button class="primary">Speichern</button></form>`).join('')}
    <h2>Neues Produkt</h2><form data-submit="product-new" class="form"><div class="grid2"><label>Name<input name="name_de" required></label>
      <label>Station<select name="station_id"><option value="">–</option>${st.stations.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select></label></div><button class="primary">${icon('add')} Anlegen</button></form>`;
}

const PRIO_DE = { low: 'niedrig', normal: 'normal', high: 'hoch', critical: 'kritisch' };
const PCAT_DE = { other: 'Sonstiges', hygiene: 'Hygiene', cooling: 'Kühlung', equipment: 'Gerät', power: 'Strom', fire: 'Brand/Fettbrand', glass: 'Glasbruch', pest: 'Schädlinge', injury: 'Verletzung', allergy: 'Allergie', spoiled: 'Verdorbene Ware', cleaning: 'Reinigung', vehicle: 'Fahrzeug', goods: 'Ware' };
async function mProblems(arg) {
  const filter = arg || 'open';
  const [list, st, staff] = await Promise.all([get(`/api/problems?branch=${S.branch}`), get(`/api/problems/stats?branch=${S.branch}`), get(`/api/staff?branch=${S.branch}`).catch(() => [])]);
  const people = (Array.isArray(staff) ? staff : staff.staff || []).filter((x) => x.active);
  const shown = list.filter((p) => filter === 'all' ? true : filter === 'verify' ? p.status === 'resolved' && !p.verified_at : filter === 'done' ? p.verified_at : p.status !== 'resolved');
  const state = (p) => p.verified_at ? ['ok', 'nachkontrolliert'] : p.status === 'resolved' ? ['warn', 'Nachkontrolle offen'] : p.status === 'rework' ? ['change', 'Nacharbeit'] : ['warn', 'offen'];
  const card = (p) => `<section class="card problem ${p.status} ${p.priority === 'critical' ? 'crit' : ''}">
      <p><span class="badge ${state(p)[0]}">${state(p)[1]}</span> <span class="badge ${p.priority === 'critical' ? 'change' : ''}">${PRIO_DE[p.priority] || p.priority}</span>
        ${p.overdue ? '<span class="badge change">überfällig</span>' : ''} <small>${esc(PCAT_DE[p.category] || 'ohne Kategorie')} · ${fmtTime(p.reported_at)} · ${esc(p.reported_by_name)}</small></p>
      ${p.task_title ? `<p><b>${esc(p.task_title)}</b></p>` : ''}<p>${esc(p.description)}</p>
      ${p.media_id ? `<img class="evidence" src="/api/media/${p.media_id}" alt="Foto zur Störung" loading="lazy">` : ''}
      ${p.manager_note ? `<p class="note">${esc(p.manager_note)}</p>` : ''}
      ${p.status !== 'resolved' ? `<form data-submit="problem-edit" data-id="${p.id}" class="form grid2">
        <label>Kategorie<select name="category">${Object.entries(PCAT_DE).map(([k, v]) => `<option value="${k}" ${p.category === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        <label>Priorität<select name="priority">${Object.entries(PRIO_DE).map(([k, v]) => `<option value="${k}" ${p.priority === k ? 'selected' : ''}>${v}</option>`).join('')}</select></label>
        <label>Verantwortlich<select name="assigned_to"><option value="">–</option>${people.map((x) => `<option value="${x.user_id ?? x.id}" ${(x.user_id ?? x.id) === p.assigned_to ? 'selected' : ''}>${esc(x.display_name)}</option>`).join('')}</select></label>
        <label>Frist<input type="datetime-local" name="due_at" value="${p.due_at ? localInput(p.due_at) : ''}"></label>
        <button class="secondary">Speichern</button></form>
        <form data-submit="problem-action" data-id="${p.id}" class="form"><label>Maßnahme / Notiz<input name="note" required minlength="2"></label>
        <div class="row">${p.occurrence_id ? '<button class="secondary" name="act" value="rework">Nacharbeit anfordern</button>' : ''}<button class="primary" name="act" value="resolve">Korrektur erledigt</button></div></form>` : ''}
      ${p.status === 'resolved' && !p.verified_at ? `<form data-submit="problem-verify" data-id="${p.id}" class="form"><label>Nachkontrolle – Notiz<input name="note"></label>
        <div class="row"><button class="secondary" name="act" value="no">Nicht in Ordnung</button><button class="primary" name="act" value="ok">In Ordnung</button></div></form>` : ''}
      <details data-history="${p.id}"><summary>Verlauf</summary><div class="history" id="hist-${p.id}"></div></details></section>`;
  const tabs = [['open', 'Offen'], ['verify', 'Nachkontrolle'], ['done', 'Abgeschlossen'], ['all', 'Alle']];
  return `<h1>${icon('warn')} Störungen</h1>
    <div class="stats"><article class="stat ${st.overdue ? 'bad' : ''}"><small>Überfällig</small><b>${st.overdue}</b></article><article class="stat"><small>Nachkontrolle offen</small><b>${st.unverified}</b></article>
      <article class="stat"><small>Ø bis Korrektur</small><b>${st.avg_hours ?? '–'} h</b></article></div>
    ${st.recurring.length ? `<p class="banner">${icon('warn')} Wiederkehrend (${st.days} Tage): ${st.recurring.map((c) => esc(PCAT_DE[c] || c)).join(', ')}</p>` : ''}
    <div class="segs">${tabs.map(([k, l]) => `<a class="seg ${filter === k ? 'on' : ''}" href="#/manage/problems/${k}">${l}</a>`).join('')}</div>
    ${shown.map(card).join('') || '<p>Keine Einträge.</p>'}`;
}
const localInput = (iso) => { const d = new Date(iso); const p = (n) => String(n).padStart(2, '0');
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Berlin', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(d).map((x) => [x.type, x.value]));
  return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}` || p(0); };

const eur = (c) => (c == null ? '–' : (c / 100).toLocaleString('de-DE', { style: 'currency', currency: 'EUR' }));
const WR_DE = { expired: 'abgelaufen', spoiled: 'verdorben', overproduction: 'zu viel vorbereitet', dropped: 'heruntergefallen', quality: 'Qualität mangelhaft', returned: 'Reklamation', cooling_failure: 'Kühlungsausfall', other: 'Sonstiges' };
async function mWaste(arg) {
  const per = ['day', 'week', 'month'].includes(arg) ? arg : 'week';
  const [sum, today] = await Promise.all([get(`/api/waste/summary?${qs({ branch: S.branch, period: per })}`), get(`/api/waste?branch=${S.branch}`)]);
  const b = sum.branches[0], c = b.current, p = b.previous;
  const diff = c.value_cents - p.value_cents;
  return `<h1>${icon('trash')} Warenverlust</h1>
    <div class="segs">${[['day', 'Tag'], ['week', 'Woche'], ['month', 'Monat']].map(([k, l]) => `<a class="seg ${per === k ? 'on' : ''}" href="#/manage/waste/${k}">${l}</a>`).join('')}</div>
    <div class="stats"><article class="stat"><small>Einträge</small><b>${c.entries}</b></article><article class="stat"><small>Wert (bekannte Preise)</small><b>${eur(c.value_cents)}</b></article>
      <article class="stat ${c.unknown_price_entries ? 'bad' : ''}"><small>Preis unbekannt</small><b>${c.unknown_price_entries}</b></article><article class="stat"><small>Vorperiode</small><b>${eur(p.value_cents)}</b><small>${diff > 0 ? '+' : ''}${eur(diff)}</small></article></div>
    ${c.unknown_price_entries ? `<p class="banner">${c.unknown_price_entries} Einträge ohne Einkaufspreis – Wert unbekannt, nicht 0. <a href="#/manage/prices">Preise pflegen</a></p>` : ''}
    <h2>Nach Grund</h2><table class="tbl"><thead><tr><th>Grund</th><th>Einträge</th><th>Wert</th><th>ohne Preis</th></tr></thead><tbody>${c.by_reason.map((r) => `<tr><td>${esc(WR_DE[r.key] || r.key)}</td><td>${r.entries}</td><td>${eur(r.value_cents)}</td><td>${r.unknown || ''}</td></tr>`).join('') || '<tr><td colspan="4">Keine</td></tr>'}</tbody></table>
    <h2>Nach Artikel</h2><table class="tbl"><thead><tr><th>Artikel</th><th>Menge</th><th>Wert</th></tr></thead><tbody>${c.by_item.map((r) => `<tr><td>${esc(r.key)}</td><td>${Math.round(r.qty * 100) / 100} ${esc(r.unit)}</td><td>${r.unknown ? 'teils unbekannt' : eur(r.value_cents)}</td></tr>`).join('') || '<tr><td colspan="3">Keine</td></tr>'}</tbody></table>
    <h2>Heute</h2><ul class="plain">${today.map((w) => `<li>${fmtTime(w.created_at)} · ${w.qty} ${esc(w.unit)} ${esc(w.item_name)} · ${esc(WR_DE[w.reason])} · ${esc(w.by_name)} · ${eur(w.value_cents)}${w.media_id ? ` · <a href="/api/media/${w.media_id}" target="_blank" rel="noopener">Foto</a>` : ''}</li>`).join('') || '<li>Keine</li>'}</ul>`;
}
async function mHaccp() {
  const [o, all] = await Promise.all([get(`/api/haccp/overview?branch=${S.branch}`), get(`/api/holds?branch=${S.branch}&all=1`)]);
  return `<h1>${icon('thermo')} HACCP & Warensperren</h1><p class="note">Grenzwerte nur aus freigegebenem HACCP-Plan mit Quelle. Messwerte ohne freigegebenen Wert werden nur dokumentiert.</p>
    <div class="stats"><article class="stat ${o.deviations ? 'bad' : ''}"><small>Abweichungen (7 Tage)</small><b>${o.deviations}</b></article><article class="stat ${o.holds.length ? 'bad' : ''}"><small>Gesperrte Ware</small><b>${o.holds.length}</b></article><article class="stat ${o.controls_missed ? 'bad' : ''}"><small>Kontrollen verpasst</small><b>${o.controls_missed}</b></article></div>
    <h2>Gesperrte Ware</h2>${o.holds.map((h) => `<form data-submit="hold-decide" data-id="${h.id}" class="card form alert-row"><b>${icon('lock')} ${esc(h.item_name)}${h.qty ? ` · ${h.qty} ${esc(h.unit || '')}` : ''}</b><small>${esc(h.reason)} · ${fmtTime(h.created_at)}</small>
      ${h.media_id ? `<a href="/api/media/${h.media_id}" target="_blank" rel="noopener">Foto</a>` : ''}<label>Korrektur / Begründung<input name="correction" required minlength="3"></label>
      <div class="row"><button class="secondary" name="act" value="disposed">Entsorgen (→ Warenverlust)</button><button class="primary" name="act" value="released">Freigeben</button></div></form>`).join('') || '<p>Keine gesperrte Ware.</p>'}
    <h2>Messwerte (7 Tage)</h2><div class="tbl-wrap"><table class="tbl"><thead><tr><th>Aufgabe</th><th>Wert</th><th>Grenze</th><th>Wer / Wann</th></tr></thead><tbody>${o.measures.map((m) => `<tr class="${m.deviation ? 'late' : ''}"><td>${esc(m.title)}</td><td>${m.measured_value} ${esc(m.measure_unit || '')}</td>
      <td>${m.has_limit ? `${m.limit_min ?? '–'} … ${m.limit_max ?? '–'}<br><small>${esc(m.limit_source || '')}</small>` : '<small>kein freigegebener Wert</small>'}</td><td>${esc(m.by_name || '')}<br><small>${fmtTime(m.completed_at)}</small></td></tr>`).join('') || '<tr><td colspan="4">Keine</td></tr>'}</tbody></table></div>
    <h2>Temperaturen Kontrolllisten</h2><ul class="plain">${o.temperatures.map((t) => `<li>${esc(t.due_date)} · ${esc(t.list)} · ${t.temperature} °C${t.temp_alarm ? ' <span class="badge change">Alarm</span>' : ''}</li>`).join('') || '<li>Keine</li>'}</ul>
    <h2>Entscheidungen</h2><ul class="plain">${all.filter((h) => h.status !== 'blocked').map((h) => `<li>${esc(h.item_name)} · ${h.status === 'released' ? 'freigegeben' : 'entsorgt'} · ${esc(h.correction || '')} · ${esc(h.decided_name || '')} ${fmtTime(h.decided_at)}</li>`).join('') || '<li>Keine</li>'}</ul>`;
}
const AREA_DE = { hygiene: 'Hygiene', product: 'Produktqualität', cleaning: 'Reinigung', service: 'Kundenservice', organisation: 'Organisation', vehicles: 'Fahrzeuge' };
async function mInspect() {
  const [list, items] = await Promise.all([get(`/api/inspections?branch=${S.branch}`), get(`/api/inspection/items?branch=${S.branch}`)]);
  return `<h1>${icon('shield')} Interne Inspektion</h1><p class="note">0–100 Punkte, gewichtet (${Object.entries(items.weights).map(([k, v]) => `${AREA_DE[k]} ${v}`).join(', ')}); nicht zutreffende Bereiche werden herausgerechnet. Kritische Mängel gelten unabhängig vom Score und gehen an den Betreiber. Jeder Mangel wird zur Störung mit Frist und Nachkontrolle.</p>
    <form data-submit="insp-new" class="row"><button class="primary">${icon('add')} Neue Inspektion</button></form>
    <div class="tbl-wrap"><table class="tbl"><thead><tr><th>Datum</th><th>Score</th><th>Kritisch</th><th>Offene Mängel</th><th></th></tr></thead><tbody>${list.map((i) => `<tr><td><a href="#/manage/inspection/${i.id}">${fmtTime(i.finished_at || i.started_at)}</a>${i.followup_of ? '<br><small>Nachkontrolle</small>' : ''}</td>
      <td>${i.status === 'done' ? `<b>${i.score ?? '–'}</b>` : 'Entwurf'}</td><td class="${i.critical_fails ? 'bad-text' : ''}">${i.critical_fails ?? ''}</td><td>${i.open_items}</td>
      <td>${i.status === 'done' && i.open_items ? `<form data-submit="insp-new" data-follow="${i.id}"><button class="secondary small">Nachkontrolle</button></form>` : ''}</td></tr>`).join('') || '<tr><td colspan="5">Noch keine.</td></tr>'}</tbody></table></div>`;
}
async function mInspection(id) {
  const [i, staff] = await Promise.all([get(`/api/inspections/${id}`), get(`/api/staff?branch=${S.branch}`).catch(() => [])]);
  const done = i.status === 'done';
  const byArea = {};
  i.items.forEach((it) => (byArea[it.area] ||= []).push(it));
  return `<a class="back-link" href="#/manage/inspect">${icon('back')} Inspektion</a><h1>${icon('shield')} ${i.followup_of ? 'Nachkontrolle' : 'Inspektion'} ${done ? `· Score ${i.score ?? '–'}` : ''}</h1>
    ${done && i.area_scores ? `<div class="stats">${Object.entries(i.area_scores).map(([k, v]) => `<article class="stat"><small>${AREA_DE[k]}</small><b>${v}</b></article>`).join('')}<article class="stat ${i.critical_fails ? 'bad' : ''}"><small>Kritisch</small><b>${i.critical_fails}</b></article></div>` : ''}
    <form data-submit="insp-save" data-id="${i.id}" class="form">${Object.entries(byArea).map(([a, arr]) => `<h2>${AREA_DE[a]}</h2>${arr.map((it) => `<fieldset class="yn card" data-item="${it.id}"><legend>${esc(it.text)}${it.critical ? ' <span class="badge change">kritisch</span>' : ''}</legend>
      <div class="yn-opts">${[['ok', 'in Ordnung'], ['fail', 'Mangel'], ['na', 'entfällt']].map(([v, l]) => `<label class="option"><input type="radio" name="r${it.id}" value="${v}" ${it.answer?.result === v ? 'checked' : ''} ${done ? 'disabled' : ''}><span>${l}</span></label>`).join('')}</div>
      <input name="n${it.id}" maxlength="300" placeholder="Mangel beschreiben" value="${esc(it.answer?.note || '')}" ${done ? 'disabled' : ''}></fieldset>`).join('')}`).join('')}
      ${done ? '' : `<div class="grid2"><label>Frist für Nacharbeit<input type="date" name="due_date"></label><label>Verantwortlich<select name="assigned_to"><option value="">–</option>${staff.filter((x) => x.active).map((x) => `<option value="${x.id}">${esc(x.display_name)}</option>`).join('')}</select></label></div>
      <div class="row"><button class="secondary" name="act" value="save">Zwischenspeichern</button><button class="primary" name="act" value="finish">Abschließen</button></div>`}</form>`;
}
async function mPestCtl() {
  const [pts, log] = await Promise.all([get(`/api/pest/points?branch=${S.branch}`), get(`/api/pest/log?branch=${S.branch}`)]);
  const PR = { ok: 'in Ordnung', activity: 'Befall/Spuren', damaged: 'beschädigt', missing: 'fehlt' };
  return `<h1>${icon('bug')} Schädlingskontrolle</h1><p class="note">Kontrollstellen nach dem Plan der Fachfirma anlegen. Befall löst sofort einen kritischen Alarm aus. Keine eigenen Bekämpfungsmittel – Maßnahmen durch die Fachfirma.</p>
    <h2>Kontrollstellen</h2><ul class="plain">${pts.map((p) => `<li><b>${esc(p.code)}</b> · ${esc(p.location)} · ${p.last_result ? `${PR[p.last_result]} (${fmtTime(p.last_at)})` : 'noch nicht geprüft'}</li>`).join('') || '<li>Keine</li>'}</ul>
    <form data-submit="pest-point-new" class="card form grid2"><label>Nummer<input name="code" required maxlength="20"></label><label>Ort<input name="location" required maxlength="120"></label>
      <label>Art<select name="kind"><option value="bait">Köderstation</option><option value="trap">Falle</option><option value="monitor">Monitoring</option><option value="uv">UV-Gerät</option><option value="other">Sonstiges</option></select></label><button class="secondary">Kontrollstelle anlegen</button></form>
    <form data-submit="pest-action" class="card form"><h3>Maßnahme / Besuch Fachfirma</h3><div class="grid2"><label>Art<select name="kind"><option value="provider_visit">Besuch Fachfirma</option><option value="measure">Maßnahme</option></select></label>
      <label>Fachfirma<input name="provider" maxlength="120"></label><label>Was wurde gemacht?<input name="description" required maxlength="500"></label><label>Datum<input type="date" name="done_on"></label></div>${photoField('evidence', 'Bericht / Foto')}<button class="primary">Speichern</button></form>
    <h2>Verlauf</h2><ul class="plain">${log.actions.map((a) => `<li>${esc(a.done_on)} · <b>${a.kind === 'provider_visit' ? 'Fachfirma' : 'Maßnahme'}</b> · ${esc(a.description)}${a.provider ? ` · ${esc(a.provider)}` : ''}${a.media_id ? ` · <a href="/api/media/${a.media_id}" target="_blank" rel="noopener">Nachweis</a>` : ''}</li>`).join('')}
      ${log.checks.map((c) => `<li>${fmtTime(c.created_at)} · ${esc(c.code)} ${esc(c.location)} · ${PR[c.result]} · ${esc(c.by_name)}${c.media_id ? ` · <a href="/api/media/${c.media_id}" target="_blank" rel="noopener">Foto</a>` : ''}</li>`).join('') || ''}</ul>`;
}
async function mStandards() {
  const list = await get('/api/quality/standards');
  const CAT = { chicken: 'Chicken', fries: 'Pommes', burger: 'Burger', wrap: 'Wrap', sauce: 'Sauce', drink: 'Getränk', packaging: 'Verpackung', other: 'Sonstiges' };
  return `<h1>${icon('star')} Sollvorgaben Produkte</h1><p class="note">Nur freigegebene Vorgaben mit Original-Sollbild werden geprüft. Portionen, Kerntemperaturen und Warmhaltezeiten nur aus freigegebener Rezeptur/HACCP-Plan mit Quelle. Jede Änderung setzt auf Entwurf zurück.</p>
    ${list.map((x) => `<form data-submit="std-edit" data-id="${x.id}" class="card form"><h3>${esc(x.name)} <small>${CAT[x.category]}</small> <span class="badge ${x.status === 'approved' ? 'ok' : 'warn'}">${x.status === 'approved' ? 'freigegeben' : 'Entwurf'}</span></h3>
      ${x.image_media_id ? `<img class="mini" src="/api/media/${x.image_media_id}" alt="">` : '<p class="bad-text">Sollbild fehlt</p>'}${photoField('sop-std', 'Sollbild (Original)')}
      <label>Portion (laut Rezeptur)<input name="portion" value="${esc(x.portion || '')}"></label><label>Kriterien<textarea name="criteria" rows="2">${esc(x.criteria || '')}</textarea></label><label>Quelle<input name="source" value="${esc(x.source || '')}"></label>
      <div class="row"><button class="secondary">Speichern</button>${x.status !== 'approved' ? `<button type="button" class="primary" data-action="std-approve" data-id="${x.id}">Freigeben</button>` : ''}</div></form>`).join('') || '<p>Noch keine Sollvorgaben.</p>'}
    <form data-submit="std-new" class="card form"><h3>Neue Sollvorgabe</h3><div class="grid2"><label>Produkt<input name="name" required maxlength="80"></label><label>Art<select name="category">${Object.entries(CAT).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
      <label>Portion<input name="portion" maxlength="200"></label><label>Quelle<input name="source" maxlength="300"></label></div><label>Kriterien (Panade, Farbe, Frische, Verpackung …)<textarea name="criteria" rows="2" maxlength="1000"></textarea></label><button class="primary">Anlegen</button></form>`;
}
const KIND_DE = { fryer: 'Fritteuse', cooling: 'Kühlung', freezer: 'Tiefkühlung', hood: 'Abzugshaube', ventilation: 'Lüftung', oven: 'Ofen', grill: 'Grill', dishwasher: 'Spülmaschine', ice: 'Eismaschine', coffee: 'Kaffeemaschine', other: 'Sonstiges' };
async function mDevices() {
  const list = await get(`/api/devices?branch=${S.branch}`);
  return `<h1>${icon('settings')} Wartung & Geräte</h1><p class="note">Defekte melden alle Mitarbeiter mit Foto. Sicherheitsmangel sperrt das Gerät sofort. Prüfpläne legst du an; für Abzugshauben werden die Prüfungen aus BGN ASI 2.15 vorgeschlagen.</p>
    ${list.map((d) => `<a class="card device-row ${d.blocked ? 'blocked' : ''}" href="#/manage/device/${d.id}"><b>${esc(d.name)}</b> <small>${KIND_DE[d.kind]} · ${esc(d.serial || 'ohne Seriennr.')}</small>
      ${d.blocked ? `<span class="badge change">gesperrt</span>` : ''}${d.plans.filter((p) => p.overdue).length ? `<span class="badge warn">${d.plans.filter((p) => p.overdue).length} Prüfung fällig</span>` : ''}${d.next_service_on ? `<small>Termin ${esc(d.next_service_on)}</small>` : ''}</a>`).join('') || '<p>Noch keine Geräte.</p>'}
    <form data-submit="device-new" class="card form"><h3>Gerät hinzufügen</h3><div class="grid2"><label>Bezeichnung<input name="name" required maxlength="80"></label>
      <label>Art<select name="kind">${Object.entries(KIND_DE).map(([k, v]) => `<option value="${k}">${v}</option>`).join('')}</select></label>
      <label>Hersteller<input name="manufacturer" maxlength="80"></label><label>Modell<input name="model" maxlength="80"></label><label>Seriennummer<input name="serial" maxlength="80"></label>
      <label>Standort<input name="location" maxlength="80"></label><label>Dienstleister<input name="provider" maxlength="120"></label></div><button class="primary">Hinzufügen</button></form>`;
}
async function mDevice(id) {
  const d = await get(`/api/devices/${id}`);
  const T = { defect: 'Defekt', service: 'Wartung', repair: 'Reparatur', inspection: 'Prüfung', unblock: 'Freigabe' };
  return `<a class="back-link" href="#/manage/devices">${icon('back')} Wartung & Geräte</a><h1>${icon('settings')} ${esc(d.name)}</h1>
    ${d.blocked ? `<form data-submit="device-unblock" data-id="${d.id}" class="card form alert-row"><b>${icon('warn')} Gesperrt: ${esc(d.blocked_reason || '')}</b><small>${fmtTime(d.blocked_at)}</small>
      <label>Wie wurde der Mangel behoben?<input name="note" required maxlength="300"></label><button class="primary">Wieder freigeben</button></form>` : ''}
    <div class="stats"><article class="stat"><small>Kosten gesamt</small><b>${eur(d.cost_cents)}</b></article><article class="stat"><small>Einträge</small><b>${d.events.length}</b></article></div>
    <h2>Prüfpläne</h2><ul class="plain">${d.plans.map((p) => `<li><b>${esc(p.title)}</b> · alle ${p.interval_months} Monat(e)${p.specialist ? ' · Fachpersonal' : ''} · ${p.last_done_on ? `zuletzt ${esc(p.last_done_on)}, fällig ${esc(p.due_on)}` : '<span class="bad-text">noch nie erfasst</span>'}${p.source ? `<br><small>Quelle: ${esc(p.source)}</small>` : ''}</li>`).join('') || '<li>Keine.</li>'}</ul>
    <form data-submit="device-service" data-id="${d.id}" class="card form"><h3>Wartung / Reparatur / Prüfung erfassen</h3><div class="grid2">
      <label>Art<select name="type"><option value="inspection">Prüfung</option><option value="service">Wartung</option><option value="repair">Reparatur</option></select></label>
      <label>Prüfplan (optional)<select name="plan_id"><option value="">–</option>${d.plans.map((p) => `<option value="${p.id}">${esc(p.title)}</option>`).join('')}</select></label>
      <label>Was wurde gemacht?<input name="description" required maxlength="500"></label><label>Dienstleister<input name="provider" maxlength="120" value="${esc(d.provider || '')}"></label>
      <label>Kosten € (optional)<input name="cost" inputmode="decimal"></label><label>Datum<input type="date" name="done_on"></label></div>${photoField('evidence', tr('take_photo'))}<button class="primary">Speichern</button></form>
    <h2>Historie</h2><ul class="plain">${d.events.map((e) => `<li>${fmtTime(e.created_at)} · <b>${T[e.type]}</b>${e.safety ? ' <span class="badge change">Sicherheit</span>' : ''} · ${esc(e.description)} · ${esc(e.by_name)}${e.provider ? ` · ${esc(e.provider)}` : ''}${e.cost_cents != null ? ` · ${eur(e.cost_cents)}` : ''}${e.media_id ? ` · <a href="/api/media/${e.media_id}" target="_blank" rel="noopener">Foto</a>` : ''}</li>`).join('') || '<li>Keine Einträge.</li>'}</ul>
    <form data-submit="device-edit" data-id="${d.id}" class="card form"><h3>Stammdaten</h3><div class="grid2"><label>Bezeichnung<input name="name" value="${esc(d.name)}"></label><label>Hersteller<input name="manufacturer" value="${esc(d.manufacturer || '')}"></label>
      <label>Modell<input name="model" value="${esc(d.model || '')}"></label><label>Seriennummer<input name="serial" value="${esc(d.serial || '')}"></label><label>Standort<input name="location" value="${esc(d.location || '')}"></label>
      <label>Dienstleister<input name="provider" value="${esc(d.provider || '')}"></label><label>Nächster Wartungstermin<input type="date" name="next_service_on" value="${esc(d.next_service_on || '')}"></label></div><button class="secondary">Speichern</button></form>
    <form data-submit="device-plan" data-id="${d.id}" class="card form"><h3>Prüfplan hinzufügen</h3><div class="grid2"><label>Was prüfen?<input name="title" required maxlength="120"></label><label>Alle … Monate<input type="number" name="interval_months" min="1" max="60" required></label>
      <label>Quelle (Hersteller/Plan)<input name="source" maxlength="300"></label><label class="check"><input type="checkbox" name="specialist"> nur Fachpersonal</label></div><button class="secondary">Hinzufügen</button></form>`;
}
async function mPrices() {
  const list = await get(`/api/prices?branch=${S.branch}`);
  return `<h1>${icon('box')} Einkaufspreise</h1><p class="note">Nur für die Bewertung von Warenverlust. Preis je Einheit des Artikels, gültig ab Datum. Mitarbeiter sehen keine Preise. Ohne Preis bleibt der Wert unbekannt.</p>
    ${list.map((i) => `<form data-submit="price" data-id="${i.id}" class="card form price-row"><b>${esc(i.name)}</b><small>${esc(i.category)} · je ${esc(i.unit)} · aktuell ${eur(i.price_cents)}</small>
      <div class="grid2"><label>Preis €<input name="price" inputmode="decimal" required value="${i.price_cents != null ? (i.price_cents / 100).toFixed(2).replace('.', ',') : ''}"></label><label>gültig ab<input type="date" name="valid_from"></label></div><button class="secondary small">Speichern</button></form>`).join('')}`;
}

async function mOps() {
  const d = await get('/api/ops/overview');
  const k = (label, v, bad) => `<article class="stat ${v && bad ? 'bad' : ''}"><small>${label}</small><b>${v}</b></article>`;
  const rows = [...d.branches].sort((a, b) => (a.branch.company || '').localeCompare(b.branch.company || '', 'de') || a.branch.name.localeCompare(b.branch.name, 'de')), several = new Set(rows.map((b) => b.branch.company)).size > 1; let co;
  return `<h1>${icon('dash')} Betreiber-Übersicht · ${esc(d.date)}</h1><p class="note">Alle Filialen im Vergleich. Rot = braucht Aufmerksamkeit.</p>
    ${rows.map((b) => `${several && b.branch.company !== co ? `<h2 class="ops-company">${esc((co = b.branch.company) || 'Ohne Gesellschaft')}</h2>` : ''}<section class="card ops-branch"><h2>${esc(b.branch.name)}</h2>
      <div class="stats">${k('Aufgaben heute', `${b.tasks_done}/${b.tasks}`, 0)}${k('Überfällig', b.tasks_overdue, 1)}${k('Kontrollen verpasst', b.controls_missed, 1)}
        ${k('Störungen offen', b.problems_open, 0)}${k('davon überfällig', b.problems_overdue, 1)}${k('kritisch', b.problems_critical, 1)}
        ${k('Bestandsalarme', b.stock_alerts, 1)}${k('Gesperrt (Fahrzeug/Gerät)', b.vehicles_blocked + b.fryers_blocked, 1)}${k('Nachschulung', b.retrainings_open, 0)}</div>
      <p class="note">Bericht gestern: ${b.report_yesterday ? `Version ${b.report_yesterday.version}` : 'noch keiner'}</p>
      <div class="row"><a class="secondary" href="#/manage/dashboard" data-action="switch-branch" data-id="${b.branch.id}">Details</a><a class="secondary" href="#/manage/dayreport" data-action="switch-branch" data-id="${b.branch.id}">Tagesbericht</a><a class="secondary" href="#/manage/problems" data-action="switch-branch" data-id="${b.branch.id}">Störungen</a></div></section>`).join('')}`;
}

async function mDayReport(arg) {
  const date = arg || new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Berlin' }).format(new Date());
  const r = await get(`/api/reports/daily?${qs({ branch: S.branch, date })}`);
  const rep = r.report;
  const SH = { open: 'Öffnung', run: 'Betrieb', close: 'Schließung' };
  const t = (x) => `<li class="rep-task ${x.late ? 'late' : ''} st-${x.status}"><div><b>${esc(x.title)}</b> <small>${SH[x.shift]}</small></div>
      <div class="rep-meta"><span class="badge ${x.done ? 'ok' : 'warn'}">${esc(STATUS_DE[x.status] || x.status)}</span>${x.rework ? ' <span class="badge change">Nacharbeit</span>' : ''}${x.late ? ' <span class="badge change">verspätet</span>' : ''}${x.photo_missing ? ' <span class="badge change">Foto fehlt</span>' : ''}</div>
      <small>Soll: ${x.due_at ? fmtTime(x.due_at) : '–'} · Erledigt: ${x.completed_at ? fmtTime(x.completed_at) : '–'} · Fotos: ${x.photos}${x.measured_value != null ? ` · Wert ${x.measured_value} ${esc(x.unit || '')}` : ''}${x.approved_by ? ` · Freigabe ${esc(x.approved_by)} ${fmtTime(x.approved_at)}` : ''}</small></li>`;
  const prev = new Date(date + 'T12:00:00Z'); prev.setUTCDate(prev.getUTCDate() - 1);
  const next = new Date(date + 'T12:00:00Z'); next.setUTCDate(next.getUTCDate() + 1);
  return `<h1>${icon('report')} Tagesbericht ${esc(rep.branch.name)} · ${esc(date)}</h1>
    <div class="row"><a class="secondary" href="#/manage/dayreport/${prev.toISOString().slice(0, 10)}">${icon('back')} Vortag</a><a class="secondary" href="#/manage/dayreport/${next.toISOString().slice(0, 10)}">Folgetag</a>
      <a class="secondary" href="/api/reports/daily.csv?${qs({ branch: S.branch, date })}" download>${icon('box')} Excel (CSV)</a><button class="secondary" data-action="print">PDF / Drucken</button></div>
    <p class="banner ${r.final ? 'ok' : ''}">${r.final ? `Abgeschlossen · Version ${r.version} · erstellt ${fmtTime(r.generated_at)}` : 'Vorläufig – der Tag ist noch nicht abgeschlossen'}</p>
    ${r.versions.length > 1 ? `<p class="note">Versionen: ${r.versions.map((v) => `<a href="#/manage/dayreport/${date}" data-action="noop">v${v.version}</a> ${fmtTime(v.generated_at)}${v.reason ? ` (${esc(v.reason)}, ${esc(v.by_name || '')})` : ''}`).join(' · ')}</p>` : ''}
    <div class="stats"><article class="stat"><small>Erledigt</small><b>${rep.totals.done}/${rep.totals.tasks}</b></article><article class="stat ${rep.totals.late ? 'bad' : ''}"><small>Verspätet</small><b>${rep.totals.late}</b></article>
      <article class="stat ${rep.totals.rework ? 'bad' : ''}"><small>Nacharbeit</small><b>${rep.totals.rework}</b></article><article class="stat ${rep.totals.photo_missing ? 'bad' : ''}"><small>Foto fehlt</small><b>${rep.totals.photo_missing}</b></article>
      <article class="stat ${rep.totals.controls_missed ? 'bad' : ''}"><small>Kontrollen verpasst</small><b>${rep.totals.controls_missed}</b></article></div>
    ${rep.people.map((p) => `<details class="card person" ${rep.people.length <= 3 ? 'open' : ''}><summary><b>${esc(p.name)}</b> · ${p.done}/${p.assigned} erledigt${p.open ? ` · ${p.open} offen` : ''}${p.late ? ` · <span class="bad-text">${p.late} verspätet</span>` : ''}${p.rework ? ` · ${p.rework} Nacharbeit` : ''}</summary>
      <ul class="plain rep-list">${p.tasks.map(t).join('')}</ul></details>`).join('') || '<p>Keine Aufgaben mit Namen.</p>'}
    ${rep.unassigned_open.length ? `<h2>Offen und niemandem zugewiesen (${rep.unassigned_open.length})</h2><ul class="plain">${rep.unassigned_open.map((x) => `<li>${esc(x.title)} · ${SH[x.shift]}</li>`).join('')}</ul>` : ''}
    ${rep.controls_missed.length ? `<h2>Fehlende Kontrollen</h2><ul class="plain">${rep.controls_missed.map((c) => `<li>${esc(c.list)} · ${esc(c.due_time)} · ${esc(c.assigned || 'nicht zugewiesen')}</li>`).join('')}</ul>` : ''}
    <h2>Freigabe der Schichten</h2><ul class="plain">${rep.approvals.map((a) => `<li>${SH[a.shift]}: ${a.by ? `${esc(a.by)} · ${fmtTime(a.at)}` : '<span class="bad-text">nicht freigegeben</span>'}</li>`).join('')}</ul>
    ${rep.problems.length ? `<h2>Störungen des Tages</h2><ul class="plain">${rep.problems.map((x) => `<li>${esc(PCAT_DE[x.category] || '')} ${esc(x.description)} · ${PRIO_DE[x.priority] || ''}</li>`).join('')}</ul>` : ''}
    ${rep.retraining.length ? `<h2>Nachschulungen</h2><ul class="plain">${rep.retraining.map((x) => `<li>${esc(x.name)} · ${esc(x.reason)}</li>`).join('')}</ul>` : ''}
    <form data-submit="report-correct" data-date="${date}" class="card form no-print"><h3>Korrektur (neue Version)</h3><label>Grund<input name="reason" required minlength="3"></label><button class="secondary">Neue Version erzeugen</button></form>
    <form data-submit="report-settings" class="card form no-print"><h3>Einstellungen</h3><p class="note">Tagesabschluss = Filialschluss (Uhrzeiten vor 06:00 zählen zum Folgetag). Sollzeiten je Schicht optional – ohne Sollzeit wird nichts als verspätet markiert. Keine Arbeitszeiterfassung.</p>
      <div class="grid2"><label>Tagesabschluss<input type="time" name="day_close_time" value="${esc(rep.settings.day_close_time)}"></label>
      <label>Soll Öffnung<input type="time" name="due_open" value="${esc(rep.settings.due.open || '')}"></label><label>Soll Betrieb<input type="time" name="due_run" value="${esc(rep.settings.due.run || '')}"></label><label>Soll Schließung<input type="time" name="due_close" value="${esc(rep.settings.due.close || '')}"></label>
      <label>Aufbewahrung in Tagen (leer = unbegrenzt)<input type="number" min="30" max="3650" name="retention_days" value="${rep.settings.retention_days ?? ''}"></label></div><button class="primary">Speichern</button></form>`;
}

async function mRetrain() {
  const [list, areas] = await Promise.all([get(`/api/retrainings?branch=${S.branch}`), get(`/api/train?branch=${S.branch}&lang=de`)]);
  const mods = areas.flatMap((a) => (a.levels || a.modules || []).map((m) => ({ id: m.id ?? m.module_id, label: `${a.title?.de || a.title} – Stufe ${m.level}` }))).filter((m) => m.id);
  const ST = { proposed: ['warn', 'Vorschlag'], open: ['warn', 'angeordnet'], done: ['ok', 'erledigt'], dismissed: ['', 'verworfen'] };
  return `<h1>${icon('school')} Nachschulung</h1><p class="note">Bei wiederkehrender dokumentierter Nacharbeit schlägt die App eine Nachschulung vor. Die Leitung prüft und ordnet an. Bei Sicherheitsmängeln ist zusätzlich die praktische Freigabe nötig.</p>
    ${list.map((r) => `<section class="card"><p><span class="badge ${ST[r.status][0]}">${ST[r.status][1]}</span> ${r.safety ? '<span class="badge change">Sicherheit</span>' : ''} <b>${esc(r.name)}</b> <small>${fmtTime(r.created_at)}</small></p>
      <p>${esc(r.reason)}</p>${r.area_title ? `<p class="note">${esc(r.area_title.de)} – Stufe ${r.level}</p>` : ''}
      ${r.status === 'proposed' ? `<form data-submit="retrain-review" data-id="${r.id}" class="form"><label>Schulungsstufe<select name="module_id">${mods.map((m) => `<option value="${m.id}">${esc(m.label)}</option>`).join('')}</select></label>
        <label>Notiz<input name="note"></label><div class="row">${r.safety ? '' : '<button class="secondary" name="act" value="no">Verwerfen</button>'}<button class="primary" name="act" value="yes">Anordnen</button></div></form>` : ''}</section>`).join('') || '<p>Keine Nachschulungen.</p>'}`;
}

async function mReport(arg) {
  const [shift, date] = (arg || '').split('/');
  const sh = ['open', 'run', 'close'].includes(shift) ? shift : 'open';
  const r = await get(`/api/reports/shift?${qs({ branch: S.branch, shift: sh, date })}`);
  return `<h1>${icon('report')} Schichtbericht ${esc(r.branch)} · ${esc(r.date)}</h1>
    <div class="segs">${['open', 'run', 'close'].map((s) => `<a class="seg ${s === sh ? 'on' : ''}" href="#/manage/report/${s}/${r.date}">${SHIFT_DE[s]}</a>`).join('')}</div>
    <div class="stats"><article class="stat"><small>Erledigt</small><b>${r.counts.done}/${r.counts.total}</b></article><article class="stat ${r.counts.open ? 'bad' : ''}"><small>Offen</small><b>${r.counts.open}</b></article>
      <article class="stat ${r.counts.problems ? 'bad' : ''}"><small>Probleme</small><b>${r.counts.problems}</b></article><article class="stat"><small>Fotos</small><b>${r.counts.photos}</b></article></div>
    <table class="tbl"><thead><tr><th>Aufgabe</th><th>Status</th><th>Wer / Wann</th><th>Nachweis</th></tr></thead><tbody>
    ${r.tasks.map((x) => `<tr class="st-${x.status}"><td>${icon(x.icon)} ${esc(x.title)}</td><td>${esc(STATUS_DE[x.status] || x.status)}</td><td>${esc(x.completed_by || '–')}<br><small>${fmtTime(x.completed_at)}</small></td>
      <td>${x.measured_value != null ? `${x.measured_value} ${esc(x.measure_unit)}<br>` : ''}${x.photos.map((m) => `<a href="/api/media/${m}" target="_blank" rel="noopener"><img class="mini" src="/api/media/${m}" alt="Nachweisfoto" loading="lazy"></a>`).join('')}</td></tr>`).join('')}</tbody></table>
    ${r.problems.length ? `<h2>Probleme</h2><ul class="plain">${r.problems.map((p) => `<li>${esc({ open: 'offen', rework: 'Nacharbeit', resolved: 'erledigt' }[p.status] || p.status)} · ${esc(p.description)}</li>`).join('')}</ul>` : ''}
    <h2>Öl</h2><ul class="plain">${r.oil.map((o) => `<li>${esc(o.name)}: ${o.last_tpm ?? '–'} % · ${esc(o.state)}</li>`).join('')}</ul>
    ${r.approval ? `<p class="banner ok">${icon('check')} Freigegeben von ${esc(r.approval.display_name)} am ${fmtTime(r.approval.approved_at)}${r.approval.note ? ' – ' + esc(r.approval.note) : ''}</p>`
      : `<form data-submit="approve-shift" data-shift="${sh}" data-date="${r.date}" class="form"><label>Begründung (nötig, wenn noch etwas offen ist)<input name="note"></label><button class="primary">${icon('check')} Schicht freigeben</button></form>`}
    <button class="secondary" data-action="print">Drucken / PDF</button>`;
}

async function mTemplates() {
  const [list, st, col, prods] = await Promise.all([get(`/api/templates?branch=${S.branch}`), get(`/api/stations?branch=${S.branch}`), get(`/api/cleaning/colors?branch=${S.branch}`), get(`/api/cleaning-products?branch=${S.branch}`).catch(() => [])]);
  const ZDE = { raw_poultry: 'Rohgeflügel', food_contact: 'Lebensmittelkontakt', general: 'Allgemeine Flächen', wc: 'WC' };
  const CDE = { red: 'Rot', green: 'Grün', blue: 'Blau', yellow: 'Gelb', white: 'Weiß', black: 'Schwarz', purple: 'Lila', orange: 'Orange', grey: 'Grau', brown: 'Braun' };
  const zoneSel = (tp) => `<select class="small-select" data-change="tpl-zone" data-id="${tp.id}" aria-label="Farbzone"><option value="">Zone –</option>${col.zones.map((z) => `<option value="${z}" ${tp.zone === z ? 'selected' : ''}>${ZDE[z]}</option>`).join('')}</select>`;
  const prodSel = (tp) => `<select class="small-select" data-change="tpl-product" data-id="${tp.id}" aria-label="Reinigungsmittel"><option value="">Mittel –</option>${prods.map((p) => `<option value="${p.id}" ${tp.cleaning_product_id === p.id ? 'selected' : ''}>${esc(p.name)}${p.status === 'approved' ? '' : ' (Entwurf)'}</option>`).join('')}</select>`;
  const colorForm = `<form data-submit="zone-colors" class="card form"><h2>${icon('spray')} Farben der Reinigungs-Utensilien</h2>
    <p class="note">Getrennte Utensilien je Zone, getrennt lagern und trocknen. Die Farben legst du fest – die App gibt keine vor. Jede Zone eine eigene Farbe.</p>
    <div class="grid2">${col.zones.map((z) => `<label>${ZDE[z]}<select name="${z}"><option value="">– noch nicht festgelegt –</option>${col.colors.map((c) => `<option value="${c}" ${col.scheme[z] === c ? 'selected' : ''}>${CDE[c]}</option>`).join('')}</select></label>`).join('')}</div>
    <button class="primary">Speichern</button></form>`;
  const stationSel = (tp) => `<select class="small-select" data-change="tpl-station" data-id="${tp.id}" aria-label="Station"><option value="">Allgemein</option>${st.stations.map((x) => `<option value="${x.id}" ${x.id === tp.station_id ? 'selected' : ''}>${esc(x.name)}</option>`).join('')}</select>`;
  const byShift = { open: [], run: [], close: [] };
  list.forEach((tp) => byShift[tp.shift].push(tp));
  return `<h1>${icon('list')} Aufgaben-Vorlagen</h1><p class="note">Reihenfolge, Foto-Pflicht und Wochentage gelten nur für diese Filiale. Grenzwerte nur mit Quelle (HACCP-Plan/Herstellerangabe). Reinigung: Zone und freigegebenes Mittel je Aufgabe wählen – Dosierung & Co. kommen nur aus dem freigegebenen Mittel.</p>${colorForm}
    ${Object.entries(byShift).map(([s, arr]) => `<h2>${SHIFT_DE[s]}</h2><ul class="tpl-list">${arr.map((tp) => `<li class="${tp.active ? '' : 'inactive'}">
      <span>${icon(tp.icon)} <b>${esc(tp.title.de)}</b> <small class="badge">${esc(tp.station_name || 'Allgemein')}</small> <small>${esc(tp.frequency)}${tp.frequency !== 'monthly' ? ' · Tage ' + esc(tp.weekdays) : ' · Tag ' + tp.month_day}${tp.measure_unit ? ' · Messwert ' + esc(tp.measure_unit) + (tp.limit_min != null || tp.limit_max != null ? ` (${tp.limit_min ?? '–'}…${tp.limit_max ?? '–'})` : ' (kein Grenzwert)') : ''}</small></span>
      <span class="tpl-actions">
        <a class="small primary" href="#/manage/tpl/${tp.id}">${icon('edit')} Bearbeiten</a>
        ${tp.sop_id ? `<small class="badge ok">${icon('book')} Anleitung</small>` : '<small class="badge warn">ohne Anleitung</small>'}${tp.train_module_id ? `<small class="badge ok">${icon('school')} Schulung</small>` : ''}
        <button class="small" data-action="tpl-move" data-id="${tp.id}" data-dir="up" aria-label="nach oben">${icon('up')}</button>
        <button class="small" data-action="tpl-move" data-id="${tp.id}" data-dir="down" aria-label="nach unten">${icon('down')}</button>
        <button class="small ${tp.requires_photo ? 'on' : ''}" data-action="tpl-photo" data-id="${tp.id}" data-val="${tp.requires_photo ? 0 : 1}">${icon('camera')} ${tp.requires_photo ? 'Pflicht' : 'optional'}</button>
        <button class="small" data-action="tpl-active" data-id="${tp.id}" data-val="${tp.active ? 0 : 1}">${tp.active ? 'aktiv' : 'aus'}</button>
        <button class="small ${tp.role === 'shift_lead' ? 'on' : ''}" data-action="tpl-role" data-id="${tp.id}" data-val="${tp.role === 'shift_lead' ? 'all' : 'shift_lead'}">${tp.role === 'shift_lead' ? 'Schichtführer' : 'alle'}</button>
        ${stationSel(tp)}
        ${tp.category === 'cleaning' ? `${zoneSel(tp)}${prodSel(tp)}` : ''}
        ${tp.interval_days ? `<small class="badge">alle ${tp.interval_days} Tage</small>` : ''}
      </span></li>`).join('')}</ul>`).join('')}
    <h2>Neue Aufgabe</h2><form data-submit="tpl-new" class="form"><div class="grid2">
      <label>Schicht<select name="shift"><option value="open">Öffnung</option><option value="run">Betrieb</option><option value="close">Schließung</option></select></label>
      <label>Titel (kurz)<input name="title_de" required maxlength="120"></label><label>Hinweis (ein Satz)<input name="hint_de" maxlength="200"></label>
      <label>Station<select name="station_id"><option value="">Allgemein</option>${st.stations.map((x) => `<option value="${x.id}">${esc(x.name)}</option>`).join('')}</select></label>
      <label>Bereich<select name="category"><option value="routine">Routine</option><option value="cleaning">Reinigung</option><option value="maintenance">Wartung</option><option value="hygiene">Hygiene</option><option value="haccp">HACCP</option></select></label>
      <label>Intervall in Tagen ab letzter Erledigung (optional, z. B. Wartung)<input name="interval_days" type="number" min="1" max="365"></label>
      <label class="check"><input type="checkbox" name="requires_photo"> Foto Pflicht</label></div><button class="primary">${icon('add')} Anlegen</button></form>`;
}

// Aufgabe vollständig bearbeiten (Admin/Leitung): Texte DE/AR, Plan, Station, Anleitung, Schulung, Reinigung, Nachweis
const CAT_DE = { routine: 'Routine', hygiene: 'Hygiene', cleaning: 'Reinigung', haccp: 'HACCP', equipment: 'Geräte', goods: 'Ware', pest: 'Schädlinge', maintenance: 'Wartung', safety: 'Arbeitsschutz' };
const ZONE_DE = { raw_poultry: 'Rohgeflügel', food_contact: 'Lebensmittelkontakt', general: 'Allgemeine Flächen', wc: 'WC' };
async function mTpl(id) {
  const d = await get(`/api/templates/${Number(id)}`);
  const t = d.template;
  const opt = (v, label, cur) => `<option value="${esc(v)}" ${String(cur ?? '') === String(v) ? 'selected' : ''}>${esc(label)}</option>`;
  const days = ['Mo', 'Di', 'Mi', 'Do', 'Fr', 'Sa', 'So'];
  const icons = Object.keys(ICONS).filter((k) => !['light', 'lightOff', 'back', 'next', 'up', 'down', 'chev', 'logout', 'lang', 'history'].includes(k));
  return `<a class="back-link" href="#/manage/templates">${icon('back')} Aufgaben-Vorlagen</a>
    <h1>${icon(t.icon)} Aufgabe bearbeiten</h1>
    <form data-submit="tpl-edit" data-id="${t.id}" class="form">
      <section class="card form"><h2>${icon('lang')} Texte</h2><div class="grid2">
        <label>Titel Deutsch<input name="title_de" required maxlength="120" value="${esc(t.title.de || '')}"></label>
        <label lang="ar" dir="rtl">العنوان بالعربية<input name="title_ar" maxlength="120" value="${esc(t.title.ar || '')}"></label>
        <label>Hinweis Deutsch (ein Satz)<input name="hint_de" maxlength="200" value="${esc(t.hint.de || '')}"></label>
        <label lang="ar" dir="rtl">ملاحظة بالعربية<input name="hint_ar" maxlength="200" value="${esc(t.hint.ar || '')}"></label></div>
        <p class="note">Arabisch leer lassen, wenn noch nicht geprüft – dann sehen Mitarbeitende den deutschen Text.</p></section>
      <section class="card form"><h2>${icon('history')} Wann</h2><div class="grid2">
        <label>Schicht<select name="shift">${Object.entries(SHIFT_DE).map(([k, v]) => opt(k, v, t.shift)).join('')}</select></label>
        <label>Häufigkeit<select name="frequency">${opt('daily', 'täglich', t.frequency)}${opt('weekly', 'wöchentlich', t.frequency)}${opt('monthly', 'monatlich', t.frequency)}</select></label>
        <label>Monatstag (nur monatlich, 1–28)<input name="month_day" type="number" min="1" max="28" value="${t.month_day ?? ''}"></label>
        <label>Intervall in Tagen ab letzter Erledigung (optional)<input name="interval_days" type="number" min="1" max="365" value="${t.interval_days ?? ''}"></label></div>
        <fieldset class="days"><legend>Wochentage</legend>${days.map((x, i) => `<label class="check"><input type="checkbox" name="wd${i + 1}" ${t.weekdays.includes(String(i + 1)) ? 'checked' : ''}> ${x}</label>`).join('')}</fieldset></section>
      <section class="card form"><h2>${icon('store')} Wer und wo</h2><div class="grid2">
        <label>Station<select name="station_id">${opt('', 'Allgemein', t.station_id)}${d.stations.map((x) => opt(x.id, x.name, t.station_id)).join('')}</select></label>
        <label>Rolle<select name="role">${opt('all', 'alle', t.role)}${opt('shift_lead', 'nur Schichtführung', t.role)}</select></label>
        <label>Bereich<select name="category">${Object.entries(CAT_DE).map(([k, v]) => opt(k, v, t.category)).join('')}</select></label>
        <label>Symbol<select name="icon">${icons.map((k) => opt(k, k, t.icon)).join('')}</select></label></div></section>
      <section class="card form"><h2>${icon('book')} Anleitung und Schulung</h2>
        <p class="note">Die Aufgabe zeigt direkt die Anleitung (nur freigegebene Version) und die Schulungslektion.</p><div class="grid2">
        <label>Anleitung (SOP)<select name="sop_id">${opt('', '– keine –', t.sop_id)}${d.sops.map((x) => opt(x.id, `${x.title} (${x.code})${x.approved ? '' : ' – noch nicht freigegeben'}`, t.sop_id)).join('')}</select></label>
        <label>Schulungslektion<select name="train_module_id">${opt('', '– keine –', t.train_module_id)}${d.modules.map((x) => opt(x.id, x.label, t.train_module_id)).join('')}</select></label></div>
        <a class="small" href="#/manage/sops">${icon('edit')} Anleitungen bearbeiten</a></section>
      <section class="card form"><h2>${icon('spray')} Reinigung</h2><div class="grid2">
        <label>Farbzone der Utensilien<select name="zone">${opt('', '–', t.zone)}${d.zones.map((z) => opt(z, ZONE_DE[z] || z, t.zone)).join('')}</select></label>
        <label>Reinigungsmittel<select name="cleaning_product_id">${opt('', '–', t.cleaning_product_id)}${d.products.map((p) => opt(p.id, p.name + (p.status === 'approved' ? '' : ' (Entwurf)'), t.cleaning_product_id)).join('')}</select></label></div>
        <p class="note">Dosierung, Einwirkzeit und Schutzausrüstung kommen nur aus dem freigegebenen Mittel – nicht aus der Aufgabe.</p>
        <fieldset class="days"><legend>Material</legend>${d.materials.length ? d.materials.map((m) => `<label class="check"><input type="checkbox" name="mat${m.id}" ${t.material_ids.includes(m.id) ? 'checked' : ''}> ${esc(m.name)}${m.active ? '' : ' (aus)'}</label>`).join('') : '<span class="note">Noch kein Material angelegt</span>'}</fieldset>
        ${S.me.is_admin ? `<a class="small" href="#/manage/materials">${icon('edit')} Material pflegen</a>` : ''}</section>
      <section class="card form"><h2>${icon('camera')} Nachweis</h2><div class="grid2">
        <label class="check"><input type="checkbox" name="requires_photo" ${t.requires_photo ? 'checked' : ''}> Foto Pflicht</label>
        <label class="check"><input type="checkbox" name="active" ${t.active ? 'checked' : ''}> Aktiv</label>
        <label>Messwert-Einheit (z. B. °C, leer = kein Messwert)<input name="measure_unit" maxlength="12" value="${esc(t.measure_unit || '')}"></label>
        <label>Quelle der Grenzwerte (HACCP-Plan / Hersteller)<input name="limit_source" maxlength="200" value="${esc(t.limit_source || '')}"></label>
        <label>Grenzwert min<input name="limit_min" type="number" step="0.1" value="${t.limit_min ?? ''}"></label>
        <label>Grenzwert max<input name="limit_max" type="number" step="0.1" value="${t.limit_max ?? ''}"></label></div>
        <p class="note">Grenzwerte nur mit Quelle. Die App erfindet keine Werte.</p></section>
      <button class="primary block">${icon('check')} Speichern</button>
    </form>`;
}

const MAT_DE = { cloth: 'Tuch', brush: 'Bürste', bucket: 'Eimer', sponge: 'Schwamm', scraper: 'Schaber', gloves: 'Handschuhe', bottle: 'Sprühflasche', other: 'Sonstiges' };
const COL_DE = { red: 'Rot', green: 'Grün', blue: 'Blau', yellow: 'Gelb', white: 'Weiß', black: 'Schwarz', purple: 'Lila', orange: 'Orange', grey: 'Grau', brown: 'Braun' };
async function mMaterials() {
  if (!S.me.is_admin) return '<p class="note">Material pflegt der Betreiber.</p>';
  const list = await get('/api/materials');
  const opt = (v, l, cur) => `<option value="${esc(v)}" ${String(cur ?? '') === String(v) ? 'selected' : ''}>${esc(l)}</option>`;
  const form = (m = { name: {}, note: {}, active: 1 }, key = 'new') => `<form data-submit="material-save" data-id="${m.id || ''}" class="form"><div class="grid2">
      <label>Name Deutsch<input name="name_de" required maxlength="80" value="${esc(m.name.de || '')}"></label>
      <label lang="ar" dir="rtl">الاسم بالعربية<input name="name_ar" maxlength="80" value="${esc(m.name.ar || '')}"></label>
      <label>Art<select name="kind">${Object.entries(MAT_DE).map(([k, v]) => opt(k, v, m.kind)).join('')}</select></label>
      <label>Farbe<select name="color">${opt('', '–', m.color)}${Object.entries(COL_DE).map(([k, v]) => opt(k, v, m.color)).join('')}</select></label>
      <label>Zone<select name="zone">${opt('', '–', m.zone)}${Object.entries(ZONE_DE).map(([k, v]) => opt(k, v, m.zone)).join('')}</select></label>
      <label>Bezugsquelle (z. B. METRO)<input name="supplier" maxlength="60" value="${esc(m.supplier || '')}"></label>
      <label>Artikelnummer (verifiziert)<input name="article_no" maxlength="40" value="${esc(m.article_no || '')}"></label>
      <label class="check"><input type="checkbox" name="active" ${m.active ? 'checked' : ''}> Aktiv</label>
      <label>Hinweis Deutsch<input name="note_de" maxlength="200" value="${esc(m.note.de || '')}"></label>
      <label lang="ar" dir="rtl">ملاحظة بالعربية<input name="note_ar" maxlength="200" value="${esc(m.note.ar || '')}"></label></div>
      <div class="sop-photo">${m.image_media_id ? `<img class="thumb" src="/api/media/${m.image_media_id}" alt=""> <span class="badge ${m.image_approved ? 'ok' : 'warn'}">${m.image_approved ? 'Foto freigegeben' : 'Foto noch nicht freigegeben'}</span><label class="check"><input type="checkbox" name="noimage"> Foto entfernen</label>` : ''}
        ${photoField('sopmat-' + key, 'Produktfoto (ohne Personen)')}</div>
      <button class="primary">${icon('check')} Speichern</button></form>`;
  return `<h1>${icon('clean')} Material</h1>
    <p class="note">Material (Tücher, Bürsten, Eimer …) einmal anlegen und unter „Aufgaben-Vorlagen → Bearbeiten“ zuordnen. Produktfotos erscheinen bei der Aufgabe erst nach Freigabe in der Medienverwaltung. Keine Dosierungen hier – die stehen nur beim freigegebenen Reinigungsmittel.</p>
    ${list.map((m) => `<details class="card"><summary>${icon(MAT_ICON[m.kind] || 'box')} <b>${esc(m.name.de)}</b> · ${esc(MAT_DE[m.kind])}${m.color ? ` · ${esc(COL_DE[m.color])}` : ''} · <small>${m.used} Aufgabe(n)</small>${m.active ? '' : ' <span class="badge">aus</span>'}</summary>${form(m, m.id)}</details>`).join('') || '<p class="note">Noch kein Material angelegt.</p>'}
    <section class="card"><h2>${icon('add')} Neues Material</h2>${form()}</section>`;
}

async function mTraining() {
  const d = await get(`/api/training?branch=${S.branch}`);
  return `<h1>${icon('school')} Schulung & praktische Freigaben</h1>
    <table class="tbl"><thead><tr><th>Mitarbeiter</th>${d.courses.map((c) => `<th>${esc(c.title)}${c.safety_critical ? ' ' + icon('shield') : ''}</th>`).join('')}</tr></thead><tbody>
    ${d.people.map((p) => `<tr><td>${esc(p.display_name)}</td>${d.courses.map((c) => { const s = p.status[c.id];
      return `<td>${s.expired ? '<span class="badge change">abgelaufen</span>' : s.ok ? '<span class="badge ok">qualifiziert</span>' : s.exam ? (s.needsPractical && isTrainer() ? `<button class="small primary" data-action="signoff" data-user="${p.id}" data-course="${c.id}">Praktisch freigeben</button>` : '<span class="badge warn">Praxis fehlt</span>') : '<span class="badge">Prüfung fehlt</span>'}</td>`; }).join('')}</tr>`).join('')}</tbody></table>
    <p class="note">Praktische Freigabe nur durch Trainer nach dokumentierter Einweisung am Gerät. Eigene Freigabe ist gesperrt.</p>
    ${S.me.is_admin ? `<h2>Gültigkeit & Pflicht</h2><p class="note">Nach Ablauf muss die Schulung wiederholt werden; offene Pflichtschulungen werden wöchentlich erinnert.</p>${d.courses.map((c) => `<form data-submit="course-settings" data-id="${c.id}" class="inline card"><b>${esc(c.title)}</b>
      <label>Gültig<select name="valid_months"><option value="">unbegrenzt</option>${[6, 12, 24, 36].map((m) => `<option value="${m}" ${c.valid_months === m ? 'selected' : ''}>${m} Monate</option>`).join('')}</select></label>
      <label class="check"><input type="checkbox" name="required" ${c.required ? 'checked' : ''}> Pflicht</label><button class="small primary">Speichern</button></form>`).join('')}` : ''}`;
}

async function mStock() {
  const [stock, unknown, items, rhythm] = await Promise.all([get(`/api/stock?branch=${S.branch}`), get(`/api/goods/unknown?branch=${S.branch}`), get('/api/items'), get(`/api/items/rhythm?branch=${S.branch}`)]);
  const rRow = (i) => `<tr><td>${esc(i.name)}</td><td>${esc(i.category)}</td><td><select data-change="item-rhythm" data-id="${i.id}" aria-label="Zählrhythmus ${esc(i.name)}" ${S.me.is_admin ? '' : 'disabled title="Nur die Zentrale"'}>
    <option value="daily" ${i.rhythm === 'daily' ? 'selected' : ''}>täglich (Früh + Spät)</option><option value="weekly" ${i.rhythm === 'weekly' ? 'selected' : ''}>nur wöchentlich</option></select></td></tr>`;
  return `<h1>${icon('box')} Bestand & Codes</h1>
    <h2>Zählrhythmus</h2><p class="note">„Täglich“ steht auf der Tagesinventur (Frühschicht und Spätschicht). Die Wocheninventur zählt immer alle Artikel – auch die nur wöchentlich gezählten wie Saucen und Marinaden.</p>
    <table class="tbl"><thead><tr><th>Artikel</th><th>Gruppe</th><th>Zählen</th></tr></thead><tbody>${rhythm.map(rRow).join('')}</tbody></table>
    ${stockTable(stock, true)}
    <h2>Nachbestellliste</h2><ul class="plain">${stock.filter((s) => s.below_min).map((s) => `<li>${esc(s.name)}: ${s.qty} / min. ${s.min_qty} ${esc(s.unit)}${s.metro_article_no ? ' · METRO ' + esc(s.metro_article_no) : ''}</li>`).join('') || '<li>Nichts nachzubestellen.</li>'}</ul>
    <h2>Unbekannte Codes zuordnen</h2>${unknown.map((u) => `<form data-submit="assign-code" data-id="${u.id}" class="inline card"><code>${esc(u.code)}</code> <small>${esc(u.kind)}</small>
      <select name="item_id" required><option value="">Artikel wählen</option>${items.map((i) => `<option value="${i.id}">${esc(i.name)}</option>`).join('')}</select><button class="small primary">Zuordnen</button></form>`).join('') || '<p>Keine offenen Codes.</p>'}
    ${S.me.is_admin ? `<h2>Neuer Artikel</h2><form data-submit="item-new" class="form"><div class="grid2"><label>Name<input name="name" required></label><label>Einheit<input name="unit" required placeholder="kg, L, Stück"></label>
      <label>METRO-Artikelnummer (vom Beleg/Etikett)<input name="metro_article_no"></label><label>Mindestbestand<input name="min_qty" type="number" step="0.01" min="0"></label>
      <label class="check"><input type="checkbox" name="needs_temperature"> Temperatur bei Annahme Pflicht</label></div><button class="primary">${icon('add')} Anlegen</button></form>` : '<p class="note">Neue Artikel und den Zählrhythmus pflegt nur die Zentrale.</p>'}
    <h2>METRO-Beleg erfassen</h2><p class="note">Beleg wird als Foto/PDF gespeichert, Belegnummer verhindert Doppelerfassung. Automatische Texterkennung und METRO-Schnittstelle sind nicht eingebaut (keine verifizierte Schnittstelle).</p>
    <form data-submit="receipt-doc" class="form"><label>Belegnummer<input name="receipt_no" required></label>${photoField('receipt', 'Beleg fotografieren / PDF')}<button class="primary">Speichern</button></form>`;
}

async function mOil() {
  const [fryers, costs] = await Promise.all([get(`/api/oil?branch=${S.branch}`), get(`/api/oil/costs?branch=${S.branch}`).catch(() => null)]);
  const oc = costs?.branches[0];
  const costHtml = oc ? `<section class="card"><h2>${icon('oil')} Ölverbrauch und Kosten (Monat)</h2>
    <div class="stats"><article class="stat"><small>Liter</small><b>${oc.current.litres}</b></article><article class="stat"><small>Kosten</small><b>${eur(oc.current.cost_cents)}</b></article>
      <article class="stat ${oc.current.unknown_price_litres ? 'bad' : ''}"><small>Liter ohne Preis</small><b>${oc.current.unknown_price_litres}</b></article><article class="stat"><small>Vormonat</small><b>${eur(oc.previous.cost_cents)}</b><small>${oc.previous.litres} l</small></article></div>
    <table class="tbl"><thead><tr><th>Fritteuse</th><th>Wechsel</th><th>Nachfüllen</th><th>Liter</th><th>Kosten</th></tr></thead><tbody>${oc.current.fryers.map((f) => `<tr><td>${esc(f.fryer)}</td><td>${f.changes}</td><td>${f.topups}</td><td>${Math.round(f.litres * 10) / 10}</td><td>${f.unknown_litres ? 'teils unbekannt' : eur(f.cost_cents)}</td></tr>`).join('') || '<tr><td colspan="5">Keine Einträge</td></tr>'}</tbody></table>
    <form data-submit="oil-price" class="form grid2"><label>Ölpreis € je Liter (aktuell ${eur(oc.price_cents_per_l)})<input name="price_per_l" inputmode="decimal" required></label><label>gültig ab<input type="date" name="valid_from"></label><label>Notiz<input name="note" maxlength="120"></label><button class="secondary">Speichern</button></form></section>` : '';
  return `${costHtml}<h1>${icon('oil')} Öl-Grenzwerte</h1><p class="note">Nur Werte aus Herstellerangabe oder freigegebenem HACCP-Plan eintragen – mit Quelle. Ohne Grenzwert entscheidet die Leitung; die App gibt dann keine Freigabe.</p>
    ${fryers.map((f) => `<form data-submit="oil-limits" data-id="${f.id}" class="card form"><h2>${esc(f.name)} <small>${esc(f.manufacturer || '')} ${esc(f.model || '')}</small></h2><div class="grid2">
      <label>Wechsel ab TPM %<input name="tpm_limit" type="number" step="0.5" min="1" max="100" value="${f.tpm_limit ?? ''}"></label>
      <label>Warnung ab TPM %<input name="tpm_warn" type="number" step="0.5" min="1" max="100" value="${f.tpm_warn ?? ''}"></label>
      <label>Quelle (Pflicht)<input name="limit_source" value="${esc(f.limit_source || '')}"></label><label>Ölprodukt<input name="oil_product" value="${esc(f.oil_product || '')}"></label>
      <label>Ölwechsel-Intervall (Tage)<input name="change_interval_days" type="number" min="1" max="60" value="${f.change_interval_days ?? ''}"></label>
      <label>Seriennummer Messgerät (für Import)<input name="device_serial" value="${esc(f.device_serial || '')}"></label></div>
      <p class="note">Nächster Wechsel = letzter tatsächlicher Wechsel + Intervall. Filtern/Nachfüllen/Messen setzen den Termin nicht zurück. ${f.next_change_due ? 'Nächster: ' + new Date(f.next_change_due).toLocaleDateString('de-DE') : ''}</p>
      <button class="primary">Speichern</button></form>`).join('')}
    <h2>Messwerte importieren</h2>
    <p class="note">Für Berichts-Exporte eines Messgeräts (z. B. VITO). Eine offizielle Live-Schnittstelle ist noch nicht geprüft – siehe docs/VITO.md. Format je Zeile: <code>Seriennummer;Zeitpunkt (ISO);TPM;Temperatur</code>. Doppelte Messungen werden übersprungen.</p>
    <form data-submit="oil-import" class="form"><textarea name="csv" rows="4" placeholder="DEMO-SN-1;2026-11-26T08:00:00Z;14;175"></textarea>
      <label class="check"><input type="checkbox" name="test"> Testdaten (werden gekennzeichnet und sperren nichts)</label><button class="primary">Importieren</button></form>`;
}

async function mAudit() {
  const rows = await get(`/api/audit?branch=${S.branch}`);
  return `<h1>${icon('history')} Protokoll (unveränderlich)</h1><table class="tbl"><thead><tr><th>Zeit</th><th>Wer</th><th>Aktion</th><th>Objekt</th></tr></thead><tbody>
    ${rows.map((r) => `<tr><td>${fmtTime(r.at)}</td><td>${esc(r.actor || 'System')}</td><td>${esc(r.action)}</td><td>${esc(r.entity)} ${r.entity_id ?? ''}</td></tr>`).join('')}</tbody></table>`;
}

async function mSops(arg) {
  const sops = await get('/api/admin/sops');
  if (arg) {
    const s = sops.find((x) => x.id === Number(arg));
    const v = s.versions[0];
    const de = v.content.de;
    return `<h1>${icon('edit')} ${esc(s.code)} bearbeiten</h1><p class="note">Speichern erzeugt eine neue Entwurfsversion. Erst „Freigeben“ macht sie für Mitarbeiter sichtbar. Übersetzungen anderer Sprachen bleiben aus der Vorversion erhalten und gelten als ungeprüft.</p>
      <form data-submit="sop-save" data-id="${s.id}" class="form"><label>Titel (DE)<input name="title" value="${esc(de.title)}" required></label>
      <p class="note">Fotos: nur den Arbeitsschritt zeigen – keine Personen, keine Gesichter. Fotos sind für alle Filialen sichtbar.</p>
      ${[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((k) => `<div class="grid2"><label>Schritt ${k + 1}<textarea name="step${k}" rows="2">${esc(de.steps[k]?.text || '')}</textarea></label>
        <label>Symbol<select name="icon${k}">${['check', 'hands', 'spray', 'clean', 'warn', 'shield', 'lock', 'book', 'power', 'snow', 'fryer', 'thermo', 'trash', 'run'].map((i) => `<option ${de.steps[k]?.icon === i ? 'selected' : ''}>${i}</option>`).join('')}</select></label></div>
        <div class="sop-photo">${de.steps[k]?.media_id ? `<img class="thumb" src="/api/media/${de.steps[k].media_id}" alt=""><input type="hidden" name="media${k}" value="${de.steps[k].media_id}"><label class="check"><input type="checkbox" name="nomedia${k}"> Foto entfernen</label>` : ''}
        ${photoField('sop-' + k, `Foto für Schritt ${k + 1}`)}
        ${de.steps[k]?.video_id ? `<video class="thumb" src="/api/media/${de.steps[k].video_id}" controls preload="metadata"></video><input type="hidden" name="video${k}" value="${de.steps[k].video_id}"><label class="check"><input type="checkbox" name="novideo${k}"> Video entfernen</label>` : ''}
        ${videoField('sopvid-' + k, `Video für Schritt ${k + 1} (optional)`)}</div>
        <details class="ex-edit" ${de.steps[k]?.good_id || de.steps[k]?.bad_id || de.steps[k]?.good_note || de.steps[k]?.bad_note ? 'open' : ''}><summary>${icon('eye')} Richtig/Falsch-Beispiel zu Schritt ${k + 1}</summary><div class="grid2">
          ${['good', 'bad'].map((g) => `<div class="ex-col ${g}"><b>${g === 'good' ? '✓ Richtig' : '✗ Falsch'}</b>
            <label>Beschriftung<input name="${g}note${k}" maxlength="200" value="${esc(de.steps[k]?.[g + '_note'] || '')}"></label>
            ${de.steps[k]?.[g + '_id'] ? `<img class="thumb" src="/api/media/${de.steps[k][g + '_id']}" alt=""><input type="hidden" name="${g}${k}" value="${de.steps[k][g + '_id']}"><label class="check"><input type="checkbox" name="no${g}${k}"> Foto entfernen</label>` : ''}
            ${photoField('sop' + g + '-' + k, g === 'good' ? 'Foto „richtig“' : 'Foto „falsch“')}</div>`).join('')}</div></details>`).join('')}
      <button class="primary">Neue Version speichern</button></form>
      <form data-submit="sop-applies" data-id="${s.id}" class="form card"><h2>${icon('fryer')} Gilt für Gerät</h2>
        <p class="note">Nur setzen, wenn die Anleitung genau zu diesem Gerätetyp gehört. Druckfritteusen (Henny Penny) und offene Fritteusen (Frymaster/GGM) nie mischen.</p>
        ${(() => { const ap = s.applies_to ? JSON.parse(s.applies_to) : {}; return `<div class="grid2"><label>Gerät<select name="kind"><option value="">– kein bestimmtes Gerät –</option><option value="fryer" ${ap.kind === 'fryer' ? 'selected' : ''}>Fritteuse</option></select></label>
        <label>Typ<select name="fryer_type"><option value="">–</option><option value="pressure" ${ap.fryer_type === 'pressure' ? 'selected' : ''}>Druckfritteuse</option><option value="open" ${ap.fryer_type === 'open' ? 'selected' : ''}>Offene Fritteuse</option></select></label>
        <label>Hersteller<input name="manufacturer" value="${esc(ap.manufacturer || '')}"></label><label>Modell (optional)<input name="model" value="${esc(ap.model || '')}"></label></div>`; })()}
        <button class="secondary">${esc(tr('save'))}</button></form>`;
  }
  return `<h1>${icon('book')} Anleitungen (SOP)</h1>${sops.map((s) => { const appr = s.versions.find((v) => v.status === 'approved'); const draft = s.versions.find((v) => v.status === 'draft');
    return `<section class="card"><h2>${icon(s.icon)} ${esc(s.versions[0].content.de.title)} <small>${esc(s.code)}</small></h2>
      <p>Freigegeben: ${appr ? 'Version ' + appr.version_no + ' (' + fmtTime(appr.approved_at) + ')' : '<b>keine</b>'} · Entwurf: ${draft ? 'Version ' + draft.version_no : '–'}</p>
      <p>Fachliche/Hersteller-Prüfung: <select data-change="sop-review" data-id="${s.id}">${[['pending', 'ausstehend (Entwurf – nicht zur Anwendung)'], ['verified', 'geprüft'], ['not_required', 'nicht nötig']].map(([k, l]) => `<option value="${k}" ${s.safety_review === k ? 'selected' : ''}>${l}</option>`).join('')}</select></p>
      <div class="row"><a class="secondary" href="#/manage/sops/${s.id}">${icon('edit')} Bearbeiten</a>${draft ? `<button class="primary" data-action="sop-publish" data-id="${s.id}" data-version="${draft.version_no}">Version ${draft.version_no} freigeben</button>` : ''}</div></section>`; }).join('')}`;
}

// --- Medienverwaltung: Fotos und Videos für Anleitungen (nur Betreiber) ----------------------------
async function mMedia() {
  const lib = await get('/api/admin/media-library');
  const st = { draft: ['warn', 'zu prüfen'], approved: ['ok', 'freigegeben'], rejected: ['change', 'abgelehnt'] };
  return `<h1>${icon('camera')} Medien für Anleitungen</h1>
    <p class="note">Nur echte eigene Aufnahmen oder freigegebene Herstellermedien. Keine Personen, keine Gesichter. Eine Anleitung kann erst freigegeben werden, wenn alle ihre Fotos/Videos hier freigegeben sind. Ein neues Foto/Video ersetzt ein altes über „Vorgänger“.</p>
    <form data-submit="media-upload" class="form card"><h2>Hochladen</h2>
      <label>Datei (Foto JPG/PNG/WEBP oder Video MP4/WEBM, Video bis 80 MB)<input type="file" name="file" accept="image/jpeg,image/png,image/webp,video/mp4,video/webm,video/quicktime" required></label>
      <div class="grid2"><label>Titel – was ist zu sehen?<input name="title" maxlength="120" required></label><label>Quelle<input name="source" maxlength="200" placeholder="Eigene Aufnahme Filiale … / Hersteller …" required></label></div>
      <button class="primary">${icon('camera')} Hochladen</button></form>
    ${lib.map((m) => `<section class="card media-item">
      <div class="media-prev">${m.kind === 'video' ? `<video src="/api/media/${m.id}" controls preload="metadata" playsinline></video>` : `<img src="/api/media/${m.id}" alt="" loading="lazy">`}</div>
      <h2>${esc(m.title || 'ohne Titel')} <span class="badge ${st[m.lib_status]?.[0] || 'warn'}">${st[m.lib_status]?.[1] || 'zu prüfen'}</span></h2>
      <p class="meta">Nr. ${m.id} · ${m.kind === 'video' ? 'Video' : 'Foto'} · ${Math.round(m.size / 1024)} KB · ${esc(m.uploaded_by_name)} · ${fmtTime(m.created_at)}${m.replaces_id ? ` · ersetzt Nr. ${m.replaces_id}` : ''}${m.reviewed_by_name ? ` · geprüft von ${esc(m.reviewed_by_name)} ${fmtTime(m.reviewed_at)}` : ''}</p>
      ${m.review_note ? `<p class="note">${esc(m.review_note)}</p>` : ''}
      <p>Verwendet in: ${m.used_in.length ? m.used_in.map((u) => `${esc(u.title)} (${esc(u.code)}) · V${u.version} ${u.status === 'approved' ? 'freigegeben' : 'Entwurf'} · Schritt ${u.step}`).join('; ') : '<i>noch keiner Anleitung zugeordnet – im Anleitungs-Editor beim Schritt auswählen</i>'}</p>
      <form data-submit="media-edit" data-id="${m.id}" class="form"><div class="grid2"><label>Titel<input name="title" value="${esc(m.title || '')}" maxlength="120"></label><label>Quelle<input name="source" value="${esc(m.source || '')}" maxlength="200"></label></div>
        <label>Vorgänger (ersetzt Nr.)<input name="replaces_id" type="number" value="${m.replaces_id || ''}"></label><button class="secondary">${esc(tr('save'))}</button></form>
      <form data-submit="media-review" data-id="${m.id}" class="form"><label class="check"><input type="checkbox" name="no_people"> Keine Personen oder Gesichter zu sehen</label>
        <label>Notiz (bei Ablehnung Pflicht)<input name="note" maxlength="300"></label>
        <div class="row"><button class="primary" name="decision" value="approve">${icon('check')} Freigeben</button><button class="secondary" name="decision" value="reject">Ablehnen</button></div></form>
    </section>`).join('') || '<p class="note">Noch keine Fotos oder Videos hochgeladen.</p>'}`;
}
async function mMissing() {
  const list = await get('/api/admin/academy/missing');
  const sev = { high: ['change', 'zuerst'], normal: ['warn', 'wichtig'], low: ['ok', 'später'] };
  const groups = [...new Set(list.map((x) => x.group))];
  return `<h1>${icon('warn')} Fehlende Unterlagen für die Akademie</h1>
    <p class="note">Das muss der Betreiber liefern oder freigeben. Ohne diese Unterlagen werden keine Herstellerangaben, Grenzwerte oder Fotos erfunden.</p>
    ${groups.map((g) => { const items = list.filter((x) => x.group === g); const open = items.some((x) => x.severity === 'high') || items.length <= 6;
      return `<details class="card" ${open ? 'open' : ''}><summary><h2>${esc(g)} <small>${items.length}</small></h2></summary><ul class="plain miss-list">${items.map((x) => `<li><span class="badge ${sev[x.severity][0]}">${sev[x.severity][1]}</span> <b>${esc(x.item)}</b><br>${esc(x.need)}</li>`).join('')}</ul></details>`; }).join('') || '<p>Nichts offen.</p>'}`;
}

// Digitale Unterschrift: Auftrag geht an das Digital Office; die Akademie zeigt nur Stand und reicht das fertige PDF durch
async function mSign() {
  if (!S.me.is_admin) return '<p class="note">Die digitale Unterschrift verwaltet der Betreiber.</p>';
  const st = await get('/api/office-sign');
  const head = `<h1>${icon('edit')} Digitale Unterschrift</h1>`;
  if (!st.configured) return `${head}<section class="card banner-card"><b>Noch nicht verbunden</b><p class="note">Verträge werden im Digital Office unterschrieben. Zum Verbinden trägt der Betreiber am Server die Adresse des Digital Office und einen Schlüssel ein (Digital Office → Verträge → Digitale Unterschrift → „Schlüssel für andere Systeme“).</p></section>`;
  if (!st.ok) return `${head}<section class="card banner-card"><b>Digital Office antwortet nicht</b><p class="note">${esc(st.message)}</p></section>`;
  if (!st.access) return `${head}<p class="banner">${esc(st.reason_text)}</p>`; // nicht nachgewiesene Gesellschaft: keine fremden Verträge laden
  const [{ templates }, { envelopes }] = await Promise.all([get('/api/office-sign/templates'), get('/api/office-sign/envelopes')]);
  const d = S.signDraft || {}; // Eingaben bleiben bei Fehler und Vorlagenwechsel erhalten
  const tpl = templates.find((t) => t.id === (d.templateId || S.signTpl)) || templates[0];
  const ST = { entwurf: ['Entwurf', 'change'], versendet: ['wartet auf Unterschrift', 'warn'], unterschrieben: ['unterschrieben', 'ok'], abgelehnt: ['abgelehnt', 'change'], zurueckgezogen: ['zurückgezogen', 'change'] };
  return `${head}<p class="note">Verbunden mit dem Digital Office${st.company ? ` (${esc(st.company)})` : ''}. Ob ein Vertrag elektronisch unterschrieben werden darf, prüft das Digital Office – unzulässige Fälle werden dort gesperrt.</p>
    ${st.locked ? `<p class="banner">${esc(st.reason_text)}</p>` : tpl ? `<form data-submit="office-sign-send" class="form card"><h2>Vertrag zur Unterschrift senden</h2>
      <label>Vorlage<select name="templateId" data-change="office-sign-tpl">${templates.map((t) => `<option value="${esc(t.id)}" ${t.id === tpl.id ? 'selected' : ''}>${esc(t.name)}</option>`).join('')}</select></label>
      ${(tpl.fields || []).map((f) => `<label>${esc(f.label || f.key)}<input name="v_${esc(f.key)}" maxlength="4000" value="${esc(d['v_' + f.key] || '')}"></label>`).join('')}
      <label>Name der Person, die unterschreibt<input name="name" required minlength="2" maxlength="200" autocomplete="off" value="${esc(d.name || '')}"></label>
      <label>E-Mail<input name="email" type="email" required maxlength="200" autocomplete="off" value="${esc(d.email || '')}"></label>
      <label>Sprache der Einladung<select name="lang">${[['de', 'Deutsch'], ['en', 'English'], ['ar', 'العربية'], ['hu', 'Magyar']].map(([k, l]) => `<option value="${k}" ${d.lang === k ? 'selected' : ''}>${l}</option>`).join('')}</select></label>
      <button class="primary">Zur Unterschrift senden</button></form>` : '<p class="note">Im Digital Office gibt es noch keine Vorlage, die elektronisch unterschrieben werden darf.</p>'}
    <h2>Gesendete Verträge</h2>
    ${envelopes.length ? `<div class="table-wrap"><table><tr><th>Vertrag</th><th>Person</th><th>Stand</th><th></th></tr>${envelopes.map((e) => `<tr><td>${esc(e.title)}<br><small>${fmtTime(e.sentAt)}</small></td>
      <td>${e.signers.map((p) => `${esc(p.name)}${p.signedAt ? ' ✓' : p.openedAt ? ' (geöffnet)' : ''}`).join('<br>')}</td>
      <td><span class="badge ${(ST[e.status] || ['', 'change'])[1]}">${esc((ST[e.status] || [e.status])[0])}</span></td>
      <td>${e.status === 'unterschrieben' ? `<a class="small" href="/api/office-sign/pdf?id=${esc(e.id)}">PDF</a>` : e.status === 'versendet' ? `<button class="small" data-action="office-sign-withdraw" data-id="${esc(e.id)}">Zurückziehen</button>` : ''}</td></tr>`).join('')}</table></div>` : '<p class="note">Noch nichts gesendet.</p>'}`;
}

// ForHuman Zentrale: Kopplung je Gesellschaft. Der Einmal-Code steht nur im Speicher dieser Seite und verschwindet, sobald er abgelaufen, ersetzt oder benutzt ist.
function controlSection(d) {
  const when = (t) => new Date(t).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' });
  const k = S.controlCode;
  if (k && !d.companies.some((c) => c.company_id === k.company && c.code_valid_until === k.expires_at)) S.controlCode = null;
  const aiState = { ready: 'eingerichtet', control_off: 'wartet auf die Verbindung zur Zentrale', secret_missing: 'Server-Geheimnis POS_KEY_SECRET fehlt', key_unreadable: 'aus – der KI-Schlüssel ist nicht lesbar (Server-Geheimnis POS_KEY_SECRET geändert?)', url_missing: 'Adresse AI_GATEWAY_URL fehlt', url_invalid: 'Adresse AI_GATEWAY_URL ist ungültig (nur https)' }[d.ai.state];
  return `<h2 id="control">ForHuman Zentrale</h2>
    <p class="note">Verbindet eine Gesellschaft mit der ForHuman Zentrale. Die Academy läuft auch ohne Kopplung und ohne KI normal weiter.</p>
    ${d.available ? '' : `<p class="bad-text">${esc(d.setup_error ? `${d.setup_error}.` : 'Die Verbindung ist auf diesem Server noch nicht eingerichtet.')} Das macht, wer den Server betreut.</p>`}
    ${d.available ? `<p>KI auf diesem Server: ${esc(aiState)}</p>${d.ai.public_key ? `<details class="card"><summary>Öffentlicher KI-Schlüssel (nicht geheim, zum Vergleich in der Zentrale)</summary><p class="invite-code">${esc(d.ai.public_key)}</p></details>` : ''}` : ''}
    ${d.ai.state === 'key_unreadable' ? `<details class="card"><summary>Neuen KI-Schlüssel erzeugen</summary><p>Nur wenn das alte Server-Geheimnis endgültig verloren ist. Danach den neuen Schlüssel in der Zentrale übernehmen.</p><form data-submit="control-key" class="form"><button class="secondary">Ja, neuen Schlüssel erzeugen</button></form></details>` : ''}
    ${d.companies.map((c) => `<section class="card control-card" data-company="${c.company_id}"><h3>${esc(c.company_name)} <span class="badge ${c.coupled ? 'ok' : 'warn'}">${c.coupled ? 'gekoppelt' : 'nicht gekoppelt'}</span></h3>
      ${c.coupled ? `<p>Gekoppelt seit ${esc(when(c.paired_at))}</p><details><summary>Kopplung lösen</summary><p>Die Zentrale erreicht diese Gesellschaft danach nicht mehr, und die KI ist für sie aus. Löse die Kopplung auch in der Zentrale.</p>
        <form data-submit="control-uncouple" data-id="${c.company_id}" class="form"><button class="secondary" data-testid="control-uncouple">Ja, Kopplung lösen</button></form></details>`
        : d.available && c.active ? `${S.controlCode?.company === c.company_id ? `<p class="invite-code" data-testid="control-code">${esc(S.controlCode.code)}</p><p>Gilt nur einmal, bis ${esc(when(c.code_valid_until))}. In der Zentrale eingeben: Systeme → Verbindung → Koppeln.</p>` : ''}
        <form data-submit="control-code" data-id="${c.company_id}" class="form"><button class="${S.controlCode?.company === c.company_id ? 'secondary' : 'primary'}" data-testid="control-code-create">${S.controlCode?.company === c.company_id ? 'Neuen Code erzeugen' : 'Einmal-Code erzeugen'}</button></form>` : ''}</section>`).join('')}
    <form data-submit="control-refresh" class="form"><button class="secondary">Stand neu laden</button></form>`;
}

// Filialname allein ist nicht eindeutig: Gesellschaft und Kürzel gehören bei jeder Zuordnung dazu, und nie ist eine Filiale vorausgewählt
const branchLabel = (b) => `${b.name} · ${b.company_name} (${b.code})`;
const branchOptions = (list, chosen = null) => `<option value="">Bitte auswählen</option>${list.map((b) => `<option value="${b.id}" ${b.id === chosen ? 'selected' : ''}>${esc(branchLabel(b))}</option>`).join('')}`;

async function mUsers() {
  const inv = S.lastInvite; S.lastInvite = null;
  const [users, branches, settings, companies, posConns, control, kept] = await Promise.all([get('/api/admin/users'), get('/api/branches'), get('/api/admin/settings'), get('/api/companies'), get('/api/pos/connections'), get('/api/control/couplings'), get('/api/admin/retained')]);
  S.pos = S.pos || { stores: {}, preview: {}, invites: null };
  const roleName = { employee: 'Mitarbeiter', shift_lead: 'Schichtführer', trainer: 'Trainer', manager: 'Filialleitung' };
  const when = (t) => (t ? new Date(t).toLocaleString('de-DE', { dateStyle: 'short', timeStyle: 'short' }) : '–');
  const kindName = { own: 'Eigene Gesellschaft', franchise: 'Franchisenehmer' };
  const bn = Object.fromEntries(branches.map((b) => [b.id, branchLabel(b)]));
  return `<h1>${icon('user')} Benutzer & Filialen</h1>${inv ? `<section class="card invite-card"><h2>${icon('lock')} Einladungscode für ${esc(inv.name || inv.username || '')}</h2><p class="invite-code">${esc(inv.invite_code)}</p>
      <p class="note">Benutzer: <b>${esc(inv.username || '')}</b> · gültig bis ${fmtTime(inv.expires_at)}. Persönlich übergeben. Anmeldung: Startseite → „Mit Einladungscode anmelden“. Der Code wird nicht noch einmal angezeigt.</p></section>` : ''}<table class="tbl"><thead><tr><th>Name</th><th>Benutzer</th><th>Rollen</th></tr></thead><tbody>
    ${users.map((u) => `<tr><td>${esc(u.display_name)}${u.pos_company_id ? ` <button class="small" data-action="pos-unlink" data-id="${u.id}" data-name="${esc(`${u.display_name} (${u.username})`)}">POS-Verknüpfung lösen</button>` : ''}${!u.is_admin && u.active && (u.memberships.length || companies.some((c) => (c.admins || []).some((x) => x.id === u.id))) ? ` <button class="small" data-action="staff-reset" data-id="${u.id}" data-name="${esc(`${u.display_name} (${u.username})`)}">Neuer Code</button>` : ''}</td><td>${esc(u.username)}</td><td>${u.is_admin ? 'Admin' : u.memberships.map((m) => `${esc(bn[m.branch_id])}: ${esc(m.role)}`).join(', ')}${!u.is_admin && u.active && !u.memberships.length && !companies.some((c) => (c.admins || []).some((x) => x.id === u.id)) ? `<form data-submit="user-role" data-id="${u.id}" data-name="${esc(`${u.display_name} (${u.username})`)}" class="form"><small>Keine Rolle</small><select name="branch_id" aria-label="Filiale" data-change="role-target" required>${branchOptions(branches)}</select><small data-target></small><select name="role" aria-label="Rolle"><option value="employee">Mitarbeiter</option><option value="shift_lead">Schichtführer</option><option value="trainer">Trainer</option><option value="manager">Filialleitung</option></select><button class="small">Rolle vergeben</button></form>` : ''}</td></tr>`).join('')}</tbody></table>
    <h2>Neuer Benutzer</h2><form data-submit="user-new" class="form"><div class="grid2"><label>Anzeigename<input name="display_name" required></label><label>Benutzername<input name="username" required pattern="[A-Za-z0-9._-]{3,40}"></label>
      <label>Startpasswort (min. 10 Zeichen)<input name="password" type="password" required minlength="10" autocomplete="new-password"></label>
      <label>Filiale<select name="branch_id" required>${branchOptions(branches)}</select></label>
      <label>Rolle<select name="role"><option value="employee">Mitarbeiter</option><option value="shift_lead">Schichtführer</option><option value="trainer">Trainer</option><option value="manager">Filialleitung</option></select></label></div>
      ${posConns.some((c) => c.enabled) ? '<p class="note">Bei aktiver POS-Anbindung werden Mitarbeiter im POS angelegt.</p><label class="check"><input type="checkbox" name="emergency"> Notfallkonto trotz POS-Anbindung anlegen</label>' : ''}
      <button class="primary">${icon('add')} Anlegen</button></form>
    <h2>Datenschutz</h2><form data-submit="settings" class="form"><label>Fotos aufbewahren (Tage, 30–3650)<input name="photo_retention_days" type="number" min="30" max="3650" value="${esc(settings.photo_retention_days)}"></label>
      <label>Nachweise gelöschter Konten aufbewahren (Tage ab der Sperre, 90–7300)<input name="evidence_retention_days" type="number" min="90" max="7300" value="${esc(settings.evidence_retention_days ?? '')}" placeholder="noch nicht festgelegt"></label>
      <p class="note">Belehrungen, Hygieneschulung und Führerscheinprüfung bleiben nach der Kontolöschung getrennt gespeichert. Welche Frist gilt, bitte mit Steuerberatung oder Rechtsberatung klären. Ohne Angabe wird nichts davon gelöscht.</p>
      <button class="primary">Speichern</button></form>
    ${kept.folder.state === 'unconfirmed' ? `<div class="banner" id="upload-folder"><b>Datei-Ordner einmalig bestätigen</b><p>Ordner auf dem Server: <code>${esc(kept.folder.path)}</code><br>${kept.folder.found} von ${kept.folder.known} bekannten Dateien liegen dort. ${kept.folder.waiting} Löschungen warten.</p>
      ${!kept.folder.found ? '<p class="bad-text">Hier liegt keine bekannte Datei. Bitte am Server prüfen, ob der richtige Datenträger eingehängt ist.</p>' : `${kept.folder.found < kept.folder.known ? `<p class="bad-text">${kept.folder.known - kept.folder.found} Dateien fehlen. Bitte zuerst am Server prüfen. Nur bestätigen, wenn sie sicher schon früher verloren gingen.</p>` : ''}<p>Bestätigen Sie nur, wenn das der richtige Ordner ist und keine Kopie oder Sicherung.</p><button class="small" data-action="folder-confirm" data-path="${esc(kept.folder.path)}" data-known="${kept.folder.known}" data-found="${kept.folder.found}">Ordner bestätigen</button>`}</div>` : kept.folder.state === 'wrong' ? '<p class="bad-text">Der Datei-Ordner passt nicht zu dieser Installation. Dateien werden nicht gelöscht. Bitte am Server prüfen, ob der Datenträger eingehängt ist.</p>' : ''}
    ${kept.failed_files ? `<p class="bad-text">${kept.failed_files} Dateien konnten noch nicht gelöscht werden. Es wird stündlich erneut versucht.</p>` : ''}
    ${kept.people.length ? `<h3>Aufbewahrte Nachweise</h3>${kept.people.map((p) => `<form data-submit="retained-delete" data-id="${p.user_id}" data-name="${esc(p.name)}" class="card form"><p><b>${esc(p.name)}</b> · gesperrt ${when(p.locked_at)} · ${p.delete_after ? `wird gelöscht ab ${when(p.delete_after)}` : 'keine Frist festgelegt'}</p>
      <ul class="plain">${p.certificates.map((c) => `<li>${esc({ ifsg43: '§43-Belehrung', metro_hygiene: 'METRO-Hygieneschulung', ifsg_followup: 'Folgebelehrung' }[c.type] || 'Sonstiger Nachweis')} · ${esc(c.issued_on || '–')}${c.media_id ? ` · <a href="/api/media/${c.media_id}" target="_blank" rel="noopener">Datei</a>` : ''}</li>`).join('')}${p.licence_checked_on ? `<li>Führerschein geprüft · ${esc(p.licence_checked_on)}</li>` : ''}</ul><button class="secondary">Vorzeitig löschen</button></form>`).join('')}` : ''}
    <h2>Neue Filiale</h2><form data-submit="branch-new" class="form"><div class="grid2"><label>Kürzel<input name="code" required pattern="[a-z0-9-]{2,30}"></label><label>Name<input name="name" required></label>
      <label>Gesellschaft<select name="company_id" required><option value="">Bitte auswählen</option>${companies.filter((c) => c.active).map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label></div><button class="primary">${icon('add')} Anlegen</button></form>
    <h2 id="companies">Gesellschaften & Franchisenehmer</h2>
    <p class="note">Jede Filiale gehört zu genau einer Gesellschaft. Ein Konto hat nur in einer Gesellschaft Rollen; wer in zwei Gesellschaften arbeitet, braucht zwei Konten. Der Betreiber sieht alle.</p>
    ${companies.map((c) => `<section class="card company-card" data-company="${c.id}"><h3>${esc(c.name)} <span class="badge ${c.active ? 'ok' : 'warn'}">${esc(kindName[c.kind])}${c.active ? '' : ' · deaktiviert'}</span></h3>
      <p>Filialen: ${c.branches.length ? c.branches.map((b) => esc(b.name)).join(', ') : '–'} · Mitarbeiter: ${c.staff}</p>
      <p>Admins der Gesellschaft: ${c.admins.length ? c.admins.map((a) => `${esc(a.display_name)} (${esc(a.username)}) <form data-submit="company-admin-remove" data-id="${c.id}" data-user="${a.id}" class="inline"><button class="link" aria-label="Entfernen">✕</button></form>`).join(', ') : '–'}</p>
      <form data-submit="company-update" data-id="${c.id}" class="form"><div class="grid2"><label>Name<input name="name" required minlength="2" maxlength="120" value="${esc(c.name)}"></label>
        <label>Art<select name="kind">${Object.entries(kindName).map(([k, v]) => `<option value="${k}" ${k === c.kind ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label></div><button class="secondary">Speichern</button></form>
      <form data-submit="company-admin-add" data-id="${c.id}" class="form"><label>Admin hinzufügen<select name="user_id" required><option value="">– Person wählen –</option>${users.filter((u) => !u.is_admin && u.active && !c.admins.some((a) => a.id === u.id)).map((u) => `<option value="${u.id}">${esc(u.display_name)} (${esc(u.username)})</option>`).join('')}</select></label><button class="secondary">${icon('add')} Hinzufügen</button></form></section>`).join('')}
    <form data-submit="branch-company" class="form card"><h3>Filiale einer Gesellschaft zuordnen</h3><div class="grid2"><label>Filiale<select name="branch_id" required>${branchOptions(branches)}</select></label>
      <label>Gesellschaft<select name="company_id" required><option value="">Bitte auswählen</option>${companies.filter((c) => c.active).map((c) => `<option value="${c.id}">${esc(c.name)}</option>`).join('')}</select></label></div><button class="primary">Zuordnen</button></form>
    <form data-submit="company-new" class="form card"><h3>Neue Gesellschaft</h3><div class="grid2"><label>Name<input name="name" required minlength="2" maxlength="120"></label>
      <label>Art<select name="kind">${Object.entries(kindName).map(([k, v]) => `<option value="${k}">${esc(v)}</option>`).join('')}</select></label></div><button class="primary">${icon('add')} Anlegen</button></form>
    ${controlSection(control)}
    <h2 id="pos">POS-Anbindung</h2>
    <p class="note">Die Academy holt Filialen und Mitarbeiter aus dem ForHuman POS. Der Schlüssel (fha_…) wird im POS unter Einstellungen › Academy-Schnittstelle erzeugt, hier nur verschlüsselt gespeichert und nie wieder angezeigt. Arbeitszeiten werden nicht übertragen.</p>
    ${S.pos.invites ? `<section class="card pos-invites"><h3>Neue Zugänge – Einladungscodes (nur jetzt sichtbar)</h3><table class="tbl"><thead><tr><th>Benutzer</th><th>Code</th></tr></thead><tbody>${S.pos.invites.map((i) => `<tr><td>${esc(i.username)}</td><td class="invite-code">${esc(i.invite_code)}</td></tr>`).join('')}</tbody></table><form data-submit="pos-invites-hide"><button class="secondary">Ausblenden</button></form></section>` : ''}
    ${posConns.map((c) => { const stores = S.pos.stores[c.company_id], pre = S.pos.preview[c.company_id];
      return `<section class="card pos-card" data-company="${c.company_id}"><h3>${esc(c.company_name)} <span class="badge ${c.enabled ? 'ok' : 'warn'}">${c.enabled ? 'eingeschaltet' : 'ausgeschaltet'}</span></h3>
      ${c.secret_ready ? '' : '<p class="bad-text">Auf dem Server fehlt POS_KEY_SECRET. Ohne das kann kein Schlüssel gespeichert werden.</p>'}
      <p>Letzter erfolgreicher Abruf: ${esc(when(c.last_ok_at))} · Letzter Abgleich: ${esc(when(c.last_sync_at))} · Verknüpfte Mitarbeiter: ${c.linked_staff}${c.last_error ? `<br><span class="bad-text">Letzter Fehler: ${esc(c.last_error)}</span>` : ''}${c.enabled && c.auto_sync ? `<br>Automatischer Abgleich: ${esc(when(c.auto_at))}` : ''}${c.auto_note ? `<br><span class="bad-text">${esc(c.auto_note)}</span>` : ''}</p>
      <form data-submit="pos-conn" data-id="${c.company_id}" class="form"><div class="grid2"><label>POS-Adresse (https://…)<input name="base_url" type="url" required value="${esc(c.base_url)}" placeholder="https://kasse.example"></label>
        <label>Schlüssel ${c.key_set ? '(gespeichert – leer lassen, um ihn zu behalten)' : '(fha_…)'}<input name="key" type="password" autocomplete="off" ${c.key_set ? '' : 'required'}></label></div>
        <label class="check"><input type="checkbox" name="enabled" ${c.enabled ? 'checked' : ''}> Anbindung einschalten</label>
        <label class="check"><input type="checkbox" name="auto_sync" ${c.auto_sync ? 'checked' : ''}> Alle 15 Minuten automatisch abgleichen (neue Personen werden nur gemeldet)</label><button class="primary">Speichern</button></form>
      ${c.key_set ? `<form data-submit="pos-test" data-id="${c.company_id}" class="form"><button class="secondary">Verbindung testen und POS-Filialen laden</button></form>` : ''}
      ${c.key_set && c.enabled ? `<p class="muted small">Weitere Daten aus dem POS (nur wenn dort eingeschaltet). Das POS führt – hier entstehen nur Lesekopien, Zählungen gehen als Vorschlag.</p>
      <form data-submit="pos-shifts-sync" data-id="${c.company_id}" class="form"><button class="secondary" data-testid="pos-shifts-sync">Schichtplan holen</button></form>
      <form data-submit="pos-stock-sync" data-id="${c.company_id}" class="form"><button class="secondary" data-testid="pos-stock-sync">Lagerbestand holen</button></form>
      <form data-submit="pos-training-push" data-id="${c.company_id}" class="form"><button class="secondary" data-testid="pos-training-push">Schulungsstand ans POS melden</button></form>
      ${S.pos.daily?.[c.company_id] ? `<form data-submit="pos-daily-save" data-id="${c.company_id}" class="form"><h3>Tägliche Inventur mit Artikeln der Kasse</h3><p class="note">Ausgewählte Artikel ersetzen in dieser Gesellschaft die Tagesliste der Academy. Ohne Auswahl bleibt die Liste der Academy. Damit die Fleisch-Auswertung weiterläuft, bitte jedem Fleischartikel der Kasse den Artikel der Academy zuordnen.</p>${S.pos.daily[c.company_id].map((i) => `<label class="check"><input type="checkbox" name="item" value="${i.pos_item_id}" ${i.daily ? 'checked' : ''}> ${esc(i.name)} (${esc(i.unit)})</label>${i.meat_options.length ? `<label class="small">Fleisch-Auswertung für ${esc(i.name)}<select name="meat${i.pos_item_id}"><option value="">kein Fleisch</option>${i.meat_options.map((m) => `<option value="${m.id}" ${m.id === i.meat_item_id ? 'selected' : ''}>${esc(m.name)}</option>`).join('')}</select></label>` : ''}`).join('') || '<p>Noch kein Bestand geholt. Bitte zuerst „Lagerbestand holen“.</p>'}<button class="primary">Auswahl speichern</button></form>`
        : `<form data-submit="pos-daily-load" data-id="${c.company_id}" class="form"><button class="secondary" data-testid="pos-daily-load">Artikel für die Tagesinventur wählen</button></form>`}` : ''}
      ${stores ? c.branches.map((b) => `<form data-submit="pos-store" data-id="${b.id}" class="form"><label>${esc(b.name)} ↔ POS-Filiale<select name="pos_store_id"><option value="">– keine –</option>${stores.map((s) => `<option value="${s.id}" ${s.id === b.pos_store_id ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label><button class="secondary">Zuordnen</button></form>`).join('')
        : `<p>Zugeordnete Filialen: ${c.branches.filter((b) => b.pos_store_id != null).map((b) => esc(b.name)).join(', ') || '–'}</p>`}
      ${c.enabled ? `<form data-submit="pos-staff-preview" data-id="${c.company_id}" class="form"><button class="secondary">Mitarbeiter-Abgleich prüfen</button></form>` : ''}
      ${pre ? `<form data-submit="pos-staff-sync" data-id="${c.company_id}" class="form pos-sync"><h3>Abgleich</h3><p>Wird aktualisiert: ${pre.update} · Wird wieder freigegeben: ${pre.reactivate} · Wird gesperrt (fehlt im POS oder ohne zugeordnete Filiale): ${pre.lock} von ${pre.linked_active} · Neue ohne zugeordnete Filiale: ${pre.no_branch}</p>
        ${pre.protected ? `<p class="note">Nicht angefasst: ${pre.protected} Betreiber-/Admin-Konto(en).</p>` : ''}
        ${pre.conflicts.length ? `<p class="bad-text">Übersprungen, weil das Konto Rollen in einer anderen Gesellschaft hat (Konto-Nr. ${pre.conflicts.map((n) => esc(n)).join(', ')}). Bitte dort klären.</p>` : ''}
        ${pre.locked_matches.length ? `<p class="bad-text">Gesperrte Konten mit gleichem Namen gefunden. Ist es dieselbe Person: Konto erst unter Mitarbeiter & Zugänge aktivieren, dann hier zuordnen. Ist es eine andere Person: trotzdem neu anlegen.</p>${pre.locked_matches.map((m) => `<label>${esc(m.name)} (gesperrtes Konto Nr. ${esc(m.user_id)})<select name="x:${esc(m.staff_ref)}"><option value="skip">Jetzt nicht</option><option value="create">Andere Person – trotzdem neu anlegen</option>${pre.unlinked.map((u) => `<option value="${u.id}">Vorhandenes Konto: ${esc(u.display_name)} (${esc(u.username)})</option>`).join('')}</select></label>`).join('')}` : ''}
        ${pre.role_changes.length ? `<p><b>Rollen ändern sich:</b></p><ul class="plain">${pre.role_changes.map((r) => `<li>${esc(r.name)} – ${esc(r.branch)}: ${esc(r.from_roles.map((x) => roleName[x]).join(', ') || 'kein Zugang')} → ${esc(r.to_roles.map((x) => roleName[x]).join(', ') || 'kein Zugang')}${r.new_lead ? ' <b>(neue Leitungsrechte)</b>' : ''}</li>`).join('')}</ul>` : ''}
        ${pre.locks.length ? `<p><b>Werden gesperrt:</b> ${pre.locks.map((l) => esc(l.name)).join(', ')}</p>` : ''}
        ${pre.unlinked.length ? `<p class="note">Ohne POS-Verknüpfung (der Abgleich ändert und sperrt sie nicht): ${pre.unlinked.map((l) => esc(l.display_name)).join(', ')}</p>` : ''}
        ${pre.fresh.length ? `<p>Neu im POS – bitte je Person wählen:</p>${pre.fresh.map((f) => `<label>${esc(f.name)} · ${esc(roleName[f.role])}<select name="p:${esc(f.staff_ref)}"><option value="skip">Jetzt nicht</option><option value="create">Neues Konto anlegen</option>${pre.unlinked.map((u) => `<option value="${u.id}">Vorhandenes Konto: ${esc(u.display_name)} (${esc(u.username)})</option>`).join('')}</select></label>`).join('')}` : '<p>Keine neuen Personen.</p>'}
        ${pre.lock > 0 && (pre.lock === pre.linked_active || (pre.lock > 3 && pre.lock * 2 > pre.linked_active)) ? '<label class="check"><input type="checkbox" name="confirm_mass_lock" required> Ich habe im POS und bei der Filialzuordnung geprüft, dass diese Konten gesperrt werden sollen</label>' : ''}
        <button class="primary">Jetzt abgleichen</button></form>
        ${pre.pos_roles.length ? `<form data-submit="pos-roles" data-id="${c.company_id}" class="form"><h3>Rollen-Zuordnung POS → Academy</h3><p class="note">Ohne Zuordnung behalten vorhandene Konten ihre Rollen; neue Konten werden Mitarbeiter.</p>${pre.pos_roles.map((r) => `<label>POS-Rolle „${esc(r)}“<select name="r:${esc(r)}"><option value="">nicht zuordnen</option>${Object.entries(roleName).map(([k, v]) => `<option value="${k}" ${pre.role_map[r] === k ? 'selected' : ''}>${esc(v)}</option>`).join('')}</select></label>`).join('')}<button class="secondary">Zuordnung speichern</button></form>` : ''}` : ''}</section>`; }).join('')}`;
}

// --- Router ----------------------------------------------------------------------------
async function route() {
  renderSeq++;
  if (!S.me) return viewStart();
  if (S.me.must_change_password) return viewPassword();
  const [, a, b, c, d] = (location.hash || '#/shift').split('/');
  if (!S.me.branches.some((x) => x.id === S.branch)) { S.branch = S.me.branches[0]?.id; localStorage.setItem('fh_branch', S.branch); }
  if (!S.branch) return shell('<section class="card">Keiner Filiale zugeordnet. Bitte Betreiber kontaktieren.</section>', { tabs: false });
  switch (a) {
    case 'home': return viewHome();
    case 'me': return viewMyArea();
    case 'complaints': return viewComplaints(b);
    case 'academy': return viewAcademy();
    case 'tasks': return viewTaskList(b);
    case 'myproblems': return viewMyProblems();
    case 'waste': return viewWaste();
    case 'report': return viewReportHub();
    case 'hold': return viewHold();
    case 'photocontrols': return b ? viewPhotoControl(b) : viewPhotoControls();
    case 'pestpoints': return viewPestPoints();
    case 'quality': return b ? viewQualityCheck(b) : viewQuality();
    case 'devices': return b ? viewDeviceDefect(b) : viewDevices();
    case 'learn': return b ? viewCourse(b) : viewLearn();
    case 'exam': return viewExam(b);
    case 'timer': return viewTimer();
    case 'inventory': return viewInventory();
    case 'daily': return viewDaily(b);
    case 'pest': return viewPest();
    case 'handbook': return viewHandbook();
    case 'marinade': return viewMarinade();
    case 'more': return viewMore();
    case 'welcome': return viewWelcome();
    case 'controls': return viewControls();
    case 'control': return viewControl(b);
    case 'receive': return viewReceive();
    case 'chem': return viewChem();
    case 'train': return b === 'certs' ? viewTrain(true) : b ? viewTrainModule(b) : viewTrain();
    case 'texam': return viewTrainExam(b);
    case 'final': return b === 'exam' ? viewFinalExam(c) : viewFinal();
    case 'help': return viewHelp();
    case 'drive': return b ? viewDriveCheck(b, c) : viewDrive();
    case 'drafts': return viewDrafts();
    case 'taskhelp': return viewTaskHelp(b);
    case 'allergens': return viewAllergens();
    case 'cleaning': return viewCleaning();
    case 'task': return viewTask(b);
    case 'goods': return viewGoods();
    case 'oil': return viewOil();
    case 'problem': return viewProblem(b);
    case 'sop': return viewSop(b);
    case 'manage': return viewManage(b, c ? (d ? `${c}/${d}` : c) : undefined);
    default: return viewShift();
  }
}

async function loadMe() {
  try { S.me = await get('/api/me'); } catch { S.me = null; }
  if (S.me && S.me.lang && !localStorage.getItem('fh_lang')) setLang(S.me.lang);
}

// --- Ereignisse ----------------------------------------------------------------------
document.addEventListener('click', async (ev) => {
  if (ev.target.closest('a, button, label.photo-btn')) S.flash = null;
  const el = ev.target.closest('[data-action]');
  if (!el) return;
  const A = el.dataset.action;
  if (el.tagName === 'BUTTON' && el.closest('form') && el.type === 'submit') return;
  ev.preventDefault();
  try {
    if (A === 'set-lang') { setLang(el.dataset.lang); return route(); }
    if (A === 'demo') { await post('/api/demo/session', { persona: el.dataset.persona }); await loadMe(); S.branch = S.me.branches[0]?.id; localStorage.setItem('fh_branch', S.branch); location.hash = el.dataset.persona.startsWith('employee') ? '#/shift' : '#/manage/dashboard'; return route(); }
    if (A === 'speak-lang') { const old = S.lang; S.lang = el.dataset.lang; speak(el.dataset.text); S.lang = old; return; }
    if (A === 'folder-confirm') { const known = Number(el.dataset.known), found = Number(el.dataset.found), miss = known - found; if (!confirm(`Ist das sicher der richtige Ordner und keine Kopie?\n${el.dataset.path}`) || (miss && !confirm(`Es fehlen ${miss} Dateien. Trotzdem bestätigen?`))) return; await post('/api/admin/upload-folder/confirm', { path: el.dataset.path, known, found, ...(miss ? { missing_ok: miss } : {}) }); S.flash = { type: 'ok', text: 'Ordner bestätigt.' }; return route(); }
    if (A === 'office-sign-withdraw') { if (!confirm('Diesen Vertrag zurückziehen? Der Link zum Unterschreiben wird ungültig.')) return; await post('/api/office-sign/withdraw', { id: el.dataset.id }); S.flash = { type: 'ok', text: 'Zurückgezogen.' }; return route(); }
    if (A === 'std-approve') { await post(`/api/quality/standards/${el.dataset.id}/approve`); S.flash = { type: 'ok', text: 'Freigegeben.' }; return route(); }
    if (A === 'switch-branch') { S.branch = Number(el.dataset.id); try { localStorage.setItem('fh_branch', S.branch); } catch {} }
    if (A === 'drive-shift') { S.driveShift = el.dataset.shift; return route(); }
    if (A === 'sync-now') { await syncNow(true); return route(); }
    if (A === 'draft-discard') { if (!confirm(tr('draft_discard_q'))) return; await Drafts.deleteDraft(el.dataset.id); await refreshDrafts(); return route(); }
    if (A === 'driver-off') { await post(`/api/drivers/${el.dataset.id}/deactivate`, { branch: S.branch }); S.flash = { type: 'ok', text: tr('saved') }; return route(); }
    if (A === 'registration-back') { S.regPos = null; return route(); }
    if (A === 'logout') { await post('/api/logout'); S.me = null; S.pos = null; S.controlCode = null; S.regPos = null; S.vacDraft = null; S.cmpDraft = null; /* Einladungscodes und POS-Vorschau nicht im Speicher lassen */ location.hash = ''; return route(); }
    if (A === 'set-shift') { S.shift = el.dataset.shift; localStorage.setItem('fh_shift', S.shift); S.photo = null; return route(); }
    if (A === 'speak') return speak(el.dataset.text);
    if (A === 'back') return history.back();
    if (A==='pc-start'||A==='pc-point') {
      const r=await post(`/api/photo-controls/${A==='pc-start'?'task':'point'}/${el.dataset.id}`);
      location.hash='#/photocontrols/'+r.id;return;
    }
    if(A==='pc-open-camera'){
      if(!document.getElementById('pc-privacy')?.checked)throw Error(tr('pc_privacy'));
      const video=document.getElementById('pc-video');
      try{await openPhotoCamera(video);if(video.isConnected){video.hidden=false;document.getElementById('pc-take').disabled=false;}}catch{throw Error(tr('pc_camera_error'));}return;
    }
    if(A==='pc-take'){
      if(!document.getElementById('pc-privacy')?.checked)throw Error(tr('pc_privacy'));
      el.disabled=true;
      try{const photo=await capturePhoto(document.getElementById('pc-video'));stopPhotoCamera();await api('POST',`/api/photo-controls/${el.dataset.id}/capture?slot=${el.dataset.slot}&privacy=1`,photo,'image/png');return route();}
      catch(e){stopPhotoCamera();showError(e);return;}
    }
    if (A === 'complete') { el.disabled = true; el.dataset.busy = '1'; return completeTask(el.dataset.id); }
    if (A === 'learn-step') { await post(`/api/courses/${el.dataset.id}/progress`, { lang: el.dataset.lang, step: Number(el.dataset.step) }); return route(); }
    if (A === 'camera-scan') return startCameraScan();
    if (A === 'open-link') { if (confirmLink(el.dataset.url)) window.open(el.dataset.url, '_blank', 'noopener,noreferrer'); return; }
    if (A === 'print') return window.print();
    if (A === 'tpl-move') { await post(`/api/templates/${el.dataset.id}/move`, { dir: el.dataset.dir }); return route(); }
    if (A === 'tpl-photo') { await api('PATCH', `/api/templates/${el.dataset.id}`, { requires_photo: el.dataset.val === '1' }); return route(); }
    if (A === 'chem-approve') { await post(`/api/cleaning-products/${el.dataset.id}/approve`); S.flash = { type: 'ok', text: 'Freigegeben.' }; return route(); }
    if (A === 'ctl-extra') { const r = await post(`/api/controls/lists/${el.dataset.id}/extra`); location.hash = `#/control/${r.id}`; return; }
    if (A === 'alert-ack') { await post(`/api/stock/alerts/${el.dataset.id}/ack`); S.flash = { type: 'ok', text: tr('saved') }; return route(); }
    if (A === 'order-cancel') { await post(`/api/stock/orders/${el.dataset.id}/cancel`); S.flash = { type: 'ok', text: tr('saved') }; return route(); }
    if (A === 'note-read') { await post(`/api/notifications/${el.dataset.id}/read`); return route(); }
    if (A === 'order-mail') { location.href = `mailto:${encodeURIComponent(S.orderEmail || '')}?subject=${encodeURIComponent(S.orderSubject || '')}&body=${encodeURIComponent(S.orderText || '')}`; return; }
    if (A === 'order-share') { if (navigator.share) { try { await navigator.share({ title: S.orderSubject, text: S.orderText }); } catch {} } else location.href = `https://wa.me/?text=${encodeURIComponent(S.orderText || '')}`; return; }
    if (A === 'order-copy') { try { await navigator.clipboard.writeText(S.orderText || ''); S.flash = { type: 'ok', text: 'Bestellliste kopiert' }; } catch { S.flash = { type: 'error', text: 'Kopieren nicht möglich – Text markieren und kopieren' }; } return route(); }
    if (A === 'train-approval') { await post(`/api/admin/train/modules/${el.dataset.id}/approval`, { approve: el.dataset.val === '1' }); S.flash = { type: 'ok', text: tr('saved') }; return route(); }
    if (A === 'purchasing-module') { await api('PUT', '/api/purchasing/module', { branch: S.branch, on: el.dataset.on === '1' }); S.flash = { type: 'ok', text: tr('saved') }; return route(); }
    if (A === 'train-step') { const r = await post(`/api/train/modules/${el.dataset.id}/steps/${el.dataset.i}/done`, { branch: S.branch }); if (r.learned) S.flash = { type: 'ok', text: tr('learned_ok') }; return route(); }
    if (A === 'final-start') { const r = await post('/api/train/final/start', { branch: S.branch, lang: S.lang }); location.hash = `#/final/exam/${r.attempt_id}`; return; }
    if (A === 'train-start') { const r = await post(`/api/train/modules/${el.dataset.id}/start`, { branch: S.branch, lang: S.lang }); location.hash = `#/texam/${r.attempt_id}`; return; }
    if (A === 'health-upload') { const f = document.getElementById('health-upload'); if (f) { f.elements.type.value = el.dataset.type; f.scrollIntoView({ behavior: 'smooth', block: 'start' }); f.elements.issued_on.focus({ preventScroll: true }); } return; }
    if (A === 'staff-reset') { if (!confirm(`Neuen Code für ${el.dataset.name} erzeugen? Das bisherige Passwort gilt dann nicht mehr.`)) return; const r = await post(`/api/staff/${el.dataset.id}/reset`); S.lastInvite = { name: el.dataset.name, ...r }; S.flash = { type: 'ok', text: 'Neuer Code erstellt – altes Passwort ist ungültig.' }; return route(); }
    if (A === 'staff-active') { await post(`/api/staff/${el.dataset.id}/active`, { active: el.dataset.val === '1' }); S.flash = { type: 'ok', text: tr('saved') }; return route(); }
    if (A === 'complaint-unlock') { if (!confirm('Hast du persönlich geklärt, dass die Person ihren Code selbst eingelöst und ihr Passwort geändert hat?')) return; await post(`/api/complaints/${el.dataset.id}/unlock`, { mark: Number(el.dataset.mark) }); S.flash = { type: 'ok', text: 'Freigegeben. Die Person sieht die Beschwerde wieder.' }; return route(); }
    if (A === 'time-stamp') { const act = el.dataset.do; if (act === 'end' && !confirm(tr('time_end_ask'))) return; el.disabled = true; try { const r = await post('/api/my/time', { action: act, branch: S.branch }); S.flash = { type: r.forgotten ? 'error' : 'ok', text: tr(r.forgotten ? 'time_forgotten' : 'time_saved') }; } finally { el.disabled = false; } return route(); }
    if (A === 'shift-remove') { if (!confirm(`Diese Schicht entfernen?\n\n${el.dataset.who}`)) return; await post(`/api/plan/shifts/${el.dataset.id}/remove`, { branch: S.branch }); S.flash = { type: 'ok', text: 'Schicht entfernt.' }; return route(); }
    if (A === 'plan-copy') { const r = await post('/api/plan/copy', { branch: S.branch, week: el.dataset.week }); S.flash = { type: r.skipped.length ? 'error' : 'ok', text: `${r.copied} ${r.copied === 1 ? 'Schicht' : 'Schichten'} als Entwurf übernommen.${r.skipped.length ? ` Nicht übernommen: ${r.skipped.map((x) => `${x.name} am ${x.date.split('-').reverse().join('.')} (${x.why})`).join(', ')}.` : ''}` }; return route(); }
    if (A === 'plan-publish') { const r = await post('/api/plan/publish', { branch: S.branch, week: el.dataset.week }); S.flash = { type: 'ok', text: `${r.published} ${r.published === 1 ? 'Schicht' : 'Schichten'} veröffentlicht. Die Personen sind informiert.` }; return route(); }
    if (A === 'vacation-withdraw') { if (!confirm(tr('vac_withdraw_ask'))) return; await post(`/api/my/vacations/${el.dataset.id}/withdraw`); S.flash = { type: 'ok', text: tr('vac_withdrawn') }; return route(); }
    if (A === 'pos-unlink') { if (!confirm(`POS-Verknüpfung von ${el.dataset.name} lösen? Konto und Rollen bleiben, aber der POS-Abgleich ändert und sperrt es nicht mehr.`)) return; await post(`/api/pos/staff/${el.dataset.id}/unlink`); if (S.pos) S.pos.preview = {}; S.flash = { type: 'ok', text: 'POS-Verknüpfung gelöst' }; return route(); }
    if (A === 'presence') { await post('/api/presence', { branch: S.branch, shift: S.shift }); S.flash = { type: 'ok', text: tr('saved') }; return route(); }
    if (A === 'task-start') { await post(`/api/tasks/${el.dataset.id}/start`); return route(); }
    if (A === 'clean-log') { await post('/api/cleaning/log', { branch: S.branch, area: el.dataset.area }); S.flash = { type: 'ok', text: tr('saved') }; return route(); }
    if (A === 'presence-set') { await post('/api/presence', { branch: S.branch, shift: el.dataset.shift, user_id: Number(el.dataset.user), status: el.dataset.status }); S.flash = { type: 'ok', text: 'Besetzung geändert – Aufgaben neu verteilt' }; return route(); }
    if (A === 'task-return') { const note = document.getElementById('return-' + el.dataset.id)?.value; await post(`/api/tasks/${el.dataset.id}/return`, { note }); S.flash = { type: 'ok', text: 'Zur Nacharbeit zurückgegeben' }; return route(); }
    if (A === 'onboarding-confirm') { await post('/api/onboarding/confirm', { branch: S.branch }); S.flash = { type: 'ok', text: tr('saved') }; return route(); }
    if (A === 'tpl-role') { await api('PATCH', `/api/templates/${el.dataset.id}`, { role: el.dataset.val }); return route(); }
    if (A === 'tpl-active') { await api('PATCH', `/api/templates/${el.dataset.id}`, { active: el.dataset.val === '1' }); return route(); }
    if (A === 'signoff') { await post('/api/signoffs', { branch: S.branch, user_id: Number(el.dataset.user), course_id: Number(el.dataset.course) }); S.flash = { type: 'ok', text: 'Praktische Freigabe gespeichert' }; return route(); }
    if (A === 'timer-start') { await post('/api/timers', { branch: S.branch, product_id: Number(el.dataset.id), kind: el.dataset.kind }); return route(); }
    if (A === 'timer-end') { await post(`/api/timers/${el.dataset.id}/end`, { action: el.dataset.end }); S.flash = { type: 'ok', text: tr('saved') }; return route(); }
    if (A === 'plan-remove') { planDraft.list = planDraft.list.filter((a) => !(a.station_id === Number(el.dataset.station) && a.user_id === Number(el.dataset.user))); S.planLocal = true; return route(); }
    if (A === 'plan-save') { await api('PUT', '/api/positions', { branch: S.branch, date: el.dataset.date, shift: el.dataset.shift, assignments: planDraft.list }); planDraft = null; S.flash = { type: 'ok', text: 'Positionsplan gespeichert' }; return route(); }
    if (A === 'sop-publish') { await post(`/api/admin/sops/${el.dataset.id}/publish`, { version_no: Number(el.dataset.version) }); S.flash = { type: 'ok', text: 'Freigegeben' }; return route(); }
  } catch (e) { showError(e); }
});

// Link-Bestätigung ohne Browser-Dialog: zweiter Klick innerhalb von 5 s öffnet
let linkArmed = null;
function confirmLink(url) {
  if (linkArmed === url) { linkArmed = null; return true; }
  linkArmed = url; S.flash = { type: 'ok', text: `Noch einmal tippen, um ${new URL(url).hostname} zu öffnen.` };
  setTimeout(() => { linkArmed = null; }, 5000);
  route();
  return false;
}

for (const art of ['input', 'change']) document.addEventListener(art, (ev) => { const f = ev.target.form; if (f?.elements.start_fold && ['date', 'start', 'end'].includes(ev.target.name)) syncFold(f); });
document.addEventListener('change', async (ev) => {
  const el = ev.target.closest('[data-change]');
  if (!el) return;
  const C = el.dataset.change;
  if (C === 'office-sign-tpl') { S.signDraft = Object.fromEntries(new FormData(el.form)); S.signTpl = el.value; return route(); }
  try {
    if (C === 'complaint-category') { const box = document.getElementById('cmp-levels'); box.hidden = !el.value; box.querySelector('div').innerHTML = el.value ? cmpLevels(S.cmpOptions[el.value]) : ''; return; } // nosemgrep – Texte laufen durch esc()
    if (C === 'role-target') { el.form.querySelector('[data-target]').textContent = el.value ? el.selectedOptions[0].text.trim() : ''; return; } // lange Namen sind im Feld abgeschnitten
    if (C === 'lang') { setLang(el.value); return route(); }
    if (C === 'branch') { S.branch = Number(el.value); localStorage.setItem('fh_branch', S.branch); return route(); }
    if (C === 'ctl-assign') { await post(`/api/controls/runs/${el.dataset.id}/assign`, { user_id: Number(el.value) }); S.flash = { type: 'ok', text: tr('saved') }; return route(); }
    if (C === 'item-rhythm') { await api('PUT', `/api/items/${el.dataset.id}/rhythm`, { branch: S.branch, rhythm: el.value }); S.flash = { type: 'ok', text: tr('saved') }; return route(); }
    if (C === 'staff-role') {
      const row = el.closest('[data-user]');
      const roles = [...row.querySelectorAll('input[data-change=staff-role]:checked')].map((x) => x.value);
      const r = await api('PUT', `/api/staff/${row.dataset.user}/roles`, { branch: S.branch, roles }); S.flash = { type: 'ok', text: tr('saved') + (r.new_code_needed ? ' Die Person braucht einen neuen Code: Bitte hier „Passwort zurücksetzen“ antippen.' : '') }; return route();
    }
    if (C === 'tpl-zone') { await api('PATCH', `/api/templates/${el.dataset.id}`, { zone: el.value }); S.flash = { type: 'ok', text: tr('saved') }; return route(); }
    if (C === 'tpl-product') { await api('PATCH', `/api/templates/${el.dataset.id}`, { cleaning_product_id: el.value }); S.flash = { type: 'ok', text: tr('saved') }; return route(); }
    if (C === 'tpl-agent') { await api('PATCH', `/api/templates/${el.dataset.id}`, { cleaning_agent: el.value }); S.flash = { type: 'ok', text: tr('saved') }; return route(); }
    if (C === 'task-assign') { await post(`/api/tasks/${el.dataset.id}/assign`, { user_id: el.value ? Number(el.value) : null }); S.flash = { type: 'ok', text: 'Zuständigkeit geändert' }; return route(); }
    if (C === 'marinade-recipe') { marinadeSel.recipe = el.value; return route(); }
    if (C === 'marinade-kg') { marinadeSel.kg = el.value; marinadeSel.meat = el.form?.meat_item_id?.value; lastBatch = null; return route(); }
    if (C === 'observe-station') { observeSel.station = el.value; return route(); }
    if (C === 'tpl-station') { await api('PATCH', `/api/templates/${el.dataset.id}`, { station_id: el.value || null }); S.flash = { type: 'ok', text: tr('saved') }; return route(); }
    if (C === 'sop-review') { await api('PATCH', `/api/admin/sops/${el.dataset.id}`, { safety_review: el.value }); S.flash = { type: 'ok', text: tr('saved') }; return route(); }
    if (C === 'check-step') {
      const card = el.closest('.task-card');
      const all = [...card.querySelectorAll('[data-change=check-step]')];
      S.checked = S.checked || {};
      S.checked[el.dataset.task] = all.filter((x) => x.checked).map((x) => Number(x.dataset.step)); // bleibt erhalten, wenn danach ein Foto geladen wird
      card.querySelector('.done-btn')?.classList.toggle('waiting', !all.every((x) => x.checked));
      return;
    }
    if (C === 'photo') {
      const f = el.files?.[0];
      if (!f) return;
      const label = el.closest('.photo-field');
      label?.classList.add('busy');
      const purpose = el.dataset.purpose;
      const apiPurpose = purpose.startsWith('oil-') ? 'oil' : purpose.startsWith('sop') ? 'sop' : ['fuel', 'interior', 'before'].includes(purpose) ? 'evidence' : purpose;
      const preview = f.type.startsWith('image/') ? URL.createObjectURL(f) : null;
      try {
        const r = await uploadPhoto(f, apiPurpose);
        S.photo = { id: r.id, purpose, preview };
      } catch (e) {
        // Ohne Netz: Foto nur in Formularen mit Entwurfs-Funktion auf dem Gerät behalten – es gilt erst nach dem Senden.
        if (e?.status !== 0 || !el.closest('[data-draft]') || !Drafts.available()) { label?.classList.remove('busy'); throw e; }
        S.photo = { offline: true, blob: f.type === 'application/pdf' ? f : await shrinkImage(f), apiPurpose, purpose, preview };
      }
      S.photos[purpose] = S.photo;
      label?.classList.remove('busy'); label?.classList.add('ready');
      const span = label?.querySelector('.photo-btn span'); if (span) span.textContent = S.photo.offline ? tr('photo_offline') : tr('photo_ok');
      if (S.photo.preview && label && !label.querySelector('img')) { const img = document.createElement('img'); img.className = 'thumb'; img.src = S.photo.preview; img.alt = ''; label.appendChild(img); }
    }
  } catch (e) { showError(e); }
});

document.addEventListener('submit', async (ev) => {
  const form = ev.target;
  const kind = form.dataset.submit;
  if (!kind) return;
  ev.preventDefault();
  const fd = Object.fromEntries(new FormData(form));
  const submitter = ev.submitter;
  const btns = form.querySelectorAll('button');
  btns.forEach((b) => { if (!b.disabled) { b.disabled = true; b.dataset.busy = '1'; } });
  const hashBefore = location.hash;
  try {
    switch (kind) {
      case 'self-registration':
        await post('/api/registration', { name: fd.name, email: fd.email, lang: S.lang });
        S.flash = { type: 'ok', text: tr('registration_received') }; break;
      case 'verify-registration': {
        const token = location.hash.split('/')[2];
        await post('/api/registration/verify', { token });
        history.replaceState(null, '', location.pathname);
        S.flash = { type: 'ok', text: tr('registration_verified') }; return route();
      }
      case 'registration-approve':
      case 'registration-resend': {
        const r = await post(`/api/admin/registrations/${form.dataset.id}/${kind === 'registration-approve' ? 'approve' : 'resend'}`, { ...fd, confirm_locked: !!fd.confirm_locked });
        await loadMe(); S.regPos = null;
        S.flash = { type: r.mail_sent ? 'ok' : 'error', text: r.mail_sent ? 'Aktivierungslink an Versand übergeben.' : 'Konto freigegeben, Versand fehlgeschlagen. Bitte erneut senden.' }; break;
      }
      case 'registration-reject':
        if (!confirm('Mitarbeiterantrag wirklich ablehnen?')) return;
        await post(`/api/admin/registrations/${form.dataset.id}/reject`); await loadMe();
        S.flash = { type: 'ok', text: 'Antrag abgelehnt.' }; break;
      case 'login': await post('/api/login', fd); await loadMe(); location.hash = '#/shift'; break;
      case 'redeem':
        if (fd.password !== fd.password2) throw new ApiError(400, { message: tr('passwords_differ') });
        await post('/api/invite/redeem', { code: fd.code, password: fd.password }); await loadMe(); location.hash = '#/welcome'; break;
      case 'change-password':
        if (fd.new_password !== fd.new_password2) throw new ApiError(400, { message: tr('passwords_differ') });
        await post('/api/password', { old_password: fd.old_password, new_password: fd.new_password }); await loadMe(); S.flash = { type: 'ok', text: tr('saved') }; location.hash = '#/welcome'; break;
      case 'certificate':
        await post('/api/certificates', { branch: S.branch, type: fd.type, issued_on: fd.issued_on, valid_until: fd.valid_until, media_id: S.photo?.purpose === 'certificate' ? S.photo.id : undefined });
        S.photo = null; S.flash = { type: 'ok', text: 'Nachweis gesendet – die Leitung prüft ihn.' }; break;
      case 'staff-new': {
        const r = await post('/api/staff', { branch: S.branch, username: fd.username, display_name: fd.display_name, role: fd.role });
        S.lastInvite = { name: fd.display_name, ...r }; S.flash = { type: 'ok', text: 'Konto angelegt – Einladungscode weitergeben.' }; break;
      }
      case 'metro-assign': await post('/api/metro/assignments',{branch:S.branch,user_id:Number(fd.user_id),due_on:fd.due_on,renewal_months:Number(fd.renewal_months)}); S.flash={type:'ok',text:tr('saved')}; break;
      case 'metro-cancel': if(!confirm('METRO-Zuweisung aufheben?')) return; await post(`/api/metro/assignments/${form.dataset.id}/cancel`); S.flash={type:'ok',text:tr('saved')}; break;
      case 'metro-resources': await api('PUT','/api/admin/metro-resources',fd); S.flash={type:'ok',text:tr('saved')}; break;
      case 'cert-review': await post(`/api/certificates/${form.dataset.id}/review`, { status: submitter?.value, note: fd.note }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'cert-followup': await post('/api/certificates/followup', { branch: S.branch, user_id: Number(form.dataset.user), issued_on: fd.issued_on }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'office-sign-send': {
        // eigene Nummer je Formular: ein zweiter Klick nach Netzabbruch verschickt nicht doppelt
        // Die Nummer gehört zu genau diesem Inhalt: derselbe Auftrag noch einmal (Netzabbruch) verschickt nicht doppelt; geänderte Angaben bekommen eine neue Nummer
        S.signDraft = fd;
        const print = JSON.stringify(fd);
        if (!S.signRef || S.signRef.print !== print) S.signRef = { print, ref: `ACA-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}` };
        const values = Object.fromEntries(Object.entries(fd).filter(([k]) => k.startsWith('v_')).map(([k, v]) => [k.slice(2), v]));
        const out = await post('/api/office-sign/send', { ref: S.signRef.ref, templateId: fd.templateId, values, signers: [{ name: fd.name, email: fd.email, lang: fd.lang }] });
        S.signDraft = null; S.signRef = null;
        S.flash = out.mailFailed && out.mailFailed.length
          ? { type: 'error', text: `Der Vertrag ist angelegt, aber die E-Mail an ${out.mailFailed.join(', ')} konnte nicht zugestellt werden. Bitte im Digital Office prüfen (Adresse, Postfach) und dort erneut senden.` }
          : { type: 'ok', text: 'Gesendet. Die Person bekommt eine E-Mail mit dem Link zum Unterschreiben.' };
        break;
      }
      case 'cert-links': await api('PUT', '/api/admin/cert-links', { branch: S.branch, ifsg43: { url: fd.ifsg_url, text: fd.ifsg_text }, metro_hygiene: { url: fd.metro_url, text: fd.metro_text } }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'problem': {
        const body = { description: fd.description, category: fd.category, priority: fd.critical ? 'critical' : 'normal', media_id: S.photo?.purpose === 'problem' ? S.photo.id : undefined };
        if (form.dataset.task) await post(`/api/tasks/${form.dataset.task}/problem`, body); else await post('/api/problems', { ...body, branch: S.branch });
        S.photo = null; S.flash = { type: 'ok', text: tr('problem_sent') }; location.hash = '#/shift'; break;
      }
      case 'exam': {
        const id = form.dataset.id;
        const qsList = (await get(`/api/courses/${id}/exam?lang=${form.dataset.lang}`)).questions;
        const answers = qsList.map((q) => Number(fd['q' + q.index]));
        const r = await post(`/api/courses/${id}/exam`, { branch: S.branch, lang: form.dataset.lang, answers });
        return viewExamResult(id, r, qsList);
      }
      case 'control': {
        // Positionen aus dem Formular lesen (kein zusätzlicher Abruf – funktioniert auch ohne Netz)
        const lines = Object.keys(fd).filter((k) => k.startsWith('qty_')).map((k) => { const id = Number(k.slice(4)); return { item_id: id, qty: fd[k], marinated_at: fd['mat_' + id] || '' }; });
        const res = await sendOrDraft({ kind: 'control', label: form.dataset.label || tr('control_lists'), url: `/api/controls/runs/${form.dataset.id}`,
          body: { lines, temperature: fd.temperature }, photos: { media_id: S.photos.evidence || (S.photo?.purpose === 'evidence' ? S.photo : null) } });
        S.photo = null; S.photos = {};
        if (res.draft) { location.hash = '#/drafts'; return; }
        const parts = [tr('saved')];
        if (res.critical?.length) parts.push(`${tr('critical_zero')}: ${res.critical.join(', ')}`);
        if (res.temp_alarm) parts.push(`${tr('temp_too_high')} (max. ${res.temp_max} °C)`);
        if (res.below?.length) parts.push(`${tr('below_min')}: ${res.below.join(', ')}`);
        S.flash = { type: res.temp_alarm || res.critical?.length ? 'error' : res.below?.length ? 'warn' : 'ok', text: parts.join(' · ') };
        location.hash = '#/controls'; return;
      }
      case 'ctl-list': {
        await api('PUT', `/api/controls/lists/${form.dataset.id}`, { schedule: fd.schedule, weekday: fd.weekday, interval_days: fd.interval_days, start_date: fd.start_date, due_times: fd.due_times, photo_required: !!fd.photo_required, active: !!fd.active });
        S.flash = { type: 'ok', text: tr('saved') }; break;
      }
      case 'ctl-item': {
        const body = { unit: fd.unit, min_qty: fd.min_qty, urgent_below: fd.urgent_below, target_qty: fd.target_qty, supplier: fd.supplier, article_no: fd.article_no, pack_info: fd.pack_info, critical: !!fd.critical, ean: fd.ean, cover_days: fd.cover_days };
        if (S.photo?.purpose === 'product') { body.image_media_id = S.photo.id; S.photo = null; }
        await api('PUT', `/api/controls/items/${form.dataset.id}`, body); S.flash = { type: 'ok', text: tr('saved') }; break;
      }
      case 'ctl-item-new': await post(`/api/controls/lists/${form.dataset.id}/items`, { name: fd.name, unit: fd.unit, min_qty: fd.min_qty }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'ctl-review': await post(`/api/controls/runs/${form.dataset.id}/review`, { ok: submitter?.value !== 'rework', note: fd.note }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'hygiene': {
        const answers = Object.fromEntries(['clothes', 'shoes', 'hair', 'beard', 'nails', 'no_polish', 'jewelry', 'hands', 'wounds', 'no_ban', 'private_items', 'rules'].map((k) => [k, fd[k]]));
        const r = await sendOrDraft({ kind: 'hygiene', label: tr('hygiene_title'), url: '/api/hygiene', body: { branch: S.branch, shift: S.shift, answers } });
        if (r.draft) { location.hash = '#/drafts'; return; }
        S.flash = { type: r.all_ok ? 'ok' : 'warn', text: r.all_ok ? tr('saved') : tr('hygiene_intro') }; break;
      }
      case 'vehicle': {
        const keys = (form.dataset.keys || '').split(',');
        const answers = Object.fromEntries(keys.map((k) => [k, fd[k]]));
        const r = await sendOrDraft({ kind: 'vehicle', label: `${form.dataset.label} · ${tr(form.dataset.kind === 'start' ? 'dv_start' : 'dv_end')}`, url: '/api/drivers/checks',
          body: { branch: S.branch, vehicle_id: Number(form.dataset.vehicle), shift: form.dataset.shift, kind: form.dataset.kind, answers, fuel_level: fd.fuel_level, note: fd.note },
          photos: { fuel_media_id: S.photos.fuel, interior_media_id: S.photos.interior } });
        S.photo = null; S.photos = {};
        if (r.draft) { location.hash = '#/drafts'; return; }
        S.flash = r.blocked ? { type: 'error', text: tr('dv_blocked_now') } : r.defects?.length ? { type: 'warn', text: tr('dv_defect_sent') } : { type: 'ok', text: tr('saved') };
        location.hash = '#/drive'; return;
      }
      case 'zone-colors': await api('PUT', '/api/cleaning/colors', { branch: S.branch, scheme: { raw_poultry: fd.raw_poultry, food_contact: fd.food_contact, general: fd.general, wc: fd.wc } }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'driver-add': await post('/api/drivers', { branch: S.branch, user_id: Number(fd.user_id), licence_class: fd.licence_class, licence_checked_on: fd.licence_checked_on, licence_note: fd.licence_note }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'vehicle-new': await post('/api/vehicles', { branch: S.branch, label: fd.label, plate: fd.plate }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'vehicle-edit': await api('PUT', `/api/vehicles/${form.dataset.id}`, { label: fd.label, plate: fd.plate, active: !!fd.active }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'vehicle-unblock': await post(`/api/vehicles/${form.dataset.id}/unblock`, { note: fd.note }); S.flash = { type: 'ok', text: 'Fahrzeug wieder freigegeben.' }; break;
      case 'driver-settings': await api('PUT', '/api/drivers/settings', { branch: S.branch, licence_check_months: fd.licence_check_months }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'release': await post(`/api/readiness/${form.dataset.user}/release`, { branch: S.branch, prior_activity: !!fd.prior_activity, note: fd.note }); S.flash = { type: 'ok', text: 'Freigegeben.' }; break;
      case 'revoke': await post(`/api/readiness/${form.dataset.user}/revoke`, { branch: S.branch, note: fd.note }); S.flash = { type: 'ok', text: 'Freigabe entzogen.' }; break;
      case 'readiness-settings': await api('PUT', '/api/readiness/settings', { branch: S.branch, gate_release: !!fd.gate_release, gate_hygiene: !!fd.gate_hygiene, retention_days: fd.retention_days }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'hygiene-review': await post(`/api/hygiene/${form.dataset.id}/review`, { decision: submitter?.value }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'chem-edit': await api('PUT', `/api/cleaning-products/${form.dataset.id}`, { ...fd, ...(S.photos['sopchem-' + form.dataset.id]?.id ? { image_media_id: S.photos['sopchem-' + form.dataset.id].id } : {}) }); delete S.photos['sopchem-' + form.dataset.id]; S.flash = { type: 'ok', text: 'Gespeichert – Eintrag ist wieder Entwurf, bitte freigeben.' }; break;
      case 'chem-new': await post('/api/cleaning-products', { name: fd.name, manufacturer: fd.manufacturer }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'receive': {
        const r = await post(`/api/stock/orders/${form.dataset.id}/receive`, { qty: fd.qty, stock_after: fd.stock_after });
        S.flash = { type: 'ok', text: `${tr('saved')}${r.open_qty ? ` · offen: ${r.open_qty}` : ''}` }; break;
      }
      case 'order': await post('/api/stock/orders', { branch: S.branch, item_id: Number(form.dataset.item), qty: fd.qty, supplier: fd.supplier, expected_on: fd.expected_on }); S.flash = { type: 'ok', text: 'Bestellung erfasst – es wird nichts automatisch bestellt.' }; break;
      case 'ctl-temp': await api('PUT', '/api/controls/settings', { branch: S.branch, temp_max: fd.temp_max, temp_source: fd.temp_source }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'ctl-settings': await api('PUT', '/api/controls/settings', { branch: S.branch, use_within_hours: fd.use_within_hours, source: fd.source }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'train-exam': {
        const n = form.querySelectorAll('fieldset').length;
        const answers = [...Array(n)].map((_, i) => Number(fd['q' + i]));
        const r = await post(`/api/train/attempts/${form.dataset.id}/submit`, { answers, lang: S.lang });
        return viewTrainResult(form.dataset.module, r);
      }
      case 'order-bulk': {
        const lines = Object.keys(fd).filter((k) => /^q\d+$/.test(k) && Number(fd[k]) > 0).map((k) => ({ item_id: Number(k.slice(1)), qty: Number(fd[k]) }));
        await post('/api/stock/orders/bulk', { branch: S.branch, supplier: form.dataset.supplier, lines, expected_on: fd.expected_on });
        S.flash = { type: 'ok', text: `${lines.length} Positionen als bestellt erfasst` }; location.hash = '#/manage/reorder'; break;
      }
      case 'supplier-save': await api('PUT', '/api/suppliers', { branch: S.branch, ...fd }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'stock-settings': await api('PUT', '/api/stock/settings', { branch: S.branch, cover_days: fd.cover_days }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'ctl-import': {
        const file = form.querySelector('input[type=file]')?.files?.[0];
        const csv = file ? await file.text() : fd.csv;
        const r = await post(`/api/controls/lists/${form.dataset.id}/import`, { csv });
        S.flash = { type: 'ok', text: `Import: ${r.created} neu, ${r.updated} aktualisiert` }; break;
      }
      case 'final-exam': {
        const n = form.querySelectorAll('fieldset').length;
        const r = await post(`/api/train/final/attempts/${form.dataset.id}/submit`, { answers: [...Array(n)].map((_, i) => Number(fd['q' + i])), lang: S.lang });
        return viewFinalResult(r);
      }
      case 'help': S.helpQ = fd.q; return route();
      case 'train-signoff': await post(`/api/train/modules/${form.dataset.module}/signoff`, { branch: S.branch, user_id: Number(form.dataset.user), note: fd.note }); S.flash = { type: 'ok', text: 'Praktisch freigegeben – Zertifikat erstellt.' }; break;
      case 'train-module': {
        const lines = (v) => String(v || '').split('\n').map((x) => x.trim()).filter(Boolean);
        await api('PUT', `/api/train/modules/${form.dataset.id}`, { steps: { de: lines(fd.steps_de), en: lines(fd.steps_en), ar: lines(fd.steps_ar) }, video_url: fd.video_url, open_points: lines(fd.open_points),
          practical_required: !!fd.practical_required, reviewed_langs: [fd.rev_en && 'en', fd.rev_ar && 'ar'].filter(Boolean) });
        S.flash = { type: 'ok', text: tr('saved') }; break;
      }
      case 'train-question': {
        const content = {};
        for (const L of ['de', 'en', 'ar']) if ((fd[L + '_q'] || '').trim()) content[L] = { q: fd[L + '_q'], options: [fd[L + '_a'], fd[L + '_b'], fd[L + '_c']].filter((x) => (x || '').trim()), explain: fd[L + '_x'] };
        const body = { content, safety: !!fd.safety, status: fd.status };
        if (form.dataset.id) await api('PUT', `/api/train/questions/${form.dataset.id}`, body); else await post(`/api/train/modules/${form.dataset.module}/questions`, body);
        S.flash = { type: 'ok', text: tr('saved') }; break;
      }
      case 'scan': await doScan(fd.code); return;
      case 'receipt': {
        await post('/api/goods/receipts', { branch: S.branch, item_id: Number(fd.item_id), quantity: fd.quantity, batch: fd.batch, best_before: fd.best_before, temperature: fd.temperature,
          condition_ok: !!fd.condition_ok, decision: submitter?.value || 'accepted', reject_reason: fd.reject_reason, code: scanState?.raw,
          media_id: S.photo?.purpose === 'goods' ? S.photo.id : undefined });
        S.photo = null; scanState = null; S.flash = { type: 'ok', text: tr('saved') }; break;
      }
      case 'oil': {
        const purpose = 'oil-' + form.dataset.id;
        const r = await post(`/api/oil/${form.dataset.id}/event`, { type: submitter?.value || 'tpm', tpm: fd.tpm, temperature: fd.temperature, quality_ok: fd.quality_ok ?? '', media_id: S.photo?.purpose === purpose ? S.photo.id : undefined });
        S.photo = null; S.flash = r.status.blocked ? { type: 'error', text: tr('blocked_fryer') } : { type: 'ok', text: tr('saved') }; break;
      }
      case 'oil-change': {
        const purpose = 'oilchange-' + form.dataset.id;
        await post(`/api/oil/${form.dataset.id}/event`, { type: 'change', reason: fd.reason, quantity_l: fd.quantity_l, tpm: fd.tpm, temperature: fd.temperature, media_id: S.photo?.purpose === purpose ? S.photo.id : undefined });
        S.photo = null; S.flash = { type: 'ok', text: tr('saved') }; break;
      }
      case 'oil-import': {
        const rows = String(fd.csv || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean).map((l) => l.split(/[;,\t]/).map((x) => x.trim()))
          .filter((c) => c.length >= 3 && !/serien|serial/i.test(c[0])).map((c) => ({ device_serial: c[0], measured_at: c[1], tpm: c[2], temperature: c[3] ?? '' }));
        const r = await post('/api/oil/import', { branch: S.branch, rows, source: fd.test ? 'test' : 'import' });
        S.flash = { type: 'ok', text: `Import: ${r.imported} neu, ${r.duplicates} doppelt, ${r.invalid} ungültig${r.unknown_devices.length ? ', unbekannte Geräte: ' + r.unknown_devices.join(', ') : ''}${r.blocked.length ? ' · GESPERRT: ' + r.blocked.join(', ') : ''}` };
        break;
      }
      case 'count': { const r = await post('/api/stock/count', { branch: S.branch, item_id: Number(form.dataset.item), counted: fd.counted }); S.flash = { type: 'ok', text: `Inventur gebucht (Differenz ${r.diff})` }; break; }
      case 'hold': await post('/api/holds', { branch: S.branch, item_id: fd.item_id || null, item_name: fd.item_name, qty: fd.qty, source: fd.source, reason: fd.reason, media_id: S.photo?.purpose === 'evidence' ? S.photo.id : undefined }); S.photo = null; S.flash = { type: 'warn', text: tr('hold_done') }; return route();
      case 'pc-reset': await post(`/api/photo-controls/${form.dataset.id}/reset`,{owner_id:Number(fd.owner_id),note:fd.note});S.flash={type:'ok',text:tr('saved')};break;
      case 'pc-ai': await post(`/api/photo-controls/${form.dataset.id}/analyze`,{slot:Number(form.dataset.slot),no_people:!!fd.no_people});S.flash={type:'ok',text:tr('saved')};break;
      case 'pc-config': await api('PUT','/api/photo-controls/config',{branch:S.branch,enabled:true,views:Number(fd.views)});S.flash={type:'ok',text:tr('saved')};break;
      case 'pc-submit': await post(`/api/photo-controls/${form.dataset.id}/submit`,{result:fd.result,note:fd.note});S.flash={type:'ok',text:tr('pc_pending')};break;
      case 'pc-review': await post(`/api/photo-controls/${form.dataset.id}/review`,{decision:submitter.value,note:fd.note,no_people:!!fd.no_people});S.flash={type:'ok',text:tr('saved')};break;
      case 'pest-point': await post(`/api/pest/points/${form.dataset.id}/check`, { result: fd.result, note: fd.note, media_id: S.photo?.purpose === 'problem' ? S.photo.id : undefined }); S.photo = null; S.flash = { type: fd.result === 'ok' ? 'ok' : 'error', text: fd.result === 'ok' ? tr('saved') : tr('problem_sent') }; return route();
      case 'quality-check': await post('/api/quality/checks', { branch: S.branch, standard_id: Number(form.dataset.id), result: fd.result, deviation: fd.deviation, correction: fd.correction, media_id: S.photo?.purpose === 'evidence' ? S.photo.id : undefined }); S.photo = null; S.flash = { type: 'ok', text: tr('saved') }; location.hash = '#/quality'; return;
      case 'hold-decide': await post(`/api/holds/${form.dataset.id}/decide`, { decision: submitter?.value, correction: fd.correction }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'insp-new': { const r = await post('/api/inspections', { branch: S.branch, followup_of: form.dataset.follow || undefined }); location.hash = `#/manage/inspection/${r.id}`; return; }
      case 'insp-save': case 'insp-finish': {
        const ids = [...form.querySelectorAll('[data-item]')].map((x) => Number(x.dataset.item));
        const answers = ids.filter((i) => fd['r' + i]).map((i) => ({ item_id: i, result: fd['r' + i], note: fd['n' + i] }));
        await api('PUT', `/api/inspections/${form.dataset.id}/answers`, { answers });
        if (submitter?.value === 'finish') { const r = await post(`/api/inspections/${form.dataset.id}/finish`, { due_date: fd.due_date || undefined, assigned_to: fd.assigned_to || undefined }); S.flash = { type: r.critical_fails ? 'error' : 'ok', text: `Score ${r.score ?? '–'} · kritische Mängel: ${r.critical_fails}` }; }
        else S.flash = { type: 'ok', text: tr('saved') };
        break;
      }
      case 'pest-point-new': await post('/api/pest/points', { branch: S.branch, code: fd.code, location: fd.location, kind: fd.kind }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'pest-action': await post('/api/pest/actions', { branch: S.branch, kind: fd.kind, description: fd.description, provider: fd.provider, done_on: fd.done_on || undefined, media_id: S.photo?.purpose === 'evidence' ? S.photo.id : undefined }); S.photo = null; S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'std-new': await post('/api/quality/standards', { name: fd.name, category: fd.category, portion: fd.portion, criteria: fd.criteria, source: fd.source }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'std-edit': await api('PUT', `/api/quality/standards/${form.dataset.id}`, { portion: fd.portion, criteria: fd.criteria, source: fd.source, image_media_id: S.photos['sop-std']?.id }); S.photos = {}; S.flash = { type: 'ok', text: 'Gespeichert – als Entwurf, bitte erneut freigeben.' }; break;
      case 'device-defect': { const r = await post(`/api/devices/${form.dataset.id}/defect`, { description: fd.description, safety: !!fd.safety, media_id: S.photo?.purpose === 'problem' ? S.photo.id : undefined }); S.photo = null;
        S.flash = r.blocked ? { type: 'error', text: tr('device_blocked_now') } : { type: 'ok', text: tr('problem_sent') }; location.hash = '#/devices'; return; }
      case 'device-new': await post('/api/devices', { branch: S.branch, name: fd.name, kind: fd.kind, manufacturer: fd.manufacturer, model: fd.model, serial: fd.serial, location: fd.location, provider: fd.provider }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'device-edit': await api('PUT', `/api/devices/${form.dataset.id}`, { name: fd.name, manufacturer: fd.manufacturer, model: fd.model, serial: fd.serial, location: fd.location, provider: fd.provider, next_service_on: fd.next_service_on }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'device-service': await post(`/api/devices/${form.dataset.id}/service`, { type: fd.type, description: fd.description, provider: fd.provider, cost: fd.cost, done_on: fd.done_on || undefined, plan_id: fd.plan_id || undefined, media_id: S.photo?.purpose === 'evidence' ? S.photo.id : undefined }); S.photo = null; S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'device-unblock': await post(`/api/devices/${form.dataset.id}/unblock`, { note: fd.note }); S.flash = { type: 'ok', text: 'Gerät wieder freigegeben.' }; break;
      case 'device-plan': await post(`/api/devices/${form.dataset.id}/plans`, { title: fd.title, interval_months: Number(fd.interval_months), specialist: !!fd.specialist, source: fd.source }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'waste': await post('/api/stock/movement', { branch: S.branch, item_id: Number(form.dataset.item), type: 'waste', quantity: fd.quantity, note: fd.note }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'waste-entry': await post('/api/waste', { branch: S.branch, item_id: fd.item_id || null, item_name: fd.item_name, qty: fd.qty, unit: fd.unit, reason: fd.reason, note: fd.note, media_id: S.photo?.purpose === 'evidence' ? S.photo.id : undefined }); S.photo = null; S.flash = { type: 'ok', text: tr('saved') }; return route();
      case 'price': await api('PUT', `/api/prices/${form.dataset.id}`, { branch: S.branch, price: fd.price, valid_from: fd.valid_from || undefined }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'oil-price': await api('PUT', '/api/oil/price', { branch: S.branch, price_per_l: fd.price_per_l, valid_from: fd.valid_from || undefined, note: fd.note }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'problem-edit': await api('PATCH', `/api/problems/${form.dataset.id}`, { category: fd.category, priority: fd.priority, assigned_to: fd.assigned_to, due_at: fd.due_at }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'problem-verify': await post(`/api/problems/${form.dataset.id}/verify`, { ok: submitter?.value === 'ok', note: fd.note }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'problem-fix': await post(`/api/problems/${form.dataset.id}/fix`, { note: fd.note, media_id: S.photo?.purpose === 'problem' ? S.photo.id : undefined }); S.photo = null; S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'report-correct': await post('/api/reports/daily/regenerate', { branch: S.branch, date: form.dataset.date, reason: fd.reason }); S.flash = { type: 'ok', text: 'Neue Version erzeugt' }; break;
      case 'report-settings': await api('PUT', '/api/reports/settings', { branch: S.branch, day_close_time: fd.day_close_time, due_open: fd.due_open, due_run: fd.due_run, due_close: fd.due_close, retention_days: fd.retention_days }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'retrain-review': await post(`/api/retrainings/${form.dataset.id}/review`, { approve: submitter?.value === 'yes', module_id: Number(fd.module_id), note: fd.note }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'problem-action': await post(`/api/problems/${form.dataset.id}/${submitter?.value === 'rework' ? 'rework' : 'resolve'}`, { note: fd.note }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'approve-shift': await post('/api/shifts/approve', { branch: S.branch, shift: form.dataset.shift, date: form.dataset.date, note: fd.note }); S.flash = { type: 'ok', text: 'Schicht freigegeben' }; break;
      case 'tpl-edit': {
        const wd = [1, 2, 3, 4, 5, 6, 7].filter((i) => fd['wd' + i]).join('');
        await api('PATCH', `/api/templates/${form.dataset.id}`, { title_de: fd.title_de, title_ar: fd.title_ar, hint_de: fd.hint_de, hint_ar: fd.hint_ar, shift: fd.shift, frequency: fd.frequency,
          month_day: fd.month_day, interval_days: fd.interval_days, weekdays: wd, station_id: fd.station_id || null, role: fd.role, category: fd.category, icon: fd.icon,
          sop_id: fd.sop_id || null, train_module_id: fd.train_module_id || null, material_ids: Object.keys(fd).filter((k) => /^mat\d+$/.test(k)).map((k) => Number(k.slice(3))), zone: fd.zone, cleaning_product_id: fd.cleaning_product_id, requires_photo: !!fd.requires_photo, active: !!fd.active,
          measure_unit: fd.measure_unit, limit_source: fd.limit_source, limit_min: fd.limit_min, limit_max: fd.limit_max });
        S.flash = { type: 'ok', text: tr('saved') }; break;
      }
      case 'material-save': {
        const key = form.dataset.id || 'new';
        const body = { name_de: fd.name_de, name_ar: fd.name_ar, kind: fd.kind, color: fd.color, zone: fd.zone, supplier: fd.supplier, article_no: fd.article_no, note_de: fd.note_de, note_ar: fd.note_ar, active: !!fd.active };
        if (S.photos['sopmat-' + key]?.id) body.image_media_id = S.photos['sopmat-' + key].id; else if (fd.noimage) body.image_media_id = null;
        if (form.dataset.id) await api('PUT', `/api/materials/${form.dataset.id}`, body); else await post('/api/materials', body);
        delete S.photos['sopmat-' + key];
        S.flash = { type: 'ok', text: tr('saved') }; break;
      }
      case 'tpl-new': { const r = await post('/api/templates', { branch: S.branch, shift: fd.shift, title_de: fd.title_de, hint_de: fd.hint_de, requires_photo: !!fd.requires_photo, station_id: fd.station_id || null, category: fd.category, interval_days: fd.interval_days }); S.flash = { type: 'ok', text: tr('saved') }; location.hash = `#/manage/tpl/${r.id}`; break; }
      case 'assign-code': await post(`/api/goods/unknown/${form.dataset.id}/assign`, { item_id: Number(fd.item_id) }); S.flash = { type: 'ok', text: 'Code zugeordnet' }; break;
      case 'item-new': await post('/api/items', { ...fd, branch: S.branch, needs_temperature: !!fd.needs_temperature }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'receipt-doc': await post('/api/goods/documents', { branch: S.branch, receipt_no: fd.receipt_no, media_id: S.photo?.purpose === 'receipt' ? S.photo.id : undefined }); S.photo = null; S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'oil-limits': await api('PATCH', `/api/oil/${form.dataset.id}`, fd); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'sop-save': {
        const steps = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11].map((k) => ({ text: fd['step' + k], icon: fd['icon' + k],
          media_id: S.photos['sop-' + k]?.id || (fd['nomedia' + k] ? undefined : fd['media' + k] ? Number(fd['media' + k]) : undefined),
          video_id: S.photos['sopvid-' + k]?.id || (fd['novideo' + k] ? undefined : fd['video' + k] ? Number(fd['video' + k]) : undefined),
          ...Object.fromEntries(['good', 'bad'].flatMap((g) => [[g + '_id', S.photos['sop' + g + '-' + k]?.id || (fd['no' + g + k] ? undefined : fd[g + k] ? Number(fd[g + k]) : undefined)], [g + '_note', fd[g + 'note' + k] || undefined]])) })).filter((s) => s.text && s.text.trim());
        S.photos = {};
        const sops = await get('/api/admin/sops');
        const prev = sops.find((x) => x.id === Number(form.dataset.id)).versions[0].content;
        await post(`/api/admin/sops/${form.dataset.id}/versions`, { content: { ...prev, de: { title: fd.title, steps } }, reviewed_langs: ['de'] });
        S.flash = { type: 'ok', text: 'Neue Entwurfsversion gespeichert – jetzt freigeben.' }; location.hash = '#/manage/sops'; break;
      }
      case 'sop-applies': await api('PUT', `/api/admin/sops/${form.dataset.id}/applies`, { kind: fd.kind, fryer_type: fd.fryer_type, manufacturer: fd.manufacturer, model: fd.model }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'media-upload': {
        const file = form.querySelector('input[name=file]').files[0];
        const blob = file.type.startsWith('image/') ? await shrinkImage(file) : file;
        await api('POST', `/api/media?${qs({ branch: S.branch, purpose: 'sop', title: fd.title, source: fd.source })}`, blob, blob.type || 'application/octet-stream');
        S.flash = { type: 'ok', text: 'Hochgeladen – jetzt prüfen und freigeben' }; break;
      }
      case 'media-edit': await api('PATCH', `/api/admin/media/${form.dataset.id}`, { title: fd.title, source: fd.source, replaces_id: fd.replaces_id }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'media-review': await post(`/api/admin/media/${form.dataset.id}/review`, { approve: submitter?.value === 'approve', no_people: !!fd.no_people, note: fd.note }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'complaint-new': { const r = await keepForm(post('/api/my/complaints', { branch: S.branch, category: fd.category, level: fd.level, ...cmpChosen(form), text: fd.text })); S.cmpDraft = null; S.flash = { type: 'ok', text: tr('cmp_sent') }; location.hash = `#/complaints/${r.id}`; return; }
      case 'complaint-message': { const close = submitter?.value === 'close'; if (close && !confirm('Antwort senden und abschließen?')) return; await keepForm(post(`/api/complaints/${form.dataset.id}/message`, { text: fd.text, ...(close ? { close, seen: Number(form.dataset.seen) } : {}) })); S.cmpDraft = null; S.flash = { type: 'ok', text: tr('cmp_sent') }; break; }
      case 'complaint-raise': await post(`/api/complaints/${form.dataset.id}/raise`, { level: fd.level, ...cmpChosen(form) }); S.flash = { type: 'ok', text: tr('cmp_sent') }; break;
      case 'time-add': { const r = await post('/api/time', { branch: S.branch, ...fd, user_id: Number(fd.user_id) }); S.flash = { type: 'ok', text: r.told ? 'Nachgetragen. Die Person ist informiert.' : 'Nachgetragen. Die Person hat keinen Zugang zur App: Bitte selbst Bescheid geben.' }; break; }
      case 'time-correct': { const r = await post(`/api/time/${form.dataset.id}/correct`, { ...fd, seen: Number(form.dataset.seen) }); S.flash = { type: 'ok', text: `Geändert. Der alte Stand bleibt im Verlauf sichtbar.${r.break_minutes !== Number(fd.break_minutes) ? ` Die gestempelte Pause zählt jetzt ${r.break_minutes} Minuten. Bitte prüfen.` : ''}` }; break; }
      case 'time-void': await post(`/api/time/${form.dataset.id}/void`, { reason: fd.reason, seen: Number(form.dataset.seen) }); S.flash = { type: 'ok', text: 'Als ungültig markiert.' }; break;
      case 'plan-shift': { const r = await post('/api/plan/shifts', { branch: S.branch, ...fd, user_id: Number(fd.user_id), date: fd.date || form.dataset.date, ...(form.dataset.id ? { id: Number(form.dataset.id) } : {}) }); S.flash = { type: r.hints.length ? 'error' : 'ok', text: r.hints.length ? `Gespeichert. Bitte prüfen: ${r.hints.map((h) => HINTS[h]).join(', ')}.` : 'Gespeichert.' }; break; }
      case 'vacation-new': { S.vacDraft = { ...fd, uid: S.me.id }; /* nur für dieses Konto */ await post('/api/my/vacations', { branch: S.branch, from: fd.from, to: fd.to, note: fd.note }); S.vacDraft = null; S.flash = { type: 'ok', text: tr('vac_sent') }; break; }
      case 'vacation-decide': { const decision = submitter?.value; if (!['approved', 'rejected'].includes(decision)) return; if (!confirm(`${decision === 'approved' ? 'Genehmigen' : 'Ablehnen'}?\n\n${form.dataset.who}`)) return; await post(`/api/vacations/${form.dataset.id}/decide`, { decision, reason: fd.reason }); S.flash = { type: 'ok', text: decision === 'approved' ? 'Urlaub genehmigt.' : 'Urlaub abgelehnt.' }; break; }
      case 'vacation-cancel': { const r = await post(`/api/vacations/${form.dataset.id}/cancel`, { reason: fd.reason }); S.flash = { type: 'ok', text: r.status === 'shortened' ? 'Urlaub gekürzt: Er endet gestern, genommene Tage bleiben.' : 'Genehmigung zurückgenommen.' }; break; }
      case 'user-new': await post('/api/admin/users', { username: fd.username, display_name: fd.display_name, password: fd.password, memberships: [{ branch_id: Number(fd.branch_id), role: fd.role }], ...(fd.emergency ? { emergency: true } : {}) }); S.flash = { type: 'ok', text: `${tr('saved')} ${fd.username}: ${form.elements.branch_id.selectedOptions[0].text.trim()}` }; break;
      case 'inventory': {
        const lines = Object.entries(fd).filter(([k, v]) => k.startsWith('c') && v !== '').map(([k, v]) => ({ item_id: Number(k.slice(1)), counted: v }));
        await api('PUT', '/api/inventory/lines', { branch: S.branch, lines });
        if (submitter?.value === 'submit') { const r = await post('/api/inventory/submit', { branch: S.branch }); S.flash = { type: 'ok', text: `Inventur ${r.week} abgeschlossen · ${r.diffs} Abweichungen gebucht` }; }
        else S.flash = { type: 'ok', text: tr('saved') };
        break;
      }
      case 'daily': {
        const ids = [...new Set(Object.keys(fd).filter((k) => /^[cmu]\d+$/.test(k)).map((k) => Number(k.slice(1))))];
        const lines = ids.filter((id) => fd['c' + id] !== '' && fd['c' + id] != null).map((id) => ({ item_id: id, counted: fd['c' + id], marinated: fd['m' + id] ?? '', unusable: fd['u' + id] ?? '', ...(form.elements['c' + id]?.dataset.version ? { stock_version: Number(form.elements['c' + id].dataset.version) } : {}) }));
        const r = await post('/api/daily', { branch: S.branch, shift: form.dataset.shift, source: form.dataset.source, date: form.dataset.date, pos_mark: form.dataset.mark, lines, submit: submitter?.value === 'submit' });
        S.flash = r.count_id && r.on_time != null ? { type: r.on_time ? 'ok' : 'error', text: tr(r.on_time ? 'daily_ontime' : 'daily_late') } : { type: 'ok', text: tr('saved') };
        if (r.pos) S.flash.text += ' ' + tr({ sent: 'daily_pos_sent', pending: 'daily_pos_pending', rejected: 'daily_pos_rejected', pos_not_linked: 'daily_pos_unlinked' }[r.pos] || 'daily_pos_failed');
        if (r.pos && !['sent', 'pending'].includes(r.pos)) S.flash.type = 'error';
        break;
      }
      case 'pest': {
        const n = form.querySelectorAll('.pest-area').length;
        const areas = [...form.querySelectorAll('.pest-area')].map((fs, k) => ({ area: fs.querySelector('legend').textContent, finding: fd['f' + k] === '1', note: fd['n' + k], measure: fd['m' + k], done: !!fd['d' + k] }));
        void n;
        const r = await post('/api/pest', { branch: S.branch, areas, exterminator_needed: !!fd.exterminator, remarks: fd.remarks, media_id: S.photo?.purpose === 'problem' ? S.photo.id : undefined });
        S.photo = null;
        S.flash = { type: r.infestation ? 'error' : 'ok', text: r.infestation ? 'Befall gemeldet – Leitung ist informiert. Bereich schützen, nichts selbst sprühen.' : 'Kontrolle gespeichert – kein Befall.' };
        break;
      }
      case 'batch': {
        const actuals = Object.keys(fd).filter((k) => /^a\d+$/.test(k)).sort((x, y) => Number(x.slice(1)) - Number(y.slice(1))).map((k) => fd[k]);
        lastBatch = await post('/api/marinades/batches', { branch: S.branch, marinade_id: Number(fd.marinade_id), meat_item_id: Number(fd.meat_item_id), meat_kg: fd.meat_kg, actuals, note: fd.note });
        marinadeSel.kg = ''; S.flash = { type: 'ok', text: `Charge ${lastBatch.batch_code} gespeichert` };
        break;
      }
      case 'batch-rest':
        if (submitter?.value === 'discard') await post(`/api/marinades/batches/${form.dataset.id}/discard`, { reason: fd.reason });
        else await post(`/api/marinades/batches/${form.dataset.id}/rest`, { remaining_kg: fd.remaining_kg });
        S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'recipe': {
        const ingredients = [0, 1, 2, 3, 4, 5, 6, 7].map((k) => ({ name: fd['in' + k], per_kg: fd['ip' + k], unit: fd['iu' + k] })).filter((i) => i.name && i.name.trim());
        const body = { name: fd.name, ingredients, allergens: fd.allergens, allergen_codes: [...form.querySelectorAll('input[name=allergen_codes]:checked')].map((x) => x.value), tolerance_percent: fd.tolerance_percent, use_within_hours: fd.use_within_hours, use_source: fd.use_source };
        if (form.dataset.id) await api('PUT', `/api/admin/marinades/${form.dataset.id}`, body); else await post('/api/admin/marinades', body);
        S.flash = { type: 'ok', text: 'Rezeptur gespeichert (neue Version)' }; break;
      }
      case 'daily-settings': await api('PUT', '/api/daily/settings', { branch: S.branch, early: fd.early, late: fd.late }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'onboarding-trainer': {
        const areas = [...form.querySelectorAll('input[name=area]:checked')].map((x) => x.value);
        await post('/api/onboarding', { branch: S.branch, user_id: Number(form.dataset.user), areas }); S.flash = { type: 'ok', text: 'Einweisung eingetragen – Mitarbeiter bestätigt in „Lernen → Handbuch“.' }; break;
      }
      case 'inventory-weekday': await api('PUT', '/api/inventory/settings', { branch: S.branch, weekday: Number(fd.weekday) }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'course-settings': await api('PATCH', `/api/courses/${form.dataset.id}`, { valid_months: fd.valid_months, required: !!fd.required }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'plan-add': {
        const sid = Number(form.dataset.station), uid = Number(fd.user_id);
        planDraft.list = planDraft.list.filter((a) => !(a.station_id === sid && a.user_id === uid));
        planDraft.list.push({ station_id: sid, user_id: uid, training: !!fd.training });
        S.planLocal = true;
        break;
      }
      case 'observe': {
        const items = [...form.querySelectorAll('.checklist input[type=radio]:checked')].map((r) => ({ item_id: Number(r.name.slice(1)), ok: r.value === '1' }));
        const r = await post('/api/observations', { branch: S.branch, station_id: Number(form.dataset.station), user_id: Number(fd.user_id), results: items, note: fd.note });
        S.flash = { type: r.passed ? 'ok' : 'error', text: r.passed ? `Bestanden (${r.score}/${r.total}) – Station freigegeben. Stufe: ${levelLabel(r.level.level)}` : `Nicht bestanden (${r.score}/${r.total}${r.critical_failed ? `, ${r.critical_failed} kritisch` : ''}). Nachschulen und erneut prüfen.` };
        break;
      }
      case 'product': await api('PATCH', `/api/products/${form.dataset.id}`, fd); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'product-new': await post('/api/products', { branch: S.branch, name_de: fd.name_de, station_id: fd.station_id || null }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'retained-delete': if (!confirm(`Alle aufbewahrten Nachweise von ${form.dataset.name} endgültig löschen?`)) return; await post(`/api/admin/retained/${form.dataset.id}/delete`); S.flash = { type: 'ok', text: 'Nachweise gelöscht' }; break;
      case 'settings': {
        const save = (extra) => api('PUT', '/api/admin/settings', { photo_retention_days: Number(fd.photo_retention_days), evidence_retention_days: fd.evidence_retention_days, ...extra });
        try { await save(); } catch (e) { if (e.body?.error !== 'evidence_confirm') throw e; if (!confirm(`${e.message}\n\nWirklich so speichern?`)) return; await save({ confirm_evidence: e.body.affected }); } S.flash = { type: 'ok', text: tr('saved') }; break; }
      case 'branch-new': await post('/api/admin/branches', fd); await loadMe(); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'company-new': await post('/api/companies', { name: fd.name, kind: fd.kind }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'company-update': await api('PATCH', `/api/companies/${form.dataset.id}`, { name: fd.name, kind: fd.kind }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'user-role': { const text = (n) => form.elements[n].selectedOptions[0].text.trim(), ziel = `${form.dataset.name}: ${text('role')} in ${text('branch_id')}`; if (!confirm(`Rolle vergeben?\n\n${ziel}`)) return; const r = await api('PUT', `/api/staff/${form.dataset.id}/roles`, { branch: Number(fd.branch_id), roles: ['shift_lead', 'trainer'].includes(fd.role) ? [fd.role, 'employee'] : [fd.role] }); S.flash = { type: 'ok', text: `${tr('saved')} ${ziel}.` + (r.new_code_needed ? ' Die Person braucht einen neuen Code: „Neuer Code“ antippen.' : '') }; break; }
      case 'branch-company': { const r = await api('PUT', `/api/branches/${Number(fd.branch_id)}/company`, { company_id: Number(fd.company_id) }); await loadMe(); S.flash = { type: 'ok', text: tr('saved') + (r.new_codes_needed ? ` ${r.new_codes_needed} Personen brauchen einen neuen Code (Benutzer & Filialen → „Neuer Code“).` : '') }; break; }
      case 'company-admin-add': { const r = await api('PUT', `/api/companies/${form.dataset.id}/admins/${Number(fd.user_id)}`); S.flash = { type: 'ok', text: tr('saved') + (r.new_code_needed ? ' Die Person braucht einen neuen Code (Benutzer & Filialen → „Neuer Code“).' : '') }; break; }
      case 'company-admin-remove': await api('DELETE', `/api/companies/${form.dataset.id}/admins/${form.dataset.user}`); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'control-code': { const r = await post(`/api/control/couplings/${form.dataset.id}/code`); S.controlCode = { company: Number(form.dataset.id), ...r }; break; }
      case 'control-uncouple': await api('DELETE', `/api/control/couplings/${form.dataset.id}`); S.controlCode = null; S.flash = { type: 'ok', text: 'Kopplung gelöst. Bitte auch in der Zentrale lösen.' }; break;
      case 'control-key': await post('/api/control/ai-key/renew'); S.flash = { type: 'ok', text: 'Neuer KI-Schlüssel erzeugt. Bitte in der Zentrale übernehmen.' }; break;
      case 'control-refresh': break;
      case 'pos-conn': await api('PUT', `/api/pos/connections/${form.dataset.id}`, { base_url: fd.base_url, ...(fd.key ? { key: fd.key } : {}), enabled: !!fd.enabled, auto_sync: !!fd.auto_sync }); delete S.pos.stores[form.dataset.id]; delete S.pos.preview[form.dataset.id]; S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'pos-shifts-sync': { const r = await post(`/api/pos/connections/${form.dataset.id}/shifts/sync`); S.flash = { type: 'ok', text: `Schichtplan geholt: ${r.shifts} Schichten${r.skipped ? `, ${r.skipped} ohne Zuordnung übersprungen` : ''}` }; break; }
      case 'pos-stock-sync': { const r = await post(`/api/pos/connections/${form.dataset.id}/stock/sync`); S.flash = { type: 'ok', text: `Lagerbestand geholt: ${r.items} Artikel in ${r.branches} Filialen` }; break; }
      case 'pos-training-push': { const r = await post(`/api/pos/connections/${form.dataset.id}/training/push`); S.flash = { type: 'ok', text: `Schulungsstand gemeldet: ${r.sent} Personen${r.unknown ? `, ${r.unknown} im POS unbekannt` : ''}` }; break; }
      case 'pos-test': { const r = await post(`/api/pos/connections/${form.dataset.id}/test`); S.pos.stores[form.dataset.id] = r.stores; S.flash = { type: 'ok', text: `Verbindung steht. POS-Filialen: ${r.stores.length}` }; break; }
      case 'pos-store': await api('PUT', `/api/branches/${form.dataset.id}/pos-store`, { pos_store_id: fd.pos_store_id === '' ? null : Number(fd.pos_store_id) }); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'pos-staff-preview': S.pos.preview[form.dataset.id] = await get(`/api/pos/connections/${form.dataset.id}/staff`); break;
      case 'pos-staff-sync': {
        const picks = Object.entries(fd).filter(([k]) => k.startsWith('p:')).map(([k, v]) => [k.slice(2), v]);
        const body = { create: picks.filter(([, v]) => v === 'create').map(([k]) => k), links: Object.entries(fd).filter(([k, v]) => /^[px]:/.test(k) && /^\d+$/.test(v)).map(([k, v]) => ({ staff_ref: k.slice(2), user_id: Number(v) })), create_anyway: Object.entries(fd).filter(([k, v]) => k.startsWith('x:') && v === 'create').map(([k]) => k.slice(2)), confirm_mass_lock: !!fd.confirm_mass_lock, lock_token: S.pos.preview[form.dataset.id]?.lock_token };
        const run = (extra) => post(`/api/pos/connections/${form.dataset.id}/staff/sync`, { ...body, ...extra });
        let r;
        try { r = await run(); } catch (e) { if (e.body?.error !== 'link_role_loss') throw e; if (!confirm(`${e.message}\n\nTrotzdem abgleichen?`)) return; r = await run({ confirm_link_loss: true }); }
        delete S.pos.preview[form.dataset.id]; if (r.invites.length) S.pos.invites = [...(S.pos.invites || []), ...r.invites]; // noch nicht notierte Codes bleiben stehen
        S.flash = { type: 'ok', text: `Abgleich fertig: ${r.created} neu, ${r.linked} zugeordnet, ${r.updated} aktualisiert, ${r.locked} gesperrt, ${r.reactivated} wieder freigegeben` }; break; }
      case 'pos-roles': await api('PUT', `/api/pos/connections/${form.dataset.id}`, { role_map: Object.fromEntries(Object.entries(fd).filter(([k, v]) => k.startsWith('r:') && v).map(([k, v]) => [k.slice(2), v])) }); S.pos.preview[form.dataset.id] = await get(`/api/pos/connections/${form.dataset.id}/staff`); S.flash = { type: 'ok', text: tr('saved') }; break;
      case 'pos-count-retry': { const r = await post(`/api/pos/counts/${form.dataset.id}/retry`); S.flash = { type: r.status === 'sent' ? 'ok' : 'error', text: r.status === 'sent' ? 'An die Kasse gesendet.' : 'Noch nicht angenommen. Bitte später erneut versuchen.' }; break; }
      case 'pos-daily-load': S.pos.daily = { ...S.pos.daily, [form.dataset.id]: await get(`/api/pos/connections/${form.dataset.id}/daily-items`) }; break;
      case 'pos-daily-save': { const r = await api('PUT', `/api/pos/connections/${form.dataset.id}/daily-items`, { items: [...form.querySelectorAll('input[name=item]:checked')].map((x) => Number(x.value)), meat: Object.fromEntries([...form.querySelectorAll('input[name=item]:checked')].map((x) => [x.value, Number(fd['meat' + x.value])]).filter(([, v]) => v)) }); delete S.pos.daily[form.dataset.id]; S.flash = { type: 'ok', text: r.items ? `${r.items} Artikel aus der Kasse werden täglich gezählt.` : 'Es gilt wieder die Artikelliste der Academy.' }; break; }
      case 'daily-reopen': { const r = await post('/api/daily/reopen', { branch: S.branch, shift: form.dataset.shift }); S.flash = { type: 'ok', text: `Zählung ist wieder offen. Bitte neu zählen und abgeben. Die alte Zählung in der Kasse bitte ablehnen.${r.fresh_stock ? '' : ' Achtung: Der Bestand konnte gerade nicht neu geholt werden.'}` }; break; }
      case 'registration-pos': S.regPos = { id: Number(form.dataset.id), branch: Number(fd.branch), ...await get(`/api/admin/registrations/pos-staff?branch=${Number(fd.branch)}`) }; break;
      case 'pos-stock-refresh': await post(`/api/pos/stock/refresh?branch=${S.branch}`); S.flash = { type: 'ok', text: 'Bestand aus der Kasse geholt.' }; break;
      case 'pos-invites-hide': S.pos.invites = null; break;
    }
    if (location.hash === hashBefore) route(); // sonst rendert der hashchange-Handler
    if (S.flash) window.scrollTo(0, 0); // Meldung oben sichtbar machen
  } catch (e) { showError(e); } finally { btns.forEach((b) => { if (b.dataset.busy) { b.disabled = false; delete b.dataset.busy; } }); } // fachlich gesperrte Knöpfe bleiben gesperrt
});

window.addEventListener('hashchange', () => { if (!location.hash.startsWith('#/shift')) { S.photo = null; S.photos = {}; } if (!location.hash.startsWith('#/timer')) clearInterval(timerTick); route(); });
const toggleOffline = () => { const b = document.getElementById('offline-banner'); if (b) b.hidden = navigator.onLine; };
// Verlauf einer Störung beim Aufklappen laden
document.addEventListener('toggle', async (ev) => {
  const d = ev.target;
  if (!(d instanceof HTMLDetailsElement) || !d.dataset.history || !d.open || d.dataset.loaded) return;
  d.dataset.loaded = '1';
  try {
    const evs = await get(`/api/problems/${d.dataset.history}/events`);
    const LBL = { reported: 'gemeldet', update: 'geändert', rework: 'Nacharbeit angefordert', fixed: 'Korrektur gemeldet', resolved: 'als erledigt bestätigt', reopened: 'Nachkontrolle nicht bestanden', verified: 'nachkontrolliert' };
    // nosemgrep – fremde Texte laufen durch esc(); e2e/einschleusen.mjs öffnet den Verlauf
    d.querySelector('.history').innerHTML = `<ol class="plain">${evs.map((e) => `<li><small>${fmtTime(e.created_at)}</small> · ${esc(e.actor || 'System')}: ${esc(LBL[e.action] || e.action)}${e.note ? ` – ${esc(e.note)}` : ''}</li>`).join('')}</ol>`;
  } catch { d.dataset.loaded = ''; }
}, true);
window.addEventListener('online', () => { toggleOffline(); syncNow(); });
window.addEventListener('offline', toggleOffline);

(async function init() {
  setLang(S.lang);
  try { S.config = await get('/api/config'); } catch { S.config = { demo: false, has_admin: true, trusted_hosts: [], notification_channels: [] }; }
  await loadMe();
  await refreshDrafts();
  route();
  if (navigator.onLine) syncNow();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
})();
