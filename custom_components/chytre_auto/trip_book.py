"""Úpravy knihy jízd nad původními záznamy Mojio."""

import json
import re
from datetime import UTC, datetime
from itertools import pairwise
from uuid import uuid4

BOOK_SCHEMA = """
CREATE TABLE book_journeys (
    car TEXT NOT NULL, id TEXT NOT NULL, name TEXT NOT NULL, PRIMARY KEY(car,id)
);
CREATE TABLE book_members (
    car TEXT NOT NULL, trip TEXT NOT NULL, journey TEXT NOT NULL, PRIMARY KEY(car,trip)
);
CREATE INDEX book_by_journey ON book_members(car,journey);
CREATE TABLE book_hidden (car TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY(car,id));
CREATE TABLE book_tags (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, normalized TEXT NOT NULL UNIQUE, color TEXT NOT NULL
);
CREATE TABLE book_labels (
    car TEXT NOT NULL, trip TEXT NOT NULL, tag TEXT NOT NULL, PRIMARY KEY(car,trip,tag)
);
CREATE TABLE book_visibility (car TEXT PRIMARY KEY, revision INTEGER NOT NULL);
CREATE TABLE book_pause_names (
    car TEXT NOT NULL, journey TEXT NOT NULL, after_trip TEXT NOT NULL, name TEXT NOT NULL,
    PRIMARY KEY(car,journey,after_trip)
);
CREATE VIEW book_excluded AS
    SELECT car,id FROM book_hidden
    UNION ALL SELECT m.car,m.trip FROM book_members m JOIN book_hidden h
        ON h.car=m.car AND h.id=m.journey;
CREATE VIEW book_legs AS
    SELECT t.*,m.journey FROM trips t JOIN book_members m ON m.car=t.car AND m.trip=t.id
    WHERE NOT EXISTS (SELECT 1 FROM book_excluded h WHERE h.car=t.car AND h.id=t.id);
CREATE VIEW book_entries AS
    SELECT t.*,CASE WHEN fuel IS NOT NULL THEN km END AS fuel_km,0 AS joined
    FROM trips t
    WHERE NOT EXISTS (SELECT 1 FROM book_hidden h WHERE h.car=t.car AND h.id=t.id)
      AND NOT EXISTS (SELECT 1 FROM book_members m WHERE m.car=t.car AND m.trip=t.id)
    UNION ALL
    SELECT t.car,t.journey,min(t.start),max(t.end),sum(t.km),sum(t.fuel),NULL,
           sum(CASE WHEN t.fuel IS NOT NULL THEN t.km END),1
    FROM book_legs t GROUP BY t.car,t.journey;
"""


def create_book_schema(db):
    for statement in BOOK_SCHEMA.split(";"):
        if statement.strip():
            db.execute(statement)
    db.execute("ALTER TABLE heat_state ADD COLUMN visibility INTEGER NOT NULL DEFAULT 0")


def labels(db):
    return [
        {"id": tag, "name": name, "color": color}
        for tag, name, color in db.execute(
            "SELECT id,name,color FROM book_tags ORDER BY normalized"
        )
    ]


def visibility(db, car):
    row = db.execute("SELECT revision FROM book_visibility WHERE car=?", (car,)).fetchone()
    return row[0] if row else 0


def tag_condition(tag, *, parts=False):
    if tag is None:
        return "", ()
    trip = "e.id"
    if parts:
        # Filtr v editoru odpovídá řádku knihy, i když jde o část spojené jízdy.
        trip = """coalesce((SELECT m.journey FROM book_members m
                  WHERE m.car=e.car AND m.trip=e.id), e.id)"""
    return (
        f""" AND (EXISTS (SELECT 1 FROM book_labels l
                   WHERE l.car=e.car AND l.trip={trip} AND l.tag=?)
            OR EXISTS (SELECT 1 FROM book_legs p JOIN book_labels l
                   ON l.car=p.car AND l.trip=p.id
                   WHERE p.car=e.car AND p.journey={trip} AND l.tag=?))""",
        (tag, tag),
    )


def original_ids(db, car, journey):
    return [
        row[0]
        for row in db.execute(
            """SELECT t.id FROM trips t JOIN book_members m ON m.car=t.car AND t.id=m.trip
            WHERE t.car=? AND m.journey=? ORDER BY t.start,t.id""",
            (car, journey),
        )
    ]


def legs(db, car, journey, hidden=False):
    table = (
        "trips t JOIN book_members m ON m.car=t.car AND t.id=m.trip" if hidden else "book_legs t"
    )
    owner = "m.journey" if hidden else "t.journey"
    return db.execute(
        f"""SELECT t.id,t.start,t.end,t.km,t.fuel,t.info
        FROM {table} WHERE t.car=? AND {owner}=? ORDER BY t.start,t.id""",
        (car, journey),
    ).fetchall()


def trip_tags(db, car, trip, parts=()):
    return [
        row[0]
        for row in db.execute(
            f"""SELECT DISTINCT tag FROM book_labels
            WHERE car=? AND trip IN ({",".join("?" for _ in range(len(parts) + 1))}) ORDER BY tag""",
            (car, trip, *parts),
        )
    ]


def iso(stamp):
    return datetime.fromtimestamp(stamp, UTC).isoformat()


def journey_record(db, car, journey, rows):
    name = db.execute(
        "SELECT name FROM book_journeys WHERE car=? AND id=?", (car, journey)
    ).fetchone()[0]
    details = [json.loads(row[5]) for row in rows]
    distance = [row[3] for row in rows if row[3] is not None]
    covered = [row for row in rows if row[4] is not None]
    litres = sum(row[4] for row in covered) if covered else None
    fuel_km = sum(row[3] or 0 for row in covered)
    km = sum(distance) if distance else None
    duration = sum(
        info.get("trip_duration") or row[2] - row[1]
        for row, info in zip(rows, details, strict=True)
    )
    speeds = [info["trip_max_speed"] for info in details if info.get("trip_max_speed") is not None]
    return {
        "trip_id": journey,
        "journey_name": name,
        "parts": original_ids(db, car, journey),
        "visible_part_ids": [row[0] for row in rows],
        "visible_parts": len(rows),
        "fuel_parts": len(covered),
        "fuel_distance": fuel_km,
        "completed": True,
        "trip_start": iso(rows[0][1]),
        "trip_end": iso(rows[-1][2]),
        "start": details[0].get("start"),
        "end": details[-1].get("end"),
        "trip_duration": duration,
        "elapsed_duration": rows[-1][2] - rows[0][1],
        "trip_distance": km,
        "trip_fuel_used": litres,
        "trip_consumption": round(100 * litres / fuel_km, 2) if fuel_km else None,
        "trip_average_speed": round(3600 * km / duration, 2)
        if km is not None and duration
        else None,
        "trip_max_speed": max(speeds, default=None),
        "tag_ids": trip_tags(db, car, journey, [row[0] for row in rows]),
        "own_tag_ids": trip_tags(db, car, journey),
    }


def _name(value):
    name = (value or "").strip()
    if not name or len(name) > 80:
        raise ValueError("Zadejte název o délce 1 až 80 znaků.")
    return name


def _validate_parts(db, car, target, ids):
    if not 2 <= len(ids) <= 100 or len(set(ids)) != len(ids):
        raise ValueError("Vyberte 2 až 100 různých dokončených jízd.")
    selected = db.execute(
        f"""SELECT t.id,t.start,t.end,m.journey,h.id FROM trips t
        LEFT JOIN book_members m ON m.car=t.car AND m.trip=t.id
        LEFT JOIN book_hidden h ON h.car=t.car AND h.id=t.id
        WHERE t.car=? AND t.id IN ({",".join("?" for _ in ids)}) ORDER BY t.start,t.id""",
        (car, *ids),
    ).fetchall()
    if len(selected) != len(ids) or any(
        (owner and owner != target) or (hidden and owner != target)
        for _, _, _, owner, hidden in selected
    ):
        raise ValueError("Vyberte dostupné jízdy tohoto vozidla mimo ostatní spojené jízdy.")
    if any(left[2] > right[1] for left, right in pairwise(selected)):
        raise ValueError("Vybrané jízdy se časově překrývají.")
    return [row[0] for row in selected]


def _queue_visibility(db, car, ids):
    if not ids:
        return False
    db.execute(
        """INSERT INTO book_visibility VALUES (?,1)
        ON CONFLICT(car) DO UPDATE SET revision=revision+1""",
        (car,),
    )
    db.executemany(
        """INSERT INTO heat_dirty VALUES (?,?,1)
        ON CONFLICT(car,id) DO UPDATE SET revision=revision+1""",
        ((car, trip) for trip in ids),
    )
    return True


def _validate_book_ids(db, car, trips):
    ids = set(trips)
    if not 1 <= len(ids) <= 100:
        raise ValueError("Vyberte 1 až 100 jízd.")
    for trip in ids:
        if not db.execute(
            """SELECT 1 FROM trips WHERE car=? AND id=?
            UNION ALL SELECT 1 FROM book_journeys WHERE car=? AND id=?""",
            (car, trip, car, trip),
        ).fetchone():
            raise ValueError("Některá vybraná jízda tohoto vozidla nebyla nalezena.")
    return ids


def _set_visibility(db, car, operation, target, trips):
    ids = _validate_book_ids(
        db, car, (target,) if target is not None or operation == "restore" else trips
    )
    statement = (
        "INSERT OR IGNORE INTO book_hidden VALUES (?,?)"
        if operation == "hide"
        else "DELETE FROM book_hidden WHERE car=? AND id=?"
    )
    affected = set()
    for trip in ids:
        if db.execute(statement, (car, trip)).rowcount:
            affected.update(original_ids(db, car, trip) or [trip])
    result = {"id": target} if target is not None else {"count": len(ids)}
    return result, _queue_visibility(db, car, affected)


def _apply_tags(db, car, trips, tags, remove_tags):
    ids = _validate_book_ids(db, car, trips)
    additions, removals = set(tags), set(remove_tags)
    available = {row["id"] for row in labels(db)}
    if not available.issuperset(additions | removals) or additions & removals:
        raise ValueError("Změny štítků nejsou platné.")
    db.executemany(
        "DELETE FROM book_labels WHERE car=? AND trip=? AND tag=?",
        ((car, trip, tag) for trip in ids for tag in removals),
    )
    db.executemany(
        "INSERT OR IGNORE INTO book_labels VALUES (?,?,?)",
        ((car, trip, tag) for trip in ids for tag in additions),
    )
    return {"count": len(ids)}, False


def edit(
    db,
    car,
    operation,
    target=None,
    trips=(),
    name=None,
    color=None,
    tags=(),
    after=None,
    remove_tags=(),
):
    if operation == "apply_tags":
        return _apply_tags(db, car, trips, tags, remove_tags)
    if operation in ("hide", "restore"):
        return _set_visibility(db, car, operation, target, trips)
    if operation == "save_tag":
        name = _name(name)
        if not re.fullmatch(r"#[a-fA-F0-9]{6}", color or ""):
            raise ValueError("Vyberte barvu štítku.")
        if target and not db.execute("SELECT 1 FROM book_tags WHERE id=?", (target,)).fetchone():
            raise ValueError("Štítek nebyl nalezen.")
        if db.execute(
            "SELECT 1 FROM book_tags WHERE normalized=? AND id<>?",
            (name.casefold(), target or ""),
        ).fetchone():
            raise ValueError("Štítek s tímto názvem již existuje.")
        target = target or uuid4().hex
        db.execute(
            """INSERT INTO book_tags VALUES (?,?,?,?)
            ON CONFLICT(id) DO UPDATE SET name=excluded.name,
                normalized=excluded.normalized,color=excluded.color""",
            (target, name, name.casefold(), color.lower()),
        )
        return {"id": target, "tags": labels(db)}, False
    if operation == "delete_tag":
        if not db.execute("DELETE FROM book_tags WHERE id=?", (target,)).rowcount:
            raise ValueError("Štítek nebyl nalezen.")
        db.execute("DELETE FROM book_labels WHERE tag=?", (target,))
        return {"id": target, "tags": labels(db)}, False
    is_journey = bool(
        db.execute("SELECT 1 FROM book_journeys WHERE car=? AND id=?", (car, target)).fetchone()
    )
    if (
        operation != "join"
        and not is_journey
        and not db.execute("SELECT 1 FROM trips WHERE car=? AND id=?", (car, target)).fetchone()
    ):
        raise ValueError("Jízda tohoto vozidla nebyla nalezena.")
    if operation in ("edit_journey", "unjoin", "name_pause") and not is_journey:
        raise ValueError("Tato operace vyžaduje spojenou jízdu.")
    affected = []
    if operation in ("join", "edit_journey"):
        previous = original_ids(db, car, target) if is_journey else []
        ids = _validate_parts(db, car, target if is_journey else None, trips)
        target = target if is_journey else "journey:" + uuid4().hex
        db.execute(
            """INSERT INTO book_journeys VALUES (?,?,?)
            ON CONFLICT(car,id) DO UPDATE SET name=excluded.name""",
            (car, target, _name(name)),
        )
        db.execute("DELETE FROM book_members WHERE car=? AND journey=?", (car, target))
        db.executemany(
            "INSERT INTO book_members VALUES (?,?,?)", ((car, part, target) for part in ids)
        )
        if db.execute("SELECT 1 FROM book_hidden WHERE car=? AND id=?", (car, target)).fetchone():
            affected = set(previous).symmetric_difference(ids)
    elif operation == "unjoin":
        if db.execute("DELETE FROM book_hidden WHERE car=? AND id=?", (car, target)).rowcount:
            affected = original_ids(db, car, target)
            # Rozpojením skryté cesty se její části neobjeví bez výslovného obnovení.
            db.executemany(
                "INSERT OR IGNORE INTO book_hidden VALUES (?,?)", ((car, part) for part in affected)
            )
            affected = []
        for table, field in (
            ("book_members", "journey"),
            ("book_pause_names", "journey"),
            ("book_labels", "trip"),
            ("book_journeys", "id"),
        ):
            db.execute(f"DELETE FROM {table} WHERE car=? AND {field}=?", (car, target))
    elif operation == "set_tags":
        available = {row["id"] for row in labels(db)}
        if not available.issuperset(tags):
            raise ValueError("Některý štítek nebyl nalezen.")
        db.execute("DELETE FROM book_labels WHERE car=? AND trip=?", (car, target))
        db.executemany(
            "INSERT INTO book_labels VALUES (?,?,?)", ((car, target, tag) for tag in set(tags))
        )
    elif operation == "name_pause":
        if after not in original_ids(db, car, target)[:-1]:
            raise ValueError("Zastávka nebyla nalezena.")
        if name and name.strip():
            db.execute(
                """INSERT INTO book_pause_names VALUES (?,?,?,?)
                ON CONFLICT(car,journey,after_trip) DO UPDATE SET name=excluded.name""",
                (car, target, after, _name(name)),
            )
        else:
            db.execute(
                "DELETE FROM book_pause_names WHERE car=? AND journey=? AND after_trip=?",
                (car, target, after),
            )
    else:
        raise ValueError("Neznámá úprava knihy jízd.")
    return {"id": target}, _queue_visibility(db, car, affected)
