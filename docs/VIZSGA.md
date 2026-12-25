# Vizsgasegédlet

## 1. Követelmények és megvalósítás

| Követelmény | Megvalósítás | Hol |
|---|---|---|
| Teljes alkalmazás K8s-en, Ingress, skálázás, HTTPS API | 5 szolgáltatás, web, gateway; Traefik Ingress TLS-sel; HPA szolgáltatásonként | `templates/ingress.yaml`, `services.yaml` |
| Helm vagy Terraform | mindkettő: Terraform a platformhoz, Helm az alkalmazáshoz | `terraform/`, `helm/` |
| **Aszinkron üzenetek** | RabbitMQ topic exchange, szolgáltatásonként egy quorum queue | `shared/messaging.ts` |
| Bounded contextek, legalább 2 szolgáltatás | identity, campaign, character, table, journal | `services/` |
| Legalább 2 minta | saga, outbox, idempotens fogyasztó, event sourcing, CQRS, API gateway, circuit breaker, database per service | lásd 3. pont |
| Adatbázis tartós tárolással | szolgáltatásonként egy CloudNativePG cluster PVC-vel | `templates/postgres.yaml` |
| CI/CD Gitről | GitHub Actions: teszt, ideiglenes fürt, közzététel, telepítés | `.github/workflows/ci-cd.yaml` |
| Ingress és API-kezelés | KrakenD: tokenellenőrzés, kéréskorlát, áramkör-megszakító, OpenAPI leírás | `templates/gateway.yaml` |
| Titkok kezelése | a fürtben keletkeznek, Gitben nincsenek; minden szolgáltatás csak a sajátját kapja | `templates/secrets.yaml` |
| Extrák | saját fürt, service discovery (DNS), NetworkPolicy, PodDisruptionBudget, chaos teszt, nem root, írásvédett konténerek | |

## 2. Bemutató (kb. 8 perc)

Vizsga előtt: `npm run down`, majd `npm run up`, így üres hirdetőtáblával indulsz (kb. 5 perc, internet kell hozzá). Legyen nyitva két böngészőablak (az egyik privát), hogy két felhasználó látszódjon.

1. **Áttekintés.** A README ábrája, majd `kubectl get pods,ingress,hpa,pvc -n sarkanyfogado`.
2. **Játék.** Első ablak: kampány és játékalkalom. Második ablak: hős, majd jelentkezés. A jelentkezés előbb függőben van, aztán megerősített lesz: ez a saga.
3. **Kompenzáció.** Hirdess 5–9. szintű játékot, és jelentkezz egy 1. szintű hőssel. Elutasítás jön, és a hely felszabadul. A **Napló** gomb megmutatja az eseményeket.
4. **Asztal.** Indítsd el a játékot, dobj kockát, adj hozzá szörnyet, majd zárd le tapasztalattal. A hős szintet lép.
5. **Hibatűrés.** `npm run chaos` (kb. 1 perc, közben lehet magyarázni).
6. **Skálázás.** `npm run load`: az `identity` podjainak száma nő.
7. **CI/CD.** Az utolsó futás a [GitHub Actions](https://github.com/simonaron1111/sarkanyfogado/actions) oldalán, és az általa telepített élő oldal: https://sarkanyfogado.simonaron.sapi.click

A kubectl parancsokhoz: `$env:KUBECONFIG = "$PWD\.kubeconfig"` (PowerShell).

## 3. Várható kérdések

**Miért pont ez az öt szolgáltatás?**
Mindegyiknek más a felelőssége, és más okból változik. A hős például a `character` szolgáltatásban szint és tapasztalat, a `table` szolgáltatásban viszont csak név, életerő és védettség. Ugyanaz a szó mást jelent, ez a bounded context határa.

**Miért nem hívják egymást HTTP-n?**
Ha a `campaign` közvetlenül hívná a `character` szolgáltatást, akkor az egyik leállása a másikat is megállítaná. Így a jelentkezés akkor is elfogadható, ha a `character` éppen nem fut: a parancs megvárja a sorban.

**Mi a saga, és miért kell?**
A jelentkezés két adatbázist érint, ezért nem lehet egyetlen tranzakció. A saga helyi tranzakciók sora, és ha egy lépés nem sikerül, a korábbiakat ellenlépés (kompenzáció) vonja vissza. Itt a `campaign` vezényel (orkesztráció), a döntéseket a `saga.ts` egyetlen tiszta függvénye hozza. Az asztal bezárása ezzel szemben koreográfia: a `table.closed` eseményre a `campaign` és a `character` egymástól függetlenül reagál.

**Mi történik, ha a játékos kilép, mielőtt a válasz megjön?**
Az állapot `LEFT` lesz. Amikor a `character.locked` megérkezik, a saga látja, hogy a zárolás már nem kell, és feloldó parancsot küld. Lásd a `decide` függvényt.

**Mi az outbox, és milyen hibát előz meg?**
Az adatbázisba írni és üzenetet küldeni nem lehet egyszerre, atomi módon. Ha a kettő között leáll a program, az egyik elveszik. Ezért az üzenet ugyanabban a tranzakcióban az `outbox` táblába kerül, és egy külön ciklus küldi tovább. Elküldöttnek csak akkor jelöli, ha a RabbitMQ visszaigazolta.

**Mi van, ha egy üzenet kétszer érkezik?**
Ez előfordulhat, mert a kézbesítés „legalább egyszer” típusú. A fogyasztó az üzenet azonosítóját a feldolgozással közös tranzakcióban az `inbox` táblába írja. Másodszorra az azonosító már foglalt, ezért az üzenetet kihagyja.

**Mi van, ha rossz sorrendben érkeznek?**
Az állapotot leíró események verziószámot visznek. A `journal` csak akkor ír felül egy sort, ha az új verzió nagyobb.

**Mi lesz a feldolgozhatatlan üzenettel?**
Öt próbálkozás után a szolgáltatás `.dead` sorába kerül (dead-letter queue), hogy ne tartsa fel a többit. Ha viszont az adatbázis nem érhető el, az üzenet visszamegy a sorba, mert nem az üzenettel van baj.

**Miért quorum queue?**
Lemezre ír, és több RabbitMQ csomópont esetén Raft algoritmussal másolódik. Itt egy csomópont van, tehát a replikáció előnye csak több csomóponttal jelenne meg.

**Miért event sourcing a játékasztal?**
Mert itt a történet maga az érték: ki mit dobott, ki kit sebzett meg. Az állapotot az események sorrendi újrajátszása adja (`replay`). Két egyidejű művelet ugyanazt a sorszámot próbálná beírni, az elsődleges kulcs csak az egyiket engedi, a másik újraszámol (optimista konkurenciakezelés).

**Mi a CQRS itt?**
Az írás a felelős szolgáltatásokhoz megy, az összesítő listákat a `journal` adja saját, eseményekből épített másolatból. Az ára, hogy a lista pár tizedmásodpercig régi adatot mutathat (végső konzisztencia).

**Hogyan működik a bejelentkezés?**
Az `identity` titkos kulccsal (ES256) aláírt JWT-t ad 8 órára. A gateway a nyilvános kulcsot a `/jwks.json` címről tölti le, ellenőrzi a tokent, és a felhasználó azonosítóját az `X-User-Id` fejlécben adja tovább. A kívülről küldött `X-User-Id` értékét felülírja, a szolgáltatásokat pedig a NetworkPolicy szerint csak a gateway érheti el. Kijelentkezéskor a token nem vonódik vissza, a lejáratáig érvényes marad.

**Mi a különbség az Ingress és az API gateway között?**
Az Ingress a hálózati belépési pont: TLS, valamint útválasztás a gazdanév és az útvonal alapján. A gateway az API-t ismeri: melyik végponthoz kell token, mennyi kérés engedélyezett, mikor kell egy hibás szolgáltatást kihagyni.

**Mit csinál az áramkör-megszakító?**
Ha egymás után több kérés is hibás (a határ 3), 10 másodpercig azonnal hibát ad, és nem terheli a leállt szolgáltatást. Enélkül minden kérés kivárná az 5 másodperces időkorlátot. Utána egy próbakéréssel ellenőrzi, hogy visszatért-e.

**Liveness, readiness, startup probe?**
A liveness azt nézi, hogy él-e a folyamat; ha nem, a pod újraindul. A readiness azt, hogy eléri-e az adatbázist; ha nem, nem kap forgalmat, de nem is indul újra. A startup probe időt ad az induláshoz. A RabbitMQ hiánya szándékosan nem rontja el a readinesst, mert az outbox miatt a kérések nélküle is kiszolgálhatók.

**Hogyan frissül leállás nélkül?**
`maxUnavailable: 0`, tehát előbb elindul az új pod, és csak utána áll le a régi. A `preStop` 5 másodperc várakozás alatt a Traefik is megtudja, hogy a pod távozik. A chaos teszt ezt folyamatos forgalommal ellenőrzi.

**Hol vannak a titkok?**
Az első telepítéskor a Helm a fürtben generálja a JWT-kulcsot és a RabbitMQ jelszót, frissítéskor a `lookup` a meglévőt olvassa vissza. Az adatbázisjelszavakat az operátor hozza létre. A Kubernetes Secret önmagában csak base64, nem titkosítás; a helyi fürt ezért `--secrets-encryption` kapcsolóval fut.

**Miért operátor (CloudNativePG), és nem egyszerű StatefulSet?**
Az operátor ismeri a PostgreSQL-t: jelszót generál, frissít, és több példány esetén automatikusan átkapcsol. Az `instances: 3` értékkel elsődleges és két másolat fut.

**Terraform vagy Helm?**
A Terraform az állapotát fájlban tartja, és a ritkán változó platformot telepíti. A Helm az alkalmazást, amely minden kiadáskor változik. Az osztályfürtön a platform adott, ott csak a Helm fut.

**Service discovery?**
A Kubernetes DNS: a gateway a `http://sarkanyfogado-campaign` címet hívja, a Service pedig a kész podok egyikéhez irányít.

## 4. Ismert korlátok (jobb, ha te mondod ki)

- A RabbitMQ és az adatbázisok alapból egy példányban futnak. Kiesésükkor adat nem vész el, de a visszatérésig várni kell.
- A gateway kéréskorlátja podonként számol, tehát két példánynál a tényleges korlát kétszeres.
- Az osztályfürt névterében már van egy szabály, amely a névtéren belüli forgalmat engedi. A NetworkPolicy szabályok összeadódnak, ezért ott a saját szigorúbb szabályaim nem érvényesülnek teljesen.
- A felület néhány másodpercenként lekérdez, nem WebSocketet használ. Így egyszerűbb, és bármelyik pod kiszolgálhatja, de több kéréssel jár.
- A `journal` nem tudja magát nulláról újraépíteni, mert a RabbitMQ a feldolgozott üzeneteket nem őrzi meg. Ehhez Kafka vagy tárolt eseménynapló kellene.
- Az asztal állapota mindig az összes esemény újrajátszásából áll elő. Nagyon hosszú játéknál pillanatkép (snapshot) kellene.
