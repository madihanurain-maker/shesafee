/* ==========================================================
   SheSafe: script.js
   All the app logic, written in plain (vanilla) JavaScript.

   Data structures used (important for viva):
     1. Array               -> trusted contacts list (max 5)
     2. Array of Objects    -> police stations & national helplines
     3. FIFO Queue (class)  -> SOS alert history log
     4. localStorage        -> saves contacts, alert log & settings

   Browser APIs used (no paid services):
     Geolocation API, Web Audio API, Vibration API, Clipboard API,
     URL schemes: https://wa.me/, sms:, tel:
   ========================================================== */

"use strict";

/* ----------------------------------------------------------
   SECTION 1: CONSTANTS & SETTINGS
   ---------------------------------------------------------- */
const MAX_CONTACTS = 5;            // maximum trusted contacts allowed
const COUNTDOWN_SECONDS = 3;       // seconds before SOS fires (time to cancel)
const RING_LENGTH = 641;           // circumference of the SVG ring (2 x PI x 102)
const FAKE_CALL_DELAY = 5;         // seconds before the fake call rings
const FAKE_CALLER = { name: "Mom", label: "mobile" };   // change if you like

// Demo location: Guru Nanak Dev Engineering College (GNDEC), Bidar
// (accuracy is only used to size the radar circle; the screen shows "Demo")
const DEMO_LOCATION = { lat: 17.9104, lng: 77.5199, accuracy: 15 };

// Keys used to save data in localStorage
const STORAGE_KEYS = {
  contacts: "shesafe_contacts",
  alerts: "shesafe_alerts",
  demo: "shesafe_demo_mode",
  sound: "shesafe_sound_on",
  mode: "shesafe_trigger_mode"
};

/* ----------------------------------------------------------
   SECTION 2: DATA: ARRAY OF OBJECTS
   ---------------------------------------------------------- */

// National helplines (official all-India numbers)
const HELPLINES = [
  { number: "112",  name: "National Emergency", info: "Police, fire & ambulance (ERSS)" },
  { number: "181",  name: "Women Helpline",     info: "24x7 support for women in distress" },
  { number: "1091", name: "Women in Distress",  info: "Women helpline (police)" },
  { number: "100",  name: "Police",             info: "Police control room" }
];

// Police stations in Bidar.
// IMPORTANT: SAMPLE DATA for the project demo.
//  - phone: left "" until you confirm the real number from Bidar District Police.
//           While phone is empty, the Call button safely dials 112 instead.
//  - lat/lng: APPROXIMATE positions, used only for the radar and distance.
//  - Directions uses a Google Maps search by name, so it finds the real place.
const POLICE_STATIONS = [
  { name: "Bidar Town Police Station",      short: "Town PS",   area: "Old City, Bidar",       phone: "", lat: 17.9170, lng: 77.5260 },
  { name: "Women Police Station, Bidar",    short: "Women PS",  area: "Near SP Office, Bidar", phone: "", lat: 17.9135, lng: 77.5300 },
  { name: "Market Police Station, Bidar",   short: "Market PS", area: "Main Market, Bidar",    phone: "", lat: 17.9195, lng: 77.5225 },
  { name: "New Town Police Station, Bidar", short: "New Town",  area: "New Town, Bidar",       phone: "", lat: 17.9030, lng: 77.5330 }
];

// Sample contacts loaded only on the very first visit (dummy numbers)
const SAMPLE_CONTACTS = [
  { name: "Mother (sample)", phone: "919000000001", relation: "Mother" },
  { name: "Friend (sample)", phone: "919000000002", relation: "Friend" }
];

/* ----------------------------------------------------------
   SECTION 3: FIFO QUEUE CLASS (for the Alert Log)
   First In, First Out: new alerts join at the BACK (enqueue),
   the oldest alert leaves from the FRONT (dequeue).
   ---------------------------------------------------------- */
class AlertQueue {
  constructor(items) { this.items = items || []; }   // a plain array holds the queue
  enqueue(alert) { this.items.push(alert); }          // add to the back
  dequeue() { return this.isEmpty() ? null : this.items.shift(); } // remove from the front
  peek() { return this.isEmpty() ? null : this.items[0]; }         // look at the front
  isEmpty() { return this.items.length === 0; }
  size() { return this.items.length; }
  clear() { this.items = []; }
  toArray() { return [...this.items]; }               // copy, front -> back
}

/* ----------------------------------------------------------
   SECTION 4: APP STATE
   ---------------------------------------------------------- */
let contacts = [];                  // ARRAY of contact objects
let alertQueue = new AlertQueue();  // FIFO QUEUE of alerts
let currentLocation = null;         // { lat, lng, accuracy, time, source }
let demoMode = false;
let soundOn = true;                 // SOS beep / siren sound on or off
let triggerMode = "tap";            // "tap" (tap + countdown) or "hold" (press & hold)
let countdownTimer = null;
let activeAlertId = null;
let audioCtx = null;
let sirenNodes = null;              // running Loud Siren (oscillators)
let fakeCallTimer = null;           // waiting time before fake call rings
let ringtoneTimer = null;           // repeating ringtone
let callClock = null;               // call duration timer
let currentView = "view-home";

/* ----------------------------------------------------------
   SECTION 5: SMALL HELPERS
   ---------------------------------------------------------- */
const $ = (id) => document.getElementById(id);

function saveData(key, value) {
  try { localStorage.setItem(key, JSON.stringify(value)); }
  catch (err) { console.warn("Could not save to localStorage:", err); }
}

function loadData(key, fallback) {
  try {
    const text = localStorage.getItem(key);
    return text === null ? fallback : JSON.parse(text);
  } catch (err) { return fallback; }
}

// Floating toast message (used instead of alert() popups)
function showToast(message) {
  const toast = $("toast");
  toast.textContent = message;
  toast.classList.add("show");
  clearTimeout(showToast.timer);
  showToast.timer = setTimeout(() => toast.classList.remove("show"), 2600);
}

// Make text safe before putting it inside HTML
function escapeHTML(text) {
  const div = document.createElement("div");
  div.textContent = text;
  return div.innerHTML;
}

function mapLink(lat, lng) { return "https://maps.google.com/?q=" + lat + "," + lng; }

function directionsLink(placeName) {
  return "https://www.google.com/maps/search/?api=1&query=" + encodeURIComponent(placeName);
}

function formatTime(date) {
  return new Date(date).toLocaleString("en-IN", {
    day: "2-digit", month: "short", year: "numeric",
    hour: "2-digit", minute: "2-digit", second: "2-digit"
  });
}

function digitsOnly(phone) { return String(phone).replace(/\D/g, ""); }

function isIOS() { return /iPad|iPhone|iPod/.test(navigator.userAgent); }

// Scroll the app's content area to a card (without moving the whole page)
function scrollToCard(el) {
  $("content").scrollTo({ top: el.offsetTop - 12, behavior: "smooth" });
}

function vibrate(pattern) { if (navigator.vibrate) navigator.vibrate(pattern); }

// Distance between two GPS points in km (Haversine formula)
function distanceKm(lat1, lng1, lat2, lng2) {
  const R = 6371;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a = Math.sin(dLat / 2) ** 2 +
            Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// East/North offset in km between two points (for drawing on the radar)
function offsetKm(from, to) {
  const kmPerDegLat = 110.57;
  const kmPerDegLng = 111.32 * Math.cos((from.lat * Math.PI) / 180);
  return {
    east: (to.lng - from.lng) * kmPerDegLng,
    north: (to.lat - from.lat) * kmPerDegLat
  };
}

/* ----------------------------------------------------------
   SECTION 6: SOUND: Web Audio API (no MP3 files needed)
   ---------------------------------------------------------- */
function getAudio() {
  if (!audioCtx) {
    const AudioClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioClass) return null;
    audioCtx = new AudioClass();
  }
  if (audioCtx.state === "suspended") audioCtx.resume();
  return audioCtx;
}

// One beep. force = true plays even if the sound toggle is off
function beep(frequency = 880, duration = 0.25, type = "square", force = false) {
  if (!soundOn && !force) return;
  const ctx = getAudio();
  if (!ctx) return;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.value = frequency;
  gain.gain.setValueAtTime(0.22, ctx.currentTime);
  gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start();
  osc.stop(ctx.currentTime + duration);
}

// Short alarm burst when SOS becomes active
function playSOSAlarm() {
  for (let i = 0; i < 6; i++) {
    setTimeout(() => beep(i % 2 === 0 ? 1200 : 800, 0.3), i * 320);
  }
}

function setupSoundToggle() {
  soundOn = loadData(STORAGE_KEYS.sound, true);
  updateSoundButton();
  $("soundToggle").addEventListener("click", () => {
    soundOn = !soundOn;
    saveData(STORAGE_KEYS.sound, soundOn);
    updateSoundButton();
    if (soundOn) beep(660, 0.12);
    showToast(soundOn ? "SOS sound on" : "SOS sound muted (silent mode)");
  });
}

function updateSoundButton() {
  const btn = $("soundToggle");
  btn.classList.toggle("on", soundOn);
  btn.setAttribute("aria-pressed", soundOn);
  $("soundLabel").textContent = soundOn ? "Sound on" : "Silent";
}

/* ----------------------------------------------------------
   SECTION 7: NAVIGATION with slide transitions
   ---------------------------------------------------------- */
const VIEW_ORDER = ["view-home", "view-contacts", "view-police", "view-log"];

function setupTabs() {
  document.querySelectorAll(".tab").forEach((tab) => {
    tab.addEventListener("click", () => showView(tab.dataset.view));
  });
}

function showView(viewId) {
  if (viewId === currentView) return;
  // Slide in from the right when moving forward, from the left when going back
  const forward = VIEW_ORDER.indexOf(viewId) > VIEW_ORDER.indexOf(currentView);
  document.querySelectorAll(".view").forEach((v) => v.classList.remove("active", "slide-left", "slide-right"));
  document.querySelectorAll(".tab").forEach((t) => t.classList.toggle("active", t.dataset.view === viewId));
  $(viewId).classList.add("active", forward ? "slide-left" : "slide-right");
  $("content").scrollTop = 0;
  currentView = viewId;
}

/* ----------------------------------------------------------
   SECTION 8: LOCATION (real GPS + demo fallback)
   ---------------------------------------------------------- */
function getLocation() {
  return new Promise((resolve, reject) => {
    if (demoMode) {
      resolve({ ...DEMO_LOCATION, time: Date.now(), source: "demo" });
      return;
    }
    if (!("geolocation" in navigator)) {
      reject(new Error("This browser does not support GPS location."));
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => resolve({
        lat: Number(pos.coords.latitude.toFixed(6)),
        lng: Number(pos.coords.longitude.toFixed(6)),
        accuracy: Math.round(pos.coords.accuracy),
        time: Date.now(),
        source: "gps"
      }),
      (err) => reject(err),
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
    );
  });
}

function updateLocationUI(loc) {
  currentLocation = loc;
  $("latVal").textContent = loc.lat.toFixed(4);
  $("lngVal").textContent = loc.lng.toFixed(4);
  // Demo mode has no real GPS reading, so no accuracy number is shown
  $("accVal").textContent = loc.source === "demo" ? "Demo" : "± " + loc.accuracy + " m";

  const source = $("locSource");
  source.textContent = loc.source === "demo" ? "Demo location" : "Live GPS";
  source.className = "tag " + (loc.source === "demo" ? "demo" : "live");

  const mapBtn = $("btnMap");
  mapBtn.href = mapLink(loc.lat, loc.lng);
  mapBtn.classList.remove("disabled");

  renderPolice();
  renderRadar();
}

async function refreshLocation() {
  $("locSource").textContent = "Locating…";
  $("locSource").className = "tag";
  try {
    const loc = await getLocation();
    updateLocationUI(loc);
    showToast(loc.source === "demo" ? "Demo campus location set" : "Live GPS location updated");
    return loc;
  } catch (err) {
    $("locSource").textContent = "GPS blocked";
    $("locSource").className = "tag warn";
    showToast("GPS unavailable (" + (err.message || "permission denied") + "). Try Demo Mode.");
    return null;
  }
}

function setupDemoToggle() {
  demoMode = loadData(STORAGE_KEYS.demo, false);
  $("demoToggle").checked = demoMode;
  $("demoToggle").addEventListener("change", (e) => {
    demoMode = e.target.checked;
    saveData(STORAGE_KEYS.demo, demoMode);
    refreshLocation();
  });
}

/* ----------------------------------------------------------
   SECTION 9: LIVE RADAR WIDGET
   Puts "you" in the centre and police stations around you,
   using their real direction (north = up, east = right).
   ---------------------------------------------------------- */
function renderRadar() {
  const origin = currentLocation || DEMO_LOCATION;

  // Position of every station relative to the user
  const points = POLICE_STATIONS.map((s) => {
    const off = offsetKm(origin, s);
    return { ...s, east: off.east, north: off.north, km: Math.hypot(off.east, off.north) };
  });

  // Radar range: a little more than the farthest station, rounded up to 0.5 km
  const farthest = Math.max(...points.map((p) => p.km));
  const range = Math.max(1, Math.ceil((farthest * 1.2) / 0.5) * 0.5);
  const nearest = points.reduce((a, b) => (a.km < b.km ? a : b));

  $("radarPins").innerHTML = points.map((p) => {
    // Scale to radar: centre is 50%, edge is 0% / 100%. Keep pins inside the circle (max 42%).
    let x = (p.east / range) * 50;
    let y = (p.north / range) * 50;
    const len = Math.hypot(x, y);
    if (len > 42) { x = (x / len) * 42; y = (y / len) * 42; }
    return '<a class="pin' + (p === nearest ? " nearest" : "") + '" style="left:' + (50 + x) + '%;top:' + (50 - y) +
           '%" href="' + directionsLink(p.name) + '" target="_blank" rel="noopener" title="' + p.name + '">' +
           '<span class="pin-dot"></span><span class="pin-label">' + p.short + " · " + p.km.toFixed(1) + "km</span></a>";
  }).join("");

  // Accuracy circle: diameter shown relative to radar range (min 8%, max 100%)
  const accKm = (currentLocation ? currentLocation.accuracy : DEMO_LOCATION.accuracy) / 1000;
  const accPct = Math.min(100, Math.max(8, (accKm / range) * 100));
  $("radarAccuracy").style.width = accPct + "%";
  $("radarAccuracy").style.height = accPct + "%";

  $("radarScale").textContent = "range " + range + " km";
  $("nearVal").textContent = nearest.short + " ~" + nearest.km.toFixed(1) + " km (est.)";
}

/* ----------------------------------------------------------
   SECTION 10: SOS: countdown ring, tap / hold, trigger, stop
   ---------------------------------------------------------- */

// Fill the SVG ring. fraction 0 = empty, 1 = full; seconds = animation time
function setRing(fraction, seconds) {
  const ring = $("ringProgress");
  ring.style.transition = seconds ? "stroke-dashoffset " + seconds + "s linear" : "none";
  ring.style.strokeDashoffset = RING_LENGTH * (1 - fraction);
}

function setupTriggerMode() {
  triggerMode = loadData(STORAGE_KEYS.mode, "tap");
  document.querySelectorAll(".seg").forEach((seg) => {
    seg.addEventListener("click", () => {
      if (countdownTimer || activeAlertId) return showToast("Finish the current SOS first");
      triggerMode = seg.dataset.mode;
      saveData(STORAGE_KEYS.mode, triggerMode);
      updateModeUI();
    });
  });
  updateModeUI();
}

function updateModeUI() {
  document.querySelectorAll(".seg").forEach((seg) => {
    const on = seg.dataset.mode === triggerMode;
    seg.classList.toggle("active", on);
    seg.setAttribute("aria-checked", on);
  });
  resetSOSButton();
}

// TAP mode: a click starts the countdown
function onSOSClick() {
  getAudio();                                  // unlock sound on this tap
  if (activeAlertId) {                         // already active: jump to dispatch
    scrollToCard($("dispatchCard"));
    return;
  }
  if (triggerMode === "tap" && !countdownTimer) startCountdown();
}

// HOLD mode: pressing starts the countdown, letting go early cancels it
function onSOSPressStart(e) {
  if (triggerMode !== "hold" || activeAlertId || countdownTimer) return;
  e.preventDefault();
  getAudio();
  $("sosBtn").classList.add("pressed");
  startCountdown();
}

function onSOSPressEnd() {
  $("sosBtn").classList.remove("pressed");
  if (triggerMode === "hold" && countdownTimer) cancelCountdown("Released early. SOS cancelled.");
}

function startCountdown() {
  let secondsLeft = COUNTDOWN_SECONDS;

  $("sosStage").classList.add("counting");
  $("sosText").textContent = secondsLeft;
  $("sosSub").textContent = triggerMode === "hold" ? "Keep holding…" : "Sending SOS…";
  $("sosHint").textContent = triggerMode === "hold" ? "Let go to cancel." : "Tap CANCEL if this was a mistake.";
  if (triggerMode === "tap") $("cancelBtn").classList.remove("hidden");
  $("flash").classList.add("on");

  setRing(0, 0);
  // Force the browser to apply the empty ring before animating to full
  void $("ringProgress").getBoundingClientRect();
  setRing(1, COUNTDOWN_SECONDS);

  beep(880, 0.3);
  vibrate(200);

  countdownTimer = setInterval(() => {
    secondsLeft--;
    if (secondsLeft > 0) {
      $("sosText").textContent = secondsLeft;
      beep(880, 0.3);
      vibrate(200);
    } else {
      stopCountdownUI();
      triggerSOS();
    }
  }, 1000);
}

function stopCountdownUI() {
  clearInterval(countdownTimer);
  countdownTimer = null;
  $("sosStage").classList.remove("counting");
  $("cancelBtn").classList.add("hidden");
  $("flash").classList.remove("on");
}

function cancelCountdown(message) {
  stopCountdownUI();
  setRing(0, 0.3);
  resetSOSButton();
  showToast(message || "SOS cancelled");
}

function resetSOSButton() {
  $("sosStage").classList.remove("active");
  $("sosText").textContent = "SOS";
  $("sosSub").textContent = triggerMode === "hold" ? "Hold for 3 sec" : "Tap for help";
  $("sosHint").textContent = triggerMode === "hold"
    ? "Press and hold 3 seconds. Let go to cancel."
    : "Tap once. You get 3 seconds to cancel.";
}

// The SOS actually fires here
async function triggerSOS() {
  playSOSAlarm();
  vibrate([500, 200, 500, 200, 500]);

  // 1. Create the alert object and ENQUEUE it straight away
  const alert = {
    id: "SOS-" + Date.now().toString().slice(-6),
    timestamp: Date.now(),
    lat: null, lng: null, mapLink: "", source: "",
    status: "Active"
  };
  alertQueue.enqueue(alert);
  activeAlertId = alert.id;
  saveData(STORAGE_KEYS.alerts, alertQueue.toArray());

  // 2. Switch the whole app to crimson alert mode
  $("app").classList.add("alert-mode");
  $("sosStage").classList.add("active");
  $("sosBanner").classList.remove("hidden");
  $("sosBannerId").textContent = alert.id + " · getting location…";
  $("statusText").textContent = "SOS ACTIVE";
  $("statusPill").className = "status-pill danger";
  $("sosText").textContent = "SOS";
  $("sosSub").textContent = "Alert active";
  $("sosHint").textContent = "Send the alert below to your trusted contacts.";
  $("dispatchCard").classList.remove("hidden");
  buildAlertMessage();
  renderLog();

  // 3. Capture location (GPS, else last known, else demo)
  let loc;
  try {
    loc = await getLocation();
  } catch (err) {
    loc = currentLocation || { ...DEMO_LOCATION, time: Date.now(), source: "demo" };
    showToast("GPS blocked. Using " + (currentLocation ? "last known" : "demo campus") + " location.");
  }
  updateLocationUI(loc);

  // 4. Store the location inside the queued alert
  alert.lat = loc.lat;
  alert.lng = loc.lng;
  alert.mapLink = mapLink(loc.lat, loc.lng);
  alert.source = loc.source;
  saveData(STORAGE_KEYS.alerts, alertQueue.toArray());

  if (activeAlertId === alert.id) {
    $("sosBannerId").textContent = alert.id + " · location captured";
    buildAlertMessage();
  }
  renderLog();
  scrollToCard($("dispatchCard"));
}

// "Stop / I Am Safe"
function markSafe() {
  const alert = alertQueue.toArray().find((a) => a.id === activeAlertId);
  if (alert) alert.status = "Resolved";
  saveData(STORAGE_KEYS.alerts, alertQueue.toArray());
  activeAlertId = null;

  $("app").classList.remove("alert-mode");
  $("sosBanner").classList.add("hidden");
  $("statusText").textContent = "SAFE";
  $("statusPill").className = "status-pill safe";
  $("dispatchCard").classList.add("hidden");
  setRing(0, 0.4);
  resetSOSButton();
  renderLog();
  beep(523, 0.15, "sine");
  setTimeout(() => beep(784, 0.25, "sine"), 180);
  showToast("Marked safe. Let your contacts know you are OK.");
}

/* ----------------------------------------------------------
   SECTION 11: SENDING THE ALERT (WhatsApp / SMS / Copy)
   ---------------------------------------------------------- */
function buildAlertMessage() {
  let text = "EMERGENCY SOS! I need help immediately.\n";
  if (currentLocation && activeAlertId) {
    text += "My live location: " + mapLink(currentLocation.lat, currentLocation.lng) + "\n";
    text += "(Lat " + currentLocation.lat + ", Lng " + currentLocation.lng + ")\n";
  } else {
    text += "Location: fetching…\n";
  }
  text += "Time: " + formatTime(Date.now()) + "\n";
  text += "Sent from SheSafe Women Safety App.";
  $("alertMessage").value = text;
  renderContactSendList();
  return text;
}

function sendWhatsApp(phone) {
  const text = encodeURIComponent($("alertMessage").value);
  const url = phone ? "https://wa.me/" + digitsOnly(phone) + "?text=" + text
                    : "https://wa.me/?text=" + text;
  window.open(url, "_blank");
}

function sendSMS(phoneList) {
  const body = encodeURIComponent($("alertMessage").value);
  const separator = isIOS() ? "&" : "?";          // iPhone uses &body=
  const numbers = phoneList.map((p) => "+" + digitsOnly(p)).join(",");
  window.location.href = "sms:" + numbers + separator + "body=" + body;
}

async function copyMessage() {
  const text = $("alertMessage").value;
  try {
    await navigator.clipboard.writeText(text);
  } catch (err) {
    // Fallback for older browsers / non-https pages
    const box = $("alertMessage");
    box.removeAttribute("readonly");
    box.select();
    document.execCommand("copy");
    box.setAttribute("readonly", "");
  }
  showToast("Alert message & GPS link copied!");
}

function renderContactSendList() {
  const list = $("contactSendList");
  if (contacts.length === 0) {
    list.innerHTML = '<li class="muted">No trusted contacts yet. Add them in the Contacts tab.</li>';
    return;
  }
  list.innerHTML = contacts.map((c, i) =>
    '<li><span>' + escapeHTML(c.name) + ' <small class="muted">(' + escapeHTML(c.relation) + ')</small></span>' +
    '<span class="btn-row">' +
      '<button class="btn btn-whatsapp btn-small" data-wa="' + i + '">WA</button>' +
      '<button class="btn btn-sms btn-small" data-sms="' + i + '">SMS</button>' +
      '<a class="btn btn-glass btn-small" href="tel:+' + digitsOnly(c.phone) + '">Call</a>' +
    '</span></li>'
  ).join("");
}

/* ----------------------------------------------------------
   SECTION 12: QUICK SAFETY TOOLS
   ---------------------------------------------------------- */

/* --- 12a. Fake incoming call (helps you leave an uncomfortable situation) --- */
function onFakeCallButton() {
  getAudio();
  const tool = $("btnFakeCall");
  if (fakeCallTimer) {                         // tapped again while waiting = cancel
    clearTimeout(fakeCallTimer);
    fakeCallTimer = null;
    tool.classList.remove("waiting");
    $("fakeCallSub").textContent = "Rings in " + FAKE_CALL_DELAY + "s";
    return showToast("Fake call cancelled");
  }
  tool.classList.add("waiting");
  $("fakeCallSub").textContent = "Ringing soon…";
  showToast("Fake call in " + FAKE_CALL_DELAY + " seconds. Put your phone away.");
  fakeCallTimer = setTimeout(showFakeCall, FAKE_CALL_DELAY * 1000);
}

function showFakeCall() {
  fakeCallTimer = null;
  $("btnFakeCall").classList.remove("waiting");
  $("fakeCallSub").textContent = "Rings in " + FAKE_CALL_DELAY + "s";

  $("fcName").textContent = FAKE_CALLER.name;
  $("fcAvatar").textContent = FAKE_CALLER.name.charAt(0);
  $("fcNumber").textContent = FAKE_CALLER.label;
  $("fcStatus").textContent = "Incoming call…";
  $("fcRinging").classList.remove("hidden");
  $("fcInCall").classList.add("hidden");
  $("fakeCall").classList.remove("hidden", "in-call");

  // Ringtone: two-tone ring every 2 seconds (always plays, even in silent SOS mode)
  const ring = () => {
    beep(440, 0.4, "sine", true);
    beep(480, 0.4, "sine", true);
    setTimeout(() => { beep(440, 0.4, "sine", true); beep(480, 0.4, "sine", true); }, 500);
    vibrate([400, 100, 400]);
  };
  ring();
  ringtoneTimer = setInterval(ring, 2000);
}

function acceptFakeCall() {
  stopRingtone();
  $("fakeCall").classList.add("in-call");
  $("fcRinging").classList.add("hidden");
  $("fcInCall").classList.remove("hidden");
  let seconds = 0;
  $("fcStatus").textContent = "00:00";
  callClock = setInterval(() => {
    seconds++;
    const mm = String(Math.floor(seconds / 60)).padStart(2, "0");
    const ss = String(seconds % 60).padStart(2, "0");
    $("fcStatus").textContent = mm + ":" + ss;
  }, 1000);
}

function endFakeCall() {
  stopRingtone();
  clearInterval(callClock);
  callClock = null;
  $("fakeCall").classList.add("hidden");
}

function stopRingtone() {
  clearInterval(ringtoneTimer);
  ringtoneTimer = null;
  vibrate(0);
}

/* --- 12b. Loud siren: rising/falling tone made with two oscillators --- */
function toggleSiren() {
  const tool = $("btnSiren");
  if (sirenNodes) {                            // already on -> turn off
    sirenNodes.osc.stop();
    sirenNodes.lfo.stop();
    sirenNodes = null;
    tool.classList.remove("on");
    tool.setAttribute("aria-pressed", "false");
    $("sirenSub").textContent = "Off";
    return;
  }
  const ctx = getAudio();
  if (!ctx) return showToast("Sound is not supported in this browser");

  const osc = ctx.createOscillator();          // the main siren tone
  const lfo = ctx.createOscillator();          // slow wave that moves the pitch up & down
  const lfoGain = ctx.createGain();
  const volume = ctx.createGain();

  osc.type = "sawtooth";
  osc.frequency.value = 950;
  lfo.type = "sine";
  lfo.frequency.value = 0.8;                   // 0.8 up-down cycles per second
  lfoGain.gain.value = 400;                    // pitch swings ±400 Hz

  lfo.connect(lfoGain);
  lfoGain.connect(osc.frequency);
  volume.gain.value = 0.35;
  osc.connect(volume);
  volume.connect(ctx.destination);
  osc.start();
  lfo.start();

  sirenNodes = { osc, lfo };
  tool.classList.add("on");
  tool.setAttribute("aria-pressed", "true");
  $("sirenSub").textContent = "ON · tap to stop";
  showToast("Siren on. Turn your volume to maximum.");
}

/* --- 12c. Screen strobe: flashes the screen white/red to attract attention --- */
function toggleStrobe() {
  const on = !$("flash").classList.contains("strobe");
  $("flash").classList.toggle("strobe", on);
  $("btnStrobe").classList.toggle("on", on);
  $("btnStrobe").setAttribute("aria-pressed", on);
  $("strobeSub").textContent = on ? "ON · tap to stop" : "Off";
  if (on) showToast("Strobe on. Turn screen brightness up.");
}

/* ----------------------------------------------------------
   SECTION 13: CONTACT MANAGER (Array + localStorage)
   ---------------------------------------------------------- */
function loadContacts() {
  const saved = loadData(STORAGE_KEYS.contacts, null);
  contacts = Array.isArray(saved) ? saved : SAMPLE_CONTACTS.slice();
  // Rename sample contacts saved by an older version ("Sample \u2013 Mother" -> "Mother (sample)")
  contacts.forEach((c) => { c.name = c.name.replace(/^Sample \u2013 (.+)$/, "$1 (sample)"); });
  saveContacts();
}

function saveContacts() { saveData(STORAGE_KEYS.contacts, contacts); }

function addContact(event) {
  event.preventDefault();                      // stop the form from reloading the page
  const name = $("cName").value.trim();
  const phone = digitsOnly($("cPhone").value);
  const relation = $("cRelation").value;

  if (contacts.length >= MAX_CONTACTS) {
    return setFormMsg("You can save only " + MAX_CONTACTS + " contacts. Delete one first.", "error");
  }
  if (!name || !relation) return setFormMsg("Please fill in all fields.", "error");
  if (phone.length < 10 || phone.length > 13) {
    return setFormMsg("Enter a valid number, e.g. 919876543210 (91 + 10 digits).", "error");
  }
  // If only 10 digits were typed, add India code 91 automatically
  const fullPhone = phone.length === 10 ? "91" + phone : phone;
  if (contacts.some((c) => digitsOnly(c.phone) === fullPhone)) {
    return setFormMsg("This number is already saved.", "error");
  }

  contacts.push({ name, phone: fullPhone, relation });     // ARRAY push
  saveContacts();
  renderContacts();
  event.target.reset();
  setFormMsg("Contact saved.", "ok");
  showToast(name + " added to trusted contacts");
}

function setFormMsg(text, type = "") {
  const msg = $("formMsg");
  msg.textContent = text;
  msg.className = "form-msg " + type;
}

function deleteContact(index) {
  const c = contacts[index];
  if (!c) return;
  contacts.splice(index, 1);                   // ARRAY splice removes 1 item
  saveContacts();
  renderContacts();
  setFormMsg("");
  showToast(c.name + " removed");
}

function renderContacts() {
  $("contactCount").textContent = contacts.length + " / " + MAX_CONTACTS;
  const list = $("contactList");
  if (contacts.length === 0) {
    list.innerHTML = '<li class="empty">No contacts yet. Add someone you trust.</li>';
  } else {
    list.innerHTML = contacts.map((c, i) =>
      '<li style="animation-delay:' + i * 40 + 'ms">' +
        '<div class="avatar">' + escapeHTML(c.name.charAt(0).toUpperCase()) + '</div>' +
        '<div class="item-main">' +
          '<div class="item-title">' + escapeHTML(c.name) + '</div>' +
          '<div class="item-sub"><span class="mono">+' + escapeHTML(c.phone) + '</span> · ' + escapeHTML(c.relation) + '</div>' +
        '</div>' +
        '<div class="item-actions">' +
          '<a class="btn btn-green btn-small" href="tel:+' + digitsOnly(c.phone) + '">Call</a>' +
          '<button class="btn btn-ghost btn-small" data-delete="' + i + '">Delete</button>' +
        '</div>' +
      '</li>'
    ).join("");
  }
  renderContactSendList();
}

/* ----------------------------------------------------------
   SECTION 14: NEARBY HELP (Array of Objects)
   ---------------------------------------------------------- */
function renderHelplines() {
  $("helplineList").innerHTML = HELPLINES.map((h) =>
    '<li>' +
      '<div class="number-badge">' + h.number + '</div>' +
      '<div class="item-main">' +
        '<div class="item-title">' + h.name + '</div>' +
        '<div class="item-sub">' + h.info + '</div>' +
      '</div>' +
      '<a class="btn btn-red btn-small" href="tel:' + h.number + '">Call</a>' +
    '</li>'
  ).join("");
}

function renderPolice() {
  const origin = currentLocation || DEMO_LOCATION;
  const stations = POLICE_STATIONS
    .map((s) => ({ ...s, km: distanceKm(origin.lat, origin.lng, s.lat, s.lng) }))
    .sort((a, b) => a.km - b.km);              // nearest first

  $("policeList").innerHTML = stations.map((s) => {
    const dial = s.phone || "112";             // unverified number -> dial 112
    const phoneText = s.phone ? s.phone : "Number: verify locally (Call dials 112)";
    return '<li>' +
      '<div class="item-main">' +
        '<div class="item-title">' + s.name + '</div>' +
        '<div class="item-sub">' + s.area + ' · <span class="mono">~' + s.km.toFixed(1) + ' km</span> (sample estimate)</div>' +
        '<div class="item-sub">' + phoneText + '</div>' +
      '</div>' +
      '<div class="item-actions">' +
        '<a class="btn btn-red btn-small" href="tel:' + dial + '">Call</a>' +
        '<a class="btn btn-glass btn-small" href="' + directionsLink(s.name) + '" target="_blank" rel="noopener">Directions</a>' +
      '</div>' +
    '</li>';
  }).join("");
}

/* ----------------------------------------------------------
   SECTION 15: ALERT LOG (FIFO Queue display)
   ---------------------------------------------------------- */
function renderLog() {
  const items = alertQueue.toArray();          // front (oldest) -> back (newest)
  $("logCount").textContent = items.length + (items.length === 1 ? " alert" : " alerts");
  const list = $("logList");

  if (items.length === 0) {
    list.innerHTML = '<li class="empty">No SOS alerts yet. Triggered alerts appear here.</li>';
    return;
  }
  list.innerHTML = items.map((a, i) => {
    const statusClass = a.status === "Active" ? "active" : "resolved";
    const coords = a.lat !== null
      ? '<span class="mono">' + a.lat + ", " + a.lng + "</span>" + (a.source === "demo" ? " (demo)" : "") +
        '<br><a href="' + a.mapLink + '" target="_blank" rel="noopener">Open map link</a>'
      : "Fetching location…";
    return '<li class="log-item">' +
      '<div class="log-top">' +
        '<span class="item-title mono">#' + (i + 1) + ' · ' + a.id + '</span>' +
        '<span class="badge ' + statusClass + '">' + a.status + '</span>' +
      '</div>' +
      '<div class="item-sub">Time: <span class="mono">' + formatTime(a.timestamp) + '</span></div>' +
      '<div class="item-sub">Location: ' + coords + '</div>' +
    '</li>';
  }).join("");
}

function dequeueOldest() {
  const front = alertQueue.peek();
  if (!front) return showToast("Queue is empty");
  if (front.id === activeAlertId) return showToast("Oldest alert is still active. Mark safe first.");
  alertQueue.dequeue();
  saveData(STORAGE_KEYS.alerts, alertQueue.toArray());
  renderLog();
  showToast("Removed " + front.id + " (oldest)");
}

function clearLog() {
  if (activeAlertId) return showToast("An SOS is active. Mark safe before clearing.");
  alertQueue.clear();
  saveData(STORAGE_KEYS.alerts, []);
  renderLog();
  showToast("Alert log cleared");
}

/* ----------------------------------------------------------
   SECTION 15b: PRIVACY POLICY & TERMS PAGES
   ---------------------------------------------------------- */
function openLegal(pageId) {
  $(pageId).classList.remove("hidden");
  $(pageId).scrollTop = 0;
}

function closeLegal() {
  document.querySelectorAll(".legal-page").forEach((pg) => pg.classList.add("hidden"));
}

// Removes every SheSafe key from localStorage, then reloads a fresh app
function deleteAllData() {
  if (activeAlertId) return showToast("An SOS is active. Mark safe first.");
  Object.values(STORAGE_KEYS).forEach((key) => localStorage.removeItem(key));
  contacts = [];
  saveContacts();                              // keep the list empty (no sample contacts)
  alertQueue.clear();
  saveData(STORAGE_KEYS.alerts, []);
  renderContacts();
  renderLog();
  showToast("All SheSafe data on this device was deleted.");
}

/* ----------------------------------------------------------
   SECTION 16: CONNECT BUTTONS TO FUNCTIONS
   ---------------------------------------------------------- */
function setupEvents() {
  const sos = $("sosBtn");
  sos.addEventListener("click", onSOSClick);
  sos.addEventListener("pointerdown", onSOSPressStart);
  ["pointerup", "pointerleave", "pointercancel"].forEach((ev) => sos.addEventListener(ev, onSOSPressEnd));
  sos.addEventListener("contextmenu", (e) => e.preventDefault());   // no long-press menu on phones

  $("cancelBtn").addEventListener("click", () => cancelCountdown());
  $("btnSafe").addEventListener("click", markSafe);
  $("btnGetLoc").addEventListener("click", refreshLocation);

  // Dispatch buttons
  $("btnWhatsApp").addEventListener("click", () => {
    // WhatsApp opens one chat at a time: first contact here, others via the list below
    sendWhatsApp(contacts[0] ? contacts[0].phone : "");
  });
  $("btnSMS").addEventListener("click", () => {
    if (contacts.length === 0) return showToast("Add a contact first");
    sendSMS(contacts.map((c) => c.phone));     // one SMS to all contacts
  });
  $("btnCopy").addEventListener("click", copyMessage);
  $("contactSendList").addEventListener("click", (e) => {
    const wa = e.target.dataset.wa;
    const sms = e.target.dataset.sms;
    if (wa !== undefined) sendWhatsApp(contacts[wa].phone);
    if (sms !== undefined) sendSMS([contacts[sms].phone]);
  });

  // Quick tools
  $("btnFakeCall").addEventListener("click", onFakeCallButton);
  $("fcAccept").addEventListener("click", acceptFakeCall);
  $("fcDecline").addEventListener("click", endFakeCall);
  $("fcEnd").addEventListener("click", endFakeCall);
  $("btnSiren").addEventListener("click", toggleSiren);
  $("btnStrobe").addEventListener("click", toggleStrobe);

  // Contacts
  $("contactForm").addEventListener("submit", addContact);
  $("contactList").addEventListener("click", (e) => {
    if (e.target.dataset.delete !== undefined) deleteContact(Number(e.target.dataset.delete));
  });

  // Privacy Policy & Terms
  document.querySelectorAll("[data-legal]").forEach((link) => {
    link.addEventListener("click", () => openLegal(link.dataset.legal));
  });
  document.querySelectorAll(".legal-close").forEach((btn) => btn.addEventListener("click", closeLegal));
  $("btnDeleteData").addEventListener("click", deleteAllData);

  // Alert log
  $("btnDequeue").addEventListener("click", dequeueOldest);
  $("btnClearLog").addEventListener("click", clearLog);
}

/* ----------------------------------------------------------
   SECTION 17: START THE APP
   ---------------------------------------------------------- */
function init() {
  loadContacts();
  alertQueue = new AlertQueue(loadData(STORAGE_KEYS.alerts, []));

  // If the app was closed while an alert was active, mark it resolved on reload
  alertQueue.toArray().forEach((a) => { if (a.status === "Active") a.status = "Resolved"; });
  saveData(STORAGE_KEYS.alerts, alertQueue.toArray());

  setupTabs();
  setupEvents();
  setupSoundToggle();
  setupTriggerMode();
  setupDemoToggle();
  renderContacts();
  renderHelplines();
  renderPolice();
  renderRadar();
  renderLog();

  if (demoMode) refreshLocation();
}

document.addEventListener("DOMContentLoaded", init);
