/**
 * Lean QR-to-Kitchen POS — Google Apps Script
 * Phase 5: Two-Way Menu Sync & Daily Reporting
 * 
 * Bound to the Restaurant Manager's Google Sheet.
 * Handles: Inbound (Sheet → DB menu sync) + Outbound (DB → Sheet daily reports)
 */

// ============================================================================
// Configuration — Set in Script Properties (File → Script Properties)
//   API_BASE_URL: https://your-api.vercel.app
//   WEBHOOK_SECRET: (matches restaurant's webhook_secret in DB)
//   RESTAURANT_ID: (UUID of this restaurant)
// ============================================================================
const CONFIG = {
  SHEET_NAMES: {
    MENU: 'Live_Menu',
    REPORTS: 'Daily_Reports',
    FORECAST: 'Prep_Forecast',
  },
  COLUMN_HEADERS: [
    'sheet_item_id', 'category', 'item_name', 'description', 'price',
    'dietary_tag', 'prep_station', 'is_available', 'sort_order',
  ],
};

// ============================================================================
// Custom Menu
// ============================================================================

function onOpen() {
  const ui = SpreadsheetApp.getUi();
  ui.createMenu('POS Sync')
    .addItem('Publish Menu to App', 'publishMenu')
    .addItem('Send Daily Report Now', 'sendDailyReport')
    .addItem('Sync Forecast', 'syncForecast')
    .addSeparator()
    .addItem('Configure Sheet', 'configureSheet')
    .addToUi();
}

function configureSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  const tabs = [CONFIG.SHEET_NAMES.MENU, CONFIG.SHEET_NAMES.REPORTS, CONFIG.SHEET_NAMES.FORECAST];
  tabs.forEach(tabName => {
    let sheet = ss.getSheetByName(tabName);
    if (!sheet) { sheet = ss.insertSheet(tabName); }
  });

  const menuSheet = ss.getSheetByName(CONFIG.SHEET_NAMES.MENU);
  if (menuSheet.getLastRow() === 0 || !menuSheet.getRange(1, 1).getValue()) {
    menuSheet.getRange(1, 1, 1, CONFIG.COLUMN_HEADERS.length)
      .setValues([CONFIG.COLUMN_HEADERS])
      .setFontWeight('bold')
      .setBackground('#0f172a')
      .setFontColor('#ffffff');
    menuSheet.autoResizeColumns(1, CONFIG.COLUMN_HEADERS.length);
  }

  const reportsSheet = ss.getSheetByName(CONFIG.SHEET_NAMES.REPORTS);
  if (reportsSheet.getLastRow() === 0) {
    reportsSheet.getRange(1, 1, 1, 9)
      .setValues([['date','gross_sales','order_count','average_order_value','cash_sales','upi_sales','card_sales','top_item','bottom_item']])
      .setFontWeight('bold')
      .setBackground('#0f172a')
      .setFontColor('#ffffff');
  }

  const forecastSheet = ss.getSheetByName(CONFIG.SHEET_NAMES.FORECAST);
  if (forecastSheet.getLastRow() === 0) {
    forecastSheet.getRange(1, 1, 1, 4)
      .setValues([['item_name','predicted_qty_today','peak_qty_4wk','updated_at']])
      .setFontWeight('bold')
      .setBackground('#0f172a')
      .setFontColor('#ffffff');
  }

  SpreadsheetApp.getUi().alert('Sheet configured! Tabs: Live_Menu, Daily_Reports, Prep_Forecast');
}

// ============================================================================
// Inbound: Sheet → DB (Menu Sync)
// ============================================================================

function onMenuEdit(e) {
  try {
    const sheet = e.source.getActiveSheet();
    if (sheet.getName() !== CONFIG.SHEET_NAMES.MENU) return;
    if (e.range.getRow() < 2) return;

    const cache = CacheService.getDocumentCache();
    const cacheKey = 'menu_sync_debounce';
    const lastEdit = cache.get(cacheKey);
    const now = new Date().getTime();

    if (lastEdit && now - parseInt(lastEdit) < 5000) return;
    cache.put(cacheKey, now, 10);

    setTimeout(() => { publishMenu(); }, 6000);
  } catch (err) {
    console.error('onMenuEdit error:', err);
  }
}

function publishMenu() {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName(CONFIG.SHEET_NAMES.MENU);
    if (!sheet) throw new Error('Live_Menu sheet not found. Run "Configure Sheet".');

    const data = sheet.getDataRange().getValues();
    if (data.length < 2) { SpreadsheetApp.getUi().alert('No menu items found.'); return; }

    const headers = data[0];
    const rows = data.slice(1);
    const items = [];

    rows.forEach((row, index) => {
      if (!row[0] && !row[2]) return;
      items.push({
        sheet_item_id: String(row[0] || `ITEM_${index + 2}`),
        category: String(row[1] || 'Uncategorized'),
        item_name: String(row[2] || 'Untitled Item'),
        description: String(row[3] || ''),
        price: parseFloat(row[4]) || 0,
        dietary_tag: String(row[5] || 'VEG').toUpperCase(),
        prep_station: String(row[6] || 'KITCHEN'),
        is_available: row[7] !== false && row[7] !== 'FALSE' && row[7] !== '0',
        sort_order: parseInt(row[8]) || 0,
      });
    });

    const apiBase = PropertiesService.getScriptProperties().getProperty('API_BASE_URL');
    const webhookSecret = PropertiesService.getScriptProperties().getProperty('WEBHOOK_SECRET');
    const restaurantId = PropertiesService.getScriptProperties().getProperty('RESTAURANT_ID');

    if (!apiBase || !webhookSecret || !restaurantId) {
      throw new Error('Missing Script Properties: API_BASE_URL, WEBHOOK_SECRET, RESTAURANT_ID');
    }

    const payload = { restaurant_id: restaurantId, items: items, deleted_sheet_item_ids: [] };
    const options = {
      method: 'post', contentType: 'application/json',
      payload: JSON.stringify(payload),
      headers: { 'X-Webhook-Secret': webhookSecret },
      muteHttpExceptions: true,
    };

    const response = UrlFetchApp.fetch(`${apiBase}/api/webhooks/sync-menu`, options);
    const responseCode = response.getResponseCode();
    const responseBody = JSON.parse(response.getContentText());

    if (responseCode === 200) {
      SpreadsheetApp.getUi().alert(`Menu synced! ${responseBody.upserted} items upserted.`);
    } else {
      throw new Error(`Sync failed (${responseCode}): ${responseBody.error || response.getContentText()}`);
    }
  } catch (err) {
    console.error('publishMenu error:', err);
    SpreadsheetApp.getUi().alert('Menu sync failed: ' + err.message);
  }
}

// ============================================================================
// Outbound: DB → Sheet (Daily Reports)
// ============================================================================

function sendDailyReport() {
  try {
    const apiBase = PropertiesService.getScriptProperties().getProperty('API_BASE_URL');
    const webhookSecret = PropertiesService.getScriptProperties().getProperty('WEBHOOK_SECRET');
    const restaurantId = PropertiesService.getScriptProperties().getProperty('RESTAURANT_ID');

    if (!apiBase || !webhookSecret || !restaurantId) {
      throw new Error('Missing Script Properties configuration.');
    }

    const now = new Date();
    const kolkataOffset = 5.5 * 60 * 60 * 1000;
    const kolkataTime = new Date(now.getTime() + kolkataOffset);
    const yesterday = new Date(kolkataTime);
    yesterday.setDate(yesterday.getDate() - 1);
    const dateStr = yesterday.toISOString().split('T')[0];

    const options = {
      method: 'get',
      headers: { 'X-Webhook-Secret': webhookSecret },
      muteHttpExceptions: true,
    };

    const response = UrlFetchApp.fetch(
      `${apiBase}/api/reports/daily?restaurant_id=${restaurantId}&date=${dateStr}`,
      options
    );

    const responseCode = response.getResponseCode();
    if (responseCode === 404) {
      createPlaceholderReport(dateStr);
      return;
    }
    if (responseCode !== 200) throw new Error(`Report fetch failed (${responseCode})`);

    const reportData = JSON.parse(response.getContentText());

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName(CONFIG.SHEET_NAMES.REPORTS);
    if (!sheet) throw new Error('Daily_Reports sheet not found.');

    const row = [
      dateStr,
      reportData.total_sales || 0,
      reportData.order_count || 0,
      reportData.average_order_value || 0,
      reportData.cash_sales || 0,
      reportData.upi_sales || 0,
      reportData.card_sales || 0,
      reportData.top_item || '—',
      reportData.bottom_item || '—',
    ];
    sheet.appendRow(row);
    syncForecast();
  } catch (err) {
    console.error('sendDailyReport error:', err.message);
  }
}

function createPlaceholderReport(dateStr) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName(CONFIG.SHEET_NAMES.REPORTS);
    if (!sheet) return;
    sheet.appendRow([dateStr, 0, 0, 0, 0, 0, 0, '—', '—']);
  } catch (err) {
    console.error('createPlaceholderReport error:', err);
  }
}

function syncForecast() {
  try {
    const apiBase = PropertiesService.getScriptProperties().getProperty('API_BASE_URL');
    const restaurantId = PropertiesService.getScriptProperties().getProperty('RESTAURANT_ID');
    if (!apiBase || !restaurantId) return;

    const options = { method: 'get', muteHttpExceptions: true };
    const response = UrlFetchApp.fetch(`${apiBase}/api/forecast?restaurant_id=${restaurantId}`, options);
    if (response.getResponseCode() !== 200) return;

    const data = JSON.parse(response.getContentText());
    const forecast = data.forecast || [];

    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const sheet = ss.getSheetByName(CONFIG.SHEET_NAMES.FORECAST);
    if (!sheet) return;

    sheet.getRange(2, 1, sheet.getLastRow() - 1, 4).clearContent();
    if (forecast.length > 0) {
      const rows = forecast.map(item => [
        item.item_name, item.predicted_qty_today, item.peak_qty_4wk, new Date().toISOString(),
      ]);
      sheet.getRange(2, 1, rows.length, 4).setValues(rows);
    }
  } catch (err) {
    console.error('syncForecast error:', err);
  }
}

// ============================================================================
// Trigger Setup Helpers (run once manually)
// ============================================================================

/**
 * Run once to install all triggers:
 *   1. onMenuEdit — onEdit (Live_Menu changes → publishMenu after debounce)
 *   2. sendDailyReport — time-based at 2:00 AM daily
 *   3. onOpen — onOpen (creates custom menu)
 */
function setupTriggers() {
  const allTriggers = ScriptApp.getProjectTriggers();
  allTriggers.forEach(t => ScriptApp.deleteTrigger(t));

  ScriptApp.newTrigger('onMenuEdit')
    .forSpreadsheet(SpreadsheetApp.getActive())
    .onEdit()
    .create();

  ScriptApp.newTrigger('sendDailyReport')
    .timeBased()
    .atHour(2)
    .nearMinute(0)
    .everyDays(1)
    .create();

  ScriptApp.newTrigger('onOpen')
    .forSpreadsheet(SpreadsheetApp.getActive())
    .onOpen()
    .create();

  console.log('All triggers installed.');
}

/**
 * Run once to set Script Properties:
 *   API_BASE_URL, WEBHOOK_SECRET, RESTAURANT_ID
 */
function setProperties() {
  PropertiesService.getScriptProperties().setProperties({
    API_BASE_URL: 'https://your-api.vercel.app',
    WEBHOOK_SECRET: 'your-secret-key',
    RESTAURANT_ID: 'your-restaurant-uuid',
  });
  console.log('Properties set. Update with real values.');
}

// ============================================================================
// End of Code.gs
// ============================================================================