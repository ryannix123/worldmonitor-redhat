function usniParseArticle(html, articleUrl, articleDate, articleTitle) {
  // fork patch: containers/usni-fleet-parser/patch.mjs — strike-group rosters.
  // A group's section mixes its roster with photo captions, narrative about
  // other groups, and USNI's list of independently deployed ships. Only the
  // roster counts: the carrier is the one the heading names (else the first
  // carrier listed) and is never overwritten; captions, other carriers,
  // amphibious ships outside an amphibious group, and the "Additionally,
  // deployed warships in the region include:" list are not members. A
  // vessel's strikeGroup comes from that membership, not from where it is
  // first mentioned. Membership comes from USNI's roster markup (a bold
  // label such as "Carrier", and bulleted ship lists), not narrative
  // paragraphs: USNI ends one group's section with the paragraph that
  // introduces the next group ("Strike Group 9 is composed of ... USS Chosin").
  // A section with no such markup falls back to every mention.
  const warnings = [];
  const vessels = [];
  const vesselByKey = new Map();
  const strikeGroups = [];
  const regionsSet = new Set();
  const shipPattern = () => /(USS|USNS)\s+(?:<[^>]+>)?([^<(]+?)(?:<\/[^>]+>)?\s*\(([^)]+)\)/gi;
  const independentRe = /(?:additionally,?\s+(?:the\s+)?(?:deployed|independently|other)|independently[ -]deployed|operating independently)[^<.]{0,160}(?:includes?\b|:)/i;
  const stripCaptions = (s) => s
    .replace(/<figcaption[\s\S]*?<\/figcaption>/gi, ' ')
    .replace(/<(p|div|span)[^>]*class="[^"]*caption[^"]*"[^>]*>[\s\S]*?<\/\1>/gi, ' ');
  const memberships = [];
  const ownStatus = new Set();
  // Status from the ship's own paragraph or list item first ("USS Tripoli is
  // in port in Sasebo" must not make the next ship in that section in-port),
  // then from the whole section.
  const blockAround = (html, idx) => {
    const openRe = /<(?:p|li|div|figcaption)\b[^>]*>/gi;
    let from = 0, m;
    while ((m = openRe.exec(html)) !== null && m.index <= idx) from = m.index;
    const closeRe = /<\/(?:p|li|div|figcaption)>/gi;
    closeRe.lastIndex = idx;
    const close = closeRe.exec(html);
    return html.slice(from, close ? close.index : html.length);
  };

  let battleForceSummary;
  const tableMatch = html.match(/<table[^>]*>([\s\S]*?)<\/table>/i);
  if (tableMatch) battleForceSummary = usniExtractBattleForceSummary(tableMatch[1]);

  const h2Parts = html.split(/<h2[^>]*>/i);
  for (let i = 1; i < h2Parts.length; i++) {
    const part = h2Parts[i];
    const h2End = part.indexOf('</h2>');
    if (h2End === -1) continue;
    const regionName = usniNormalizeRegion(usniStripHtml(part.substring(0, h2End)));
    if (!regionName) continue;
    regionsSet.add(regionName);
    const coords = usniGetRegionCoords(regionName);
    if (!coords) warnings.push(`Unknown region: "${regionName}"`);
    const regionLat = coords?.lat ?? 0;
    const regionLon = coords?.lon ?? 0;
    const regionContent = part.substring(h2End + 5);
    const h3Parts = regionContent.split(/<h3[^>]*>/i);
    for (let j = 0; j < h3Parts.length; j++) {
      const section = h3Parts[j];
      let sg = null;
      let body = section;
      if (j > 0) {
        const h3End = section.indexOf('</h3>');
        if (h3End !== -1) {
          const sgName = usniStripHtml(section.substring(0, h3End));
          body = section.substring(h3End + 5);
          if (sgName) { sg = { name: sgName, carrier: '', airWing: '', destroyerSquadron: '', escorts: [] }; strikeGroups.push(sg); }
        }
      }

      const sectionText = usniStripHtml(section);
      const deploymentStatus = usniDetectStatus(sectionText);
      const homePort = (sectionText.match(/homeported (?:at|in) ([^.,]+)/i) || [])[1]?.trim() || '';
      const activityDesc = sectionText.length > 10 ? sectionText.substring(0, 200).trim() : '';
      const shipRegex = shipPattern();
      let match;
      while ((match = shipRegex.exec(section)) !== null) {
        const prefix = match[1].toUpperCase();
        const shipName = match[2].trim();
        const hullNumber = match[3].trim();
        const key = `${regionName}|${hullNumber.toUpperCase()}`;
        const own = usniDetectStatus(usniStripHtml(blockAround(section, match.index)));
        if (!vesselByKey.has(key)) {
          const v = { name: `${prefix} ${shipName}`, hullNumber, vesselType: usniHullToType(hullNumber), region: regionName, regionLat, regionLon, deploymentStatus: own !== 'unknown' ? own : deploymentStatus, homePort, strikeGroup: '', activityDescription: activityDesc, articleUrl, articleDate };
          vessels.push(v);
          vesselByKey.set(key, v);
          if (own !== 'unknown') ownStatus.add(key);
        } else if (own !== 'unknown' && !ownStatus.has(key)) {
          // First mention (often a photo caption) said nothing; this one does.
          vesselByKey.get(key).deploymentStatus = own;
          ownStatus.add(key);
        }
      }

      if (!sg) continue;
      const cut = body.search(independentRe);
      const roster = stripCaptions(cut === -1 ? body : body.slice(0, cut));
      const rosterText = usniStripHtml(roster);
      const amphibGroup = /amphibious|\bARG\b|expeditionary/i.test(sg.name);
      const blocks = (roster.match(/<p\b[^>]*>[\s\S]*?<\/p>|<li\b[^>]*>[\s\S]*?<\/li>/gi) || [])
        .filter((b) => /^<li/i.test(b) || /<(?:b|strong)\b/i.test(b));
      const structured = blocks.join('\n');
      const rosterSource = shipPattern().test(structured) ? structured : roster;
      const mentions = [];
      const rosterRegex = shipPattern();
      while ((match = rosterRegex.exec(rosterSource)) !== null) {
        const hull = match[3].trim();
        mentions.push({ label: `${match[1].toUpperCase()} ${match[2].trim()} (${hull})`, name: match[2].trim(), hull, type: usniHullToType(hull) });
      }
      const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, '');
      const carriers = mentions.filter((m) => m.type === 'carrier');
      const own = carriers.find((m) => norm(sg.name).includes(norm(m.name))) || carriers[0];
      if (own) sg.carrier = own.label;
      for (const m of mentions) {
        if (m.type === 'carrier' && m !== own && m.hull !== own?.hull) continue;
        if (m.type === 'amphibious' && !amphibGroup) continue;
        sg.escorts.push(m.label);
        memberships.push({ key: `${regionName}|${m.hull.toUpperCase()}`, sg, status: usniDetectStatus(rosterText) });
      }
      const wing = rosterText.match(/Carrier Air Wing\s*\(?(?:CVW\)?\s*)?(\w+)/i);
      if (wing) sg.airWing = `Carrier Air Wing ${wing[1]}`;
      const desron = rosterText.match(/Destroyer Squadron\s*\(?(?:DESRON\)?\s*)?(\w+)/i);
      if (desron) sg.destroyerSquadron = `Destroyer Squadron ${desron[1]}`;
    }
  }

  for (const sg of strikeGroups) sg.escorts = [...new Set(sg.escorts)];
  for (const { key, sg, status } of memberships) {
    const v = vesselByKey.get(key);
    if (!v) continue;
    if (!v.strikeGroup) v.strikeGroup = sg.name;
    if (v.deploymentStatus === 'unknown' && v.strikeGroup === sg.name) v.deploymentStatus = status;
  }

  return {
    articleUrl, articleDate, articleTitle,
    battleForceSummary: battleForceSummary || { totalShips: 0, deployed: 0, underway: 0 },
    vessels, strikeGroups, regions: [...regionsSet],
    parsingWarnings: warnings,
    timestamp: Date.now(),
  };
}
