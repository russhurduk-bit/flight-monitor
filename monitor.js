const { launchBrowser } = require('/root/browser-pilot/pilot');
const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const JOBS_FILE = path.join(__dirname, 'jobs.json');
const SCREENSHOTS_DIR = path.join(__dirname, 'screenshots');
const BOT_TOKEN = process.env.BOT_TOKEN || '';

if (!fs.existsSync(SCREENSHOTS_DIR)) fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });

// ===== EXCHANGE RATE =====
let USD_RUB_RATE = 87; // fallback

function fetchExchangeRate() {
  try {
    const res = execSync('curl -s "https://api.exchangerate-api.com/v4/latest/USD" 2>/dev/null', { stdio: 'pipe', timeout: 10000 }).toString();
    const data = JSON.parse(res);
    if (data.rates?.RUB) {
      USD_RUB_RATE = data.rates.RUB;
      console.log(`  Exchange rate: 1 USD = ${USD_RUB_RATE} RUB`);
    }
  } catch (e) {
    console.log(`  Using fallback rate: 1 USD = ${USD_RUB_RATE} RUB`);
  }
}

function usdToRub(usd) { return Math.round(usd * USD_RUB_RATE); }
function rubToUsd(rub) { return Math.round(rub / USD_RUB_RATE); }

// ===== JOBS =====

function loadJobs() {
  if (!fs.existsSync(JOBS_FILE)) return [];
  return JSON.parse(fs.readFileSync(JOBS_FILE, 'utf8'));
}

function saveJobs(jobs) {
  fs.writeFileSync(JOBS_FILE, JSON.stringify(jobs, null, 2));
}

// ===== URL BUILDERS =====

function buildAviasalesUrl(job) {
  const dep = new Date(job.departDate);
  const ret = job.returnDate ? new Date(job.returnDate) : null;
  const dd = (d) => String(d.getDate()).padStart(2, '0');
  const mm = (d) => String(d.getMonth() + 1).padStart(2, '0');
  let url = `https://www.aviasales.ru/search/${job.from}${dd(dep)}${mm(dep)}${job.to}`;
  if (ret) url += `${dd(ret)}${mm(ret)}`;
  url += `${job.passengers}`;
  return url;
}

function buildGoogleFlightsUrl(job) {
  const dep = job.departDate;
  const ret = job.returnDate;
  let q = `flights from ${job.from} to ${job.to} on ${dep}`;
  if (ret) q += ` through ${ret}`;
  q += ` ${job.passengers} passengers`;
  return `https://www.google.com/travel/flights?q=${encodeURIComponent(q)}&hl=ru`;
}

// ===== TELEGRAM =====

function sendTelegramMessage(chatId, text) {
  const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendMessage`;
  const payload = {
    chat_id: chatId,
    text: text,
    parse_mode: 'HTML',
    disable_web_page_preview: true,
  };
  try {
    const payloadFile = `/tmp/tg_payload_${Date.now()}.json`;
    fs.writeFileSync(payloadFile, JSON.stringify(payload));
    execSync(`curl -s -X POST "${url}" -H "Content-Type: application/json" -d @${payloadFile}`, { stdio: 'pipe' });
    fs.unlinkSync(payloadFile);
  } catch (e) {
    console.error('Failed to send message:', e.message);
  }
}

function sendTelegramPhoto(chatId, photoPath, caption) {
  const url = `https://api.telegram.org/bot${BOT_TOKEN}/sendPhoto`;
  try {
    const truncated = caption && caption.length > 1024 ? caption.substring(0, 1021) + '...' : (caption || '');
    const result = execSync(
      `curl -s -X POST "${url}" -F "chat_id=${chatId}" -F "photo=@${photoPath}" -F "parse_mode=HTML" -F "caption=${truncated.replace(/"/g, '\\"')}"`,
      { stdio: 'pipe' }
    ).toString();
    const parsed = JSON.parse(result);
    if (!parsed.ok) {
      console.error('Telegram photo error:', parsed.description);
      // Fallback: send photo without caption, then send text
      execSync(`curl -s -X POST "${url}" -F "chat_id=${chatId}" -F "photo=@${photoPath}"`, { stdio: 'pipe' });
      if (caption) sendTelegramMessage(chatId, caption);
    }
  } catch (e) {
    console.error('Failed to send photo:', e.message);
    if (caption) sendTelegramMessage(chatId, caption);
  }
}

// ===== GOOGLE FLIGHTS SCRAPING =====

async function scrapeGoogleFlights(page, job) {
  const url = buildGoogleFlightsUrl(job);
  console.log(`  Google Flights: ${url}`);

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(8000);

  // Handle consent screen if shown
  try {
    const consentBtn = await page.$('button[aria-label*="Accept"], button[aria-label*="Принять"]');
    if (consentBtn) {
      await consentBtn.click();
      await page.waitForTimeout(3000);
    }
  } catch (e) {}

  // Wait a bit more for flight results
  await page.waitForTimeout(4000);

  // Extract prices and flight details
  const data = await page.evaluate(() => {
    const results = [];

    // Find all flight result list items
    const flightRows = document.querySelectorAll('li [class*="pIav2d"], ul [role="listitem"], li.pIav2d');

    // Strategy 1: look for price elements with $ sign
    const allText = document.body.innerText;
    const priceMatches = allText.match(/(\d[\d\s,]*)\s*\$/g) || [];
    const uniquePrices = [...new Set(priceMatches.map(p => parseInt(p.replace(/[\s,$]/g, ''))))].filter(p => p > 10 && p < 100000).sort((a, b) => a - b);

    // Strategy 2: look for specific Google Flights price elements
    const priceElements = document.querySelectorAll('[data-gs] [aria-label*="dollar"], [data-gs] [aria-label*="$"], .YMlIz, [class*="price"]');
    for (const el of priceElements) {
      const text = el.textContent || el.getAttribute('aria-label') || '';
      const match = text.match(/(\d[\d\s,]*)\s*\$|\$\s*(\d[\d\s,]*)/);
      if (match) {
        const price = parseInt((match[1] || match[2]).replace(/[\s,]/g, ''));
        if (price > 10 && price < 100000 && !uniquePrices.includes(price)) {
          uniquePrices.push(price);
        }
      }
    }

    // Strategy 3: "Самая низкая цена" text
    const cheapestLabel = document.body.innerText.match(/[Сс]амая низкая цена\s*(?:от\s*)?(\d[\d\s,]*)\s*\$/);
    if (cheapestLabel) {
      const price = parseInt(cheapestLabel[1].replace(/[\s,]/g, ''));
      if (!uniquePrices.includes(price)) uniquePrices.unshift(price);
    }

    uniquePrices.sort((a, b) => a - b);

    // Also try to get flight details from list items
    const listItems = document.querySelectorAll('[class*="Rk10dc"], [class*="yR1fYc"], [data-gs]');
    for (const item of listItems) {
      const text = item.innerText || '';
      const priceMatch = text.match(/(\d[\d\s,]*)\s*\$/);
      if (priceMatch) {
        const price = parseInt(priceMatch[1].replace(/[\s,]/g, ''));
        // Extract time, airline, stops from the text
        const timeMatch = text.match(/(\d{1,2}:\d{2})\s*[–-]\s*(\d{1,2}:\d{2})/);
        const durationMatch = text.match(/(\d+\s*ч\.?\s*\d*\s*мин\.?|\d+\s*hr?\s*\d*\s*min?)/i);
        const directMatch = text.match(/[Пп]рямой|[Dd]irect|[Нн]онстоп|[Nn]onstop/i);
        const stopsMatch = text.match(/(\d+)\s*(?:пересадк|stop|остановк)/i);

        results.push({
          price,
          currency: '$',
          departure: timeMatch ? timeMatch[1] : '',
          arrival: timeMatch ? timeMatch[2] : '',
          duration: durationMatch ? durationMatch[1] : '',
          stops: directMatch ? 'Прямой' : (stopsMatch ? `${stopsMatch[1]} пересадка` : ''),
          details: text.replace(/\s+/g, ' ').trim().substring(0, 300),
        });
      }
    }

    // If no detailed results, use unique prices
    if (results.length === 0 && uniquePrices.length > 0) {
      for (const price of uniquePrices.slice(0, 5)) {
        results.push({ price, currency: '$', departure: '', arrival: '', duration: '', stops: '', details: '' });
      }
    }

    // Deduplicate by price
    const seen = new Set();
    const deduped = [];
    for (const r of results.sort((a, b) => a.price - b.price)) {
      if (!seen.has(r.price)) {
        seen.add(r.price);
        deduped.push(r);
      }
    }

    return deduped.slice(0, 5);
  });

  // Take screenshot
  const ssPath = path.join(SCREENSHOTS_DIR, `google_${job.id}_${Date.now()}.png`);
  await page.screenshot({ path: ssPath, fullPage: false });

  console.log(`  Google found ${data.length} results${data.length > 0 ? ', min: $' + data[0].price : ''}`);

  return { data, screenshot: ssPath, url };
}

// ===== AVIASALES SCRAPING =====

async function scrapeAviasales(page, job) {
  const url = buildAviasalesUrl(job);
  console.log(`  Aviasales: ${url}`);

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await page.waitForTimeout(12000);

  // Close popups/modals if any
  try {
    const closeBtn = await page.$('[class*="close"], [aria-label="Close"], [class*="modal"] button');
    if (closeBtn) {
      await closeBtn.click();
      await page.waitForTimeout(1000);
    }
  } catch (e) {}

  // Wait for results to load
  try {
    await page.waitForSelector('[class*="ticket"], [class*="result"], [data-test-id="ticket"]', { timeout: 15000 });
    await page.waitForTimeout(3000);
  } catch (e) {
    console.log('  Aviasales: waiting extra for results...');
    await page.waitForTimeout(5000);
  }

  // Extract prices
  const data = await page.evaluate(() => {
    const results = [];

    // Strategy 1: ticket cards with prices
    const priceEls = document.querySelectorAll('[data-test-id="price"], [class*="price"], [class*="Price"]');
    for (const el of priceEls) {
      const text = (el.textContent || '').replace(/\s/g, '');
      const match = text.match(/(\d[\d\s]*)\s*[₽р]/);
      if (match) {
        const price = parseInt(match[1].replace(/\s/g, ''));
        if (price > 500 && price < 500000) {
          results.push({ price, currency: '₽' });
        }
      }
    }

    // Strategy 2: scan body text for ruble prices
    if (results.length === 0) {
      const allText = document.body.innerText;
      const matches = allText.match(/(\d[\d\s]*)\s*₽/g) || [];
      for (const m of matches) {
        const price = parseInt(m.replace(/[₽\s]/g, ''));
        if (price > 500 && price < 500000) {
          results.push({ price, currency: '₽' });
        }
      }
    }

    // Deduplicate and sort
    const seen = new Set();
    const deduped = [];
    for (const r of results.sort((a, b) => a.price - b.price)) {
      if (!seen.has(r.price)) {
        seen.add(r.price);
        deduped.push(r);
      }
    }

    return deduped.slice(0, 5);
  });

  // Take screenshot
  const ssPath = path.join(SCREENSHOTS_DIR, `aviasales_${job.id}_${Date.now()}.png`);
  await page.screenshot({ path: ssPath, fullPage: false });

  console.log(`  Aviasales found ${data.length} results${data.length > 0 ? ', min: ' + data[0].price + '₽' : ''}`);

  return { data, screenshot: ssPath, url };
}

// ===== MAIN CHECK =====

async function checkJob(job) {
  console.log(`\n[${new Date().toISOString()}] Checking job ${job.id}: ${job.from} → ${job.to}`);

  let browser = null;
  let googleResult = null;
  let aviasalesResult = null;

  try {
    const { context, page } = await launchBrowser('flights', { headless: true });
    browser = context;
    await page.setViewportSize({ width: 1400, height: 900 });

    // Scrape Google Flights
    try {
      googleResult = await scrapeGoogleFlights(page, job);
    } catch (e) {
      console.error('  Google Flights error:', e.message);
    }

    // Scrape Aviasales
    try {
      aviasalesResult = await scrapeAviasales(page, job);
    } catch (e) {
      console.error('  Aviasales error:', e.message);
    }

    await browser.close();
    browser = null;
  } catch (e) {
    console.error('  Browser error:', e.message);
    if (browser) await browser.close().catch(() => {});
  }

  // Build combined results
  const googleData = googleResult?.data || [];
  const aviasalesData = aviasalesResult?.data || [];
  const googleCheapest = googleData[0] || null;
  const aviasalesCheapest = aviasalesData[0] || null;

  // Determine overall cheapest (compare in same terms — use google $ as primary tracker)
  const cheapest = googleCheapest;
  const prevMin = job.minPrice || null;
  const isNewMin = cheapest && (!prevMin || cheapest.price < prevMin);

  // Update job
  if (cheapest) {
    job.lastCheck = new Date().toISOString();
    job.lastPrice = cheapest.price;
    if (isNewMin) {
      job.minPrice = cheapest.price;
      job.minPriceDate = new Date().toISOString();
    }
  }

  // Build Telegram message
  const route = `${job.fromCity || job.from} → ${job.toCity || job.to}`;
  const dates = `${job.departDate}${job.returnDate ? ' — ' + job.returnDate : ''}`;
  const pax = job.passengers;

  let msg = '';

  if (isNewMin && prevMin) {
    msg += `🔥 <b>НОВЫЙ МИНИМУМ!</b>\n`;
    msg += `Было: $${prevMin} (~${usdToRub(prevMin).toLocaleString('ru')} ₽) → Стало: <b>$${cheapest.price} (~${usdToRub(cheapest.price).toLocaleString('ru')} ₽)</b>\n`;
    msg += `Экономия: $${prevMin - cheapest.price} (~${usdToRub(prevMin - cheapest.price).toLocaleString('ru')} ₽)\n\n`;
  } else {
    msg += `✈️ <b>Мониторинг рейсов</b>\n\n`;
  }

  msg += `🛫 <b>${route}</b>\n`;
  msg += `📅 ${dates}\n`;
  msg += `👥 ${pax} пассажир(ов)\n\n`;

  // Google Flights results
  if (googleData.length > 0) {
    msg += `<b>🌐 Google Flights (топ-${Math.min(googleData.length, 3)}):</b>\n`;
    for (let i = 0; i < Math.min(googleData.length, 3); i++) {
      const r = googleData[i];
      const icon = i === 0 ? '🏆' : `${i + 1}.`;
      const rub = usdToRub(r.price);
      let line = `${icon} <b>$${r.price}</b> (~${rub.toLocaleString('ru')} ₽)`;
      if (pax > 1) line += ` | за всех: $${r.price * pax} (~${usdToRub(r.price * pax).toLocaleString('ru')} ₽)`;
      if (r.departure && r.arrival) line += ` | ${r.departure}-${r.arrival}`;
      if (r.duration) line += ` | ${r.duration}`;
      if (r.stops) line += ` | ${r.stops}`;
      msg += line + '\n';
    }
    msg += '\n';
  }

  // Aviasales results
  if (aviasalesData.length > 0) {
    msg += `<b>🟠 Aviasales (топ-${Math.min(aviasalesData.length, 3)}):</b>\n`;
    for (let i = 0; i < Math.min(aviasalesData.length, 3); i++) {
      const r = aviasalesData[i];
      const icon = i === 0 ? '🏆' : `${i + 1}.`;
      const usd = rubToUsd(r.price);
      let line = `${icon} <b>${r.price.toLocaleString('ru')} ₽</b> (~$${usd})`;
      if (pax > 1) line += ` | за всех: ${(r.price * pax).toLocaleString('ru')} ₽ (~$${rubToUsd(r.price * pax)})`;
      msg += line + '\n';
    }
    msg += '\n';
  }

  if (googleData.length === 0 && aviasalesData.length === 0) {
    msg += `⚠️ Не удалось найти рейсы\n\n`;
  }

  // Links
  const aviasalesUrl = buildAviasalesUrl(job);
  const googleUrl = googleResult?.url || buildGoogleFlightsUrl(job);

  msg += `🔗 <b>Купить:</b>\n`;
  msg += `<a href="${googleUrl}">Google Flights</a> | <a href="${aviasalesUrl}">Aviasales</a>`;

  if (job.minPrice) {
    msg += `\n📊 Рекорд: <b>$${job.minPrice} (~${usdToRub(job.minPrice).toLocaleString('ru')} ₽)</b> (${job.minPriceDate?.split('T')[0]})`;
  }

  // Send Google Flights screenshot
  if (googleResult?.screenshot && fs.existsSync(googleResult.screenshot)) {
    sendTelegramPhoto(job.chatId, googleResult.screenshot, `🌐 Google Flights | ${route}`);
  }

  // Send Aviasales screenshot
  if (aviasalesResult?.screenshot && fs.existsSync(aviasalesResult.screenshot)) {
    sendTelegramPhoto(job.chatId, aviasalesResult.screenshot, `🟠 Aviasales | ${route}`);
  }

  // Send full text report
  sendTelegramMessage(job.chatId, msg);

  // Cleanup old screenshots
  cleanupScreenshots(job.id);

  return { cheapest, googleData, aviasalesData, isNewMin };
}

function cleanupScreenshots(jobId) {
  const files = fs.readdirSync(SCREENSHOTS_DIR)
    .filter(f => f.includes(`_${jobId}_`))
    .sort()
    .reverse();
  for (let i = 10; i < files.length; i++) {
    fs.unlinkSync(path.join(SCREENSHOTS_DIR, files[i]));
  }
}

// ===== MAIN =====

async function main() {
  const jobs = loadJobs();
  const activeJobs = jobs.filter(j => j.active);

  if (activeJobs.length === 0) {
    console.log('No active monitoring jobs');
    return;
  }

  console.log(`Running ${activeJobs.length} active monitoring job(s)...`);
  fetchExchangeRate();

  for (const job of activeJobs) {
    try {
      await checkJob(job);
    } catch (e) {
      console.error(`Job ${job.id} failed:`, e.message);
      sendTelegramMessage(job.chatId, `⚠️ Ошибка мониторинга ${job.fromCity || job.from} → ${job.toCity || job.to}: ${e.message}`);
    }
  }

  saveJobs(jobs);
  console.log('\nAll jobs checked.');
}

if (require.main === module) {
  main().catch(e => {
    console.error('Fatal error:', e);
    process.exit(1);
  });
}

module.exports = { loadJobs, saveJobs, checkJob };
