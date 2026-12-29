# CLAUDE.md – Buzz (Bergwaldhonig)

Imkerei-Verwaltung als mobile Web-App: Standorte, Völker, Durchsichten, Varroa-Diagnose und -Behandlung, TuB, Fütterung, Ernte, Königinnen, Aufgaben, Auswertung.

Live: https://fansypants.github.io/buzz/ – GitHub Pages aus `main` (Root). Was auf `main` landet, ist sofort live.

## Dateien

- `index.html` – die komplette App in einer Datei (~2600 Zeilen): `<style>` im Head, danach Markup (Views + Modals), dann ein einziges `<script type="module">`. Kein Build, kein npm, keine Tests, keine Abhängigkeiten außer dem Firebase-SDK vom CDN.
- `manifest.json`, `icon-192.png`, `icon-512.png` – PWA-Manifest und Icons. Zwei weitere Icons stecken als base64 im `<head>`: sehr lange Zeilen, beim Greppen oder Ausgeben mit `cut -c1-200` o. ä. kürzen.
- `sprachtest.html` – eigenständige Testseite fürs Sprachdiktat (nicht in der App verlinkt): misst Lücken der Web Speech API (Ansage-Test, freies Sprechen) und schickt im „Parser-Test“ Text an die Funktion `diktat`. Liest Völker und Standorte, schreibt nichts.
- `functions/` + `firebase.json` + `.firebaserc` – Firebase-Funktionen (Region `europe-west3`): `diktat` zerlegt einen Diktatabschnitt über die Claude-API in Einträge, `frage` beantwortet Fragen am Stand aus dessen Daten, `sprich` macht aus Rückfragen und Antworten Sprache, `kalenderLink` + `kalender` liefern das Kalender-Abo. Siehe „Funktionen“ unten.
- `sw.js` – Service Worker, damit die App auch ohne Netz startet. `index.html` kommt **sofort aus dem Cache**, im Hintergrund wird nach einer neuen Version gesehen; gibt es eine, zeigt die App „Neue Version von Buzz · neu laden“ (`#neu-hinweis`). Gesucht wird beim Laden und beim Zurückkommen aus dem Hintergrund (höchstens einmal pro Minute). Ein Merge ist also erst beim zweiten Öffnen oder nach Tippen auf den Hinweis zu sehen. Andere Dateien: Netz zuerst, Cache als Rückfall. Das Firebase-SDK von gstatic (Version steht in der Adresse) kommt **aus dem Cache zuerst**. Firestore- und Login-Anfragen fasst er nicht an. Neue Dateien, die offline gebraucht werden, in `VORAB` eintragen; bei einer neuen SDK-Version die `SDK`-Adresse mitziehen.

## Backend: Firebase

- SDK 11.0.0 von `www.gstatic.com`. Login mit Google (`signInWithPopup`), Daten in Firestore (Projekt `buzz-1ed32`).
- Auth über `initializeAuth`, nicht `getAuth`: Firestore gibt auch die lokalen Daten erst frei, wenn die Anmeldung fertig ist, und `getAuth` lädt auf Android dafür jedes Mal das Google-Anmeldefenster vor. Ist `localStorage` `buzz_angemeldet` gesetzt, startet Auth ohne Popup-Helfer; den bekommt `signInWithPopup` direkt mit. Wird man dabei doch als abgemeldet erkannt, lädt die Seite einmal neu und startet mit Helfer (damit Android das Popup nicht blockiert).
- Die Config `FC` im Code ist der öffentliche Web-Key, das ist bei Firebase so vorgesehen. Geschützt werden die Daten durch die Firestore-Regeln. Die liegen in der Firebase-Konsole, **nicht** im Repo.
- Offline-fähig: Firestore läuft mit `persistentLocalCache` (IndexedDB). Daten sind beim Start sofort aus dem lokalen Speicher da, Änderungen ohne Netz werden lokal gespeichert und automatisch hochgeladen, sobald wieder Netz da ist.
- **Schreibzugriffe nur über die Wrapper** `addDoc`, `setDoc`, `updateDoc`, `deleteDoc` aus dem Script (nach `uc`/`ud`), nie direkt über `fsSet`/`fsUpd`/`fsDel`. Online warten sie wie gewohnt auf die Server-Bestätigung, ohne Netz geben sie nach 2,5 s (danach 0,3 s) frei, damit nichts hängt. Sie zählen außerdem die ausstehenden Änderungen für die Statusanzeige („Offline · 3 ausstehend“).
- Code nach einem `await` auf einen Schreibzugriff darf sich nicht darauf verlassen, dass der Server ihn schon hat.
- Es gibt **keine Testdatenbank.** Wer lokal einloggt, arbeitet auf den echten Daten.

## Funktionen (`functions/`)

- `diktat` ist eine Callable Function: nur angemeldet und nur für UIDs in `ERLAUBT`. Sie schreibt nichts in Firestore, sondern gibt `{ergebnis: {aktionen, klaerung, beantwortet, aktuellesVolk}, usage, modell}` zurück.
- Der Claude-API-Schlüssel liegt als Secret `ANTHROPIC_API_KEY` in Firebase (Secret Manager), nie im Repo oder im Browser.
- Modell standardmäßig `claude-haiku-5-5`, wahlweise `claude-sonnet-5-5`. Werte in `MITTEL` und `FUTTER` entsprechen den Auswahllisten in `index.html`, Farben den Namen in `FARBEN`.
- Feste Regeln (bestiftete Zellen brechen, Varroa als Standard-Abgangsursache, Jahrgang aus der Farbe) rechnet der Client, nicht Claude.
- `frage` ist ebenfalls Callable (gleiche `ERLAUBT`-Prüfung): bekommt Frage, Stand, Datum und die Daten des Stands als Text (`dkFrageDaten` im Client: Völker, Varroa-Status aus `varroaStatusKarte`, offene Aufgaben, Einträge der letzten 12 Monate) und gibt `{antwort}` zum Vorlesen zurück. Schreibt nichts.
- `sprich` ist ebenfalls Callable (gleiche `ERLAUBT`-Prüfung): Text (max. 700 Zeichen) → MP3 als base64 (`{audio}`) über Google Cloud Text-to-Speech, Stimmen Chirp 3 HD `de-DE-Chirp3-HD-…` (Auswahl in `STIMMEN`). Kein eigener Schlüssel, läuft mit dem Dienstkonto der Funktion; die Text-to-Speech-API muss im Projekt aktiviert sein.
- Kalender-Abo: `kalenderLink` (Callable, `ERLAUBT`) erzeugt bzw. liefert einen geheimen Schlüssel in `users/{uid}/einstellungen/kalender` (nur per Admin geschrieben, `{neu:true}` erzeugt einen neuen) und gibt die Abo-Adresse zurück. `kalender` (HTTP, öffentlich, `?t=Schlüssel`) liefert die offenen Aufgaben mit Datum als ICS: ganztägig, überfällige am heutigen Tag, automatische Aufgaben gleicher Art am gleichen Stand und Tag als ein Termin (wie `AUTOTYP_INFO`). Google übernimmt bei abonnierten Kalendern keine VALARMs, Erinnerungen stellt man in den Kalender-Einstellungen ein.
- Erfordert den Blaze-Tarif. Deployen (z. B. aus der Google Cloud Shell): `npx firebase-tools functions:secrets:set ANTHROPIC_API_KEY`, dann `npx firebase-tools deploy --only functions`.

## Datenmodell

Alles nutzerbezogen unter `users/{uid}/…`, Zugriff über `uc(name)` (Collection) und `ud(name, id)` (Dokument):

- `standorte` – referenziert über den **Namen**: `volk.ort` ist der Standortname. Umbenennen muss alle Völker mitziehen. `ernten: [{datum, eimer}]` hält die Honigernte pro Stand (aus dem Diktat, angezeigt in der Standansicht). `gps: {lat, lng, gen, datum}` ist der Ort des Stands (`gen` = Messgenauigkeit in m). `plan` ist der Grundriss (Aufbau siehe Kommentar über `renderPlan`). Einzelne Felder nur mit `updateDoc` ändern, ein `setDoc` auf einen bestehenden Stand löscht Ernten, GPS und Grundriss.
- `voelker` – `archiviert: true` heißt abgegangen. `voelkerAlle` enthält alle, `voelker` nur die aktiven.
- `aufgaben` – `text`, `volkId` (leer = ohne Volk), `datum`, `done`, `erledigtAm` (abgehakt am; nur über `erledigt(ja)` setzen, 7 Tage danach wird gelöscht), `dringend`, optional `autoTyp` (`diagnose-ziehen`, `varroa-behandeln`, `tub-flugling`, `tub-brutling`, `diktat-klaerung`).
- `arzneimittel` – gekaufte Varroa-Mittel fürs Bestandsbuch: `wirkstoff` (`Ameisensäure`, `Oxalsäure`, `Milchsäure`, `Thymol`, `Andere`), `datum` (Kauf), `praeparat`, `charge`, `beleg`, `lieferant`, `dosis` (Menge pro Volk, wenn die Behandlung keine hat), `wartezeit`, `menge`, `tierarzt`. Eigener Listener in `startL`, zählt nicht zu den vier, auf die `renderAll` wartet. Neue Collection: Die Firestore-Regeln müssen sie zulassen.
- `eintraege` – Zeitleiste pro Volk (`volkId`), Feld `typ`: `inspektion`, `varroa` (Behandlung), `diagnose` (Gemülldiagnose), `tub`, `fuetterung`, `ernte`, `koenigin`, `abgang`, `erstellt`, `aufgabe`, `umzug` (`nameAlt`, `ortAlt`, `nameNeu`, `ortNeu`).
- Name und Stand eines Volks **nur über `volkUmziehen`** ändern (Verschieben, Bearbeiten, Diktat): Es schreibt den `umzug`-Eintrag mit. Änderungen am selben Tag werden zu einem Eintrag zusammengefasst.
- Archiv (`renderArchiv`, `openArchivVolk`, `volkZurueckholen`): Link unter der Standortliste. Entfernte Völker öffnen in der normalen Volk-Ansicht mit „Volk zurückholen“; dort überall `voelkerAlle` statt `voelker` nehmen. Zurückholen löscht den `abgang`-Eintrag.

Datumsfelder sind ISO-Strings `YYYY-MM-DD`. Gerechnet wird mit `addDaysIso` / `diffDaysIso` (mit `T12:00`, gegen Zeitzonen-Verschiebungen).

Feldnamen nie umbenennen oder umdeuten, ohne die bestehenden Dokumente mitzudenken: Alte Daten in Firestore bleiben, wie sie sind.

## Ablauf im Code

- `onAuthStateChanged` → `startL()` startet vier `onSnapshot`-Listener. Sobald alle vier geliefert haben (`_da`): `renderAll()`, danach bei jeder Änderung.
- Schnellstart (`sb…`): Firebase prüft die Anmeldung bei jedem Start online, und Firestore gibt so lange auch lokale Daten nicht frei. Deshalb liegt eine Kopie der Daten in der IndexedDB `buzz-schnellstart`, die sofort angezeigt wird, bis die echten Daten da sind (`_live`, `_liveDa`). Gespeichert wird sie 1,5 s nach jeder Änderung und beim Verlassen der App, gelöscht beim Abmelden. Neue Sammlungen, die `renderAll` braucht, dort mit aufnehmen.
- Ansichten werden per `style.display` umgeschaltet: Standortliste → Standort (`showStandortDetail`, `renderVL`) → Volk (`showVolkDetail`, Zeitleiste `renderTL`). Dazu der Tab „Aufgaben“ (`renderAufgaben`) und die Vollbild-Ansicht „Auswertung“ (`renderAuswertung`).
- Android-Zurück: `popstate`-Handler am Ende des Scripts. Dort werden `showStandortDetail` und `showVolkDetail` zusätzlich mit `history.pushState` umwickelt. Wer sie ändert, muss beide Stellen kennen.
- Das Script ist ein Modul. Alles, was aus `onclick="…"` aufgerufen wird, muss deshalb an `window` hängen (`window.saveVolk = …`).
- „Daten sichern“ (`datenSichern`, Menü hinter dem Avatar) speichert alle Sammlungen als JSON-Datei. Neue Sammlungen dort mit aufnehmen. Eine Funktion zum Einspielen gibt es nicht.
- `today()` ist Ortszeit. Für Datumsgrenzen nie `toISOString()` nehmen (Weltzeit, nach Mitternacht der Vortag).

## Bestandsbuch (`bb…` im Script)

- Menü (Avatar) → „💊 Bestandsbuch“: Halter (nur `localStorage` `buzz_bb_halter`), gekaufte Mittel, Anwendungen pro Jahr, „Drucken / als PDF speichern“ (A4 quer über die benannte Seite `@page quer`).
- Anwendungen = alle `varroa`-Einträge außer Mittel „Teilen & Behandeln“, zusammengefasst nach Datum, Stand, Mittel, gekauftem Mittel und Menge. Zugeordnet wird das zuletzt vor dem Behandlungsdatum gekaufte Mittel mit gleichem Wirkstoff (`bbBezugFuer`), nichts wird in die Einträge geschrieben. Behandlungsdauer aus `behDauer` (0 → 1).
- Spalten nach dem Muster der LWG Bayern (VO (EU) 2019/6, Art. 108).

## Stand per GPS (`gps…` im Script)

- „Standort hier festlegen“ in der Standansicht (`gpsFestlegen`): misst bis zu 15 s, speichert die genaueste Messung, fragt nach bei mehr als ±60 m.
- Beim Öffnen und beim Zurückkommen in die App (höchstens alle 30 s) misst `gpsSuchen` einmal, aber nur wenn mindestens ein Stand GPS hat. Stand im Umkreis von 150 m (+ Messungenauigkeit) → Hinweis oben in der Standortliste mit „Diktat starten“ / „Stand öffnen“. Zwei Stände ähnlich nah → Auswahl statt raten. Kein automatischer Sprung.
- Diktat aus dem Hinweis sagt den Stand laut an (`diktatStart({gps:true})`).

## Grundriss (`plan…`, `renderPlan` im Script)

- Steht in der Standansicht über der Völkerliste, wenn der Stand ein Feld `plan` hat. Gezeichnet aus der Sicht beim Hingehen (nicht Norden oben), die Plätze sind fest, die Völker ergeben sich aus ihren Namen. Völker ohne passenden Platz stehen darunter unter „Nicht im Plan“, leere Plätze sind gestrichelt (antippen = Volk mit diesem Namen anlegen).
- Farbe nur, wenn etwas ist (`planFarbe`): rot = kritisch, Weiselzelle bei der letzten Durchsicht oder dringende Aufgabe; gelb = beobachten oder Aufgabe fällig bzw. ohne Datum.
- Am Handy ist der Plan die Übersicht: Tipp auf eine Reihe (nächste zum Finger) klappt sie darunter groß auf (`renderPlanReihe`, eine durchgehende Zeile zum Wischen in der Reihenfolge, wie man sie vor sich sieht; sie springt zum getippten Platz, ein Rahmen im Plan zeigt den sichtbaren Teil), Tipp auf den großen Kasten öffnet das Volk. Am Computer öffnet ein Klick auf den Kasten im Plan direkt.
- Immer zwei Kästen stehen auf einer Palette (1+2, 3+4 …): Lücke nach jedem Paar (`planPos`), im großen Bild ein Balken unter dem Paar.
- Von hinten gesehene Reihen (Flugloch vom Betrachter weg) haben Winkel 180. Straßen stehen in `strassen` (`art`: leer, `kies` ohne Mittellinie, `feld` = Feldweg mit zwei Spuren, `bach`). Einzelne Bäume in `baeume`. Schrift auf Hütten mit `ta` drehen (−90 = hochkant). Bei neuen Möglichkeiten `PLAN_V` erhöhen und im Code `v` mitgeben. Neue Arten in `PLAN_WEGE` eintragen; kennt die App eine Art nicht, lehnt sie den Code ab, statt sie beim Speichern zu verlieren. Passt der Standname im Code nicht genau, wird ähnlich geschrieben gesucht, sonst der offene Stand angeboten.
- Neue Pläne kommen als Code in die App: „Grundriss einfügen“ in der Standansicht (`planEinfuegen`) oder Link `#plan=…` (`planUebernehmen`, beide mit Rückfrage). Links aus Chat-Apps landen am Handy oft in deren eigenem Browser ohne Anmeldung, deshalb lieber den Code schicken. **Pläne und Standortnamen nicht ins Repo schreiben**, es ist öffentlich.

## Sprachdiktat (`dk…` im Script)

- Start über den Knopf „Diktat“ in der Standansicht (`diktatStart`). Vollbild mit großer Zustandsanzeige (`dkStatus` setzt `data-z` am `#diktat`: `bereit`, `auf`, `frage`, `antwort`, `spricht`, `aus`, `ende`; Farbe, Kreis und Hintergrund hängen per CSS daran; „Mikro aus“ erst nach 1,5 s, damit Neustarts nicht flackern). Den großen Kreis antippen (`dkKreis`) startet/stoppt die Aufnahme wie „Eintrag“/„Ende“ und startet ein ausgefallenes Mikro neu. Sperre nur, wenn der Schalter „Bildschirm sperren“ an ist (Standard aus, `localStorage` `buzz_dk_sperre`; Entsperren durch Gedrückthalten, mit dem Finger über Touch-Ereignisse, damit Android keinen Text markiert). Wake Lock, Web Speech API mit Neustart nach Pausen. Die Zurück-Taste tut während der Sitzung nichts, nur „Beenden“ (`diktatEnde`).
- Startwort (Schalter, Standard an, `localStorage` `buzz_dk_startwort`): `dkEingang` lässt nur durch, was nach dem Startwort kommt, bis „Ende“ oder „Pause“ am Satzende (`DK_STOPP`); alles andere wird verworfen (und durchgestrichen angezeigt), z. B. Gespräche am Stand. Startwort (`dkStartBei`): „Eintrag“ und typische Verhörer („Antrag“, „ein Trag“, „Eintragung“ …) am Satzanfang (`DK_START`); im Wartezustand zählt „Eintrag“ auch mitten im Satz (`DK_START_IRGEND`), Gerede davor wird abgeschnitten. Erkannt wird schon im Zwischenergebnis (sofort Ton und Rot), nicht erst am Satzende. Nach einer vorgelesenen Rückfrage zählt der nächste Satz 20 s lang auch ohne Startwort als Antwort. Vergessenes „Ende“: nach 2 min ohne Satz schließt die Aufnahme von selbst (`DK_STILLE`). Ein kurzer Ton (`dkPiep`) zeigt Aufnahme an/aus.
- Nichts Gesagtes geht verloren: `s.zw` hält den noch nicht fertig erkannten Satz; bricht die Erkennung ab, wird er trotzdem verarbeitet (`dkRest`). Kreis zum Stoppen wartet bis 1,8 s auf den letzten Satz (`dkStoppen`). Zeitfenster gehen nicht mitten im Satz zu (`dkFrist`), Ansagen warten auf eine Sprechpause (`dkRedet`), Kreis antippen überspringt sie.
- Mikro: Fehler → Neustart mit wachsendem Abstand (bis 5 s), hängender Start wird nach 6 s aufgegeben (`dkRecTot`). Senden (`dkRuf`): wartet auf Netz, bis zu drei Versuche; geht ein Satz beim Beenden nicht mehr raus, wird er zur Aufgabe.
- Fragen (`dkFrage`): „Frage …“ am Satzanfang geht in jedem Modus an die Funktion `frage` statt an `diktat`, die Antwort wird angezeigt und vorgelesen. Nur „Frage“ allein: der nächste Satz (20 s) ist die Frage.
- Jeder erkannte Satz geht der Reihe nach an die Funktion `diktat`; das Firebase-Functions-SDK wird erst beim Diktat per `import()` geladen, damit der Offline-Start nicht davon abhängt.
- `dkAktion` schreibt genau wie die Formulare: Durchsicht (pro Sitzung und Volk **ein** Eintrag, spätere Angaben ergänzen ihn), Windel rein/Ergebnis (Ergebnis über `diagNaturAbschluss`, dieselbe Auswertung wie das Formular), Behandlung (hakt `varroa-behandeln`/`tub-*` ab), Fütterung, Königin, Aufgabe, tot (Standardursache `varroa`), vereinigt, umbenannt, neues Volk (Jungvolk, Ableger von heute), Ernte, Korrektur (macht den gemeinten Eintrag rückgängig und führt ihn mit dem richtigen Volk neu aus).
- Rückfragen sind ein Dialog (`dkFragen`): immer nur eine auf einmal, immer erst nach der Bestätigung (solange Buzz spricht, ist das Mikro aus, sonst ginge die Antwort verloren). Nachgehakt wird, bis sie geklärt ist, jede höchstens dreimal; liegen gebliebene kommen nach dem nächsten Eintrag wieder („Noch offen: …“). Der nächste Satz gilt als Antwort (`s.dran`), Claude bekommt dazu den ursprünglichen Satz mit (`satz`), deshalb reicht ein Wort. Eine Frage schließt sich durch Claudes `beantwortet`, durch den passenden Eintrag (`dkGeklaert`, denn Claude vergisst die Meldung manchmal), durch eine genauere Folgefrage, durch Abwinken („vergiss es“, „hat schon gepasst“: `dkAbwinken`, ohne Claude) oder wenn der Eintrag dazu rückgängig gemacht wird. Fragen Claude und die App dasselbe, bleibt eine übrig (`dkGleich`). Nur was bis zum Beenden offen ist, wird zur Aufgabe (`autoTyp: 'diktat-klaerung'`), ohne Volk mit Stand und ursprünglichem Satz.
- Vorgelesen wird der Reihe nach (`dkSprich` → `dkAbspielen`): Stimme kommt von `sprich`, solange das Mikro noch läuft; aus ist es nur während der Wiedergabe. Klappt `sprich` nicht oder ist „Stimme: Handy“ gewählt, liest die Handy-Stimme (`speechSynthesis`). Gewählte Stimme in `localStorage` `buzz_dk_stimme`.
- Bestätigung nach einem Block (`dkBestaetigen`, ausgelöst beim Wechsel `auf` → `warten`, also „Ende“, Kreis, Stille; auch nach der Antwort auf eine Rückfrage, ohne Startwort nach jedem Satz): Einstellung `buzz_dk_best` = `ausf` (Standard, liest die eingetragenen Zeilen vor), `kurz` (nur die Völker), `aus`. Was schon laut angesagt wurde oder rückgängig gemacht ist, wird nicht wiederholt; kam gar nichts an, sagt Buzz „Nichts eingetragen“. Läuft über `s.kette`, also erst nachdem alle Sätze des Blocks verarbeitet sind.
- Einstellungen (Startwort, Vorlesen, Sperre, Bestätigung, Stimme) liegen im Blatt hinter dem Zahnrad oben rechts (`dkEinstellungen`); die Zurück-Taste schließt es.
- Jeder Eintrag der Sitzung hat „rückgängig“ (außer Windelergebnis).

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
