// Hash router: #/apps/<id>/<page>. Hash routing keeps deep links working with static asset hosting.
export const route = $state({ path: location.hash.slice(1) || '/' });

window.addEventListener('hashchange', () => {
  route.path = location.hash.slice(1) || '/';
});

export function go(path: string) {
  location.hash = path;
}

export function parse(path: string): { appId?: string; page: string; arg?: string } {
  const m = /^\/apps\/([^/]+)(?:\/([^/]+))?(?:\/(.+))?$/.exec(path);
  if (m) return { appId: m[1], page: m[2] ?? 'dashboard', arg: m[3] };
  const g = /^\/([^/]+)/.exec(path);
  return { page: g ? g[1]! : 'home' };
}
