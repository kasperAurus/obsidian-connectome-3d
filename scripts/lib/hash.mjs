import { createHash } from 'node:crypto';

export function sha256Hex(text) {
  return createHash('sha256').update(String(text ?? ''), 'utf8').digest('hex');
}

export function normalizeContent(raw) {
  return String(raw ?? '')
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function contentSha256(raw) {
  return sha256Hex(normalizeContent(raw));
}

export function splitParagraphs(raw) {
  const body = String(raw ?? '').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n?/, '');
  return body
    .split(/\n\s*\n/)
    .map((p) => normalizeContent(p))
    .filter((p) => p.length >= 40);
}
