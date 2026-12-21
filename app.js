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
  const FT_START_MIN = (typeof CFG.freeTimeStartHour === "number" ? CFG.freeTimeStartHour : 8) * 60;
  const FT_END_MIN = (typeof CFG.freeTimeEndHour === "number" ? CFG.freeTimeEndHour : 20) * 60;

  const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
  const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const DAY_ORDER = [1, 2, 3, 4, 5, 6, 0]; // Mon..Sun
  const MONTH_NAMES = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"
  ];
  const MONTH_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  const EXAM_TYPES = new Set(["Quiz", "Test / Midterm", "Final Exam"]);
  const ASSIGNMENT_TYPES = new Set(["Assignment", "Lab", "Project", "Report", "Other"]);

  /* =========================================================
     STATE
     ========================================================= */
  let auth = null;
  let db = null;
  let unsubscribers = [];
  let deferredInstallPrompt = null;
  let authMode = "login";
  let draftChecklist = [];
  let isOnline = navigator.onLine;
  let hasCacheOnlyData = false;
  let loadingExample = false;
  let pendingSignupDisplayName = "";

  const state = {
    currentUser: null,
    myProfile: null,

    // Own live collections
    mySemesters: [],
    mySubjects: [],
    myAssessments: [],
    myPrivateScores: {}, // assessmentId -> { score, ownerUid }
    myTimetable: [],
    myPlans: [],
    myGpaNote: { gpaTarget: "", gpaCurrent: "", gpaMemo: "" },

    // Shared circle collections (non-private only for assessments)
    usersMap: {},          // uid -> profile
    allSemesters: [],      // all semesters
    allSubjects: [],       // all subjects
    allTimetable: [],      // all timetableSlots
    sharedAssessments: [], // assessments where isPrivate == false

    // UI state
    activeTab: "dashboard",
    selectedSemesterId: "",
    subjFilter: "all",
    calYear: new Date().getFullYear(),
    calMonth: new Date().getMonth(),
    calSelectedDate: toDateInputValue(new Date()),
    calFilter: "all",
    calPersonUid: null, // defaults to currentUser.uid

    selectedFriendUid: null,
    friendDetailTab: "today",
    friendsSearch: "",
    freeTimeOpen: false,
    freeTimeMembers: new Set(),

    moreSubView: null, // null | "timetable" | "planner" | "grades"
    ttViewMode: "day", // "day" | "grid"
    ttSelectedDay: new Date().getDay() === 0 ? 1 : new Date().getDay(),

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

  function formatDurationMins(mins) {
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    if (h && m) return `${h}h ${m}m`;
    if (h) return `${h}h`;
    return `${m}m`;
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

  function makeId() {
    return "id_" + Date.now().toString(36) + "_" + Math.random().toString(36).slice(2, 7);
  }

  function isDoneStatus(status) {
    return status === "Submitted / Done";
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

    // Calendar day difference for friendly "Tomorrow" vs "3 days left"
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

  function getCalendarDotClass(type) {
    if (EXAM_TYPES.has(type)) return "dot dot--exam";
    if (type === "Presentation") return "dot dot--presentation";
    return "dot dot--assignment";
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
    }, 2800);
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

  function getTimetableFor(uid) {
    const source = uid === getMyUid()
      ? state.myTimetable
      : state.allTimetable.filter((t) => t.ownerUid === uid);
    return source.slice().sort((a, b) => timeToMinutes(a.startTime) - timeToMinutes(b.startTime));
  }

  function getFriendsList() {
    const myUid = getMyUid();
    return Object.values(state.usersMap)
      .filter((u) => u && u.uid && u.uid !== myUid)
      .sort((a, b) => String(a.displayName || a.username).localeCompare(String(b.displayName || b.username)));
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
        btn._twoTapTimer = setTimeout(() => btn._resetTwoTap(), 3200);
      }
    });
  }

  function resetTwoTap(btn) {
    if (btn && typeof btn._resetTwoTap === "function") btn._resetTwoTap();
  }

  /* SVG Icons */
  const CHECK_SVG = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;
  const LOCK_SVG = `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect width="18" height="11" x="3" y="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg>`;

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

    db.enablePersistence({ synchronizeTabs: true }).catch((err) => {
      if (err.code === "failed-precondition") {
        // Multiple tabs open; normal fallback
      } else if (err.code === "unimplemented") {
        // Browser lacks persistence support
      }
    });

    auth.onAuthStateChanged(async (user) => {
      if (user) {
        state.currentUser = user;
        state.calPersonUid = user.uid;
        state.freeTimeMembers = new Set([user.uid]);
        const signupName = pendingSignupDisplayName;
        pendingSignupDisplayName = "";
        await ensureUserProfileDoc(user, signupName);
        startDataListeners(user.uid);
        $("splashScreen").classList.add("hidden");
        $("authScreen").classList.add("hidden");
        $("appShell").classList.remove("hidden");
        switchTab("dashboard");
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
      // Offline fallback profile from Auth object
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
    state.myPrivateScores = {};
    state.myTimetable = [];
    state.myPlans = [];
    state.myGpaNote = { gpaTarget: "", gpaCurrent: "", gpaMemo: "" };
    state.usersMap = {};
    state.allSemesters = [];
    state.allSubjects = [];
    state.allTimetable = [];
    state.sharedAssessments = [];
    state.selectedSemesterId = "";
    state.selectedFriendUid = null;
    state.calPersonUid = null;
    state.moreSubView = null;
    state.freeTimeOpen = false;
    state.freeTimeMembers = new Set();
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

    // 4. Own private scores (owner-only collection)
    unsubscribers.push(
      db.collection("privateScores").where("ownerUid", "==", uid)
        .onSnapshot((snap) => {
          const map = {};
          snap.docs.forEach((d) => { map[d.id] = d.data(); });
          state.myPrivateScores = map;
          renderGradesSection();
        }, handleErr("private scores"))
    );

    // 5. Own timetable slots
    unsubscribers.push(
      db.collection("timetableSlots").where("ownerUid", "==", uid)
        .onSnapshot((snap) => {
          state.myTimetable = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          renderAll();
        }, handleErr("timetable"))
    );

    // 6. Own planned courses
    unsubscribers.push(
      db.collection("plannedCourses").where("ownerUid", "==", uid)
        .onSnapshot((snap) => {
          state.myPlans = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          renderPlannerSection();
        }, handleErr("planned courses"))
    );

    // 7. Own private GPA note
    unsubscribers.push(
      db.collection("privateSettings").doc(uid)
        .onSnapshot((doc) => {
          if (doc.exists) {
            const d = doc.data();
            state.myGpaNote = {
              gpaTarget: d.gpaTarget || "",
              gpaCurrent: d.gpaCurrent || "",
              gpaMemo: d.gpaMemo || ""
            };
          }
          populateGpaForm();
        }, handleErr("GPA notes"))
    );

    // 8. Circle directory (users)
    unsubscribers.push(
      db.collection("users").onSnapshot((snap) => {
        const map = {};
        snap.docs.forEach((d) => {
          const data = d.data();
          map[d.id] = { uid: d.id, ...data };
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

    // 11. Shared timetable slots (friends read-only + Free Time Finder)
    unsubscribers.push(
      db.collection("timetableSlots").onSnapshot((snap) => {
        state.allTimetable = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
        renderFriendsAndPeek();
        renderCalendar();
        if (state.freeTimeOpen) renderFreeTimeResults();
      }, handleErr("shared timetables"))
    );

    // 12. Shared assessments (STRICT isPrivate == false filter for Firestore rules)
    unsubscribers.push(
      db.collection("assessments").where("isPrivate", "==", false)
        .onSnapshot((snap) => {
          state.sharedAssessments = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
          renderFriendsAndPeek();
          renderCalendar();
        }, handleErr("shared assessments"))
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

    if (tabName === "more") {
      showMoreSubView(state.moreSubView);
    }
    if (tabName === "friends") {
      renderFriendsView();
    }
    if (tabName === "calendar") {
      renderCalendar();
    }
    if (tabName === "subjects") {
      renderSubjects();
    }
    if (tabName === "dashboard") {
      renderDashboard();
    }

    updateReadonlyBanner();
    window.scrollTo({ top: 0, behavior: "instant" });
  }

  function showMoreSubView(name) {
    state.moreSubView = name;
    $("moreHubView").classList.toggle("hidden", !!name);
    $("moreTimetableSection").classList.toggle("hidden", name !== "timetable");
    $("morePlannerSection").classList.toggle("hidden", name !== "planner");
    $("moreGradesSection").classList.toggle("hidden", name !== "grades");
    if (name === "timetable") renderTimetableSection();
    if (name === "planner") renderPlannerSection();
    if (name === "grades") renderGradesSection();
    if (!name) renderMoreHub();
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
      if (state.moreSubView === "grades") renderGradesSection();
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

    const subjects = getSubjectsFor(uid, activeSem ? activeSem.id : null);
    const subjMap = getSubjectMapFor(uid);
    const allAssessments = activeSem
      ? getAssessmentsFor(uid, activeSem.id)
      : state.myAssessments.slice();

    // Onboarding prompt when no semester or no subjects
    const needsSetup = state.mySemesters.length === 0 || state.mySubjects.length === 0;
    $("dashOnboardingCard").classList.toggle("hidden", !needsSetup);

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

    // KPI Cards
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

    // Quick-Action "What to do next" Checklist
    const nextSteps = [];
    sortAssessmentsSoonest(openAssess).forEach((a) => {
      const items = Array.isArray(a.checklist) ? a.checklist : [];
      const subj = subjMap[a.subjectId];
      items.forEach((item, idx) => {
        if (!item.done) {
          nextSteps.push({ assessment: a, subj, item, idx });
        }
      });
    });

    const checklistEl = $("nextChecklistList");
    if (!nextSteps.length) {
      checklistEl.innerHTML = `<div class="inline-empty">No unchecked prep items. Add a checklist inside any due (e.g. "Export PDF", "Bring calculator").</div>`;
    } else {
      const shown = nextSteps.slice(0, 8);
      checklistEl.innerHTML = shown.map(({ assessment, subj, item, idx }) => {
        const cd = getCountdownInfo(assessment);
        return `
          <div class="check-row">
            <button type="button" class="check-btn check-btn--square"
              data-toggle-check="${escapeHtml(assessment.id)}"
              data-check-idx="${idx}"
              aria-label="Mark '${escapeHtml(item.text)}' done">
              ${CHECK_SVG}
            </button>
            <div class="check-row__text" data-open-assess="${escapeHtml(assessment.id)}" style="cursor:pointer;">
              <strong>${escapeHtml(item.text)}</strong>
              <small>${escapeHtml(subj ? subj.code : "Subject")} · ${escapeHtml(assessment.title)} · ${escapeHtml(cd.label)}</small>
            </div>
          </div>
        `;
      }).join("") + (nextSteps.length > 8
        ? `<div class="inline-empty">+${nextSteps.length - 8} more prep steps inside Subjects</div>`
        : "");
    }

    // Today's classes strip
    const todayClasses = getTimetableFor(uid).filter((t) => Number(t.dayOfWeek) === now.getDay());
    $("todayClassesSub").textContent = `${DAY_NAMES[now.getDay()]} · ${todayClasses.length} class${todayClasses.length === 1 ? "" : "es"}`;
    const classEl = $("todayClassesList");
    if (!todayClasses.length) {
      classEl.innerHTML = `<div class="inline-empty">No classes scheduled today.</div>`;
    } else {
      classEl.innerHTML = renderClassStripHtml(todayClasses, subjMap, true, true);
    }

    renderFriendsPeek();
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

    // Preview of exact what to submit/do
    const checklist = Array.isArray(a.checklist) ? a.checklist : [];
    const unchecked = checklist.filter((i) => !i.done);
    const previewParts = [];
    if (a.platform) previewParts.push(a.platform);
    if (opts.showPreview && unchecked.length) {
      previewParts.push(`Next: ${unchecked[0].text}`);
    } else if (checklist.length) {
      previewParts.push(`${checklist.length - unchecked.length}/${checklist.length} prep done`);
    }
    if (a.mode === "Group") previewParts.push("Group");
    if (a.weightage) previewParts.push(`${a.weightage}%`);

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

  function renderClassStripHtml(slots, subjMap, highlightNow, clickableForEdit) {
    const now = new Date();
    const nowMins = now.getHours() * 60 + now.getMinutes();
    let markedNext = false;

    return slots.map((slot) => {
      const subj = subjMap[slot.subjectId];
      const color = (subj && subj.color) || "#3B49DF";
      const code = (subj && subj.code) || "CLASS";
      const title = (subj && subj.name) || slot.type || "Class";
      const startM = timeToMinutes(slot.startTime);
      const endM = timeToMinutes(slot.endTime);

      let statusTag = "";
      let isLive = false;
      if (highlightNow) {
        if (nowMins >= startM && nowMins < endM) {
          isLive = true;
          statusTag = `<span class="badge badge--week">NOW</span>`;
        } else if (!markedNext && nowMins < startM) {
          markedNext = true;
          statusTag = `<span class="badge badge--soon">NEXT</span>`;
        } else if (nowMins >= endM) {
          statusTag = `<span class="badge badge--later">Ended</span>`;
        }
      }

      const metaParts = [slot.type];
      if (slot.room) metaParts.push(slot.room);
      const lect = slot.lecturer || (subj && subj.lecturer) || "";
      if (lect) metaParts.push(lect);

      const inner = `
        <span class="class-item__bar" style="background:${escapeHtml(color)}"></span>
        <div class="class-item__time">
          <strong>${escapeHtml(slot.startTime)}</strong>
          <span>${escapeHtml(slot.endTime)}</span>
        </div>
        <div class="class-item__body">
          <div class="class-item__title">
            <span>${escapeHtml(code)} · ${escapeHtml(title)}</span>
            ${statusTag}
          </div>
          <div class="class-item__meta">${escapeHtml(metaParts.filter(Boolean).join(" · "))}</div>
        </div>
      `;

      if (clickableForEdit && slot.ownerUid === getMyUid()) {
        return `<button type="button" class="class-item ${isLive ? "class-item--live" : ""}" data-edit-slot="${escapeHtml(slot.id)}">${inner}</button>`;
      }
      return `<div class="class-item ${isLive ? "class-item--live" : ""}">${inner}</div>`;
    }).join("");
  }

  function computeFriendTodaySummary(uid) {
    const today = new Date();
    const todayStr = toDateInputValue(today);
    const nowMins = today.getHours() * 60 + today.getMinutes();
    const classes = getTimetableFor(uid).filter((t) => Number(t.dayOfWeek) === today.getDay());
    const activeSem = getActiveSemesterFor(uid);
    const duesToday = getAssessmentsFor(uid, activeSem ? activeSem.id : null)
      .filter((a) => !isDoneStatus(a.status) && a.dueDate === todayStr);
    const quizzesToday = duesToday.filter((a) => EXAM_TYPES.has(a.type)).length;

    const parts = [];
    if (classes.length) {
      parts.push(`${classes.length} class${classes.length === 1 ? "" : "es"}`);
      const lastEnd = Math.max(...classes.map((c) => timeToMinutes(c.endTime)));
      if (nowMins >= lastEnd) {
        parts.push("Done for today");
      } else if (lastEnd < 18 * 60 && quizzesToday === 0 && duesToday.length === 0) {
        parts.push(`Free after ${formatTime12(minutesToTime(lastEnd))}`);
      }
    }
    if (quizzesToday) {
      parts.push(`${quizzesToday} quiz${quizzesToday === 1 ? "" : "zes"}`);
    } else if (duesToday.length) {
      parts.push(`${duesToday.length} due today`);
    }
    if (!parts.length) return "Free today";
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

    $("subjectsList").innerHTML = subjects.map((subj) => {
      const allForSubj = sortAssessmentsSoonest(
        semAssessments.filter((a) => a.subjectId === subj.id)
      );
      const doneCount = allForSubj.filter((a) => isDoneStatus(a.status)).length;
      const pct = allForSubj.length ? Math.round((doneCount / allForSubj.length) * 100) : 0;

      const filtered = allForSubj.filter((a) => {
        if (state.subjFilter === "open") return !isDoneStatus(a.status);
        if (state.subjFilter === "done") return isDoneStatus(a.status);
        if (state.subjFilter === "private") return !!a.isPrivate;
        return true;
      });

      const color = subj.color || "#3B49DF";
      const links = Array.isArray(subj.links) ? subj.links.filter((l) => l && safeUrl(l.url)) : [];
      const metaParts = [`${subj.credits || 0} cr`];
      if (subj.section) metaParts.push(subj.section);
      if (subj.lecturer) metaParts.push(subj.lecturer);

      return `
        <article class="subject-card">
          <div class="subject-card__stripe" style="background:${escapeHtml(color)}"></div>
          <div class="subject-card__body">
            <div class="subject-card__head">
              <div class="subject-card__info">
                <div class="subject-card__code-row">
                  <span class="subject-code-tag" style="background:${escapeHtml(color)}">${escapeHtml(subj.code)}</span>
                </div>
                <h2 class="subject-card__title">${escapeHtml(subj.name)}</h2>
                <p class="subject-card__meta">${escapeHtml(metaParts.join(" · "))}</p>
              </div>
              <div class="subject-card__actions">
                <button type="button" class="btn btn--secondary btn--xs" data-edit-subj="${escapeHtml(subj.id)}">Edit</button>
                <button type="button" class="btn btn--primary btn--xs" data-add-due-subj="${escapeHtml(subj.id)}">+ Due</button>
              </div>
            </div>

            ${links.length ? `
              <div class="quick-links">
                ${links.map((l) => `<a class="link-chip" href="${escapeHtml(safeUrl(l.url))}" target="_blank" rel="noopener noreferrer">${escapeHtml(l.label || "Link")} ↗</a>`).join("")}
              </div>
            ` : ""}

            ${allForSubj.length ? `
              <div class="subject-progress">
                <span>${doneCount}/${allForSubj.length} done</span>
                <div class="progress-track">
                  <div class="progress-fill" style="width:${pct}%;background:${escapeHtml(color)}"></div>
                </div>
                <span>${pct}%</span>
              </div>
            ` : ""}

            <div class="stack-list stack-list--tight">
              ${filtered.length
                ? filtered.map((a) => renderDueRowHtml(a, subj, { owner: true, showPreview: true })).join("")
                : `<div class="inline-empty">${allForSubj.length ? "No dues match this filter." : "No assessments yet — tap + Due to add a quiz, lab, or assignment."}</div>`
              }
            </div>
          </div>
        </article>
      `;
    }).join("");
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

    // Person switcher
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

    // Category filter chips
    document.querySelectorAll("#calFilterBar .filter-chip").forEach((c) => {
      c.classList.toggle("is-active", c.dataset.calFilter === state.calFilter);
    });

    // Month label
    $("calMonthLabel").textContent = `${MONTH_NAMES[state.calMonth]} ${state.calYear}`;

    // Gather assessments filtered by category
    const allAssess = getAssessmentsFor(viewUid, null).filter((a) => {
      if (state.calFilter === "assignments") return ASSIGNMENT_TYPES.has(a.type) || a.type === "Presentation";
      if (state.calFilter === "exams") return EXAM_TYPES.has(a.type);
      return true;
    });

    const byDate = {};
    allAssess.forEach((a) => {
      if (!a.dueDate) return;
      if (!byDate[a.dueDate]) byDate[a.dueDate] = [];
      byDate[a.dueDate].push(a);
    });

    // Build Monday-first 42-cell month grid
    const firstOfMonth = new Date(state.calYear, state.calMonth, 1);
    const startOffset = (firstOfMonth.getDay() + 6) % 7; // Mon=0..Sun=6
    const gridStart = new Date(state.calYear, state.calMonth, 1 - startOffset);
    const todayStr = toDateInputValue(new Date());

    const cells = [];
    for (let i = 0; i < 42; i++) {
      const d = addDays(gridStart, i);
      const dStr = toDateInputValue(d);
      const isOutside = d.getMonth() !== state.calMonth;
      const isToday = dStr === todayStr;
      const isSelected = dStr === state.calSelectedDate;
      const items = byDate[dStr] || [];
      const dotClasses = [];
      if (items.some((x) => ASSIGNMENT_TYPES.has(x.type))) dotClasses.push("dot dot--assignment");
      if (items.some((x) => EXAM_TYPES.has(x.type))) dotClasses.push("dot dot--exam");
      if (items.some((x) => x.type === "Presentation")) dotClasses.push("dot dot--presentation");

      cells.push(`
        <button type="button" class="cal-cell ${isOutside ? "is-outside" : ""} ${isToday ? "is-today" : ""} ${isSelected ? "is-selected" : ""}"
          data-cal-date="${dStr}" role="gridcell" aria-selected="${isSelected}">
          <span>${d.getDate()}</span>
          <span class="cal-cell__dots">${dotClasses.map((cls) => `<i class="${cls}"></i>`).join("")}</span>
        </button>
      `);
    }
    $("calGrid").innerHTML = cells.join("");

    // Day Agenda below
    const selDate = parseDateOnly(state.calSelectedDate) || new Date();
    const viewProfile = getProfile(viewUid);
    const who = isOwner ? "Your day" : `${(viewProfile && viewProfile.displayName) || "Friend"}'s day (read-only)`;
    $("calAgendaTitle").textContent = formatDateHeader(selDate);
    $("calAgendaSub").textContent = who;
    $("calAddDueBtn").classList.toggle("hidden", !isOwner);

    const subjMap = getSubjectMapFor(viewUid);
    const daySlots = getTimetableFor(viewUid).filter((t) => Number(t.dayOfWeek) === selDate.getDay());
    const classesEl = $("calAgendaClasses");
    if (!daySlots.length) {
      classesEl.innerHTML = `<div class="inline-empty">No recurring classes on ${DAY_NAMES[selDate.getDay()]}.</div>`;
    } else {
      const isTodaySel = state.calSelectedDate === todayStr;
      classesEl.innerHTML = renderClassStripHtml(daySlots, subjMap, isTodaySel, isOwner);
    }

    const dayDues = sortAssessmentsSoonest(byDate[state.calSelectedDate] || []);
    const duesEl = $("calAgendaDues");
    if (!dayDues.length) {
      duesEl.innerHTML = `<div class="inline-empty">Nothing due on this date.</div>`;
    } else {
      duesEl.innerHTML = dayDues
        .map((a) => renderDueRowHtml(a, subjMap[a.subjectId], { owner: isOwner, showDate: false, showPreview: true }))
        .join("");
    }
  }

  /* =========================================================
     VIEW 4: FRIENDS & COMMON FREE TIME FINDER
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

    // Free Time Finder panel
    $("freeTimePanel").classList.toggle("hidden", !state.freeTimeOpen);
    $("openFreeTimeBtn").setAttribute("aria-expanded", String(state.freeTimeOpen));
    if (state.freeTimeOpen) {
      renderFreeTimeControls();
      renderFreeTimeResults();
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
      const classes = getTimetableFor(fUid).filter((t) => Number(t.dayOfWeek) === today.getDay());
      const dues = sortAssessmentsSoonest(
        getAssessmentsFor(fUid, activeSem ? activeSem.id : null)
          .filter((a) => !isDoneStatus(a.status) && a.dueDate === todayStr)
      );

      content.innerHTML = `
        <div class="card">
          <h3 class="card__title">Today's classes (${DAY_SHORT[today.getDay()]})</h3>
          <div class="class-strip">
            ${classes.length
              ? renderClassStripHtml(classes, subjMap, true, false)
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
      const dues = sortAssessmentsSoonest(
        getAssessmentsFor(fUid, activeSem ? activeSem.id : null)
          .filter((a) => !isDoneStatus(a.status) && (getCountdownInfo(a).isOverdue || getCountdownInfo(a).isWithin7d))
      );
      content.innerHTML = `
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

  function renderFreeTimeControls() {
    const myUid = getMyUid();
    const myProf = getProfile(myUid);
    const friends = getFriendsList();
    const allPeople = [
      { uid: myUid, name: (myProf && myProf.displayName) || "Me", label: "Me", color: (myProf && myProf.avatarColor) || "#3B49DF" },
      ...friends.map((f) => ({
        uid: f.uid,
        name: f.displayName || f.username || "Friend",
        label: (f.displayName || f.username || "Friend").split(/\s+/)[0],
        color: f.avatarColor || pickColorFromUid(f.uid)
      }))
    ];

    $("freeTimeMemberChips").innerHTML = allPeople.map((p) => {
      const selected = state.freeTimeMembers.has(p.uid);
      return `
        <button type="button" class="person-chip ${selected ? "is-active" : ""}" data-ft-member="${escapeHtml(p.uid)}">
          <span class="avatar avatar--sm" style="background:${escapeHtml(p.color)}">${escapeHtml(getInitials(p.name))}</span>
          <span>${escapeHtml(p.label)}</span>
        </button>
      `;
    }).join("");
  }

  function renderFreeTimeResults() {
    const uids = Array.from(state.freeTimeMembers).filter((u) => u === getMyUid() || !!state.usersMap[u]);
    const el = $("freeTimeResults");
    if (uids.length < 2) {
      el.innerHTML = `<div class="inline-empty">Select at least 2 people to find shared free blocks.</div>`;
      return;
    }

    const dayVal = $("freeTimeDaySelect").value;
    const minGap = parseInt($("freeTimeMinGap").value, 10) || 60;
    const days = dayVal === "all" ? [1, 2, 3, 4, 5] : [parseInt(dayVal, 10)];
    const span = FT_END_MIN - FT_START_MIN;

    const noTimetableUsers = uids.filter((u) => getTimetableFor(u).length === 0)
      .map((u) => {
        const p = getProfile(u);
        return u === getMyUid() ? "You" : (p ? (p.displayName || p.username).split(/\s+/)[0] : "Someone");
      });

    const cards = days.map((dayNum) => {
      // Collect busy intervals clamped to [FT_START_MIN, FT_END_MIN]
      const busy = [];
      uids.forEach((u) => {
        getTimetableFor(u)
          .filter((s) => Number(s.dayOfWeek) === dayNum)
          .forEach((s) => {
            const st = Math.max(FT_START_MIN, timeToMinutes(s.startTime));
            const en = Math.min(FT_END_MIN, timeToMinutes(s.endTime));
            if (en > st) busy.push([st, en]);
          });
      });

      // Merge overlapping busy intervals
      busy.sort((a, b) => a[0] - b[0]);
      const merged = [];
      busy.forEach(([s, e]) => {
        if (!merged.length || s > merged[merged.length - 1][1]) merged.push([s, e]);
        else merged[merged.length - 1][1] = Math.max(merged[merged.length - 1][1], e);
      });

      // Invert into free gaps
      const freeGaps = [];
      let cursor = FT_START_MIN;
      merged.forEach(([s, e]) => {
        if (s - cursor >= minGap) freeGaps.push([cursor, s]);
        cursor = Math.max(cursor, e);
      });
      if (FT_END_MIN - cursor >= minGap) freeGaps.push([cursor, FT_END_MIN]);

      const timelineBars = freeGaps.map(([s, e]) => {
        const left = ((s - FT_START_MIN) / span) * 100;
        const width = ((e - s) / span) * 100;
        return `<span class="ft-timeline__free" style="left:${left.toFixed(2)}%;width:${width.toFixed(2)}%"></span>`;
      }).join("");

      return `
        <div class="ft-day-card">
          <strong>${DAY_NAMES[dayNum]}</strong>
          <div class="ft-timeline" aria-hidden="true">${timelineBars}</div>
          <div class="ft-blocks">
            ${freeGaps.length
              ? freeGaps.map(([s, e]) => `<span class="ft-chip">${minutesToTime(s)} – ${minutesToTime(e)} (${formatDurationMins(e - s)})</span>`).join("")
              : `<span class="badge badge--overdue">No ${formatDurationMins(minGap)}+ shared slot</span>`}
          </div>
        </div>
      `;
    }).join("");

    const hint = noTimetableUsers.length
      ? `<p class="field-hint">Heads up: ${escapeHtml(noTimetableUsers.join(", "))} ${noTimetableUsers.length === 1 ? "hasn't" : "haven't"} added classes yet.</p>`
      : "";
    el.innerHTML = hint + cards;
  }

  /* =========================================================
     VIEW 5: MORE (HUB, TIMETABLE, PLANNER, GRADES)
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

    const semCount = state.mySemesters.length;
    const activeSem = getActiveSemesterFor(uid);
    $("moreSemCountText").textContent = semCount
      ? `${semCount} semester${semCount === 1 ? "" : "s"} · Active: ${activeSem ? activeSem.name : "None"}`
      : "Create your first semester";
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
          <p>Tap <strong>+ Class slot</strong> to build your weekly timetable. Friends can view it and find common free time with you.</p>
        </div>
      `;
      return;
    }

    if (state.ttViewMode === "day") {
      const daySlots = slots.filter((s) => Number(s.dayOfWeek) === state.ttSelectedDay);
      content.innerHTML = daySlots.length
        ? `<div class="card"><h3 class="card__title">${DAY_NAMES[state.ttSelectedDay]}</h3><div class="class-strip">${renderClassStripHtml(daySlots, subjMap, state.ttSelectedDay === new Date().getDay(), true)}</div></div>`
        : `<div class="empty-state"><h3>Free ${DAY_NAMES[state.ttSelectedDay]}!</h3><p>No classes scheduled for this day.</p></div>`;
    } else {
      const cols = [1, 2, 3, 4, 5, 6, 0].filter((d) => d >= 1 && d <= 5 || slots.some((s) => Number(s.dayOfWeek) === d));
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
                            <strong>${escapeHtml(subj ? subj.code : s.type)}</strong>
                            <span>${escapeHtml(s.startTime)}–${escapeHtml(s.endTime)}</span>
                            <span>${escapeHtml([s.type, s.room].filter(Boolean).join(" · "))}</span>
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

  function populateGpaForm() {
    const active = document.activeElement;
    if (active !== $("gpaTargetInput")) $("gpaTargetInput").value = state.myGpaNote.gpaTarget || "";
    if (active !== $("gpaCurrentInput")) $("gpaCurrentInput").value = state.myGpaNote.gpaCurrent || "";
    if (active !== $("gpaMemoInput")) $("gpaMemoInput").value = state.myGpaNote.gpaMemo || "";
  }

  function renderGradesSection() {
    const uid = getMyUid();
    if (!uid) return;
    populateGpaForm();

    const activeSem = getActiveSemesterFor(uid);
    const subjects = activeSem ? getSubjectsFor(uid, activeSem.id) : getSubjectsFor(uid, null);
    const listEl = $("gradesBreakdownList");

    if (!subjects.length) {
      listEl.innerHTML = `<div class="inline-empty">Add subjects to track assessment weightages and private scores.</div>`;
      return;
    }

    listEl.innerHTML = subjects.map((subj) => {
      const dues = sortAssessmentsSoonest(
        state.myAssessments.filter((a) => a.subjectId === subj.id)
      );
      const totalWeight = dues.reduce((sum, a) => sum + (parseFloat(a.weightage) || 0), 0);
      const color = subj.color || "#3B49DF";

      return `
        <div class="card">
          <div class="card__header">
            <div>
              <span class="subject-code-tag" style="background:${escapeHtml(color)}">${escapeHtml(subj.code)}</span>
              <h4 class="card__title" style="margin-top:4px;">${escapeHtml(subj.name)}</h4>
            </div>
            <span class="pill-chip pill-chip--subtle">${totalWeight}% tracked</span>
          </div>
          <div class="stack-list stack-list--tight">
            ${dues.length
              ? dues.map((a) => {
                  const privScore = state.myPrivateScores[a.id]?.score || "";
                  return `
                    <button type="button" class="due-row" style="text-align:left;width:100%;" data-open-assess="${escapeHtml(a.id)}">
                      <div class="due-row__body">
                        <div class="due-row__top">
                          <span class="${getTypeBadgeClass(a.type)}">${escapeHtml(a.type)}</span>
                          ${a.weightage ? `<span class="badge badge--later">${escapeHtml(a.weightage)}%</span>` : ""}
                        </div>
                        <div class="due-row__title">${escapeHtml(a.title)}</div>
                      </div>
                      <span class="badge ${privScore ? "badge--done" : "badge--later"}">${escapeHtml(privScore || "No score")}</span>
                    </button>
                  `;
                }).join("")
              : `<div class="inline-empty">No assessments recorded yet.</div>`}
          </div>
        </div>
      `;
    }).join("");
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
    resetTwoTap($("subjDeleteBtn"));
    resetTwoTap($("assessDeleteBtn"));
    resetTwoTap($("ttDeleteBtn"));
    resetTwoTap($("planDeleteBtn"));
  }

  /* --- Semesters --- */
  function openSemesterModal() {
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
    el.innerHTML = sems.map((s) => `
      <div class="sem-row">
        <div class="sem-row__info">
          <strong>${escapeHtml(s.name)} ${s.isActive ? `<span class="badge badge--done">Active</span>` : s.archived ? `<span class="badge badge--later">Archived</span>` : ""}</strong>
          <small>${escapeHtml([s.startDate, s.endDate].filter(Boolean).join(" → ") || "No date range")}</small>
        </div>
        <div class="sem-row__actions">
          ${!s.isActive && !s.archived ? `<button type="button" class="btn btn--secondary btn--xs" data-sem-activate="${escapeHtml(s.id)}">Set active</button>` : ""}
          <button type="button" class="btn btn--secondary btn--xs" data-sem-edit="${escapeHtml(s.id)}">Edit</button>
          <button type="button" class="btn btn--secondary btn--xs" data-sem-archive="${escapeHtml(s.id)}">${s.archived ? "Unarchive" : "Archive"}</button>
          <button type="button" class="btn btn--danger-soft btn--xs" data-sem-delete="${escapeHtml(s.id)}">Delete</button>
        </div>
      </div>
    `).join("");

    // Wire two-tap delete on semester row buttons
    el.querySelectorAll("[data-sem-delete]").forEach((btn) => {
      wireTwoTapDelete(btn, "Delete", () => deleteSemester(btn.dataset.semDelete));
    });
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
          if (s.id !== targetRef.id && s.isActive) {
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
        batch.update(db.collection("semesters").doc(s.id), {
          isActive: s.id === semId,
          ...(s.id === semId ? { archived: false } : {})
        });
      });
      await batch.commit();
      state.selectedSemesterId = semId;
      await syncProfileActiveSemester();
      toast("Active semester updated", "success");
    } catch (err) {
      toast("Couldn't switch semester", "error");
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
      toast("Couldn't update semester", "error");
    }
  }

  async function deleteSemester(semId) {
    try {
      const batch = db.batch();
      batch.delete(db.collection("semesters").doc(semId));
      const removedSubjIds = new Set();
      state.mySubjects.filter((s) => s.semesterId === semId).forEach((s) => {
        removedSubjIds.add(s.id);
        batch.delete(db.collection("subjects").doc(s.id));
      });
      state.myTimetable.filter((t) => t.semesterId === semId || removedSubjIds.has(t.subjectId)).forEach((t) => {
        batch.delete(db.collection("timetableSlots").doc(t.id));
      });
      state.myAssessments.filter((a) => a.semesterId === semId).forEach((a) => {
        batch.delete(db.collection("assessments").doc(a.id));
        batch.delete(db.collection("privateScores").doc(a.id));
      });
      await batch.commit();
      if (state.selectedSemesterId === semId) state.selectedSemesterId = "";
      await syncProfileActiveSemester();
      toast("Semester deleted", "success");
    } catch (err) {
      toast("Couldn't delete semester", "error");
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
    try {
      const batch = db.batch();
      batch.delete(db.collection("subjects").doc(subjId));
      state.myAssessments.filter((a) => a.subjectId === subjId).forEach((a) => {
        batch.delete(db.collection("assessments").doc(a.id));
        batch.delete(db.collection("privateScores").doc(a.id));
      });
      state.myTimetable.filter((t) => t.subjectId === subjId).forEach((t) => {
        batch.delete(db.collection("timetableSlots").doc(t.id));
      });
      await batch.commit();
      toast("Subject deleted", "success");
      closeModal();
    } catch (err) {
      toast("Couldn't delete subject", "error");
    }
  }

  /* --- Assessments --- */
  function renderDraftChecklist() {
    const container = $("assessChecklistItems");
    if (!draftChecklist.length) {
      container.innerHTML = "";
      return;
    }
    container.innerHTML = draftChecklist.map((item, idx) => `
      <div class="dynamic-row">
        <button type="button" class="check-btn check-btn--square ${item.done ? "is-checked" : ""}" data-draft-toggle="${idx}" aria-label="Toggle step">${CHECK_SVG}</button>
        <input type="text" data-draft-edit="${idx}" value="${escapeHtml(item.text)}" maxlength="80" />
        <button type="button" class="icon-btn icon-btn--ghost" data-draft-remove="${idx}" aria-label="Remove item">✕</button>
      </div>
    `).join("");
  }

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
    $("assessNewCheckInput").value = "";

    if (opts.editId) {
      const a = state.myAssessments.find((x) => x.id === opts.editId);
      if (!a) return;
      $("assessModalTitle").textContent = "Edit Assessment";
      $("assessEditId").value = a.id;
      $("assessSubjectSelect").value = a.subjectId;
      $("assessTypeSelect").value = a.type || "Assignment";
      $("assessModeSelect").value = a.mode || "Individual";
      $("assessTitleInput").value = a.title || "";
      $("assessDueDateInput").value = a.dueDate || toDateInputValue(new Date());
      $("assessDueTimeInput").value = a.dueTime || "23:59";
      $("assessPlatformInput").value = a.platform || "";
      $("assessWeightInput").value = a.weightage != null && a.weightage !== "" ? a.weightage : "";
      $("assessStatusSelect").value = a.status || "Not started";
      $("assessScoreInput").value = state.myPrivateScores[a.id]?.score || "";
      $("assessNotesInput").value = a.notes || "";
      $("assessPrivateToggle").checked = !!a.isPrivate;
      draftChecklist = (Array.isArray(a.checklist) ? a.checklist : []).map((i) => ({
        id: i.id || makeId(),
        text: i.text || "",
        done: !!i.done
      }));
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
      $("assessPlatformInput").value = "";
      $("assessWeightInput").value = "";
      $("assessStatusSelect").value = "Not started";
      $("assessScoreInput").value = "";
      $("assessNotesInput").value = "";
      $("assessPrivateToggle").checked = false;
      draftChecklist = [];
      $("assessDeleteBtn").classList.add("hidden");
    }

    renderDraftChecklist();
    openModal("assessmentModal");
  }

  async function saveAssessment(e) {
    e.preventDefault();
    const uid = getMyUid();
    if (!uid) return;

    const pendingCheck = $("assessNewCheckInput").value.trim();
    if (pendingCheck) {
      draftChecklist.push({ id: makeId(), text: pendingCheck, done: false });
      $("assessNewCheckInput").value = "";
    }

    const editId = $("assessEditId").value;
    const subjId = $("assessSubjectSelect").value;
    const subj = state.mySubjects.find((s) => s.id === subjId);
    const weightRaw = $("assessWeightInput").value.trim();
    const scoreVal = $("assessScoreInput").value.trim();

    const data = {
      ownerUid: uid,
      semesterId: subj ? subj.semesterId : state.selectedSemesterId,
      subjectId: subjId,
      type: $("assessTypeSelect").value,
      mode: $("assessModeSelect").value,
      title: $("assessTitleInput").value.trim(),
      dueDate: $("assessDueDateInput").value,
      dueTime: $("assessDueTimeInput").value || "23:59",
      platform: $("assessPlatformInput").value.trim(),
      weightage: weightRaw !== "" ? parseFloat(weightRaw) : null,
      status: $("assessStatusSelect").value,
      checklist: draftChecklist.filter((i) => i.text && i.text.trim()),
      notes: $("assessNotesInput").value.trim(),
      isPrivate: !!$("assessPrivateToggle").checked,
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    };

    try {
      const ref = editId ? db.collection("assessments").doc(editId) : db.collection("assessments").doc();
      const batch = db.batch();
      if (editId) batch.update(ref, data);
      else {
        data.createdAt = firebase.firestore.FieldValue.serverTimestamp();
        batch.set(ref, data);
      }

      // Store exact score separately in owner-only privateScores collection
      const scoreRef = db.collection("privateScores").doc(ref.id);
      if (scoreVal) {
        batch.set(scoreRef, {
          ownerUid: uid,
          assessmentId: ref.id,
          score: scoreVal,
          updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        });
      } else if (state.myPrivateScores[ref.id]) {
        batch.delete(scoreRef);
      }

      await batch.commit();
      toast(editId ? "Assessment updated" : "Assessment added", "success");
      closeModal();
    } catch (err) {
      toast("Couldn't save assessment: " + (err.message || err), "error");
    }
  }

  async function deleteAssessment(id) {
    try {
      const batch = db.batch();
      batch.delete(db.collection("assessments").doc(id));
      batch.delete(db.collection("privateScores").doc(id));
      await batch.commit();
      toast("Assessment deleted", "success");
      closeModal();
    } catch (err) {
      toast("Couldn't delete assessment", "error");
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

  async function toggleChecklistSubItem(assessId, idx) {
    const a = state.myAssessments.find((x) => x.id === assessId);
    if (!a || a.ownerUid !== getMyUid()) return;
    const list = (Array.isArray(a.checklist) ? a.checklist : []).map((i) => ({ ...i }));
    if (!list[idx]) return;
    list[idx].done = !list[idx].done;
    try {
      await db.collection("assessments").doc(assessId).update({
        checklist: list,
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      });
    } catch (err) {
      toast("Couldn't update checklist", "error");
    }
  }

  /* --- Timetable Slots --- */
  function openTimetableModal(slotId = null) {
    const uid = getMyUid();
    const subjects = getSubjectsFor(uid, null);
    if (!subjects.length) {
      toast("Add a subject first", "error");
      openSubjectModal();
      return;
    }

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
      $("ttTypeSelect").value = slot.type || "Lecture";
      $("ttDaySelect").value = String(slot.dayOfWeek);
      $("ttStartInput").value = slot.startTime || "08:00";
      $("ttEndInput").value = slot.endTime || "10:00";
      $("ttRoomInput").value = slot.room || "";
      $("ttLecturerInput").value = slot.lecturer || "";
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
      type: $("ttTypeSelect").value,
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
      toast("Couldn't save class slot", "error");
    }
  }

  async function deleteTimetableSlot(id) {
    try {
      await db.collection("timetableSlots").doc(id).delete();
      toast("Class deleted", "success");
      closeModal();
    } catch (err) {
      toast("Couldn't delete class", "error");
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
      toast("Couldn't save course", "error");
    }
  }

  async function deletePlannedCourse(id) {
    try {
      await db.collection("plannedCourses").doc(id).delete();
      toast("Course removed", "success");
      closeModal();
    } catch (err) {
      toast("Couldn't delete course", "error");
    }
  }

  /* --- GPA Private Memo --- */
  async function saveGpaMemo(e) {
    e.preventDefault();
    const uid = getMyUid();
    if (!uid) return;
    const data = {
      ownerUid: uid,
      gpaTarget: $("gpaTargetInput").value.trim(),
      gpaCurrent: $("gpaCurrentInput").value.trim(),
      gpaMemo: $("gpaMemoInput").value.trim(),
      updatedAt: firebase.firestore.FieldValue.serverTimestamp()
    };
    try {
      await db.collection("privateSettings").doc(uid).set(data, { merge: true });
      toast("Private memo saved", "success");
    } catch (err) {
      toast("Couldn't save memo", "error");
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
      toast("Couldn't update profile", "error");
    }
  }

  /* --- Sample Starter Data --- */
  async function loadExampleData() {
    const uid = getMyUid();
    if (!uid || loadingExample) return;
    loadingExample = true;
    try {
      const now = new Date();
      let semId = state.selectedSemesterId;
      const batch = db.batch();

      if (!semId || !state.mySemesters.some((s) => s.id === semId)) {
        const semRef = db.collection("semesters").doc();
        semId = semRef.id;
        state.mySemesters.forEach((s) => {
          if (s.isActive) batch.update(db.collection("semesters").doc(s.id), { isActive: false });
        });
        batch.set(semRef, {
          ownerUid: uid,
          name: "Sem 1 2026/2027",
          startDate: toDateInputValue(addDays(now, -30)),
          endDate: toDateInputValue(addDays(now, 90)),
          isActive: true,
          archived: false,
          createdAt: firebase.firestore.FieldValue.serverTimestamp(),
          updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        });
      }

      const subj1Ref = db.collection("subjects").doc();
      const subj2Ref = db.collection("subjects").doc();

      batch.set(subj1Ref, {
        ownerUid: uid,
        semesterId: semId,
        code: "CSC204",
        name: "Data Structures",
        credits: 3,
        color: "#3B49DF",
        lecturer: "Dr. Hafiz",
        section: "G1",
        links: [{ label: "e-Learning", url: "https://example.edu/lms" }],
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      });

      batch.set(subj2Ref, {
        ownerUid: uid,
        semesterId: semId,
        code: "NET201",
        name: "Computer Networks",
        credits: 3,
        color: "#0891B2",
        lecturer: "Pn. Farah",
        section: "S2",
        links: [{ label: "Lab Drive", url: "https://example.edu/drive" }],
        createdAt: firebase.firestore.FieldValue.serverTimestamp(),
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      });

      const todayDay = now.getDay();
      const altDay = (todayDay + 2) % 7;

      const slots = [
        { subjectId: subj1Ref.id, type: "Lecture", dayOfWeek: todayDay, startTime: "09:00", endTime: "11:00", room: "BK 3" },
        { subjectId: subj2Ref.id, type: "Lab", dayOfWeek: todayDay, startTime: "14:00", endTime: "16:00", room: "Net Lab 2" },
        { subjectId: subj1Ref.id, type: "Tutorial", dayOfWeek: altDay, startTime: "10:00", endTime: "11:00", room: "T4" },
        { subjectId: subj2Ref.id, type: "Lecture", dayOfWeek: altDay, startTime: "15:00", endTime: "17:00", room: "Hall B" }
      ];
      slots.forEach((s) => {
        batch.set(db.collection("timetableSlots").doc(), {
          ownerUid: uid,
          semesterId: semId,
          ...s,
          lecturer: "",
          createdAt: firebase.firestore.FieldValue.serverTimestamp(),
          updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        });
      });

      const assessDoneRef = db.collection("assessments").doc();
      const dues = [
        {
          ref: db.collection("assessments").doc(),
          subjectId: subj1Ref.id,
          type: "Lab",
          mode: "Individual",
          title: "Lab 3: Linked Lists Report",
          dueDate: toDateInputValue(addDays(now, 1)),
          dueTime: "23:59",
          platform: "LMS Upload",
          weightage: 10,
          status: "In progress",
          isPrivate: false,
          checklist: [
            { id: makeId(), text: "Export report as PDF", done: false },
            { id: makeId(), text: "Attach source code .zip", done: false }
          ],
          notes: "Example item — edit or delete anytime."
        },
        {
          ref: db.collection("assessments").doc(),
          subjectId: subj2Ref.id,
          type: "Quiz",
          mode: "Individual",
          title: "Quiz 1: OSI & TCP/IP Layers",
          dueDate: toDateInputValue(addDays(now, 2)),
          dueTime: "10:00",
          platform: "Room B3 (In-person)",
          weightage: 10,
          status: "Not started",
          isPrivate: false,
          checklist: [
            { id: makeId(), text: "Bring student card & pen", done: false },
            { id: makeId(), text: "Revise Ch 1–3 slides", done: false }
          ],
          notes: "Closed book, 30 minutes."
        },
        {
          ref: db.collection("assessments").doc(),
          subjectId: subj1Ref.id,
          type: "Presentation",
          mode: "Group",
          title: "Mini Project Pitch",
          dueDate: toDateInputValue(addDays(now, 5)),
          dueTime: "14:30",
          platform: "Lecture Hall A",
          weightage: 15,
          status: "Not started",
          isPrivate: false,
          checklist: [{ id: makeId(), text: "Upload final slides", done: false }],
          notes: "5 min pitch + 3 min Q&A."
        },
        {
          ref: assessDoneRef,
          subjectId: subj2Ref.id,
          type: "Assignment",
          mode: "Individual",
          title: "Subnetting Practice Sheet",
          dueDate: toDateInputValue(addDays(now, -2)),
          dueTime: "23:59",
          platform: "Hardcopy",
          weightage: 5,
          status: "Submitted / Done",
          isPrivate: false,
          checklist: [],
          notes: "Sample completed task with a private score."
        }
      ];

      dues.forEach((d) => {
        const ref = d.ref;
        const copy = { ...d };
        delete copy.ref;
        batch.set(ref, {
          ownerUid: uid,
          semesterId: semId,
          ...copy,
          createdAt: firebase.firestore.FieldValue.serverTimestamp(),
          updatedAt: firebase.firestore.FieldValue.serverTimestamp()
        });
      });

      batch.set(db.collection("privateScores").doc(assessDoneRef.id), {
        ownerUid: uid,
        assessmentId: assessDoneRef.id,
        score: "9/10",
        updatedAt: firebase.firestore.FieldValue.serverTimestamp()
      });

      await batch.commit();
      state.selectedSemesterId = semId;
      await syncProfileActiveSemester();
      toast("Example subjects, classes & dues loaded!", "success");
    } catch (err) {
      toast("Couldn't load example data: " + (err.message || err), "error");
    } finally {
      loadingExample = false;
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
    // Online / offline listeners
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
    $("dashLoadExampleBtn").addEventListener("click", loadExampleData);
    $("dashOpenTimetableBtn").addEventListener("click", () => {
      state.moreSubView = "timetable";
      switchTab("more");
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
        if (kind === "assessment") openAssessmentModal();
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
    $("loadExampleBtn").addEventListener("click", loadExampleData);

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
    $("calAddDueBtn").addEventListener("click", () => {
      openAssessmentModal({ dueDate: state.calSelectedDate });
    });
    document.querySelectorAll("#calFilterBar .filter-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        state.calFilter = chip.dataset.calFilter;
        renderCalendar();
      });
    });

    // Friends tab
    $("openFreeTimeBtn").addEventListener("click", () => {
      state.freeTimeOpen = !state.freeTimeOpen;
      if (state.freeTimeOpen && state.freeTimeMembers.size < 2) {
        state.freeTimeMembers.add(getMyUid());
        const firstFriend = getFriendsList()[0];
        if (firstFriend) state.freeTimeMembers.add(firstFriend.uid);
      }
      renderFriendsView();
    });
    $("closeFreeTimeBtn").addEventListener("click", () => {
      state.freeTimeOpen = false;
      renderFriendsView();
    });
    $("freeTimeDaySelect").addEventListener("change", renderFreeTimeResults);
    $("freeTimeMinGap").addEventListener("change", renderFreeTimeResults);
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
    $("moreSemestersBtn").addEventListener("click", openSemesterModal);
    $("moreLoadExampleBtn").addEventListener("click", loadExampleData);
    $("signOutBtn").addEventListener("click", async () => {
      if (!auth) return;
      await auth.signOut();
      toast("Signed out");
    });
    $("addTimetableSlotBtn").addEventListener("click", () => openTimetableModal());
    $("ttViewDayBtn").addEventListener("click", () => {
      state.ttViewMode = "day";
      renderTimetableSection();
    });
    $("ttViewGridBtn").addEventListener("click", () => {
      state.ttViewMode = "grid";
      renderTimetableSection();
    });
    $("addPlanCourseBtn").addEventListener("click", () => openPlannerModal());
    $("gpaNoteForm").addEventListener("submit", saveGpaMemo);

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
    $("assessAddCheckBtn").addEventListener("click", () => {
      const text = $("assessNewCheckInput").value.trim();
      if (!text) return;
      draftChecklist.push({ id: makeId(), text, done: false });
      $("assessNewCheckInput").value = "";
      renderDraftChecklist();
    });
    $("assessNewCheckInput").addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        $("assessAddCheckBtn").click();
      }
    });
    $("assessChecklistItems").addEventListener("click", (e) => {
      const tgl = e.target.closest("[data-draft-toggle]");
      if (tgl) {
        const idx = parseInt(tgl.dataset.draftToggle, 10);
        if (draftChecklist[idx]) draftChecklist[idx].done = !draftChecklist[idx].done;
        renderDraftChecklist();
        return;
      }
      const rm = e.target.closest("[data-draft-remove]");
      if (rm) {
        draftChecklist.splice(parseInt(rm.dataset.draftRemove, 10), 1);
        renderDraftChecklist();
      }
    });
    $("assessChecklistItems").addEventListener("input", (e) => {
      const ed = e.target.closest("[data-draft-edit]");
      if (ed) {
        const idx = parseInt(ed.dataset.draftEdit, 10);
        if (draftChecklist[idx]) draftChecklist[idx].text = ed.value;
      }
    });
    wireTwoTapDelete($("assessDeleteBtn"), "Delete", () => {
      const id = $("assessEditId").value;
      if (id) deleteAssessment(id);
    });

    $("timetableForm").addEventListener("submit", saveTimetableSlot);
    wireTwoTapDelete($("ttDeleteBtn"), "Delete", () => {
      const id = $("ttEditId").value;
      if (id) deleteTimetableSlot(id);
    });

    $("plannerForm").addEventListener("submit", savePlannedCourse);
    wireTwoTapDelete($("planDeleteBtn"), "Delete", () => {
      const id = $("planEditId").value;
      if (id) deletePlannedCourse(id);
    });

    $("profileForm").addEventListener("submit", saveProfile);

    // Event delegation for dynamically rendered lists
    document.body.addEventListener("click", (e) => {
      const toggleDone = e.target.closest("[data-toggle-done]");
      if (toggleDone) {
        e.stopPropagation();
        toggleAssessmentDone(toggleDone.dataset.toggleDone);
        return;
      }
      const toggleCheck = e.target.closest("[data-toggle-check]");
      if (toggleCheck) {
        e.stopPropagation();
        toggleChecklistSubItem(toggleCheck.dataset.toggleCheck, parseInt(toggleCheck.dataset.checkIdx, 10));
        return;
      }
      const openAssess = e.target.closest("[data-open-assess]");
      if (openAssess) {
        openAssessmentModal({ editId: openAssess.dataset.openAssess });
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
      const editSlot = e.target.closest("[data-edit-slot]");
      if (editSlot) {
        openTimetableModal(editSlot.dataset.editSlot);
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
      const ftMember = e.target.closest("[data-ft-member]");
      if (ftMember) {
        const uid = ftMember.dataset.ftMember;
        if (state.freeTimeMembers.has(uid)) state.freeTimeMembers.delete(uid);
        else state.freeTimeMembers.add(uid);
        renderFreeTimeControls();
        renderFreeTimeResults();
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
    initFirebase();
  });
})();
