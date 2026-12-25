# Sárkányfogadó

D&D kampányok szervezése és online játékasztal, mikroszolgáltatásokkal, Kubernetesen.
Projektmunka a *Mikroszervizek és Kubernetes* tárgyhoz (Simon Áron, Sapientia EMTE).

Élőben: https://sarkanyfogado.simonaron.sapi.click

A kalandmester kampányt indít, és játékalkalmakat hirdet. A játékosok hőst készítenek, és jelentkeznek vele. Ha elindul a játék, közös asztalhoz ülnek: csevegés, kockadobás, kezdeményezés, életerő. A végén a hősök tapasztalatot kapnak, és szintet lépnek.

## Felépítés

```mermaid
flowchart LR
  B([Böngésző]) -->|HTTPS| T[Traefik Ingress]
  T -->|/| W[web<br/>nginx]
  T -->|/api| G[KrakenD<br/>API gateway]
  G --> I[identity] & C[campaign] & H[character] & A[table] & J[journal]
  I --- DI[(identity-db)]
  C --- DC[(campaign-db)]
  H --- DH[(character-db)]
  A --- DA[(table-db)]
  J --- DJ[(journal-db)]
  I & C & H & A <-->|események, parancsok| R{{RabbitMQ}}
  R --> J
```

| Szolgáltatás | Felelőssége (bounded context) | Fő minta |
|---|---|---|
| `identity` | felhasználók, bejelentkezés, tokenek kiadása | JWT aláírás, JWKS |
| `campaign` | kampányok, játékalkalmak, helyek, jelentkezések | Saga (vezénylő) |
| `character` | hősök, szintek, foglaltság | Saga (résztvevő, kompenzáció) |
| `table` | a futó játék | Event sourcing |
| `journal` | hirdetőtábla, napló, hősök csarnoka | CQRS olvasási modell |

A szolgáltatások egymást nem hívják HTTP-n, csak üzeneteket küldenek. Mindegyiknek saját PostgreSQL adatbázisa van.

### Egy jelentkezés útja (saga)

```mermaid
sequenceDiagram
  actor P as Játékos
  participant C as campaign
  participant H as character
  P->>C: POST /sessions/{id}/join
  C->>C: hely lefoglalva, PENDING
  C-->>P: 202 Accepted
  C-)H: cmd.character.lock
  alt a hős szabad, és jó a szintje
    H-)C: character.locked
    C->>C: CONFIRMED
  else nem jöhet
    H-)C: character.refused
    C->>C: REJECTED, a hely felszabadul (kompenzáció)
  end
```

## Indítás a saját gépen

Kell hozzá Docker Desktop, Node 26, kubectl, valamint: `scoop install k3d helm terraform`

```sh
npm ci
npm run up       # fürt + platform (Terraform) + alkalmazás (Helm)
npm run e2e      # végponttól végpontig tesztek a nyilvános API-n
npm run chaos    # hibatűrés: leálló üzenetsor, szolgáltatás, adatbázis
npm run load     # terhelés, amelyre a HorizontalPodAutoscaler új podokat indít
npm run down     # mindent töröl
```

A weboldal: <https://sarkanyfogado.localhost:8443>. A tanúsítványt saját, helyi hitelesítő adja ki, ezért a böngésző első alkalommal figyelmeztet. Az API leírása: [web/openapi.yaml](web/openapi.yaml).

Fürt nélkül is futtatható: `npm run typecheck` és `npm test`.

## Mi hol van?

| Mappa | Tartalom |
|---|---|
| `services/` | az öt szolgáltatás (TypeScript, a Node közvetlenül futtatja) |
| `shared/` | közös technikai kód: adatbázis, outbox/inbox, HTTP; üzleti logika nincs benne |
| `web/` | a felület és az API leírása |
| `helm/sarkanyfogado/` | az alkalmazás összes Kubernetes erőforrása |
| `terraform/` | a platform: Traefik, cert-manager, CloudNativePG |
| `.github/workflows/` | CI/CD |
| `docs/VIZSGA.md` | követelmények, bemutató, kérdések és válaszok |

## CI/CD

1. **check**: típusellenőrzés, egységtesztek, Helm, gateway- és Terraform-ellenőrzés
2. **e2e**: ideiglenes k3d fürt a futtató gépen, teljes telepítés és tesztek
3. **publish** (csak `main`): x86 és ARM képfájlok a GitHub Container Registrybe
4. **deploy** (csak `main`): `helm upgrade` a `sapi.click` fürtre, hiba esetén visszaállítással, utána e2e tesztek élesben

A 4. lépés beállításai a GitHub tárolóban: a `DEPLOY=true` változó, és a `sapi` nevű environment a `KUBECONFIG_SAPI` titokkal. A titkot csak a `main` ág futásai érik el. A képfájlok nyilvánosak, ezért a fürt jelszó nélkül tölti le őket.
