// The file server (Heartwood) of a company, as `GET /ja` hands it out.
// The access token goes to this address, so it is trusted only on an API
// Gateway host of the build's region: this stops typos and foreign domains.
// It does not stop a malicious value on a gateway of another AWS account:
// the real trust point is the service that hands the address out (the
// SSM parameter and the role that may write it).
import type { FileServer } from '@cognifly/wspolne/api';
import type { Membership } from './api.js';
import { folderLabel } from './heartwood.js';

/** Host pattern of one API Gateway in a region (no port, no extra labels). */
function gatewayHost(region: string): RegExp {
  return new RegExp(`^[a-z0-9]+\\.execute-api\\.${region.replaceAll('.', '\\.')}\\.amazonaws\\.com$`);
}

/**
 * Checks one address of the pair.
 *
 * Call: `cleanAddress('https://x.execute-api…', 'https:', host)`.
 * Expects: anything as `value`; the protocol and the host pattern.
 * Output: the address without trailing slashes, or `null` when it is
 * not a string, has another protocol or host, a port, credentials,
 * a query or a fragment.
 */
function cleanAddress(value: unknown, protocol: string, host: RegExp): string | null {
  // `\`, `@` and `%` are read differently by different URL parsers (user info, escaped slashes):
  // the daemon must get exactly the host this check saw.
  if (typeof value !== 'string' || !value.startsWith(`${protocol}//`) || /[\s\\@%]/.test(value)) return null;
  let u: URL;
  try { u = new URL(value); } catch { return null; }
  if (u.protocol !== protocol || u.port !== '' || u.username || u.password || u.search || u.hash || !host.test(u.hostname)) return null;
  return value.replace(/\/+$/, '');
}

/**
 * The file server the app may use for a company.
 *
 * Call: `fileServerFor(member.heartwood, config.region)`.
 * Expects: the `heartwood` field of the company's `GET /ja` entry
 * (anything, may be missing) and the build's AWS region.
 * Output: `{ url, wsUrl }` when `url` is `https` and `wsUrl` is `wss`,
 * both on `<id>.execute-api.<region>.amazonaws.com`; otherwise `null`
 * (files stay off for the company).
 */
export function fileServerFor(heartwood: unknown, region: string): FileServer | null {
  if (typeof heartwood !== 'object' || heartwood === null) return null;
  const host = gatewayHost(region);
  const url = cleanAddress((heartwood as Record<string, unknown>).url, 'https:', host);
  const wsUrl = cleanAddress((heartwood as Record<string, unknown>).wsUrl, 'wss:', host);
  return url !== null && wsUrl !== null ? { url, wsUrl } : null;
}

/** One company's files, as the Settings screen shows them. */
export interface FileRow {
  firma: string;
  /** Host of the company's file server, `null` when it has none the app trusts. */
  server: string | null;
  /** The company's local folder (`~/Heartwood/<company>` unless the person chose another). */
  folder: string;
  /** The person chose this folder (it is not the `heartwood init` default). */
  custom: boolean;
  /** The folder exists for the Heartwood daemon (`heartwood orgs` does not say "brak folderu"). */
  exists: boolean;
}

/**
 * What each company's files are: its server and its local folder.
 *
 * Call: `fileRows(me.companies, config.region, config.filesFolders)`.
 * Expects: the person's companies from `GET /ja`, the build region and
 * the folders chosen per company.
 * Output: one row per company sorted by name; the server is the host
 * of the trusted address (`fileServerFor`), the folder is the company's
 * `heartwood init` folder (`folderLabel`) and `custom` tells it was chosen by the person.
 */
export function fileRows(companies: readonly Membership[], region: string, folders: Readonly<Record<string, string>>): FileRow[] {
  return [...companies]
    .sort((a, b) => a.firma.localeCompare(b.firma))
    .map((m) => ({
      firma: m.firma,
      server: ((s) => (s ? new URL(s.url).host : null))(fileServerFor(m.heartwood, region)),
      folder: folderLabel(m.firma, folders),
      custom: Object.hasOwn(folders, m.firma),
      exists: true, // the controller replaces folder and flag with what the daemon says
    }));
}
