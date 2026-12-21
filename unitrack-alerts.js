// unitrack-alerts.js — UniTrack Dashboard Alerts, Class Overrides, Course Planner Upgrades & .ics Export
import {
  collection,
  doc,
  getDocs,
  setDoc,
  updateDoc,
  deleteDoc,
  query,
  where,
  writeBatch,
  serverTimestamp
} from 'https://www.gstatic.com/firebasejs/10.12.2/firebase-firestore.js';

export const OVERRIDE_STATUS_META = {
  cancelled:    { label: 'Cancelled',    cls: 'cancelled' },
  online:       { label: 'Online',       cls: 'online' },
  room_changed: { label: 'Room Changed', cls: 'room_changed' },
  rescheduled:  { label: 'Rescheduled',  cls: 'rescheduled' },
  replacement:  { label: 'Replacement',  cls: 'replacement' }
};

export const PLAN_STATUSES = ['Target', 'Backup Needed', 'Seat Full', 'Locked In'];
const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

/* ================= Helpers (Local-time safe, XSS-safe) ================= */

export function toLocalDateKey(d = new Date()) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export function getTomorrowDateKey() {
  const d = new Date();
  d.setDate(d.getDate() + 1);
  return toLocalDateKey(d);
}

export function escapeHtml(str = '') {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function safeHttpUrl(raw = '') {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return null;
  const candidate = /^https?:\/\//i.test(trimmed)
    ? trimmed
    : (/^[a-z0-9-]+(\.[a-z0-9-]+)+\//i.test(trimmed) ? `https://${trimmed}` : null);
  if (!candidate) return null;
  try {
    const parsed = new URL(candidate);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:' ? parsed.href : null;
  } catch {
    return null;
  }
}

export function parseLocalDateTime(val) {
  if (!val) return null;
  if (val.toDate) return val.toDate(); // Firestore Timestamp
  const s = String(val).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    const [y, m, d] = s.split('-').map(Number);
    return new Date(y, m - 1, d, 23, 59, 0);
  }
  const dt = new Date(s);
  return Number.isNaN(dt.getTime()) ? null : dt;
}

function toMinutes(hhmm = '') {
  const m = String(hhmm).trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

function normalizeDay(day) {
  if (typeof day === 'number') return DAY_NAMES[day] || '';
  const s = String(day || '').trim().toLowerCase();
  const hit = DAY_NAMES.find(n => n.toLowerCase().startsWith(s.slice(0, 3)));
  return hit || String(day || '').trim();
}

export function showToast(msg) {
  let el = document.getElementById('utToast');
  if (!el) {
    el = document.createElement('div');
    el.id = 'utToast';
    el.className = 'ut-toast';
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove('show'), 2200);
}

/* ================= WhatsApp 1-Line Copy ================= */

export function formatWhatsAppOverride(override, subjectLabel = 'Class') {
  const meta = OVERRIDE_STATUS_META[override.status]?.label || override.status;
  const timePart = override.newStartTime
    ? `${override.newStartTime}${override.newEndTime ? '–' + override.newEndTime : ''}`
    : (override.origStartTime ? `${override.origStartTime}${override.origEndTime ? '–' + override.origEndTime : ''}` : '');
  const parts = [
    `[${meta.toUpperCase()}] ${subjectLabel}`,
    `${override.date}${timePart ? ' ' + timePart : ''}`
  ];
  if (override.newLocationOrLink) parts.push(override.newLocationOrLink);
  if (override.note) parts.push(`Note: ${override.note}`);
  return parts.join(' | ');
}

export async function copyToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    showToast('Copied for WhatsApp!');
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.focus();
    ta.select();
    document.execCommand('copy');
    ta.remove();
    showToast('Copied for WhatsApp!');
  }
}

/* ================= One-Tap .ics Calendar Export ================= */

function escIcs(str = '') {
  return String(str)
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function toIcsUtc(date) {
  return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
}

export function downloadIcsEvent({ id, title, startDate, endDate, description = '', location = '' }) {
  const start = startDate instanceof Date ? startDate : parseLocalDateTime(startDate);
  if (!start) {
    showToast('Invalid date for calendar export');
    return;
  }
  const end = endDate instanceof Date ? endDate : new Date(start.getTime() + 60 * 60 * 1000);
  const uid = `${id || Date.now()}@unitrack.pwa`;
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//UniTrack//Student Alerts//EN',
    'CALSCALE:GREGORIAN',
    'BEGIN:VEVENT',
    `UID:${uid}`,
    `DTSTAMP:${toIcsUtc(new Date())}`,
    `DTSTART:${toIcsUtc(start)}`,
    `DTEND:${toIcsUtc(end)}`,
    `SUMMARY:${escIcs(title)}`,
    description ? `DESCRIPTION:${escIcs(description)}` : '',
    location ? `LOCATION:${escIcs(location)}` : '',
    'BEGIN:VALARM',
    'TRIGGER:-P1D',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escIcs(title)} (Tomorrow)`,
    'END:VALARM',
    'BEGIN:VALARM',
    'TRIGGER:-PT1H',
    'ACTION:DISPLAY',
    `DESCRIPTION:${escIcs(title)} (In 1 hour)`,
    'END:VALARM',
    'END:VEVENT',
    'END:VCALENDAR'
  ].filter(Boolean);

  const blob = new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/calendar;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${String(title || 'unitrack-event').replace(/[^a-z0-9-_]+/gi, '_')}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
  showToast('Calendar file (.ics) downloaded');
}

/* ================= Firestore Load & Write (Zero Composite Indexes) ================= */

export async function loadScheduleOverrides(db, targetUid, { isFriendView = false } = {}) {
  const constraints = [where('ownerUid', '==', targetUid)];
  if (isFriendView) constraints.push(where('isShared', '==', true));
  const snap = await getDocs(query(collection(db, 'scheduleOverrides'), ...constraints));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }))
    .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
}

export async function upsertScheduleOverride(db, currentUid, payload) {
  const ref = payload.id
    ? doc(db, 'scheduleOverrides', payload.id)
    : doc(collection(db, 'scheduleOverrides'));
  const data = {
    id: ref.id,
    ownerUid: currentUid,
    subjectId: payload.subjectId || '',
    subjectLabel: payload.subjectLabel || '',
    timetableSlotId: payload.timetableSlotId || '',
    date: payload.date, // YYYY-MM-DD
    status: payload.status,
    newLocationOrLink: (payload.newLocationOrLink || '').trim(),
    newStartTime: (payload.newStartTime || '').trim(),
    newEndTime: (payload.newEndTime || '').trim(),
    origStartTime: (payload.origStartTime || '').trim(),
    origEndTime: (payload.origEndTime || '').trim(),
    note: (payload.note || '').trim(),
    acknowledged: false, // reset so user re-acknowledges edited changes
    isShared: payload.isShared !== false,
    createdAt: payload.createdAt || serverTimestamp()
  };
  await setDoc(ref, data, { merge: true });
  return data;
}

export async function acknowledgeOverride(db, overrideId) {
  await updateDoc(doc(db, 'scheduleOverrides', overrideId), { acknowledged: true });
}

export async function deleteScheduleOverride(db, overrideId) {
  await deleteDoc(doc(db, 'scheduleOverrides', overrideId));
}

export async function loadRegEvents(db, targetUid, { isFriendView = false } = {}) {
  const constraints = [where('ownerUid', '==', targetUid)];
  if (isFriendView) constraints.push(where('isShared', '==', true));
  const snap = await getDocs(query(collection(db, 'regEvents'), ...constraints));
  return snap.docs.map(d => ({ id: d.id, ...d.data() }))
    .sort((a, b) => (a.dateTime || '').localeCompare(b.dateTime || ''));
}

export async function saveRegEvent(db, currentUid, payload) {
  const ref = payload.id
    ? doc(db, 'regEvents', payload.id)
    : doc(collection(db, 'regEvents'));
  const data = {
    id: ref.id,
    ownerUid: currentUid,
    title: payload.title.trim(),
    dateTime: payload.dateTime,
    semesterTarget: (payload.semesterTarget || '').trim(),
    note: (payload.note || '').trim(),
    isShared: payload.isShared !== false,
    createdAt: payload.createdAt || serverTimestamp()
  };
  await setDoc(ref, data, { merge: true });
  return data;
}

export async function deleteRegEvent(db, eventId) {
  await deleteDoc(doc(db, 'regEvents', eventId));
}

export async function loadPlannedCoursesShared(db, friendUid) {
  const q = query(
    collection(db, 'plannedCourses'),
    where('ownerUid', '==', friendUid),
    where('isShared', '==', true)
  );
  const snap = await getDocs(q);
  return snap.docs.map(d => ({ id: d.id, ...d.data() }));
}

export async function updatePlannedCourseStatus(db, planId, planStatus) {
  await updateDoc(doc(db, 'plannedCourses', planId), { planStatus });
}

export async function setPlannerShareToggle(db, currentUid, courses, isShared) {
  const batch = writeBatch(db);
  for (const c of courses) {
    batch.update(doc(db, 'plannedCourses', c.id), { isShared: !!isShared });
  }
  batch.set(doc(db, 'users', currentUid), { plannerShared: !!isShared }, { merge: true });
  await batch.commit();
}

/* ================= Clash Detection & Backup Audit ================= */

// Adapts both nested slot arrays (primarySlots/backupSlots) and flat legacy fields
export function getCourseSlots(course, plan = 'A') {
  if (plan === 'A') {
    if (Array.isArray(course.primarySlots) && course.primarySlots.length) {
      return course.primarySlots.map(s => ({
        day: normalizeDay(s.day),
        startTime: s.startTime || s.start || '',
        endTime: s.endTime || s.end || '',
        section: s.section || course.preferredSection || '',
        venue: s.venue || s.room || ''
      }));
    }
    if (course.preferredDay && course.preferredStart && course.preferredEnd) {
      return [{
        day: normalizeDay(course.preferredDay),
        startTime: course.preferredStart,
        endTime: course.preferredEnd,
        section: course.preferredSection || '',
        venue: course.preferredVenue || ''
      }];
    }
    return [];
  }

  // Plan B (backup slots)
  if (Array.isArray(course.backupSlots) && course.backupSlots.length) {
    return course.backupSlots.map(s => ({
      day: normalizeDay(s.day),
      startTime: s.startTime || s.start || '',
      endTime: s.endTime || s.end || '',
      section: s.section || course.backupSection || '',
      venue: s.venue || s.room || ''
    }));
  }
  if (course.backupDay && course.backupStart && course.backupEnd) {
    return [{
      day: normalizeDay(course.backupDay),
      startTime: course.backupStart,
      endTime: course.backupEnd,
      section: course.backupSection || '',
      venue: course.backupVenue || ''
    }];
  }
  return [];
}

export function detectPlanClashes(courses, plan = 'A') {
  const flat = [];
  for (const c of courses) {
    const label = c.subjectCode || c.code || c.title || c.subjectName || c.id;
    for (const s of getCourseSlots(c, plan)) {
      const start = toMinutes(s.startTime);
      const end = toMinutes(s.endTime);
      if (s.day && start !== null && end !== null && end > start) {
        flat.push({ courseId: c.id, label, day: s.day, start, end, startTime: s.startTime, endTime: s.endTime });
      }
    }
  }

  const clashMap = {}; // courseId -> Set of conflicting course labels
  const pairs = [];
  for (let i = 0; i < flat.length; i++) {
    for (let j = i + 1; j < flat.length; j++) {
      const a = flat[i];
      const b = flat[j];
      if (a.courseId === b.courseId) continue;
      if (a.day === b.day && a.start < b.end && b.start < a.end) {
        (clashMap[a.courseId] ||= new Set()).add(`${b.label} (${b.day} ${b.startTime}–${b.endTime})`);
        (clashMap[b.courseId] ||= new Set()).add(`${a.label} (${a.day} ${a.startTime}–${a.endTime})`);
        pairs.push(`${a.label} & ${b.label} (${a.day})`);
      }
    }
  }

  return {
    clashMap,
    uniquePairs: [...new Set(pairs)]
  };
}

export function sumCredits(courses) {
  return courses.reduce((acc, c) => acc + (Number(c.credits ?? c.creditHours ?? 0) || 0), 0);
}

/* ================= Dashboard Badge Dot ================= */

export function updateDashboardNavBadge(overrides, navSelector = '[data-tab="dashboard"]') {
  const navBtn = document.querySelector(navSelector);
  if (!navBtn) return;
  navBtn.classList.add('ut-nav-dot-host');
  let dot = navBtn.querySelector('.ut-nav-dot');
  if (!dot) {
    dot = document.createElement('span');
    dot.className = 'ut-nav-dot';
    navBtn.appendChild(dot);
  }
  const today = toLocalDateKey();
  const tomorrow = getTomorrowDateKey();
  const hasUnread = overrides.some(
    o => (o.date === today || o.date === tomorrow) && !o.acknowledged
  );
  dot.classList.toggle('show', hasUnread);
}

/* ================= Dashboard "Alerts & Changes" Banner ================= */

export function renderAlertsBanner({
  container,
  overrides = [],
  assessments = [],
  regEvents = [],
  plannedCourses = [],
  subjectsById = {},
  isFriendView = false,
  onAcknowledge,
  onEditOverride,
  onDeleteRegEvent,
  onOpenAddRegEvent,
  onOpenAddReplacement
}) {
  if (!container) return;

  const todayKey = toLocalDateKey();
  const tomorrowKey = getTomorrowDateKey();
  const now = Date.now();
  const h48 = 48 * 3600 * 1000;
  const d7 = 7 * 24 * 3600 * 1000;

  // (a) Overrides for today or tomorrow
  const activeOverrides = overrides
    .filter(o => o.date === todayKey || o.date === tomorrowKey)
    .sort((a, b) => a.date.localeCompare(b.date) || (a.acknowledged ? 1 : -1));

  // (b) Assessments due within 48h / 7d (skip completed & private items in friend view)
  const dueSoon = assessments
    .filter(a => !a.completed && !a.done && (!isFriendView || a.isPrivate === false))
    .map(a => ({ ...a, _dt: parseLocalDateTime(a.dueDate) }))
    .filter(a => a._dt && a._dt.getTime() - now >= -12 * 3600 * 1000 && a._dt.getTime() - now <= d7)
    .sort((a, b) => a._dt - b._dt);

  // (c) Registration / Add-Drop events within 7 days
  const upcomingReg = regEvents
    .map(e => ({ ...e, _dt: parseLocalDateTime(e.dateTime) }))
    .filter(e => e._dt && e._dt.getTime() - now >= -6 * 3600 * 1000 && e._dt.getTime() - now <= d7)
    .sort((a, b) => a._dt - b._dt);

  // (d) Course planner clashes & missing backups (owner view only)
  const plannerAlerts = [];
  if (!isFriendView && plannedCourses.length) {
    const clashes = detectPlanClashes(plannedCourses, 'A');
    clashes.uniquePairs.forEach(p => plannerAlerts.push(`Time clash in Plan A: ${p}`));
    const missingBackup = plannedCourses.filter(
      c => c.planStatus === 'Backup Needed' || c.planStatus === 'Seat Full' || getCourseSlots(c, 'B').length === 0
    );
    if (missingBackup.length) {
      const names = missingBackup.map(c => c.subjectCode || c.code || c.title).join(', ');
      plannerAlerts.push(`Backup slot / action needed: ${names}`);
    }
  }

  const unreadCount = activeOverrides.filter(o => !o.acknowledged).length
    + dueSoon.filter(a => a._dt.getTime() - now <= h48).length
    + upcomingReg.length
    + plannerAlerts.length;

  const cards = [];

  // Override cards
  for (const ov of activeOverrides) {
    const subj = subjectsById[ov.subjectId];
    const subjLabel = ov.subjectLabel || subj?.code || subj?.name || 'Class';
    const meta = OVERRIDE_STATUS_META[ov.status] || { label: ov.status, cls: 'warn' };
    const dayTag = ov.date === todayKey ? 'TODAY' : 'TOMORROW';
    const safeLink = ov.status === 'online' ? safeHttpUrl(ov.newLocationOrLink) : null;
    const timeText = ov.newStartTime
      ? `${ov.newStartTime}${ov.newEndTime ? '–' + ov.newEndTime : ''}`
      : (ov.origStartTime ? `${ov.origStartTime}${ov.origEndTime ? '–' + ov.origEndTime : ''}` : '');

    cards.push(`
      <div class="ut-alert-card is-${escapeHtml(meta.cls)} ${ov.acknowledged ? 'is-ack' : ''}">
        <div class="ut-alert-top">
          <div>
            <span class="ut-badge ${escapeHtml(meta.cls)}">${escapeHtml(meta.label)}</span>
            <span style="font-size:0.72rem;font-weight:700;margin-left:6px;opacity:0.85;">${dayTag}</span>
          </div>
          ${timeText ? `<span style="font-size:0.76rem;opacity:0.85;">${escapeHtml(timeText)}</span>` : ''}
        </div>
        <div class="ut-alert-main">${escapeHtml(subjLabel)}</div>
        ${ov.newLocationOrLink && !safeLink ? `<div class="ut-alert-meta">📍 ${escapeHtml(ov.newLocationOrLink)}</div>` : ''}
        ${ov.note ? `<div class="ut-alert-meta">📝 ${escapeHtml(ov.note)}</div>` : ''}
        <div class="ut-alert-actions">
          ${safeLink ? `<a class="ut-btn primary" href="${escapeHtml(safeLink)}" target="_blank" rel="noopener noreferrer">Join Online Link</a>` : ''}
          <button type="button" class="ut-btn" data-ut-copy="${escapeHtml(ov.id)}">Copy WhatsApp</button>
          ${!isFriendView && !ov.acknowledged ? `<button type="button" class="ut-btn" data-ut-ack="${escapeHtml(ov.id)}">Got it</button>` : ''}
          ${!isFriendView ? `<button type="button" class="ut-btn" data-ut-edit-ov="${escapeHtml(ov.id)}">Edit</button>` : ''}
        </div>
      </div>
    `);
  }

  // Upcoming registration events (with .ics button)
  for (const ev of upcomingReg) {
    const hrs = Math.max(0, Math.round((ev._dt.getTime() - now) / 3600000));
    const countdown = hrs < 24 ? `${hrs}h left` : `${Math.ceil(hrs / 24)}d left`;
    cards.push(`
      <div class="ut-alert-card is-warn">
        <div class="ut-alert-top">
          <span class="ut-badge warn">REG EVENT · ${countdown}</span>
          <span style="font-size:0.75rem;opacity:0.85;">${escapeHtml(ev.semesterTarget || '')}</span>
        </div>
        <div class="ut-alert-main">${escapeHtml(ev.title)}</div>
        <div class="ut-alert-meta">${escapeHtml(ev._dt.toLocaleString())} ${ev.note ? '· ' + escapeHtml(ev.note) : ''}</div>
        <div class="ut-alert-actions">
          <button type="button" class="ut-btn primary" data-ut-ics-reg="${escapeHtml(ev.id)}">Add to Calendar (.ics)</button>
          ${!isFriendView ? `<button type="button" class="ut-btn danger" data-ut-del-reg="${escapeHtml(ev.id)}">Delete</button>` : ''}
        </div>
      </div>
    `);
  }

  // Due soon assessments (with .ics for urgent <=48h or high priority)
  for (const a of dueSoon) {
    const msLeft = a._dt.getTime() - now;
    const isUrgent = msLeft <= h48;
    const label = msLeft <= 0 ? 'DUE NOW' : isUrgent ? `${Math.max(1, Math.round(msLeft / 3600000))}h left` : `${Math.ceil(msLeft / 86400000)}d left`;
    const subj = subjectsById[a.subjectId];
    const isHigh = isUrgent || String(a.priority || '').toLowerCase() === 'high';
    cards.push(`
      <div class="ut-alert-card ${isUrgent ? 'is-urgent' : 'is-warn'}">
        <div class="ut-alert-top">
          <span class="ut-badge ${isUrgent ? 'urgent' : 'warn'}">${escapeHtml(a.type || 'Due')} · ${label}</span>
          <span style="font-size:0.75rem;opacity:0.85;">${escapeHtml(subj?.code || '')}</span>
        </div>
        <div class="ut-alert-main">${escapeHtml(a.title)}</div>
        <div class="ut-alert-meta">${escapeHtml(a._dt.toLocaleString())}</div>
        ${isHigh ? `
          <div class="ut-alert-actions">
            <button type="button" class="ut-btn" data-ut-ics-assess="${escapeHtml(a.id)}">Add to Calendar (.ics)</button>
          </div>
        ` : ''}
      </div>
    `);
  }

  // Planner warnings
  for (const msg of plannerAlerts) {
    cards.push(`
      <div class="ut-alert-card is-warn">
        <div class="ut-alert-top"><span class="ut-badge warn">Course Planner</span></div>
        <div class="ut-alert-main">${escapeHtml(msg)}</div>
      </div>
    `);
  }

  container.innerHTML = `
    <div class="ut-alerts-banner">
      <div class="ut-alerts-header">
        <div class="ut-alerts-title">
          Alerts &amp; Changes
          ${unreadCount > 0 ? `<span class="ut-alerts-count">${unreadCount}</span>` : ''}
        </div>
        ${!isFriendView ? `
          <div style="display:flex;gap:6px;">
            <button type="button" class="ut-btn" id="utAddReplacementBtn">+ Replacement</button>
            <button type="button" class="ut-btn" id="utAddRegBtn">+ Reg Date</button>
          </div>
        ` : ''}
      </div>
      <div class="ut-alert-list">
        ${cards.length ? cards.join('') : '<div class="ut-alert-meta">All clear for today &amp; tomorrow. No class changes or urgent deadlines.</div>'}
      </div>
    </div>
  `;

  // Bind buttons
  container.querySelector('#utAddRegBtn')?.addEventListener('click', () => onOpenAddRegEvent?.());
  container.querySelector('#utAddReplacementBtn')?.addEventListener('click', () => onOpenAddReplacement?.());

  container.querySelectorAll('[data-ut-ack]').forEach(btn => {
    btn.addEventListener('click', () => onAcknowledge?.(btn.dataset.utAck));
  });
  container.querySelectorAll('[data-ut-edit-ov]').forEach(btn => {
    btn.addEventListener('click', () => {
      const ov = activeOverrides.find(x => x.id === btn.dataset.utEditOv);
      if (ov) onEditOverride?.(ov);
    });
  });
  container.querySelectorAll('[data-ut-copy]').forEach(btn => {
    btn.addEventListener('click', () => {
      const ov = activeOverrides.find(x => x.id === btn.dataset.utCopy);
      if (!ov) return;
      const subj = subjectsById[ov.subjectId];
      copyToClipboard(formatWhatsAppOverride(ov, ov.subjectLabel || subj?.code || subj?.name || 'Class'));
    });
  });
  container.querySelectorAll('[data-ut-ics-reg]').forEach(btn => {
    btn.addEventListener('click', () => {
      const ev = upcomingReg.find(x => x.id === btn.dataset.utIcsReg);
      if (ev) {
        downloadIcsEvent({
          id: ev.id,
          title: ev.title,
          startDate: ev._dt,
          description: [ev.semesterTarget, ev.note].filter(Boolean).join(' — ')
        });
      }
    });
  });
  container.querySelectorAll('[data-ut-del-reg]').forEach(btn => {
    btn.addEventListener('click', () => onDeleteRegEvent?.(btn.dataset.utDelReg));
  });
  container.querySelectorAll('[data-ut-ics-assess]').forEach(btn => {
    btn.addEventListener('click', () => {
      const a = dueSoon.find(x => x.id === btn.dataset.utIcsAssess);
      if (a) {
        const subj = subjectsById[a.subjectId];
        downloadIcsEvent({
          id: a.id,
          title: `[${subj?.code || 'UniTrack'}] ${a.title}`,
          startDate: a._dt,
          description: a.notes || ''
        });
      }
    });
  });
}

/* ================= Today's Schedule Override Lookup ================= */

export function getOverrideForSlot(overrides, timetableSlotId, dateKey = toLocalDateKey()) {
  return overrides.find(o => o.date === dateKey && o.timetableSlotId === timetableSlotId) || null;
}

export function getReplacementClasses(overrides, dateKey = toLocalDateKey()) {
  return overrides.filter(o => o.date === dateKey && o.status === 'replacement' && !o.timetableSlotId);
}

/* ================= Compact Modals (Override + Reg Event) ================= */

export function openOverrideModal({
  db,
  currentUid,
  slot = null,          // timetableSlot object (null if adding replacement)
  existing = null,      // existing override doc if editing
  subjectLabel = '',
  dateKey = toLocalDateKey(),
  onSaved
}) {
  let backdrop = document.getElementById('utOverrideModal');
  if (!backdrop) {
    backdrop = document.createElement('div');
    backdrop.id = 'utOverrideModal';
    backdrop.className = 'ut-modal-backdrop';
    document.body.appendChild(backdrop);
  }

  const initStatus = existing?.status || (slot ? 'online' : 'replacement');
  const initDate = existing?.date || dateKey;

  backdrop.innerHTML = `
    <form class="ut-modal" id="utOverrideForm">
      <h3>${slot ? `Change Status · ${escapeHtml(subjectLabel)}` : 'Add Replacement / One-Off Class'}</h3>
      <div class="ut-alert-meta" style="margin-bottom:10px;">
        Updates <strong id="utSelectedDateLabel">${escapeHtml(initDate)}</strong> only. Your weekly timetable stays untouched.
      </div>
      ${!slot ? `
        <label class="ut-field">Subject Code / Name
          <input name="subjectLabel" required value="${escapeHtml(existing?.subjectLabel || subjectLabel)}" placeholder="e.g., BITP3113 OOP Lab" />
        </label>
      ` : ''}
      <div class="ut-row-2">
        <label class="ut-field">Date
          <input type="date" name="date" required value="${escapeHtml(initDate)}" />
        </label>
        <label class="ut-field">Status
          <select name="status">
            <option value="cancelled" ${initStatus === 'cancelled' ? 'selected' : ''}>Cancelled</option>
            <option value="online" ${initStatus === 'online' ? 'selected' : ''}>Online</option>
            <option value="room_changed" ${initStatus === 'room_changed' ? 'selected' : ''}>Room Changed</option>
            <option value="rescheduled" ${initStatus === 'rescheduled' ? 'selected' : ''}>Rescheduled</option>
            <option value="replacement" ${initStatus === 'replacement' ? 'selected' : ''}>Replacement</option>
          </select>
        </label>
      </div>
      <label class="ut-field">New Room or Meeting Link (optional)
        <input name="newLocationOrLink" value="${escapeHtml(existing?.newLocationOrLink || '')}" placeholder="e.g., https://meet.google.com/... or BK2" />
      </label>
      <div class="ut-row-2">
        <label class="ut-field">New Start (optional)
          <input type="time" name="newStartTime" value="${escapeHtml(existing?.newStartTime || '')}" />
        </label>
        <label class="ut-field">New End (optional)
          <input type="time" name="newEndTime" value="${escapeHtml(existing?.newEndTime || '')}" />
        </label>
      </div>
      <label class="ut-field">Note (optional)
        <textarea name="note" rows="2" placeholder="e.g., Quiz moved to Week 9">${escapeHtml(existing?.note || '')}</textarea>
      </label>
      <label style="display:flex;align-items:center;gap:6px;font-size:0.8rem;margin-bottom:12px;">
        <input type="checkbox" name="isShared" ${existing?.isShared === false ? '' : 'checked'} />
        Visible to friends (read-only)
      </label>
      <div style="display:flex;justify-content:space-between;gap:8px;flex-wrap:wrap;">
        ${existing ? `<button type="button" class="ut-btn danger" id="utDelOvBtn">Revert to Normal</button>` : '<span></span>'}
        <div style="display:flex;gap:6px;">
          <button type="button" class="ut-btn" id="utCloseOvBtn">Cancel</button>
          <button type="submit" class="ut-btn primary">Save Change</button>
        </div>
      </div>
    </form>
  `;

  backdrop.classList.add('open');
  const close = () => backdrop.classList.remove('open');
  backdrop.querySelector('#utCloseOvBtn').addEventListener('click', close);
  backdrop.onclick = e => { if (e.target === backdrop) close(); };

  const dateInput = backdrop.querySelector('input[name="date"]');
  const dateLabel = backdrop.querySelector('#utSelectedDateLabel');
  dateInput?.addEventListener('change', () => {
    if (dateLabel) dateLabel.textContent = dateInput.value || initDate;
  });

  backdrop.querySelector('#utDelOvBtn')?.addEventListener('click', async () => {
    await deleteScheduleOverride(db, existing.id);
    close();
    showToast('Reverted to regular class');
    onSaved?.();
  });

  backdrop.querySelector('#utOverrideForm').addEventListener('submit', async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await upsertScheduleOverride(db, currentUid, {
      id: existing?.id,
      subjectId: slot?.subjectId || existing?.subjectId || '',
      subjectLabel: slot ? subjectLabel : fd.get('subjectLabel'),
      timetableSlotId: slot?.id || existing?.timetableSlotId || '',
      date: fd.get('date'),
      status: fd.get('status'),
      newLocationOrLink: fd.get('newLocationOrLink'),
      newStartTime: fd.get('newStartTime'),
      newEndTime: fd.get('newEndTime'),
      origStartTime: slot?.startTime || existing?.origStartTime || '',
      origEndTime: slot?.endTime || existing?.origEndTime || '',
      note: fd.get('note'),
      isShared: fd.get('isShared') === 'on',
      createdAt: existing?.createdAt
    });
    close();
    showToast('Class status saved');
    onSaved?.();
  });
}

export function openRegEventModal({ db, currentUid, onSaved }) {
  let backdrop = document.getElementById('utRegModal');
  if (!backdrop) {
    backdrop = document.createElement('div');
    backdrop.id = 'utRegModal';
    backdrop.className = 'ut-modal-backdrop';
    document.body.appendChild(backdrop);
  }

  backdrop.innerHTML = `
    <form class="ut-modal" id="utRegForm">
      <h3>Add Registration / Key Date</h3>
      <label class="ut-field">Title
        <input name="title" required placeholder="e.g., Course Registration Opens" />
      </label>
      <div class="ut-row-2">
        <label class="ut-field">Date &amp; Time
          <input type="datetime-local" name="dateTime" required />
        </label>
        <label class="ut-field">Target Semester
          <input name="semesterTarget" placeholder="e.g., Sem 2 2026/2027" />
        </label>
      </div>
      <label class="ut-field">Note (optional)
        <textarea name="note" rows="2" placeholder="e.g., Portal opens at 9 AM sharp"></textarea>
      </label>
      <label style="display:flex;align-items:center;gap:6px;font-size:0.8rem;margin-bottom:12px;">
        <input type="checkbox" name="isShared" checked />
        Share with friends (read-only)
      </label>
      <div style="display:flex;justify-content:flex-end;gap:6px;">
        <button type="button" class="ut-btn" id="utCloseRegBtn">Cancel</button>
        <button type="submit" class="ut-btn primary">Save Event</button>
      </div>
    </form>
  `;

  backdrop.classList.add('open');
  const close = () => backdrop.classList.remove('open');
  backdrop.querySelector('#utCloseRegBtn').addEventListener('click', close);
  backdrop.onclick = e => { if (e.target === backdrop) close(); };

  backdrop.querySelector('#utRegForm').addEventListener('submit', async e => {
    e.preventDefault();
    const fd = new FormData(e.target);
    await saveRegEvent(db, currentUid, {
      title: fd.get('title'),
      dateTime: fd.get('dateTime'),
      semesterTarget: fd.get('semesterTarget'),
      note: fd.get('note'),
      isShared: fd.get('isShared') === 'on'
    });
    close();
    showToast('Event added');
    onSaved?.();
  });
}

/* ================= Next-Sem Course Planner Upgrades ================= */

export function renderCoursePlannerUpgrades({
  container,
  db,
  currentUid,
  courses = [],
  friendCourses = null,    // optional array for side-by-side comparison
  friendName = 'Friend',
  plannerShared = false,
  activePlan = 'A',
  minCredits = 12,
  maxCredits = 18,
  isFriendView = false,
  onPlanSwitch,
  onChanged
}) {
  if (!container) return;

  const plan = activePlan === 'B' ? 'B' : 'A';
  const { clashMap, uniquePairs } = detectPlanClashes(courses, plan);
  const totalCredits = sumCredits(courses);
  const creditOutOfRange = totalCredits > maxCredits || (totalCredits > 0 && totalCredits < minCredits);

  const rowsHtml = courses.map(c => {
    const slots = getCourseSlots(c, plan);
    const clashes = clashMap[c.id] ? [...clashMap[c.id]] : [];
    const status = c.planStatus || 'Target';
    const slotText = slots.length
      ? slots.map(s =>
          `${s.section ? 'Sec ' + escapeHtml(s.section) + ' · ' : ''}${escapeHtml(s.day)} ${escapeHtml(s.startTime)}–${escapeHtml(s.endTime)}${s.venue ? ' @ ' + escapeHtml(s.venue) : ''}`
        ).join('<br>')
      : `<em>No Plan ${plan} slot set</em>`;

    return `
      <div class="ut-course-row ${clashes.length ? 'has-clash' : ''}">
        <div class="ut-alert-top">
          <strong>${escapeHtml(c.subjectCode || c.code || '')} ${escapeHtml(c.title || c.subjectName || '')}</strong>
          <span style="font-size:0.75rem;opacity:0.85;">${Number(c.credits ?? c.creditHours ?? 0)} cr</span>
        </div>
        <div class="ut-alert-meta">${slotText}</div>
        ${clashes.length ? `<div style="color:#fca5a5;font-size:0.76rem;font-weight:700;margin-top:4px;">⚠ Clashes with ${escapeHtml(clashes.join(', '))}</div>` : ''}
        <div class="ut-chip-group">
          ${isFriendView
            ? `<span class="ut-chip selected" data-status="${escapeHtml(status)}">${escapeHtml(status)}</span>`
            : PLAN_STATUSES.map(st => `
                <button type="button" class="ut-chip ${status === st ? 'selected' : ''}"
                  data-status="${escapeHtml(st)}" data-ut-plan-id="${escapeHtml(c.id)}">${escapeHtml(st)}</button>
              `).join('')
          }
        </div>
      </div>
    `;
  }).join('');

  // Optional side-by-side comparison table when a friend shares their planner
  let compareHtml = '';
  if (Array.isArray(friendCourses) && friendCourses.length) {
    const myByCode = Object.fromEntries(courses.map(c => [(c.subjectCode || c.code || '').toUpperCase(), c]));
    const frByCode = Object.fromEntries(friendCourses.map(c => [(c.subjectCode || c.code || '').toUpperCase(), c]));
    const allCodes = [...new Set([...Object.keys(myByCode), ...Object.keys(frByCode)])].filter(Boolean).sort();

    compareHtml = `
      <div class="ut-alerts-banner" style="margin-top:12px;">
        <div class="ut-alerts-title">Side-by-Side vs ${escapeHtml(friendName)} (Plan ${plan})</div>
        <table class="ut-compare-table">
          <thead><tr><th>Course</th><th>You</th><th>${escapeHtml(friendName)}</th></tr></thead>
          <tbody>
            ${allCodes.map(code => {
              const mc = myByCode[code];
              const fc = frByCode[code];
              const mSlots = mc ? getCourseSlots(mc, plan) : [];
              const fSlots = fc ? getCourseSlots(fc, plan) : [];
              const ms = mSlots.length ? mSlots.map(s => `${s.section || '-'} (${s.day.slice(0, 3)} ${s.startTime})`).join(', ') : '—';
              const fs = fSlots.length ? fSlots.map(s => `${s.section || '-'} (${s.day.slice(0, 3)} ${s.startTime})`).join(', ') : '—';
              const sameSec = mSlots.length > 0 && fSlots.length > 0 && ms === fs;
              return `
                <tr>
                  <td><strong>${escapeHtml(code)}</strong></td>
                  <td>${escapeHtml(ms)}</td>
                  <td class="${sameSec ? 'ut-compare-match' : ''}">${escapeHtml(fs)}${sameSec ? ' ✓' : ''}</td>
                </tr>
              `;
            }).join('')}
          </tbody>
        </table>
      </div>
    `;
  }

  container.innerHTML = `
    <div class="ut-planner-toolbar">
      <div class="ut-seg">
        <button type="button" class="ut-btn ${plan === 'A' ? 'active' : ''}" data-ut-plan="A">Plan A (Primary)</button>
        <button type="button" class="ut-btn ${plan === 'B' ? 'active' : ''}" data-ut-plan="B">Plan B (Backup)</button>
      </div>
      <span class="ut-credit-pill ${creditOutOfRange ? 'warn' : ''}">
        ${totalCredits} cr${creditOutOfRange ? ` (target ${minCredits}–${maxCredits})` : ''}
      </span>
    </div>
    ${!isFriendView ? `
      <label style="display:flex;align-items:center;gap:8px;font-size:0.8rem;margin-bottom:10px;opacity:0.9;">
        <input type="checkbox" id="utSharePlannerToggle" ${plannerShared ? 'checked' : ''} />
        Share my Next-Sem Course Planner with friends (read-only)
      </label>
    ` : ''}
    ${uniquePairs.length ? `
      <div class="ut-alert-card is-urgent" style="margin-bottom:10px;">
        <strong>${uniquePairs.length} clash${uniquePairs.length > 1 ? 'es' : ''} in Plan ${plan}:</strong>
        ${escapeHtml(uniquePairs.join(' · '))}
      </div>
    ` : ''}
    ${rowsHtml || '<div class="ut-alert-meta">No planned courses yet.</div>'}
    ${compareHtml}
  `;

  container.querySelectorAll('[data-ut-plan]').forEach(btn => {
    btn.addEventListener('click', () => onPlanSwitch?.(btn.dataset.utPlan));
  });

  container.querySelector('#utSharePlannerToggle')?.addEventListener('change', async e => {
    await setPlannerShareToggle(db, currentUid, courses, e.target.checked);
    showToast(e.target.checked ? 'Planner shared (read-only)' : 'Planner set to private');
    onChanged?.();
  });

  container.querySelectorAll('[data-ut-plan-id]').forEach(btn => {
    btn.addEventListener('click', async () => {
      await updatePlannedCourseStatus(db, btn.dataset.utPlanId, btn.dataset.status);
      onChanged?.();
    });
  });
}
