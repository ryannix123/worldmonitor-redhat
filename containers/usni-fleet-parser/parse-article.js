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
  // "USS<em> Oscar Austin</em>" has no space before the tag: allow either.
  const shipPattern = () => /(USS|USNS)(?:\s+|(?=<))(?:<[^>]+>)?\s*([^<(]+?)(?:<\/[^>]+>)?\s*\(([^)]+)\)/gi;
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
  // A period ends a sentence after a word ending in 2+ lowercase letters, a digit or a
  // bracket, so "John P. Murtha", "U.S." and "Norfolk, Va." do not split, and not
  // after a rank or title ("Capt. Nicholas DeLeo").
  const splitSentences = (text) => text.split(/(?<=[a-z]{2}|[\d)])(?<!\b(?:Capt|Cmdr|Cdr|Adm|Gen|Col|Maj|Sgt|Cpl|Lt|Ens|Rep|Sen|Gov|Mt|St|Ft|No|Jr|Sr))\.\s+(?=[A-Z])/);
  // A ship's description is its own sentence from the report ("USS Anchorage
  // (LPD-23), assigned to the Makin Island Amphibious Ready Group, departed
  // Monday from ... Yokosuka"), not the first 200 characters of its region's
  // section, which is usually a photo caption about another ship. Captions are
  // used only when the report has no other sentence about the ship.
  const isCaption = (block) => /^<figcaption\b|^<[^>]+class="[^"]*caption/i.test(block);
  const ownSentence = (block, shipName) => {
    const text = usniStripHtml(block).replace(/\s+/g, ' ').replace(/\s+([.,;:])/g, '$1').trim();
    const parts = splitSentences(text);
    const name = shipName.replace(/\s+/g, ' ');
    let hit = (parts.find((sentence) => sentence.includes(name)) || parts[0] || '').trim();
    if (hit && !/[.!?]$/.test(hit)) hit += '.';
    return hit.length > 300 ? `${hit.slice(0, 297)}...` : hit;
  };
  const ownDesc = new Set();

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
        const block = blockAround(section, match.index);
        const own = usniDetectStatus(usniStripHtml(block));
        const fromText = !isCaption(block);
        const desc = ownSentence(block, shipName) || activityDesc;
        if (!vesselByKey.has(key)) {
          const v = { name: `${prefix} ${shipName}`, hullNumber, vesselType: usniHullToType(hullNumber), region: regionName, regionLat, regionLon, deploymentStatus: own !== 'unknown' ? own : deploymentStatus, homePort, strikeGroup: '', activityDescription: desc, articleUrl, articleDate };
          vessels.push(v);
          vesselByKey.set(key, v);
          if (own !== 'unknown') ownStatus.add(key);
          if (fromText) ownDesc.add(key);
        } else {
          const v = vesselByKey.get(key);
          if (fromText && !ownDesc.has(key)) {
            // First mention was a photo caption; the report's own sentence wins.
            v.activityDescription = desc;
            ownDesc.add(key);
          }
          if (own !== 'unknown' && !ownStatus.has(key)) {
            // First mention (often a photo caption) said nothing; this one does.
            v.deploymentStatus = own;
            ownStatus.add(key);
          }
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

  // Amphibious ready groups. USNI describes them in prose ("The Boxer
  // Amphibious Ready Group ... The group includes ... and the 11th Marine
  // Expeditionary Unit."), not under an <h3>, so the loop above makes no group
  // for them. Build one per ARG named after a ship in this report, from the
  // sentences that name it (and a following "The group includes" sentence),
  // with amphibious ships only. The strike-group record has no field for the
  // landing force, so an embarked MEU the report states goes in the name, the
  // way the Navy writes it: "Boxer Amphibious Ready Group / 11th Marine
  // Expeditionary Unit". Captions are ignored.
  const amphibs = vessels.filter((v) => v.vesselType === 'amphibious');
  const shipKey = (s) => s.toLowerCase().replace(/^\s*(?:uss|usns)\s+/, '').replace(/\([^)]*\)/g, '').replace(/[^a-z0-9]/g, '');
  const oneEdit = (a, b) => {
    // USNI misspells a ship now and then ("John P. Mutha"): allow one edit on long names.
    if (a === b) return true;
    if (Math.min(a.length, b.length) < 8 || Math.abs(a.length - b.length) > 1) return false;
    let i = 0, j = 0, edits = 0;
    while (i < a.length && j < b.length) {
      if (a[i] === b[j]) { i++; j++; continue; }
      if (++edits > 1) return false;
      if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
    }
    return edits + (a.length - i) + (b.length - j) <= 1;
  };
  const findAmphib = (text) => { const k = shipKey(text); return k ? amphibs.find((v) => oneEdit(shipKey(v.name), k)) : undefined; };
  const args = new Map();
  const argText = usniStripHtml(stripCaptions(html));
  const sentences = splitSentences(argText);
  let previous = null;
  for (const sentence of sentences) {
    let arg = null;
    const argRe = /((?:[A-Z][\w.'’-]*\s+){1,5})(?:Amphibious Ready Group|ARG)\b/g;
    let m;
    while ((m = argRe.exec(sentence)) !== null) {
      // The flagship names the group: the longest ship name the capture ends with.
      const words = m[1].trim().split(/\s+/);
      let flag;
      for (let w = 0; w < words.length && !flag; w++) {
        const k = shipKey(words.slice(w).join(' '));
        flag = amphibs.find((v) => shipKey(v.name) === k);
      }
      if (!flag) continue;
      const key = shipKey(flag.name);
      if (!args.has(key)) args.set(key, { flag, members: [flag], meu: '' });
      arg = args.get(key);
      break;
    }
    if (!arg && previous && /^(?:The|This) group\b/.test(sentence.trim())) arg = previous;
    previous = arg;
    if (!arg) continue;
    const add = (v) => { if (v && !arg.members.includes(v)) arg.members.push(v); };
    const named = shipPattern();
    while ((m = named.exec(sentence)) !== null) add(findAmphib(m[2]));
    const list = sentence.match(/\b(?:includes?|is composed of|consists of)\b([\s\S]*)$/i);
    if (list) for (const item of list[1].split(/,|\band\b/)) add(findAmphib(item.replace(/^[^A-Z]*/, '')));
    const meus = [...new Set([...sentence.matchAll(/\b(\d+(?:st|nd|rd|th))\s+(?:Marine Expeditionary Unit|MEU)\b/g)].map((x) => x[1]))];
    if (meus.length === 1 && !arg.meu) arg.meu = meus[0];
  }
  for (const { flag, members, meu } of args.values()) {
    const base = `${flag.name.replace(/^(?:USS|USNS)\s+/, '')} Amphibious Ready Group`;
    const flagKey = shipKey(flag.name);
    let sg = strikeGroups.find((g) => /amphibious|\bARG\b/i.test(g.name) && shipKey(g.name).includes(flagKey));
    if (!sg) { sg = { name: base, carrier: '', airWing: '', destroyerSquadron: '', escorts: [] }; strikeGroups.push(sg); }
    if (meu && !/Marine Expeditionary Unit|\bMEU\b/.test(sg.name)) sg.name += ` / ${meu} Marine Expeditionary Unit`;
    for (const v of members) {
      sg.escorts.push(`${v.name} (${v.hullNumber})`);
      memberships.push({ key: `${v.region}|${v.hullNumber.toUpperCase()}`, sg, status: 'unknown' });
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
