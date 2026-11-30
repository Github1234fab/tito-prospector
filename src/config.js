import 'dotenv/config';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT_DIR = path.resolve(__dirname, '..');

// Plafond absolu de sécurité pour préserver la délivrabilité du domaine
export const HARD_DAILY_LIMIT = 20;

const parsedDailyLimit = Number.parseInt(process.env.MAX_DAILY_EMAILS || '15', 10);
const safeDailyLimit = Number.isFinite(parsedDailyLimit)
  ? Math.max(1, Math.min(parsedDailyLimit, HARD_DAILY_LIMIT))
  : 15;

const parsedDelay = Number.parseInt(process.env.MIN_DELAY_BETWEEN_EMAILS_SEC || '45', 10);
const safeDelaySec = Number.isFinite(parsedDelay) ? Math.max(5, parsedDelay) : 45;

export const config = {
  rootDir: ROOT_DIR,
  dataDir: path.join(ROOT_DIR, 'data'),

  product: {
    name: 'Tito',
    url: 'https://tito-gestion.com',
    tagline: 'La comptabilité sans jargon',
    senderName: process.env.SMTP_FROM_NAME || 'Fabien Marceau',
  },

  smtp: {
    host: process.env.SMTP_HOST || 'smtp.hostinger.com',
    port: Number.parseInt(process.env.SMTP_PORT || '465', 10),
    secure: (process.env.SMTP_SECURE || 'true').toLowerCase() === 'true',
    user: process.env.SMTP_USER || 'tito@fabienmarceau.com',
    pass: process.env.SMTP_PASS || '',
    fromName: process.env.SMTP_FROM_NAME || 'Fabien Marceau',
    fromEmail: process.env.SMTP_FROM_EMAIL || process.env.SMTP_USER || 'tito@fabienmarceau.com',
    replyTo: process.env.SMTP_REPLY_TO || process.env.SMTP_USER || 'tito@fabienmarceau.com',
  },

  ai: {
    provider: (process.env.AI_PROVIDER || '').trim().toLowerCase(),
    geminiApiKey: (process.env.GEMINI_API_KEY || '').trim(),
    geminiModel: (process.env.GEMINI_MODEL || 'gemini-3.8-flash').trim(),
    openaiApiKey: (process.env.OPENAI_API_KEY || '').trim(),
    openaiModel: (process.env.OPENAI_MODEL || 'gpt-4o-mini').trim(),
    anthropicApiKey: (process.env.ANTHROPIC_API_KEY || '').trim(),
    anthropicModel: (process.env.ANTHROPIC_MODEL || 'claude-3-5-haiku-latest').trim(),
  },

  search: {
    braveApiKey: (process.env.BRAVE_SEARCH_API_KEY || '').trim(),
    serperApiKey: (process.env.SERPER_API_KEY || '').trim(),
  },

  limits: {
    maxDailyEmails: safeDailyLimit,
    hardDailyLimit: HARD_DAILY_LIMIT,
    minDelayBetweenEmailsSec: safeDelaySec,
    dryRun: (process.env.DRY_RUN || 'false').toLowerCase() === 'true',
  },
};

export function resolveAiProvider() {
  const { provider, geminiApiKey, openaiApiKey, anthropicApiKey } = config.ai;
  if (provider === 'gemini' && geminiApiKey) return 'gemini';
  if (provider === 'openai' && openaiApiKey) return 'openai';
  if (provider === 'anthropic' && anthropicApiKey) return 'anthropic';

  if (geminiApiKey) return 'gemini';
  if (openaiApiKey) return 'openai';
  if (anthropicApiKey) return 'anthropic';
  return null;
}
