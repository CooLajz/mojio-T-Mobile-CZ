"""Soukromý archiv jednoho účtu. Všechny metody s diskem běží mimo smyčku HA."""

import json
import os
import re
import sqlite3
from contextlib import closing, contextmanager
from datetime import UTC, date, datetime, timedelta
from itertools import pairwise
from pathlib import Path
from tempfile import NamedTemporaryFile

from . import trip_book
from .api import JSON, MojioError
from .data import (
    activity_values,
    idle_chapters,
    obj,
    timestamp,
    trip_details,
    trip_distance,
    trip_litres,
)
from .heatmap import create_heat_edges, create_heatmap_schema, queue_gps_changes

SCHEMA = 6
# Jízdy jsou po vozidlech, proud událostí je společný pro celý účet.
ACTIVITIES = ""
PAGE = 100
HEAD = 12


class ArchiveError(Exception):
    """Databázi nelze bezpečně použít."""


def stored_details(trip, previous):
    """Při neúplné aktualizaci stejné jízdy zachová hodnoty vynechaných polí."""
    info = trip_details(trip, True)
    km, fuel = trip_distance(trip), trip_litres(trip)
    if isinstance(events := trip.get("IdleEvents"), list):
        info["chapters"] = idle_chapters(events)
    if not previous:
        return info, km, fuel
    old_km, old_fuel, raw = previous
    old = json.loads(raw)
    if "chapters" in old:
        # Zkrácená aktualizace může obsahovat pouze souhrn, zachováme známé události.
        chapters = {(event["time"], event["duration"]): event for event in old["chapters"]}
        chapters.update(
            {(event["time"], event["duration"]): event for event in info.get("chapters", [])}
        )
        info["chapters"] = list(chapters.values())
    for field, key in (
        ("Duration", "trip_duration"),
        ("Distance", "trip_distance"),
        ("MaxSpeed", "trip_max_speed"),
        ("MaxRPM", "trip_max_rpm"),
        ("MaxAcceleration", "trip_acceleration"),
        ("MaxDeceleration", "trip_deceleration"),
        ("FuelEfficiency", "trip_consumption"),
        ("Polyline", "polyline"),
        ("StartOdometer", "start_odometer_km"),
        ("EndOdometer", "end_odometer_km"),
        ("IdleEvents", "trip_idle_duration"),
        ("HarshEvents", "trip_harsh_turns"),
    ):
        if field not in trip and key in old:
            info[key] = old[key]
    for key in ("trip_harsh_accelerations", "trip_harsh_brakes", "trip_idling"):
        if info.get(key) is None:
            info[key] = old.get(key)
    for side in ("start", "end"):
        field = side.title() + "Location"
        if field not in trip:
            info[side] = old.get(side)
        elif isinstance(trip[field], dict):
            location = trip[field]
            if "Address" not in location:
                info[side]["address"] = obj(old.get(side)).get("address")
            if "Lat" not in location or "Lng" not in location:
                for key in ("latitude", "longitude"):
                    info[side][key] = obj(old.get(side)).get(key)
    if "Distance" not in trip:
        km = old_km
        if km is not None:
            fuel = trip_litres({**trip, "Distance": {"Unit": "Kilometers", "Value": km}})
    if "FuelEfficiency" not in trip:
        if km == old_km:
            fuel = old_fuel
        elif km and km > 0 and old_km and old_km > 0 and old_fuel is not None:
            fuel = old_fuel * km / old_km
        elif km and km > 0 and info.get("trip_consumption") is not None:
            fuel = km * info["trip_consumption"] / 100
    info["trip_fuel_used"] = round(fuel, 5) if fuel is not None else None
    distance, seconds = info["trip_distance"], info["trip_duration"]
    if seconds and distance is not None:
        info["trip_average_speed"] = round(distance * 3600 / seconds, 2)
    return info, km, fuel


def periods(today: date, monthly: bool, limit: int, offset: int) -> list[date]:
    """Hranice kalendářních období. Ne každý den má 24 hodin."""

    def boundary(n):
        if not monthly:
            return today - timedelta(days=n)
        year, month = divmod(today.year * 12 + today.month - 1 - n, 12)
        return date(year, month + 1, 1)

    return [boundary(n) for n in range(offset + limit - 1, offset - 2, -1)]


def period_edges(dates, zone) -> list[float]:
    return [datetime.combine(day, datetime.min.time(), zone).timestamp() for day in dates]


def period_bounds(key: str, zone) -> tuple[float, float]:
    """Stejné půlnoční hranice pro souhrny i stránku knihy jízd."""
    if not re.fullmatch(r"[0-9]{4}-[0-9]{2}(?:-[0-9]{2})?", key):
        raise ValueError
    monthly = len(key) == 7
    day = date.fromisoformat(key + "-01" if monthly else key)
    begin, end = period_edges(periods(day, monthly, 1, 0), zone)
    return begin, end


class TripStore:
    def __init__(self, path: Path, account: str):
        self.path = path
        self.account = account

    @classmethod
    def for_entry(cls, hass, entry):
        return cls(
            Path(hass.config.path(".storage", f"{entry.domain}.{entry.entry_id}.sqlite3")),
            entry.unique_id,
        )

    def prepare(self):
        self.path.parent.mkdir(exist_ok=True, parents=True)
        if self.path.exists():
            with self.connect(upgrade=True):
                return
        with NamedTemporaryFile(
            dir=self.path.parent, prefix=".chytre_auto-", delete_on_close=False
        ) as tmp:
            tmp.close()
            self._create(tmp.name)
            try:
                # Publikovat jen hotovou databázi, nikdy nepřepsat existující.
                os.link(tmp.name, self.path)
            except FileExistsError:
                with self.connect(upgrade=True):
                    pass

    def _create(self, path):
        with closing(sqlite3.connect(path)) as db, db:
            db.executescript("""
                BEGIN;
                CREATE TABLE owner (account TEXT NOT NULL);
                CREATE TABLE trips (
                    car TEXT NOT NULL, id TEXT NOT NULL, start REAL NOT NULL, end REAL NOT NULL,
                    km REAL, fuel REAL, info TEXT NOT NULL, PRIMARY KEY (car,id)
                );
                CREATE INDEX by_start ON trips(car,start);
                CREATE TABLE activities (
                    id TEXT PRIMARY KEY, car TEXT NOT NULL, stamp REAL NOT NULL, name TEXT, kind TEXT
                );
                CREATE INDEX by_published ON activities(car,stamp);
                CREATE TABLE heads (car TEXT PRIMARY KEY, newest REAL NOT NULL, synced REAL NOT NULL);
                CREATE TABLE pending (
                    car TEXT NOT NULL, stamp TEXT NOT NULL, skipped INTEGER NOT NULL, stop REAL
                );
                CREATE TABLE samples (
                    car TEXT NOT NULL, time REAL NOT NULL, speed REAL, lat REAL, lon REAL, accuracy REAL, fuel REAL, km REAL,
                    heading REAL, PRIMARY KEY (car,time)
                ) WITHOUT ROWID;

            """)
            create_heatmap_schema(db)
            trip_book.create_book_schema(db)
            db.execute("INSERT INTO owner VALUES (?)", (self.account,))
            db.execute(f"PRAGMA user_version={SCHEMA}")

    @contextmanager
    def connect(self, *, upgrade=False):
        # mode=rw nedovolí opožděné úloze znovu založit právě smazaný soubor.
        with closing(sqlite3.connect(self.path.as_uri() + "?mode=rw", uri=True)) as db, db:
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if version not in ((1, 2, 3, 4, 5, SCHEMA) if upgrade else (SCHEMA,)) or db.execute(
                "SELECT account FROM owner"
            ).fetchall() != [(self.account,)]:
                raise ArchiveError("Neznámá verze archivu jízd nebo nesprávný účet.")
            if version < SCHEMA:
                db.execute("BEGIN IMMEDIATE")
                version = db.execute("PRAGMA user_version").fetchone()[0]
                if version == 1:
                    db.execute("ALTER TABLE samples ADD COLUMN heading REAL")
                if version in (1, 2):
                    create_heatmap_schema(db)
                if version == 3:
                    db.execute("ALTER TABLE heat_state ADD COLUMN grid INTEGER NOT NULL DEFAULT 1")
                if version in (3, 4):
                    create_heat_edges(db)
                if version < SCHEMA:
                    trip_book.create_book_schema(db)
                    db.execute(f"PRAGMA user_version={SCHEMA}")
            yield db

    def remove(self):
        if self.path.exists():
            with self.connect():
                pass
            self.path.unlink()

    def save_page(self, car: str, rows: list[JSON], cursor=None, changed_ids=None):
        """Stránka a pozice pro pokračování se uloží jednou transakcí."""
        events = car == ACTIVITIES
        field = "Published" if events else "StartTimestamp"
        stamps = [timestamp(t.get(field)) for t in rows]
        if any(s is None for s in stamps) or any(
            not isinstance(t.get("Id"), str)
            or not t["Id"]
            or (not events and t.get("VehicleId", car) != car)
            for t in rows
        ):
            raise MojioError("Chybí čas, identifikátor jízdy nebo souhlasné vozidlo.")
        if stamps != sorted(stamps, reverse=True):
            raise MojioError("Neznámé pořadí jízd.")
        with self.connect() as db:
            if cursor:
                rowid, boundary, skipped, stop = cursor
                if not events and stamps and stamps[0] > timestamp(boundary):
                    raise MojioError("Mojio nedodrželo časovou hranici stránky.")
                if not db.execute(
                    "DELETE FROM pending WHERE rowid=? AND car=? AND stamp=? AND skipped=? AND stop IS ?",
                    (rowid, car, boundary, skipped, stop),
                ).rowcount:
                    raise MojioError("Pozice importu se změnila.")
                if events and not skipped and not rows:
                    raise MojioError("Neočekávaně prázdná stránka událostí.")
                if events and skipped:
                    anchor = timestamp(boundary).timestamp()
                    known = {
                        r[0]
                        for r in db.execute("SELECT id FROM activities WHERE stamp=?", (anchor,))
                    }
                    if not any(
                        t["Id"] in known and stamp.timestamp() == anchor
                        for t, stamp in zip(rows, stamps, strict=True)
                    ):
                        # Změnil se začátek číslovaného seznamu. Znovu ověřit překryv.
                        db.execute(
                            "INSERT INTO pending VALUES (?,?,?,?)",
                            (car, boundary, max(0, skipped - PAGE + 1), stop),
                        )
                        return 0
            else:
                boundary, skipped = None, 0
                prev = db.execute("SELECT newest FROM heads WHERE car=?", (car,)).fetchone()
                stop = prev[0] if prev else None
                newest = stamps[0].timestamp() if stamps else 0
                if prev and stop and not stamps:
                    raise MojioError("Mojio vrátilo neočekávaně prázdný seznam.")
                db.execute(
                    """INSERT INTO heads VALUES(?,?,?) ON CONFLICT(car) DO UPDATE SET
                    newest=max(newest,excluded.newest),synced=excluded.synced""",
                    (car, newest, datetime.now(UTC).timestamp()),
                )
            added = 0
            for trip, start in zip(rows, stamps, strict=True):
                if cursor and not events and stop is not None and start.timestamp() < stop:
                    continue
                if events:
                    target = obj(trip.get("Target")).get("Id")
                    if not isinstance(trip.get("Type"), (str, type(None))):
                        raise MojioError("Neznámý typ události.")
                    if isinstance(target, str) and target:
                        added += db.execute(
                            """INSERT INTO activities VALUES (?,?,?,?,?)
                            ON CONFLICT(id) DO UPDATE SET car=excluded.car,stamp=excluded.stamp,
                            name=excluded.name,kind=excluded.kind WHERE name IS NOT excluded.name
                            OR stamp<>excluded.stamp OR kind IS NOT excluded.kind OR car<>excluded.car""",
                            (
                                trip["Id"],
                                target,
                                start.timestamp(),
                                activity_values(trip)["activity"],
                                trip.get("Type"),
                            ),
                        ).rowcount
                    continue
                key = (car, trip["Id"])
                if trip.get("Deleted") is not None and type(trip["Deleted"]) is not bool:
                    raise MojioError("Neplatný příznak smazání jízdy.")
                if trip.get("Deleted"):
                    removed = db.execute("DELETE FROM trips WHERE car=? AND id=?", key).rowcount
                    if removed and changed_ids is not None:
                        changed_ids.add(trip["Id"])
                    added += removed
                    continue
                end = timestamp(trip.get("EndTimestamp"))
                if trip.get("Completed") is False:
                    continue
                if trip.get("Completed") is not True or not end or end <= start:
                    raise MojioError("Neúplný čas dokončené jízdy.")
                previous = db.execute(
                    "SELECT km,fuel,info FROM trips WHERE car=? AND id=?", key
                ).fetchone()
                info, km, fuel = stored_details(trip, previous)
                encoded = json.dumps(
                    info, ensure_ascii=False, allow_nan=False, separators=(",", ":")
                )
                changed = db.execute(
                    """INSERT INTO trips VALUES(?,?,?,?,?,?,?)
                    ON CONFLICT(car,id) DO UPDATE SET start=excluded.start,end=excluded.end,
                    km=excluded.km,fuel=excluded.fuel,info=excluded.info
                    WHERE info<>excluded.info OR km IS NOT excluded.km OR fuel IS NOT excluded.fuel""",
                    (
                        *key,
                        start.timestamp(),
                        end.timestamp(),
                        km,
                        fuel,
                        encoded,
                    ),
                )
                added += changed.rowcount
                if changed.rowcount and changed_ids is not None:
                    changed_ids.add(trip["Id"])
            # Krátká stránka sama nedokazuje konec. Bez celkového počtu
            # ověříme návaznost až prázdnou stránkou (u událostí zbude překryv).
            more = getattr(rows, "more", None)
            if more and not rows:
                raise MojioError("Chybí očekávaná stránka historie.")
            overlap_only = events and cursor and skipped and len(rows) == 1
            if more and overlap_only:
                raise MojioError("Mojio nevrátilo pokračování událostí.")
            if (
                rows
                and more is not False
                and not overlap_only
                and (stop is None or stamps[-1].timestamp() > stop)
            ):
                oldest = rows[-1][field]
                count = stamps.count(stamps[-1])
                if boundary and skipped and stamps[-1] == timestamp(boundary):
                    if not added:
                        raise MojioError("Mojio opakuje stejnou stránku.")
                    count += skipped
                if events:
                    # U událostí server podporuje jen číselné stránkování. Překryv
                    # ověřuje návaznost, když mezitím přibyla další událost.
                    # Pro překryv musí existovat skutečný uložený řádek.
                    if not obj(rows[-1].get("Target")).get("Id"):
                        raise MojioError("Chybí identifikátor cíle na hranici stránky.")
                    if len(rows) == 1 and cursor:
                        if more:
                            raise MojioError(
                                "Mojio vrátilo jen jednu událost bez možnosti překryvu."
                            )
                        return added
                    count = skipped + len(rows) - 1
                db.execute("INSERT INTO pending VALUES (?,?,?,?)", (car, oldest, count, stop))
            return added

    def resync(self, car, bounds):
        begin, end = bounds
        boundary = datetime.fromtimestamp(end - 0.000001, UTC).isoformat()
        with self.connect() as db:
            if not db.execute(
                "SELECT 1 FROM pending WHERE car=? AND stop=? AND stamp=?", (car, begin, boundary)
            ).fetchone():
                db.execute("INSERT INTO pending VALUES (?,?,0,?)", (car, boundary, begin))

    def cursor(self, car):
        with self.connect() as db:
            return db.execute(
                "SELECT rowid,stamp,skipped,stop FROM pending WHERE car=? ORDER BY rowid LIMIT 1",
                (car,),
            ).fetchone()

    @staticmethod
    def _status(db, car):
        head = db.execute("SELECT synced FROM heads WHERE car=?", (car,)).fetchone()
        pending = db.execute("SELECT 1 FROM pending WHERE car=? LIMIT 1", (car,)).fetchone()
        return {
            "complete": bool(head and not pending),
            "last_sync": datetime.fromtimestamp(head[0], UTC).isoformat() if head else None,
        }

    def status(self, car):
        with self.connect() as db:
            return self._status(db, car)

    def activities(self, car, limit, offset):
        with self.connect() as db:
            rows = db.execute(
                "SELECT stamp,name,kind FROM activities WHERE car=? ORDER BY stamp DESC,id LIMIT ? OFFSET ?",
                (car, limit + 1, offset),
            ).fetchall()
            return {
                "activities": [
                    {
                        "activity_time": datetime.fromtimestamp(t, UTC).isoformat(),
                        "activity": name,
                        "type": kind,
                    }
                    for t, name, kind in rows[:limit]
                ],
                "more": len(rows) > limit,
                **self._status(db, ACTIVITIES),
            }

    def trips(
        self,
        car,
        limit,
        offset,
        include_route,
        include_polyline,
        bounds=None,
        consumption_min_km=None,
        min_km=None,
        view="visible",
        tag=None,
        focus_trip=None,
        before=None,
    ):
        source = "book_entries"
        where = "e.car=?"
        if view == "parts":
            source = "(SELECT trips.*,0 AS joined FROM trips)"
            where += (
                " AND NOT EXISTS (SELECT 1 FROM book_excluded h WHERE h.car=e.car AND h.id=e.id)"
            )
        elif view == "hidden":
            source = """(
                SELECT t.*,0 AS joined FROM trips t JOIN book_hidden h ON t.car=h.car AND t.id=h.id
                UNION ALL
                SELECT j.car,j.id,min(t.start),max(t.end),sum(t.km),sum(t.fuel),NULL,1
                FROM book_journeys j JOIN book_hidden h ON j.car=h.car AND j.id=h.id
                JOIN book_members m ON m.car=j.car AND m.journey=j.id
                JOIN trips t ON t.car=m.car AND t.id=m.trip
                GROUP BY j.car,j.id
            )"""
        args = [car]
        if bounds is not None:
            where += " AND start>=? AND start<?"
            args.extend(bounds)
        if consumption_min_km is not None:
            where += " AND fuel IS NOT NULL"
        thresholds = [value for value in (min_km, consumption_min_km) if value is not None]
        if thresholds:
            where += " AND km>?"
            args.append(max(thresholds))
        clause, values = trip_book.tag_condition(tag, parts=view == "parts")
        where += clause
        args.extend(values)
        with self.connect() as db:
            # Filtr patří před stránkování i výběr nejnovějších 50 záznamů.
            db.execute("BEGIN")
            total = (
                db.execute(f"SELECT count(*) FROM {source} e WHERE {where}", args).fetchone()[0]
                if bounds is not None
                else None
            )
            anchor = None
            if before is not None:
                anchor = db.execute(
                    f"""SELECT start,id FROM {source} e WHERE {where} AND start<?
                    ORDER BY start DESC,id LIMIT 1""",
                    (*args, before),
                ).fetchone()
                if anchor is None:
                    anchor = db.execute(
                        f"SELECT start,id FROM {source} e WHERE {where} ORDER BY start,id DESC LIMIT 1",
                        args,
                    ).fetchone()
            elif focus_trip is not None:
                anchor = db.execute(
                    f"SELECT start,id FROM {source} e WHERE {where} AND id=?", (*args, focus_trip)
                ).fetchone()
            if anchor:
                start, trip_id = anchor
                (rank,) = db.execute(
                    f"""SELECT count(*) FROM {source} e WHERE {where}
                    AND (start>? OR (start=? AND id<?))""",
                    (*args, start, start, trip_id),
                ).fetchone()
                offset = rank if before is not None else (rank // limit) * limit
            rows = db.execute(
                f"SELECT id,info,joined FROM {source} e WHERE {where} ORDER BY start DESC,id LIMIT ? OFFSET ?",
                (*args, limit + 1, offset),
            ).fetchall()
            result = []
            for trip_id, info, joined in rows[:limit]:
                if joined:
                    record = trip_book.journey_record(
                        db, car, trip_id, trip_book.legs(db, car, trip_id, hidden=view == "hidden")
                    )
                else:
                    record = json.loads(info)
                    record.pop("chapters", None)
                    record["trip_id"] = trip_id
                    if tags := trip_book.trip_tags(db, car, trip_id):
                        record["tag_ids"] = tags
                    if view != "visible":
                        membership = db.execute(
                            "SELECT journey FROM book_members WHERE car=? AND trip=?",
                            (car, trip_id),
                        ).fetchone()
                        record["journey_id"] = membership[0] if membership else None
                        record["hidden"] = bool(
                            db.execute(
                                "SELECT 1 FROM book_excluded WHERE car=? AND id=?", (car, trip_id)
                            ).fetchone()
                        )
                if not include_route:
                    record.pop("start", None)
                    record.pop("end", None)
                    if not include_polyline:
                        record.pop("polyline", None)
                result.append(record)
            tags = trip_book.labels(db)
            return {
                "trips": result,
                **({"offset": offset} if focus_trip is not None or before is not None else {}),
                **({"tags": tags} if tags else {}),
                "more": len(rows) > limit,
                **({"total": total} if total is not None else {}),
                **self._status(db, car),
            }

    def edit_book(self, car, *args, **kwargs):
        with self.connect() as db:
            db.execute("BEGIN IMMEDIATE")
            return trip_book.edit(db, car, *args, **kwargs)

    def excluded(self, car):
        with self.connect() as db:
            return {
                row[0] for row in db.execute("SELECT id FROM book_excluded WHERE car=?", (car,))
            }

    def _period_summary(self, car, now, period, limit, offset, summarize, tag):
        dates = periods(now.date(), period == "month", limit, offset)
        edges = period_edges(dates, now.tzinfo)
        clause, args = trip_book.tag_condition(tag)
        with self.connect() as db:
            db.execute("BEGIN")
            groups = [
                {"start": day.isoformat(), **summarize(db, (car, edges[i], edges[i + 1]))}
                for i, day in enumerate(dates[:-1])
            ]
            older = db.execute(
                f"SELECT 1 FROM book_entries e WHERE car=? AND start<? {clause} LIMIT 1",
                (car, edges[0], *args),
            ).fetchone()
            tags = trip_book.labels(db)
            return {
                "periods": groups,
                "more": bool(older),
                **({"tags": tags} if tags else {}),
                **self._status(db, car),
            }

    def consumption(self, car, now, period, limit, offset, min_km, tag=None):
        clause, args = trip_book.tag_condition(tag)

        def summarize(db, bounds):
            count, km, fuel, missing = db.execute(
                f"""
                SELECT count(fuel), sum(fuel_km), sum(fuel), count(*)-count(fuel)
                FROM book_entries e WHERE car=? AND start>=? AND start<? AND km>? {clause}""",
                (*bounds, min_km, *args),
            ).fetchone()
            return {
                "count": count,
                "missing": missing,
                "distance": km,
                "litres": fuel,
                "average": 100 * fuel / km if km else None,
            }

        return self._period_summary(car, now, period, limit, offset, summarize, tag)

    def distance(self, car, now, period, limit, offset, tag=None):
        clause, args = trip_book.tag_condition(tag)

        def summarize(db, bounds):
            count, km, missing = db.execute(
                f"""
                SELECT count(km), sum(km), count(*)-count(km)
                FROM (
                    SELECT CASE WHEN km >= 0 THEN km END AS km
                    FROM book_entries e WHERE car=? AND start>=? AND start<? {clause}
                )""",
                (*bounds, *args),
            ).fetchone()
            return {"count": count, "missing": missing, "distance": km if count or missing else 0}

        return self._period_summary(car, now, period, limit, offset, summarize, tag)

    @staticmethod
    def _combine_samples(samples):
        combined = {}
        for stamp, *fields in samples:
            row = combined.setdefault(stamp, [None] * 7)
            if fields[1] is not None and row[1:3] != fields[1:3]:
                row[1:4] = [None] * 3
            for i, value in enumerate(fields):
                if value is not None:
                    row[i] = value
        return combined

    def save_samples(self, car, samples, changed_times=None, delayed=()):
        combined = self._combine_samples(samples)
        with self.connect() as db:
            for stamp, fallback in self._combine_samples(delayed).items():
                recorded = db.execute(
                    "SELECT speed,lat,lon,accuracy,fuel,km,heading FROM samples WHERE car=? AND time=?",
                    (car, stamp),
                ).fetchone()
                row = combined.setdefault(stamp, [None] * 7)
                known = [
                    value if value is not None else old
                    for value, old in zip(row, recorded or [None] * 7, strict=True)
                ]
                # Polohu a přesnost nesmíme poskládat z různých GPS bodů.
                if known[1] is not None and known[1:3] != fallback[1:3]:
                    fallback[1:4] = [None] * 3
                for i, value in enumerate(fallback):
                    if known[i] is None:
                        row[i] = value
            changed = 0
            fixes = []
            for stamp, fields in combined.items():
                if all(value is None for value in fields):
                    continue
                if fields[1] is not None:
                    old = db.execute(
                        "SELECT lat,lon,accuracy FROM samples WHERE car=? AND time=?", (car, stamp)
                    ).fetchone()
                    if (
                        not old
                        or old[:2] != tuple(fields[1:3])
                        or (fields[3] is not None and old[2] != fields[3])
                    ):
                        fixes.append(stamp)
                written = db.execute(
                    """INSERT INTO samples(car,time,speed,lat,lon,accuracy,fuel,km,heading)
                    VALUES(?,?,?,?,?,?,?,?,?)
                    ON CONFLICT(car,time) DO UPDATE SET speed=coalesce(excluded.speed,speed),
                        lat=coalesce(excluded.lat,lat),lon=coalesce(excluded.lon,lon),
                        accuracy=coalesce(excluded.accuracy,accuracy),fuel=coalesce(excluded.fuel,fuel),
                        km=coalesce(excluded.km,km),heading=coalesce(excluded.heading,heading)
                    WHERE coalesce(excluded.speed,speed) IS NOT speed
                       OR coalesce(excluded.lat,lat) IS NOT lat OR coalesce(excluded.lon,lon) IS NOT lon
                       OR coalesce(excluded.accuracy,accuracy) IS NOT accuracy
                       OR coalesce(excluded.fuel,fuel) IS NOT fuel OR coalesce(excluded.km,km) IS NOT km
                       OR coalesce(excluded.heading,heading) IS NOT heading""",
                    (car, stamp, *fields),
                ).rowcount
                changed += written
                if (
                    written
                    and changed_times is not None
                    and (fields[0] is not None or fields[1] is not None or fields[6] is not None)
                ):
                    changed_times.append(stamp)
            if fixes:
                queue_gps_changes(db, car, min(fixes), max(fixes))
            return changed

    def history(
        self,
        car,
        start,
        live=False,
        trip_id=None,
        include_polyline=False,
        since=None,
        include_chapters=False,
    ):
        begin = start.timestamp()
        with self.connect() as db:
            result = []
            headings = []
            detail = {}
            db.execute("BEGIN")
            if not live and trip_id and trip_id.startswith("journey:"):
                rows = trip_book.legs(db, car, trip_id)
                if not rows or rows[0][1] != begin:
                    return {"samples": []}
                return self._journey_history(
                    db, car, trip_id, rows, include_polyline, include_chapters
                )
            if live:
                end = datetime.now(UTC).timestamp()
                if not 0 <= end - begin <= 48 * 3600:
                    return {"samples": []}
                if since and since > start:
                    begin = since.timestamp()
                for column in () if since and since > start else ("fuel", "km"):
                    prior = db.execute(
                        f"SELECT time,{column} FROM samples WHERE car=? AND time<? AND {column} IS NOT NULL ORDER BY time DESC LIMIT 1",
                        (car, begin),
                    ).fetchone()
                    if prior:
                        t, value = prior
                        result.append(
                            [
                                round(t * 1000),
                                None,
                                None,
                                None,
                                None,
                                value if column == "fuel" else None,
                                value if column == "km" else None,
                            ]
                        )
            else:
                where = "car=? AND start=?"
                args = [car, begin]
                if trip_id is not None:
                    where += " AND id=?"
                    args.append(trip_id)
                matches = db.execute(
                    f"SELECT end,info FROM trips WHERE {where} LIMIT 2", args
                ).fetchall()
                if not matches:
                    return {"samples": []}
                if len(matches) > 1:
                    raise ArchiveError(
                        "Více jízd se stejným začátkem. Zadejte identifikátor jízdy."
                    )
                end, info = matches[0]
                detail = self._history_detail(info, include_polyline, include_chapters)
            return self._history_samples(db, car, begin, end, live, result, headings) | detail

    @staticmethod
    def _history_detail(raw, include_polyline, include_chapters):
        info = json.loads(raw)
        detail = {}
        if include_polyline:
            detail["polyline"] = info.get("polyline")
        if include_chapters:
            detail["chapters"] = info.get("chapters", [])
        return detail

    def _journey_history(self, db, car, trip, legs, polyline, include_chapters):
        names = dict(
            db.execute(
                "SELECT after_trip,name FROM book_pause_names WHERE car=? AND journey=?",
                (car, trip),
            )
        )
        ids = trip_book.original_ids(db, car, trip)
        next_part = dict(pairwise(ids))
        parts, chapters = [], []
        for index, (part, begin, end, _, _, raw) in enumerate(legs):
            detail = self._history_detail(raw, polyline, include_chapters)
            chapters.extend(detail.pop("chapters", []))
            data = self._history_samples(db, car, begin, end, False, [], [])
            info = json.loads(raw)
            parts.append(
                {
                    **data,
                    **detail,
                    "trip_id": part,
                    "trip_start": trip_book.iso(begin),
                    "trip_end": trip_book.iso(end),
                    "trip_distance": info.get("trip_distance"),
                }
            )
            if (
                include_chapters
                and index + 1 < len(legs)
                and next_part.get(part) == legs[index + 1][0]
                and (gap := legs[index + 1][1] - end) > 0
            ):
                location = info.get("end") or {}
                chapters.append(
                    {
                        "kind": "pause",
                        "time": trip_book.iso(end),
                        "duration": gap,
                        "after": part,
                        "name": names.get(part),
                        "latitude": location.get("latitude"),
                        "longitude": location.get("longitude"),
                    }
                )
        return {
            "parts": parts,
            "samples": [],
            **({"chapters": chapters} if include_chapters else {}),
        }

    @staticmethod
    def _history_samples(db, car, begin, end, live, result, headings):
        rows = db.execute(
            """SELECT time,speed,lat,lon,accuracy,fuel,km,heading FROM samples
            WHERE car=? AND time BETWEEN ? AND ? ORDER BY time""",
            (car, begin, end),
        )
        for t, v, lat, lon, accuracy, fuel, km, heading in rows:
            stamp = round(t * 1000)
            if heading is not None:
                headings.append([stamp, heading])
            if live and any(value is not None for value in (v, lat, fuel, km)):
                result.append([stamp, v, lat, lon, accuracy, fuel, km])
            elif v is not None or lat is not None:
                result.append([stamp, v, lat, lon, accuracy])
        return {"samples": result, "headings": headings}
