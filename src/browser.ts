const nav = typeof navigator != "undefined" ? navigator : null;
const doc = typeof document != "undefined" ? document : null;
const agent = (nav && nav.userAgent) || "";

export const gecko = /gecko\/(\d+)/i.test(agent) && !/edge?\//i.test(agent);
const gecko_version = gecko && +(/Firefox\/(\d+)/.exec(agent) || [0, 0])[1];

const _chrome = /Chrome\/(\d+)/.exec(agent);
const chrome = !!_chrome;
// eslint-disable-next-line @typescript-eslint/no-non-null-assertion
const chrome_version = _chrome ? +_chrome[1]! : 0;
const safari = !!nav && /Apple Computer/.test(nav.vendor);
const safari_version = safari
  ? Number((/ Version\/(\d+(\.\d+)?)/.exec(agent) || [0, 0])[1])
  : 0;
// Is true for both iOS and iPadOS for convenience
const ios =
  safari && (/Mobile\/\w+/.test(agent) || (!!nav && nav.maxTouchPoints > 2));
const mac = ios || (nav ? /Mac/.test(nav.platform) : false);
const windows = nav ? /Win/.test(nav.platform) : false;
const android = /Android \d/.test(agent);
const webkit = !!doc && "webkitFontSmoothing" in doc.documentElement.style;
const webkit_version = webkit
  ? +(/\bAppleWebKit\/(\d+)/.exec(agent) || [0, 0])[1]
  : 0;

export const browser = {
  gecko,
  gecko_version,
  chrome,
  chrome_version,
  safari,
  safari_version,
  ios,
  mac,
  windows,
  android,
  webkit,
  webkit_version,
};
