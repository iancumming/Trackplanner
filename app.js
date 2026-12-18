/* =========================================================
   TRACKPLANNER — app.js
========================================================= */

let athletes = [];
let coaches = [];
let selectedAthlete = null;
let selectedDay = null;

const $ = id => document.getElementById(id);

/* =========================================================
   HELPERS
========================================================= */
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, c => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  }[c]));
}

function getCurrentUser() {
  return {
    uid: localStorage.getItem("uid") || "",
    role: localStorage.getItem("role") || "",
    club: localStorage.getItem("club") || "",
    group: localStorage.getItem("group") || "",
    clubKey: localStorage.getItem("clubKey"),
    groupKey: localStorage.getItem("groupKey"),
    name: localStorage.getItem("userName") || ""
  };
}

/* Only coaches and individual athletes can edit the training calendar.
   Club athletes (role "athlete") get a read-only view. */
function canEditCalendar() {
  const role = getCurrentUser().role;
  return role === "coach" || role === "individual";
}

function sameClubGroup(a, user) {
  return !!(
    a.club && a.group && user.club && user.group &&
    a.club.toLowerCase() === user.club.toLowerCase() &&
    a.group.toLowerCase() === user.group.toLowerCase()
  );
}

/* =========================================================
   LOCAL STORAGE
   Athlete identity data (name, DOB, medical info, etc.) comes from
   Firestore and is NOT copied into localStorage. PBs and competition
   results are kept locally. Training calendar sessions live in Firestore
   (users/{uid}/trainingSessions/{yyyy-mm-dd}) so coaches and athletes
   see the same calendar.
========================================================= */
function readJSON(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    return v ?? fallback;
  } catch (e) {
    return fallback;
  }
}

function readLocal() {
  return readJSON("athleteLocal", {});
}

function writeLocal(local) {
  localStorage.setItem("athleteLocal", JSON.stringify(local));
}

function saveData() {
  const local = readLocal();
  athletes.forEach(a => {
    // keep any old locally-saved sessions until they have been uploaded
    local[a.id] = {
      ...(local[a.id] || {}),
      pbs: a.pbs || [],
      competitionResults: a.competitionResults || []
    };
  });
  writeLocal(local);
  localStorage.setItem("coaches", JSON.stringify(coaches));
}

function loadData() {
  coaches = readJSON("coaches", []);

  // One-off migration from the old "athletes" key
  if (!localStorage.getItem("athleteLocal")) {
    const legacy = readJSON("athletes", []);
    const local = {};
    legacy.forEach(a => {
      if (a && a.id !== undefined) {
        local[a.id] = {
          sessions: a.sessions || {},
          pbs: a.pbs || [],
          competitionResults: a.competitionResults || []
        };
      }
    });
    localStorage.setItem("athleteLocal", JSON.stringify(local));
  }
  localStorage.removeItem("athletes");
}

function ensureAthleteDefaults(a) {
  a.sessions = a.sessions || {};
  a.pbs = a.pbs || [];
  a.competitionResults = a.competitionResults || [];
}

/* =========================================================
   DATE HELPERS (internal format is always ISO yyyy-mm-dd)
========================================================= */
function convertDate(raw) {
  if (!raw) return "";
  const s = String(raw).trim();
  let y, m, d, match;

  if ((match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s))) {
    y = match[1]; m = match[2]; d = match[3];
  } else if ((match = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2}|\d{4})$/.exec(s))) {
    d = match[1]; m = match[2]; y = match[3];
    if (y.length === 2) y = "20" + y;
  } else {
    return "";
  }

  const mm = Number(m), dd = Number(d);
  if (mm < 1 || mm > 12 || dd < 1 || dd > 31) return "";
  return `${y}-${String(mm).padStart(2, "0")}-${String(dd).padStart(2, "0")}`;
}

function formatDateUK(date) {
  const iso = convertDate(date);
  if (!iso) return date || "";
  const [y, m, d] = iso.split("-");
  return `${d}/${m}/${y}`;
}

function normaliseDob(dob) { return convertDate(dob); }
function convertDOBToISO(raw) { return convertDate(raw); }
function convertDOBToUKFormat(raw) { return formatDateUK(raw); }

/* =========================================================
   EVENT + TIME HELPERS
========================================================= */
const SPRINT_EVENTS = ["60m", "100m", "200m", "300m", "400m"];

const EVENT_ALIASES = {
  "60": "60m", "100": "100m", "200": "200m", "300": "300m", "400": "400m",
  "800": "800m", "1500": "1500m", "mile": "mile", "1mile": "mile", "1609": "mile",
  "3k": "3k", "3000": "3k", "5k": "5k", "5000": "5k", "10k": "10k", "10000": "10k"
};

const eventColours = {
  "60m": "#cc0000",
  "100m": "#ee2222",
  "200m": "#ff0000",
  "300m": "#ff6600",
  "400m": "#ff8800",
  "800m": "#ffaa00",
  "1500m": "#00aa00",
  "mile": "#0088ff",
  "3k": "#aa00ff",
  "5k": "#ff00aa",
  "10k": "#00aaaa",
  "other": "#0077cc"
};

const EVENT_ORDER = ["60m", "100m", "200m", "300m", "400m", "800m", "1500m", "mile", "3k", "5k", "10k"];

function normalizeEventName(event) {
  const e = String(event || "").toLowerCase().replace(/\s+/g, "").replace(/m$/, "");
  return EVENT_ALIASES[e] || "other";
}

function sortPBs(pbs) {
  const rank = pb => {
    const i = EVENT_ORDER.indexOf(normalizeEventName(pb.event));
    return i === -1 ? 99 : i;
  };
  return pbs.sort((a, b) => rank(a) - rank(b));
}

/* "2:13", "2.13" (m.ss for 800m+) or "55.4" (seconds for sprints) */
function timeToSeconds(t, event = "") {
  const s = String(t ?? "").trim().replace(",", ".");
  if (!s) return 0;

  if (s.includes(":")) {
    const parts = s.split(":").map(Number);
    if (parts.some(isNaN)) return 0;
    return parts.reduce((acc, p) => acc * 60 + p, 0);
  }

  const n = Number(s);
  if (isNaN(n)) return 0;

  const isSprint = SPRINT_EVENTS.includes(normalizeEventName(event));
  if (!s.includes(".") || isSprint) return n;

  const [m, sec] = s.split(".");
  return Number(m) * 60 + Number(sec);
}

function formatTimeDisplay(t, event = "") {
  const s = String(t ?? "").trim();
  if (!s || s.includes(":")) return s;

  const isSprint = SPRINT_EVENTS.includes(normalizeEventName(event));
  if (s.includes(".") && !isSprint) {
    const [m, sec] = s.split(".");
    return `${m}:${sec.padStart(2, "0")}`;
  }
  return s;
}

function formatRaceTime(seconds) {
  const total = Math.round(seconds * 100) / 100;
  const mins = Math.floor(total / 60);
  const secs = total - mins * 60;
  if (mins === 0) return secs.toFixed(2);
  return `${mins}:${secs.toFixed(2).padStart(5, "0")}`;
}

/* m:ss (or m:ss.d when dp = 1) */
function toTime(secs, dp = 0) {
  const factor = Math.pow(10, dp);
  const total = Math.round(secs * factor) / factor;
  if (!dp && total >= 3600) {
    const h = Math.floor(total / 3600);
    const mm = Math.floor((total % 3600) / 60);
    return `${h}:${String(mm).padStart(2, "0")}:${String(total % 60).padStart(2, "0")}`;
  }
  const m = Math.floor(total / 60);
  const s = total - m * 60;
  const sStr = dp ? s.toFixed(dp).padStart(dp + 3, "0") : String(Math.round(s)).padStart(2, "0");
  return `${m}:${sStr}`;
}

/* =========================================================
   SCOTTISH ATHLETICS AGE GROUPS (competition age)
========================================================= */
function getCompetitionYear() {
  const today = new Date();
  const year = today.getFullYear();
  return today < new Date(year, 9, 1) ? year : year + 1;
}

function getNextCompetitionYear() {
  return getCompetitionYear() + 1;
}

function ageGroupForAge(age) {
  if (age <= 11) return "U12";
  if (age <= 13) return "U14";
  if (age <= 15) return "U16";
  if (age <= 17) return "U18";
  if (age <= 19) return "U20";
  return "SEN";
}

function getScottishAthleticsAgeGroup(dob) {
  const iso = normaliseDob(dob);
  if (!iso) return "N/A";
  return ageGroupForAge(getCompetitionYear() - Number(iso.slice(0, 4)));
}

function getNextAgeGroup(dob) {
  const iso = normaliseDob(dob);
  if (!iso) return "N/A";
  return ageGroupForAge(getNextCompetitionYear() - Number(iso.slice(0, 4)));
}

function getAgeGroupMovement(athlete) {
  const current = getScottishAthleticsAgeGroup(athlete.dob);
  const next = getNextAgeGroup(athlete.dob);
  if (current === "N/A") return "N/A";
  return current === next ? `Stays in ${current}` : `Moves from ${current} → ${next}`;
}

function getTrainingDaysByAge(dob) {
  const g = getScottishAthleticsAgeGroup(dob);
  if (g === "U12" || g === "U14") return ["Mon", "Wed"];
  if (g === "U16") return ["Mon", "Wed", "Sat"];
  if (g === "U18") return ["Mon", "Wed", "Sat", "Sun"];
  if (g === "U20" || g === "SEN") return ["Mon", "Tue", "Wed", "Thu", "Sat", "Sun"];
  return [];
}

function getNextOct1Date() {
  const today = new Date();
  const year = today.getFullYear();
  const thisOct1 = new Date(year, 9, 1);
  return today < thisOct1 ? thisOct1 : new Date(year + 1, 9, 1);
}

function getAgeOnNextOct1(dob) {
  const iso = normaliseDob(dob);
  if (!iso) return "—";
  const [y, m, d] = iso.split("-").map(Number);
  let age = getNextOct1Date().getFullYear() - y;
  if (m > 10 || (m === 10 && d > 1)) age--;
  return age;
}

function getDaysUntilAgeGroupChange() {
  return Math.ceil((getNextOct1Date() - new Date()) / (1000 * 60 * 60 * 24));
}

function countdownText() {
  const days = getDaysUntilAgeGroupChange();
  return days <= 0
    ? "Age groups change today!"
    : `Age groups change in ${days} day${days === 1 ? "" : "s"} (1 Oct)`;
}

function updateAgeGroupCountdown() {
  const el = $("ageGroupCountdown");
  if (el) el.innerText = countdownText();
}

function updateTrainingPageCountdown() {
  const el = $("trainingPageCountdown");
  if (el) el.innerText = countdownText();
}

function trainingAgeText(dob) {
  const group = getScottishAthleticsAgeGroup(dob);
  if (group === "N/A") return "N/A";
  return `${group} (age ${getAgeOnNextOct1(dob)} on 1 Oct)`;
}

/* =========================================================
   CLUB / GROUP KEYS
   The database rules match coaches to athletes using lowercase
   clubKey / groupKey fields. Make sure this user's keys exist and
   are cached (logins from before this change don't have them yet).
========================================================= */
let userKeysReady = null;

function ensureUserKeys() {
  const u = getCurrentUser();

  if (u.clubKey !== null && u.groupKey !== null) return Promise.resolve();
  if (!u.uid || typeof db === "undefined") return Promise.resolve();

  const ref = db.collection("users").doc(u.uid);

  return ref.get().then(doc => {
    if (!doc.exists) return;
    const d = doc.data();
    const keys = {
      clubKey: d.clubKey !== undefined ? d.clubKey : (d.club || "").toLowerCase(),
      groupKey: d.groupKey !== undefined ? d.groupKey : (d.group || "").toLowerCase()
    };
    const store = () => {
      localStorage.setItem("clubKey", keys.clubKey);
      localStorage.setItem("groupKey", keys.groupKey);
    };
    if (d.clubKey === undefined || d.groupKey === undefined) {
      return ref.update(keys).then(store);
    }
    store();
  }).catch(error => console.warn("Could not set up club keys:", error));
}

function whenKeysReady() {
  if (!userKeysReady) userKeysReady = ensureUserKeys();
  return userKeysReady;
}

/* a coach-scoped query: athletes in this coach's own club + group only */
function coachAthleteQuery(user, approved) {
  return db.collection("users")
    .where("role", "==", "athlete")
    .where("approved", "==", approved)
    .where("clubKey", "==", user.clubKey || "")
    .where("groupKey", "==", user.groupKey || "");
}

/* =========================================================
   FIRESTORE — LOAD ATHLETES
========================================================= */
let athleteLoadToken = 0;

function loadCoachAthletes() {
  const list = $("homeAthleteList");
  const user = getCurrentUser();

  if (typeof db === "undefined") {
    list.innerHTML = "<p>Could not connect to the database.</p>";
    return Promise.resolve([]);
  }

  const token = ++athleteLoadToken;

  const request = whenKeysReady().then(() => {
    const u = getCurrentUser();
    if (u.role === "coach") {
      return coachAthleteQuery(u, true).get()
        .then(snap => snap.docs.filter(doc => sameClubGroup(doc.data(), u)));
    }
    return db.collection("users").doc(u.uid).get()
      .then(doc => (doc.exists ? [doc] : []));
  });

  return request.then(docs => {
    if (token !== athleteLoadToken) return athletes; // a newer load superseded this one

    const local = readLocal();
    athletes = docs.map(doc => {
      const saved = local[doc.id] || {};
      return {
        ...doc.data(),
        id: doc.id,
        sessions: sessionCache[doc.id] || {},
        pbs: saved.pbs || [],
        competitionResults: saved.competitionResults || []
      };
    });

    // keep the selected athlete pointing at the fresh object
    if (selectedAthlete) {
      selectedAthlete = athletes.find(a => String(a.id) === String(selectedAthlete.id)) || null;
    }

    renderHomeAthletes(user);
    updateTrainingDropdown();
    loadAthleteListA();
    return athletes;
  }).catch(error => {
    console.error("Error loading athletes:", error);
    list.innerHTML = "<p>Could not load athletes. Check your connection and permissions.</p>";
    return [];
  });
}

function renderHomeAthletes(user) {
  const list = $("homeAthleteList");
  list.innerHTML = "";

  if (!athletes.length) {
    list.innerHTML = "<p>No athletes found.</p>";
    return;
  }

  athletes.forEach(a => {
    const card = document.createElement("div");
    card.className = "card athlete-card";
    card.dataset.id = a.id;

    if (user.role === "coach") {
      card.innerHTML = `
        <h3>${escapeHtml(a.name)}</h3>
        <p><strong>Club:</strong> ${escapeHtml(a.club)}</p>
        <p><strong>Group:</strong> ${escapeHtml(a.group)}</p>`;
    } else {
      card.innerHTML = `
        <h3>${escapeHtml(a.name)}</h3>
        <p><strong>Email:</strong> ${escapeHtml(a.email)}</p>
        <p><strong>Emergency Contact:</strong> ${escapeHtml(a.emergencyName || "Not Provided")}</p>
        <p><strong>Phone:</strong> ${escapeHtml(a.emergencyPhone || "Not Provided")}</p>
        <p><strong>Medical Information:</strong> ${escapeHtml(a.medicalInfo || "None Recorded")}</p>`;
    }

    card.addEventListener("click", () => {
      activatePage("athlete");
      selectAthlete(a.id);
    });

    list.appendChild(card);
  });
}

/* =========================================================
   FIRESTORE — PENDING ATHLETES (coach only)
========================================================= */
function loadPendingAthletes() {
  const list = $("pendingAthletesList");
  const user = getCurrentUser();
  list.innerHTML = "Loading requests...";

  return whenKeysReady()
    .then(() => coachAthleteQuery(getCurrentUser(), false).get())
    .then(snapshot => {
      const docs = snapshot.docs.filter(doc => sameClubGroup(doc.data(), user));

      if (!docs.length) {
        list.innerHTML = "<p>No pending athlete requests.</p>";
        return;
      }

      list.innerHTML = docs.map(doc => {
        const a = doc.data();
        return `
          <div class="card">
            <h3>${escapeHtml(a.name)}</h3>
            <p>Club: ${escapeHtml(a.club)}</p>
            <p>Group: ${escapeHtml(a.group)}</p>
            <button data-approve="${escapeHtml(doc.id)}">Approve</button>
          </div>`;
      }).join("");

      list.querySelectorAll("[data-approve]").forEach(btn => {
        btn.onclick = () => approveAthlete(btn.dataset.approve);
      });
    })
    .catch(error => {
      console.error(error);
      list.innerHTML = "<p>Could not load pending requests.</p>";
    });
}

function approveAthlete(uid) {
  db.collection("users").doc(uid).update({ approved: true })
    .then(() => {
      alert("Athlete approved.");
      loadPendingAthletes();
      loadCoachAthletes();
    })
    .catch(error => {
      console.error(error);
      alert("Error approving athlete.");
    });
}

/* =========================================================
   HOME PAGE — COACH LIST (stored on this device)
========================================================= */
function updateHomePage() {
  updateCoachList();
}

function coachSummaryHtml(c) {
  return `
    <div class="coach-header">${escapeHtml(c.name)}</div>
    <div class="coach-details">
      <p><strong>Phone:</strong> ${escapeHtml(c.phone || "—")}</p>
      <p><strong>Email:</strong> ${escapeHtml(c.email || "—")}</p>
      <p><strong>Discipline:</strong> ${escapeHtml(c.discipline || "—")}</p>
    </div>`;
}

function updateCoachList() {
  const list = $("homeCoachList");
  list.innerHTML = coaches.map((c, index) =>
    `<div class="card home-coach" data-index="${index}">${coachSummaryHtml(c)}</div>`
  ).join("");

  list.querySelectorAll(".home-coach").forEach(card => {
    card.querySelector(".coach-header").onclick = () => openCoachCard(card);
  });
}

function openCoachCard(card) {
  const index = Number(card.dataset.index);
  const coach = coaches[index];

  if (card.classList.contains("expanded")) {
    collapseCoachCard(card, coach);
    return;
  }

  card.classList.add("expanded");
  card.innerHTML = `
    <div class="coach-header">${escapeHtml(coach.name)}</div>
    <label>Name: <input type="text" id="editCoachName${index}" value="${escapeHtml(coach.name)}"></label>
    <label>Phone: <input type="text" id="editCoachPhone${index}" value="${escapeHtml(coach.phone || "")}"></label>
    <label>Email: <input type="email" id="editCoachEmail${index}" value="${escapeHtml(coach.email || "")}"></label>
    <label>Discipline: <input type="text" id="editCoachDiscipline${index}" value="${escapeHtml(coach.discipline || "")}"></label>
    <button class="coach-save">Save</button>
    <button class="coach-delete" style="background:#b30000;color:white;">Delete</button>
    <button class="coach-close">Close</button>`;

  card.querySelector(".coach-header").onclick = () => collapseCoachCard(card, coach);
  card.querySelector(".coach-save").onclick = () => saveCoach(index);
  card.querySelector(".coach-delete").onclick = () => deleteCoach(index);
  card.querySelector(".coach-close").onclick = () => collapseCoachCard(card, coach);
}

function collapseCoachCard(card, coach) {
  card.classList.remove("expanded");
  card.innerHTML = coachSummaryHtml(coach);
  card.querySelector(".coach-header").onclick = () => openCoachCard(card);
}

function saveCoach(index) {
  coaches[index].name = $(`editCoachName${index}`).value;
  coaches[index].phone = $(`editCoachPhone${index}`).value;
  coaches[index].email = $(`editCoachEmail${index}`).value;
  coaches[index].discipline = $(`editCoachDiscipline${index}`).value;
  saveData();
  updateHomePage();
}

function deleteCoach(index) {
  if (!confirm("Delete this coach?")) return;
  coaches.splice(index, 1);
  saveData();
  updateHomePage();
}

/* =========================================================
   COACH PAGE
========================================================= */
$("saveCoachButton").addEventListener("click", () => {
  const name = $("coachName").value.trim();
  if (!name) {
    alert("Please enter a coach name.");
    return;
  }

  coaches.push({
    name,
    phone: $("coachPhone").value.trim(),
    email: $("coachEmail").value.trim(),
    discipline: $("coachDiscipline").value.trim(),
    notes: $("coachNotes").value.trim()
  });

  saveData();
  updateHomePage();

  ["coachName", "coachPhone", "coachEmail", "coachDiscipline", "coachNotes"]
    .forEach(id => { $(id).value = ""; });

  alert("Coach saved!");
});

$("deleteCoachButton").addEventListener("click", () => {
  const name = $("coachName").value.trim();
  if (!name) {
    alert("Enter the coach name you want to delete.");
    return;
  }

  const index = coaches.findIndex(c => c.name.toLowerCase() === name.toLowerCase());
  if (index === -1) {
    alert("Coach not found.");
    return;
  }

  if (!confirm(`Delete coach "${name}"?`)) return;

  coaches.splice(index, 1);
  saveData();
  updateHomePage();
  alert("Coach deleted!");
});

$("generateNotesButton").onclick = () => {
  const notes = $("coachNotes").value;
  if (!notes.trim()) {
    alert("Enter some notes");
    return;
  }
  alert("Coach Notes Generated:\n\n" + notes);
};

/* =========================================================
   ATHLETE PAGE
========================================================= */
function populateYearSelector() {
  const currentYear = new Date().getFullYear();
  let options = `<option value="">All Years</option>`;
  for (let y = currentYear; y >= currentYear - 10; y--) {
    options += `<option value="${y}">${y}</option>`;
  }
  $("yearSelect").innerHTML = options;
}

function loadAthleteListA() {
  const list = $("athleteList");
  if (!list) return;

  list.innerHTML = athletes.map(a => `
    <div class="athlete-item" data-id="${escapeHtml(a.id)}">
      <span class="athlete-name">${escapeHtml(a.name)}</span>
      <button class="select-btn" data-id="${escapeHtml(a.id)}">Select</button>
    </div>`).join("");

  list.querySelectorAll(".select-btn").forEach(btn => {
    btn.onclick = () => selectAthlete(btn.dataset.id);
  });
}

$("closeAthleteButton").onclick = () => {
  $("athleteProfileCard").style.display = "none";
};

function selectAthlete(id) {
  const athlete = athletes.find(a => String(a.id) === String(id));
  if (!athlete) {
    alert("Athlete not found");
    return;
  }

  selectedAthlete = athlete;
  ensureAthleteDefaults(athlete);

  const dobNorm = normaliseDob(athlete.dob);

  $("athleteName").value = athlete.name || "";
  $("athleteDOB").value = dobNorm;
  $("ageGroupDisplay").innerText = getScottishAthleticsAgeGroup(dobNorm);
  $("nextAgeGroup").innerText = getNextAgeGroup(dobNorm);
  $("ageGroupMovement").innerText = getAgeGroupMovement(athlete);

  updateTrainingDaysDisplay(dobNorm);
  updateTrainingPageDays(dobNorm);
  $("trainingAthleteAge").innerText = trainingAgeText(dobNorm);

  updatePBFromCompetitionResults(athlete);
  updateCompetitionYearlyTracker(athlete);
  updateAthleteCompetitionList(athlete);
  updateAgeGroupCountdown();
  updateTrainingPageCountdown();

  const athleteSelect = $("athleteSelect");
  if (athleteSelect) athleteSelect.value = String(athlete.id);

  $("athleteProfileCard").style.display = "block";
}

function updateTrainingDaysDisplay(dob) {
  const days = getTrainingDaysByAge(dob);
  $("athleteTrainingDays").innerText = days.length ? days.join(", ") : "N/A";
}

function updateTrainingPageDays(dob) {
  const days = getTrainingDaysByAge(dob);
  $("trainingPageDays").innerText = days.length ? days.join(", ") : "N/A";
}

/* SAVE ATHLETE PROFILE (Firestore) */
$("saveAthleteButton").onclick = () => {
  if (!selectedAthlete) {
    alert("Select an athlete first.");
    return;
  }

  const name = $("athleteName").value.trim();
  const dob = formatDateUK($("athleteDOB").value.trim());

  if (!name) { alert("Enter a name"); return; }
  if (!dob) { alert("Enter date of birth"); return; }

  const id = selectedAthlete.id;

  db.collection("users").doc(String(id)).update({
    name,
    dob,
    ageGroup: getScottishAthleticsAgeGroup(dob)
  })
    .then(() => {
      alert("Athlete profile saved.");
      return loadCoachAthletes();
    })
    .then(() => selectAthlete(id))
    .catch(error => {
      console.error(error);
      alert("Error saving athlete profile.");
    });
};

/* CLEAR LOCAL TRAINING DATA */
const clearDataBtn = document.createElement("button");
clearDataBtn.innerText = "Clear PBs & Results";
clearDataBtn.className = "delete-btn";
$("athleteProfileCard").appendChild(clearDataBtn);

clearDataBtn.onclick = () => {
  if (!selectedAthlete) return alert("No athlete selected");
  if (!confirm(`Clear all PBs and competition results saved on this device for ${selectedAthlete.name}? (Training calendar sessions are not affected.)`)) return;

  selectedAthlete.pbs = [];
  selectedAthlete.competitionResults = [];
  saveData();
  selectAthlete(selectedAthlete.id);
};

/* =========================================================
   PERSONAL BESTS
========================================================= */
function updatePBFromCompetitionResults(a) {
  ensureAthleteDefaults(a);

  // rebuild the automatic PBs, keep the manual ones
  a.pbs = a.pbs.filter(pb => !pb.auto);

  const best = {};
  a.competitionResults.forEach(r => {
    const event = normalizeEventName(r.event);
    const secs = timeToSeconds(r.time, event);
    if (!secs) return;
    if (!best[event] || secs < best[event].secs) best[event] = { secs, result: r };
  });

  Object.keys(best).forEach(event => {
    const manualTimes = a.pbs
      .filter(pb => normalizeEventName(pb.event) === event)
      .map(pb => timeToSeconds(pb.time, event) || Infinity);
    const manualBest = Math.min(Infinity, ...manualTimes);

    if (best[event].secs < manualBest) {
      const r = best[event].result;
      a.pbs.push({
        event,
        time: formatTimeDisplay(r.time, event),
        date: convertDate(r.date),
        venue: r.venue,
        auto: true
      });
    }
  });

  sortPBs(a.pbs);
  updatePBTable();
}

function updatePBTable() {
  const body = $("pbBody");

  if (!selectedAthlete) {
    body.innerHTML = "";
    return;
  }

  const pbs = selectedAthlete.pbs || [];

  if (!pbs.length) {
    body.innerHTML = `
      <tr><td colspan="5" style="text-align:center; opacity:0.6;">No personal bests recorded</td></tr>`;
    return;
  }

  body.innerHTML = pbs.map((pb, index) => {
    const event = normalizeEventName(pb.event);
    const colour = eventColours[event] || eventColours.other;
    return `
      <tr style="color:${colour}">
        <td>${escapeHtml(event === "other" ? pb.event : event)}</td>
        <td>${escapeHtml(pb.time)}</td>
        <td>${escapeHtml(formatDateUK(pb.date))}</td>
        <td>${escapeHtml(pb.venue || "")}</td>
        <td><button class="bin-btn" data-index="${index}">🗑️</button></td>
      </tr>`;
  }).join("");

  body.querySelectorAll(".bin-btn").forEach(btn => {
    btn.onclick = () => deletePB(Number(btn.dataset.index));
  });
}

function deletePB(index) {
  if (!selectedAthlete) return;
  selectedAthlete.pbs.splice(index, 1);
  saveData();
  updatePBTable();
}

$("addPBButton").onclick = () => {
  if (!selectedAthlete) {
    alert("Select athlete first");
    return;
  }
  $("pbModalBackdrop").style.display = "flex";
};

$("pbCancel").onclick = () => {
  $("pbModalBackdrop").style.display = "none";
};

$("pbSave").onclick = () => {
  if (!selectedAthlete) {
    alert("No athlete selected");
    return;
  }

  const event = normalizeEventName($("pbEvent").value);
  const time = $("pbTime").value.trim();
  const date = convertDate($("pbDate").value.trim());
  const venue = $("pbVenue").value.trim();

  if (!time || !date) {
    alert("Please enter time and date");
    return;
  }
  if (!timeToSeconds(time, event)) {
    alert("Please enter a valid time, e.g. 4:32 or 55.4");
    return;
  }

  ensureAthleteDefaults(selectedAthlete);
  selectedAthlete.pbs.push({ event, time: formatTimeDisplay(time, event), date, venue });
  sortPBs(selectedAthlete.pbs);

  saveData();
  updatePBTable();

  $("pbTime").value = "";
  $("pbDate").value = "";
  $("pbVenue").value = "";
  $("pbModalBackdrop").style.display = "none";
};

/* =========================================================
   COMPETITION RESULTS
========================================================= */
let competitionYearlyChart = null;

function getTrendLine(data) {
  const n = data.length;
  if (n < 2) return [];

  const xs = data.map((_, i) => i);
  const sumX = xs.reduce((a, b) => a + b, 0);
  const sumY = data.reduce((a, b) => a + b, 0);
  const sumXY = xs.reduce((a, x, i) => a + x * data[i], 0);
  const sumXX = xs.reduce((a, x) => a + x * x, 0);

  const slope = (n * sumXY - sumX * sumY) / (n * sumXX - sumX * sumX);
  const intercept = (sumY - slope * sumX) / n;

  return xs.map(x => slope * x + intercept);
}

function updateCompetitionYearlyTracker(a) {
  const canvas = $("competitionTimesChart");
  if (!canvas || typeof Chart === "undefined") return;

  const selectedYear = $("yearSelect").value;

  const results = (a.competitionResults || [])
    .map(r => ({ ...r, iso: convertDate(r.date) }))
    .filter(r => r.iso && (!selectedYear || r.iso.startsWith(selectedYear)))
    .sort((x, y) => x.iso.localeCompare(y.iso));

  const labels = results.map(r => formatDateUK(r.iso));
  const events = [...new Set(results.map(r => normalizeEventName(r.event)))];

  const datasets = [];

  events.forEach(event => {
    const colour = eventColours[event] || eventColours.other;

    // inverted so faster = higher on the chart; null where this event has no result
    const values = results.map(r =>
      normalizeEventName(r.event) === event ? -timeToSeconds(r.time, event) : null
    );

    datasets.push({
      label: event,
      data: values,
      borderColor: colour,
      backgroundColor: "rgba(0,0,0,0)",
      borderWidth: 3,
      tension: 0.3,
      pointRadius: 5,
      spanGaps: true
    });

    const idx = [];
    values.forEach((v, i) => { if (v !== null) idx.push(i); });
    const trend = getTrendLine(idx.map(i => values[i]));

    if (trend.length) {
      const trendFull = results.map(() => null);
      idx.forEach((i, k) => { trendFull[i] = trend[k]; });
      datasets.push({
        label: event + " Trend",
        data: trendFull,
        borderColor: colour,
        borderWidth: 2,
        borderDash: [6, 6],
        pointRadius: 0,
        tension: 0,
        spanGaps: true
      });
    }
  });

  if (competitionYearlyChart) competitionYearlyChart.destroy();

  competitionYearlyChart = new Chart(canvas.getContext("2d"), {
    type: "line",
    data: { labels, datasets },
    options: {
      scales: {
        x: { title: { display: true, text: "Date" } },
        y: {
          title: { display: true, text: "Time" },
          ticks: { callback: value => formatRaceTime(Math.abs(value)) }
        }
      },
      plugins: {
        tooltip: {
          callbacks: {
            label: ctx => `${ctx.dataset.label}: ${formatRaceTime(Math.abs(ctx.parsed.y))}`
          }
        }
      }
    }
  });
}

function addCompetitionResult() {
  if (!selectedAthlete) {
    alert("Select an athlete first.");
    return;
  }

  const eventRaw = $("compEvent").value.trim();
  const rawDate = $("compDate").value.trim();
  const timeStr = $("compTime").value.trim();
  const venue = $("compVenue").value.trim();

  if (!eventRaw || !rawDate || !timeStr || !venue) {
    alert("Please enter event, date, time and venue.");
    return;
  }

  const date = convertDate(rawDate);
  if (!date) {
    alert("Please enter the date as DD/MM/YYYY.");
    return;
  }

  const event = normalizeEventName(eventRaw);
  if (!timeToSeconds(timeStr, event)) {
    alert("Please enter a valid time, e.g. 2:13 or 55.4");
    return;
  }

  ensureAthleteDefaults(selectedAthlete);
  selectedAthlete.competitionResults.push({
    event: event === "other" ? eventRaw : event,
    date,
    time: formatTimeDisplay(timeStr, event),
    venue
  });

  saveData();
  updatePBFromCompetitionResults(selectedAthlete);
  saveData();
  updateCompetitionYearlyTracker(selectedAthlete);
  updateAthleteCompetitionList(selectedAthlete);

  ["compEvent", "compDate", "compTime", "compVenue"].forEach(id => { $(id).value = ""; });
}

function updateAthleteCompetitionList(a) {
  const list = $("competitionList");
  const results = a.competitionResults || [];

  if (!results.length) {
    list.innerHTML = `<div class="empty">No competition results recorded</div>`;
    return;
  }

  list.innerHTML = results.map((r, index) => `
    <div class="comp-item">
      <span>${escapeHtml(formatDateUK(r.date))} — ${escapeHtml(normalizeEventName(r.event) === "other" ? r.event : normalizeEventName(r.event))} — ${escapeHtml(formatTimeDisplay(r.time, r.event))} — ${escapeHtml(r.venue)}</span>
      <button class="delete-comp-btn" data-index="${index}">🗑️</button>
    </div>`).join("");

  list.querySelectorAll(".delete-comp-btn").forEach(btn => {
    btn.onclick = () => {
      a.competitionResults.splice(Number(btn.dataset.index), 1);
      updatePBFromCompetitionResults(a);
      saveData();
      updateAthleteCompetitionList(a);
      updateCompetitionYearlyTracker(a);
    };
  });
}

$("yearSelect").addEventListener("change", () => {
  if (selectedAthlete) updateCompetitionYearlyTracker(selectedAthlete);
});

/* =========================================================
   TRAINING PAGE
========================================================= */
function updateTrainingDropdown() {
  const dd = $("athleteSelect");
  const previous = dd.value;

  dd.innerHTML = `<option value="">Select athlete</option>` +
    athletes.map(a => `<option value="${escapeHtml(a.id)}">${escapeHtml(a.name)}</option>`).join("");

  if (previous && athletes.some(a => String(a.id) === previous)) {
    dd.value = previous;
  } else if (selectedAthlete) {
    dd.value = String(selectedAthlete.id);
  }
}

/* ---- Training sessions in Firestore ---- */
const sessionCache = {};
let sessionLoadToken = 0;

function sessionsCollection(id) {
  return db.collection("users").doc(String(id)).collection("trainingSessions");
}

function sessionKey(year, month, day) {
  return `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function sessionWriteFields(session) {
  return {
    intensity: session.intensity,
    text: session.text,
    date: session.date,
    updatedBy: getCurrentUser().uid,
    updatedAt: firebase.firestore.FieldValue.serverTimestamp()
  };
}

function loadSessions(a) {
  const year = new Date().getFullYear();

  return sessionsCollection(a.id)
    .orderBy(firebase.firestore.FieldPath.documentId())
    .startAt(`${year}-01-01`)
    .endAt(`${year}-12-31`)
    .get()
    .then(snap => {
      const sessions = {};
      snap.forEach(doc => {
        const [y, m, d] = doc.id.split("-").map(Number);
        if (!y || !m || !d) return;
        const data = doc.data();
        if (!sessions[m - 1]) sessions[m - 1] = {};
        sessions[m - 1][d] = {
          intensity: data.intensity || "rest",
          text: data.text || "",
          date: doc.id
        };
      });
      a.sessions = sessions;
      sessionCache[a.id] = sessions;
      return sessions;
    });
}

/* One-off: upload sessions saved on this device by older versions of the app.
   Sessions already in Firestore always win. */
function migrateLocalSessions(a) {
  if (!canEditCalendar()) return Promise.resolve();

  const local = readLocal();
  const legacy = local[a.id] && local[a.id].sessions;
  if (!legacy || !Object.keys(legacy).length) return Promise.resolve();

  const year = new Date().getFullYear();
  const toUpload = [];

  Object.keys(legacy).forEach(month => {
    Object.keys(legacy[month] || {}).forEach(day => {
      const s = legacy[month][day];
      if (!s || !s.intensity) return;
      const key = /^\d{4}-\d{2}-\d{2}$/.test(s.date || "") ? s.date : sessionKey(year, Number(month), Number(day));
      const [y, m, d] = key.split("-").map(Number);
      if (y === year && a.sessions[m - 1] && a.sessions[m - 1][d]) return;
      toUpload.push({ key, y, m, d, session: { intensity: s.intensity, text: s.text || "", date: key } });
    });
  });

  const finish = () => {
    delete local[a.id].sessions;
    writeLocal(local);
  };

  if (!toUpload.length) {
    finish();
    return Promise.resolve();
  }

  const batch = db.batch();
  toUpload.forEach(u => batch.set(sessionsCollection(a.id).doc(u.key), sessionWriteFields(u.session)));

  return batch.commit()
    .then(() => {
      toUpload.forEach(u => {
        if (u.y !== year) return;
        if (!a.sessions[u.m - 1]) a.sessions[u.m - 1] = {};
        a.sessions[u.m - 1][u.d] = u.session;
      });
      finish();
    })
    .catch(error => {
      // e.g. no permission for this athlete: leave the local copy alone
      console.warn("Could not upload local sessions for " + a.name, error);
    });
}

function updateTrainingPage() {
  const id = $("athleteSelect").value;
  const a = athletes.find(x => String(x.id) === id);
  if (!a) return;

  selectedAthlete = a;
  ensureAthleteDefaults(a);

  $("trainingAthleteName").innerText = a.name;
  $("trainingAthleteAge").innerText = trainingAgeText(a.dob);
  updateTrainingPageDays(a.dob);
  updateTrainingPageCountdown();

  const token = ++sessionLoadToken;
  $("monthGrid").innerHTML = "<p>Loading training sessions…</p>";

  loadSessions(a)
    .then(() => migrateLocalSessions(a))
    .then(() => {
      if (token === sessionLoadToken && selectedAthlete === a) updateMonthCalendar(a);
    })
    .catch(error => {
      console.error("Could not load training sessions", error);
      if (token === sessionLoadToken) {
        $("monthGrid").innerHTML = "<p>Could not load training sessions. Check your connection and permissions.</p>";
      }
    });
}

$("athleteSelect").addEventListener("change", updateTrainingPage);

$("monthSelect").addEventListener("change", () => {
  if (selectedAthlete) updateMonthCalendar(selectedAthlete);
});

function updateMonthCalendar(a, forcedMonth = null) {
  selectedAthlete = a;
  ensureAthleteDefaults(a);

  const grid = $("monthGrid");
  const year = new Date().getFullYear();
  const month = forcedMonth !== null ? forcedMonth : Number($("monthSelect").value);

  const monthNames = ["January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December"];
  const dayNames = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

  $("calendarMonth").innerText = monthNames[month];
  grid.innerHTML = "";

  const headerRow = document.createElement("div");
  headerRow.classList.add("calendar-header-row");
  dayNames.forEach(d => {
    const h = document.createElement("div");
    h.classList.add("calendar-header");
    h.innerText = d;
    headerRow.appendChild(h);
  });
  grid.appendChild(headerRow);

  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const firstDayIndex = (new Date(year, month, 1).getDay() + 6) % 7; // Mon = 0

  if (!a.sessions[month]) a.sessions[month] = {};

  for (let i = 0; i < firstDayIndex; i++) {
    const blank = document.createElement("div");
    blank.classList.add("day-box", "blank-day");
    grid.appendChild(blank);
  }

  for (let day = 1; day <= daysInMonth; day++) {
    const box = document.createElement("div");
    box.classList.add("day-box");

    const wd = document.createElement("div");
    wd.classList.add("weekday");
    wd.innerText = dayNames[(firstDayIndex + day - 1) % 7];

    const dn = document.createElement("div");
    dn.classList.add("day-number");
    dn.innerText = day;

    box.appendChild(wd);
    box.appendChild(dn);

    const session = a.sessions[month][day];
    if (session) {
      box.classList.add(`intensity-${session.intensity}`);
      const textDiv = document.createElement("div");
      textDiv.classList.add("day-text");
      textDiv.innerText = session.text;
      box.appendChild(textDiv);
    }

    box.onclick = () => openSessionEditor(day);
    if (!canEditCalendar()) box.style.cursor = "default";
    grid.appendChild(box);
  }

  const note = $("calendarViewOnlyNote");
  if (note) note.style.display = canEditCalendar() ? "none" : "block";

  updateIntensitySummary(a);
  updateYearIntensityGraph(a);
}

/* SESSION EDITOR */
function openSessionEditor(day) {
  if (!selectedAthlete) {
    alert("Select an athlete first.");
    return;
  }

  selectedDay = day;
  const month = Number($("monthSelect").value);
  const session = selectedAthlete.sessions?.[month]?.[day] || { intensity: "rest", text: "" };

  $("modalSession").value = session.text;
  $("modalIntensity").value = session.intensity;

  // club athletes can look at a session but not change it
  const editable = canEditCalendar();
  $("modalSession").disabled = !editable;
  $("modalIntensity").disabled = !editable;
  $("modalSave").style.display = editable ? "" : "none";
  $("modalClear").style.display = editable ? "" : "none";
  $("modalCancel").innerText = editable ? "Cancel" : "Close";

  // nothing to show on an empty day for a view-only user
  if (!editable && !selectedAthlete.sessions?.[month]?.[day]) return;

  $("modalBackdrop").style.display = "flex";
}

$("modalSave").onclick = () => {
  if (!canEditCalendar()) return;
  if (!selectedAthlete || selectedDay === null) return;

  const a = selectedAthlete;
  const day = selectedDay;
  const year = new Date().getFullYear();
  const month = Number($("monthSelect").value);
  const key = sessionKey(year, month, day);

  const session = {
    intensity: $("modalIntensity").value,
    text: $("modalSession").value,
    date: key
  };

  sessionsCollection(a.id).doc(key).set(sessionWriteFields(session))
    .then(() => {
      ensureAthleteDefaults(a);
      if (!a.sessions[month]) a.sessions[month] = {};
      a.sessions[month][day] = session;
      if (selectedAthlete === a) updateMonthCalendar(a);
      $("modalBackdrop").style.display = "none";
    })
    .catch(error => {
      console.error(error);
      alert("Could not save this session. You may not have permission, or you may be offline.");
    });
};

$("modalClear").onclick = () => {
  if (!canEditCalendar()) return;
  if (!selectedAthlete || selectedDay === null) return;

  const a = selectedAthlete;
  const day = selectedDay;
  const month = Number($("monthSelect").value);
  const key = sessionKey(new Date().getFullYear(), month, day);

  sessionsCollection(a.id).doc(key).delete()
    .then(() => {
      if (a.sessions && a.sessions[month]) delete a.sessions[month][day];
      if (selectedAthlete === a) updateMonthCalendar(a);
      $("modalBackdrop").style.display = "none";
    })
    .catch(error => {
      console.error(error);
      alert("Could not clear this session. You may not have permission, or you may be offline.");
    });
};

$("modalCancel").onclick = () => {
  $("modalBackdrop").style.display = "none";
};

/* INTENSITY SUMMARY + PERCENT */
function countIntensities(a) {
  const c = { rest: 0, low: 0, med: 0, high: 0, competition: 0 };
  Object.values(a.sessions || {}).forEach(days => {
    Object.values(days).forEach(s => {
      if (s && c[s.intensity] !== undefined) c[s.intensity]++;
    });
  });
  return c;
}

function updateIntensitySummary(a) {
  const c = countIntensities(a);
  const total = c.rest + c.low + c.med + c.high + c.competition;
  const pct = n => (total === 0 ? "0%" : Math.round((n / total) * 100) + "%");

  const map = {
    Rest: "rest", Low: "low", Med: "med", High: "high", Competition: "competition"
  };

  Object.keys(map).forEach(label => {
    const sum = $("sum" + label);
    const per = $("pct" + label);
    if (sum) sum.innerText = c[map[label]];
    if (per) per.innerText = pct(c[map[label]]);
  });
}

/* YEARLY INTENSITY GRAPH */
let yearIntensityChart = null;

function updateYearIntensityGraph(a) {
  const canvas = $("yearIntensityChart");
  if (!canvas || typeof Chart === "undefined") return;

  const monthly = {
    rest: Array(12).fill(0),
    low: Array(12).fill(0),
    med: Array(12).fill(0),
    high: Array(12).fill(0),
    competition: Array(12).fill(0)
  };

  Object.keys(a.sessions || {}).forEach(month => {
    Object.values(a.sessions[month]).forEach(s => {
      if (s && monthly[s.intensity]) monthly[s.intensity][Number(month)]++;
    });
  });

  if (yearIntensityChart) yearIntensityChart.destroy();

  yearIntensityChart = new Chart(canvas.getContext("2d"), {
    type: "line",
    data: {
      labels: ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"],
      datasets: [
        { label: "Rest", data: monthly.rest, borderColor: "#d9d9d9", tension: 0.3 },
        { label: "Low", data: monthly.low, borderColor: "#b3e6b3", tension: 0.3 },
        { label: "Medium", data: monthly.med, borderColor: "#ffe680", tension: 0.3 },
        { label: "High", data: monthly.high, borderColor: "#ff9999", tension: 0.3 },
        { label: "Competition", data: monthly.competition, borderColor: "#80b3ff", tension: 0.3 }
      ]
    },
    options: {
      responsive: true,
      scales: {
        y: { beginAtZero: true, title: { display: true, text: "Sessions per Month" } }
      }
    }
  });
}

/* =========================================================
   NAVIGATION
========================================================= */
function activatePage(id) {
  document.querySelectorAll(".page").forEach(p => p.classList.remove("active"));
  $(id).classList.add("active");
}

function showPage(id) {
  activatePage(id);

  if (id === "home") loadCoachAthletes();

  if (id === "athlete") {
    loadCoachAthletes();
    updatePBTable();
  }

  if (id === "training") {
    updateTrainingDropdown();
    if ($("athleteSelect").value) updateTrainingPage();
  }

  if (id === "pendingAthletes") loadPendingAthletes();
}

$("navHome").onclick = () => showPage("home");
$("navAthlete").onclick = () => showPage("athlete");
$("navTraining").onclick = () => showPage("training");
$("navDrills").onclick = () => showPage("drills");
$("navCalculator").onclick = () => showPage("calculator");
$("navCoach").onclick = () => showPage("coach");
$("navStrength").onclick = () => showPage("strength");
$("navPending").onclick = () => showPage("pendingAthletes");

/* =========================================================
   PACE CALCULATOR
========================================================= */
function setText(id, text) {
  const el = $(id);
  if (el) el.innerText = text;
}

/* Each table: { idPrefix: { distance: seconds adjustment vs race pace } } */
const CALCULATORS = {
  "400m": {
    meters: 400, dp: 1, labelled: [],
    tables: {
      rp400: { 100: 0, 200: 0, 300: 0 },
      al400: { 30: -0.5, 60: -0.8, 100: -1.0, 150: -1.5 },
      se400: { 150: -1.0, 200: -1.5, 300: -2.0, 400: -2.5 },
      lt400: { 100: 1.0, 150: 1.5, 200: 2.0, 300: 3.0 },
      int400: { 200: 1.0, 300: 1.5, 400: 2.0, 600: 3.0 },
      vo2400: { 300: 2.0, 400: 3.0, 600: 4.0, 800: 14.0 }
    }
  },
  "800m": {
    meters: 800, dp: 1, labelled: ["rp800", "se800", "reps800", "int800", "vo2800"],
    tables: {
      rp800: { 200: 0, 300: 0, 400: 0, 500: 0, 600: 0 },
      se800: { 200: -1, 300: -1.5, 400: -2.5, 500: -3.5, 600: -4.5 },
      reps800: { 100: -2, 150: -2.5, 200: -3, 250: -3.5, 300: -4, 400: -6 },
      int800: { 200: 2, 300: 3, 400: 4, 500: 5, 600: 7, 800: 10 },
      vo2800: { 400: 6, 500: 8, 600: 10, 800: 14 }
    }
  },
  "1500m": {
    meters: 1500, dp: 0, labelled: [],
    tables: {
      rp: { 300: 0, 400: 0, 500: 0, 600: 0, 800: 0, 1000: 0, 1200: 0 },
      se: { 150: 0, 200: 0, 300: -2, 400: -3, 500: 0, 600: 0 },
      as: { 400: 0, 500: 0, 600: 0, 800: 5, 1000: 8, 1200: 10, 1600: 0 },
      reps: { 100: -1, 200: -2, 300: -3, 400: -4, 500: -5 },
      int: { 400: 2, 500: 3, 600: 4, 800: 6, 1000: 8 },
      vo2: { 400: 0, 500: 0, 600: 0, 800: 0, 1000: 0, 1200: 0 }
    }
  },
  "mile": {
    meters: 1609, dp: 0, labelled: [],
    tables: {
      mile_rp: { 400: 0, 800: 0, 1200: 0 },
      mile_se: { 200: -1, 300: -2, 400: -3, 600: -4 },
      mile_as: { 600: 3, 800: 5, 1000: 8, 1200: 10, 1600: 12 },
      mile_reps: { 100: -1, 200: -2, 300: -3, 400: -4 },
      mile_int: { 400: 2, 600: 4, 800: 6, 1000: 8 },
      mile_vo2: { 400: 0, 600: 0, 800: 0, 1000: 0 }
    }
  }
};


/* Sprint calculators: time = perMetre * distance * factor + adjustment.
   PB is entered in seconds (e.g. 12.5). These factors are estimates —
   adjust them here to suit your athletes. */
CALCULATORS["100m"] = {
  meters: 100, plain: true,
  factors: { acc100: 1.15, mv100: 0.9, se100: 1.03 },
  tables: {
    rp100: { 30: 0, 60: 0, 80: 0, 100: 0 },
    acc100: { 20: 0, 30: 0, 40: 0, 60: 0 },
    mv100: { 20: 0, 30: 0 },
    se100: { 120: 0, 150: 0, 200: 0 }
  },
  labelled: []
};
CALCULATORS["200m"] = {
  meters: 200, plain: true,
  factors: { acc200: 1.12, se200: 1.03, lt200: 1.08 },
  tables: {
    rp200: { 50: 0, 100: 0, 150: 0, 200: 0 },
    acc200: { 30: 0, 60: 0, 100: 0 },
    se200: { 250: 0, 300: 0, 350: 0 },
    lt200: { 300: 0, 350: 0, 400: 0 }
  },
  labelled: []
};

/* Distance running: pace zones as seconds per km relative to race pace
   ([fast, slow]; a single value uses the same number twice). */
function zonesFromTempo(t) {
  return {
    rp: [0, 0],
    recovery: [t + 60, t + 90],
    easy: [t + 30, t + 60],
    tempo: [t, t],
    threshold: [t - 10, t - 5],
    vo2: [t - 35, t - 25]
  };
}

const ENDURANCE = {
  "3000m": { km: 3, prefix: "z3000", zones: zonesFromTempo(25), splits: [400, 800, 1000, 2000] },
  "10k": { km: 10, prefix: "z10k", zones: zonesFromTempo(15), splits: [1000, 2000, 3000, 5000, 8000] },
  "half": {
    km: 21.0975, prefix: "zhalf", hms: true,
    zones: {
      rp: [0, 0], recovery: [60, 90], easy: [35, 60], steady: [15, 25],
      tempo: [3, 8], threshold: [-10, -4]
    },
    splits: [5000, 10000, 15000, 20000]
  },
  "marathon": {
    km: 42.195, prefix: "zmar", hms: true,
    zones: {
      mp: [0, 0], recovery: [65, 95], easy: [40, 65], steady: [12, 22],
      threshold: [-22, -12]
    },
    splits: [5000, 10000, 21098, 30000, 35000, 40000]
  }
};

function calculateEndurance(cfg, totalSeconds) {
  const racePerKm = totalSeconds / cfg.km;
  const range = (v, mult) => {
    const lo = toTime((racePerKm + v[0]) * mult);
    const hi = toTime((racePerKm + v[1]) * mult);
    return v[0] === v[1] ? lo : `${lo} – ${hi}`;
  };

  Object.keys(cfg.zones).forEach(zone => {
    setText(`${cfg.prefix}_${zone}_km`, range(cfg.zones[zone], 1));
    setText(`${cfg.prefix}_${zone}_400`, range(cfg.zones[zone], 0.4));
  });

  cfg.splits.forEach(dist => {
    setText(`${cfg.prefix}_split_${dist}`, toTime((racePerKm / 1000) * dist));
  });
}

/* returns true when something was calculated */
function calculatePaces(event, pb) {
  let totalSeconds = timeToSeconds(pb, event);

  // Half / marathon: "1:35" means 1h 35m, "1:35:00" means 1h 35m 00s
  if ((event === "half" || event === "marathon") && /^\d+:\d{1,2}$/.test(String(pb).trim())) {
    totalSeconds *= 60;
  }

  if (!totalSeconds) {
    alert("Please enter a valid PB, e.g. 17:50, 55.4 (sprints) or 1:35:00 (half / marathon).");
    return false;
  }

  /* 5K — zones + splits */
  if (event === "5k") {
    const racePacePerKm = totalSeconds / 5;
    const tempoPerKm = racePacePerKm + 17;
    const perK = (lo, hi) => `${toTime(lo)} – ${toTime(hi)}`;
    const per400 = (lo, hi) => `${toTime(lo * 0.4)} – ${toTime(hi * 0.4)}`;

    setText("rp5k_km", toTime(racePacePerKm));
    setText("rp5k_400", toTime(racePacePerKm * 0.4));

    const zones = [
      ["z1", tempoPerKm + 60, tempoPerKm + 90],   // recovery
      ["z2", tempoPerKm + 30, tempoPerKm + 60],   // easy
      ["z4", tempoPerKm - 10, tempoPerKm - 5],    // threshold
      ["z5", tempoPerKm - 35, tempoPerKm - 25]    // VO2
    ];
    zones.forEach(([id, lo, hi]) => {
      setText(`${id}km`, perK(lo, hi));
      setText(`${id}_400`, per400(lo, hi));
    });

    setText("z3km", toTime(tempoPerKm));
    setText("z3_400", per400(tempoPerKm - 2, tempoPerKm + 2));

    [400, 800, 1000, 2000, 3000, 4000].forEach(dist => {
      setText(`split_${dist}`, toTime((racePacePerKm / 1000) * dist));
    });

    return true;
  }

  if (ENDURANCE[event]) {
    calculateEndurance(ENDURANCE[event], totalSeconds);
    return true;
  }

  const calc = CALCULATORS[event];
  if (!calc) {
    alert("There is no pace calculator for this event yet.");
    return false;
  }

  const perM = totalSeconds / calc.meters;

  Object.keys(calc.tables).forEach(prefix => {
    const labelled = calc.labelled.includes(prefix);
    Object.keys(calc.tables[prefix]).forEach(dist => {
      const secs = perM * Number(dist) * ((calc.factors && calc.factors[prefix]) || 1) + calc.tables[prefix][dist];
      const time = calc.plain ? formatRaceTime(secs) : toTime(secs, calc.dp);
      setText(`${prefix}_${dist}`, labelled ? `${dist}m: ${time}` : time);
    });
  });

  if (event === "mile") setText("mile_rp_1609", toTime(totalSeconds));

  return true;
}

/* =========================================================
   PACE TYPE DROPDOWN + ZONE VISIBILITY
========================================================= */
const paceOptions = {
  "100m": [
    { value: "rp", label: "Race Pace" },
    { value: "acc", label: "Acceleration" },
    { value: "mv", label: "Maximum Velocity" },
    { value: "se", label: "Speed Endurance" }
  ],
  "200m": [
    { value: "rp", label: "Race Pace" },
    { value: "acc", label: "Acceleration" },
    { value: "se", label: "Speed Endurance" },
    { value: "lt", label: "Lactate Tolerance" }
  ],
  "400m": [
    { value: "rp", label: "Race Pace" },
    { value: "alactic", label: "Short Speed Alactic" },
    { value: "se", label: "Speed Endurance" },
    { value: "lt", label: "Lactic Tolerance" },
    { value: "intervals", label: "Intervals" },
    { value: "vo2", label: "VO₂ Max" }
  ],
  "800m": [
    { value: "rp", label: "Race Pace" },
    { value: "se", label: "Speed Endurance" },
    { value: "reps", label: "Reps" },
    { value: "int", label: "Intervals" },
    { value: "vo2", label: "VO₂ Max" }
  ],
  "1500m": [
    { value: "rp", label: "Race Pace" },
    { value: "se", label: "Speed Endurance" },
    { value: "as", label: "Aerobic Support" },
    { value: "reps", label: "Reps" },
    { value: "int", label: "Intervals" },
    { value: "vo2", label: "VO₂ Max" }
  ],
  "mile": [
    { value: "rp", label: "Race Pace" },
    { value: "se", label: "Speed Endurance" },
    { value: "as", label: "Aerobic Support" },
    { value: "reps", label: "Reps" },
    { value: "int", label: "Intervals" },
    { value: "vo2", label: "VO₂ Max" }
  ],
  "3000m": [
    { value: "rp", label: "Race Pace" },
    { value: "recovery", label: "Recovery" },
    { value: "easy", label: "Easy" },
    { value: "tempo", label: "Tempo" },
    { value: "threshold", label: "Threshold" },
    { value: "vo2", label: "VO₂ Max" }
  ],
  "5k": [
    { value: "rp", label: "Race Pace" },
    { value: "recovery", label: "Recovery" },
    { value: "easy", label: "Easy" },
    { value: "tempo", label: "Tempo" },
    { value: "threshold", label: "Threshold" },
    { value: "vo2", label: "VO₂ Max" }
  ],
  "10k": [
    { value: "rp", label: "Race Pace" },
    { value: "recovery", label: "Recovery" },
    { value: "easy", label: "Easy" },
    { value: "tempo", label: "Tempo" },
    { value: "threshold", label: "Threshold" },
    { value: "vo2", label: "VO₂ Max" }
  ],
  "half": [
    { value: "rp", label: "Race Pace" },
    { value: "recovery", label: "Recovery" },
    { value: "easy", label: "Easy" },
    { value: "steady", label: "Steady" },
    { value: "tempo", label: "Tempo" },
    { value: "threshold", label: "Threshold" }
  ],
  "marathon": [
    { value: "recovery", label: "Recovery" },
    { value: "easy", label: "Easy" },
    { value: "steady", label: "Steady" },
    { value: "mp", label: "Marathon Pace" },
    { value: "threshold", label: "Threshold" }
  ]
};

const ZONE_CONTAINERS = {
  "100m": "zones-100",
  "200m": "zones-200",
  "400m": "zones-400",
  "800m": "zones-800",
  "1500m": "zones-1500",
  "mile": "zones-mile",
  "3000m": "zones-3000",
  "5k": "zones-5k",
  "10k": "zones-10k",
  "half": "zones-half",
  "marathon": "zones-marathon"
};

const paceDescriptions = {
  "100m": {
    rp: "Average pace over the first 30–100m of your 100m. Times are cumulative from the gun.",
    acc: "Drive phase from the blocks or a standing start. Projection first, then gradually rising to upright running. Full recovery between reps.",
    mv: "Flying runs at maximum velocity after a build-up of 20–30m. Tall, relaxed and fast. Full recovery.",
    se: "Fast running beyond race distance (120–200m) to hold form and speed as fatigue builds."
  },
  "200m": {
    rp: "Cumulative split times at race pace through the bend and home straight.",
    acc: "Fast starts and bend running from 30–100m. Controlled, powerful and relaxed.",
    se: "Reps of 250–350m slightly slower than race pace per metre. Builds the ability to hold speed late in the race.",
    lt: "Longer, hard reps (300–400m) that build lactate tolerance. Long recoveries and maintain form."
  },
  "3000m": {
    rp: "Your goal 3000m pace held evenly. Splits are cumulative from the gun.",
    recovery: "Very easy running that promotes blood flow and recovery.",
    easy: "Comfortable aerobic running that builds endurance.",
    tempo: "Comfortably hard, controlled effort that improves your ability to sustain a faster pace.",
    threshold: "Hard aerobic running near lactate threshold.",
    vo2: "Fast intervals at around 3000m race pace or quicker, at your aerobic ceiling."
  },
  "10k": {
    rp: "Your goal 10K pace held evenly. Splits are cumulative from the gun.",
    recovery: "Very easy running that promotes blood flow and recovery.",
    easy: "Comfortable aerobic running that builds endurance.",
    tempo: "Comfortably hard, controlled effort held for 20–40 minutes.",
    threshold: "Hard aerobic running near lactate threshold, around 10K effort or slightly slower.",
    vo2: "Fast intervals faster than 10K pace at your aerobic ceiling."
  },
  "half": {
    rp: "Your goal half marathon pace held evenly. Splits are cumulative clock times.",
    recovery: "Very easy running that promotes blood flow and recovery.",
    easy: "Comfortable aerobic running that builds endurance.",
    steady: "Moderate aerobic running between easy and tempo — controlled but purposeful.",
    tempo: "Comfortably hard, sustained running close to half marathon pace.",
    threshold: "Hard aerobic running a little faster than half marathon pace."
  },
  "marathon": {
    mp: "Your goal marathon pace held evenly. Splits are cumulative clock times.",
    recovery: "Very easy running that promotes blood flow and recovery.",
    easy: "Comfortable aerobic running that builds endurance.",
    steady: "Moderate aerobic running just quicker than easy; the base of long runs.",
    threshold: "Hard aerobic running faster than marathon pace; used in shorter blocks."
  },
  "5k": {
    rp: "Your goal 5K pace, held evenly from the first kilometre to the last.",
    recovery: "Very easy running that promotes blood flow and helps you bounce back. Typically continuous running for 10–40 minutes at a relaxed, gentle effort.",
    easy: "Comfortable aerobic running that builds endurance. Usually steady continuous runs for 20–60 minutes, smooth and conversational.",
    tempo: "Comfortably hard, controlled effort that improves your ability to sustain a faster pace for longer.",
    threshold: "Hard aerobic running near lactate threshold. Typically 10 sec faster per km than tempo pace. Improves lactic tolerance.",
    vo2: "Fast intervals at your aerobic ceiling — breathing hard, pushing limits."
  },
  "mile": {
    rp: "Race pace rhythm for the Mile. Controlled opening lap, settle into pace through the middle section and gradually build towards the final 400m.",
    se: "Speed Endurance develops the ability to maintain mile pace under fatigue. Faster than race pace but repeatable. Typical repetitions range from 200m–600m.",
    as: "Aerobic Support develops strength and endurance around race pace. Typical repetitions range from 600m–1600m with controlled recoveries.",
    reps: "Short, fast repetitions focused on speed, efficiency and running mechanics. Typical repetitions range from 100m–400m with generous recovery.",
    int: "Intervals improve aerobic capacity and ability to sustain a high pace. Typical repetitions range from 400m–1000m.",
    vo2: "VO₂ Max training at maximum aerobic intensity. Hard but controlled running designed to improve oxygen uptake and race performance."
  },
  "1500m": {
    rp: "Race‑pace rhythm for 1500m. Smooth early, controlled through the middle, and lifting over the final 300m.",
    se: "Speed Endurance develops the ability to hold form under rising fatigue. Faster than race pace but repeatable.",
    as: "Aerobic Support builds strength for the middle laps and supports late‑race rhythm. Controlled, smooth running.",
    reps: "Short, fast repetitions for speed and mechanics. Relaxed but quick, full posture and stride control.",
    int: "Intervals provide controlled aerobic support slightly slower than RP. Helps maintain rhythm and efficiency.",
    vo2: "VO₂ Max work at your aerobic ceiling. Hard but sustainable rhythm."
  },
  "800m": {
    rp: "Your true 800m race rhythm — start fast and controlled, settle into rhythm, maintain pace through 400–600m, adjust position accordingly at 600m, ready to attack the final 120m.",
    se: "Faster than race pace with short recovery. Extends your ability to stay fast under rising lactate.",
    reps: "Short, fast reps with full recovery. Pure speed development — relaxed mechanics, long stride, sharp acceleration.",
    int: "Controlled aerobic reps slower than RP. Builds second‑lap strength with smoother rhythm and better oxygen delivery.",
    vo2: "VO₂ Max work boosts your top‑end aerobic engine. Fast enough to push oxygen uptake, but controlled so you can finish the whole session strong."
  },
  "400m": {
    rp: "A controlled sprint: smooth first 50–60m, fast relaxed running to 200m, hold rhythm through the third 100m, finish with posture and arm drive as fatigue rises. Reps: 100–300m, Recovery: 1:5+.",
    alactic: "Pure speed and acceleration — sharp, snappy, and relaxed. Focus on tall posture and crisp mechanics without fatigue.",
    se: "Fast running under rising fatigue. Teaches you to hold form and rhythm when the legs tighten.",
    lt: "High‑intensity running that builds the ability to handle heavy lactate. Maintain posture and arm drive as the burn increases.",
    intervals: "Smooth, fast aerobic support work. Controlled rhythm running that strengthens late‑race pace.",
    vo2: "Fast, sustained running at your aerobic ceiling. Helps sprinters stay strong and efficient under fatigue."
  }
};

function updatePaceDropdown() {
  const event = $("calcEvent").value;
  const paceSelect = $("paceType");

  paceSelect.innerHTML = '<option value="">Select pace type…</option>';

  (paceOptions[event] || []).forEach(option => {
    const opt = document.createElement("option");
    opt.value = option.value;
    opt.textContent = option.label;
    paceSelect.appendChild(opt);
  });
}

function defaultPaceType() {
  const paceSelect = $("paceType");
  if (!paceSelect.value && paceSelect.options.length > 1) paceSelect.selectedIndex = 1;
}

function openCard(card) {
  if (!card) return;
  card.style.display = "block";
  const header = card.querySelector(".card-header");
  const content = card.querySelector(".card-content");
  if (header) header.classList.add("open");
  if (content) content.classList.add("open");
}

function showCorrectZones(event) {
  Object.values(ZONE_CONTAINERS).forEach(id => {
    const el = $(id);
    if (!el) return;
    el.style.display = "none";
    const card = el.closest(".card");
    if (card) card.style.display = "none";
  });

  const splitsCard = $("splits-5k") ? $("splits-5k").closest(".card") : null;
  if (splitsCard) splitsCard.style.display = "none";

  const container = $(ZONE_CONTAINERS[event]);
  if (!container) return;

  container.style.display = "block";
  openCard(container.closest(".card"));

  if (event === "5k") openCard(splitsCard);
}

function filterPaceType() {
  const selected = $("paceType").value;
  const event = $("calcEvent").value;

  const ids = event === "5k"
    ? ["zones-5k", "splits-5k"]
    : [ZONE_CONTAINERS[event]].filter(Boolean);

  ids.forEach(id => {
    document.querySelectorAll(`#${id} .zone-block`).forEach(z => {
      z.style.display = selected && z.dataset.pace === selected ? "block" : "none";
    });
  });
}

function updateDescription() {
  const event = $("calcEvent").value;
  const pace = $("paceType").value;
  const box = $("paceDescription");

  const text = paceDescriptions[event] && paceDescriptions[event][pace];

  if (!text) {
    box.style.display = "none";
    box.innerText = "";
    return;
  }

  box.innerText = text;
  box.style.display = "block";
}

function toggleCard(header) {
  const content = header.nextElementSibling;
  header.classList.toggle("open");
  content.classList.toggle("open");
}

$("calcEvent").addEventListener("change", () => {
  updatePaceDropdown();
  defaultPaceType();
  filterPaceType();
  updateDescription();
  showCorrectZones($("calcEvent").value);
});

$("paceType").addEventListener("change", () => {
  filterPaceType();
  updateDescription();
});

$("calcButton").addEventListener("click", () => {
  const event = $("calcEvent").value;
  const pb = $("calcPB").value.trim();

  if (!calculatePaces(event, pb)) return;

  showCorrectZones(event);
  defaultPaceType();
  filterPaceType();
  updateDescription();
});

/* =========================================================
   INIT
========================================================= */
function init() {
  const user = getCurrentUser();

  // hide coach-only features from non-coaches
  if (user.role !== "coach") {
    ["navCoach", "navPending", "coach"].forEach(id => {
      const el = $(id);
      if (el) el.style.display = "none";
    });
  }

  const welcome = $("welcomeUser");
  if (welcome && user.name) welcome.innerText = "Welcome, " + user.name;

  loadData();
  populateYearSelector();
  $("monthSelect").value = String(new Date().getMonth());

  // calculator defaults
  updatePaceDropdown();
  defaultPaceType();
  filterPaceType();
  updateDescription();
  showCorrectZones($("calcEvent").value);

  updateHomePage();
  showPage("home");
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", init);
} else {
  init();
}
