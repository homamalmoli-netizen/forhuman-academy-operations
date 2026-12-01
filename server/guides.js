// Anleitungen je Arbeitsbereich (als gesperrte Entwürfe) und Reinigungsmittel-Stamm (Issue #20).
// Keine erfundenen Dosierungen, Einwirkzeiten, Temperaturen oder Geräteabläufe: Diese Felder bleiben leer, bis der Betreiber
// sie aus Etikett, Sicherheitsdatenblatt bzw. Herstellerangabe einträgt und freigibt. Mitarbeiter sehen nur Freigegebenes.
import { tx, audit } from './db.js';

const S = (text, icon = 'check') => ({ text, icon });
const OPEN = S('Fotos, Videos und filialspezifische Werte folgen – Entwurf, erst nach Freigabe durch den Betreiber sichtbar.', 'warn');
export const AREA_GUIDES = [
  ['bereich-fleisch-annahme', 'Fleisch', 'shield', 'Fleisch annehmen, prüfen und lagern', ['Lieferschein, Verpackung und Haltbarkeit prüfen.', 'Temperatur nach HACCP-Plan messen und eintragen.', 'Sofort in die Kühlung: unten, abgedeckt, getrennt von verzehrfertiger Ware.', 'Bei Abweichung: nicht annehmen bzw. sperren, Foto, Leitung informieren.']],
  ['bereich-marinieren', 'Fleisch', 'prep', 'Marinieren', ['Nur nach freigegebener Rezeptur im Marinierprotokoll.', 'Rohware-Seite getrennt halten, Handschuhe und Werkzeug nach Vorgabe.', 'Charge im Protokoll eintragen, Behälter beschriften.', 'Gekühlt lagern; Verbrauchsfrist laut freigegebenem Plan.']],
  ['bereich-fritteuse', 'Küche', 'fryer', 'Fritteuse bedienen', ['Schutzkleidung nach Vorgabe.', 'Programm und Garzeit nur laut Herstelleranleitung bzw. freigegebener Anleitung.', 'Gesperrte Fritteuse nicht benutzen.', 'Fertige Ware prüfen und Timer starten.']],
  ['bereich-oel-filter', 'Geräte', 'oil', 'Öl prüfen, filtern und wechseln', ['Ölprüfung täglich eintragen (echter Messwert).', 'Filtern und Wechsel nur laut Herstelleranleitung, mit Schutzkleidung.', 'Kein Wasser an heißes Öl.', 'Wechsel mit Grund in der App erfassen.']],
  ['bereich-pommes', 'Küche', 'fryer', 'Pommes zubereiten', ['Gekühlte bzw. TK-Pommes nach Etikett lagern.', 'Menge nach Bedarf und Warmhalte-Timer.', 'Programm laut freigegebener Anleitung.', 'Abgelaufene Haltezeit: nach Vorgabe entsorgen und erfassen.']],
  ['bereich-burger-wraps', 'Küche', 'prep', 'Burger und Wraps bauen', ['Nach freigegebener Bauanleitung (Foto) bauen.', 'Allergen-Bestellungen nach Allergen-Ablauf.', 'Saubere Hände bzw. Handschuhe.', 'Sofort verpacken und weitergeben.']],
  ['bereich-verpackung', 'Ausgabe', 'box', 'Verpacken', ['Warm und kalt getrennt.', 'Bestellung mit Bon vergleichen.', 'Saubere, passende Verpackung.', 'Allergen-Bestellungen kennzeichnen.']],
  ['bereich-ausgabe', 'Ausgabe', 'store', 'Ausgabe an Gäste und Fahrer', ['Nummer bzw. Plattform prüfen.', 'Vollständigkeit prüfen.', 'Freundlich übergeben.', 'Fehler sofort melden und lösen.']],
  ['bereich-reinigung', 'Reinigung', 'spray', 'Reinigen und desinfizieren', ['Nach Reinigungsplan: grob reinigen, waschen, spülen, desinfizieren.', 'Mittel nur laut freigegebenem Reinigungsmittel-Eintrag (Dosierung, Einwirkzeit, Schutzausrüstung).', 'Nie Mittel mischen.', 'Nur Erledigtes bestätigen.']],
  ['bereich-lager', 'Lager', 'box', 'Lager ordnen (FIFO/FEFO)', ['Zuerst rein, zuerst raus bzw. zuerst ablaufend, zuerst raus.', 'Nichts auf dem Boden, Chemie getrennt.', 'Beschriften und abdecken.', 'Kühltüren sofort schließen.']],
  ['bereich-kontrolllisten', 'Lager', 'box', 'Inventur und Kontrolllisten', ['Zählen, was wirklich da ist.', 'Kein Feld leer lassen – 0 ist gültig.', 'Unter Mindestwert: wird sofort gemeldet.', 'Unklare Mengen melden statt raten.']],
  ['bereich-kuehlung', 'HACCP', 'shield', 'Kühlgeräte und Temperaturen', ['Temperaturen nach Plan messen und eintragen.', 'Grenzwerte laut HACCP-Plan.', 'Abweichung: Leitung informieren, Korrekturmaßnahme nach Plan.', 'Türen geschlossen halten, Dichtungen sauber.']],
  ['bereich-notfall', 'Sicherheit', 'warn', 'Notfall und Problem melden', ['Bei Gefahr: Menschen zuerst, Notruf 112.', 'Notfallplan der Filiale befolgen.', 'Problem in der App melden, Foto.', 'Leitung informieren.']],
];


// Handbuch-SOPs (Issue #20, Kommentar 30.11.): Entwürfe DE + AR (AR ungeprüft). Aufbau je SOP: Wann · Wer · Material ·
// Schritte · Richtig/Falsch · Qualitätskriterium · Fehlerkorrektur. Keine Rezeptur-, Chemie-, Temperatur- oder Gerätewerte –
// diese kommen nur aus freigegebenen Plänen. Quellen: BfR „Hygieneregeln in der Gemeinschaftsgastronomie“, IHK „HACCP in der Praxis“,
// DGUV Regel 110-003 / BGN. Fachliche Freigabe durch den Betreiber erforderlich.
const BFR = 'Quelle: BfR Hygieneregeln Gemeinschaftsgastronomie (bfr.bund.de)';
const IHK = 'Quelle: IHK „HACCP in der Praxis“ (ihk.de)';
const DGUV = 'Quelle: DGUV Regel 110-003 Küchenbetriebe (BGN)';
// [code, Kategorie, Icon, [Titel DE, Titel AR], [[Icon, DE, AR], …]]
export const HANDBOOK_SOPS = [
  ['hb-arbeitsplatz', 'Hygiene', 'hands', ['Verhalten am Arbeitsplatz', 'السلوك في مكان العمل'], [
    ['check', 'Wann: jede Schicht. Wer: alle.', 'متى: كل وردية. من: الجميع.'],
    ['check', 'Saubere, getrennte Arbeitskleidung; Haare bedeckt; kurze, saubere, unlackierte Nägel; kein Schmuck an Händen und Armen.', 'ملابس عمل نظيفة ومنفصلة؛ الشعر مغطى؛ أظافر قصيرة ونظيفة بدون طلاء؛ لا مجوهرات في اليدين والذراعين.'],
    ['warn', 'Nicht essen, trinken oder rauchen im Küchenbereich; Handy nicht an Lebensmittelflächen.', 'لا أكل ولا شرب ولا تدخين في المطبخ؛ الهاتف بعيدًا عن أسطح الطعام.'],
    ['check', 'Richtig: Wunde mit wasserfestem, farbigem Pflaster und Handschuh abdecken. Falsch: offene Wunde an Lebensmitteln.', 'صحيح: تغطية الجرح بلاصق ملون مقاوم للماء وقفاز. خطأ: جرح مكشوف قرب الطعام.'],
    ['warn', 'Krank (Durchfall, Erbrechen, Fieber, eitrige Wunden): nicht arbeiten, Leitung sofort informieren.', 'مريض (إسهال، قيء، حمى، جروح ملتهبة): لا تعمل وأبلغ المدير فورًا.'],
    ['book', BFR, BFR]]],
  ['hb-haendewaschen', 'Hygiene', 'hands', ['Händewaschen – wann und wie', 'غسل اليدين – متى وكيف'], [
    ['check', 'Wann: vor Arbeitsbeginn, nach Pause/WC, nach Rohgeflügel, nach Müll, nach Naseputzen, nach Reinigen.', 'متى: قبل العمل، بعد الاستراحة/الحمام، بعد الدجاج النيء، بعد القمامة، بعد تنظيف الأنف، بعد التنظيف.'],
    ['hands', 'Hände nass machen, Seife, alle Stellen einreiben (Daumen, Fingerkuppen, Zwischenräume), abspülen, mit Einmaltuch trocknen.', 'بلّل اليدين، صابون، افرك كل المناطق (الإبهام، أطراف الأصابع، ما بينها)، اشطف، جفف بمنديل للاستعمال مرة واحدة.'],
    ['warn', 'Handschuhe ersetzen das Händewaschen nicht. Handschuhe wechseln wie Hände waschen.', 'القفازات لا تغني عن غسل اليدين. بدّل القفازات كما تغسل يديك.'],
    ['check', 'Richtig: Wasserhahn mit dem Tuch schließen. Falsch: an der Schürze abtrocknen.', 'صحيح: أغلق الصنبور بالمنديل. خطأ: التجفيف بالمريلة.'],
    ['book', BFR, BFR]]],
  ['hb-kuehllagerung', 'HACCP', 'snow', ['Kühllagerung', 'التخزين المبرد'], [
    ['check', 'Wer: alle beim Einräumen; Kontrolle durch Schichtführung.', 'من: الجميع عند الترتيب؛ المراقبة من مسؤول الوردية.'],
    ['check', 'Rohgeflügel getrennt und ganz unten lagern; verzehrfertige Ware oben.', 'الدجاج النيء منفصل وفي الأسفل؛ الطعام الجاهز في الأعلى.'],
    ['check', 'Nur geschlossene, beschriftete Behälter (Inhalt, Datum, Verbrauch bis laut Plan).', 'فقط حاويات مغلقة وعليها ملصق (المحتوى، التاريخ، الاستهلاك حتى حسب الخطة).'],
    ['check', 'FEFO: was zuerst abläuft, zuerst verwenden. Nichts auf dem Boden.', 'ما تنتهي صلاحيته أولًا يُستخدم أولًا. لا شيء على الأرض.'],
    ['warn', 'Temperaturen und Grenzwerte nur laut HACCP-Plan. Abweichung: Ware sperren, Leitung informieren.', 'درجات الحرارة والحدود حسب خطة HACCP فقط. عند الانحراف: احجز البضاعة وأبلغ المدير.'],
    ['book', IHK, IHK]]],
  ['hb-wareneingang', 'HACCP', 'box', ['Wareneingang', 'استلام البضاعة'], [
    ['check', 'Wann: bei jeder Lieferung. Wer: eingewiesene Person, Kontrolle durch Schichtführung.', 'متى: مع كل توريد. من: شخص مدرّب، والمراقبة من مسؤول الوردية.'],
    ['check', 'Menge mit Lieferschein vergleichen; Verpackung unbeschädigt; Verbrauchsfrist prüfen.', 'قارن الكمية بإيصال التسليم؛ التغليف سليم؛ افحص تاريخ الاستهلاك.'],
    ['thermo', 'Temperatur produktspezifisch messen – Werte nur laut HACCP-Plan bzw. Hersteller.', 'قِس الحرارة حسب المنتج – القيم فقط حسب خطة HACCP أو الشركة المصنعة.'],
    ['warn', 'Abweichung: Foto, Ware sperren („Ware sperren“ in der App), Leitung informieren, nicht einräumen.', 'عند الانحراف: صورة، احجز البضاعة (في التطبيق)، أبلغ المدير، لا تخزّنها.'],
    ['check', 'Kühlware sofort einräumen; Lieferschein in der App erfassen.', 'خزّن المبرد فورًا؛ سجّل الإيصال في التطبيق.'],
    ['book', IHK, IHK]]],
  ['hb-ausgabequalitaet', 'Qualität', 'star', ['Ausgabequalität', 'جودة التقديم'], [
    ['check', 'Chicken, Pommes, Burger, Wrap, Saucen, Getränke, Verpackung: nur wie im freigegebenen Sollbild.', 'الدجاج، البطاطا، البرغر، الراب، الصلصات، المشروبات، التغليف: فقط كما في الصورة المرجعية المعتمدة.'],
    ['warn', 'Kerntemperatur und Warmhaltezeit nur aus freigegebenen Werten. Farbe ist kein Garbeweis.', 'حرارة القلب ومدة التسخين فقط من القيم المعتمدة. اللون ليس دليلًا على النضج.'],
    ['check', 'Richtig: abgelaufene Haltezeit → entsorgen und erfassen. Falsch: „noch schnell“ verkaufen.', 'صحيح: انتهاء مدة الحفظ → تخلص وسجّل. خطأ: البيع „بسرعة“.'],
    ['check', 'Abweichung: korrigieren, in „Produktqualität“ mit Foto erfassen.', 'عند الانحراف: صحّح وسجّل في „جودة المنتج“ مع صورة.'],
    ['book', IHK, IHK]]],
  ['hb-leerlauf', 'Organisation', 'list', ['Wenig los: Aufgaben für Küche und Fahrer', 'وقت الهدوء: مهام للمطبخ والسائقين'], [
    ['check', 'Küche: Station auffüllen, Flächen reinigen, Vorbereitung nach Plan, Lager ordnen (FEFO).', 'المطبخ: املأ المحطة، نظّف الأسطح، التحضير حسب الخطة، رتّب المخزن.'],
    ['car', 'Fahrer: Thermotaschen reinigen, Fahrzeug innen sauber, Verpackung auffüllen – nur im eigenen Bereich.', 'السائق: نظّف الحقائب الحرارية، داخل المركبة نظيف، املأ التغليف – فقط في مجالك.'],
    ['warn', 'Keine Arbeiten an Geräten ohne Freigabe; keine Chemie ohne Einweisung.', 'لا عمل على الأجهزة بدون إذن؛ لا مواد كيميائية بدون تدريب.'],
    ['book', 'Betriebsinterne Vorgabe (vom Betreiber freizugeben)', 'تعليمات داخلية (تحتاج اعتماد المشغّل)']]],
  ['hb-stoerfaelle', 'Sicherheit', 'warn', ['Störfälle', 'الأعطال والحوادث'], [
    ['snow', 'Kühlung zu warm/defekt: Tür zu, Ware prüfen und ggf. sperren, „Gerät defekt“ melden.', 'التبريد دافئ/معطل: أغلق الباب، افحص البضاعة واحجزها إن لزم، أبلغ „جهاز معطل“.'],
    ['power', 'Stromausfall: Geräte sicher aus, Kühlgeräte geschlossen halten, Leitung informieren.', 'انقطاع الكهرباء: أطفئ الأجهزة بأمان، أبقِ الثلاجات مغلقة، أبلغ المدير.'],
    ['fryer', 'Fettbrand: nie Wasser! Energie aus (wenn gefahrlos), Fettbrandlöscher Klasse F, Notruf 112.', 'حريق الزيت: لا ماء أبدًا! اقطع الطاقة إن أمكن، طفاية الفئة F، اتصل بـ112.'],
    ['warn', 'Glasbruch: Bereich sperren, offene Lebensmittel in der Nähe entsorgen, sicher aufnehmen, melden.', 'كسر الزجاج: أغلق المنطقة، تخلص من الطعام المكشوف القريب، اجمع بأمان، أبلغ.'],
    ['bug', 'Schädlinge: nichts anfassen, Foto, Leitung/Fachfirma informieren.', 'الآفات: لا تلمس، صورة، أبلغ المدير/الشركة المختصة.'],
    ['shield', 'Verletzung: Erste Hilfe, ggf. 112, dokumentieren. Allergie-Vorfall: 112, Leitung.', 'إصابة: إسعافات أولية، 112 عند الحاجة، توثيق. حادث حساسية: 112، المدير.'],
    ['book', DGUV, DGUV]]],
  ['hb-uebergabe', 'Organisation', 'history', ['Schichtübergabe und Schließkontrolle', 'تسليم الوردية وفحص الإغلاق'], [
    ['check', 'Übergabe: offene Aufgaben, Störungen, gesperrte Ware, Bestand knapp – mündlich und in der App.', 'التسليم: المهام المفتوحة، الأعطال، البضاعة المحجوزة، المخزون القليل – شفهيًا وفي التطبيق.'],
    ['lock', 'Schließen: Geräte aus nach Anleitung, Kühlung zu, Müll raus, Türen/Fenster zu, Kasse nach Vorgabe.', 'الإغلاق: أطفئ الأجهزة حسب الدليل، الثلاجات مغلقة، القمامة خارجًا، الأبواب والنوافذ مغلقة.'],
    ['check', 'Schichtführung prüft Fotos und gibt die Schicht in der App frei.', 'مسؤول الوردية يراجع الصور ويعتمد الوردية في التطبيق.'],
    ['book', 'Betriebsinterne Vorgabe (vom Betreiber freizugeben)', 'تعليمات داخلية (تحتاج اعتماد المشغّل)']]],
  ['hb-reklamation', 'Service', 'user', ['Reklamation', 'شكوى الزبون'], [
    ['check', 'Ruhig zuhören, entschuldigen, Problem verstehen.', 'استمع بهدوء، اعتذر، افهم المشكلة.'],
    ['check', 'Lösung nach Vorgabe der Leitung (z. B. neu zubereiten).', 'الحل حسب تعليمات المدير (مثلًا إعادة التحضير).'],
    ['warn', 'Gesundheitliche Beschwerde oder Allergie: sofort Leitung; Rest des Produkts nach Vorgabe aufbewahren.', 'شكوى صحية أو حساسية: المدير فورًا؛ احتفظ بباقي المنتج حسب التعليمات.'],
    ['check', 'In der App als Störung bzw. Warenverlust „Reklamation“ erfassen.', 'سجّل في التطبيق كعطل أو هدر „شكوى“.'],
    ['book', 'Betriebsinterne Vorgabe (vom Betreiber freizugeben)', 'تعليمات داخلية (تحتاج اعتماد المشغّل)']]],
  ['hb-rueckruf', 'HACCP', 'shield', ['Rückruf und Chargen', 'الاستدعاء والدفعات'], [
    ['check', 'Rückverfolgbarkeit: Lieferscheine und Chargen (Marinade) dokumentieren.', 'التتبع: وثّق إيصالات التسليم والدفعات (التتبيلة).'],
    ['warn', 'Rückruf gemeldet: betroffene Ware sofort sperren, nicht verwenden, Leitung informieren.', 'عند الإبلاغ عن استدعاء: احجز البضاعة فورًا، لا تستخدمها، أبلغ المدير.'],
    ['check', 'Leitung klärt Rückgabe/Entsorgung mit Lieferant und dokumentiert.', 'المدير ينسق الإرجاع/التخلص مع المورد ويوثّق.'],
    ['book', IHK, IHK]]],
  ['hb-tagesabnahme', 'Leitung', 'star', ['Manager-Tagesabnahme', 'اعتماد المدير اليومي'], [
    ['check', 'Täglich: Aufgaben und Fotos prüfen, ablehnen mit Nacharbeit oder freigeben.', 'يوميًا: راجع المهام والصور، ارفض مع إعادة عمل أو اعتمد.'],
    ['check', 'Kontrolllisten, Temperaturen, gesperrte Ware, Störungen, Warenverlust und Nachbestellung prüfen.', 'راجع قوائم المراقبة والحرارة والبضاعة المحجوزة والأعطال والهدر والطلبات.'],
    ['check', 'Schicht freigeben; Tagesbericht prüfen und bei Fehlern korrigieren (neue Version mit Grund).', 'اعتمد الوردية؛ راجع التقرير اليومي وصححه عند الخطأ (نسخة جديدة مع السبب).'],
    ['book', 'Betriebsinterne Vorgabe (vom Betreiber freizugeben)', 'تعليمات داخلية (تحتاج اعتماد المشغّل)']]],
];

// Reinigungsmittel aus den Betreiberangaben – alle fachlichen Felder offen.
export const CLEANING_PRODUCTS = [
  ['aro Vollglanz Bodenreiniger 5 L', 'METRO (Eigenmarke aro)'], ['METRO PROFESSIONAL Fettlöser 750 ml', 'METRO'],
  ['METRO PROFESSIONAL Fettlöser Konzentrat 5 L', 'METRO'], ['METRO PROFESSIONAL Handspülmittel 5 L', 'METRO'],
  ['Dr. Becher Fritteusen-Reiniger Tabs', 'Dr. Becher'], ['Edelstahlreiniger METRO', 'METRO'], ['Glasreiniger', null], ['Desinfektionsmittel', null],
];

export function seedGuides(db) {
  tx(db, () => {
    const insS = db.prepare("INSERT OR IGNORE INTO sops (code, category, icon, safety_review) VALUES (?,?,?,'pending')");
    for (const [code, cat, icon, title, steps] of AREA_GUIDES) {
      insS.run(code, cat, icon);
      const sid = db.prepare('SELECT id FROM sops WHERE code = ?').get(code).id;
      if (db.prepare('SELECT 1 FROM sop_versions WHERE sop_id = ?').get(sid)) continue;
      const content = { de: { title, steps: [...steps.map((t) => S(t)), OPEN] } };
      db.prepare("INSERT INTO sop_versions (sop_id, version_no, status, content, reviewed_langs) VALUES (?, 1, 'draft', ?, 'de')").run(sid, JSON.stringify(content));
    }
    for (const [code, cat, icon, [tde, tar], steps] of HANDBOOK_SOPS) {
      insS.run(code, cat, icon);
      const sid = db.prepare('SELECT id FROM sops WHERE code = ?').get(code).id;
      if (db.prepare('SELECT 1 FROM sop_versions WHERE sop_id = ?').get(sid)) continue;
      const content = { de: { title: tde, steps: steps.map(([i, d]) => ({ icon: i, text: d })) }, ar: { title: tar, steps: steps.map(([i, , a]) => ({ icon: i, text: a })) } };
      db.prepare("INSERT INTO sop_versions (sop_id, version_no, status, content, reviewed_langs) VALUES (?, 1, 'draft', ?, 'de')").run(sid, JSON.stringify(content));
    }
    const insP = db.prepare('INSERT INTO cleaning_products (name, manufacturer) SELECT ?, ? WHERE NOT EXISTS (SELECT 1 FROM cleaning_products WHERE name = ?)');
    for (const [n, m] of CLEANING_PRODUCTS) insP.run(n, m, n);
  });
}

const FIELDS = ['name', 'manufacturer', 'product_url', 'article_no', 'application', 'dosage', 'contact_time', 'ppe', 'material_notes', 'sds_url', 'sop_code'];
const REQUIRED_FOR_APPROVAL = ['application', 'dosage', 'contact_time', 'ppe'];

export function registerGuides({ route, db, needUser, needBranch, needAdmin, HttpError, bad, notFound }) {
  route('GET', '/api/cleaning-products', (ctx) => {
    const u = needUser(ctx);
    if (u.is_admin) return db.prepare('SELECT * FROM cleaning_products ORDER BY status, name').all();
    needBranch(ctx, ctx.query.get('branch'));
    return db.prepare("SELECT * FROM cleaning_products WHERE status = 'approved' ORDER BY name").all();
  });

  route('POST', '/api/cleaning-products', (ctx) => {
    const a = needAdmin(ctx);
    const name = String(ctx.body.name || '').trim().slice(0, 120);
    if (!name) throw bad('name');
    const id = Number(db.prepare('INSERT INTO cleaning_products (name, manufacturer) VALUES (?,?)').run(name, String(ctx.body.manufacturer || '').trim().slice(0, 80) || null).lastInsertRowid);
    audit(db, { actor: a.id, action: 'cleaning_product_new', entity: 'cleaning_product', id });
    return { id };
  });

  // Jede Änderung setzt den Eintrag zurück auf Entwurf – Freigabe erneut nötig
  route('PUT', '/api/cleaning-products/:id', (ctx) => {
    const a = needAdmin(ctx);
    const p = db.prepare('SELECT * FROM cleaning_products WHERE id = ?').get(Number(ctx.params.id)); if (!p) throw notFound();
    const v = {};
    for (const f of FIELDS) v[f] = ctx.body[f] === undefined ? p[f] : (String(ctx.body[f]).trim().slice(0, f === 'application' || f === 'material_notes' ? 600 : 200) || null);
    for (const f of ['product_url', 'sds_url']) if (v[f] && !/^https:\/\/\S+$/.test(v[f])) throw bad(f, 'Nur https-Links');
    if (!v.name) throw bad('name');
    let img = p.image_media_id;
    if (ctx.body.image_media_id !== undefined) {
      img = ctx.body.image_media_id === null || ctx.body.image_media_id === '' ? null : Number(ctx.body.image_media_id);
      if (img && !db.prepare("SELECT 1 FROM media WHERE id = ? AND purpose = 'sop' AND purged_at IS NULL").get(img)) throw bad('media', 'Produktfoto ungültig');
      db.prepare('UPDATE cleaning_products SET image_media_id = ? WHERE id = ?').run(img, p.id);
    }
    db.prepare(`UPDATE cleaning_products SET ${FIELDS.map((f) => `${f} = ?`).join(', ')}, status = 'draft', approved_by = NULL, approved_at = NULL WHERE id = ?`).run(...FIELDS.map((f) => v[f]), p.id);
    audit(db, { actor: a.id, action: 'cleaning_product_edit', entity: 'cleaning_product', id: p.id });
    return { ok: true };
  });

  route('POST', '/api/cleaning-products/:id/approve', (ctx) => {
    const a = needAdmin(ctx);
    const p = db.prepare('SELECT * FROM cleaning_products WHERE id = ?').get(Number(ctx.params.id)); if (!p) throw notFound();
    const missing = REQUIRED_FOR_APPROVAL.filter((f) => !p[f]);
    if (!p.sds_url) missing.push('sds_url');
    if (missing.length) throw new HttpError(409, 'incomplete', `Für die Freigabe fehlen: ${missing.join(', ')} (aus Etikett bzw. Sicherheitsdatenblatt)`);
    db.prepare("UPDATE cleaning_products SET status = 'approved', approved_by = ?, approved_at = ? WHERE id = ?").run(a.id, new Date().toISOString(), p.id);
    audit(db, { actor: a.id, action: 'cleaning_product_approve', entity: 'cleaning_product', id: p.id });
    return { ok: true };
  });
}
