// Whether to offer the 3D view: WebGL is there, and the phone isn't very short of memory. Kept apart from the 3D code
// so checking never downloads three.js.
let cached: boolean | null = null;
export function canShow3D() {
  if (cached !== null) return cached;
  try {
    const c = document.createElement("canvas");
    const ok = !!(c.getContext("webgl2") || c.getContext("webgl"));
    const mem = (navigator as { deviceMemory?: number }).deviceMemory;
    cached = ok && !(mem !== undefined && mem < 2);
  } catch {
    cached = false;
  }
  return cached;
}
