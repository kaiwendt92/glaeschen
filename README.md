# 🫙 Gläschen-Vorrat

Kleine Web-App, mit der ihr seht, welche Babygläschen noch im Schrank stehen.

- **Kassenbon fotografieren** → Gläschen werden erkannt, ihr prüft kurz und übernehmt sie
- **Manuell hinzufügen**, **bearbeiten** oder **entfernen**
- **−/+** direkt in der Liste, wenn ein Gläschen gegessen wurde
- MHD optional (wird in Gelb angezeigt, wenn es in ≤ 14 Tagen abläuft, und in Rot, wenn es abgelaufen ist)
- Liste „Aufgebraucht – nachkaufen?“ und ein Verlauf, wer was geändert hat
- Funktioniert auf dem Handy und lässt sich zum Home-Bildschirm hinzufügen

## So funktioniert's

| Teil | Wo |
|---|---|
| App (HTML/JS) | GitLab Pages, gebaut aus `app/` über `.gitlab-ci.yml` |
| Daten | `inventory.json` im Branch **`data`** desselben Repos (wird beim ersten Speichern automatisch angelegt) |
| Kassenbon-Erkennung | [Tesseract.js](https://tesseract.projectnaptha.com/) direkt im Browser, das Foto verlässt das Gerät nicht |

Jede Änderung ist ein Commit im Branch `data`. Damit habt ihr ein komplettes Änderungsprotokoll und könnt jederzeit zurückrollen.
Ändert ihr beide gleichzeitig etwas, erkennt die App den Konflikt und führt die Änderungen automatisch zusammen.

## Einrichtung (einmalig, ca. 5 Minuten)

1. **Projekt anlegen**: In GitLab ein neues, **privates** Projekt erstellen, z. B. `glaeschen`.
2. **Code hochladen**:
   ```bash
   cd glaeschen
   git remote add origin git@gitlab.com:<euer-name>/glaeschen.git
   git push -u origin main
   ```
3. **Pipeline abwarten**: Unter *Build → Pipelines* läuft der Job `pages`. Danach findet ihr die URL unter *Deploy → Pages*.
4. **Zugriff auf Pages einschränken** (empfohlen): *Settings → General → Visibility → Pages* auf „Only Project Members“ stellen.
   Die Daten sind ohnehin nur mit Token lesbar, so ist aber auch die Seite selbst nicht öffentlich.
5. **Partnerin einladen**: *Manage → Members*, Rolle **Developer**.
6. **Token erstellen** (jede Person ihren eigenen):
   *Avatar → Edit profile → Access tokens → Add new token*, Scope **`api`**, Ablaufdatum nach Wunsch.
   Alternativ gibt es einen Projekt-Token unter *Settings → Access tokens* (Rolle Developer, Scope `api`). Projekt-Tokens sind auf gitlab.com aber an bestimmte Tarife gebunden, auf selbst gehosteten Instanzen nicht.
7. **App öffnen** → das Einstellungsfenster erscheint automatisch → Namen und Token eintragen → Speichern.
   Projekt-ID und API-URL trägt die Pipeline automatisch ein.

> **Tipp:** Öffnet die Seite auf dem Handy und wählt „Zum Home-Bildschirm“. Dann verhält sie sich wie eine App.

## Hinweise zur Kassenbon-Erkennung

- Erkannt werden Zeilen mit typischen Babykost-Begriffen (HiPP, Alete, Babylove, Bebivita, Alnatura, Holle, „Gläschen“, „ab 4“ usw.).
  Die Liste könnt ihr unter *Einstellungen → Erweitert* anpassen.
- Mengen wie `2 Stk x 0,95` oder `0,95 x 3` werden automatisch erkannt.
- Vor dem Übernehmen seht ihr alle Treffer und könnt Sorte, Marke und Anzahl korrigieren.
  Unter „Weitere Positionen“ stehen die restlichen Artikel vom Bon, falls etwas übersehen wurde.
- Kassenbon-Kürzel wie „HIPP KAR.KART.“ solltet ihr beim ersten Mal umbenennen. Danach schlägt die App die Namen beim Tippen vor.
- Die Texterkennung lädt beim ersten Mal ca. 10–15 MB nach (Sprachdaten Deutsch), danach kommen sie aus dem Cache.
- Digitale Bons (z. B. aus der REWE-, Lidl- oder dm-App) könnt ihr als Text einfügen.

## Lokal testen

```bash
cd app && python3 -m http.server 8000
```
Dann `http://localhost:8000` öffnen und in den Einstellungen unter *Erweitert* die API-URL (`https://gitlab.com/api/v4`) und die Projekt-ID eintragen.

## Dateien

```
.gitlab-ci.yml   Pages-Deployment (nur Default-Branch)
app/index.html   Oberfläche
app/app.js       Logik + GitLab-API
app/receipt.js   Kassenbon-Parser
app/style.css    Design (inkl. Dark Mode)
app/config.js    Platzhalter, wird beim Deployment überschrieben
```
