function usniDetectStatus(text) {
  // fork patch: containers/usni-fleet-parser/patch.mjs — "homeported in
  // Yokosuka" names a ship's base, not where it is; upstream read it as
  // in-port, so carriers at sea came out "in-port". Ignore those phrases;
  // "in port", "pierside" and "at homeport" still mean in-port, and
  // "departed" (from port) means underway.
  if (!text) return 'unknown';
  const l = text.toLowerCase().replace(/home-?ported\s+(?:at|in|out of)\b[^.;]*/g, ' ');
  if (l.includes('deployed') || l.includes('deployment')) return 'deployed';
  if (l.includes('underway') || l.includes('transiting') || /\bdeparted\b/.test(l)) return 'underway';
  if (l.includes('homeport') || l.includes('in port') || l.includes('pierside')) return 'in-port';
  return 'unknown';
}
