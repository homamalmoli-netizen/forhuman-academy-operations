# Verbindung zur ForHuman Zentrale

Die Academy bleibt eigenständig: Ist die Zentrale nicht erreichbar oder die KI aus, läuft alles normal weiter.

## Einrichten (Server)

| Einstellung | Bedeutung |
|---|---|
| `CONTROL_INSTALLATION_ID`, `CONTROL_PUBLIC_KEY` | Zeigt die Zentrale nach „Schlüssel erzeugen“. Beide oder keine; eine falsche Angabe schaltet nur diese Verbindung ab. Nicht geheim. |
| `POS_KEY_SECRET` | Vorhandenes Server-Geheimnis (mindestens 32 Zeichen). Verschlüsselt auch den eigenen KI-Schlüssel. Wird es geändert, ist die KI aus, bis das alte wieder gesetzt ist. |
| `AI_GATEWAY_URL` | Adresse des KI-Gateways der Zentrale (nur https). Leer = keine KI. |

Auf diesem Server liegt nie ein Schlüssel eines KI-Anbieters.

## Koppeln (Betreiber)

Leitung → Benutzer & Filialen → ForHuman Zentrale: je Gesellschaft einen Einmal-Code erzeugen (15 Minuten,
einmal gültig) und in der Zentrale eingeben. Lösen geht jederzeit, danach auch in der Zentrale lösen.

## Schnittstelle (`/api/control/v1`)

| Weg | Zweck |
|---|---|
| `GET /health` | Zustand, Version, öffentlicher KI-Schlüssel |
| `POST /pairing` | Einmal-Code einlösen; Antwort `ref` und Firmenname |

Zugang nur mit einem kurz gültigen, signierten Token der Zentrale (Ed25519, höchstens 5 Minuten, beim Koppeln
einmal benutzbar). Benutzer-Anmeldungen öffnen diese Wege nicht. Ohne Einrichtung antworten sie mit 404.
Es gibt keinen Abruf von Personen-, Schulungs- oder HACCP-Daten.

## Offen

- Anmeldung über die Zentrale, Rechteentzug und Kennzahlen (Schulung, Hygiene).
- Probe gegen eine laufende Zentrale mit echter KI.
