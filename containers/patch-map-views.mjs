#!/usr/bin/env node
// Build-time source patches for switching mission presets (Crisis Desk,
// Market Watch, ...) on the map.
//
// 1. Carriers vanish on short time windows. USNI fleet positions come from a
//    weekly report, and the map stamps each one with the article's date, so
//    the time filter hides them on 1h/6h/24h/48h. Crisis Desk switches the map
//    to 24h, so picking it hides every carrier strike group. These positions
//    are estimates (the popup already says so and gives the report date), not
//    sightings in a time window, so they are exempt from the filter in all
//    three renderers (3D globe, 2D WebGL map, SVG map).
//
// 2. Layer checkboxes out of sync on the 3D globe. GlobeMap.setLayers(), which
//    presets call, changes what is drawn but not the checkboxes, so a layer a
//    preset turns off still looks checked (and one it turns on looks
//    unchecked). Turning it back on then takes uncheck + recheck. The 2D map
//    already syncs its checkboxes in setLayers(); this does the same.
//
// 3. Crisis Desk keeps Orbital Surveillance on. The preset turns off every
//    layer it doesn't list; for this deployment's audience satellite coverage
//    belongs with conflict and posture.
//
// 4. Every preset keeps the Military layer on. Nine of the ten presets turn
//    it off, which hides the carrier strike groups, and showing fleet
//    posture is this deployment's main job (an NROTC unit's wall).
//
// Guarded like patch-country-overrides.mjs: every anchor must match exactly
// once and the fix must not already be present, or the build fails so a human
// looks at it instead of shipping a silent no-op.
//
// Runs from the upstream source root: node containers/patch-map-views.mjs

import { readFileSync, writeFileSync } from 'node:fs';

const TAG = 'fork patch: containers/patch-map-views.mjs';
const files = new Map();
let failed = false;

function load(file) {
  if (!files.has(file)) files.set(file, readFileSync(file, 'utf8'));
  return files.get(file);
}

function patch(file, label, anchor, replacement, { count = 1 } = {}) {
  const src = load(file);
  const hits = src.split(anchor).length - 1;
  if (hits !== count) {
    console.error(`[patch-map-views] ${label}: anchor found ${hits} times in ${file} (expected ${count}) — update the patch`);
    failed = true;
    return;
  }
  files.set(file, src.split(anchor).join(replacement));
  console.log(`[patch-map-views] ${label}: patched ${file}${count > 1 ? ` (${count} places)` : ''}`);
}

// --- 1. USNI estimates are exempt from the time filter ----------------------
for (const file of ['src/components/GlobeMap.ts', 'src/components/DeckGLMap.ts', 'src/components/Map.ts']) {
  if (load(file).includes(TAG)) {
    console.error(`[patch-map-views] ${file} is already patched — the build ran the patch twice?`);
    process.exit(1);
  }
}

patch('src/components/GlobeMap.ts', 'USNI vessels (globe)',
  '      _time: parseTimestamp(v.lastAisUpdate),\n',
  `      _time: v.usniSource ? null : parseTimestamp(v.lastAisUpdate), // ${TAG}\n`);

patch('src/components/GlobeMap.ts', 'USNI vessel clusters (globe)',
  '    const vessels = cluster.vessels.filter(v => (parseTimestamp(v.lastAisUpdate) ?? Infinity) >= cutoff);\n',
  `    const vessels = cluster.vessels.filter(v => (v.usniSource ? Infinity : (parseTimestamp(v.lastAisUpdate) ?? Infinity)) >= cutoff); // ${TAG}\n`);

for (const [file, count] of [['src/components/DeckGLMap.ts', 2], ['src/components/Map.ts', 2]]) {
  patch(file, 'USNI vessels and clusters (2D)',
    '(vessel) => vessel.lastAisUpdate)',
    `(vessel) => (vessel.usniSource ? null : vessel.lastAisUpdate)) /* ${TAG} */`,
    { count });
}

// --- 2. Globe checkboxes follow setLayers() --------------------------------
patch('src/components/GlobeMap.ts', 'layer checkboxes follow setLayers (globe)',
  '    this.layers = { ...layers, dayNight: false };\n',
  '    this.layers = { ...layers, dayNight: false };\n' +
  `    // ${TAG}: keep the layer checkboxes in step with what is drawn.\n` +
  '    for (const [key, value] of Object.entries(this.layers)) {\n' +
  '      const toggle = this.layerTogglesEl?.querySelector(`.layer-toggle[data-layer="${key}"] input`) as HTMLInputElement | null;\n' +
  '      if (toggle && toggle.checked !== !!value) toggle.checked = !!value;\n' +
  '    }\n');

// --- 3. Crisis Desk includes Orbital Surveillance ---------------------------
patch('src/services/mission-presets.ts', 'Crisis Desk keeps satellites',
  "      'natural',\n      'ciiChoropleth',\n    ],\n  },\n  {\n    id: 'supply-chain-risk',\n",
  `      'natural',\n      'ciiChoropleth',\n      'satellites', // ${TAG}\n    ],\n  },\n  {\n    id: 'supply-chain-risk',\n`);

// --- 4. Every preset keeps the Military layer on ---------------------------
patch('src/services/mission-presets.ts', 'presets keep Military on',
  '  for (const key of resolvedPreset.layers) {\n    candidateLayers[key] = true;\n  }\n',
  '  for (const key of resolvedPreset.layers) {\n    candidateLayers[key] = true;\n  }\n' +
  `  candidateLayers.military = true; // ${TAG}: carriers stay on the wall in every view\n`);

if (failed) process.exit(1);
for (const [file, src] of files) writeFileSync(file, src);
console.log('[patch-map-views] done');
