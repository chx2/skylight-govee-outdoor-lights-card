// Tests for the parts of the card that don't need a browser: node --test
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import vm from "node:vm";

const source = readFileSync(new URL("../dist/skylight-govee-outdoor-lights-card.js", import.meta.url), "utf8");
const names = `parseSegments, formatSegments, spotsAlong, dotsFor, shareSegments, makePattern, planWrites, designYaml,
  reconcile, hsToRgb, rgbToHs, kelvinToHex, parseAspect, imageUrl, SETTLE_TIME, bulbRuns, bulbDotsFor,
  bulbFrames, bulbDesignYaml, isAtLeast`;
const context = { HTMLElement: class {}, customElements: { get: () => true }, window: {}, console: { info() {} } };
vm.runInNewContext(`${source}\nglobalThis.card = { ${names} };`, context);
const card = context.card;
// Values from the other context have different prototypes, so compare them as JSON.
const plain = (value) => JSON.parse(JSON.stringify(value));
const same = (actual, expected) => assert.deepEqual(plain(actual), plain(expected));

test("segments are read from text", () => {
  same(card.parseSegments("1-3, 8"), [0, 1, 2, 7]);
  same(card.parseSegments("3-1"), [2, 1, 0]);
  same(card.parseSegments("1-3, 2, x, -4, 0"), [0, 1, 2]);
  same(card.parseSegments("14-20", 15), [13, 14]);
  same(card.parseSegments([1, 2, "5-6"]), [0, 1, 4, 5]);
  same(card.parseSegments(undefined), []);
  same(card.parseSegments(4), [3]);
});

test("segments are written back as the same text", () => {
  for (const text of ["1-3, 8", "3-1", "5", "1, 3, 5", "9-7, 1-2", "4-6, 2-1"]) {
    const segments = card.parseSegments(text);
    same(card.parseSegments(card.formatSegments(segments)), segments);
  }
  assert.equal(card.formatSegments([0, 1, 2, 7]), "1-3, 8");
  assert.equal(card.formatSegments([]), "");
});

test("dots are evenly spaced on the photo, not in percentages", () => {
  same(card.spotsAlong([[0, 0], [100, 0]], 3, 1), [[0, 0], [50, 0], [100, 0]]);
  // On a photo twice as wide as it's tall, the first stretch is twice as long.
  same(card.spotsAlong([[0, 0], [100, 0], [100, 100]], 4, 2), [[0, 0], [50, 0], [100, 0], [100, 100]]);
  same(card.spotsAlong([[10, 20]], 5, 1), [[10, 20]]);
  same(card.spotsAlong([[10, 20], [10, 20]], 5, 1), [[10, 20]]);
  same(card.spotsAlong([], 5, 1), []);
});

test("every segment gets a dot, in order", () => {
  const run = { segments: "3-1", lights: 1, points: [[0, 0], [100, 0]] };
  same(card.dotsFor(run, 15, 1).map((d) => d.segment), [2, 1, 0]);
  assert.equal(card.dotsFor({ ...run, lights: undefined }, 15, 1).length, 9);
  same(card.dotsFor({ ...run, segments: "40" }, 15, 1), []);
  same(card.dotsFor({ segments: "1" }, 15, 1), []);
  assert.ok(card.dotsFor({ ...run, lights: 1e9 }, 15, 1).length <= 600);
});

test("segments are shared out by length, and all are used once", () => {
  const line = (length) => ({ points: [[0, 0], [length, 0]] });
  const share = (runs, count) => card.shareSegments(runs, count, 1).map((run) => run.segments);
  same(share([line(50), line(50)], 10), ["1-5", "6-10"]);
  same(share([line(90), line(1), line(1)], 5), ["1-3", "4", "5"]);
  same(share([line(10), { points: [[5, 5]] }], 4), ["1-4", ""]);
  same(share([line(10), line(10), line(10)], 2), ["1", "2", ""]);
});

test("patterns", () => {
  const [r, g, b] = ["#ff0000", "#00ff00", "#0000ff"];
  same(card.makePattern("repeat", [r, g], 5, 2), [r, r, g, g, r]);
  same(card.makePattern("blocks", [r, g, b], 6), [r, r, g, g, b, b]);
  same(card.makePattern("gradient", [r, b], 3), [r, "#800080", b]);
  same(card.makePattern("gradient", [r, b], 1), [r]);
  same(card.makePattern("random", [r, g], 3, 1, () => 0), [r, g, r]);
  same(card.makePattern("repeat", [], 3), []);
});

test("one request is planned for each color, and only for changes", () => {
  same(card.planWrites(["#a", "#b", "#a"], []), [
    { hex: "#a", segments: [0, 2] },
    { hex: "#b", segments: [1] },
  ]);
  same(card.planWrites(["#a", "#b"], ["#a", null]), [{ hex: "#b", segments: [1] }]);
  same(card.planWrites(["#a"], ["#a"]), []);
});

test("designs can be used in an automation", () => {
  const segments = [{ c: "#ff0000", b: 50 }, { c: "#ff0000", b: 50 }, { c: "#00ff00", b: 0 }];
  const yaml = card.designYaml("light.roof", "abc", segments);
  assert.match(yaml, /entity_id: light\.roof/);
  assert.match(yaml, /segments: \[0, 1\]\n {4}rgb_color: \[128, 0, 0\]/);
  assert.match(yaml, /segments: \[2\]\n {4}rgb_color: \[0, 0, 0\]/);
});

test("colors", () => {
  same(card.hsToRgb(0, 1), [255, 0, 0]);
  same(card.hsToRgb(240, 1), [0, 0, 255]);
  same(card.rgbToHs([0, 255, 0]), [120, 1]);
  same(card.rgbToHs([255, 255, 255]), [0, 0]);
  const blue = (kelvin) => parseInt(card.kelvinToHex(kelvin).slice(5), 16);
  assert.ok(blue(2000) < blue(4000) && blue(4000) < blue(6500));
});

test("photo settings", () => {
  assert.equal(card.parseAspect("16:9"), 16 / 9);
  assert.equal(card.parseAspect(1.5), 1.5);
  assert.equal(card.parseAspect("nope"), 0);
  assert.equal(card.imageUrl(null, { image: "/local/house.jpg" }), "/local/house.jpg");
  assert.equal(card.imageUrl(null, { background_image: { url: "/api/x" } }), "/api/x");
  assert.equal(card.imageUrl(null, { image: "javascript:alert(1)" }), "");
  assert.equal(card.imageUrl(null, {}), "");
});

// ── Painting single bulbs ──

// These are the commands that worked on a real H705E with 60 bulbs.
const SIX_MARKERS =
  "A3 00 01 0D 02 01 CB 00 03 03 00 00 01 FF FF 00 80 14 14 E6, A3 01 01 00 14 3C FF 00 00 00 FF 00 00 00 FF FF FF FF 00 8B, " +
  "A3 02 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 A1, A3 03 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 A0, " +
  "A3 04 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 A7, A3 05 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 A6, " +
  "A3 06 00 00 00 00 00 00 FF FF 00 00 00 00 00 00 00 00 00 A5, A3 07 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 A4, " +
  "A3 08 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 AB, A3 09 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 AA, " +
  "A3 0A 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 A9, A3 0B 00 00 00 00 00 00 00 00 00 00 00 FF 00 FF 00 00 80 28, " +
  "A3 FF 00 00 80 00 00 00 00 00 00 00 00 00 00 00 00 00 00 DC, 33 05 04 25 84 00 00 00 00 00 00 00 00 00 00 00 00 00 00 93";
const EVERY_BULB =
  "A3 00 01 0D 02 01 CB 00 03 03 00 00 01 FF FF 00 80 14 14 E6, A3 01 01 00 14 3C FF FF FF FF 00 00 FF 00 00 FF 00 00 FF 74, " +
  "A3 02 00 00 FF 00 00 FF 00 00 FF 00 00 FF 00 00 FF 00 00 5E, A3 03 FF FF FF FF FF 00 FF FF 00 FF FF 00 FF FF 00 FF FF 5F, " +
  "A3 04 00 FF FF 00 FF FF 00 FF FF 00 FF FF 00 FF FF FF 00 58, A3 05 FF 00 00 FF 00 00 FF 00 00 FF 00 00 FF 00 00 FF 00 A6, " +
  "A3 06 00 FF 00 00 FF 00 00 FF 00 FF FF FF 00 FF FF 00 FF 5A, A3 07 FF 00 FF FF 00 FF FF 00 FF FF 00 FF FF 00 FF FF 00 5B, " +
  "A3 08 FF FF 00 FF FF FF FF FF 00 00 FF 00 00 FF 00 00 FF AB, A3 09 00 00 FF 00 00 FF 00 00 FF 00 00 FF 00 00 FF 00 00 55, " +
  "A3 0A FF FF FF FF FF 00 FF FF 00 FF FF 00 FF FF 00 FF FF 56, A3 0B 00 FF FF 00 FF FF 00 FF FF 00 FF FF 00 FF 00 00 80 D7, " +
  "A3 FF 00 00 80 00 00 00 00 00 00 00 00 00 00 00 00 00 00 DC, 33 05 04 25 84 00 00 00 00 00 00 00 00 00 00 00 00 00 00 93";
const STILL_RGB =
  "A3 00 01 03 02 01 20 00 03 03 00 00 01 FF FF 00 80 14 14 03, A3 01 01 00 14 03 FF 00 00 00 FF 00 00 00 FF 00 00 80 00 CB, " +
  "A3 FF 00 80 00 00 00 00 00 00 00 00 00 00 00 00 00 00 00 DC, 33 05 04 25 84 00 00 00 00 00 00 00 00 00 00 00 00 00 00 93";

const markers = () => {
  const colors = Array(60).fill("#000000");
  colors.splice(0, 4, "#ff0000", "#00ff00", "#0000ff", "#ffffff");
  colors[29] = "#ffff00";
  colors[59] = "#ff00ff";
  return colors;
};

test("bulb designs make the commands that worked on real lights", () => {
  assert.equal(card.bulbFrames(["#ff0000", "#00ff00", "#0000ff"]), STILL_RGB);
  assert.equal(card.bulbFrames(markers()), SIX_MARKERS);
  const sets = ["#ff0000", "#ffff00", "#00ff00", "#00ffff", "#0000ff", "#ff00ff"];
  assert.equal(card.bulbFrames(sets.flatMap((color) => ["#ffffff", ...Array(9).fill(color)])), EVERY_BULB);
});

test("every size of bulb design makes complete frames", () => {
  for (let count = 1; count <= 77; count++) {
    const frames = card.bulbFrames(Array(count).fill("#123456")).split(", ").map((f) => f.split(" ").map((b) => parseInt(b, 16)));
    for (const frame of frames) {
      assert.equal(frame.length, 20);
      assert.equal(frame.reduce((sum, byte) => sum ^ byte, 0), 0);
    }
    const data = frames.slice(0, -1);
    assert.equal(data[0][3], data.length);
    assert.equal(data.at(-1)[1], 0xff);
    const stream = data.flatMap((frame) => frame.slice(2, 19));
    assert.equal(stream[4], 23 + 3 * count); // the block's length
    assert.equal(stream[20], count);
    same(stream.slice(21 + 3 * count, 28 + 3 * count), [0, 0, 0x80, 0, 0, 0x80, 0]);
  }
});

test("bulb designs that can't be sent are refused", () => {
  assert.throws(() => card.bulbFrames([]), /from 1 to 77/);
  assert.throws(() => card.bulbFrames(Array(78).fill("#ffffff")), /from 1 to 77/);
  assert.throws(() => card.bulbFrames(["#ffffff", "red"]), /color/);
});

test("bulb designs can be used in an automation, dimmed", () => {
  const yaml = card.bulbDesignYaml("light.roof", "abc", [{ c: "#ff0000", b: 50 }]);
  assert.match(yaml, /action: govee\.send_raw_ptreal\n {2}data:\n {4}device_id: abc\n {4}frame: "A3 /);
  assert.match(yaml, /entity_id: light\.roof/);
  assert.ok(yaml.includes(card.bulbFrames(["#800000"])));
});

test("bulbs follow the segments when there are four on each", () => {
  const bulbs = (runs, segments, count) => card.bulbRuns(runs, segments, count, 1).map((run) => run.bulbs);
  same(bulbs([{ segments: "1-9" }, { segments: "15-10" }], 15, 60), ["1-36", "60-37"]);
  same(bulbs([{ segments: "3" }, { segments: "1, 5" }, {}], 15, 60), ["9-12", "1-4, 17-20", ""]);
});

test("otherwise bulbs are shared out by length, unless they've been numbered", () => {
  const line = { segments: "1-5", points: [[0, 0], [50, 0]] };
  same(card.bulbRuns([line, line], 27, 60, 1), [{ ...line, bulbs: "1-30" }, { ...line, bulbs: "31-60" }]);
  const numbered = [{ ...line, bulbs: "60-58" }, line];
  same(card.bulbRuns(numbered, 15, 60, 1), numbered);
});

test("every bulb gets one dot, in order", () => {
  const run = { segments: "1", lights: 50, bulbs: "60-58, 70", points: [[0, 0], [100, 0]] };
  same(card.bulbDotsFor(run, 60, 1).map((d) => [d.x, d.segment]), [[0, 59], [50, 58], [100, 57]]);
  same(card.bulbDotsFor({ ...run, bulbs: undefined }, 60, 1), []);
});

test("integration versions are compared as numbers", () => {
  for (const version of ["2026.11.1", "2026.11.10", "2026.12.0", "2027.1.0", "2026.11.1b2"]) {
    assert.equal(card.isAtLeast(version, "2026.11.1"), true, version);
  }
  for (const version of ["2026.11.0", "2026.9.20", "2026.11", "", "nope", undefined]) {
    assert.equal(card.isAtLeast(version, "2026.11.1"), false, String(version));
  }
});

// ── Noticing changes made outside the card ──

const now = (changes = {}) => ({
  on: true,
  rgb: "#ffffff",
  color: "rgb:#ffffff",
  play: "",
  segments: { 0: "on|#ff0000|100", 1: "on|#ffffff|100" },
  changedAt: 1e12,
  byUser: false,
  ...changes,
});
const painted = (changes = {}) => ({
  mode: "segments",
  colors: [{ c: "#0000ff", b: 100 }, { c: "#00ff00", b: 100 }],
  at: 0,
  seen: now(),
  ...changes,
});

test("the first time, colors come from the segment entities", () => {
  const result = card.reconcile({ mode: "solid", colors: null, seen: null }, now(), 2);
  assert.equal(result.mode, "segments");
  same(result.colors, [{ c: "#ff0000", b: 100 }, { c: "#ffffff", b: 100 }]);
});

test("untouched segment entities don't count as painted", () => {
  const segments = { 0: "on|#ffffff|100", 1: "on|#ffffff|100" };
  assert.equal(card.reconcile({ mode: "solid", seen: null }, now({ segments }), 2).mode, "solid");
});

test("painted colors stay when no entity has changed, even after a restart", () => {
  const result = card.reconcile(painted(), now({ changedAt: 2e12 }), 2);
  assert.equal(result.mode, "segments");
  same(result.colors, painted().colors);
});

test("only the segment entity that changed replaces a painted color", () => {
  const result = card.reconcile(painted(), now({ segments: { 0: "on|#ff0000|100", 1: "off|#ffffff|100" } }), 2);
  same(result.colors, [{ c: "#0000ff", b: 100 }, { c: "#ffffff", b: 0 }]);
});

test("a segment changed over one color keeps that color elsewhere", () => {
  const segments = { 0: "on|#ff0000|100", 1: "on|#123456|100" };
  const result = card.reconcile(painted({ mode: "solid" }), now({ segments, rgb: "#ffaa00" }), 2);
  same(result.colors, [{ c: "#ffaa00", b: 100 }, { c: "#123456", b: 100 }]);
});

test("unavailable entities aren't changes, now or when they come back", () => {
  const away = card.reconcile(painted(), now({ segments: {} }), 2);
  assert.equal(away.mode, "segments");
  same(card.reconcile(away, now(), 2).colors, painted().colors);
});

test("scenes start and stop", () => {
  const playing = card.reconcile(painted(), now({ play: "select.scene|Aurora" }), 2);
  assert.equal(playing.mode, "scene");
  assert.equal(playing.playing, "select.scene|Aurora");
  same(playing.colors, painted().colors);
  assert.equal(card.reconcile(playing, now(), 2).mode, "solid");
});

test("painting over a scene isn't undone by the scene's old name", () => {
  const over = painted({ seen: now({ play: "select.scene|Aurora" }) });
  assert.equal(card.reconcile(over, now({ play: "select.scene|Aurora" }), 2).mode, "segments");
  assert.equal(card.reconcile(over, now(), 2).mode, "segments");
});

test("a new main color replaces painted colors, but Govee's late reports don't", () => {
  const at = 1e12;
  const red = { rgb: "#ff0000", color: "rgb:#ff0000" };
  const mode = (changes) => card.reconcile(painted({ at }), now({ ...red, ...changes }), 2).mode;
  assert.equal(mode({ changedAt: at + 5000 }), "segments");
  assert.equal(mode({ changedAt: at + 5000, byUser: true }), "solid");
  assert.equal(mode({ changedAt: at + card.SETTLE_TIME + 1 }), "solid");
  const black = { rgb: "#000000", color: "rgb:#000000" };
  assert.equal(mode({ changedAt: at + card.SETTLE_TIME + 1, ...black }), "segments");
});

test("nothing is learned while the light is off", () => {
  const before = painted();
  assert.equal(card.reconcile(before, now({ on: false, play: "", color: "", rgb: "" }), 2), before);
});

test("a bulb design stays until something else is shown", () => {
  const at = 1e12;
  const bulbs = [{ c: "#ff0000", b: 100 }];
  const shown = (changes) => card.reconcile(painted({ mode: "bulbs", bulbs, at }), now(changes), 2);
  assert.equal(shown({}).mode, "bulbs");
  same(shown({}).bulbs, bulbs);
  const red = { rgb: "#ff0000", color: "rgb:#ff0000" };
  assert.equal(shown({ ...red, changedAt: at + 5000 }).mode, "bulbs");
  assert.equal(shown({ ...red, changedAt: at + 5000, byUser: true }).mode, "solid");
  assert.equal(shown({ play: "select.scene|Aurora" }).mode, "scene");
  const changed = shown({ segments: { 0: "on|#123456|100", 1: "on|#ffffff|100" } });
  assert.equal(changed.mode, "segments");
  same(changed.bulbs, bulbs); // still there to show again
});
