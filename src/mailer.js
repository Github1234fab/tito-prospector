import nodemailer from 'nodemailer';
import { config } from './config.js';
import { getRemainingDailyQuota } from './store.js';

let cachedTransporter = null;

function createTransporter() {
  if (cachedTransporter) return cachedTransporter;

  if (!config.smtp.user || !config.smtp.pass) {
    throw new Error(
      'Identifiants SMTP Hostinger manquants dans .env (SMTP_USER et SMTP_PASS requis).'
    );
  }

  cachedTransporter = nodemailer.createTransport({
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure, // true pour port 465 (Hostinger SSL), false pour 587 (STARTTLS)
    auth: {
      user: config.smtp.user,
      pass: config.smtp.pass,
    },
    tls: {
      minVersion: 'TLSv1.2',
    },
  });

  return cachedTransporter;
}

/**
 * Vérifie la connexion et l'authentification SMTP Hostinger sans envoyer d'email.
 */
export async function verifySmtpConnection() {
  const transporter = createTransporter();
  await transporter.verify();
  return {
    host: config.smtp.host,
    port: config.smtp.port,
    secure: config.smtp.secure,
    user: config.smtp.user,
  };
}

/**
 * Envoie un email en TEXTE BRUT UNIQUEMENT (text/plain) via SMTP Hostinger,
 * avec vérification stricte du plafond quotidien (15-20 mails/jour max).
 *
 * @param {object} params
 * @param {string} params.to
 * @param {string} params.subject
 * @param {string} params.text
 * @param {boolean} [params.dryRun]
 */
export async function sendPlainTextEmail({ to, subject, text, dryRun = config.limits.dryRun }) {
  const quota = getRemainingDailyQuota();
  if (!dryRun && quota.remaining <= 0) {
    throw new Error(
      `Plafond quotidien atteint (${quota.sentToday}/${quota.limit} mails envoyés aujourd'hui). Reprise demain.`
    );
  }

  const from = config.smtp.fromName
    ? `"${config.smtp.fromName}" <${config.smtp.fromEmail}>`
    : config.smtp.fromEmail;

  const mailOptions = {
    from,
    to,
    replyTo: config.smtp.replyTo,
    subject,
    text, // Texte brut uniquement : pas de champ `html` !
  };

  if (dryRun) {
    return {
      dryRun: true,
      messageId: `dry-run-${Date.now()}`,
      to,
      subject,
    };
  }

  const transporter = createTransporter();
  const info = await transporter.sendMail(mailOptions);

  return {
    dryRun: false,
    messageId: info.messageId,
    accepted: info.accepted,
    to,
    subject,
  };
}
