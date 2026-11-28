# 🫙 Gläschen-Vorrat

Kleine Web-App, mit der ihr seht, welche Babygläschen noch im Schrank stehen.

- **Kassenbon fotografieren oder Bestellung hochladen** (PDF, E-Mail als .eml, HTML, Screenshot, eingefügter Text) → Gläschen werden erkannt, ihr prüft kurz und übernehmt sie
- **Manuell hinzufügen**, **bearbeiten** oder **entfernen**
- **Gläschen scannen (Austragen & Einlagern):** Barcode mit der Handykamera scannen. Unbekannte Sorten lassen sich beim Einlagern direkt neu anlegen. Beim ersten Mal wählt ihr einmal das passende Gläschen aus dem Vorrat, danach wird es automatisch ausgetragen. Die Zuordnung ist für beide Geräte gespeichert. Produktnamen werden bei [Open Food Facts](https://world.openfoodfacts.org) nachgeschlagen, dafür wird nur die Barcode-Nummer übertragen.
- **−/+** direkt in der Liste, wenn ein Gläschen gegessen wurde
- MHD optional (gelb: läuft in ≤ 14 Tagen ab, rot: abgelaufen)
- Liste „Aufgebraucht – nachkaufen?“ und Verlauf, wer was geändert hat
- Für das Handy gemacht und lässt sich zum Home-Bildschirm hinzufügen

## Aufbau

| Teil | Wo |
|---|---|
| App (HTML/JS) | Dieses Repo, veröffentlicht über GitHub Pages (`.github/workflows/pages.yml`) |
| Daten | `inventory.json` im **privaten** Repo `kaiwendt92/glaeschen-daten` |
| Kassenbon-Erkennung | [Tesseract.js](https://tesseract.projectnaptha.com/) direkt im Browser, das Foto verlässt das Gerät nicht |

Dieses Repo enthält nur Code. Der Vorrat ist nur mit einem Token lesbar, der Zugriff auf das private Daten-Repo hat.
Jede Änderung ist ein Commit im Daten-Repo. Damit habt ihr eine komplette Historie und könnt jederzeit zurückrollen.
Ändert ihr beide gleichzeitig etwas, führt die App die Änderungen automatisch zusammen.

## Token einrichten (einmalig)

1. GitHub → *Settings → Developer settings → Personal access tokens → Fine-grained tokens → Generate new token*
2. **Repository access:** *Only select repositories* → `glaeschen-daten`
3. **Permissions → Repository permissions → Contents:** *Read and write*
4. Ablaufdatum wählen (bis zu 1 Jahr) → Token erzeugen und kopieren
5. App öffnen → Einstellungen erscheinen automatisch → Namen und Token eintragen

Gebt beide denselben Token ein, also auf deinem Handy und auf dem deiner Partnerin, jede Person mit dem eigenen Namen.
Der Token kann nur dieses eine Daten-Repo lesen und schreiben, sonst nichts.
Läuft er ab, erzeugt ihr einen neuen und tragt ihn in den Einstellungen ein.

> **Tipp:** Seite auf dem Handy öffnen → „Zum Home-Bildschirm“. Dann verhält sie sich wie eine App.

## Bon- und Bestell-Erkennung

- Erkannt werden typische Babykost-Begriffe (HiPP, Alete, Babylove, Bebivita, Alnatura, Holle, „Gläschen“, „ab 4“ …), anpassbar unter *Einstellungen → Erweitert*.
- Mengen wie `2 Stk x 0,95`, `0,95 x 3`, `3x …`, `Menge: 2` oder eine Mengen-Spalte in Tabellen werden erkannt; Multipacks (`6er Pack`, `6 x 190 g`) werden hochgerechnet.
- Drogerieartikel derselben Marken (Feuchttücher, Windeln, Creme …) landen nicht automatisch in der Liste.
- PDFs werden mit pdf.js gelesen; gescannte PDFs ohne Textebene per Texterkennung. Outlook-.msg wird nicht unterstützt.
- Vor dem Übernehmen könnt ihr Sorte, Marke und Anzahl korrigieren. Unter „Weitere Positionen“ steht der Rest vom Bon.
- Beim ersten Mal lädt die Texterkennung ca. 10–15 MB Sprachdaten, danach kommen sie aus dem Cache.
- Digitale Bons (REWE-, Lidl- oder dm-App) könnt ihr als Text einfügen.

## Lokal testen

```bash
cd app && python3 -m http.server 8000
```

## Dateien

```
.github/workflows/pages.yml   Deployment auf GitHub Pages
app/index.html                Oberfläche
app/app.js                    Logik + GitHub-API
app/receipt.js                Kassenbon-Parser
app/style.css                 Design (inkl. Dark Mode)
app/config.js                 Name des Daten-Repos
```
