/*
 * Skylight Govee outdoor lights card, for the Govee Cloud integration
 * (https://github.com/lasswellt/govee-homeassistant).
 *
 *   type: custom:skylight-govee-outdoor-lights-card
 *   entity: light.outdoor_lights     # required: the Govee light itself
 *   image: /api/image/serve/<id>/original
 *   segments: 15                     # default: found from the segment entities
 *   runs:                            # the lines drawn on the photo
 *     - name: Upper roof
 *       segments: 1-9                # 9-1 reverses it; 1-3, 7 works too
 *       lights: 27                   # dots to draw (default: 3 per segment)
 *       points: [[23, 20], [53, 3], [75, 15]]   # % across, % down
 *       bulbs: 1-36                  # with the top-level bulbs setting
 *   bulbs: 60                        # experimental, H705E only: paint single bulbs
 *   lights:                          # other lights to place on the photo
 *     - { entity: light.garage_left, x: 42, y: 63 }
 *
 * Everything above can be set in the visual editor. See README.md for the rest.
 */

const VERSION = "0.1.0";
const CARD = "skylight-govee-outdoor-lights-card";
const EDITOR = `${CARD}-editor`;
const REPO = "https://github.com/chx2/skylight-govee-outdoor-lights-card";

const DEFAULT_SEGMENTS = 15;
const MAX_SEGMENTS = 255;
const DOTS_PER_SEGMENT = 3;
const MAX_DOTS = 600;
// Painting single bulbs (experimental). Only tested on an H705E with 60 bulbs.
const BULB_MODELS = ["H705E"];
const BULB_VERSION = "2026.11.1"; // the first integration that sends several frames together
const MAX_BULBS = 77; // the scene's length has to fit in one byte
const BULBS_PER_SEGMENT = 4;
const WARM_WHITE = "#ffb46b";
const DEFAULT_PRESETS = ["#ff0000", "#ff6a00", "#ffb000", "#ffffff", "#00ff00", "#0040ff", "#8000ff", "#ff2d95"];
const PALETTES = [
  ["Christmas", ["#ff0000", "#00a000", "#ffffff"]],
  ["Candy cane", ["#ff0000", "#ffffff"]],
  ["Halloween", ["#ff5a00", "#7a00ff", "#00c800"]],
  ["Thanksgiving", ["#ff4500", "#ffb000", "#8b2500"]],
  ["Red, white and blue", ["#ff0000", "#ffffff", "#0030ff"]],
  ["Valentine's", ["#ff0040", "#ff69b4", "#ffffff"]],
  ["St. Patrick's", ["#00a000", "#ffffff", "#ff8c00"]],
  ["Easter", ["#ff9ad5", "#fff07a", "#8fe3ff", "#b9ff9a"]],
  ["Hanukkah", ["#0040ff", "#ffffff"]],
  ["Rainbow", ["#ff0000", "#ff8000", "#ffff00", "#00ff00", "#0040ff", "#8000ff"]],
  ["Warm white", [WARM_WHITE]],
];
const PATTERNS = [
  ["repeat", "Repeat"],
  ["blocks", "Blocks"],
  ["gradient", "Gradient"],
  ["random", "Random"],
];

// Wait this long after the last change before sending it, so that trying out a
// few colours doesn't spend a request on each one.
const SEND_DELAY = 600;
// After a segment is painted, Govee's next status report can change the main
// light's colour. Within this time that isn't someone choosing a new colour.
const SETTLE_TIME = 90000;
// How long to show a value we just sent while waiting for the light to report it.
const HOLD_TIME = 4000;
// When another tab saves what it painted, our copy of the entities can be older
// than that for a moment, mostly after reconnecting. Wait before comparing them.
const SYNC_TIME = 1500;

// ── Helpers ──────────────────────────────────────────────────────────────

const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
const isHex = (c) => /^#[0-9a-f]{6}$/i.test(c || "");
const safeColor = (c) => (isHex(c) ? c.toLowerCase() : "#000000");
const listOf = (value) => (Array.isArray(value) ? value : []);
const range = (n) => Array.from({ length: n }, (_, i) => i);
const errorText = (err) => String(err?.message || err?.body?.message || err || "Something went wrong");

const rgbToHex = (rgb) => `#${rgb.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join("")}`;
const hexToRgb = (hex) => [1, 3, 5].map((i) => parseInt(safeColor(hex).slice(i, i + 2), 16));
const dim = (hex, percent) => rgbToHex(hexToRgb(hex).map((v) => (v * percent) / 100));
const blend = (a, b, t) => {
  const to = hexToRgb(b);
  return rgbToHex(hexToRgb(a).map((v, i) => v + (to[i] - v) * t));
};

function hsToRgb(hue, saturation) {
  const channel = (n) => {
    const k = (n + hue / 60) % 6;
    return 255 * (1 - saturation * Math.max(0, Math.min(k, 4 - k, 1)));
  };
  return [channel(5), channel(3), channel(1)];
}

function rgbToHs([r, g, b]) {
  const max = Math.max(r, g, b);
  const span = max - Math.min(r, g, b);
  if (!span) return [0, 0];
  const hue = max === r ? ((g - b) / span) % 6 : max === g ? (b - r) / span + 2 : (r - g) / span + 4;
  return [(hue * 60 + 360) % 360, span / max];
}

// Segments can only be set to a colour, so white temperatures are approximated.
function kelvinToHex(kelvin) {
  const t = kelvin / 100;
  const red = t <= 66 ? 255 : 329.7 * (t - 60) ** -0.1332;
  const green = t <= 66 ? 99.47 * Math.log(t) - 161.12 : 288.12 * (t - 60) ** -0.0755;
  const blue = t >= 66 ? 255 : t <= 19 ? 0 : 138.52 * Math.log(t - 10) - 305.04;
  return rgbToHex([red, green, blue]);
}

// "1-3, 8" -> [0, 1, 2, 7]. People count from 1, like the Govee entities do; the
// action counts from 0. "3-1" runs backwards. Anything past `count` is left out.
function parseSegments(text, count = MAX_SEGMENTS) {
  const parts = Array.isArray(text) ? text : String(text ?? "").split(",");
  const found = [];
  for (const part of parts) {
    const match = String(part).trim().match(/^(\d{1,3})(?:\s*-\s*(\d{1,3}))?$/);
    if (!match) continue;
    const from = Number(match[1]);
    const to = match[2] === undefined ? from : Number(match[2]);
    for (let n = from, step = to < from ? -1 : 1; n !== to + step; n += step) {
      if (n >= 1 && n <= count && !found.includes(n - 1)) found.push(n - 1);
    }
  }
  return found;
}

// [0, 1, 2, 7] -> "1-3, 8"
function formatSegments(segments) {
  const parts = [];
  for (let i = 0; i < segments.length; ) {
    let end = i;
    const step = segments[i + 1] - segments[i];
    if (Math.abs(step) === 1) while (segments[end + 1] - segments[end] === step) end++;
    parts.push(end > i ? `${segments[i] + 1}-${segments[end] + 1}` : `${segments[i] + 1}`);
    i = end + 1;
  }
  return parts.join(", ");
}

const validPoints = (run) =>
  listOf(run?.points)
    .filter((p) => Array.isArray(p) && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1])))
    .map((p) => [clamp(Number(p[0]), 0, 100), clamp(Number(p[1]), 0, 100)]);

// Points are percentages, so the photo's shape is needed to measure along a line.
function lineLength(points, aspect) {
  let total = 0;
  for (let i = 1; i < points.length; i++) {
    total += Math.hypot((points[i][0] - points[i - 1][0]) * aspect, points[i][1] - points[i - 1][1]);
  }
  return total;
}

// `count` evenly spaced spots along a line, from one end to the other.
function spotsAlong(points, count, aspect) {
  if (!points.length || count < 1) return [];
  const total = lineLength(points, aspect);
  if (!total) return [points[0]];
  return range(count).map((i) => {
    let left = count === 1 ? total / 2 : (total * i) / (count - 1);
    for (let p = 1; p < points.length; p++) {
      const [a, b] = [points[p - 1], points[p]];
      const length = lineLength([a, b], aspect);
      if (left <= length || p === points.length - 1) {
        const t = length ? Math.min(1, left / length) : 0;
        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      }
      left -= length;
    }
    return points[points.length - 1];
  });
}

// The dots to draw for one line: where each one goes and the segment it's part of.
function dotsFor(run, count, aspect) {
  const segments = parseSegments(run.segments, count);
  if (!segments.length) return [];
  const wanted = Math.round(Number(run.lights)) || segments.length * DOTS_PER_SEGMENT;
  const spots = spotsAlong(validPoints(run), clamp(wanted, segments.length, MAX_DOTS), aspect);
  return spots.map(([x, y], i) => ({ x, y, segment: segments[Math.floor((i * segments.length) / spots.length)] }));
}

// Share segments 1 to `count` out between the lines, by how long each one is.
// `field` can be "bulbs" to number those instead.
function shareSegments(runs, count, aspect, field = "segments") {
  const lengths = runs.map((run) => lineLength(validPoints(run), aspect));
  const total = lengths.reduce((sum, n) => sum + n, 0);
  if (!total) return runs;
  let soFar = 0;
  let next = 0;
  return runs.map((run, i) => {
    if (!lengths[i] || next >= count) return { ...run, [field]: "" };
    soFar += lengths[i];
    const drawnAfter = lengths.slice(i + 1).filter(Boolean).length;
    const latest = Math.max(next + 1, count - drawnAfter);
    const end = drawnAfter ? clamp(Math.round((count * soFar) / total), next + 1, latest) : count;
    const numbers = formatSegments(range(end - next).map((n) => next + n));
    next = end;
    return { ...run, [field]: numbers };
  });
}

// The lines with their bulbs numbered. Until someone numbers them by hand, they
// follow the segments if each one has four bulbs, or else how long each line is.
function bulbRuns(runs, segments, bulbs, aspect) {
  if (runs.some((run) => run?.bulbs !== undefined)) return runs;
  if (bulbs !== segments * BULBS_PER_SEGMENT) return shareSegments(runs, bulbs, aspect, "bulbs");
  return runs.map((run) => {
    const list = parseSegments(run.segments, segments);
    const numbers = list.flatMap((segment, i) => {
      const backwards = i + 1 < list.length ? list[i + 1] < segment : i > 0 && segment < list[i - 1];
      const four = range(BULBS_PER_SEGMENT).map((n) => segment * BULBS_PER_SEGMENT + n);
      return backwards ? four.reverse() : four;
    });
    return { ...run, bulbs: formatSegments(numbers) };
  });
}

// One dot for each bulb on a line.
function bulbDotsFor(run, count, aspect) {
  return dotsFor({ ...run, segments: run.bulbs, lights: parseSegments(run.bulbs, count).length }, count, aspect);
}

function makePattern(kind, colors, length, block = 1, random = Math.random) {
  const n = colors.length;
  if (!n) return [];
  let last = -1;
  return range(length).map((i) => {
    if (kind === "gradient") {
      const at = length > 1 ? (i * (n - 1)) / (length - 1) : 0;
      const from = Math.floor(at);
      return blend(colors[from], colors[Math.min(n - 1, from + 1)], at - from);
    }
    if (kind === "blocks") return safeColor(colors[Math.floor((i * n) / length)]);
    if (kind === "random") {
      let pick = Math.floor(random() * n);
      if (pick === last) pick = (pick + 1) % n;
      last = pick;
      return safeColor(colors[pick]);
    }
    return safeColor(colors[Math.floor(i / block) % n]);
  });
}

// Segments are kept as { c: colour, b: brightness }, and sent as one dimmed
// colour, because only colour can be sent for many segments in one request.
const shown = (segment) => dim(segment.c, segment.b);
const cleanSegment = (s) => ({ c: safeColor(s?.c), b: clamp(Number(s?.b ?? 100) || 0, 0, 100) });
const fitSegments = (list, count, fill) => range(count).map((i) => (list?.[i] ? cleanSegment(list[i]) : { c: fill, b: 100 }));

// The fewest requests that take the lights from `sent` to `wanted`: one per colour.
function planWrites(wanted, sent) {
  const byColor = new Map();
  wanted.forEach((hex, i) => {
    if (hex === sent[i]) return;
    if (!byColor.has(hex)) byColor.set(hex, []);
    byColor.get(hex).push(i);
  });
  return [...byColor].map(([hex, segments]) => ({ hex, segments }));
}

// The actions that show a design, for pasting into an automation.
function designYaml(entity, deviceId, segments) {
  const lines = ["- action: light.turn_on", "  target:", `    entity_id: ${entity}`];
  for (const { hex, segments: list } of planWrites(segments.map(shown), [])) {
    lines.push(
      "- action: govee.set_segment_color",
      "  data:",
      `    device_id: ${deviceId}`,
      `    segments: [${list.join(", ")}]`,
      `    rgb_color: [${hexToRgb(hex).join(", ")}]`
    );
  }
  return lines.join("\n");
}

// ── Painting single bulbs ────────────────────────────────────────────────
//
// Segments are the smallest part Govee's API can paint. A scene can colour every
// bulb, so this sends the H705E's own "A&M" scene (type 2) with its colours
// replaced, one for each bulb, and its movement turned off. It's undocumented:
// the bytes below are the ones that worked on real lights, so don't change them
// without trying them on real lights too.

const BULB_SCENE = 33829;
const BULB_HEAD = [0x00, 0x03, 0x03, 0x00, 0x00, 0x01, 0xff, 0xff, 0x00, 0x80, 0x14, 0x14, 0x01, 0x00, 0x14];
const BULB_STILL = [0x00, 0x00, 0x80, 0x00, 0x00, 0x80, 0x00];

// 20 bytes, the last one a checksum, as text for govee.send_raw_ptreal.
function bulbFrame(bytes) {
  const frame = [...bytes, ...Array(19 - bytes.length).fill(0)];
  return [...frame, frame.reduce((sum, byte) => sum ^ byte, 0)]
    .map((byte) => byte.toString(16).padStart(2, "0").toUpperCase())
    .join(" ");
}

// The frames that show one colour on each bulb, starting at the controller.
// They only work when they're sent together.
function bulbFrames(colors) {
  if (!colors.length || colors.length > MAX_BULBS) throw new Error(`The number of bulbs must be from 1 to ${MAX_BULBS}.`);
  if (!colors.every(isHex)) throw new Error("Every bulb needs a color.");
  const block = [...BULB_HEAD, colors.length, ...colors.flatMap(hexToRgb), ...BULB_STILL];
  const scene = [1, block.length, ...block];
  const size = 17;
  const total = Math.ceil((scene.length + 3) / size);
  const data = [1, total, 2, ...scene];
  const frames = range(total).map((i) =>
    bulbFrame([0xa3, i === total - 1 ? 0xff : i, ...data.slice(i * size, (i + 1) * size)])
  );
  return [...frames, bulbFrame([0x33, 0x05, 0x04, BULB_SCENE & 0xff, BULB_SCENE >> 8])].join(", ");
}

// The same as designYaml, for a bulb design.
function bulbDesignYaml(entity, deviceId, bulbs) {
  return [
    "- action: light.turn_on",
    "  target:",
    `    entity_id: ${entity}`,
    "- action: govee.send_raw_ptreal",
    "  data:",
    `    device_id: ${deviceId}`,
    `    frame: "${bulbFrames(bulbs.map(shown))}"`,
  ].join("\n");
}

// Whether version `a` is `b` or newer, such as "2026.11.3" and "2026.11.1".
function isAtLeast(a, b) {
  const parts = (version) => (String(version ?? "").match(/^\d+(?:\.\d+)+/)?.[0] || "").split(".").map(Number);
  const [have, need] = [parts(a), parts(b)];
  for (let i = 0; i < need.length; i++) if ((have[i] || 0) !== need[i]) return (have[i] || 0) > need[i];
  return true;
}

// ── What the lights are showing ──────────────────────────────────────────
//
// Govee never reports segment colours, and painting segments doesn't change any
// entity. So the card remembers what it painted ("paint"), along with what every
// entity said at the time ("seen"). An entity that says something different later
// was changed somewhere else, by an automation or another app, and that wins.
// Comparing values rather than times means a Home Assistant restart, which
// restores every entity, doesn't look like a change.
//
//   mode: "segments" (painted) | "solid" (one colour) | "scene" (Govee is animating)
//       | "bulbs" (a bulb design, kept in "bulbs"; no entity changes for these either)

function reconcile(paint, now, count) {
  if (!now.on) return paint; // scenes and colours read as empty while the light is off
  const before = paint.seen;
  const next = { ...paint, seen: { ...now, segments: { ...before?.segments, ...now.segments } } };
  delete next.seen.on;
  delete next.seen.changedAt;
  delete next.seen.byUser;

  const adopt = (indexes) => {
    next.colors = fitSegments(paint.colors, count, now.rgb || "#ffffff");
    if (paint.mode === "solid" && now.rgb) next.colors = range(count).map(() => ({ c: now.rgb, b: 100 }));
    for (const i of indexes) if (i < count) next.colors[i] = segmentFromState(now.segments[i]);
  };

  if (!before) {
    const known = Object.keys(now.segments).map(Number);
    const painted = known.some((i) => now.segments[i] !== "on|#ffffff|100");
    if (painted) adopt(known);
    next.mode = now.play ? "scene" : painted ? "segments" : "solid";
    next.playing = now.play;
    return next;
  }

  const changed = Object.keys(now.segments)
    .map(Number)
    .filter((i) => before.segments?.[i] !== undefined && before.segments[i] !== now.segments[i]);
  const playChanged = now.play !== before.play;
  if (playChanged && now.play) {
    next.mode = "scene";
    next.playing = now.play;
  } else if (changed.length) {
    adopt(changed);
    next.mode = "segments";
  } else if (playChanged && paint.mode === "scene") {
    next.mode = "solid";
  } else if (now.color && before.color && now.color !== before.color && now.color !== "rgb:#000000" && !now.play) {
    const settling = ["segments", "bulbs"].includes(paint.mode) && !now.byUser && now.changedAt - (paint.at || 0) < SETTLE_TIME;
    if (!settling) next.mode = "solid";
  }
  if (!now.color) next.seen.color = before.color;
  return next;
}

function segmentFromState(text) {
  const [state, color, brightness] = String(text).split("|");
  return cleanSegment({ c: color, b: state === "on" ? Number(brightness) : 0 });
}

// ── Finding and controlling the Govee device ─────────────────────────────

const SOURCES = [
  ["govee_scene_select", "Scenes"],
  ["govee_diy_scene_select", "DIY"],
  ["govee_snapshot_select", "Snapshots"],
  ["govee_music_mode_select", "Music"],
];
const NOTHING = ["", "none", "off", "unknown", "unavailable"];
const isNothing = (value) => NOTHING.includes(String(value ?? "").toLowerCase());
const isAvailable = (state) => Boolean(state) && !["unavailable", "unknown"].includes(state.state);

class GoveeDevice {
  // `onFound` is called when the segment entities have been looked up.
  constructor(onFound) {
    this._onFound = onFound;
    this.segmentEntities = {};
    this.ready = false; // whether segmentEntities has the right numbers yet
  }

  update(hass, config) {
    this.hass = hass;
    this.config = config;
    this.entity = config.entity;
    this.deviceId = config.device_id || hass.entities?.[this.entity]?.device_id || "";
    if (hass.entities !== this._entities || this.deviceId !== this._entitiesFor) {
      this._entities = hass.entities;
      this._entitiesFor = this.deviceId;
      this.siblings = Object.values(hass.entities || {}).filter(
        (e) => this.deviceId && e.device_id === this.deviceId && e.platform === "govee"
      );
      this._findSegments();
    }
    if (this.bulbs && this.version === undefined) this._findVersion();
  }

  async _findVersion() {
    this.version = null; // being looked up
    try {
      this.version = String((await this.hass.callWS({ type: "manifest/get", integration: "govee" }))?.version || "");
    } catch (err) {
      this.version = "";
    }
    this._onFound?.();
  }

  // Segment entities can be renamed. Their unique ID has the real number, but
  // that isn't in hass.entities, so it needs asking for.
  async _findSegments() {
    const ids = this.siblings.filter((e) => e.translation_key === "govee_segment").map((e) => e.entity_id).sort();
    const wanted = ids.join();
    if (wanted === this._segmentIds) return;
    this._segmentIds = wanted;
    const found = {};
    for (const id of ids) {
      const match = id.match(/_segment_(\d+)$/);
      if (match && Number(match[1]) > 0) found[Number(match[1]) - 1] = id;
    }
    this.segmentEntities = found;
    this.ready = !ids.length;
    if (this.ready) return;
    try {
      const entries = await this.hass.callWS({ type: "config/entity_registry/get_entries", entity_ids: ids });
      if (this._segmentIds !== wanted) return; // another light was chosen meanwhile
      const exact = {};
      for (const id of ids) {
        const match = String(entries?.[id]?.unique_id || "").match(/_segment_(\d+)$/);
        if (match) exact[Number(match[1])] = id;
      }
      if (Object.keys(exact).length) this.segmentEntities = exact;
    } catch (err) {
      if (this._segmentIds !== wanted) return;
      // The entity IDs are a good enough guess.
    }
    this.ready = true;
    this._onFound?.();
  }

  get foundCount() {
    const numbers = Object.keys(this.segmentEntities).map(Number);
    return numbers.length ? Math.max(...numbers) + 1 : 0;
  }
  get count() {
    const set = Math.round(Number(this.config.segments));
    return clamp(set > 0 ? set : this.foundCount || DEFAULT_SEGMENTS, 1, MAX_SEGMENTS);
  }
  // How many bulbs can be painted, or 0 when that's turned off.
  get bulbs() {
    const set = Math.round(Number(this.config.bulbs));
    return set >= 1 && set <= MAX_BULBS ? set : 0;
  }
  // Why single bulbs can't be painted. "" when they can.
  get bulbProblem() {
    if (!this.bulbs) return `The number of bulbs must be from 1 to ${MAX_BULBS}.`;
    if (!this.main || !this.deviceId) return "Choose your Govee light first.";
    const model = String(this.hass.devices?.[this.deviceId]?.model || "").toUpperCase();
    if (!BULB_MODELS.includes(model)) return `Painting bulbs only works on the ${BULB_MODELS.join(", ")}.`;
    if (!this.hass.user?.is_admin) return "Only Home Assistant administrators can paint bulbs.";
    if (this.version === null || this.version === undefined) return "Checking the Govee integration…";
    if (!this.version) return "The Govee integration's version couldn't be checked. Reload the page to try again.";
    if (!isAtLeast(this.version, BULB_VERSION) || !this.hass.services?.govee?.send_raw_ptreal) {
      return `Painting bulbs needs version ${BULB_VERSION} or newer of the Govee integration.`;
    }
    return "";
  }
  get main() {
    return this.hass.states[this.entity];
  }

  sibling(domain, key) {
    return this.siblings.find((e) => e.translation_key === key && e.entity_id.startsWith(`${domain}.`))?.entity_id;
  }

  // Everything Govee can play: [{ key, label, entity, options }]
  get sources() {
    const sources = SOURCES.map(([key, label]) => {
      const entity = this.sibling("select", key);
      const state = entity && this.hass.states[entity];
      const options = listOf(state?.attributes.options).filter((option) => !isNothing(option));
      return { key, label, entity, options };
    }).filter((source) => source.entity && source.options.length);
    // With the scene lists turned off, the light's own effects are the same scenes.
    const effects = listOf(this.main?.attributes.effect_list).filter((name) => !isNothing(name));
    if (effects.length && !sources.some((s) => s.key === "govee_scene_select")) {
      sources.unshift({ key: "effect", label: "Effects", entity: this.entity, options: effects });
    }
    return sources;
  }

  // What's playing, as "entity|option". "" when nothing is.
  get play() {
    for (const key of ["govee_scene_select", "govee_diy_scene_select"]) {
      const entity = this.sibling("select", key);
      const value = entity && this.hass.states[entity]?.state;
      if (value && !isNothing(value)) return `${entity}|${value}`;
    }
    // The music list always has something chosen, so the switch says if it's on.
    for (const key of ["govee_music_mode", "govee_dreamview"]) {
      const entity = this.sibling("switch", key);
      if (entity && this.hass.states[entity]?.state === "on") return `${entity}|on`;
    }
    const effect = this.main?.attributes.effect;
    return effect && !isNothing(effect) ? `${this.entity}|${effect}` : "";
  }

  // A name for something from `play`.
  nameOf(play) {
    const [entity, ...rest] = String(play || "").split("|");
    const option = rest.join("|");
    if (option !== "on") return option;
    if (entity === this.sibling("switch", "govee_dreamview")) return "DreamView";
    return this.hass.states[this.sibling("select", "govee_music_mode_select")]?.state || "Music";
  }

  snapshot() {
    const main = this.main;
    const attributes = main?.attributes || {};
    const rgb = Array.isArray(attributes.rgb_color) ? rgbToHex(attributes.rgb_color) : "";
    const segments = {};
    for (const [index, id] of Object.entries(this.segmentEntities)) {
      const state = this.hass.states[id];
      if (!isAvailable(state)) continue;
      const a = state.attributes;
      const off = state.state !== "on";
      // Off segments have no colour, so leave it out rather than see it as changed.
      const color = off || !Array.isArray(a.rgb_color) ? "#ffffff" : rgbToHex(a.rgb_color);
      const brightness = off || a.brightness == null ? 100 : Math.round(a.brightness / 2.55);
      segments[index] = `${off ? "off" : "on"}|${color}|${brightness}`;
    }
    return {
      on: main?.state === "on",
      rgb,
      color: attributes.color_mode === "color_temp" ? `k:${attributes.color_temp_kelvin}` : rgb && `rgb:${rgb}`,
      play: this.play,
      segments,
      changedAt: Date.parse(main?.last_updated) || Date.now(),
      byUser: Boolean(main?.context?.user_id),
    };
  }

  call(domain, service, data, target) {
    return this.hass.callService(domain, service, data, target, false);
  }
  turnOn(data = {}) {
    return this.call("light", "turn_on", { entity_id: this.entity, ...data });
  }
  turnOff() {
    return this.call("light", "turn_off", { entity_id: this.entity });
  }
  paint(segments, hex) {
    return this.call("govee", "set_segment_color", { device_id: this.deviceId, segments, rgb_color: hexToRgb(hex) });
  }
  // Every bulb is sent at once, because the lights keep them as one scene.
  async showBulbs(colors) {
    return this.call("govee", "send_raw_ptreal", { device_id: this.deviceId, frame: bulbFrames(colors) });
  }
  // Play something in the form `play` gives.
  start(play) {
    const [entity, ...rest] = play.split("|");
    const option = rest.join("|");
    const domain = entity.split(".")[0];
    if (domain === "light") return this.call("light", "turn_on", { entity_id: entity, effect: option });
    if (domain === "switch") return this.call("switch", "turn_on", { entity_id: entity });
    return this.call("select", "select_option", { entity_id: entity, option });
  }

  // Saved per Home Assistant user, so it's the same on all of their devices.
  key(name) {
    return `skylight_govee_outdoor_lights:${this.deviceId}:${name}`;
  }
  async load(name) {
    return (await this.hass.callWS({ type: "frontend/get_user_data", key: this.key(name) }))?.value;
  }
  save(name, value) {
    return this.hass.callWS({ type: "frontend/set_user_data", key: this.key(name), value });
  }
  watch(name, callback) {
    return this.hass.connection.subscribeMessage((message) => callback(message.value), {
      type: "frontend/subscribe_user_data",
      key: this.key(name),
    });
  }
}

// ── Photo, shared by the card and its editor ─────────────────────────────

function parseAspect(value) {
  const match = String(value ?? "").match(/^\s*(\d+(?:\.\d+)?)\s*[:/x]\s*(\d+(?:\.\d+)?)\s*$/);
  const ratio = match ? Number(match[1]) / Number(match[2]) : Number(value);
  return Number.isFinite(ratio) && ratio > 0 ? clamp(ratio, 0.2, 5) : 0;
}

// Only addresses a browser can show as a picture, never javascript: and the like.
function imageUrl(hass, config) {
  const image = config.image ?? config.background_image;
  const url = String((typeof image === "object" ? image?.url : image) || "").trim();
  if (/^https?:\/\//i.test(url)) return url;
  return url.startsWith("/") ? (hass?.hassUrl ? hass.hassUrl(url) : url) : "";
}

const imageOpacity = (config) => {
  const opacity = Number(config.image_opacity ?? config.background_image?.opacity ?? 0.6);
  return Number.isFinite(opacity) ? clamp(opacity, 0.05, 1) : 0.6;
};

const STAGE_CSS = `
  .stage { position:relative; width:100%; overflow:hidden; background:#0b0d12; user-select:none; -webkit-user-select:none; }
  .stage img { position:absolute; inset:0; width:100%; height:100%; object-fit:cover; pointer-events:none; }
  .stage img[hidden] { display:none; }
  .stage svg { position:absolute; inset:0; width:100%; height:100%; pointer-events:none; overflow:visible; }
  .empty { position:absolute; inset:0; display:grid; place-items:center; padding:24px; text-align:center; color:#b8c0cc; pointer-events:none; }
  .empty[hidden] { display:none; }
`;

const CONTROL_CSS = `
  * { box-sizing:border-box; }
  button, input, select, textarea { font:inherit; color:var(--primary-text-color); }
  input[type=text], input[type=search], input[type=number], select, textarea {
    background:var(--secondary-background-color); border:1px solid var(--divider-color); border-radius:10px;
    padding:8px 10px; min-height:40px; min-width:0;
  }
  .btn {
    display:inline-flex; align-items:center; justify-content:center; gap:6px; cursor:pointer; min-height:40px;
    padding:6px 14px; border-radius:20px; border:1px solid var(--divider-color); background:transparent;
  }
  .btn.main { background:var(--primary-color); border-color:var(--primary-color); color:var(--text-primary-color,#fff); }
  .btn:disabled { opacity:.5; cursor:default; }
  .btn.danger { color:var(--error-color,#db4437); }
  .btn[aria-pressed=true], .btn[aria-selected=true] {
    border-color:var(--primary-color); color:var(--primary-color);
    background:color-mix(in srgb, var(--primary-color) 14%, transparent);
  }
  :focus-visible { outline:2px solid var(--primary-color); outline-offset:2px; }
  .row { display:flex; gap:8px; align-items:center; flex-wrap:wrap; }
  .grow { flex:1; }
  .muted { color:var(--secondary-text-color); font-size:.9em; }
  .error { color:var(--error-color,#db4437); }
  [hidden] { display:none !important; }
`;

// ── Card ─────────────────────────────────────────────────────────────────

const CARD_CSS = `
  :host { display:block; }
  ha-card { display:block; overflow:hidden; }
  h2 { margin:0; padding:14px 16px 10px; font-size:1.15em; font-weight:500; }
  .stage { cursor:pointer; touch-action:pan-y; }
  .dot {
    position:absolute; width:var(--dot,10px); height:var(--dot,10px); border-radius:50%;
    transform:translate(-50%,-50%); pointer-events:none; transition:background .25s, box-shadow .25s, opacity .25s;
  }
  .dot.off { box-shadow:none !important; background:#2a2f3a !important; border:1px solid #6b7280; }
  .dot.picked { outline:2px solid #fff; outline-offset:2px; }
  .dot.lamp { width:calc(var(--dot,10px) * 1.5); height:calc(var(--dot,10px) * 1.5); border:1.5px solid rgba(255,255,255,.85); }
  .dot.playing { animation:twinkle 2.4s ease-in-out infinite; animation-delay:var(--delay,0s); }
  @keyframes twinkle { 50% { opacity:.35; } }
  @media (prefers-reduced-motion: reduce) { .dot { transition:none; } .dot.playing { animation:none; } }
  .badge {
    position:absolute; left:10px; top:10px; max-width:calc(100% - 20px); padding:4px 10px; border-radius:12px;
    background:rgba(0,0,0,.65); color:#fff; font-size:.85em; pointer-events:none;
    overflow:hidden; text-overflow:ellipsis; white-space:nowrap;
  }
  .strip { display:flex; gap:2px; padding:10px 16px 0; }
  .strip button {
    flex:1 1 0; min-width:0; height:34px; padding:0; border:2px solid transparent; border-radius:6px; cursor:pointer;
    font-size:11px; color:var(--ink,#fff); background:var(--fill,#222); background-clip:padding-box; overflow:hidden;
  }
  .strip.many { flex-wrap:wrap; }
  .strip.many button { flex:0 0 calc((100% - 22px) / 12); }
  .strip button[aria-pressed=true] { border-color:var(--primary-color); }
  .modes { display:flex; flex-wrap:wrap; align-items:center; gap:6px; padding:10px 16px 0; }
  .modes .btn { min-height:36px; padding:4px 12px; }
  .picks { display:flex; flex-wrap:wrap; gap:6px; padding:10px 16px; }
  .picks .btn { min-height:36px; padding:4px 12px; max-width:100%; overflow-wrap:anywhere; }
  .status { padding:0 16px 10px; display:flex; gap:8px; align-items:center; flex-wrap:wrap; min-height:32px; }
  .status .btn { min-height:32px; padding:2px 12px; }
  .tabs { display:flex; border-top:1px solid var(--divider-color); border-bottom:1px solid var(--divider-color); }
  .tabs button {
    flex:1 1 0; min-width:0; min-height:44px; padding:0 2px; border:none; border-bottom:2px solid transparent;
    background:none; cursor:pointer; font-size:.93em; color:var(--secondary-text-color);
  }
  .tabs button[aria-selected=true] { color:var(--primary-color); border-bottom-color:var(--primary-color); }
  .panel { padding:16px; }
  .color { display:grid; grid-template-columns:minmax(96px,130px) minmax(0,1fr); gap:20px; align-items:center; }
  .wheel {
    position:relative; width:100%; aspect-ratio:1; border-radius:50%; cursor:crosshair; touch-action:none;
    background:radial-gradient(closest-side,#fff,transparent),
      conic-gradient(from 90deg,#f00,#ff0,#0f0,#0ff,#00f,#f0f,#f00);
  }
  .wheel i {
    position:absolute; width:20px; height:20px; border-radius:50%; border:3px solid #fff; pointer-events:none;
    transform:translate(-50%,-50%); box-shadow:0 0 4px rgba(0,0,0,.7);
  }
  .slider { display:grid; grid-template-columns:minmax(0,1fr) 52px; gap:10px; align-items:center; margin:10px 0; }
  .slider output { text-align:right; font-size:.9em; color:var(--secondary-text-color); }
  input[type=range] { width:100%; min-width:0; margin:0; }
  .bar { -webkit-appearance:none; appearance:none; height:24px; border-radius:12px; background:var(--track,#888); cursor:pointer; }
  .bar::-webkit-slider-thumb {
    -webkit-appearance:none; width:26px; height:26px; border-radius:50%; background:#fff; border:3px solid #444;
  }
  .bar::-moz-range-thumb { width:20px; height:20px; border-radius:50%; background:#fff; border:3px solid #444; }
  .bar:disabled { opacity:.4; }
  .swatch {
    width:40px; height:40px; padding:0; flex:none; border-radius:50%; cursor:pointer;
    border:2px solid var(--divider-color); background:var(--fill);
  }
  input.swatch { -webkit-appearance:none; appearance:none; overflow:hidden; }
  input.swatch::-webkit-color-swatch-wrapper { padding:0; }
  input.swatch::-webkit-color-swatch { border:none; }
  .power[aria-pressed=true] { background:var(--primary-color); border-color:var(--primary-color); color:var(--text-primary-color,#fff); }
  .power { width:44px; height:44px; padding:0; border-radius:50%; }
  .colors { display:inline-flex; width:56px; height:16px; border-radius:8px; overflow:hidden; border:1px solid var(--divider-color); flex:none; }
  .colors i { flex:1; background:var(--fill); }
  .block { margin-bottom:16px; }
  .block:last-child { margin-bottom:0; }
  .label { margin-bottom:8px; font-weight:500; }
  .options { display:grid; grid-template-columns:repeat(auto-fill,minmax(130px,1fr)); gap:8px; max-height:340px; overflow-y:auto; padding:2px; }
  .options .btn { border-radius:12px; overflow-wrap:anywhere; line-height:1.2; }
  .saved { padding:10px 0; border-bottom:1px solid var(--divider-color); }
  .saved .colors { width:100%; margin-bottom:8px; }
  .saved b { flex:1; min-width:120px; font-weight:500; overflow-wrap:anywhere; }
  textarea { width:100%; min-height:150px; margin-top:8px; font-family:monospace; font-size:12px; white-space:pre; }
  .control { display:flex; align-items:center; justify-content:space-between; gap:12px; min-height:48px; }
  .control > span { flex:1; min-width:0; overflow-wrap:anywhere; }
  .control select, .control input[type=range] { max-width:55%; }
`;

const SKELETON = `
  <ha-card>
    <h2 id="title" hidden></h2>
    <div class="stage" id="stage">
      <img id="photo" alt="" hidden draggable="false">
      <div class="empty" id="empty" hidden></div>
      <div id="dots"></div>
      <div class="badge" id="badge" hidden></div>
    </div>
    <div class="modes" id="modes" role="group" aria-label="What to paint" hidden>
      <button class="btn" data-view="segments">Segments</button>
      <button class="btn" data-view="bulbs">Bulbs (experimental)</button>
      <span class="muted" id="bulb-note" hidden></span>
    </div>
    <div class="strip" id="strip" role="group" aria-label="Segments"></div>
    <div class="picks" id="picks" role="group" aria-label="Quick selection"></div>
    <div class="status" id="status" aria-live="polite">
      <span class="muted grow" id="summary"></span>
      <span class="error" id="error" hidden></span>
      <button class="btn" id="retry" hidden>Try again</button>
      <button class="btn" id="restore" hidden>Bring back my colors</button>
      <button class="btn" id="undo" hidden>Undo</button>
      <button class="btn main" id="apply" hidden>Apply to lights</button>
    </div>
    <div class="tabs" id="tabs" role="tablist"></div>
    <div class="panel" id="panel" role="tabpanel"></div>
  </ha-card>`;

const TABS = [
  ["color", "Color"],
  ["patterns", "Patterns"],
  ["scenes", "Scenes"],
  ["saved", "Saved"],
  ["more", "More"],
];

const colorStrip = (colors) =>
  `<span class="colors" aria-hidden="true">${colors.map((c) => `<i style="--fill:${safeColor(c)}"></i>`).join("")}</span>`;

class SkylightGoveeOutdoorLightsCard extends HTMLElement {
  static async getConfigElement() {
    await loadForm();
    return document.createElement(EDITOR);
  }
  static getStubConfig(hass) {
    return { entity: findGoveeLights(hass)[0] || "" };
  }

  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._device = new GoveeDevice(() => this._update());
    this._picked = new Set(); // "s:<segment>", "b:<bulb>" and "e:<entity>"
    this._paint = null; // null until it has been loaded
    this._sent = []; // the colour each segment was last sent; null when unknown
    this._draft = null; // bulb colours that haven't been applied
    this._applying = null; // the bulb design being sent
    this._undo = { segments: [], bulbs: [] };
    this._saved = { segments: [], bulbs: [] };
    this._tab = "color";
    this._pattern = { kind: "repeat", colors: [...PALETTES[0][1]], block: 1 };
    this._hold = {};
    this._queue = Promise.resolve();
    this._saving = new Set(); // what we saved and haven't been told about yet
  }

  setConfig(config) {
    if (!config || typeof config !== "object") throw new Error("Invalid configuration");
    if (config.entity && !String(config.entity).startsWith("light.")) throw new Error("entity must be a light");
    if (config.runs && !Array.isArray(config.runs)) throw new Error("runs must be a list");
    if (config.lights && !Array.isArray(config.lights)) throw new Error("lights must be a list");
    this._config = config;
    this._layoutKey = null;
    this._update();
  }
  set hass(hass) {
    this._hass = hass;
    this._update();
  }
  get hass() {
    return this._hass;
  }
  getCardSize() {
    return 12;
  }
  getGridOptions() {
    return { columns: 12, min_columns: 6, rows: "auto" };
  }
  connectedCallback() {
    this._update();
  }
  disconnectedCallback() {
    // Changes that are still waiting should still be sent.
    if (this._timer) this._flush();
    this._unwatch();
  }

  get _interactive() {
    return Boolean(this._paint && isAvailable(this._device.main)) && !this.preview && !this.editMode;
  }

  // ── Loading ──

  async _watch() {
    const id = this._device.deviceId;
    if (!id || !this.isConnected || this._watching === id) return;
    this._unwatch();
    this._watching = id;
    this._saving.clear();
    // Coming back to the same light, such as when the card is moved, keeps
    // any changes that are still being sent.
    if (this._loadedFor !== id) {
      this._loadedFor = id;
      clearTimeout(this._timer);
      this._timer = null;
      this._dirty = false;
      this._paint = null;
      this._sent = [];
      this._draft = null;
      this._applying = null;
      this._chosenView = null;
      this._undo = { segments: [], bulbs: [] };
      this._picked.clear();
      this._saved = { segments: [], bulbs: [] };
    }
    const current = () => this._watching === id;
    const start = async (name, callback) => {
      try {
        const stop = await this._device.watch(name, (value) => current() && callback(value));
        if (current()) this._stops.push(stop);
        else stop();
      } catch (err) {
        if (current()) callback(null); // the card still works, but won't remember
      }
    };
    const loadDesigns = (view) => (value) => {
      this._saved[view] = listOf(value).filter((d) => d?.name && Array.isArray(d.colors));
      if (this._tab === "saved" && this._view === view) this._drawPanel();
    };
    this._stops = [];
    await Promise.all([
      start("paint", (value) => this._loadPaint(value)),
      start("designs", loadDesigns("segments")),
      start("bulb_designs", loadDesigns("bulbs")),
    ]);
  }
  _unwatch() {
    this._watching = null;
    for (const stop of this._stops || []) Promise.resolve(stop()).catch(() => {});
    this._stops = [];
  }

  _loadPaint(value) {
    // Home Assistant tells every tab about a save, including the one that made it.
    if (this._saving.delete(JSON.stringify(value))) return;
    if (this._dirty || this._flushing || this._applying) return; // what's on screen here is newer
    const stored = value && typeof value === "object" ? value : {};
    this._paint = {
      mode: ["segments", "solid", "scene", "bulbs"].includes(stored.mode) ? stored.mode : "solid",
      colors: Array.isArray(stored.colors) ? stored.colors.map(cleanSegment) : null,
      ...(Array.isArray(stored.bulbs) && { bulbs: stored.bulbs.map(cleanSegment) }),
      at: Number(stored.at) || 0,
      playing: String(stored.playing || ""),
      seen: stored.seen && typeof stored.seen === "object" ? stored.seen : null,
    };
    this._markSent();
    this._compareAfter = this._paint.seen ? Date.now() + SYNC_TIME : 0;
    clearTimeout(this._compareTimer);
    this._compareTimer = setTimeout(() => this._update(), SYNC_TIME + 50);
    this._update();
  }

  // In every mode but "segments", there's no telling what each segment shows.
  _markSent() {
    const paint = this._paint;
    this._sent = paint.mode === "segments" && paint.colors ? paint.colors.map(shown) : [];
  }

  _savePaint() {
    if (!this._device.deviceId || !this._paint || this.preview) return;
    const text = JSON.stringify(this._paint);
    this._saving.add(text);
    this._device.save("paint", JSON.parse(text)).catch(() => this._saving.delete(text));
  }

  // Show a new mode now; the entities catch up once Govee has answered.
  _setMode(mode, playing = "") {
    clearTimeout(this._timer);
    this._timer = null;
    this._dirty = false;
    this._applying = null;
    this._error = "";
    this._paint = { ...this._paint, mode, playing };
    this._markSent();
    this._savePaint();
  }

  // ── What to show ──

  get _count() {
    return this._device.count;
  }
  get _lamps() {
    return listOf(this._config.lights).filter((l) => l && /^light\./.test(l.entity || ""));
  }
  get _isOn() {
    if (this._held("on") !== undefined) return this._held("on");
    return this._device.main?.state === "on";
  }
  get _solid() {
    const held = this._held("color");
    if (held) return held;
    const a = this._device.main?.attributes || {};
    if (a.color_mode === "color_temp" && a.color_temp_kelvin) return kelvinToHex(a.color_temp_kelvin);
    return Array.isArray(a.rgb_color) ? rgbToHex(a.rgb_color) : "#ffffff";
  }
  get _brightness() {
    return this._held("brightness") ?? Math.round((this._device.main?.attributes.brightness ?? 255) / 2.55);
  }
  // The segments' colours, whichever mode the lights are in.
  get _segments() {
    const paint = this._paint;
    if (paint?.mode === "solid" || !paint?.colors) return range(this._count).map(() => ({ c: this._solid, b: 100 }));
    return fitSegments(paint.colors, this._count, "#ffffff");
  }

  // What's being painted: "segments", or "bulbs" if that's set up and possible.
  get _view() {
    if (!this._device.bulbs || this._device.bulbProblem) return "segments";
    return this._chosenView || (this._paint?.mode === "bulbs" ? "bulbs" : "segments");
  }
  get _onBulbs() {
    return this._view === "bulbs";
  }
  // Bulb changes stay on the picture until they're applied.
  get _bulbs() {
    const list = this._draft || this._paint?.bulbs;
    if (!list) return range(this._device.bulbs).map(() => ({ c: this._solid, b: 100 }));
    return fitSegments(list, this._device.bulbs, "#000000");
  }
  get _pending() {
    const colors = (list) => JSON.stringify(listOf(list).map(shown));
    return this._paint?.mode !== "bulbs" || colors(this._bulbs) !== colors(this._paint.bulbs);
  }
  // The segments or bulbs being painted. Both are kept the same way.
  get _size() {
    return this._onBulbs ? this._device.bulbs : this._count;
  }
  get _parts() {
    return this._onBulbs ? this._bulbs : this._segments;
  }
  get _noun() {
    return this._onBulbs ? "bulb" : "segment";
  }
  get _designs() {
    return this._saved[this._view];
  }

  _holdValue(values) {
    for (const [name, value] of Object.entries(values)) this._hold[name] = { value, until: Date.now() + HOLD_TIME };
    clearTimeout(this._holdTimer);
    this._holdTimer = setTimeout(() => this._refresh(), HOLD_TIME + 50);
  }
  _held(name) {
    const held = this._hold[name];
    return held && Date.now() < held.until ? held.value : undefined;
  }

  // ── Selecting ──

  get _pickedParts() {
    const prefix = this._noun[0];
    return range(this._size).filter((i) => this._picked.has(`${prefix}:${i}`));
  }
  get _pickedLamps() {
    return this._lamps.map((l) => l.entity).filter((id) => this._picked.has(`e:${id}`));
  }
  // With nothing selected, changes are for the whole string.
  get _whole() {
    const parts = this._pickedParts.length;
    return parts === this._size || (!parts && !this._pickedLamps.length);
  }
  _pick(keys, on) {
    for (const key of keys) {
      if (on) this._picked.add(key);
      else this._picked.delete(key);
    }
    this._refresh();
  }

  // ── Changing the lights ──

  // One request at a time: Govee drops segment requests that arrive together.
  _run(task) {
    const result = this._queue.then(task);
    this._queue = result.catch(() => {});
    return result;
  }
  async _send(task) {
    this._error = "";
    this._retry = null;
    try {
      await this._run(task);
    } catch (err) {
      this._hold = {};
      this._error = errorText(err);
      this._retry = () => this._send(task);
    }
    this._refresh();
  }

  // Change some segments or bulbs on screen. Segments are sent shortly after.
  _change(update) {
    const before = this._parts;
    const undo = this._undo[this._view];
    undo.push(before);
    if (undo.length > 30) undo.shift();
    this._setParts(update(before.map((s) => ({ ...s }))));
  }
  _setParts(colors) {
    if (!this._onBulbs) return this._setSegments(colors);
    this._draft = colors;
    this._error = "";
    return this._refresh();
  }
  _setSegments(colors) {
    if (!this._paint) return;
    const wasSegments = this._paint.mode === "segments";
    if (this._applying) {
      // Every segment needs sending again after a bulb design.
      this._applying = null;
      this._sent = [];
    }
    if (!wasSegments && !this._flushing) this._sent = [];
    this._paint = { ...this._paint, mode: "segments", playing: "", colors };
    this._dirty = true;
    this._error = "";
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this._flush(), SEND_DELAY);
    this._refresh();
  }

  async _flush() {
    clearTimeout(this._timer);
    this._timer = null;
    if (this._flushing) return; // it checks for newer changes before every request
    this._flushing = true;
    this._error = "";
    this._retry = null;
    try {
      if (this._dirty && this._device.main?.state !== "on") {
        this._holdValue({ on: true });
        await this._run(() => this._device.turnOn());
      }
      while (this._dirty) {
        // Segments past the number we know of are left alone.
        const wanted = this._paint.colors.map(shown);
        const [write] = planWrites(wanted, this._sent);
        if (!write) break;
        this._refresh();
        // Until Govee answers, there's no telling what these segments show.
        for (const i of write.segments) this._sent[i] = null;
        const sent = this._sent;
        await this._run(() => this._dirty && this._device.paint(write.segments, write.hex));
        // Something else may have been started meanwhile, such as a scene.
        if (this._dirty && sent === this._sent) for (const i of write.segments) sent[i] = write.hex;
      }
      if (this._dirty) {
        this._dirty = false;
        this._paint = { ...this._paint, at: Date.now(), seen: this._seenNow() };
        this._savePaint();
      }
    } catch (err) {
      this._hold = {};
      this._error = errorText(err);
      this._retry = () => this._flush();
    }
    this._flushing = false;
    this._refresh();
  }

  // What the entities say, to notice later changes against.
  _seenNow() {
    const { on, changedAt, byUser, ...seen } = this._device.snapshot();
    const before = this._paint.seen;
    return { ...seen, color: seen.color || before?.color || "", segments: { ...before?.segments, ...seen.segments } };
  }

  // Send the bulbs on the picture. It only counts as showing once it's been sent.
  async _applyBulbs() {
    if (!this._interactive || !this._onBulbs || this._applying) return;
    const bulbs = this._bulbs;
    const job = {};
    this._applying = job;
    // Segment changes that are still waiting would paint over the bulbs.
    clearTimeout(this._timer);
    this._timer = null;
    this._dirty = false;
    this._sent = [];
    this._error = "";
    this._retry = null;
    this._refresh();
    try {
      await this._run(async () => {
        // Something else may have been chosen while this was waiting.
        if (this._applying !== job) return;
        if (this._device.main?.state !== "on") {
          this._holdValue({ on: true });
          await this._device.turnOn();
        }
        if (this._applying === job) await this._device.showBulbs(bulbs.map(shown));
      });
      if (this._applying !== job) return;
      this._paint = { ...this._paint, mode: "bulbs", playing: "", bulbs, at: Date.now(), seen: this._seenNow() };
      // Keep anything that was painted while this was being sent.
      if (JSON.stringify(this._draft) === JSON.stringify(bulbs)) this._draft = null;
      this._savePaint();
    } catch (err) {
      if (this._applying !== job) return;
      this._hold = {};
      this._error = errorText(err);
      this._retry = () => this._applyBulbs();
    }
    this._applying = null;
    this._refresh();
  }

  _setColor(hex, kelvin) {
    const parts = this._pickedParts;
    const lamps = this._pickedLamps;
    const light = kelvin ? { color_temp_kelvin: kelvin } : { rgb_color: hexToRgb(hex) };
    if (this._whole && !this._onBulbs) {
      if (this._paint) this._setMode("solid");
      this._holdValue({ color: hex, on: true });
      this._send(() => this._device.turnOn(light));
    } else if (this._whole || parts.length) {
      this._change((all) => {
        for (const i of parts.length ? parts : range(all.length)) all[i] = { c: hex, b: all[i].b || 100 };
        return all;
      });
    }
    this._setLamps(lamps, light);
    this._refresh();
  }

  _setBrightness(percent) {
    const parts = this._pickedParts;
    if (this._whole) {
      this._holdValue({ brightness: percent, on: true });
      this._send(() => this._device.turnOn({ brightness_pct: percent }));
    } else if (parts.length) {
      this._change((all) => {
        for (const i of parts) all[i].b = percent;
        return all;
      });
    }
    this._setLamps(this._pickedLamps, { brightness_pct: percent });
    this._refresh();
  }

  _togglePower() {
    const turnOn = !this._pickedOn;
    const parts = this._pickedParts;
    const lamps = this._pickedLamps;
    if (this._whole) {
      if (!turnOn && (this._dirty || this._timer)) {
        // Sending waiting changes would turn the lights back on.
        clearTimeout(this._timer);
        this._timer = null;
        this._dirty = false;
        this._sent = [];
        this._savePaint();
      }
      this._holdValue({ on: turnOn });
      this._send(() => (turnOn ? this._device.turnOn() : this._device.turnOff()));
    } else if (parts.length) {
      this._change((all) => {
        for (const i of parts) all[i].b = turnOn ? all[i].b || 100 : 0;
        return all;
      });
    }
    if (lamps.length) {
      this._send(() => this._device.call("light", turnOn ? "turn_on" : "turn_off", { entity_id: lamps }));
    }
    this._refresh();
  }
  get _pickedOn() {
    const lampOn = this._pickedLamps.some((id) => this._hass.states[id]?.state === "on");
    if (this._whole) return this._isOn;
    const parts = this._parts;
    const showing = this._isOn || (this._onBulbs && this._pending);
    return lampOn || (showing && this._pickedParts.some((i) => parts[i].b > 0));
  }

  // Not every light can do colour, so only ask each one for what it can do.
  _setLamps(ids, data) {
    for (const id of ids) {
      const modes = listOf(this._hass.states[id]?.attributes.supported_color_modes);
      const color = modes.some((m) => ["rgb", "rgbw", "rgbww", "hs", "xy"].includes(m));
      const white = modes.includes("color_temp");
      const dimmable = modes.some((m) => m !== "onoff");
      if (data.rgb_color && !color) continue;
      if (data.color_temp_kelvin && !color && !white) continue;
      if (data.brightness_pct && !dimmable) continue;
      const use = data.color_temp_kelvin && !white ? { rgb_color: hexToRgb(kelvinToHex(data.color_temp_kelvin)) } : data;
      this._send(() => this._device.call("light", "turn_on", { entity_id: id, ...use }));
    }
  }

  _play(play) {
    if (this._paint) this._setMode("scene", play);
    this._holdValue({ on: true });
    this._send(() => this._device.start(play));
  }

  _applyPattern(update) {
    const picked = this._pickedParts;
    const targets = picked.length ? picked : range(this._size);
    this._change((all) => {
      const changed = update(targets.map((i) => all[i]));
      targets.forEach((i, n) => (all[i] = changed[n]));
      return all;
    });
  }

  // ── Drawing ──

  _update() {
    if (!this._hass || !this._config) return;
    this._device.update(this._hass, this._config);
    if (!this.shadowRoot.firstChild) this._build();
    this._watch();
    const settled = this._device.ready && Date.now() >= (this._compareAfter || 0);
    if (this._paint && settled && !this._dirty && !this._flushing && !this._applying && this._device.main) {
      const next = reconcile(this._paint, this._device.snapshot(), this._count);
      const changed = JSON.stringify(next) !== JSON.stringify(this._paint);
      const looksDifferent = next.mode !== this._paint.mode || JSON.stringify(next.colors) !== JSON.stringify(this._paint.colors);
      this._paint = next;
      if (looksDifferent) this._markSent();
      if (changed) this._savePaint();
    }
    this._refresh();
  }

  _build() {
    this.shadowRoot.innerHTML = `<style>${STAGE_CSS}${CONTROL_CSS}${CARD_CSS}</style>${SKELETON}`;
    this._el = {};
    for (const el of this.shadowRoot.querySelectorAll("[id]")) this._el[el.id] = el;
    const { stage, photo, modes, strip, picks, tabs, panel, retry, undo, restore, apply } = this._el;

    photo.addEventListener("load", () => {
      this._natural = photo.naturalWidth / photo.naturalHeight || 0;
      this._layoutKey = null;
      this._refresh();
    });
    photo.addEventListener("error", () => {
      photo.hidden = true;
      this._el.empty.hidden = false;
      this._el.empty.textContent = "The photo couldn't be loaded. Choose another one in the card's editor.";
    });

    stage.addEventListener("pointerdown", (ev) => this._stageDown(ev));
    stage.addEventListener("pointermove", (ev) => this._stageMove(ev));
    stage.addEventListener("pointerup", () => {
      if (this._sweep && !this._sweep.hit && !this._sweep.moved) this._pick([...this._picked], false);
      this._sweep = null;
    });
    stage.addEventListener("pointercancel", () => {
      // It was a scroll, not a selection.
      if (this._sweep) this._picked = this._sweep.before;
      this._sweep = null;
      this._refresh();
    });

    modes.addEventListener("click", (ev) => {
      const view = ev.target.closest("[data-view]")?.dataset.view;
      if (!view || !this._interactive) return;
      this._chosenView = view;
      this._refresh();
    });
    strip.addEventListener("click", (ev) => {
      const key = ev.target.closest("[data-key]")?.dataset.key;
      if (key) this._pick([key], !this._picked.has(key));
    });
    picks.addEventListener("click", (ev) => {
      const chip = ev.target.closest("[data-pick]");
      if (!chip) return;
      const keys = this._groups[Number(chip.dataset.pick)].keys;
      this._pick(keys, !keys.every((key) => this._picked.has(key)));
    });
    tabs.addEventListener("click", (ev) => {
      const tab = ev.target.closest("[data-tab]")?.dataset.tab;
      if (!tab) return;
      this._tab = tab;
      this._drawTabs();
      this._drawPanel();
    });
    retry.addEventListener("click", () => this._retry?.());
    undo.addEventListener("click", () => {
      const colors = this._undo[this._view].pop();
      if (colors) this._setParts(colors);
    });
    apply.addEventListener("click", () => this._applyBulbs());
    restore.addEventListener("click", () => this._setSegments(fitSegments(this._paint.colors, this._count, "#ffffff")));
    panel.addEventListener("click", (ev) => this._panelClick(ev));
    panel.addEventListener("change", (ev) => this._panelChange(ev));
    panel.addEventListener("input", (ev) => this._panelInput(ev));
    panel.addEventListener("pointerdown", (ev) => this._wheel(ev, true));
    panel.addEventListener("pointermove", (ev) => this._wheel(ev, false));
    panel.addEventListener("pointerup", (ev) => this._wheelDone(ev));
    panel.addEventListener("pointercancel", () => {
      this._wheelColor = null;
      this._refresh();
    });
    panel.addEventListener("keydown", (ev) => this._wheelKey(ev));
    this._drawTabs();
    this._drawPanel();
  }

  // The nearest dot to the pointer, if it's close enough to have been meant.
  _dotAt(ev) {
    const box = this._el.stage.getBoundingClientRect();
    let best = null;
    let nearest = 22;
    for (const { x, y, key } of this._dots) {
      const distance = Math.hypot(ev.clientX - box.left - (x * box.width) / 100, ev.clientY - box.top - (y * box.height) / 100);
      if (distance < nearest) [best, nearest] = [key, distance];
    }
    return best;
  }
  _stageDown(ev) {
    if (!this._interactive || ev.button > 0 || !ev.isPrimary) return;
    const key = this._dotAt(ev);
    const on = key ? !this._picked.has(key) : true;
    this._sweep = { hit: Boolean(key), moved: false, on, before: new Set(this._picked), x: ev.clientX, y: ev.clientY };
    this._el.stage.setPointerCapture?.(ev.pointerId);
    if (key) this._pick([key], on);
  }
  _stageMove(ev) {
    const sweep = this._sweep;
    if (!sweep || !ev.isPrimary) return;
    if (!sweep.moved && Math.hypot(ev.clientX - sweep.x, ev.clientY - sweep.y) < 6) return;
    sweep.moved = true;
    const key = this._dotAt(ev);
    if (key && this._picked.has(key) !== sweep.on) this._pick([key], sweep.on);
  }

  // Dots, number buttons and chips only change with the settings, and between
  // segments and bulbs.
  _layout() {
    const config = this._config;
    const aspect = parseAspect(config.aspect_ratio) || this._natural || 16 / 9;
    const url = imageUrl(this._hass, config);
    const bulbs = this._onBulbs;
    const size = this._size;
    const noun = this._noun;
    const prefix = noun[0];
    const key = JSON.stringify([
      aspect, url, this._count, bulbs, size, config.runs, config.lights, config.title, config.entity,
    ]);
    if (key === this._layoutKey) return;
    this._layoutKey = key;
    const { title, stage, photo, empty, dots, strip, picks } = this._el;

    title.hidden = !config.title;
    title.textContent = config.title || "";
    stage.style.aspectRatio = String(aspect);
    stage.style.setProperty("--dot", `${clamp(Number(config.light_size) || 10, 4, 40)}px`);
    photo.style.opacity = imageOpacity(config);
    if (photo.getAttribute("src") !== (url || null)) {
      this._natural = 0;
      if (url) photo.src = url;
      else photo.removeAttribute("src");
      photo.hidden = !url;
    }

    this._dots = [];
    let runs = listOf(config.runs).filter((run) => run && typeof run === "object");
    if (bulbs) runs = bulbRuns(runs, this._count, size, aspect);
    for (const run of runs) {
      const spots = bulbs ? bulbDotsFor(run, size, aspect) : dotsFor(run, size, aspect);
      for (const dot of spots) this._dots.push({ ...dot, key: `${prefix}:${dot.segment}` });
    }
    for (const lamp of this._lamps) {
      const at = { x: clamp(Number(lamp.x) || 0, 0, 100), y: clamp(Number(lamp.y) || 0, 0, 100) };
      this._dots.push({ ...at, entity: lamp.entity, key: `e:${lamp.entity}` });
    }
    if (!url) empty.textContent = "Edit this card to add a photo of your house and draw your lights on it.";
    if (!url || !photo.hidden) empty.hidden = Boolean(url || this._dots.length);
    dots.innerHTML = this._dots
      .map((d, i) => `<div class="dot${d.entity ? " lamp" : ""}" style="left:${d.x}%;top:${d.y}%;--delay:${-((i * 7) % 24) / 10}s"></div>`)
      .join("");

    strip.classList.toggle("many", size > 20);
    strip.setAttribute("aria-label", bulbs ? "Bulbs" : "Segments");
    strip.innerHTML = range(size)
      .map((i) => `<button data-key="${prefix}:${i}" aria-label="${bulbs ? "Bulb" : "Segment"} ${i + 1}">${i + 1}</button>`)
      .join("");

    const allKeys = [...range(size).map((i) => `${prefix}:${i}`), ...this._lamps.map((l) => `e:${l.entity}`)];
    this._groups = [
      { name: "All", keys: allKeys },
      ...runs.map((run, i) => ({
        name: run.name || `Line ${i + 1}`,
        keys: parseSegments(bulbs ? run.bulbs : run.segments, size).map((n) => `${prefix}:${n}`),
      })),
      ...this._lamps.map((lamp) => ({ lamp, keys: [`e:${lamp.entity}`] })),
    ].filter((group) => group.keys.length);
    picks.innerHTML = this._groups.map((group, i) => `<button class="btn" data-pick="${i}"></button>`).join("");
    for (const pick of [...this._picked]) if (!allKeys.includes(pick)) this._picked.delete(pick);
  }

  _refresh() {
    if (!this._el || !this._hass || !this._config) return;
    this._layout();
    const { dots, modes, strip, picks, badge, summary, error, retry, restore, undo, apply, panel } = this._el;
    const device = this._device;
    const ready = this._interactive;
    const parts = this._parts;
    const bulbs = this._onBulbs;
    const pending = bulbs && this._pending;
    const on = this._isOn;
    const scene = !bulbs && on && this._paint?.mode === "scene";
    // Segments can't say what single bulbs look like.
    const showingBulbs = !bulbs && on && this._paint?.mode === "bulbs";
    const unknown = scene || showingBulbs;
    const glow = 0.45 + (0.55 * this._brightness) / 100;

    this._dots.forEach((dot, i) => {
      const el = dots.children[i];
      let color;
      let lit;
      if (dot.entity) {
        const state = this._hass.states[dot.entity];
        const a = state?.attributes || {};
        lit = state?.state === "on";
        color = Array.isArray(a.rgb_color) ? rgbToHex(a.rgb_color) : WARM_WHITE;
      } else {
        // Nothing says which colours a scene uses, so don't pretend to know.
        color = unknown ? "#dfe7ff" : parts[dot.segment].c;
        lit = (on || pending) && (unknown || shown(parts[dot.segment]) !== "#000000");
        el.style.opacity = lit && !unknown ? glow * (0.4 + (0.6 * parts[dot.segment].b) / 100) : "";
      }
      el.style.background = color;
      el.style.boxShadow = `0 0 8px 2px ${color}, 0 0 20px 5px ${color}80`;
      el.classList.toggle("off", !lit);
      el.classList.toggle("playing", scene && !dot.entity);
      el.classList.toggle("picked", this._picked.has(dot.key));
    });

    [...strip.children].forEach((button, i) => {
      const fill = unknown || !(on || pending) ? "#3a4150" : shown(parts[i]);
      const [r, g, b] = hexToRgb(fill);
      button.style.setProperty("--fill", fill);
      button.style.setProperty("--ink", r * 0.299 + g * 0.587 + b * 0.114 > 140 ? "#000" : "#fff");
      button.setAttribute("aria-pressed", String(this._picked.has(button.dataset.key)));
      button.disabled = !ready;
    });
    this._groups.forEach((group, i) => {
      const chip = picks.children[i];
      const lamp = group.lamp;
      const name = lamp ? lamp.name || this._hass.states[lamp.entity]?.attributes.friendly_name || lamp.entity : group.name;
      if (chip.textContent !== name) chip.textContent = name;
      chip.setAttribute("aria-pressed", String(group.keys.every((key) => this._picked.has(key))));
      chip.disabled = !ready;
    });

    const playing = scene ? device.nameOf(this._paint.playing) : "";
    badge.hidden = !unknown && !pending;
    if (pending) badge.textContent = "Preview: not on your lights yet";
    else if (showingBulbs) badge.textContent = "Showing your bulb design";
    else badge.textContent = playing ? `Playing: ${playing}` : "Playing a scene";

    modes.hidden = !this._config.bulbs;
    const problem = modes.hidden ? "" : device.bulbProblem;
    for (const button of modes.querySelectorAll("[data-view]")) {
      button.setAttribute("aria-pressed", String(button.dataset.view === this._view));
      button.disabled = !ready || (button.dataset.view === "bulbs" && Boolean(problem));
    }
    const note = this._el["bulb-note"];
    note.hidden = !problem;
    if (note.textContent !== problem) note.textContent = problem;

    summary.textContent = this._problem || this._summary;
    error.hidden = !this._error;
    error.textContent = this._error || "";
    retry.hidden = !this._error || !this._retry;
    undo.hidden = !this._undo[this._view].length || !ready;
    restore.hidden = !ready || bulbs || !this._paint?.colors || this._paint.mode === "segments";
    apply.hidden = !ready || !bulbs;
    apply.disabled = Boolean(this._applying);
    apply.textContent = pending ? "Apply to lights" : "Apply again";
    panel.inert = !ready;
    if (this._panelView !== this._view) this._drawPanel();
    else this._refreshPanel();
  }

  get _problem() {
    const { entity } = this._config;
    if (!entity) return "Edit this card to choose your Govee light.";
    if (!this._device.main) return `${entity} wasn't found.`;
    if (!this._device.deviceId) return "Choose the Govee light itself, not a group or helper.";
    if (this._device.main.state === "unavailable") return "The light is unavailable.";
    return "";
  }
  get _summary() {
    if (this._flushing || this._applying) return "Sending…";
    const picked = this._pickedParts.length;
    const lamps = this._pickedLamps.length;
    const parts = [];
    if (this._whole) parts.push(this._onBulbs ? "All bulbs" : "Whole string");
    else if (picked) parts.push(`${picked} ${this._noun}${picked > 1 ? "s" : ""}`);
    if (lamps) parts.push(`${lamps} other light${lamps > 1 ? "s" : ""}`);
    return `Changing: ${parts.join(" and ")}`;
  }

  _drawTabs() {
    this._el.tabs.innerHTML = TABS.map(
      ([id, label]) => `<button role="tab" data-tab="${id}" aria-selected="${id === this._tab}">${label}</button>`
    ).join("");
  }

  _drawPanel() {
    const { panel } = this._el;
    this._panelView = this._view;
    this._panelKey = null;
    this._confirm = null;
    panel.innerHTML = this[`_panel_${this._tab}`]();
    this._refreshPanel();
  }
  _refreshPanel() {
    this[`_refresh_${this._tab}`]?.();
  }
  _find(id) {
    return this._el.panel.querySelector(`#${id}`);
  }

  _panel_color() {
    const set = listOf(this._config?.color_presets).filter(isHex);
    const presets = (set.length ? set : DEFAULT_PRESETS)
      .map((c) => `<button class="swatch" data-color="${safeColor(c)}" style="--fill:${safeColor(c)}" aria-label="Color ${safeColor(c)}"></button>`)
      .join("");
    return `
      <div class="color">
        <div class="wheel" id="wheel" tabindex="0" role="slider" aria-label="Hue" aria-valuemin="0" aria-valuemax="359"><i></i></div>
        <div>
          <label class="slider"><input class="bar" type="range" id="brightness" min="1" max="100" aria-label="Brightness"><output></output></label>
          <label class="slider"><input class="bar" type="range" id="kelvin" step="50" aria-label="White temperature"><output></output></label>
        </div>
      </div>
      <div class="row" style="margin-top:14px">
        <button class="btn power" data-power aria-label="Power"><ha-icon icon="mdi:power"></ha-icon></button>
        ${presets}
        <input class="swatch" type="color" id="custom" aria-label="Choose any color" title="Any color">
      </div>`;
  }
  _refresh_color() {
    const wheel = this._find("wheel");
    if (!wheel) return;
    const parts = this._parts;
    const first = this._pickedParts[0] ?? (this._onBulbs && this._whole ? 0 : undefined);
    const lamp = this._hass.states[this._pickedLamps[0]]?.attributes;
    const useLamp = !this._whole && first === undefined && lamp;
    let color = this._solid;
    let brightness = this._brightness;
    if (useLamp) {
      color = Array.isArray(lamp.rgb_color) ? rgbToHex(lamp.rgb_color) : WARM_WHITE;
      brightness = Math.round((lamp.brightness ?? 255) / 2.55);
    } else if (first !== undefined && (!this._whole || this._onBulbs || this._paint?.mode === "segments")) {
      color = parts[first].c;
      if (!this._whole) brightness = parts[first].b;
    }
    if (this._wheelColor) color = this._wheelColor;
    const [hue, saturation] = rgbToHs(hexToRgb(color));
    const angle = (hue * Math.PI) / 180;
    const marker = wheel.firstElementChild;
    marker.style.left = `${50 + 50 * saturation * Math.cos(angle)}%`;
    marker.style.top = `${50 + 50 * saturation * Math.sin(angle)}%`;
    marker.style.background = color;
    wheel.setAttribute("aria-valuenow", String(Math.round(hue)));

    const bright = this._find("brightness");
    bright.style.setProperty("--track", `linear-gradient(90deg, ${dim(color, 25)}, ${color})`);
    if (!this._sliding) bright.value = Math.max(1, brightness);
    bright.nextElementSibling.textContent = `${bright.value}%`;

    const a = (useLamp ? lamp : this._device.main?.attributes) || {};
    const kelvin = this._find("kelvin");
    const min = a.min_color_temp_kelvin || 2000;
    const max = a.max_color_temp_kelvin || 9000;
    kelvin.min = min;
    kelvin.max = max;
    kelvin.style.setProperty("--track", `linear-gradient(90deg, ${range(5).map((i) => kelvinToHex(min + ((max - min) * i) / 4)).join(",")})`);
    if (!this._sliding) kelvin.value = this._held("kelvin") || a.color_temp_kelvin || Math.round((min + max) / 2);
    kelvin.nextElementSibling.textContent = `${kelvin.value}K`;
    const custom = this._find("custom");
    if (this.shadowRoot.activeElement !== custom) custom.value = safeColor(color);
    this._el.panel.querySelector("[data-power]").setAttribute("aria-pressed", String(this._pickedOn));
  }

  _panel_patterns() {
    const { kind, colors, block } = this._pattern;
    const noun = this._noun;
    return `
      <div class="block"><div class="label">Palette</div><div class="row">
        ${PALETTES.map(([name, list], i) => `<button class="btn" data-palette="${i}">${colorStrip(list)}${esc(name)}</button>`).join("")}
      </div></div>
      <div class="block"><div class="label">Colors</div><div class="row">
        ${colors.map((c, i) => `<input class="swatch" type="color" data-pattern-color="${i}" value="${safeColor(c)}" aria-label="Color ${i + 1}">`).join("")}
        <button class="btn" data-do="add-color" ${colors.length >= 8 ? "disabled" : ""}>Add</button>
        <button class="btn" data-do="remove-color" ${colors.length < 2 ? "disabled" : ""}>Remove last</button>
      </div></div>
      <div class="block"><div class="label">Pattern</div><div class="row">
        ${PATTERNS.map(([id, name]) => `<button class="btn" data-kind="${id}" aria-pressed="${id === kind}">${name}</button>`).join("")}
        ${kind === "repeat" ? `<label class="row muted">${noun === "bulb" ? "Bulbs" : "Segments"} per color <input type="number" id="block" min="1" max="20" value="${block}" style="width:72px"></label>` : ""}
      </div></div>
      <div class="row">
        <button class="btn main" data-do="apply">Apply pattern</button>
        <button class="btn" data-do="back" aria-label="Move colors back one ${noun}">◀ Move</button>
        <button class="btn" data-do="forward" aria-label="Move colors forward one ${noun}">Move ▶</button>
        <button class="btn" data-do="flip">Reverse</button>
        <button class="btn" data-do="mirror">Mirror</button>
      </div>
      <p class="muted" style="margin:12px 0 0">Select two or more ${noun}s to change only those.</p>`;
  }

  _panel_scenes() {
    return `
      <div class="row block" id="sources"></div>
      <div class="row block">
        <input class="grow" type="search" id="search" placeholder="Search" aria-label="Search">
        <button class="btn" data-do="stop" id="stop">Stop</button>
      </div>
      <div class="options" id="options"></div>
      <p class="muted" id="no-scenes" hidden>No scenes were found. In the Govee integration's options, turn on the scene lists, then press “Refresh scenes”.</p>`;
  }
  _refresh_scenes() {
    const box = this._find("options");
    if (!box) return;
    const sources = this._device.sources;
    const source = sources.find((s) => s.key === this._source) || sources[0];
    const search = (this._find("search").value || "").trim().toLowerCase();
    const options = listOf(source?.options).filter((name) => name.toLowerCase().includes(search));
    const playing = this._isOn && this._paint?.mode === "scene" ? this._paint.playing : "";
    // Music and DreamView have a switch rather than "None" to choose.
    const current = playing && this._device.nameOf(playing);
    this._find("stop").disabled = !playing;
    const key = JSON.stringify([sources.map((s) => s.key), source?.key, options, current]);
    if (key === this._panelKey) return;
    this._panelKey = key;
    const scroll = box.scrollTop;
    this._options = { source, options };
    this._find("sources").innerHTML = sources
      .map((s) => `<button class="btn" data-source="${s.key}" aria-pressed="${s === source}">${s.label}</button>`)
      .join("");
    box.innerHTML = options
      .map((name, i) => `<button class="btn" data-option="${i}" aria-pressed="${name === current}">${esc(name)}</button>`)
      .join("");
    box.scrollTop = scroll;
    this._find("no-scenes").hidden = sources.length > 0;
  }
  _stopPlaying() {
    const playing = this._paint?.playing || "";
    const entity = playing.split("|")[0];
    const device = this._device;
    if (this._paint) this._setMode("solid");
    // "None" puts back the colour from before the scene; otherwise set it ourselves.
    const state = this._hass.states[entity];
    const none = listOf(state?.attributes.options).find((option) => String(option).toLowerCase() === "none");
    if (none) return this._send(() => device.call("select", "select_option", { entity_id: entity, option: none }));
    return this._send(() => device.turnOn({ rgb_color: hexToRgb(this._solid) }));
  }

  _panel_saved() {
    const designs = this._designs
      .map(
        (design, i) => `
        <div class="saved">
          ${colorStrip(design.colors.map(cleanSegment).map(shown))}
          <div class="row">
            <b>${esc(design.name)}</b>
            <button class="btn main" data-do="use" data-index="${i}">Use</button>
            <button class="btn" data-do="yaml" data-index="${i}">Automation</button>
            <button class="btn danger" data-do="delete" data-index="${i}">Delete</button>
          </div>
          <div data-yaml="${i}"></div>
        </div>`
      )
      .join("");
    return `
      <div class="row block">
        <input class="grow" type="text" id="name" maxlength="60" placeholder="Name this design" aria-label="Design name">
        <button class="btn main" data-do="save">Save current colors</button>
      </div>
      ${this._onBulbs ? '<p class="muted">These are your bulb designs. Use shows one on the picture, then Apply sends it to your lights.</p>' : ""}
      ${designs || '<p class="muted">Paint your lights, then save the colors here to use them again.</p>'}`;
  }
  async _saveDesigns(designs) {
    const view = this._view;
    try {
      await this._device.save(view === "bulbs" ? "bulb_designs" : "designs", designs);
      this._saved[view] = designs;
      this._error = "";
    } catch (err) {
      this._error = errorText(err);
      this._retry = null;
    }
    if (this._tab === "saved") this._drawPanel();
    this._refresh();
  }

  // Every other control Govee has for this light, whatever the model.
  get _controls() {
    const skip = new Set(SOURCES.map(([key]) => key));
    const lamps = new Set(this._lamps.map((l) => l.entity));
    return this._device.siblings
      .filter(
        (e) =>
          ["switch", "select", "number", "button", "light"].includes(e.entity_id.split(".")[0]) &&
          !e.hidden &&
          e.entity_category !== "diagnostic" &&
          !skip.has(e.translation_key) &&
          !["govee_segment", "govee_grouped_segment"].includes(e.translation_key) &&
          e.entity_id !== this._device.entity &&
          !lamps.has(e.entity_id) &&
          this._hass.states[e.entity_id]
      )
      .map((e) => e.entity_id)
      .sort();
  }
  _panel_more() {
    return `<div id="controls"></div>
      <div class="row" style="margin-top:12px">
        <button class="btn" data-do="resend">Send my colors again</button>
        <button class="btn" data-do="details">Light details</button>
      </div>
      <p class="muted" style="margin:8px 0 0">Send your colors again if the house doesn't match the picture.</p>`;
  }
  _refresh_more() {
    const box = this._find("controls");
    if (!box) return;
    const ids = this._controls;
    this._el.panel.querySelector('[data-do="resend"]').disabled = this._onBulbs ? Boolean(this._applying) : !this._paint?.colors;
    const key = JSON.stringify(
      ids.map((id) => {
        const { state, attributes: a } = this._hass.states[id];
        return [id, a.friendly_name, a.min, a.max, a.step, a.options, id.startsWith("button.") ? state === "unavailable" : state];
      })
    );
    // Don't replace a control that's being used.
    if (key === this._panelKey || this._sliding) return;
    this._panelKey = key;
    const focused = this.shadowRoot.activeElement?.dataset?.entity;
    box.innerHTML = ids.map((id) => this._controlHtml(id)).join("");
    if (focused) [...box.querySelectorAll("[data-entity]")].find((el) => el.dataset.entity === focused)?.focus();
  }
  _controlHtml(id) {
    const { state, attributes: a } = this._hass.states[id];
    const domain = id.split(".")[0];
    const device = String(this._device.main?.attributes.friendly_name || "");
    const full = String(a.friendly_name || id);
    const name = device && full.startsWith(`${device} `) ? full.slice(device.length + 1) : full;
    const common = `data-entity="${esc(id)}" aria-label="${esc(name)}" ${state === "unavailable" ? "disabled" : ""}`;
    let control;
    if (domain === "button") control = `<button class="btn" ${common}>Press</button>`;
    else if (domain === "number") {
      control = `<input type="range" ${common} min="${Number(a.min)}" max="${Number(a.max)}" step="${Number(a.step) || 1}" value="${Number(state)}">`;
    } else if (domain === "select") {
      const options = listOf(a.options);
      const blank = options.includes(state) ? "" : '<option value="" selected disabled>Choose</option>';
      control = `<select ${common}>${blank}${options.map((o) => `<option value="${esc(o)}" ${o === state ? "selected" : ""}>${esc(o)}</option>`).join("")}</select>`;
    } else control = `<button class="btn" ${common} aria-pressed="${state === "on"}">${state === "on" ? "On" : "Off"}</button>`;
    return `<div class="control"><span>${esc(name)}</span>${control}</div>`;
  }

  // ── Panel events ──

  _panelClick(ev) {
    const button = ev.target.closest("button");
    if (!button || !this._interactive) return;
    const { color, palette, kind, source, option, entity } = button.dataset;
    if (color) this._setColor(color);
    else if ("power" in button.dataset) this._togglePower();
    else if (palette) {
      this._pattern.colors = [...PALETTES[Number(palette)][1]];
      this._drawPanel();
    } else if (kind) {
      this._pattern.kind = kind;
      this._drawPanel();
    } else if (source) {
      this._source = source;
      this._refresh();
      this._find("options").scrollTop = 0;
    } else if (option) {
      this._play(`${this._options.source.entity}|${this._options.options[Number(option)]}`);
    } else if (entity) {
      const domain = entity.split(".")[0];
      this._send(() => this._device.call(domain, domain === "button" ? "press" : "toggle", { entity_id: entity }));
    } else if (button.dataset.do) this._action(button.dataset.do, Number(button.dataset.index), button);
  }

  _action(name, index, button) {
    const pattern = this._pattern;
    const design = this._designs[index];
    switch (name) {
      case "add-color":
        pattern.colors.push("#ffffff");
        return this._drawPanel();
      case "remove-color":
        pattern.colors.pop();
        return this._drawPanel();
      case "apply":
        return this._applyPattern((list) =>
          makePattern(pattern.kind, pattern.colors, list.length, pattern.block).map((c) => ({ c, b: 100 }))
        );
      case "forward":
        return this._applyPattern((list) => [...list.slice(-1), ...list.slice(0, -1)]);
      case "back":
        return this._applyPattern((list) => [...list.slice(1), ...list.slice(0, 1)]);
      case "flip":
        return this._applyPattern((list) => [...list].reverse());
      case "mirror":
        return this._applyPattern((list) => list.map((s, i) => ({ ...list[Math.min(i, list.length - 1 - i)] })));
      case "stop":
        return this._stopPlaying();
      case "resend":
        if (this._onBulbs) return this._applyBulbs();
        this._sent = [];
        return this._setSegments(fitSegments(this._paint.colors, this._count, "#ffffff"));
      case "details":
        return this.dispatchEvent(
          new CustomEvent("hass-more-info", { detail: { entityId: this._device.entity }, bubbles: true, composed: true })
        );
      case "save": {
        const title = this._find("name").value.trim();
        if (!title) return this._find("name").focus();
        const saved = { name: title, colors: this._parts };
        const same = this._designs.findIndex((d) => d.name === title);
        return this._saveDesigns(same < 0 ? [...this._designs, saved] : this._designs.map((d, i) => (i === same ? saved : d)));
      }
      case "use":
        return design && this._change(() => fitSegments(design.colors, this._size, "#000000"));
      case "delete":
        if (this._confirm !== index) {
          this._confirm = index;
          button.textContent = "Really delete?";
          return undefined;
        }
        return this._saveDesigns(this._designs.filter((d, i) => i !== index));
      case "yaml": {
        const box = this._el.panel.querySelector(`[data-yaml="${index}"]`);
        if (!design || box.firstChild) return box.replaceChildren();
        const text = document.createElement("textarea");
        text.readOnly = true;
        text.setAttribute("aria-label", "Actions for an automation");
        const makeYaml = this._onBulbs ? bulbDesignYaml : designYaml;
        text.value = makeYaml(
          this._device.entity,
          this._device.deviceId,
          fitSegments(design.colors, this._size, "#000000")
        );
        const help = document.createElement("div");
        help.className = "muted";
        help.textContent = "Copy these into your automation's YAML, under actions.";
        box.append(text, help);
        text.focus();
        return text.select();
      }
      default:
        return undefined;
    }
  }

  _panelInput(ev) {
    const { id, type, dataset } = ev.target;
    if (id === "search") return this._refresh_scenes();
    if (type === "range") {
      this._sliding = true;
      if (!dataset.entity) ev.target.nextElementSibling.textContent = `${ev.target.value}${id === "kelvin" ? "K" : "%"}`;
    }
    return undefined;
  }
  _panelChange(ev) {
    const { id, value, dataset } = ev.target;
    this._sliding = false;
    if (!this._interactive) return;
    if (id === "brightness") this._setBrightness(Number(value));
    else if (id === "kelvin") {
      this._holdValue({ kelvin: Number(value) });
      this._setColor(kelvinToHex(Number(value)), Number(value));
    } else if (id === "custom") this._setColor(safeColor(value));
    else if (id === "block") this._pattern.block = clamp(Math.round(Number(value)) || 1, 1, 20);
    else if (dataset.patternColor) this._pattern.colors[Number(dataset.patternColor)] = safeColor(value);
    else if (dataset.entity) {
      const number = dataset.entity.startsWith("number.");
      const data = number ? { value: Number(value) } : { option: value };
      const service = number ? "set_value" : "select_option";
      this._send(() => this._device.call(dataset.entity.split(".")[0], service, { entity_id: dataset.entity, ...data }));
    }
  }

  _wheel(ev, start) {
    const wheel = ev.target.closest?.("#wheel");
    if (!wheel || !this._interactive || (start ? ev.button > 0 : !this._wheelColor)) return;
    if (start) wheel.setPointerCapture?.(ev.pointerId);
    const box = wheel.getBoundingClientRect();
    const x = ((ev.clientX - box.left) / box.width) * 2 - 1;
    const y = ((ev.clientY - box.top) / box.height) * 2 - 1;
    const hue = ((Math.atan2(y, x) * 180) / Math.PI + 360) % 360;
    this._wheelColor = rgbToHex(hsToRgb(hue, Math.min(1, Math.hypot(x, y))));
    this._refresh_color();
  }
  _wheelDone() {
    const color = this._wheelColor;
    this._wheelColor = null;
    if (color) this._setColor(color);
  }
  _wheelKey(ev) {
    if (ev.target.id !== "wheel" || !this._interactive) return;
    const step = { ArrowRight: 10, ArrowUp: 10, ArrowLeft: -10, ArrowDown: -10 }[ev.key];
    if (!step) return;
    ev.preventDefault();
    const hue = (Number(ev.target.getAttribute("aria-valuenow")) + step + 360) % 360;
    this._setColor(rgbToHex(hsToRgb(hue, 1)));
  }
}

// ── Editor ───────────────────────────────────────────────────────────────

const FIELDS = {
  entity: ["Govee light", "The light itself, such as “Outdoor Lights”. Not a segment, group or helper."],
  segments: ["Number of segments", "Leave empty to find this automatically."],
  bulbs: [
    "Number of bulbs (experimental)",
    `Lets you paint single bulbs on an ${BULB_MODELS.join(", ")}, up to ${MAX_BULBS}. Leave empty to turn it off.`,
  ],
  title: ["Title"],
  image: ["Photo address", "Filled in when you upload a photo. You can also use a path such as /local/house.jpg."],
  image_opacity: ["Photo brightness", "Darker photos make the lights stand out."],
  aspect_ratio: ["Photo shape", "Such as 16:9. Leave empty to show the whole photo. Changing this moves your lines."],
  light_size: ["Light size"],
};
const FORM_DEFAULTS = { image_opacity: 0.6, light_size: 10 };

const EDITOR_CSS = `
  :host { display:block; }
  section { margin-top:20px; }
  h3 { margin:0 0 4px; font-size:1.05em; font-weight:500; }
  p { margin:0 0 10px; }
  .stage { border-radius:12px; touch-action:pan-y; }
  .stage.drawing { cursor:crosshair; touch-action:none; }
  .handle {
    position:absolute; width:20px; height:20px; margin:-10px 0 0 -10px; border-radius:50%; border:3px solid #fff;
    background:var(--primary-color); cursor:grab; touch-action:none; box-shadow:0 0 4px #000;
  }
  .handle::before { content:""; position:absolute; inset:-10px; border-radius:50%; }
  .handle.picked { background:#ffb000; }
  .handle.middle { width:14px; height:14px; margin:-7px 0 0 -7px; border-width:2px; opacity:.75; }
  .handle.lamp { background:${WARM_WHITE}; border-color:#222; }
  .tag {
    position:absolute; transform:translate(-50%,-50%); min-width:18px; padding:1px 4px; border-radius:9px;
    background:rgba(0,0,0,.75); color:#fff; font-size:11px; line-height:16px; text-align:center; pointer-events:none;
  }
  .item { margin-top:10px; padding:12px; border:1px solid var(--divider-color); border-radius:12px; }
  .item.active { border-color:var(--primary-color); }
  .fields { display:grid; grid-template-columns:2fr 2fr 1fr; gap:8px; margin-bottom:8px; }
  .fields.bulbs { grid-template-columns:2fr 2fr 2fr 1fr; }
  .fields label { display:grid; gap:4px; font-size:.85em; color:var(--secondary-text-color); min-width:0; }
  .fields input { width:100%; }
  @media (max-width:450px) { .fields, .fields.bulbs { grid-template-columns:1fr 1fr; } .fields label:first-child { grid-column:1/-1; } }
`;

class SkylightGoveeOutdoorLightsEditor extends HTMLElement {
  constructor() {
    super();
    this.attachShadow({ mode: "open" });
    this._device = new GoveeDevice(() => this._update());
    this._active = -1; // the line being edited
    this._drawing = false; // whether clicking the photo adds points to it
    this._point = -1; // the selected point on that line
    this._locating = -1; // the segment lit up on the house
    this._queue = Promise.resolve();
  }

  set hass(hass) {
    this._hass = hass;
    this._update();
  }
  setConfig(config) {
    this._config = config;
    if (this._active >= this._runs.length) this._active = -1;
    if (this._active < 0) this._drawing = false;
    this._update();
  }
  disconnectedCallback() {
    this._stopLocating();
  }

  get _runs() {
    return listOf(this._config?.runs);
  }
  get _lamps() {
    return listOf(this._config?.lights);
  }
  get _aspect() {
    return parseAspect(this._config.aspect_ratio) || this._natural || 16 / 9;
  }
  get _bulbRuns() {
    return bulbRuns(this._runs, this._device.count, this._device.bulbs, this._aspect);
  }

  // Only what's being changed is touched, so any other YAML is kept as it is.
  _set(changes, quiet) {
    const config = { ...this._config };
    for (const [name, value] of Object.entries(changes)) {
      const empty = value === undefined || value === null || value === "" || (Array.isArray(value) && !value.length);
      if (empty) delete config[name];
      else config[name] = value;
    }
    this._config = config;
    this._update();
    if (!quiet) this._fire();
  }
  _fire() {
    this.dispatchEvent(new CustomEvent("config-changed", { detail: { config: this._config }, bubbles: true, composed: true }));
  }
  _setRun(index, changes, quiet) {
    this._set({ runs: this._runs.map((run, i) => (i === index ? { ...run, ...changes } : run)) }, quiet);
  }
  // Numbering one line by hand keeps the numbers the others have now.
  _setBulbs(index, bulbs) {
    this._set({ runs: this._bulbRuns.map((run, i) => (i === index ? { ...run, bulbs } : run)) });
  }
  _setLamp(index, changes, quiet) {
    this._set({ lights: this._lamps.map((lamp, i) => (i === index ? { ...lamp, ...changes } : lamp)) }, quiet);
  }

  // ── Building ──

  _build() {
    this.shadowRoot.innerHTML = `
      <style>${STAGE_CSS}${CONTROL_CSS}${EDITOR_CSS}</style>
      <div id="basics"></div>
      <section>
        <h3>Photo and lines</h3>
        <p class="muted" id="help"></p>
        <div class="row" style="margin-bottom:10px">
          <button class="btn" id="upload">Upload photo</button>
          <button class="btn" id="add">Add line</button>
          <button class="btn" id="finish" hidden>Done drawing</button>
          <button class="btn danger" id="remove-point" hidden>Remove point</button>
          <input type="file" id="file" accept="image/*" hidden>
        </div>
        <p class="error" id="error" role="alert" hidden></p>
        <div class="stage" id="stage">
          <img id="photo" alt="" hidden draggable="false">
          <div class="empty" id="empty">Upload a photo of your house to start.</div>
          <svg id="lines" viewBox="0 0 100 100" preserveAspectRatio="none"></svg>
          <div id="marks"></div>
        </div>
        <div id="runs"></div>
        <div class="row" style="margin-top:10px">
          <button class="btn" id="share">Number segments by line length</button>
          <button class="btn" id="share-bulbs" hidden>Number bulbs by line length</button>
        </div>
      </section>
      <section>
        <h3>Find a segment</h3>
        <p class="muted">Lights one segment on your house in white and turns the rest off, so you can see where it is. Your lights go back to how they were when you stop.</p>
        <div class="row">
          <button class="btn" id="locate">Start</button>
          <button class="btn" id="previous" aria-label="Previous segment" hidden>◀</button>
          <span id="locating" aria-live="polite"></span>
          <button class="btn" id="next" aria-label="Next segment" hidden>▶</button>
        </div>
        <p class="error" id="locate-error" role="alert" hidden></p>
      </section>
      <section>
        <h3>Other lights</h3>
        <p class="muted">Add lights such as a porch light, then drag them into place on the photo.</p>
        <div id="lamps"></div>
        <div id="add-lamp"></div>
      </section>
      <section><h3>Appearance</h3><div id="looks"></div></section>`;
    this._el = {};
    for (const el of this.shadowRoot.querySelectorAll("[id]")) this._el[el.id] = el;
    const el = this._el;

    this._forms = [
      this._form(el.basics, () => [
        { name: "entity", required: true, selector: { entity: { filter: { domain: "light", integration: "govee" } } } },
        { name: "segments", selector: { number: { min: 1, max: MAX_SEGMENTS, mode: "box" } } },
        { name: "bulbs", selector: { number: { min: 1, max: MAX_BULBS, mode: "box" } } },
        { name: "title", selector: { text: {} } },
      ]),
      this._form(el.looks, () => [
        { name: "image_opacity", selector: { number: { min: 0.1, max: 1, step: 0.05, mode: "slider" } } },
        { name: "light_size", selector: { number: { min: 4, max: 40, mode: "slider" } } },
        { name: "aspect_ratio", selector: { text: {} } },
        { name: "image", selector: { text: {} } },
      ]),
    ];
    const picker = document.createElement("ha-form");
    picker.schema = [{ name: "lamp", selector: { entity: { filter: { domain: "light" } } } }];
    picker.data = {};
    picker.computeLabel = () => "Add a light";
    picker.addEventListener("value-changed", (ev) => {
      ev.stopPropagation();
      const entity = ev.detail.value.lamp;
      picker.data = {};
      if (!entity || entity === this._config.entity || this._lamps.some((l) => l.entity === entity)) return;
      this._set({ lights: [...this._lamps, { entity, x: 50, y: 50 }] });
    });
    el["add-lamp"].appendChild(picker);
    this._picker = picker;

    el.photo.addEventListener("load", () => {
      this._natural = el.photo.naturalWidth / el.photo.naturalHeight || 0;
      this._update();
    });
    el.photo.addEventListener("error", () => this._showError("The photo couldn't be loaded."));
    el.upload.addEventListener("click", () => el.file.click());
    el.file.addEventListener("change", () => this._upload(el.file.files[0]));
    el.add.addEventListener("click", () => this._addRun());
    el.finish.addEventListener("click", () => this._finish());
    el["remove-point"].addEventListener("click", () => this._removePoint());
    el.share.addEventListener("click", () => this._set({ runs: shareSegments(this._runs, this._device.count, this._aspect) }));
    el["share-bulbs"].addEventListener("click", () =>
      this._set({ runs: shareSegments(this._runs, this._device.bulbs, this._aspect, "bulbs") })
    );
    el.locate.addEventListener("click", () => (this._locating < 0 ? this._locate(0) : this._stopLocating()));
    el.previous.addEventListener("click", () => this._locate(this._locating - 1));
    el.next.addEventListener("click", () => this._locate(this._locating + 1));

    el.stage.addEventListener("pointerdown", (ev) => this._down(ev));
    el.stage.addEventListener("pointermove", (ev) => this._move(ev));
    el.stage.addEventListener("pointerup", () => this._up());
    el.stage.addEventListener("pointercancel", () => this._up());

    el.runs.addEventListener("click", (ev) => {
      const { run, act } = ev.target.closest("button")?.dataset || {};
      if (!act) return;
      const i = Number(run);
      if (act === "edit") {
        this._active = this._active === i ? -1 : i;
        this._drawing = false;
        this._point = -1;
        this._update();
      } else if (act === "extend") {
        this._active = i;
        this._drawing = true;
        this._point = -1;
        this._update();
      } else if (act === "reverse") {
        this._setRun(i, { segments: formatSegments(parseSegments(this._runs[i].segments).reverse()) });
      } else if (act === "reverse-bulbs") {
        this._setBulbs(i, formatSegments(parseSegments(this._bulbRuns[i].bulbs).reverse()));
      } else if (act === "delete") {
        this._active = -1;
        this._drawing = false;
        this._point = -1;
        this._set({ runs: this._runs.filter((r, n) => n !== i) });
      }
    });
    el.runs.addEventListener("change", (ev) => {
      const { run, field } = ev.target.dataset;
      if (!field) return;
      if (field === "bulbs") {
        ev.target.value = formatSegments(parseSegments(ev.target.value, this._device.bulbs));
        this._setBulbs(Number(run), ev.target.value);
        return;
      }
      const changes = { [field]: ev.target.value.trim() };
      if (field === "segments") this._autoNumber = false;
      if (field === "lights") changes.lights = clamp(Math.round(Number(ev.target.value)) || 0, 0, MAX_DOTS) || undefined;
      if (field === "segments") changes.segments = formatSegments(parseSegments(ev.target.value, this._device.count));
      this._setRun(Number(run), changes);
      if (field === "segments") ev.target.value = changes.segments;
    });
    el.lamps.addEventListener("click", (ev) => {
      const lamp = ev.target.closest("button")?.dataset.lamp;
      if (lamp !== undefined) this._set({ lights: this._lamps.filter((l, i) => i !== Number(lamp)) });
    });
  }

  _form(parent, schema) {
    const form = document.createElement("ha-form");
    const fields = schema();
    form.schema = fields;
    form.computeLabel = (field) => FIELDS[field.name]?.[0] || field.name;
    form.computeHelper = (field) => {
      const help = FIELDS[field.name]?.[1];
      if (field.name === "bulbs" && this._config.bulbs) return `${help} ${this._device.bulbProblem}`.trim();
      if (field.name !== "segments") return help;
      const found = this._device.foundCount;
      return found ? `${help} Found ${found}.` : `${help} None found, so ${DEFAULT_SEGMENTS} is used. Check your light in the Govee app.`;
    };
    form.addEventListener("value-changed", (ev) => {
      ev.stopPropagation();
      const changes = {};
      for (const { name } of fields) {
        const value = ev.detail.value[name];
        if (value === this._formData()[name]) continue; // not edited
        changes[name] = value === FORM_DEFAULTS[name] ? undefined : value;
      }
      if (Object.keys(changes).length) {
        if ("entity" in changes) this._stopLocating();
        this._set(changes);
      }
    });
    parent.appendChild(form);
    return form;
  }
  _formData() {
    return { ...FORM_DEFAULTS, ...this._config };
  }

  // ── Photo ──

  _showError(text) {
    this._el.error.hidden = !text;
    this._el.error.textContent = text || "";
  }

  async _upload(file) {
    const { upload } = this._el;
    if (!file) return;
    this._showError("");
    upload.disabled = true;
    upload.textContent = "Uploading…";
    try {
      const body = new FormData();
      body.append("file", await shrinkPhoto(file));
      const response = await this._hass.fetchWithAuth("/api/image/upload", { method: "POST", body });
      if (response.status === 413) throw new Error("That photo is too large.");
      if (!response.ok) throw new Error("Home Assistant couldn't save that photo. Try a JPEG or PNG.");
      const { id } = await response.json();
      this._set({ image: `/api/image/serve/${id}/original` });
    } catch (err) {
      this._showError(errorText(err));
    }
    upload.disabled = false;
    this._el.file.value = "";
    this._update();
  }

  // ── Lines ──

  _addRun() {
    const used = new Set(this._runs.flatMap((run) => parseSegments(run.segments)));
    const free = range(this._device.count).filter((i) => !used.has(i));
    this._active = this._runs.length;
    this._drawing = true;
    this._point = -1;
    const name = `Line ${this._active + 1}`;
    // Number the lines by length until someone numbers them by hand.
    const numbers = (runs) => JSON.stringify(runs.map((run) => parseSegments(run.segments)));
    this._autoNumber = numbers(shareSegments(this._runs, this._device.count, this._aspect)) === numbers(this._runs);
    this._set({ runs: [...this._runs, { name, segments: formatSegments(free), points: [] }] }, true);
  }
  _finish() {
    this._drawing = false;
    this._point = -1;
    const run = this._runs[this._active];
    const auto = this._autoNumber;
    this._autoNumber = false;
    if (run && !validPoints(run).length) {
      const index = this._active;
      this._active = -1;
      this._set({ runs: this._runs.filter((r, i) => i !== index) });
    } else if (run && auto && lineLength(validPoints(run), this._aspect)) {
      this._set({ runs: shareSegments(this._runs, this._device.count, this._aspect) });
    } else this._update();
  }
  _removePoint() {
    const run = this._runs[this._active];
    if (!run || this._point < 0) return;
    const points = validPoints(run).filter((p, i) => i !== this._point);
    this._point = -1;
    this._setRun(this._active, { points });
  }

  _at(ev) {
    const box = this._el.stage.getBoundingClientRect();
    const percent = (n, size) => Math.round(clamp((n / size) * 100, 0, 100) * 10) / 10;
    return [percent(ev.clientX - box.left, box.width), percent(ev.clientY - box.top, box.height)];
  }
  _down(ev) {
    if (ev.button > 0 || !ev.isPrimary) return;
    const { point, middle, lamp, start } = ev.target.dataset || {};
    const points = this._active >= 0 ? validPoints(this._runs[this._active]) : [];
    if (start !== undefined) {
      this._active = Number(start);
      this._point = -1;
      this._update();
      return;
    }
    if (lamp !== undefined) this._drag = { lamp: Number(lamp) };
    else if (point !== undefined) this._drag = { point: Number(point) };
    else if (middle !== undefined) {
      const index = Number(middle) + 1;
      points.splice(index, 0, this._at(ev));
      this._setRun(this._active, { points }, true);
      this._drag = { point: index, moved: true };
    } else if (this._drawing && this._active >= 0) {
      points.push(this._at(ev));
      this._setRun(this._active, { points }, true);
      this._drag = { point: points.length - 1, moved: true };
    } else return;
    ev.preventDefault();
    this._drag.x = ev.clientX;
    this._drag.y = ev.clientY;
    this._point = this._drag.point ?? -1;
    this._el.stage.setPointerCapture?.(ev.pointerId);
    this._update();
  }
  _move(ev) {
    const drag = this._drag;
    if (!drag || !ev.isPrimary) return;
    if (!drag.moved && Math.hypot(ev.clientX - drag.x, ev.clientY - drag.y) < 4) return;
    drag.moved = true;
    const [x, y] = this._at(ev);
    if (drag.lamp !== undefined) this._setLamp(drag.lamp, { x, y }, true);
    else {
      const points = validPoints(this._runs[this._active]);
      points[drag.point] = [x, y];
      this._setRun(this._active, { points }, true);
    }
  }
  _up() {
    const moved = this._drag?.moved;
    this._drag = null;
    if (moved) this._fire();
  }

  // ── Find a segment ──

  _run(task) {
    const result = this._queue.then(task);
    this._queue = result.catch(() => {});
    return result;
  }
  async _locate(index) {
    const device = this._device;
    if (!device.main || !device.deviceId) return this._locateError("Choose your Govee light first.");
    const count = device.count;
    const segment = (index + count) % count;
    const last = this._locating;
    this._locating = segment;
    this._locateError("");
    this._update();
    try {
      await this._run(async () => {
        if (last < 0) {
          this._before = await this._remember();
          if (!this._before.on) await device.turnOn();
          const others = range(count).filter((i) => i !== segment);
          if (others.length) await device.paint(others, "#000000");
        } else if (last !== segment) await device.paint([last], "#000000");
        await device.paint([segment], "#ffffff");
      });
    } catch (err) {
      this._locateError(errorText(err));
    }
    return undefined;
  }
  _locateError(text) {
    this._el["locate-error"].hidden = !text;
    this._el["locate-error"].textContent = text;
  }
  // What's needed to put the lights back. The light may be changed to another
  // one in the editor meanwhile, so this keeps hold of the one it's for.
  async _remember() {
    const device = this._device;
    const now = device.snapshot();
    const paint = reconcile((await device.load("paint").catch(() => null)) || {}, now, device.count);
    // The light doesn't say its colour while it's off, so use the last one seen.
    const [kind, value] = String(now.color || paint.seen?.color || "").split(":");
    const color = kind === "k" ? { color_temp_kelvin: Number(value) } : kind === "rgb" && { rgb_color: hexToRgb(value) };
    const target = { entity: device.entity, deviceId: device.deviceId, hass: device.hass };
    const bound = Object.assign(Object.create(GoveeDevice.prototype), target);
    const play = paint.mode === "scene" ? now.play || paint.playing : "";
    const colors = paint.mode === "segments" && paint.colors ? fitSegments(paint.colors, device.count, "#ffffff") : null;
    const bulbs = paint.mode === "bulbs" && paint.bulbs?.length ? paint.bulbs.map(cleanSegment) : null;
    return { device: bound, on: now.on, play, colors, bulbs, color };
  }
  async _stopLocating() {
    if (this._locating < 0) return;
    this._locating = -1;
    this._update();
    try {
      await this._run(async () => {
        const before = this._before;
        this._before = null;
        if (!before) return;
        const { device, on, play, colors, bulbs, color } = before;
        if (play) await device.start(play);
        else if (bulbs) await device.showBulbs(bulbs.map(shown));
        else if (colors) for (const write of planWrites(colors.map(shown), [])) await device.paint(write.segments, write.hex);
        else await device.turnOn(color || {});
        if (!on) await device.turnOff();
      });
    } catch (err) {
      this._locateError(`Your lights couldn't be put back: ${errorText(err)}`);
    }
  }

  // ── Drawing ──

  _update() {
    if (!this._hass || !this._config) return;
    this._device.update(this._hass, this._config);
    if (!this.shadowRoot.firstChild) this._build();
    const el = this._el;
    const data = this._formData();
    for (const form of this._forms) {
      form.hass = this._hass;
      if (JSON.stringify(form.data) !== JSON.stringify(data)) form.data = data;
    }
    this._picker.hass = this._hass;

    const url = imageUrl(this._hass, this._config);
    if (el.photo.getAttribute("src") !== (url || null)) {
      this._natural = 0;
      this._showError("");
      if (url) el.photo.src = url;
      else el.photo.removeAttribute("src");
    }
    el.photo.hidden = !url;
    el.photo.style.opacity = Math.max(0.5, imageOpacity(this._config));
    el.stage.style.aspectRatio = String(this._aspect);
    el.stage.classList.toggle("drawing", this._drawing);
    if (!el.upload.disabled) el.upload.textContent = url ? "Change photo" : "Upload photo";
    el.add.hidden = this._drawing;
    el.finish.hidden = !this._drawing;
    el["remove-point"].hidden = this._point < 0 || this._active < 0;
    el.share.hidden = this._runs.length < 1;
    el["share-bulbs"].hidden = this._runs.length < 1 || !this._device.bulbs;
    const active = this._runs[this._active];
    const unnumbered = active && !this._autoNumber && !parseSegments(active.segments, this._device.count).length;
    el.help.textContent = unnumbered
      ? "This line has no segments yet, so no lights are shown on it. Type their numbers below, such as 1-5."
      : this._drawing
      ? "Click along the roofline, starting where the first segment is. Drag a point to move it. Then choose Done drawing."
      : this._active >= 0
        ? "Drag the points to move them. Drag a small dot to add a bend. To delete a point, click it, then choose Remove point."
        : "Draw a line for each stretch of lights. A single point works too. The numbers on the photo are segments.";

    const locating = this._locating >= 0;
    el.locate.textContent = locating ? "Stop" : "Start";
    el.previous.hidden = el.next.hidden = !locating;
    el.locating.textContent = locating ? `Segment ${this._locating + 1} of ${this._device.count}` : "";
    this._drawStage();
    this._drawRuns();
    this._drawLamps();
  }

  _drawStage() {
    const { lines, marks, empty } = this._el;
    empty.hidden = Boolean(imageUrl(this._hass, this._config)) || this._runs.length > 0;
    const at = ([x, y]) => `left:${x}%;top:${y}%`;
    let svg = "";
    let html = "";
    this._runs.forEach((run, i) => {
      const points = validPoints(run);
      const active = i === this._active;
      const color = active ? "#ffb000" : "#ffffff";
      const path = points.map((p) => p.join(",")).join(" ");
      svg += `<polyline points="${path}" fill="none" stroke="#000" stroke-opacity=".6" stroke-width="6" vector-effect="non-scaling-stroke"/>`;
      svg += `<polyline points="${path}" fill="none" stroke="${color}" stroke-width="3" vector-effect="non-scaling-stroke"/>`;
      // One number for each segment, in the middle of it.
      const bySegment = new Map();
      for (const dot of dotsFor(run, this._device.count, this._aspect)) {
        if (!bySegment.has(dot.segment)) bySegment.set(dot.segment, []);
        bySegment.get(dot.segment).push(dot);
      }
      for (const [segment, dots] of bySegment) {
        const middle = dots[Math.floor(dots.length / 2)];
        html += `<span class="tag" style="${at([middle.x, middle.y])}">${segment + 1}</span>`;
      }
      if (active) {
        if (!this._drawing) {
          for (let p = 1; p < points.length; p++) {
            const half = [(points[p - 1][0] + points[p][0]) / 2, (points[p - 1][1] + points[p][1]) / 2];
            html += `<div class="handle middle" data-middle="${p - 1}" style="${at(half)}"></div>`;
          }
        }
        points.forEach((p, n) => {
          html += `<div class="handle${n === this._point ? " picked" : ""}" data-point="${n}" style="${at(p)}"></div>`;
        });
      } else if (points.length && !this._drawing) {
        html += `<div class="handle middle" data-start="${i}" title="Edit ${esc(run.name || `line ${i + 1}`)}" style="${at(points[0])}"></div>`;
      }
    });
    this._lamps.forEach((lamp, i) => {
      const spot = [clamp(Number(lamp.x) || 0, 0, 100), clamp(Number(lamp.y) || 0, 0, 100)];
      html += `<div class="handle lamp" data-lamp="${i}" title="${esc(this._nameOf(lamp))}" style="${at(spot)}"></div>`;
    });
    lines.innerHTML = svg;
    marks.innerHTML = html;
  }

  _nameOf(lamp) {
    return lamp.name || this._hass.states[lamp.entity]?.attributes.friendly_name || lamp.entity;
  }

  // Rebuilt only when lines come or go, so that typing isn't interrupted.
  _drawRuns() {
    const box = this._el.runs;
    const bulbs = this._device.bulbs;
    const key = `${this._runs.length}|${this._active}|${this._drawing}|${Boolean(bulbs)}`;
    if (key !== this._runsKey) {
      this._runsKey = key;
      box.innerHTML = this._runs
        .map(
          (run, i) => `
          <div class="item${i === this._active ? " active" : ""}">
            <div class="fields${bulbs ? " bulbs" : ""}">
              <label>Name<input type="text" data-run="${i}" data-field="name" maxlength="40"></label>
              <label>Segments<input type="text" data-run="${i}" data-field="segments" placeholder="1-5, 8"></label>
              ${bulbs ? `<label>Bulbs<input type="text" data-run="${i}" data-field="bulbs" placeholder="1-20"></label>` : ""}
              <label>Lights<input type="number" data-run="${i}" data-field="lights" min="1" max="${MAX_DOTS}"></label>
            </div>
            <div class="row">
              <button class="btn" data-run="${i}" data-act="edit" aria-pressed="${i === this._active}">Move points</button>
              <button class="btn" data-run="${i}" data-act="extend">Add points</button>
              <button class="btn" data-run="${i}" data-act="reverse">Reverse</button>
              ${bulbs ? `<button class="btn" data-run="${i}" data-act="reverse-bulbs">Reverse bulbs</button>` : ""}
              <button class="btn danger" data-run="${i}" data-act="delete">Delete</button>
            </div>
          </div>`
        )
        .join("");
    }
    const runs = bulbs ? this._bulbRuns : this._runs;
    for (const input of box.querySelectorAll("input")) {
      if (this.shadowRoot.activeElement === input) continue;
      const { run, field } = input.dataset;
      const value = runs[Number(run)]?.[field];
      input.value = Array.isArray(value) ? formatSegments(parseSegments(value)) : (value ?? "");
      if (field === "lights") {
        input.placeholder = parseSegments(this._runs[Number(run)]?.segments, this._device.count).length * DOTS_PER_SEGMENT;
      }
    }
  }
  _drawLamps() {
    const html = this._lamps
      .map((lamp, i) => `<div class="row"><span class="grow">${esc(this._nameOf(lamp))}</span><button class="btn danger" data-lamp="${i}">Remove</button></div>`)
      .join("");
    if (html !== this._lampsHtml) this._el.lamps.innerHTML = this._lampsHtml = html;
  }
}

// Home Assistant takes JPEG, PNG and GIF up to 10 MB. Phone photos are often
// bigger or in another format, and a dashboard doesn't need that much detail.
async function shrinkPhoto(file) {
  const allowed = ["image/jpeg", "image/png", "image/gif"].includes(file.type);
  if (file.size < 1500000 && allowed) return file;
  let bitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch (err) {
    if (allowed) return file; // let Home Assistant decide
    throw new Error("Your browser can't read that photo. Try a JPEG or PNG.");
  }
  const scale = Math.min(1, 2048 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close?.();
  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/jpeg", 0.88));
  if (!blob) throw new Error("Your browser couldn't resize that photo. Try a smaller one.");
  return new File([blob], `${file.name.replace(/\.[^.]*$/, "") || "house"}.jpg`, { type: "image/jpeg" });
}

// Home Assistant only loads its form component when something needs it. The
// edit dialog normally has by now; if not, a built-in card's editor loads it.
async function loadForm() {
  if (customElements.get("ha-form") || !window.loadCardHelpers) return;
  try {
    const helpers = await window.loadCardHelpers();
    const card = await helpers.createCardElement({ type: "button" });
    await card.constructor.getConfigElement?.();
  } catch (err) {
    // The form appears if Home Assistant loads it later. YAML always works.
  }
}

// ── Card picker ──────────────────────────────────────────────────────────

// Whole Govee lights, with the ones that have segments first.
function findGoveeLights(hass) {
  const govee = Object.values(hass?.entities || {}).filter((e) => e.platform === "govee" && e.entity_id.startsWith("light."));
  const isSegment = (e) => ["govee_segment", "govee_grouped_segment"].includes(e.translation_key);
  const segmented = new Set(govee.filter(isSegment).map((e) => e.device_id));
  return govee
    .filter((e) => !e.translation_key)
    .sort((a, b) => Number(segmented.has(b.device_id)) - Number(segmented.has(a.device_id)))
    .map((e) => e.entity_id);
}

if (!customElements.get(CARD)) customElements.define(CARD, SkylightGoveeOutdoorLightsCard);
if (!customElements.get(EDITOR)) customElements.define(EDITOR, SkylightGoveeOutdoorLightsEditor);

window.customCards = window.customCards || [];
if (!window.customCards.some((card) => card.type === CARD)) {
  window.customCards.push({
    type: CARD,
    name: "Skylight Govee outdoor lights",
    description: "Draw your Govee lights on a photo of your house, then paint segments, make patterns and play scenes.",
    preview: true,
    documentationURL: REPO,
    getEntitySuggestion: (hass, entity) =>
      findGoveeLights(hass).includes(entity) ? { config: { type: `custom:${CARD}`, entity } } : null,
  });
}
console.info(`${CARD} ${VERSION}`);
