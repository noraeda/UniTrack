// unitrack-alerts.js — UniTrack Alerts, Class Overrides, Course Planner Upgrades & .ics Export
// Built for Firebase Compat SDK v10.12.2 (classic script — exposes window.UniTrackAlerts)
(function (global) {
  'use strict';

  const OVERRIDE_STATUS_META = {
    cancelled:    { label: 'Cancelled',    cls: 'cancelled' },
    online:       { label: 'Online',       cls: 'online' },
    room_changed: { label: 'Room Changed', cls: 'room_changed' },
    rescheduled:  { label: 'Rescheduled',  cls: 'rescheduled' },
    replacement:  { label: 'Replacement',  cls: 'replacement' }
  };

  const PLAN_STATUSES = ['Target', 'Backup Needed', 'Seat Full', 'Locked In'];
  const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

  /* ================= Helpers (Local-time safe, XSS-safe) ================= */

  function toLocalDateKey(d) {
    const dt = d instanceof Date ? d : new Date();
    const y = dt.getFullYear();
    const m = String(dt.getMonth() + 1).padStart(2, '0');
    const day = String(dt.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function getTomorrowDateKey() {
    const dt = new Date();
    dt.setDate(dt.getDate() + 1);
    return toLocalDateKey(dt);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function safeHttpUrl(raw) {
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

  function parseLocalDateTime(val) {
    if (!val) return null;
    if (typeof val.toDate === 'function') return val.toDate();
    const s = String(val).trim();
    if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
      const parts = s.split('-').map(Number);
      return new Date(parts[0], parts[1] - 1, parts[2], 23, 59, 0);
    }
    const dt = new Date(s);
    return Number.isNaN(dt.getTime()) ? null : dt;
  }

  function toMinutes(hhmm) {
    const m = String(hhmm || '').trim().match(/^(\d{1,2}):(\d{2})$/);
    if (!m) return null;
    return Number(m[1]) * 60 + Number(m[2]);
  }

  function to24h(raw) {
    const m = String(raw || '').trim().toLowerCase().match(/^(\d{1,2})(?::(\d{2}))?\s*(am|pm)?$/);
    if (!m) return null;
    let h = Number(m[1]);
    const min = m[2] ? Number(m[2]) : 0;
    const ap = m[3];
    if (ap === 'pm' && h < 12) h += 12;
    if (ap === 'am' && h === 12) h = 0;
    if (h > 23 || min > 59) return null;
    return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
  }

  function normalizeDay(day) {
    if (typeof day === 'number') return DAY_NAMES[day] || '';
    const s = String(day || '').trim().toLowerCase();
    if (!s) return '';
    const hit = DAY_NAMES.find(n => n.toLowerCase().startsWith(s.slice(0, 3)));
    return hit || String(day || '').trim();
  }

  // Parses explicit time ranges inside free-text section strings like "S1 (Mon 10:00-12:00)" or "S2 (Tue 2pm–4pm)"
  function parseFreeTextSlot(text) {
    const s = String(text || '').trim();
    if (!s) return null;
    const dayMatch = s.match(/\b(mon|tue|wed|thu|fri|sat|sun)[a-z]*\b/i);
    const rangeMatch = s.match(/(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)\s*[-–to]+\s*(\d{1,2}(?::\d{2})?\s*(?:am|pm)?)/i);
    if (!dayMatch || !rangeMatch) return null;
    const startTime = to24h(rangeMatch[1]);
    const endTime = to24h(rangeMatch[2]);
    if (!startTime || !endTime) return null;
    const secMatch = s.match(/^(?:sec(?:tion)?\s*)?([A-Za-z0-9]+)/i);
    return {
      day: normalizeDay(dayMatch[1]),
      startTime,
      endTime,
      section: secMatch ? secMatch[1] : '',
      venue: ''
    };
  }

  function showToast(msg) {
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

  function serverTs() {
    if (global.firebase && global.firebase.firestore && global.firebase.firestore.FieldValue) {
      return global.firebase.firestore.FieldValue.serverTimestamp();
    }
    return new Date().toISOString();
  }

  /* ================= WhatsApp 1-Line Copy ================= */

  function formatWhatsAppOverride(override, subjectLabel) {
    const label = subjectLabel || 'Class';
    const meta = (OVERRIDE_STATUS_META[override.status] && OVERRIDE_STATUS_META[override.status].label) || override.status;
    const timePart = override.newStartTime
      ? `${override.newStartTime}${override.newEndTime ? '–' + override.newEndTime : ''}`
      : (override.origStartTime ? `${override.origStartTime}${override.origEndTime ? '–' + override.origEndTime : ''}` : '');
    const parts = [
      `[${String(meta).toUpperCase()}] ${label}`,
      `${override.date}${timePart ? ' ' + timePart : ''}`
    ];
    if (override.newLocationOrLink) parts.push(override.newLocationOrLink);
    if (override.note) parts.push(`Note: ${override.note}`);
    return parts.join(' | ');
  }

  async function copyToClipboard(text) {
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

  function escIcs(str) {
    return String(str || '')
      .replace(/\\/g, '\\\\')
      .replace(/\r?\n/g, '\\n')
      .replace(/,/g, '\\,')
      .replace(/;/g, '\\;');
  }

  function toIcsUtc(date) {
    return date.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');
  }

  function downloadIcsEvent(opts) {
    const start = opts.startDate instanceof Date ? opts.startDate : parseLocalDateTime(opts.startDate);
    if (!start) {
      showToast('Invalid date for calendar export');
      return;
    }
    const end = opts.endDate instanceof Date ? opts.endDate : new Date(start.getTime() + 60 * 60 * 1000);
    const uid = `${opts.id || Date.now()}@unitrack.pwa`;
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
      `SUMMARY:${escIcs(opts.title)}`,
      opts.description ? `DESCRIPTION:${escIcs(opts.description)}` : '',
      opts.location ? `LOCATION:${escIcs(opts.location)}` : '',
      'BEGIN:VALARM',
      'TRIGGER:-P1D',
      'ACTION:DISPLAY',
      `DESCRIPTION:${escIcs(opts.title)} (Tomorrow)`,
      'END:VALARM',
      'BEGIN:VALARM',
      'TRIGGER:-PT1H',
      'ACTION:DISPLAY',
      `DESCRIPTION:${escIcs(opts.title)} (In 1 hour)`,
      'END:VALARM',
      'END:VEVENT',
      'END:VCALENDAR'
    ].filter(Boolean);

    const blob = new Blob([lines.join('\r\n') + '\r\n'], { type: 'text/calendar;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${String(opts.title || 'unitrack-event').replace(/[^a-z0-9-_]+/gi, '_')}.ics`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    showToast('Calendar file (.ics) downloaded');
  }

  /* ================= Firestore Compat Queries (Zero Composite Indexes) ================= */

  async function loadScheduleOverrides(db, targetUid, opts) {
    const isFriendView = !!(opts && opts.isFriendView);
    let q = db.collection('scheduleOverrides').where('ownerUid', '==', targetUid);
    if (isFriendView) q = q.where('isShared', '==', true);
    const snap = await q.get();
    return snap.docs.map(d => Object.assign({ id: d.id }, d.data()))
      .sort((a, b) => (a.date || '').localeCompare(b.date || ''));
  }

  async function upsertScheduleOverride(db, currentUid, payload) {
    const col = db.collection('scheduleOverrides');
    const ref = payload.id ? col.doc(payload.id) : col.doc();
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
      acknowledged: false,
      isShared: payload.isShared !== false,
      createdAt: payload.createdAt || serverTs()
    };
    await ref.set(data, { merge: true });
    return data;
  }

  async function acknowledgeOverride(db, overrideId) {
    await db.collection('scheduleOverrides').doc(overrideId).update({ acknowledged: true });
  }

  async function deleteScheduleOverride(db, overrideId) {
    await db.collection('scheduleOverrides').doc(overrideId).delete();
  }

  async function loadRegEvents(db, targetUid, opts) {
    const isFriendView = !!(opts && opts.isFriendView);
    let q = db.collection('regEvents').where('ownerUid', '==', targetUid);
    if (isFriendView) q = q.where('isShared', '==', true);
    const snap = await q.get();
    return snap.docs.map(d => Object.assign({ id: d.id }, d.data()))
      .sort((a, b) => (a.dateTime || '').localeCompare(b.dateTime || ''));
  }

  async function saveRegEvent(db, currentUid, payload) {
    const col = db.collection('regEvents');
    const ref = payload.id ? col.doc(payload.id) : col.doc();
    const data = {
      id: ref.id,
      ownerUid: currentUid,
      title: String(payload.title || '').trim(),
      dateTime: payload.dateTime,
      semesterTarget: (payload.semesterTarget || '').trim(),
      note: (payload.note || '').trim(),
      isShared: payload.isShared !== false,
      createdAt: payload.createdAt || serverTs()
    };
    await ref.set(data, { merge: true });
    return data;
  }

  async function deleteRegEvent(db, eventId) {
    await db.collection('regEvents').doc(eventId).delete();
  }

  async function loadPlannedCoursesShared(db, friendUid) {
    const snap = await db.collection('plannedCourses')
      .where('ownerUid', '==', friendUid)
      .where('isShared', '==', true)
      .get();
    return snap.docs.map(d => Object.assign({ id: d.id }, d.data()));
  }

  async function updatePlannedCourseStatus(db, planId, planStatus) {
    await db.collection('plannedCourses').doc(planId).update({ planStatus });
  }

  async function setPlannerShareToggle(db, currentUid, courses, isShared) {
    const batch = db.batch();
    const flag = !!isShared;
    for (const c of courses) {
      batch.update(db.collection('plannedCourses').doc(c.id), {
        isShared: flag,
        isPrivate: !flag // stays in sync with UniTrack's existing Keep Private toggle
      });
    }
    batch.set(db.collection('users').doc(currentUid), { plannerShared: flag }, { merge: true });
    await batch.commit();
  }

  /* ================= Clash Detection & Backup Audit ================= */

  function getCourseSlots(course, plan) {
    const mode = plan === 'B' ? 'B' : 'A';
    if (mode === 'A') {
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
      // Fallback: try parsing text from existing UniTrack plannerModal (#planSectionInput)
      const parsed = parseFreeTextSlot(course.preferredSection || course.section || '');
      return parsed ? [parsed] : [];
    }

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
    const parsed = parseFreeTextSlot(course.backupSection || course.backup || '');
    return parsed ? [parsed] : [];
  }

  function detectPlanClashes(courses, plan) {
    const flat = [];
    for (const c of courses) {
      const label = c.subjectCode || c.code || c.title || c.name || c.subjectName || c.id;
      for (const s of getCourseSlots(c, plan)) {
        const start = toMinutes(s.startTime);
        const end = toMinutes(s.endTime);
        if (s.day && start !== null && end !== null && end > start) {
          flat.push({ courseId: c.id, label, day: s.day, start, end, startTime: s.startTime, endTime: s.endTime });
        }
      }
    }

    const clashMap = {};
    const pairs = [];
    for (let i = 0; i < flat.length; i++) {
      for (let j = i + 1; j < flat.length; j++) {
        const a = flat[i];
        const b = flat[j];
        if (a.courseId === b.courseId) continue;
        if (a.day === b.day && a.start < b.end && b.start < a.end) {
          (clashMap[a.courseId] = clashMap[a.courseId] || new Set()).add(`${b.label} (${b.day} ${b.startTime}–${b.endTime})`);
          (clashMap[b.courseId] = clashMap[b.courseId] || new Set()).add(`${a.label} (${a.day} ${a.startTime}–${a.endTime})`);
          pairs.push(`${a.label} & ${b.label} (${a.day})`);
        }
      }
    }

    return { clashMap, uniquePairs: Array.from(new Set(pairs)) };
  }

  function sumCredits(courses) {
    return courses.reduce((acc, c) => acc + (Number(c.credits != null ? c.credits : (c.creditHours || 0)) || 0), 0);
  }

  function courseHasAnyBackup(c) {
    return getCourseSlots(c, 'B').length > 0 || Boolean(String(c.backupSection || c.backup || '').trim());
  }

  /* ================= Dashboard Badge Dot ================= */

  function updateDashboardNavBadge(overrides, navSelector) {
    const sel = navSelector || '[data-tab="dashboard"]';
    const navBtn = document.querySelector(sel);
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
    const hasUnread = overrides.some(o => (o.date === today || o.date === tomorrow) && !o.acknowledged);
    dot.classList.toggle('show', hasUnread);
  }

  /* ================= Dashboard "Alerts & Changes" Banner ================= */

  function renderAlertsBanner(opts) {
    const container = opts.container;
    if (!container) return;

    const overrides = opts.overrides || [];
    const assessments = opts.assessments || [];
    const regEvents = opts.regEvents || [];
    const plannedCourses = opts.plannedCourses || [];
    const subjectsById = opts.subjectsById || {};
    const isFriendView = !!opts.isFriendView;

    const todayKey = toLocalDateKey();
    const tomorrowKey = getTomorrowDateKey();
    const now = Date.now();
    const h48 = 48 * 3600 * 1000;
    const d7 = 7 * 24 * 3600 * 1000;

    // (a) Overrides for today or tomorrow
    const activeOverrides = overrides
      .filter(o => o.date === todayKey || o.date === tomorrowKey)
      .sort((a, b) => a.date.localeCompare(b.date) || (a.acknowledged ? 1 : -1));

    // (b) Assessments due within 48h / 7d (supports status === 'Submitted / Done' or completed/done booleans)
    const dueSoon = assessments
      .filter(a => {
        const done = a.completed || a.done || String(a.status || '').toLowerCase().includes('done');
        return !done && (!isFriendView || a.isPrivate === false);
      })
      .map(a => Object.assign({}, a, { _dt: parseLocalDateTime(a.dueDateTime || a.dueDate) }))
      .filter(a => a._dt && a._dt.getTime() - now >= -12 * 3600 * 1000 && a._dt.getTime() - now <= d7)
      .sort((a, b) => a._dt - b._dt);

    // (c) Registration / Add-Drop events within 7 days
    const upcomingReg = regEvents
      .map(e => Object.assign({}, e, { _dt: parseLocalDateTime(e.dateTime) }))
      .filter(e => e._dt && e._dt.getTime() - now >= -6 * 3600 * 1000 && e._dt.getTime() - now <= d7)
      .sort((a, b) => a._dt - b._dt);

    // (d) Course planner clashes & missing backups (owner view only)
    const plannerAlerts = [];
    if (!isFriendView && plannedCourses.length) {
      const clashes = detectPlanClashes(plannedCourses, 'A');
      clashes.uniquePairs.forEach(p => plannerAlerts.push(`Time clash in Plan A: ${p}`));
      const missingBackup = plannedCourses.filter(
        c => c.planStatus === 'Backup Needed' || c.planStatus === 'Seat Full' || !courseHasAnyBackup(c)
      );
      if (missingBackup.length) {
        const names = missingBackup.map(c => c.subjectCode || c.code || c.name || c.title).join(', ');
        plannerAlerts.push(`Backup slot / action needed: ${names}`);
      }
    }

    const unreadCount = activeOverrides.filter(o => !o.acknowledged).length
      + dueSoon.filter(a => a._dt.getTime() - now <= h48).length
      + upcomingReg.length
      + plannerAlerts.length;

    const cards = [];

    for (const ov of activeOverrides) {
      const subj = subjectsById[ov.subjectId];
      const subjLabel = ov.subjectLabel || (subj && (subj.code || subj.name)) || 'Class';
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
            <span style="font-size:0.75rem;opacity:0.85;">${escapeHtml((subj && subj.code) || '')}</span>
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

    const addRegBtn = container.querySelector('#utAddRegBtn');
    if (addRegBtn) addRegBtn.addEventListener('click', () => opts.onOpenAddRegEvent && opts.onOpenAddRegEvent());
    const addRepBtn = container.querySelector('#utAddReplacementBtn');
    if (addRepBtn) addRepBtn.addEventListener('click', () => opts.onOpenAddReplacement && opts.onOpenAddReplacement());

    container.querySelectorAll('[data-ut-ack]').forEach(btn => {
      btn.addEventListener('click', () => opts.onAcknowledge && opts.onAcknowledge(btn.dataset.utAck));
    });
    container.querySelectorAll('[data-ut-edit-ov]').forEach(btn => {
      btn.addEventListener('click', () => {
        const ov = activeOverrides.find(x => x.id === btn.dataset.utEditOv);
        if (ov && opts.onEditOverride) opts.onEditOverride(ov);
      });
    });
    container.querySelectorAll('[data-ut-copy]').forEach(btn => {
      btn.addEventListener('click', () => {
        const ov = activeOverrides.find(x => x.id === btn.dataset.utCopy);
        if (!ov) return;
        const subj = subjectsById[ov.subjectId];
        copyToClipboard(formatWhatsAppOverride(ov, ov.subjectLabel || (subj && (subj.code || subj.name)) || 'Class'));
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
      btn.addEventListener('click', () => opts.onDeleteRegEvent && opts.onDeleteRegEvent(btn.dataset.utDelReg));
    });
    container.querySelectorAll('[data-ut-ics-assess]').forEach(btn => {
      btn.addEventListener('click', () => {
        const a = dueSoon.find(x => x.id === btn.dataset.utIcsAssess);
        if (a) {
          const subj = subjectsById[a.subjectId];
          downloadIcsEvent({
            id: a.id,
            title: `[${(subj && subj.code) || 'UniTrack'}] ${a.title}`,
            startDate: a._dt,
            description: a.notes || ''
          });
        }
      });
    });
  }

  /* ================= Today's Schedule Override Lookup ================= */

  function getOverrideForSlot(overrides, timetableSlotId, dateKey) {
    const dk = dateKey || toLocalDateKey();
    return overrides.find(o => o.date === dk && o.timetableSlotId === timetableSlotId) || null;
  }

  function getReplacementClasses(overrides, dateKey) {
    const dk = dateKey || toLocalDateKey();
    return overrides.filter(o => o.date === dk && o.status === 'replacement' && !o.timetableSlotId);
  }

  /* ================= Compact Modals (Override + Reg Event) ================= */

  function openOverrideModal(opts) {
    const db = opts.db;
    const currentUid = opts.currentUid;
    const slot = opts.slot || null;
    const existing = opts.existing || null;
    const subjectLabel = opts.subjectLabel || '';
    const dateKey = opts.dateKey || toLocalDateKey();
    const onSaved = opts.onSaved;

    let backdrop = document.getElementById('utOverrideModal');
    if (!backdrop) {
      backdrop = document.createElement('div');
      backdrop.id = 'utOverrideModal';
      backdrop.className = 'ut-modal-backdrop';
      document.body.appendChild(backdrop);
    }

    const initStatus = (existing && existing.status) || (slot ? 'online' : 'replacement');
    const initDate = (existing && existing.date) || dateKey;

    backdrop.innerHTML = `
      <form class="ut-modal" id="utOverrideForm">
        <h3>${slot ? `Change Status · ${escapeHtml(subjectLabel)}` : 'Add Replacement / One-Off Class'}</h3>
        <div class="ut-alert-meta" style="margin-bottom:10px;">
          Updates <strong id="utSelectedDateLabel">${escapeHtml(initDate)}</strong> only. Your weekly timetable stays untouched.
        </div>
        ${!slot ? `
          <label class="ut-field">Subject Code / Name
            <input name="subjectLabel" required value="${escapeHtml((existing && existing.subjectLabel) || subjectLabel)}" placeholder="e.g., BITP3113 OOP Lab" />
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
          <input name="newLocationOrLink" value="${escapeHtml((existing && existing.newLocationOrLink) || '')}" placeholder="e.g., https://meet.google.com/... or BK2" />
        </label>
        <div class="ut-row-2">
          <label class="ut-field">New Start (optional)
            <input type="time" name="newStartTime" value="${escapeHtml((existing && existing.newStartTime) || '')}" />
          </label>
          <label class="ut-field">New End (optional)
            <input type="time" name="newEndTime" value="${escapeHtml((existing && existing.newEndTime) || '')}" />
          </label>
        </div>
        <label class="ut-field">Note (optional)
          <textarea name="note" rows="2" placeholder="e.g., Quiz moved to Week 9">${escapeHtml((existing && existing.note) || '')}</textarea>
        </label>
        <label style="display:flex;align-items:center;gap:6px;font-size:0.8rem;margin-bottom:12px;">
          <input type="checkbox" name="isShared" ${existing && existing.isShared === false ? '' : 'checked'} />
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
    if (dateInput && dateLabel) {
      dateInput.addEventListener('change', () => {
        dateLabel.textContent = dateInput.value || initDate;
      });
    }

    const delBtn = backdrop.querySelector('#utDelOvBtn');
    if (delBtn) {
      delBtn.addEventListener('click', async () => {
        await deleteScheduleOverride(db, existing.id);
        close();
        showToast('Reverted to regular class');
        if (onSaved) onSaved();
      });
    }

    backdrop.querySelector('#utOverrideForm').addEventListener('submit', async e => {
      e.preventDefault();
      const fd = new FormData(e.target);
      await upsertScheduleOverride(db, currentUid, {
        id: existing ? existing.id : undefined,
        subjectId: (slot && slot.subjectId) || (existing && existing.subjectId) || '',
        subjectLabel: slot ? subjectLabel : fd.get('subjectLabel'),
        timetableSlotId: (slot && slot.id) || (existing && existing.timetableSlotId) || '',
        date: fd.get('date'),
        status: fd.get('status'),
        newLocationOrLink: fd.get('newLocationOrLink'),
        newStartTime: fd.get('newStartTime'),
        newEndTime: fd.get('newEndTime'),
        origStartTime: (slot && slot.startTime) || (existing && existing.origStartTime) || '',
        origEndTime: (slot && slot.endTime) || (existing && existing.origEndTime) || '',
        note: fd.get('note'),
        isShared: fd.get('isShared') === 'on',
        createdAt: existing ? existing.createdAt : undefined
      });
      close();
      showToast('Class status saved');
      if (onSaved) onSaved();
    });
  }

  function openRegEventModal(opts) {
    const db = opts.db;
    const currentUid = opts.currentUid;
    const onSaved = opts.onSaved;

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
      if (onSaved) onSaved();
    });
  }

  /* ================= Next-Sem Course Planner Upgrades ================= */

  function renderCoursePlannerUpgrades(opts) {
    const container = opts.container;
    if (!container) return;

    const db = opts.db;
    const currentUid = opts.currentUid;
    const courses = opts.courses || [];
    const friendCourses = opts.friendCourses || null;
    const friendName = opts.friendName || 'Friend';
    const plannerShared = !!opts.plannerShared;
    const plan = opts.activePlan === 'B' ? 'B' : 'A';
    const minCredits = opts.minCredits != null ? opts.minCredits : 12;
    const maxCredits = opts.maxCredits != null ? opts.maxCredits : 18;
    const isFriendView = !!opts.isFriendView;

    const clashInfo = detectPlanClashes(courses, plan);
    const clashMap = clashInfo.clashMap;
    const uniquePairs = clashInfo.uniquePairs;
    const totalCredits = sumCredits(courses);
    const creditOutOfRange = totalCredits > maxCredits || (totalCredits > 0 && totalCredits < minCredits);

    const rowsHtml = courses.map(c => {
      const slots = getCourseSlots(c, plan);
      const clashes = clashMap[c.id] ? Array.from(clashMap[c.id]) : [];
      const status = c.planStatus || 'Target';
      const fallbackText = plan === 'A'
        ? (c.preferredSection || c.section || '')
        : (c.backupSection || c.backup || '');

      const slotText = slots.length
        ? slots.map(s =>
            `${s.section ? 'Sec ' + escapeHtml(s.section) + ' · ' : ''}${escapeHtml(s.day)} ${escapeHtml(s.startTime)}–${escapeHtml(s.endTime)}${s.venue ? ' @ ' + escapeHtml(s.venue) : ''}`
          ).join('<br>')
        : (fallbackText
            ? `${escapeHtml(fallbackText)} <em style="opacity:0.75;">(add time range e.g. Mon 10:00–12:00 for clash check)</em>`
            : `<em>No Plan ${plan} slot set</em>`);

      return `
        <div class="ut-course-row ${clashes.length ? 'has-clash' : ''}">
          <div class="ut-alert-top">
            <strong>${escapeHtml(c.subjectCode || c.code || '')} ${escapeHtml(c.title || c.name || c.subjectName || '')}</strong>
            <span style="font-size:0.75rem;opacity:0.85;">${Number(c.credits != null ? c.credits : (c.creditHours || 0))} cr</span>
          </div>
          <div class="ut-alert-meta">${slotText}</div>
          ${clashes.length ? `<div class="ut-clash-text">⚠ Clashes with ${escapeHtml(clashes.join(', '))}</div>` : ''}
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

    let compareHtml = '';
    if (Array.isArray(friendCourses) && friendCourses.length) {
      const codeOf = c => String(c.subjectCode || c.code || '').toUpperCase();
      const myByCode = Object.fromEntries(courses.map(c => [codeOf(c), c]));
      const frByCode = Object.fromEntries(friendCourses.map(c => [codeOf(c), c]));
      const allCodes = Array.from(new Set([...Object.keys(myByCode), ...Object.keys(frByCode)])).filter(Boolean).sort();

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
                const ms = mSlots.length
                  ? mSlots.map(s => `${s.section || '-'} (${s.day.slice(0, 3)} ${s.startTime})`).join(', ')
                  : (mc ? (plan === 'A' ? mc.preferredSection : mc.backupSection) || '—' : '—');
                const fs = fSlots.length
                  ? fSlots.map(s => `${s.section || '-'} (${s.day.slice(0, 3)} ${s.startTime})`).join(', ')
                  : (fc ? (plan === 'A' ? fc.preferredSection : fc.backupSection) || '—' : '—');
                const sameSec = ms !== '—' && ms === fs;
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
      btn.addEventListener('click', () => opts.onPlanSwitch && opts.onPlanSwitch(btn.dataset.utPlan));
    });

    const shareToggle = container.querySelector('#utSharePlannerToggle');
    if (shareToggle) {
      shareToggle.addEventListener('change', async e => {
        await setPlannerShareToggle(db, currentUid, courses, e.target.checked);
        showToast(e.target.checked ? 'Planner shared (read-only)' : 'Planner set to private');
        if (opts.onChanged) opts.onChanged();
      });
    }

    container.querySelectorAll('[data-ut-plan-id]').forEach(btn => {
      btn.addEventListener('click', async () => {
        await updatePlannedCourseStatus(db, btn.dataset.utPlanId, btn.dataset.status);
        if (opts.onChanged) opts.onChanged();
      });
    });
  }

  global.UniTrackAlerts = {
    OVERRIDE_STATUS_META,
    PLAN_STATUSES,
    toLocalDateKey,
    getTomorrowDateKey,
    escapeHtml,
    safeHttpUrl,
    parseLocalDateTime,
    showToast,
    formatWhatsAppOverride,
    copyToClipboard,
    downloadIcsEvent,
    loadScheduleOverrides,
    upsertScheduleOverride,
    acknowledgeOverride,
    deleteScheduleOverride,
    loadRegEvents,
    saveRegEvent,
    deleteRegEvent,
    loadPlannedCoursesShared,
    updatePlannedCourseStatus,
    setPlannerShareToggle,
    getCourseSlots,
    detectPlanClashes,
    sumCredits,
    updateDashboardNavBadge,
    renderAlertsBanner,
    getOverrideForSlot,
    getReplacementClasses,
    openOverrideModal,
    openRegEventModal,
    renderCoursePlannerUpgrades
  };
})(window);
