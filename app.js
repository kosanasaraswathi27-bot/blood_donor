/* =========================================================================
   RedPulse — Emergency Blood Donor Matching (client-side demo)
   Storage: localStorage, synced across browser tabs via the 'storage' event
   and a same-tab pub/sub bus. Swap `Store` for a real backend (Firebase,
   Supabase, etc.) to get true cross-device real-time sync — see README.
   ========================================================================= */

/* ---------------- Blood type compatibility ---------------- */
const COMPATIBILITY = {
  "O-":  ["O-","O+","A-","A+","B-","B+","AB-","AB+"],
  "O+":  ["O+","A+","B+","AB+"],
  "A-":  ["A-","A+","AB-","AB+"],
  "A+":  ["A+","AB+"],
  "B-":  ["B-","B+","AB-","AB+"],
  "B+":  ["B+","AB+"],
  "AB-": ["AB-","AB+"],
  "AB+": ["AB+"],
};
function canDonateTo(donorType, recipientType){
  return (COMPATIBILITY[donorType] || []).includes(recipientType);
}

/* ---------------- Distance + privacy-safe proximity ---------------- */
function haversineKm(lat1, lng1, lat2, lng2){
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI/180;
  const dLng = (lng2 - lng1) * Math.PI/180;
  const a = Math.sin(dLat/2)**2 +
            Math.cos(lat1*Math.PI/180) * Math.cos(lat2*Math.PI/180) *
            Math.sin(dLng/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}
function proximityLabel(km){
  if (km == null) return "Proximity unavailable";
  if (km <= 2) return "Within 2 km";
  if (km <= 5) return "Within 5 km";
  if (km <= 10) return "Within 10 km";
  if (km <= 25) return "Within 25 km";
  return "25+ km away";
}

/* ---------------- Storage layer ---------------- */
const Store = {
  key(name){ return `redpulse_${name}`; },
  get(name){
    try { return JSON.parse(localStorage.getItem(this.key(name))) || []; }
    catch(e){ return []; }
  },
  set(name, value){
    localStorage.setItem(this.key(name), JSON.stringify(value));
    bus.dispatchEvent(new CustomEvent("changed", { detail: name }));
  },
  donors(){ return this.get("donors"); },
  saveDonors(list){ this.set("donors", list); },
  requests(){ return this.get("requests"); },
  saveRequests(list){ this.set("requests", list); },
};
const bus = new EventTarget();
window.addEventListener("storage", () => bus.dispatchEvent(new CustomEvent("changed", { detail: "external" })));

function uid(prefix){ return prefix + "_" + Math.random().toString(36).slice(2,9); }
function nowTs(){ return Date.now(); }
function fmtTime(ts){ return new Date(ts).toLocaleTimeString([], {hour:"2-digit", minute:"2-digit", second:"2-digit"}); }

/* =========================================================================
   Role switching
   ========================================================================= */
document.querySelectorAll(".role-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".role-btn").forEach(b => { b.classList.remove("active"); b.setAttribute("aria-selected","false"); });
    btn.classList.add("active"); btn.setAttribute("aria-selected","true");
    document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
    document.getElementById("view-" + btn.dataset.role).classList.add("active");
  });
});

/* =========================================================================
   DONOR REGISTRATION
   ========================================================================= */
let donorLocationPending = null; // {lat,lng} captured before submit

document.getElementById("donLocateBtn").addEventListener("click", () => {
  const status = document.getElementById("donLocateStatus");
  if (!navigator.geolocation){ status.textContent = "Geolocation not supported on this device."; return; }
  status.textContent = "Locating…";
  navigator.geolocation.getCurrentPosition(
    pos => {
      donorLocationPending = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      status.textContent = "✓ Location captured (kept private, never shown exactly).";
    },
    () => { status.textContent = "Couldn't get location — you can still register, matching will use blood type only."; },
    { timeout: 8000 }
  );
});

document.getElementById("donorForm").addEventListener("submit", e => {
  e.preventDefault();
  const donor = {
    id: uid("donor"),
    name: document.getElementById("donName").value.trim(),
    phone: document.getElementById("donPhone").value.trim(),
    bloodType: document.getElementById("donBloodType").value,
    lat: donorLocationPending ? donorLocationPending.lat : null,
    lng: donorLocationPending ? donorLocationPending.lng : null,
    hasLocation: !!donorLocationPending,
    registeredAt: nowTs(),
  };
  const list = Store.donors();
  list.push(donor);
  Store.saveDonors(list);

  sessionStorage.setItem("redpulse_active_donor", donor.id);
  donorLocationPending = null;
  document.getElementById("donorForm").reset();
  document.getElementById("donLocateStatus").textContent = "";

  const note = document.getElementById("donorRegisteredNote");
  note.classList.remove("hidden");
  note.textContent = `Registered as ${donor.name} (${donor.bloodType}). You'll see matching urgent requests in the panel to the right.`;

  renderDonorView();
  renderAllDonorsTable();
});

/* ---------------- Active donor context (who is "logged in" as donor) ---------------- */
function getActiveDonorId(){ return sessionStorage.getItem("redpulse_active_donor"); }
function setActiveDonorId(id){ sessionStorage.setItem("redpulse_active_donor", id); renderDonorView(); }

function renderDonorContext(){
  const donors = Store.donors();
  const container = document.getElementById("donorContext");
  if (donors.length === 0){
    container.innerHTML = `No donors registered on this device yet — register on the left to see matching requests.`;
    return;
  }
  const activeId = getActiveDonorId() || donors[donors.length-1].id;
  if (!sessionStorage.getItem("redpulse_active_donor")) setActiveDonorId(activeId);

  const options = donors.map(d =>
    `<option value="${d.id}" ${d.id === activeId ? "selected" : ""}>${escapeHtml(d.name)} — ${d.bloodType}</option>`
  ).join("");
  container.innerHTML = `Viewing requests as
    <select id="donorPicker" style="display:inline-block;width:auto;margin:0 0 0 6px;padding:4px 8px;font-size:13px;">
      ${options}
    </select>`;
  document.getElementById("donorPicker").addEventListener("change", e => setActiveDonorId(e.target.value));
}

/* =========================================================================
   REQUEST CREATION (requester side)
   ========================================================================= */
let reqLocationPending = null;
let activeRequestId = sessionStorage.getItem("redpulse_active_request") || null;
let stopwatchTimer = null;

document.getElementById("reqLocateBtn").addEventListener("click", () => {
  const status = document.getElementById("reqLocateStatus");
  if (!navigator.geolocation){ status.textContent = "Geolocation not supported on this device."; return; }
  status.textContent = "Locating…";
  navigator.geolocation.getCurrentPosition(
    pos => {
      reqLocationPending = { lat: pos.coords.latitude, lng: pos.coords.longitude };
      status.textContent = "✓ Location captured for donor proximity matching.";
    },
    () => { status.textContent = "Couldn't get location — matching will use blood type only (no proximity ranking)."; },
    { timeout: 8000 }
  );
});

document.getElementById("requestForm").addEventListener("submit", e => {
  e.preventDefault();
  const request = {
    id: uid("req"),
    patient: document.getElementById("reqPatient").value.trim(),
    bloodType: document.getElementById("reqBloodType").value,
    units: Number(document.getElementById("reqUnits").value) || 1,
    hospital: document.getElementById("reqHospital").value.trim(),
    lat: reqLocationPending ? reqLocationPending.lat : null,
    lng: reqLocationPending ? reqLocationPending.lng : null,
    hasLocation: !!reqLocationPending,
    createdAt: nowTs(),
    matchedAt: null,
    notifiedAt: null,
    confirmedAt: null,
    status: "created", // created -> matching -> notified -> confirmed | no_match
    matchedDonorIds: [],
    donorResponses: {}, // donorId -> {status: pending|confirmed|declined, at}
  };

  // --- MATCHING ---
  const donors = Store.donors();
  const compatible = donors.filter(d => canDonateTo(d.bloodType, request.bloodType));
  const withDistance = compatible.map(d => {
    const km = (request.hasLocation && d.hasLocation)
      ? haversineKm(request.lat, request.lng, d.lat, d.lng)
      : null;
    return { donorId: d.id, km };
  }).sort((a,b) => (a.km ?? Infinity) - (b.km ?? Infinity));

  request.matchedAt = nowTs();
  request.matchedDonorIds = withDistance.map(x => x.donorId);
  withDistance.forEach(x => { request.donorResponses[x.donorId] = { status: "pending", at: nowTs(), km: x.km }; });
  request.status = request.matchedDonorIds.length > 0 ? "notified" : "no_match";
  request.notifiedAt = request.matchedDonorIds.length > 0 ? nowTs() : null;

  const list = Store.requests();
  list.push(request);
  Store.saveRequests(list);

  activeRequestId = request.id;
  sessionStorage.setItem("redpulse_active_request", activeRequestId);
  document.getElementById("requestForm").reset();
  document.getElementById("reqLocateStatus").textContent = "";
  reqLocationPending = null;

  setPulseUrgent(true);
  renderRequesterView();
  renderDonorView();
});

document.getElementById("reqNewBtn").addEventListener("click", () => {
  activeRequestId = null;
  sessionStorage.removeItem("redpulse_active_request");
  setPulseUrgent(false);
  renderRequesterView();
});

/* ---------------- Requester live view ---------------- */
function renderRequesterView(){
  const emptyEl = document.getElementById("requesterEmpty");
  const activeEl = document.getElementById("requesterActive");

  if (!activeRequestId){
    emptyEl.classList.remove("hidden");
    activeEl.classList.add("hidden");
    stopStopwatch();
    return;
  }
  const req = Store.requests().find(r => r.id === activeRequestId);
  if (!req){
    activeRequestId = null;
    sessionStorage.removeItem("redpulse_active_request");
    renderRequesterView();
    return;
  }
  emptyEl.classList.add("hidden");
  activeEl.classList.remove("hidden");

  // Timeline
  const donors = Store.donors();
  const anyConfirmed = Object.values(req.donorResponses).some(r => r.status === "confirmed");
  const steps = [
    { label: "Request created", done: true, at: req.createdAt },
    { label: "Matching nearby eligible donors", done: !!req.matchedAt, at: req.matchedAt },
    { label: `Donors notified (${req.matchedDonorIds.length})`, done: req.status !== "created" && req.matchedDonorIds.length > 0, at: req.notifiedAt },
    { label: anyConfirmed ? "Donor confirmed" : "Awaiting donor response", done: anyConfirmed, at: req.confirmedAt },
  ];
  const timelineEl = document.getElementById("statusTimeline");
  timelineEl.innerHTML = steps.map((s, i) => {
    const cls = s.done ? "done" : (i === steps.findIndex(x=>!x.done) ? "active" : "");
    return `<li class="${cls}">${s.label}${s.at ? `<span class="ts">${fmtTime(s.at)}</span>` : ""}</li>`;
  }).join("");

  // Matched donor list — proximity range only, never exact location
  document.getElementById("matchCount").textContent = req.matchedDonorIds.length;
  const listEl = document.getElementById("matchedDonorList");
  if (req.matchedDonorIds.length === 0){
    listEl.innerHTML = `<li class="empty-state">No registered donors currently match ${escapeHtml(req.bloodType)} in this network. Widen the donor base or check back shortly.</li>`;
  } else {
    listEl.innerHTML = req.matchedDonorIds.map(id => {
      const d = donors.find(x => x.id === id);
      const resp = req.donorResponses[id];
      if (!d) return "";
      const statusTag = resp.status === "confirmed" ? `<span class="tag status-confirmed">Confirmed</span>`
        : resp.status === "declined" ? `<span class="tag status-declined">Declined</span>`
        : `<span class="tag status-pending">Awaiting response</span>`;
      return `<li class="donor-card">
        <div class="who">
          <strong>${escapeHtml(d.name)}</strong>
          <span class="meta">Registered donor</span>
        </div>
        <div class="action-btns">
          <span class="tag type">${d.bloodType}</span>
          <span class="tag proximity">${proximityLabel(resp.km)}</span>
          ${statusTag}
        </div>
      </li>`;
    }).join("");
  }

  startStopwatch(req.createdAt, req.confirmedAt);
  setPulseUrgent(!req.confirmedAt);
}

function startStopwatch(startTs, stopTs){
  stopStopwatch();
  const el = document.getElementById("stopwatchDisplay");
  const tick = () => {
    const end = stopTs || nowTs();
    const ms = end - startTs;
    const mins = Math.floor(ms/60000);
    const secs = Math.floor((ms%60000)/1000);
    const tenths = Math.floor((ms%1000)/100);
    el.textContent = `${String(mins).padStart(2,"0")}:${String(secs).padStart(2,"0")}.${tenths}`;
  };
  tick();
  if (!stopTs) stopwatchTimer = setInterval(tick, 100);
}
function stopStopwatch(){ if (stopwatchTimer) clearInterval(stopwatchTimer); stopwatchTimer = null; }

/* =========================================================================
   DONOR: incoming requests, accept / decline
   ========================================================================= */
function renderDonorView(){
  renderDonorContext();
  const donorId = getActiveDonorId();
  const emptyEl = document.getElementById("donorEmpty");
  const listEl = document.getElementById("donorRequestList");

  if (!donorId){ emptyEl.classList.remove("hidden"); listEl.innerHTML = ""; renderAllDonorsTable(); return; }

  const requests = Store.requests().filter(r => r.matchedDonorIds.includes(donorId));
  if (requests.length === 0){
    emptyEl.classList.remove("hidden");
    listEl.innerHTML = "";
  } else {
    emptyEl.classList.add("hidden");
    listEl.innerHTML = requests.slice().reverse().map(r => {
      const resp = r.donorResponses[donorId];
      const km = resp ? resp.km : null;
      const actions = resp.status === "pending"
        ? `<div class="action-btns">
             <button class="accept" data-req="${r.id}" data-action="confirmed">Accept</button>
             <button class="decline" data-req="${r.id}" data-action="declined">Decline</button>
           </div>`
        : resp.status === "confirmed"
          ? `<span class="tag status-confirmed">You confirmed</span>`
          : `<span class="tag status-declined">You declined</span>`;
      return `<li class="donor-card">
        <div class="who">
          <strong>${escapeHtml(r.patient)} needs ${escapeHtml(r.bloodType)}</strong>
          <span class="meta">${escapeHtml(r.hospital)} · ${proximityLabel(km)} · requested ${fmtTime(r.createdAt)}</span>
        </div>
        ${actions}
      </li>`;
    }).join("");
  }
  renderAllDonorsTable();
}

document.getElementById("donorRequestList").addEventListener("click", e => {
  const btn = e.target.closest("button[data-action]");
  if (!btn) return;
  const donorId = getActiveDonorId();
  const requests = Store.requests();
  const req = requests.find(r => r.id === btn.dataset.req);
  if (!req || !donorId) return;

  req.donorResponses[donorId].status = btn.dataset.action;
  req.donorResponses[donorId].at = nowTs();
  if (btn.dataset.action === "confirmed" && !req.confirmedAt){
    req.confirmedAt = nowTs();
    req.status = "confirmed";
  }
  Store.saveRequests(requests);
  renderDonorView();
  renderRequesterView();
});

/* ---------------- Registered donor network table ---------------- */
function renderAllDonorsTable(){
  const donors = Store.donors();
  document.getElementById("donorNetworkCount").textContent = donors.length;
  const el = document.getElementById("allDonorsTable");
  if (donors.length === 0){
    el.innerHTML = `<p class="empty-state">No donors registered on this device yet.</p>`;
    return;
  }
  el.innerHTML = `<table>
    <thead><tr><th>Name</th><th>Blood type</th><th>Location</th><th>Registered</th></tr></thead>
    <tbody>
      ${donors.slice().reverse().map(d => `<tr>
        <td>${escapeHtml(d.name)}</td>
        <td><span class="tag type">${d.bloodType}</span></td>
        <td>${d.hasLocation ? "Shared (private)" : "Not shared"}</td>
        <td>${fmtTime(d.registeredAt)}</td>
      </tr>`).join("")}
    </tbody>
  </table>`;
}

/* =========================================================================
   Pulse-line signature animation
   ========================================================================= */
function buildHeartbeatPath(width, height, beats){
  const mid = height/2;
  let d = `M0,${mid}`;
  const seg = width / beats;
  for (let i=0;i<beats;i++){
    const x = i*seg;
    d += ` L${x+seg*0.30},${mid}`;
    d += ` L${x+seg*0.38},${mid-height*0.28}`;
    d += ` L${x+seg*0.46},${mid+height*0.42}`;
    d += ` L${x+seg*0.54},${mid-height*0.62}`;
    d += ` L${x+seg*0.62},${mid}`;
    d += ` L${x+seg*1.0},${mid}`;
  }
  return d;
}
function initPulseLine(){
  const svg = document.querySelector(".pulse-line svg");
  const w = 1200, h = 60;
  const d = buildHeartbeatPath(w, h, 4);
  svg.setAttribute("viewBox", `0 0 ${w*2} ${h}`);
  svg.innerHTML = `<g id="pulseGroup">
      <path d="${d}" />
      <path d="${d}" transform="translate(${w},0)" />
    </g>`;
  const style = document.createElement("style");
  style.textContent = `
    #pulseGroup path{ fill:none; stroke:var(--crimson); stroke-width:2.5; stroke-linecap:round; stroke-linejoin:round; }
    #pulseGroup{ animation: pulseScroll 5.5s linear infinite; }
    .pulse-line.urgent #pulseGroup{ animation-duration: 1.8s; }
    #pulseGroup path{ stroke: var(--crimson); }
    @keyframes pulseScroll{ from{ transform:translateX(0); } to{ transform:translateX(-${w}px); } }
  `;
  document.head.appendChild(style);
}
function setPulseUrgent(isUrgent){
  document.querySelector(".pulse-line").classList.toggle("urgent", !!isUrgent);
}

/* ---------------- helpers ---------------- */
function escapeHtml(str){
  return String(str ?? "").replace(/[&<>"']/g, m => ({ "&":"&amp;","<":"&lt;",">":"&gt;","\"":"&quot;","'":"&#39;" }[m]));
}

/* =========================================================================
   Live refresh: same-tab bus + cross-tab storage event + light polling
   (polling covers the case where two roles are open in the SAME tab)
   ========================================================================= */
function renderAll(){
  renderRequesterView();
  renderDonorView();
}
bus.addEventListener("changed", renderAll);
setInterval(() => {
  // keep stopwatch + "awaiting response" states fresh even with no writes
  if (activeRequestId) renderRequesterView();
}, 500);

/* ---------------- init ---------------- */
initPulseLine();
renderAll();
