/**
 * Driver-neutral server identity shown in the workspace connection band.
 *
 * The configured driver name is the offline placeholder; a successful handshake
 * supplies the detected product and its raw version. Nothing here is persisted:
 * a version is only ever rendered while its session is live, so a stale value
 * can never be presented as current.
 *
 * Adding a new engine means populating `ServerInfo.productName`/`version` in its
 * driver — this formatter needs no engine-specific branch.
 */
export enum ServerIdentitySource {
  /** No live session; only the configured driver is known. */
  None = 'none',
  /** Identity observed on the shared browser/metadata session. */
  Browser = 'browser',
  /** Identity observed on a query tab's editor session. */
  Editor = 'editor'
}

export class ServerIdentity {
  source: ServerIdentitySource = ServerIdentitySource.None;
  /** Engine chosen when the connection was saved, e.g. 'MySQL'. */
  configuredDriver: string = '';
  /** Product reported by the server, e.g. 'MariaDB'. Empty until connected. */
  detectedProduct: string = '';
  /** Raw server version, e.g. '8.0.44'. May be empty even on a live session. */
  version: string = '';
  host: string = '';
  port: number = 0;
  tlsActive: boolean = false;
}

/** Product and version observed on one live session; discarded when that session ends. */
export class LiveServerVersion {
  product: string = '';
  version: string = '';
  tlsActive: boolean = false;
}

function isLive(source: ServerIdentitySource): boolean {
  return source === ServerIdentitySource.Browser || source === ServerIdentitySource.Editor;
}

export function serverIdentityIsLive(identity: ServerIdentity): boolean {
  return isLive(identity.source);
}

function stateLabel(source: ServerIdentitySource): string {
  if (source === ServerIdentitySource.Browser) return 'Browser connected';
  if (source === ServerIdentitySource.Editor) return 'Editor connected';
  return 'Editor context';
}

/** The product to lead with: detected when live, otherwise the configured driver. */
function productLabel(identity: ServerIdentity): string {
  if (isLive(identity.source) && identity.detectedProduct.length > 0) {
    return identity.detectedProduct;
  }
  return identity.configuredDriver;
}

/**
 * True when a live server reports a different product than the configured driver,
 * e.g. a MariaDB server reached through the MySQL driver. Compared case-insensitively.
 */
function disclosesConfiguredDriver(identity: ServerIdentity): boolean {
  if (!isLive(identity.source)) return false;
  if (identity.detectedProduct.length === 0 || identity.configuredDriver.length === 0) return false;
  return identity.detectedProduct.toLowerCase() !== identity.configuredDriver.toLowerCase();
}

function endpointLabel(identity: ServerIdentity): string {
  if (identity.host.length === 0) return '';
  return identity.port > 0 ? identity.host + ':' + identity.port : identity.host;
}

/**
 * Compact product label for tight surfaces such as the status bar, derived from the same
 * identity as the full metadata line so the two can never disagree:
 *   'MariaDB 11.4' when live, 'MySQL' when live without a version or when offline.
 */
export function formatServerProductVersion(identity: ServerIdentity): string {
  const product = productLabel(identity);
  if (!isLive(identity.source) || identity.version.length === 0) return product;
  return product.length > 0 ? product + ' ' + identity.version : identity.version;
}

/**
 * Renders the connection band's metadata line, for example:
 *   'Browser connected · MySQL 8.0.44 · 127.0.0.1:3306'
 *   'Editor connected · MariaDB 11.4 · MySQL driver · db.example.com:3306'
 *   'Browser connected · PostgreSQL · version unavailable · pg.example.com:5432'
 *   'Editor context · PostgreSQL · not connected · pg.example.com:5432'
 */
export function formatServerIdentity(identity: ServerIdentity): string {
  const segments: string[] = [stateLabel(identity.source)];
  const product = productLabel(identity);
  if (!isLive(identity.source)) {
    if (product.length > 0) segments.push(product);
    segments.push('not connected');
  } else if (identity.version.length > 0) {
    segments.push(product.length > 0 ? product + ' ' + identity.version : identity.version);
  } else {
    if (product.length > 0) segments.push(product);
    segments.push('version unavailable');
  }
  if (disclosesConfiguredDriver(identity)) {
    segments.push(identity.configuredDriver + ' driver');
  }
  const endpoint = endpointLabel(identity);
  if (endpoint.length > 0) segments.push(endpoint);
  return segments.join(' · ');
}
