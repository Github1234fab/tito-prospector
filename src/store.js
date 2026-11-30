import fs from 'node:fs';
import path from 'node:path';
import { config } from './config.js';

const PROSPECTS_FILE = path.join(config.dataDir, 'prospects.json');
const SENT_LOG_FILE = path.join(config.dataDir, 'sent_log.json');
const OPTOUT_FILE = path.join(config.dataDir, 'optout.json');

function ensureDataDir() {
  if (!fs.existsSync(config.dataDir)) {
    fs.mkdirSync(config.dataDir, { recursive: true });
  }
}

function readJson(filePath, fallback) {
  ensureDataDir();
  if (!fs.existsSync(filePath)) return fallback;
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch {
    return fallback;
  }
}

function writeJson(filePath, data) {
  ensureDataDir();
  fs.writeFileSync(filePath, JSON.stringify(data, null, 2), 'utf8');
}

export function getTodayKey() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function loadProspects() {
  return readJson(PROSPECTS_FILE, []);
}

export function saveProspects(prospects) {
  writeJson(PROSPECTS_FILE, prospects);
}

export function loadSentLog() {
  return readJson(SENT_LOG_FILE, []);
}

export function appendSentLog(entry) {
  const log = loadSentLog();
  log.push({
    ...entry,
    date: getTodayKey(),
    sentAt: new Date().toISOString(),
  });
  writeJson(SENT_LOG_FILE, log);
}

export function loadOptOut() {
  return readJson(OPTOUT_FILE, { emails: [], domains: [], sirens: [] });
}

export function addOptOut({ email, website, siren, reason = 'manual' }) {
  const optout = loadOptOut();
  if (email) {
    const clean = email.toLowerCase().trim();
    if (!optout.emails.includes(clean)) optout.emails.push(clean);
  }
  if (website) {
    try {
      const domain = new URL(website).hostname.toLowerCase().replace(/^www\./, '');
      if (domain && !optout.domains.includes(domain)) optout.domains.push(domain);
    } catch {
      // ignore
    }
  }
  if (siren) {
    if (!optout.sirens.includes(siren)) optout.sirens.push(siren);
  }
  optout.updatedAt = new Date().toISOString();
  optout.lastReason = reason;
  writeJson(OPTOUT_FILE, optout);
}

export function isOptedOut({ email, website, siren }) {
  const optout = loadOptOut();
  if (siren && optout.sirens.includes(siren)) return true;
  if (email && optout.emails.includes(email.toLowerCase().trim())) return true;
  if (website) {
    try {
      const domain = new URL(website).hostname.toLowerCase().replace(/^www\./, '');
      if (domain && optout.domains.includes(domain)) return true;
    } catch {
      // ignore
    }
  }
  return false;
}

export function isAlreadyContacted({ email, siren }) {
  const log = loadSentLog();
  const cleanEmail = email ? email.toLowerCase().trim() : '';
  return log.some(
    (entry) =>
      (cleanEmail && entry.to?.toLowerCase() === cleanEmail) ||
      (siren && entry.siren && entry.siren === siren)
  );
}

export function getSentTodayCount() {
  const today = getTodayKey();
  const log = loadSentLog();
  return log.filter((entry) => entry.date === today && !entry.dryRun).length;
}

export function getRemainingDailyQuota() {
  const sentToday = getSentTodayCount();
  const limit = Math.min(config.limits.maxDailyEmails, config.limits.hardDailyLimit);
  return {
    sentToday,
    limit,
    remaining: Math.max(0, limit - sentToday),
  };
}

export function upsertProspect(prospect) {
  const list = loadProspects();
  const idx = list.findIndex(
    (p) =>
      (prospect.siren && p.siren === prospect.siren) ||
      (prospect.email && p.email && p.email.toLowerCase() === prospect.email.toLowerCase()) ||
      p.id === prospect.id
  );
  if (idx >= 0) {
    list[idx] = { ...list[idx], ...prospect, updatedAt: new Date().toISOString() };
  } else {
    list.push(prospect);
  }
  saveProspects(list);
}

export function getStats() {
  const prospects = loadProspects();
  const quota = getRemainingDailyQuota();
  const optout = loadOptOut();
  const sentLog = loadSentLog();

  const byStatus = prospects.reduce((acc, p) => {
    acc[p.status] = (acc[p.status] || 0) + 1;
    return acc;
  }, {});

  const byTarget = prospects.reduce((acc, p) => {
    acc[p.target] = (acc[p.target] || 0) + 1;
    return acc;
  }, {});

  return {
    quota,
    totalProspects: prospects.length,
    totalSentAllTime: sentLog.filter((e) => !e.dryRun).length,
    byStatus,
    byTarget,
    optoutCount: optout.emails.length + optout.domains.length + optout.sirens.length,
  };
}
