"""Regresní testy nad smyšlenými údaji, bez připojení k Mojio."""

import asyncio
from datetime import UTC, datetime, timedelta
from time import monotonic
from unittest import IsolatedAsyncioTestCase, TestCase
from unittest.mock import AsyncMock, MagicMock

from homeassistant.exceptions import ConfigEntryAuthFailed

from custom_components.chytre_auto.api import InvalidAuth, MojioClient
from custom_components.chytre_auto.coordinator import (
    ChytreAutoCoordinator,
    merge_vehicle,
)
from custom_components.chytre_auto.data import (
    Car,
    activities_by_car,
    coordinates,
    driving,
    moving,
    trip_details,
    trip_values,
)

NOW = datetime(2026, 12, 1, 12, tzinfo=UTC)
EARLIER = (NOW - timedelta(minutes=7)).isoformat()


class VehicleTest(TestCase):
    def test_rounding_noise_while_parked(self):
        vehicle = {
            "ParkedState": {"Value": True},
            "Speed": {"Value": 1.4e-10, "Unit": "KilometersPerHour"},
        }
        values = Car(vehicle, {}, {}, {}).values
        self.assertEqual(values["speed"], 0)
        self.assertIs(values["moving"], False)
        self.assertIs(values["driving"], False)
        self.assertIsNone(values["ignition"])

    def test_trip_waiting_for_traffic_and_lost_contact(self):
        vehicle = {
            "LastContactTime": NOW.isoformat(),
            "VehicleStatus": {"Value": "Driving"},
            "Speed": {"Value": 0, "Unit": "KilometersPerHour", "Timestamp": NOW.isoformat()},
        }
        self.assertTrue(driving(vehicle, NOW))
        self.assertFalse(moving(vehicle, NOW))
        later = NOW + timedelta(minutes=6)
        self.assertIsNone(driving(vehicle, later))
        self.assertIsNone(moving(vehicle, later))

    def test_invalid_location(self):
        for location in ({"Lat": 0, "Lng": 0}, {"Lat": 93, "Lng": 16}, {"Lat": 49}):
            self.assertEqual(coordinates(location), (None, None))
        self.assertEqual(coordinates({"Lat": 0, "Lng": 4}), (0, 4))

    def test_partial_push_and_delayed_rest(self):
        previous = {
            "Id": "car",
            "Battery": {"Value": 12, "BaseValue": 12, "BaseUnit": "Volts", "Unit": "Volts"},
            "Location": {"Lat": 49, "Lng": 16, "Timestamp": NOW.isoformat()},
            "LastModified": NOW.isoformat(),
        }
        fresh = merge_vehicle(
            previous,
            {
                "Battery": {"Value": 13},
                "Location": {"Lat": 48, "Lng": 15, "Timestamp": EARLIER},
            },
            partial=True,
        )
        self.assertEqual(Car(fresh, {}, {}, {}).values["battery"], 13)
        self.assertEqual(fresh["Location"], previous["Location"])
        self.assertEqual(previous["Battery"]["Value"], 12)
        stale = {"Id": "car", "LastModified": EARLIER}
        self.assertIs(merge_vehicle(fresh, stale, partial=False), fresh)

    def test_trip_metrics_and_explicit_route(self):
        trip = {
            "Duration": "00:30:00.000",
            "Distance": {"BaseValue": 12000, "BaseUnit": "Meters"},
            "FuelEfficiency": {"Value": 12.5, "Unit": "KilometerPerLiter"},
            "IdleEvents": [{"IdleState": {"Duration": {"Unit": "Milliseconds", "Value": 1500}}}],
            "HarshEvents": [{"HarshEventState": {"EventType": "Turning"}}],
            "Polyline": "test",
            "StartLocation": {"Lat": 49, "Lng": 16},
        }
        values = trip_details(trip, False)
        self.assertNotIn("polyline", values)
        self.assertNotIn("start", values)
        self.assertEqual(values["trip_average_speed"], 24)
        self.assertEqual(values["trip_consumption"], 8)
        self.assertEqual(values["trip_idle_duration"], 1.5)
        self.assertEqual(values["trip_harsh_brakes"], 0)
        self.assertEqual(values["trip_harsh_turns"], 1)
        self.assertEqual(trip_details(trip, True)["polyline"], "test")
        self.assertIsNone(trip_values({})["trip_harsh_brakes"])

    def test_activities_only_for_target_car(self):
        result = activities_by_car(
            [
                {"Target": {"Id": "a"}, "Published": EARLIER},
                {"Target": {"Id": "b"}},
                {"Target": None},
                {"Target": {"Id": "a"}, "Published": NOW.isoformat()},
            ]
        )
        self.assertEqual(result["a"][0]["Published"], NOW.isoformat())
        self.assertEqual(len(result["b"]), 1)


class AuthenticationTest(IsolatedAsyncioTestCase):
    async def test_only_one_login_on_expiry(self):
        client = MojioClient(MagicMock(), "demo", "test")
        client._token = "old"
        client._authorize = AsyncMock(return_value=False)

        async def login():
            await asyncio.sleep(0)
            client._token = "new"
            client._renew_at = monotonic() + 100

        client._login = AsyncMock(side_effect=login)
        tokens = await asyncio.gather(*(client._access_token() for _ in range(5)))
        self.assertEqual(tokens, ["new"] * 5)
        client._authorize.assert_awaited_once()
        client._login.assert_awaited_once()

    async def test_rejected_credentials_stop_automatic_attempts(self):
        client = MojioClient(MagicMock(), "demo", "test")
        client._login = AsyncMock(side_effect=InvalidAuth)
        for _ in range(2):
            with self.assertRaises(InvalidAuth):
                await client._access_token()
        client._login.assert_awaited_once()

    async def test_account_mismatch_requires_reauthentication(self):
        coordinator = MagicMock()
        coordinator.client.account_id = AsyncMock(return_value="other")
        coordinator.config_entry.unique_id = "original"
        with self.assertRaises(ConfigEntryAuthFailed):
            await ChytreAutoCoordinator._async_setup(coordinator)
