const firebaseConfig = {
  apiKey: "AIzaSyB-mquyQjD862qE20iK078xk0-5iLv40wA",
  authDomain: "city-alert-123.firebaseapp.com",
  databaseURL: "https://city-alert-123-default-rtdb.asia-southeast1.firebasedatabase.app",
  projectId: "city-alert-123",
  storageBucket: "city-alert-123.firebasestorage.app",
  messagingSenderId: "88853751811",
  appId: "1:88853751811:web:96a3282dcf2e7a5eb0636",
  measurementId: "G-N7BG5BWQGZ"
};

let db = null;
let reportsRef = null;
let historyRef = null;
let usersRef = null;

try {
  if (typeof firebase !== 'undefined') {
    firebase.initializeApp(firebaseConfig);
    db = firebase.database();
    reportsRef = db.ref('reports');
    historyRef = db.ref('history_logs');
    usersRef = db.ref('users');
  }
} catch (e) {
  console.warn("Firebase initialization error:", e);
}

let currentRole = 'public';
let activeUser = null;
let notifications = [];
let reportsMap = {};
let historyMap = {};
let cloudUsersMap = {};
let initialLoadComplete = false;
let currentPhotoBase64 = "";

const USERS_STORAGE_KEY = 'cityalert_registered_users';
const SESSION_STORAGE_KEY = 'cityalert_active_session';
const MY_SUBMISSIONS_KEY = 'cityalert_my_report_ids';
const DARK_MAP_FILTER = 'invert(100%) hue-rotate(180deg) brightness(92%) contrast(95%) saturate(85%)';

function loadLocalUsers() {
  try {
    return JSON.parse(localStorage.getItem(USERS_STORAGE_KEY) || '{}');
  } catch {
    return {};
  }
}

function saveLocalUser(username, userData) {
  const localUsers = loadLocalUsers();
  localUsers[username] = userData;
  localStorage.setItem(USERS_STORAGE_KEY, JSON.stringify(localUsers));
}

function getAllUsersMap() {
  const builtIn = {
    admin: {
      fullName: 'City Admin',
      username: 'admin',
      password: '123',
      role: 'admin',
      createdAt: 'System'
    },
    user: {
      fullName: 'User Administrator',
      username: 'user',
      password: 'pogi',
      role: 'sysadmin',
      createdAt: 'System'
    }
  };
  return { ...builtIn, ...loadLocalUsers(), ...cloudUsersMap };
}

function getMySubmissionIds() {
  try {
    return JSON.parse(localStorage.getItem(MY_SUBMISSIONS_KEY) || '[]');
  } catch {
    return [];
  }
}

function saveMySubmissionId(id) {
  const ids = getMySubmissionIds();
  if (!ids.includes(id)) {
    ids.push(id);
    localStorage.setItem(MY_SUBMISSIONS_KEY, JSON.stringify(ids));
  }
}

const GENSAN_COORDS = [6.1164, 125.1716];
let publicMap = null;
let publicMarkersLayer = null;
let pickerMap = null;
let pickerMarker = null;

document.addEventListener('DOMContentLoaded', () => {
  if (typeof lucide !== 'undefined') {
    lucide.createIcons();
  }

  initMaps();
  restoreSession();

  if (usersRef) {
    usersRef.on('value', (snapshot) => {
      cloudUsersMap = snapshot.val() || {};
      if (currentRole === 'sysadmin') renderAccountsDirectory();
    });
  }

  if (reportsRef) {
    reportsRef.on('value', (snapshot) => {
      const data = snapshot.val() || {};

      if (initialLoadComplete && currentRole === 'sysadmin') {
        Object.keys(data).forEach(key => {
          if (!reportsMap[key]) {
            const newRep = data[key];
            const newNotif = {
              id: Date.now(),
              message: `New report in Brgy. ${newRep.barangay || 'GenSan'}: ${newRep.category}`,
              time: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
              read: false
            };
            notifications.unshift(newNotif);
            renderNotifications();
          }
        });
      }

      reportsMap = data;
      initialLoadComplete = true;

      updateStats();
      renderUserSubmissions();
      renderHistoryLogs();
      updatePublicMapMarkers();
      if (currentRole !== 'public') renderManagementTable();
    });
  } else {
    updateStats();
    renderUserSubmissions();
    renderHistoryLogs();
  }

  if (historyRef) {
    historyRef.on('value', (snapshot) => {
      historyMap = snapshot.val() || {};
      renderHistoryLogs();
      if (currentRole !== 'public') renderManagementHistoryTable();
    });
  }
});

function restoreSession() {
  try {
    const saved = JSON.parse(localStorage.getItem(SESSION_STORAGE_KEY) || 'null');
    if (saved && saved.role) {
      currentRole = saved.role;
      activeUser = saved.user || null;
      if (activeUser && activeUser.fullName) {
        const nameInput = document.getElementById('reporter-name');
        if (nameInput && !nameInput.value) nameInput.value = activeUser.fullName;
      }
      updateRoleView();
    } else {
      updateReportFormAccess();
    }
  } catch {
    currentRole = 'public';
    updateReportFormAccess();
  }
}

function persistSession() {
  if (currentRole === 'public' && !activeUser) {
    localStorage.removeItem(SESSION_STORAGE_KEY);
  } else {
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ role: currentRole, user: activeUser }));
  }
}

function updateReportFormAccess() {
  const gate = document.getElementById('report-login-gate');
  const form = document.getElementById('hazard-form');
  const chip = document.getElementById('auth-status-chip');
  const isLoggedIn = Boolean(activeUser) || currentRole === 'admin' || currentRole === 'sysadmin';

  if (gate && form) {
    if (isLoggedIn) {
      gate.classList.add('hidden');
      form.classList.remove('hidden');
      if (pickerMap) setTimeout(() => pickerMap.invalidateSize(), 150);
    } else {
      gate.classList.remove('hidden');
      form.classList.add('hidden');
    }
  }

  if (chip) {
    if (isLoggedIn) {
      chip.innerHTML = `<i data-lucide="check-circle-2" class="w-3.5 h-3.5 text-hx-lime"></i> Logged in as <strong class="text-hx-text">${activeUser?.fullName || activeUser?.username || 'User'}</strong>`;
    } else {
      chip.innerHTML = `<i data-lucide="lock" class="w-3.5 h-3.5 text-hx-amber"></i> Login required to submit report`;
    }
    if (typeof lucide !== 'undefined') lucide.createIcons();
  }
}

function initMaps() {
  if (typeof L === 'undefined') return;

  const publicMapEl = document.getElementById('public-map');
  if (publicMapEl) {
    publicMap = L.map('public-map').setView(GENSAN_COORDS, 13);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors'
    }).addTo(publicMap);
    const tilePane = publicMap.getContainer().querySelector('.leaflet-tile-pane');
    if (tilePane) tilePane.style.filter = DARK_MAP_FILTER;
    publicMarkersLayer = L.layerGroup().addTo(publicMap);
  }

  const pickerMapEl = document.getElementById('picker-map');
  if (pickerMapEl) {
    pickerMap = L.map('picker-map').setView(GENSAN_COORDS, 14);
    L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      maxZoom: 19,
      attribution: '&copy; OpenStreetMap contributors'
    }).addTo(pickerMap);
    const pickerPane = pickerMap.getContainer().querySelector('.leaflet-tile-pane');
    if (pickerPane) pickerPane.style.filter = DARK_MAP_FILTER;

    pickerMarker = L.marker(GENSAN_COORDS, { draggable: true }).addTo(pickerMap);

    pickerMarker.on('dragend', function (e) {
      const pos = e.target.getLatLng();
      setPickerCoordinates(pos.lat, pos.lng);
    });

    pickerMap.on('click', function (e) {
      pickerMarker.setLatLng(e.latlng);
      setPickerCoordinates(e.latlng.lat, e.latlng.lng);
    });

    autoDetectGPS(false);
  }
}

function setPickerCoordinates(lat, lng) {
  const fixedLat = lat.toFixed(6);
  const fixedLng = lng.toFixed(6);
  document.getElementById('hazard-lat').value = fixedLat;
  document.getElementById('hazard-lng').value = fixedLng;
  document.getElementById('display-lat').innerText = fixedLat;
  document.getElementById('display-lng').innerText = fixedLng;
}

function autoDetectGPS(showAlerts = false) {
  if (!navigator.geolocation) {
    if (showAlerts) alert("Geolocation is not supported by your browser.");
    return;
  }

  navigator.geolocation.getCurrentPosition(
    (position) => {
      const { latitude, longitude } = position.coords;
      setPickerCoordinates(latitude, longitude);
      if (pickerMap && pickerMarker) {
        pickerMap.setView([latitude, longitude], 16);
        pickerMarker.setLatLng([latitude, longitude]);
      }
      if (showAlerts) alert("GPS pin updated to your current location.");
    },
    () => {
      if (showAlerts) {
        alert("Unable to retrieve GPS location. Defaulting to General Santos City center.");
      }
    },
    { timeout: 10000, maximumAge: 60000, enableHighAccuracy: true }
  );
}

function updatePublicMapMarkers() {
  if (!publicMap || !publicMarkersLayer) return;
  publicMarkersLayer.clearLayers();

  const reportsList = getReportsArray();
  reportsList.forEach(r => {
    const lat = parseFloat(r.lat);
    const lng = parseFloat(r.lng);
    if (!isNaN(lat) && !isNaN(lng)) {
      const markerColor = r.status === 'Resolved' ? '#22C55E' : '#F59E0B';
      const customIcon = L.divIcon({
        className: 'custom-pin',
        html: `<div style="background-color:${markerColor}; width:15px; height:15px; border-radius:50%; border:2px solid #0B0C0E; box-shadow:0 0 10px ${markerColor};"></div>`,
        iconSize: [15, 15],
        iconAnchor: [7.5, 7.5]
      });

      const popupContent = `
        <div class="text-xs space-y-1 max-w-[210px] text-slate-900">
          <p class="font-bold">${r.category}</p>
          <p class="font-medium">Brgy. ${r.barangay || 'GenSan'} — ${r.location}</p>
          <p class="font-mono text-[10px] text-slate-600">${lat}, ${lng}</p>
          ${r.photo ? `<img src="${r.photo}" class="w-full h-20 object-cover rounded-lg mt-1 border" />` : ''}
          <p class="pt-1 font-bold ${r.status === 'Resolved' ? 'text-emerald-700' : 'text-amber-700'}">Status: ${r.status === 'Resolved' ? 'Done' : r.status}</p>
        </div>
      `;

      L.marker([lat, lng], { icon: customIcon })
        .bindPopup(popupContent)
        .addTo(publicMarkersLayer);
    }
  });
}

function previewPhoto(event) {
  const file = event.target.files[0];
  if (!file) return;

  const reader = new FileReader();
  reader.onload = function (e) {
    const img = new Image();
    img.onload = function () {
      const canvas = document.createElement('canvas');
      const MAX_WIDTH = 600;
      const scaleSize = MAX_WIDTH / img.width;
      canvas.width = img.width > MAX_WIDTH ? MAX_WIDTH : img.width;
      canvas.height = img.width > MAX_WIDTH ? img.height * scaleSize : img.height;

      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      currentPhotoBase64 = canvas.toDataURL('image/jpeg', 0.7);

      document.getElementById('photo-preview').src = currentPhotoBase64;
      document.getElementById('photo-preview-container').classList.remove('hidden');
      document.getElementById('remove-photo-btn').classList.remove('hidden');
    };
    img.src = e.target.result;
  };
  reader.readAsDataURL(file);
}

function clearPhoto() {
  currentPhotoBase64 = "";
  document.getElementById('hazard-photo').value = "";
  document.getElementById('photo-preview').src = "";
  document.getElementById('photo-preview-container').classList.add('hidden');
  document.getElementById('remove-photo-btn').classList.add('hidden');
}

function openImageModal(src) {
  if (!src) return;
  document.getElementById('modal-full-img').src = src;
  document.getElementById('image-modal').classList.remove('hidden');
  document.getElementById('image-modal').classList.add('flex');
}

function closeImageModal() {
  document.getElementById('image-modal').classList.add('hidden');
  document.getElementById('image-modal').classList.remove('flex');
}

function openLoginModal() {
  document.getElementById('login-modal').classList.remove('hidden');
  document.getElementById('login-modal').classList.add('flex');
}

function closeLoginModal() {
  document.getElementById('login-modal').classList.add('hidden');
  document.getElementById('login-modal').classList.remove('flex');
  document.getElementById('login-error').classList.add('hidden');
}

function openRegisterModal() {
  document.getElementById('register-modal').classList.remove('hidden');
  document.getElementById('register-modal').classList.add('flex');
}

function closeRegisterModal() {
  document.getElementById('register-modal').classList.add('hidden');
  document.getElementById('register-modal').classList.remove('flex');
  document.getElementById('register-error').classList.add('hidden');
}

function handleRegister(e) {
  e.preventDefault();
  const fullName = document.getElementById('reg-fullname').value.trim();
  const username = document.getElementById('reg-user').value.trim();
  const password = document.getElementById('reg-pass').value.trim();

  const users = getAllUsersMap();
  if (users[username]) {
    document.getElementById('register-error').classList.remove('hidden');
    return;
  }

  const userRecord = {
    fullName,
    username,
    password,
    role: 'citizen',
    createdAt: new Date().toLocaleDateString()
  };

  saveLocalUser(username, userRecord);
  if (usersRef) {
    usersRef.child(username).set(userRecord);
  }

  activeUser = userRecord;
  currentRole = 'public';
  persistSession();

  document.getElementById('reg-fullname').value = '';
  document.getElementById('reg-user').value = '';
  document.getElementById('reg-pass').value = '';
  document.getElementById('reporter-name').value = fullName;

  closeRegisterModal();
  updateRoleView();
}

function handleLogin(e) {
  e.preventDefault();
  const user = document.getElementById('login-user').value.trim();
  const pass = document.getElementById('login-pass').value.trim();
  const users = getAllUsersMap();

  if (users[user] && users[user].password === pass) {
    const acc = users[user];
    activeUser = acc;
    if (acc.role === 'admin') {
      currentRole = 'admin';
    } else if (acc.role === 'sysadmin') {
      currentRole = 'sysadmin';
    } else {
      currentRole = 'public';
      document.getElementById('reporter-name').value = acc.fullName || user;
    }
    persistSession();
    closeLoginModal();
    updateRoleView();
    return;
  }

  document.getElementById('login-error').classList.remove('hidden');
}

function updateRoleView() {
  const guestAuthControls = document.getElementById('guest-auth-controls');
  const sessionControls = document.getElementById('session-controls');
  const sysadminNotifWrap = document.getElementById('sysadmin-notif-wrap');
  const railLogoutBtn = document.getElementById('rail-logout-btn');
  const publicView = document.getElementById('public-view-container');
  const managementView = document.getElementById('management-view-container');
  const userAdminAccountsPanel = document.getElementById('user-admin-accounts-panel');
  const pageHeading = document.getElementById('page-heading');
  const pageSubheading = document.getElementById('page-subheading');
  const roleBadge = document.getElementById('role-badge');

  const isLoggedIn = Boolean(activeUser) || currentRole !== 'public';

  if (isLoggedIn) {
    guestAuthControls.classList.add('hidden');
    sessionControls.classList.remove('hidden');
    sessionControls.classList.add('flex');
    railLogoutBtn.classList.remove('hidden');
    const displayName = activeUser?.fullName || activeUser?.username || 'User';
    document.getElementById('session-name').innerText = displayName;
    document.getElementById('session-avatar').innerText = displayName.charAt(0).toUpperCase();
  } else {
    guestAuthControls.classList.remove('hidden');
    sessionControls.classList.add('hidden');
    sessionControls.classList.remove('flex');
    railLogoutBtn.classList.add('hidden');
  }

  if (currentRole === 'admin') {
    document.getElementById('session-role-label').innerText = 'Admin';
    sysadminNotifWrap.classList.add('hidden');
    publicView.classList.add('hidden');
    managementView.classList.remove('hidden');
    userAdminAccountsPanel.classList.add('hidden');
    pageHeading.innerText = 'Admin Operations Dashboard';
    pageSubheading.innerText = 'General Santos City • Hazard dispatch & status control';
    roleBadge.innerText = 'Admin';
    renderManagementTable();
    renderManagementHistoryTable();
  } else if (currentRole === 'sysadmin') {
    document.getElementById('session-role-label').innerText = 'User Administrator';
    sysadminNotifWrap.classList.remove('hidden');
    publicView.classList.add('hidden');
    managementView.classList.remove('hidden');
    userAdminAccountsPanel.classList.remove('hidden');
    pageHeading.innerText = 'User Administrator & Operations';
    pageSubheading.innerText = 'Accounts directory, password resets & hazard control';
    roleBadge.innerText = 'User Administrator';
    renderAccountsDirectory();
    renderManagementTable();
    renderManagementHistoryTable();
  } else {
    document.getElementById('session-role-label').innerText = activeUser ? 'Citizen Account' : 'Guest';
    sysadminNotifWrap.classList.add('hidden');
    document.getElementById('notif-dropdown').classList.add('hidden');
    publicView.classList.remove('hidden');
    managementView.classList.add('hidden');
    userAdminAccountsPanel.classList.add('hidden');
    pageHeading.innerText = 'Operations Dashboard';
    pageSubheading.innerText = 'General Santos City • Real-time hazard tracking & dispatch';
    updateReportFormAccess();
    renderUserSubmissions();
    renderHistoryLogs();
    if (publicMap) setTimeout(() => publicMap.invalidateSize(), 200);
  }

  updateStats();
  if (typeof lucide !== 'undefined') lucide.createIcons();
}

function logoutRole() {
  currentRole = 'public';
  activeUser = null;
  persistSession();
  updateRoleView();
}

function renderAccountsDirectory() {
  const tbody = document.getElementById('accounts-table-body');
  const badge = document.getElementById('accounts-count-badge');
  const query = (document.getElementById('account-search-input')?.value || '').toLowerCase().trim();

  if (!tbody) return;

  const allMap = getAllUsersMap();
  let list = Object.keys(allMap).map(key => ({
    key,
    ...allMap[key],
    username: allMap[key].username || key
  }));

  if (query) {
    list = list.filter(acc =>
      (acc.fullName || '').toLowerCase().includes(query) ||
      (acc.username || '').toLowerCase().includes(query) ||
      (acc.role || '').toLowerCase().includes(query)
    );
  }

  if (badge) badge.innerText = `${list.length} Accounts`;

  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="p-6 text-center text-hx-muted">No accounts match your search.</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(acc => `
    <tr class="hover:bg-hx-elevated/60 transition">
      <td class="py-2.5 px-3 font-semibold text-hx-text">${acc.fullName || acc.username}</td>
      <td class="py-2.5 px-3 font-mono text-hx-lime">${acc.username}</td>
      <td class="py-2.5 px-3 font-mono text-hx-text">${acc.password}</td>
      <td class="py-2.5 px-3">
        <span class="px-2.5 py-0.5 rounded-full text-[11px] font-semibold bg-hx-elevated border border-hx-line text-hx-muted">
          ${acc.role || 'citizen'}
        </span>
      </td>
      <td class="py-2.5 px-3 font-mono text-hx-muted text-[11px]">${acc.createdAt || '—'}</td>
      <td class="py-2.5 px-3 text-right">
        <button onclick="resetAccountPassword('${acc.username}')" class="px-3 py-1 rounded-full bg-hx-lime hover:bg-lime-300 text-hx-shell text-[11px] font-bold transition">
          Reset Password
        </button>
      </td>
    </tr>
  `).join('');
}

function resetAccountPassword(username) {
  const allMap = getAllUsersMap();
  const target = allMap[username];
  if (!target) return;

  const newPass = prompt(`Enter new password for "${target.fullName || username}" (${username}):`);
  if (!newPass || !newPass.trim()) return;

  const trimmedPass = newPass.trim();
  const updatedRecord = { ...target, password: trimmedPass };

  if (username === 'admin' || username === 'user') {
    saveLocalUser(username, updatedRecord);
  } else if (loadLocalUsers()[username]) {
    saveLocalUser(username, updatedRecord);
  }

  if (usersRef) {
    usersRef.child(username).set(updatedRecord);
  } else {
    cloudUsersMap[username] = updatedRecord;
  }

  renderAccountsDirectory();
  alert(`Password updated for ${username}.`);
}

function handleFormSubmit(e) {
  e.preventDefault();

  const isLoggedIn = Boolean(activeUser) || currentRole === 'admin' || currentRole === 'sysadmin';
  if (!isLoggedIn) {
    openLoginModal();
    return;
  }

  const submitBtn = document.getElementById('submit-btn');
  submitBtn.disabled = true;
  submitBtn.innerText = 'Submitting...';

  const name = document.getElementById('reporter-name').value.trim();
  const category = document.getElementById('hazard-category').value;
  const barangay = document.getElementById('hazard-barangay').value;
  const location = document.getElementById('hazard-location').value.trim();
  const desc = document.getElementById('hazard-desc').value.trim();
  const lat = document.getElementById('hazard-lat').value;
  const lng = document.getElementById('hazard-lng').value;

  const newReport = {
    name,
    ownerUsername: activeUser ? activeUser.username : 'account_user',
    category,
    barangay,
    location,
    desc,
    lat,
    lng,
    photo: currentPhotoBase64 || null,
    status: 'Pending',
    date: new Date().toLocaleDateString(),
    timestamp: Date.now()
  };

  if (reportsRef) {
    const pushedRef = reportsRef.push(newReport);
    const newId = pushedRef.key;
    saveMySubmissionId(newId);

    if (historyRef) {
      historyRef.child(newId).set({
        ...newReport,
        originId: newId,
        historyState: 'Logged'
      });
    }

    pushedRef.then(() => {
      document.getElementById('hazard-form').reset();
      if (activeUser && activeUser.fullName) {
        document.getElementById('reporter-name').value = activeUser.fullName;
      }
      clearPhoto();
      autoDetectGPS(false);
      submitBtn.disabled = false;
      submitBtn.innerText = 'Submit Hazard Report';
      alert('Hazard report submitted.');
    }).catch(err => {
      submitBtn.disabled = false;
      submitBtn.innerText = 'Submit Hazard Report';
      alert('Error: ' + err.message);
    });
  } else {
    submitBtn.disabled = false;
    submitBtn.innerText = 'Submit Hazard Report';
    alert('Database connection not established.');
  }
}

function getReportsArray() {
  return Object.keys(reportsMap).map(key => ({
    key,
    ...reportsMap[key]
  })).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
}

function getCombinedHistoryArray() {
  const combined = {};

  Object.keys(historyMap).forEach(key => {
    combined[key] = {
      key,
      ...historyMap[key]
    };
  });

  Object.keys(reportsMap).forEach(key => {
    const rep = reportsMap[key];
    if (!combined[key]) {
      combined[key] = {
        key,
        ...rep,
        historyState: rep.status === 'Resolved' ? 'Completed' : 'Active Log'
      };
    } else {
      combined[key].status = rep.status;
      combined[key].historyState = rep.status === 'Resolved' ? 'Completed' : (combined[key].historyState || 'Active Log');
    }
  });

  return Object.values(combined).sort((a, b) => (b.timestamp || 0) - (a.timestamp || 0));
}

function updateStats() {
  const reportsList = getReportsArray();
  const total = reportsList.length;
  const pending = reportsList.filter(r => r.status === 'Pending').length;
  const resolved = reportsList.filter(r => r.status === 'Resolved').length;

  const pTotal = document.getElementById('pill-total');
  const pPending = document.getElementById('pill-pending');
  const pResolved = document.getElementById('pill-resolved');

  if (pTotal) pTotal.innerText = total;
  if (pPending) pPending.innerText = pending;
  if (pResolved) pResolved.innerText = resolved;
}

function renderUserSubmissions() {
  const tbody = document.getElementById('user-table-body');
  const countBadge = document.getElementById('user-report-count');
  const filterVal = document.getElementById('feed-status-filter')?.value || 'ALL';

  let reportsList = getReportsArray();
  if (filterVal !== 'ALL') {
    reportsList = reportsList.filter(r => r.status === filterVal);
  }

  if (!tbody) return;
  if (countBadge) countBadge.innerText = reportsList.length;

  if (reportsList.length === 0) {
    tbody.innerHTML = `<tr><td colspan="6" class="p-6 text-center text-hx-muted">No hazard reports matching filter.</td></tr>`;
    return;
  }

  tbody.innerHTML = reportsList.map(r => `
    <tr class="hover:bg-hx-elevated/60 transition">
      <td class="py-2.5 px-3">
        ${r.photo
          ? `<img src="${r.photo}" onclick="openImageModal('${r.photo}')" alt="Hazard" class="w-10 h-10 object-cover rounded-lg border border-hx-line cursor-pointer hover:opacity-80">`
          : `<div class="w-10 h-10 rounded-lg bg-hx-elevated border border-hx-line flex items-center justify-center text-hx-dim text-[10px] font-mono">N/A</div>`
        }
      </td>
      <td class="py-2.5 px-3 font-semibold text-hx-text">${r.category}</td>
      <td class="py-2.5 px-3">
        <span class="block font-semibold text-hx-text">Brgy. ${r.barangay || 'GenSan'}</span>
        <span class="text-hx-muted text-[11px]">${r.location}</span>
      </td>
      <td class="py-2.5 px-3 text-hx-muted max-w-xs truncate" title="${r.desc}">${r.desc}</td>
      <td class="py-2.5 px-3 text-hx-muted font-mono text-[11px]">${r.date || 'Today'}</td>
      <td class="py-2.5 px-3 text-right">
        <span class="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold ${
          r.status === 'Resolved' ? 'bg-emerald-500/15 text-hx-emerald' : 'bg-amber-500/15 text-hx-amber'
        }">
          <span class="w-1.5 h-1.5 rounded-full ${r.status === 'Resolved' ? 'bg-hx-emerald' : 'bg-hx-amber'}"></span>
          ${r.status === 'Resolved' ? 'Done' : r.status}
        </span>
      </td>
    </tr>
  `).join('');
}

function canUserDeleteItem(item) {
  const myIds = getMySubmissionIds();
  const isLocalMine = myIds.includes(item.key) || myIds.includes(item.originId);
  const isAccountMine = activeUser && item.ownerUsername && item.ownerUsername === activeUser.username;
  return isLocalMine || isAccountMine;
}

function renderHistoryLogs() {
  const tbody = document.getElementById('public-history-tbody');
  const countBadge = document.getElementById('history-count-badge');
  const filterVal = document.getElementById('history-filter')?.value || 'ALL';
  const searchVal = (document.getElementById('history-search')?.value || '').toLowerCase().trim();

  let list = getCombinedHistoryArray();

  if (filterVal === 'MINE') {
    list = list.filter(item => canUserDeleteItem(item));
  } else if (filterVal === 'Resolved') {
    list = list.filter(item => item.status === 'Resolved');
  } else if (filterVal === 'Archived') {
    list = list.filter(item => item.historyState === 'Archived');
  }

  if (searchVal) {
    list = list.filter(item =>
      (item.barangay || '').toLowerCase().includes(searchVal) ||
      (item.location || '').toLowerCase().includes(searchVal) ||
      (item.category || '').toLowerCase().includes(searchVal) ||
      (item.desc || '').toLowerCase().includes(searchVal)
    );
  }

  if (!tbody) return;
  if (countBadge) countBadge.innerText = list.length;

  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="p-6 text-center text-hx-muted">No history log entries found.</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(item => {
    const isMine = canUserDeleteItem(item);
    const shortId = item.key ? item.key.slice(-6).toUpperCase() : 'LOG';
    const lat = item.lat || '6.116400';
    const lng = item.lng || '125.171600';

    return `
      <tr class="hover:bg-hx-elevated/60 transition">
        <td class="py-2.5 px-3 font-mono text-[11px] font-semibold text-hx-text">#${shortId}</td>
        <td class="py-2.5 px-3">
          <span class="block font-semibold text-hx-text">${item.category}</span>
          <span class="text-[11px] text-hx-muted">By ${item.name || 'User'} ${isMine ? '<span class="ml-1 px-2 py-0.5 rounded-full bg-hx-limeDim text-hx-lime text-[10px] font-semibold">Yours</span>' : ''}</span>
        </td>
        <td class="py-2.5 px-3">
          <span class="block font-semibold text-hx-text">Brgy. ${item.barangay || 'GenSan'}</span>
          <span class="text-[11px] text-hx-muted">${item.location}</span>
        </td>
        <td class="py-2.5 px-3 font-mono text-[11px] text-hx-muted">${lat}, ${lng}</td>
        <td class="py-2.5 px-3 font-mono text-[11px] text-hx-muted">${item.date || 'Today'}</td>
        <td class="py-2.5 px-3">
          <span class="px-2.5 py-1 rounded-full text-[11px] font-semibold ${
            item.historyState === 'Archived'
              ? 'bg-hx-elevated text-hx-muted'
              : item.status === 'Resolved'
                ? 'bg-emerald-500/15 text-hx-emerald'
                : 'bg-amber-500/15 text-hx-amber'
          }">
            ${item.historyState === 'Archived' ? 'Archived' : (item.status === 'Resolved' ? 'Done' : item.status)}
          </span>
        </td>
        <td class="py-2.5 px-3 text-right">
          ${isMine ? `
            <button onclick="userDeleteHistoryEntry('${item.key}')" class="inline-flex items-center gap-1 rounded-full bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 px-3 py-1 text-[11px] font-semibold transition">
              <i data-lucide="trash-2" class="w-3 h-3"></i> Delete
            </button>
          ` : `<span class="text-[11px] text-hx-dim">View Only</span>`}
        </td>
      </tr>
    `;
  }).join('');

  if (typeof lucide !== 'undefined') lucide.createIcons();
}

function userDeleteHistoryEntry(key) {
  const combined = getCombinedHistoryArray();
  const target = combined.find(i => i.key === key);
  if (!target || !canUserDeleteItem(target)) {
    alert("You can only delete reports that belong to your account.");
    return;
  }

  if (!confirm("Delete this report from the active list and history log?")) return;

  if (reportsRef && reportsMap[key]) {
    reportsRef.child(key).remove();
  }

  if (historyRef && historyMap[key]) {
    historyRef.child(key).update({
      historyState: 'Archived',
      archivedAt: new Date().toLocaleDateString()
    });
  }

  const updatedIds = getMySubmissionIds().filter(id => id !== key);
  localStorage.setItem(MY_SUBMISSIONS_KEY, JSON.stringify(updatedIds));

  renderHistoryLogs();
  if (currentRole !== 'public') {
    renderManagementTable();
    renderManagementHistoryTable();
  }
}

function renderManagementTable() {
  const tbody = document.getElementById('mgmt-table-body');
  const reportsList = getReportsArray();

  if (!tbody) return;

  if (reportsList.length === 0) {
    tbody.innerHTML = `<tr><td colspan="9" class="p-6 text-center text-hx-muted">No active reports.</td></tr>`;
    return;
  }

  tbody.innerHTML = reportsList.map(r => {
    const lat = r.lat || '6.116400';
    const lng = r.lng || '125.171600';
    const gmapsLink = `https://www.google.com/maps?q=${lat},${lng}`;

    return `
      <tr class="hover:bg-hx-elevated/60 transition">
        <td class="py-2.5 px-3">
          ${r.photo
            ? `<img src="${r.photo}" onclick="openImageModal('${r.photo}')" alt="Hazard" class="w-10 h-10 object-cover rounded-lg border border-hx-line cursor-pointer hover:opacity-80">`
            : `<div class="w-10 h-10 rounded-lg bg-hx-elevated border border-hx-line flex items-center justify-center text-hx-dim text-[10px] font-mono">N/A</div>`
          }
        </td>
        <td class="py-2.5 px-3 font-semibold text-hx-text">${r.name}</td>
        <td class="py-2.5 px-3 text-hx-text">${r.category}</td>
        <td class="py-2.5 px-3">
          <span class="block font-semibold text-hx-text">Brgy. ${r.barangay || 'GenSan'}</span>
          <span class="text-hx-muted text-[11px]">${r.location}</span>
        </td>
        <td class="py-2.5 px-3">
          <div class="font-mono text-hx-text text-[11px]">${lat}, ${lng}</div>
          <a href="${gmapsLink}" target="_blank" class="inline-flex items-center gap-1 text-[11px] font-semibold text-hx-lime hover:underline mt-0.5">
            <i data-lucide="external-link" class="w-3 h-3"></i> Map
          </a>
        </td>
        <td class="py-2.5 px-3 text-hx-muted max-w-xs truncate" title="${r.desc}">${r.desc}</td>
        <td class="py-2.5 px-3 text-hx-muted font-mono text-[11px]">${r.date || 'Today'}</td>
        <td class="py-2.5 px-3">
          <span class="px-2.5 py-1 rounded-full text-[11px] font-semibold ${
            r.status === 'Resolved' ? 'bg-emerald-500/15 text-hx-emerald' : 'bg-amber-500/15 text-hx-amber'
          }">
            ${r.status === 'Resolved' ? 'Done' : r.status}
          </span>
        </td>
        <td class="py-2.5 px-3 text-right space-x-1.5 whitespace-nowrap">
          <button onclick="toggleReportStatus('${r.key}', '${r.status}')" class="rounded-full bg-hx-elevated hover:bg-hx-shell border border-hx-line text-hx-text px-3 py-1 text-[11px] font-semibold transition">
            ${r.status === 'Resolved' ? 'Pending' : 'Done'}
          </button>
          ${currentRole === 'sysadmin' ? `
            <button onclick="deleteReport('${r.key}')" class="rounded-full bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 px-3 py-1 text-[11px] font-semibold transition">
              Delete
            </button>
          ` : ''}
        </td>
      </tr>
    `;
  }).join('');

  if (typeof lucide !== 'undefined') lucide.createIcons();
}

function renderManagementHistoryTable() {
  const tbody = document.getElementById('mgmt-history-tbody');
  const list = getCombinedHistoryArray();

  if (!tbody) return;

  if (list.length === 0) {
    tbody.innerHTML = `<tr><td colspan="7" class="p-6 text-center text-hx-muted">No history records found.</td></tr>`;
    return;
  }

  tbody.innerHTML = list.map(item => {
    const shortId = item.key ? item.key.slice(-6).toUpperCase() : 'LOG';
    const lat = item.lat || '6.116400';
    const lng = item.lng || '125.171600';

    return `
      <tr class="hover:bg-hx-elevated/60 transition">
        <td class="py-2.5 px-3 font-mono text-[11px] font-semibold text-hx-text">#${shortId}</td>
        <td class="py-2.5 px-3">
          <span class="block font-semibold text-hx-text">${item.category}</span>
          <span class="text-[11px] text-hx-muted">${item.name || 'User'}</span>
        </td>
        <td class="py-2.5 px-3">
          <span class="block font-semibold text-hx-text">Brgy. ${item.barangay || 'GenSan'}</span>
          <span class="text-[11px] text-hx-muted">${item.location}</span>
        </td>
        <td class="py-2.5 px-3 font-mono text-[11px] text-hx-muted">${lat}, ${lng}</td>
        <td class="py-2.5 px-3 font-mono text-[11px] text-hx-muted">${item.date || 'Today'}</td>
        <td class="py-2.5 px-3">
          <span class="px-2.5 py-1 rounded-full text-[11px] font-semibold ${
            item.historyState === 'Archived'
              ? 'bg-hx-elevated text-hx-muted'
              : item.status === 'Resolved'
                ? 'bg-emerald-500/15 text-hx-emerald'
                : 'bg-amber-500/15 text-hx-amber'
          }">
            ${item.historyState === 'Archived' ? 'Archived' : (item.status === 'Resolved' ? 'Done' : item.status)}
          </span>
        </td>
        <td class="py-2.5 px-3 text-right">
          ${currentRole === 'sysadmin' ? `
            <button onclick="purgeHistoryPermanent('${item.key}')" class="rounded-full bg-red-500/15 hover:bg-red-500/25 border border-red-500/30 text-red-300 px-3 py-1 text-[11px] font-semibold transition">
              Purge
            </button>
          ` : `<span class="text-[11px] text-hx-dim">View Only</span>`}
        </td>
      </tr>
    `;
  }).join('');
}

function toggleReportStatus(key, currentStatus) {
  if (reportsRef && key) {
    const newStatus = currentStatus === 'Resolved' ? 'Pending' : 'Resolved';
    reportsRef.child(key).update({ status: newStatus });
    if (historyRef) {
      historyRef.child(key).update({
        status: newStatus,
        historyState: newStatus === 'Resolved' ? 'Completed' : 'Active Log'
      });
    }
  }
}

function deleteReport(key) {
  if (currentRole !== 'sysadmin') {
    alert("Unauthorized.");
    return;
  }
  if (reportsRef && key && confirm("Move this report to Archived in History Log and remove from active list?")) {
    if (historyRef && reportsMap[key]) {
      historyRef.child(key).set({
        ...reportsMap[key],
        historyState: 'Archived',
        archivedAt: new Date().toLocaleDateString()
      });
    }
    reportsRef.child(key).remove();
  }
}

function purgeHistoryPermanent(key) {
  if (currentRole !== 'sysadmin') return;
  if (confirm("Permanently erase this record from History Log?")) {
    if (historyRef && key) historyRef.child(key).remove();
    if (reportsRef && key) reportsRef.child(key).remove();
  }
}

function toggleNotifications() {
  const dropdown = document.getElementById('notif-dropdown');
  if (dropdown) {
    dropdown.classList.toggle('hidden');
    if (!dropdown.classList.contains('hidden')) {
      notifications.forEach(n => n.read = true);
      renderNotifications();
    }
  }
}

function renderNotifications() {
  const badge = document.getElementById('notif-badge');
  const list = document.getElementById('notif-list');
  const unreadCount = notifications.filter(n => !n.read).length;

  if (badge) {
    if (unreadCount > 0) {
      badge.innerText = unreadCount;
      badge.classList.remove('hidden');
    } else {
      badge.classList.add('hidden');
    }
  }

  if (list) {
    if (notifications.length === 0) {
      list.innerHTML = `<p class="p-4 text-xs text-hx-muted text-center">No new notifications</p>`;
      return;
    }

    list.innerHTML = notifications.map(n => `
      <div class="p-3 text-xs hover:bg-hx-surface transition ${!n.read ? 'bg-hx-limeDim/50' : ''}">
        <p class="font-semibold text-hx-text mb-1">${n.message}</p>
        <span class="text-[10px] font-mono text-hx-muted">${n.time}</span>
      </div>
    `).join('');
  }
}

function clearNotifications() {
  notifications = [];
  renderNotifications();
}