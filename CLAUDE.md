# CLAUDE.md – Buzz (Bergwaldhonig)

Imkerei-Verwaltung als mobile Web-App: Standorte, Völker, Durchsichten, Varroa-Diagnose und -Behandlung, TuB, Fütterung, Ernte, Königinnen, Aufgaben, Auswertung.

Live: https://fansypants.github.io/buzz/ – GitHub Pages aus `main` (Root). Was auf `main` landet, ist sofort live.

## Dateien

- `index.html` – die komplette App in einer Datei (~2600 Zeilen): `<style>` im Head, danach Markup (Views + Modals), dann ein einziges `<script type="module">`. Kein Build, kein npm, keine Tests, keine Abhängigkeiten außer dem Firebase-SDK vom CDN.
- `manifest.json`, `icon-192.png`, `icon-512.png` – PWA-Manifest und Icons. Zwei weitere Icons stecken als base64 im `<head>`: sehr lange Zeilen, beim Greppen oder Ausgeben mit `cut -c1-200` o. ä. kürzen.
- `sw.js` – **wird nicht benutzt.** `index.html` meldet am Ende des Scripts alle Service Worker ab und leert alle Caches. Nicht stillschweigend „reparieren“ oder löschen, erst fragen.

## Backend: Firebase

- SDK 11.0.0 von `www.gstatic.com`. Login mit Google (`signInWithPopup`), Daten in Firestore (Projekt `buzz-1ed32`).
- Die Config `FC` im Code ist der öffentliche Web-Key, das ist bei Firebase so vorgesehen. Geschützt werden die Daten durch die Firestore-Regeln. Die liegen in der Firebase-Konsole, **nicht** im Repo.
- Keine Offline-Persistenz (`getFirestore` ohne lokalen Cache): Ohne Netz zeigt die App nach 8 s „offline“.
- Es gibt **keine Testdatenbank.** Wer lokal einloggt, arbeitet auf den echten Daten.

## Datenmodell

Alles nutzerbezogen unter `users/{uid}/…`, Zugriff über `uc(name)` (Collection) und `ud(name, id)` (Dokument):

- `standorte` – referenziert über den **Namen**: `volk.ort` ist der Standortname. Umbenennen muss alle Völker mitziehen.
- `voelker` – `archiviert: true` heißt abgegangen. `voelkerAlle` enthält alle, `voelker` nur die aktiven.
- `aufgaben` – `text`, `volkId` (leer = ohne Volk), `datum`, `done`, `dringend`.
- `eintraege` – Zeitleiste pro Volk (`volkId`), Feld `typ`: `inspektion`, `varroa` (Behandlung), `diagnose` (Gemülldiagnose), `tub`, `fuetterung`, `ernte`, `koenigin`, `abgang`, `erstellt`, `aufgabe`.

Datumsfelder sind ISO-Strings `YYYY-MM-DD`. Gerechnet wird mit `addDaysIso` / `diffDaysIso` (mit `T12:00`, gegen Zeitzonen-Verschiebungen).

Feldnamen nie umbenennen oder umdeuten, ohne die bestehenden Dokumente mitzudenken: Alte Daten in Firestore bleiben, wie sie sind.

## Ablauf im Code

- `onAuthStateChanged` → `startL()` startet vier `onSnapshot`-Listener. Sobald alle vier geliefert haben: `renderAll()`.
- Ansichten werden per `style.display` umgeschaltet: Standortliste → Standort (`showStandortDetail`, `renderVL`) → Volk (`showVolkDetail`, Zeitleiste `renderTL`). Dazu der Tab „Aufgaben“ (`renderAufgaben`) und die Vollbild-Ansicht „Auswertung“ (`renderAuswertung`).
- Android-Zurück: `popstate`-Handler am Ende des Scripts. Dort werden `showStandortDetail` und `showVolkDetail` zusätzlich mit `history.pushState` umwickelt. Wer sie ändert, muss beide Stellen kennen.
- Das Script ist ein Modul. Alles, was aus `onclick="…"` aufgerufen wird, muss deshalb an `window` hängen (`window.saveVolk = …`).
- „App herunterladen“ (`downloadApp`) speichert das aktuelle DOM samt gerenderter Daten, nicht den Quelltext.

## Fachlogik – nur nach Rücksprache ändern

- Varroa-Schwellen und Zählfenster: `V_FENSTER`, `vSchwelle`, `vFaktor`, `vDauer`, getrennt nach Wirtschaftsvolk (`WV`) und Jungvolk (`JV`).
- Behandlungsdauer und Sperrzeit je Mittel: `behDauer`, `sperrTage`, `vSperre`. Zählungen in der Sperrzeit gelten als Wirkungskontrolle.
- TuB (Flugling + Brutling) mit Warnung ab mehr als 30 Milben pro Tag (`openTubForm`).
- Volkstyp: Ein Jungvolk wird zum Jahreswechsel automatisch Wirtschaftsvolk (`getVolkTyp`).
- Königinnen-Farbe nach der Endziffer des Jahrgangs (`FARBEN`, `farbeForJahr`).
- Schwarmkontrolle („SK“): An einem Standort erledigt, wenn an einem Tag mindestens die Hälfte der Völker durchgesehen wurde. Ab 7 Tagen fällig.

## Stil

- Oberfläche, Kommentare und Commit-Texte auf Deutsch. Imkerei-Fachbegriffe beibehalten.
- Mobile-first, Hochformat. Zeitleisten-Icons als Inline-SVG (`TL_ICON`), nicht als Emoji.
- Der Code ist bewusst kompakt (kurze Namen, viel in einer Zeile). Änderungen passen sich an, nichts nebenbei umformatieren.

## Arbeitsweise

- Änderungen auf einem eigenen Branch, dann Pull Request gegen `main`. Nicht direkt auf `main` pushen.
- Lokal ansehen: `python3 -m http.server` im Repo-Ordner, dann `http://localhost:8000`. Der Google-Login klappt nur auf Domains, die in Firebase Auth freigegeben sind.
- Vor dem PR prüfen: Seite lädt ohne Fehler in der Konsole, die betroffene Ansicht bzw. das betroffene Modal öffnet und speichert.
- Dateinamen bleiben stabil: `index.html` bleibt `index.html`, keine Kopien wie `index(88).html` einchecken.
