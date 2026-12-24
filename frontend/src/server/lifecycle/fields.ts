/**
 * Reading one field at a time from a request body (or a backup file). Every reader answers
 * `undefined` when the field wasn't sent, so a PUT changes only what it carries, and throws a 422
 * naming the field when the value is wrong.
 */
import { parseDate } from '../deadlines';
import { HttpError } from '../errors';
import { wellFormed } from '../services/ai';
import { centsField } from './money';
import type { BaseRecord } from './types';

export type Body = Record<string, unknown>;

export const isObject = (value: unknown): value is Body => value !== null && typeof value === 'object' && !Array.isArray(value);

const bad = (field: string, must: string) => new HttpError(422, `"${field}" must be ${must}.`);

/** Text without control characters or broken surrogates; line breaks kept. */
const tidy = (value: string) => wellFormed(value.replace(/\r\n?/g, '\n').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')).trim();

/** Optional text: trimmed, and null when blank. */
export function textField(body: Body, field: string, max = 300): string | null | undefined {
  const value = body[field];
  if (value === undefined) return undefined;
  if (value === null) return null;
  if (typeof value !== 'string') throw bad(field, 'text');
  const text = tidy(value);
  if (Array.from(text).length > max) throw new HttpError(422, `"${field}" is too long. Keep it to ${max.toLocaleString('en-US')} characters or fewer.`);
  return text || null;
}

/** Text that can't be blank once it is sent. */
export function nameField(body: Body, field: string, max = 300): string | undefined {
  const value = textField(body, field, max);
  if (value === null) throw new HttpError(422, `"${field}" can't be blank.`);
  return value;
}

export function choiceField<T extends string>(body: Body, field: string, choices: readonly T[]): T | undefined {
  const value = body[field];
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !(choices as readonly string[]).includes(value)) throw bad(field, `one of: ${choices.join(', ')}`);
  return value as T;
}

export function dateValue(value: unknown, field: string): string | null {
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || parseDate(value) !== value || value < '1900-01-01' || value > '2200-12-31') {
    throw bad(field, 'a real date written as YYYY-MM-DD');
  }
  return value;
}

export const dateField = (body: Body, field: string): string | null | undefined =>
  body[field] === undefined ? undefined : dateValue(body[field], field);

export const moneyField = (body: Body, field: string): number | null | undefined =>
  body[field] === undefined ? undefined : centsField(body[field], field);

export function numberField(body: Body, field: string, max: number): number | null | undefined {
  const value = body[field];
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > max) throw bad(field, `a number from 0 to ${max.toLocaleString('en-US')}`);
  return value;
}

export function textListField(body: Body, field: string, maxItems: number, maxChars: number): string[] | undefined {
  const value = body[field];
  if (value === undefined) return undefined;
  if (value === null) return [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) throw bad(field, 'a list of text');
  const items = Array.from(new Set(value.map((item: string) => tidy(item)).filter(Boolean)));
  if (items.length > maxItems) throw new HttpError(422, `"${field}" can hold ${maxItems} entries at most.`);
  if (items.some((item) => Array.from(item).length > maxChars)) throw new HttpError(422, `Each entry in "${field}" must be ${maxChars} characters or fewer.`);
  return items;
}

/** An id, or null for "none". Whether it exists is the caller's check. */
export function idField(body: Body, field: string): string | null | undefined {
  const value = body[field];
  if (value === undefined) return undefined;
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > 200) throw bad(field, 'an id');
  return value;
}

/** The version the caller read (null when they didn't send one). */
export function versionField(body: Body): number | null {
  const value = body.version;
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0) throw bad('version', 'the whole number you read');
  return value;
}

/** Only the fields that were sent. */
export function sent<T extends object>(fields: T): { [K in keyof T]?: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as { [K in keyof T]?: Exclude<T[K], undefined> };
}

/** The names of the fields whose values differ, in words: ["total cost", "need"]. */
export function changedFields<T extends BaseRecord>(before: T, after: T): string[] {
  return (Object.keys(after) as Array<keyof T & string>)
    .filter((field) => !['id', 'schema', 'version', 'created_at', 'updated_at', 'history', 'key'].includes(field))
    .filter((field) => JSON.stringify(before[field] ?? null) !== JSON.stringify(after[field] ?? null))
    .map((field) => field.replace(/_(id|cents)$/, '').replace(/_/g, ' '));
}

/** The most records one list may hold: far past real use, and it keeps a list readable in one request. */
export const MAX_LIST = 3000;

export function assertRoom(items: unknown[], what: string): void {
  if (items.length >= MAX_LIST) throw new HttpError(422, `You already have ${MAX_LIST.toLocaleString('en-US')} ${what}, the most GrantFinder keeps. Delete some you no longer need, then try again.`);
}

/** "2 projects and 1 award", or '' when every count is zero. */
export function countWords(counts: Array<[number, string]>): string {
  const parts = counts.filter(([count]) => count > 0).map(([count, noun]) => `${count} ${noun}${count === 1 ? '' : 's'}`);
  return parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : (parts[0] ?? '');
}
