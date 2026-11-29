# Skylight Govee Outdoor Lights Card for Home Assistant

Bring your Govee outdoor lights into your Home Assistant dashboard: upload a photo of your house, draw your lights on it, then tap them to paint segments, make patterns, and play Govee scenes. You don't need any light groups.

> [!NOTE]
> **Built with AI.** This card was designed, written and tested with the help of an AI coding assistant (Claude, by Anthropic), working under human direction. Please [open an issue](https://github.com/chx2/skylight-govee-outdoor-lights-card/issues) if something doesn't behave the way this guide says.

> [!IMPORTANT]
> This card needs the [Govee Cloud integration](https://github.com/lasswellt/govee-homeassistant), and can only do what that integration supports. It isn't affiliated with or endorsed by Govee. It's a companion to [Skylight for Home Assistant](https://github.com/chx2/skylight-ha), but works without it and doesn't need a Skylight frame.

<p>
  <img src="docs/images/card.png" width="49%" alt="The card: a house with red, green and white lights along its roofline, with color controls below">
  <img src="docs/images/editor.png" width="49%" alt="The editor: numbered segments on lines drawn along the same house's roofline">
</p>

*The card and its editor, on the test page with a drawn house.*

## Contents

- [Requirements](#requirements)
- [Install](#install)
- [Set up](#set-up)
- [Quick start](#quick-start)
- [Using it](#using-it): [choosing lights](#choosing-lights) · [color](#color) · [patterns](#patterns) · [scenes](#scenes) · [saved designs](#saved-designs) · [single bulbs](#single-bulbs-experimental) · [more controls](#more-controls)
- [Example dashboard](#example-dashboard)
- [Automation ideas](#automation-ideas)
- [Reference](#reference): [settings](#settings) · [segments](#segments) · [actions and entities](#actions-and-entities)
- [Troubleshooting and FAQ](#troubleshooting-and-faq)
- [Known limits](#known-limits)
- [Development](#development)
- [Credits and license](#credits-and-license)

## Requirements

- Home Assistant **2026.11** or newer.
- The [Govee Cloud integration](https://github.com/lasswellt/govee-homeassistant), with your lights already set up.
- A Govee light with segments that the integration can control (often sold as RGBIC).

## Install

### Marketplace (recommended)

1. **Settings → Marketplace → Add from link**, paste `https://github.com/chx2/skylight-govee-outdoor-lights-card` and choose **Dashboard**.
2. Open **Skylight Govee outdoor lights card** and select **Download**.
3. Reload your browser.

### Manual

1. Copy `dist/skylight-govee-outdoor-lights-card.js` from this repository into your Home Assistant `config/www/` folder. If you had to create the `www` folder, restart Home Assistant.
2. **Settings → Dashboards → ⋮ → Resources → Add resource.** Enter `/local/skylight-govee-outdoor-lights-card.js?v=0.1.0` and choose **JavaScript module**. If you don't see **Resources**, turn on advanced mode in your profile.
3. Reload your browser.

When you update the file, change the number after `v=` too, so browsers load the new one.

### Switching from spatial-light-color-card

Keep your old card until this one works on your house. To reuse its YAML:

1. Change `type` to `custom:skylight-govee-outdoor-lights-card`, and `default_entity` to `entity`.
2. Keep `background_image`, `color_presets`, `aspect_ratio` and `light_size` as they are. With the same `aspect_ratio`, your other lights stay in place.
3. Move each non-Govee light's entity and position into [`lights`](#settings).
4. Remove the old `entities` and `positions`, then draw lines in place of your Govee groups.

This card doesn't need your light groups. Before deleting them, check that nothing else uses them.

## Set up

1. Edit your dashboard, select **Add card**, open the **By card** tab and search for "Govee outdoor".
2. Choose your **Govee light**. Pick the light itself, not a segment, group or helper.
3. Check **Number of segments**. If the integration has segment entities for your light, the card finds the number from them. If not, it uses 15, so enter your light's real number.
4. If you want a particular **Photo shape**, such as `16:9`, set it before you draw. Changing it later moves your lines.

## Quick start

1. **Add your photo.** In the card's editor, select **Upload photo**. Large photos are made smaller first.
2. **Draw your lights.** Select **Add line** and click along the roofline, starting from the end where the lowest-numbered segment is. Then select **Done drawing**. Add another line for each separate stretch, such as the garage. Drag a point to move it, or a small dot to add a bend.
3. **Check the numbers.** Lines are numbered by length until you change the numbers yourself. Under **Find a segment**, select **Start** and step through the segments on your house. If one lights up somewhere else, change that line's [**Segments**](#segments). Select **Stop**, and your lights go back to how they were.
4. **Match the bulbs.** Set **Lights** to the number of bulbs on each line. This only changes the picture: each segment can cover several bulbs, and they change together. On an H705E, you can also try [painting single bulbs](#single-bulbs-experimental).
5. **Add other lights**, such as a porch light, and drag them into place.
6. Save the card, then try it out: tap some lights on the photo and choose a color.

Find a segment sends Govee at least 2 requests when it starts and 2 more each time you move to another segment. Putting painted segments back takes one request per color.

## Using it

### Choosing lights

- **Tap** lights on the photo, or **drag** across several. You can also use the numbered buttons, or the names of your lines and other lights.
- **Tap an empty part of the photo** to clear the selection.
- **With nothing selected**, changes apply to the whole Govee string. Other lights only change when you select them.

### Color

The color wheel, presets, brightness, white temperature and power button apply to the lights you've selected.

- **Segment brightness** works by dimming the segment's color. Whole-string brightness is separate and applies on top.
- **White on some segments** is a close color match, because segments can only be set to a color.
- **Undo** takes back your last segment changes. **Bring back my colors** returns to your painted colors after a scene or a single color.

### Patterns

Choose a palette or pick your own colors, choose a pattern, then select **Apply pattern**. To change only part of the string, select two or more segments first.

| Pattern | What it does |
|---|---|
| **Repeat** | Repeats the colors in order. You can choose how many segments each one covers. |
| **Blocks** | Divides the segments into one block per color. |
| **Gradient** | Blends from one color to the next. |
| **Random** | Mixes the colors. With two or more different colors, neighbors don't match. |

**Move**, **Reverse** and **Mirror** rearrange the colors already on the lights.

### Scenes

Search and play your Govee scenes, DIY scenes, snapshots and music modes. You'll only see the types the integration has for your light. **Stop** ends what's playing.

While something plays, the lights on the picture twinkle in white. Govee doesn't share a scene's colors, so the card can't show them.

### Saved designs

Name your current colors and save them, then select **Use** to bring them back. Saving with a name you've already used replaces that design. Select **Automation** to get a design's [actions for an automation](#automation-ideas).

### Single bulbs (experimental)

On an **H705E** (Permanent Outdoor Lights 2), you can give each bulb its own color. This is off by default, and segments still work as before.

> [!WARNING]
> This uses an undocumented Govee feature through the integration's debugging action, `govee.send_raw_ptreal`. A Govee update could break it, and a command the lights don't expect can leave them in an unexpected mode. If that happens, choose a color or play a scene. If that doesn't help, turn the lights' power off and on.

You need:

- An H705E with up to 77 bulbs. Longer strings aren't supported.
- Version **2026.11.1** or newer of the Govee integration, with either a working local (LAN) connection to the lights or your Govee account signed in.
- A Home Assistant **administrator** account. Home Assistant doesn't let other users run this action.

To set it up:

1. Edit the card and set **Number of bulbs** to the number on your house. Count them, because the number of segments doesn't tell you.
2. Check each line's **Bulbs**, such as `1-36`, or `60-37` if the line was drawn from the other end. Bulb 1 is the one nearest the controller. If you have four times as many bulbs as segments, the card works these out from your segments. Otherwise, it shares them out by line length. **Reverse bulbs** switches a line's direction without changing its segments.

To use it:

1. Select **Bulbs** under the photo, then choose bulbs and colors, or apply a pattern. Nothing is sent yet: the photo says **Preview** until your changes are on the lights. With nothing selected, colors and patterns change every bulb.
2. Select **Apply to lights**. This sends every bulb at once, and turns the lights on if they're off.

**Undo** only changes the preview, so apply again afterward. Changes you haven't applied or saved are lost when you reload the page. Whole-string brightness and power still change the lights right away. If the lights stop showing your design, select **Apply again**.

Bulb designs are saved separately from segment designs, and **Automation** works for them too. Painting a segment replaces the whole bulb design. **Bulbs** still has it, so you can apply it again.

### More controls

**More** has the integration's other controls for your light, such as DreamView, music sensitivity and **Refresh scenes**. What you see depends on your model. If your house doesn't match the picture, select **Send my colors again**.

## Example dashboard

A full view, ready to paste: edit dashboard → ⋮ → **Raw configuration editor**, and add it under `views:`. Replace the entities, photo address and points with your own, or set those in the card's editor afterward.

```yaml
- title: Outside
  path: outside
  type: sections
  sections:
    - title: House
      cards:
        - type: custom:skylight-govee-outdoor-lights-card
          entity: light.outdoor_lights
          image: /local/house.jpg
          aspect_ratio: "16:9"
          runs:
            - name: Upper roof
              segments: 1-9
              lights: 27
              points: [[23, 20], [53, 3], [75, 15]]
            - name: Garage
              segments: 15-10
              points: [[41, 51], [84, 51]]
          lights:
            - entity: light.garage_left
              name: Garage left
              x: 42
              y: 63
    - title: Automations
      cards:
        - type: tile
          entity: automation.holiday_lights
```

## Automation ideas

Replace the entities in these examples with your own.

**Show a saved design at sunset:** In **Saved**, select **Automation** next to your design, and use its actions in place of the ones below. They already include your device's ID.

```yaml
alias: Holiday lights on
triggers:
  - trigger: sun
    event: sunset
actions:
  - action: light.turn_on
    target:
      entity_id: light.outdoor_lights
  - action: govee.set_segment_color
    data:
      device_id: YOUR_DEVICE_ID
      segments: [0, 2, 4, 6, 8, 10, 12, 14]
      rgb_color: [255, 0, 0]
  - action: govee.set_segment_color
    data:
      device_id: YOUR_DEVICE_ID
      segments: [1, 3, 5, 7, 9, 11, 13]
      rgb_color: [0, 160, 0]
```

**Turn the lights off at sunrise:**

```yaml
alias: Outdoor lights off
triggers:
  - trigger: sun
    event: sunrise
actions:
  - action: light.turn_off
    target:
      entity_id: light.outdoor_lights
```

**Play a Govee scene on Friday nights.** Use a scene name from your own list:

```yaml
alias: Friday lights
triggers:
  - trigger: time
    at: "20:00:00"
conditions:
  - condition: time
    weekday: fri
actions:
  - action: select.select_option
    target:
      entity_id: select.outdoor_lights_scene
    data:
      option: Aurora
```

## Reference

### Settings

The visual editor has all of these except `color_presets`, `device_id` and the `name` of an other light. Settings the editor doesn't have are kept when you use it.

| Setting | Default | What it does |
|---|---|---|
| `entity` | Required | The Govee light. |
| `segments` | Found automatically, or 15 | Number of segments. |
| `bulbs` | Off | Number of bulbs, from 1 to 77, to [paint single bulbs](#single-bulbs-experimental) on an H705E. |
| `title` | None | Title above the photo. |
| `image` | None | The photo's address. |
| `image_opacity` | `0.6` | Photo brightness, from 0.05 to 1. |
| `aspect_ratio` | The photo's shape | Such as `16:9`. Parts of the photo may be cropped. |
| `light_size` | `10` | Size of each light, from 4 to 40. |
| `color_presets` | 8 colors | Six-digit hex colors, such as `"#ff0000"`. |
| `runs` | None | Your lines. Each has `name`, `segments`, `lights` and `points`, and `bulbs` to number its bulbs. |
| `lights` | None | Other lights. Each has `entity`, `x`, `y` and, if you like, `name`. |
| `device_id` | Found automatically | The Home Assistant device to send segment colors to. |

`points`, `x` and `y` are percentages from the left and top of the photo.

### Segments

The card counts segments from 1, like the names of the integration's segment entities. A line's `segments` can be:

| Value | Meaning |
|---|---|
| `1-5` | Segments 1 to 5. |
| `5-1` | The same segments, when the line was drawn from the other end. **Reverse** switches between the two. |
| `1-3, 8` | Segments 1 to 3, then 8. |

`govee.set_segment_color` counts from 0, so segment 1 is `0` there. **Automation** converts the numbers for you.

A line's `bulbs` are written the same way, with bulb 1 nearest the controller. If you number one line, number them all, because the card then stops working them out.

### Actions and entities

The card doesn't add any actions or entities. It uses these:

| Used for | Action or entity |
|---|---|
| Painting segments | `govee.set_segment_color`, once for each color |
| Painting single bulbs | `govee.send_raw_ptreal`, once each time you apply |
| The whole string and other lights | `light.turn_on`, `light.turn_off` |
| Scenes, DIY scenes, snapshots and music modes | The light's `select` entities. If there's no scene list, the light's effects are used. |
| Finding segments, and noticing changes made elsewhere | The light's segment entities, if it has them |
| The **More** tab | The light's other `switch`, `select`, `number`, `button` and `light` entities. Hidden and diagnostic entities are left out. |

## Troubleshooting and FAQ

**"Choose the Govee light itself, not a group or helper."** Edit the card and choose the light that belongs to your Govee device.

**An error says some segments can't be set or are out of range.** Your light has fewer segments than the card is using. Lower **Number of segments**.

**A line shows no lights.** Edit the card and enter the numbers of the [segments](#segments) on that line.

**The house doesn't match the picture.** Select **More → Send my colors again**. If the wrong part of the house changes, use **Find a segment** to check the numbers.

**I painted in the Govee app, or an automation used a design, and the picture didn't change.** The card can't see either of these. See [Known limits](#known-limits).

**I can't choose Bulbs.** The reason is shown next to the button. See [what you need](#single-bulbs-experimental).

**I applied a bulb design, but the lights didn't change.** The card can't see what the lights are showing, only whether the integration reported an error. Select **Apply again**. If that doesn't help, check that the integration has a working LAN connection to your lights or that your Govee account is signed in.

**There are no scenes.** In the Govee integration, select **Configure** and turn on the scene selectors. Then select **More → Refresh scenes**.

**I got a rate limit error.** Wait a minute, then select **Try again**. If you've used the day's requests, wait until they reset. The integration's status checks use the same limit, so a longer polling interval leaves more for painting.

**My photo won't upload.** Try a JPEG or PNG. Some browsers can't read other types, such as HEIC.

**The card doesn't appear in the card picker.** Look in the **By card** tab, or pick your Govee light under **By entity**. If it's not there, see the next answer.

**"Custom element doesn't exist", or the card is out of date after an update.** Your browser may still have the old page. Close every Home Assistant tab, open a new one and press Ctrl+F5. After a manual update, also check that you changed the number after `v=`. In the Companion app, clear the frontend cache, then close and reopen the app.

**Reporting a problem.** Open an [issue](https://github.com/chx2/skylight-govee-outdoor-lights-card/issues) with your light's model, your Home Assistant and Govee integration versions, the card's YAML, and any error shown. Remove anything private first, such as photo addresses and user IDs.

## Known limits

- **This version of the card hasn't been confirmed on real Govee lights yet.** It's been tested with automated tests and a simulated Home Assistant.
- **Single bulbs are experimental and only for the H705E.** On other models, segments are the smallest part the card can paint, and one can cover several bulbs. The commands were tried by hand on one real H705E with 60 bulbs, and the automated tests check that the card makes the same ones. Other numbers of bulbs, dimming a bulb design, and whether one survives losing power haven't been tested on real lights.
- **You can't create animations.** The integration can't create or edit Govee's DIY effects, or change a scene's speed or colors. Make DIY effects in the Govee app, select **More → Refresh scenes**, then play them from **Scenes**. The card doesn't animate the lights itself, because that would quickly use up your Govee requests.
- **Govee limits requests** to 100 a minute and 10,000 a day, and the integration's status checks count toward that. Painting uses one request per color, however many segments share it. Three colors use 3 requests, but a gradient over 15 segments can use 15. Changes made in quick succession are combined.
- **Govee doesn't report segment colors**, so the card remembers what it painted. It notices changes made in Home Assistant through segment entities, scenes or the main light. It can't see segments painted in the Govee app or set by other uses of `govee.set_segment_color`, including automations. The same goes for bulb designs sent with `govee.send_raw_ptreal`.
- **After painting or applying a bulb design, some main light color changes are ignored for 90 seconds**, unless a Home Assistant user made them. Govee's own reports can change that color.
- **Painted colors and saved designs belong to your Home Assistant user.** They're on all of your devices, but other people don't see them. Photos and lines are part of the dashboard.
- **Anyone with an uploaded photo's address can open it** if they can reach your Home Assistant, even without signing in. Home Assistant serves all uploaded images this way, with long random addresses.

## Development

The card is one JavaScript file, `dist/skylight-govee-outdoor-lights-card.js`, with no build step or dependencies. CI checks that it parses, then runs the unit tests and HACS validation, on pull requests and every push to `main`.

- **Unit tests:** run `node --test`.
- **Card test page:** run `python -m http.server 8766 --bind 127.0.0.1` in this folder, then open <http://localhost:8766/tests/harness.html>. It has the card, its editor and a fake Home Assistant, and the notes in its script list the options. Try changes at phone width and in dark mode too. Test the card picker and Home Assistant's own form fields in Home Assistant itself.

Versions follow [Semantic Versioning](https://semver.org/). [CHANGELOG.md](CHANGELOG.md) lists what changed in each one. For a new version, update the changelog, `VERSION` in the card, and the `v=` number in [Manual](#manual).

## Credits and license

MIT licensed; see [LICENSE](LICENSE). The [Govee Cloud integration](https://github.com/lasswellt/govee-homeassistant), by lasswellt and its contributors, controls the lights. Placing lights on a photo was inspired by spatial-light-color-card. The Govee and Skylight names belong to their owners, and are only used to identify their products and the companion integration.

Developed with the help of an AI coding assistant (Claude, by Anthropic). See the note at the top.
