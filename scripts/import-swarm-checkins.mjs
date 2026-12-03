#!/usr/bin/env node
/**
 * Privacy-first Foursquare / Swarm full data-export importer for mattbriselli.com.
 *
 * Usage:
 *   node scripts/import-swarm-checkins.mjs <checkins.json-or-export-folder> [--dry-run]
 *
 * Imports from a full Foursquare GDPR export folder:
 *   1. Public historical check-ins (`checkins*.json`), deduped against existing map pins.
 *   2. High-confidence passive visits (`unconfirmed_visits.json`, dwell >= 10 min).
 *   3. Public Swarm photos (`photos1.json`, visibility === "public") via fastly.4sqi.net.
 *   4. Foursquare tips (`tips.json`) as captions/snippets where no Google Maps review exists.
 *   5. City/State/Country inference from `visits.json` + existing pins.
 *
 * Strictly enforces:
 *   - Fail-closed geofence guard (refuses to run without .swarm-blocklist.local.json or PRIVACY_GEOFENCE_JSON).
 *   - 7-day rolling location embargo.
 *   - 250 m doorstep exclusion, private/errand venue scrubbing, coarse home-zone labels,
 *     stripping of repeat-visit counts/firstDate inside home zones, and density-matched
 *     spatial thinning (`thinHomeZones`).
 */
import fs from "node:fs";
import path from "node:path";
import {
  filterAndBlurPlace,
  findMatchingZone,
  isTooRecent,
  loadPrivacyConfig,
  shouldMaskRepeatVisits,
  thinHomeZones
} from "./privacy-geofence.mjs";

const inputArg = process.argv[2];
const isDryRun = process.argv.includes("--dry-run");
const MIN_UNCONFIRMED_DWELL_MIN = 10;

if (!inputArg || !fs.existsSync(inputArg)) {
  console.error("Usage: node scripts/import-swarm-checkins.mjs <checkins.json | export-folder> [--dry-run]");
  process.exit(1);
}

const privacyConfig = loadPrivacyConfig();
if (!privacyConfig.zones.length) {
  console.error(
    "Refusing to import Foursquare export without PRIVACY_GEOFENCE_JSON or .swarm-blocklist.local.json configured (fail-closed safety guard)."
  );
  process.exit(1);
}

const regionNames = new Intl.DisplayNames(["en"], { type: "region" });
function formatCountry(cc) {
  if (!cc) return "";
  const up = String(cc).trim().toUpperCase();
  if (up === "US" || up === "USA" || up === "UNITED STATES") return "";
  if (up.length === 2) {
    try {
      return regionNames.of(up) || up;
    } catch {
      return up;
    }
  }
  return String(cc).trim();
}

function normName(s) {
  return String(s || "")
    .replace(/\s*\([^)]*\)/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function parseDateStr(createdTs, timeZoneOffsetMin) {
  if (typeof createdTs === "number" && createdTs > 0) {
    const offsetSec = Number.isFinite(Number(timeZoneOffsetMin)) ? Number(timeZoneOffsetMin) * 60 : 0;
    return new Date((createdTs + offsetSec) * 1000).toISOString().slice(0, 10);
  }
  if (typeof createdTs === "string") {
    const trimmed = createdTs.trim();
    if (/^\d{4}-\d{2}-\d{2}/.test(trimmed)) return trimmed.slice(0, 10);
  }
  return "";
}

function stripZoneTokens(str, zone) {
  if (!str || !zone?.matchRegex) return str;
  try {
    const re = new RegExp(`\\s*[-–·,]?\\s*(${zone.matchRegex})`, "gi");
    return str.replace(re, "").trim();
  } catch {
    return str;
  }
}

function readJsonItems(filePath) {
  if (!fs.existsSync(filePath)) return [];
  const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (Array.isArray(parsed)) return parsed;
  return parsed?.response?.checkins?.items || parsed?.items || parsed?.checkins || [];
}

const stat = fs.statSync(inputArg);
const exportDir = stat.isDirectory() ? inputArg : path.dirname(inputArg);
const checkinFiles = stat.isDirectory()
  ? fs
      .readdirSync(inputArg)
      .filter((f) => /^checkins\d*\.json$/i.test(f))
      .sort((a, b) => Number((a.match(/\d+/) || [0])[0]) - Number((b.match(/\d+/) || [0])[0]))
      .map((f) => path.join(inputArg, f))
  : [inputArg];

const mapsIndexPath = path.resolve("data/maps-index.json");
const mapsPinsPath = path.resolve("data/maps-pins.json");
const mapsIndex = JSON.parse(fs.readFileSync(mapsIndexPath, "utf8"));
const mapsPins = fs.existsSync(mapsPinsPath)
  ? JSON.parse(fs.readFileSync(mapsPinsPath, "utf8"))
  : { extraPins: [], mapOnlyPins: [] };

// 1. Build a fast spatial location lookup from visits.json + existing map pins
const locGrid = new Map();
function addLocCell(lat, lng, label, countryIso) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || !label || label === "Visited Venue") return;
  const gx = Math.round(lat * 10);
  const gy = Math.round(lng * 10);
  const key = `${gx},${gy}`;
  if (!locGrid.has(key)) locGrid.set(key, []);
  const arr = locGrid.get(key);
  if (arr.length < 12) arr.push({ lat, lng, label, countryIso: countryIso || "US" });
}

for (const p of [...(mapsIndex.places || []), ...(mapsPins.extraPins || [])]) {
  addLocCell(Number(p.lat), Number(p.lng), p.location, p.countryIso || "US");
}
for (const t of mapsPins.mapOnlyPins || []) {
  addLocCell(Number(t[0]), Number(t[1]), t[3], "");
}

const visitsItems = stat.isDirectory() ? readJsonItems(path.join(exportDir, "visits.json")) : [];
for (const v of visitsItems) {
  const lat = Number(v.latitude);
  const lng = Number(v.longitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
  const city = String(v.city || "").trim();
  const state = String(v.state || "").trim();
  const country = formatCountry(v.countryCode);
  const label = [city, state && (!country || v.countryCode === "US" || v.countryCode === "CA") ? state : "", country]
    .filter(Boolean)
    .join(", ");
  if (label) addLocCell(lat, lng, label, String(v.countryCode || "US").toUpperCase());
}

function inferLocation(lat, lng) {
  const gx = Math.round(lat * 10);
  const gy = Math.round(lng * 10);
  let best = null;
  let bestDist2 = 0.04; // ~0.2 deg (~20 km) max radius
  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      const bucket = locGrid.get(`${gx + dx},${gy + dy}`);
      if (!bucket) continue;
      for (const entry of bucket) {
        const d2 = (entry.lat - lat) ** 2 + (entry.lng - lng) ** 2;
        if (d2 < bestDist2) {
          bestDist2 = d2;
          best = entry;
        }
      }
    }
  }
  return best || { label: "Visited Venue", countryIso: "US" };
}

// 2. Index existing map pins by normalized name for accurate deduplication & enrichment
const existingByNorm = new Map();
function indexExisting(entry) {
  const n = normName(entry.name);
  if (!n) return;
  if (!existingByNorm.has(n)) existingByNorm.set(n, []);
  existingByNorm.get(n).push(entry);
}

(mapsIndex.places || []).forEach((p, idx) =>
  indexExisting({ kind: "index", idx, obj: p, name: p.name, lat: Number(p.lat), lng: Number(p.lng) })
);
(mapsPins.extraPins || []).forEach((p, idx) =>
  indexExisting({ kind: "extra", idx, obj: p, name: p.name, lat: Number(p.lat), lng: Number(p.lng) })
);
(mapsPins.mapOnlyPins || []).forEach((t, idx) =>
  indexExisting({ kind: "tuple", idx, obj: t, name: String(t[2] || ""), lat: Number(t[0]), lng: Number(t[1]) })
);

function findExistingMatch(name, lat, lng, maxDeg = 0.08) {
  const n = normName(name);
  const candidates = existingByNorm.get(n);
  if (!candidates) return null;
  let best = null;
  let bestD2 = maxDeg * maxDeg;
  for (const c of candidates) {
    const d2 = (c.lat - lat) ** 2 + (c.lng - lng) ** 2;
    if (d2 < bestD2) {
      bestD2 = d2;
      best = c;
    }
  }
  return best;
}

// 3. Scan checkins*.json
let rawCheckinsCount = 0;
let held7dCheckins = 0;
let droppedPrivateFlag = 0;
let droppedPrivacyCheckins = 0;
let matchedExistingCheckinVenues = 0;

const checkinById = new Map();
const venueById = new Map(); // All clean venues from check-ins (including those already on map)
const newVenuesByNorm = new Map(); // Newly discovered venues to add

for (const file of checkinFiles) {
  const items = readJsonItems(file);
  rawCheckinsCount += items.length;
  for (const ci of items) {
    const createdTs = ci?.createdAt || ci?.created || ci?.date || "";
    if (isTooRecent(createdTs, privacyConfig.embargoDays)) {
      held7dCheckins++;
      continue;
    }
    if (ci?.private || ci?.venue?.private) {
      droppedPrivateFlag++;
      continue;
    }

    const v = ci?.venue || ci;
    const rawName = String(v?.name || "").trim();
    const loc = v?.location || {};
    const lat = Number(loc.lat ?? ci?.lat ?? v?.lat);
    const lng = Number(loc.lng ?? loc.lon ?? ci?.lng ?? v?.lng);
    if (!rawName || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;

    const catList = v?.categories || [];
    const catNames = catList.map((c) => c?.name || c?.shortName || "").join(" ");
    const primaryCat = String(catList[0]?.shortName || catList[0]?.name || "").trim();
    const visitDate = parseDateStr(createdTs, ci?.timeZoneOffset);

    let locLabel = [
      loc.city || "",
      loc.state || "",
      formatCountry(loc.country || loc.cc)
    ]
      .filter(Boolean)
      .join(", ");
    let countryIso = String(loc.cc || "").toUpperCase();
    if (!locLabel) {
      const inferred = inferLocation(lat, lng);
      locLabel = inferred.label;
      if (!countryIso) countryIso = inferred.countryIso;
    }

    const matchedZone = findMatchingZone(lat, lng, privacyConfig.zones, `${rawName} ${locLabel}`);
    const safe = filterAndBlurPlace(
      {
        name: rawName,
        location: locLabel || "Visited Venue",
        category: catNames,
        lat,
        lng,
        dateOrTs: createdTs,
        source: "swarm"
      },
      privacyConfig
    );
    if (!safe) {
      droppedPrivacyCheckins++;
      continue;
    }

    const name = matchedZone ? stripZoneTokens(rawName, matchedZone) || rawName : rawName;
    if (matchedZone?.matchRegex && new RegExp(matchedZone.matchRegex, "i").test(name)) {
      droppedPrivacyCheckins++;
      continue;
    }

    const vid = String(v?.id || `${normName(name)}|${safe.lat.toFixed(3)},${safe.lng.toFixed(3)}`);
    if (ci?.id) {
      checkinById.set(String(ci.id), {
        venueId: vid,
        name,
        lat: safe.lat,
        lng: safe.lng,
        location: safe.location,
        countryIso: countryIso || "US",
        date: visitDate,
        inZone: Boolean(safe.inZone)
      });
    }

    const prevV = venueById.get(vid);
    if (prevV) {
      prevV.count += 1;
      if (visitDate) {
        if (!prevV.firstDate || visitDate < prevV.firstDate) prevV.firstDate = visitDate;
        if (!prevV.lastDate || visitDate > prevV.lastDate) prevV.lastDate = visitDate;
      }
      if (!prevV.category && primaryCat) prevV.category = primaryCat;
    } else {
      venueById.set(vid, {
        venueId: vid,
        name,
        lat: safe.lat,
        lng: safe.lng,
        location: safe.location,
        countryIso: countryIso || "US",
        firstDate: visitDate,
        lastDate: visitDate,
        category: primaryCat,
        count: 1,
        inZone: Boolean(safe.inZone),
        source: "checkin"
      });
    }
  }
}

for (const rec of venueById.values()) {
  const existing = findExistingMatch(rec.name, rec.lat, rec.lng);
  if (existing) {
    matchedExistingCheckinVenues++;
    continue;
  }
  const nk = `${normName(rec.name)}|${rec.lat.toFixed(2)},${rec.lng.toFixed(2)}`;
  if (!newVenuesByNorm.has(nk)) {
    newVenuesByNorm.set(nk, rec);
  } else {
    const cur = newVenuesByNorm.get(nk);
    cur.count += rec.count;
    if (rec.firstDate && (!cur.firstDate || rec.firstDate < cur.firstDate)) cur.firstDate = rec.firstDate;
    if (rec.lastDate && (!cur.lastDate || rec.lastDate > cur.lastDate)) cur.lastDate = rec.lastDate;
  }
}

// 4. Scan unconfirmed_visits.json (dwell >= 10 minutes)
const unconfItems = stat.isDirectory() ? readJsonItems(path.join(exportDir, "unconfirmed_visits.json")) : [];
let unconfSkippedShortDwell = 0;
let unconfHeld7d = 0;
let unconfDroppedPrivacy = 0;
let unconfMatchedExisting = 0;
let unconfAddedVenues = 0;

const unconfByVid = new Map();
for (const u of unconfItems) {
  const startMs = Date.parse(u?.startTime || "");
  const endMs = Date.parse(u?.endTime || "");
  const dwellMin = Number.isFinite(startMs) && Number.isFinite(endMs) ? (endMs - startMs) / 60000 : 0;
  if (dwellMin < MIN_UNCONFIRMED_DWELL_MIN) {
    unconfSkippedShortDwell++;
    continue;
  }
  if (isTooRecent(u?.startTime || "", privacyConfig.embargoDays)) {
    unconfHeld7d++;
    continue;
  }

  const rawName = String(u?.venue?.name || "").trim();
  const lat = Number(u?.lat);
  const lng = Number(u?.lng);
  if (!rawName || !Number.isFinite(lat) || !Number.isFinite(lng)) continue;

  const inferred = inferLocation(lat, lng);
  const matchedZone = findMatchingZone(lat, lng, privacyConfig.zones, `${rawName} ${inferred.label}`);
  const safe = filterAndBlurPlace(
    {
      name: rawName,
      location: inferred.label || "Visited Venue",
      category: "",
      lat,
      lng,
      dateOrTs: u?.startTime || "",
      source: "swarm"
    },
    privacyConfig
  );
  if (!safe) {
    unconfDroppedPrivacy++;
    continue;
  }
  const name = matchedZone ? stripZoneTokens(rawName, matchedZone) || rawName : rawName;
  if (matchedZone?.matchRegex && new RegExp(matchedZone.matchRegex, "i").test(name)) {
    unconfDroppedPrivacy++;
    continue;
  }

  const visitDate = parseDateStr(u?.startTime || "");
  const vid = String(u?.venueId || u?.venue?.id || `${normName(name)}|${safe.lat.toFixed(3)},${safe.lng.toFixed(3)}`);
  const prev = unconfByVid.get(vid);
  if (prev) {
    prev.count += 1;
    if (visitDate) {
      if (!prev.firstDate || visitDate < prev.firstDate) prev.firstDate = visitDate;
      if (!prev.lastDate || visitDate > prev.lastDate) prev.lastDate = visitDate;
    }
  } else {
    unconfByVid.set(vid, {
      venueId: vid,
      name,
      lat: safe.lat,
      lng: safe.lng,
      location: safe.location,
      countryIso: inferred.countryIso || "US",
      firstDate: visitDate,
      lastDate: visitDate,
      category: "",
      count: 1,
      inZone: Boolean(safe.inZone),
      source: "unconfirmed"
    });
  }
}

for (const rec of unconfByVid.values()) {
  if (venueById.has(rec.venueId) || findExistingMatch(rec.name, rec.lat, rec.lng)) {
    unconfMatchedExisting++;
    continue;
  }
  const nk = `${normName(rec.name)}|${rec.lat.toFixed(2)},${rec.lng.toFixed(2)}`;
  if (newVenuesByNorm.has(nk)) {
    unconfMatchedExisting++;
    continue;
  }
  newVenuesByNorm.set(nk, rec);
  unconfAddedVenues++;
}

// Materialize new venues into mapOnlyPins (and index them so photos & tips can enrich them too!)
const newCheckinVenuesCount = newVenuesByNorm.size - unconfAddedVenues;
const newTuples = [];
for (const rec of newVenuesByNorm.values()) {
  const maskRepeat = rec.inZone || shouldMaskRepeatVisits(rec.name, rec.category);
  const count = maskRepeat ? 1 : Math.max(1, rec.count);
  const firstDate = maskRepeat ? "" : rec.firstDate;
  const t = [rec.lat, rec.lng, rec.name, rec.location, 0, "", rec.lastDate || "", rec.category || ""];
  if (count > 1) {
    t.push(count);
    if (firstDate && firstDate !== rec.lastDate) t.push(firstDate);
  }
  const idx = (mapsPins.mapOnlyPins || []).length + newTuples.length;
  newTuples.push(t);
  indexExisting({ kind: "tuple", idx, obj: t, name: rec.name, lat: rec.lat, lng: rec.lng });
}
mapsPins.mapOnlyPins = [...(mapsPins.mapOnlyPins || []), ...newTuples];

// 5. Public Swarm Photos (photos1.json)
const photoItems = stat.isDirectory() ? readJsonItems(path.join(exportDir, "photos1.json")) : [];
let photosAddedToExisting = 0;
let photosPromotedToExtra = 0;
let photosSkipped = 0;
const promotedTupleIndices = new Set();

for (const ph of photoItems) {
  if (ph?.visibility !== "public" || ph?.demoted) {
    photosSkipped++;
    continue;
  }
  if (!ph?.prefix || !ph?.suffix) {
    photosSkipped++;
    continue;
  }
  const m = String(ph.relatedItemUrl || "").match(/checkin\/([a-f0-9]+)/i);
  const ci = m ? checkinById.get(m[1]) : null;
  if (!ci) {
    photosSkipped++;
    continue;
  }
  const photoUrl = `${ph.prefix}1000x750${ph.suffix}`;
  const match = findExistingMatch(ci.name, ci.lat, ci.lng);

  if (match && (match.kind === "index" || match.kind === "extra")) {
    const p = match.obj;
    if (!Array.isArray(p.photos)) p.photos = [];
    if (!p.photos.includes(photoUrl) && p.photos.length < 4) {
      p.photos.push(photoUrl);
      photosAddedToExisting++;
    }
  } else if (match && match.kind === "tuple" && !promotedTupleIndices.has(match.idx)) {
    const t = match.obj;
    promotedTupleIndices.add(match.idx);
    const isIntl = Boolean(ci.countryIso && ci.countryIso !== "US");
    const locStr = String(t[3] || ci.location);
    const isNyc = !isIntl && /\b(new york|manhattan|brooklyn|queens|bronx|staten island),?\s*ny\b/i.test(locStr);
    const promoted = {
      id: `swarm-${ph.id}`,
      name: String(t[2] || ci.name),
      location: locStr,
      region: isIntl ? "international" : "us",
      category: t[7] ? `${t[7]} · Swarm` : "Swarm Photo",
      lat: Number(t[0]),
      lng: Number(t[1]),
      tag: isIntl ? "international" : isNyc ? "nyc" : "us-50",
      photos: [photoUrl],
      date: String(t[6] || ci.date || ""),
      ...(t[4] ? { rating: Number(t[4]) } : {}),
      ...(t[5] ? { caption: String(t[5]) } : {}),
      ...(ci.countryIso && ci.countryIso !== "US" ? { countryIso: ci.countryIso } : {})
    };
    const maskRepeat = ci.inZone || shouldMaskRepeatVisits(promoted.name, t[7]);
    if (!maskRepeat && Number(t[8]) > 1) promoted.visitCount = Number(t[8]);
    if (!maskRepeat && t[9]) promoted.firstDate = String(t[9]);
    mapsPins.extraPins = [...(mapsPins.extraPins || []), promoted];
    // Update index so subsequent photos for the same venue attach to this extraPin!
    match.kind = "extra";
    match.obj = promoted;
    photosPromotedToExtra++;
  } else {
    photosSkipped++;
  }
}

if (promotedTupleIndices.size > 0) {
  mapsPins.mapOnlyPins = mapsPins.mapOnlyPins.filter((_, idx) => !promotedTupleIndices.has(idx));
}

// 6. Foursquare Tips (tips.json)
const tipItems = stat.isDirectory() ? readJsonItems(path.join(exportDir, "tips.json")) : [];
let tipsAttached = 0;
let tipsSkipped = 0;

// Rebuild quick lookup after tuple promotions
const finalByNorm = new Map();
function addFinal(entry) {
  const n = normName(entry.name);
  if (!n) return;
  if (!finalByNorm.has(n)) finalByNorm.set(n, []);
  finalByNorm.get(n).push(entry);
}
(mapsIndex.places || []).forEach((p) => addFinal({ kind: "place", obj: p, name: p.name, lat: Number(p.lat), lng: Number(p.lng) }));
(mapsPins.extraPins || []).forEach((p) => addFinal({ kind: "place", obj: p, name: p.name, lat: Number(p.lat), lng: Number(p.lng) }));
(mapsPins.mapOnlyPins || []).forEach((t) => addFinal({ kind: "tuple", obj: t, name: String(t[2] || ""), lat: Number(t[0]), lng: Number(t[1]) }));

for (const tip of tipItems) {
  const text = String(tip?.text || "").trim().replace(/\s+/g, " ");
  const vName = String(tip?.venue?.name || "").trim();
  const vid = String(tip?.venue?.id || "");
  if (!text || !vName) {
    tipsSkipped++;
    continue;
  }
  const known = vid ? venueById.get(vid) : null;
  const candidates = finalByNorm.get(normName(vName)) || [];
  let target = null;
  if (known) {
    let bestD2 = 0.08 * 0.08;
    for (const c of candidates) {
      const d2 = (c.lat - known.lat) ** 2 + (c.lng - known.lng) ** 2;
      if (d2 < bestD2) {
        bestD2 = d2;
        target = c;
      }
    }
  } else if (candidates.length === 1) {
    target = candidates[0];
  }
  if (!target) {
    tipsSkipped++;
    continue;
  }
  const zone = findMatchingZone(target.lat, target.lng, privacyConfig.zones, `${vName} ${text}`);
  if (zone?.matchRegex && new RegExp(zone.matchRegex, "i").test(text)) {
    tipsSkipped++;
    continue;
  }

  const quoted = `“${text}”`;
  if (target.kind === "place") {
    if (!target.obj.caption) {
      target.obj.caption = quoted;
      tipsAttached++;
    } else {
      tipsSkipped++;
    }
  } else if (target.kind === "tuple") {
    if (!target.obj[5]) {
      target.obj[5] = quoted;
      tipsAttached++;
    } else {
      tipsSkipped++;
    }
  }
}

// 7. Density-matched home-zone thinning across the entire combined pin pool
const combinedForThinning = [
  ...(mapsIndex.places || []).map((p, i) => ({
    bucket: "index",
    idx: i,
    lat: p.lat,
    lng: p.lng,
    key: `idx|${p.name}|${p.lat}|${p.lng}`,
    priority: 2
  })),
  ...(mapsPins.extraPins || []).map((p, i) => ({
    bucket: "extra",
    idx: i,
    lat: p.lat,
    lng: p.lng,
    key: `extra|${p.name}|${p.lat}|${p.lng}`,
    priority: 1
  })),
  ...(mapsPins.mapOnlyPins || []).map((t, i) => ({
    bucket: "mapOnly",
    idx: i,
    lat: Number(t[0]),
    lng: Number(t[1]),
    key: `swarm|${t[2]}|${t[0]}|${t[1]}`,
    priority: 0
  }))
];
const { keptIndices, stats: zoneThinStats } = thinHomeZones(combinedForThinning, privacyConfig);
const keepIdxSet = new Set();
const keepExtraSet = new Set();
const keepMapOnlySet = new Set();
for (const i of keptIndices) {
  const entry = combinedForThinning[i];
  if (entry.bucket === "index") keepIdxSet.add(entry.idx);
  else if (entry.bucket === "extra") keepExtraSet.add(entry.idx);
  else keepMapOnlySet.add(entry.idx);
}
mapsIndex.places = (mapsIndex.places || []).filter((_, i) => keepIdxSet.has(i));
mapsPins.extraPins = (mapsPins.extraPins || []).filter((_, i) => keepExtraSet.has(i));
mapsPins.mapOnlyPins = (mapsPins.mapOnlyPins || []).filter((_, i) => keepMapOnlySet.has(i));

const totalPhotoPins = (mapsIndex.places?.length || 0) + (mapsPins.extraPins?.length || 0);
const totalMapOnlyPins = mapsPins.mapOnlyPins.length;
const totalPins = totalPhotoPins + totalMapOnlyPins + (mapsIndex.heatmapClusters?.length || 0);

console.log(
  JSON.stringify(
    {
      dryRun: isDryRun,
      zonesActive: privacyConfig.zones.length,
      checkins: {
        rawScanned: rawCheckinsCount,
        held7d: held7dCheckins,
        droppedPrivateFlag,
        droppedPrivacy: droppedPrivacyCheckins,
        matchedExistingVenues: matchedExistingCheckinVenues,
        newPublicVenuesAdded: newCheckinVenuesCount
      },
      unconfirmedVisits: {
        rawScanned: unconfItems.length,
        minDwellMin: MIN_UNCONFIRMED_DWELL_MIN,
        skippedShortDwell: unconfSkippedShortDwell,
        held7d: unconfHeld7d,
        droppedPrivacy: unconfDroppedPrivacy,
        matchedExisting: unconfMatchedExisting,
        newPublicVenuesAdded: unconfAddedVenues
      },
      photos: {
        rawScanned: photoItems.length,
        addedToExistingPhotoPins: photosAddedToExisting,
        promotedToPhotoPins: photosPromotedToExtra,
        skipped: photosSkipped
      },
      tips: {
        rawScanned: tipItems.length,
        attached: tipsAttached,
        skipped: tipsSkipped
      },
      homeZoneThinning: zoneThinStats,
      resultingTotals: {
        photoPins: totalPhotoPins,
        mapOnlyPins: totalMapOnlyPins,
        totalPins
      }
    },
    null,
    2
  )
);

if (!isDryRun) {
  mapsPins.totalPins = totalPins;
  mapsPins.lastUpdated = new Date().toISOString().slice(0, 10);
  fs.writeFileSync(mapsIndexPath, JSON.stringify(mapsIndex) + "\n", "utf8");
  fs.writeFileSync(mapsPinsPath, JSON.stringify(mapsPins) + "\n", "utf8");
  console.log(`Saved updated data/maps-index.json and data/maps-pins.json (totalPins=${totalPins}).`);
}
