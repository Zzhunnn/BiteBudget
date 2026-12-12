// js/charts.js — Chart.js 消費與營養趨勢視覺化模組

let trendChartInstance = null;
let categoryChartInstance = null;

// 產生過去 N 天的本地日期 Key（YYYY-MM-DD），避免 UTC 跨日時差
function getPastDateKeys(days) {
  const keys = [];
  const now = new Date();
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i);
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    keys.push(`${y}-${m}-${day}`);
  }
  return keys;
}

// 根據內建資料庫與關鍵字自動將外食歸類（支援 Gemini AI 解析出的任意餐點）
function inferCategory(itemName, foodDatabase) {
  const name = String(itemName || '').trim();
  const matched = foodDatabase.find(
    (f) => name === f.name || name.startsWith(f.name) || f.name.includes(name)
  );
  if (matched) return matched.category;

  if (/豆漿|豆奶|蛋白|乳清|優格|牛奶|咖啡|奶茶|拿鐵|飲料|綠茶|紅茶/.test(name)) {
    return '飲品點心';
  }
  if (/便當|餐盒|烤雞|雞腿|排骨|自助餐|控肉|燒臘|鯖魚|雞排|咖哩|丼|飯/.test(name)) {
    return '便當健康餐';
  }
  if (/麵|水餃|滷味|燙青菜|貢丸|湯|嘴邊肉|鍋貼|米粉|冬粉|滷蛋|小吃/.test(name)) {
    return '麵食小吃';
  }
  if (/茶葉蛋|水煮蛋|雞胸|飯糰|三明治|地瓜|沙拉|超商|7-11|全家/.test(name)) {
    return '超商';
  }
  return '其他外食';
}

export function renderAnalytics({ logsByDate, goals, foodDatabase, rangeDays = 7, isDark = false }) {
  if (typeof window.Chart === 'undefined') return;

  const dateKeys = getPastDateKeys(rangeDays);
  const labels = dateKeys.map((k) => k.slice(5).replace('-', '/')); // 轉成 MM/DD

  const dailySpend = [];
  const dailyProtein = [];
  const dailyCalories = [];
  const spendByCategory = {};

  let totalSpend = 0;
  let totalProtein = 0;
  let totalCalories = 0;
  let activeDays = 0;
  let budgetOkDays = 0;
  let proteinOkDays = 0;

  for (const key of dateKeys) {
    const dayLogs = Array.isArray(logsByDate[key]) ? logsByDate[key] : [];
    const spend = dayLogs.reduce((sum, x) => sum + (Number(x.price) || 0), 0);
    const protein = Math.round(dayLogs.reduce((sum, x) => sum + (Number(x.protein) || 0), 0) * 10) / 10;
    const calories = dayLogs.reduce((sum, x) => sum + (Number(x.calories) || 0), 0);

    dailySpend.push(spend);
    dailyProtein.push(protein);
    dailyCalories.push(calories);

    if (dayLogs.length > 0) {
      activeDays += 1;
      totalSpend += spend;
      totalProtein += protein;
      totalCalories += calories;
      if (spend <= goals.budget) budgetOkDays += 1;
      if (protein >= goals.protein) proteinOkDays += 1;

      for (const item of dayLogs) {
        const cat = inferCategory(item.name, foodDatabase);
        spendByCategory[cat] = (spendByCategory[cat] || 0) + (Number(item.price) || 0);
      }
    }
  }

  // ---------- 1. 更新區間 KPI 卡片 ----------
  const avgSpend = activeDays > 0 ? Math.round(totalSpend / activeDays) : 0;
  const avgProtein = activeDays > 0 ? (totalProtein / activeDays).toFixed(1) : '0';
  const avgCalories = activeDays > 0 ? Math.round(totalCalories / activeDays) : 0;
  const budgetRate = activeDays > 0 ? Math.round((budgetOkDays / activeDays) * 100) : 0;
  const proteinRate = activeDays > 0 ? Math.round((proteinOkDays / activeDays) * 100) : 0;
  const avgCp = totalProtein > 0 ? `$${(totalSpend / totalProtein).toFixed(1)} / g` : '—';

  document.getElementById('kpi-total-spend').textContent = `$${totalSpend.toLocaleString()}`;
  document.getElementById('kpi-active-days').textContent = `近 ${rangeDays} 天共 ${activeDays} 天有紀錄`;
  document.getElementById('kpi-avg-spend').textContent = `$${avgSpend}`;
  document.getElementById('kpi-budget-rate').textContent = `預算控管達標率 ${budgetRate}%`;
  document.getElementById('kpi-protein-rate').textContent = `${proteinRate}%`;
  document.getElementById('kpi-avg-protein').textContent = `日均 ${avgProtein}g（目標 ${goals.protein}g）`;
  document.getElementById('kpi-avg-cp').textContent = avgCp;
  document.getElementById('kpi-avg-calories').textContent = `日均 ${avgCalories} kcal`;

  // ---------- 2. 深淺色模式圖表配色 ----------
  const textColor = isDark ? '#cbd5e1' : '#475569';
  const gridColor = isDark ? 'rgba(148, 163, 184, 0.12)' : 'rgba(15, 23, 42, 0.08)';
  const tooltipBg = isDark ? '#0f172a' : '#1e293b';

  // 餐費柱狀圖顏色：超支顯示紅色，預算內顯示薄荷綠
  const barColors = dailySpend.map((val) =>
    val > goals.budget ? 'rgba(244, 63, 94, 0.78)' : 'rgba(16, 185, 129, 0.78)'
  );
  const barBorderColors = dailySpend.map((val) =>
    val > goals.budget ? 'rgb(244, 63, 94)' : 'rgb(16, 185, 129)'
  );

  // ---------- 3. 繪製雙軸趨勢圖（每日餐費 vs 蛋白質） ----------
  const trendCanvas = document.getElementById('trend-chart');
  if (trendCanvas) {
    if (trendChartInstance) trendChartInstance.destroy();

    trendChartInstance = new window.Chart(trendCanvas, {
      type: 'bar',
      data: {
        labels,
        datasets: [
          {
            type: 'bar',
            label: '每日餐費 ($)',
            data: dailySpend,
            backgroundColor: barColors,
            borderColor: barBorderColors,
            borderWidth: 1,
            borderRadius: 6,
            yAxisID: 'yBudget',
            order: 2,
          },
          {
            type: 'line',
            label: '每日蛋白質 (g)',
            data: dailyProtein,
            borderColor: '#818cf8',
            backgroundColor: 'rgba(129, 140, 248, 0.16)',
            borderWidth: 2.5,
            pointRadius: rangeDays > 14 ? 2.5 : 4,
            pointHoverRadius: 6,
            tension: 0.3,
            yAxisID: 'yProtein',
            order: 1,
          },
        ],
      },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        interaction: { mode: 'index', intersect: false },
        plugins: {
          legend: {
            labels: { color: textColor, boxWidth: 12, font: { size: 11 } },
          },
          tooltip: {
            backgroundColor: tooltipBg,
            padding: 10,
            callbacks: {
              afterBody: (items) => {
                const idx = items[0]?.dataIndex;
                if (idx == null) return '';
                return `熱量攝取：${dailyCalories[idx]} kcal`;
              },
            },
          },
        },
        scales: {
          x: {
            ticks: { color: textColor, font: { size: 11 }, maxTicksLimit: 10 },
            grid: { display: false },
          },
          yBudget: {
            type: 'linear',
            position: 'left',
            beginAtZero: true,
            suggestedMax: Math.max(goals.budget * 1.15, ...dailySpend, 100),
            ticks: {
              color: textColor,
              font: { size: 11 },
              callback: (v) => `$${v}`,
            },
            grid: { color: gridColor },
          },
          yProtein: {
            type: 'linear',
            position: 'right',
            beginAtZero: true,
            suggestedMax: Math.max(goals.protein * 1.2, ...dailyProtein, 50),
            ticks: {
              color: '#818cf8',
              font: { size: 11 },
              callback: (v) => `${v}g`,
            },
            grid: { drawOnChartArea: false },
          },
        },
      },
    });
  }

  // ---------- 4. 繪製外食支出分類環圈圖 ----------
  const catCanvas = document.getElementById('category-chart');
  const emptyMsg = document.getElementById('category-empty-msg');
  if (!catCanvas) return;

  if (categoryChartInstance) {
    categoryChartInstance.destroy();
    categoryChartInstance = null;
  }

  const catEntries = Object.entries(spendByCategory)
    .filter(([, amount]) => amount > 0)
    .sort((a, b) => b[1] - a[1]);

  if (catEntries.length === 0) {
    catCanvas.classList.add('hidden');
    emptyMsg?.classList.remove('hidden');
    return;
  }

  catCanvas.classList.remove('hidden');
  emptyMsg?.classList.add('hidden');

  const palette = ['#10b981', '#6366f1', '#f59e0b', '#0ea5e9', '#ec4899'];

  categoryChartInstance = new window.Chart(catCanvas, {
    type: 'doughnut',
    data: {
      labels: catEntries.map(([cat]) => cat),
      datasets: [
        {
          data: catEntries.map(([, amount]) => amount),
          backgroundColor: catEntries.map((_, i) => palette[i % palette.length]),
          borderColor: isDark ? '#0f172a' : '#ffffff',
          borderWidth: 2,
          hoverOffset: 6,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: '62%',
      plugins: {
        legend: {
          position: 'bottom',
          labels: { color: textColor, boxWidth: 12, padding: 12, font: { size: 11 } },
        },
        tooltip: {
          backgroundColor: tooltipBg,
          padding: 10,
          callbacks: {
            label: (ctx) => {
              const value = ctx.raw || 0;
              const pct = totalSpend > 0 ? Math.round((value / totalSpend) * 100) : 0;
              return ` ${ctx.label}：$${value} (${pct}%)`;
            },
          },
        },
      },
    },
  });
}