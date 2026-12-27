# Chytré auto – audit spojení, přenosů a archivu

Stav k 27. 12. 2026 · verze 0.2.30 · větev `main` · revize `7f6d604`

## Karty nástěnky ve verzi 0.2.32

Všech sedm karet pozastavuje vlastní práci při skrytí. Pokud na jiné viditelné kartě sledujete stejný vůz, sdílený zdroj dál poskytuje potřebná měření. Příjem a ukládání dat v integraci běží i se zavřenou nástěnkou. Intervaly kontrol Mojio se oproti verzi 0.2.31 nemění.

V místním testu v Chromu používaly karty simulované stavy, odpovědi služeb i mapové dlaždice. Po změně viditelnosti test počkal na její zpracování a posunul čas v prohlížeči. Počty se týkají práce karet, nezahrnují provoz integrace na pozadí.

| Zkouška | Ověřený výsledek |
| --- | --- |
| Všechny karty mimo obrazovku, skrytá sekce a neaktivní záložka | V každém ze tří scénářů za 121 sekund žádné volání služby, načtení dlaždice ani překreslení karty. Přehrávání a čas jízdy na obrazovce se zastavily. |
| Návrat na otevřenou nástěnku | Zůstala vybraná jízda, filtr a ruční přiblížení. Hodiny se srovnaly s časem jízdy. |
| Sto změn nesouvisející entity | Žádná volání služeb ani překreslení. Změna baterie obnovila pouze Přehled auta. |
| Pět nových měření GPS před dalším snímkem | Zpracovalo se všech pět vzorků. Každá dotčená karta se obnovila jednou. |
| Mapa přes celé okno | Při změně polohy se překreslila pouze zvětšená mapa. |
| První zobrazení na ploše 390 × 844 bodů | Při pořadí Přehled auta, Rychlost, Spotřeba a další karty se načetly jen první tři karty. Před posunutím stránky nebyly vyžádány dlaždice ani heatmapa. |

Prošlo 70 testů karet v Node.js a 80 testů Pythonu na každé z verzí Home Assistant Core 2026.11.0 a 2026.12.2. Testy pokrývají také oddělené ovládání náhledu, obnovení po výpadku, opožděné odpovědi a opravu trasy během čtení archivu. Ověření v Chromu nenahrazuje zkoušku v mobilní aplikaci s živým vozem.

## Změny ve verzi 0.2.31

Následující přehled popisuje opravy po auditu. Původní reprodukce, počty volání a odkazy na řádky od části **Závěr původního auditu** se vztahují k revizi `7f6d604`. Pro aktuální intervaly a popis akcí použijte [návod k integraci](../README.md#aktualizace-a-ověření-za-jízdy).

### Provoz při parkování a jízdě

Při otevřeném WebSocketu a parkování všech vozidel probíhá kontrola přes REST každých 10 minut. Za jízdy, při nejistém stavu jízdy nebo při odpojeném WebSocketu běží po minutě. Změny jízdy vyvolají přednostní kontrolu. Po opakovaných chybách se pokusy zpomalí. WebSocket má vlastní kontrolu spojení. Třicetisekundová hranice ticha se vyhodnocuje při kontrole jízdy přes REST.

Simulace ustáleného provozu jednoho zaparkovaného vozu s připojeným WebSocketem po dobu 24 hodin ověřuje **144 kontrol vozidel, 144 kontrol adaptérů, 144 kontrol událostí a 4 kontroly seznamu jízd**. Jde o 436 logických volání po spuštění při stabilním ID poslední jízdy. Původní model níže zahrnoval i spuštění z prázdného stavu. Samotných pravidelných kontrol vozidel ubylo o 95 %. Pokud u otevřeného spojení chybí zpráva o odjezdu, jeho zjištění přes REST se může opozdit až o interval parkování a dobu, za kterou Mojio údaje zpřístupní.

### Přehled oprav podle čísel nálezů

| Nález | Změna |
| --- | --- |
| 1, 7, 9 | Měření se páruje s vlastním časem. GPS vyžaduje obě souřadnice. Neúplná zpráva nepřepíše starý vzorek. Vadná položka nezastaví příjem dalších zpráv. Při souběhu se zohledňují změny jednotlivých polí. |
| 2, 3, 15 | Identifikátor jízdy se přenáší až k místnímu detailu. Nekonzistentní vozidlo se odmítne. Při aktualizaci stejné jízdy zůstávají vynechané údaje zachovány. Explicitní odstranění se zpracuje. |
| 4 | Krátká stránka bez potvrzeného konce zachová pokračování. U událostí se ověřuje překryv a je omezeno opakování stejných stránek. Vadná dokončená jízda neposune kurzor. Starší mezery lze doplnit akcí `chytre_auto.resync_trips`. |
| 5, 14, 19 | Nová databáze vzniká v dočasném souboru vedle cíle. Zápisy měření se slučují podle veličiny a času, při chybě se opakují a při ukončení na ně integrace čeká. Opakování shodné GPS nevyvolá přepočet. |
| 6, 8, 10 | Obnova živého spojení má vlastní časování. Klient sdílí pokusy o přihlášení i dobu čekání po chybě, respektuje `Retry-After` a při opakovaném odmítnutí dílčí služby ověřuje účet. |
| 11–13 | Nepotvrzená absence vozidla pozastaví přístup a import i přes restart. Stav účtu, poslední změna, import, živá jízda a zápisy se vyhodnocují samostatně. Po dojezdu se čeká na dokončenou jízdu i při stejném ID. |
| 16–18 | Otevřené nástěnky sdílejí živé dotazy na Mojio. Kniha přenáší potřebný počet řádků, při shodě jen stav a trasu až pro vybranou jízdu. Živá historie i viditelné dlaždice se po chybě načítají znovu. |
| 20 | Živá karta doplňuje mezeru s překryvem 45 sekund a u delších jízd opakovaně využívá starší část výpočtu. Skrytá karta heatmapy pozastaví pravidelné kontroly. Nezměněná geometrie nevyžaduje načtení všech ostatních tras. Při druhém průchodu hotovou sítí lze opakovaně využít výsledek pro stejnou geometrii. |

### Ověření a omezení

- Místně prošlo 78 testů Pythonu na každé z verzí Home Assistant Core 2026.11.0 a 2026.12.2, 56 testů karet v Node.js a kontrola Ruff. Testy používají dočasné databáze, místní server nebo simulované odpovědi. Databázové schéma zůstává ve verzi 5 a zachovává dosavadní přechody ze starších verzí.
- Orientační test heatmapy použil 300 umělých jízd po 20 bodech na deseti opakujících se trasách. První výpočet trval před optimalizací 2,97 s a po ní 1,53 s. Změna jedné geometrie zabrala 2,87 s a 1,49 s. Nejdelší souběžný zkušební zápis do SQLite včetně čekání trval 333 ms a 239 ms. Maximum paměti celého procesu činilo 200 a 205 MiB. Jde o jednotlivé běhy na vývojovém počítači. Při skutečné změně geometrie se síť stále počítá společně kvůli vzájemnému zarovnání tras. U jedinečných tras lze očekávat menší úsporu.
- Skutečné limity Mojio, četnost zpráv z adaptéru, přítomnost a přesný význam volitelného údaje `TotalRows` a zpoždění při odjezdu nebyly ověřeny na živém účtu. K ověření po instalaci použijte časy a zdroj změny zapalování popsané v návodu. Stav `complete` znamená, že v archivu nezbývá známá čekající stránka. Nevylučuje dříve vzniklou mezeru.

## Závěr původního auditu

Největší riziko je **tichá změna nebo ztráta historie**. Úspěšná odpověď HTTP může obsahovat jen část údajů. Integrace někdy takovou odpovědí přepíše úplnější záznam nebo označí nedotaženou historii jako kompletní. Při výpadku navíc může pomalé REST API zdržet obnovu živého spojení a dočasná chyba přihlášení může vyžadovat zásah uživatele.

Doporučené pořadí oprav je následující.

1. Chraňte čas a obsah měření, ověřujte příslušnost jízd k vozu a zajistěte dokončení zápisu i při rušení úloh.
2. Ověřujte návaznost stránek a rozlišujte dostupnost účtu, aktuálnost dat a úplnost importu.
3. Rozlište odmítnutí přihlašovacích údajů od dočasných chyb a oddělte plánování obnovy WebSocketu od čekání na REST.
4. Slučte shodné dotazy a omezte přenos nepoužitých dat. Případné prodloužení intervalu při parkování vyhodnoťte až podle měření z jízd.

## Jak integrace rozpozná výpadek

| Situace | Co uvidíte v Home Assistantu | Co se děje na pozadí |
|---|---|---|
| Vypadne pouze WebSocket | Spojení vypnuto, REST může zůstat zapnutý | Pokračují kontroly REST. Obnova po odpojení může čekat na dokončení kontroly. |
| Spojení je otevřené, ale nepřicházejí zprávy | WebSocket zapnutý | Při jízdě potvrzené přes REST se ticho vyhodnotí až při další úspěšné kontrole. Samotných 30 sekund není zárukou okamžité obnovy. |
| Vypadne přehled vozidel a existuje uložený stav | REST vypnutý, poslední hodnoty zůstávají | Již otevřený WebSocket může dál dodávat data. Po restartu se nejprve čeká na ověření účtu a načtení vozidel. |
| Vypadnou jen jízdy, události nebo adaptér | REST může zůstat zapnutý | Úspěch hlavního přehledu nestačí k určení stáří konkrétního zdroje. |
| Přestane fungovat zápis do SQLite | Spojení mohou zůstat zapnutá | Chyba se objeví v protokolu. Stav spojení neříká, zda se poslední jízda bezpečně uložila. |
| Klient vyhodnotí přihlášení jako odmítnuté | HA vyžádá nové přihlášení, při chybě koordinátoru jsou entity nedostupné | Odmítnutí může být chybně vyvoláno i dočasnou chybou nebo jedinou doplňkovou službou. |

## Rozsah a průkaznost

Kontrola zahrnula přihlašovací tok, HTTP klienta, WebSocket, koordinátor, sestavení stavů, entity, služby Home Assistantu, obnovu po restartu, SQLite, výpočet heatmapy, karty a testy. Čísla řádků platí pro uvedenou revizi. Provozní kód a formáty uložených dat zůstaly beze změny.

- **Ověřeno místně** pomocí Pythonu 3.14.7, Home Assistant Core 2026.12.2, aiohttp 3.14.5 a Node.js 24.16.0. Příkazy `python -m unittest discover -s tests` a `node --test tests/test_cards.mjs` prošly v rozsahu 52 + 52 testů.
- **Doplňkové simulace** používaly dočasné databáze, místní HTTP a WebSocket server, simulované odpovědi klienta, řízené hodiny, přerušené úlohy a volání modulů karet v Node.js. Níže jsou uvedeny vstupy a pozorované výsledky. Simulace nejsou součástí výše uvedených 104 testů.
- **Provozní omezení.** Audit nepoužil produkční účet, domácí instalaci, skutečný vůz ani jeho databázi. Výsledky dokládají reakci kódu na daný vstup. Neurčují, jak často takové odpovědi Mojio skutečně posílá, zda má konkrétní účet mezery ani jaké limity služba uplatňuje. Minimální verze HA 2026.11.0, HACS a Hassfest se při tomto auditu samostatně nespouštěly.

## Kolikrát se volá Mojio

Model používá skutečnou rozhodovací logiku koordinátoru se simulovanými metodami klienta. První kontrola proběhla v čase 0, další přesně každých 30 sekund po dobu 24 hodin. Počítá se jeden start s ověřením účtu a bez uložené poslední jízdy, bez konfiguračního průvodce, historie na pozadí, živých karet, přesměrování přihlášení, WebSocketu a opakování po HTTP 401. Počet představuje logická volání REST. V provozu se časy posouvají podle délky odpovědí a plánování HA.

| Model za 24 hodin | Účet | Vozidla | Adaptéry | Události | Jízdy | Celkem |
|---|---:|---:|---:|---:|---:|---:|
| 1 zaparkovaný vůz, shodné ID poslední jízdy | 1 | 2 880 | 720 | 720 | 5 | **4 326** |
| 3 zaparkované vozy, shodná ID | 1 | 2 880 | 720 | 720 | 15 | **4 336** |
| 1 vůz bez `LastTripId` | 1 | 2 880 | 720 | 720 | 288 | **4 609** |
| 1 vůz, ID trvale nesouhlasí s poslední dokončenou jízdou | 1 | 2 880 | 720 | 720 | 720 | **5 041** |

- [Koordinátor, ř. 151–169 a 232–258](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/coordinator.py#L151) kontroluje vozidla společně. Po zjištění nové jízdy následuje ověření za 5 minut, při shodě pak za 6 hodin. Chybějící ID ponechá interval 5 minut, neshoda 2 minuty. U trvalé neshody je vhodné po několika pokusech prodlužovat čekání, při skutečné změně ID kontrolovat hned.
- [Průvodce, ř. 45–63](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/config_flow.py#L45) a první start dohromady zavolaly `me` i `vehicles` dvakrát. Jde o jednorázovou režii dvou relací. Ověření účtu při startu zachovejte. Větší přínos má sloučení opakovaných dotazů za jízdy.
- [Import, ř. 105–129](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/archive.py#L105) používá jeden společný slot a čeká 1 sekundu před každou další stránkou. První stránka má 12 položek, další nejvýše 100 požadovaných položek. Import se přičítá k běžným kontrolám a může běžet souběžně s nimi.
- **Možná úspora s dopadem na rychlost detekce.** Při přesném prodloužení samotné kontroly vozidel z 30 na 120 sekund za celý den parkování by odpadlo 2 160 volání. Při tichém WebSocketu by se ovšem začátek jízdy mohl zjistit až při další kontrole za dvě minuty. Prodloužení má smysl jen při ověřené spolehlivosti živých zpráv. Při jízdě, výpadku nebo nejasném stavu ponechte rychlou kontrolu.

## Vysoká priorita – správnost a dostupnost dat

### 1. Částečná zpráva mění staré měření

[coordinator.py, ř. 44–89](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/coordinator.py#L44) · [archive.py, ř. 32–45](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/archive.py#L32) · [trip_store.py, ř. 359–373](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/trip_store.py#L359)

**Reprodukce.** Uložte 45 km/h v čase T. Pošlete přes WebSocket pouze novou hodnotu 78 km/h bez času. Sloučení ponechá čas T a SQLite změní původních 45 na 78. Poté pošlete pouze čas T + 30 s. Vznikne další záznam 78 km/h bez nové hodnoty. U polohy s novou šířkou a časem zůstala stará délka. Obdobně se dědí čas u čítačů.

**Oprava.** Oddělte poslední zobrazitelnou hodnotu od nového archivovatelného vzorku. U rychlosti a čítačů vyžadujte věrohodnou dvojici hodnoty a času, u GPS úplnou dvojici souřadnic s časem. Samotná změna času nesmí obnovit platnost staré rychlosti. Zachovejte podporu výslovných oprav hodnoty se stejným časem.

### 2. Neúplný detail přepíše již uloženou jízdu

[trip_store.py, ř. 185–210](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/trip_store.py#L185) · [coordinator.py, ř. 151–175](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/coordinator.py#L151) · [data.py, ř. 277–316](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/data.py#L277)

**Reprodukce.** Po uložení úplné jízdy přišla pro stejné ID, začátek a konec odpověď bez `Distance`, `FuelEfficiency`, `StartLocation` a `Polyline`. Z databáze zmizely kilometry, litry, adresa i linie trasy. Senzory přitom mohou část hodnot zachovat. V samostatném testu po změně `LastTripId` vrátilo Mojio prázdný seznam. Senzor délky trvání poslední jízdy přešel do neznámého stavu, zatímco původní záznam v databázi zůstal.

**Oprava.** Rozlišujte chybějící pole, platnou nulu, doložené odstranění a explicitní opravu. Při aktualizaci stejné jízdy zachovejte dostupné údaje podle významu polí a zkontrolujte konzistenci závislých souhrnů. Respektujte výslovné smazání i odebrání přístupu k citlivým údajům. Mezi různými jízdami nic nepřenášejte.

### 3. Nekonzistentní odpověď může přiřadit údaje jiného vozu

[api.py, ř. 201–208](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/api.py#L201) · [coordinator.py, ř. 162–175](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/coordinator.py#L162) · [device_tracker.py, ř. 160–175](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/device_tracker.py#L160)

**Reprodukce.** Pro vozidlo A vrátil simulovaný klient jízdu s výslovným `VehicleId` vozidla B. Archiv správně zápis odmítl. Senzor A přesto zobrazil 99 km vozidla B a živá akce vrátila jeho trasu. Jde o ověření chybové větve. Skutečná záměna v Mojio nebyla pozorována.

**Oprava.** Ověřte příslušnost každého řádku už při příjmu seznamu, před výběrem poslední jízdy, tvorbou odpovědi i archivací. Při výslovném nesouladu zachovejte původní data a ohlaste chybu bez identifikátorů a trasy. Rozlišujte chybějící ID od prokazatelného rozporu.

### 4. Import může označit mezeru jako úplnou historii

[api.py, ř. 177–181](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/api.py#L177) · [trip_store.py, ř. 136–165 a 211–240](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/trip_store.py#L136) · [archive.py, ř. 113–129](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/archive.py#L113)

| Simulovaný průběh | Pozorovaný výsledek |
|---|---|
| V archivu jsou záznamy 22–24. Po výpadku přijde krátká první stránka 0–1, pak obvyklá 0–11. Číslo 0 je nejnovější. | Hranice se posune už po krátké stránce. Uloženo 15 z 25 jízd, chybí 12–21, `complete=true`. |
| Zdroj má přes 62 jízd. Po prvních 12 vrátí na požadavek o 100 jen 50. | Pokračování se zruší. Ani další běžná kontrola první stránky import neobnoví. |
| Z 32 událostí se načte 0–11. Před pokračováním vypadnou na začátku zdroje dvě události. | Číselný posun 11 začne událostí 13. Událost 12 chybí, `complete=true`. Překryv o jednu položku se neověřuje. |
| Záznam má `Completed=true`, ale chybí konec. | Jízda se přeskočí, stránka se uzná. Po druhém shodném načtení byla další kontrola naplánována za 6 hodin. |

**Oprava.** Oddělte nejnovější spatřený záznam od ověřené hranice souvislé historie. Ověřte skutečný kontrakt stránkování služby včetně případného celkového počtu či pokračování. U událostí kontrolujte známé ID v překryvu. Při nesouladu se vraťte o omezený úsek. U podezřele krátké stránky bez potvrzeného konce proveďte omezenou kontrolu návaznosti. U nedokončených nebo vadných záznamů evidujte důvod a termín opakování. Zachovejte společnou transakci stránky a kurzoru.

**Již uložené mezery.** Změna algoritmu sama nedoplní rozsahy, k nimž už není uložen kurzor. Pro takové případy je vhodná volitelná kontrola konkrétního období s porovnáním ID. Automatické opakování celé historie při každém startu by zbytečně zatížilo službu.

### 5. Zápis se může ztratit při ukončení nebo zůstat bez dalšího pokusu

[archive.py, ř. 83–92 a 173–222](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/archive.py#L189) · [device_tracker.py, ř. 115–120](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/device_tracker.py#L115)

**Reprodukce.** Metoda `flush()` vyjme celý obsah paměti ještě před získáním zámku zápisu. V simulaci byl zámek obsazen, přepočet heatmapy zahájil ukládání a `close()` jej zrušil. Po ukončení bylo v databázi i ve frontě nula záznamů pro dotčený vůz. Při souběžném druhém `flush()` mohl čtenář dostat nula řádků, ačkoli po doběhnutí prvního zápisu byly v databázi dva.

Po chybě SQLite při zápisu z časovače se dávka vrátila do paměti. Při opakování totožného stavu se další časovač nenastavil. Po překročení limitu se uchovává jen posledních 10 000 položek fronty na vůz, bez počtu vyřazených položek.

**Oprava.** Jeden sdílený zápis musí vlastnit dávku až do potvrzení transakce. Čtení historie a ukončení mají na stejný zápis počkat. Po chybě nebo zrušení vraťte všechny nepotvrzené položky v původním pořadí, nastavte samostatný časovač dalšího pokusu a evidujte počet zahozených vzorků. Ověřte i částečný úspěch u více vozů.

### 6. Dočasná chyba autorizace může zablokovat účet v integraci

[api.py, ř. 69–175](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/api.py#L69) · [coordinator.py, ř. 177–193](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/coordinator.py#L177) · [entity.py, ř. 62–64](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/entity.py#L62)

**Reprodukce.** Na místním serveru skončil návrat z přihlášení s `error=temporarily_unavailable` i HTTP 200 s údržbovou stránkou stavem `InvalidAuth`. Druhý pokus se k serveru vůbec nedostal. V jiném testu vozidla fungovala, jen události dvakrát vrátily 401. Další čtení vozidel už klient zablokoval bez požadavku. V HA po chybě přihlášení přestal být tracker dostupný, a tím se zablokovaly také akce čtení historie přes tento tracker.

**Oprava.** Trvalé zastavení pokusů ponechte pro průkazné odmítnutí přihlášení. Rozlišujte chybu OAuth, známou odpověď formuláře na špatné údaje, chybu konkrétní služby a přechodnou nedostupnost. Před globálním zablokováním po opakovaném 401 z doplňkového rozhraní ověřte stav relace jedním sdíleným pokusem. Při skutečném odmítnutí nebo změně účtu zachovejte ochranu před přístupem k cizím datům.

### 7. Neplatný čas může ukončit příjem živých dat

[data.py, ř. 29–37](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/data.py#L29) · [coordinator.py, ř. 335–408](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/coordinator.py#L335)

**Reprodukce.** Přes místní WebSocket přišla zpráva s časem kontaktu `0001-01-01T00:00:00+01:00`. Převod na UTC skončil výjimkou `OverflowError`. Úloha `run_socket` skončila, příznak spojení byl vypnutý a další pokus už neměl kdo spustit. Jde o krajní vstup. Běžné chyby JSON a síťové výjimky integrace ošetřuje.

**Oprava.** Ošetřete i selhání převodu do UTC, rozsahy čísel a očekávané chyby jednotlivých zpráv. Vadná položka nesmí ukončit příjem dalších zpráv. Ověřte testem, že po vadném záznamu projde další správná zpráva a zůstane právě jedna čtecí úloha.

## Střední priorita – spojení, synchronizace a diagnostika

### 8. Pomalá kontrola REST prodlužuje výpadek WebSocketu

[coordinator.py, ř. 378–408](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/coordinator.py#L378) · [api.py, ř. 127–173 a 210–220](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/api.py#L127)

Po přerušení navázaného spojení smyčka čeká na `async_request_refresh()` a až poté začne odpočítávat prodlevu. Při místním testu s kontrolou REST zadrženou 5,2 s se druhý WebSocket otevřel přibližně po 10,2 s. Když HA požadavek sloučí s jinou kontrolou, prodleva může být menší. Naopak kontrola může zahrnovat i obnovu přihlášení, detaily a jízdy několika aut.

Při nedostupném WebSocketu byly simulované prodlevy 5, 10, 20, 40, 80, 160, 300, 300 a 300 sekund. Návrat REST do dostupného stavu spící smyčku neprobudí. Do rozhodování o vynulování prodlevy po 60 s se navíc započítává samotné navazování a dodatečná kontrola REST.

**Oprava.** Naplánujte sloučenou kontrolu REST nezávisle na hodinách obnovy WebSocketu. Stabilitu počítejte od skutečného otevření po odpojení. Při přechodu REST z nedostupného do dostupného stavu povolte jeden dřívější pokus, pokud služba neurčila delší čekání. Zachovejte jedinou smyčku připojení a oddělené omezení při opakovaném tichu.

### 9. Zpráva bez měření maskuje ticho a může zahodit souběžná data

[coordinator.py, ř. 260–323 a 335–359](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/coordinator.py#L260)

- Při potvrzené jízdě stačila každých 29 s zpráva obsahující pouze `Id`. Čas posledních živých dat se posunul čtyřikrát, spojení se neobnovilo. Po skutečném tichu se obnova spustila správně.
- V samostatném testu vrátil REST nový čas kontaktu, aktivní jízdu a rychlost 40 km/h. Během čekání na adaptéry přišla přes WebSocket pouze změna baterie. Bez `LastModified` koordinátor převzal celý objekt z WebSocketu. Baterie byla 13 V, jízda zůstala vypnutá a rychlost neznámá.

**Oprava.** Udržujte odděleně čas příjmu zprávy a čas posledního užitečného posunu údajů vozidla. Při souběhu slučujte pole podle jejich času a podle změn vůči stavu při zahájení požadavku. Ověřte případy bez časů i se stejnými časy. U stojícího vozu na semaforu nevyžadujte změnu souřadnic ani nenulovou rychlost.

### 10. Chybí společné omezení požadavků při chybách služby

[api.py, ř. 127–175 a 210–220](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/api.py#L127) · [archive.py, ř. 105–129](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/archive.py#L105)

Místní HTTP server vrátil 429 s `Retry-After` na 600 s. Druhé volání se na server dostalo ihned. V modelu s jedním úspěchem a následnými chybami hlavního přehledu pokračovaly kontroly vozidel každých 30 s. Při souběhu pěti požadavků a přechodné chybě přihlášení provedl klient pět postupných pokusů. Stávající zámek úspěšnou obnovu správně sdílí, po selhání každá čekající úloha zkouší přihlášení znovu.

**Oprava.** Sdílejte výsledek probíhající obnovy včetně chyby. Zpracujte dobu čekání z hlaviček, pro opakované síťové chyby použijte rostoucí prodlevu s malou náhodnou odchylkou. Rozlišujte omezení účtu a chybu jediné služby. Zahrňte i karty a import. Po úspěchu příslušnou prodlevu vynulujte. Během čekání dál vyhodnocujte stáří polohy, pohybu a jízdy.

### 11. Jeden prázdný přehled vozidel zruší možnost startu bez sítě

[api.py, ř. 189–193](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/api.py#L189) · [coordinator.py, ř. 124–149 a 260–292](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/coordinator.py#L124) · [test očekávaného odebrání](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/tests/test_home_assistant.py#L360)

Po úspěšném načtení vozu stačila jedna platně strukturovaná odpověď s prázdným seznamem. Stav REST byl interně úspěšný, entity nedostupné a uložený snímek po vypnutí prázdný. Při následném načtení bez sítě HA přešel do `SETUP_RETRY`. SQLite zůstala zachována, chyběla ale dostupná entita pro čtení.

**Rozhodnutí o chování.** Dosavadní test záměrně očekává odstranění chybějícího vozu. Samotné prázdné pole neumí odlišit chybějící data od ztráty oprávnění. Explicitní odebrání respektujte ihned. U nečekaně prázdného seznamu zvažte omezenou potvrzovací kontrolu před přepsáním posledního snímku. Do vyjasnění neposkytujte data vozidla s nejistým oprávněním.

### 12. Úspěšný přehled vozidel nezaručuje aktuální knihu jízd

[coordinator.py, ř. 151–230](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/coordinator.py#L151) · [device_tracker.py, ř. 74–80 a 139–175](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/device_tracker.py#L139) · [views.js, ř. 354–365](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/cards/views.js#L354)

Když přehled vozidel fungoval, ale nová jízda nešla načíst, archiv stále vracel `online=true` a `complete=true` se starou jízdou. Další pokus byl za 120 s. Stejná situace za jízdy vedla u výchozí akce `get_trips` k chybě, přestože dokončené jízdy byly k dispozici. Při neaktuálním `CurrentTrip` došlo k dalšímu dotazu na Mojio i po 10 minutách bez kontaktu a při neznámém stavu jízdy.

Význam senzoru REST odpovídá dokumentaci pro kontrolu vozidel. Příznak `complete` kontroluje existenci první synchronizace a nepřítomnost čekajících stránek. Akce vracejí čas `last_sync`, ale karta knihy jej pro upozornění na neaktuální data nevyužívá. Chybí důvod neaktuálnosti a stav posledního pokusu o zápis. U událostí se navíc při stejných ID a časech `Published` přeskočí aktualizace archivu. Po změně názvu zobrazil senzor nový název, SQLite starý. Ani čas `last_sync` se při shodě neposune.

**Oprava.** Rozlište čas kontroly, čas změny a úplnost importu pro jízdy a události. Zjišťujte změny také v ukládaném obsahu události. Při přechodném výpadku detailu vraťte dostupnou místní část s jednoznačnou informací o chybě živé části. Před dotazem na živou jízdu kontrolujte čerstvost potvrzení.

### 13. Po dojezdu může chybět kontrola dokončené jízdy

[coordinator.py, ř. 151–169, 232–258 a 355–359](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/coordinator.py#L232) · [feed.js, ř. 206–222 a 534–542](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/cards/feed.js#L206)

Při stabilním ID poslední jízdy byl další dotaz na jízdy naplánovaný za 21 600 s. Přechod z jízdy do parkování se stejným `LastTripId` vyvolal při kontrole vozidel **nula** nových dotazů na jízdy. Karta čekající na dokončení pak první minuty čte místní archiv každých 10 s. Jakmile se ID změní, stávající kontrola změnu zachytí. Šestihodinové zpoždění hrozí pouze při dlouhodobě nezměněném ID.

**Oprava.** Po potvrzeném dojezdu ověřte jízdy i při nezměněném ID. Pokud ještě nejsou dokončené, použijte několik omezených kontrol s rostoucí prodlevou. Sloučte je s kontrolou po příchodu nového ID. Přechod do neznámého stavu při výpadku sám o sobě dojezd nepotvrzuje.

### 14. Přerušené založení archivu může zablokovat následný start

[trip_store.py, ř. 71–128](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/trip_store.py#L71) · [archive.py, ř. 69–75](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/archive.py#L69)

Simulovaná chyba SQLite při prvním vytváření tabulek heatmapy zanechala na cílové cestě soubor o velikosti 0 B. Další spuštění jej vyhodnotilo jako neznámý archiv. Příprava archivu předchází obnově uložených stavů i síťovému připojení.

**Oprava.** První databázi sestavte v soukromém dočasném souboru vedle cíle. Zveřejněte ji až po dokončení a ověření transakce bez přepsání existujícího cíle. Při chybě odstraňte pouze vlastní rozpracovaný soubor. Neznámé nebo cizí archivy dál odmítejte beze změny.

### 15. Dvě jízdy stejného vozu se stejným začátkem nelze odlišit

[trip_store.py, ř. 375–422](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/trip_store.py#L375) · [live-track.js, ř. 11–21](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/cards/live-track.js#L11) · [feed.js, ř. 490–502](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/cards/feed.js#L490)

Databáze rozlišuje jízdy podle ID. Detail historie ale vybírá konec jen podle vozidla a začátku. V testu měly dvě jízdy stejný začátek a trvaly 30 a 80 sekund. Seznam vrátil obě jízdy. Detail vrátil pouze vzorek v čase 0 a vynechal vzorek v čase 60 s i pro delší jízdu. Karta také vyhledává shodu podle začátku.

**Oprava.** Přenášejte jednoznačný klíč jízdy od seznamu po detail a ověřujte příslušnost k vozu. U starších volání pouze s časem rozpoznejte nejednoznačnost. Databáze již potřebné ID obsahuje.

### 16. Živá historie se po prvotní chybě nemusí obnovit

[live-track.js, ř. 89–165](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/cards/live-track.js#L89) · [map.js, ř. 826–892](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/cards/map.js#L826)

V testu se podařilo zjistit začátek jízdy z Mojio, ale první čtení místní historie selhalo. Ani čtyři další obnovy údajů jízdy nezkusily načíst historii znovu. Příznak `historyError` zůstal aktivní. K obnově může dojít při dostatečně dlouhé mezeře GPS nebo po opětovném otevření karty. Při čerstvém čítači paliva se navíc dotazy na živou jízdu záměrně přeskakují.

Samostatně byla ověřena chyba mapového podkladu. Po dvou selháních zůstane vadná dlaždice uložená v mapě viditelných obrázků. Deset překreslení stejného výřezu nevyvolalo další pokus.

**Oprava.** Opakujte neúspěšné místní načtení nezávisle na dostupnosti Mojio. U viditelných chybějících dlaždic dovolte nový pokus po obnovení spojení nebo s omezenou prodlevou. Zrušte čekání při přepnutí jízdy nebo odpojení karty.

## Úspory přenosů a zápisů

### 17. Slučování živých dotazů končí v prohlížeči

[live-track.js, ř. 46–64 a 89–138](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/cards/live-track.js#L46) · [device_tracker.py, ř. 139–175](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/device_tracker.py#L139)

Tři odběratelé jednoho vozu ve stejném spojení HA a dva další v samostatných spojeních vyvolali dohromady tři volání `get_trips` a tři místní načtení historie. Pět současných stejných volání živé akce v HA pak vedlo k pěti voláním klienta Mojio. Semafor koordinátoru pro tři paralelní dotazy na poslední jízdu se na tuto cestu nevztahuje.

Při známém začátku a chybějícím čerstvém čítači paliva se živá karta ptá přibližně po minutě. Při neznámém začátku opakuje pokus po 30 s a potom po 120 s. Místní historie používá samostatnou akci.

**Oprava.** Sdílejte probíhající načtení v rámci účtu, vozu a odpovídajících parametrů. Krátce využijte čerstvý výsledek většího dotazu pro menší seznam. Při změně jízdy zneplatněte uložený výsledek. Každému volajícímu sestavte pouze jím požadovaný rozsah polí, včetně voleb pro adresy a trasu.

### 18. Kniha opakovaně přenáší trasy celé stránky

[feed.js, ř. 437–460 a 531–542](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/cards/feed.js#L437) · [views.js, ř. 615–637](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/cards/views.js#L615) · [trip_store.py, ř. 291–309](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/trip_store.py#L291)

I pro jedinou knihu s pěti viditelnými řádky se posílá `limit=50` a `include_polyline=true`. Dvojí načtení 50 umělých záznamů s linií o 2 000 znacích přeneslo v samotných serializovaných seznamech 210 302 bajtů před kompresí. Jde o přenos **HA → prohlížeč**. Při dokončeném importu se opakuje zhruba po 120 s, při nedokončeném po 10 s. Běžné načítání dokončených jízd se Mojio nedotazuje.

**Oprava.** Pro sdílený seznam respektujte největší potřebný rozsah připojených karet a stránkování. Trasu přenášejte až pro vybranou jízdu. Podobně jako u heatmapy lze při nezměněném obsahu vrátit jen potvrzení a stav synchronizace. Revize musí zohledňovat změny jízd i pozdě doplněná měření.

### 19. Změna jediné veličiny znovu zapisuje všechny ostatní

[archive.py, ř. 32–45 a 189–198](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/archive.py#L189) · [trip_store.py, ř. 359–373](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/trip_store.py#L359) · [heatmap.py, ř. 71–77](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/heatmap.py#L71)

Při 100 časech rychlosti a čtyřech neměnných měřeních polohy, směru, paliva a tachometru vzniklo 500 položek pro SQL místo 104 odlišných měření. Primární klíč brání duplicitním řádkům. Náklady na opakovaná sloučení však zůstávají. Opětovný zápis totožné GPS polohy také označil již vyčištěné překrývající se jízdy k přepočtu heatmapy.

**Oprava.** Porovnávejte poslední čas a hodnotu po jednotlivých veličinách, slučujte stejný čas před zápisem a do fronty heatmapy přidávejte pouze skutečné změny GPS. Zachovejte pořadí oprav i možnost opakovat neúspěšnou dávku.

### 20. Výpočet a přenos rostou s délkou historie

[live-track.js, ř. 153–198](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/cards/live-track.js#L153) · [heatmap.py, ř. 290–314](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/heatmap.py#L290) · [heat_routes.py, ř. 257–303](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/heat_routes.py#L257) · [heatmap.js, ř. 405–433](https://github.com/CooLajz/mojio-T-Mobile-CZ/blob/7f6d604cfb4024fa99654a43b62d9aa9b8b85d30/custom_components/chytre_auto/cards/heatmap.js#L405)

- Živá karta při změně znovu skládá uložený i přijatý průběh. Při simulaci jednoho vzorku za sekundu vycházel prostřední čas přepočtu bez kreslení přibližně na 1,3 ms pro 600, 6,1 ms pro 3 600 a 15,9 ms pro 10 800 vzorků. Jde o orientační výsledek Node.js na vývojovém počítači. Telefon ani tablet nebyl měřen.
- Při opravě mezery se znovu stahuje celá dosavadní živá historie z HA. Vhodné je načítat chybějící interval s krátkým překryvem a změny slučovat podle času a veličiny.
- Při změně geometrie jedné jízdy se může znovu sestavit síť tras všech jízd vozu. Sdílená síť má vliv na výsledek zarovnání. Před případnou změnou algoritmu změřte paměť, čas a dobu čekání zápisů na větším archivu. Přepočet je samostatná akce. Otevření karty ho samo nespouští.
- Dosud nevytvořenou heatmapu karta kontroluje po 7 s, hotovou po 30 s a běžící přepočet po 3 s. Tyto požadavky zůstávají v HA. Nejlevnější úspora je prodloužit interval při dlouhodobě nevytvořené mapě a pozastavit obnovování na skryté stránce.

## Co zachovat

- Jedno odchozí živé spojení pro celý účet, průběžnou kontrolu přes REST, samostatné měření ticha pro každé auto a omezení vynucených obnov na jednu za pět minut.
- Ověření identity účtu, sdílenou úspěšnou obnovu přihlášení, časové limity požadavků a omezení přesměrování.
- Zachování měření při běžné síťové chybě a přechod starého kladného stavu jízdy nebo pohybu po pěti minutách na neznámý stav.
- Kontrolu vlastníka a verze SQLite, transakční uložení stránky s pozicí importu, diskové operace mimo hlavní smyčku HA a oddělení posledních stavů od archivu.
- Sdílení dat karet stejného vozu v jednom okně, místní čtení dokončených jízd a souhrnů, omezení detailu heatmapy na výřez a rušení požadavků na neviditelné dlaždice.

## Jak ověřit opravy

| Oblast | Minimální podmínka úspěchu |
|---|---|
| Archiv | Po částečné zprávě zůstane původní vzorek beze změny. Opakování celé stránky je idempotentní. Výslovné smazání funguje. |
| Výpadek zápisu | Po chybě disku a obnovení bez další zprávy se fronta vyprázdní. Po zrušení přepočtu nezmizí žádný nepotvrzený vzorek. |
| Import | Po zkrácené stránce, posunu událostí a restartu souhlasí množina ID se zdrojem, případně je výsledek výslovně neúplný. |
| Přihlášení | Souběžné požadavky sdílejí výsledek jediného pokusu i při přechodné chybě. Údržba nevyvolá trvalou blokaci, skutečně chybné údaje nezpůsobí opakované pokusy. |
| Živá data | Po odpojení za pomalého REST běží nový pokus podle vlastního termínu. Po vadné zprávě se zpracuje další správná zpráva. Dvě současná spojení nevzniknou. |
| Zátěž | Pět současných totožných požadavků na živou jízdu vede k jednomu dotazu na Mojio. Pět čtení dokončené historie nevyvolá žádný. |
| Provozní ověření | Porovnejte počet požadavků podle služby, stavů HTTP a důvodu spuštění, dobu obnovy, zpoždění první zprávy jízdy, mezery GPS a stáří posledního zápisu. Evidujte pouze souhrny bez tras, tokenů a identifikátorů účtu. |

Statická kontrola Ruff pro Python 3.14 označila pouze čtyři stylistické připomínky, dvě v typových anotacích a dvě v testu heatmapy. Pro rozhodnutí o opravách mají přednost výše uvedené provozní scénáře.
