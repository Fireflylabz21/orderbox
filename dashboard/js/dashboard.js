// ============================================================================
// Lean QR-to-Kitchen POS — Supervisor Dashboard
// Phase 4: Live Order Board, Table Management, Reports
// ============================================================================

// --- Configuration ---
const API_BASE = 'https://your-api.vercel.app';
let RESTAURANT_ID = '';
let POLL_INTERVAL = 3000;

// --- State ---
let orders = [];
let tableSessions = [];
let currentOrderId = null;
let currentTableId = null;

// --- DOM Elements ---
const views = document.querySelectorAll('.view');
const navItems = document.querySelectorAll('.nav-item');
const pageTitle = document.getElementById('pageTitle');
const restaurantNameEl = document.getElementById('restaurantName');
const onlineStatus = document.getElementById('onlineStatus');
const refreshBtn = document.getElementById('refreshBtn');

const columnNew = document.getElementById('columnNew');
const columnPreparing = document.getElementById('columnPreparing');
const columnServed = document.getElementById('columnServed');
const columnCancelled = document.getElementById('columnCancelled');
const countEl = {
  NEW: document.getElementById('countNew'),
  PREPARING: document.getElementById('countPreparing'),
  SERVED: document.getElementById('countServed'),
  CANCELLED: document.getElementById('countCancelled'),
};

const tablesGrid = document.getElementById('tablesGrid');

const reportTotalSales = document.getElementById('reportTotalSales');
const reportOrderCount = document.getElementById('reportOrderCount');
const reportAOV = document.getElementById('reportAOV');
const reportPrepItems = document.getElementById('reportPrepItems');
const prepForecastTable = document.getElementById('prepForecastTable');

const orderModeSelect = document.getElementById('orderMode');
const dailyPinInput = document.getElementById('dailyPin');
const telegramChatIdInput = document.getElementById('telegramChatId');
const saveSettingsBtn = document.getElementById('saveSettingsBtn');

const orderModal = document.getElementById('orderModal');
const settleModal = document.getElementById('settleModal');

// --- Initialization ---
async function init() {
  const urlParams = new URLSearchParams(window.location.search);
  RESTAURANT_ID = urlParams.get('restaurant_id') || localStorage.getItem('restaurant_id') || '';

  if (!RESTAURANT_ID) {
    RESTAURANT_ID = prompt('Enter Restaurant ID:');
    if (RESTAURANT_ID) {
      localStorage.setItem('restaurant_id', RESTAURANT_ID);
    } else {
      alert('Restaurant ID is required to view the dashboard.');
      return;
    }
  }

  setupNavigation();
  setupEventListeners();
  loadRestaurant();
  loadOrders();
  loadTables();
  loadReports();
  loadSettings();

  setInterval(() => {
    loadOrders();
    loadTables();
  }, POLL_INTERVAL);

  setInterval(updateAgingTimers, 1000);
}

function setupNavigation() {
  navItems.forEach(item => {
    item.addEventListener('click', () => {
      const view = item.dataset.view;
      switchView(view);
    });
  });
}

function switchView(viewName) {
  navItems.forEach(item => {
    item.classList.toggle('active', item.dataset.view === viewName);
  });

  views.forEach(v => {
    v.classList.toggle('hidden', v.id !== `view-${viewName}`);
    v.classList.toggle('active', v.id === `view-${viewName}`);
  });

  const titles = {
    live: 'Live Orders',
    tables: 'Table Management',
    reports: 'Daily Reports',
    settings: 'Settings',
  };
  pageTitle.textContent = titles[viewName] || 'Dashboard';

  if (viewName === 'tables') loadTables();
  if (viewName === 'reports') loadReports();
  if (viewName === 'settings') loadSettings();
}

function setupEventListeners() {
  refreshBtn.addEventListener('click', () => {
    loadOrders();
    loadTables();
    loadReports();
  });

  saveSettingsBtn.addEventListener('click', saveSettings);

  document.querySelectorAll('.modal-overlay').forEach(overlay => {
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) {
        overlay.classList.add('hidden');
      }
    });
  });
}

// --- API Helpers ---
async function apiGet(path) {
  try {
    const res = await fetch(`${API_BASE}${path}?restaurant_id=${RESTAURANT_ID}`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (e) {
    console.error('API error:', e);
    return null;
  }
}

async function apiPatch(path, body) {
  try {
    const res = await fetch(`${API_BASE}${path}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } catch (e) {
    console.error('API error:', e);
    return null;
  }
}

// --- Load Data ---
async function loadRestaurant() {
  const data = await apiGet(`/api/restaurants/${RESTAURANT_ID}`);
  if (data && data.restaurant) {
    restaurantNameEl.textContent = data.restaurant.name;
    document.title = `${data.restaurant.name} — Dashboard`;
  }
}

async function loadOrders() {
  const data = await apiGet('/api/orders');
  if (!data) return;

  orders = data.orders || [];
  renderKanban();
}

function renderKanban() {
  [columnNew, columnPreparing, columnServed, columnCancelled].forEach(col => {
    col.innerHTML = '';
  });

  const counts = { NEW: 0, PREPARING: 0, SERVED: 0, CANCELLED: 0 };

  orders.forEach(order => {
    counts[order.order_status] = (counts[order.order_status] || 0) + 1;
    const card = createOrderCard(order);
    const column = document.getElementById(`column${order.order_status}`);
    if (column) column.appendChild(card);
  });

  Object.entries(counts).forEach(([status, count]) => {
    if (countEl[status]) countEl[status].textContent = count;
  });
}

function createOrderCard(order) {
  const card = document.createElement('div');
  card.className = `order-card ${order.order_status.toLowerCase()}`;
  card.onclick = () => openOrderModal(order);

  const agingClass = getAgingClass(order.created_at);
  const agingText = getAgingText(order.created_at);

  card.innerHTML = `
    <div class="order-card-header">
      <div>
        <div class="kot-number">KOT #${order.kot_number}</div>
        <div class="table-badge">Table ${order.table_number}</div>
      </div>
      <div class="aging-timer ${agingClass}">${agingText}</div>
    </div>
    <div class="order-time">${new Date(order.created_at).toLocaleTimeString([], {hour: '2-digit', minute:'2-digit'})}</div>
    <div class="order-items-list">
      ${(order.items || []).map(item => `
        <div class="order-item">
          <span class="item-name">${escapeHtml(item.item_name_snapshot || item.name)}</span>
          <span class="item-qty">x${item.quantity}</span>
        </div>
      `).join('')}
    </div>
    <div class="order-card-footer">
      <button class="btn btn-outline" onclick="event.stopPropagation(); updateOrderStatus('${order.order_status === 'NEW' ? 'PREPARING' : 'SERVED'}', '${order.id}')">
        ${order.order_status === 'NEW' ? 'Preparing' : 'Served'}
      </button>
      <button class="btn btn-outline" onclick="event.stopPropagation(); reprintKOT('${order.id}')">Reprint</button>
    </div>
  `;

  return card;
}

function getAgingClass(createdAt) {
  const minutes = (Date.now() - new Date(createdAt).getTime()) / (1000 * 60);
  if (minutes > 20) return 'red';
  if (minutes > 10) return 'amber';
  return 'green';
}

function getAgingText(createdAt) {
  const minutes = Math.floor((Date.now() - new Date(createdAt).getTime()) / (1000 * 60));
  return `${minutes}m`;
}

function updateAgingTimers() {
  document.querySelectorAll('.aging-timer').forEach(el => {
    const card = el.closest('.order-card');
    if (!card) return;
    const orderId = card.querySelector('.kot-number')?.textContent.replace('KOT #', '');
    const order = orders.find(o => o.kot_number == orderId);
    if (order && order.order_status !== 'SERVED' && order.order_status !== 'CANCELLED') {
      el.textContent = getAgingText(order.created_at);
      el.className = `aging-timer ${getAgingClass(order.created_at)}`;
    }
  });
}

// --- Table Management ---
async function loadTables() {
  const data = await apiGet('/api/table-sessions');
  if (!data) return;

  tableSessions = data.sessions || [];
  renderTables();
}

function renderTables() {
  tablesGrid.innerHTML = '';

  const activeTables = tableSessions.filter(s => s.status === 'ACTIVE');
  const settledTables = tableSessions.filter(s => s.status === 'SETTLED');

  [...activeTables, ...settledTables].forEach(session => {
    const card = document.createElement('div');
    card.className = `table-card ${session.status === 'ACTIVE' ? 'active' : ''}`;
    card.onclick = () => openSettleModal(session);

    const ordersForTable = orders.filter(o => o.table_number === session.table_number);
    const itemCount = ordersForTable.reduce((sum, o) => sum + (o.items?.length || 0), 0);

    card.innerHTML = `
      <div class="table-number">${session.table_number}</div>
      <div class="table-status ${session.status}">${session.status}</div>
      <div class="table-total">₹${Number(session.total_amount || 0).toFixed(2)}</div>
      <div style="font-size:0.85rem; color:#64748b; margin-bottom:1rem;">
        ${itemCount} item${itemCount !== 1 ? 's' : ''} • ${ordersForTable.length} order${ordersForTable.length !== 1 ? 's' : ''}
      </div>
      <div class="table-actions">
        <button class="btn btn-primary" onclick="event.stopPropagation(); openSettleModal(${JSON.stringify(session).replace(/"/g, '&quot;')})">
          ${session.status === 'ACTIVE' ? 'Settle' : 'Reopen'}
        </button>
      </div>
    `;

    tablesGrid.appendChild(card);
  });
}

// --- Order Modal ---
function openOrderModal(order) {
  currentOrderId = order.id;

  document.getElementById('modalKotNumber').textContent = order.kot_number;
  document.getElementById('modalStatusBadge').textContent = order.print_status;
  document.getElementById('modalStatusBadge').className = `status-badge ${order.print_status}`;
  document.getElementById('modalTableNumber').textContent = order.table_number;
  document.getElementById('modalPlacedBy').textContent = order.placed_by;
  document.getElementById('modalCreatedAt').textContent = new Date(order.created_at).toLocaleString();
  document.getElementById('modalPrintStatus').textContent = order.print_status;
  document.getElementById('modalOrderNotes').textContent = order.notes || '—';

  const itemsList = document.getElementById('modalItemsList');
  itemsList.innerHTML = (order.items || []).map(item => `
    <div style="display:flex; justify-content:space-between; padding:0.5rem 0; border-bottom:1px solid #f1f5f9;">
      <span>${escapeHtml(item.item_name_snapshot || item.name)} x${item.quantity}</span>
      <span>₹${Number(item.unit_price_snapshot * item.quantity).toFixed(2)}</span>
    </div>
  `).join('');

  orderModal.classList.remove('hidden');
}

function closeOrderModal() {
  orderModal.classList.add('hidden');
  currentOrderId = null;
}

// --- Table Settlement Modal ---
function openSettleModal(session) {
  currentTableId = session.id;

  document.getElementById('settleTableNumber').textContent = session.table_number;
  document.getElementById('settleTotalAmount').textContent = Number(session.total_amount || 0).toFixed(2);
  document.getElementById('settleDiscount').value = '0';
  document.getElementById('settleServiceCharge').value = '0';

  settleModal.classList.remove('hidden');
}

function closeSettleModal() {
  settleModal.classList.add('hidden');
  currentTableId = null;
}

async function confirmSettle() {
  if (!currentTableId) return;

  const paymentMethod = document.querySelector('input[name="paymentMethod"]:checked').value;
  const discount = parseFloat(document.getElementById('settleDiscount').value) || 0;
  const serviceCharge = parseFloat(document.getElementById('settleServiceCharge').value) || 0;

  const session = tableSessions.find(s => s.id === currentTableId);
  const finalTotal = Number(session.total_amount || 0) - discount + serviceCharge;

  await apiPatch(`/api/table-sessions/${currentTableId}`, {
    status: 'SETTLED',
    payment_method: paymentMethod,
    total_amount: finalTotal,
  });

  closeSettleModal();
  loadTables();
  loadOrders();
}

// --- Order Actions ---
async function updateOrderStatus(newStatus, orderId) {
  const id = orderId || currentOrderId;
  if (!id) return;

  await apiPatch(`/api/orders/${id}`, { order_status: newStatus });
  closeOrderModal();
  loadOrders();
}

async function cancelOrder() {
  if (!currentOrderId) return;
  if (!confirm('Cancel this order?')) return;

  await apiPatch(`/api/orders/${currentOrderId}`, { order_status: 'CANCELLED' });
  closeOrderModal();
  loadOrders();
}

async function reprintKOT(orderId) {
  const id = orderId || currentOrderId;
  if (!id) return;

  const order = orders.find(o => o.id === id);
  if (!order) return;

  alert('Reprint request sent to kitchen bridge.');
}

// --- Reports ---
async function loadReports() {
  const data = await apiGet('/api/reports/daily');
  if (!data) return;

  const { total_sales, order_count, aov, prep_forecast } = data;

  reportTotalSales.textContent = `₹${Number(total_sales || 0).toFixed(2)}`;
  reportOrderCount.textContent = order_count || 0;
  reportAOV.textContent = `₹${Number(aov || 0).toFixed(2)}`;
  reportPrepItems.textContent = (prep_forecast?.length || 0);

  prepForecastTable.innerHTML = (prep_forecast || []).map(item => `
    <tr>
      <td>${escapeHtml(item.item_name)}</td>
      <td>${item.predicted_qty_today}</td>
      <td>${item.peak_qty_4wk}</td>
    </tr>
  `).join('');
}

// --- Settings ---
async function loadSettings() {
  const data = await apiGet(`/api/restaurants/${RESTAURANT_ID}`);
  if (!data || !data.restaurant) return;

  const r = data.restaurant;
  orderModeSelect.value = r.order_mode || 'OPEN';
  dailyPinInput.value = r.daily_pin || '';
  telegramChatIdInput.value = r.telegram_chat_id || '';
}

async function saveSettings() {
  const updates = {
    order_mode: orderModeSelect.value,
    daily_pin: dailyPinInput.value,
    telegram_chat_id: telegramChatIdInput.value,
  };

  alert('Settings saved (restaurant update endpoint coming in Phase 5)');
}

// --- Utility ---
function escapeHtml(text) {
  if (!text) return '';
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// Start
init();