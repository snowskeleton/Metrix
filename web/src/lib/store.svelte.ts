import { get } from './api';

export interface Me {
  user: { id: string; email: string; name: string; role: 'owner' | 'admin' | 'member' };
  viaToken: boolean;
  globalPermissions: string[];
  apps: { id: string; name: string; permissions: string[] }[];
}
export interface AppInfo { id: string; name: string; appKey: string; role: string; hasEvents: boolean; createdAt: number }

export const session = $state<{ me: Me | null; apps: AppInfo[]; ready: boolean }>({ me: null, apps: [], ready: false });

export async function refreshSession() {
  try {
    session.me = await get<Me>('/me');
    session.apps = (await get<{ apps: AppInfo[] }>('/apps')).apps;
  } catch {
    session.me = null;
    session.apps = [];
  } finally {
    session.ready = true;
  }
}

export const can = (perm: string, appId?: string): boolean => {
  const me = session.me;
  if (!me) return false;
  if (appId) return !!me.apps.find((a) => a.id === appId)?.permissions.includes(perm);
  return me.globalPermissions.includes(perm);
};

// ---- Dashboard filters (shared by Dashboard, Sessions, Events, Errors) ----
const DAY = 86400_000;
export const PERIODS = [
  { id: '24h', label: 'Last 24 hours', ms: DAY, granularity: 'hour' },
  { id: '7d', label: 'Last 7 days', ms: 7 * DAY, granularity: 'day' },
  { id: '30d', label: 'Last 30 days', ms: 30 * DAY, granularity: 'day' },
  { id: '90d', label: 'Last 90 days', ms: 90 * DAY, granularity: 'day' },
  { id: '365d', label: 'Last 12 months', ms: 365 * DAY, granularity: 'month' },
] as const;

export const filters = $state({
  period: '7d' as string,
  buildMode: 'release' as 'release' | 'debug',
  countryCode: '', osName: '', osVersion: '', deviceModel: '', eventName: '', appVersion: '',
});

export function activeFilters(): [string, string][] {
  return (['countryCode', 'osName', 'osVersion', 'deviceModel', 'eventName', 'appVersion'] as const)
    .filter((k) => filters[k])
    .map((k) => [k, filters[k]] as [string, string]);
}

export function clearFilters() {
  for (const k of ['countryCode', 'osName', 'osVersion', 'deviceModel', 'eventName', 'appVersion'] as const) filters[k] = '';
}

export function filterQuery(): Record<string, string> {
  const p = PERIODS.find((x) => x.id === filters.period) ?? PERIODS[1];
  const end = new Date();
  return {
    buildMode: filters.buildMode,
    startDate: new Date(end.getTime() - p.ms).toISOString(),
    endDate: end.toISOString(),
    granularity: p.granularity,
    countryCode: filters.countryCode, osName: filters.osName, osVersion: filters.osVersion,
    deviceModel: filters.deviceModel, eventName: filters.eventName, appVersion: filters.appVersion,
  };
}
