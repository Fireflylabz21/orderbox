// ============================================================================
// Lean QR-to-Kitchen POS — Customer/Server PWA
// Phase 2: Frontend Application
// ============================================================================

// --- Configuration ---
const API_BASE = '';
const DB_NAME = 'qr-pos-cart';
const DB_STORE = 'cart';
const DB_VERSION = 1;

// --- State ---
let menuItems = [];
let filteredItems = [];
let currentCategory = 'ALL';
let currentFilter = 'ALL';
let currentItemForModal = null;
let cart = [];
let restaurantId = '';
let tableNumber = '';
let restaurantName = '';
let idempotencyKey = '';

// --- DOM Elements ---
const menuGrid = document.getElementById('menuGrid');
const categoryTabs = document.getElementById('categoryTabs');
const searchInput = document.getElementById('searchInput');
const loadingState = document.getElementById('loadingState');
const emptyState = document.getElementById('emptyState');
const qrContext = document.getElementById('qrContext');
const tableNumberEl = document.getElementById('tableNumber');
const restaurantNameEl = document.getElementById('restaurantName');
const cartFooter = document.getElementById('cartFooter');
const cartItemCountEl = document.getElementById('cartItemCount');
const cartTotalEl = document.getElementById('cartTotal');
const checkoutBtn = document.getElementById('checkoutBtn');
const itemModal = document.getElementById('itemModal');
const orderSuccess = document.getElementById('orderSuccess');
const kotNumberEl = document.getElementById('kotNumber');

// --- IndexedDB: Cart Persistence ---
function openCartDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(DB_STORE)) {
        db.createObjectStore(DB_STORE, { keyPath: 'id', autoIncrement: true });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function loadCartFromDB() {
  try {
    const db = await openCartDB();
    const tx = db.transaction(DB_STORE, 'readonly');
    const store = tx.objectStore(DB_STORE);
    const all = await new Promise((res) => { store.getAll().onsuccess = (e) => res(e.target.result); });
    cart = all.map(row => ({
      menu_item_id: row.menu_item_id,
      name: row.name,
      price: row.price,
      qty: row.qty,
      note: row.note || ''
    }));
    db.close();
  } catch (e) {
    console.warn('IndexedDB unavailable, using memory cart', e);
    cart = [];
  }
  updateCartUI();
}

async function saveCartToDB() {
  try {
    const db = await openCartDB();
    const tx = db.transaction(DB_STORE, 'readwrite');
    const store = tx.objectStore(DB_STORE);
    await new Promise((res) => { store.clear(); });
    cart.forEach((item, idx) => {
      store.add({ ...item, id: idx + 1 });
    });
    db.close();
  } catch (e) {
    console.warn('IndexedDB save failed', e);
  }
  updateCartUI();
}

function updateCartUI() {
  const count = cart.reduce((sum, i) => sum + i.qty, 0);
  const total = cart.reduce((sum, i) => sum + i.price * i.qty, 0);
  cartItemCountEl.textContent = `${count} item${count !== 1 ? 's' : ''}`;
  cartTotalEl.textContent = `₹${total.toFixed(2)}`;
  cartFooter.classList.toggle('hidden', count === 0);
}

// --- Initialization ---
async function init() {
  idempotencyKey = crypto.randomUUID();

  const urlParams = new URLSearchParams(window.location.search);
  restaurantId = urlParams.get('restaurant_id') || '';
  tableNumber = urlParams.get('t') || '';

  if (tableNumber) {
    qrContext.classList.remove('hidden');
    tableNumberEl.textContent = tableNumber;
  }

  await loadCartFromDB();
  await loadMenu();
  setupListeners();

  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.register('/service-worker.js');
  }
}

async function loadMenu() {
  loadingState.classList.remove('hidden');
  menuGrid.classList.add('hidden');
  emptyState.classList.add('hidden');

  try {
    const params = new URLSearchParams({ restaurant_id: restaurantId });
    const res = await fetch(`${API_BASE}/api/menu?${params}`);
    const data = await res.json();
    menuItems = data.items || [];

    if (menuItems.length === 0) {
      emptyState.classList.remove('hidden');
      return;
    }

    renderCategories();
    renderMenu();
  } catch (err) {
    console.error('Failed to load menu', err);
    emptyState.querySelector('h3').textContent = 'Unable to load menu';
    emptyState.querySelector('p').textContent = 'Please check your connection and try again.';
    emptyState.classList.remove('hidden');
  } finally {
    loadingState.classList.add('hidden');
    menuGrid.classList.remove('hidden');
  }
}

function renderCategories() {
  const categories = [...new Set(menuItems.map(i => i.category))];
  categoryTabs.innerHTML = categories.map(cat => `
    <button class="category-tab ${cat === currentCategory ? 'active' : ''}" onclick="setCategory('${cat}')">${cat}</button>
  `).join('');
}

window.setCategory = function(cat) {
  currentCategory = cat;
  renderCategories();
  renderMenu();
};

window.setFilter = function(filter) {
  currentFilter = filter;
  document.querySelectorAll('.filter-chip').forEach(el => {
    el.classList.toggle('active', el.dataset.filter === filter);
  });
  renderMenu();
};

function renderMenu() {
  let items = menuItems;

  if (currentCategory !== 'ALL') {
    items = items.filter(i => i.category === currentCategory);
  }

  if (currentFilter === 'VEG') items = items.filter(i => i.dietary_tag === 'VEG');
  if (currentFilter === 'NON_VEG') items = items.filter(i => i.dietary_tag === 'NON_VEG');
  if (currentFilter === 'EGG') items = items.filter(i => i.dietary_tag === 'EGG');
  if (currentFilter !== 'UNAVAILABLE') {
    items = items.filter(i => i.is_available !== false);
  }

  const search = searchInput.value.toLowerCase();
  if (search) {
    items = items.filter(i => i.name.toLowerCase().includes(search) || (i.description || '').toLowerCase().includes(search));
  }

  filteredItems = items;

  if (items.length === 0) {
    emptyState.classList.remove('hidden');
    menuGrid.classList.add('hidden');
    return;
  }

  emptyState.classList.add('hidden');
  menuGrid.classList.remove('hidden');

  menuGrid.innerHTML = items.map(item => `
    <div class="menu-item-card ${item.is_available === false ? 'unavailable' : ''}">
      <div class="menu-item-header">
        <div class="menu-item-name">${escapeHtml(item.name)}</div>
        <div class="menu-item-price">${item.currency_symbol || '₹'}${Number(item.price).toFixed(2)}</div>
      </div>
      <div class="menu-item-tags">
        <span class="tag ${item.dietary_tag?.toLowerCase()}">${item.dietary_tag}</span>
        ${item.prep_station ? `<span class="tag">${item.prep_station}</span>` : ''}
      </div>
      ${item.description ? `<div class="menu-item-desc">${escapeHtml(item.description)}</div>` : ''}
      <div class="menu-item-actions">
        ${item.is_available === false
          ? '<button class="add-btn" disabled>Unavailable</button>'
          : `<button class="add-btn" onclick="openItemModal('${item.id}')">Add</button>
             <textarea class="notes-input" id="notes-${item.id}" placeholder="Special instructions..."></textarea>`
        }
      </div>
    </div>
  `).join('');
}

searchInput.addEventListener('input', () => {
  renderMenu();
});

// --- Item Modal ---
window.openItemModal = function(itemId) {
  const item = menuItems.find(i => i.id === itemId);
  if (!item) return;
  currentItemForModal = item;

  document.getElementById('modalItemName').textContent = item.name;
  document.getElementById('modalItemDesc').textContent = item.description || '';
  document.getElementById('modalItemNotes').value = '';

  itemModal.classList.remove('hidden');
};

window.closeItemModal = function() {
  itemModal.classList.add('hidden');
  currentItemForModal = null;
};

window.addToCartFromModal = function() {
  if (!currentItemForModal) return;
  const notes = document.getElementById('modalItemNotes').value;

  const existing = cart.find(i => i.menu_item_id === currentItemForModal.id && i.note === notes);
  if (existing) {
    existing.qty += 1;
  } else {
    cart.push({
      menu_item_id: currentItemForModal.id,
      name: currentItemForModal.name,
      price: currentItemForModal.price,
      qty: 1,
      note: notes
    });
  }

  saveCartToDB();
  closeItemModal();
};

// --- Cart Functions ---
window.removeFromCart = function(index) {
  cart.splice(index, 1);
  saveCartToDB();
};

window.updateQty = function(index, delta) {
  const item = cart[index];
  if (!item) return;
  item.qty += delta;
  if (item.qty <= 0) cart.splice(index, 1);
  saveCartToDB();
};

// --- Checkout / Place Order ---
checkoutBtn.addEventListener('click', async () => {
  if (cart.length === 0) return;

  checkoutBtn.disabled = true;
  checkoutBtn.textContent = 'Placing Order...';

  try {
    const orderItems = cart.map(item => ({
      menu_item_id: item.menu_item_id,
      quantity: item.qty,
      item_note: item.note || null
    }));

    const body = {
      idempotency_key: idempotencyKey,
      restaurant_id: restaurantId,
      table_number: tableNumber || 'Counter',
      placed_by: tableNumber ? 'CUSTOMER' : 'SERVER',
      items: orderItems
    };

    const res = await fetch(`${API_BASE}/api/orders`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body)
    });

    const data = await res.json();

    if (res.ok && !data.duplicate) {
      cart = [];
      await saveCartToDB();

      kotNumberEl.textContent = `KOT #${data.order.kot_number || '—'}`;
      orderSuccess.classList.remove('hidden');
      cartFooter.classList.add('hidden');
      window.scrollTo(0, 0);
    } else if (data.duplicate) {
      alert('This order was already placed (duplicate detected).');
    } else {
      alert('Failed to place order: ' + (data.error || 'Unknown error'));
    }
  } catch (err) {
    alert('Network error. Your cart is saved locally. Please try again when online.');
    console.error(err);
  } finally {
    checkoutBtn.disabled = false;
    checkoutBtn.textContent = 'View Cart & Place Order';
  }
});

// --- Setup Listeners ---
function setupListeners() {
  document.querySelectorAll('.filter-chip').forEach(el => {
    el.addEventListener('click', () => setFilter(el.dataset.filter));
  });
}

// --- Utility ---
function escapeHtml(text) {
  if (!text) return '';
  const div = document.createElement('div');
  div.textContent = text;
  return div.innerHTML;
}

// --- Online/Offline ---
window.addEventListener('online', () => {
  loadMenu();
});

// Start
init();