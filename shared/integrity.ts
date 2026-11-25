// Where a test was opened (the owner, 19 Oct 2026): every start, re-open and window turned away, with its device and
// network, and whether either differs from where the test was started. Old tests recorded less: the first known
// device or network is the one compared with.
export type IntegrityEvent = { at: string; kind: string; severity: string; detail: Record<string, unknown> | null };

export const OPENING_KINDS = new Set(["started", "resumed", "double_start", "device_moved", "second_window", "other_device"]);

/** "Chrome on Windows", from a browser's user-agent string. */
export function uaLabel(ua: string | null | undefined): string {
  const s = ua ?? "";
  if (!s) return "";
  const browser = /Edg(e|A|iOS)?\//.test(s)
    ? "Edge"
    : /OPR\/|Opera/.test(s)
      ? "Opera"
      : /SamsungBrowser\//.test(s)
        ? "Samsung Internet"
        : /Firefox\/|FxiOS\//.test(s)
          ? "Firefox"
          : /Chrome\/|CriOS\//.test(s)
            ? "Chrome"
            : /Safari\//.test(s)
              ? "Safari"
              : "A browser";
  const os = /Windows NT/.test(s)
    ? "Windows"
    : /iPhone/.test(s)
      ? "iPhone"
      : /iPad/.test(s)
        ? "iPad"
        : /CrOS/.test(s)
          ? "Chromebook"
          : /Android/.test(s)
            ? "Android"
            : /Mac OS X|Macintosh/.test(s)
              ? "Mac"
              : /Linux/.test(s)
                ? "Linux"
                : "";
  return os ? `${browser} on ${os}` : browser;
}

const text = (v: unknown) => (typeof v === "string" && v ? v : null);
const deviceKey = (e: IntegrityEvent) => text(e.detail?.dev) ?? text(e.detail?.ua);

export type Opening = IntegrityEvent & { device: string; ip: string | null; otherDevice: boolean; otherNetwork: boolean };

export function openings(events: IntegrityEvent[]): Opening[] {
  const rows = events.filter((e) => OPENING_KINDS.has(e.kind));
  const firstDevice = rows.map(deviceKey).find(Boolean) ?? null;
  const firstIp = rows.map((e) => text(e.detail?.ip)).find(Boolean) ?? null;
  return rows.map((e) => {
    const dev = deviceKey(e);
    const ip = text(e.detail?.ip);
    return {
      ...e,
      device: uaLabel(text(e.detail?.ua)),
      ip,
      otherDevice: !!dev && !!firstDevice && dev !== firstDevice,
      otherNetwork: !!ip && !!firstIp && ip !== firstIp,
    };
  });
}

/** How many devices and networks the test was opened from. */
export function openedFrom(events: IntegrityEvent[]) {
  const rows = events.filter((e) => OPENING_KINDS.has(e.kind));
  return {
    devices: new Set(rows.map(deviceKey).filter(Boolean)).size,
    networks: new Set(rows.map((e) => text(e.detail?.ip)).filter(Boolean)).size,
  };
}
