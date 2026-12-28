// Cyber Incidents scope: 14-day window, health/banking breach candidates that
// the classifier did not label `cyber`, the finance digest, and the map's
// snapshot check agreeing with the seeder. Uses upstream's real
// selectCandidates() and isCyberIncidentsSnapshot(). Fails without
// containers/cyber-incidents-scope/patch.mjs. From the checkout root:
//   NODE_NO_WARNINGS=1 npx tsx --test containers/cyber-incidents-scope/scope.test.mts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';

const root = process.cwd();
const seeder = await import(pathToFileURL(join(root, 'scripts/seed-cyber-incidents.mjs')).href);
const shared = await import(pathToFileURL(join(root, 'shared/cyber-incidents.ts')).href);

const DAY = 86_400_000;
const NOW = Date.parse('2026-12-28T15:00:00Z');
let n = 0;
const item = (title: string, category: string, ageDays = 1, snippet = '') => ({
  title, snippet, link: `https://news.example/${++n}`, source: 'Example', publisherName: 'Example',
  publishedAt: NOW - ageDays * DAY, threat: { category, level: 'medium' },
});
const titles = (items: unknown[]) => seeder.selectCandidates([{ categories: { all: { items } } }], NOW)
  .map((c: { title: string }) => c.title);

test('a patient-data breach labelled health is a candidate (Quest Diagnostics)', () => {
  const t = 'Blood test giant data breach exposes 2.45 million patients';
  assert.ok(titles([item(t, 'health')]).includes(t), 'health-labelled breach skipped (unpatched)');
});

test('a bank-customer breach labelled economic is a candidate', () => {
  const t = 'Credit union says hackers stole customer account data';
  assert.ok(titles([item(t, 'economic')]).includes(t));
});

test('breach wording without people data, or people data without a breach, is not', () => {
  const got = titles([
    item('Ceasefire breach reported along the border', 'conflict'),
    item('Hospital workers strike for a third day', 'health'),
    item('Bank raises interest rates again', 'economic'),
  ]);
  assert.deepEqual(got, []);
});

test('items labelled cyber are still candidates as before', () => {
  const t = 'Ransomware gang claims attack on city council';
  assert.ok(titles([item(t, 'cyber')]).includes(t));
});

test('the window is 14 days', () => {
  const ten = 'Insurer confirms ransomware attack on claims system';
  const twenty = 'Retailer reports breach of loyalty accounts';
  const got = titles([item(ten, 'cyber', 10), item(twenty, 'cyber', 20)]);
  assert.ok(got.includes(ten), '10-day-old report dropped: window still 7 days (unpatched)');
  assert.ok(!got.includes(twenty), '20-day-old report kept: window too long');
  assert.equal(seeder.CYBER_INCIDENTS_WINDOW_DAYS, 14);
});

test('the map accepts what the seeder publishes (same windowDays)', () => {
  assert.equal(shared.CYBER_INCIDENTS_WINDOW_DAYS, seeder.CYBER_INCIDENTS_WINDOW_DAYS,
    'seeder and map disagree: the map would reject every snapshot and the layer would be empty');
  const snapshot = { incidents: [], windowDays: seeder.CYBER_INCIDENTS_WINDOW_DAYS, generatedAt: NOW };
  assert.equal(shared.isCyberIncidentsSnapshot(snapshot), true);
});

test('the finance digest is read for banking breaches', () => {
  assert.ok(seeder.DIGEST_KEYS.includes('news:digest:v1:finance:en'));
});

test("the layer's English help text says 14 days", () => {
  const en = readFileSync(join(root, 'src/locales/en.json'), 'utf8');
  const cyber = en.split('\n').filter((l) => /cyberIncidents"|An incident stays for/.test(l) && /\b(7|14) days\b/.test(l));
  assert.ok(cyber.length >= 2, 'cyber incidents help text not found');
  for (const line of cyber) assert.match(line, /\b14 days\b/, line.trim().slice(0, 90));
});

test('health and banking breaches under 100,000 people are skipped; larger or uncounted ones are not', () => {
  const keep = [
    'Bank says hackers accessed 500,000 customer accounts',
    'Hospital ransomware attack: 1.2M patients notified',
    'Clinic reports data breach affecting patients',
  ];
  const skip = [
    'Dental practice data breach exposes 3,200 patients',
    'Credit union breach affects 12k members',
    'Insurer data breach impacts 85,000 current and former members',
  ];
  const got = titles([...keep, ...skip].map((t) => item(t, 'health')));
  for (const t of keep) assert.ok(got.includes(t), `kept: ${t}`);
  for (const t of skip) assert.ok(!got.includes(t), `should skip: ${t}`);
});

test('the size floor leaves items labelled cyber alone', () => {
  const t = 'Dental practice data breach exposes 3,200 patients';
  assert.ok(titles([item(t, 'cyber')]).includes(t));
});
