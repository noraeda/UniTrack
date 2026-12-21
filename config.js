/**
 * UniTrack Configuration
 * ---------------------------------------------------------
 * Edit this file with your own Firebase Web App config and
 * customize appName, appDomain, or allowSelfSignup anytime.
 */
window.APP_CONFIG = {
  // Display name shown across the UI and tab title
  appName: "UniTrack",

  // Synthetic domain appended silently to usernames for Firebase Auth
  // (e.g. typing "aina" signs in as "aina@unitrack.app")
  appDomain: "unitrack.app",

  // true  = friends can create their own accounts from the sign-in screen
  // false = only accounts you create manually in Firebase Auth can sign in
  allowSelfSignup: true,

  // Subject accent color swatches (users pick one per subject)
  subjectColors: [
    "#3B49DF", // Royal Indigo
    "#2563EB", // Sapphire
    "#0891B2", // Cyan Teal
    "#0F766E", // Deep Teal
    "#1E7E4A", // Emerald
    "#65A30D", // Olive Lime
    "#B26A00", // Amber
    "#D9480F", // Burnt Orange
    "#C62828", // Crimson
    "#BE185D", // Rose Berry
    "#7C3AED", // Violet
    "#475569"  // Slate
  ],

  // Hours range evaluated by the Common Free Time Finder
  freeTimeStartHour: 8,  // 08:00
  freeTimeEndHour: 20,   // 20:00

  // Paste your Firebase Project -> Web App config below:
  firebase: {
    apiKey: "AIzaSyAoeByjn-KqBKxx1xACGdxfMda75vF7Y3Q",
    authDomain: "unitrack-84a30.firebaseapp.com",
    projectId: "unitrack-84a30",
    storageBucket: "unitrack-84a30.firebasestorage.app",
    messagingSenderId: "465645871413",
    appId: "1:465645871413:web:fdc0b7b3ca2b647b946c7c"
  }
};
