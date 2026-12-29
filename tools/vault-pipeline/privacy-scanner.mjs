#!/usr/bin/env node
/**
 * Escáner automático de privacidad y secretos (100% local, cero red).
 * Uso como librería: `scanText(text)`, `redactSensitive(text)`
 * Uso como hook pre-Git: `node tools/vault-pipeline/privacy-scanner.mjs --git-staged`
 */

import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

/** Reglas de detección (severity: 'secret' se redacta/bloquea siempre; 'pii' se reporta y bloquea en Git) */
export const PRIVACY_RULES = [
  {
    id: 'private_key',
    severity: 'secret',
    regex: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/g,
  },
  {
    id: 'openai_api_key',
    severity: 'secret',
    regex: /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{24,}\b/g,
  },
  {
    id: 'google_api_key',
    severity: 'secret',
    regex: /\bAIza[0-9A-Za-z_-]{35}\b/g,
  },
  {
    id: 'github_token',
    severity: 'secret',
    regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}\b/g,
  },
  {
    id: 'slack_token',
    severity: 'secret',
    regex: /\bxox[baprs]-[0-9A-Za-z-]{18,}\b/g,
  },
  {
    id: 'aws_access_key',
    severity: 'secret',
    regex: /\bAKIA[0-9A-Z]{16}\b/g,
  },
  {
    id: 'jwt_token',
    severity: 'secret',
    regex: /\beyJ[A-Za-z0-9_-]{12,}\.eyJ[A-Za-z0-9_-]{12,}\.[A-Za-z0-9_-]{12,}\b/g,
  },
  {
    id: 'email',
    severity: 'pii',
    regex: /\b[A-Za-z0-9._%+-]{2,}@(?!example\.com\b|test\.com\b|localhost\b)[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
  {
    id: 'phone',
    severity: 'pii',
    regex: /(?<!\d)(?:\+\d{1,3}[\s.-]?)?(?:\(\d{2,4}\)[\s.-]?|\d{2,3}[\s.-])\d{3,4}[\s.-]\d{4}(?!\d)/g,
  },
  {
    id: 'curp_mx',
    severity: 'pii',
    regex: /\b[A-Z]{4}\d{6}[HM][A-Z]{5}[A-Z0-9]\d\b/g,
  },
  {
    id: 'card_number',
    severity: 'secret',
    regex: /\b(?:4\d{3}|5[1-5]\d{2}|3[47]\d{2}|6011)[\s-]?\d{4}[\s-]?\d{4}[\s-]?\d{3,4}\b/g,
  },
  {
    id: 'iban_account',
    severity: 'secret',
    regex: /\b[A-Z]{2}\d{2}[\s-]?(?:[A-Z0-9]{4}[\s-]?){2,6}[A-Z0-9]{1,4}\b/g,
  },
];

function passesLuhn(raw) {
  const digits = raw.replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

function passesIbanMod97(raw) {
  const clean = raw.replace(/[\s-]+/g, '').toUpperCase();
  if (clean.length < 15 || clean.length > 34) return false;
  if (!/^[A-Z]{2}\d{2}[A-Z0-9]+$/.test(clean)) return false;
  const rearranged = clean.slice(4) + clean.slice(0, 4);
  let rem = 0;
  for (let i = 0; i < rearranged.length; i++) {
    const code = rearranged.charCodeAt(i);
    if (code >= 48 && code <= 57) {
      rem = (rem * 10 + (code - 48)) % 97;
    } else if (code >= 65 && code <= 90) {
      const val = code - 55; // A=10 .. Z=35
      rem = (rem * 100 + val) % 97;
    } else {
      return false;
    }
  }
  return rem === 1;
}

/**
 * Escanea texto y devuelve únicamente conteos agregados (nunca devuelve secretos en claro).
 */
export function scanText(text) {
  const counts = {};
  let total = 0;
  let secretTotal = 0;

  if (!text) {
    return { hasFindings: false, hasSecrets: false, total: 0, secretTotal: 0, counts };
  }

  for (const rule of PRIVACY_RULES) {
    rule.regex.lastIndex = 0;
    let m;
    let c = 0;
    while ((m = rule.regex.exec(text)) !== null) {
      if (rule.id === 'card_number' && !passesLuhn(m[0])) continue;
      if (rule.id === 'iban_account' && !passesIbanMod97(m[0])) continue;
      c++;
    }
    if (c > 0) {
      counts[rule.id] = c;
      total += c;
      if (rule.severity === 'secret') secretTotal += c;
    }
  }

  return {
    hasFindings: total > 0,
    hasSecrets: secretTotal > 0,
    total,
    secretTotal,
    counts,
  };
}

/**
 * Redacta secretos (y opcionalmente PII) antes de escribir texto en la bóveda.
 */
export function redactSensitive(text, { redactPii = false } = {}) {
  if (!text) return { text: '', redactedCount: 0 };
  let out = text;
  let redactedCount = 0;

  for (const rule of PRIVACY_RULES) {
    if (!redactPii && rule.severity !== 'secret') continue;
    rule.regex.lastIndex = 0;
    out = out.replace(rule.regex, (match) => {
      if (rule.id === 'card_number' && !passesLuhn(match)) return match;
      if (rule.id === 'iban_account' && !passesIbanMod97(match)) return match;
      redactedCount++;
      return `[REDACTED:${rule.id.toUpperCase()}]`;
    });
  }

  return { text: out, redactedCount };
}

/**
 * Modo hook pre-commit de Git: escanea todos los archivos staged y bloquea si detecta secretos o PII.
 */
function runGitStagedScan() {
  const stagedRaw = execFileSync(
    'git',
    ['diff', '--cached', '--name-only', '--diff-filter=ACMR'],
    { encoding: 'utf8' },
  );
  const files = stagedRaw
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  let blocked = 0;
  for (const relPath of files) {
    // Evitar escanear las propias expresiones regulares del escáner
    if (relPath.replaceAll('\\', '/').endsWith('tools/vault-pipeline/privacy-scanner.mjs')) {
      continue;
    }
    if (/\.(png|jpg|jpeg|webp|gif|zip|bin|sqlite|db|woff2?)$/i.test(relPath)) continue;
    const abs = path.resolve(process.cwd(), relPath);
    if (!fs.existsSync(abs)) continue;
    const stat = fs.statSync(abs);
    if (stat.size > 4 * 1024 * 1024) continue;

    const content = fs.readFileSync(abs, 'utf8');
    const res = scanText(content);
    if (res.hasFindings) {
      blocked++;
      console.error(`[PRIVACY-GUARD] Bloqueado "${relPath}": ${JSON.stringify(res.counts)}`);
    }
  }

  if (blocked > 0) {
    console.error(
      `\n[PRIVACY-GUARD] Commit bloqueado: ${blocked} archivo(s) contienen posibles secretos o PII.`,
    );
    process.exit(1);
  }
  console.log(`[PRIVACY-GUARD] OK (${files.length} archivo(s) staged verificados).`);
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain && process.argv.includes('--git-staged')) {
  runGitStagedScan();
}
