import { getRuleRecommendations } from './recommender.js';
import { renderAnalytics } from './charts.js';
import {
  isFirebaseConfigured,
  initAuthListener,
  loginWithGoogle,
  logoutUser,
  loadUserCloudData,
  saveUserGoalsCloud,
  saveDayLogsCloud,
} from './firebase.js';

const STORAGE_KEYS = {
  THEME: 'bitebudget_theme',
  GOALS: 'bitebudget_goals',
  LOGS: 'bitebudget_logs_by_date',
  SIDEBAR: 'bitebudget_sidebar_collapsed',
};

const DEFAULT_GOALS = {
  budget: 300,
  protein: 100,
  calories: 2000,
};

// 全域狀態
let foodDatabase = [];
let currentUser = null;
let goals = loadJSON(STORAGE_KEYS.GOALS, DEFAULT_GOALS);
let logsByDate = loadJSON(STORAGE_KEYS.LOGS, {});
let activeCategory = '全部';
let searchQuery = '';
let sortMode = 'default';
let currentRecommendations = [];
let analyticsRange = 7;
let activePage = 'radar';

function getTodayKey() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function loadJSON(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : structuredClone(fallback);
  } catch {
    return structuredClone(fallback);
  }
}

function saveJSON(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function escapeHTML(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function getTodayLogs() {
  const key = getTodayKey();
  if (!logsByDate[key]) logsByDate[key] = [];
  return logsByDate[key];
}

function getCostPerProtein(price, protein) {
  if (!protein || protein <= 0) return Infinity;
  return price / protein;
}

function formatCostPerProtein(price, protein) {
  const cp = getCostPerProtein(price, protein);
  if (!Number.isFinite(cp)) return '無蛋白參考';
  return `$${cp.toFixed(1)}/g蛋白`;
}

// ---------- 側邊欄收合（桌機迷你窄條 + 手機抽屜） ----------
function setDesktopSidebarCollapsed(collapsed) {
  const sidebar = document.getElementById('sidebar');
  if (!sidebar) return;
  sidebar.classList.toggle('is-collapsed', collapsed);
  localStorage.setItem(STORAGE_KEYS.SIDEBAR, collapsed ? 'true' : 'false');

  if (activePage === 'records') {
    setTimeout(() => updateCharts(), 220);
  }
}

function toggleDesktopSidebar() {
  const sidebar = document.getElementById('sidebar');
  if (!sidebar) return;
  const nextState = !sidebar.classList.contains('is-collapsed');
  setDesktopSidebarCollapsed(nextState);
}

function openMobileMenu() {
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  sidebar?.classList.remove('-translate-x-full');
  sidebar?.classList.add('translate-x-0');
  backdrop?.classList.remove('hidden');
  document.body.classList.add('overflow-hidden');
}

function closeMobileMenu() {
  const sidebar = document.getElementById('sidebar');
  const backdrop = document.getElementById('sidebar-backdrop');
  sidebar?.classList.add('-translate-x-full');
  sidebar?.classList.remove('translate-x-0');
  backdrop?.classList.add('hidden');
  document.body.classList.remove('overflow-hidden');
}

// ---------- 同步狀態標籤 ----------
function setSyncStatus(mode, text) {
  const el = document.getElementById('sync-status');
  if (!el) return;
  const styles = {
    local: 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400',
    syncing: 'bg-indigo-100 dark:bg-indigo-950 text-indigo-600 dark:text-indigo-300',
    synced: 'bg-emerald-100 dark:bg-emerald-950 text-emerald-700 dark:text-emerald-300',
    error: 'bg-rose-100 dark:bg-rose-950 text-rose-600 dark:text-rose-300',
  };
  el.className = `w-full inline-flex items-center justify-center text-xs font-medium px-2.5 py-1.5 rounded-lg ${styles[mode] || styles.local}`;
  el.textContent = text;
}

// ---------- Firebase 雲端存取與訪客資料合併 ----------
function updateAuthUI(user) {
  const loginBtn = document.getElementById('auth-login-btn');
  const userArea = document.getElementById('auth-user-area');
  const avatarEl = document.getElementById('user-avatar');
  const nameEl = document.getElementById('user-name');

  if (user) {
    loginBtn.classList.add('hidden');
    loginBtn.classList.remove('flex');
    userArea.classList.remove('hidden');
    userArea.classList.add('flex');
    const displayName = user.displayName || user.email || '會員';
    avatarEl.src =
      user.photoURL ||
      `https://ui-avatars.com/api/?name=${encodeURIComponent(displayName)}&background=10b981&color=fff`;
    nameEl.textContent = displayName;
    userArea.title = `${displayName}（收合狀態下點擊可展開）`;
  } else {
    loginBtn.classList.remove('hidden');
    loginBtn.classList.add('flex');
    userArea.classList.add('hidden');
    userArea.classList.remove('flex');
  }
}

async function syncDayLogs(dateKey) {
  if (!currentUser) {
    saveJSON(STORAGE_KEYS.LOGS, logsByDate);
    setSyncStatus('local', '本機暫存');
    return;
  }

  setSyncStatus('syncing', '雲端同步中...');
  try {
    await saveDayLogsCloud(currentUser.uid, dateKey, logsByDate[dateKey] || []);
    setSyncStatus('synced', '☁️ 雲端已同步');
  } catch (err) {
    console.error('Firestore 寫入紀錄失敗：', err);
    setSyncStatus('error', '同步失敗');
    showToast('雲端同步失敗，請檢查網路或 Firestore 權限規則', 'error');
  }
}

async function syncGoals() {
  if (!currentUser) {
    saveJSON(STORAGE_KEYS.GOALS, goals);
    setSyncStatus('local', '本機暫存');
    return;
  }

  setSyncStatus('syncing', '雲端同步中...');
  try {
    await saveUserGoalsCloud(currentUser.uid, currentUser, goals);
    setSyncStatus('synced', '☁️ 雲端已同步');
  } catch (err) {
    console.error('Firestore 寫入目標失敗：', err);
    setSyncStatus('error', '同步失敗');
    showToast('目標同步失敗，請稍後再試', 'error');
  }
}

async function handleAuthStateChange(user) {
  currentUser = user;
  updateAuthUI(user);

  if (!user) {
    goals = loadJSON(STORAGE_KEYS.GOALS, DEFAULT_GOALS);
    logsByDate = loadJSON(STORAGE_KEYS.LOGS, {});
    setSyncStatus('local', '本機暫存');
    renderAll();
    return;
  }

  setSyncStatus('syncing', '載入雲端資料...');
  try {
    const cloudData = await loadUserCloudData(user.uid);
    const guestLogs = loadJSON(STORAGE_KEYS.LOGS, {});
    const guestGoals = loadJSON(STORAGE_KEYS.GOALS, null);

    // 1. 目標同步：雲端有就用雲端，雲端空就把訪客目標寫上去
    if (cloudData?.goals) {
      goals = { ...DEFAULT_GOALS, ...cloudData.goals };
    } else {
      goals = guestGoals ? { ...DEFAULT_GOALS, ...guestGoals } : structuredClone(DEFAULT_GOALS);
      await saveUserGoalsCloud(user.uid, user, goals);
    }

    // 2. 紀錄同步：將訪客期間新增的紀錄合併進雲端，完成後清空訪客暫存避免未來重複復活
    const mergedLogs = { ...(cloudData?.logsByDate || {}) };
    const datesToUpload = [];

    for (const [dateKey, items] of Object.entries(guestLogs)) {
      if (!Array.isArray(items) || items.length === 0) continue;
      const existing = mergedLogs[dateKey] || [];
      const existingIds = new Set(existing.map((x) => x.id));
      const newItems = items.filter((x) => !existingIds.has(x.id));
      if (newItems.length > 0) {
        mergedLogs[dateKey] = [...newItems, ...existing];
        datesToUpload.push(dateKey);
      }
    }

    for (const dateKey of datesToUpload) {
      await saveDayLogsCloud(user.uid, dateKey, mergedLogs[dateKey]);
    }
    if (Object.keys(guestLogs).length > 0) {
      localStorage.removeItem(STORAGE_KEYS.LOGS);
    }

    logsByDate = mergedLogs;
    setSyncStatus('synced', '☁️ 雲端已同步');
    renderAll();

    if (datesToUpload.length > 0) {
      showToast('已登入並將本機紀錄合併至雲端');
    }
  } catch (err) {
    console.error('載入雲端資料失敗：', err);
    setSyncStatus('error', '雲端連線異常');
    showToast('無法讀取 Firestore 資料，請確認安全規則是否已發佈', 'error');
  }
}

async function handleLoginClick() {
  if (!isFirebaseConfigured()) {
    showToast('請先在 js/firebase.js 填入 Firebase 設定值', 'warn');
    return;
  }

  const btn = document.getElementById('auth-login-btn');
  btn.disabled = true;
  try {
    const user = await loginWithGoogle();
    closeMobileMenu();
    showToast(`歡迎回來，${user.displayName || '會員'}！`);
  } catch (err) {
    console.error('Google 登入失敗：', err);
    if (err.code === 'auth/unauthorized-domain') {
      showToast('此網域尚未加入 Firebase 授權網域白名單', 'error');
    } else if (err.code !== 'auth/popup-closed-by-user') {
      showToast(`登入失敗：${err.code || err.message}`, 'error');
    }
  } finally {
    btn.disabled = false;
  }
}

async function handleLogoutClick() {
  try {
    await logoutUser();
    closeMobileMenu();
    showToast('已登出，切換回本機暫存模式', 'warn');
  } catch (err) {
    console.error('登出失敗：', err);
  }
}

// ---------- 分頁切換與圖表更新 ----------
function switchPage(pageName) {
  activePage = pageName;
  const radarEl = document.getElementById('page-radar');
  const recordsEl = document.getElementById('page-records');

  radarEl?.classList.toggle('hidden', pageName !== 'radar');
  recordsEl?.classList.toggle('hidden', pageName !== 'records');

  document.querySelectorAll('.nav-page-btn').forEach((btn) => {
    const isActive = btn.dataset.page === pageName;
    btn.className = isActive
      ? 'nav-page-btn w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-semibold transition bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200/70 dark:border-emerald-800/70'
      : 'nav-page-btn w-full flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800/80 border border-transparent';
  });

  closeMobileMenu();
  window.scrollTo({ top: 0, behavior: 'smooth' });

  // 切到「紀錄與報表」時，等畫面顯示後立即重繪 Chart.js 確保寬高正確
  if (pageName === 'records') {
    requestAnimationFrame(() => updateCharts());
  }
}

function updateCharts() {
  if (activePage !== 'records') return;
  const isDark = document.documentElement.classList.contains('dark');
  renderAnalytics({
    logsByDate,
    goals,
    foodDatabase,
    rangeDays: analyticsRange,
    isDark,
  });
}

function applySafariChromeTheme(isDark, forceRepaint = false) {
  const topColor = isDark ? '#1e1f20' : '#ffffff';
  const pageBg = isDark ? '#000000' : '#fafafa';

  // 1. 同步設定 html / body 實色背景與 color-scheme
  document.documentElement.style.backgroundColor = pageBg;
  document.documentElement.style.colorScheme = isDark ? 'dark' : 'light';
  document.body.style.backgroundColor = pageBg;

  // 2. 移除並重新插入 theme-color（相容舊版 iOS Safari 與主畫面 PWA）
  document.querySelectorAll('meta[name="theme-color"]').forEach((el) => el.remove());
  const meta = document.createElement('meta');
  meta.id = 'theme-color-meta';
  meta.name = 'theme-color';
  meta.content = topColor;
  document.head.appendChild(meta);

  // 3. 切換主題時強制讓手機版頂欄掉出再重建渲染層，觸發 iOS 26 Safari 重新取樣
  if (forceRepaint) {
    const header = document.getElementById('mobile-header');
    if (header && window.innerWidth < 768) {
      header.style.display = 'none';
      void header.offsetHeight; // 強制瀏覽器立刻 reflow
      requestAnimationFrame(() => {
        header.style.display = '';
      });
    }
  }
}

function syncThemeIcons(forceRepaint = false) {
  const isDark = document.documentElement.classList.contains('dark');
  document.getElementById('icon-sun').classList.toggle('hidden', !isDark);
  document.getElementById('icon-moon').classList.toggle('hidden', isDark);
  applySafariChromeTheme(isDark, forceRepaint);
}

function toggleTheme() {
  const isDark = document.documentElement.classList.toggle('dark');
  localStorage.setItem(STORAGE_KEYS.THEME, isDark ? 'dark' : 'light');
  if (window.innerWidth < 768) {
    closeMobileMenu();
  }
  syncThemeIcons(true);
  updateCharts();
}

// ---------- Toast 提示 ----------
function showToast(message, type = 'success') {
  const container = document.getElementById('toast-container');
  const el = document.createElement('div');
  const colorClass =
    type === 'error'
      ? 'bg-rose-600 text-white'
      : type === 'warn'
        ? 'bg-amber-500 text-white'
        : 'bg-slate-900 dark:bg-emerald-600 text-white';

  el.className = `toast-item px-4 py-2.5 rounded-xl text-xs sm:text-sm font-medium shadow-lg ${colorClass}`;
  el.textContent = message;
  container.appendChild(el);

  setTimeout(() => {
    el.remove();
  }, 2600);
}

// ---------- 新增與刪除餐點紀錄 ----------
function addMealsBatch(items) {
  if (!Array.isArray(items) || items.length === 0) return;
  const todayKey = getTodayKey();
  if (!logsByDate[todayKey]) logsByDate[todayKey] = [];

  const timeStr = new Date().toLocaleTimeString('zh-TW', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });

  // 反向插入讓第一筆顯示在最上方，同時只寫入雲端一次
  [...items].reverse().forEach((item) => {
    logsByDate[todayKey].unshift({
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name: String(item.name || '未命名餐點').trim(),
      price: Math.max(0, Number(item.price) || 0),
      calories: Math.max(0, Number(item.calories) || 0),
      protein: Math.max(0, Math.round((Number(item.protein) || 0) * 10) / 10),
      source: item.source || '內建清單',
      time: timeStr,
    });
  });

  renderAll();
  syncDayLogs(todayKey);
  showToast(items.length === 1 ? `已加入：${items[0].name}` : `已加入 ${items.length} 筆餐點紀錄`);
}

function addMeal(meal) {
  addMealsBatch([meal]);
}

function deleteMeal(id) {
  const todayKey = getTodayKey();
  logsByDate[todayKey] = getTodayLogs().filter((item) => item.id !== id);
  renderAll();
  syncDayLogs(todayKey);
  showToast('已刪除該筆紀錄', 'warn');
}

function clearTodayLogs() {
  const logs = getTodayLogs();
  if (logs.length === 0) return;
  if (!confirm('確定要清空今日所有飲食紀錄嗎？')) return;

  const todayKey = getTodayKey();
  logsByDate[todayKey] = [];
  renderAll();
  syncDayLogs(todayKey);
  showToast('已清空今日紀錄', 'warn');
}

// ---------- 儀表板計算與紅黃綠燈渲染 ----------
function setBadgeStyle(el, text, level) {
  el.textContent = text;
  const styles = {
    green: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300',
    yellow: 'bg-amber-100 text-amber-700 dark:bg-amber-950 dark:text-amber-300',
    red: 'bg-rose-100 text-rose-700 dark:bg-rose-950 dark:text-rose-300',
    blue: 'bg-sky-100 text-sky-700 dark:bg-sky-950 dark:text-sky-300',
  };
  el.className = `status-badge ${styles[level]}`;
}

function getSummaryStats() {
  const logs = getTodayLogs();
  const usedBudget = logs.reduce((sum, x) => sum + x.price, 0);
  const usedCalories = logs.reduce((sum, x) => sum + x.calories, 0);
  const usedProtein = Math.round(logs.reduce((sum, x) => sum + x.protein, 0) * 10) / 10;

  return {
    usedBudget,
    usedCalories,
    usedProtein,
    remainingBudget: goals.budget - usedBudget,
    proteinGap: Math.max(0, Math.round((goals.protein - usedProtein) * 10) / 10),
    caloriesGap: goals.calories - usedCalories,
  };
}

function renderDashboard() {
  const stats = getSummaryStats();

  const cpBadge = document.getElementById('radar-cp-badge');
  if (cpBadge) {
    if (stats.usedProtein > 0) {
      const avgCp = (stats.usedBudget / stats.usedProtein).toFixed(1);
      cpBadge.textContent = `今日平均蛋白成本：$${avgCp} / g`;
    } else {
      cpBadge.textContent = '今日蛋白成本：尚無紀錄';
    }
  }

  const budgetPct = Math.min((stats.usedBudget / Math.max(goals.budget, 1)) * 100, 100);
  document.getElementById('budget-used').textContent = `$${stats.usedBudget}`;
  document.getElementById('budget-goal').textContent = goals.budget;
  document.getElementById('budget-remaining').textContent =
    stats.remainingBudget >= 0
      ? `今日剩餘 $${stats.remainingBudget}`
      : `已超支 $${Math.abs(stats.remainingBudget)}`;

  const budgetBar = document.getElementById('budget-bar');
  const budgetBadge = document.getElementById('budget-badge');
  budgetBar.style.width = `${budgetPct}%`;

  if (stats.usedBudget > goals.budget) {
    budgetBar.className = 'progress-fill bg-rose-500';
    setBadgeStyle(budgetBadge, '預算超支', 'red');
  } else if (budgetPct >= 80) {
    budgetBar.className = 'progress-fill bg-amber-500';
    setBadgeStyle(budgetBadge, '接近上限', 'yellow');
  } else {
    budgetBar.className = 'progress-fill bg-emerald-500';
    setBadgeStyle(budgetBadge, '控管良好', 'green');
  }

  const proteinPct = Math.min((stats.usedProtein / Math.max(goals.protein, 1)) * 100, 100);
  document.getElementById('protein-used').textContent = `${stats.usedProtein}g`;
  document.getElementById('protein-goal').textContent = goals.protein;
  document.getElementById('protein-gap').textContent =
    stats.proteinGap > 0 ? `距離目標尚缺 ${stats.proteinGap}g` : '太棒了！今日蛋白質已達標';

  const proteinBar = document.getElementById('protein-bar');
  const proteinBadge = document.getElementById('protein-badge');
  proteinBar.style.width = `${proteinPct}%`;

  if (proteinPct >= 80) {
    proteinBar.className = 'progress-fill bg-emerald-500';
    setBadgeStyle(proteinBadge, proteinPct >= 100 ? '已達標' : '接近達標', 'green');
  } else if (proteinPct >= 40) {
    proteinBar.className = 'progress-fill bg-amber-500';
    setBadgeStyle(proteinBadge, '持續補充', 'yellow');
  } else {
    proteinBar.className = 'progress-fill bg-rose-500';
    setBadgeStyle(proteinBadge, '嚴重不足', 'red');
  }

  const calPct = Math.min((stats.usedCalories / Math.max(goals.calories, 1)) * 100, 100);
  document.getElementById('calories-used').textContent = stats.usedCalories;
  document.getElementById('calories-goal').textContent = goals.calories;
  document.getElementById('calories-gap').textContent =
    stats.caloriesGap >= 0
      ? `尚可攝取 ${stats.caloriesGap} kcal`
      : `已超出目標 ${Math.abs(stats.caloriesGap)} kcal`;

  const calBar = document.getElementById('calories-bar');
  const calBadge = document.getElementById('calories-badge');
  calBar.style.width = `${calPct}%`;

  if (stats.usedCalories > goals.calories * 1.1) {
    calBar.className = 'progress-fill bg-rose-500';
    setBadgeStyle(calBadge, '熱量超標', 'red');
  } else if (calPct >= 85) {
    calBar.className = 'progress-fill bg-amber-500';
    setBadgeStyle(calBadge, '接近上限', 'yellow');
  } else {
    calBar.className = 'progress-fill bg-sky-500';
    setBadgeStyle(calBadge, '範圍內', 'blue');
  }

  const statusEl = document.getElementById('radar-status-text');
  if (stats.remainingBudget < 0) {
    statusEl.textContent = '⚠️ 今日餐費已超支，建議停止額外消費。';
  } else if (stats.proteinGap > 0) {
    statusEl.textContent = `剩餘 $${stats.remainingBudget}，還缺 ${stats.proteinGap}g 蛋白質，可參考下方高 CP 值搭配。`;
  } else {
    statusEl.textContent = `✅ 蛋白質已達標且預算尚餘 $${stats.remainingBudget}，今天吃得又省又穩！`;
  }
}

// ---------- 剩餘額度推薦渲染 ----------
function setRecommendNotice(message = '') {
  const noteEl = document.getElementById('recommend-engine-note');
  if (!noteEl) return;
  if (message) {
    noteEl.textContent = message;
    noteEl.classList.remove('hidden');
  } else {
    noteEl.textContent = '';
    noteEl.classList.add('hidden');
  }
}

function renderRecommendationCards(summary, items, errorNotice = '') {
  currentRecommendations = items;
  document.getElementById('recommend-summary').textContent = summary;
  setRecommendNotice(errorNotice);

  const listEl = document.getElementById('recommend-list');
  if (!items || items.length === 0) {
    listEl.innerHTML = `<div class="p-3 rounded-xl bg-slate-50 dark:bg-slate-950 text-xs text-slate-500 dark:text-slate-400 text-center">暫無可推薦的組合</div>`;
    return;
  }

  listEl.innerHTML = items
    .map((rec, idx) => {
      const cpText = formatCostPerProtein(rec.totalPrice, rec.totalProtein);
      return `
      <div class="p-3 rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/60 flex items-center justify-between gap-3">
        <div class="min-w-0">
          <div class="flex items-center gap-1.5 flex-wrap">
            <span class="text-sm font-bold truncate">${escapeHTML(rec.title)}</span>
            ${
              rec.whereToBuy
                ? `<span class="text-[10px] px-1.5 py-0.5 rounded bg-indigo-100 dark:bg-indigo-950 text-indigo-600 dark:text-indigo-300 shrink-0">${escapeHTML(rec.whereToBuy)}</span>`
                : ''
            }
          </div>
          <div class="text-xs text-slate-500 dark:text-slate-400 mt-0.5 flex flex-wrap items-center gap-x-1.5">
            <span class="font-semibold text-emerald-600 dark:text-emerald-400">$${rec.totalPrice}</span>
            <span>· ${rec.totalProtein}g 蛋白</span>
            <span>· ${rec.totalCalories} kcal</span>
            <span class="text-[11px] font-medium text-amber-600 dark:text-amber-400">(${cpText})</span>
          </div>
          <div class="text-[11px] text-slate-400 mt-0.5">${escapeHTML(rec.reason)}</div>
        </div>
        <button data-rec-index="${idx}" type="button"
          class="add-rec-btn shrink-0 px-3 py-1.5 text-xs font-medium rounded-lg bg-emerald-500 hover:bg-emerald-600 text-white transition">
          一鍵加入
        </button>
      </div>
    `;
    })
    .join('');
}

function renderRuleRecommendations(errorNotice = '') {
  const stats = getSummaryStats();
  const result = getRuleRecommendations(foodDatabase, stats);
  renderRecommendationCards(result.message, result.items, errorNotice);
}

async function handleAIRecommend() {
  const btn = document.getElementById('ai-recommend-btn');
  const stats = getSummaryStats();

  if (stats.remainingBudget <= 0) {
    renderRuleRecommendations();
    showToast('今日預算已用完，無須再推薦消費', 'warn');
    return;
  }

  const originalText = btn.textContent;
  btn.disabled = true;
  btn.textContent = 'AI 思考中...';

  try {
    const res = await fetch('/api/recommend-meal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        remainingBudget: stats.remainingBudget,
        proteinGap: stats.proteinGap,
        caloriesGap: stats.caloriesGap,
        eatenToday: getTodayLogs().map((l) => l.name),
      }),
    });

    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    if (!Array.isArray(data.recommendations) || data.recommendations.length === 0) {
      throw new Error('AI 未回傳推薦清單');
    }

    renderRecommendationCards(data.summary, data.recommendations, '');
    showToast('AI 高 CP 值推薦已更新');
  } catch (err) {
    console.warn('AI 推薦失敗，自動降級為規則引擎：', err);
    renderRuleRecommendations('⚠️ AI 推薦暫時無法連線，已自動切換為離線規則推薦');
    showToast('AI 暫時無法連線，已自動切換規則推薦', 'warn');
  } finally {
    btn.disabled = false;
    btn.textContent = originalText;
  }
}

// ---------- 台灣外食快速點選 ----------
function renderCategoryTabs() {
  const categories = ['全部', ...new Set(foodDatabase.map((f) => f.category))];
  const tabsEl = document.getElementById('category-tabs');

  tabsEl.innerHTML = categories
    .map((cat) => {
      const isActive = cat === activeCategory;
      const cls = isActive
        ? 'bg-emerald-500 text-white border-emerald-500'
        : 'bg-transparent text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:bg-slate-100 dark:hover:bg-slate-800';
      return `<button data-category="${escapeHTML(cat)}" type="button" class="cat-tab px-3 py-1 text-xs font-medium rounded-full border transition ${cls}">${escapeHTML(cat)}</button>`;
    })
    .join('');
}

function renderFoodGrid() {
  const q = searchQuery.trim().toLowerCase();
  const filtered = foodDatabase.filter((f) => {
    const matchCat = activeCategory === '全部' || f.category === activeCategory;
    const matchText =
      !q ||
      f.name.toLowerCase().includes(q) ||
      f.category.toLowerCase().includes(q) ||
      f.tags.some((t) => t.toLowerCase().includes(q));
    return matchCat && matchText;
  });

  const sorted = [...filtered];
  if (sortMode === 'cp') {
    sorted.sort((a, b) => getCostPerProtein(a.price, a.protein) - getCostPerProtein(b.price, b.protein));
  } else if (sortMode === 'price-asc') {
    sorted.sort((a, b) => a.price - b.price);
  } else if (sortMode === 'protein-desc') {
    sorted.sort((a, b) => b.protein - a.protein);
  }

  const gridEl = document.getElementById('food-grid');
  if (sorted.length === 0) {
    gridEl.innerHTML = `<p class="col-span-full text-center text-sm text-slate-400 py-6">找不到符合「${escapeHTML(searchQuery)}」的外食項目，可用上方 AI 解析或手動自訂新增。</p>`;
    return;
  }

  gridEl.innerHTML = sorted
    .map((f) => {
      const cp = getCostPerProtein(f.price, f.protein);
      const isCpKing = cp <= 2.5;
      const cpLabel = formatCostPerProtein(f.price, f.protein);

      return `
      <div class="p-3 rounded-xl border border-slate-200 dark:border-slate-800 hover:border-emerald-400 dark:hover:border-emerald-500 transition flex flex-col justify-between gap-2.5 bg-slate-50/50 dark:bg-slate-950/40">
        <div>
          <div class="flex items-start justify-between gap-2">
            <h3 class="text-sm font-bold leading-snug">${escapeHTML(f.name)}</h3>
            <span class="text-sm font-bold text-emerald-600 dark:text-emerald-400 shrink-0">$${f.price}</span>
          </div>
          <div class="text-xs text-slate-500 dark:text-slate-400 mt-1">
            蛋白 <strong class="text-slate-700 dark:text-slate-200">${f.protein}g</strong> · ${f.calories} kcal
          </div>
          <div class="flex flex-wrap items-center gap-1.5 mt-1.5">
            <span class="text-[11px] font-semibold px-1.5 py-0.5 rounded ${
              isCpKing
                ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                : 'bg-slate-200/70 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
            }">
              ${isCpKing ? '🔥 省錢蛋白王 · ' : ''}${cpLabel}
            </span>
          </div>
          <div class="flex flex-wrap gap-1 mt-2">
            ${f.tags
              .map(
                (t) =>
                  `<span class="text-[10px] px-1.5 py-0.5 rounded bg-slate-200/60 dark:bg-slate-800/80 text-slate-500 dark:text-slate-400">${escapeHTML(t)}</span>`
              )
              .join('')}
          </div>
        </div>
        <button data-food-id="${escapeHTML(f.id)}" type="button"
          class="quick-add-btn w-full py-1.5 text-xs font-medium rounded-lg bg-slate-900 dark:bg-slate-800 hover:bg-emerald-500 dark:hover:bg-emerald-500 text-white transition">
          ＋ 加入今日紀錄
        </button>
      </div>
    `;
    })
    .join('');
}

// ---------- 今日紀錄清單渲染 ----------
function renderTodayLogs() {
  const logs = getTodayLogs();
  document.getElementById('log-count').textContent = `${logs.length} 筆`;
  const listEl = document.getElementById('log-list');

  if (logs.length === 0) {
    listEl.innerHTML = `<p class="py-8 text-center text-sm text-slate-400">今天還沒有飲食紀錄，從上方輸入餐點或點選外食開始記錄吧！</p>`;
    return;
  }

  listEl.innerHTML = logs
    .map(
      (item) => `
      <div class="py-3 flex items-center justify-between gap-3">
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <span class="text-sm font-bold truncate">${escapeHTML(item.name)}</span>
            <span class="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 shrink-0">${escapeHTML(item.source)}</span>
          </div>
          <div class="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
            ${item.time} · 蛋白質 ${item.protein}g · ${item.calories} kcal · ${formatCostPerProtein(item.price, item.protein)}
          </div>
        </div>
        <div class="flex items-center gap-3 shrink-0">
          <span class="text-sm font-bold">$${item.price}</span>
          <button data-delete-id="${escapeHTML(item.id)}" type="button"
            class="delete-log-btn text-xs px-2 py-1 rounded-md text-rose-500 hover:bg-rose-50 dark:hover:bg-rose-950/60 transition">
            刪除
          </button>
        </div>
      </div>
    `
    )
    .join('');
}

// ---------- 離線備援解析器（Fallback） ----------
function parseMealLocally(text) {
  const keywordMap = [
    { keywords: ['茶葉蛋', '水煮蛋'], id: 'cvs-01' },
    { keywords: ['無糖豆漿', '高蛋白豆漿', '豆漿', '豆奶'], id: 'cvs-02' },
    { keywords: ['雞胸', '舒肥雞'], id: 'cvs-03' },
    { keywords: ['御飯糰', '飯糰'], id: 'cvs-04' },
    { keywords: ['三明治'], id: 'cvs-05' },
    { keywords: ['地瓜', '烤地瓜'], id: 'cvs-06' },
    { keywords: ['優格', '希臘優格'], id: 'cvs-07' },
    { keywords: ['義大利麵'], id: 'cvs-08' },
    { keywords: ['健康餐', '雞胸餐盒'], id: 'bento-01' },
    { keywords: ['滷雞腿', '雞腿便當'], id: 'bento-02' },
    { keywords: ['排骨便當', '炸排骨'], id: 'bento-03' },
    { keywords: ['自助餐'], id: 'bento-04' },
    { keywords: ['鯖魚'], id: 'bento-05' },
    { keywords: ['牛肉麵'], id: 'noodle-01' },
    { keywords: ['陽春麵', '乾麵'], id: 'noodle-02' },
    { keywords: ['嘴邊肉'], id: 'noodle-03' },
    { keywords: ['燙青菜', '青菜'], id: 'noodle-04' },
    { keywords: ['滷味', '滷豆腐', '滷蛋'], id: 'noodle-05' },
    { keywords: ['水餃'], id: 'noodle-06' },
    { keywords: ['蛋白飲', '乳清'], id: 'drink-01' },
  ];

  const segments = text.split(/[加跟和與配、,+＋\s]+/).filter(Boolean);
  const matchedItems = [];

  for (const seg of segments) {
    const rule = keywordMap.find((r) => r.keywords.some((k) => seg.includes(k)));
    if (!rule) continue;

    const food = foodDatabase.find((f) => f.id === rule.id);
    if (!food) continue;

    let qty = 1;
    const digitMatch = seg.match(/(\d+)/);
    if (digitMatch) {
      qty = Math.min(Math.max(parseInt(digitMatch[1], 10), 1), 10);
    } else if (/[兩二]/.test(seg)) {
      qty = 2;
    } else if (/三/.test(seg)) {
      qty = 3;
    }

    matchedItems.push({
      name: qty > 1 ? `${food.name} x${qty}` : food.name,
      price: food.price * qty,
      calories: food.calories * qty,
      protein: Math.round(food.protein * qty * 10) / 10,
    });
  }

  return matchedItems;
}

function setAIFeedback(type, message) {
  const feedback = document.getElementById('ai-feedback');
  feedback.classList.remove('hidden');
  const styles = {
    success: 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300 border border-emerald-200 dark:border-emerald-800',
    warn: 'bg-amber-50 dark:bg-amber-950/60 text-amber-700 dark:text-amber-300 border border-amber-200 dark:border-amber-800',
    info: 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 border border-indigo-200 dark:border-indigo-800',
  };
  feedback.className = `text-xs rounded-lg p-2.5 ${styles[type]}`;
  feedback.textContent = message;
}

// ---------- AI 語意解析 ----------
async function handleAIParse(e) {
  e.preventDefault();
  const input = document.getElementById('ai-input');
  const submitBtn = document.getElementById('ai-submit-btn');
  const text = input.value.trim();
  if (!text) return;

  submitBtn.disabled = true;
  submitBtn.textContent = '解析中...';
  setAIFeedback('info', '正在估算餐費與營養成分...');

  try {
    const res = await fetch('/api/parse-meal', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });

    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    if (!Array.isArray(data.items) || data.items.length === 0) {
      setAIFeedback('warn', data.note || '無法辨識此餐點內容，請換個說法或使用手動自訂輸入。');
      return;
    }

    addMealsBatch(data.items.map((item) => ({ ...item, source: 'Gemini AI' })));
    const summaryList = data.items
      .map((i) => `${i.name} ($${i.price} / 蛋白${i.protein}g / ${i.calories}kcal)`)
      .join('、');
    setAIFeedback('success', `✨ 已完成記帳與營養估算（共 ${data.items.length} 筆）：${summaryList}。${data.note || ''}`);
    input.value = '';
  } catch (err) {
    console.warn('Gemini API 解析失敗，啟動離線備援：', err);

    const parsed = parseMealLocally(text);
    if (parsed.length === 0) {
      setAIFeedback(
        'warn',
        'AI 服務暫時無法連線，離線比對亦無符合項目，請先使用下方「手動自訂餐點」。'
      );
      return;
    }

    addMealsBatch(parsed.map((item) => ({ ...item, source: '離線備援' })));
    setAIFeedback(
      'warn',
      `AI 連線異常，已自動降級為離線規則解析並加入 ${parsed.length} 筆：${parsed.map((p) => p.name).join('、')}`
    );
    input.value = '';
  } finally {
    submitBtn.disabled = false;
    submitBtn.textContent = 'AI 解析';
  }
}

// ---------- 目標設定 Modal ----------
function openSettingsModal() {
  closeMobileMenu();
  document.getElementById('input-budget-goal').value = goals.budget;
  document.getElementById('input-protein-goal').value = goals.protein;
  document.getElementById('input-calories-goal').value = goals.calories;
  const modal = document.getElementById('settings-modal');
  modal.classList.remove('hidden');
  modal.classList.add('flex');
}

function closeSettingsModal() {
  const modal = document.getElementById('settings-modal');
  modal.classList.add('hidden');
  modal.classList.remove('flex');
}

function handleSaveSettings(e) {
  e.preventDefault();
  goals = {
    budget: Math.max(50, Number(document.getElementById('input-budget-goal').value) || 300),
    protein: Math.max(20, Number(document.getElementById('input-protein-goal').value) || 100),
    calories: Math.max(800, Number(document.getElementById('input-calories-goal').value) || 2000),
  };
  closeSettingsModal();
  renderAll();
  syncGoals();
  showToast('每日目標已更新');
}

// ---------- 總渲染與初始化 ----------
function renderAll() {
  renderDashboard();
  renderRuleRecommendations();
  renderTodayLogs();
  updateCharts();
}

function bindEvents() {
  // 側邊欄收合與手機抽屜控制
  document.getElementById('sidebar-toggle-btn')?.addEventListener('click', toggleDesktopSidebar);
  document.getElementById('mobile-menu-open-btn')?.addEventListener('click', openMobileMenu);
  document.getElementById('mobile-menu-close-btn')?.addEventListener('click', closeMobileMenu);
  document.getElementById('sidebar-backdrop')?.addEventListener('click', closeMobileMenu);

  // 桌機版收合狀態下點擊使用者頭貼自動展開選單（方便查看名稱與登出）
  document.getElementById('auth-user-area')?.addEventListener('click', (e) => {
    if (e.target.closest('#auth-logout-btn')) return;
    const sidebar = document.getElementById('sidebar');
    if (window.innerWidth >= 768 && sidebar?.classList.contains('is-collapsed')) {
      setDesktopSidebarCollapsed(false);
    }
  });

  // 視窗拉寬回桌機尺寸時自動清除手機抽屜遮罩
  window.addEventListener('resize', () => {
    if (window.innerWidth >= 768) {
      closeMobileMenu();
    }
  });

  document.getElementById('theme-toggle').addEventListener('click', toggleTheme);
  document.getElementById('auth-login-btn').addEventListener('click', handleLoginClick);
  document.getElementById('auth-logout-btn').addEventListener('click', handleLogoutClick);

  document.getElementById('open-settings-btn').addEventListener('click', openSettingsModal);
  document.getElementById('close-settings-btn').addEventListener('click', closeSettingsModal);
  document.getElementById('settings-form').addEventListener('submit', handleSaveSettings);
  document.getElementById('settings-modal').addEventListener('click', (e) => {
    if (e.target.id === 'settings-modal') closeSettingsModal();
  });

  document.getElementById('ai-form').addEventListener('submit', handleAIParse);
  document.getElementById('ai-recommend-btn').addEventListener('click', handleAIRecommend);
  document.getElementById('refresh-recommend-btn').addEventListener('click', () => {
    renderRuleRecommendations();
    showToast('已以規則重算推薦');
  });

  document.getElementById('manual-form').addEventListener('submit', (e) => {
    e.preventDefault();
    addMeal({
      name: document.getElementById('manual-name').value,
      price: document.getElementById('manual-price').value,
      calories: document.getElementById('manual-calories').value,
      protein: document.getElementById('manual-protein').value,
      source: '手動自訂',
    });
    e.target.reset();
  });

  document.getElementById('food-search').addEventListener('input', (e) => {
    searchQuery = e.target.value;
    renderFoodGrid();
  });

  document.getElementById('food-sort').addEventListener('change', (e) => {
    sortMode = e.target.value;
    renderFoodGrid();
  });

  document.getElementById('category-tabs').addEventListener('click', (e) => {
    const btn = e.target.closest('.cat-tab');
    if (!btn) return;
    activeCategory = btn.dataset.category;
    renderCategoryTabs();
    renderFoodGrid();
  });

  document.getElementById('food-grid').addEventListener('click', (e) => {
    const btn = e.target.closest('.quick-add-btn');
    if (!btn) return;
    const food = foodDatabase.find((f) => f.id === btn.dataset.foodId);
    if (food) addMeal({ ...food, source: '內建清單' });
  });

  document.getElementById('recommend-list').addEventListener('click', (e) => {
    const btn = e.target.closest('.add-rec-btn');
    if (!btn) return;
    const rec = currentRecommendations[Number(btn.dataset.recIndex)];
    if (!rec) return;

    if (Array.isArray(rec.foods)) {
      addMealsBatch(rec.foods.map((f) => ({ ...f, source: '規則推薦' })));
    } else {
      addMeal({
        name: rec.title,
        price: rec.totalPrice,
        calories: rec.totalCalories,
        protein: rec.totalProtein,
        source: 'AI 推薦',
      });
    }
  });

  document.getElementById('log-list').addEventListener('click', (e) => {
    const btn = e.target.closest('.delete-log-btn');
    if (!btn) return;
    deleteMeal(btn.dataset.deleteId);
  });

  document.getElementById('clear-logs-btn').addEventListener('click', clearTodayLogs);

  document.querySelectorAll('.range-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      analyticsRange = Number(btn.dataset.range) || 7;
      document.querySelectorAll('.range-btn').forEach((b) => {
        const active = Number(b.dataset.range) === analyticsRange;
        b.className = active
          ? 'range-btn px-3 py-1 text-xs font-medium rounded-md bg-white dark:bg-slate-900 text-emerald-600 dark:text-emerald-400 shadow-xs transition'
          : 'range-btn px-3 py-1 text-xs font-medium rounded-md text-slate-500 dark:text-slate-400 hover:text-slate-800 dark:hover:text-slate-200 transition';
      });
      updateCharts();
    });
  });

  document.querySelectorAll('.nav-page-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      switchPage(btn.dataset.page);
    });
  });

  // 若使用者尚未手動指定主題，則即時跟隨作業系統深淺色切換
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', (e) => {
    if (!localStorage.getItem(STORAGE_KEYS.THEME)) {
      document.documentElement.classList.toggle('dark', e.matches);
      syncThemeIcons(true);
      updateCharts();
    }
  });
}

async function init() {
  syncThemeIcons();
  document.getElementById('current-date').textContent = getTodayKey();

  // 還原桌機版側邊欄上次的收合狀態
  if (localStorage.getItem(STORAGE_KEYS.SIDEBAR) === 'true') {
    document.getElementById('sidebar')?.classList.add('is-collapsed');
  }

  bindEvents();

  try {
    const res = await fetch('./data/foods.json');
    if (!res.ok) throw new Error('無法讀取外食資料');
    foodDatabase = await res.json();
  } catch (err) {
    console.error(err);
    showToast('讀取 data/foods.json 失敗', 'error');
  }

  renderCategoryTabs();
  renderFoodGrid();
  renderAll();

  // 啟動 Firebase 登入狀態監聽
  initAuthListener(handleAuthStateChange);
}

init();