# Datum

Datum previews G-code, material removal, and modeled collisions for 3-axis mills and 2-axis lathes in the browser. The editor accepts pasted code and local files. Simulation runs in a browser worker using the stock, tools, offsets, and workholding from Setup.

## Controller coverage

| Profile | Coverage exercised by the repository tests |
|---|---|
| Haas NGC mill | `G12/G13/G150` pocketing, `G70/G71/G72` bolt patterns, `G73/G83` peck drilling, `G74/G84` tapping, `G76/G77/G85/G86/G89` boring, `G81/G82` drilling. Setup exposes Settings 22, 27, 28, 52, and 130 where applicable. |
| Haas NGC lathe | `G70–G76` profile, groove, and thread cycles, `G90/G92/G94` box cycles, and main-spindle centerline `G81/G82/G83/G84/G85/G86/G89/G184` in fixed RPM. |
| Fanuc | System A lathe box, profile, groove, and thread cycle fixtures and ISO mill drill, bore, and tap fixtures. |
| Siemens | ISO and named tool parsing, arc syntax, and `CYCLE81/CYCLE83` examples. |
| Mazak | EIA/ISO parsing and coolant syntax checks. |
| LinuxCNC | Lathe diameter/radius and profile subroutine fixtures, O-block expansion, and ISO motion checks. |
| GRBL | Mill modal motion, `G53`, `G92/G92.1`, dwell, and unsupported-code diagnostics. |

These are software fixtures derived from manuals and analytical geometry. Controller software versions, machine settings, options, and physical machine traces determine the remaining conformance work.

- Haas manual-retract boring, broaching, radial or live-tool cycles, and secondary-spindle programs require additional machine models. Recognized unsupported forms stop verification at the source block.
- Haas lathe canned holemaking covers the main-spindle centerline. Tapping pecks and chip-clean RPM options are outside the current model.
- Haas mill `G77` shows the motion. The heightfield stock model freezes before the underside cut, including collision verification. Haas lathe `G73` covers inline P–Q contours without active nose compensation.
- The mill grid displays its physical cell spacing. The analytical 5 mm slot fixture holds an 8% volume tolerance at both grid resolutions on 100 × 100 mm stock. Feature sizes, contact positions, and discretization affect the result. Cycle time uses modeled rates and dwell rather than measured controller timing.

[Haas mill references](https://haascnc.com/service/service-content/guide-procedures/mill---g-codes.html) · [Haas lathe references](https://haascnc.com/service/service-content/guide-procedures/lathe---g-codes.html) · [GRBL interpreter](https://github.com/gnea/grbl/blob/master/grbl/gcode.c)

## Tools from comments

Add a tool comment such as `(T7 6 mm flat end mill, stickout 22 mm)`. Code prompts for missing geometry and pauses verification while a tool is unresolved. Completing the form writes the definition into the program comment. A conflict with the manual tool table requires a choice, and the comment can override the table for that program. Tools recognizes completed program definitions.

## Development and release

Use Node.js 24. Run `npm ci`, `npm test`, and `npm run dev`. GitHub Pages deployment builds with `VITE_BASE_PATH=/datum/` and runs the browser smoke test before uploading the site.

To run the Pages smoke test locally, build with that base, install Chromium with `npx playwright-core install chromium`, and run `npm run smoke`. Set `DATUM_SMOKE_CHROME` to the absolute path of a local Chrome executable to use that installation.
