"""Klient českého webového portálu Mojio."""

import asyncio
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from html.parser import HTMLParser
from random import uniform
from time import monotonic
from typing import Any
from urllib.parse import parse_qs, quote, urlencode, urljoin, urlsplit

import aiohttp
from yarl import URL

IDENTITY = "https://tmobile-cz-identity.moj.io"
PORTAL = "https://tmobile-cz-web.moj.io/"
API = "https://tmobile-cz-api.moj.io/v2/"
SOCKET = "wss://tmobile-cz-api.moj.io/v2/vehicles"
AUTHORIZE = "/connect/authorize"
CALLBACK = AUTHORIZE + "/callback"
PARAMS = {
    "client_id": "d1008c4b-c09a-426d-9700-7784773dc856",
    "redirect_uri": PORTAL,
    "response_type": "token",
    "scope": "full",
    "nonce": "my-mojio",
}
RETURN_URL = CALLBACK + "?" + urlencode(PARAMS)
LOGIN_URL = IDENTITY + "/account/signinmojio?" + urlencode({"ReturnUrl": RETURN_URL})
JSON = dict[str, Any]


class MojioError(Exception):
    """Rozhraní není dostupné nebo změnilo formát odpovědi."""


class InvalidAuth(MojioError):
    """Portál odmítl přihlášení."""


class Page(list[JSON]):
    """Konec stránky může být známý i při omezení velikosti na serveru."""

    def __init__(self, items, total, skip):
        super().__init__(items)
        self.more = (
            skip + len(items) < total if type(total) is int and total >= skip + len(items) else None
        )


def retry_seconds(value: str | None) -> float:
    if not value:
        return 0
    try:
        if value.strip().isascii() and value.strip().isdigit():
            return float(int(value))
        return max(0, (parsedate_to_datetime(value) - datetime.now(UTC)).total_seconds())
    except ValueError, TypeError, OverflowError:
        return 0


class _Form(HTMLParser):
    def __init__(self) -> None:
        super().__init__()
        self.fields: dict[str, str] = {}

    def handle_starttag(self, tag, attrs):
        if tag == "input":
            field = dict(attrs)
            if name := field.get("name"):
                self.fields[name] = field.get("value") or ""


async def restrict_socket_redirects(request, handler):
    """WebSocket přenáší token v hlavičce protokolu i během navazování spojení."""
    if "Sec-WebSocket-Protocol" in request.headers and str(request.url) != SOCKET:
        raise MojioError("Neočekávané přesměrování WebSocketu.")
    return await handler(request)


def validate_trips(vehicle_id, rows):
    if any(row.get("VehicleId", vehicle_id) != vehicle_id for row in rows):
        raise MojioError("Jízda neodpovídá požadovanému vozidlu.")


class MojioClient:
    """Jedna izolovaná relace a jeden token pro všechna vozidla účtu."""

    def __init__(self, session: aiohttp.ClientSession, username: str, password: str):
        self.session = session
        self._username = username
        self._password = password
        self._lock = asyncio.Lock()
        self._token: str | None = None
        self._renew_at = 0.0
        self._auth_failed = False
        self._verify_lock = asyncio.Lock()
        self._verified_token = None
        self._verified_until = 0.0
        self._account = None
        self.deleted_vehicles = set()
        self._blocked_until = 0.0
        self._login_retry = 0.0
        self._login_failures = 0
        self._resource_retries = {}

    def retry_after(self, path="vehicles") -> float:
        return max(
            0.0,
            max(self._blocked_until, self._login_retry, self._resource_retries.get(path, (0, 0))[0])
            - monotonic(),
        )

    def _check_limit(self, path):
        if self.retry_after(path):
            raise MojioError("Další pokus o spojení s Mojio je odložený.")

    def _rate_limit(self, status, headers):
        delay = retry_seconds(headers.get("Retry-After"))
        if status == 429 or (status == 503 and delay):
            self._blocked_until = max(self._blocked_until, monotonic() + (delay or 60))
            raise MojioError("Služba Mojio dočasně omezuje požadavky.")

    async def _authorize(self, redirect: str) -> bool:
        for _ in range(5):
            target = urlsplit(urljoin(IDENTITY + "/", redirect))
            if target._replace(query="", fragment="").geturl() == PORTAL:
                fragment = parse_qs(target.fragment)
                token = fragment.get("access_token", [""])[0]
                if not token:
                    error = fragment.get("error", [""])[0]
                    if error and error not in (
                        "login_required",
                        "interaction_required",
                        "consent_required",
                    ):
                        raise MojioError("Autorizační služba nevrátila přístup k účtu.")
                    return False
                ttl = fragment.get("expires_in", [""])[0]
                if not ttl.isdigit() or int(ttl) < 1:
                    raise MojioError("Chybí platnost přihlášení.")
                self._token = token
                self._renew_at = monotonic() + max(int(ttl) - 120, int(ttl) / 2)
                return True
            if (
                target.scheme != "https"
                or target.netloc != urlsplit(IDENTITY).netloc
                or target.path not in (AUTHORIZE, CALLBACK)
            ):
                return False
            async with self.session.get(
                URL(target.geturl(), encoded=True), allow_redirects=False
            ) as response:
                self._rate_limit(response.status, response.headers)
                redirect = response.headers.get("Location")
                if not redirect or response.status not in (302, 303):
                    raise MojioError("Nepodařilo se dokončit autorizaci.")
        raise MojioError("Příliš mnoho přesměrování při autorizaci.")

    async def _login(self) -> None:
        url = URL(LOGIN_URL, encoded=True)
        async with self.session.get(url, allow_redirects=False) as response:
            self._rate_limit(response.status, response.headers)
            if response.status != 200:
                raise MojioError("Přihlašovací stránka není dostupná.")
            parser = _Form()
            parser.feed(await response.text())
        fields = parser.fields
        if fields.get("ReturnUrl") != RETURN_URL or not fields.get("__RequestVerificationToken"):
            raise MojioError("Formulář přihlášení má neznámý formát.")
        form = {
            "ReturnUrl": RETURN_URL,
            "__RequestVerificationToken": fields["__RequestVerificationToken"],
            "UserNameEmailOrPhone": self._username,
            "Password": self._password,
        }
        async with self.session.post(
            url,
            data=form,
            allow_redirects=False,
            headers={"Origin": IDENTITY, "Referer": LOGIN_URL},
        ) as response:
            self._rate_limit(response.status, response.headers)
            if response.status == 401:
                raise InvalidAuth
            if response.status in (200, 403):
                body = (await response.text()).casefold()
                if any(
                    marker in body
                    for marker in (
                        "invalid username or password",
                        "incorrect username or password",
                        "neplatné uživatelské jméno nebo heslo",
                        "nesprávné jméno nebo heslo",
                        "nesprávné uživatelské jméno nebo heslo",
                    )
                ):
                    raise InvalidAuth
                raise MojioError("Portál nepotvrdil přihlášení.")
            redirect = response.headers.get("Location")
            if response.status not in (302, 303) or not redirect:
                raise MojioError("Portál nemohl zpracovat přihlášení.")
        if not await self._authorize(redirect):
            raise MojioError("Přihlášení nebylo dokončeno.")

    async def _access_token(self) -> str:
        async with self._lock:
            if self._auth_failed:
                raise InvalidAuth
            self._check_limit("login")
            if self._token and monotonic() < self._renew_at:
                return self._token
            try:
                async with asyncio.timeout(30):
                    silent = AUTHORIZE + "?" + urlencode({**PARAMS, "prompt": "none"})
                    if not self._token or not await self._authorize(silent):
                        self.session.cookie_jar.clear()
                        await self._login()
            except InvalidAuth:
                self._auth_failed = True
                raise
            except aiohttp.ClientError, TimeoutError, ValueError, OverflowError, MojioError:
                self._login_failures = min(self._login_failures + 1, 7)
                self._login_retry = monotonic() + min(300, 5 * 2 ** (self._login_failures - 1))
                raise MojioError("Spojení s přihlašovací službou selhalo.") from None
            self._login_failures = 0
            self._login_retry = 0.0
            if not self._token:
                raise MojioError("Přihlášení nebylo dokončeno.")
            return self._token

    def _expire(self, token: str) -> None:
        if self._token == token:
            self._renew_at = 0

    async def _verify_access(self, token: str):
        """Samotné odmítnutí doplňkového zdroje neprokazuje chybu celého účtu."""
        async with self._verify_lock:
            if self._verified_token == token and monotonic() < self._verified_until:
                return
            uid = await self.account_id()
            if self._account and uid != self._account:
                self._auth_failed = True
                raise InvalidAuth
            self._verified_token = self._token
            self._verified_until = monotonic() + 60

    async def _get(self, path: str, **params) -> JSON:
        self._check_limit(path)
        try:
            result = await self._request(path, params)
        except InvalidAuth:
            raise
        except MojioError:
            failures = min(self._resource_retries.get(path, (0, 0))[1] + 1, 7)
            delay = min(300, 5 * 2 ** (failures - 1) * uniform(1, 1.1))
            self._resource_retries[path] = (monotonic() + delay, failures)
            raise
        self._resource_retries.pop(path, None)
        return result

    async def _request(self, path: str, params: JSON) -> JSON:
        for attempt in range(2):
            token = await self._access_token()
            try:
                async with self.session.get(
                    API + path,
                    params=params,
                    allow_redirects=False,
                    headers={"Authorization": "Bearer " + token, "Accept-Language": "cs"},
                    timeout=aiohttp.ClientTimeout(total=15),
                ) as response:
                    self._rate_limit(response.status, response.headers)
                    if response.status == 401:
                        if not attempt:
                            self._expire(token)
                            continue
                        break
                    if response.status != 200:
                        raise MojioError(f"Rozhraní vrátilo HTTP {response.status}.")
                    payload = await response.json()
                    if not isinstance(payload, dict):
                        raise MojioError("Neznámý formát odpovědi.")
                    return payload
            except aiohttp.ClientError, TimeoutError, ValueError:
                raise MojioError("Data z Mojio se nepodařilo načíst.") from None
        if path == "me":
            self._auth_failed = True
            raise InvalidAuth
        await self._verify_access(token)
        raise MojioError("Mojio odmítlo přístup k požadovaným datům.")

    async def _list(self, path: str, top: int, **params) -> list[JSON]:
        payload = await self._get(path, top=top, **params)
        items = payload.get("Data")
        if not isinstance(items, list) or not all(isinstance(item, dict) for item in items):
            raise MojioError("Neznámý formát seznamu.")
        return Page(items, payload.get("TotalRows"), int(params.get("skip", 0)))

    async def account_id(self) -> str:
        uid = (await self._get("me")).get("Id")
        if not isinstance(uid, str) or not uid:
            raise MojioError("Chybí identifikátor účtu.")
        if self._account is None:
            self._account = uid
        return uid

    async def vehicles(self) -> list[JSON]:
        vehicles = await self._list("vehicles", 999)
        if any(not isinstance(v.get("Id"), str) or not v["Id"] for v in vehicles):
            raise MojioError("Chybí identifikátor vozidla.")
        if len({v["Id"] for v in vehicles}) != len(vehicles) or any(
            v.get("Deleted") is not None and type(v["Deleted"]) is not bool for v in vehicles
        ):
            raise MojioError("Nejednoznačný seznam vozidel.")
        if getattr(vehicles, "more", False):
            raise MojioError("Mojio nevrátilo všechna vozidla.")
        self.deleted_vehicles = {v["Id"] for v in vehicles if v.get("Deleted")}
        return [v for v in vehicles if not v.get("Deleted")]

    async def devices(self) -> list[JSON]:
        rows = await self._list("mojios", 50)
        if getattr(rows, "more", False) or any(not isinstance(row.get("Id"), str) for row in rows):
            raise MojioError("Neúplný seznam adaptérů.")
        return rows

    async def activities(self, count: int = 100, *, skip: int = 0) -> list[JSON]:
        return await self._list("vehicles/activities", count, skip=skip, orderby="Published desc")

    async def trips(
        self, vehicle_id: str, count: int = 2, *, before: str | None = None, skip: int = 0
    ) -> list[JSON]:
        params = {"orderby": "StartTimestamp desc"}
        if before is not None:
            # Mojio používá lte. Přeskočíme jen již načtené záznamy se shodným časem.
            params.update(filter=f"StartTimestamp lte '{before}'", skip=str(skip))
        rows = await self._list(f"vehicles/{quote(vehicle_id, safe='')}/trips", count, **params)
        validate_trips(vehicle_id, rows)
        return rows

    async def connect(self) -> aiohttp.ClientWebSocketResponse:
        token = await self._access_token()
        try:
            async with asyncio.timeout(15):
                return await self.session.ws_connect(
                    SOCKET, protocols=(token,), origin=PORTAL.rstrip("/"), heartbeat=45
                )
        except aiohttp.WSServerHandshakeError as err:
            self._rate_limit(err.status, err.headers or {})
            if err.status == 401:
                self._expire(token)
            raise MojioError(f"WebSocket vrátil HTTP {err.status}.") from None
