/** @file Plain text for reports, logs and model input. */
import { stripVTControlCharacters } from 'node:util';

/**
 * Remove terminal controls and collapse whitespace before truncating a field.
 *
 * @param {unknown} value - Value from a provider or external service.
 * @param {number} width - Maximum length in UTF-16 code units.
 * @returns {string | null} Single-line text or null for a missing or empty value.
 */
export function field(value, width) {
  if (typeof value !== 'string') return null;
  return stripVTControlCharacters(value).replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim().slice(0, width) || null;
}
