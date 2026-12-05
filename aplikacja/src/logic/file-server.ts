// The file server (Heartwood) of a company, as `GET /ja` hands it out.
// The access token goes to this address, so it is trusted only on the
// API Gateway of the build's region — never on any host the service names.
import type { FileServer } from '@cognifly/wspolne/api';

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
  if (typeof value !== 'string' || !value.startsWith(`${protocol}//`) || /\s/.test(value)) return null;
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
