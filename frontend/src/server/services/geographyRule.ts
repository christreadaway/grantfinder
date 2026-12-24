/**
 * Where applicants must be, read from a grant's `geography` text and `geo_qualified` flag for one
 * applicant. Conservative on purpose: "only" and plain place lists limit; "preference", "priority"
 * and "focus" never do; anything it can't place is unknown with a question to ask.
 */
import { asString } from '../json';
import type { Applicant } from '../lifecycle/types';
import type { Grant, RuleOutcome } from '../types';
import {
  CITY_COUNTIES,
  cityKey,
  countyKey,
  dioceseKey,
  isLargeTexasCity,
  isTexasCounty,
  isTexasDiocese,
  statesIn,
  TEXAS_METROS,
  TEXAS_REGIONS,
  texasDiocesesIn,
  texasOnlyGeography,
  usStateCode,
} from './places';

export interface GeographyRead {
  outcome: RuleOutcome;
  reason: string;
  task?: string;
  /** The words that decided it. */
  words: string;
}

/** What one named scope (a diocese list, a county list, a city) says about the applicant. */
interface Scope {
  verdict: 'in' | 'out' | 'maybe' | 'need';
  /** "Travis, Williamson and Hays counties" */
  label: string;
  /** need: the fact that is missing. */
  need?: 'state' | 'county' | 'diocese' | 'city';
  /** in, but something about the place still has to be checked. */
  check?: string;
}

/** Words that make a place a preference, not a limit. */
const LEANING = /\bpreferen|\bprefer|\bpriorit|\bfocus|\bemphasis|\bprimarily\b|\bmostly\b|\bmainly\b|\bespecially\b|\bmajority\b|%\s+of\b|\btypically\b|\busually\b|\bgenerally\b|\bideal|\boccasional|\belsewhere\b/i;
const CLOSED = /\bonly\b|\blimited to\b|\brestricted to\b|\bmust\b|\bexclusively\b/i;
const OPEN_LIST = /\bincluding\b|\bincludes\b|\be\.g\.|\bsuch as\b|\bfor example\b/i;
const NATIONWIDE = /^(?:the\s+)?(?:u\.?s\.?a?\.?(?![a-z])|united states|national\b|nationally\b|nationwide\b|continental u|all (?:50 )?(?:u\.?s\.? )?states|any(?:where| state) in the u|international|global|worldwide)/i;
const TEXAS_HEAD = /^(?:(?:the )?state of |all of |any ?where in |state-?wide(?: in)?[\s,(]*|(?:catholic |private |nonprofit )*(?:organizations|nonprofits|schools|parishes|applicants) (?:located |based )?in )?(?:texas|tx)\b(?!\s+(?:hill|gulf|panhandle|count))/i;
const SERVICE_AREA = /\bservice (?:area|territor)|\bwithin \d+ miles\b|\bmetro areas? (?:where|with)\b|\bwhere [^;,.]{0,60}\boperat(?:es|ions?)\b|\bnear (?:a|an|one of|state farm|their|its)\b|\bmajor (?:employment )?hubs\b/i;

const title = (key: string) => key.replace('galveston houston', 'galveston-houston').replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
const joined = (keys: string[]) => (keys.length > 6 ? `${keys.slice(0, 6).map(title).join(', ')} and ${keys.length - 6} more` : keys.map(title).join(', '));

/** The names in "Bastrop, Hays, Travis and Williamson". */
function names(list: string): string[] {
  return list.split(/,|\/|&|\band\b|\bor\b/).map((name) => name.trim()).filter(Boolean);
}

const NAME = String.raw`[A-Z][\w.'’-]*(?:\s[A-Z][\w.'’-]*){0,2}`;
const NAME_LIST = `${NAME}(?:(?:\\s*,\\s*(?:and\\s+|or\\s+)?|\\s*[/&]\\s*|\\s+and\\s+|\\s+or\\s+)${NAME})*`;
const COUNTIES_AFTER = new RegExp(`(${NAME_LIST})\\s+[Cc]ount(?:y|ies)\\b`, 'g');
const COUNTIES_BEFORE = new RegExp(`\\b[Cc]ounties(?:\\s+of)?\\s*[:,(]?\\s*(?:including\\s+)?(${NAME_LIST})`, 'g');

/** The Texas counties a text names as counties ("Travis and Hays counties", "Seven counties: Bastrop, ..."). */
function countiesIn(text: string): string[] {
  const found = new Set<string>();
  for (const re of [COUNTIES_AFTER, COUNTIES_BEFORE]) {
    for (const match of text.matchAll(re)) {
      for (const name of names(match[1])) {
        const key = countyKey(name);
        if (key && isTexasCounty(key)) found.add(key);
      }
    }
  }
  return [...found];
}

interface Place {
  state: string | null;
  city: string | null;
  county: string | null;
  /** Home county plus counties served. */
  counties: string[];
  diocese: string | null;
}

function placeOf(applicant: Applicant): Place {
  const state = usStateCode(asString(applicant.state));
  const typed = countyKey(applicant.county);
  // A Texas "county" that isn't one (a typo) is unknown, never "the wrong county".
  const county = typed && (state !== 'TX' || isTexasCounty(typed)) ? typed : null;
  const served = (Array.isArray(applicant.service_counties) ? applicant.service_counties : []).map((name) => countyKey(name)).filter((key): key is string => key !== null);
  return { state, city: cityKey(applicant.city), county, counties: [...new Set([...(county ? [county] : []), ...served])], diocese: dioceseKey(applicant.diocese) };
}

/** Is the applicant in a named area made of these counties (a metro or a region)? */
function areaScope(label: string, area: string[], place: Place, closed: boolean): Scope {
  if (place.counties.some((county) => area.includes(county))) return { verdict: 'in', label };
  const possible = place.county ? [place.county] : place.city ? CITY_COUNTIES[place.city] ?? null : null;
  if (possible && possible.every((county) => area.includes(county))) return { verdict: 'in', label };
  if (place.state && place.state !== 'TX') return { verdict: 'out', label };
  // Out only when the applicant is certainly in another named metro area; the edges are never guessed.
  const elsewhere = possible && Object.values(TEXAS_METROS).some((metro) => possible.every((county) => metro.includes(county) && !area.includes(county)));
  if (elsewhere && closed) return { verdict: 'out', label };
  return possible ? { verdict: 'maybe', label } : { verdict: 'need', label, need: 'county' };
}

function dioceseScope(core: string, place: Place): Scope | null {
  if (!/dioces|eparch/i.test(core)) return null;
  const text = core.split(/[;()]/).filter((part) => !/\brecipients?\b/i.test(part)).join('; ');
  const found = new Set<string>();
  for (const match of text.matchAll(/(?:arch)?dioceses? of ((?:[A-Z][\w.'’-]*)(?:[- ][A-Z][\w.'’-]*){0,3})/gi)) {
    const key = dioceseKey(match[1]);
    if (!key) continue;
    const known = texasDiocesesIn(key).find((name) => key.startsWith(name));
    found.add(known ?? key.replace(/\b(?:schools?|parish(?:es)?|only|women.*)$/g, '').trim());
  }
  const listed = /\bdioceses\b/i.test(text) && CLOSED.test(text);
  if (listed) for (const key of texasDiocesesIn(text.replace(/\bcent(?:ral)? texas\b/gi, ' '))) found.add(key);
  const keys = [...found].filter(Boolean);
  if (!keys.length) return CLOSED.test(text) ? { verdict: 'maybe', label: 'certain dioceses' } : null;
  const label = `the ${keys.length > 1 ? 'dioceses' : 'Diocese'} of ${joined(keys)}`;
  if (place.diocese && keys.includes(place.diocese)) return { verdict: 'in', label };
  const allTexas = keys.every(isTexasDiocese);
  if (allTexas && place.state && place.state !== 'TX' && !/\bin texas\s*:/i.test(text)) return { verdict: 'out', label };
  if (!place.diocese) return { verdict: 'need', label, need: 'diocese' };
  const closed = CLOSED.test(text) || /^(?:the\s+|catholic schools (?:of|in) the\s+|parishes (?:of|in) the\s+)?(?:arch)?dioceses? of\b/i.test(text.trim());
  // "87 dioceses only; in Texas: Amarillo, ...": only the Texas part is listed.
  if (/\bin texas\s*:/i.test(text) && !isTexasDiocese(place.diocese)) return { verdict: 'maybe', label };
  return { verdict: closed ? 'out' : 'maybe', label };
}

function countyScope(core: string, place: Place): Scope | null {
  const counties = countiesIn(core);
  if (!counties.length) return /\bcount(?:y|ies)\b/i.test(core) ? { verdict: 'maybe', label: 'certain counties' } : null;
  const label = `${joined(counties)} ${counties.length > 1 ? 'counties' : 'County'}`;
  const others = statesIn(core);
  others.delete('TX');
  if (others.size && !(place.state === 'TX')) return { verdict: 'maybe', label };
  if (place.counties.some((county) => counties.includes(county))) {
    if (place.state && place.state !== 'TX') return { verdict: 'maybe', label };
    return /\ball or part\b|\bservice area\b/i.test(core) ? { verdict: 'in', label, check: 'Check that your address is inside the service area; it covers only part of some counties.' } : { verdict: 'in', label };
  }
  if (!place.county) return { verdict: 'need', label, need: 'county' };
  return { verdict: OPEN_LIST.test(core) ? 'maybe' : 'out', label };
}

function cityScope(core: string, place: Place): Scope | null {
  const match = /\bcity of ([A-Z][\w'’-]*(?:\s[A-Z][\w'’-]*){0,2})/i.exec(core);
  const key = match ? cityKey(match[1].replace(/\s+(?:only|full.*)$/i, '')) : null;
  if (!key || (/\bmost of the city of\b|\bcity of [^;.]*\bserved by\b/i.test(core) && !/^(?:the\s+)?city of\b/i.test(core))) return null;
  const label = `the City of ${title(key)}`;
  if (!place.city) return { verdict: 'need', label, need: 'city' };
  if (place.city === key) {
    return /\bjurisdiction\b|\bcity limits\b/i.test(core)
      ? { verdict: 'in', label, check: `Check that the project's address is inside the city limits of ${title(key)}.` }
      : { verdict: 'in', label };
  }
  const reach = CITY_COUNTIES[key];
  if (place.state && place.state !== 'TX' && reach) return { verdict: 'out', label };
  // A neighbor in the same county can have an address inside the city, so that stays a question.
  return { verdict: reach && place.county && !reach.includes(place.county) ? 'out' : 'maybe', label };
}

/** "Texas areas listed: Dallas, Fort Worth, Houston and San Antonio", "Greater Austin", "Austin metropolitan area", "Central Texas". */
function areaScopes(core: string, place: Place): Scope[] {
  const scopes: Scope[] = [];
  const listed = /\bareas? listed[^:;]*:\s*([^;()]+)/i.exec(core);
  if (listed) {
    const keys = names(listed[1]).map((name) => cityKey(name)).filter((key): key is string => key !== null);
    const label = `the listed areas (${joined(keys)})`;
    const area = keys.flatMap((key) => TEXAS_METROS[key] ?? CITY_COUNTIES[key] ?? []);
    if (place.city && keys.includes(place.city)) return [{ verdict: 'in', label }];
    const closed = /\bonly\b/i.test(core) && keys.every((key) => key in TEXAS_METROS);
    const scope = areaScope(label, area, place, closed);
    return [closed || scope.verdict !== 'out' ? scope : { verdict: 'maybe', label }];
  }
  const lower = core.toLowerCase();
  for (const [metro, area] of Object.entries(TEXAS_METROS)) {
    if (new RegExp(`\\bgreater ${metro}\\b|\\b${metro}(?:,? (?:texas|tx))? (?:metro|metropolitan)\\b|\\b${metro}[- ]area\\b`).test(lower)) {
      scopes.push(areaScope(`the ${title(metro)} area`, area, place, true));
    }
  }
  for (const [region, area] of Object.entries(TEXAS_REGIONS)) {
    if (new RegExp(`(?<!south|north)\\b${region}\\b`).test(lower)) scopes.push(areaScope(title(region), area, place, CLOSED.test(core)));
  }
  return scopes;
}

function ruralScope(core: string, place: Place): Scope | null {
  if (!/\brural\b/i.test(core)) return null;
  const label = 'rural areas';
  if (place.city && place.state === 'TX' && isLargeTexasCity(place.city)) return { verdict: 'out', label };
  return { verdict: 'maybe', label };
}

const NEED: Record<NonNullable<Scope['need']>, string> = {
  state: 'Add your state under Who can apply.',
  county: 'Add your county under Who can apply.',
  diocese: 'Add your diocese under Who can apply.',
  city: 'Add your city under Who can apply.',
};

function askFunder(words: string): string {
  return `Ask the funder whether your location counts ("${words.slice(0, 160)}").`;
}

function flagOnly(flag: string, place: Place): GeographyRead {
  const words = `Geo qualified: ${flag || 'not stated'}`;
  if (flag === 'yes') return { outcome: 'pass', reason: 'Your area qualifies, according to the grant record.', words };
  if (flag === 'yes - tx only') return { outcome: 'pass', reason: 'Open to organizations in Texas.', words };
  return {
    outcome: 'unknown',
    reason: "The grant record doesn't say where applicants must be.",
    task: place.state ? "Check the funder's site for the area it serves." : `Check the funder's site for the area it serves. ${NEED.state}`,
    words,
  };
}

export function readGeography(grant: Grant, applicant: Applicant): GeographyRead {
  const place = placeOf(applicant);
  const flag = asString(grant.geo_qualified).trim().toLowerCase();
  const text = asString(grant.geography).replace(/[–—]/g, '-').replace(/\s+/g, ' ').trim().slice(0, 600);
  const words = text || `Geo qualified: ${asString(grant.geo_qualified) || 'not stated'}`;
  const home = asString(applicant.state) || 'another state';

  if (flag === 'no') return { outcome: 'fail', reason: "This grant's geographic restriction excludes your organization per the grant database.", words: `Geo qualified: ${grant.geo_qualified}` };
  if (flag === 'yes - tx only') {
    if (place.state && place.state !== 'TX') {
      return { outcome: 'fail', reason: `Geographic restriction: this grant is limited to Texas organizations, and your organization is in ${home}.`, words };
    }
    if (!place.state) return { outcome: 'unknown', reason: 'This grant is limited to Texas, and your state is not on file.', task: NEED.state, words };
  }
  if (!text) return flagOnly(flag, place);
  if (place.state && place.state !== 'TX' && texasOnlyGeography(text, asString(applicant.city))) {
    return {
      outcome: 'fail',
      reason: `Geographic restriction: this grant is limited to Texas (where applicants must be: "${text.slice(0, 160)}"), and your organization is in ${home}.`,
      words,
    };
  }

  const except = /\b(?:except(?: for)?|excluding|not (?:available|offered|open) (?:in|to))\s+([^;().]+)/i.exec(text);
  if (except && place.state && statesIn(except[1]).has(place.state)) {
    return { outcome: 'fail', reason: `Geographic restriction: this grant leaves out your state ("${except[0].slice(0, 120)}").`, words };
  }
  const body = except ? text.replace(except[0], ' ') : text;

  // Each clause that sets a limit; a clause that only states a preference is set aside.
  const clauses = body
    .replace(/,?\s*\b(?:with\s+)?(?:a\s+)?preference (?:for|to|given)\b[^;()]*/gi, '; preference')
    .split(/[;()]|\.\s|,\s(?=but\b)/)
    .map((clause) => clause.trim())
    .filter(Boolean);
  const head = clauses[0] ?? '';
  // "Hays County priority (organizations serving Hays County ...)": the whole text describes a preference.
  const core = LEANING.test(head) ? '' : clauses.filter((clause) => !LEANING.test(clause)).join('; ');
  const local = /\bcount(?:y|ies)\b|\bdioces|\bcity of\b/i;
  const later = local.test(head)
    ? [head]
    : clauses.slice(1).filter((clause) => !LEANING.test(clause) && CLOSED.test(clause) && local.test(clause));

  if (NATIONWIDE.test(head) && !later.length) {
    if (/\bcontinental\b/i.test(text) && (place.state === 'HI' || place.state === 'AK')) {
      return { outcome: 'fail', reason: 'Geographic restriction: this grant covers the continental United States only.', words };
    }
    if (SERVICE_AREA.test(text)) {
      return { outcome: 'conditional', reason: 'Open nationally, but only near certain locations.', task: `Check that you are in range: "${text.slice(0, 200)}".`, words };
    }
    return { outcome: 'pass', reason: 'Open to applicants across the country.', words };
  }
  if (TEXAS_HEAD.test(head) && !later.length) {
    if (place.state === 'TX') return { outcome: 'pass', reason: `Open to applicants anywhere in Texas${LEANING.test(text) ? ', though the funder favors some areas' : ''}.`, words };
    if (!place.state) return { outcome: 'unknown', reason: 'This grant is limited to Texas, and your state is not on file.', task: NEED.state, words };
  }

  const scopes = [dioceseScope(core, place), countyScope(core, place), cityScope(core, place), ...areaScopes(core, place), ruralScope(core, place)].filter((scope): scope is Scope => scope !== null);
  if (LEANING.test(head)) scopes.length = 0;
  const rural = scopes.find((scope) => scope.label === 'rural areas');
  const inside = scopes.find((scope) => scope.verdict === 'in');
  const missing = scopes.find((scope) => scope.verdict === 'need');
  const outside = scopes.filter((scope) => scope.verdict === 'out');
  if (rural?.verdict === 'out') return { outcome: 'fail', reason: `Geographic restriction: this grant is for rural areas, and ${title(place.city ?? '')} is a large city.`, words };
  if (rural) return { outcome: 'unknown', reason: 'This grant is for rural areas only.', task: "Check that your address counts as rural under the funder's rule.", words };
  if (inside) {
    if (inside.check) return { outcome: 'conditional', reason: `Your location is on the grant's list (${inside.label}).`, task: inside.check, words };
    return { outcome: 'pass', reason: `Your location is on the grant's list (${inside.label}).`, words };
  }
  if (missing) return { outcome: 'unknown', reason: `This grant is limited to ${missing.label}, and your ${missing.need} is not on file.`, task: NEED[missing.need ?? 'county'], words };
  if (outside.length && outside.length === scopes.length && !SERVICE_AREA.test(core)) {
    return { outcome: 'fail', reason: `Geographic restriction: this grant is limited to ${outside[0].label}, which doesn't include you.`, words };
  }
  if (scopes.length || SERVICE_AREA.test(text)) {
    return { outcome: 'unknown', reason: 'This grant serves a specific area, and the record can\'t settle whether you are in it.', task: askFunder(text), words };
  }

  const states = statesIn(core);
  if (states.size) {
    if (!place.state) return { outcome: 'unknown', reason: 'This grant is limited to certain states, and your state is not on file.', task: NEED.state, words };
    if (states.has(place.state)) return { outcome: 'pass', reason: 'Your state is one the grant covers.', words };
    if (!OPEN_LIST.test(core) && !/\boutside\b|\bnot\b/i.test(core)) return { outcome: 'fail', reason: `Geographic restriction: this grant doesn't cover ${home} ("${text.slice(0, 160)}").`, words };
  }
  // Only a preference is stated: in it is a yes, out of it is a question.
  const favored = countiesIn(text);
  if (favored.length && place.counties.some((county) => favored.includes(county))) return { outcome: 'pass', reason: `You are in ${joined(favored)} County, the area this funder favors.`, words };
  if (LEANING.test(text)) return { outcome: 'unknown', reason: 'The funder favors a certain area and funds others only sometimes.', task: askFunder(text), words };
  return { outcome: 'unknown', reason: "The grant record's location rule is not clear.", task: askFunder(text), words };
}
