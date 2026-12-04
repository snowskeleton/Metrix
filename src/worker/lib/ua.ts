// Order matters: the first match wins, so "iphone" must come before "mac os x".
const OS_KEYS: [string, string][] = [
  ['ipad', 'iPadOS'],
  ['iphone', 'iOS'],
  ['ios', 'iOS'],
  ['windows nt', 'Windows'],
  ['mac os x', 'macOS'],
  ['macos', 'macOS'],
  ['macintosh', 'macOS'],
  ['android', 'Android'],
  ['cros', 'Chrome OS'],
  ['ubuntu', 'Ubuntu'],
  ['fedora', 'Fedora'],
  ['arch linux', 'Arch Linux'],
  ['archlinux', 'Arch Linux'],
  ['linux', 'Linux'],
];

export function parseOperatingSystem(ua: string): [string, string] {
  const lc = ua.toLowerCase();
  for (const [key, name] of OS_KEYS) if (lc.includes(key)) return [name, ''];
  return ['', ''];
}

const BROWSER_KEYS: Record<string, string> = {
  Edg: 'Edge',
  Firefox: 'Firefox',
  OPiOS: 'Opera',
  OPR: 'Opera',
  YaBrowser: 'Yandex Browser',
};

const BROWSER_RE = /\((?<info>.*?)\)(\s|$)|(?<name>.*?)\/(?<version>.*?)(\s|$)/gi;

export function parseBrowser(ua: string): [string, string] {
  const matches = [...ua.matchAll(BROWSER_RE)].map((m) => ({
    name: m.groups?.name ?? '',
    version: m.groups?.version ?? '',
  }));
  let chrome = '';
  for (const { name, version } of matches) {
    if (BROWSER_KEYS[name]) return [BROWSER_KEYS[name], version];
    if (name === 'Chrome') chrome = version;
    if (name === 'Safari') {
      // Chrome also says Safari; only real Safari has a Version token.
      const v = matches.find((m) => m.name === 'Version')?.version ?? '';
      if (v) return ['Safari', v];
    }
  }
  return chrome ? ['Chrome', chrome] : ['', ''];
}
