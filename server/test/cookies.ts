// The cookies a sign-in sets, as a browser would send them back: the device it's on (devices.ts) and the session.
// Taking only the first Set-Cookie kept the device and dropped the session, so every call after sign-in was a 401.
export const jarOf = (r: Response) =>
  r.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .join("; ");
