# Asteroid viewer

An interactive map of the solar system's asteroids and comets: about 1.6 million
objects, moving through time, in the browser.

![The flat map: rings of asteroids around the Sun, coloured by type, with planets and larger objects named](docs/2d.jpg)

![The 3D view, tilted to show the thickness of the belt, with the orbit of Pallas cutting through it](docs/3d.jpg)

There is nothing to install and no build step. It is plain JavaScript and WebGL2,
plus one Python script (standard library only) that fetches the data.

## Run it

```sh
python3 tools/update_data.py   # once, to download and pack the catalogue
python3 -m http.server         # then open http://localhost:8000
```

The download is about 280 MB and JPL's server can be slow. If it gets interrupted,
`python3 tools/update_data.py --resume` carries on where it stopped. Run the script
again whenever you want newly discovered objects.

To host it, copy `index.html`, `style.css`, `src/` and `data/` to any static web
server, ideally one that compresses `.bin` files.

## Using the map

- **2D** is a flat map seen from above. Drag to pan, scroll or pinch to zoom, click
  an object for its details.
- **3D** shows how far orbits tilt out of the plane. Drag to turn; right-drag,
  Shift-drag or use two fingers to move. A dotted line drops from the selected object
  to the plane of Earth's orbit, and its orbit is fainter where it runs below.
  Add `#3d` to the address to start here.
- **True distances** turns off the compressed scale described below.
- **Shown** sets how many objects are drawn, from 1,000 to all of them.
- Search takes names, numbers (`433`) and designations (`2024 YR4`).
- Keys: space plays and pauses, `/` searches, Esc deselects. With the map focused,
  arrows pan (in 3D they turn, and Shift with arrows pans), `+` and `-` zoom, `0`
  resets.

Distance from the Sun is normally on a logarithmic scale, so Mercury and the Kuiper
belt fit on one screen. That distorts the shape of orbits, but not directions: in 3D,
an orbit tilted by 10° looks tilted by 10°. The flat map places each object at its
full distance from the Sun, even if some of that is above or below the plane.

## Accuracy

Dates run from 1800 to 2100. Planets stay within 0.25° of JPL Horizons throughout.

Everything else follows a fixed ellipse, ignoring the pull of the planets, so it gets
less accurate away from today. These are typical errors from spot checks against
Horizons, with around 14 objects of each type (60 for the trojans):

| | 2050 | 2100 | 1950 | 1900 | 1800 |
|---|---|---|---|---|---|
| Main belt | 1° | 4° | 3° | 5° | 11° |
| Near-Earth | 1° | 7° | 4° | 14° | 61° |
| Jupiter trojans | 1° | 4° | 4° | 2° | 5° |
| Trans-Neptunian | 0° | 0° | 0° | 1° | 1° |

Single objects can be far worse, above all near-Earth ones that have passed close to
a planet: Apophis is wrong after its 2029 flyby of Earth. Don't use this to predict
close approaches.

Jupiter's trojans are the exception to the fixed ellipses. Jupiter holds them in two
camps, so they are drawn swaying slowly around a point 60° ahead of or behind it.

Diameters marked "est." are guessed from brightness and can be off by a factor of
two. Roughly 2,300 objects are left out: those on open orbits, which never return, and
comets that are lost or destroyed.

## How it works

`tools/update_data.py` packs each orbit into 16 bytes, ordered so that the first N
objects always make a balanced map. The browser streams that file straight into
graphics memory, and the vertex shader solves every orbit for the current date on
each frame.

| File | Role |
|---|---|
| `src/main.js` | State, input, panels, frame loop |
| `src/renderer.js` | WebGL: dots, trails, brightness, hit testing |
| `src/overlay.js` | Planets, scale, labels |
| `src/camera.js` | The 2D and 3D view, shared by the two above |
| `src/orbits.js` | Orbital maths and planet elements |
| `src/catalog.js` | Loading, unpacking, search |
| `src/groups.js` | Object types and colours |

The 16-byte layout is described in `pack_object` and read in both `renderer.js` and
`catalog.js`, so change all three together.

## Credits

Data from the [JPL Small-Body Database](https://ssd.jpl.nasa.gov/tools/sbdb_query.html)
and JPL's [approximate planet positions](https://ssd.jpl.nasa.gov/planets/approx_pos.html).
Inspired by Eleanor Lutz's
[An Orbit Map of the Solar System](https://github.com/eleanorlutz/asteroids_atlas_of_space);
no code or artwork from it is used here.

## Licence

[CC0 1.0](LICENSE): public domain, do whatever you like with it, no credit needed.
The code was written by Claude, Anthropic's AI model, at the repo owner's direction.

The asteroid data isn't part of this repo. JPL considers it public domain and
[recommends citing it](https://ssd.jpl.nasa.gov/faq.html) as the source.
