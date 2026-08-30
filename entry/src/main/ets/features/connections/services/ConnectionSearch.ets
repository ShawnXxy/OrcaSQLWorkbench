import { driverById } from '../data/DbDrivers';
import { ConnectionProfile } from '../model/ConnectionProfile';

export function connectionMatchesSearch(profile: ConnectionProfile, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) return true;
  const driver = driverById(profile.driverId);
  if (profile.name.toLowerCase().includes(normalized) ||
    driver.name.toLowerCase().includes(normalized)) return true;
  if (driver.usesFile) return false;
  return profile.host.toLowerCase().includes(normalized) ||
    String(profile.port).includes(normalized) ||
    profile.user.toLowerCase().includes(normalized);
}
