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

## Karty na nástěnku

Karty se instalují přímo s integrací. Po aktualizaci restartujte Home Assistant a znovu načtěte nástěnku v prohlížeči nebo aplikaci. V nabídce **Upravit nástěnku → Přidat kartu** vyhledejte **Chytré auto**. V editoru vyberte entitu **Poloha** svého vozu. Soubory JavaScriptu se registrují automaticky.

| Karta | Co zobrazuje |
| --- | --- |
| **Živá jízda** | Při parkování uvidíte polohu vozu bez trasy a časů. Během jízdy se zobrazí start A, aktuální poloha, rychlost, čas posledního zaměření GPS a průběžná spotřeba. Mapa upraví měřítko podle celé dosavadní trasy. |
| **Přehled auta** | Stav jízdy, zónu, rychlost, uplynulý čas a ujeté kilometry během jízdy, napětí baterie a zapalování. U zaparkovaného vozu uvidíte, od kdy stojí. Klepnutím na zónu otevřete podrobnosti polohy. |
| **Kapitoly jízdy** | Zaznamenaný volnoběh a zastávky ve vybrané jízdě. Výběrem kapitoly přesunete přehrávání i značku na mapě. V mapě přes celé okno je seznam dostupný pod časem jízdy. |
| **Kniha jízd** | Posledních 10 dokončených jízd s mapou, délkou, dobou, průměrnou spotřebou a množstvím paliva v litrech. Počet jízd můžete upravit. Vyberte řádek pro zobrazení trasy. Tlačítkem vpravo nahoře otevřete mapu přes celé okno. |
| **Rychlost** | Průběh poslední dokončené nebo vybrané jízdy, čas odjezdu a příjezdu, průměr a maximum. Posouvejte prst nebo ukazatel po grafu, případně použijte šipky na klávesnici. Pokud je k dispozici odpovídající poloha, zvýrazní se i na mapě. |
| **Spotřeba** | Denní a měsíční váženou spotřebu, počet jízd, vzdálenost a spotřebované litry. Můžete přepnout i na jednotlivé jízdy. |
| **Ujeté kilometry** | Denní a měsíční součty vzdáleností dokončených jízd z místního archivu. Výběrem sloupce vyfiltrujete období v Knize jízd. |
| **Heatmapa jízd** | Nejčastěji projížděná místa a samostatné vrstvy startů a cílů. Zobrazí zadaný počet posledních dní nebo celý místní archiv. |

V nástěnce typu **Sekce** nastavíte velikost karty na záložce **Rozložení**. Pro ruční změnu výšky vypněte **Automatická výška**, pokud je zapnutá. Přidělený prostor využije mapa, graf nebo seznam jízd. V menší Knize jízd můžete seznam posouvat.

Když kartu posunete mimo obrazovku, skryjete její sekci nebo přepnete do jiné záložky prohlížeče, karta přestane vykreslovat a pozastaví vlastní časovače. Sdílená data se obnovují, dokud je potřebuje některá viditelná karta. Při návratu ke stále otevřené nástěnce zůstane zachovaný výběr, filtr i přiblížení mapy. Přehrávání pozastavené po skrytí mapy i grafu můžete znovu spustit tlačítkem **Přehrát jízdu**. Integrace dál přijímá a ukládá měření nezávisle na otevřených kartách.

Kniha jízd, graf rychlosti a pohled **Jízdy** na kartě Spotřeba pro stejnou entitu sdílejí výběr v otevřené nástěnce. Na starší jízdy přejdete šipkami pod seznamem. Kalendář v hlavičce otevře stránku u zvoleného data. Pokud v daný den chybí odpovídající jízda, otevře poslední dřívější jízdu nebo nejstarší dostupnou jízdu. Pro další vůz přidejte karty s jeho vlastní entitou polohy.

### Úpravy knihy jízd

Jako správce Home Assistantu otevřete v **Knize jízd** tlačítko **Upravit**. Zadejte název cesty, vyberte dvě nebo více dokončených jízd stejného vozidla a zvolte **Spojit vybrané jízdy**. Po výběru spojené jízdy můžete upravit její části nebo ji rozpojit zpět na původní jízdy. Při výběru částí můžete procházet i starší stránky. Počítadlo v úpravách ukazuje celkový výběr i počet zaškrtnutých jízd mimo aktuální stránku.

Spojená jízda se v knize a souhrnech počítá jednou, v období odjezdu první viditelné části. Vedle doby strávené jízdou uvidíte celkovou dobu včetně zastávek. Průměrná spotřeba vychází z doložených litrů a kilometrů těch částí, které mají údaj o palivu. U neúplných záznamů karta ukáže pokrytí.

V úpravách vyberte jízdy nebo části spojené jízdy a zvolte **Skrýt vybrané**. Změna se ihned projeví v knize a souhrnech. Vedle tlačítka **Zavřít** zapněte **Zobrazit skryté** a u vybrané jízdy zvolte **Zviditelnit**. Heatmapa dál zobrazuje poslední hotový snímek. Změnu viditelnosti zpracuje až při dalším spuštění akce **Přepočítat heatmapu jízd**.

Zaškrtnutým jízdám můžete přiřadit nebo odebrat více barevných štítků najednou. Filtrem v Knize jízd, Spotřebě i Ujetých kilometrech vyberete jeden štítek pro dané vozidlo. Kliknutím na štítek v řádku jízdy filtr zapnete nebo zrušíte. Výběr štítku se použije i v dialogu **Upravit**. V jeho části **Štítky** můžete vybraný štítek přejmenovat, změnit jeho barvu nebo jej smazat ze všech jízd účtu.

Kartu **Kapitoly jízdy** (`custom:chytre-auto-kapitoly`) přidejte se stejnou entitou polohy jako Knihu jízd. Zastávky mezi částmi spojené cesty můžete pojmenovat. V přehrávači je můžete přeskočit. Podrobnosti volnoběhu se ukládají tehdy, když je Mojio poskytne. U starších záznamů je můžete zkusit doplnit akcí `chytre_auto.resync_trips` za vybraný den nebo měsíc.

### Délkový filtr v Knize jízd

V nastavení karty **Kniha jízd** zadejte do pole **Jízdy delší než (km)** například `0,1` km. Zobrazí se jízdy delší než 100 metrů, včetně jízd bez údajů o spotřebě. Filtr se započítá i při výběru dne nebo měsíce a při procházení starších stránek. Hodnota `0` zobrazí všechny jízdy.

```yaml
type: custom:chytre-auto-jizdy
entity: device_tracker.muj_vuz_poloha
min_km: 0.1
```

### Spotřeba podle dnů a měsíců

V hlavičce karty **Spotřeba** můžete přepínat mezi dny (**D**), měsíci (**M**) a jednotlivými jízdami (**J**). Ve výchozím nastavení zobrazí sedm kalendářních dnů včetně dneška a jízdy delší než 1 km. V editoru můžete zvolit výchozí pohled, počet sloupců a hranici délky. Přepínač přímo v kartě slouží k dočasné změně pohledu. Šipkami zobrazíte starší nebo novější období.

**Výběr v grafu filtruje Knihu jízd.** Umístěte obě karty na stejnou nástěnku a vyberte v nich stejnou entitu **Poloha**. Klepněte na sloupec dne nebo měsíce. Kniha zobrazí dokončené jízdy s odjezdem v daném období podle časového pásma Home Assistantu a nastaveného délkového filtru. Šipkami můžete procházet další stránky výběru.

Hranici délky pro výpočet průměru nastavíte na kartě **Spotřeba**. Výběrem sloupce se do Knihy jízd přenese pouze období. V knize rozhoduje její vlastní nastavení **Jízdy delší než (km)**. Výběr období zrušíte dalším klepnutím na stejný sloupec nebo tlačítkem **Zrušit filtr** v knize. Výběr se týká pouze daného vozu v otevřeném okně.

- Pro každý den či měsíc se sečtou litry a kilometry všech dokončených jízd splňujících podmínku. Spotřeba v l/100 km je `100 × součet litrů / součet kilometrů`. Stejně se počítá průměr za celé zobrazené období. Při jízdě 20 km za 10 l/100 km a další jízdě 80 km za 5 l/100 km je výsledkem 6 l/100 km.
- Rozhoduje místní čas odjezdu v časovém pásmu Home Assistantu. Celá jízda přes půlnoc patří ke dni odjezdu. Dnešek a aktuální měsíc obsahují dosud dokončené jízdy.
- Jízda dlouhá přesně `min_km` nevyhoví. U jízd bez spotřeby se vynechají litry i kilometry a karta uvede počet vynechaných jízd. Pomlčka označuje období bez použitelných záznamů. Filtr záměrně vyloučí krátké cesty, takže výsledek se může lišit od spotřeby celého vozu.
- Nastavení `limit` určuje počet sloupců. Souhrny nezávisí na počtu řádků v knize jízd. Pohled **Jízdy** porovnává jednotlivé jízdy z aktuálně načtené stránky knihy.

```yaml
type: custom:chytre-auto-spotreba
entity: device_tracker.muj_vuz_poloha
period: month
limit: 12
min_km: 1
```

Hodnoty `period` jsou `day`, `month` a `trip`. Pokud chcete zobrazit denní i měsíční graf současně, přidejte kartu dvakrát s různou hodnotou `period`.

### Ujeté kilometry

Karta **Ujeté kilometry** sčítá vzdálenosti dokončených jízd podle data odjezdu v časovém pásmu Home Assistantu. Zahrnuje i krátké cesty a cesty bez údajů o spotřebě. Počet jízd s chybějící vzdáleností uvádí pod grafem.

Přepínačem **D / M** v hlavičce změníte zobrazení a šipkami přejdete na starší nebo novější období. Klepnutím na sloupec se v **Knize jízd** stejného vozu zobrazí dokončené jízdy z vybraného dne nebo měsíce. Ve výchozím nastavení karta zobrazí sedm dní.

```yaml
type: custom:chytre-auto-kilometry
entity: device_tracker.muj_vuz_poloha
period: month
limit: 12
```

### Heatmapa jízd

Přidejte kartu **Chytré auto – Heatmapa jízd**, vyberte entitu **Poloha** svého vozu a zvolte období. Se zapnutým přepínačem **Omezit na poslední dny** zadejte počet dní včetně dneška (výchozí hodnota 30). Vypnutím přepínače zobrazíte celý místní archiv. Na mapě přepínáte mezi vrstvami **Trasy**, **Starty** a **Cíle**. Mapu můžete otevřít přes celé okno, posouvat a přibližovat.

```yaml
type: custom:chytre-auto-heatmap
entity: device_tracker.muj_vuz_poloha
limit_days: false
```

Pro zobrazení posledních dvou let zadejte například `limit_days: true` a `days: 730`.

Každý přepočet spustíte akcí **Chytré auto – Přepočítat heatmapu jízd**. V **Nástrojích pro vývojáře → Akce** vyberte polohu vozidla. Stejnou akci můžete naplánovat v automatizaci, například na noc. Pro více vozů vyberte jejich entity polohy.

```yaml
action: chytre_auto.update_heatmap
target:
  entity_id: device_tracker.muj_vuz_poloha
```

- Akce spustí výpočet na pozadí. První běh projde celý místní archiv jízd po dávkách. Další běh znovu načte jen nové, změněné nebo smazané záznamy. Při změnách se z připravené geometrie obnoví společné spojnice. Denní součty zůstávají v SQLite a při přepočtu je k dispozici předchozí hotová mapa.
- Počítají se dokončené jízdy podle dne odjezdu v časovém pásmu Home Assistantu. Přepočet srovnává jednotlivé jízdy po pořadě se souvislými, dříve pozorovanými úseky. Sleduje směr, návaznost a délku zaznamenaných kroků. Po sestavení sítě porovná jízdy ještě jednou s celým výsledkem. Společný úsek může zahrnout průjezdy oběma směry. Stejná jízda se na jedné spojnici započítá jednou. Krátké trojúhelníky uvnitř společného koridoru se srovnají na doloženou spojnici. Sloučené průjezdy se i potom počítají po jednotlivých jízdách. Při oddálení se průběh zjednoduší podle měřítka.
- Blízké starty a cíle mají vlastní vrstvy. Body vzdálené do 150 m od nejčastějšího místa ve skupině se zobrazí jako jeden bod se součtem odjezdů nebo příjezdů. Rozostřená plocha má poloměr 150 m v měřítku mapy.
- Pro trasy se používá uložená linie Mojio nebo souvislé úseky z místních GPS záznamů. Při podezřelém skoku se trasa rozdělí na samostatné části. Dostupné starty a cíle se započítají i u jízdy bez trasy. Mapa uvádí čas posledního přepočtu a stav nedokončeného importu.
- Přepočet ani načtení heatmapy neposílá dotazy do Mojio. Pro mapový podklad se používají stejné dlaždice Home Assistantu jako v Knize jízd.

Akce **Resetovat heatmapu jízd** smaže vypočtenou mapu vybraného vozidla. Nový výpočet spustíte původní akcí **Přepočítat heatmapu jízd**. Archiv jízd zůstane k dispozici. Po aktualizaci na verzi 0.2.25 doplní nejbližší přepočet do heatmapy i dříve uložené jízdy starší než rok.

```yaml
action: chytre_auto.reset_heatmap
target:
  entity_id: device_tracker.muj_vuz_poloha
```

### Místní archiv v Home Assistantu

Od verze 0.2.3 se při prvním připojení automaticky vytvoří samostatná databáze SQLite pro každý účet v souboru `.storage/chytre_auto.<ID položky>.sqlite3` v konfiguraci Home Assistantu. Integrace nejprve uloží nejnovější dokončené jízdy a události. Zbytek dostupné historie Mojio stáhne po stránkách na pozadí. Při přerušení pokračuje z poslední uložené stránky. Po dobu importu jsou souhrny předběžné.

Kniha jízd, denní i měsíční souhrny, starší trasy, naměřené rychlosti a seznam událostí se čtou místně i při výpadku Mojio. Načtení karty s historií nevyžaduje dotaz na Mojio. Integrace kontroluje nové záznamy a doplňuje změny posledních jízd. Starší archiv se celý opakovaně nestahuje. Pro nová data z vozu, aktuální jízdu a případně mapové podklady je stále potřeba připojení k internetu. Nové záznamy se ukládají, i když nemáte nástěnku otevřenou.

**Doplnění starší mezery.** Pokud Vám v knize chybí dříve dokončené jízdy, použijte akci **Znovu načíst jízdy za období**. Zadejte měsíc nebo den odjezdu v časovém pásmu Home Assistantu. Kontrola proběhne na pozadí a doplní záznamy dostupné u Mojio. Nevytvoří chybějící místní vzorky rychlosti ani polohy. Po aktualizaci se celý archiv automaticky znovu nestahuje.

```yaml
action: chytre_auto.resync_trips
target:
  entity_id: device_tracker.muj_vuz_poloha
data:
  period: "2026-03"
```

Při chybě zápisu měření integrace opakuje pokus po 30 sekundách. Po dobu potíží uchová v paměti až 10 000 čekajících měření na vozidlo. Při zaplnění se vyřadí nejstarší položky. Po ukončení Home Assistantu při trvající chybě disku se neuložená měření ztratí.

**Soukromí a uchování dat.** Databáze zahrnuje i dostupné trasy, adresy a souřadnice začátku a konce cest, údaje o jízdách a měření polohy. Do archivu se neukládají přihlašovací údaje ani přístupové tokeny. Soubor není samostatně šifrován. Chraňte přístup ke konfiguraci i zálohám Home Assistantu. Archiv nemá časové omezení uchování. Při běžné aktualizaci či restartu zůstává zachován. Odebráním položky integrace smažete i její místní archiv. Původní úložiště posledních stavů se zachovává samostatně.

### Rychlost na mapě a v grafu

Na samostatné kartě **Rychlost** můžete šipkami přecházet i na starší a novější stránky jízd.

Na stejné nástěnce zvolte pro karty **Kniha jízd** a **Rychlost** stejnou entitu polohy. Přesuňte ukazatel nad graf a na trase se zvýrazní odpovídající místo s rychlostí a časem. Kliknutím nebo klepnutím na bod grafu nastavíte u dokončené jízdy posuvník přehrávání na vybraný čas. Pokud přehrávání běží, pozastaví se. Když ukážete na barevnou část trasy nebo na ni klepnete, zvýrazní se stejný okamžik v grafu. Šipkami vlevo a vpravo můžete procházet graf po sekundách. Klávesou **Enter** nastavíte bod pro přehrávání a klávesou **Esc** ukončíte náhled.

V editoru **Knihy jízd** můžete vybrat **Pevné maximum** nebo **Dynamickou stupnici podle jízdy**. Karta **Rychlost** pro stejnou entitu polohy převezme stejné barvy. Značky v legendě jsou po násobcích 10 km/h a jejich počet odpovídá dostupné šířce. Krajní hodnota ukazuje maximum stupnice zaokrouhlené na celé km/h. Při přehrávání nebo výběru bodu na trase ukazuje barevná tečka rychlost autíčka na stupnici ve vložené mapě i přes celé okno. Při přehrávání a posunu přehrávače se tečka pohybuje plynule podle času jízdy.

- U pevné stupnice nastavte maximum v km/h. Výchozí hodnota je **180 km/h**. Každé vozidlo může mít v Knize jízd jinou hodnotu. Rychlost na maximu a vyšší má stejnou červenou barvu a v grafu se zobrazí skutečná naměřená hodnota.
- Dynamická stupnice používá maximum ze vzorků vybrané jízdy. U probíhající jízdy se může s novým maximem přepočítat. Graf používá také rychlosti bez přiřazené polohy, takže některé hodnoty lze zobrazit pouze v grafu.
- Samostatná karta **Živá jízda** má vlastní volbu stupnice v editoru. Výchozí maximum je 180 km/h. V dynamickém režimu se použije nejvyšší dosud naměřená rychlost probíhající jízdy.
- Stupnice určuje barvy. **Rychlostní limit** dál slouží ke zvýraznění úseků, které limit překročily.

V YAML odpovídají nastavení volby `speed_scale: fixed` s hodnotou `speed_scale_max: 110` nebo `speed_scale: dynamic`.

Značka **≈** označuje dopočítaný údaj mezi dvěma měřeními. Rychlost se mění lineárně s časem, bod postupuje podle délky zaznamenané trasy. Chybějící rychlost mezi měřeními vzdálenými přes 45 sekund znázorňuje šedá přerušovaná spojnice bez výplně. Po spojnici můžete vybírat čas stejně jako ve zbytku grafu. Po šedé trase se autíčko posune podle dostupných poloh GPS. Bez spolehlivě přiřazené polohy zůstane dostupný výběr času v grafu. Dopočet slouží k prohlížení jízdy a nemění historii, průměry, spotřebu ani četnost zpráv z vozu.

### Zvýraznění překročení rychlosti

Na kartě **Kniha jízd** nebo **Živá jízda** zadejte pod mapou **Limit** v km/h nebo vyberte rychlou volbu **50**, **90** či **130**. Při limitu 90 km/h se zvýrazní pouze rychlosti **vyšší než 90 km/h**. Přesně 90 km/h je v limitu. Porovnává se hodnota před zaokrouhlením. Zadaný limit platí pro celou zobrazenou trasu. Karta nezjišťuje povolenou rychlost na jednotlivých silnicích.

Červená čára označuje úseky nad limitem, zbytek trasy zůstává šedý. Šedá může znamenat také chybějící údaje. Začátek a konec zvýraznění mezi měřeními jsou odhadnuté stejně jako průběh rychlosti v grafu. Samostatné měření nad limitem se známou polohou se zobrazí jako bod. Pod mapou uvidíte počet úseků a případných samostatných bodů.

Limit můžete měnit také v mapě přes celé okno. Při přepínání jízd v kartě zůstane zachován. Křížkem vedle rychlých voleb nebo vymazáním hodnoty obnovíte barvení trasy podle rychlosti. Změny pod mapou jsou dočasné. Pro trvalé nastavení zadejte v editoru karty **Výchozí rychlostní limit (km/h)** nebo v YAML nastavte `speed_limit: 90`. Bez této volby se karta otevře s původní barevnou stupnicí.

Na kartě **Rychlost** označuje limit vodorovná přerušovaná čára s hodnotou v km/h. Části křivky nad limitem se zvýrazní červeně. Graf ihned převezme změnu i zrušení limitu v **Knize jízd** pro stejnou entitu polohy, včetně ovládání v mapě přes celé okno. Pokud otevřete více knih pro stejný vůz, použije se naposledy upravený limit. Graf může ukázat i překročení bez spolehlivé polohy GPS, které nelze zakreslit do mapy.

Používáte-li kartu **Rychlost** samostatně, můžete v jejím editoru nastavit **Limit bez Knihy jízd (km/h)** nebo v YAML zadat `speed_limit: 90`. Jakmile je pro stejný vůz otevřená Kniha jízd, její nastavení má přednost.

### Probíhající jízda v knize

Na nejnovější stránce Knihy jízd se za jízdy objeví řádek **Probíhající jízda**. Vyberte jej pro živou mapu a průběh rychlosti. Karta **Rychlost** pro stejnou entitu polohy se přepne na tuto jízdu. Mapa a graf se rozšiřují s novými hlášeními vozu. Když je vybraná starší jízda, můžete ji dál prohlížet a na živou přepnout kdykoli.

Po dojezdu mohou být poslední hodnoty chvíli označené **Čeká na dokončení**. Jakmile se hotová jízda objeví v archivu, vybraný záznam se přepne na uloženou verzi. Výběr období podle spotřeby zahrnuje dokončené jízdy.

### Mapa v knize jízd

Vyberte jízdu a v pravém horním rohu mapy stiskněte tlačítko **Otevřít mapu přes celé okno**. Mapu posouvejte tažením a přibližujte kolečkem myši, dvěma prsty nebo tlačítky **+** a **−**. Tlačítkem pod nimi zobrazíte opět celou trasu. U bodů se spárovanou rychlostí uvidíte po klepnutí nebo najetí myší čas a rychlost. Mapu zavřete křížkem nebo klávesou **Esc**. Vybraná jízda zůstane zachovaná.

Pod mapou můžete přehrát zaznamenanou cestu nebo se posunout po její časové ose. Kliknutím nebo klepnutím na zaznamenaný úsek nastavíte čas na mapě i na posuvníku. Spuštěné přehrávání se pozastaví. Tlačítkem **Přehrát jízdu** navážete od vybraného místa. Stejné ovládání je dostupné i v mapě přes celé okno. Ikonou auta vedle rychlosti přehrávání zapnete **Sledovat auto**. Při přehrávání i posunu po časové ose se mapa vycentruje na vozidlo a zachová přiblížení. Volba je společná pro vloženou i zvětšenou mapu. Tažením mapy nebo zobrazením celé trasy sledování vypnete. Autíčko se natočí hned při vjezdu do dalšího úseku. Pokud lze GPS body spolehlivě přiřadit k trase z Mojio, autíčko sleduje její čáru včetně vrcholů mezi měřeními. Pro ostatní úseky se použijí zaznamenané GPS body. Při stání může mapa použít uložený směr. Při výpadku polohy používá přehrávání do dalšího spolehlivého bodu poslední známou polohu a označí ji v popisku. U trasy bez časově spárované rychlosti je stupnice šedá a ovládání limitu je vypnuté. Přehrávání polohy zůstává dostupné, pokud archiv obsahuje časované body trasy.

Čára odpovídá geometrii dodané Mojio nebo zaznamenaným GPS souřadnicím. Dlaždice podkladové mapy obsahují obraz silnic, takže z nich integrace neurčuje jejich skutečný průběh.

Pokud jsou v mezeře mezi dvěma zaznamenanými rychlostmi dostupné časované polohy, karta odhadne rychlost z délky a doby jednotlivých úseků GPS. V grafu ji vykreslí šedou přerušovanou čarou a při přehrávání i výběru myší ji u vozidla označí jako **Odhad**. Výpočet probíhá při otevření jízdy v prohlížeči. Archiv, průměry, maxima a překročení limitu používají původní údaje.


### Živá mapa

Když vůz parkuje, karta ukazuje jeho poslední známou polohu a zónu. Jakmile se zapne **Probíhá jízda**, přepne se na trasu. Při čekání na semaforu zůstává trasa viditelná i při nulové rychlosti. Pokud kartu otevřete až během jízdy, načte dosavadní body z místní databáze a dostupnou trasu z Mojio. Další body přibývají podle hlášení vozu. Volba **Sledovat auto** během jízdy posouvá mapu za novou polohou při zvoleném přiblížení. Autíčko se natáčí podle nových údajů o směru nebo podle pohybu mezi GPS body. Dokud Mojio nepotvrdí začátek jízdy, karta vychází z času zapnutí stavu v Home Assistantu a upozorní na možnou neúplnost.

Od verze 0.2.1 si viditelnost řídíte sami v nastavení karty. **Pokud se karta přidaná ve verzi 0.2.0 při parkování stále skrývá**, otevřete **Upravit kartu → Viditelnost** a odstraňte podmínku **Probíhá jízda = zapnuto**. Aktualizace nemění uložené podmínky na Vaší nástěnce.

Tlačítkem v pravém horním rohu otevřete živou mapu přes celé okno. Při jízdě je na ní k dispozici aktuální barevná stupnice a volba **Sledovat auto**.

V ukázce nahraďte ID entity polohy skutečným ID svého vozu.

```yaml
type: custom:chytre-auto-zive
entity: device_tracker.muj_vuz_poloha
```

### Palivo za jízdu

- V **Knize jízd** ukazuje sloupec **Palivo** množství v litrech za konkrétní cestu. Například při délce 21,5 km a průměru 5,8 l/100 km vychází 1,247 l. Karta zobrazí 1,25 l. Při výpočtu se používají původní hodnoty z Mojio před zaokrouhlením. Pokud údaje chybějí, zobrazí se pomlčka.
- **Živá jízda** přednostně počítá rozdíl aktuálního a výchozího stavu počítadla spotřebovaného paliva v Mojio. Pro průměr v l/100 km potřebuje také časově odpovídající změnu tachometru. Po otevření uprostřed jízdy načte výchozí hodnoty čítačů z místního archivu.
- Když čítač chybí, je zastaralý nebo se vynuloval, využije karta dostupnou délku a průměr právě probíhající jízdy. Pokud je k dispozici jen dlouhodobý průměr vozu a vzdálenost, uvidíte **Odhad za jízdu** a **Průměr vozu**. Bez dostatečných údajů karta na data počká.
- Mojio může množství paliva dopočítávat. Průběžná hodnota se může od dokončené jízdy lišit. Pro automatizace je dostupný senzor **Palivo spotřebované při poslední jízdě** v litrech.

### Příklad společné sestavy

Vložte do ruční karty a nahraďte ID polohy u všech karet. Jednotlivé karty můžete přidat také samostatně. Parametr `limit` přijímá 1 až 50 sloupců v grafu nebo jízd v knize. U spotřeby udává `min_km` hranici délky v kilometrech.

```yaml
type: vertical-stack
cards:
  - type: custom:chytre-auto-prehled
    entity: device_tracker.muj_vuz_poloha
  - type: custom:chytre-auto-rychlost
    entity: device_tracker.muj_vuz_poloha
  - type: custom:chytre-auto-spotreba
    entity: device_tracker.muj_vuz_poloha
    min_km: 1
    limit: 7
  - type: custom:chytre-auto-kilometry
    entity: device_tracker.muj_vuz_poloha
    period: day
    limit: 7
  - type: custom:chytre-auto-jizdy
    entity: device_tracker.muj_vuz_poloha
    limit: 10
```

### Přesnost a historie

- Začátek, konec, souhrny a dostupná linie dokončené jízdy pocházejí z Mojio. Karty převádějí časy do časového pásma podle nastavení Home Assistantu.
- Pro graf rychlosti a polohy se od verze 0.2.3 ukládají skutečná měření přímo z přijatých zpráv a kontrol REST podle původních časů. Zápis probíhá po dávkách přibližně po 30 sekundách a při řádném ukončení. Recorder není pro karty nutný. Integrace z něj nepřebírá starší data a nemění jeho nastavení.
- Barva úseku plynule přechází mezi rychlostmi dvou sousedních měření. Rychlost párujeme s polohou při rozdílu nejvýše 5 sekund. Uvedená nepřesnost GPS i odchylka od trasy smí být nejvýše 50 m. Při mezeře přes 45 sekund se barevná čára přeruší. Šedá část trasy z Mojio znamená, že pro ni chybí spolehlivě přiřazená rychlost.
- U cest před zahájením místního záznamu nebo během výpadku mohou být dostupné jen souhrny a linie trasy z Mojio. Z ní nelze zpětně určit okamžitou rychlost. Pokud Mojio linii nemá, použije se dostupná místní historie GPS.
- Mapa načítá podklad přes Home Assistant. Linie trasy se vykresluje v prohlížeči. Historie polohy i snímky nástěnky mohou prozradit místa, která navštěvujete.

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

Živé zprávy integrace zpracovává ihned po přijetí. Protokol WebSocket má vlastní kontrolu spojení pomocí zpráv PING s nastaveným intervalem 45 sekund. Přes REST se samostatně načítá stav všech vozidel účtu.

V **Nastavení → Zařízení a služby → Chytré auto → Nastavit → Intervaly a záznam WebSocketu** můžete pro celý účet upravit dobu ticha před obnovou WebSocketu a oba běžné intervaly kontroly vozidel přes REST. Nastavení se projeví po uložení i v běžící integraci.

Společná diagnostika je na zařízení **Účet Chytré auto**. Zobrazuje stav připojení REST, WebSocketu a záznamu zpráv, aktuální interval REST, nastavenou dobu ticha a časy dalších i posledních kontrol. Čas pravidelné kontroly REST se může posunout, pokud změna stavu vozu vyvolá přednostní kontrolu. U WebSocketu se zobrazuje očekávaný čas obnovy při pokračujícím tichu nebo čas opakování pokusu po odpojení. Při aktualizaci se původní diagnostické entity REST a WebSocketu u vozidel skryjí a zůstanou dostupné pod stejnými ID pro existující automatizace.

| Situace | Výchozí interval kontroly vozidel přes REST |
| --- | --- |
| Všechna vozidla stojí, zapalování není zapnuté a WebSocket je připojený | 10 minut |
| Alespoň jedno vozidlo jede, má zapnuté zapalování nebo je stav jízdy nejasný | 1 minuta |
| WebSocket je odpojený a REST funguje | 1 minuta |
| Kontroly REST opakovaně selhávají | Postupně 1, 2, 4 a 5 minut. Delší čekání požadované službou se respektuje. |

Změna zapalování, jízdy nebo ID poslední jízdy přes WebSocket vyvolá přednostní kontrolu. Po dojezdu integrace ověří dokončenou jízdu i při stejném ID. Pokud ještě chybí, zopakuje kontrolu s odstupy 1, 2 a 5 minut. Adaptéry a události kontroluje při parkování obvykle po 10 minutách, během jízdy po 2 minutách.

**Zpoždění při odjezdu.** Když spojení zůstane otevřené, ale zpráva o odjezdu chybí, další běžná kontrola se řídí intervalem pro parkování. Navíc záleží na tom, kdy adaptér a Mojio údaje skutečně zpřístupní. U zaparkovaného vozu je delší přestávka mezi měřeními běžná.

Při odpojení WebSocketu se integrace pokusí obnovit spojení po 5 sekundách. Při dalších neúspěších čekání prodlužuje až na 5 minut. Pomalá kontrola REST obnovu nezdržuje. Pokud REST potvrdí jízdu a přes otevřený WebSocket alespoň 30 sekund nepřišla užitečná aktualizace daného vozu, integrace spojení obnoví. Ticho vyhodnocuje při kontrole REST pro každý vůz zvlášť. Samotné ID nebo čas úpravy záznamu ticho nepřeruší. Vynucená obnova kvůli tichu je společná pro celý účet a může proběhnout nejvýše jednou za pět minut.

Na zařízení **Účet Chytré auto** najdete čas poslední vynucené obnovy. Pro konkrétní vůz je čas `last_silence_reconnect_at` také v atributech jeho entity **Poslední zpráva z WebSocketu**. Atribut se zobrazí po prvním pokusu a platí do restartu nebo znovunačtení integrace.

Když na otevřeném spojení **po nastavenou dobu nedorazí užitečná telemetrie z žádného vozidla účtu**, integrace je obnoví i během parkování. Výchozí doba je 45 minut. Kontrolní zprávy PING a PONG, opakované snímky ani opožděná měření dobu ticha neukončí. Tato obnova nepřidává pravidelné dotazy přes REST. Čas posledního pokusu je v atributu `last_idle_reconnect_at`.

Atributy `last_message_received_at` a `last_telemetry_received_at` rozlišují poslední přijatou zprávu pro vozidlo a poslední užitečnou aktualizaci. Opožděné úplné měření může doplnit chybějící hodnotu v místním archivu pod původním časem měření. Stávající hodnoty v archivu i živý stav vozidla mají přednost.

Pokud se začátek jízdy objeví se zpožděním, otevřete entitu **Zapalování**. Po první zjištěné změně mezi zapnutým a vypnutým stavem najdete v atributech zdroj změny `last_change_source` (`websocket` nebo `rest`), čas měření podle Mojio `last_change_measured_at` a čas zjištění změny integrací `last_change_detected_at`. Čas měření může chybět. Při zapnutém zapalování a nulové rychlosti může být **Probíhá jízda** zapnuté a **V pohybu** vypnuté.

### Záznam WebSocketu při jízdě

V **Nastavení → Zařízení a služby → Chytré auto – T-Mobile CZ → Nastavit** otevřete **Intervaly a záznam WebSocketu** a zapněte **Zaznamenávat zprávy WebSocketu**. Po jízdě volbu vypněte, v nastavení účtu vyberte **Stáhnout soukromý záznam WebSocketu** a na další obrazovce tlačítkem otevřete odkaz. Přepnutí nevyžaduje restart a zaznamenávání je ve výchozím stavu vypnuté.

V souboru JSONL je jedna událost na řádku. `received_at` je čas přijetí v HA v UTC. U zpráv najdete původní strukturu JSON v poli `payload`, včetně zpráv přeskočených při aktualizaci stavu auta. Jedna zpráva může být seznam změn pro více vozidel. Vozidlo rozlišíte podle `Id` v datech Mojio. Pole `outcomes` uvádí výsledek zpracování v pořadí položek a počet opožděných vzorků předaných archivu. Záznam obsahuje také připojení, odpojení a důvod řízené obnovy. U nepodporované nebo nadlimitní zprávy se uloží jen informace o vynechání. Autentizace spojení se nezaznamenává a rozpoznaná přihlašovací pole ve zprávách se začerní.

Záznam se ukládá lokálně po dávkách. Na účet se uchovávají nejvýše dva soubory po 4 MiB a starší data se postupně obměňují. Po vypnutí zůstane záznam ke stažení. Soubory mohou obsahovat souřadnice, trasy a identifikátory vozidel. Sdílejte je soukromě po kontrole obsahu.

## Obnova po restartu

Po prvním úspěšném načtení integrace uchovává poslední hodnoty každého vozidla v soukromém úložišti Home Assistantu. Při restartu nebo novém načtení je zobrazí před připojením k Mojio. Při výpadku nebo neúplné odpovědi zachová poslední známá měření. Stáří polohy a rychlosti ověřte podle původních časů měření. Při vyhodnocení údajů starších než pět minut se dříve aktivní jízda nebo pohyb změní na neznámý stav.

Pokud vozidlo v přehledu neočekávaně chybí, integrace dočasně znepřístupní jeho entity i archiv a při příští úspěšné kontrole ověří, zda se vrátilo. Tento stav přečká i restart. Druhá potvrzená absence nebo výslovné odebrání vozidla jej vyřadí z uloženého přehledu.

Uložené hodnoty obsahují poslední polohu. Integrace do tohoto úložiště nekopíruje přihlašovací údaje, VIN, registrační značku ani trasu jízdy. Změny zapisuje dávkově během minuty a při řádném ukončení. Po odebrání integrace se uložené hodnoty příslušného účtu smažou. Místní archiv jízd a historie entit v Recorderu jsou samostatné. Při úplném znovunačtení integrace může Home Assistant na okamžik označit entity jako nedostupné.

## Dostupné informace

- **Jízda a poloha** zahrnují GPS, přesnost, nadmořskou výšku, směr, rychlost, otáčky, zapalování, parkování, volnoběh, zrychlení a zpomalení.
- **Provozní údaje** zahrnují napětí autobaterie, vyhodnocení rizika vybití, tachometr podle Mojio, vzdálenost od instalace, spotřebu v litrech na 100 km a vypočtený objem spotřebovaného paliva. Hladinu paliva integrace přidá, jakmile ji vůz poskytne.
- **Výstrahy** zahrnují kontrolku motoru, chybové kódy, otřes, odtah, nehodu, prudký manévr a připojení autobaterie. Jednotlivé chybové kódy naleznete v atributu `codes` senzoru **Počet chybových kódů**.
- **Poslední dokončená jízda** obsahuje začátek, konec, vzdálenost, dobu, průměrnou a maximální rychlost, průměrnou spotřebu, spotřebované litry, nejvyšší otáčky, prudké manévry a volnoběh.
- **Diagnostika** zahrnuje model a firmware adaptéru, připojení, mobilní signál v dílcích a údaje přijímače GPS. Další entity včetně VIN, registrační značky a os akcelerometru můžete zapnout v seznamu entit zařízení.

Dostupnost údajů se liší podle vozidla a adaptéru. Hodnoty tachometru a spotřeby může Mojio dopočítávat. Integrace čerpá z rozhraní webové aplikace, jehož formát se může změnit.

## Kniha jízd a události

V nabídce **Vývojářské nástroje → Akce** vyberte entitu polohy požadovaného vozidla. V ukázkách nahraďte `device_tracker.muj_vuz_poloha` skutečným ID entity. Výsledky akcí jsou seskupené podle ID entity. Parametr `limit` přijímá hodnoty od 1 do 50.

```yaml
action: chytre_auto.get_trips
target:
  entity_id: device_tracker.muj_vuz_poloha
data:
  limit: 5
  include_route: false
  include_polyline: false
response_variable: kniha_jizd
```

Položky `trips` obsahují délku v km, časy v UTC, doby v sekundách, rychlosti v km/h, zrychlení v m/s², průměrnou spotřebu `trip_consumption` v l/100 km a množství paliva `trip_fuel_used` v litrech. Při nastavení `include_route: true` získáte také počáteční a cílové souřadnice, adresy a kódovanou trasu `polyline`, pokud je Mojio dodá. Pokud potřebujete pouze linii trasy, nastavte `include_polyline: true` a ponechte `include_route: false`. Výsledek pak zahrne `polyline` bez samostatných adres a souřadnic začátku a cíle. Citlivé údaje tak mohou být součástí výsledku akce a stopy automatizace. Pro čtení pouze z archivu i během aktivní jízdy použijte `completed_only: true`. Parametr `offset` přeskočí zadaný počet posledních dokončených jízd.

U dokončených jízd lze při opakovaném čtení se stejnými parametry poslat hodnotu `key` jako `known_key` a nastavit `completed_only: true`. Při shodě dostanete `unchanged: true` a stav archivu. Ponechte si poslední seznam jízd. Karty načítají linii trasy až pro vybranou jízdu. U dokončených jízd bez trasy a adres označuje `history_key` verzi detailu konkrétní jízdy. Klíč slouží pouze ke krátkodobému porovnání, po restartu nebo vytěsnění z paměti se může změnit. Během potvrzené jízdy integrace sdílí shodné požadavky na Mojio mezi otevřenými nástěnkami.

Volitelným parametrem `period: "2026-03-29"` vyberete den, pomocí `period: "2026-03"` celý měsíc. Výběr probíhá v místním archivu před stránkováním. Pole `total` obsahuje počet všech odpovídajících jízd. Pomocí `min_km: 0.1` zobrazíte jízdy delší než 100 metrů. Parametr `consumption_min_km: 1` vrátí jízdy delší než 1 km se známou spotřebou. Při kombinaci obou parametrů platí vyšší hranice a požadavek na známou spotřebu.

```yaml
action: chytre_auto.get_activities
target:
  entity_id: device_tracker.muj_vuz_poloha
data:
  limit: 10
response_variable: udalosti
```

Pole `activities` obsahuje události vybraného vozu z místního archivu. Každá položka obsahuje název, typ a dostupný čas události. Starší stránky získáte pomocí `offset`.

Akce `chytre_auto.get_consumption` vrátí v poli `periods` denní nebo měsíční souhrny. Zvolte `period: day` nebo `period: month`, nastavte `min_km` a `limit`. Pomocí `offset` přeskočíte poslední dny nebo měsíce. Pole `complete` udává dokončení importu dostupné historie, `online` stav spojení při poslední kontrole.

Akce `chytre_auto.get_distance` vrátí denní nebo měsíční součty z místního archivu se stejnými poli `period`, `limit` a `offset` na vstupu. Výstupní položky `periods` uvádějí začátek období (`start`), ujeté kilometry (`distance`), počet započtených jízd (`count`) a počet jízd bez vzdálenosti (`missing`).

U odpovědí z archivu znamená `last_sync` poslední úspěšnou kontrolu nejnovějších záznamů. `last_attempt` a `last_change` udávají poslední pokus o tuto kontrolu a poslední změnu záznamů od spuštění. Chyby kontroly, importu starších stránek, načtení živé jízdy a zápisu měření rozlišíte podle polí `sync_error`, `import_error`, `live_error` a `write_error`. Počet vyřazených měření od spuštění uvádí `dropped_samples`. V atributech entity **Načítání dat z Mojio přes REST** najdete navíc interval kontrol v sekundách (`poll_interval_seconds`) a chyby adaptéru či událostí (`device_error`, `activities_error`).

Pro akci `chytre_auto.get_trip_history` použijte hodnoty `trip_start` a `trip_id` z knihy jízd. Samotný čas stačí jen při jednoznačném začátku. Pomocí `include_polyline: true` získáte také linii dokončené jízdy. Při doplňování živé jízdy můžete zadat `since` včetně časového pásma a získat pouze novější část včetně zadaného okamžiku. Pole `samples` obsahuje měření ve tvaru `[čas v ms od Unix epochy, km/h, šířka, délka, přesnost v m]`. Při nastavení `live: true` lze načíst průběh aktuální jízdy od zadaného času za posledních 48 hodin včetně čítačů paliva a kilometrů. Chybějící údaje mají hodnotu `null`. Pole `headings` obsahuje samostatná měření ve tvaru `[čas v ms od Unix epochy, směr ve stupních]`. Směr se ukládá s časem z adaptéru nebo s časem GPS bodu, jehož součástí je.

## Kontroly a licence

Při každém pushi a pull requestu prověří GitHub Actions repozitář pomocí HACS a Hassfestu. Testy používají nejnižší podporovanou verzi Home Assistantu podle `hacs.json` a aktuální stabilní verzi. Testy karet ověřují také časové párování, barevné úseky a obnovu živé trasy. Všechny testy pracují se smyšlenými daty. [Výsledky kontrol](https://github.com/CooLajz/mojio-T-Mobile-CZ/actions/workflows/validate.yaml)

Zdrojový kód je k dispozici pod [licencí MIT](LICENSE).
