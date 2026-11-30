# Travian Off Planner

A local web page for planning attacks on a Travian (T3.5) server. You give it the server map (`map.json`), and it shows:

- **Reach:** which villages can reach a village, or which villages a village can reach, with the units you pick.
- **Offense:** a coordinated attack plan. You choose who hits which real or fake target, and it works out when each village has to send so everything lands at time **T**.
- **Defense check:** for each real target in a plan, which villages could still get defenders there in time.

Everything runs in the browser. The small Python server only serves the files and saves plans to `./plans/`. Nothing leaves your machine.

## Quick start

```bash
python3 server.py          # then open http://localhost:8000
python3 server.py 8080     # use another port
```

Needs Python 3.8+ and nothing else. The server only listens on `127.0.0.1`.

> You can also open the page with `python3 -m http.server`. The planner works, but plans can only be saved in the browser or exported by hand, and the plan list is read-only.

## Files

| File | What it is |
|---|---|
| `index.html`, `style.css` | The page |
| `app.js` | Map, unit selection, travel-time maths, Reach tab, server-time helpers |
| `offense.js` | Offense tab: plans, auto-assign, send list, Discord/CSV export, defense check, saving |
| `server.py` | Local server and the plans API |
| `map.json` | Map export (villages, players, alliances) |
| `troops.json` | Base unit speeds (fields/hour on a 1x server), with `type` = `off` or `deff` per unit |
| `server.json` | Server settings: `speed` (troop speed factor) and `timezone` |
| `plans/` | Saved plans (git-ignored) |

### `server.json`

```json
{ "speed": 3, "timezone": "GMT+2" }
```

- `speed`: the server's troop speed multiplier.
- `timezone`: the **server time** zone, a fixed UTC offset such as `GMT+2`, `UTC-5` or `GMT+5:30`. All times on the page are shown and typed in server time, whatever your computer's own time zone is. The clock in the header shows the current server time.

All times use the 24-hour clock. Date/time fields take `DD.MM.YYYY HH:MM:SS`. The fields also accept `DD.MM HH:MM` (this year), `YYYY-MM-DD HH:MM:SS`, or just `HH:MM:SS` (today). Seconds are optional. An invalid entry gets a red outline and the previous value stays in use.

### `map.json`

The `villages` list holds one row per village:

```
[cell_id, x, y, tribe, player_id, alliance_id, population, capital_flag, name]
```

- `cell_id = (x mod 300) * 300 + (y mod 300) + 1`
- `tribe`: 1 Romans, 2 Teutons, 3 Gauls, 5 Natars
- `capital_flag`: 1 = capital

The `viewer` block identifies you, together with your confederations and wars. It is used to colour the map.

## How travel time is calculated

- **Distance** is measured on a 300 × 300 map that wraps around at the edges, so the shortest way may cross an edge.
- **Speed** is the unit's base speed × server speed. A group moves at the speed of its **slowest** selected unit.
- **Tournament Square** (T3.5): +10% speed per level, but only for the distance beyond the first 30 fields.
- The resulting time is **rounded down** to whole seconds.

Example: Clubswinger (base 7 fields/h), 9 fields, 3x server → 9 / 21 h = **0:25:42**.

## Reach tab

1. Click a village on the map, or search for one by name, player or coordinates. Middle-click a village on either tab to open its page on the game server in a background tab.
2. Pick a mode:
   - **Who can reach it**: villages that can get there.
   - **What it can reach**: villages it can get to.
3. Pick the units in the unit dropdown. They can be chosen one by one, or with the *All / Off / Deff / None* buttons. The slowest selected unit sets the speed.
4. Pick a time mode:
   - **Land at T**: set the land time, the earliest send time (defaults to now) and, optionally, a latest send time. Only villages whose send time falls inside that window are shown, together with the time they must send.
   - **Reaches within**: shows every village whose travel time is under `HH:MM:SS`.

The map draws reach circles and highlights the matching villages. The table lists distance, travel time and send time. The current view is stored in the URL, so you can bookmark or share it.

## Offense tab

### Building a plan

1. Set the **land time T** in server time. The quick buttons shift it.
2. Choose a role (**Attacker / Real / Fake**), then click villages on the map. Ctrl+click adds several at once. You can also search for villages.
3. For each attacker, set:
   - **TS:** Tournament Square level.
   - **Real unit / Fake unit:** the slowest unit in the real attack and in the fake.
   - **Support:** a catapult-only wave that has to land *after* the main attacks. It lands at `T + Support +sec`.
4. Set up the attacker × target **matrix**: click cells to assign, or press **Auto-assign**. Auto-assign spreads main attacks and supports evenly over the real targets, and gives the leftover attackers fakes.

### Output

The send list is sorted by send time and shows who sends what, to where, when, and how long it travels.

- **Copy for Discord:** copies an aligned table inside a code block, with a Discord timestamp for the land time. Discord messages are limited to 2000 characters, so a long plan is split into parts with a copy button for each part.
- **CSV:** downloads the send list.

### Send-order check (Support +0s)

When the support offset is 0, a support lands in the same second as the main attacks. In that case Travian keeps the attacks in the order they were sent, so the support must be **sent after** the last main attack on the same target.

Rows that break this rule stay in the list but are flagged:
- **Error (red)** on real targets: the setup is wrong.
- **Warning (yellow)** on fakes: allowed, but better avoided.

`plans/example_support_order.json` shows one of each.

### Defense check

Pick a real target to see which villages could reinforce it with defensive units.

- Defenders only learn about the attack once the **first** attack on that target has been sent (real, fake or support). They must arrive **before** the first attack lands. Only villages that can manage this inside that window are shown.
- **Filter:** the target's alliance (the default), the target's player, or everyone.
- **Exclude units:** hide unit types you don't care about, for example Equites Imperatoris.
- **Only villages above X pop:** ignore villages with X population or less.
- The map can switch to showing these defenders.

Defensive units, as marked in `troops.json`:

| Tribe | Units |
|---|---|
| Romans | Legionnaire, Praetorian, Equites Imperatoris |
| Teutons | Spearman, Paladin |
| Gauls | Phalanx, Druidrider, Haeduan |

## Saving plans

The plan box at the top of the Offense tab has these controls:

- **Save / Save as / New / Load / Delete:** manage named plans.
- **Save to disk** (on by default): when ticked, saving also writes `plans/<name>.json` through `server.py`. No download dialog appears. The header shows where the plan was saved.
- **Export / Import:** download a plan as a `.json` file, or load one, for example a plan someone else sent you.

The dropdown lists both **files in `./plans`** and **plans saved in this browser**. The plan you are working on is also kept automatically in the browser, so a page reload doesn't lose it.

Plan files are plain JSON with `"format": "travian-off-plan"`. Times are stored as UTC epoch milliseconds, so changing `timezone` changes how times are *displayed*, not when attacks land.

### Server API

| Method | Path | Does |
|---|---|---|
| `GET` | `/api/plans` | List the plan files with their name, land time and save time |
| `PUT` | `/api/plans/<name>` | Save the plan JSON to `plans/<name>.json` (max 5 MB, must be a plan) |
| `DELETE` | `/api/plans/<name>` | Delete `plans/<name>.json` |

File names are cleaned, so a name can't point outside `plans/`. The server sends `Cache-Control: no-cache`, so the browser always picks up updated files.

## Troubleshooting

- **"Could not load map.json / troops.json / server.json"**: start the page with `python3 server.py` from the project folder. If the box shows an `Error:` line, the files did load but something failed afterwards. Try a hard reload (Ctrl+Shift+R) to throw away old cached scripts.
- **A plan isn't in `./plans`**: check that *Save to disk* is ticked and that the page is served by `server.py`, not `http.server`. The status line under the plan box tells you if disk saving isn't available.
- **Times look shifted**: check `timezone` in `server.json`. Every time in the planner is server time.
