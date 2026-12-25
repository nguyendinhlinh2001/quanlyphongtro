'use strict';

try {
  localStorage.removeItem('qlpt_internal_v140');
  localStorage.removeItem('qlpt_mobile_v121');
} catch (error) {
  console.warn('Could not clear previous local app data', error);
}

const client = window.supabase?.createClient && window.SUPABASE_CONFIG
  ? window.supabase.createClient(window.SUPABASE_CONFIG.url, window.SUPABASE_CONFIG.anonKey, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true }
    })
  : null;
const fallback = 'data:image/svg+xml;charset=UTF-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="800" height="500"><rect width="800" height="500" fill="#e6ebf2"/><text x="400" y="255" text-anchor="middle" fill="#64748b" font-family="Arial" font-size="26">Ảnh phòng</text></svg>');
const icons = { dashboard: '▦', rooms: '⌂', leads: '♧', settings: '⚙' };
const labels = { dashboard: 'Tổng quan', rooms: 'Quản lý phòng', leads: 'Đặt phòng / Sự cố', settings: 'Cấu hình' };
const el = id => document.getElementById(id);
const esc = value => String(value ?? '').replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]));
const money = value => Math.round(Number(value) || 0).toLocaleString('vi-VN') + ' đ';
let activeSection = 'rooms';
let roomFilter = 'all';
let selectedLoginRole = 'admin';
let isRecoveringPassword = false;
let activeSession = null;
let toastTimer = null;
let state = { profile: null, ownerId: null, settings: null, rooms: [], appointments: [], issues: [], profiles: [] };

function notify(message, type = 'ok') {
  const toast = el('toast');
  toast.textContent = message;
  toast.classList.toggle('error', type === 'error');
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 3200);
}

function reportError(error, fallbackMessage) {
  console.error(fallbackMessage, error);
  notify(error?.message || fallbackMessage, 'error');
}

function showModal(id) {
  el(id).classList.add('open');
}

function hideModal(id) {
  el(id).classList.remove('open');
}

function role() {
  return state.profile?.role || '';
}

function currentSale() {
  return state.profile?.id || '';
}

function loggedIn() {
  return Boolean(activeSession && state.profile && state.profile.is_active);
}

function visibleSections() {
  return role() === 'admin'
    ? ['dashboard', 'rooms', 'leads', 'settings']
    : role() === 'sale' ? ['rooms', 'leads'] : [];
}

function statusText(value) {
  return ({ available: 'Còn trống', reserved: 'Giữ chỗ', occupied: 'Đã thuê' })[value] || 'Còn trống';
}

function statusPill(value) {
  return `<span class="state-pill ${esc(value)}">${statusText(value)}</span>`;
}

function formatDate(value) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? esc(value) : new Intl.DateTimeFormat('vi-VN', {
    dateStyle: 'medium',
    timeStyle: value.includes('T') ? 'short' : undefined,
    timeZone: 'Asia/Ho_Chi_Minh'
  }).format(date);
}

function guardSection(name) {
  if (!loggedIn() || !visibleSections().includes(name)) {
    activeSection = role() === 'sale' ? 'rooms' : 'dashboard';
    return false;
  }
  return true;
}

function goSection(name) {
  if (!guardSection(name)) {
    history.replaceState(null, '', '#/' + activeSection);
    notify('Bạn không có quyền truy cập mục này', 'error');
  } else {
    activeSection = name;
    history.replaceState(null, '', '#/' + name);
  }
  render();
}

function guardHash() {
  if (!loggedIn()) {
    history.replaceState(null, '', '#/login');
    activeSection = 'login';
    return;
  }
  const requested = (location.hash || '').replace(/^#\/?/, '') || 'rooms';
  if (!guardSection(requested)) {
    history.replaceState(null, '', '#/' + activeSection);
    notify('Không có quyền truy cập', 'error');
  } else {
    activeSection = requested;
  }
  render();
}

function mapRoom(row) {
  return {
    ...row,
    contractEnd: row.contract_end || '',
    reservedBy: row.reserved_by || '',
    desc: row.description || '',
    images: Array.isArray(row.images) ? row.images : [],
    videos: Array.isArray(row.videos) ? row.videos : []
  };
}

function mapRequest(row) {
  if (row.kind === 'booking') {
    return {
      id: row.id,
      roomId: row.room_id,
      name: row.customer_name,
      phone: row.phone,
      date: row.scheduled_at,
      stage: row.stage,
      note: row.note,
      sourceSale: row.created_by
    };
  }
  return {
    id: row.id,
    roomId: row.room_id,
    title: row.title,
    description: row.description,
    createdBy: row.created_by,
    createdAt: row.created_at,
    status: row.status
  };
}

async function loadWorkspaceData() {
  const [roomsResult, requestsResult] = await Promise.all([
    client.from('rooms').select('*').eq('owner_id', state.ownerId).order('code'),
    client.from('bookings_issues').select('*').eq('owner_id', state.ownerId).order('created_at', { ascending: false })
  ]);
  if (roomsResult.error) throw roomsResult.error;
  if (requestsResult.error) throw requestsResult.error;

  state.rooms = roomsResult.data.map(mapRoom);
  state.appointments = requestsResult.data
    .filter(row => row.kind === 'booking')
    .map(mapRequest);
  state.issues = requestsResult.data
    .filter(row => row.kind === 'issue')
    .map(mapRequest);

  if (role() === 'admin') {
    const [profilesResult, settingsResult] = await Promise.all([
      client.from('profiles')
        .select('id,email,full_name,role,is_active,owner_id,created_at')
        .eq('owner_id', state.ownerId)
        .order('created_at'),
      client.from('property_settings')
        .select('brand,address,phone')
        .eq('owner_id', state.ownerId)
        .maybeSingle()
    ]);
    if (profilesResult.error) throw profilesResult.error;
    if (settingsResult.error) throw settingsResult.error;
    state.profiles = profilesResult.data.filter(profile => profile.id !== state.profile.id);
    state.settings = settingsResult.data || { brand: '', address: '', phone: '' };
  } else {
    state.profiles = [];
    state.settings = null;
  }
}

async function refreshWorkspace() {
  if (!loggedIn() || document.querySelector('.modal.open')) return;
  const activeTag = document.activeElement?.tagName;
  if (['INPUT', 'TEXTAREA', 'SELECT'].includes(activeTag)) return;
  try {
    await loadWorkspaceData();
    renderSection();
  } catch (error) {
    reportError(error, 'Không thể đồng bộ dữ liệu');
  }
}

async function establishSession(session, expectedRole = null) {
  if (!session?.user) {
    resetApp();
    render();
    return false;
  }

  const { data: profile, error } = await client.from('profiles')
    .select('id,owner_id,email,full_name,role,is_active')
    .eq('id', session.user.id)
    .maybeSingle();
  if (error) throw error;
  if (!profile || !profile.is_active || !['admin', 'sale'].includes(profile.role)) {
    await client.auth.signOut();
    resetApp();
    render();
    throw new Error('Tài khoản chưa được kích hoạt. Vui lòng liên hệ Chủ trọ.');
  }
  if (expectedRole && profile.role !== expectedRole) {
    await client.auth.signOut();
    resetApp();
    render();
    throw new Error(expectedRole === 'admin'
      ? 'Tài khoản này không có vai trò Chủ trọ.'
      : 'Tài khoản này không có vai trò Sale.');
  }
  if (!profile.owner_id) {
    await client.auth.signOut();
    resetApp();
    render();
    throw new Error('Tài khoản chưa được gán vào khu trọ.');
  }

  activeSession = session;
  state.profile = profile;
  state.ownerId = profile.role === 'admin' ? profile.id : profile.owner_id;
  await loadWorkspaceData();
  activeSection = profile.role === 'admin' ? 'dashboard' : 'rooms';
  history.replaceState(null, '', '#/' + activeSection);
  render();
  return true;
}

function resetApp() {
  activeSession = null;
  state = { profile: null, ownerId: null, settings: null, rooms: [], appointments: [], issues: [], profiles: [] };
  activeSection = 'login';
}

function render() {
  const isLoggedIn = loggedIn();
  el('loginScreen').classList.toggle('hidden', isLoggedIn);
  el('appShell').classList.toggle('hidden', !isLoggedIn);
  if (!isLoggedIn) return;

  const isAdmin = role() === 'admin';
  el('roleBadge').textContent = isAdmin ? 'Chủ trọ' : 'Sale';
  el('roleBadge').classList.toggle('sale', !isAdmin);
  const sections = visibleSections();
  if (!sections.includes(activeSection)) activeSection = sections[0];
  const nav = sections.map(name => `<button class="nav-btn ${activeSection === name ? 'active' : ''}" data-section="${name}"><span class="nav-icon">${icons[name]}</span><span>${labels[name]}</span></button>`).join('');
  el('sideNav').innerHTML = nav;
  el('mobileNav').innerHTML = nav;
  document.querySelectorAll('[data-section]').forEach(button => {
    button.onclick = () => goSection(button.dataset.section);
  });
  renderSection();
}

function pageHeader(title, description, action = '') {
  return `<div class="page-head"><div><h1>${title}</h1><p>${description}</p></div>${action}</div>`;
}

function renderSection() {
  const content = el('mainContent');
  if (activeSection === 'dashboard' && role() === 'admin') content.innerHTML = renderDashboard();
  else if (activeSection === 'rooms') content.innerHTML = renderRooms();
  else if (activeSection === 'leads') content.innerHTML = renderLeads();
  else if (activeSection === 'settings' && role() === 'admin') content.innerHTML = renderSettings();
  else {
    activeSection = role() === 'sale' ? 'rooms' : 'dashboard';
    renderSection();
    return;
  }
  bindSectionActions();
}

function renderDashboard() {
  const counts = { available: 0, reserved: 0, occupied: 0 };
  state.rooms.forEach(room => { counts[room.status] = (counts[room.status] || 0) + 1; });
  const newAppointments = state.appointments.filter(item => item.stage === 'new').length;
  const openIssues = state.issues.filter(item => item.status !== 'done').length;
  const sales = state.profiles.filter(profile => profile.role === 'sale');
  const saleRows = sales.map(sale => {
    const leads = state.appointments.filter(item => item.sourceSale === sale.id);
    const closed = leads.filter(item => item.stage === 'booked');
    const closedRooms = new Set(closed.map(item => item.roomId).filter(Boolean));
    return `<tr><td><b>${esc(sale.full_name || sale.email)}</b></td><td>${leads.length}</td><td>${closed.length}</td><td>${closedRooms.size}</td><td>${leads.filter(item => item.stage === 'cancelled').length}</td></tr>`;
  }).join('');
  return `${pageHeader('Tổng quan', 'Tình hình phòng và hoạt động trong ngày')}
    <div class="metrics">
      ${metric('Phòng trống', counts.available, 'Có thể hẹn xem', 'available')}
      ${metric('Giữ chỗ', counts.reserved, 'Đang chờ xử lý', 'reserved')}
      ${metric('Đã thuê', counts.occupied, `${state.rooms.length} phòng tổng`, 'occupied')}
      ${metric('Lịch hẹn mới', newAppointments, 'Cần liên hệ', '')}
      ${metric('Sự cố đang mở', openIssues, 'Chưa hoàn tất', '')}
    </div>
    <div class="panel panel-pad"><h2 style="font-size:16px;margin:0 0 10px">Hiệu suất Sale</h2>
    ${sales.length ? `<div class="table-wrap"><table class="sales-table"><thead><tr><th>Cộng tác viên</th><th>Lịch hẹn</th><th>Khách chốt</th><th>Phòng chốt</th><th>Hủy</th></tr></thead><tbody>${saleRows}</tbody></table></div>` : '<div class="empty">Chưa có tài khoản Sale được kích hoạt</div>'}</div>`;
}

function metric(title, value, note, status) {
  return `<div class="panel metric"><div class="metric-label">${title}</div><div class="metric-value num">${value}</div><div class="metric-note">${note}</div>${status ? statusPill(status) : ''}</div>`;
}

function renderRooms() {
  const isAdmin = role() === 'admin';
  const action = isAdmin
    ? '<button class="btn btn-primary" data-action="add-room">+ Thêm phòng</button>'
    : '<button class="btn btn-blue" data-action="new-appointment">+ Hẹn khách xem</button>';
  const filters = `<div class="filter-row">${[['all', 'Tất cả'], ['available', 'Còn trống'], ['reserved', 'Giữ chỗ'], ['occupied', 'Đã thuê']].map(([key, title]) => `<button class="chip ${roomFilter === key ? 'active' : ''}" data-filter="${key}">${title}</button>`).join('')}</div>`;
  const rooms = state.rooms.filter(room => roomFilter === 'all' || room.status === roomFilter);
  const cards = rooms.map(room => roomCard(room, isAdmin)).join('');
  return `${pageHeader('Quản lý phòng', isAdmin ? 'Quản lý trạng thái, giá thuê và khách đang ở' : 'Xem phòng, chia sẻ thông tin và ghi nhận khách quan tâm', action)}
    <div class="rooms-toolbar"><input class="field search" id="roomSearch" placeholder="Tìm mã phòng, khách thuê..."></div>${filters}
    <div class="room-grid" id="roomGrid">${cards || '<div class="panel empty">Chưa có phòng. Chủ trọ có thể thêm phòng trong trang này.</div>'}</div>`;
}

function roomCard(room, isAdmin) {
  const photo = (room.images && room.images[0]) || fallback;
  const tenant = room.tenant
    ? `<div class="room-tenant"><b>Khách:</b> ${esc(room.tenant)} ${room.phone ? `· <a href="tel:${esc(room.phone)}">${esc(room.phone)}</a>` : ''}<br>${room.contractEnd ? `Hết hạn HĐ: <span class="num">${esc(room.contractEnd)}</span>` : ''}</div>`
    : '';
  const actions = isAdmin
    ? `<button class="btn btn-light" data-action="edit-room" data-id="${esc(room.id)}">Sửa</button><button class="btn btn-danger" data-action="delete-room" data-id="${esc(room.id)}">Xóa</button>`
    : `<button class="btn btn-blue" data-action="share-room" data-id="${esc(room.id)}">Copy thông tin gửi Zalo</button>${room.status === 'available' ? `<button class="btn btn-green" data-action="reserve-room" data-id="${esc(room.id)}">Đánh dấu giữ chỗ</button>` : room.status === 'reserved' ? (room.reservedBy === currentSale() ? `<button class="btn btn-light" data-action="reserve-room" data-id="${esc(room.id)}">Bỏ giữ chỗ</button>` : '<button class="btn btn-light" disabled>Sale khác đang giữ</button>') : ''}`;
  const gallery = room.images.length > 1
    ? `<div class="room-thumbs">${room.images.slice(1).map(image => `<img src="${esc(image)}" alt="Ảnh phòng ${esc(room.code)}" loading="lazy">`).join('')}</div>`
    : '';
  const videos = room.videos.map(video => `<video class="room-video" controls playsinline preload="metadata" src="${esc(video)}"></video>`).join('');
  return `<article class="panel room-card" data-room-card data-search="${esc(`${room.code} ${room.tenant} ${room.phone}`.toLowerCase())}">
    <img class="room-image" src="${esc(photo)}" onerror="this.src='${fallback}'" alt="Phòng ${esc(room.code)}">
    <div class="room-details"><div class="room-top"><div><div class="room-name">Phòng ${esc(room.code)}</div><div class="room-sub">Tầng ${esc(room.floor || '—')} · ${esc(room.area || '—')} m²</div></div><div class="room-price num">${money(room.price)}<br><span class="muted small">/ tháng</span></div></div>
      ${statusPill(room.status)}${tenant}${gallery}${videos}<div class="card-actions">${actions}</div></div>
  </article>`;
}

function renderLeads() {
  const isAdmin = role() === 'admin';
  const appAction = '<button class="btn btn-blue" data-action="new-appointment">+ Tạo lịch hẹn</button>';
  const issueAction = '<button class="btn btn-light" data-action="new-issue">+ Báo cáo sự cố</button>';
  return `${pageHeader('Đặt phòng / Sự cố', 'Theo dõi khách hẹn xem và xử lý yêu cầu', appAction)}
    <div class="two-col"><section><div class="page-head"><div><h2 style="font-size:16px;margin:0">Lịch hẹn khách xem</h2><p>Cập nhật tiến độ chăm sóc khách</p></div></div>
      <div class="request-list">${state.appointments.length ? state.appointments.map(appointmentCard).join('') : '<div class="panel empty">Chưa có lịch hẹn</div>'}</div>
    </section><section><div class="page-head"><div><h2 style="font-size:16px;margin:0">Báo cáo sự cố</h2><p>Yêu cầu sửa chữa từ Sale</p></div>${issueAction}</div>
      <div class="request-list">${state.issues.length ? state.issues.map(issueCard).join('') : '<div class="panel empty">Chưa có sự cố</div>'}</div>
    </section></div>`;
}

function appointmentCard(item) {
  const room = state.rooms.find(record => record.id === item.roomId);
  const stages = { new: 'Mới', contacted: 'Đã liên hệ', viewed: 'Đã xem', booked: 'Chốt', cancelled: 'Hủy' };
  const stageClass = item.stage === 'new' ? 'new' : (['booked', 'cancelled'].includes(item.stage) ? 'closed' : '');
  const sale = state.profiles.find(record => record.id === item.sourceSale);
  return `<article class="panel request-card"><div class="request-head"><div><div class="request-title">${esc(item.name)} · ${esc(room?.code || 'Phòng?')}</div><div class="request-meta">${formatDate(item.date)} · Sale: ${esc(sale?.full_name || sale?.email || '—')}<br>${esc(item.note || 'Chưa có ghi chú')}</div></div><span class="request-status ${stageClass}">${stages[item.stage] || 'Mới'}</span></div>
    <div class="request-actions"><a class="btn btn-green" href="tel:${esc((item.phone || '').replace(/\D/g, ''))}">Gọi khách</a><a class="btn btn-light" target="_blank" rel="noopener" href="https://zalo.me/${esc((item.phone || '').replace(/\D/g, ''))}">Nhắn Zalo</a>
    <select class="field" data-stage="${esc(item.id)}">${Object.entries(stages).map(([key, label]) => `<option value="${key}" ${item.stage === key ? 'selected' : ''}>${label}</option>`).join('')}</select><button class="btn btn-light" data-action="edit-note" data-id="${esc(item.id)}">Ghi chú</button></div>
  </article>`;
}

function issueCard(item) {
  const room = state.rooms.find(record => record.id === item.roomId);
  return `<article class="panel request-card"><div class="request-head"><div><div class="request-title">${esc(item.title)} · ${esc(room?.code || 'Phòng?')}</div><div class="request-meta">${esc(item.description)}<br>${formatDate(item.createdAt)}</div></div><span class="request-status ${item.status === 'done' ? 'closed' : 'new'}">${item.status === 'done' ? 'Đã xử lý' : 'Đang mở'}</span></div>
    ${role() === 'admin' && item.status !== 'done' ? `<div class="request-actions"><button class="btn btn-green" data-action="resolve-issue" data-id="${esc(item.id)}">Đánh dấu đã xử lý</button></div>` : ''}</article>`;
}

function renderSettings() {
  const profiles = state.profiles.map(profile => {
    const enabled = profile.role === 'sale' && profile.is_active;
    const name = profile.full_name || profile.email;
    const status = profile.role === 'pending' ? 'Chờ kích hoạt' : enabled ? 'Đang hoạt động' : 'Đã khóa';
    return `<div class="request-card" style="border:1px solid var(--line);border-radius:14px"><div class="request-head"><div><b>${esc(name)}</b><div class="request-meta">${esc(profile.email)} · ${status}</div></div><div class="request-actions"><button class="btn btn-light" data-action="toggle-profile" data-id="${esc(profile.id)}">${enabled ? 'Khóa' : 'Kích hoạt'}</button><button class="btn btn-light" data-action="reset-password" data-id="${esc(profile.id)}">Gửi link đổi mật khẩu</button></div></div></div>`;
  }).join('');
  return `${pageHeader('Cấu hình & Tài khoản Sale', 'Quản lý tài khoản thuộc khu trọ này')}
    <div class="two-col"><section class="panel panel-pad"><h2 style="font-size:16px">Thông tin khu trọ</h2>
      <form id="settingsForm" class="stack"><label class="form-label">Tên khu trọ<input class="field" name="brand" value="${esc(state.settings?.brand || '')}" required></label><label class="form-label">Địa chỉ<input class="field" name="address" value="${esc(state.settings?.address || '')}"></label><label class="form-label">Hotline<input class="field" name="phone" value="${esc(state.settings?.phone || '')}"></label><button class="btn btn-primary">Lưu thông tin</button></form>
      <hr class="divider"><h2 style="font-size:16px">Tài khoản Chủ trọ</h2><p class="request-meta">${esc(state.profile.email)}</p>
      <h3 style="font-size:14px">Đổi mật khẩu</h3><form id="adminPasswordForm" class="stack"><input class="field" name="password" type="password" minlength="8" placeholder="Mật khẩu mới, tối thiểu 8 ký tự" required><input class="field" name="confirm" type="password" minlength="8" placeholder="Xác nhận mật khẩu mới" required><button class="btn btn-primary">Cập nhật mật khẩu</button></form>
    </section><section class="panel panel-pad"><h2 style="font-size:16px">Tài khoản cộng tác viên Sale</h2>
      <p class="request-meta">Tạo hoặc mời người dùng trong Supabase Authentication → Users. Tài khoản mới sẽ xuất hiện ở trạng thái chờ kích hoạt; bật quyền Sale tại đây sau khi xác minh email.</p>
      <div class="stack" style="margin-top:14px">${profiles || '<div class="empty">Chưa có tài khoản Sale chờ xử lý hoặc đang hoạt động</div>'}</div>
    </section></div>`;
}

function bindSectionActions() {
  el('mainContent').onclick = async event => {
    const target = event.target.closest('[data-action],[data-filter]');
    if (!target) return;
    if (target.dataset.filter) {
      roomFilter = target.dataset.filter;
      renderSection();
      return;
    }
    const { action, id } = target.dataset;
    try {
      if (action === 'add-room' && role() === 'admin') openRoomForm();
      if (action === 'edit-room' && role() === 'admin') openRoomForm(id);
      if (action === 'delete-room' && role() === 'admin') await deleteRoom(id);
      if (action === 'share-room') await shareRoom(id);
      if (action === 'reserve-room' && role() === 'sale') await reserveRoom(id);
      if (action === 'new-appointment') openAppointment();
      if (action === 'new-issue') openIssue();
      if (action === 'edit-note') await editAppointmentNote(id);
      if (action === 'resolve-issue' && role() === 'admin') await resolveIssue(id);
      if (action === 'toggle-profile' && role() === 'admin') await toggleProfile(id);
      if (action === 'reset-password' && role() === 'admin') await sendPasswordReset(id);
    } catch (error) {
      reportError(error, 'Không thể hoàn tất thao tác');
    }
  };
  el('mainContent').oninput = event => {
    if (event.target.id === 'roomSearch') {
      const query = event.target.value.trim().toLowerCase();
      document.querySelectorAll('[data-room-card]').forEach(card => {
        card.classList.toggle('hidden', !card.dataset.search.includes(query));
      });
    }
  };
  el('mainContent').onchange = event => {
    if (event.target.matches('[data-stage]')) {
      updateStage(event.target.dataset.stage, event.target.value).catch(error => reportError(error, 'Không thể cập nhật tiến độ'));
    }
  };

  const passwordForm = el('adminPasswordForm');
  if (passwordForm) passwordForm.onsubmit = async event => {
    event.preventDefault();
    const form = new FormData(passwordForm);
    const password = form.get('password');
    if (password.length < 8 || password !== form.get('confirm')) {
      notify('Mật khẩu không khớp hoặc chưa đủ 8 ký tự', 'error');
      return;
    }
    const { error } = await client.auth.updateUser({ password });
    if (error) return reportError(error, 'Không thể đổi mật khẩu');
    passwordForm.reset();
    notify('Đã cập nhật mật khẩu Chủ trọ');
  };
  const settingsForm = el('settingsForm');
  if (settingsForm) settingsForm.onsubmit = async event => {
    event.preventDefault();
    const values = new FormData(settingsForm);
    const settings = {
      owner_id: state.ownerId,
      brand: values.get('brand').trim(),
      address: values.get('address').trim(),
      phone: values.get('phone').trim()
    };
    const { error } = await client.from('property_settings').upsert(settings, { onConflict: 'owner_id' });
    if (error) return reportError(error, 'Không thể lưu thông tin khu trọ');
    await loadWorkspaceData();
    notify('Đã lưu thông tin khu trọ');
  };
}

function openRoomForm(id = '') {
  const form = el('roomForm');
  form.reset();
  form.elements.id.value = id;
  const room = state.rooms.find(item => item.id === id);
  el('roomModalTitle').textContent = room ? `Sửa phòng ${room.code}` : 'Thêm phòng';
  form.elements.code.value = room?.code || '';
  form.elements.status.value = room?.status || 'available';
  form.elements.price.value = room?.price || 0;
  form.elements.deposit.value = room?.deposit || 0;
  form.elements.floor.value = room?.floor || 1;
  form.elements.area.value = room?.area || 20;
  form.elements.tenant.value = room?.tenant || '';
  form.elements.phone.value = room?.phone || '';
  form.elements.contractEnd.value = room?.contractEnd || '';
  form.elements.images.value = (room?.images || []).join('\n');
  form.elements.videos.value = (room?.videos || []).join('\n');
  form.elements.desc.value = room?.desc || '';
  showModal('roomModal');
}

function validMediaUrls(values, label) {
  return values.split('\n').map(value => value.trim()).filter(Boolean).map(value => {
    let url;
    try { url = new URL(value); } catch { throw new Error(`${label}: URL không hợp lệ`); }
    if (!['https:', 'http:'].includes(url.protocol)) throw new Error(`${label}: chỉ chấp nhận URL HTTP/HTTPS`);
    return url.href;
  });
}

async function uploadRoomPhotos(roomId, files) {
  const paths = [];
  const urls = [];
  for (const file of files) {
    if (!file.type.startsWith('image/')) throw new Error('Chỉ chấp nhận tệp ảnh');
    if (file.size > 10 * 1024 * 1024) throw new Error('Mỗi ảnh cần nhỏ hơn 10 MB');
    const extension = file.name.split('.').pop().replace(/[^a-zA-Z0-9]/g, '').toLowerCase() || 'jpg';
    const path = `${state.ownerId}/${roomId}/${crypto.randomUUID()}.${extension}`;
    const { error } = await client.storage.from('room-photos').upload(path, file, {
      cacheControl: '3600',
      contentType: file.type,
      upsert: false
    });
    if (error) {
      if (paths.length) await client.storage.from('room-photos').remove(paths);
      throw error;
    }
    paths.push(path);
    urls.push(client.storage.from('room-photos').getPublicUrl(path).data.publicUrl);
  }
  return { paths, urls };
}

el('roomForm').onsubmit = async event => {
  event.preventDefault();
  if (role() !== 'admin') return;
  const form = event.currentTarget;
  const submit = form.querySelector('button[type="submit"]');
  submit.disabled = true;
  try {
    const values = new FormData(form);
    const existing = state.rooms.find(item => item.id === values.get('id'));
    const id = values.get('id') || crypto.randomUUID();
    const images = validMediaUrls(values.get('images'), 'Ảnh');
    const videos = validMediaUrls(values.get('videos'), 'Video');
    const uploaded = await uploadRoomPhotos(id, [...form.elements.photoFiles.files]);
    const room = {
      code: values.get('code').trim().toUpperCase(),
      status: values.get('status'),
      price: Number(values.get('price')),
      deposit: Number(values.get('deposit') || 0),
      floor: Number(values.get('floor') || 1),
      area: Number(values.get('area') || 0),
      tenant: values.get('tenant').trim(),
      phone: values.get('phone').trim(),
      contract_end: values.get('contractEnd') || null,
      description: values.get('desc').trim(),
      images: [...images, ...uploaded.urls],
      videos
    };
    const query = existing
      ? client.from('rooms').update(room).eq('id', id).eq('owner_id', state.ownerId)
      : client.from('rooms').insert({ id, owner_id: state.ownerId, ...room });
    const { error } = await query;
    if (error) {
      if (uploaded.paths.length) await client.storage.from('room-photos').remove(uploaded.paths);
      throw error;
    }
    await loadWorkspaceData();
    hideModal('roomModal');
    renderSection();
    notify(existing ? 'Đã cập nhật phòng' : 'Đã thêm phòng');
  } catch (error) {
    reportError(error, 'Không thể lưu phòng');
  } finally {
    submit.disabled = false;
  }
};

async function deleteRoom(id) {
  const room = state.rooms.find(item => item.id === id);
  if (!room || !confirm(`Xóa phòng ${room.code}?`)) return;
  const { error } = await client.from('rooms').delete().eq('id', id).eq('owner_id', state.ownerId);
  if (error) throw error;
  await loadWorkspaceData();
  renderSection();
  notify('Đã xóa phòng');
}

async function shareRoom(id) {
  const room = state.rooms.find(item => item.id === id);
  if (!room) return;
  const text = `PHÒNG ${room.code} · ${statusText(room.status)}\nGiá thuê: ${money(room.price)}/tháng\nTiền cọc: ${money(room.deposit)}\nDiện tích: ${room.area || '—'} m² · Tầng ${room.floor || '—'}\n${room.desc || ''}`;
  try {
    await navigator.clipboard.writeText(text);
    notify('Đã copy thông tin phòng để gửi Zalo');
  } catch (error) {
    window.prompt('Copy thông tin phòng', text);
  }
}

async function reserveRoom(id) {
  const room = state.rooms.find(item => item.id === id);
  if (!room || room.status === 'occupied') return;
  const update = room.status === 'reserved'
    ? { status: 'available', reserved_by: null }
    : { status: 'reserved', reserved_by: state.profile.id };
  const { error } = await client.from('rooms').update(update).eq('id', id).eq('owner_id', state.ownerId);
  if (error) throw error;
  await loadWorkspaceData();
  renderSection();
  notify(update.status === 'available' ? `Đã bỏ giữ chỗ phòng ${room.code}` : `Đã giữ chỗ phòng ${room.code}`);
}

function fillRoomSelect(selectId) {
  el(selectId).innerHTML = state.rooms.map(room => `<option value="${esc(room.id)}">${esc(room.code)} · ${statusText(room.status)}</option>`).join('');
}

function openAppointment() {
  if (!state.rooms.length) {
    notify('Chưa có phòng để tạo lịch hẹn', 'error');
    return;
  }
  el('appointmentForm').reset();
  fillRoomSelect('appointmentRoom');
  el('appointmentForm').elements.date.value = new Date(Date.now() + 86400000).toISOString().slice(0, 16);
  showModal('appointmentModal');
}

el('appointmentForm').onsubmit = async event => {
  event.preventDefault();
  const submit = event.currentTarget.querySelector('button[type="submit"]');
  submit.disabled = true;
  try {
    const values = new FormData(event.currentTarget);
    const scheduledAt = new Date(values.get('date'));
    if (Number.isNaN(scheduledAt.getTime())) throw new Error('Ngày hẹn không hợp lệ');
    const { error } = await client.from('bookings_issues').insert({
      owner_id: state.ownerId,
      created_by: state.profile.id,
      room_id: values.get('roomId'),
      kind: 'booking',
      customer_name: values.get('name').trim(),
      phone: values.get('phone').trim(),
      scheduled_at: scheduledAt.toISOString(),
      stage: 'new',
      note: values.get('note').trim(),
      status: 'open'
    });
    if (error) throw error;
    await loadWorkspaceData();
    hideModal('appointmentModal');
    renderSection();
    notify('Đã tạo lịch hẹn mới');
  } catch (error) {
    reportError(error, 'Không thể tạo lịch hẹn');
  } finally {
    submit.disabled = false;
  }
};

function openIssue() {
  if (!state.rooms.length) {
    notify('Chưa có phòng để báo cáo sự cố', 'error');
    return;
  }
  el('issueForm').reset();
  fillRoomSelect('issueRoom');
  showModal('issueModal');
}

el('issueForm').onsubmit = async event => {
  event.preventDefault();
  const submit = event.currentTarget.querySelector('button[type="submit"]');
  submit.disabled = true;
  try {
    const values = new FormData(event.currentTarget);
    const { error } = await client.from('bookings_issues').insert({
      owner_id: state.ownerId,
      created_by: state.profile.id,
      room_id: values.get('roomId'),
      kind: 'issue',
      title: values.get('title').trim(),
      description: values.get('description').trim(),
      status: 'open'
    });
    if (error) throw error;
    await loadWorkspaceData();
    hideModal('issueModal');
    renderSection();
    notify('Đã gửi báo cáo sự cố');
  } catch (error) {
    reportError(error, 'Không thể gửi báo cáo sự cố');
  } finally {
    submit.disabled = false;
  }
};

async function updateStage(id, stage) {
  const { error } = await client.from('bookings_issues').update({ stage }).eq('id', id).eq('kind', 'booking');
  if (error) throw error;
  await loadWorkspaceData();
  renderSection();
  notify('Đã cập nhật tiến độ');
}

async function editAppointmentNote(id) {
  const item = state.appointments.find(record => record.id === id);
  if (!item) return;
  const note = prompt('Ghi chú chăm sóc khách', item.note || '');
  if (note === null) return;
  const { error } = await client.from('bookings_issues').update({ note: note.trim() }).eq('id', id).eq('kind', 'booking');
  if (error) throw error;
  await loadWorkspaceData();
  renderSection();
  notify('Đã lưu ghi chú');
}

async function resolveIssue(id) {
  const { error } = await client.from('bookings_issues').update({ status: 'done' }).eq('id', id).eq('kind', 'issue');
  if (error) throw error;
  await loadWorkspaceData();
  renderSection();
  notify('Đã xử lý sự cố');
}

async function toggleProfile(id) {
  const profile = state.profiles.find(item => item.id === id);
  if (!profile) return;
  const activate = profile.role !== 'sale' || !profile.is_active;
  const { error } = await client.from('profiles').update({
    role: 'sale',
    is_active: activate
  }).eq('id', id).eq('owner_id', state.ownerId);
  if (error) throw error;
  await loadWorkspaceData();
  renderSection();
  notify(activate ? 'Đã kích hoạt tài khoản Sale' : 'Đã khóa tài khoản Sale');
}

async function sendPasswordReset(id) {
  const profile = state.profiles.find(item => item.id === id);
  if (!profile?.email) throw new Error('Tài khoản này chưa có email');
  const { error } = await client.auth.resetPasswordForEmail(profile.email, {
    redirectTo: window.location.origin + window.location.pathname
  });
  if (error) throw error;
  notify(`Đã gửi link đặt lại mật khẩu đến ${profile.email}`);
}

function resetLoginScreen() {
  if (isRecoveringPassword) {
    showRecoveryScreen();
    return;
  }
  el('recoveryForm').classList.add('hidden');
  el('loginForm').classList.remove('hidden');
  el('loginForm').reset();
  el('loginHint').textContent = 'Dùng email và mật khẩu tài khoản Supabase được cấp.';
  el('loginForm').querySelector('button[type="submit"]').disabled = !client;
  if (!client) el('loginHint').textContent = 'Không tải được Supabase SDK. Kiểm tra kết nối mạng rồi tải lại trang.';
}

function showRecoveryScreen() {
  isRecoveringPassword = true;
  resetApp();
  el('loginScreen').classList.remove('hidden');
  el('appShell').classList.add('hidden');
  el('loginForm').classList.add('hidden');
  el('recoveryForm').classList.remove('hidden');
}

el('recoveryForm').onsubmit = async event => {
  event.preventDefault();
  if (!client) return notify('Supabase SDK chưa sẵn sàng', 'error');
  const form = new FormData(event.currentTarget);
  const password = form.get('password');
  if (password.length < 8 || password !== form.get('confirm')) {
    notify('Mật khẩu không khớp hoặc chưa đủ 8 ký tự', 'error');
    return;
  }
  const submit = event.currentTarget.querySelector('button[type="submit"]');
  submit.disabled = true;
  try {
    const { error } = await client.auth.updateUser({ password });
    if (error) throw error;
    isRecoveringPassword = false;
    await client.auth.signOut();
    event.currentTarget.reset();
    resetLoginScreen();
    notify('Đã đổi mật khẩu. Hãy đăng nhập lại.');
  } catch (error) {
    reportError(error, 'Không thể cập nhật mật khẩu');
  } finally {
    submit.disabled = false;
  }
};

document.querySelectorAll('[data-login-role]').forEach(button => {
  button.onclick = () => {
    selectedLoginRole = button.dataset.loginRole;
    document.querySelectorAll('[data-login-role]').forEach(tab => tab.classList.toggle('active', tab === button));
  };
});

el('loginForm').onsubmit = async event => {
  event.preventDefault();
  if (!client) return notify('Supabase SDK chưa sẵn sàng', 'error');
  const submit = event.currentTarget.querySelector('button[type="submit"]');
  submit.disabled = true;
  try {
    const { data, error } = await client.auth.signInWithPassword({
      email: el('loginUser').value.trim(),
      password: el('loginPass').value
    });
    if (error) throw error;
    const signedIn = await establishSession(data.session, selectedLoginRole);
    if (signedIn) notify('Đăng nhập thành công');
  } catch (error) {
    if (activeSession) await client.auth.signOut();
    resetApp();
    render();
    reportError(error, 'Không thể đăng nhập');
  } finally {
    submit.disabled = false;
  }
};

el('logoutBtn').onclick = async () => {
  if (!client) return;
  const { error } = await client.auth.signOut();
  if (error) return reportError(error, 'Không thể đăng xuất');
  resetApp();
  render();
};

document.querySelectorAll('[data-close]').forEach(button => {
  button.onclick = () => hideModal(button.dataset.close);
});
document.querySelectorAll('.modal').forEach(modal => {
  modal.addEventListener('click', event => {
    if (event.target === modal) hideModal(modal.id);
  });
});

window.addEventListener('hashchange', guardHash);
window.addEventListener('online', () => {
  refreshWorkspace();
});
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) refreshWorkspace();
});
setInterval(refreshWorkspace, 45000);

if (client) {
  client.auth.onAuthStateChange((event, session) => {
    activeSession = session;
    if (event === 'PASSWORD_RECOVERY') {
      showRecoveryScreen();
      return;
    }
    if (event === 'SIGNED_OUT') {
      isRecoveringPassword = false;
      resetApp();
      el('recoveryForm').classList.add('hidden');
      el('loginForm').classList.remove('hidden');
      render();
    }
  });
}

setInterval(() => {
  el('liveClock').textContent = new Intl.DateTimeFormat('vi-VN', {
    timeZone: 'Asia/Ho_Chi_Minh',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false
  }).format(new Date());
}, 1000);
el('liveClock').textContent = new Intl.DateTimeFormat('vi-VN', {
  timeZone: 'Asia/Ho_Chi_Minh',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false
}).format(new Date());

if ('serviceWorker' in navigator) {
  navigator.serviceWorker.register('./sw.js').catch(error => console.error('Service worker registration failed', error));
}

async function initialize() {
  resetLoginScreen();
  if (!client) {
    render();
    return;
  }
  const { data, error } = await client.auth.getSession();
  if (error) {
    reportError(error, 'Không thể khôi phục phiên đăng nhập');
    render();
    return;
  }
  if (isRecoveringPassword) return;
  activeSession = data.session;
  if (!activeSession) {
    history.replaceState(null, '', '#/login');
    render();
    return;
  }
  try {
    await establishSession(activeSession);
  } catch (loadError) {
    await client.auth.signOut();
    resetApp();
    render();
    reportError(loadError, 'Không thể tải dữ liệu từ Supabase');
  }
}

initialize();
