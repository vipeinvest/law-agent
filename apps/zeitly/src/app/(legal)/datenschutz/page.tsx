import type { Metadata } from 'next';
import { aiEnabled } from '@/lib/ai';
import { orderOpen, signupOpen } from '@/lib/env';
import { env } from '@/lib/env';

export const metadata: Metadata = { title: 'Datenschutz' };

/** Change it together with the text. */
const LAST_CHANGE = '1. Januar 2027';

export default function DatenschutzPage() {
  return (
    <>
      <h1>Datenschutzinformation</h1>
      <p>
        Diese Anwendung („Fairhours“) wird von <strong>{env.operatorName}</strong>, {env.operatorAddress}, E-Mail <a href={`mailto:${env.operatorEmail}`}>{env.operatorEmail}</a>, als <strong>Auftragsverarbeiter</strong> betrieben. <strong>Verantwortlicher</strong> im Sinne der DSGVO für die Verarbeitung der Arbeitszeitdaten ist der jeweilige Arbeitgeber (der Betrieb, der Sie zur Nutzung eingeladen hat). Ihre vollständige Datenschutzinformation nach Art. 13 DSGVO erhalten Sie von Ihrem Arbeitgeber; diese Seite fasst zusammen, was in der App passiert.
      </p>
      <h2>Welche Daten verarbeitet werden</h2>
      <ul>
        <li>Stammdaten: Name, E-Mail-Adresse für die Anmeldung (dienstlich, oder eine eigene, die Sie über einen Link Ihres Betriebs selbst eintragen), Telefonnummer (freiwillig, sichtbar für Führungskräfte und Administration), Personalnummer, Rolle, Abteilung, Vertragsdaten (Wochenstunden, Arbeitstage, Gleitzeit, Urlaubsanspruch, Ein-/Austritt, Zeitkonto-Saldo; bei unter 18-Jährigen das Geburtsdatum für die Schutzbestimmungen des KJBG), dazu ein Kostensatz je Stunde, wenn Ihr Arbeitgeber damit Personalkosten berechnet (im Betrieb sehen ihn nur Administrator:innen und Inhaber:innen, Sie selbst finden ihn in Ihrer Datenauskunft), und ob Ihre Stunden Kunden zum Satz für Lehrlinge und Hilfskräfte verrechnet werden.</li>
        <li>Bei All-in oder Überstundenpauschale, wenn Ihr Arbeitgeber damit prüft, ob das Gehalt Ihre Überstunden deckt: Gehalt, Grundgehalt und Überstundenteiler. Im Betrieb sehen sie nur Administrator:innen, Inhaber:innen und die Lohnverrechnung, Sie selbst finden sie in Ihrer Datenauskunft.</li>
        <li>Termine in Ihrem Vertrag, wenn Ihr Arbeitgeber sie einträgt: Ende der Probezeit oder einer Befristung und andere mit einer kurzen Bezeichnung. Im Betrieb sehen sie Administrator:innen und Inhaber:innen, Ihre Vorgesetzten nur Probezeit und Befristung, Sie selbst in Ihrer Datenauskunft.</li>
        <li>Arbeitszeitaufzeichnungen (§ 26 AZG): Datum, Beginn, Ende, Pausen bzw. Dauer, Art (Arbeit, Reisezeit, Rufbereitschaft), Arbeitsort (Büro, Telearbeit, Außendienst oder ein vom Arbeitgeber benannter Ort, etwa „Werkstatt“; keine Standortbestimmung), Projekt-/Kostenstellenzuordnung, freiwillige Notizen.</li>
        <li>Personalfragebogen, wenn Ihr Arbeitgeber ihn nutzt: Geburtsdatum und -ort, Staatsbürgerschaft, Familienstand, Adresse und Kontakt, Notfallkontakt, Sozialversicherungsnummer, Bankverbindung, Angaben für Lohnsteuer und Familienbonus, dazu hochgeladene Dokumente (z. B. Ausweis, e-card, Meldezettel, Aufenthaltstitel, Bankkarte).</li>
        <li>Nur bei unter 18-Jährigen, für das gesetzliche Verzeichnis der Jugendlichen (§ 26 KJBG): Wohnort, Art der Beschäftigung sowie Name und Wohnort der gesetzlichen Vertretung. Diese Angaben sehen nur Administrator:innen und Inhaber:innen. Sie werden zwei Jahre nach dem 18. Geburtstag oder dem Austritt gelöscht, frühestens zwei Jahre nach der letzten Änderung und nicht während einer Aufbewahrungssperre.</li>
        <li>Gemeinsame Stempeluhr am Tablet, wenn Ihr Arbeitgeber sie nutzt: Ihr Name in der Namensliste am Gerät und eine PIN, die nur verschlüsselt gespeichert wird. Ihre Stempelungen, die Buchungen der letzten sieben Tage und Ihre nächsten Schichten erscheinen erst nach Eingabe der PIN. Fingerabdruck, Gesicht oder andere biometrische Merkmale werden nicht verwendet.</li>
        <li>Abwesenheiten: Urlaub, Zeitausgleich, Krankenstand (nur Tatsache und Dauer, keine Diagnose, und ob der Betrieb dafür einen Zuschuss der AUVA beantragt), Pflegefreistellung, Sonderurlaub, Fortbildung, unbezahlte Zeiten, am Bau Schlechtwetter.</li>
        <li>Dienstplan, wenn Ihr Arbeitgeber ihn nutzt: Ihre geplanten Schichten und Tage in Rufbereitschaft, bei fallweiser Beschäftigung die Tage, für die Ihre Anmeldung bei der ÖGK vermerkt ist, von Ihnen oder Ihrer Führungskraft eingetragene Verfügbarkeiten (wann Sie nicht können oder gern arbeiten, ohne Angabe von Gründen) und Anfragen, ob Sie einspringen, mit Ihrer Antwort. Wenn Ihr Betrieb es einschaltet, bekommen Sie und Ihre Führungskraft eine E-Mail, falls Sie 15 Minuten nach Beginn einer Schicht nicht eingestempelt sind; dass sie verschickt wurde, steht im Änderungsprotokoll.</li>
        <li>Fahrten mit dem eigenen Fahrzeug, wenn Ihr Arbeitgeber das Kilometergeld hier abrechnet: Datum, Strecke, Zweck, Fahrzeugart, Kilometer, Zahl der Mitfahrenden und, wenn Sie ihn angeben, der Kilometerstand. Sie tragen sie selbst ein; eine Ortung findet nicht statt. Zugriff haben die Admins Ihres Betriebs und die Lohnverrechnung, nicht aber Ihre Führungskraft.</li>
        <li>Dienstreisen, wenn Ihr Arbeitgeber Taggeld und Nächtigungsgeld hier abrechnet: Abreise und Rückkehr mit Uhrzeit, Ziel, Land, Zweck, Zahl der Nächte und der bezahlten Essen. Sie tragen sie selbst ein. Zugriff haben die Admins Ihres Betriebs und die Lohnverrechnung, nicht aber Ihre Führungskraft.</li>
        <li>Auslagen, wenn Ihr Arbeitgeber sie hier abrechnet: Datum, Art, Zweck, Betrag und das Foto oder PDF des Belegs. Sie tragen sie selbst ein. Zugriff haben die Admins Ihres Betriebs und die Lohnverrechnung, nicht aber Ihre Führungskraft.</li>
        <li>Arbeitsscheine, wenn Ihr Arbeitgeber Kunden vor Ort unterschreiben lässt: Ihr Name, Datum, Kunde oder Auftrag, was gemacht und verbraucht wurde, die Stunden sowie Name und Unterschrift des Kunden. Der Kunde erhält den Arbeitsschein auf Wunsch. Zugriff haben Sie selbst und die Admins Ihres Betriebs. Ist gerade kein Netz da, liegt der Arbeitsschein bis zum Senden auf Ihrem Gerät.</li>
        <li>Mitteilungen, die Ihr Arbeitgeber Ihnen in der Anwendung schreibt, und der Zeitpunkt, zu dem Sie sie als gelesen bestätigt haben. Diesen sehen die verfassende Person und die Admins Ihres Betriebs, bei Hinweisen auf alten Urlaub auch Ihre Führungskraft und deren Vertretung.</li>
        <li>Lohnzettel und andere Dokumente, die Ihr Arbeitgeber oder seine Lohnverrechnung für Sie bereitstellt, und der Zeitpunkt, zu dem Sie ein Dokument zum ersten Mal öffnen. Zugriff haben Sie, die Admins Ihres Betriebs und bei Lohnzetteln die Lohnverrechnung, nicht aber Ihre Führungskraft. Öffnet jemand anderer als Sie das Dokument, wird das protokolliert.</li>
        <li>Monatsabschluss-Bestätigungen (Zeitpunkt, IP-Adresse), Anmeldeprotokoll (Zeitpunkt, IP-Adresse, Browser), Änderungsprotokoll (wer hat wann was geändert).</li>
      </ul>
      <p>
        <strong>Nicht</strong> verarbeitet werden: GPS- oder Standortdaten, Bildschirmaufnahmen, Tastatur- oder Aktivitätsmessungen, private Inhalte.
      </p>
      <h2>Zwecke und Rechtsgrundlagen</h2>
      <ul>
        <li>Erfüllung der gesetzlichen Aufzeichnungspflicht und Einhaltung der Höchstgrenzen und Ruhezeiten (AZG §§ 9, 11, 12, 26; ARG) – Art. 6 Abs 1 lit c DSGVO.</li>
        <li>Entgeltabrechnung, Zeitkonto, Urlaubsverwaltung – Art. 6 Abs 1 lit b und c DSGVO (Arbeitsvertrag, § 76 EStG, UrlG).</li>
        <li>Krankenstand als Abwesenheitsgrund – Art. 9 Abs 2 lit b DSGVO iVm arbeitsrechtlichen Pflichten.</li>
        <li>Dienstplanung und Suche nach Ersatz – Art. 6 Abs 1 lit b und f DSGVO (Arbeitsvertrag, berechtigtes Interesse an einem verlässlichen Betrieb).</li>
        <li>Projekt- und Kostenstellenauswertung, Stundennachweis zu Rechnungen an Kunden, IT-Sicherheit, Nachvollziehbarkeit von Änderungen – Art. 6 Abs 1 lit f DSGVO (berechtigtes Interesse).</li>
      </ul>
      <h2>Wer Ihre Daten sieht</h2>
      <p>Sie selbst sehen nur Ihre eigenen Daten. Ihre Führungskraft sieht die Daten ihres Teams, Administrator:innen des Betriebs alle Mitarbeiter:innen, die Rolle „Lohnverrechnung“ nur Monatsauswertungen und Exporte. Rückfragen der Lohnverrechnung zu einem Monat und die Antworten darauf sehen nur sie und die Administrator:innen; betreffen sie Sie, stehen sie in Ihrer Datenauskunft. Der Betreiber greift nur für Wartung und Support auf Daten zu und ist durch einen Auftragsverarbeitungsvertrag (Art. 28 DSGVO) gebunden.</p>
      <p>Kunden Ihres Betriebs können zu einer Rechnung einen Stundennachweis über ihr Projekt bekommen. Er enthält Datum und Dauer der Arbeit. Ihr Name, Beginn und Ende und Ihre Notiz zur Buchung stehen nur darin, wenn Ihr Betrieb das für den Nachweis auswählt.</p>
      <h2>Empfänger und Hosting</h2>
      <table>
        <thead>
          <tr>
            <th>Dienstleister</th>
            <th>Zweck</th>
            <th>Standort</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <td>Hostinger International Ltd.</td>
            <td>Server (Anwendung)</td>
            <td>Frankfurt, Deutschland</td>
          </tr>
          <tr>
            <td>Supabase Inc.</td>
            <td>Datenbank</td>
            <td>AWS eu-west-1 (Irland), EU</td>
          </tr>
          <tr>
            <td>Cloudflare Inc.</td>
            <td>DNS, TLS, Schutz vor Angriffen</td>
            <td>EU-Standorte; US-Unternehmen (EU-US Data Privacy Framework)</td>
          </tr>
          <tr>
            <td>Resend Inc.</td>
            <td>Transaktions-E-Mails (Anmeldecodes, Benachrichtigungen, Exporte)</td>
            <td>USA (Standardvertragsklauseln)</td>
          </tr>
          {aiEnabled() && (
            <tr>
              <td>Anthropic PBC</td>
              <td>KI-Dienst: liest hochgeladene Dokumente aus dem Personalfragebogen aus (Vorschlag, den Sie prüfen und ändern können) und formuliert einen Prüftext zu Monatswerten ohne Ihren Namen und ohne Krankenstände. Es gibt keine automatisierten Entscheidungen.</td>
              <td>USA (Standardvertragsklauseln)</td>
            </tr>
          )}
        </tbody>
      </table>
      <h2>Speicherdauer</h2>
      <ul>
        <li>Arbeitszeitaufzeichnungen und Abrechnungsgrundlagen: 7 Jahre (§ 132 BAO), danach Löschung bzw. Anonymisierung.</li>
        {orderOpen() && <li>Bestellung einer Firma (Firmenname, Anschrift, UID-Nummer, E-Mail-Adresse für die Rechnung, Name und E-Mail-Adresse der bestellenden Person, Zahl der Personen, Preis): solange der Vertrag besteht, ohne Bestätigung bis 6 Monate nach dem Ende der Testphase; Rechnungsunterlagen 7 Jahre (§ 132 BAO).</li>}
        {signupOpen() && <li>Einladungslink für Klienten, wenn Sie die Lohnverrechnung für mehrere Firmen machen und die Seite „Meine Firmen“ öffnen (Ihre E-Mail-Adresse und der Name, den Sie dort angeben; beides sieht, wer den Link öffnet): solange Sie in einer Firma Zugang haben.</li>}
        {signupOpen() && <li>Registrierung einer Firma (Firmenname, Name, E-Mail-Adresse, übliche Wochenstunden, ob auch am Wochenende gearbeitet wird, Internetadresse des Anschlusses und, bei einem Einladungslink, von wem er stammt): 7 Tage. Mit dem Code aus der E-Mail werden daraus das Firmenkonto und der Zugang der Inhaber:in.</li>}
        <li>Verfügbarkeiten: bis Sie sie entfernen, sonst 30 Tage nach dem letzten Tag, für den sie gelten. Anfragen zum Einspringen und Wünsche, eine Schicht abzugeben: 90 Tage. Termine im Vertrag: 90 Tage nach der Erledigung. Mitteilungen und Lesebestätigungen: 3 Jahre. Hinweise auf Urlaub, der verjähren kann: 7 Jahre ab Ende des Jahres, um das es geht.</li>
        <li>Lohnzettel: 7 Jahre ab Ende des Jahres, für das sie gelten. Andere bereitgestellte Dokumente: bis Ihr Betrieb sie löscht, spätestens mit der Löschung Ihrer übrigen Unterlagen.</li>
        <li>Anmeldecodes: 24 Stunden. Anmeldeprotokoll: 90 Tage. Sitzungen: 30 Tage ab der Anmeldung.</li>
        <li>Endet der Vertrag Ihres Betriebs oder lässt er seine Firma löschen: Den Tag sehen Sie vorher in der App, wenn Sie einen Zugang haben (am Tablet der Stempeluhr nicht). Danach werden alle Daten gelöscht, auch wenn die Fristen oben noch laufen; für die Aufbewahrung ist dann Ihr Betrieb selbst verantwortlich. Als Nachweis bleiben Name der Firma, Zahl der Personen und Buchungen und der Tag der Löschung 3 Jahre, dazu ein Jahr, dass die Bestätigung an die Inhaber:in ging.</li>
        <li>Änderungsprotokoll: solange die zugehörigen Daten gespeichert sind. Backups: 30 Tage (verschlüsselt, EU).</li>
      </ul>
      <h2>Ihre Rechte</h2>
      <p>
        Sie haben das Recht auf Auskunft, Berichtigung, Löschung (soweit keine Aufbewahrungspflicht besteht), Einschränkung, Datenübertragbarkeit und Widerspruch. Ihre Aufzeichnungen können Sie jederzeit selbst unter „Profil“ herunterladen (§ 26 Abs 8 AZG, Art. 15/20 DSGVO); haben Sie keinen eigenen Zugang, bekommen Sie sie von Ihrem Arbeitgeber. Beschwerden richten Sie an Ihren Arbeitgeber oder an die österreichische Datenschutzbehörde, Barichgasse 40–42, 1030 Wien, <a href="https://www.dsb.gv.at">dsb.gv.at</a>.
      </p>
      <h2>Cookies und lokale Speicherung</h2>
      <p>Fairhours verwendet ausschließlich technisch notwendige Cookies (Sitzung nach der Anmeldung; Wiedererkennen eines Geräts, auf dem Sie sich schon angemeldet haben, 1 Jahr, ohne Name oder E-Mail-Adresse, zum Schutz der Anmeldung; gewählte Sprache, 400 Tage; Verbindung eines gemeinsamen Tablets mit dem Betrieb, 400 Tage) sowie lokalen Speicher im Browser für die Offline-Funktion der Stempeluhr (Buchungen werden zwischengespeichert, bis wieder Verbindung besteht) und für eine begonnene Anmeldung oder Registrierung (Ihre Eingaben bleiben höchstens 30 Minuten im offenen Tab, damit ein Neuladen der Seite sie nicht löscht). Eine Stundenliste, die Sie auf der Seite „Stundenliste prüfen“ einfügen, wird nur in Ihrem Browser geprüft und nicht an uns übertragen. Gehen Sie von dort zur Registrierung, bleibt sie höchstens 12 Stunden in diesem Tab, bis Sie sie in Ihre Firma übernehmen oder verwerfen. Was Sie auf der Seite für Lohnbüros zum Ausprobieren eintragen, bleibt ebenfalls in Ihrem Browser; gespeichert wird es dort nur, wenn Sie auf „In diesem Browser merken“ klicken, und Sie können es dort wieder löschen. Es gibt kein Tracking, keine Werbung und keine Analyse-Cookies.</p>
      <p className="text-muted text-sm">Stand: {LAST_CHANGE}</p>
    </>
  );
}
