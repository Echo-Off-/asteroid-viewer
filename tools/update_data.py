#!/usr/bin/env python3
"""Download JPL's small-body catalogue and pack it for the viewer.

Needs only the Python standard library. Writes to data/:

  objects.bin  16 bytes per object, most prominent first (see pack_object)
  details.bin   8 bytes per object: designation, brightness, measured diameter
  names.json   names, plus the few designations that don't fit in 32 bits
  meta.json    counts and dates

The order of objects.bin matters: the viewer draws the first N objects, so any
prefix of the file has to be a sensible, balanced map on its own.
"""
import argparse
import collections
import datetime
import http.client
import json
import math
import pathlib
import re
import shutil
import struct
import sys
import time
import urllib.parse
import urllib.request

ROOT = pathlib.Path(__file__).resolve().parent.parent
PAGES = ROOT / "build" / "jpl"
OUT = ROOT / "data"
API = "https://ssd-api.jpl.nasa.gov/sbdb_query.api"
FIELDS = "pdes prefix name class epoch a e i om w ma H diameter kind".split()
PAGE_SIZE = 10_000  # JPL sometimes drops long transfers
ATTEMPTS = 5
GAUSS = 0.9856076686  # degrees per day for a 1 au orbit

# Group ids are shared with src/groups.js. The share is how much of a small
# prefix each group gets; without it the main belt would crowd out the rest.
# The albedo turns brightness into a rough diameter when none was measured.
Group = collections.namedtuple("Group", "key share albedo")
GROUPS = [
    Group("near-earth", 0.12, 0.15),
    Group("mars-crossing", 0.08, 0.15),
    Group("main-belt", 0.46, 0.12),
    Group("outer-belt", 0.08, 0.06),
    Group("greek", 0.07, 0.06),
    Group("trojan", 0.05, 0.06),
    Group("centaur", 0.03, 0.07),
    Group("tno", 0.06, 0.10),
    Group("comet", 0.03, 0.04),
    Group("other", 0.02, 0.10),
]
GROUP_ID = {g.key: i for i, g in enumerate(GROUPS)}
CLASS_GROUP = {
    "IEO": "near-earth", "ATE": "near-earth", "APO": "near-earth", "AMO": "near-earth",
    "MCA": "mars-crossing", "IMB": "main-belt", "MBA": "main-belt", "OMB": "outer-belt",
    "CEN": "centaur", "TNO": "tno", "AST": "other",
}
UNKNOWN_DIAMETER_KM = 2.0  # drawn size when there is no diameter or brightness

PROVISIONAL = re.compile(r"(\d{4}) ([A-Z])([A-Z])(\d*)")


def fetch(**params):
    url = f"{API}?{urllib.parse.urlencode(params, safe=',')}"
    for attempt in range(1, ATTEMPTS + 1):
        try:
            with urllib.request.urlopen(url, timeout=120) as response:
                return json.load(response)
        except (OSError, http.client.HTTPException, ValueError) as error:
            if attempt == ATTEMPTS:
                sys.exit(f"JPL request failed {ATTEMPTS} times ({error}). "
                         "Run again with --resume to carry on from here.")
            print(f"  {error}; retrying", flush=True)
            time.sleep(5 * attempt)


def download(resume):
    """Save the catalogue as pages, so a dropped connection costs one page."""
    if not resume:
        shutil.rmtree(PAGES, ignore_errors=True)
    PAGES.mkdir(parents=True, exist_ok=True)
    total = int(fetch(fields="pdes", limit=1)["count"])
    print(f"Downloading {total:,} objects from JPL (about 280 MB)", flush=True)
    for start in range(0, total, PAGE_SIZE):
        path = PAGES / f"{start:08}.json"
        if not path.exists():
            page = fetch(**{"fields": ",".join(FIELDS), "full-prec": "true", "sort": "spkid",
                            "limit": PAGE_SIZE, "limit-from": start})
            if page.get("fields") != FIELDS or not page.get("data"):
                sys.exit(f"Unexpected reply from JPL: {str(page)[:300]}")
            write(path, compact_json(page["data"]), quiet=True)
        print(f"  {min(start + PAGE_SIZE, total):,} of {total:,}", flush=True)


def load_pages():
    """All downloaded rows as dicts, dropping repeats if the catalogue shifted."""
    rows = {}
    for path in sorted(PAGES.glob("*.json")):
        for values in json.loads(path.read_bytes()):
            row = dict(zip(FIELDS, values))
            rows[row["prefix"], row["pdes"]] = row
    return list(rows.values())


def pack_designation(text):
    """Pack '433' or '2004 MN4' into 32 bits. None if it has another form."""
    if text.isdigit() and int(text) < 1 << 31:
        return int(text)
    m = PROVISIONAL.fullmatch(text)
    if not m:
        return None
    year, cycle = int(m[1]) - 1800, int(m[4] or 0)
    if not 0 <= year < 256 or cycle >= 2048:
        return None
    return 1 << 31 | year << 21 | (ord(m[2]) - 65) << 16 | (ord(m[3]) - 65) << 11 | cycle


def jupiter_longitude(jd):
    """Mean longitude in degrees, from JPL's approximate planet elements."""
    return 34.39644051 + 3034.74612775 * (jd - 2451545.0) / 36525


def group_of(row, longitude, jupiter):
    if row["kind"].startswith("c"):
        return "comet"
    if row["class"] == "TJN":
        # The Greek camp leads Jupiter, the Trojan camp trails it.
        return "greek" if (longitude - jupiter) % 360 < 180 else "trojan"
    return CLASS_GROUP.get(row["class"], "other")


def unit16(value):
    return max(0, min(65535, round(value * 65535)))


def phase16(degrees):
    """Signed square root of the mean anomaly, so steps are finest at perihelion.

    Comets with long periods need that: 1/65536 of a 70,000-year orbit is a year.
    """
    turns = (degrees / 360 + 0.5) % 1 - 0.5
    return unit16(0.5 + 0.5 * math.copysign(math.sqrt(abs(turns) * 2), turns))


def size_byte(km):
    """Log scale: 0 is 1 m, 255 is 10,000 km. src/catalog.js has the inverse."""
    return max(0, min(255, round((math.log10(km) + 3) / 7 * 255)))


def pack_object(o):
    """a [f32] | sqrt(1-e), i/180, node/360, peri/360, phase [u16] | size, group [u8]

    sqrt(1-e) rather than e, because comets need fine steps close to e = 1.
    """
    return struct.pack(
        "<f5H2B", o["a"], unit16(math.sqrt(1 - o["e"])), unit16(o["i"] / 180),
        unit16(o["om"] % 360 / 360), unit16(o["w"] % 360 / 360), phase16(o["M"]),
        size_byte(o["size"]), o["group"])


def pack_details(o):
    """designation [u32] | (H+10)*1000, log-scaled measured diameter [u16]

    65535 means no brightness; 0 means no measured diameter or designation.
    """
    h = 65535 if o["H"] is None else max(0, min(65534, round((o["H"] + 10) * 1000)))
    d = 0 if o["diameter"] is None else max(1, unit16((math.log10(o["diameter"]) + 3) / 7))
    return struct.pack("<IHH", o["desig"] or 0, h, d)


def number(text):
    return None if text in (None, "") else float(text)


def display_name(row):
    """Ceres, 1P/Halley, C/1995 O1 (Hale-Bopp); None for unnamed objects."""
    if not row["name"] or not row["kind"].startswith("c"):
        return row["name"]
    if row["kind"] == "cn":
        return f"{row['pdes']}/{row['name']}"
    return f"{row['prefix'] or 'C'}/{row['pdes']} ({row['name']})"


def is_gone(row):
    """Comets marked D are lost or destroyed, like Shoemaker-Levy 9."""
    return row["prefix"] == "D" or re.match(r"\d+D\b", row["pdes"]) is not None


def read_objects(rows):
    epochs = collections.Counter(row["epoch"] for row in rows)
    epoch = float(epochs.most_common(1)[0][0])
    jupiter = jupiter_longitude(epoch)
    objects, skipped = [], 0
    for row in rows:
        a, e, i, om, w, ma = (number(row[k]) for k in ("a", "e", "i", "om", "w", "ma"))
        # Objects on open orbits never come round again, and have no period.
        if is_gone(row) or None in (a, e, i, om, w, ma) or e >= 1 or a <= 0:
            skipped += 1
            continue
        motion = GAUSS / a ** 1.5
        mean_anomaly = (ma + motion * (epoch - float(row["epoch"]))) % 360
        group = GROUP_ID[group_of(row, om + w + mean_anomaly, jupiter)]
        h, diameter = number(row["H"]), number(row["diameter"])
        size = diameter
        if not size and h is not None:
            size = 1329 / math.sqrt(GROUPS[group].albedo) * 10 ** (-h / 5)
        objects.append({
            "a": a, "e": e, "i": i, "om": om, "w": w, "M": mean_anomaly, "group": group,
            "H": h, "diameter": diameter or None, "size": size or UNKNOWN_DIAMETER_KM,
            "known": bool(size), "name": display_name(row),
            "label": f"{row['prefix']}/{row['pdes']}" if row["kind"] == "cu" and row["prefix"]
            else row["pdes"],
            "desig": pack_designation(row["pdes"]),
        })
    return objects, epoch, skipped


def by_prominence(objects):
    """Largest first within each group, with the groups interleaved by share."""
    rank = collections.Counter()
    keyed = []
    for o in sorted(objects, key=lambda o: (not o["known"], -o["size"], not o["name"])):
        rank[o["group"]] += 1
        keyed.append((rank[o["group"]] / GROUPS[o["group"]].share, o["group"], o))
    keyed.sort(key=lambda k: k[:2])
    return [k[2] for k in keyed]


def write(path, data, quiet=False):
    partial = path.with_name(path.name + ".partial")
    partial.write_bytes(data)
    partial.replace(path)
    if not quiet:
        print(f"  {path.relative_to(ROOT)}  {len(data) / 1e6:.1f} MB")


def compact_json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":")).encode()


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--resume", action="store_true",
                        help="continue an interrupted download")
    source.add_argument("--cached", action="store_true",
                        help="repack the last download without contacting JPL")
    args = parser.parse_args()
    if not args.cached:
        download(args.resume)

    print("Packing")
    rows = load_pages()
    if not rows:
        sys.exit("Nothing downloaded yet. Run again without --cached.")
    objects, epoch, skipped = read_objects(rows)
    del rows
    objects = by_prominence(objects)

    OUT.mkdir(exist_ok=True)
    write(OUT / "objects.bin", b"".join(map(pack_object, objects)))
    write(OUT / "details.bin", b"".join(map(pack_details, objects)))
    write(OUT / "names.json", compact_json({
        "names": [[i, o["name"]] for i, o in enumerate(objects) if o["name"]],
        "designations": [[i, o["label"]] for i, o in enumerate(objects) if o["desig"] is None],
    }))
    counts = collections.Counter(o["group"] for o in objects)
    newest = max(path.stat().st_mtime for path in PAGES.glob("*.json"))
    retrieved = datetime.datetime.fromtimestamp(newest, datetime.timezone.utc)
    write(OUT / "meta.json", compact_json({
        "count": len(objects), "epoch": epoch, "skipped": skipped,
        "retrieved": retrieved.date().isoformat(),
        "groups": {g.key: counts[i] for i, g in enumerate(GROUPS)},
    }))
    print(f"{len(objects):,} objects packed; {skipped:,} skipped (open orbits and lost comets).")


if __name__ == "__main__":
    main()
