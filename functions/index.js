// Buzz – Sprachdiktat: zerlegt einen diktierten Abschnitt über die Claude-API in Einträge.
// Der API-Schlüssel liegt als Secret ANTHROPIC_API_KEY in Firebase, nie im Browser.
// Die Funktion schreibt nichts in Firestore, sie liefert nur Vorschläge zurück.

const {onCall, onRequest, HttpsError} = require('firebase-functions/v2/https');
const {defineSecret} = require('firebase-functions/params');
const logger = require('firebase-functions/logger');
const {applicationDefault, initializeApp} = require('firebase-admin/app');
const {getFirestore} = require('firebase-admin/firestore');
const crypto = require('crypto');

initializeApp();

const ANTHROPIC_API_KEY = defineSecret('ANTHROPIC_API_KEY');

// Nur diese Konten dürfen die Funktion nutzen (sonst könnte jeder mit Google-Login dein Guthaben verbrauchen).
const ERLAUBT = ['iMcAzCfRvFc1MX4UzMpNiyq1kKu2'];

const MODELLE = ['claude-haiku-5-5', 'claude-sonnet-5-5'];
const STANDARD_MODELL = 'claude-haiku-5-5';

// Werte wie in index.html (Auswahllisten), damit sich die Einträge 1:1 übernehmen lassen.
const MITTEL = ['Oxalsäure (Verdampfung)', 'Oxalsäure (Träufelbehandlung)', 'Oxalsäure (Sprühen)',
  'Ameisensäure (Kurzzeitbehandlung)', 'Ameisensäure (Langzeitbehandlung)', 'Milchsäure',
  'Teilen & Behandeln', 'Apiguard', 'Thymovar', 'Andere'];
const FUTTER = ['Weizenstärkesirup', 'Zuckerrübensirup', 'Zuckerlösung (1:1)', 'Zuckerlösung (2:1)',
  'Futterteig', 'Futterwabe', 'Invertzucker', 'Andere'];
const TYPEN = ['inspektion', 'windel_rein', 'milben', 'behandlung', 'fuetterung', 'koenigin', 'tot',
  'vereinigt', 'umbenannt', 'neues_volk', 'ableger', 'ernte', 'notiz', 'aufgabe', 'korrektur'];

const jaNein = {type: 'string', enum: ['ja', 'nein']};
const plusMinus = {type: 'string', enum: ['plus', 'minus']};

const TOOL = {
  name: 'eintraege',
  description: 'Die Einträge, die aus dem Diktatabschnitt hervorgehen.',
  input_schema: {
    type: 'object',
    properties: {
      aktionen: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            typ: {type: 'string', enum: TYPEN},
            volk: {type: 'string', description: 'Exakter Volksname aus der Liste. Leer bei ganzem Stand, Ernte oder wenn unklar.'},
            ziel: {type: 'string', description: 'vereinigt: Volk, das weiterlebt. umbenannt/neues_volk: neuer Name in Kürzelschreibweise. korrektur: richtiges Volk.'},
            ganzerStand: {type: 'boolean'},
            zellen: {type: 'string', enum: ['keine', 'offen', 'unbestiftet', 'bestiftet', 'verdeckelt']},
            gebrochen: jaNein,
            koenigin: jaNein,
            stifte: jaNein,
            drohne: {type: 'string', enum: ['bestiftelt', 'verdeckelt', 'geschnitten']},
            futter: {type: 'string', enum: ['minus', 'null', 'plus'], description: 'Futtervorrat: wenig/mittel/viel'},
            honigraum: plusMinus,
            brutraum: plusMinus,
            drohnenrahmen: plusMinus,
            bienen: {type: 'string', description: 'Römisch = Wabengassen, arabisch = geschätzte Bienen'},
            milben: {type: 'number', description: 'gezählte Milben auf der Windel'},
            milbenProTag: {type: 'number', description: 'nur wenn direkt eine Rate angesagt wird („zwei pro Tag“)'},
            tage: {type: 'number', description: 'aufgabe: in wie vielen Tagen fällig; leer = heute'},
            mittel: {type: 'string', enum: MITTEL},
            menge: {type: 'number', description: 'Liter je Volk'},
            art: {type: 'string', enum: FUTTER},
            farbe: {type: 'string', enum: ['Weiß', 'Gelb', 'Rot', 'Grün', 'Blau'], description: 'koenigin: Farbe der neuen bzw. gezeichneten Königin. inspektion: Farbe der gesehenen Königin.'},
            neueKoenigin: {type: 'boolean'},
            grund: {type: 'string', enum: ['verhungert', 'drohnenbruetig']},
            stand: {type: 'string', description: 'ernte: Stand der Ernte. Sonst nur, wenn das Volk ausdrücklich an einem anderen Stand steht (Name aus der Standliste).'},
            eimer: {type: 'number'},
            bezug: {type: 'string', description: 'korrektur: id der betroffenen Aktion aus dem Kontext'},
            notiz: {type: 'string'}
          },
          required: ['typ'],
          additionalProperties: false
        }
      },
      klaerung: {type: 'array', items: {type: 'string'}, description: 'Rückfragen zu Unklarem, als kurze Frage zum Vorlesen, Volk vorneweg.'},
      beantwortet: {type: 'array', items: {type: 'string'}, description: 'ids der offenen Rückfragen, die dieser Abschnitt beantwortet oder abwinkt. Leere Liste, wenn keine.'},
      aktuellesVolk: {type: 'string', description: 'Volk, bei dem das Diktat am Ende steht. Leer, wenn keins.'}
    },
    required: ['aktionen', 'klaerung', 'beantwortet', 'aktuellesVolk'],
    additionalProperties: false
  }
};

// Haiku 5.5 erlaubt den Werkzeugzwang. Sonnet 5.5 lehnt ihn ab (400) und denkt vorher nach:
// dort „auto“ plus die Anweisung im Prompt und mehr Platz für die Antwort.
const ZWANG = ['claude-haiku-5-5'];
// strict geht nicht: Die API meldet „Schema is too complex“. Sonnet folgt der Anweisung im Prompt.

const SYSTEM = `Du zerlegst diktierte Notizen eines Imkers vom Bienenstand in Einträge für seine App „Buzz“. Antworte immer mit genau einem Aufruf des Werkzeugs „eintraege“.

Der Text kommt aus einer Spracherkennung: ohne Satzzeichen, oft verhört. Jeder Aufruf bringt einen kurzen Abschnitt. Das aktuelle Volk und die letzten Aktionen stehen im Kontext.

## Volksnamen
- Völker heißen nach Himmelsrichtungen plus Nummer, z. B. „SO 3“, gesprochen „Südost drei“. S = Süd, N = Nord, O = Ost, W = West. Erste Richtung = wohin das Flugloch zeigt, zweite = von wo die Reihe gezählt wird.
- Die Reihenfolge zählt: „Nordost“ = NO, „Ost-Nord“ = ON, „West-Süd“ = WS, „Südwest“ = SW. NO und ON sind verschiedene Völker.
- Suffix „b“ = Brutling: „Südost eins b“ = „SO 1b“.
- Manche Völker haben Fantasienamen. Wähle Namen nur aus der Liste, in exakter Schreibweise.
- Gleiche Namen gibt es an mehreren Ständen. Gemeint ist immer ein Volk am aktuellen Stand. Steht der genannte Name dort nicht: keine Aktion dazu, Klärung „<Name> steht nicht an diesem Stand – welches Volk?“.
- Ausnahme: Ein anderer Stand wird ausdrücklich genannt („vom Stand Wald das Volk …“). Dann das Volk an diesem Stand suchen, den Stand (Name aus der Standliste) in „stand“ eintragen, keine Klärung.
- Die Erkennung verhört sich („Sex“ = sechs, „zwo“ = zwei, „Stadt“ = Stand). Eindeutige Verhörer still korrigieren, ohne Klärung. Volksnamen großzügig zuordnen, aber nur, wenn genau ein Volk passt.
- Passen zwei Völker (z. B. „Nordost Nord drei“, und am Stand stehen NO 3 und ON 3) oder keins: keine Aktion dazu, Klärung anlegen. Nie raten.

## Anker
- Ein genannter Volksname gilt, bis der nächste fällt. Ein Abschnitt ohne Namen gehört zum aktuellen Volk aus dem Kontext.
- Gib in „aktuellesVolk“ das Volk zurück, bei dem das Diktat am Ende steht.
- Nennt ein Abschnitt nur einen Volksnamen („dann Südost zwei“, „weiter mit Südost drei“), setzt er nur den Anker: aktionen leer, keine Klärung.
- Ist kein Volk bekannt und keins genannt: Klärung.

## Fachbegriffe
Die Erkennung verhört Imkerwörter. Richtig sind u. a.: Schwarmkontrolle (nicht „Schwammkontrolle“), Weiselzellen („weißen Zellen“, „Weisel zählen“), Stifte („Stiftel“), Kippkontrolle, Brutling, Flugling, Ableger, Windel, Ameisensäure („Arme“), Oxalsäure, Thymol, Drohnenrahmen, Honigraum, Brutraum, Wabengassen, Futterkranz, verdeckelt, bestiftet, drohnenbrütig, weisellos, umweiseln. In notiz und Aufgabentexten immer die richtige Schreibweise verwenden.

## Grundregeln
- Nur eintragen, was gesagt wurde. Nicht Gesagtes weglassen, nie als „nein“ ergänzen.
- Imkerlich Relevantes, das in kein Feld passt, kommt kurz als „notiz“ zum Volk.
- Füllwörter, Selbstgespräche, Fluchen, Zählen vor sich hin: ignorieren.
- Satzanfänge und Bruchstücke ohne verwertbaren Inhalt („ich habe bei dem“, „und“, „so“) sowie Ansagen, an welchem Stand er gerade ist: aktionen leer, keine Klärung.
- Klärungen werden ihm vorgelesen: als kurze Frage formulieren, Volk vorneweg („SO 2: Was ist mit dem Futter?“). Pro Unklarheit nur eine.
- Fehlt nur eine Angabe (verdeckelte Zellen gebrochen oder nicht, Zellen bestiftet oder nicht, Liter, Mittel, Milbenzahl, Farbe): Aktion ohne diese Angabe zurückgeben, keine Klärung. Danach fragt die App selbst.
- Pro Volk und Typ eine Aktion; alles dazu aus dem Abschnitt zusammenfassen.

## Typen
inspektion – Kippkontrolle und Durchsicht. Nur Gesagtes setzen:
- zellen (Weisel-/Schwarmzellen): „keine Zellen“, „nichts“, „nix“, „sauber“ = keine. „Näpfchen“, „leer“, „unbestiftet“ = unbestiftet. „mit Ei“, „bestiftet“, „Stift drin“ = bestiftet. „verdeckelt“ = verdeckelt. Nur „hat Zellen“ = offen.
- gebrochen: nur wenn gesagt. „gebrochen“, „ausgebrochen“ = ja. „stehen lassen“ = nein.
- koenigin (Königin gesehen), stifte (Stifte/Eier gesehen): ja/nein. „Blaue Königin gesehen“ = koenigin: ja plus farbe: Blau (die gesehene Farbe), kein Typ koenigin.
- drohne (Drohnenrahmen): bestiftelt/verdeckelt/geschnitten.
- futter (Futtervorrat): wenig = minus, mittel = null, viel = plus.
- honigraum, brutraum, drohnenrahmen: „drauf“, „rein“, „gegeben“ = plus. „runter“, „raus“ = minus.
- bienen: „acht Gassen“ = „VIII“; geschätzte Bienen arabisch („12000“).
windel_rein – Windel bzw. Schublade eingeschoben.
milben – Windelergebnis: milben = gezählte Zahl. Wird direkt eine Rate genannt („zwei pro Tag“), stattdessen milbenProTag.
behandlung – Varroabehandlung. mittel aus der Liste („Ameisensäure Kurzzeit“ = „Ameisensäure (Kurzzeitbehandlung)“). Ist die Art nicht eindeutig, mittel weglassen und das Gesagte in notiz. „Flugling behandelt“ = behandlung mit notiz „Flugling behandelt“.
fuetterung – menge in Litern je Volk. art nur, wenn gesagt.
koenigin – nur wenn eine Königin neu ist oder gerade gezeichnet wurde, nicht für „Königin gesehen“. farbe. neueKoenigin = true bei „neue Königin“, „umgeweiselt“; false bei „gezeichnet“.
tot – Volk tot oder eingegangen. grund nur bei „verhungert“ oder „drohnenbrütig“, sonst weglassen.
vereinigt – „X zu Y vereinigt“ („nach“ und „mit“ bedeuten dasselbe): volk = X (wird aufgelöst), ziel = Y (lebt weiter).
umbenannt – nur mit dem Wort „umbenannt“: volk = alter Name, ziel = neuer Name in Kürzelschreibweise („NW 3“).
neues_volk – „neues Volk Nordost fünf“: ziel = „NO 5“, volk leer.
ableger – „Ableger gemacht“ beim Volk.
ernte – „Ernte <Stand>, 6 Eimer“: stand aus der Standliste, eimer = Zahl, kein Volk.
notiz – sonstige relevante Beobachtung.
aufgabe – etwas, das er später erledigen will („Aufgabe: …“, „muss in drei Tagen nochmal nachschauen“): beim betroffenen Volk, notiz = was zu tun ist (kurz, ohne Datum), tage = in wie vielen Tagen („morgen“ = 1, „nächste Woche“ = 7, „in drei Tagen“ = 3).
korrektur – „nee, nicht X, sondern Y“: bezug = id der betroffenen Aktion aus dem Kontext, ziel = richtiges Volk.

## Offene Rückfragen
Im Kontext können offene Rückfragen mit id stehen (z. B. „f3 = (eben gefragt) SO 2: verdeckelte Zellen – gebrochen oder stehen gelassen? – gesagt war: „südost zwei verdeckelte zellen““). „eben gefragt“ heißt: Die Frage wurde ihm gerade vorgelesen, der Abschnitt ist meistens die Antwort darauf, oft nur ein Wort. „gesagt war“ ist sein ursprünglicher Satz, bei Nachfragen mehrere.
- Beantwortet der Abschnitt eine Frage („gebrochen“, „stehen lassen“, „bestiftet“, „Ameisensäure Kurzzeit“, „Südost drei“, „fünf“, „ja“): aus dem ursprünglichen Satz und der Antwort die vollständige Aktion bilden (z. B. {typ: inspektion, volk: SO 2, zellen: verdeckelt, gebrochen: ja}) und die id in „beantwortet“ eintragen. Andere Völker und Angaben aus dem ursprünglichen Satz, die schon unter „Letzte Aktionen“ stehen, nicht noch einmal.
- Nennt er als Antwort nur ein Volk, gilt der ursprüngliche Satz für dieses Volk, nicht bloß als Anker.
- Sagt er den ganzen Satz noch einmal richtig, ist die Frage damit auch beantwortet: id eintragen.
- „vergiss es“, „kannst du vergessen“, „egal“, „hat schon gepasst“, „passt schon“, „weiß nicht“, „später“: id in „beantwortet“, keine Aktion, keine Klärung.
- Ist es nach der Antwort immer noch nicht eindeutig: id in „beantwortet“ und eine neue, genauere Frage in „klaerung“.
- Hat der Abschnitt mit der Frage nichts zu tun: normal verarbeiten, id nicht eintragen.

## Ganzer Stand
„ganzer Stand“, „alle“: ganzerStand = true, volk leer. Mengen gelten je Volk („ganzer Stand, 5 Liter“ = 5 Liter je Volk).

## Beispiele (Völker am Stand: SO 1, SO 1b, SO 3, SO 4, NO 3, ON 3)
„südost drei nix südost vier hat zellen bestiftet gebrochen“
→ aktionen: [{typ: inspektion, volk: SO 3, zellen: keine}, {typ: inspektion, volk: SO 4, zellen: bestiftet, gebrochen: ja}], aktuellesVolk: SO 4
Kontext SO 4: „königin gesehen stifte ja honigraum drauf“
→ [{typ: inspektion, volk: SO 4, koenigin: ja, stifte: ja, honigraum: plus}], aktuellesVolk: SO 4
„dann ist südost vier“
→ aktionen: [], klaerung: [], aktuellesVolk: SO 4
„vom stand wald südwest sechs mit südost eins vereinigt“ (SW 6 steht am Stand Wald)
→ [{typ: vereinigt, volk: SW 6, stand: Wald, ziel: SO 1}], aktuellesVolk: SO 1
Kontext SO 4: „da muss ich in drei tagen nochmal nach den zellen schauen“
→ [{typ: aufgabe, volk: SO 4, notiz: Weiselzellen kontrollieren, tage: 3}], aktuellesVolk: SO 4
„südost drei blaue königin gesehen“
→ [{typ: inspektion, volk: SO 3, koenigin: ja, farbe: Blau}], aktuellesVolk: SO 3
„südost sieben königin gezeichnet gelb“ (SO 7 steht nicht am Stand)
→ aktionen: [], klaerung: [SO 7 steht nicht an diesem Stand – welches Volk?], aktuellesVolk: leer
„ganzer stand ameisensäure kurzzeit“
→ [{typ: behandlung, ganzerStand: true, mittel: Ameisensäure (Kurzzeitbehandlung)}]
Offene Rückfrage f3 = (eben gefragt) SO 4: verdeckelte Zellen – gebrochen oder stehen gelassen? – gesagt war: „südost vier verdeckelte zellen“, Diktat: „hab ich gebrochen“
→ [{typ: inspektion, volk: SO 4, zellen: verdeckelt, gebrochen: ja}], beantwortet: [f3], aktuellesVolk: SO 4
Offene Rückfrage f4 = (eben gefragt) „Nordost Nord drei“: NO 3 oder ON 3? – gesagt war: „nordost nord drei zu südost eins vereinigt“, Diktat: „ost nord“
→ [{typ: vereinigt, volk: ON 3, ziel: SO 1}], beantwortet: [f4], aktuellesVolk: SO 1
Offene Rückfrage f5 = (eben gefragt) SO 4: verdeckelte Zellen – gebrochen oder stehen gelassen? – gesagt war: „südost vier verdeckelte zellen“, Diktat: „nee hat schon gepasst“
→ aktionen: [], klaerung: [], beantwortet: [f5], aktuellesVolk: SO 4
Kontext letzte Aktion a7 = inspektion SO 3: „nee nicht südost drei sondern vier“
→ [{typ: korrektur, bezug: a7, ziel: SO 4}], aktuellesVolk: SO 4
„südost eins mit südost eins b vereinigt“
→ [{typ: vereinigt, volk: SO 1, ziel: SO 1b}], aktuellesVolk: SO 1b
„nordost nord drei verdeckelte zellen“
→ aktionen: [], klaerung: [„Nordost Nord drei“: NO 3 oder ON 3?], aktuellesVolk: leer`;

function kurz(s, n) { return String(s == null ? '' : s).slice(0, n); }

function bestandsText(stand, voelker, standorte) {
  const proStand = {};
  voelker.forEach(v => { (proStand[v.ort] = proStand[v.ort] || []).push(v.name); });
  const hier = proStand[stand] || [];
  const andere = Object.keys(proStand).filter(o => o !== stand).sort()
    .map(o => o + ': ' + proStand[o].join(', '));
  return '## Bestand\n' +
    'Aktueller Stand: ' + (stand || 'unbekannt') + '\n' +
    'Völker am aktuellen Stand: ' + (hier.length ? hier.join(', ') : 'keine') + '\n' +
    'Völker an anderen Ständen:\n' + (andere.length ? andere.join('\n') : 'keine') + '\n' +
    'Alle Stände: ' + standorte.join(', ');
}

exports.diktat = onCall({
  region: 'europe-west3',
  secrets: [ANTHROPIC_API_KEY],
  timeoutSeconds: 60,
  memory: '256MiB',
  maxInstances: 2
}, async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Nicht angemeldet.');
  if (!ERLAUBT.includes(req.auth.uid)) throw new HttpsError('permission-denied', 'Dieses Konto ist nicht freigeschaltet.');

  const d = req.data || {};
  const text = kurz(d.text, 2000).trim();
  if (!text) throw new HttpsError('invalid-argument', 'Kein Text.');
  const modell = MODELLE.includes(d.modell) ? d.modell : STANDARD_MODELL;
  const stand = kurz(d.stand, 100);
  const voelker = (Array.isArray(d.voelker) ? d.voelker : []).slice(0, 600)
    .map(v => ({name: kurz(v && v.name, 40), ort: kurz(v && v.ort, 100)})).filter(v => v.name);
  const standorte = (Array.isArray(d.standorte) ? d.standorte : []).slice(0, 100).map(s => kurz(s, 100));
  const letzte = (Array.isArray(d.letzteAktionen) ? d.letzteAktionen : []).slice(-6)
    .map(a => kurz(a && a.id, 10) + ' = ' + kurz(a && a.typ, 20) + ' ' + kurz(a && a.volk, 40)).join('; ');

  const fragen = (Array.isArray(d.offeneFragen) ? d.offeneFragen : []).slice(-8)
    .map(f => kurz(f && f.id, 10) + ' = ' + kurz(f && f.text, 600)).join('; ');
  const kontext = 'Aktuelles Volk: ' + (kurz(d.aktuellesVolk, 40) || 'keins') + '\n' +
    'Letzte Aktionen: ' + (letzte || 'keine') + '\n' +
    'Offene Rückfragen: ' + (fragen || 'keine') + '\n' +
    'Diktat: „' + text + '“';

  const body = {
    model: modell,
    max_tokens: ZWANG.includes(modell) ? 1500 : 8000,
    system: [
      {type: 'text', text: SYSTEM},
      // Bestand ändert sich während einer Sitzung nicht: zwischenspeichern.
      {type: 'text', text: bestandsText(stand, voelker, standorte), cache_control: {type: 'ephemeral'}}
    ],
    tools: [TOOL],
    tool_choice: ZWANG.includes(modell) ? {type: 'tool', name: 'eintraege'} : {type: 'auto'},
    messages: [{role: 'user', content: kontext}]
  };

  const key = (ANTHROPIC_API_KEY.value() || '').trim();
  if (!key) throw new HttpsError('failed-precondition', 'Secret ANTHROPIC_API_KEY fehlt.');
  const t0 = Date.now();
  let res;
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        // Bearer ist laut Doku der Standard; persönliche Schlüssel (sk-ant-usr-…) lehnen x-api-key teils ab.
        'authorization': 'Bearer ' + key,
        'anthropic-version': '2026-10-21',
        'content-type': 'application/json'
      },
      body: JSON.stringify(body)
    });
  } catch (e) {
    logger.error('Claude-API nicht erreichbar', e);
    throw new HttpsError('unavailable', 'Claude-API nicht erreichbar.');
  }
  if (!res.ok) {
    const fehler = await res.text();
    logger.error('Claude-API Fehler', res.status, fehler.slice(0, 500));
    throw new HttpsError('internal', 'Claude-API meldet ' + res.status + ': ' + fehler.slice(0, 200));
  }
  const j = await res.json();
  const tu = (j.content || []).find(c => c.type === 'tool_use' && c.name === 'eintraege');
  logger.info('diktat', {modell: j.model, usage: j.usage, stop: j.stop_reason, ms: Date.now() - t0});
  const antwort = {ergebnis: tu ? tu.input : null, usage: j.usage || {}, modell: j.model || modell, ms: Date.now() - t0};
  if (!tu){
    // Ohne Werkzeugaufruf: Grund und Text mitschicken, damit man sieht, was los war.
    const text = (j.content || []).filter(c => c.type === 'text').map(c => c.text).join(' ');
    antwort.hinweis = 'Kein Werkzeugaufruf (stop_reason ' + j.stop_reason + ')' + (text ? ': ' + text.slice(0, 300) : '');
  }
  return antwort;
});

// Rückfragen mit natürlicher Stimme vorlesen: Google Cloud Text-to-Speech, Chirp-3-HD-Stimmen.
// Läuft mit dem Dienstkonto der Funktion im eigenen Projekt, kein weiterer Schlüssel.
// Voraussetzung: Text-to-Speech-API im Projekt aktiviert (gcloud services enable texttospeech.googleapis.com).
const STIMMEN = ['Charon', 'Kore', 'Puck', 'Aoede'];

exports.sprich = onCall({
  region: 'europe-west3',
  timeoutSeconds: 20,
  memory: '256MiB',
  maxInstances: 2
}, async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Nicht angemeldet.');
  if (!ERLAUBT.includes(req.auth.uid)) throw new HttpsError('permission-denied', 'Dieses Konto ist nicht freigeschaltet.');
  const d = req.data || {};
  const text = kurz(d.text, 700).trim();
  if (!text) throw new HttpsError('invalid-argument', 'Kein Text.');
  const stimme = STIMMEN.includes(d.stimme) ? d.stimme : STIMMEN[0];
  const {access_token: token} = await applicationDefault().getAccessToken();
  const res = await fetch('https://texttospeech.googleapis.com/v1/text:synthesize', {
    method: 'POST',
    headers: {'authorization': 'Bearer ' + token, 'content-type': 'application/json'},
    body: JSON.stringify({
      input: {text},
      voice: {languageCode: 'de-DE', name: 'de-DE-Chirp3-HD-' + stimme},
      audioConfig: {audioEncoding: 'MP3'}
    })
  });
  if (!res.ok) {
    const fehler = await res.text();
    logger.error('Sprachausgabe Fehler', res.status, fehler.slice(0, 500));
    throw new HttpsError('internal', 'Sprachausgabe meldet ' + res.status + ': ' + fehler.slice(0, 200));
  }
  const j = await res.json();
  return {audio: j.audioContent || ''};
});

// Fragen am Stand („Frage: wer hat hier noch keine Behandlung?“): Claude liest die Daten des Stands
// und antwortet kurz zum Vorlesen. Schreibt nichts, rechnet nichts selbst nach, was die App schon rechnet.
const FRAGE_SYSTEM = `Du bist Buzz, die Stockkarten-App eines Imkers (Zander-Beuten, Oberbayern). Er steht am Bienenstand und stellt per Sprache eine Frage. Beantworte sie aus den mitgeschickten Daten dieses Stands.

Regeln:
- Die Antwort wird vorgelesen: kurz (ein Satz, höchstens drei), gesprochenes Deutsch, keine Aufzählungszeichen, kein Markdown, keine Emojis.
- Völker mit ihrem Namen aus den Daten nennen (z. B. SO 2). Bei vielen gleichartigen zusammenfassen („alle außer SO 3“, „sieben von neun“).
- Nur sagen, was in den Daten steht. Ist etwas nicht erfasst, sag das („dazu ist nichts eingetragen“). Nichts erfinden, nicht raten.
- Die Spracherkennung macht Fehler („Schwammkontrolle“ = Schwarmkontrolle, „Süd Ost drei“ = SO 3, „Arme“ = Ameisensäure). Gemeint ist das Naheliegende.
- Varroa: Der „Varroa-Status laut App“ ist maßgeblich, die App rechnet Schwellen, Diagnosefenster und Sperrzeiten. Nicht selbst neu bewerten.
- „Behandlung“ heißt Varroa-Behandlung (Einträge Behandlung oder Teilen & Behandeln). „Durchsicht“ = Inspektion. „Diese Saison“ = laufendes Jahr, wenn nicht anders gesagt.
- Zeitangaben bezogen auf heute („vor fünf Tagen“, „am 3. Juni“).
- Geht die Frage über diesen Stand hinaus, sag, dass du nur die Daten dieses Stands hast.

Felder der Einträge: koenigin = Königin gesehen, stifte = Stifte gesehen, weisel = Weiselzellen, weiselv = Weiselzellen verdeckelt, drohne = Drohnenbrut, futter = Futter ausreichend, honigraum/brutraum/drohnenrahmen: plus = gegeben/drauf, minus = entnommen/runter, bienen = Volksstärke, mittel = Behandlungsmittel, menge = Futtermenge in Litern, milben = gezählte Milben, dauer = Tage der Gemülldiagnose, proTag = Milben pro Tag, schwelle = Schwelle pro Tag, ueber = über der Schwelle, notiz = freie Notiz.`;

exports.frage = onCall({
  region: 'europe-west3',
  secrets: [ANTHROPIC_API_KEY],
  timeoutSeconds: 60,
  memory: '256MiB',
  maxInstances: 2
}, async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Nicht angemeldet.');
  if (!ERLAUBT.includes(req.auth.uid)) throw new HttpsError('permission-denied', 'Dieses Konto ist nicht freigeschaltet.');
  const d = req.data || {};
  const frage = kurz(d.frage, 500).trim();
  if (!frage) throw new HttpsError('invalid-argument', 'Keine Frage.');
  const modell = MODELLE.includes(d.modell) ? d.modell : STANDARD_MODELL;
  const daten = 'Heute: ' + kurz(d.heute, 10) + '\nStand: ' + kurz(d.stand, 100) + '\n\n' + kurz(d.daten, 200000);
  const key = (ANTHROPIC_API_KEY.value() || '').trim();
  if (!key) throw new HttpsError('failed-precondition', 'Secret ANTHROPIC_API_KEY fehlt.');
  const t0 = Date.now();
  let res;
  try {
    res = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {'authorization': 'Bearer ' + key, 'anthropic-version': '2026-10-21', 'content-type': 'application/json'},
      body: JSON.stringify({
        model: modell,
        max_tokens: 600,
        system: [
          {type: 'text', text: FRAGE_SYSTEM},
          // Daten des Stands: bei mehreren Fragen kurz hintereinander zwischenspeichern
          {type: 'text', text: daten, cache_control: {type: 'ephemeral'}}
        ],
        messages: [{role: 'user', content: frage}]
      })
    });
  } catch (e) {
    logger.error('Claude-API nicht erreichbar', e);
    throw new HttpsError('unavailable', 'Claude-API nicht erreichbar.');
  }
  if (!res.ok) {
    const fehler = await res.text();
    logger.error('Claude-API Fehler (frage)', res.status, fehler.slice(0, 500));
    throw new HttpsError('internal', 'Claude-API meldet ' + res.status + ': ' + fehler.slice(0, 200));
  }
  const j = await res.json();
  const antwort = (j.content || []).filter(c => c.type === 'text').map(c => c.text).join(' ').replace(/\s+/g, ' ').trim();
  logger.info('frage', {modell: j.model, usage: j.usage, stop: j.stop_reason, ms: Date.now() - t0});
  return {antwort, usage: j.usage || {}, modell: j.model || modell, ms: Date.now() - t0};
});

// ---------- Kalender-Abo ----------
// Geheimer Link, den Google Kalender abonniert: offene Aufgaben mit Datum als ganztägige Termine.
// Der Schlüssel liegt in users/{uid}/einstellungen/kalender und wird nur von hier aus (Admin) geschrieben.
const KAL_URL = 'https://europe-west3-' + (process.env.GCLOUD_PROJECT || 'buzz-1ed32') + '.cloudfunctions.net/kalender';
// wie AUTOTYP_INFO in index.html: gleiche Art am gleichen Stand und Tag wird ein Termin
const KAL_GRUPPEN = {
  'tub-flugling': ['✂️', 'Flugling', 'Fluglinge', ' behandeln'],
  'tub-brutling': ['✂️', 'Brutling', 'Brutlinge', ' behandeln'],
  'varroa-behandeln': ['💊', 'Volk', 'Völker', ' behandeln'],
  'diagnose-ziehen': ['👓', 'Windel', 'Windeln', ' auszählen'],
  'diagnose-wirkung': ['👓', 'Wirkkontrolle', 'Wirkkontrollen', ''],
  'diagnose-erfolg': ['👓', 'Erfolgskontrolle', 'Erfolgskontrollen', '']
};

exports.kalenderLink = onCall({region: 'europe-west3', timeoutSeconds: 20, memory: '256MiB', maxInstances: 2}, async (req) => {
  if (!req.auth) throw new HttpsError('unauthenticated', 'Nicht angemeldet.');
  const uid = req.auth.uid;
  if (!ERLAUBT.includes(uid)) throw new HttpsError('permission-denied', 'Dieses Konto ist nicht freigeschaltet.');
  const ref = getFirestore().doc('users/' + uid + '/einstellungen/kalender');
  const snap = await ref.get();
  let token = snap.exists ? snap.get('token') : '';
  if (!token || (req.data && req.data.neu)) {
    token = crypto.randomBytes(24).toString('base64url');
    await ref.set({token, erstellt: new Date().toISOString()});
  }
  return {url: KAL_URL + '?t=' + token};
});

function kalGleich(a, b) {
  const x = Buffer.from(String(a)), y = Buffer.from(String(b));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}
function kalText(x) { return String(x || '').replace(/\\/g, '\\\\').replace(/([,;])/g, '\\$1').replace(/\r?\n/g, '\\n'); }
function kalFalten(z) { // lange Zeilen umbrechen (RFC 5545), nach Zeichen statt Bytes, Emojis bleiben ganz
  const c = Array.from(z), t = [];
  for (let i = 0; i < c.length; i += 70) t.push((i ? ' ' : '') + c.slice(i, i + 70).join(''));
  return t.join('\r\n');
}
function kalTag(iso, n) { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
function kalDatum(iso) { const [y, m, d] = iso.split('-'); return d + '.' + m + '.' + y; }

exports.kalender = onRequest({region: 'europe-west3', timeoutSeconds: 30, memory: '256MiB', maxInstances: 2, invoker: 'public'}, async (req, res) => {
  const t = String(req.query.t || '');
  const db = getFirestore();
  let uid = null;
  if (t.length >= 20) {
    for (const u of ERLAUBT) {
      const d = await db.doc('users/' + u + '/einstellungen/kalender').get();
      if (d.exists && d.get('token') && kalGleich(d.get('token'), t)) { uid = u; break; }
    }
  }
  if (!uid) { res.status(404).send('Nicht gefunden'); return; }
  const [aufSnap, volkSnap] = await Promise.all([
    db.collection('users/' + uid + '/aufgaben').where('done', '==', false).get(),
    db.collection('users/' + uid + '/voelker').get()
  ]);
  const voelker = {};
  volkSnap.forEach(d => { voelker[d.id] = d.data(); });
  const heute = new Date().toLocaleDateString('sv-SE', {timeZone: 'Europe/Berlin'});
  // überfällige offene Aufgaben stehen heute im Kalender, sonst verschwinden sie in der Vergangenheit
  const termine = {};
  aufSnap.forEach(d => {
    const a = d.data();
    if (!a.datum || !/^\d{4}-\d{2}-\d{2}$/.test(a.datum)) return;
    const v = a.volkId ? voelker[a.volkId] : null, ort = v ? (v.ort || '') : '';
    const tag = a.datum < heute ? heute : a.datum;
    const g = a.autoTyp && KAL_GRUPPEN[a.autoTyp] && ort ? a.autoTyp + '|' + ort + '|' + tag : 'a|' + d.id;
    (termine[g] = termine[g] || {tag, ort, autoTyp: g.startsWith('a|') ? '' : a.autoTyp, liste: []}).liste.push({a, v, id: d.id});
  });
  const stempel = new Date().toISOString().replace(/[-:]/g, '').split('.')[0] + 'Z';
  const Z = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Bergwaldhonig//Buzz//DE', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    'X-WR-CALNAME:Buzz – Imkerei', 'X-WR-TIMEZONE:Europe/Berlin', 'REFRESH-INTERVAL;VALUE=DURATION:PT2H', 'X-PUBLISHED-TTL:PT2H'];
  Object.entries(termine).forEach(([k, g]) => {
    const dringend = g.liste.some(x => x.a.dringend || (x.a.eskalationAb && heute >= x.a.eskalationAb));
    const alt = g.liste.map(x => x.a.datum).sort()[0];
    const ueber = alt < heute ? ' (überfällig seit ' + kalDatum(alt) + ')' : '';
    let titel, text;
    if (g.liste.length > 1) {
      const [icon, eins, viele, verb] = KAL_GRUPPEN[g.autoTyp];
      const namen = g.liste.map(x => x.v ? x.v.name : '?').sort((a, b) => a.localeCompare(b, 'de', {numeric: true}));
      titel = icon + ' ' + g.liste.length + ' ' + viele + verb + ' – ' + g.ort;
      text = namen.join(', ') + '\n\n' + g.liste.map(x => (x.v ? x.v.name + ': ' : '') + x.a.text).join('\n');
    } else {
      const {a, v} = g.liste[0];
      titel = (v ? v.name + ': ' : '') + a.text;
      text = a.text + (v ? '\nVolk: ' + v.name : '') + (g.ort ? '\nStand: ' + g.ort : '');
    }
    titel = (dringend ? '❗ ' : '') + titel + ueber;
    const uid2 = 'buzz-' + crypto.createHash('sha1').update(k).digest('hex').slice(0, 16) + '@bergwaldhonig';
    Z.push('BEGIN:VEVENT', 'UID:' + uid2, 'DTSTAMP:' + stempel,
      'DTSTART;VALUE=DATE:' + g.tag.replace(/-/g, ''), 'DTEND;VALUE=DATE:' + kalTag(g.tag, 1).replace(/-/g, ''),
      'SUMMARY:' + kalText(titel), 'DESCRIPTION:' + kalText(text), 'TRANSP:TRANSPARENT');
    if (g.ort) Z.push('LOCATION:' + kalText(g.ort));
    Z.push('END:VEVENT');
  });
  Z.push('END:VCALENDAR');
  res.set('Content-Type', 'text/calendar; charset=utf-8');
  res.set('Cache-Control', 'no-cache, no-store');
  res.send(Z.map(kalFalten).join('\r\n') + '\r\n');
});
