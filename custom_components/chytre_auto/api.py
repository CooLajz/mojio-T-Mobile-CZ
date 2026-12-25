"""Klient českého webového portálu Mojio."""

import asyncio
from html.parser import HTMLParser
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

    async def _authorize(self, redirect: str) -> bool:
        for _ in range(5):
            target = urlsplit(urljoin(IDENTITY + "/", redirect))
            if target._replace(query="", fragment="").geturl() == PORTAL:
                fragment = parse_qs(target.fragment)
                token = fragment.get("access_token", [""])[0]
                if not token:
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
                redirect = response.headers.get("Location")
                if not redirect or response.status not in (302, 303):
                    raise MojioError("Nepodařilo se dokončit autorizaci.")
        raise MojioError("Příliš mnoho přesměrování při autorizaci.")

    async def _login(self) -> None:
        url = URL(LOGIN_URL, encoded=True)
        async with self.session.get(url, allow_redirects=False) as response:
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
            if response.status in (200, 401, 403):
                raise InvalidAuth
            redirect = response.headers.get("Location")
            if response.status not in (302, 303) or not redirect:
                raise MojioError("Portál nemohl zpracovat přihlášení.")
        if not await self._authorize(redirect):
            raise InvalidAuth

    async def _access_token(self) -> str:
        async with self._lock:
            if self._auth_failed:
                raise InvalidAuth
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
            except (aiohttp.ClientError, TimeoutError, ValueError):
                raise MojioError("Spojení s přihlašovací službou selhalo.") from None
            if not self._token:
                raise InvalidAuth
            return self._token

    def _expire(self, token: str) -> None:
        if self._token == token:
            self._renew_at = 0

    async def _get(self, path: str, **params) -> JSON:
        for _ in range(2):
            token = await self._access_token()
            try:
                async with self.session.get(
                    API + path,
                    params=params,
                    allow_redirects=False,
                    headers={"Authorization": "Bearer " + token, "Accept-Language": "cs"},
                    timeout=aiohttp.ClientTimeout(total=15),
                ) as response:
                    if response.status == 401:
                        self._expire(token)
                        continue
                    if response.status != 200:
                        raise MojioError(f"Rozhraní vrátilo HTTP {response.status}.")
                    payload = await response.json()
                    if not isinstance(payload, dict):
                        raise MojioError("Neznámý formát odpovědi.")
                    return payload
            except (aiohttp.ClientError, TimeoutError, ValueError):
                raise MojioError("Data z Mojio se nepodařilo načíst.") from None
        self._auth_failed = True
        raise InvalidAuth

    async def _list(self, path: str, top: int, **params) -> list[JSON]:
        items = (await self._get(path, top=top, **params)).get("Data")
        if not isinstance(items, list) or not all(isinstance(item, dict) for item in items):
            raise MojioError("Neznámý formát seznamu.")
        return items

    async def account_id(self) -> str:
        uid = (await self._get("me")).get("Id")
        if not isinstance(uid, str) or not uid:
            raise MojioError("Chybí identifikátor účtu.")
        return uid

    async def vehicles(self) -> list[JSON]:
        vehicles = await self._list("vehicles", 999)
        if any(not isinstance(v.get("Id"), str) or not v["Id"] for v in vehicles):
            raise MojioError("Chybí identifikátor vozidla.")
        return [v for v in vehicles if not v.get("Deleted")]

    async def devices(self) -> list[JSON]:
        return await self._list("mojios", 50)

    async def activities(self, count: int = 100, *, skip: int = 0) -> list[JSON]:
        return await self._list("vehicles/activities", count, skip=skip, orderby="Published desc")

    async def trips(
        self, vehicle_id: str, count: int = 2, *, before: str | None = None, skip: int = 0
    ) -> list[JSON]:
        params = {"orderby": "StartTimestamp desc"}
        if before is not None:
            # Mojio používá lte. Přeskočíme jen již načtené záznamy se shodným časem.
            params.update(filter=f"StartTimestamp lte '{before}'", skip=str(skip))
        return await self._list(f"vehicles/{quote(vehicle_id, safe='')}/trips", count, **params)

    async def connect(self) -> aiohttp.ClientWebSocketResponse:
        token = await self._access_token()
        try:
            async with asyncio.timeout(15):
                return await self.session.ws_connect(
                    SOCKET, protocols=(token,), origin=PORTAL.rstrip("/"), heartbeat=45
                )
        except aiohttp.WSServerHandshakeError as err:
            if err.status == 401:
                self._expire(token)
            raise MojioError(f"WebSocket vrátil HTTP {err.status}.") from None
