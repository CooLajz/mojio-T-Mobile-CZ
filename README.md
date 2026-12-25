# Chytré auto – T-Mobile CZ pro Home Assistant

Vlastní integrace pro čtení dat z české služby [T-Mobile Chytré auto](https://www.t-mobile.cz/chytre-auto). Používá rozhraní [českého portálu Mojio](https://tmobile-cz-web.moj.io/). Každé vozidlo má v Home Assistantu vlastní zařízení, GPS polohu, senzory a výstrahy. Integrace byla vyzkoušena v Home Assistant Core 2026.11.0 a 2026.12.2.

## Instalace přes Marketplace

[![Otevřít integraci v Marketplace](https://my.home-assistant.io/badges/marketplace_repository.svg)](https://my.home-assistant.io/redirect/marketplace_repository/?owner=CooLajz&repository=mojio-T-Mobile-CZ&category=integration)

V Home Assistantu 2026.11 a novějším můžete přidat veřejný repozitář přímo odkazem z GitHubu. Při prvním přidání vlastního repozitáře Vás Marketplace vyzve k propojení s GitHubem. [Návod k Marketplace](https://www.home-assistant.io/integrations/marketplace/)

1. V Home Assistantu otevřete **Nastavení → Tržiště (Marketplace) → Přidat z odkazu**.
2. Vložte `CooLajz/mojio-T-Mobile-CZ` a vyberte **Přidat**. Pokud budete vyzváni k výběru typu, zvolte **Integrace**.
3. Otevřete **Chytré auto – T-Mobile CZ** a zvolte **Nainstalovat**. Případný restart proveďte podle výzvy Home Assistantu.
4. V nabídce **Nastavení → Zařízení a služby → Přidat integraci** vyhledejte **Chytré auto**.
5. Zadejte stejné jméno, e-mail nebo telefon a heslo jako při přihlášení k českému portálu Chytré auto.
6. Otevřete zařízení svého vozidla. Entitu **Poloha** můžete přidat na kartu mapy a použít v automatizacích se zónami.

Přihlašovací údaje ukládá Home Assistant v konfiguraci integrace. Po změně hesla postupujte podle výzvy k obnovení přihlášení. Integrace ověří, že jde o stejný účet. Přístupové tokeny a cookies používá pouze v paměti. Mojio vyžaduje pro webové přihlášení rozsah `full`. Integrace využívá přihlášení a čtení dat.

## Aktualizace a ověření za jízdy

Home Assistant otevírá jedno odchozí spojení WebSocket pro celý účet. Povolte odchozí provoz na TCP portu 443 k `tmobile-cz-identity.moj.io` a `tmobile-cz-api.moj.io`. Postačí běžné připojení k internetu za NAT.

| Entita | Význam |
| --- | --- |
| Spojení s Mojio přes WebSocket | Signalizuje otevřený kanál pro živé aktualizace. |
| Poslední zpráva z WebSocketu | Čas poslední zpracované aktualizace daného vozu. Po restartu se zachová. Do první zprávy je stav neznámý. |
| Načítání dat z Mojio přes REST | Ukazuje, zda se podařila poslední pravidelná kontrola vozidel. Po obnovení z disku je vypnuté až do úspěšné kontroly. |
| Poslední spojení | Čas, který Mojio uvádí jako poslední kontakt s vozidlem. |
| Čas zaměření polohy | Čas měření GPS zobrazované na mapě. U zaparkovaného vozu může být poloha starší. |
| Probíhá jízda | Vychází ze stavu vozidla, parkování, aktivní jízdy a zapalování. |
| V pohybu | Vychází z času měření rychlosti a stavu parkování. Při čekání na semaforu může jízda stále probíhat. |

Při první jízdě porovnejte **Poslední zprávu z WebSocketu** a **Čas zaměření polohy** v historii. Čas první entity se mění jen při příjmu zprávy přes WebSocket. Frekvence zpráv závisí na zařízení a službě Mojio.

Živé zprávy integrace zpracovává ihned po přijetí. Přibližně každých 30 sekund ověřuje stav všech vozidel i přes REST, včetně zaparkovaných vozů. Údaje adaptéru a události kontroluje přibližně po dvou minutách. Při výpadku WebSocketu opakuje pokusy o spojení po 5 sekundách a interval postupně prodlužuje až na 5 minut. Zpoždění na straně adaptéru nebo Mojio může být delší než interval kontroly.

Pokud REST potvrdí probíhající jízdu a přes otevřený WebSocket už alespoň 30 sekund nepřišla aktualizace daného vozu, integrace spojení automaticky obnoví. Ticho měří pro každý vůz zvlášť od otevření spojení nebo od poslední přijaté aktualizace. Kontrola probíhá při načtení přes REST. Zaparkovaný vůz obnovu nevyvolá. Spojení je společné pro celý účet, proto se při chybějících datech obnovuje nejvýše jednou za pět minut. Během obnovy zůstávají poslední měření dostupná.

U vozu, který obnovu vyvolal, najdete v atributech entity **Spojení s Mojio přes WebSocket** čas posledního takového pokusu `last_silence_reconnect_at`. Atribut se zobrazí po prvním pokusu a platí do restartu nebo znovunačtení integrace.

Pokud se začátek jízdy objeví se zpožděním, otevřete entitu **Zapalování**. Po první zjištěné změně mezi zapnutým a vypnutým stavem najdete v atributech zdroj změny `last_change_source` (`websocket` nebo `rest`), čas měření podle Mojio `last_change_measured_at` a čas zjištění změny integrací `last_change_detected_at`. Čas měření může chybět. Při zapnutém zapalování a nulové rychlosti může být **Probíhá jízda** zapnuté a **V pohybu** vypnuté.

## Obnova po restartu

Po prvním úspěšném načtení integrace uchovává poslední hodnoty každého vozidla v soukromém úložišti Home Assistantu. Při restartu nebo novém načtení je zobrazí před připojením k Mojio. Při výpadku nebo neúplné odpovědi zachová poslední známá měření. Stáří polohy a rychlosti ověřte podle původních časů měření. Při vyhodnocení údajů starších než pět minut se dříve aktivní jízda nebo pohyb změní na neznámý stav.

Uložené hodnoty obsahují poslední polohu. Integrace do tohoto úložiště nekopíruje přihlašovací údaje, VIN, registrační značku ani trasu jízdy. Změny zapisuje dávkově během minuty a při řádném ukončení. Po odebrání integrace se uložené hodnoty příslušného účtu smažou. Historii spravuje Recorder samostatně. Při úplném znovunačtení integrace může Home Assistant na okamžik označit entity jako nedostupné.

## Dostupné informace

- **Jízda a poloha** zahrnují GPS, přesnost, nadmořskou výšku, směr, rychlost, otáčky, zapalování, parkování, volnoběh, zrychlení a zpomalení.
- **Provozní údaje** zahrnují napětí autobaterie, vyhodnocení rizika vybití, tachometr podle Mojio, vzdálenost od instalace, spotřebu v litrech na 100 km a vypočtený objem spotřebovaného paliva. Hladinu paliva integrace přidá, jakmile ji vůz poskytne.
- **Výstrahy** zahrnují kontrolku motoru, chybové kódy, otřes, odtah, nehodu, prudký manévr a připojení autobaterie. Jednotlivé chybové kódy naleznete v atributu `codes` senzoru **Počet chybových kódů**.
- **Poslední dokončená jízda** obsahuje začátek, konec, vzdálenost, dobu, průměrnou a maximální rychlost, spotřebu, nejvyšší otáčky, prudké manévry a volnoběh.
- **Diagnostika** zahrnuje model a firmware adaptéru, připojení, mobilní signál v dílcích a údaje přijímače GPS. Další entity včetně VIN, registrační značky a os akcelerometru můžete zapnout v seznamu entit zařízení.

Dostupnost údajů se liší podle vozidla a adaptéru. Hodnoty tachometru a spotřeby může Mojio dopočítávat. Integrace čerpá z rozhraní webové aplikace, jehož formát se může změnit.

## Kniha jízd a události

V nabídce **Vývojářské nástroje → Akce** vyberte entitu polohy požadovaného vozidla. V ukázkách nahraďte `device_tracker.muj_vuz_poloha` skutečným ID entity. Výsledky obou akcí jsou seskupené podle ID entity. Parametr `limit` přijímá hodnoty od 1 do 50.

```yaml
action: chytre_auto.get_trips
target:
  entity_id: device_tracker.muj_vuz_poloha
data:
  limit: 5
  include_route: false
response_variable: kniha_jizd
```

Položky `trips` obsahují délku v km, časy v UTC, doby v sekundách, rychlosti v km/h, zrychlení v m/s² a spotřebu v L/100 km. Při nastavení `include_route: true` získáte také počáteční a cílové souřadnice, adresy a kódovanou trasu `polyline`, pokud je Mojio dodá. Citlivé údaje tak mohou být součástí výsledku akce a stopy automatizace. Běžnou historii polohy ukládá Home Assistant podle nastavení Recorderu.

```yaml
action: chytre_auto.get_activities
target:
  entity_id: device_tracker.muj_vuz_poloha
data:
  limit: 10
response_variable: udalosti
```

Pole `activities` obsahuje události vybraného vozu z posledních 100 záznamů účtu. Každá položka obsahuje název, typ a dostupný čas události.

## Kontroly a licence

Při každém pushi a pull requestu prověří GitHub Actions repozitář pomocí HACS a Hassfestu. Testy používají nejnižší podporovanou verzi Home Assistantu podle `hacs.json` a aktuální stabilní verzi. Pracují se smyšlenými daty. [Výsledky kontrol](https://github.com/CooLajz/mojio-T-Mobile-CZ/actions/workflows/validate.yaml)

Zdrojový kód je k dispozici pod [licencí MIT](LICENSE).
