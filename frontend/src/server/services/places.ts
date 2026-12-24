/**
 * Places in grant rules: US states, Texas dioceses, counties, cities and regions. Plain lookups and
 * readers with no storage; what they mean for one applicant is decided in geographyRule.ts.
 */
import { asString } from '../json';

export const US_STATES: Array<[string, string]> = [
  ['AL', 'alabama'], ['AK', 'alaska'], ['AZ', 'arizona'], ['AR', 'arkansas'], ['CA', 'california'],
  ['CO', 'colorado'], ['CT', 'connecticut'], ['DE', 'delaware'], ['FL', 'florida'], ['GA', 'georgia'],
  ['HI', 'hawaii'], ['ID', 'idaho'], ['IL', 'illinois'], ['IN', 'indiana'], ['IA', 'iowa'],
  ['KS', 'kansas'], ['KY', 'kentucky'], ['LA', 'louisiana'], ['ME', 'maine'], ['MD', 'maryland'],
  ['MA', 'massachusetts'], ['MI', 'michigan'], ['MN', 'minnesota'], ['MS', 'mississippi'], ['MO', 'missouri'],
  ['MT', 'montana'], ['NE', 'nebraska'], ['NV', 'nevada'], ['NH', 'new hampshire'], ['NJ', 'new jersey'],
  ['NM', 'new mexico'], ['NY', 'new york'], ['NC', 'north carolina'], ['ND', 'north dakota'], ['OH', 'ohio'],
  ['OK', 'oklahoma'], ['OR', 'oregon'], ['PA', 'pennsylvania'], ['RI', 'rhode island'], ['SC', 'south carolina'],
  ['SD', 'south dakota'], ['TN', 'tennessee'], ['TX', 'texas'], ['UT', 'utah'], ['VT', 'vermont'],
  ['VA', 'virginia'], ['WA', 'washington'], ['WV', 'west virginia'], ['WI', 'wisconsin'], ['WY', 'wyoming'],
  ['DC', 'district of columbia'], ['DC', 'washington dc'], ['PR', 'puerto rico'], ['GU', 'guam'],
  ['VI', 'virgin islands'], ['VI', 'us virgin islands'], ['AS', 'american samoa'], ['MP', 'northern mariana islands'],
];
const STATE_CODES = new Set(US_STATES.map(([code]) => code));
const STATE_BY_NAME = new Map(US_STATES.map(([code, name]) => [name, code]));

/** "Texas", "TX", "tx.", "Texas, USA", "TX - Diocese of X" -> "TX". Anything else -> null. */
export function usStateCode(value: string): string | null {
  const cleaned = value.toLowerCase().replace(/\./g, '').trim();
  const whole = cleaned.replace(/,/g, ' ').replace(/\s+/g, ' ').trim();
  const head = cleaned.split(/[,(/]|\s[-–]\s/)[0].replace(/\s+/g, ' ').trim();
  for (const candidate of [whole, head]) {
    if (/^[a-z]{2}$/.test(candidate) && STATE_CODES.has(candidate.toUpperCase())) return candidate.toUpperCase();
    const byName = STATE_BY_NAME.get(candidate);
    if (byName) return byName;
  }
  return null;
}

const TEXAS_COUNTIES = new Set(
  (
    'anderson,andrews,angelina,aransas,archer,armstrong,atascosa,austin,bailey,bandera,bastrop,baylor,bee,bell,bexar,blanco,' +
    'borden,bosque,bowie,brazoria,brazos,brewster,briscoe,brooks,brown,burleson,burnet,caldwell,calhoun,callahan,cameron,camp,' +
    'carson,cass,castro,chambers,cherokee,childress,clay,cochran,coke,coleman,collin,collingsworth,colorado,comal,comanche,' +
    'concho,cooke,coryell,cottle,crane,crockett,crosby,culberson,dallam,dallas,dawson,deaf smith,delta,denton,dewitt,dickens,' +
    'dimmit,donley,duval,eastland,ector,edwards,ellis,el paso,erath,falls,fannin,fayette,fisher,floyd,foard,fort bend,' +
    'franklin,freestone,frio,gaines,galveston,garza,gillespie,glasscock,goliad,gonzales,gray,grayson,gregg,grimes,guadalupe,' +
    'hale,hall,hamilton,hansford,hardeman,hardin,harris,harrison,hartley,haskell,hays,hemphill,henderson,hidalgo,hill,hockley,' +
    'hood,hopkins,houston,howard,hudspeth,hunt,hutchinson,irion,jack,jackson,jasper,jeff davis,jefferson,jim hogg,jim wells,' +
    'johnson,jones,karnes,kaufman,kendall,kenedy,kent,kerr,kimble,king,kinney,kleberg,knox,lamar,lamb,lampasas,la salle,' +
    'lavaca,lee,leon,liberty,limestone,lipscomb,live oak,llano,loving,lubbock,lynn,mcculloch,mclennan,mcmullen,madison,marion,' +
    'martin,mason,matagorda,maverick,medina,menard,midland,milam,mills,mitchell,montague,montgomery,moore,morris,motley,' +
    'nacogdoches,navarro,newton,nolan,nueces,ochiltree,oldham,orange,palo pinto,panola,parker,parmer,pecos,polk,potter,' +
    'presidio,rains,randall,reagan,real,red river,reeves,refugio,roberts,robertson,rockwall,runnels,rusk,sabine,san augustine,' +
    'san jacinto,san patricio,san saba,schleicher,scurry,shackelford,shelby,sherman,smith,somervell,starr,stephens,sterling,' +
    'stonewall,sutton,swisher,tarrant,taylor,terrell,terry,throckmorton,titus,tom green,travis,trinity,tyler,upshur,upton,' +
    'uvalde,val verde,van zandt,victoria,walker,waller,ward,washington,webb,wharton,wheeler,wichita,wilbarger,willacy,' +
    'williamson,wilson,winkler,wise,wood,yoakum,young,zapata,zavala'
  ).split(','),
);

/** "De Witt", "LaSalle" and "Mc Lennan" are the same counties as "dewitt", "la salle" and "mclennan". */
const TEXAS_BY_LETTERS = new Map([...TEXAS_COUNTIES].map((name) => [name.replace(/ /g, ''), name]));

/** "Travis County", "travis co." -> "travis". Empty -> null. */
export function countyKey(value: string | null | undefined): string | null {
  const words = asString(value).toLowerCase().replace(/[^a-z' -]/g, ' ').replace(/\b(?:county|counties|co)\b/g, ' ').replace(/\s+/g, ' ').trim();
  // "Travis, Texas" is Travis, but Oklahoma and Missouri each have a Texas County.
  const key = words.replace(/ (?:texas|tx)$/, '');
  return TEXAS_BY_LETTERS.get(key.replace(/[ '-]/g, '')) ?? (key || null);
}

export function isTexasCounty(key: string): boolean {
  return TEXAS_COUNTIES.has(key);
}

// -----------------------------------------------------------------------------
// Texas-only geography (the starter database is Texas-heavy)
// -----------------------------------------------------------------------------

/** Catholic dioceses in Texas (each name is unique among U.S. dioceses). */
const TEXAS_DIOCESES =
  'austin|amarillo|beaumont|brownsville|corpus christi|dallas|el paso|fort worth|galveston[- ]houston|laredo|lubbock|san angelo|san antonio|tyler|victoria';
/** Texas cities a geography names as "City of X" or "Greater X". */
const TEXAS_CITIES =
  'austin|houston|dallas|san antonio|fort worth|el paso|corpus christi|laredo|lubbock|amarillo|round rock|cedar park|pflugerville|san marcos|waco|killeen|mcallen|brownsville|college station|leander';
/** County names found only in Texas (Williamson, Caldwell, Harris... exist in other states too, so they don't count alone). */
const TEXAS_ONLY_COUNTIES = 'travis|hays|bastrop|burnet|blanco|llano|bexar|tarrant|comal|nueces|fort bend|mclennan';

/** Words that say a geography is not limited to Texas (or only leans toward it): never ruled out on these. */
const NOT_ONLY_TEXAS =
  /\bnational|\bnationwide\b|\bnation\b|united states|\bu\.s\.|\busa\b|\bstates\b|\banywhere\b|outside (?:of )?texas|\balso\b|\bfocus|\bpriorit|\bprimarily\b|\bmostly\b|\bmainly\b|\bpreferen|\bprefer|\bemphasis\b|\bespecially\b|\btypically\b|\busually\b|\bgenerally\b|\bmajority\b|\boccasional|\bbeyond\b|\binternational\b|\bglobal\b|\bworldwide\b/;
const OTHER_STATE_NAMES = new RegExp(
  `\\b(?:${[...new Set(US_STATES.map(([, name]) => name).filter((name) => name !== 'texas'))].join('|')})\\b`,
);
/** Two-letter codes of other states, in capitals and standing alone ("Austin, MN", "(AL, CA, TX)"). */
const OTHER_STATE_CODES = new RegExp(`(?<![A-Za-z])(?:${[...STATE_CODES].filter((code) => code !== 'TX').join('|')})(?![A-Za-z])`);

const TEXAS_ONLY_PATTERNS: RegExp[] = [
  // "Texas", "Texas only", "TX", "Central Texas: Travis, ...", "the Texas Hill Country"
  /^(?:the\s+)?(?:(?:central|north|south|east|west|northeast|northwest|southeast|southwest|north central|south central|far west|deep south|coastal|rural|greater)\s+)?(?:texas|tx)\b/,
  // "Statewide (Texas)"
  /^state-?wide\b[^;]*\b(?:texas|tx)\b/,
  /\btexas only\b|\bonly (?:in|within|for) texas\b|\blimited to texas\b|\bmust be (?:located |based )?in texas\b/,
  // "Diocese of Austin only", "Catholic schools of the Diocese of Austin only", "Archdiocese of San Antonio and Diocese of El Paso only"
  new RegExp(`\\b(?:arch)?diocese of (?:${TEXAS_DIOCESES})\\b[^;()]*?\\bonly\\b`),
  // A geography that IS a Texas diocese: "Diocese of Austin (chapters in ...)"
  new RegExp(`^(?:the\\s+)?(?:arch)?diocese of (?:${TEXAS_DIOCESES})\\b`),
  // "Travis, Williamson, Hays counties", "73 Texas counties"
  new RegExp(`\\b(?:${TEXAS_ONLY_COUNTIES})\\b[^;]*\\bcount(?:y|ies)\\b|\\bcount(?:y|ies)\\b[^;]*\\b(?:${TEXAS_ONLY_COUNTIES})\\b|\\btexas count(?:y|ies)\\b`),
];
/** "City of Austin", "Greater Houston": a place name other states share, so it doesn't count when the organization's own city has that name. */
const TEXAS_CITY_PATTERN = new RegExp(`\\bcity of (${TEXAS_CITIES})\\b|^(?:the\\s+)?greater (${TEXAS_CITIES})\\b`);

/**
 * True when a grant's geography clearly limits it to Texas or a Texas place: "Texas", "Central
 * Texas", "Diocese of Austin only", "City of Austin", "Travis, Williamson, Hays counties".
 * Conservative: anything that also names another state, the nation, or only a focus or priority
 * ("Texas focus with national grants", "Hays County priority") is not. `orgCity` keeps "City of
 * Austin" from ruling out a school in Austin, Minnesota.
 */
export function texasOnlyGeography(geography: string | null | undefined, orgCity = ''): boolean {
  const original = asString(geography).replace(/\s+/g, ' ').trim();
  if (!original) return false;
  const text = original.toLowerCase().replace(/[–—]/g, '-');
  if (NOT_ONLY_TEXAS.test(text) || OTHER_STATE_NAMES.test(text) || OTHER_STATE_CODES.test(original)) return false;
  if (TEXAS_ONLY_PATTERNS.some((pattern) => pattern.test(text))) return true;
  const city = TEXAS_CITY_PATTERN.exec(text);
  return Boolean(city) && (city?.[1] ?? city?.[2]) !== orgCity.trim().toLowerCase();
}

// -----------------------------------------------------------------------------
// Texas dioceses, regions and cities (what geographyRule.ts looks up)
// -----------------------------------------------------------------------------

function plain(value: string): string {
  return value.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z' ]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/** "Roman Catholic Diocese of Austin, TX", "Austin Diocese", "austin" -> "austin". Empty -> null. */
export function dioceseKey(value: string | null | undefined): string | null {
  const key = plain(asString(value))
    .replace(/\b(?:the|roman|catholic|arch ?dioceses?|dioceses?|of|texas|tx)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return key || null;
}

const TEXAS_DIOCESE_KEYS = TEXAS_DIOCESES.replace('[- ]', ' ').split('|');

export function isTexasDiocese(key: string): boolean {
  return TEXAS_DIOCESE_KEYS.includes(key);
}

/** The Texas dioceses a text names, as keys. */
export function texasDiocesesIn(text: string): string[] {
  const body = ` ${plain(text)} `;
  return TEXAS_DIOCESE_KEYS.filter((key) => body.includes(` ${key} `));
}

/** Counties that belong to a named area for certain; the area's edges are never guessed. */
export const TEXAS_METROS: Record<string, string[]> = {
  austin: ['bastrop', 'caldwell', 'hays', 'travis', 'williamson'],
  houston: ['austin', 'brazoria', 'chambers', 'fort bend', 'galveston', 'harris', 'liberty', 'montgomery', 'waller'],
  dallas: ['collin', 'dallas', 'denton', 'ellis', 'hunt', 'kaufman', 'rockwall'],
  'fort worth': ['johnson', 'parker', 'tarrant', 'wise'],
  'san antonio': ['atascosa', 'bandera', 'bexar', 'comal', 'guadalupe', 'kendall', 'medina', 'wilson'],
  'el paso': ['el paso', 'hudspeth'],
};

export const TEXAS_REGIONS: Record<string, string[]> = {
  'central texas': ['bastrop', 'bell', 'blanco', 'burnet', 'caldwell', 'coryell', 'hays', 'lee', 'llano', 'mclennan', 'milam', 'travis', 'williamson'],
  'north texas': ['collin', 'cooke', 'dallas', 'denton', 'ellis', 'grayson', 'hunt', 'johnson', 'kaufman', 'parker', 'rockwall', 'tarrant', 'wise'],
  'south texas': ['brooks', 'cameron', 'duval', 'hidalgo', 'jim hogg', 'jim wells', 'kenedy', 'kleberg', 'nueces', 'starr', 'webb', 'willacy', 'zapata'],
  'east texas': ['anderson', 'angelina', 'cherokee', 'gregg', 'harrison', 'henderson', 'nacogdoches', 'panola', 'rusk', 'shelby', 'smith', 'upshur', 'wood'],
  'west texas': ['ector', 'howard', 'lubbock', 'midland', 'nolan', 'reeves', 'taylor', 'tom green'],
  'southeast texas': ['hardin', 'jefferson', 'orange'],
};

/** Every county a Texas city reaches into (large cities only). Used for named areas, never to fill in someone's county. */
export const CITY_COUNTIES: Record<string, string[]> = {
  austin: ['hays', 'travis', 'williamson'], 'round rock': ['travis', 'williamson'], 'cedar park': ['travis', 'williamson'],
  georgetown: ['williamson'], leander: ['travis', 'williamson'], pflugerville: ['travis', 'williamson'], kyle: ['hays'], buda: ['hays'],
  'san marcos': ['caldwell', 'guadalupe', 'hays'], lakeway: ['travis'], waco: ['mclennan'], temple: ['bell'], killeen: ['bell'], bastrop: ['bastrop'],
  houston: ['fort bend', 'harris', 'montgomery'], dallas: ['collin', 'dallas', 'denton', 'kaufman', 'rockwall'],
  'fort worth': ['denton', 'johnson', 'parker', 'tarrant', 'wise'], arlington: ['tarrant'], plano: ['collin', 'denton'], irving: ['dallas'],
  'san antonio': ['bexar', 'comal', 'medina'], 'el paso': ['el paso'], 'corpus christi': ['aransas', 'kleberg', 'nueces', 'san patricio'],
  laredo: ['webb'], lubbock: ['lubbock'], amarillo: ['potter', 'randall'], brownsville: ['cameron'], mcallen: ['hidalgo'],
};

/** Texas cities with well over 50,000 residents: certainly not rural. */
const LARGE_CITIES = new Set([
  'austin', 'houston', 'dallas', 'san antonio', 'fort worth', 'el paso', 'arlington', 'corpus christi', 'plano', 'laredo', 'lubbock', 'irving', 'garland',
  'frisco', 'mckinney', 'amarillo', 'grand prairie', 'brownsville', 'pasadena', 'mesquite', 'killeen', 'mcallen', 'waco', 'midland', 'carrollton', 'beaumont',
  'denton', 'odessa', 'round rock', 'abilene', 'pearland', 'tyler', 'college station', 'lewisville', 'allen', 'league city', 'sugar land', 'edinburg',
  'cedar park', 'georgetown', 'pflugerville', 'leander', 'temple', 'bryan', 'san marcos',
]);

/** "Austin, TX" -> "austin". Empty -> null. */
export function cityKey(value: string | null | undefined): string | null {
  return plain(asString(value).split(/[,(]/)[0]) || null;
}

export function isLargeTexasCity(key: string): boolean {
  return LARGE_CITIES.has(key);
}

/** State codes a text names: full names ("West Virginia" is not Virginia) and capital codes ("(AL, CA, TX)"). */
export function statesIn(text: string): Set<string> {
  const found = new Set<string>();
  let lower = text.toLowerCase();
  for (const [code, name] of [...US_STATES].sort((a, b) => b[1].length - a[1].length)) {
    const re = new RegExp(`\\b${name}\\b`, 'g');
    if (re.test(lower)) {
      found.add(code);
      lower = lower.replace(re, ' ');
    }
  }
  for (const match of text.matchAll(/(?<![A-Za-z])[A-Z]{2}(?![A-Za-z])/g)) if (STATE_CODES.has(match[0])) found.add(match[0]);
  return found;
}
