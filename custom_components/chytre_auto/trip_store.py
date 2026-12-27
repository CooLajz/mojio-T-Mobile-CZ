"""Soukromý archiv jednoho účtu. Všechny metody s diskem běží mimo smyčku HA."""

import json
import os
import re
import sqlite3
from contextlib import closing, contextmanager
from datetime import UTC, date, datetime, timedelta
from pathlib import Path

from .api import JSON, MojioError
from .data import (
    activity_values,
    obj,
    timestamp,
    trip_details,
    trip_distance,
    trip_litres,
)
from .heatmap import create_heat_edges, create_heatmap_schema, queue_gps_changes

SCHEMA = 5
# Jízdy jsou po vozidlech, proud událostí je společný pro celý účet.
ACTIVITIES = ""
PAGE = 100
HEAD = 12


class ArchiveError(Exception):
    """Databázi nelze bezpečně použít."""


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
        try:
            fd = os.open(self.path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
        except FileExistsError:
            with self.connect(upgrade=True):
                return
        os.close(fd)
        with closing(sqlite3.connect(self.path)) as db, db:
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
            db.execute("INSERT INTO owner VALUES (?)", (self.account,))
            db.execute(f"PRAGMA user_version={SCHEMA}")

    @contextmanager
    def connect(self, *, upgrade=False):
        # mode=rw nedovolí opožděné úloze znovu založit právě smazaný soubor.
        with closing(sqlite3.connect(self.path.as_uri() + "?mode=rw", uri=True)) as db, db:
            version = db.execute("PRAGMA user_version").fetchone()[0]
            if version not in ((1, 2, 3, 4, SCHEMA) if upgrade else (SCHEMA,)) or db.execute(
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
                    db.execute(f"PRAGMA user_version={SCHEMA}")
            yield db

    def remove(self):
        if self.path.exists():
            with self.connect():
                pass
            self.path.unlink()

    def save_page(self, car: str, rows: list[JSON], cursor=None):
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
                db.execute("DELETE FROM pending WHERE rowid=? AND car=?", (rowid, car))
            else:
                boundary, skipped = None, 0
                prev = db.execute("SELECT newest FROM heads WHERE car=?", (car,)).fetchone()
                stop = prev[0] if prev else None
                newest = stamps[0].timestamp() if stamps else 0
                db.execute(
                    """INSERT INTO heads VALUES(?,?,?) ON CONFLICT(car) DO UPDATE SET
                    newest=max(newest,excluded.newest),synced=excluded.synced""",
                    (car, newest, datetime.now(UTC).timestamp()),
                )
            added = 0
            for trip, start in zip(rows, stamps, strict=True):
                if events:
                    target = obj(trip.get("Target")).get("Id")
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
                if trip.get("Deleted"):
                    db.execute("DELETE FROM trips WHERE car=? AND id=?", key)
                    continue
                end = timestamp(trip.get("EndTimestamp"))
                if trip.get("Completed") is not True or not end or end <= start:
                    continue
                info = trip_details(trip, True)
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
                        trip_distance(trip),
                        trip_litres(trip),
                        encoded,
                    ),
                )
                added += changed.rowcount
            if len(rows) >= (PAGE if cursor else HEAD) and (
                stop is None or stamps[-1].timestamp() > stop
            ):
                oldest = rows[-1][field]
                count = stamps.count(stamps[-1])
                if boundary and stamps[-1] == timestamp(boundary):
                    if not added:
                        raise MojioError("Mojio opakuje stejnou stránku.")
                    count += skipped
                if events:
                    # U událostí server podporuje jen číselné stránkování. Překryv
                    # ověřuje návaznost, když mezitím přibyla další událost.
                    count = skipped + len(rows) - 1
                db.execute("INSERT INTO pending VALUES (?,?,?,?)", (car, oldest, count, stop))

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
    ):
        where = "car=?"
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
        with self.connect() as db:
            # Filtr patří před stránkování i výběr nejnovějších 50 záznamů.
            db.execute("BEGIN")
            total = (
                db.execute(f"SELECT count(*) FROM trips WHERE {where}", args).fetchone()[0]
                if bounds is not None
                else None
            )
            rows = db.execute(
                f"SELECT info FROM trips WHERE {where} ORDER BY start DESC,id LIMIT ? OFFSET ?",
                (*args, limit + 1, offset),
            ).fetchall()
            result = []
            for (info,) in rows[:limit]:
                record = json.loads(info)
                if not include_route:
                    record.pop("start", None)
                    record.pop("end", None)
                    if not include_polyline:
                        record.pop("polyline", None)
                result.append(record)
            return {
                "trips": result,
                "more": len(rows) > limit,
                **({"total": total} if total is not None else {}),
                **self._status(db, car),
            }

    def _period_summary(self, car, now, period, limit, offset, summarize):
        dates = periods(now.date(), period == "month", limit, offset)
        edges = period_edges(dates, now.tzinfo)
        with self.connect() as db:
            db.execute("BEGIN")
            groups = [
                {"start": day.isoformat(), **summarize(db, (car, edges[i], edges[i + 1]))}
                for i, day in enumerate(dates[:-1])
            ]
            older = db.execute(
                "SELECT 1 FROM trips WHERE car=? AND start<? LIMIT 1", (car, edges[0])
            ).fetchone()
            return {"periods": groups, "more": bool(older), **self._status(db, car)}

    def consumption(self, car, now, period, limit, offset, min_km):
        def summarize(db, bounds):
            count, km, fuel, missing = db.execute(
                """
                SELECT count(fuel), sum(CASE WHEN fuel IS NOT NULL THEN km END), sum(fuel),
                       count(*)-count(fuel)
                FROM trips WHERE car=? AND start>=? AND start<? AND km>?""",
                (*bounds, min_km),
            ).fetchone()
            return {
                "count": count,
                "missing": missing,
                "distance": km,
                "litres": fuel,
                "average": 100 * fuel / km if km else None,
            }

        return self._period_summary(car, now, period, limit, offset, summarize)

    def distance(self, car, now, period, limit, offset):
        def summarize(db, bounds):
            count, km, missing = db.execute(
                """
                SELECT count(km), sum(km), count(*)-count(km)
                FROM (
                    SELECT CASE WHEN km >= 0 THEN km END AS km
                    FROM trips WHERE car=? AND start>=? AND start<?
                )""",
                bounds,
            ).fetchone()
            return {"count": count, "missing": missing, "distance": km if count or missing else 0}

        return self._period_summary(car, now, period, limit, offset, summarize)

    def save_samples(self, car, samples):
        samples = tuple(samples)
        fixes = [row[0] for row in samples if row[2] is not None and row[3] is not None]
        with self.connect() as db:
            db.executemany(
                """INSERT INTO samples(car,time,speed,lat,lon,accuracy,fuel,km,heading)
                VALUES(?,?,?,?,?,?,?,?,?)
                ON CONFLICT(car,time) DO UPDATE SET speed=coalesce(excluded.speed,speed),
                    lat=coalesce(excluded.lat,lat),lon=coalesce(excluded.lon,lon),
                    accuracy=coalesce(excluded.accuracy,accuracy),fuel=coalesce(excluded.fuel,fuel),
                    km=coalesce(excluded.km,km),heading=coalesce(excluded.heading,heading)""",
                ((car, *row) for row in samples),
            )
            if fixes:
                queue_gps_changes(db, car, min(fixes), max(fixes))

    def history(self, car, start, live=False):
        begin = start.timestamp()
        with self.connect() as db:
            result = []
            headings = []
            if live:
                end = datetime.now(UTC).timestamp()
                if not 0 <= end - begin <= 48 * 3600:
                    return {"samples": []}
                for column in ("fuel", "km"):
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
                trip = db.execute(
                    "SELECT end FROM trips WHERE car=? AND start=?", (car, begin)
                ).fetchone()
                if not trip:
                    return {"samples": []}
                end = trip[0]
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
