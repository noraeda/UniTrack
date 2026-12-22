(function () {
  "use strict";

  /* =========================================================
     CONSTANTS & CONFIG
     ========================================================= */
  const CFG = window.APP_CONFIG || {};
  const APP_NAME = CFG.appName || "UniTrack";
  const APP_DOMAIN = (CFG.appDomain || "unitrack.app").replace(/^@/, "").toLowerCase();
  const ALLOW_SIGNUP = CFG.allowSelfSignup !== false;
  const SUBJECT_COLORS = Array.isArray(CFG.subjectColors) && CFG.subjectColors.length
    ? CFG.subjectColors
    : ["#3B49DF", "#2563EB", "#0891B2", "#1E7E4A", "#B26A00", "#C62828", "#7C3AED", "#475569"];

  const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0]; // Mon..Sun
  const MONTH_NAMES = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"
  ];
  const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  const ALLOWED_ASSESS_TYPES = new Set([
    "Assignment",
    "Test",
    "Quiz",
    "Project",
    "Presentation",
    "Final Exam",
    "Final Assessment",
    "Report",
    "Other"
  ]);
  const EXAM_TYPES = new Set(["Quiz", "Test", "Final Exam", "Final Assessment", "Test / Midterm"]);
  const ASSIGNMENT_TYPES = new Set(["Assignment", "Project", "Report", "Other", "Lab"]);
  const ALLOWED_CLASS_TYPES = new Set(["Lecture", "Lab"]);
  const ALLOWED_EVENT_CATEGORIES = new Set([
    "Registration / Admin",
    "Cuti / Break",
    "Meeting",
    "Other"
  ]);

  /* =========================================================
     STATE
     ========================================================= */
  let auth = null;
  let db = null;
  let unsubscribers = [];
  let deferredInstallPrompt = null;
  let authMode = "login";
  let isOnline = navigator.onLine;
  let hasCacheOnlyData = false;
  let pendingSignupDisplayName = "";
  let ccDateLocked = false;
  let eventAllDayTouched = false;
  let classOverridesWarned = false;
  let eventsWarned = false;
  let armedSemDeleteId = "";
  let armedSemDeleteTimer = null;
  let degreePlanBridgeAttached = false;

  const state = {
    currentUser: null,
    myProfile: null,

    // Own live collections
    mySemesters: [],
    mySubjects: [],
    myAssessments: [],
    myTimetable: [],
    myClassOverrides: [],
    myEvents: [],
    myPlans: [],

    // Shared circle collections (non-private only for assessments & events)
    usersMap: {},          // uid -> profile
    allSemesters: [],      // all semesters
    allSubjects: [],       // all subjects
    allTimetable: [],      // all timetableSlots
    allClassOverrides: [], // all classOverrides
    sharedAssessments: [], // assessments where isPrivate == false
    sharedEvents: [],      // events where isPrivate == false

    // UI state
    activeTab: "dashboard",
    selectedSemesterId: "",
    subjFilter: "all",
    expandedSubjectIds: new Set(),
    dashDayOffset: 0, // 0 = Today, 1 = Tomorrow, 2 = Next day
    calYear: new Date().getFullYear(),
    calMonth: new Date().getMonth(),
    calSelectedDate: toDateInputValue(new Date()),
    calFilter: "all",
    calPersonUid: null, // defaults to currentUser.uid

    selectedFriendUid: null,
    friendDetailTab: "today",
    friendsSearch: "",

    moreSubView: null, // null | "timetable" | "planner"
    ttViewMode: "day", // "day" | "grid"
    ttSelectedDay: new Date().getDay() === 0 ? 1 : new Date().getDay(),
    ttContextDate: "",

    activeModalId: null
  };

  /* =========================================================
     HELPERS
     ========================================================= */
  const $ = (id) => document.getElementById(id);

  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function safeUrl(raw) {
    const trimmed = String(raw || "").trim();
    if (!trimmed) return "";
    if (/^https?:\/\//i.test(trimmed)) return trimmed;
    if (/^(javascript|data|vbscript):/i.test(trimmed)) return "";
    return "https://" + trimmed;
  }

  function looksLikeUrl(raw) {
    const s = String(raw || "").trim();
    if (!s || /\s/.test(s)) return false;
    return /^https?:\/\//i.test(s) || /^www\./i.test(s) || /\.[a-z]{2,}(\/|\?|$)/i.test(s);
  }

  function pad2(n) {
    return String(n).padStart(2, "0");
  }

  function toDateInputValue(d) {
    const date = d instanceof Date ? d : new Date(d);
    return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`;
  }

  function addDays(date, days) {
    const d = new Date(date.getTime());
    d.setDate(d.getDate() + days);
    return d;
  }

  function parseLocalDue(dateStr, timeStr) {
    if (!dateStr) return null;
    const [y, m, d] = String(dateStr).split("-").map(Number);
    if (!y || !m || !d) return null;
    const [hh, mm] = String(timeStr || "23:59").split(":").map(Number);
    return new Date(y, m - 1, d, isNaN(hh) ? 23 : hh, isNaN(mm) ? 59 : mm, 0, 0);
  }

  function parseDateOnly(dateStr) {
    if (!dateStr) return null;
    const [y, m, d] = String(dateStr).split("-").map(Number);
    if (!y || !m || !d) return null;
    return new Date(y, m - 1, d, 0, 0, 0, 0);
  }

  function getNextDateForWeekday(dayOfWeek, fromDate = new Date()) {
    const base = new Date(fromDate.getFullYear(), fromDate.getMonth(), fromDate.getDate());
    const diff = (Number(dayOfWeek) - base.getDay() + 7) % 7;
    return toDateInputValue(addDays(base, diff));
  }

  function timeToMinutes(timeStr) {
    if (!timeStr) return 0;
    const [h, m] = String(timeStr).split(":").map(Number);
    return (isNaN(h) ? 0 : h) * 60 + (isNaN(m) ? 0 : m);
  }

  function minutesToTime(mins) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return `${pad2(h)}:${pad2(m)}`;
  }

  function formatTime12(timeStr) {
    if (!timeStr) return "";
    const [h, m] = String(timeStr).split(":").map(Number);
    if (isNaN(h)) return timeStr;
    const suffix = h >= 12 ? "pm" : "am";
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return m ? `${h12}:${pad2(m)} ${suffix}` : `${h12} ${suffix}`;
  }

  function formatShortDate(dateObj) {
    if (!dateObj) return "";
    return `${DAY_SHORT[dateObj.getDay()]}, ${dateObj.getDate()} ${MONTH_SHORT[dateObj.getMonth()]}`;
  }

  function formatDateHeader(dateObj) {
    return `${DAY_SHORT[dateObj.getDay()]}, ${dateObj.getDate()} ${MONTH_SHORT[dateObj.getMonth()]} ${dateObj.getFullYear()}`;
  }

  function formatDateStrShort(dateStr) {
    const d = parseDateOnly(dateStr);
    return d ? formatShortDate(d) : dateStr || "";
  }

  function getInitials(name) {
    const parts = String(name || "?").trim().split(/\s+/).filter(Boolean);
    if (!parts.length) return "?";
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function pickColorFromUid(uid) {
    let hash = 0;
    const s = String(uid || "u");
    for (let i = 0; i < s.length; i++) {
      hash = (hash * 31 + s.charCodeAt(i)) % SUBJECT_COLORS.length;
    }
    return SUBJECT_COLORS[Math.abs(hash) % SUBJECT_COLORS.length];
  }

  function sanitizeUsername(raw) {
    return String(raw || "").trim().toLowerCase().replace(/\s+/g, "");
  }

  function isValidUsername(u) {
    return /^[a-z0-9._-]{2,32}$/.test(u);
  }

  function makeSyntheticEmail(username) {
    return `${username}@${APP_DOMAIN}`;
  }

  function isDoneStatus(status) {
    return status === "Submitted / Done";
  }

  function normalizeClassType(raw) {
    return ALLOWED_CLASS_TYPES.has(raw) ? raw : "Lecture";
  }

  function normalizeAssessType(raw) {
    if (ALLOWED_ASSESS_TYPES.has(raw)) return raw;
    if (raw === "Test / Midterm") return "Test";
    if (raw === "Lab") return "Assignment";
    return "Assignment";
  }

  function normalizeEventCategory(raw) {
    return ALLOWED_EVENT_CATEGORIES.has(raw) ? raw : "Other";
  }

  function getEventMeta(category) {
    const cat = normalizeEventCategory(category);
    if (cat === "Cuti / Break") {
      return { label: cat, badgeCls: "badge--event-cuti", rowCls: "event-row--cuti" };
    }
    if (cat === "Registration / Admin") {
      return { label: cat, badgeCls: "badge--event-reg", rowCls: "event-row--reg" };
    }
    if (cat === "Meeting") {
      return { label: cat, badgeCls: "badge--event-meeting", rowCls: "event-row--meeting" };
    }
    return { label: "Other", badgeCls: "badge--event", rowCls: "event-row--other" };
  }

  function getEventSpanClass(category) {
    const cat = normalizeEventCategory(category);
    if (cat === "Cuti / Break") return "cal-span--cuti";
    if (cat === "Registration / Admin") return "cal-span--reg";
    if (cat === "Meeting") return "cal-span--meeting";
    return "cal-span--other";
  }

  function getCountdownInfo(assessment) {
    if (isDoneStatus(assessment.status)) {
      return {
        label: "Done",
        cls: "badge--done",
        isDone: true,
        isOverdue: false,
        isDue24h: false,
        isWithin7d: false,
        msLeft: Infinity
      };
    }
    const due = parseLocalDue(assessment.dueDate, assessment.dueTime);
    if (!due) {
      return {
        label: "No date",
        cls: "badge--later",
        isDone: false,
        isOverdue: false,
        isDue24h: false,
        isWithin7d: false,
        msLeft: Infinity
      };
    }
    const now = new Date();
    const diffMs = due.getTime() - now.getTime();
    const diffMins = Math.round(diffMs / 60000);
    const diffHours = diffMs / 3600000;
    const diffDaysFloat = diffMs / 86400000;

    if (diffMs < 0) {
      const absMins = Math.abs(diffMins);
      const absHours = Math.abs(diffHours);
      const absDays = Math.floor(Math.abs(diffMs) / 86400000);
      let label;
      if (absMins < 60) label = `Overdue ${Math.max(1, absMins)}m`;
      else if (absHours < 24) label = `Overdue ${Math.floor(absHours)}h`;
      else label = `Overdue ${absDays}d`;
      return { label, cls: "badge--overdue", isDone: false, isOverdue: true, isDue24h: true, isWithin7d: true, msLeft: diffMs };
    }

    if (diffHours <= 24) {
      let label;
      if (diffMins < 60) label = `Due in ${Math.max(1, diffMins)}m`;
      else label = `Due in ${Math.round(diffHours)}h`;
      return { label, cls: "badge--overdue", isDone: false, isOverdue: false, isDue24h: true, isWithin7d: true, msLeft: diffMs };
    }

    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const dueDayStart = new Date(due.getFullYear(), due.getMonth(), due.getDate()).getTime();
    const calDays = Math.round((dueDayStart - todayStart) / 86400000);

    if (calDays === 1) {
      return { label: "Tomorrow", cls: "badge--soon", isDone: false, isOverdue: false, isDue24h: false, isWithin7d: true, msLeft: diffMs };
    }
    if (calDays <= 3 || diffDaysFloat <= 3) {
      return { label: `${Math.max(2, calDays)} days left`, cls: "badge--soon", isDone: false, isOverdue: false, isDue24h: false, isWithin7d: true, msLeft: diffMs };
    }
    if (calDays <= 7 || diffDaysFloat <= 7) {
      return { label: `${Math.max(4, calDays)} days left`, cls: "badge--week", isDone: false, isOverdue: false, isDue24h: false, isWithin7d: true, msLeft: diffMs };
    }
    return {
      label: formatShortDate(due),
      cls: "badge--later",
      isDone: false,
      isOverdue: false,
      isDue24h: false,
      isWithin7d: false,
      msLeft: diffMs
    };
  }

  function getTypeBadgeClass(type) {
    if (EXAM_TYPES.has(type)) return "badge badge--type badge--type-exam";
    if (type === "Presentation") return "badge badge--type badge--type-present";
    return "badge badge--type";
  }

  function sortAssessmentsSoonest(list) {
    return list.slice().sort((a, b) => {
      const da = parseLocalDue(a.dueDate, a.dueTime);
      const dbDate = parseLocalDue(b.dueDate, b.dueTime);
      const ta = da ? da.getTime() : Infinity;
      const tb = dbDate ? dbDate.getTime() : Infinity;
      if (ta !== tb) return ta - tb;
      return String(a.title || "").localeCompare(String(b.title || ""));
    });
  }

  function toast(message, kind = "") {
    const container = $("toastContainer");
    if (!container) return;
    const el = document.createElement("div");
    el.className = "toast" + (kind ? ` toast--${kind}` : "");
    el.textContent = message;
    container.appendChild(el);
    setTimeout(() => {
      el.style.opacity = "0";
      el.style.transition = "opacity 0.2s ease";
      setTimeout(() => el.remove(), 220);
    }, 3000);
  }

  function copyToClipboard(text, label) {
    if (navigator.clipboard && window.isSecureContext) {
      navigator.clipboard.writeText(text).then(
        () => toast(`Copied ${label || text}`, "success"),
        () => fallbackCopy(text, label)
      );
    } else {
      fallbackCopy(text, label);
    }
  }

  function fallbackCopy(text, label) {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.left = "-9999px";
    document.body.appendChild(ta);
    ta.select();
    try {
      document.execCommand("copy");
      toast(`Copied ${label || text}`, "success");
    } catch (e) {
      toast("Couldn't copy automatically", "error");
    }
    ta.remove();
  }

  function isFirebaseConfigured() {
    const fb = CFG.firebase;
    if (!fb || !fb.apiKey || !fb.projectId) return false;
    return !String(fb.apiKey).includes("PASTE_YOUR") && !String(fb.projectId).includes("PASTE_YOUR");
  }

  function getMyUid() {
    return state.currentUser ? state.currentUser.uid : null;
  }

  function getProfile(uid) {
    if (!uid) return null;
    if (uid === getMyUid() && state.myProfile) return state.myProfile;
    return state.usersMap[uid] || null;
  }

  function getSemestersFor(uid) {
    const list = uid === getMyUid()
      ? state.mySemesters
      : state.allSemesters.filter((s) => s.ownerUid === uid);
    return list.slice().sort((a, b) => {
      if (!!a.isActive !== !!b.isActive) return a.isActive ? -1 : 1;
      if (!!a.archived !== !!b.archived) return a.archived ? 1 : -1;
      return String(b.name || "").localeCompare(String(a.name || ""));
    });
  }

  function getActiveSemesterFor(uid) {
    const list = getSemestersFor(uid);
    return list.find((s) => s.isActive && !s.archived) || list.find((s) => !s.archived) || null;
  }

  function getSubjectsFor(uid, semesterId) {
    const source = uid === getMyUid()
      ? state.mySubjects
      : state.allSubjects.filter((s) => s.ownerUid === uid);
    const filtered = semesterId ? source.filter((s) => s.semesterId === semesterId) : source;
    return filtered.slice().sort((a, b) => String(a.code || "").localeCompare(String(b.code || "")));
  }

  function getSubjectMapFor(uid) {
    const map = {};
    const source = uid === getMyUid()
      ? state.mySubjects
      : state.allSubjects.filter((s) => s.ownerUid === uid);
    source.forEach((s) => { map[s.id] = s; });
    return map;
  }

  function getAssessmentsFor(uid, semesterId) {
    const source = uid === getMyUid()
      ? state.myAssessments
      : state.sharedAssessments.filter((a) => a.ownerUid === uid && a.isPrivate === false);
    if (!semesterId) return source.slice();
    const subjIds = new Set(getSubjectsFor(uid, semesterId).map((s) => s.id));
    return source.filter((a) => a.semesterId === semesterId || subjIds.has(a.subjectId));
  }

  function getEventsFor(uid) {
    const source = uid === getMyUid()
      ? state.myEvents
      : state.sharedEvents.filter((ev) => ev.ownerUid === uid && ev.isPrivate === false);
    return source.slice();
  }

  function isEventOnDate(ev, dateStr) {
    if (!ev || !ev.startDate || !dateStr) return false;
    const endStr = ev.endDate && ev.endDate >= ev.startDate ? ev.endDate : ev.startDate;
    return dateStr >= ev.startDate && dateStr <= endStr;
  }

  function getEventsOnDate(uid, dateStr) {
    return getEventsFor(uid)
      .filter((ev) => isEventOnDate(ev, dateStr))
      .sort((a, b) => {
        if (!!a.allDay !== !!b.allDay) return a.allDay ? -1 : 1;
        if (!a.allDay && !b.allDay) {
          const ta = a.startTime ? timeToMinutes(a.startTime) : 9999;
          const tb = b.startTime ? timeToMinutes(b.startTime) : 9999;
          if (ta !== tb) return ta - tb;
        }
        return String(a.title || "").localeCompare(String(b.title || ""));
      });
  }

  function getUpcomingEventsFor(uid, daysAhead = 7) {
    const todayStr = toDateInputValue(new Date());
    const maxStr = daysAhead != null ? toDateInputValue(addDays(new Date(), daysAhead)) : null;

    return getEventsFor(uid)
      .filter((ev) => {
        if (!ev.startDate) return false;
        const endStr = ev.endDate && ev.endDate >= ev.startDate ? ev.endDate : ev.startDate;
        return endStr >= todayStr && (!maxStr || ev.startDate <= maxStr);
      })
      .sort((a, b) => {
        const effA = a.startDate < todayStr ? todayStr : a.startDate;
        const effB = b.startDate < todayStr ? todayStr : b.startDate;
        if (effA !== effB) return effA.localeCompare(effB);
        if (!!a.allDay !== !!b.allDay) return a.allDay ? -1 : 1;
        if (!a.allDay && !b.allDay) {
          const ta = a.startTime ? timeToMinutes(a.startTime) : 9999;
          const tb = b.startTime ? timeToMinutes(b.startTime) : 9999;
          if (ta !== tb) return ta - tb;
        }
        return String(a.title || "").localeCompare(String(b.title || ""));
      });
  }

  function formatEventDateTime(ev, showDate = true) {
    const parts = [];
    if (showDate) {
      const endStr = ev.endDate && ev.endDate > ev.startDate ? ev.endDate : "";
      if (endStr) {
        parts.push(`${formatDateStrShort(ev.startDate)} → ${formatDateStrShort(endStr)}`);
      } else {
        parts.push(formatDateStrShort(ev.startDate));
      }
    }
    if (ev.allDay) {
      parts.push("All day");
    } else if (ev.startTime && ev.endTime) {
      parts.push(`${formatTime12(ev.startTime)}–${formatTime12(ev.endTime)}`);
    } else if (ev.startTime) {
      parts.push(formatTime12(ev.startTime));
    }
    return parts.join(" · ");
  }

  function getEventCountdownBadge(ev) {
    const todayStr = toDateInputValue(new Date());
    const endStr = ev.endDate && ev.endDate >= ev.startDate ? ev.endDate : ev.startDate;
    if (todayStr >= ev.startDate && todayStr <= endStr) {
      return { label: "Today", cls: "badge--week" };
    }
    const todayObj = parseDateOnly(todayStr);
    const startObj = parseDateOnly(ev.startDate);
    if (!todayObj || !startObj) return null;
    const diffDays = Math.round((startObj.getTime() - todayObj.getTime()) / 86400000);
    if (diffDays === 1) return { label: "Tomorrow", cls: "badge--soon" };
    if (diffDays > 1 && diffDays <= 7) return { label: `In ${diffDays}d`, cls: "badge--later" };
    return null;
  }

  function getTimetableFor(uid) {
    const source = uid === getMyUid()
      ? state.myTimetable
      : state.allTimetable.filter((t) => t.ownerUid === uid);
    return source.slice().sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime));
  }

  function getClassOverridesFor(uid) {
    const source = uid === getMyUid()
      ? state.myClassOverrides
      : state.allClassOverrides.filter((o) => o.ownerUid === uid);
    return source.slice();
  }

  function getOverrideEffectiveDate(ov, todayStr) {
    if (ov.action === "rescheduled" && ov.newDate) {
      if (ov.originalDate >= todayStr && ov.newDate >= todayStr) {
        return ov.originalDate < ov.newDate ? ov.originalDate : ov.newDate;
      }
      if (ov.newDate >= todayStr) return ov.newDate;
    }
    return ov.originalDate || "";
  }

  function getUpcomingOverridesFor(uid, daysAhead = null) {
    const todayStr = toDateInputValue(new Date());
    const maxStr = daysAhead != null ? toDateInputValue(addDays(new Date(), daysAhead)) : null;

    return getClassOverridesFor(uid)
      .filter((ov) => {
        const origInRange = ov.originalDate && ov.originalDate >= todayStr && (!maxStr || ov.originalDate <= maxStr);
        const newInRange = ov.action === "rescheduled" && ov.newDate && ov.newDate >= todayStr && (!maxStr || ov.newDate <= maxStr);
        return origInRange || newInRange;
      })
      .sort((a, b) => {
        const da = getOverrideEffectiveDate(a, todayStr);
        const dbDate = getOverrideEffectiveDate(b, todayStr);
        if (da !== dbDate) return da.localeCompare(dbDate);
        return timeToMinutes(a.newStartTime || a.originalStartTime) - timeToMinutes(b.newStartTime || b.originalStartTime);
      });
  }

  function getEffectiveClassesForDate(uid, dateStr) {
    const dateObj = parseDateOnly(dateStr);
    if (!dateObj) return [];
    const dayOfWeek = dateObj.getDay();
    const allSlots = getTimetableFor(uid);
    const slotMap = {};
    allSlots.forEach((s) => { slotMap[s.id] = s; });

    const overrides = getClassOverridesFor(uid);
    const bySlotOrigDate = {};
    overrides.forEach((ov) => {
      const key = `${ov.slotId}|${ov.originalDate}`;
      bySlotOrigDate[key] = ov;
    });

    const entries = [];
    const usedOverrideIds = new Set();

    // 1. Recurring slots scheduled on this weekday
    allSlots
      .filter((s) => Number(s.dayOfWeek) === dayOfWeek)
      .forEach((slot) => {
        const ov = bySlotOrigDate[`${slot.id}|${dateStr}`] || null;
        if (!ov) {
          entries.push({
            kind: "normal",
            slot,
            override: null,
            subjectId: slot.subjectId,
            classType: normalizeClassType(slot.type),
            startTime: slot.startTime,
            endTime: slot.endTime,
            room: slot.room || "",
            lecturer: slot.lecturer || ""
          });
          return;
        }
        usedOverrideIds.add(ov.id);
        if (ov.action === "cancelled") {
          entries.push({
            kind: "cancelled",
            slot,
            override: ov,
            subjectId: slot.subjectId,
            classType: normalizeClassType(slot.type),
            startTime: slot.startTime,
            endTime: slot.endTime,
            room: slot.room || "",
            lecturer: slot.lecturer || ""
          });
        } else if (ov.action === "online") {
          entries.push({
            kind: "online",
            slot,
            override: ov,
            subjectId: slot.subjectId,
            classType: normalizeClassType(slot.type),
            startTime: ov.newStartTime || slot.startTime,
            endTime: ov.newEndTime || slot.endTime,
            room: ov.newRoom ? `Online · ${ov.newRoom}` : "Online",
            lecturer: slot.lecturer || ""
          });
        } else if (ov.action === "rescheduled") {
          if (ov.newDate === dateStr || !ov.newDate) {
            entries.push({
              kind: "rescheduled",
              movedSameDay: true,
              slot,
              override: ov,
              subjectId: slot.subjectId,
              classType: normalizeClassType(slot.type),
              startTime: ov.newStartTime || slot.startTime,
              endTime: ov.newEndTime || slot.endTime,
              room: ov.newRoom || slot.room || "",
              lecturer: slot.lecturer || ""
            });
          } else {
            entries.push({
              kind: "moved-out",
              slot,
              override: ov,
              subjectId: slot.subjectId,
              classType: normalizeClassType(slot.type),
              startTime: slot.startTime,
              endTime: slot.endTime,
              room: slot.room || "",
              lecturer: slot.lecturer || ""
            });
          }
        }
      });

    // 2. Classes rescheduled TO this date from another day
    overrides
      .filter((ov) => ov.action === "rescheduled" && ov.newDate === dateStr && ov.originalDate !== dateStr)
      .forEach((ov) => {
        const slot = slotMap[ov.slotId] || null;
        entries.push({
          kind: "moved-in",
          slot,
          override: ov,
          subjectId: ov.subjectId || (slot && slot.subjectId) || "",
          classType: normalizeClassType(ov.classType || (slot && slot.type)),
          startTime: ov.newStartTime || (slot && slot.startTime) || ov.originalStartTime || "08:00",
          endTime: ov.newEndTime || (slot && slot.endTime) || ov.originalEndTime || "09:00",
          room: ov.newRoom || (slot && slot.room) || "",
          lecturer: (slot && slot.lecturer) || ""
        });
      });

    // 3. Any override pinned to this originalDate whose slot weekday didn't match
    overrides
      .filter((ov) => ov.originalDate === dateStr && !usedOverrideIds.has(ov.id))
      .forEach((ov) => {
        const slot = slotMap[ov.slotId] || null;
        const kind = ov.action === "cancelled"
          ? "cancelled"
          : ov.action === "online"
            ? "online"
            : ov.newDate && ov.newDate !== dateStr
              ? "moved-out"
              : "rescheduled";
        entries.push({
          kind,
          movedSameDay: ov.action === "rescheduled" && (!ov.newDate || ov.newDate === dateStr),
          slot,
          override: ov,
          subjectId: ov.subjectId || (slot && slot.subjectId) || "",
          classType: normalizeClassType(ov.classType || (slot && slot.type)),
          startTime: kind === "online" || kind === "rescheduled"
            ? (ov.newStartTime || (slot && slot.startTime) || ov.originalStartTime || "08:00")
            : ((slot && slot.startTime) || ov.originalStartTime || "08:00"),
          endTime: kind === "online" || kind === "rescheduled"
            ? (ov.newEndTime || (slot && slot.endTime) || ov.originalEndTime || "09:00")
            : ((slot && slot.endTime) || ov.originalEndTime || "09:00"),
          room: kind === "online"
            ? (ov.newRoom ? `Online · ${ov.newRoom}` : "Online")
            : (kind === "rescheduled" ? (ov.newRoom || (slot && slot.room) || "") : ((slot && slot.room) || "")),
          lecturer: (slot && slot.lecturer) || ""
        });
      });

    entries.sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime));
    return entries;
  }

  function getFriendsList() {
    const myUid = getMyUid();
    return Object.values(state.usersMap)
      .filter((u) => u && u.uid && u.uid !== myUid)
      .sort((a, b) => String(a.displayName || a.username).localeCompare(String(b.displayName || b.username)));
  }

  async function commitDeletesInChunks(docRefs) {
    const unique = [];
    const seen = new Set();
    docRefs.forEach((ref) => {
      if (!ref || seen.has(ref.path)) return;
      seen.add(ref.path);
      unique.push(ref);
    });
    const CHUNK_SIZE = 400;
    for (let i = 0; i < unique.length; i += CHUNK_SIZE) {
      const batch = db.batch();
      unique.slice(i, i + CHUNK_SIZE).forEach((ref) => batch.delete(ref));
      await batch.commit();
    }
  }

  /* Two-tap delete helper */
  function wireTwoTapDelete(btn, defaultLabel, onConfirm) {
    if (!btn) return;
    btn._resetTwoTap = () => {
      if (btn._twoTapTimer) {
        clearTimeout(btn._twoTapTimer);
        btn._twoTapTimer = null;
      }
      btn.dataset.armed = "0";
      btn.textContent = defaultLabel;
      btn.classList.remove("btn--danger-solid");
      btn.classList.add("btn--danger-soft");
    };
    btn._resetTwoTap();
    btn.addEventListener("click", () => {
      if (btn.dataset.armed === "1") {
        btn._resetTwoTap();
        onConfirm();
      } else {
        btn.dataset.armed = "1";
        btn.textContent = "Tap again to delete";
        btn.classList.remove("btn--danger-soft");
        btn.classList.add("btn--danger-solid");
        btn._twoTapTimer = setTimeout(() => btn._resetTwoTap(), 3600);
      }
    });
  }

  function resetTwoTap(btn) {
    if (btn && typeof btn._resetTwoTap === "function") btn._resetTwoTap();
  }

  function clearArmedSemDelete() {
    if (armedSemDeleteTimer) {
      clearTimeout(armedSemDeleteTimer);
      armedSemDeleteTimer = null;
    }
    armedSemDeleteId = "";
  }

  /* SVG Icons */
  const CHECK_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;
  const LOCK_SVG = `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;
  const CHEVRON_SVG = `<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m6 9 6 6 6-6"/></svg>`;

  /* =========================================================
     BRANDING & NETWORK BANNERS
     ========================================================= */
  function applyBranding() {
    document.title = APP_NAME;
    const metaTitle = $("metaAppTitle");
    if (metaTitle) metaTitle.setAttribute("content", APP_NAME);
    document.querySelectorAll("[data-app-name]").forEach((el) => {
      el.textContent = APP_NAME;
    });
    const suffix = $("authDomainSuffix");
    if (suffix) suffix.textContent = "@" + APP_DOMAIN;
  }

  function updateNetworkStatus() {
    isOnline = navigator.onLine;
    const showOffline = !isOnline || hasCacheOnlyData;
    $("offlineBanner").classList.toggle("hidden", !showOffline);
    $("authOfflineHint").classList.toggle("hidden", isOnline);
    const syncEl = $("moreSyncStatus");
    if (syncEl) {
      if (!isOnline) syncEl.textContent = "Offline · Showing cached data";
      else if (hasCacheOnlyData) syncEl.textContent = "Connecting… showing cached data";
      else syncEl.textContent = "Synced · Offline cache enabled";
    }
  }

  function updateReadonlyBanner() {
    let viewingUid = null;
    if (state.activeTab === "friends" && state.selectedFriendUid) {
      viewingUid = state.selectedFriendUid;
    } else if (state.activeTab === "calendar" && state.calPersonUid && state.calPersonUid !== getMyUid()) {
      viewingUid = state.calPersonUid;
    }
    const banner = $("readonlyBanner");
    if (viewingUid) {
      const profile = getProfile(viewingUid);
      const name = profile ? (profile.displayName || profile.username) : "Friend";
      $("readonlyBannerText").textContent = `Viewing ${name} · Read-only`;
      banner.classList.remove("hidden");
    } else {
      banner.classList.add("hidden");
    }
  }

  /* =========================================================
     FIREBASE INIT & SUBSCRIPTIONS
     ========================================================= */
  function initFirebase() {
    if (!isFirebaseConfigured()) {
      $("splashScreen").classList.add("hidden");
      $("authScreen").classList.remove("hidden");
      $("authConfigNotice").classList.remove("hidden");
      $("authSubmitBtn").disabled = true;
      return false;
    }

    if (!window.firebase || !firebase.apps) {
      $("splashScreen").classList.add("hidden");
      $("authScreen").classList.remove("hidden");
      showAuthError("Firebase SDK failed to load. Check your internet connection and refresh.");
      return false;
    }

    if (!firebase.apps.length) {
      firebase.initializeApp(CFG.firebase);
    }
    auth = firebase.auth();
    db = firebase.firestore();
    setupDegreePlanBridge();

    db.enablePersistence({ synchronizeTabs: true }).catch(() => {});

    let authResolved = false;

    // Safety net: never leave the splash screen spinning forever
    const splashFallbackTimer = setTimeout(() => {
      if (authResolved) return;
      const cachedUser = auth.currentUser;
      $("splashScreen").classList.add("hidden");
      if (cachedUser) {
        state.currentUser = cachedUser;
        state.calPersonUid = cachedUser.uid;
        setupDegreePlanBridge();
        $("authScreen").classList.add("hidden");
        $("appShell").classList.remove("hidden");
        startDataListeners(cachedUser.uid);
        switchTab("dashboard");
      } else {
        $("appShell").classList.add("hidden");
        $("authScreen").classList.remove("hidden");
        toast("Connection is slow — please sign in or refresh.", "error");
      }
    }, 5000);

    auth.onAuthStateChanged((user) => {
      authResolved = true;
      clearTimeout(splashFallbackTimer);
      if (user) {
        state.currentUser = user;
        state.calPersonUid = user.uid;
        setupDegreePlanBridge();
        const signupName = pendingSignupDisplayName;
        pendingSignupDisplayName = "";

        // Show app immediately instead of blocking on ref.get()
        $("splashScreen").classList.add("hidden");
        $("authScreen").classList.add("hidden");
        $("appShell").classList.remove("hidden");
        startDataListeners(user.uid);
        switchTab("dashboard");

        ensureUserProfileDoc(user, signupName).then(() => renderAll()).catch(() => {});
      } else {
        stopDataListeners();
        resetUserState();
        $("splashScreen").classList.add("hidden");
        $("appShell").classList.add("hidden");
        $("authScreen").classList.remove("hidden");
      }
    });

    return true;
  }

  function setupDegreePlanBridge() {
    if (degreePlanBridgeAttached) return;
    if (!db || !window.UniTrackDegreePlan || typeof window.UniTrackDegreePlan.setSyncBridge !== "function") {
      return;
    }
    degreePlanBridgeAttached = true;

    window.UniTrackDegreePlan.setSyncBridge({
      getUid: () => getMyUid(),
      loadRemote: async (uid) => {
        const snap = await db.collection("degreePlans").doc(uid).get();
        return snap.exists ? snap.data() : null;
      },
      saveRemote: async (uid, payload) => {
        await db.collection("degreePlans").doc(uid).set(payload);
      },
      addToNextSem: async (item) => {
        const uid = getMyUid();
        if (!uid || !db) throw new Error("Not signed in");

        const code = String((item && item.code) || "").trim().toUpperCase();
        if (!code) {
          toast("Course code is missing", "error");
          return false;
        }

        const norm = (s) => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
        const dup = state.myPlans.find((p) => norm(p.code) === norm(code));
        if (dup) {
          toast(`${code} is already in Next Sem`);
          return false;
        }

        try {
          await db.collection("plannedCourses").add({
            ownerUid: uid,
            code,
            credits: parseFloat(item.credits) || 0,
            name: String(item.name || "").trim(),
            section: "",
            backup: "",
            prereq: String(item.prereq || "").trim(),
            priority: item.category === "Elective" ? "Elective" : "Core",
            notes: String(item.notes || "").trim(),
            isPrivate: false,
            createdAt: firebase.firestore.FieldValue.serverTimestamp(),
            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
          });

          toast(`${code} added to Next Sem`, "success");
          // Uncomment the 3 lines below if you want to jump straight to Next Sem after adding:
          // closeModal();
          // state.moreSubView = "planner";
          // switchTab("more");
          return true;
        } catch (err) {
          toast("Couldn't add to Next Sem: " + (err.message || err), "error");
          throw err;
        }
      }
    });
  }

  async function ensureUserProfileDoc(user, explicitDisplayName) {
    const ref = db.collection("users").doc(user.uid);
    const email = user.email || "";
    const fallbackUsername = email.split("@")[0] || user.uid.slice(0, 8);
    try {
      const snap = await ref.get();
      if (!snap.exists) {
        const profile = {
          uid: user.uid,
          username: fallbackUsername,
          displayName: (explicitDisplayName || user.displayName || fallbackUsername).trim().slice(0, 40),
          statusNote: "",
          avatarColor: pickColorFromUid(user.uid),
          activeSemesterId: "",
          activeSemesterName: "",
          createdAt: firebase.firestore.FieldValue.serverTimestamp(),
          updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        };
        await ref.set(profile);
        state.myProfile = profile;
      } else {
        const existing = snap.data();
        if (explicitDisplayName && (!existing.displayName || existing.displayName === existing.username)) {
          await ref.update({
            displayName: explicitDisplayName.trim().slice(0, 40),
            updatedAt: firebase.firestore.FieldValue.serverTimestamp()
          });
          existing.displayName = explicitDisplayName.trim().slice(0, 40);
        }
        state.myProfile = { uid: user.uid, ...existing };
      }
    } catch (err) {
      state.myProfile = state.myProfile || {
        uid: user.uid,
        username: fallbackUsername,
        displayName: (explicitDisplayName || user.displayName || fallbackUsername).trim(),
        statusNote: "",
        avatarColor: pickColorFromUid(user.uid),
        activeSemesterId: "",
        activeSemesterName: ""
      };
    }
  }

  function stopDataListeners() {
    unsubscribers.forEach((u) => {
      try { u(); } catch (e) {}
    });
    unsubscribers = [];
  }

  function resetUserState() {
    state.currentUser = null;
    state.myProfile = null;
    state.mySemesters = [];
    state.mySubjects = [];
    state.myAssessments = [];
    state.myTimetable = [];
    state.myClassOverrides = [];
    state.myEvents = [];
    state.myPlans = [];
    state.usersMap = {};
    state.allSemesters = [];
    state.allSubjects = [];
    state.allTimetable = [];
    state.allClassOverrides = [];
    state.sharedAssessments = [];
    state.sharedEvents = [];
    state.selectedSemesterId = "";
    state.expandedSubjectIds.clear();
    state.selectedFriendUid = null;
    state.calPersonUid = null;
    state.moreSubView = null;
    state.dashDayOffset = 0;
    state.ttContextDate = "";
    ccDateLocked = false;
    eventAllDayTouched = false;
    classOverridesWarned = false;
    eventsWarned = false;
    clearArmedSemDelete();
    closeModal();
  }

  function startDataListeners(uid) {
    stopDataListeners();

    const handleSnapMeta = (snap) => {
      hasCacheOnlyData = !!(snap && snap.metadata && snap.metadata.fromCache && !navigator.onLine);
      updateNetworkStatus();
    };

    const handleErr = (label) => (err) => {
      if (err && err.code === "permission-denied") {
        if (label === "class overrides") {
          if (!classOverridesWarned) {
            classOverridesWarned = true;
            toast("Add classOverrides rule in Firestore to sync class changes.", "error");
          }
          return;
        }
        if (label === "events") {
          if (!eventsWarned) {
            eventsWarned = true;
            toast("Add events rule in Firestore to sync events & cuti.", "error");
          }
          return;
        }
        toast(`Permission denied loading ${label}. Check Firestore rules.`, "error");
      }
    };

    // 1. Own semesters
    unsubscribers.push(
      db.collection("semesters").where("ownerUid", "==", uid)
        .onSnapshot({ includeMetadataChanges: true }, (snap) => {
          handleSnapMeta(snap);
          state.mySemesters = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          ensureSelectedSemester();
          renderAll();
        }, handleErr("semesters"))
    );

    // 2. Own subjects
    unsubscribers.push(
      db.collection("subjects").where("ownerUid", "==", uid)
        .onSnapshot((snap) => {
          state.mySubjects = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          renderAll();
        }, handleErr("subjects"))
    );

    // 3. Own assessments (includes private)
    unsubscribers.push(
      db.collection("assessments").where("ownerUid", "==", uid)
        .onSnapshot((snap) => {
          state.myAssessments = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          renderAll();
        }, handleErr("assessments"))
    );

    // 4. Own timetable slots
    unsubscribers.push(
      db.collection("timetableSlots").where("ownerUid", "==", uid)
        .onSnapshot((snap) => {
          state.myTimetable = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          renderAll();
        }, handleErr("timetable"))
    );

    // 5. Own class changes (cancelled / online / rescheduled)
    unsubscribers.push(
      db.collection("classOverrides").where("ownerUid", "==", uid)
        .onSnapshot((snap) => {
          state.myClassOverrides = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          renderAll();
        }, handleErr("class overrides"))
    );

    // 6. Own events / cuti / reminders (includes private)
    unsubscribers.push(
      db.collection("events").where("ownerUid", "==", uid)
        .onSnapshot((snap) => {
          state.myEvents = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          renderAll();
        }, handleErr("events"))
    );

    // 7. Own planned courses
    unsubscribers.push(
      db.collection("plannedCourses").where("ownerUid", "==", uid)
        .onSnapshot((snap) => {
          state.myPlans = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          renderPlannerSection();
        }, handleErr("planned courses"))
    );

    // 8. Circle directory (users)
    unsubscribers.push(
      db.collection("users").onSnapshot((snap) => {
        const map = {};
        snap.docs.forEach((d) => {
          map[d.id] = { uid: d.id, ...d.data() };
        });
        state.usersMap = map;
        if (map[uid]) state.myProfile = map[uid];
        renderAll();
      }, handleErr("users"))
    );

    // 9. Shared semesters (friends read-only)
    unsubscribers.push(
      db.collection("semesters").onSnapshot((snap) => {
        state.allSemesters = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        renderFriendsAndPeek();
        renderCalendar();
      }, handleErr("shared semesters"))
    );

    // 10. Shared subjects (friends read-only)
    unsubscribers.push(
      db.collection("subjects").onSnapshot((snap) => {
        state.allSubjects = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        renderFriendsAndPeek();
        renderCalendar();
      }, handleErr("shared subjects"))
    );

    // 11. Shared timetable slots (friends read-only)
    unsubscribers.push(
      db.collection("timetableSlots").onSnapshot((snap) => {
        state.allTimetable = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        renderFriendsAndPeek();
        renderCalendar();
      }, handleErr("shared timetables"))
    );

    // 12. Shared class changes (friends read-only)
    unsubscribers.push(
      db.collection("classOverrides").onSnapshot((snap) => {
        state.allClassOverrides = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        renderFriendsAndPeek();
        renderCalendar();
      }, handleErr("class overrides"))
    );

    // 13. Shared assessments (STRICT isPrivate == false filter)
    unsubscribers.push(
      db.collection("assessments").where("isPrivate", "==", false)
        .onSnapshot((snap) => {
          state.sharedAssessments = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          renderFriendsAndPeek();
          renderCalendar();
        }, handleErr("shared assessments"))
    );

    // 14. Shared events (STRICT isPrivate == false filter)
    unsubscribers.push(
      db.collection("events").where("isPrivate", "==", false)
        .onSnapshot((snap) => {
          state.sharedEvents = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          renderFriendsAndPeek();
          renderCalendar();
        }, handleErr("events"))
    );
  }

  function ensureSelectedSemester() {
    const sems = getSemestersFor(getMyUid());
    if (!sems.length) {
      state.selectedSemesterId = "";
      return;
    }
    if (!sems.some((s) => s.id === state.selectedSemesterId)) {
      const active = getActiveSemesterFor(getMyUid());
      state.selectedSemesterId = active ? active.id : sems[0].id;
    }
  }

  async function syncProfileActiveSemester() {
    const uid = getMyUid();
    if (!uid || !db) return;
    const active = getActiveSemesterFor(uid);
    const activeId = active ? active.id : "";
    const activeName = active ? active.name : "";
    if (
      state.myProfile &&
      state.myProfile.activeSemesterId === activeId &&
      state.myProfile.activeSemesterName === activeName
    ) {
      return;
    }
    try {
      await db.collection("users").doc(uid).set({
        uid,
        username: (state.myProfile && state.myProfile.username) || (state.currentUser.email || "").split("@")[0],
        displayName: (state.myProfile && state.myProfile.displayName) || "Student",
        activeSemesterId: activeId,
        activeSemesterName: activeName,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
    } catch (e) {}
  }

  /* =========================================================
     AUTH UI
     ========================================================= */
  function setupAuthUI() {
    if (!ALLOW_SIGNUP) {
      $("authTabSignup").classList.add("hidden");
      $("authTabs").classList.add("hidden");
      $("authSignupDisabledNote").classList.remove("hidden");
      authMode = "login";
    }

    const setMode = (mode) => {
      if (mode === "signup" && !ALLOW_SIGNUP) return;
      authMode = mode;
      const isSignup = mode === "signup";
      $("authTabLogin").classList.toggle("is-active", !isSignup);
      $("authTabLogin").setAttribute("aria-selected", String(!isSignup));
      $("authTabSignup").classList.toggle("is-active", isSignup);
      $("authTabSignup").setAttribute("aria-selected", String(isSignup));
      $("authDisplayNameWrap").classList.toggle("hidden", !isSignup);
      $("authConfirmPasswordWrap").classList.toggle("hidden", !isSignup);
      $("authPassword").setAttribute("autocomplete", isSignup ? "new-password" : "current-password");
      $("authSubmitBtn").textContent = isSignup ? "Create account" : "Sign in";
      clearAuthError();
    };

    $("authTabLogin").addEventListener("click", () => setMode("login"));
    $("authTabSignup").addEventListener("click", () => setMode("signup"));

    $("togglePasswordBtn").addEventListener("click", () => {
      const inp = $("authPassword");
      const show = inp.type === "password";
      inp.type = show ? "text" : "password";
      $("togglePasswordBtn").setAttribute("aria-pressed", String(show));
      $("togglePasswordBtn").setAttribute("aria-label", show ? "Hide password" : "Show password");
    });

    $("authForm").addEventListener("submit", async (e) => {
      e.preventDefault();
      if (!auth) return;
      clearAuthError();

      const username = sanitizeUsername($("authUsername").value);
      const password = $("authPassword").value;
      const displayName = $("authDisplayName").value.trim();
      const confirmPwd = $("authConfirmPassword").value;

      if (!isValidUsername(username)) {
        showAuthError("Username must be 2–32 characters using letters, numbers, dots, underscores, or hyphens.");
        return;
      }
      if (!password || password.length < 6) {
        showAuthError("Password must be at least 6 characters.");
        return;
      }

      const btn = $("authSubmitBtn");
      btn.disabled = true;
      btn.textContent = authMode === "signup" ? "Creating…" : "Signing in…";

      try {
        const email = makeSyntheticEmail(username);
        if (authMode === "signup") {
          if (!displayName) {
            throw { code: "custom/name-required", message: "Please enter your display name." };
          }
          if (password !== confirmPwd) {
            throw { code: "custom/pwd-mismatch", message: "Passwords do not match." };
          }
          pendingSignupDisplayName = displayName;
          const cred = await auth.createUserWithEmailAndPassword(email, password);
          await cred.user.updateProfile({ displayName }).catch(() => {});
          await ensureUserProfileDoc(cred.user, displayName);
          toast(`Welcome, ${displayName}!`, "success");
        } else {
          await auth.signInWithEmailAndPassword(email, password);
        }
        $("authForm").reset();
      } catch (err) {
        pendingSignupDisplayName = "";
        showAuthError(friendlyAuthError(err));
      } finally {
        btn.disabled = false;
        btn.textContent = authMode === "signup" ? "Create account" : "Sign in";
      }
    });
  }

  function showAuthError(msg) {
    const el = $("authError");
    el.textContent = msg;
    el.classList.remove("hidden");
  }

  function clearAuthError() {
    const el = $("authError");
    el.textContent = "";
    el.classList.add("hidden");
  }

  function friendlyAuthError(err) {
    const code = err && err.code;
    if (code === "custom/name-required" || code === "custom/pwd-mismatch") return err.message;
    if (code === "auth/invalid-credential" || code === "auth/wrong-password" || code === "auth/user-not-found") {
      return "Incorrect username or password.";
    }
    if (code === "auth/email-already-in-use") return "That username is already taken. Try another one or sign in.";
    if (code === "auth/weak-password") return "Password should be at least 6 characters.";
    if (code === "auth/invalid-email") return "Invalid username format.";
    if (code === "auth/network-request-failed") return "Network error. Check your connection and try again.";
    if (code === "auth/operation-not-allowed") return "Enable Email/Password sign-in in Firebase Console → Authentication.";
    return (err && err.message) || "Sign in failed. Please try again.";
  }

  /* =========================================================
     NAVIGATION
     ========================================================= */
  function switchTab(tabName) {
    state.activeTab = tabName;
    document.querySelectorAll(".view").forEach((v) => {
      v.classList.toggle("is-active", v.id === `view-${tabName}`);
    });
    document.querySelectorAll("#bottomNav .nav-tab").forEach((btn) => {
      const active = btn.dataset.tab === tabName;
      btn.classList.toggle("is-active", active);
      if (active) btn.setAttribute("aria-current", "page");
      else btn.removeAttribute("aria-current");
    });

    if (tabName === "more") showMoreSubView(state.moreSubView);
    if (tabName === "friends") renderFriendsView();
    if (tabName === "calendar") renderCalendar();
    if (tabName === "subjects") renderSubjects();
    if (tabName === "dashboard") renderDashboard();

    updateReadonlyBanner();
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function showMoreSubView(name) {
    const safeName = name === "timetable" || name === "planner" ? name : null;
    state.moreSubView = safeName;
    $("moreHubView").classList.toggle("hidden", !!safeName);
    $("moreTimetableSection").classList.toggle("hidden", safeName !== "timetable");
    $("morePlannerSection").classList.toggle("hidden", safeName !== "planner");
    if (safeName === "timetable") renderTimetableSection();
    if (safeName === "planner") renderPlannerSection();
    if (!safeName) renderMoreHub();
  }

  /* =========================================================
     RENDER ORCHESTRATOR
     ========================================================= */
  function renderAll() {
    if (!state.currentUser) return;
    renderDashboard();
    renderSubjects();
    renderCalendar();
    renderFriendsView();
    renderMoreHub();
    if (state.activeTab === "more") {
      if (state.moreSubView === "timetable") renderTimetableSection();
      if (state.moreSubView === "planner") renderPlannerSection();
    }
    if (!$("semesterModal").classList.contains("hidden")) {
      renderSemesterModalList();
    }
    updateReadonlyBanner();
  }

  function renderFriendsAndPeek() {
    if (!state.currentUser) return;
    renderFriendsPeek();
    if (state.activeTab === "friends") renderFriendsView();
  }

  /* =========================================================
     CLASS CHANGE & EVENT ROW RENDERERS
     ========================================================= */
  function getOverrideBadgeMeta(action) {
    if (action === "cancelled") return { label: "Cancelled", cls: "badge--overdue" };
    if (action === "online") return { label: "Online", cls: "badge--online" };
    return { label: "Moved", cls: "badge--moved" };
  }

  function renderClassChangeRowHtml(ov, subj, clickableForEdit) {
    const color = (subj && subj.color) || "#3B49DF";
    const code = (subj && subj.code) || "CLASS";
    const name = (subj && subj.name) || "";
    const badge = getOverrideBadgeMeta(ov.action);
    const classType = normalizeClassType(ov.classType);
    const origTime = [ov.originalStartTime, ov.originalEndTime].filter(Boolean).join("–");
    const newTime = [ov.newStartTime || ov.originalStartTime, ov.newEndTime || ov.originalEndTime].filter(Boolean).join("–");

    let detail = "";
    if (ov.action === "cancelled") {
      detail = `${formatDateStrShort(ov.originalDate)}${origTime ? " · " + origTime : ""}`;
    } else if (ov.action === "online") {
      detail = `${formatDateStrShort(ov.originalDate)}${newTime ? " · " + newTime : ""}${ov.newRoom ? " · " + ov.newRoom : ""}`;
    } else {
      const sameDay = !ov.newDate || ov.newDate === ov.originalDate;
      if (sameDay) {
        detail = `${formatDateStrShort(ov.originalDate)} · ${origTime || "?"} → ${newTime || "?"}${ov.newRoom ? " · " + ov.newRoom : ""}`;
      } else {
        detail = `${formatDateStrShort(ov.originalDate)} → ${formatDateStrShort(ov.newDate)}${newTime ? " · " + newTime : ""}${ov.newRoom ? " · " + ov.newRoom : ""}`;
      }
    }

    const inner = `
      <div class="due-row__body">
        <div class="due-row__top">
          <span class="subj-dot" style="background:${escapeHtml(color)}"></span>
          <span class="due-row__code">${escapeHtml(code)}</span>
          <span class="badge badge--later">${escapeHtml(classType)}</span>
          <span class="badge ${badge.cls}">${escapeHtml(badge.label)}</span>
        </div>
        ${name ? `<div class="due-row__title">${escapeHtml(name)}</div>` : ""}
        <div class="due-row__preview">${escapeHtml(detail)}</div>
        ${ov.note ? `<div class="due-row__time">${escapeHtml(ov.note)}</div>` : ""}
      </div>
    `;

    if (clickableForEdit && ov.ownerUid === getMyUid()) {
      return `<button type="button" class="due-row class-change-row class-change-row--${escapeHtml(ov.action)}" data-edit-override="${escapeHtml(ov.id)}">${inner}</button>`;
    }
    return `<div class="due-row class-change-row class-change-row--${escapeHtml(ov.action)}">${inner}</div>`;
  }

  function renderEventRowHtml(ev, clickableForEdit, opts = {}) {
    const meta = getEventMeta(ev.category);
    const showDate = opts.showDate !== false;
    const owner = ev.ownerUid === getMyUid();
    const whenText = formatEventDateTime(ev, showDate);
    const countdown = opts.showCountdown ? getEventCountdownBadge(ev) : null;

    let locationHtml = "";
    if (ev.location) {
      const rawLoc = String(ev.location).trim();
      if (looksLikeUrl(rawLoc)) {
        const href = safeUrl(rawLoc);
        locationHtml = `<div class="event-row__loc"><a class="event-row__link" href="${escapeHtml(href)}" target="_blank" rel="noopener noreferrer">${escapeHtml(rawLoc)} ↗</a></div>`;
      } else {
        locationHtml = `<div class="due-row__preview">${escapeHtml(rawLoc)}</div>`;
      }
    }

    let noteHtml = "";
    if (opts.showNotes && owner && ev.notes) {
      const cleanNote = String(ev.notes).replace(/\s+/g, " ").trim();
      if (cleanNote) {
        noteHtml = `<div class="due-row__time">${escapeHtml(cleanNote.length > 72 ? cleanNote.slice(0, 69) + "…" : cleanNote)}</div>`;
      }
    }

    const attr = clickableForEdit && owner
      ? `data-edit-event="${escapeHtml(ev.id)}" role="button" tabindex="0"`
      : "";

    return `
      <div class="due-row event-row ${meta.rowCls}${attr ? " is-clickable" : ""}" ${attr}>
        <div class="due-row__body">
          <div class="due-row__top">
            <span class="badge ${meta.badgeCls}">${escapeHtml(meta.label)}</span>
            ${ev.isPrivate ? `<span class="badge badge--private" title="Private">${LOCK_SVG} Private</span>` : ""}
          </div>
          <div class="due-row__title">${escapeHtml(ev.title)}</div>
          ${locationHtml}
          ${noteHtml}
          ${whenText || countdown ? `
            <div class="due-row__meta">
              <span class="due-row__time">${escapeHtml(whenText)}</span>
              ${countdown ? `<span class="badge ${countdown.cls}">${escapeHtml(countdown.label)}</span>` : ""}
            </div>
          ` : ""}
        </div>
      </div>
    `;
  }

  /* =========================================================
     VIEW 1: DASHBOARD
     ========================================================= */
  function renderDashboard() {
    const uid = getMyUid();
    if (!uid) return;
    const now = new Date();
    const profile = getProfile(uid);
    const fullName = (profile && profile.displayName) || "Student";
    const firstName = fullName.split(/\s+/)[0] || fullName;

    $("dashDate").textContent = formatDateHeader(now);
    $("dashGreeting").textContent = `Hi, ${firstName}`;

    const activeSem = getActiveSemesterFor(uid);
    $("dashSemesterLabel").textContent = activeSem ? activeSem.name : "No active semester";

    const subjMap = getSubjectMapFor(uid);
    const allAssessments = activeSem
      ? getAssessmentsFor(uid, activeSem.id)
      : state.myAssessments.slice();

    const needsSetup = state.mySemesters.length === 0 || state.mySubjects.length === 0;
    $("dashOnboardingCard").classList.toggle("hidden", !needsSetup);

    // Upcoming Class Changes Card (next 7 days)
    const upcomingChanges = getUpcomingOverridesFor(uid, 7);
    $("dashClassChangesCard").classList.toggle("hidden", upcomingChanges.length === 0);
    $("dashClassChangesBadge").textContent = String(upcomingChanges.length);
    $("dashClassChangesList").innerHTML = upcomingChanges.length
      ? upcomingChanges.map((ov) => renderClassChangeRowHtml(ov, subjMap[ov.subjectId], true)).join("")
      : "";

    // Upcoming Events & Cuti Card (next 7 days)
    const upcomingEvents = getUpcomingEventsFor(uid, 7);
    $("dashEventsCard").classList.toggle("hidden", upcomingEvents.length === 0);
    $("dashEventsBadge").textContent = String(upcomingEvents.length);
    $("dashEventsList").innerHTML = upcomingEvents.length
      ? upcomingEvents.map((ev) => renderEventRowHtml(ev, true, { showDate: true, showCountdown: true, showNotes: true })).join("")
      : "";

    // Urgent Card: overdue + due within 7 days (incomplete)
    const urgentItems = sortAssessmentsSoonest(
      allAssessments.filter((a) => {
        if (isDoneStatus(a.status)) return false;
        const cd = getCountdownInfo(a);
        return cd.isOverdue || cd.isWithin7d;
      })
    );
    $("urgentCountBadge").textContent = String(urgentItems.length);
    $("urgentCountBadge").className = "badge " + (urgentItems.length ? "badge--overdue" : "badge--done");

    const urgentEl = $("urgentList");
    if (!urgentItems.length) {
      urgentEl.innerHTML = `<div class="inline-empty">All caught up for the next 7 days 🎉</div>`;
    } else {
      urgentEl.innerHTML = urgentItems
        .map((a) => renderDueRowHtml(a, subjMap[a.subjectId], { owner: true, showPreview: true }))
        .join("");
    }

    // KPI Cards (assessments only — events never skew KPI numbers)
    const openAssess = allAssessments.filter((a) => !isDoneStatus(a.status));
    const dueWeekCount = openAssess.filter((a) => getCountdownInfo(a).isWithin7d && !getCountdownInfo(a).isOverdue).length;
    const overdue24Count = openAssess.filter((a) => {
      const cd = getCountdownInfo(a);
      return cd.isOverdue || cd.isDue24h;
    }).length;
    const quizzesSoonCount = openAssess.filter((a) => {
      const cd = getCountdownInfo(a);
      return EXAM_TYPES.has(a.type) && (cd.isOverdue || cd.isWithin7d);
    }).length;
    const doneCount = allAssessments.filter((a) => isDoneStatus(a.status)).length;
    const donePct = allAssessments.length ? Math.round((doneCount / allAssessments.length) * 100) : 0;

    $("kpiDueWeek").textContent = String(dueWeekCount);
    $("kpiQuizzes").textContent = String(quizzesSoonCount);
    $("kpiOverdue").textContent = String(overdue24Count);
    $("kpiDonePct").textContent = `${donePct}%`;

    renderDashboardClasses();
    renderFriendsPeek();
  }

  function renderDashboardClasses() {
    const uid = getMyUid();
    if (!uid) return;
    const subjMap = getSubjectMapFor(uid);
    const offset = state.dashDayOffset || 0;
    const targetDate = addDays(new Date(), offset);
    const targetDateStr = toDateInputValue(targetDate);

    document.querySelectorAll("#dashDayTabs .segmented__btn").forEach((b) => {
      const active = Number(b.dataset.dashDay) === offset;
      b.classList.toggle("is-active", active);
      b.setAttribute("aria-selected", String(active));
    });

    const entries = getEffectiveClassesForDate(uid, targetDateStr);
    const activeCount = entries.filter((e) => e.kind !== "cancelled" && e.kind !== "moved-out").length;
    const changedCount = entries.filter((e) => e.kind !== "normal").length;

    const dayPrefix = offset === 0 ? "Today" : offset === 1 ? "Tomorrow" : "Next day";
    $("todayClassesTitle").textContent = `${dayPrefix}'s classes`;
    $("todayClassesSub").textContent =
      `${formatShortDate(targetDate)} · ${activeCount} class${activeCount === 1 ? "" : "es"}` +
      (changedCount ? ` (${changedCount} changed)` : "");

    const classEl = $("todayClassesList");
    if (!entries.length) {
      classEl.innerHTML = `<div class="inline-empty">No classes scheduled on ${escapeHtml(formatShortDate(targetDate))}.</div>`;
    } else {
      classEl.innerHTML = renderEffectiveClassStripHtml(entries, subjMap, offset === 0, true, targetDateStr);
    }
  }

  function renderDueRowHtml(a, subj, opts = {}) {
    const owner = !!opts.owner;
    const done = isDoneStatus(a.status);
    const cd = getCountdownInfo(a);
    const color = (subj && subj.color) || "#3B49DF";
    const code = (subj && subj.code) || "SUBJ";
    const rowCls = "due-row"
      + (done ? " due-row--done" : "")
      + (!done && cd.isOverdue ? " due-row--overdue" : "");

    const previewParts = [];
    if (!done && a.status === "In progress") previewParts.push("In progress");
    if (a.mode === "Group") previewParts.push("Group");
    if (opts.showPreview && owner && a.notes) {
      const cleanNote = String(a.notes).replace(/\s+/g, " ").trim();
      if (cleanNote) {
        previewParts.push(cleanNote.length > 60 ? cleanNote.slice(0, 57) + "…" : cleanNote);
      }
    }

    const dueLabel = a.dueTime ? formatTime12(a.dueTime) : "";
    const datePart = a.dueDate ? formatShortDate(parseDateOnly(a.dueDate)) : "";
    const showDateTime = opts.showDate === false ? dueLabel : `${datePart}${dueLabel ? " · " + dueLabel : ""}`;

    return `
      <div class="${rowCls}">
        ${owner
          ? `<button type="button" class="check-btn ${done ? "is-checked" : ""}"
               data-toggle-done="${escapeHtml(a.id)}"
               aria-label="${done ? "Mark not done" : "Mark submitted / done"}">${CHECK_SVG}</button>`
          : `<span class="subj-dot" style="background:${escapeHtml(color)};margin-top:8px;"></span>`}
        <div class="due-row__body" ${owner ? `data-open-assess="${escapeHtml(a.id)}"` : ""}>
          <div class="due-row__top">
            ${owner ? `<span class="subj-dot" style="background:${escapeHtml(color)}"></span>` : ""}
            <span class="due-row__code">${escapeHtml(code)}</span>
            <span class="${getTypeBadgeClass(a.type)}">${escapeHtml(a.type)}</span>
            ${a.isPrivate ? `<span class="badge badge--private" title="Private">${LOCK_SVG} Private</span>` : ""}
          </div>
          <div class="due-row__title">${escapeHtml(a.title)}</div>
          ${previewParts.length ? `<div class="due-row__preview">${escapeHtml(previewParts.join(" · "))}</div>` : ""}
          <div class="due-row__meta">
            <span class="due-row__time">${escapeHtml(showDateTime)}</span>
            <span class="badge ${cd.cls}">${escapeHtml(cd.label)}</span>
          </div>
        </div>
      </div>
    `;
  }

  function renderEffectiveClassStripHtml(entries, subjMap, highlightNow, clickableForEdit, contextDateStr) {
    const now = new Date();
    const nowMins = now.getHours() * 60 + now.getMinutes();
    let markedNext = false;

    return entries.map((entry) => {
      const subj = subjMap[entry.subjectId];
      const color = (subj && subj.color) || "#3B49DF";
      const code = (subj && subj.code) || "CLASS";
      const title = (subj && subj.name) || entry.classType || "Class";
      const startM = timeToMinutes(entry.startTime);
      const endM = timeToMinutes(entry.endTime);
      const ov = entry.override;

      let statusTag = "";
      let itemModifier = "";
      const isInactive = entry.kind === "cancelled" || entry.kind === "moved-out";

      if (entry.kind === "cancelled") {
        statusTag = `<span class="badge badge--overdue">CANCELLED</span>`;
        itemModifier = "class-item--cancelled";
      } else if (entry.kind === "moved-out") {
        statusTag = `<span class="badge badge--soon">MOVED</span>`;
        itemModifier = "class-item--moved";
      } else if (entry.kind === "online") {
        statusTag = `<span class="badge badge--online">ONLINE</span>`;
        itemModifier = "class-item--online";
      } else if (entry.kind === "moved-in") {
        statusTag = `<span class="badge badge--moved">MOVED</span>`;
        itemModifier = "class-item--rescheduled";
      } else if (entry.kind === "rescheduled") {
        statusTag = `<span class="badge badge--moved">CHANGED</span>`;
        itemModifier = "class-item--rescheduled";
      }

      if (highlightNow && !isInactive) {
        if (nowMins >= startM && nowMins < endM) {
          itemModifier += " class-item--live";
          statusTag += ` <span class="badge badge--week">NOW</span>`;
        } else if (!markedNext && nowMins < startM) {
          markedNext = true;
          statusTag += ` <span class="badge badge--soon">NEXT</span>`;
        } else if (nowMins >= endM && entry.kind === "normal") {
          statusTag += ` <span class="badge badge--later">Ended</span>`;
        }
      }

      const metaParts = [entry.classType];
      if (entry.kind === "moved-out" && ov && ov.newDate) {
        metaParts.push(`Moved to ${formatDateStrShort(ov.newDate)}${ov.newStartTime ? " " + ov.newStartTime : ""}`);
      } else if (entry.kind === "moved-in" && ov && ov.originalDate) {
        metaParts.push(`From ${formatDateStrShort(ov.originalDate)}`);
        if (entry.room) metaParts.push(entry.room);
      } else if (entry.kind === "rescheduled") {
        metaParts.push("Updated time/room");
        if (entry.room) metaParts.push(entry.room);
      } else {
        if (entry.room) metaParts.push(entry.room);
      }

      const lect = entry.lecturer || (subj && subj.lecturer) || "";
      if (lect && entry.kind !== "moved-out") metaParts.push(lect);
      const noteHtml = ov && ov.note ? `<div class="class-item__note">${escapeHtml(ov.note)}</div>` : "";

      const inner = `
        <span class="class-item__bar" style="background:${escapeHtml(color)}"></span>
        <div class="class-item__time">
          <strong>${escapeHtml(entry.startTime)}</strong>
          <span>${escapeHtml(entry.endTime)}</span>
        </div>
        <div class="class-item__body">
          <div class="class-item__title">
            <span>${escapeHtml(code)} · ${escapeHtml(title)}</span>
            ${statusTag}
          </div>
          <div class="class-item__meta">${escapeHtml(metaParts.filter(Boolean).join(" · "))}</div>
          ${noteHtml}
        </div>
      `;

      const ownerUid = getMyUid();
      if (clickableForEdit) {
        if (ov && ov.ownerUid === ownerUid) {
          return `<button type="button" class="class-item ${itemModifier}" data-edit-override="${escapeHtml(ov.id)}">${inner}</button>`;
        }
        if (entry.slot && entry.slot.ownerUid === ownerUid) {
          const dateAttr = contextDateStr ? ` data-slot-date="${escapeHtml(contextDateStr)}"` : "";
          return `<button type="button" class="class-item ${itemModifier}" data-edit-slot="${escapeHtml(entry.slot.id)}"${dateAttr}>${inner}</button>`;
        }
      }
      return `<div class="class-item ${itemModifier}">${inner}</div>`;
    }).join("");
  }

  function renderClassStripHtml(slots, subjMap, highlightNow, clickableForEdit) {
    const entries = slots.map((slot) => ({
      kind: "normal",
      slot,
      override: null,
      subjectId: slot.subjectId,
      classType: normalizeClassType(slot.type),
      startTime: slot.startTime,
      endTime: slot.endTime,
      room: slot.room || "",
      lecturer: slot.lecturer || ""
    }));
    return renderEffectiveClassStripHtml(entries, subjMap, highlightNow, clickableForEdit, "");
  }

  function computeFriendTodaySummary(uid) {
    const today = new Date();
    const todayStr = toDateInputValue(today);
    const nowMins = today.getHours() * 60 + today.getMinutes();
    const entries = getEffectiveClassesForDate(uid, todayStr);
    const activeClasses = entries.filter((e) => e.kind !== "cancelled" && e.kind !== "moved-out");
    const onlineCount = entries.filter((e) => e.kind === "online").length;
    const cancelledCount = entries.filter((e) => e.kind === "cancelled" || e.kind === "moved-out").length;

    const todayEvents = getEventsOnDate(uid, todayStr);
    const hasCutiToday = todayEvents.some((ev) => normalizeEventCategory(ev.category) === "Cuti / Break");

    const activeSem = getActiveSemesterFor(uid);
    const duesToday = getAssessmentsFor(uid, activeSem ? activeSem.id : null)
      .filter((a) => !isDoneStatus(a.status) && a.dueDate === todayStr);
    const quizzesToday = duesToday.filter((a) => EXAM_TYPES.has(a.type)).length;

    const parts = [];
    if (hasCutiToday) {
      parts.push("Cuti / Break");
    }
    if (activeClasses.length) {
      parts.push(`${activeClasses.length} class${activeClasses.length === 1 ? "" : "es"}`);
      const lastEnd = Math.max(...activeClasses.map((c) => timeToMinutes(c.endTime)));
      if (onlineCount) parts.push(`${onlineCount} online`);
      else if (nowMins >= lastEnd && !hasCutiToday) parts.push("Done for today");
    } else if (cancelledCount > 0) {
      parts.push("Classes cancelled/moved");
    }

    if (quizzesToday) {
      parts.push(`${quizzesToday} quiz${quizzesToday === 1 ? "" : "zes"}`);
    } else if (duesToday.length) {
      parts.push(`${duesToday.length} due today`);
    } else if (!hasCutiToday && todayEvents.length) {
      parts.push(`${todayEvents.length} event${todayEvents.length === 1 ? "" : "s"}`);
    }
    if (!parts.length) return "No classes today";
    return parts.slice(0, 2).join(" · ");
  }

  function renderFriendsPeek() {
    const friends = getFriendsList();
    const el = $("friendsPeekList");
    if (!friends.length) {
      el.innerHTML = `<div class="inline-empty">No friends in your circle yet. Share your link so they can sign up!</div>`;
      return;
    }
    el.innerHTML = friends.map((f) => {
      const name = f.displayName || f.username || "Friend";
      const color = f.avatarColor || pickColorFromUid(f.uid);
      const summary = computeFriendTodaySummary(f.uid);
      return `
        <button type="button" class="friend-peek-chip" data-open-friend="${escapeHtml(f.uid)}">
          <span class="avatar" style="background:${escapeHtml(color)}">${escapeHtml(getInitials(name))}</span>
          <div class="friend-peek-chip__info">
            <strong>${escapeHtml(name)}</strong>
            <span>${escapeHtml(summary)}</span>
          </div>
        </button>
      `;
    }).join("");
  }

  /* =========================================================
     VIEW 2: SUBJECTS & SEMESTER SETUP
     ========================================================= */
  function renderSubjects() {
    const uid = getMyUid();
    if (!uid) return;
    ensureSelectedSemester();

    const sems = getSemestersFor(uid);
    const selectEl = $("subjectsSemesterSelect");
    if (!sems.length) {
      selectEl.innerHTML = `<option value="">No semesters yet</option>`;
      selectEl.disabled = true;
    } else {
      selectEl.disabled = false;
      selectEl.innerHTML = sems.map((s) => {
        const tag = s.archived ? " (Archived)" : s.isActive ? " (Active)" : "";
        return `<option value="${escapeHtml(s.id)}" ${s.id === state.selectedSemesterId ? "selected" : ""}>${escapeHtml(s.name + tag)}</option>`;
      }).join("");
    }

    const subjects = state.selectedSemesterId ? getSubjectsFor(uid, state.selectedSemesterId) : [];
    const semAssessments = state.selectedSemesterId ? getAssessmentsFor(uid, state.selectedSemesterId) : [];

    const empty = sems.length === 0 || subjects.length === 0;
    $("subjectsEmptyState").classList.toggle("hidden", !empty);
    $("subjectsStatsBar").classList.toggle("hidden", empty);
    $("subjectsFilterRow").classList.toggle("hidden", empty);

    if (empty) {
      $("subjectsList").innerHTML = "";
      return;
    }

    const totalCredits = subjects.reduce((sum, s) => sum + (parseFloat(s.credits) || 0), 0);
    const openDues = semAssessments.filter((a) => !isDoneStatus(a.status)).length;
    $("subjectsCountStat").textContent = `${subjects.length} subject${subjects.length === 1 ? "" : "s"}`;
    $("subjectsCreditsStat").textContent = `${totalCredits} credits`;
    $("subjectsOpenDuesStat").textContent = `${openDues} open due${openDues === 1 ? "" : "s"}`;

    const expandedCount = subjects.filter((s) => state.expandedSubjectIds.has(s.id)).length;
    const allExpanded = expandedCount === subjects.length;

    const collapseBarHtml = `
      <div class="subj-collapse-bar">
        <span class="field-hint">${expandedCount ? `${expandedCount}/${subjects.length} expanded` : "Tap a subject to view assessments"}</span>
        <button type="button" class="btn btn--secondary btn--xs" data-toggle-all-subjs>
          ${allExpanded ? "Collapse all" : "Expand all"}
        </button>
      </div>
    `;

    const cardsHtml = subjects.map((subj) => {
      const allForSubj = sortAssessmentsSoonest(
        semAssessments.filter((a) => a.subjectId === subj.id)
      );
      const doneCount = allForSubj.filter((a) => isDoneStatus(a.status)).length;
      const openCount = allForSubj.length - doneCount;
      const overdueCount = allForSubj.filter((a) => !isDoneStatus(a.status) && getCountdownInfo(a).isOverdue).length;
      const pct = allForSubj.length ? Math.round((doneCount / allForSubj.length) * 100) : 0;

      const filtered = allForSubj.filter((a) => {
        if (state.subjFilter === "open") return !isDoneStatus(a.status);
        if (state.subjFilter === "done") return isDoneStatus(a.status);
        if (state.subjFilter === "private") return !!a.isPrivate;
        return true;
      });

      let countBadgesHtml = "";
      if (state.subjFilter === "done") {
        countBadgesHtml = `<span class="badge ${filtered.length ? "badge--done" : "badge--later"}">${filtered.length} done</span>`;
      } else if (state.subjFilter === "private") {
        countBadgesHtml = `<span class="badge ${filtered.length ? "badge--private" : "badge--later"}">${filtered.length} private</span>`;
      } else if (state.subjFilter === "open") {
        countBadgesHtml = `<span class="badge ${filtered.length ? "badge--week" : "badge--done"}">${filtered.length} open</span>`;
        if (overdueCount > 0) {
          countBadgesHtml += `<span class="badge badge--overdue">${overdueCount} overdue</span>`;
        }
      } else {
        if (!allForSubj.length) {
          countBadgesHtml = `<span class="badge badge--later">0 dues</span>`;
        } else if (openCount > 0) {
          countBadgesHtml = `<span class="badge badge--week">${openCount} open</span>`;
          if (overdueCount > 0) {
            countBadgesHtml += `<span class="badge badge--overdue">${overdueCount} overdue</span>`;
          }
        } else {
          countBadgesHtml = `<span class="badge badge--done">All done</span>`;
        }
      }

      const isExpanded = state.expandedSubjectIds.has(subj.id);
      const color = subj.color || "#3B49DF";
      const links = Array.isArray(subj.links) ? subj.links.filter((l) => l && safeUrl(l.url)) : [];
      const metaParts = [`${subj.credits || 0} cr`];
      if (subj.section) metaParts.push(subj.section);
      if (subj.lecturer) metaParts.push(subj.lecturer);

      return `
        <article class="subject-card ${isExpanded ? "is-expanded" : "is-collapsed"}">
          <div class="subject-card__stripe" style="background:${escapeHtml(color)}"></div>
          <div class="subject-card__body">
            <button type="button"
              class="subject-card__toggle"
              data-toggle-subj="${escapeHtml(subj.id)}"
              aria-expanded="${isExpanded}"
              aria-controls="subj-details-${escapeHtml(subj.id)}">
              <div class="subject-card__info">
                <div class="subject-card__code-row">
                  <span class="subject-code-tag" style="background:${escapeHtml(color)}">${escapeHtml(subj.code)}</span>
                  ${countBadgesHtml}
                </div>
                <h2 class="subject-card__title">${escapeHtml(subj.name)}</h2>
                <p class="subject-card__meta">${escapeHtml(metaParts.join(" · "))}</p>
              </div>
              <span class="subject-card__chev ${isExpanded ? "is-open" : ""}" aria-hidden="true">${CHEVRON_SVG}</span>
            </button>

            <div class="subject-card__toolbar">
              ${allForSubj.length ? `
                <div class="subject-progress">
                  <span>${doneCount}/${allForSubj.length} done</span>
                  <div class="progress-track">
                    <div class="progress-fill" style="width:${pct}%;background:${escapeHtml(color)}"></div>
                  </div>
                  <span>${pct}%</span>
                </div>
              ` : `<span class="field-hint">No assessments yet</span>`}
              <div class="subject-card__actions">
                <button type="button" class="btn btn--secondary btn--xs" data-edit-subj="${escapeHtml(subj.id)}">Edit</button>
                <button type="button" class="btn btn--primary btn--xs" data-add-due-subj="${escapeHtml(subj.id)}">+ Due</button>
              </div>
            </div>

            <div id="subj-details-${escapeHtml(subj.id)}" class="subject-card__details ${isExpanded ? "" : "hidden"}">
              ${links.length ? `
                <div class="quick-links">
                  ${links.map((l) => `<a class="link-chip" href="${escapeHtml(safeUrl(l.url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(l.label || "Link")} ↗</a>`).join("")}
                </div>
              ` : ""}

              <div class="stack-list stack-list--tight">
                ${filtered.length
                  ? filtered.map((a) => renderDueRowHtml(a, subj, { owner: true, showPreview: true })).join("")
                  : `<div class="inline-empty">${allForSubj.length ? "No dues match this filter." : "No assessments yet — tap + Due to add a quiz, test, or assignment."}</div>`
                }
              </div>
            </div>
          </div>
        </article>
      `;
    }).join("");

    $("subjectsList").innerHTML = collapseBarHtml + cardsHtml;
  }

  /* =========================================================
     VIEW 3: CALENDAR (MONTH + AGENDA)
     ========================================================= */
  function renderCalendar() {
    const myUid = getMyUid();
    if (!myUid) return;
    if (!state.calPersonUid || (state.calPersonUid !== myUid && !state.usersMap[state.calPersonUid])) {
      state.calPersonUid = myUid;
    }

    const viewUid = state.calPersonUid;
    const isOwner = viewUid === myUid;

    const friends = getFriendsList();
    const myProf = getProfile(myUid);
    const people = [
      { uid: myUid, label: "Me", name: (myProf && myProf.displayName) || "Me", color: (myProf && myProf.avatarColor) || "#3B49DF" },
      ...friends.map((f) => ({
        uid: f.uid,
        label: (f.displayName || f.username || "Friend").split(/\s+/)[0],
        name: f.displayName || f.username || "Friend",
        color: f.avatarColor || pickColorFromUid(f.uid)
      }))
    ];

    $("calPersonSwitcher").innerHTML = people.map((p) => `
      <button type="button" class="person-chip ${p.uid === viewUid ? "is-active" : ""}" data-cal-person="${escapeHtml(p.uid)}">
        <span class="avatar avatar--sm" style="background:${escapeHtml(p.color)}">${escapeHtml(getInitials(p.name))}</span>
        <span>${escapeHtml(p.label)}</span>
      </button>
    `).join("");

    document.querySelectorAll("#calFilterBar .filter-chip").forEach((c) => {
      c.classList.toggle("is-active", c.dataset.calFilter === state.calFilter);
    });

    $("calMonthLabel").textContent = `${MONTH_NAMES[state.calMonth]} ${state.calYear}`;

    const showAssess = state.calFilter !== "events";
    const showEvents = state.calFilter === "all" || state.calFilter === "events";

    const allAssess = showAssess
      ? getAssessmentsFor(viewUid, null).filter((a) => {
          if (state.calFilter === "assignments") return ASSIGNMENT_TYPES.has(a.type) || a.type === "Presentation";
          if (state.calFilter === "exams") return EXAM_TYPES.has(a.type);
          return true;
        })
      : [];

    const byDate = {};
    allAssess.forEach((a) => {
      if (!a.dueDate) return;
      if (!byDate[a.dueDate]) byDate[a.dueDate] = [];
      byDate[a.dueDate].push(a);
    });

    // Separate single-day events (dots) from multi-day events (continuous straight lines)
    const singleEventDates = new Set();
    const multiDayEvents = [];
    if (showEvents) {
      getEventsFor(viewUid).forEach((ev) => {
        if (!ev.startDate) return;
        const start = parseDateOnly(ev.startDate);
        if (!start) return;
        const rawEnd = ev.endDate && ev.endDate >= ev.startDate ? ev.endDate : ev.startDate;
        const end = parseDateOnly(rawEnd) || start;
        if (rawEnd > ev.startDate && end > start) {
          multiDayEvents.push({ ev, startStr: ev.startDate, endStr: rawEnd });
        } else {
          singleEventDates.add(ev.startDate);
        }
      });
    }

    const changedDates = new Set();
    if (state.calFilter === "all") {
      getClassOverridesFor(viewUid).forEach((ov) => {
        if (ov.originalDate) changedDates.add(ov.originalDate);
        if (ov.action === "rescheduled" && ov.newDate) changedDates.add(ov.newDate);
      });
    }

    const firstOfMonth = new Date(state.calYear, state.calMonth, 1);
    const startOffset = (firstOfMonth.getDay() + 6) % 7;
    const gridStart = new Date(state.calYear, state.calMonth, 1 - startOffset);
    const todayStr = toDateInputValue(new Date());

    const weeksHtml = [];
    for (let w = 0; w < 6; w++) {
      const weekStart = addDays(gridStart, w * 7);
      const weekEnd = addDays(weekStart, 6);
      const weekStartStr = toDateInputValue(weekStart);
      const weekEndStr = toDateInputValue(weekEnd);

      const dayCells = [];
      for (let c = 0; c < 7; c++) {
        const d = addDays(weekStart, c);
        const dStr = toDateInputValue(d);
        const isOutside = d.getMonth() !== state.calMonth;
        const isToday = dStr === todayStr;
        const isSelected = dStr === state.calSelectedDate;
        const items = byDate[dStr] || [];
        const dotClasses = [];
        if (items.some((x) => ASSIGNMENT_TYPES.has(x.type))) dotClasses.push("dot dot--assignment");
        if (items.some((x) => EXAM_TYPES.has(x.type))) dotClasses.push("dot dot--exam");
        if (items.some((x) => x.type === "Presentation")) dotClasses.push("dot dot--presentation");
        if (singleEventDates.has(dStr)) dotClasses.push("dot dot--event");
        if (changedDates.has(dStr)) dotClasses.push("dot dot--change");

        dayCells.push(`
          <button type="button" class="cal-cell ${isOutside ? "is-outside" : ""} ${isToday ? "is-today" : ""} ${isSelected ? "is-selected" : ""}"
            data-cal-date="${dStr}" role="gridcell" aria-selected="${isSelected}">
            <span>${d.getDate()}</span>
            <span class="cal-cell__dots">${dotClasses.map((cls) => `<i class="${cls}"></i>`).join("")}</span>
          </button>
        `);
      }

      // Compute continuous horizontal lines for multi-day events overlapping this week
      const weekSegs = multiDayEvents
        .filter((item) => item.startStr <= weekEndStr && item.endStr >= weekStartStr)
        .sort((a, b) => {
          if (a.startStr !== b.startStr) return a.startStr.localeCompare(b.startStr);
          if (a.endStr !== b.endStr) return b.endStr.localeCompare(a.endStr);
          return String(a.ev.title || "").localeCompare(String(b.ev.title || ""));
        })
        .map((item) => {
          const segStartStr = item.startStr < weekStartStr ? weekStartStr : item.startStr;
          const segEndStr = item.endStr > weekEndStr ? weekEndStr : item.endStr;
          const segStartObj = parseDateOnly(segStartStr);
          const segEndObj = parseDateOnly(segEndStr);
          const startCol = Math.round((segStartObj.getTime() - weekStart.getTime()) / 86400000) + 1;
          const endCol = Math.round((segEndObj.getTime() - weekStart.getTime()) / 86400000) + 1;
          return {
            ev: item.ev,
            segStartStr,
            startCol,
            endCol,
            contLeft: item.startStr < weekStartStr,
            contRight: item.endStr > weekEndStr
          };
        });

      const laneEnds = [];
      const spansHtml = weekSegs.map((seg) => {
        let lane = laneEnds.findIndex((lastCol) => lastCol < seg.startCol);
        if (lane === -1) {
          lane = laneEnds.length;
          laneEnds.push(seg.endCol);
        } else {
          laneEnds[lane] = seg.endCol;
        }
        const cls = [
          "cal-span",
          getEventSpanClass(seg.ev.category),
          seg.contLeft ? "cal-span--cont-left" : "",
          seg.contRight ? "cal-span--cont-right" : ""
        ].filter(Boolean).join(" ");
        return `<div class="${cls}" style="grid-column:${seg.startCol} / ${seg.endCol + 1};grid-row:${lane + 1};" data-cal-date="${seg.segStartStr}" title="${escapeHtml(seg.ev.title || "Event")}"></div>`;
      }).join("");

      weeksHtml.push(`
        <div class="cal-week">
          <div class="cal-week__days" role="row">${dayCells.join("")}</div>
          ${spansHtml ? `<div class="cal-week__spans">${spansHtml}</div>` : ""}
        </div>
      `);
    }
    $("calGrid").innerHTML = weeksHtml.join("");

    // Day Agenda below
    const selDate = parseDateOnly(state.calSelectedDate) || new Date();
    const viewProfile = getProfile(viewUid);
    const who = isOwner ? "Your day" : `${(viewProfile && viewProfile.displayName) || "Friend"}'s day (read-only)`;
    $("calAgendaTitle").textContent = formatDateHeader(selDate);
    $("calAgendaSub").textContent = who;
    $("calAddEventBtn").classList.toggle("hidden", !isOwner);
    $("calAddDueBtn").classList.toggle("hidden", !isOwner);
    $("calAddClassChangeBtn").classList.toggle("hidden", !isOwner);

    // Events & Cuti agenda block
    const eventsEl = $("calAgendaEvents");
    const eventsBlock = eventsEl.closest(".agenda-block");
    if (eventsBlock) eventsBlock.classList.toggle("hidden", !showEvents);
    if (showEvents) {
      const dayEvents = getEventsOnDate(viewUid, state.calSelectedDate);
      eventsEl.innerHTML = dayEvents.length
        ? dayEvents.map((ev) => renderEventRowHtml(ev, isOwner, { showDate: true, showCountdown: false, showNotes: true })).join("")
        : `<div class="inline-empty">No events on this date.</div>`;
    }

    // Classes agenda block
    const subjMap = getSubjectMapFor(viewUid);
    const dayEntries = getEffectiveClassesForDate(viewUid, state.calSelectedDate);
    const classesEl = $("calAgendaClasses");
    if (!dayEntries.length) {
      classesEl.innerHTML = `<div class="inline-empty">No classes on ${DAY_NAMES[selDate.getDay()]}.</div>`;
    } else {
      const isTodaySel = state.calSelectedDate === todayStr;
      classesEl.innerHTML = renderEffectiveClassStripHtml(dayEntries, subjMap, isTodaySel, isOwner, state.calSelectedDate);
    }

    // Deadlines agenda block
    const duesEl = $("calAgendaDues");
    const duesBlock = duesEl.closest(".agenda-block");
    if (duesBlock) duesBlock.classList.toggle("hidden", !showAssess);
    if (showAssess) {
      const dayDues = sortAssessmentsSoonest(byDate[state.calSelectedDate] || []);
      duesEl.innerHTML = dayDues.length
        ? dayDues.map((a) => renderDueRowHtml(a, subjMap[a.subjectId], { owner: isOwner, showDate: false, showPreview: true })).join("")
        : `<div class="inline-empty">Nothing due on this date.</div>`;
    }
  }

  /* =========================================================
     VIEW 4: FRIENDS (READ-ONLY VIEWER)
     ========================================================= */
  function renderFriendsView() {
    const uid = getMyUid();
    if (!uid) return;

    const showDetail = !!state.selectedFriendUid && !!state.usersMap[state.selectedFriendUid];
    $("friendsHubView").classList.toggle("hidden", showDetail);
    $("friendDetailView").classList.toggle("hidden", !showDetail);

    if (showDetail) {
      renderFriendDetail(state.selectedFriendUid);
      return;
    }

    const friends = getFriendsList();
    const q = state.friendsSearch.trim().toLowerCase();
    const filtered = q
      ? friends.filter((f) =>
          String(f.displayName || "").toLowerCase().includes(q) ||
          String(f.username || "").toLowerCase().includes(q)
        )
      : friends;

    $("friendsEmptyState").classList.toggle("hidden", friends.length > 0);
    if (!friends.length) {
      $("friendsList").innerHTML = "";
      return;
    }

    if (!filtered.length) {
      $("friendsList").innerHTML = `<div class="inline-empty">No friends match "${escapeHtml(state.friendsSearch)}".</div>`;
      return;
    }

    $("friendsList").innerHTML = filtered.map((f) => {
      const name = f.displayName || f.username || "Friend";
      const color = f.avatarColor || pickColorFromUid(f.uid);
      const summary = computeFriendTodaySummary(f.uid);
      const activeSem = getActiveSemesterFor(f.uid);
      return `
        <button type="button" class="friend-card" data-open-friend="${escapeHtml(f.uid)}">
          <span class="avatar avatar--lg" style="background:${escapeHtml(color)}">${escapeHtml(getInitials(name))}</span>
          <div class="friend-card__body">
            <div class="friend-card__top">
              <strong>${escapeHtml(name)}</strong>
              <span class="badge badge--week">${escapeHtml(summary)}</span>
            </div>
            <div class="friend-card__meta">@${escapeHtml(f.username || "user")}${activeSem ? " · " + escapeHtml(activeSem.name) : ""}</div>
            ${f.statusNote ? `<div class="friend-card__note">"${escapeHtml(f.statusNote)}"</div>` : ""}
          </div>
          <span class="menu-row__chev" aria-hidden="true">›</span>
        </button>
      `;
    }).join("");
  }

  function renderFriendDetail(fUid) {
    const f = getProfile(fUid);
    if (!f) return;
    const name = f.displayName || f.username || "Friend";
    const color = f.avatarColor || pickColorFromUid(fUid);
    const activeSem = getActiveSemesterFor(fUid);
    const subjMap = getSubjectMapFor(fUid);

    $("friendDetailAvatar").textContent = getInitials(name);
    $("friendDetailAvatar").style.background = color;
    $("friendDetailName").textContent = name;
    $("friendDetailHandle").textContent = `@${f.username || "user"}${f.statusNote ? " · " + f.statusNote : ""}`;
    $("friendDetailSem").textContent = activeSem ? activeSem.name : "No active semester";

    document.querySelectorAll("#friendDetailTabs .segmented__btn").forEach((b) => {
      const act = b.dataset.ftab === state.friendDetailTab;
      b.classList.toggle("is-active", act);
      b.setAttribute("aria-selected", String(act));
    });

    const content = $("friendDetailContent");
    const tab = state.friendDetailTab;

    if (tab === "today") {
      const today = new Date();
      const todayStr = toDateInputValue(today);
      const eventsToday = getEventsOnDate(fUid, todayStr);
      const entries = getEffectiveClassesForDate(fUid, todayStr);
      const dues = sortAssessmentsSoonest(
        getAssessmentsFor(fUid, activeSem ? activeSem.id : null)
          .filter((a) => !isDoneStatus(a.status) && a.dueDate === todayStr)
      );

      content.innerHTML = `
        ${eventsToday.length ? `
          <div class="card card--events">
            <h3 class="card__title">Events &amp; Cuti today</h3>
            <div class="stack-list stack-list--tight">
              ${eventsToday.map((ev) => renderEventRowHtml(ev, false, { showDate: true, showCountdown: false, showNotes: false })).join("")}
            </div>
          </div>
        ` : ""}
        <div class="card">
          <h3 class="card__title">Today's classes (${DAY_SHORT[today.getDay()]})</h3>
          <div class="class-strip">
            ${entries.length
              ? renderEffectiveClassStripHtml(entries, subjMap, true, false, todayStr)
              : `<div class="inline-empty">No classes scheduled today.</div>`}
          </div>
        </div>
        <div class="card">
          <h3 class="card__title">Due today</h3>
          <div class="stack-list stack-list--tight">
            ${dues.length
              ? dues.map((a) => renderDueRowHtml(a, subjMap[a.subjectId], { owner: false, showDate: false })).join("")
              : `<div class="inline-empty">Nothing public due today.</div>`}
          </div>
        </div>
      `;
    } else if (tab === "week") {
      const classChanges = getUpcomingOverridesFor(fUid, 7);
      const upcomingEvents = getUpcomingEventsFor(fUid, 7);
      const dues = sortAssessmentsSoonest(
        getAssessmentsFor(fUid, activeSem ? activeSem.id : null)
          .filter((a) => !isDoneStatus(a.status) && (getCountdownInfo(a).isOverdue || getCountdownInfo(a).isWithin7d))
      );
      content.innerHTML = `
        ${classChanges.length ? `
          <div class="card card--class-changes">
            <h3 class="card__title">Class changes (next 7 days)</h3>
            <div class="stack-list stack-list--tight">
              ${classChanges.map((ov) => renderClassChangeRowHtml(ov, subjMap[ov.subjectId], false)).join("")}
            </div>
          </div>
        ` : ""}
        ${upcomingEvents.length ? `
          <div class="card card--events">
            <h3 class="card__title">Events &amp; Cuti (next 7 days)</h3>
            <div class="stack-list stack-list--tight">
              ${upcomingEvents.map((ev) => renderEventRowHtml(ev, false, { showDate: true, showCountdown: true, showNotes: false })).join("")}
            </div>
          </div>
        ` : ""}
        <div class="card">
          <h3 class="card__title">Upcoming 7 days (public)</h3>
          <div class="stack-list stack-list--tight">
            ${dues.length
              ? dues.map((a) => renderDueRowHtml(a, subjMap[a.subjectId], { owner: false, showPreview: false })).join("")
              : `<div class="inline-empty">No public deadlines in the next 7 days.</div>`}
          </div>
        </div>
      `;
    } else if (tab === "timetable") {
      const slots = getTimetableFor(fUid);
      if (!slots.length) {
        content.innerHTML = `<div class="empty-state"><h3>No timetable yet</h3><p>${escapeHtml(name)} hasn't added any recurring classes.</p></div>`;
        return;
      }
      content.innerHTML = DAY_ORDER.map((dayNum) => {
        const daySlots = slots.filter((s) => Number(s.dayOfWeek) === dayNum);
        if (!daySlots.length) return "";
        return `
          <div class="card">
            <h3 class="card__title">${DAY_NAMES[dayNum]}</h3>
            <div class="class-strip">${renderClassStripHtml(daySlots, subjMap, false, false)}</div>
          </div>
        `;
      }).join("");
    } else if (tab === "subjects") {
      const subjects = activeSem ? getSubjectsFor(fUid, activeSem.id) : getSubjectsFor(fUid, null);
      if (!subjects.length) {
        content.innerHTML = `<div class="empty-state"><h3>No subjects yet</h3><p>${escapeHtml(name)} hasn't added active subjects.</p></div>`;
        return;
      }
      content.innerHTML = subjects.map((subj) => {
        const color = subj.color || "#3B49DF";
        const meta = [`${subj.credits || 0} cr`];
        if (subj.section) meta.push(subj.section);
        if (subj.lecturer) meta.push(subj.lecturer);
        const pubDues = sortAssessmentsSoonest(
          getAssessmentsFor(fUid, subj.semesterId).filter((a) => a.subjectId === subj.id)
        );
        return `
          <article class="subject-card">
            <div class="subject-card__stripe" style="background:${escapeHtml(color)}"></div>
            <div class="subject-card__body">
              <div>
                <span class="subject-code-tag" style="background:${escapeHtml(color)}">${escapeHtml(subj.code)}</span>
                <h3 class="subject-card__title">${escapeHtml(subj.name)}</h3>
                <p class="subject-card__meta">${escapeHtml(meta.join(" · "))}</p>
              </div>
              <div class="stack-list stack-list--tight">
                ${pubDues.length
                  ? pubDues.map((a) => renderDueRowHtml(a, subj, { owner: false })).join("")
                  : `<div class="inline-empty">No public dues listed.</div>`}
              </div>
            </div>
          </article>
        `;
      }).join("");
    }
  }

  /* =========================================================
     VIEW 5: MORE (HUB, TIMETABLE, PLANNER)
     ========================================================= */
  function renderMoreHub() {
    const uid = getMyUid();
    if (!uid) return;
    const p = getProfile(uid);
    const name = (p && p.displayName) || "Student";
    $("moreDisplayName").textContent = name;
    $("moreUsername").textContent = `@${(p && p.username) || "student"}`;
    $("moreAvatar").textContent = getInitials(name);
    $("moreAvatar").style.background = (p && p.avatarColor) || pickColorFromUid(uid);

    const noteEl = $("moreStatusNote");
    if (p && p.statusNote) {
      noteEl.textContent = p.statusNote;
      noteEl.classList.remove("hidden");
    } else {
      noteEl.classList.add("hidden");
    }
  }

  function renderTimetableSection() {
    const uid = getMyUid();
    if (!uid) return;
    const slots = getTimetableFor(uid);
    const subjMap = getSubjectMapFor(uid);

    $("ttViewDayBtn").classList.toggle("is-active", state.ttViewMode === "day");
    $("ttViewDayBtn").setAttribute("aria-selected", String(state.ttViewMode === "day"));
    $("ttViewGridBtn").classList.toggle("is-active", state.ttViewMode === "grid");
    $("ttViewGridBtn").setAttribute("aria-selected", String(state.ttViewMode === "grid"));

    const dayStrip = $("ttDayStrip");
    dayStrip.classList.toggle("hidden", state.ttViewMode !== "day");
    dayStrip.innerHTML = DAY_ORDER.map((d) => `
      <button type="button" class="day-pill ${state.ttSelectedDay === d ? "is-active" : ""}" data-tt-day="${d}">
        ${DAY_SHORT[d]}
      </button>
    `).join("");

    const content = $("ttContent");
    if (!slots.length) {
      content.innerHTML = `
        <div class="empty-state">
          <h3>No classes yet</h3>
          <p>Tap <strong>+ Class slot</strong> to add your lectures and labs.</p>
        </div>
      `;
    } else if (state.ttViewMode === "day") {
      const daySlots = slots.filter((s) => Number(s.dayOfWeek) === state.ttSelectedDay);
      content.innerHTML = daySlots.length
        ? `<div class="card"><h3 class="card__title">${DAY_NAMES[state.ttSelectedDay]}</h3><div class="class-strip">${renderClassStripHtml(daySlots, subjMap, state.ttSelectedDay === new Date().getDay(), true)}</div></div>`
        : `<div class="empty-state"><h3>Free ${DAY_NAMES[state.ttSelectedDay]}!</h3><p>No classes scheduled for this day.</p></div>`;
    } else {
      const cols = [1, 2, 3, 4, 5, 6, 0].filter((d) => (d >= 1 && d <= 5) || slots.some((s) => Number(s.dayOfWeek) === d));
      content.innerHTML = `
        <div class="week-grid-scroll">
          <div class="week-grid" style="grid-template-columns: repeat(${cols.length}, minmax(128px, 1fr));">
            ${cols.map((d) => {
              const dSlots = slots.filter((s) => Number(s.dayOfWeek) === d);
              return `
                <div class="week-grid__col">
                  <div class="week-grid__head">${DAY_SHORT[d]}</div>
                  ${dSlots.length
                    ? dSlots.map((s) => {
                        const subj = subjMap[s.subjectId];
                        const color = (subj && subj.color) || "#3B49DF";
                        return `
                          <button type="button" class="week-slot-card" style="border-left-color:${escapeHtml(color)}" data-edit-slot="${escapeHtml(s.id)}">
                            <strong>${escapeHtml(subj ? subj.code : normalizeClassType(s.type))}</strong>
                            <span>${escapeHtml(s.startTime)}–${escapeHtml(s.endTime)}</span>
                            <span>${escapeHtml([normalizeClassType(s.type), s.room].filter(Boolean).join(" · "))}</span>
                          </button>
                        `;
                      }).join("")
                    : `<span class="field-hint">—</span>`}
                </div>
              `;
            }).join("")}
          </div>
        </div>
      `;
    }

    // Upcoming class changes list below timetable
    const changesEl = $("ttChangesSection");
    const upcoming = getUpcomingOverridesFor(uid, null);
    if (!upcoming.length) {
      changesEl.innerHTML = `
        <div class="card">
          <h3 class="card__title">Upcoming class changes</h3>
          <div class="inline-empty">No upcoming cancellations, online swaps, or moved classes. Tap <strong>+ Change</strong> to log one.</div>
        </div>
      `;
    } else {
      changesEl.innerHTML = `
        <div class="card card--class-changes">
          <div class="card__header">
            <h3 class="card__title">Upcoming class changes</h3>
            <span class="badge badge--soon">${upcoming.length}</span>
          </div>
          <div class="stack-list stack-list--tight">
            ${upcoming.map((ov) => renderClassChangeRowHtml(ov, subjMap[ov.subjectId], true)).join("")}
          </div>
        </div>
      `;
    }
  }

  function renderPlannerSection() {
    const plans = state.myPlans.slice().sort((a, b) => {
      const order = { Core: 0, Elective: 1, Backup: 2 };
      const pa = order[a.priority] ?? 9;
      const pb = order[b.priority] ?? 9;
      if (pa !== pb) return pa - pb;
      return String(a.code || "").localeCompare(String(b.code || ""));
    });

    const coreCredits = plans
      .filter((p) => p.priority !== "Backup")
      .reduce((sum, p) => sum + (parseFloat(p.credits) || 0), 0);
    const backupCount = plans.filter((p) => p.priority === "Backup").length;
    $("plannerTotalCredits").textContent = backupCount
      ? `${coreCredits} credits (+${backupCount} backup)`
      : `${coreCredits} credits`;

    $("plannerEmptyState").classList.toggle("hidden", plans.length > 0);
    if (!plans.length) {
      $("plannerList").innerHTML = "";
      return;
    }

    $("plannerList").innerHTML = plans.map((p) => `
      <div class="planner-card">
        <div class="planner-card__top">
          <div>
            <span class="planner-card__code">${escapeHtml(p.code)}</span>
            <h3 class="planner-card__name">${escapeHtml(p.name)}</h3>
          </div>
          <div class="due-row__chips">
            <span class="badge ${p.priority === "Core" ? "badge--week" : p.priority === "Backup" ? "badge--later" : "badge--done"}">${escapeHtml(p.priority || "Core")}</span>
            ${p.isPrivate ? `<span class="badge badge--private">${LOCK_SVG}</span>` : ""}
          </div>
        </div>
        <div class="planner-card__grid">
          <span><strong>${escapeHtml(p.credits || 0)}</strong> credits</span>
          ${p.section ? `<span>Pref: <strong>${escapeHtml(p.section)}</strong></span>` : ""}
          ${p.backup ? `<span>Backup: <strong>${escapeHtml(p.backup)}</strong></span>` : ""}
          ${p.prereq ? `<span>Prereq: ${escapeHtml(p.prereq)}</span>` : ""}
        </div>
        ${p.notes ? `<p class="field-hint">${escapeHtml(p.notes)}</p>` : ""}
        <div class="planner-card__actions">
          <button type="button" class="btn btn--primary btn--xs" data-copy-code="${escapeHtml(p.code)}">Copy code</button>
          <button type="button" class="btn btn--secondary btn--xs" data-edit-plan="${escapeHtml(p.id)}">Edit</button>
        </div>
      </div>
    `).join("");
  }

  /* =========================================================
     MODALS & CRUD
     ========================================================= */
  function openModal(modalId) {
    closeModal();
    state.activeModalId = modalId;
    $("modalBackdrop").classList.remove("hidden");
    $("modalBackdrop").setAttribute("aria-hidden", "false");
    $(modalId).classList.remove("hidden");
    document.body.style.overflow = "hidden";
  }

  function closeModal() {
    document.querySelectorAll("#modalBackdrop .sheet").forEach((s) => s.classList.add("hidden"));
    $("modalBackdrop").classList.add("hidden");
    $("modalBackdrop").setAttribute("aria-hidden", "true");
    document.body.style.overflow = "";
    state.activeModalId = null;
    clearArmedSemDelete();
    resetTwoTap($("subjDeleteBtn"));
    resetTwoTap($("assessDeleteBtn"));
    resetTwoTap($("eventDeleteBtn"));
    resetTwoTap($("ttDeleteBtn"));
    resetTwoTap($("ccDeleteBtn"));
    resetTwoTap($("planDeleteBtn"));
  }

  /* --- Semesters --- */
  function openSemesterModal() {
    clearArmedSemDelete();
    resetSemesterForm();
    renderSemesterModalList();
    openModal("semesterModal");
  }

  function resetSemesterForm() {
    $("semEditId").value = "";
    $("semNameInput").value = "";
    $("semStartInput").value = "";
    $("semEndInput").value = "";
    $("semActiveToggle").checked = true;
    $("semSubmitBtn").textContent = "Save semester";
    $("semCancelEditBtn").classList.add("hidden");
  }

  function renderSemesterModalList() {
    const sems = getSemestersFor(getMyUid());
    const el = $("semesterList");
    if (!sems.length) {
      el.innerHTML = `<div class="inline-empty">No semesters added yet.</div>`;
      return;
    }
    el.innerHTML = sems.map((s) => {
      const armed = armedSemDeleteId === s.id;
      return `
        <div class="sem-row">
          <div class="sem-row__info">
            <strong>${escapeHtml(s.name)} ${s.isActive ? `<span class="badge badge--done">Active</span>` : s.archived ? `<span class="badge badge--later">Archived</span>` : ""}</strong>
            <small>${escapeHtml([s.startDate, s.endDate].filter(Boolean).join(" → ") || "No date range")}</small>
          </div>
          <div class="sem-row__actions">
            ${!s.isActive && !s.archived ? `<button type="button" class="btn btn--secondary btn--xs" data-sem-activate="${escapeHtml(s.id)}">Set active</button>` : ""}
            <button type="button" class="btn btn--secondary btn--xs" data-sem-edit="${escapeHtml(s.id)}">Edit</button>
            <button type="button" class="btn btn--secondary btn--xs" data-sem-archive="${escapeHtml(s.id)}">${s.archived ? "Unarchive" : "Archive"}</button>
            <button type="button" class="btn ${armed ? "btn--danger-solid" : "btn--danger-soft"} btn--xs" data-sem-delete="${escapeHtml(s.id)}">${armed ? "Tap again to delete" : "Delete"}</button>
          </div>
        </div>
      `;
    }).join("");
  }

  async function saveSemester(e) {
    e.preventDefault();
    const uid = getMyUid();
    if (!uid) return;
    const editId = $("semEditId").value;
    const name = $("semNameInput").value.trim();
    if (!name) return;
    const makeActive = $("semActiveToggle").checked;

    const data = {
      ownerUid: uid,
      name,
      startDate: $("semStartInput").value || "",
      endDate: $("semEndInput").value || "",
      isActive: makeActive,
      archived: false,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    };

    try {
      const batch = db.batch();
      const targetRef = editId ? db.collection("semesters").doc(editId) : db.collection("semesters").doc();
      if (makeActive) {
        state.mySemesters.forEach((s) => {
          if (s.id !== targetRef.id && s.isActive && s.ownerUid === uid) {
            batch.update(db.collection("semesters").doc(s.id), { isActive: false });
          }
        });
      }
      if (editId) {
        batch.update(targetRef, data);
      } else {
        data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
        batch.set(targetRef, data);
      }
      await batch.commit();
      state.selectedSemesterId = targetRef.id;
      await syncProfileActiveSemester();
      resetSemesterForm();
      toast(editId ? "Semester updated" : "Semester added", "success");
    } catch (err) {
      toast("Couldn't save semester: " + (err.message || err), "error");
    }
  }

  async function setActiveSemester(semId) {
    const uid = getMyUid();
    if (!uid) return;
    try {
      const batch = db.batch();
      state.mySemesters.forEach((s) => {
        if (s.ownerUid === uid) {
          batch.update(db.collection("semesters").doc(s.id), {
            isActive: s.id === semId,
            ...(s.id === semId ? { archived: false } : {})
          });
        }
      });
      await batch.commit();
      state.selectedSemesterId = semId;
      await syncProfileActiveSemester();
      toast("Active semester updated", "success");
    } catch (err) {
      toast("Couldn't switch semester: " + (err.message || err), "error");
    }
  }

  async function toggleArchiveSemester(semId) {
    const sem = state.mySemesters.find((s) => s.id === semId);
    if (!sem) return;
    try {
      const nextArch = !sem.archived;
      await db.collection("semesters").doc(semId).update({
        archived: nextArch,
        isActive: nextArch ? false : sem.isActive
      });
      await syncProfileActiveSemester();
      toast(nextArch ? "Semester archived" : "Semester restored", "success");
    } catch (err) {
      toast("Couldn't update semester: " + (err.message || err), "error");
    }
  }

  async function deleteSemester(semId) {
    const uid = getMyUid();
    if (!uid) return;
    try {
      const refs = [db.collection("semesters").doc(semId)];
      const removedSubjIds = new Set();
      const removedSlotIds = new Set();

      state.mySubjects
        .filter((s) => s.ownerUid === uid && s.semesterId === semId)
        .forEach((s) => {
          removedSubjIds.add(s.id);
          refs.push(db.collection("subjects").doc(s.id));
        });

      state.myTimetable
        .filter((t) => t.ownerUid === uid && (t.semesterId === semId || removedSubjIds.has(t.subjectId)))
        .forEach((t) => {
          removedSlotIds.add(t.id);
          refs.push(db.collection("timetableSlots").doc(t.id));
        });

      state.myAssessments
        .filter((a) => a.ownerUid === uid && (a.semesterId === semId || removedSubjIds.has(a.subjectId)))
        .forEach((a) => {
          refs.push(db.collection("assessments").doc(a.id));
        });

      state.myClassOverrides
        .filter((o) => o.ownerUid === uid && (o.semesterId === semId || removedSubjIds.has(o.subjectId) || removedSlotIds.has(o.slotId)))
        .forEach((o) => {
          refs.push(db.collection("classOverrides").doc(o.id));
        });

      await commitDeletesInChunks(refs);
      clearArmedSemDelete();
      removedSubjIds.forEach((id) => state.expandedSubjectIds.delete(id));
      if (state.selectedSemesterId === semId) state.selectedSemesterId = "";
      if ($("semEditId").value === semId) resetSemesterForm();
      await syncProfileActiveSemester();
      toast("Semester deleted", "success");
    } catch (err) {
      toast("Couldn't delete semester: " + (err.message || err), "error");
    }
  }

  /* --- Subjects --- */
  function renderColorSwatches(selectedColor) {
    const wrap = $("subjColorSwatches");
    wrap.innerHTML = SUBJECT_COLORS.map((c) => `
      <button type="button" class="color-swatch ${c.toLowerCase() === String(selectedColor).toLowerCase() ? "is-selected" : ""}"
        style="background:${c}" data-swatch="${c}" role="radio" aria-checked="${c.toLowerCase() === String(selectedColor).toLowerCase()}" aria-label="Color ${c}"></button>
    `).join("");
    $("subjColorInput").value = selectedColor;
  }

  function addSubjectLinkRow(label = "", url = "") {
    const row = document.createElement("div");
    row.className = "dynamic-row";
    row.innerHTML = `
      <input type="text" class="link-label-inp" placeholder="Label (e.g. LMS)" value="${escapeHtml(label)}" maxlength="30" style="flex:0 0 110px;" />
      <input type="url" class="link-url-inp" placeholder="https://..." value="${escapeHtml(url)}" />
      <button type="button" class="icon-btn icon-btn--ghost remove-row-btn" aria-label="Remove link">✕</button>
    `;
    row.querySelector(".remove-row-btn").addEventListener("click", () => row.remove());
    $("subjLinksContainer").appendChild(row);
  }

  function openSubjectModal(subjId = null) {
    const sems = getSemestersFor(getMyUid());
    if (!sems.length) {
      toast("Create a semester first", "error");
      openSemesterModal();
      return;
    }

    $("subjSemesterSelect").innerHTML = sems.map((s) =>
      `<option value="${escapeHtml(s.id)}">${escapeHtml(s.name)}</option>`
    ).join("");
    $("subjLinksContainer").innerHTML = "";
    resetTwoTap($("subjDeleteBtn"));

    if (subjId) {
      const subj = state.mySubjects.find((s) => s.id === subjId);
      if (!subj) return;
      $("subjectModalTitle").textContent = "Edit Subject";
      $("subjEditId").value = subj.id;
      $("subjSemesterSelect").value = subj.semesterId;
      $("subjCodeInput").value = subj.code || "";
      $("subjCreditsInput").value = subj.credits != null ? subj.credits : 3;
      $("subjNameInput").value = subj.name || "";
      $("subjLecturerInput").value = subj.lecturer || "";
      $("subjSectionInput").value = subj.section || "";
      renderColorSwatches(subj.color || SUBJECT_COLORS[0]);
      (Array.isArray(subj.links) ? subj.links : []).forEach((l) => addSubjectLinkRow(l.label, l.url));
      $("subjDeleteBtn").classList.remove("hidden");
    } else {
      $("subjectModalTitle").textContent = "Add Subject";
      $("subjEditId").value = "";
      $("subjSemesterSelect").value = state.selectedSemesterId || sems[0].id;
      $("subjCodeInput").value = "";
      $("subjCreditsInput").value = 3;
      $("subjNameInput").value = "";
      $("subjLecturerInput").value = "";
      $("subjSectionInput").value = "";
      const nextColor = SUBJECT_COLORS[state.mySubjects.length % SUBJECT_COLORS.length];
      renderColorSwatches(nextColor);
      $("subjDeleteBtn").classList.add("hidden");
    }

    openModal("subjectModal");
  }

  async function saveSubject(e) {
    e.preventDefault();
    const uid = getMyUid();
    if (!uid) return;
    const editId = $("subjEditId").value;
    const links = [];
    $("subjLinksContainer").querySelectorAll(".dynamic-row").forEach((row) => {
      const label = row.querySelector(".link-label-inp").value.trim();
      const rawUrl = row.querySelector(".link-url-inp").value.trim();
      const url = safeUrl(rawUrl);
      if (url) links.push({ label: label || "Link", url });
    });

    const data = {
      ownerUid: uid,
      semesterId: $("subjSemesterSelect").value,
      code: $("subjCodeInput").value.trim().toUpperCase(),
      name: $("subjNameInput").value.trim(),
      credits: parseFloat($("subjCreditsInput").value) || 0,
      color: $("subjColorInput").value || SUBJECT_COLORS[0],
      lecturer: $("subjLecturerInput").value.trim(),
      section: $("subjSectionInput").value.trim(),
      links,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    };

    try {
      if (editId) {
        await db.collection("subjects").doc(editId).update(data);
        toast("Subject updated", "success");
      } else {
        data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
        await db.collection("subjects").add(data);
        toast("Subject added", "success");
      }
      state.selectedSemesterId = data.semesterId;
      closeModal();
    } catch (err) {
      toast("Couldn't save subject: " + (err.message || err), "error");
    }
  }

  async function deleteSubject(subjId) {
    const uid = getMyUid();
    if (!uid) return;
    try {
      const refs = [db.collection("subjects").doc(subjId)];
      const removedSlotIds = new Set();

      state.myAssessments
        .filter((a) => a.ownerUid === uid && a.subjectId === subjId)
        .forEach((a) => {
          refs.push(db.collection("assessments").doc(a.id));
        });

      state.myTimetable
        .filter((t) => t.ownerUid === uid && t.subjectId === subjId)
        .forEach((t) => {
          removedSlotIds.add(t.id);
          refs.push(db.collection("timetableSlots").doc(t.id));
        });

      state.myClassOverrides
        .filter((o) => o.ownerUid === uid && (o.subjectId === subjId || removedSlotIds.has(o.slotId)))
        .forEach((o) => {
          refs.push(db.collection("classOverrides").doc(o.id));
        });

      await commitDeletesInChunks(refs);
      state.expandedSubjectIds.delete(subjId);
      toast("Subject deleted", "success");
      closeModal();
    } catch (err) {
      toast("Couldn't delete subject: " + (err.message || err), "error");
    }
  }

  /* --- Assessments --- */
  function openAssessmentModal(opts = {}) {
    const uid = getMyUid();
    const subjects = getSubjectsFor(uid, null);
    if (!subjects.length) {
      toast("Add a subject first", "error");
      openSubjectModal();
      return;
    }

    const semMap = {};
    state.mySemesters.forEach((s) => { semMap[s.id] = s.name; });
    $("assessSubjectSelect").innerHTML = subjects.map((s) =>
      `<option value="${escapeHtml(s.id)}">${escapeHtml(s.code)} — ${escapeHtml(s.name)}${semMap[s.semesterId] ? " (" + escapeHtml(semMap[s.semesterId]) + ")" : ""}</option>`
    ).join("");
    resetTwoTap($("assessDeleteBtn"));

    if (opts.editId) {
      const a = state.myAssessments.find((x) => x.id === opts.editId);
      if (!a) return;
      $("assessModalTitle").textContent = "Edit Assessment";
      $("assessEditId").value = a.id;
      $("assessSubjectSelect").value = a.subjectId;
      $("assessTypeSelect").value = normalizeAssessType(a.type);
      $("assessModeSelect").value = a.mode || "Individual";
      $("assessTitleInput").value = a.title || "";
      $("assessDueDateInput").value = a.dueDate || toDateInputValue(new Date());
      $("assessDueTimeInput").value = a.dueTime || "23:59";
      $("assessStatusSelect").value = a.status || "Not started";
      $("assessNotesInput").value = a.notes || "";
      $("assessPrivateToggle").checked = !!a.isPrivate;
      $("assessDeleteBtn").classList.remove("hidden");
    } else {
      $("assessModalTitle").textContent = "Add Assessment";
      $("assessEditId").value = "";
      const defaultSubj = opts.subjectId || (getSubjectsFor(uid, state.selectedSemesterId)[0] || subjects[0]).id;
      $("assessSubjectSelect").value = defaultSubj;
      $("assessTypeSelect").value = "Assignment";
      $("assessModeSelect").value = "Individual";
      $("assessTitleInput").value = "";
      $("assessDueDateInput").value = opts.dueDate || toDateInputValue(addDays(new Date(), 3));
      $("assessDueTimeInput").value = "23:59";
      $("assessStatusSelect").value = "Not started";
      $("assessNotesInput").value = "";
      $("assessPrivateToggle").checked = false;
      $("assessDeleteBtn").classList.add("hidden");
    }

    openModal("assessmentModal");
  }

  async function saveAssessment(e) {
    e.preventDefault();
    const uid = getMyUid();
    if (!uid) return;

    const editId = $("assessEditId").value;
    const subjId = $("assessSubjectSelect").value;
    const subj = state.mySubjects.find((s) => s.id === subjId);

    const data = {
      ownerUid: uid,
      semesterId: subj ? subj.semesterId : state.selectedSemesterId,
      subjectId: subjId,
      type: normalizeAssessType($("assessTypeSelect").value),
      mode: $("assessModeSelect").value,
      title: $("assessTitleInput").value.trim(),
      dueDate: $("assessDueDateInput").value,
      dueTime: $("assessDueTimeInput").value || "23:59",
      status: $("assessStatusSelect").value,
      notes: $("assessNotesInput").value.trim(),
      isPrivate: !!$("assessPrivateToggle").checked,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    };

    try {
      if (editId) {
        await db.collection("assessments").doc(editId).update(data);
        toast("Assessment updated", "success");
      } else {
        data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
        await db.collection("assessments").add(data);
        toast("Assessment added", "success");
      }
      if (subjId) state.expandedSubjectIds.add(subjId);
      closeModal();
    } catch (err) {
      toast("Couldn't save assessment: " + (err.message || err), "error");
    }
  }

  async function deleteAssessment(id) {
    try {
      await db.collection("assessments").doc(id).delete();
      toast("Assessment deleted", "success");
      closeModal();
    } catch (err) {
      toast("Couldn't delete assessment: " + (err.message || err), "error");
    }
  }

  async function toggleAssessmentDone(id) {
    const a = state.myAssessments.find((x) => x.id === id);
    if (!a || a.ownerUid !== getMyUid()) return;
    const nextStatus = isDoneStatus(a.status) ? "Not started" : "Submitted / Done";
    try {
      await db.collection("assessments").doc(id).update({
        status: nextStatus,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      });
      toast(nextStatus === "Submitted / Done" ? "Marked done!" : "Moved back to open", "success");
    } catch (err) {
      toast("Couldn't update status", "error");
    }
  }

  /* --- Events / Reminders --- */
  function updateEventTimeVisibility() {
    const isAllDay = !!$("eventAllDayToggle").checked;
    $("eventTimeWrap").classList.toggle("hidden", isAllDay);
  }

  function openEventModal(opts = {}) {
    resetTwoTap($("eventDeleteBtn"));
    eventAllDayTouched = false;

    if (opts.editId) {
      const ev = state.myEvents.find((x) => x.id === opts.editId);
      if (!ev) return;
      eventAllDayTouched = true;
      $("eventModalTitle").textContent = "Edit Event / Reminder";
      $("eventEditId").value = ev.id;
      $("eventCategorySelect").value = normalizeEventCategory(ev.category);
      $("eventTitleInput").value = ev.title || "";
      $("eventStartDateInput").value = ev.startDate || toDateInputValue(new Date());
      $("eventEndDateInput").value = ev.endDate && ev.endDate !== ev.startDate ? ev.endDate : "";
      $("eventEndDateInput").min = $("eventStartDateInput").value || "";
      $("eventAllDayToggle").checked = !!ev.allDay;
      $("eventStartTimeInput").value = ev.startTime || "";
      $("eventEndTimeInput").value = ev.endTime || "";
      $("eventLocationInput").value = ev.location || "";
      $("eventNotesInput").value = ev.notes || "";
      $("eventPrivateToggle").checked = !!ev.isPrivate;
      $("eventDeleteBtn").classList.remove("hidden");
    } else {
      const startDate = opts.date || toDateInputValue(new Date());
      $("eventModalTitle").textContent = "Add Event / Reminder";
      $("eventEditId").value = "";
      $("eventCategorySelect").value = opts.category || "Registration / Admin";
      $("eventTitleInput").value = "";
      $("eventStartDateInput").value = startDate;
      $("eventEndDateInput").value = "";
      $("eventEndDateInput").min = startDate;
      $("eventAllDayToggle").checked = (opts.category === "Cuti / Break");
      $("eventStartTimeInput").value = "";
      $("eventEndTimeInput").value = "";
      $("eventLocationInput").value = "";
      $("eventNotesInput").value = "";
      $("eventPrivateToggle").checked = false;
      $("eventDeleteBtn").classList.add("hidden");
    }

    updateEventTimeVisibility();
    openModal("eventModal");
  }

  async function saveEvent(e) {
    e.preventDefault();
    const uid = getMyUid();
    if (!uid) return;

    const editId = $("eventEditId").value;
    const title = $("eventTitleInput").value.trim();
    const startDate = $("eventStartDateInput").value;
    const rawEndDate = $("eventEndDateInput").value;
    const endDate = rawEndDate && rawEndDate !== startDate ? rawEndDate : "";
    const allDay = !!$("eventAllDayToggle").checked;
    const startTime = allDay ? "" : ($("eventStartTimeInput").value || "");
    const endTime = allDay ? "" : ($("eventEndTimeInput").value || "");

    if (!title || !startDate) {
      toast("Please enter a title and start date", "error");
      return;
    }
    if (endDate && endDate < startDate) {
      toast("End date must be on or after start date", "error");
      return;
    }
    if (!allDay && !endDate && startTime && endTime && timeToMinutes(endTime) <= timeToMinutes(startTime)) {
      toast("End time must be after start time", "error");
      return;
    }

    const data = {
      ownerUid: uid,
      category: normalizeEventCategory($("eventCategorySelect").value),
      title,
      startDate,
      endDate,
      allDay,
      startTime,
      endTime,
      location: $("eventLocationInput").value.trim(),
      notes: $("eventNotesInput").value.trim(),
      isPrivate: !!$("eventPrivateToggle").checked,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    };

    try {
      if (editId) {
        await db.collection("events").doc(editId).update(data);
        toast("Event updated", "success");
      } else {
        data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
        await db.collection("events").add(data);
        toast("Event saved", "success");
      }
      closeModal();
    } catch (err) {
      toast("Couldn't save event: " + (err.message || err), "error");
    }
  }

  async function deleteEvent(id) {
    try {
      await db.collection("events").doc(id).delete();
      toast("Event deleted", "success");
      closeModal();
    } catch (err) {
      toast("Couldn't delete event: " + (err.message || err), "error");
    }
  }

  /* --- Timetable Slots --- */
  function openTimetableModal(slotId = null, contextDate = "") {
    const uid = getMyUid();
    const subjects = getSubjectsFor(uid, null);
    if (!subjects.length) {
      toast("Add a subject first", "error");
      openSubjectModal();
      return;
    }

    state.ttContextDate = contextDate || "";

    $("ttSubjectSelect").innerHTML = subjects.map((s) =>
      `<option value="${escapeHtml(s.id)}">${escapeHtml(s.code)} — ${escapeHtml(s.name)}</option>`
    ).join("");
    resetTwoTap($("ttDeleteBtn"));

    if (slotId) {
      const slot = state.myTimetable.find((s) => s.id === slotId);
      if (!slot) return;
      $("ttModalTitle").textContent = "Edit Class Slot";
      $("ttEditId").value = slot.id;
      $("ttSubjectSelect").value = slot.subjectId;
      $("ttTypeSelect").value = normalizeClassType(slot.type);
      $("ttDaySelect").value = String(slot.dayOfWeek);
      $("ttStartInput").value = slot.startTime || "08:00";
      $("ttEndInput").value = slot.endTime || "10:00";
      $("ttRoomInput").value = slot.room || "";
      $("ttLecturerInput").value = slot.lecturer || "";
      $("ttChangeOneDateBtn").classList.remove("hidden");
      $("ttDeleteBtn").classList.remove("hidden");
    } else {
      $("ttModalTitle").textContent = "Add Class Slot";
      $("ttEditId").value = "";
      $("ttSubjectSelect").value = subjects[0].id;
      $("ttTypeSelect").value = "Lecture";
      $("ttDaySelect").value = String(state.ttSelectedDay);
      $("ttStartInput").value = "08:00";
      $("ttEndInput").value = "10:00";
      $("ttRoomInput").value = "";
      $("ttLecturerInput").value = "";
      $("ttChangeOneDateBtn").classList.add("hidden");
      $("ttDeleteBtn").classList.add("hidden");
    }
    openModal("timetableModal");
  }

  async function saveTimetableSlot(e) {
    e.preventDefault();
    const uid = getMyUid();
    if (!uid) return;
    const startTime = $("ttStartInput").value;
    const endTime = $("ttEndInput").value;
    if (timeToMinutes(endTime) <= timeToMinutes(startTime)) {
      toast("End time must be after start time", "error");
      return;
    }

    const editId = $("ttEditId").value;
    const subjId = $("ttSubjectSelect").value;
    const subj = state.mySubjects.find((s) => s.id === subjId);
    const data = {
      ownerUid: uid,
      semesterId: subj ? subj.semesterId : state.selectedSemesterId,
      subjectId: subjId,
      type: normalizeClassType($("ttTypeSelect").value),
      dayOfWeek: parseInt($("ttDaySelect").value, 10),
      startTime,
      endTime,
      room: $("ttRoomInput").value.trim(),
      lecturer: $("ttLecturerInput").value.trim(),
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    };

    try {
      if (editId) {
        await db.collection("timetableSlots").doc(editId).update(data);
        toast("Class updated", "success");
      } else {
        data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
        await db.collection("timetableSlots").add(data);
        toast("Class added", "success");
      }
      state.ttSelectedDay = data.dayOfWeek;
      closeModal();
    } catch (err) {
      toast("Couldn't save class slot: " + (err.message || err), "error");
    }
  }

  async function deleteTimetableSlot(id) {
    const uid = getMyUid();
    if (!uid) return;
    try {
      const refs = [db.collection("timetableSlots").doc(id)];
      state.myClassOverrides
        .filter((o) => o.ownerUid === uid && o.slotId === id)
        .forEach((o) => refs.push(db.collection("classOverrides").doc(o.id)));
      await commitDeletesInChunks(refs);
      toast("Class deleted", "success");
      closeModal();
    } catch (err) {
      toast("Couldn't delete class: " + (err.message || err), "error");
    }
  }

  /* --- Class Changes (Cancelled / Online / Rescheduled) --- */
  function getSortedSlotsForSelect() {
    const orderIdx = (d) => {
      const i = DAY_ORDER.indexOf(Number(d));
      return i === -1 ? 99 : i;
    };
    return state.myTimetable.slice().sort((a, b) => {
      const da = orderIdx(a.dayOfWeek);
      const dbIdx = orderIdx(b.dayOfWeek);
      if (da !== dbIdx) return da - dbIdx;
      return timeToMinutes(a.startTime) - timeToMinutes(b.startTime);
    });
  }

  function updateClassChangeFields() {
    const action = $("ccActionSelect").value;
    const isResched = action === "rescheduled";
    const isOnline = action === "online";

    $("ccNewDateWrap").classList.toggle("hidden", !isResched);
    $("ccNewDateInput").required = isResched;
    $("ccTimeRoomWrap").classList.toggle("hidden", !(isResched || isOnline));

    if (isOnline) {
      $("ccNewRoomInput").placeholder = "e.g. Google Meet, MS Teams, Zoom";
    } else if (isResched) {
      $("ccNewRoomInput").placeholder = "e.g. BK 4, Lab 2 (or leave as same)";
    }
  }

  function openClassChangeModal(opts = {}) {
    const uid = getMyUid();
    const slots = getSortedSlotsForSelect();
    if (!slots.length) {
      toast("Add a class slot in Timetable first", "error");
      openTimetableModal();
      return;
    }

    const subjMap = getSubjectMapFor(uid);
    $("ccSlotSelect").innerHTML = slots.map((s) => {
      const subj = subjMap[s.subjectId];
      const code = subj ? subj.code : "CLASS";
      const label = `${DAY_SHORT[Number(s.dayOfWeek)]} · ${code} ${normalizeClassType(s.type)} · ${s.startTime}–${s.endTime}`;
      return `<option value="${escapeHtml(s.id)}">${escapeHtml(label)}</option>`;
    }).join("");
    resetTwoTap($("ccDeleteBtn"));

    if (opts.editId) {
      const ov = state.myClassOverrides.find((x) => x.id === opts.editId);
      if (!ov) return;
      ccDateLocked = true;
      $("ccModalTitle").textContent = "Edit Class Change";
      $("ccEditId").value = ov.id;
      if (slots.some((s) => s.id === ov.slotId)) {
        $("ccSlotSelect").value = ov.slotId;
      }
      $("ccOriginalDateInput").value = ov.originalDate || toDateInputValue(new Date());
      $("ccActionSelect").value = ov.action || "cancelled";
      $("ccNewDateInput").value = ov.newDate || ov.originalDate || "";
      $("ccNewStartInput").value = ov.newStartTime || ov.originalStartTime || "";
      $("ccNewEndInput").value = ov.newEndTime || ov.originalEndTime || "";
      $("ccNewRoomInput").value = ov.newRoom || "";
      $("ccNoteInput").value = ov.note || "";
      $("ccDeleteBtn").classList.remove("hidden");
    } else {
      ccDateLocked = !!opts.date;
      $("ccModalTitle").textContent = "Class Change";
      $("ccEditId").value = "";

      let chosenSlot = null;
      if (opts.slotId) {
        chosenSlot = slots.find((s) => s.id === opts.slotId) || null;
      }
      if (!chosenSlot && opts.date) {
        const dObj = parseDateOnly(opts.date);
        if (dObj) {
          chosenSlot = slots.find((s) => Number(s.dayOfWeek) === dObj.getDay()) || null;
        }
      }
      if (!chosenSlot) chosenSlot = slots[0];

      $("ccSlotSelect").value = chosenSlot.id;
      const origDate = opts.date || getNextDateForWeekday(chosenSlot.dayOfWeek);
      $("ccOriginalDateInput").value = origDate;
      $("ccActionSelect").value = opts.action || "cancelled";
      $("ccNewDateInput").value = origDate;
      $("ccNewStartInput").value = chosenSlot.startTime || "08:00";
      $("ccNewEndInput").value = chosenSlot.endTime || "10:00";
      $("ccNewRoomInput").value = "";
      $("ccNoteInput").value = "";
      $("ccDeleteBtn").classList.add("hidden");
    }

    updateClassChangeFields();
    openModal("classChangeModal");
  }

  async function saveClassChange(e) {
    e.preventDefault();
    const uid = getMyUid();
    if (!uid) return;

    const editId = $("ccEditId").value;
    const slotId = $("ccSlotSelect").value;
    const slot = state.myTimetable.find((s) => s.id === slotId);
    if (!slot) {
      toast("Select a valid class", "error");
      return;
    }

    const originalDate = $("ccOriginalDateInput").value;
    const action = $("ccActionSelect").value;
    if (!originalDate) {
      toast("Please choose the original class date", "error");
      return;
    }

    let newDate = "";
    let newStartTime = "";
    let newEndTime = "";
    let newRoom = "";

    if (action === "rescheduled") {
      newDate = $("ccNewDateInput").value || originalDate;
      newStartTime = $("ccNewStartInput").value || slot.startTime;
      newEndTime = $("ccNewEndInput").value || slot.endTime;
      if (timeToMinutes(newEndTime) <= timeToMinutes(newStartTime)) {
        toast("End time must be after start time", "error");
        return;
      }
      newRoom = $("ccNewRoomInput").value.trim();
    } else if (action === "online") {
      newStartTime = $("ccNewStartInput").value || slot.startTime;
      newEndTime = $("ccNewEndInput").value || slot.endTime;
      if (timeToMinutes(newEndTime) <= timeToMinutes(newStartTime)) {
        toast("End time must be after start time", "error");
        return;
      }
      newRoom = $("ccNewRoomInput").value.trim();
    }

    const data = {
      ownerUid: uid,
      semesterId: slot.semesterId || state.selectedSemesterId || "",
      subjectId: slot.subjectId || "",
      slotId: slot.id,
      classType: normalizeClassType(slot.type),
      originalDate,
      originalStartTime: slot.startTime || "",
      originalEndTime: slot.endTime || "",
      action,
      newDate,
      newStartTime,
      newEndTime,
      newRoom,
      note: $("ccNoteInput").value.trim(),
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    };

    try {
      const existingDup = !editId
        ? state.myClassOverrides.find((o) => o.ownerUid === uid && o.slotId === slotId && o.originalDate === originalDate)
        : null;
      const targetId = editId || (existingDup && existingDup.id) || "";

      if (targetId) {
        await db.collection("classOverrides").doc(targetId).update(data);
        toast("Class change updated", "success");
      } else {
        data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
        await db.collection("classOverrides").add(data);
        toast("Class change saved", "success");
      }
      closeModal();
    } catch (err) {
      toast("Couldn't save class change: " + (err.message || err), "error");
    }
  }

  async function deleteClassChange(id) {
    try {
      await db.collection("classOverrides").doc(id).delete();
      toast("Class change removed", "success");
      closeModal();
    } catch (err) {
      toast("Couldn't delete class change: " + (err.message || err), "error");
    }
  }

  /* --- Next-Sem Planner --- */
  function openPlannerModal(planId = null) {
    resetTwoTap($("planDeleteBtn"));
    if (planId) {
      const p = state.myPlans.find((x) => x.id === planId);
      if (!p) return;
      $("plannerModalTitle").textContent = "Edit Planned Course";
      $("planEditId").value = p.id;
      $("planCodeInput").value = p.code || "";
      $("planCreditsInput").value = p.credits != null ? p.credits : 3;
      $("planNameInput").value = p.name || "";
      $("planSectionInput").value = p.section || "";
      $("planBackupInput").value = p.backup || "";
      $("planPrereqInput").value = p.prereq || "";
      $("planPrioritySelect").value = p.priority || "Core";
      $("planNotesInput").value = p.notes || "";
      $("planPrivateToggle").checked = !!p.isPrivate;
      $("planDeleteBtn").classList.remove("hidden");
    } else {
      $("plannerModalTitle").textContent = "Plan Next-Sem Course";
      $("planEditId").value = "";
      $("planCodeInput").value = "";
      $("planCreditsInput").value = 3;
      $("planNameInput").value = "";
      $("planSectionInput").value = "";
      $("planBackupInput").value = "";
      $("planPrereqInput").value = "";
      $("planPrioritySelect").value = "Core";
      $("planNotesInput").value = "";
      $("planPrivateToggle").checked = false;
      $("planDeleteBtn").classList.add("hidden");
    }
    openModal("plannerModal");
  }

  async function savePlannedCourse(e) {
    e.preventDefault();
    const uid = getMyUid();
    if (!uid) return;
    const editId = $("planEditId").value;
    const data = {
      ownerUid: uid,
      code: $("planCodeInput").value.trim().toUpperCase(),
      credits: parseFloat($("planCreditsInput").value) || 0,
      name: $("planNameInput").value.trim(),
      section: $("planSectionInput").value.trim(),
      backup: $("planBackupInput").value.trim(),
      prereq: $("planPrereqInput").value.trim(),
      priority: $("planPrioritySelect").value,
      notes: $("planNotesInput").value.trim(),
      isPrivate: !!$("planPrivateToggle").checked,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    };

    try {
      if (editId) {
        await db.collection("plannedCourses").doc(editId).update(data);
        toast("Planned course updated", "success");
      } else {
        data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
        await db.collection("plannedCourses").add(data);
        toast("Course added to planner", "success");
      }
      closeModal();
    } catch (err) {
      toast("Couldn't save course: " + (err.message || err), "error");
    }
  }

  async function deletePlannedCourse(id) {
    try {
      await db.collection("plannedCourses").doc(id).delete();
      toast("Course removed", "success");
      closeModal();
    } catch (err) {
      toast("Couldn't delete course: " + (err.message || err), "error");
    }
  }

  /* --- Edit Profile --- */
  function openProfileModal() {
    const p = getProfile(getMyUid());
    $("profileDisplayNameInput").value = (p && p.displayName) || "";
    $("profileStatusNoteInput").value = (p && p.statusNote) || "";
    openModal("profileModal");
  }

  async function saveProfile(e) {
    e.preventDefault();
    const uid = getMyUid();
    if (!uid) return;
    const displayName = $("profileDisplayNameInput").value.trim();
    const statusNote = $("profileStatusNoteInput").value.trim();
    if (!displayName) return;
    try {
      await db.collection("users").doc(uid).set({
        uid,
        username: (state.myProfile && state.myProfile.username) || (state.currentUser.email || "").split("@")[0],
        displayName,
        statusNote,
        avatarColor: (state.myProfile && state.myProfile.avatarColor) || pickColorFromUid(uid),
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      }, { merge: true });
      await state.currentUser.updateProfile({ displayName }).catch(() => {});
      toast("Profile updated", "success");
      closeModal();
    } catch (err) {
      toast("Couldn't update profile: " + (err.message || err), "error");
    }
  }

  /* =========================================================
     PWA INSTALL & SERVICE WORKER
     ========================================================= */
  function setupPwaInstall() {
    const isStandalone = window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
    if (isStandalone) {
      $("installPwaBtn").classList.add("hidden");
      $("iosInstallTip").classList.add("hidden");
      $("installedAppNote").classList.remove("hidden");
    }

    window.addEventListener("beforeinstallprompt", (e) => {
      e.preventDefault();
      deferredInstallPrompt = e;
      if (!isStandalone) {
        $("installPwaBtn").classList.remove("hidden");
        $("iosInstallTip").classList.add("hidden");
      }
    });

    window.addEventListener("appinstalled", () => {
      deferredInstallPrompt = null;
      $("installPwaBtn").classList.add("hidden");
      $("iosInstallTip").classList.add("hidden");
      $("installedAppNote").classList.remove("hidden");
      toast(`${APP_NAME} installed!`, "success");
    });

    $("installPwaBtn").addEventListener("click", async () => {
      if (!deferredInstallPrompt) return;
      deferredInstallPrompt.prompt();
      const { outcome } = await deferredInstallPrompt.userChoice;
      if (outcome === "accepted") deferredInstallPrompt = null;
    });

    if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
      window.addEventListener("load", () => {
        navigator.serviceWorker.register("./sw.js").catch(() => {});
      });
    }
  }

  /* =========================================================
     EVENT BINDINGS
     ========================================================= */
  function bindEvents() {
    window.addEventListener("online", updateNetworkStatus);
    window.addEventListener("offline", updateNetworkStatus);

    // Bottom navigation
    document.querySelectorAll("#bottomNav .nav-tab").forEach((btn) => {
      btn.addEventListener("click", () => switchTab(btn.dataset.tab));
    });

    // Read-only banner "Back to Me"
    $("readonlyBackBtn").addEventListener("click", () => {
      if (state.activeTab === "friends") {
        state.selectedFriendUid = null;
        renderFriendsView();
      } else if (state.activeTab === "calendar") {
        state.calPersonUid = getMyUid();
        renderCalendar();
      }
      updateReadonlyBanner();
    });

    // Modal backdrop & close buttons
    $("modalBackdrop").addEventListener("click", (e) => {
      if (e.target === $("modalBackdrop")) closeModal();
    });
    document.querySelectorAll("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", closeModal);
    });
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && state.activeModalId) closeModal();
    });

    // Dashboard controls
    $("dashQuickAddBtn").addEventListener("click", () => openModal("quickAddModal"));
    $("dashSemesterPill").addEventListener("click", openSemesterModal);
    $("dashSetupSemBtn").addEventListener("click", openSemesterModal);
    $("dashOpenTimetableBtn").addEventListener("click", () => {
      state.moreSubView = "timetable";
      switchTab("more");
    });
    $("dashAddClassChangeBtn").addEventListener("click", () => {
      const targetDateStr = toDateInputValue(addDays(new Date(), state.dashDayOffset || 0));
      openClassChangeModal({ date: targetDateStr });
    });
    $("dashDayTabs").addEventListener("click", (e) => {
      const tab = e.target.closest("[data-dash-day]");
      if (!tab) return;
      state.dashDayOffset = parseInt(tab.dataset.dashDay, 10) || 0;
      renderDashboardClasses();
    });
    $("dashOpenFriendsBtn").addEventListener("click", () => switchTab("friends"));

    // KPI cards
    document.querySelectorAll("[data-kpi-action]").forEach((card) => {
      card.addEventListener("click", () => {
        const action = card.dataset.kpiAction;
        if (action === "week") {
          state.calPersonUid = getMyUid();
          state.calFilter = "all";
          switchTab("calendar");
        } else if (action === "quizzes") {
          state.calPersonUid = getMyUid();
          state.calFilter = "exams";
          switchTab("calendar");
        } else if (action === "overdue") {
          $("urgentCard").scrollIntoView({ behavior: "smooth", block: "start" });
        } else if (action === "done") {
          state.subjFilter = "done";
          updateSubjectFilterChips();
          switchTab("subjects");
        }
      });
    });

    // Quick add sheet choices
    document.querySelectorAll("[data-quick-add]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const kind = btn.dataset.quickAdd;
        closeModal();
        if (kind === "classChange") openClassChangeModal();
        else if (kind === "assessment") openAssessmentModal();
        else if (kind === "event") openEventModal();
        else if (kind === "subject") openSubjectModal();
        else if (kind === "timetable") openTimetableModal();
        else if (kind === "semester") openSemesterModal();
      });
    });

    // Subjects tab
    $("subjectsSemesterSelect").addEventListener("change", (e) => {
      state.selectedSemesterId = e.target.value;
      renderSubjects();
    });
    $("openSemestersBtn").addEventListener("click", openSemesterModal);
    $("addSubjectBtn").addEventListener("click", () => openSubjectModal());
    $("emptyAddSemBtn").addEventListener("click", openSemesterModal);

    document.querySelectorAll("#subjectsFilterRow .filter-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        state.subjFilter = chip.dataset.subjFilter;
        updateSubjectFilterChips();
        renderSubjects();
      });
    });

    // Calendar tab
    $("calPrevMonth").addEventListener("click", () => {
      state.calMonth -= 1;
      if (state.calMonth < 0) { state.calMonth = 11; state.calYear -= 1; }
      renderCalendar();
    });
    $("calNextMonth").addEventListener("click", () => {
      state.calMonth += 1;
      if (state.calMonth > 11) { state.calMonth = 0; state.calYear += 1; }
      renderCalendar();
    });
    $("calTodayBtn").addEventListener("click", () => {
      const now = new Date();
      state.calYear = now.getFullYear();
      state.calMonth = now.getMonth();
      state.calSelectedDate = toDateInputValue(now);
      renderCalendar();
    });
    $("calAddEventBtn").addEventListener("click", () => {
      openEventModal({ date: state.calSelectedDate });
    });
    $("calAddDueBtn").addEventListener("click", () => {
      openAssessmentModal({ dueDate: state.calSelectedDate });
    });
    $("calAddClassChangeBtn").addEventListener("click", () => {
      openClassChangeModal({ date: state.calSelectedDate });
    });
    document.querySelectorAll("#calFilterBar .filter-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        state.calFilter = chip.dataset.calFilter;
        renderCalendar();
      });
    });

    // Friends tab
    $("friendsSearchInput").addEventListener("input", (e) => {
      state.friendsSearch = e.target.value;
      renderFriendsView();
    });
    $("friendBackBtn").addEventListener("click", () => {
      state.selectedFriendUid = null;
      renderFriendsView();
      updateReadonlyBanner();
    });
    document.querySelectorAll("#friendDetailTabs .segmented__btn").forEach((b) => {
      b.addEventListener("click", () => {
        state.friendDetailTab = b.dataset.ftab;
        renderFriendDetail(state.selectedFriendUid);
      });
    });

    // More tab
    document.querySelectorAll("[data-more-nav]").forEach((btn) => {
      btn.addEventListener("click", () => showMoreSubView(btn.dataset.moreNav));
    });
    document.querySelectorAll("[data-more-back]").forEach((btn) => {
      btn.addEventListener("click", () => showMoreSubView(null));
    });
    $("editProfileBtn").addEventListener("click", openProfileModal);
    $("signOutBtn").addEventListener("click", async () => {
      if (!auth) return;
      await auth.signOut();
      toast("Signed out");
    });
    $("addTimetableSlotBtn").addEventListener("click", () => openTimetableModal());
    $("ttAddClassChangeBtn").addEventListener("click", () => {
      const nextDate = getNextDateForWeekday(state.ttSelectedDay);
      openClassChangeModal({ date: state.ttViewMode === "day" ? nextDate : "" });
    });
    $("ttViewDayBtn").addEventListener("click", () => {
      state.ttViewMode = "day";
      renderTimetableSection();
    });
    $("ttViewGridBtn").addEventListener("click", () => {
      state.ttViewMode = "grid";
      renderTimetableSection();
    });
    $("addPlanCourseBtn").addEventListener("click", () => openPlannerModal());

    // Forms & Modal dynamic buttons
    $("semesterForm").addEventListener("submit", saveSemester);
    $("semCancelEditBtn").addEventListener("click", resetSemesterForm);

    $("subjectForm").addEventListener("submit", saveSubject);
    $("addSubjectLinkBtn").addEventListener("click", () => addSubjectLinkRow());
    $("subjColorSwatches").addEventListener("click", (e) => {
      const sw = e.target.closest("[data-swatch]");
      if (sw) renderColorSwatches(sw.dataset.swatch);
    });
    wireTwoTapDelete($("subjDeleteBtn"), "Delete", () => {
      const id = $("subjEditId").value;
      if (id) deleteSubject(id);
    });

    $("assessmentForm").addEventListener("submit", saveAssessment);
    wireTwoTapDelete($("assessDeleteBtn"), "Delete", () => {
      const id = $("assessEditId").value;
      if (id) deleteAssessment(id);
    });

    $("eventForm").addEventListener("submit", saveEvent);
    $("eventAllDayToggle").addEventListener("change", () => {
      eventAllDayTouched = true;
      updateEventTimeVisibility();
    });
    $("eventCategorySelect").addEventListener("change", () => {
      if ($("eventEditId").value || eventAllDayTouched) return;
      $("eventAllDayToggle").checked = $("eventCategorySelect").value === "Cuti / Break";
      updateEventTimeVisibility();
    });
    $("eventStartDateInput").addEventListener("change", () => {
      const s = $("eventStartDateInput").value;
      $("eventEndDateInput").min = s || "";
      if ($("eventEndDateInput").value && $("eventEndDateInput").value < s) {
        $("eventEndDateInput").value = "";
      }
    });
    wireTwoTapDelete($("eventDeleteBtn"), "Delete", () => {
      const id = $("eventEditId").value;
      if (id) deleteEvent(id);
    });

    $("timetableForm").addEventListener("submit", saveTimetableSlot);
    $("ttChangeOneDateBtn").addEventListener("click", () => {
      const slotId = $("ttEditId").value;
      const date = state.ttContextDate || "";
      if (slotId) openClassChangeModal({ slotId, date });
    });
    wireTwoTapDelete($("ttDeleteBtn"), "Delete", () => {
      const id = $("ttEditId").value;
      if (id) deleteTimetableSlot(id);
    });

    $("classChangeForm").addEventListener("submit", saveClassChange);
    $("ccActionSelect").addEventListener("change", () => {
      updateClassChangeFields();
      const slot = state.myTimetable.find((s) => s.id === $("ccSlotSelect").value);
      const action = $("ccActionSelect").value;
      if (action === "rescheduled" && !$("ccNewDateInput").value) {
        $("ccNewDateInput").value = $("ccOriginalDateInput").value;
      }
      if (slot && (action === "online" || action === "rescheduled")) {
        if (!$("ccNewStartInput").value) $("ccNewStartInput").value = slot.startTime || "08:00";
        if (!$("ccNewEndInput").value) $("ccNewEndInput").value = slot.endTime || "10:00";
        if (action === "rescheduled" && !$("ccNewRoomInput").value) {
          $("ccNewRoomInput").value = slot.room || "";
        } else if (action === "online" && $("ccNewRoomInput").value === (slot.room || "")) {
          $("ccNewRoomInput").value = "";
        }
      }
    });
    $("ccSlotSelect").addEventListener("change", () => {
      if ($("ccEditId").value) return;
      const slot = state.myTimetable.find((s) => s.id === $("ccSlotSelect").value);
      if (!slot) return;
      if (!ccDateLocked) {
        const nextDate = getNextDateForWeekday(slot.dayOfWeek);
        $("ccOriginalDateInput").value = nextDate;
        if ($("ccActionSelect").value === "rescheduled") {
          $("ccNewDateInput").value = nextDate;
        }
      }
      $("ccNewStartInput").value = slot.startTime || "08:00";
      $("ccNewEndInput").value = slot.endTime || "10:00";
      if ($("ccActionSelect").value === "rescheduled") {
        $("ccNewRoomInput").value = slot.room || "";
      }
    });
    $("ccOriginalDateInput").addEventListener("change", () => {
      ccDateLocked = true;
    });
    wireTwoTapDelete($("ccDeleteBtn"), "Delete", () => {
      const id = $("ccEditId").value;
      if (id) deleteClassChange(id);
    });

    $("plannerForm").addEventListener("submit", savePlannedCourse);
    wireTwoTapDelete($("planDeleteBtn"), "Delete", () => {
      const id = $("planEditId").value;
      if (id) deletePlannedCourse(id);
    });

    $("profileForm").addEventListener("submit", saveProfile);

    // Event delegation for dynamically rendered lists
    document.body.addEventListener("click", (e) => {
      const toggleSubj = e.target.closest("[data-toggle-subj]");
      if (toggleSubj) {
        const subjId = toggleSubj.dataset.toggleSubj;
        if (state.expandedSubjectIds.has(subjId)) state.expandedSubjectIds.delete(subjId);
        else state.expandedSubjectIds.add(subjId);
        renderSubjects();
        return;
      }
      const toggleAllSubjs = e.target.closest("[data-toggle-all-subjs]");
      if (toggleAllSubjs) {
        const subjects = state.selectedSemesterId ? getSubjectsFor(getMyUid(), state.selectedSemesterId) : [];
        const allExpanded = subjects.length > 0 && subjects.every((s) => state.expandedSubjectIds.has(s.id));
        if (allExpanded) {
          subjects.forEach((s) => state.expandedSubjectIds.delete(s.id));
        } else {
          subjects.forEach((s) => state.expandedSubjectIds.add(s.id));
        }
        renderSubjects();
        return;
      }
      const toggleDone = e.target.closest("[data-toggle-done]");
      if (toggleDone) {
        e.stopPropagation();
        toggleAssessmentDone(toggleDone.dataset.toggleDone);
        return;
      }
      const openAssess = e.target.closest("[data-open-assess]");
      if (openAssess) {
        openAssessmentModal({ editId: openAssess.dataset.openAssess });
        return;
      }
      const editEvent = e.target.closest("[data-edit-event]");
      if (editEvent && !e.target.closest("a")) {
        openEventModal({ editId: editEvent.dataset.editEvent });
        return;
      }
      const editSubj = e.target.closest("[data-edit-subj]");
      if (editSubj) {
        openSubjectModal(editSubj.dataset.editSubj);
        return;
      }
      const addDueSubj = e.target.closest("[data-add-due-subj]");
      if (addDueSubj) {
        openAssessmentModal({ subjectId: addDueSubj.dataset.addDueSubj });
        return;
      }
      const editOverride = e.target.closest("[data-edit-override]");
      if (editOverride) {
        openClassChangeModal({ editId: editOverride.dataset.editOverride });
        return;
      }
      const editSlot = e.target.closest("[data-edit-slot]");
      if (editSlot) {
        openTimetableModal(editSlot.dataset.editSlot, editSlot.dataset.slotDate || "");
        return;
      }
      const ttDay = e.target.closest("[data-tt-day]");
      if (ttDay) {
        state.ttSelectedDay = parseInt(ttDay.dataset.ttDay, 10);
        renderTimetableSection();
        return;
      }
      const calDate = e.target.closest("[data-cal-date]");
      if (calDate) {
        state.calSelectedDate = calDate.dataset.calDate;
        const d = parseDateOnly(state.calSelectedDate);
        if (d) { state.calYear = d.getFullYear(); state.calMonth = d.getMonth(); }
        renderCalendar();
        return;
      }
      const calPerson = e.target.closest("[data-cal-person]");
      if (calPerson) {
        state.calPersonUid = calPerson.dataset.calPerson;
        renderCalendar();
        updateReadonlyBanner();
        return;
      }
      const openFriend = e.target.closest("[data-open-friend]");
      if (openFriend) {
        state.selectedFriendUid = openFriend.dataset.openFriend;
        state.friendDetailTab = "today";
        switchTab("friends");
        return;
      }
      const copyCode = e.target.closest("[data-copy-code]");
      if (copyCode) {
        copyToClipboard(copyCode.dataset.copyCode, copyCode.dataset.copyCode);
        return;
      }
      const editPlan = e.target.closest("[data-edit-plan]");
      if (editPlan) {
        openPlannerModal(editPlan.dataset.editPlan);
        return;
      }
      const semAct = e.target.closest("[data-sem-activate]");
      if (semAct) {
        setActiveSemester(semAct.dataset.semActivate);
        return;
      }
      const semArch = e.target.closest("[data-sem-archive]");
      if (semArch) {
        toggleArchiveSemester(semArch.dataset.semArchive);
        return;
      }
      const semDel = e.target.closest("[data-sem-delete]");
      if (semDel) {
        const semId = semDel.dataset.semDelete;
        if (armedSemDeleteId === semId) {
          clearArmedSemDelete();
          deleteSemester(semId);
        } else {
          clearArmedSemDelete();
          armedSemDeleteId = semId;
          renderSemesterModalList();
          armedSemDeleteTimer = setTimeout(() => {
            clearArmedSemDelete();
            if (!$("semesterModal").classList.contains("hidden")) {
              renderSemesterModalList();
            }
          }, 3800);
        }
        return;
      }
      const semEdit = e.target.closest("[data-sem-edit]");
      if (semEdit) {
        const s = state.mySemesters.find((x) => x.id === semEdit.dataset.semEdit);
        if (s) {
          $("semEditId").value = s.id;
          $("semNameInput").value = s.name || "";
          $("semStartInput").value = s.startDate || "";
          $("semEndInput").value = s.endDate || "";
          $("semActiveToggle").checked = !!s.isActive;
          $("semSubmitBtn").textContent = "Update semester";
          $("semCancelEditBtn").classList.remove("hidden");
        }
      }
    });

    // Keyboard activation for clickable event cards
    document.body.addEventListener("keydown", (e) => {
      if (e.key !== "Enter" && e.key !== " ") return;
      const editEvent = e.target.closest("[data-edit-event]");
      if (editEvent && !e.target.closest("a")) {
        e.preventDefault();
        openEventModal({ editId: editEvent.dataset.editEvent });
      }
    });

    // Live countdown refresh every 60s when visible & no modal open
    setInterval(() => {
      if (!state.currentUser || document.hidden || state.activeModalId) return;
      if (state.activeTab === "dashboard") renderDashboard();
      if (state.activeTab === "calendar") renderCalendar();
    }, 60000);
  }

  function updateSubjectFilterChips() {
    document.querySelectorAll("#subjectsFilterRow .filter-chip").forEach((c) => {
      c.classList.toggle("is-active", c.dataset.subjFilter === state.subjFilter);
    });
  }

  /* =========================================================
     BOOT
     ========================================================= */
  document.addEventListener("DOMContentLoaded", () => {
    applyBranding();
    updateNetworkStatus();
    setupAuthUI();
    setupPwaInstall();
    bindEvents();
    window.addEventListener("load", setupDegreePlanBridge);
    initFirebase();
  });
})();
