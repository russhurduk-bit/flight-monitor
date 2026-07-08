const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

const JOBS_FILE = path.join(__dirname, 'jobs.json');

function loadJobs() {
  if (!fs.existsSync(JOBS_FILE)) return [];
  return JSON.parse(fs.readFileSync(JOBS_FILE, 'utf8'));
}

function saveJobs(jobs) {
  fs.writeFileSync(JOBS_FILE, JSON.stringify(jobs, null, 2));
}

function printUsage() {
  console.log(`
Flight Monitor CLI

Usage:
  node cli.js add --from MOW --to EVN --depart 2026-03-30 [--return 2026-04-04] --pax 2 --chat 1140958631 [--from-city Москва] [--to-city Ереван]
  node cli.js list
  node cli.js stop <job-id|all>
  node cli.js start <job-id>
  node cli.js remove <job-id>
  node cli.js status
  `);
}

const args = process.argv.slice(2);
const command = args[0];

function getArg(name) {
  const idx = args.indexOf(`--${name}`);
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : null;
}

switch (command) {
  case 'add': {
    const from = getArg('from')?.toUpperCase();
    const to = getArg('to')?.toUpperCase();
    const depart = getArg('depart');
    const returnDate = getArg('return');
    const pax = parseInt(getArg('pax') || '1');
    const chatId = getArg('chat') || '-1003861461132'; // default: channel
    const fromCity = getArg('from-city') || from;
    const toCity = getArg('to-city') || to;

    if (!from || !to || !depart) {
      console.error('ERROR: --from, --to, --depart are required');
      printUsage();
      process.exit(1);
    }

    const jobs = loadJobs();
    const job = {
      id: randomUUID().split('-')[0],
      from,
      to,
      fromCity,
      toCity,
      departDate: depart,
      returnDate: returnDate || null,
      passengers: pax,
      chatId: chatId,
      active: true,
      minPrice: null,
      minPriceDate: null,
      lastCheck: null,
      lastPrice: null,
      createdAt: new Date().toISOString(),
    };

    jobs.push(job);
    saveJobs(jobs);
    console.log(`OK: Job ${job.id} created`);
    console.log(`  ${fromCity} (${from}) → ${toCity} (${to})`);
    console.log(`  ${depart}${returnDate ? ' — ' + returnDate : ' (one-way)'}`);
    console.log(`  ${pax} passenger(s), chat: ${chatId}`);
    break;
  }

  case 'list': {
    const jobs = loadJobs();
    if (jobs.length === 0) {
      console.log('No monitoring jobs');
      break;
    }
    for (const j of jobs) {
      const status = j.active ? '🟢' : '🔴';
      console.log(`${status} ${j.id} | ${j.fromCity || j.from} → ${j.toCity || j.to} | ${j.departDate}${j.returnDate ? ' — ' + j.returnDate : ''} | ${j.passengers} pax`);
      if (j.minPrice) console.log(`   Min: ${j.minPrice} ₽ (${j.minPriceDate?.split('T')[0]}) | Last: ${j.lastPrice} ₽ (${j.lastCheck?.split('T')[0]})`);
    }
    break;
  }

  case 'stop': {
    const id = args[1];
    if (!id) {
      console.error('ERROR: specify job ID or "all"');
      process.exit(1);
    }
    const jobs = loadJobs();
    let count = 0;
    for (const j of jobs) {
      if (id === 'all' || j.id === id) {
        j.active = false;
        count++;
      }
    }
    saveJobs(jobs);
    console.log(`OK: Stopped ${count} job(s)`);
    break;
  }

  case 'start': {
    const id = args[1];
    if (!id) {
      console.error('ERROR: specify job ID');
      process.exit(1);
    }
    const jobs = loadJobs();
    const job = jobs.find(j => j.id === id);
    if (!job) {
      console.error(`ERROR: Job ${id} not found`);
      process.exit(1);
    }
    job.active = true;
    saveJobs(jobs);
    console.log(`OK: Job ${id} restarted`);
    break;
  }

  case 'remove': {
    const id = args[1];
    if (!id) {
      console.error('ERROR: specify job ID');
      process.exit(1);
    }
    let jobs = loadJobs();
    const before = jobs.length;
    jobs = jobs.filter(j => j.id !== id);
    saveJobs(jobs);
    console.log(jobs.length < before ? `OK: Job ${id} removed` : `ERROR: Job ${id} not found`);
    break;
  }

  case 'status': {
    const jobs = loadJobs();
    const active = jobs.filter(j => j.active);
    const inactive = jobs.filter(j => !j.active);
    console.log(`Active: ${active.length}, Stopped: ${inactive.length}, Total: ${jobs.length}`);
    for (const j of active) {
      console.log(`  🟢 ${j.id}: ${j.fromCity || j.from} → ${j.toCity || j.to} | Min: ${j.minPrice ? j.minPrice + ' ₽' : 'n/a'} | Last check: ${j.lastCheck || 'never'}`);
    }
    break;
  }

  default:
    printUsage();
}
