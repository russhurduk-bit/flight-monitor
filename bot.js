const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

const JOBS_FILE = path.join(__dirname, 'jobs.json');
const BOT_TOKEN = process.env.BOT_TOKEN || '';
const CHANNEL_ID = process.env.CHANNEL_ID || '';
const ADMIN_IDS = (process.env.ADMIN_IDS || '').split(',').filter(Boolean);

const POPULAR_ROUTES = [
  { from: 'MOW', to: 'TBS', fromCity: 'Москва', toCity: 'Тбилиси' },
  { from: 'MOW', to: 'EVN', fromCity: 'Москва', toCity: 'Ереван' },
  { from: 'MOW', to: 'ALA', fromCity: 'Москва', toCity: 'Алматы' },
  { from: 'MOW', to: 'IST', fromCity: 'Москва', toCity: 'Стамбул' },
  { from: 'MOW', to: 'DXB', fromCity: 'Москва', toCity: 'Дубай' },
  { from: 'MOW', to: 'BKK', fromCity: 'Москва', toCity: 'Бангкок' },
  { from: 'MOW', to: 'AYT', fromCity: 'Москва', toCity: 'Анталья' },
  { from: 'MOW', to: 'LED', fromCity: 'Москва', toCity: 'Питер' },
];

// ===== State for multi-step setup =====
const userState = {};

// ===== Jobs =====
function loadJobs() {
  if (!fs.existsSync(JOBS_FILE)) return [];
  return JSON.parse(fs.readFileSync(JOBS_FILE, 'utf8'));
}
function saveJobs(jobs) {
  fs.writeFileSync(JOBS_FILE, JSON.stringify(jobs, null, 2));
}

// ===== Telegram API =====
function apiCall(method, body) {
  const url = `https://api.telegram.org/bot${BOT_TOKEN}/${method}`;
  const payload = JSON.stringify(body);
  const tmpFile = `/tmp/tg_bot_${Date.now()}.json`;
  fs.writeFileSync(tmpFile, payload);
  try {
    const { execSync } = require('child_process');
    const res = execSync(`curl -s -X POST "${url}" -H "Content-Type: application/json" -d @${tmpFile}`, { stdio: 'pipe', timeout: 15000 }).toString();
    fs.unlinkSync(tmpFile);
    return JSON.parse(res);
  } catch (e) {
    try { fs.unlinkSync(tmpFile); } catch {}
    console.error(`API ${method} error:`, e.message);
    return { ok: false };
  }
}

function sendMessage(chatId, text, reply_markup) {
  const body = { chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true };
  if (reply_markup) body.reply_markup = reply_markup;
  return apiCall('sendMessage', body);
}

function editMessage(chatId, messageId, text, reply_markup) {
  const body = { chat_id: chatId, message_id: messageId, text, parse_mode: 'HTML', disable_web_page_preview: true };
  if (reply_markup) body.reply_markup = reply_markup;
  return apiCall('editMessageText', body);
}

function answerCallback(callbackId, text) {
  return apiCall('answerCallbackQuery', { callback_query_id: callbackId, text, show_alert: false });
}

// ===== Menu builders =====

function mainMenu() {
  const jobs = loadJobs();
  const active = jobs.filter(j => j.active);
  const stopped = jobs.filter(j => !j.active);

  let text = '✈️ <b>Мониторинг билетов</b>\n\n';

  if (active.length > 0) {
    text += '<b>Активные:</b>\n';
    for (const j of active) {
      text += `🟢 ${j.fromCity} → ${j.toCity} | ${j.departDate}${j.returnDate ? ' — ' + j.returnDate : ''} | ${j.passengers} чел`;
      if (j.lastPrice) text += ` | $${j.lastPrice}`;
      if (j.minPrice) text += ` | мин: $${j.minPrice}`;
      text += '\n';
    }
    text += '\n';
  }

  if (stopped.length > 0) {
    text += '<b>Остановлены:</b>\n';
    for (const j of stopped) {
      text += `🔴 ${j.fromCity} → ${j.toCity} | ${j.departDate}${j.returnDate ? ' — ' + j.returnDate : ''}\n`;
    }
    text += '\n';
  }

  if (jobs.length === 0) {
    text += '📭 Нет задач мониторинга\n\n';
  }

  const buttons = [];

  // Start/stop buttons for each job
  for (const j of jobs) {
    if (j.active) {
      buttons.push([{ text: `⏹ Стоп: ${j.fromCity}→${j.toCity}`, callback_data: `stop_${j.id}` }]);
    } else {
      buttons.push([{ text: `▶️ Старт: ${j.fromCity}→${j.toCity}`, callback_data: `start_${j.id}` }]);
    }
  }

  buttons.push([{ text: '➕ Новый мониторинг', callback_data: 'new_job' }]);

  if (jobs.length > 0) {
    buttons.push([
      { text: '🔄 Обновить', callback_data: 'refresh' },
      { text: '🗑 Удалить задачу', callback_data: 'delete_menu' }
    ]);
  }

  return { text, reply_markup: { inline_keyboard: buttons } };
}

function routeMenu() {
  const buttons = POPULAR_ROUTES.map(r => ([{
    text: `${r.fromCity} → ${r.toCity}`,
    callback_data: `route_${r.from}_${r.to}_${r.fromCity}_${r.toCity}`
  }]));
  buttons.push([{ text: '✏️ Свой маршрут', callback_data: 'custom_route' }]);
  buttons.push([{ text: '⬅️ Назад', callback_data: 'back_main' }]);

  return {
    text: '🗺 <b>Выбери маршрут:</b>',
    reply_markup: { inline_keyboard: buttons }
  };
}

function paxMenu(stateKey) {
  const st = userState[stateKey];
  const buttons = [
    [
      { text: '1', callback_data: 'pax_1' },
      { text: '2', callback_data: 'pax_2' },
      { text: '3', callback_data: 'pax_3' },
      { text: '4', callback_data: 'pax_4' },
    ],
    [{ text: '⬅️ Назад', callback_data: 'new_job' }]
  ];
  return {
    text: `🛫 <b>${st.fromCity} → ${st.toCity}</b>\n\n👥 Сколько пассажиров?`,
    reply_markup: { inline_keyboard: buttons }
  };
}

function generateDateButtons(baseDate, monthOffset) {
  const now = new Date();
  const year = now.getFullYear();
  const month = now.getMonth() + monthOffset;
  const d = new Date(year, month, 1);
  const monthNames = ['Янв', 'Фев', 'Мар', 'Апр', 'Май', 'Июн', 'Июл', 'Авг', 'Сен', 'Окт', 'Ноя', 'Дек'];

  const buttons = [];
  // Quick dates: +7, +14, +21, +30 days
  const quickDates = [7, 14, 21, 30].map(days => {
    const dt = new Date(now.getTime() + days * 86400000);
    const dd = String(dt.getDate()).padStart(2, '0');
    const mm = String(dt.getMonth() + 1).padStart(2, '0');
    const yyyy = dt.getFullYear();
    return { label: `${dd}.${mm}`, value: `${yyyy}-${mm}-${dd}` };
  });

  buttons.push(quickDates.map(d => ({ text: d.label, callback_data: `date_${baseDate}_${d.value}` })));

  // Next/prev month nav
  buttons.push([
    { text: `◀️ ${monthNames[(month - 1 + 12) % 12]}`, callback_data: `month_${baseDate}_${monthOffset - 1}` },
    { text: `${monthNames[month % 12]} ${year + Math.floor(month / 12)}`, callback_data: 'noop' },
    { text: `${monthNames[(month + 1) % 12]} ▶️`, callback_data: `month_${baseDate}_${monthOffset + 1}` },
  ]);

  // Week rows for the month
  const daysInMonth = new Date(year + Math.floor(month / 12), (month % 12) + 1, 0).getDate();
  let week = [];
  const firstDay = new Date(year + Math.floor(month / 12), month % 12, 1).getDay();
  const startDow = firstDay === 0 ? 6 : firstDay - 1; // Mon=0

  for (let i = 0; i < startDow; i++) week.push({ text: ' ', callback_data: 'noop' });

  for (let day = 1; day <= daysInMonth; day++) {
    const dt = new Date(year + Math.floor(month / 12), month % 12, day);
    if (dt < new Date(now.getFullYear(), now.getMonth(), now.getDate())) {
      week.push({ text: ' ', callback_data: 'noop' });
    } else {
      const dd = String(day).padStart(2, '0');
      const mm = String((month % 12) + 1).padStart(2, '0');
      const yyyy = year + Math.floor(month / 12);
      week.push({ text: String(day), callback_data: `date_${baseDate}_${yyyy}-${mm}-${dd}` });
    }
    if (week.length === 7) {
      buttons.push(week);
      week = [];
    }
  }
  if (week.length > 0) {
    while (week.length < 7) week.push({ text: ' ', callback_data: 'noop' });
    buttons.push(week);
  }

  buttons.push([{ text: '⬅️ Назад', callback_data: 'new_job' }]);

  return buttons;
}

function deleteMenu() {
  const jobs = loadJobs();
  const buttons = jobs.map(j => ([{
    text: `🗑 ${j.fromCity}→${j.toCity} ${j.departDate}`,
    callback_data: `delete_${j.id}`
  }]));
  buttons.push([{ text: '⬅️ Назад', callback_data: 'back_main' }]);
  return {
    text: '🗑 <b>Какую задачу удалить?</b>',
    reply_markup: { inline_keyboard: buttons }
  };
}

// ===== Callback handler =====

function handleCallback(query) {
  const chatId = query.message.chat.id;
  const msgId = query.message.message_id;
  const userId = String(query.from.id);
  const data = query.data;

  // Auth check
  if (!ADMIN_IDS.includes(userId)) {
    answerCallback(query.id, 'Нет доступа');
    return;
  }

  if (data === 'noop') {
    answerCallback(query.id, '');
    return;
  }

  if (data === 'back_main' || data === 'refresh') {
    const menu = mainMenu();
    editMessage(chatId, msgId, menu.text, menu.reply_markup);
    answerCallback(query.id, data === 'refresh' ? 'Обновлено' : '');
    return;
  }

  // Stop job
  if (data.startsWith('stop_')) {
    const jobId = data.replace('stop_', '');
    const jobs = loadJobs();
    const job = jobs.find(j => j.id === jobId);
    if (job) {
      job.active = false;
      saveJobs(jobs);
      answerCallback(query.id, `Остановлен: ${job.fromCity}→${job.toCity}`);
    }
    const menu = mainMenu();
    editMessage(chatId, msgId, menu.text, menu.reply_markup);
    return;
  }

  // Start job
  if (data.startsWith('start_')) {
    const jobId = data.replace('start_', '');
    const jobs = loadJobs();
    const job = jobs.find(j => j.id === jobId);
    if (job) {
      job.active = true;
      saveJobs(jobs);
      answerCallback(query.id, `Запущен: ${job.fromCity}→${job.toCity}`);
    }
    const menu = mainMenu();
    editMessage(chatId, msgId, menu.text, menu.reply_markup);
    return;
  }

  // New job -> route selection
  if (data === 'new_job') {
    const menu = routeMenu();
    editMessage(chatId, msgId, menu.text, menu.reply_markup);
    answerCallback(query.id, '');
    return;
  }

  // Route selected
  if (data.startsWith('route_')) {
    const parts = data.replace('route_', '').split('_');
    const [from, to, fromCity, toCity] = parts;
    userState[userId] = { from, to, fromCity, toCity, step: 'pax' };
    const menu = paxMenu(userId);
    editMessage(chatId, msgId, menu.text, menu.reply_markup);
    answerCallback(query.id, '');
    return;
  }

  // Custom route
  if (data === 'custom_route') {
    userState[userId] = { step: 'await_route' };
    editMessage(chatId, msgId, '✏️ <b>Напиши маршрут в формате:</b>\n\n<code>MOW TBS Москва Тбилиси</code>\n\nИли:\n<code>LED IST Питер Стамбул</code>', {
      inline_keyboard: [[{ text: '⬅️ Назад', callback_data: 'new_job' }]]
    });
    answerCallback(query.id, '');
    return;
  }

  // Passengers selected
  if (data.startsWith('pax_')) {
    const pax = parseInt(data.replace('pax_', ''));
    if (!userState[userId]) { answerCallback(query.id, 'Начни заново'); return; }
    userState[userId].passengers = pax;
    userState[userId].step = 'depart_date';

    const st = userState[userId];
    const buttons = generateDateButtons('depart', 0);
    editMessage(chatId, msgId, `🛫 <b>${st.fromCity} → ${st.toCity}</b> | 👥 ${pax}\n\n📅 <b>Дата вылета:</b>`, {
      inline_keyboard: buttons
    });
    answerCallback(query.id, '');
    return;
  }

  // Month navigation
  if (data.startsWith('month_')) {
    const parts = data.replace('month_', '').split('_');
    const dateType = parts[0];
    const offset = parseInt(parts[1]);
    if (!userState[userId]) { answerCallback(query.id, 'Начни заново'); return; }

    const st = userState[userId];
    const label = dateType === 'depart' ? 'Дата вылета' : 'Дата возврата';
    const buttons = generateDateButtons(dateType, offset);

    let header = `🛫 <b>${st.fromCity} → ${st.toCity}</b> | 👥 ${st.passengers}\n\n📅 <b>${label}:</b>`;
    if (dateType === 'return' && st.departDate) {
      header += `\n🛫 Вылет: ${st.departDate}`;
    }

    editMessage(chatId, msgId, header, { inline_keyboard: buttons });
    answerCallback(query.id, '');
    return;
  }

  // Date selected
  if (data.startsWith('date_')) {
    const parts = data.replace('date_', '').split('_');
    const dateType = parts[0];
    const dateVal = parts[1];
    if (!userState[userId]) { answerCallback(query.id, 'Начни заново'); return; }

    const st = userState[userId];

    if (dateType === 'depart') {
      st.departDate = dateVal;
      st.step = 'return_date';

      const buttons = generateDateButtons('return', 0);
      buttons.unshift([{ text: '➡️ Только туда (без обратного)', callback_data: 'no_return' }]);

      editMessage(chatId, msgId, `🛫 <b>${st.fromCity} → ${st.toCity}</b> | 👥 ${st.passengers}\n🛫 Вылет: ${st.departDate}\n\n📅 <b>Дата возврата:</b>`, {
        inline_keyboard: buttons
      });
    } else {
      // Return date selected — create job
      st.returnDate = dateVal;
      createJobFromState(userId, chatId, msgId);
    }
    answerCallback(query.id, '');
    return;
  }

  // No return date
  if (data === 'no_return') {
    if (!userState[userId]) { answerCallback(query.id, 'Начни заново'); return; }
    userState[userId].returnDate = null;
    createJobFromState(userId, chatId, msgId);
    answerCallback(query.id, '');
    return;
  }

  // Delete menu
  if (data === 'delete_menu') {
    const menu = deleteMenu();
    editMessage(chatId, msgId, menu.text, menu.reply_markup);
    answerCallback(query.id, '');
    return;
  }

  // Delete specific job
  if (data.startsWith('delete_')) {
    const jobId = data.replace('delete_', '');
    let jobs = loadJobs();
    const job = jobs.find(j => j.id === jobId);
    if (job) {
      jobs = jobs.filter(j => j.id !== jobId);
      saveJobs(jobs);
      answerCallback(query.id, `Удалён: ${job.fromCity}→${job.toCity}`);
    }
    const menu = mainMenu();
    editMessage(chatId, msgId, menu.text, menu.reply_markup);
    return;
  }

  answerCallback(query.id, '');
}

function createJobFromState(userId, chatId, msgId) {
  const st = userState[userId];
  const jobs = loadJobs();

  const job = {
    id: randomUUID().split('-')[0],
    from: st.from,
    to: st.to,
    fromCity: st.fromCity,
    toCity: st.toCity,
    departDate: st.departDate,
    returnDate: st.returnDate || null,
    passengers: st.passengers,
    chatId: CHANNEL_ID, // Always send to channel
    active: true,
    minPrice: null,
    minPriceDate: null,
    lastCheck: null,
    lastPrice: null,
    createdAt: new Date().toISOString(),
  };

  jobs.push(job);
  saveJobs(jobs);
  delete userState[userId];

  const menu = mainMenu();
  menu.text = `✅ <b>Мониторинг запущен!</b>\n\n🛫 ${job.fromCity} → ${job.toCity}\n📅 ${job.departDate}${job.returnDate ? ' — ' + job.returnDate : ''}\n👥 ${job.passengers} чел\n⏱ Проверка каждые 30 мин\n\n` + menu.text;

  editMessage(chatId, msgId, menu.text, menu.reply_markup);
}

// ===== Handle text messages (for custom routes) =====

function handleMessage(msg) {
  const chatId = msg.chat.id;
  const userId = String(msg.from.id);
  const text = (msg.text || '').trim();

  if (!ADMIN_IDS.includes(userId)) return;

  // /start or /menu command
  if (text === '/start' || text === '/menu') {
    const menu = mainMenu();
    sendMessage(chatId, menu.text, menu.reply_markup);
    return;
  }

  // Custom route input
  if (userState[userId]?.step === 'await_route') {
    const parts = text.split(/\s+/);
    if (parts.length >= 2) {
      const from = parts[0].toUpperCase();
      const to = parts[1].toUpperCase();
      const fromCity = parts[2] || from;
      const toCity = parts[3] || to;

      if (from.length !== 3 || to.length !== 3) {
        sendMessage(chatId, '❌ Коды аэропортов должны быть 3 буквы (IATA). Пример: <code>MOW TBS Москва Тбилиси</code>');
        return;
      }

      userState[userId] = { from, to, fromCity, toCity, step: 'pax' };
      const menu = paxMenu(userId);
      sendMessage(chatId, menu.text, menu.reply_markup);
    } else {
      sendMessage(chatId, '❌ Формат: <code>MOW TBS Москва Тбилиси</code>');
    }
    return;
  }
}

// ===== Polling loop =====

let lastUpdateId = 0;

function poll() {
  const res = apiCall('getUpdates', { offset: lastUpdateId + 1, timeout: 30, allowed_updates: ['message', 'callback_query'] });

  if (res.ok && res.result) {
    for (const update of res.result) {
      lastUpdateId = update.update_id;

      try {
        if (update.callback_query) {
          handleCallback(update.callback_query);
        } else if (update.message) {
          handleMessage(update.message);
        }
      } catch (e) {
        console.error('Handler error:', e.message);
      }
    }
  }
}

// ===== Main =====

console.log(`[${new Date().toISOString()}] Flight monitor bot started`);
console.log(`Channel: ${CHANNEL_ID}`);
console.log(`Admins: ${ADMIN_IDS.join(', ')}`);

// Send initial menu to channel
const menu = mainMenu();
sendMessage(CHANNEL_ID, menu.text, menu.reply_markup);

// Start polling
function loop() {
  try {
    poll();
  } catch (e) {
    console.error('Poll error:', e.message);
  }
  setTimeout(loop, 1000);
}

loop();
