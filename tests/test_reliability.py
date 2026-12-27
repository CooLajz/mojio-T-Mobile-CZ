"""Výpadky přihlášení, částečná měření a souběhy při ukládání."""

import asyncio
import sqlite3
from datetime import UTC, datetime, timedelta
from email.utils import format_datetime
from html import escape
from pathlib import Path
from tempfile import TemporaryDirectory
from types import SimpleNamespace
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import AsyncMock, MagicMock, patch

import aiohttp
from aiohttp import web
from aiohttp.test_utils import TestServer

from custom_components.chytre_auto import api
from custom_components.chytre_auto.archive import Archive, samples
from custom_components.chytre_auto.coordinator import concurrent_snapshot, merge_vehicle
from custom_components.chytre_auto.data import Car, timestamp


class TransportTest(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.requests = []
        self.responses = {}
        app = web.Application()

        async def handler(request):
            self.requests.append(request.path)
            if request.path == "/login" and request.method == "GET":
                return web.Response(
                    text=(
                        f'<input name="ReturnUrl" value="{escape(api.RETURN_URL)}">'
                        '<input name="__RequestVerificationToken" value="demo">'
                    )
                )
            return self.responses[request.path]()

        app.router.add_route("*", "/{resource:.*}", handler)
        server = await self.enterAsyncContext(TestServer(app))
        session = await self.enterAsyncContext(aiohttp.ClientSession())
        self.enterContext(patch.object(api, "API", str(server.make_url("/"))))
        self.enterContext(patch.object(api, "LOGIN_URL", str(server.make_url("/login"))))
        self.clock = self.enterContext(patch.object(api, "monotonic", return_value=1000))
        self.client = api.MojioClient(session, "demo", "test")

    def authenticated(self):
        self.client._token = "demo"
        self.client._renew_at = 9999

    async def test_login_outage_is_shared_and_retries(self):
        self.responses["/login"] = lambda: web.Response(text="Údržba")
        results = await asyncio.gather(
            *(self.client._access_token() for _ in range(5)), return_exceptions=True
        )
        self.assertTrue(all(type(e) is api.MojioError for e in results))
        self.assertEqual(len(self.requests), 2)
        self.clock.return_value += 6
        self.responses["/login"] = lambda: web.Response(
            status=302, headers={"Location": api.PORTAL + "#error=temporarily_unavailable"}
        )
        with self.assertRaises(api.MojioError):
            await self.client._access_token()
        self.assertFalse(self.client._auth_failed)
        self.clock.return_value += 12
        self.responses["/login"] = lambda: web.Response(status=401)
        for _ in range(2):
            with self.assertRaises(api.InvalidAuth):
                await self.client._access_token()
        self.assertEqual(len(self.requests), 6)

    async def test_rate_limit_shared_across_paths(self):
        self.authenticated()
        self.responses["/vehicles"] = lambda: web.Response(
            status=429, headers={"Retry-After": "600"}
        )
        self.responses["/mojios"] = lambda: web.json_response({"Data": []})
        with self.assertRaises(api.MojioError):
            await self.client.vehicles()
        self.clock.return_value += 599
        with self.assertRaises(api.MojioError):
            await self.client.devices()
        self.assertEqual(self.requests, ["/vehicles"])
        self.clock.return_value += 1
        self.assertEqual(await self.client.devices(), [])

    async def test_supplemental_401_checks_account_and_preserves_vehicles(self):
        self.authenticated()
        self.client._authorize = AsyncMock(return_value=False)
        self.client._login = AsyncMock(side_effect=self.authenticated)
        self.responses["/me"] = lambda: web.json_response({"Id": "account"})
        self.responses["/vehicles/activities"] = lambda: web.Response(status=401)
        self.responses["/vehicles"] = lambda: web.json_response({"Data": [{"Id": "car"}]})
        with self.assertRaises(api.MojioError) as err:
            await self.client.activities()
        self.assertNotIsInstance(err.exception, api.InvalidAuth)
        self.assertEqual(await self.client.vehicles(), [{"Id": "car"}])
        self.assertEqual(self.requests, ["/vehicles/activities"] * 2 + ["/me", "/vehicles"])

    async def test_retry_after_date_and_ambiguous_vehicle_list(self):
        self.authenticated()
        until = format_datetime(datetime.now(UTC) + timedelta(minutes=3), usegmt=True)
        self.responses["/mojios"] = lambda: web.Response(status=503, headers={"Retry-After": until})
        with self.assertRaises(api.MojioError):
            await self.client.devices()
        self.assertGreater(self.client.retry_after("socket"), 175)
        self.assertLessEqual(self.client.retry_after(), 180)
        self.clock.return_value += 181
        for items in ([{"Id": "car", "Deleted": "false"}], [{"Id": "car"}, {"Id": "car"}]):
            self.responses["/vehicles"] = lambda data=items: web.json_response({"Data": data})
            with self.assertRaises(api.MojioError):
                await self.client.vehicles()
        self.assertFalse(self.client.deleted_vehicles)

    async def test_pagination_hint_and_mismatched_vehicle(self):
        self.authenticated()
        self.responses["/vehicles/car/trips"] = lambda: web.json_response(
            {"Data": [{"Id": "trip", "VehicleId": "car"}], "TotalRows": 2}
        )
        self.assertTrue((await self.client.trips("car")).more)
        self.responses["/vehicles/car/trips"] = lambda: web.json_response(
            {"Data": [{"Id": "trip", "VehicleId": "other"}]}
        )
        with self.assertRaises(api.MojioError):
            await self.client.trips("car")


def reading(i):
    stamp = datetime(2026, 1, 1, tzinfo=UTC)
    return Car(
        {
            "Id": "car",
            "Location": {"Lat": 49, "Lng": 15, "Heading": 90, "Timestamp": stamp.isoformat()},
            "Speed": {
                "Timestamp": (stamp + timedelta(seconds=i)).isoformat(),
                "Unit": "KilometersPerHour",
                "Value": 45,
            },
            "VirtualFuelConsumption": {
                "Timestamp": stamp.isoformat(),
                "Value": 18,
                "Unit": "Liters",
            },
            "Odometer": {"Timestamp": stamp.isoformat(), "Value": 12, "Unit": "Kilometers"},
        },
        {},
        {},
        {},
    )


class MeasurementsTest(TestCase):
    def test_partial_readings_do_not_retime_or_overwrite(self):
        first = reading(0)
        data = first.vehicle
        for diff in (
            {"Speed": {"Value": 78}},
            {"Speed": {"Timestamp": "2026-01-01T00:00:30Z"}},
            {"Location": {"Lat": 50, "Timestamp": "2026-01-01T00:00:30Z"}},
            {"VirtualFuelConsumption": {"Value": 19}},
            {"Odometer": {"Value": 13}},
        ):
            data = merge_vehicle(data, diff, partial=True)
            self.assertEqual(list(samples(Car(data, {}, {}, {}))), list(samples(first)))
        corrected = merge_vehicle(
            data, {"Speed": {"Value": 60, "Timestamp": data["Speed"]["Timestamp"]}}, partial=True
        )
        self.assertEqual(Car(corrected, {}, {}, {}).values["speed"], 60)
        self.assertIsNone(timestamp("0001-01-01T00:00:00+01:00"))

    def test_rest_and_websocket_have_independent_fields(self):
        first = reading(0).vehicle
        live = merge_vehicle(first, {"Battery": {"Value": 13, "Unit": "Volts"}}, partial=True)
        rest = {
            **reading(5).vehicle,
            "VehicleStatus": {"Value": "Driving"},
            "LastContactTime": datetime.now(UTC).isoformat(),
        }
        result = Car(concurrent_snapshot(first, live, rest), {}, {}, {})
        self.assertTrue(result.values["driving"])
        self.assertEqual(result.values["battery"], 13)
        self.assertEqual(result.values["speed_time"], timestamp(rest["Speed"]["Timestamp"]))


class FlushTest(IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        root = Path(self.enterContext(TemporaryDirectory()))
        loop = asyncio.get_running_loop()
        hass = SimpleNamespace(
            loop=loop,
            config=SimpleNamespace(path=lambda *args: str(root.joinpath(*args))),
            async_add_executor_job=lambda fn, *args: loop.run_in_executor(None, fn, *args),
        )
        entry = SimpleNamespace(unique_id="demo", domain="demo", entry_id="one")
        self.archive = Archive(hass, entry, MagicMock())
        await self.archive.prepare()
        self.addAsyncCleanup(self.archive.close)

    async def test_repeated_channels_and_delayed_retry(self):
        a = self.archive
        for i in range(100):
            a.capture("car", reading(i))
        self.assertEqual(len(a._buffer["car"]), 104)
        a._timer.cancel()
        a._timer = None
        with (
            patch.object(a.store, "save_samples", side_effect=sqlite3.OperationalError("busy")),
            self.assertLogs("custom_components.chytre_auto.archive", level="WARNING"),
        ):
            await a.flush()
        self.assertTrue(a.status("car")["write_error"])
        self.assertIsNotNone(a._timer)
        await a.flush()
        self.assertFalse(a.status("car")["write_error"])
        self.assertFalse(a._buffer)
        with a.store.connect() as db:
            self.assertEqual(db.execute("SELECT COUNT(*) FROM samples").fetchone()[0], 100)

    async def test_cancellation_and_second_reader_wait_for_both_cars(self):
        a = self.archive
        a.capture("car", reading(0))
        a.capture("other", reading(1))
        async with a._lock:
            first = asyncio.create_task(a.flush())
            await asyncio.sleep(0)
            self.assertFalse(a._buffer)
            second = asyncio.create_task(a.flush())
            first.cancel()
            await asyncio.sleep(0)
            self.assertFalse(second.done())
        with self.assertRaises(asyncio.CancelledError):
            await first
        await second
        with a.store.connect() as db:
            self.assertEqual(db.execute("SELECT COUNT(DISTINCT car) FROM samples").fetchone()[0], 2)

    async def test_failed_creation_leaves_no_archive(self):
        store = self.archive.store
        store.remove()
        with (
            patch(
                "custom_components.chytre_auto.trip_store.create_heatmap_schema",
                side_effect=sqlite3.OperationalError("full"),
            ),
            self.assertRaises(sqlite3.OperationalError),
        ):
            store.prepare()
        self.assertFalse(store.path.exists())
        store.prepare()
        self.assertTrue(store.path.exists())
