// src/utils/contentValidation.ts
import { HttpError } from '../middleware/errorHandler';

/**
 * Keys that, used as an object index, would reach the prototype chain instead
 * of creating a plain own property. Any route that does `content[key] = ...`
 * with a client-supplied key must reject these first.
 */
const UNSAFE_CONTENT_KEYS = ['__proto__', 'constructor', 'prototype'];

/** Throws HttpError(400, INVALID_KEY) for a key that would pollute the prototype. */
export function assertSafeContentKey(key: string): void {
  if (UNSAFE_CONTENT_KEYS.includes(key)) {
    throw new HttpError(400, 'INVALID_KEY', 'Clé invalide');
  }
}

/**
 * Throws HttpError(400, INVALID_LANG) for a language the project does not
 * declare. Guards both against writing content under a bogus language and
 * against a traversal-shaped `lang` reaching the filesystem layer.
 */
export function assertKnownLang(lang: string, languages: string[]): void {
  if (!languages.includes(lang)) {
    throw new HttpError(400, 'INVALID_LANG', 'Langue non autorisée');
  }
}
