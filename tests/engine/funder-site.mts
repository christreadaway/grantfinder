/** Invented funder websites and a stand-in for the Grants.gov API, for the discovery suites. */
import http from 'node:http';
import type { AddressInfo } from 'node:net';

export type Page = string | { status?: number; type?: string; body?: string | Uint8Array; location?: string; delayMs?: number };

/** Serves `pages` by path ("/stem"); anything else is a 404. Needs GRANTFINDER_ALLOW_LOCAL_FETCH=1. */
export async function funderSite(pages: Record<string, Page>) {
  const hits: string[] = [];
  const server = http.createServer(async (req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    hits.push(path);
    const page = pages[path];
    const spec = typeof page === 'string' ? { body: page } : page ?? { status: 404, body: 'Not found' };
    if (spec.delayMs) await new Promise((resolve) => setTimeout(resolve, spec.delayMs));
    if (res.destroyed) return;
    res.writeHead(spec.location ? 302 : spec.status ?? 200, { 'content-type': spec.type ?? 'text/html; charset=utf-8', ...(spec.location ? { location: spec.location } : {}) });
    res.end(spec.body ?? '');
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { base, pages, hits, url: (path: string) => `${base}${path}`, close: () => server.close() };
}

/** A simple page: a title, then one paragraph per line. */
export const html = (title: string, ...lines: string[]) =>
  `<!doctype html><html><head><title>${title}</title></head><body><nav>Home About</nav><h1>${title}</h1>${lines.map((line) => `<p>${line}</p>`).join('')}</body></html>`;

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Json = any;

export interface GovApi {
  url: string;
  searches: Json[];
  details: number[];
  /** Search hits by keyword. */
  hits: Record<string, Json[]>;
  /** fetchOpportunity's `data` by id; a number is an HTTP status to fail with. */
  opportunities: Record<string, Json>;
  detailDelayMs: number;
  close(): void;
}

/** search2 (paged like the real one) and fetchOpportunity, with the answer shapes seen live on 2026-12-24. */
export async function govApi(): Promise<GovApi> {
  const api: GovApi = { url: '', searches: [], details: [], hits: {}, opportunities: {}, detailDelayMs: 0, close: () => server.close() };
  const server = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    const answer = (data: Json, status = 200) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ errorcode: 0, msg: 'Webservice Succeeds', token: 'x', data }));
    };
    if (req.url?.endsWith('/fetchOpportunity')) {
      api.details.push(body.opportunityId);
      if (api.detailDelayMs) await new Promise((resolve) => setTimeout(resolve, api.detailDelayMs));
      const found = api.opportunities[String(body.opportunityId)];
      if (typeof found === 'number') return answer({}, found);
      return answer(found ?? { revision: 0, errorMessages: ['There is no record found for your search.'] });
    }
    api.searches.push(body);
    const all = api.hits[body.keyword] ?? [];
    return answer({ hitCount: all.length, startRecord: body.startRecordNum, oppHits: all.slice(body.startRecordNum, body.startRecordNum + body.rows) });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  api.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/api/search2`;
  return api;
}

/** A posted opportunity as fetchOpportunity returns it. */
export function opportunity(id: number, title: string, number: string, synopsis: Json = {}, extra: Json = {}): Json {
  return {
    id, revision: 1, opportunityNumber: number, opportunityTitle: title, owningAgencyCode: 'EX',
    synopsis: {
      opportunityId: id, agencyName: 'Pat Example\nProgram Analyst', agencyContactName: 'Pat Example', agencyContactEmail: 'grants@agency.example',
      synopsisDesc: '<p>Funds <strong>safer</strong> buildings.</p><p>Second paragraph.</p>', responseDate: '', postingDate: 'Jun 24, 2021 12:00:00 AM EDT', postingDateStr: '2021-06-24-00-00-00',
      costSharing: false, awardCeiling: 'none', awardFloor: 'none', applicantTypes: [], ...synopsis,
    },
    agencyDetails: { agencyCode: 'EX', agencyName: 'Example Department of Safety' },
    topAgencyDetails: { agencyCode: 'EX', agencyName: 'Example Department of Safety' }, errorMessages: [], docType: 'synopsis', ost: 'POSTED', ...extra,
  };
}
