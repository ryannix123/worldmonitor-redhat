// Regression test for containers/usni-fleet-parser/patch.mjs, run in the relay
// build after the patch (node --test). The fixture reproduces the STRUCTURE of
// the Dec. 7, 2026 USNI Fleet and Marine Tracker (headings, caption/roster/
// narrative placement, the independently-deployed list) with our own filler
// wording, which is what made upstream's parser mis-assign carriers.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { describe, it } from 'node:test';

const require = createRequire(import.meta.url);
const { usniParseArticle } = require(process.env.USNI_PARSER || `${process.cwd()}/scripts/lib/usni-fleet-parser.cjs`);

const cap = (t) => `<figure class="wp-caption"><img src="x.jpg"><figcaption class="wp-caption-text">${t}</figcaption></figure>`;
const FIXTURE = `
<h2>In the Philippine Sea</h2>
${cap('USS George Washington (CVN-73) alongside USNS Amelia Earhart (T-AKE-6).')}
<p>USS George Washington (CVN-73) is operating in the Philippine Sea.</p>
<h3>Carrier Strike Group 5</h3>
${cap('Flight operations aboard USS George Washington (CVN-73).')}
<p><strong>Carrier</strong><br>USS George Washington (CVN-73), forward deployed to Yokosuka, Japan.</p>
<p><strong>Carrier Air Wing 5</strong></p><ul><li>Strike Fighter Squadron 102</li></ul>
<p><strong>Destroyer Squadron 15</strong></p>
${cap('USS John Finn (DDG-113) with USNS Amelia Earhart (T-AKE-6).')}
<ul><li>USS John Finn (DDG-113)</li><li>USS Milius (DDG-69)</li><li>USS Higgins (DDG-76)</li></ul>
<h2>In the Arabian Sea</h2>
${cap('USS George H.W. Bush (CVN-77) in the Arabian Sea.')}
<p>Two carriers are operating in the Arabian Sea.</p>
<h3>Carrier Strike Group 10</h3>
<p><strong>Carrier Air Wing 7</strong></p><ul><li>Strike Fighter Squadron 103</li></ul>
${cap('An EA-18G launches from USS George H.W. Bush (CVN-77).')}
<p><strong>Carrier</strong><br>USS George H. W. Bush (CVN-77), homeported at Naval Station Norfolk, Va.</p>
<p><strong>Destroyer Squadron 22</strong></p>
${cap('A replenishment with USS Theodore Roosevelt (CVN-71).')}
<p>USS Theodore Roosevelt (CVN-71) joined the Bush in the Arabian Sea last week.</p>
<h3>Carrier Strike Group 9</h3>
<p><strong>Carrier</strong><br>USS Theodore Roosevelt (CVN-71), homeported at San Diego, Calif.</p>
<p><strong>Carrier Air Wing 11</strong></p>
${cap('Flight deck of USS Theodore Roosevelt (CVN-71).')}
<p><strong>Air Defense Commander</strong><br>USS Chosin (CG-65)</p>
<p><strong>Destroyer Squadron 23</strong></p>
<ul><li>USS Paul Hamilton (DDG-60)</li><li>USS Decatur (DDG-73)</li></ul>
<p>USS Makin Island (LHD-8) and USS John P. Murtha (LPD-26) are also in the region with the Makin Island ARG.</p>
${cap('USS Makin Island (LHD-8) underway.')}
<p>Additionally, deployed warships in the region include:</p>
<ul><li>USS John Paul Jones (DDG-53)</li><li>USS Mason (DDG-87)</li><li>USS Princeton (CG-59)</li><li>USS Charleston (LCS-18)</li></ul>
<h2>In the Western Atlantic</h2>
<p>USS Nimitz (CVN-68) is underway in the Western Atlantic.</p>
`;

const report = usniParseArticle(FIXTURE, 'https://news.usni.org/x', '2026-12-07T13:20:00', 'Dec. 7, 2026');
const group = (name) => report.strikeGroups.find((sg) => sg.name === name);
const ship = (hull, region) => report.vessels.find((v) => v.hullNumber === hull && v.region === region);

describe('USNI strike-group rosters (Dec. 7, 2026 structure)', () => {
  it('keeps each group on its own carrier', () => {
    assert.equal(group('Carrier Strike Group 5').carrier, 'USS George Washington (CVN-73)');
    assert.equal(group('Carrier Strike Group 10').carrier, 'USS George H. W. Bush (CVN-77)'); // the roster's spelling
    assert.equal(group('Carrier Strike Group 9').carrier, 'USS Theodore Roosevelt (CVN-71)');
  });

  it('lists only the roster as members: no other carriers, captions or independent deployers', () => {
    assert.deepEqual(group('Carrier Strike Group 9').escorts, [
      'USS Theodore Roosevelt (CVN-71)', 'USS Chosin (CG-65)', 'USS Paul Hamilton (DDG-60)', 'USS Decatur (DDG-73)',
    ]);
    const csg10 = group('Carrier Strike Group 10').escorts;
    assert.ok(!csg10.some((e) => e.includes('CVN-71')), `CSG 10 must not include Theodore Roosevelt: ${csg10}`);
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
    assert.equal(ship('CVN-73', 'Philippine Sea').strikeGroup, 'Carrier Strike Group 5');
    assert.equal(ship('LHD-8', 'Arabian Sea').strikeGroup, '');
    assert.equal(ship('DDG-53', 'Arabian Sea').strikeGroup, '');
    assert.equal(ship('CVN-68', 'Western Atlantic').strikeGroup, '');
  });

  it('still records every ship mentioned, once per region', () => {
    for (const hull of ['CVN-73', 'T-AKE-6', 'CVN-77', 'CVN-71', 'CG-65', 'LHD-8', 'LPD-26', 'DDG-53', 'LCS-18', 'CVN-68']) {
      assert.ok(report.vessels.some((v) => v.hullNumber === hull), `missing ${hull}`);
    }
    assert.equal(report.vessels.filter((v) => v.hullNumber === 'CVN-71' && v.region === 'Arabian Sea').length, 1);
  });
});
