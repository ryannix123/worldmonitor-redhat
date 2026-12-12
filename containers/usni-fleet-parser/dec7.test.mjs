// Regression test for containers/usni-fleet-parser/patch.mjs, run in the relay
// build after the patch (node --test). The fixture mirrors the markup of the
// Dec. 7, 2026 USNI Fleet and Marine Tracker as served by the WordPress API
// (wp-caption figures, <b> roster labels, <ul> ship lists, the next group's
// introduction at the end of the previous group's section, the
// independently-deployed list, "homeported in" phrases) in our own wording.
// The patched parser was also checked against that article itself.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';

const require = createRequire(import.meta.url);
const { usniParseArticle } = require(process.env.USNI_PARSER || `${process.cwd()}/scripts/lib/usni-fleet-parser.cjs`);

const cap = (t) => `<figure class="wp-caption"><img src="x.jpg"><figcaption class="wp-caption-text">${t}</figcaption></figure>`;
const FIXTURE = `
<p><i>These are the approximate positions of the carrier strike groups and amphibious ready groups. Where a CSG or ARG is disaggregated, the chart shows the capital ship.</i></p>
<h2 class="x">In Japan</h2>
${cap('A sailor at work aboard USS Tripoli (LHA-7). US Navy photo')}
<p class="x">USS <i>Tripoli</i>\u00a0(LHA-7) is in port in Sasebo, Japan.</p>
<p class="x">USS <i>Anchorage </i>(LPD-23), assigned to the Makin Island Amphibious Ready Group, departed Monday from Yokosuka, Japan.</p>
<h2 class="x">In the Philippine Sea</h2>
${cap('Replenishment with USS George Washington (CVN-73) and USNS Amelia Earhart (T-AKE 6).')}
<p class="x">Aircraft carrier USS <i>George Washington</i>\u00a0(CVN-73), along with Carrier Air Wing (CVW) 5, is in the Philippine Sea.</p>
<h3 class="x">Carrier Strike Group 5</h3>
${cap('A service aboard USS George Washington (CVN-73).')}
<p class="x"><b>Carrier</b><br />\nUSS <i>George Washington</i>\u00a0(CVN-73), homeported in Yokosuka, Japan.</p>
<p class="x"><b>Carrier Air Wing 5</b></p>
<ul><li><span role="presentation">Strike Fighter Squadron (VFA) 27.</span></li></ul>
<p class="x"><b>Destroyer Squadron 15</b></p>
${cap('USS John Finn (DDG-113) alongside USNS Amelia Earhart (T-AKE 6).')}
<p class="x">Destroyer Squadron 15 is based in Yokosuka and embarked aboard <i>George Washington</i>.</p>
<ul>
<li><span role="presentation">USS <i>John Finn </i>(DDG-113), homeported in Yokosuka, Japan.</span></li>
<li><span role="presentation">USS <i>Milius </i>(DDG-69), homeported in Yokosuka.</span></li>
<li><span role="presentation">USS <i>Higgins </i>(DDG-76), homeported in Yokosuka.</span></li>
</ul>
<h2 class="x">In the Arabian Sea</h2>
${cap('Maintenance aboard USS George H.W. Bush (CVN-77).')}
<p class="x">The George H.W. Bush Carrier Strike Group is operating in the Arabian Sea.</p>
<h3 class="x">Carrier Strike Group 10</h3>
<p class="x"><b>Carrier</b><br />\nUSS <i>George H. W. Bush</i>\u00a0(CVN-77), homeported at Naval Station Norfolk, Va.</p>
<p class="x"><b>Carrier Air Wing 7</b></p>
${cap('A jet launches from USS George H.W. Bush (CVN-77).')}
<ul><li><span role="presentation">Strike Fighter Squadron (VFA) 103.</span></li></ul>
<p class="x"><b>Destroyer Squadron 22</b></p>
${cap('A ceremony aboard USS Theodore Roosevelt (CVN-71).')}
<p class="x">Destroyer Squadron 22 is based in Norfolk and embarked on <i>George H.W. Bush</i>.</p>
<p>Aircraft carrier USS <i>Theodore Roosevelt </i>(CVN-71) is operating in the Arabian Sea. Strike Group 9 is composed of <i>Theodore Roosevelt</i>, Carrier Air Wing (CVW) 11, Destroyer Squadron 23 and cruiser USS <i>Chosin</i>\u00a0(CG-65).</p>
<h3 class="x">Carrier Strike Group 9</h3>
<p class="x"><b>Carrier</b><br />\nUSS <i>Theodore Roosevelt </i>(CVN-71), homeported at Naval Air Station North Island, Calif.</p>
<p class="x"><b>Carrier Air Wing 11</b></p>
${cap('Watch on the bridge of USS Theodore Roosevelt (CVN-71).')}
<ul><li><span role="presentation">Strike Fighter Squadron (VFA) 154.</span></li></ul>
<p class="x"><b>Air Defense Commander</b></p>
<ul><li><span role="presentation">USS <i>Chosin </i>(CG-65), homeported at Naval Station San Diego, Calif.</span></li></ul>
<p class="x"><b>Destroyer Squadron 23</b></p>
<p class="x">Destroyer Squadron 23 is based in San Diego and embarked aboard <i>Theodore Roosevelt</i>.</p>
<ul>
<li><span role="presentation">USS <i>Paul Hamilton </i>(DDG-60), homeported at Naval Station San Diego.</span></li>
<li><span role="presentation">USS <i>Decatur </i>(DDG-73), homeported at Naval Station Pearl Harbor, Hawaii.</span></li>
</ul>
<p class="x">Amphibious assault ship USS <i>Makin Island </i>(LHD-8) and USS <i>John P. Murtha</i> (LPD-26) are operating in the Arabian Sea. The Makin Island Amphibious Ready Group includes <i>Makin Island, John P. Mutha, </i><i>Anchorage </i>and the embarked 13th Marine Expeditionary Unit.</p>
${cap('Well deck operations aboard USS Makin Island (LHD-8).')}
<p class="x">Additionally, deployed warships in the region include:</p>
<ul>
<li><span role="presentation">USS <i>John Paul Jones </i>(DDG-53), homeported at Naval Station Everett, Wash.</span></li>
<li><span role="presentation">USS <i>Mason </i>(DDG-87), homeported at Naval Station Mayport.</span></li>
<li>USS<em> Oscar Austin</em> (DDG-79), <span role="presentation">homeported at Naval Station Rota.</span></li>
<li><span role="presentation">USS <i>Princeton </i>(CG-59), homeported at Naval Base San Diego.</span></li>
<li>USS <em>Santa Barbara </em>(LCS-32), based at <span role="presentation">Naval Base San Diego.</span></li>
</ul>
<h2>In the Indian Ocean</h2>
${cap('Sailors aboard USS Boxer (LHD-4) and USS Tripoli (LHA-7) with an F-35B of the 31st Marine Expeditionary Unit.')}
<p>The Boxer Amphibious Ready Group is operating in the Indian Ocean. The group includes amphibious assault ship USS <i>Boxer</i> (LHD-4), USS <i>Comstock</i> (LSD-45), USS <i>Portland</i>\u00a0(LPD-27) and the 11th Marine Expeditionary Unit.</p>
<p>Also operating in the region are:</p>
<ul><li>USS <i>Mustin</i> (DDG-89), homeported in Yokosuka, Japan</li><li>USS <i>Miguel Keith</i> (ESB-5), homeported in Apra Harbor, Guam</li></ul>
<h2>In the Western Atlantic</h2>
<div>Aircraft carrier USS <i>Nimitz </i>(CVN-68) is underway in the Western Atlantic, having departed Thursday from Norfolk, Va.</div>
<p>USS <i>Wasp</i> (LHD-1) is underway off Norfolk, Va. USS <i>Kearsarge</i> (LHD-3) trained with the Iwo Jima Amphibious Ready Group last month.</p>
`;

const report = usniParseArticle(FIXTURE, 'https://news.usni.org/x', '2026-12-07T13:20:00', 'Dec. 7, 2026');
const group = (name) => report.strikeGroups.find((sg) => sg.name === name);
const ship = (hull, region) => report.vessels.find((v) => v.hullNumber === hull && v.region === region);

const MAKIN = 'Makin Island Amphibious Ready Group / 13th Marine Expeditionary Unit';
const BOXER = 'Boxer Amphibious Ready Group / 11th Marine Expeditionary Unit';

describe('USNI strike-group rosters (Dec. 7, 2026 structure)', () => {
  it('keeps each group on its own carrier', () => {
    assert.equal(group('Carrier Strike Group 5').carrier, 'USS George Washington (CVN-73)');
    assert.equal(group('Carrier Strike Group 10').carrier, 'USS George H. W. Bush (CVN-77)'); // the roster's spelling
    assert.equal(group('Carrier Strike Group 9').carrier, 'USS Theodore Roosevelt (CVN-71)');
  });

  it('lists only the roster as members: no other carriers, captions, narrative or independent deployers', () => {
    assert.deepEqual(group('Carrier Strike Group 9').escorts, [
      'USS Theodore Roosevelt (CVN-71)', 'USS Chosin (CG-65)', 'USS Paul Hamilton (DDG-60)', 'USS Decatur (DDG-73)',
    ]);
    assert.deepEqual(group('Carrier Strike Group 10').escorts, ['USS George H. W. Bush (CVN-77)']);
    assert.deepEqual(group('Carrier Strike Group 5').escorts, [
      'USS George Washington (CVN-73)', 'USS John Finn (DDG-113)', 'USS Milius (DDG-69)', 'USS Higgins (DDG-76)',
    ]);
  });

  it('reads air wing and destroyer squadron from the group\'s own section', () => {
    assert.equal(group('Carrier Strike Group 10').airWing, 'Carrier Air Wing 7');
    assert.equal(group('Carrier Strike Group 10').destroyerSquadron, 'Destroyer Squadron 22');
    assert.equal(group('Carrier Strike Group 9').airWing, 'Carrier Air Wing 11');
    assert.equal(group('Carrier Strike Group 9').destroyerSquadron, 'Destroyer Squadron 23');
    assert.equal(group('Carrier Strike Group 5').destroyerSquadron, 'Destroyer Squadron 15');
  });

  it('assigns each vessel to the group it belongs to', () => {
    assert.equal(ship('CVN-77', 'Arabian Sea').strikeGroup, 'Carrier Strike Group 10');
    assert.equal(ship('CVN-71', 'Arabian Sea').strikeGroup, 'Carrier Strike Group 9');
    assert.equal(ship('CG-65', 'Arabian Sea').strikeGroup, 'Carrier Strike Group 9');
    assert.equal(ship('CVN-73', 'Philippine Sea').strikeGroup, 'Carrier Strike Group 5');
    assert.equal(ship('LHD-8', 'Arabian Sea').strikeGroup, MAKIN); // its ARG, not CSG 9
    assert.equal(ship('DDG-53', 'Arabian Sea').strikeGroup, '');
    assert.equal(ship('CVN-68', 'Western Atlantic').strikeGroup, '');
  });

  it('takes status from the ship\'s own sentence and ignores "homeported in"', () => {
    assert.equal(ship('LHA-7', 'Japan').deploymentStatus, 'in-port');
    assert.equal(ship('LPD-23', 'Japan').deploymentStatus, 'underway');
    assert.equal(ship('CVN-68', 'Western Atlantic').deploymentStatus, 'underway');
    for (const [hull, region] of [['CVN-73', 'Philippine Sea'], ['CVN-77', 'Arabian Sea'], ['CVN-71', 'Arabian Sea'], ['DDG-113', 'Philippine Sea']]) {
      assert.notEqual(ship(hull, region).deploymentStatus, 'in-port', `${hull} is at sea, not in port`);
    }
  });

  it('still records every ship mentioned, once per region', () => {
    for (const hull of ['DDG-79', 'LHA-7', 'LPD-23', 'CVN-73', 'T-AKE 6', 'CVN-77', 'CVN-71', 'CG-65', 'LHD-8', 'LPD-26', 'DDG-53', 'LCS-32', 'CVN-68']) {
      assert.ok(report.vessels.some((v) => v.hullNumber === hull), `missing ${hull}`);
    }
    assert.equal(report.vessels.filter((v) => v.hullNumber === 'CVN-71' && v.region === 'Arabian Sea').length, 1);
  });
});

describe('USNI amphibious ready groups (described in prose, no <h3>)', () => {
  it('builds each ARG named after a ship in the report, with the embarked MEU in its name', () => {
    assert.deepEqual(report.strikeGroups.map((sg) => sg.name).filter((n) => /Amphibious/.test(n)), [MAKIN, BOXER]);
  });

  it('lists the amphibious ships the report assigns, misspelled or in another region', () => {
    // "John P. Mutha" is USNI's typo; Anchorage is in Japan, assigned to the ARG.
    assert.deepEqual(group(MAKIN).escorts, ['USS Makin Island (LHD-8)', 'USS Anchorage (LPD-23)', 'USS John P. Murtha (LPD-26)']);
    assert.deepEqual(group(BOXER).escorts, ['USS Boxer (LHD-4)', 'USS Comstock (LSD-45)', 'USS Portland (LPD-27)']);
    assert.equal(group(BOXER).carrier, '');
  });

  it('assigns the members and nothing else: no escorts, captions or other amphibs', () => {
    assert.equal(ship('LPD-23', 'Japan').strikeGroup, MAKIN);
    assert.equal(ship('LPD-26', 'Arabian Sea').strikeGroup, MAKIN);
    assert.equal(ship('LSD-45', 'Indian Ocean').strikeGroup, BOXER);
    assert.equal(ship('DDG-89', 'Indian Ocean').strikeGroup, '');
    assert.equal(ship('ESB-5', 'Indian Ocean').strikeGroup, '');
    assert.equal(ship('LHA-7', 'Japan').strikeGroup, '');
    assert.equal(ship('LHD-1', 'Western Atlantic').strikeGroup, '');
    // An ARG whose flagship the report does not list is not invented.
    assert.equal(ship('LHD-3', 'Western Atlantic').strikeGroup, '');
    assert.ok(!report.strikeGroups.some((sg) => /Iwo Jima|31st/.test(sg.name)));
  });
});

describe('USNI ship descriptions', () => {
  it('is the ship\'s own sentence, not the start of its region\'s section', () => {
    assert.equal(ship('LPD-23', 'Japan').activityDescription,
      'USS Anchorage (LPD-23), assigned to the Makin Island Amphibious Ready Group, departed Monday from Yokosuka, Japan.');
    assert.equal(ship('LHA-7', 'Japan').activityDescription, 'USS Tripoli (LHA-7) is in port in Sasebo, Japan.');
  });

  it('prefers the report\'s text to a photo caption that mentions the ship first', () => {
    assert.equal(ship('CVN-73', 'Philippine Sea').activityDescription,
      'Aircraft carrier USS George Washington (CVN-73), along with Carrier Air Wing (CVW) 5, is in the Philippine Sea.');
  });

  it('falls back to the caption for a ship the report names only there', () => {
    assert.match(ship('T-AKE 6', 'Philippine Sea').activityDescription, /^Replenishment with USS George Washington/);
  });

  it('finds a ship written without a space before its name\'s markup (USS<em> Oscar Austin</em>)', () => {
    assert.equal(ship('DDG-79', 'Arabian Sea').name, 'USS Oscar Austin');
    assert.equal(ship('DDG-79', 'Arabian Sea').activityDescription, 'USS Oscar Austin (DDG-79), homeported at Naval Station Rota.');
  });
});
