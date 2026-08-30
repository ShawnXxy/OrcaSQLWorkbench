import { driverById } from '../data/DbDrivers';
import { ConnectionProfile } from '../model/ConnectionProfile';

export function connectionMatchesSearch(profile: ConnectionProfile, query: string): boolean {
  const normalized = query.trim().toLowerCase();
  if (normalized.length === 0) return true;
  return profile.name.toLowerCase().includes(normalized) ||
    driverById(profile.driverId).name.toLowerCase().includes(normalized) ||
    profile.host.toLowerCase().includes(normalized) ||
    String(profile.port).includes(normalized) ||
    profile.user.toLowerCase().includes(normalized);
}
