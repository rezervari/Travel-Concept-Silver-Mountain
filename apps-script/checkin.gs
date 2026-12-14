/**
 * A13 Travel Concept — evidența rezervărilor pentru check-in (Google Apps Script), Faza 1.
 *
 * Rulează automat din 10 în 10 minute (declanșatorul îl creează checkinInstall) și ține la zi foaia „Rezervări”:
 *   1. Booking: citește din Gmail e-mailurile „Booking.com - Rezervare nouă! / Rezervare anulată!
 *      (nr. rezervare, ziua, data sosirii)”. E-mailul nu conține data plecării, numele sau contactul oaspetelui,
 *      așa că data plecării se ia din calendarul iCal Booking (evenimentul care începe în ziua sosirii).
 *      Firele citite primesc eticheta „A13-procesat” în Gmail.
 *   2. Site: solicitările din foaia „Solicitări” marcate în coloana Status cu „Confirmată” sau „Anulată”.
 *   3. Airbnb: e-mailurile „Rezervare confirmată: <nume> sosește pe …” / „Anulată: rezervarea HM… din perioada …”
 *      (de la automated@airbnb.com), verificate cu calendarul iCal Airbnb (evenimentele „Reserved” au codul HM…).
 *   4. Rezervările anulate se mută în foaia „Anulate”. Tot ce face scriptul se notează în foaia „Jurnal”.
 *
 * Faza 1 NU trimite mesaje oaspeților și nu atinge yala: coloanele „Fișă…” / „Cod…” rămân goale.
 * Linkul iCal Booking e secret și NU stă în cod: Project Settings → Script Properties → ICS_BOOKING.
 * Rulează în același proiect cu rezervari.gs (același Sheet). Toate numele globale de aici încep cu CI_ / ci,
 * ca să nu se suprapună cu cele din rezervari.gs. Proiectul folosește motorul vechi Apps Script (Rhino):
 * codul rămâne ES5 (var, function; fără =>, let/const sau șabloane de text). Instalare: vezi apps-script/README.md.
 */

var CI_TZ = "Europe/Bucharest";
var CI_SHEET = "Rezervări";
var CI_SHEET_CANCELLED = "Anulate";
var CI_SHEET_LOG = "Jurnal";
var CI_REQUESTS_SHEET = "Solicitări";       // foaia scrisă de rezervari.gs (SHEET_NAME)
var CI_HEADERS = ["Nr. rezervare", "Sursă", "Check-in", "Check-out", "Nopți", "Nume", "Telefon", "E-mail", "E-mail Booking",
                  "E-mail Airbnb", "Oaspeți", "Limba", "Stare", "Fișă primită", "Link fișă trimis", "Cod pe yală", "Cod trimis",
                  "Cod șters", "Note", "Link", "Actualizat", "Alerte"];
// Adresa Booking a oaspetelui (…@guest.booking.com): o pune Mircea (în foaie, din panou sau lipită în chatul Telegram).
// Booking o redirecționează spre e-mailul real al oaspetelui și o arată în conversația din Extranet. Pe ea pleacă doar
// TEXT simplu, cu linkurile aprobate în Extranet (Setări de securitate: exact CI_FORM_PUBLIC și CI_GUIDE_URL).
var CI_BOOKING_EMAIL = "E-mail Booking";
var CI_BOOKING_EMAIL_RE = /^[a-z0-9._%+\-]+@guest\.booking\.com$/;
var CI_ALIAS_REMIND_DAYS = 2;   // cu 2 zile înainte de sosire, de la 09:00: amintire dacă lipsește adresa Booking
var CI_ALIAS_REMIND_HOUR = 9;
var CI_CANCELLED_HEADERS = CI_HEADERS.concat(["Anulată la"]);
var CI_LOG_HEADERS = ["Data", "Eveniment", "Nr. rezervare", "Detalii"];
var CI_TEXT_COLS = ["Nr. rezervare", "Check-in", "Check-out", "Telefon", "Cod pe yală"]; // scrise ca text, fără conversii
var CI_GMAIL_LABEL = "A13-procesat";
var CI_BOOKING_QUERY = 'from:noreply@booking.com subject:"Booking.com - Rezervare" -label:' + CI_GMAIL_LABEL;
var CI_BOOKING_HOTEL_ID = "4435793";
var CI_ICS_PROPERTY = "ICS_BOOKING";
var CI_PROCESSED_PROPERTY = "CI_PROCESSED_MESSAGES"; // ID-urile e-mailurilor Booking deja citite
var CI_PROCESSED_MAX = 300;
var CI_LOG_MAX_ROWS = 1000;
var CI_REQUEST_STATUSES = ["Nouă", "De verificat", "Fără e-mail (cotă)", "Așteaptă plata", "Confirmată", "Anulată"];
var CI_LUNI = ["ianuarie", "februarie", "martie", "aprilie", "mai", "iunie", "iulie", "august",
               "septembrie", "octombrie", "noiembrie", "decembrie"];

// Airbnb (e-mailurile vin de la automated@airbnb.com, în română). Căutarea Gmail cu diacritice („confirmată”) nu găsește
// nimic, de aceea subiectul se caută după cuvintele fără diacritice; tipul se recunoaște după antetul X-Template.
var CI_AIRBNB_QUERY = 'from:automated@airbnb.com subject:(rezervare OR rezervarea OR reservation) -label:' + CI_GMAIL_LABEL;
var CI_AIRBNB_CODE_RE = /\b(HM[A-Z0-9]{8})\b/;
var CI_AIRBNB_HOST = "https://www.airbnb.com.ro";
var CI_LUNI_SCURT = { ian: 1, jan: 1, feb: 2, mar: 3, apr: 4, mai: 5, may: 5, iun: 6, jun: 6, iul: 7, jul: 7, aug: 8,
                      sep: 9, oct: 10, noi: 11, nov: 11, dec: 12 };
// Adresa de răspuns Airbnb a oaspetelui (…@reply.airbnb.com, coloana „E-mail Airbnb”): o ia scriptul din e-mailurile cu
// mesajele oaspetelui (express@airbnb.com, „Ref: Rezervare la … pentru …”, antetul Reply-To; potrivite cu rezervarea după
// linkul conversației hosting/thread/<id>). Un e-mail TEXT trimis pe ea de pe Gmail-ul contului Airbnb apare în
// conversația Airbnb. Adresa există abia după primul mesaj al oaspetelui; până atunci rămân mesajele programate din
// Airbnb și textele de lipit. Pe ea pleacă doar text fără numere de telefon (Airbnb le ascunde în mesaje).
var CI_AIRBNB_EMAIL = "E-mail Airbnb";
var CI_AIRBNB_REPLY_RE = /^[a-z0-9][a-z0-9-]{15,63}@reply\.airbnb\.com$/;
var CI_AIRBNB_MSG_QUERY = "from:express@airbnb.com newer_than:45d";
var CI_AIRBNB_FIRST_PROPERTY = "CI_AIRBNB_REPLY_CHECKED";   // după primul mesaj trimis automat (te rog să verifici o dată)
var CI_AIRBNB_SEND_PROPERTY = "CI_AIRBNB_REPLY_SEND";       // "0" = nu trimit nimic pe adresa Airbnb (rămân textele de lipit)

// Faza 2 — sosirea: fișa de cazare, codul de pe yală (prin ttlock.gs), e-mailurile.
var CI_FORM_EMBED = "https://fisacazare.ro/app/embed?id=xnyDvg&sid=0&p=1&t=1&js=1"; // fișa, se poate precompleta
var CI_FORM_PUBLIC = "https://fisacazare.ro/forms/a13-travel-concept-silver-mountain-XM.qQg";
var CI_GUIDE_URL = "https://staybook.ro/ghid/apartament-a13-travel-concept-silver-mountain-poiana-brasov-msnge";
var CI_MAPS_URL = "https://www.google.com/maps/dir/?api=1&destination=45.60318,25.54231&destination_place_id=ChIJF2VRokJFs0ARyQl2NfVA3hw";
var CI_ADDRESS = "Strada Doinașului 9, Bloc A, Ap. A13, Poiana Brașov";
var CI_FORM_QUERY = 'from:no-reply@fisacazare.ro subject:"Fisa Cazare" newer_than:14d';
var CI_FORMS_PROCESSED_PROPERTY = "CI_PROCESSED_FORMS";  // ID-urile e-mailurilor fisacazare deja citite
var CI_TEST_MODE_PROPERTY = "CHECKIN_TEST_MODE";       // "0" = mesajele pleacă la oaspeți; altfel doar la proprietar
var CI_FORM_SEND_HOUR = 10;   // linkul spre fișă: cu o zi înainte de sosire, de la 10:00 (sau imediat, dacă e mai târziu)
var CI_CHECKIN_HOUR = 16;     // codul e valabil din ziua sosirii, de la 16:00 ...
var CI_CHECKOUT_HOUR = 11;    // ... până în ziua plecării, la 11:00 (altă oră a rezervării: în „Note”, vezi ciOut)
var CI_DELETE_HOUR = 12;      // în ziua plecării, de la 12:00 (sau la o oră după check-out, dacă e mai târziu), codul se șterge
var CI_REMIND_HOUR = 13;      // în ziua sosirii, de la 13:00: reminder pentru fișă (oaspete sau text de lipit în chat Booking)
                              // dacă fișa tot lipsește, codul de rezervă se pune la CI_CHECKIN_HOUR = 16:00

// Starea yalei (ciLockHealth): o alertă pe incident, apoi un mesaj când trece.
var CI_LOCK_HEALTH_PROPERTY = "CI_LOCK_HEALTH"; // incidentele în curs: gateway / ttlock / battery → { since, alerted, … }
var CI_GATEWAY_GRACE_MIN = 10;  // gateway offline la două citiri la rând (citirile sunt la 15 min) → alertă
var CI_TTLOCK_GRACE_MIN = 120;  // TTLock nu răspunde de 2 ore → alertă (scurtele căderi ale serverului nu)
var CI_BATTERY_LOW = 30;        // % — alertă o dată; încă o dată sub CI_BATTERY_CRITICAL
var CI_BATTERY_CRITICAL = 15;
var CI_BATTERY_OK = 50;         // peste atât (baterii schimbate) incidentul se închide

// Valorile coloanei „Stare” (o completează scriptul).
var CI_STATE_OK = "Confirmată";
var CI_STATE_NO_CHECKOUT = "Fără dată de plecare (aștept calendarul Booking)";
var CI_STATE_MISSING_ICAL = "De verificat: nu mai apare în calendarul Booking";
var CI_STATE_MISSING_AIRBNB = "De verificat: nu mai apare în calendarul Airbnb";
var CI_STATE_NO_CHECKOUT_AIRBNB = "Fără dată de plecare (aștept calendarul Airbnb)";
var CI_STATE_CHECK = "De verificat";
var CI_STATE_CANCELLED = "Anulată";

/* ============================== PUNCTE DE INTRARE ============================== */

// Rulată de declanșator din 10 în 10 minute (se poate rula și manual din editor: ▶ Run).
function checkinSync() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) { console.log("O altă rulare e în curs — o sar pe aceasta."); return; }
  try {
    var ctx = ciOpen();
    ciProcessBookingEmails(ctx);
    try { ciProcessAirbnbEmails(ctx); } catch (e) { ciStepError(ctx, "e-mailuri Airbnb", String(e && e.message || e).slice(0, 300)); }
    ciSyncSiteRequests(ctx);
    try { ciCheckAirbnbCalendar(ctx); } catch (e) { ciStepError(ctx, "calendar Airbnb", String(e && e.message || e).slice(0, 300)); }
    try { ciProcessAirbnbMessages(ctx); } catch (e) { ciStepError(ctx, "mesaje Airbnb", String(e && e.message || e).slice(0, 300)); }
    if (typeof calSync === "function") {   // calendar.gs: blocările temporare „Așteaptă plata” + suprapuneri
      try { calSync(ctx); } catch (e) { ciStepError(ctx, "calendar", String(e && e.message || e).slice(0, 300)); }
    }
    ciCheckBookingCalendar(ctx);
    ciArrivals(ctx);
    try { ciLockHealth(ctx); } catch (e) { ciStepError(ctx, "yală", String(e && e.message || e).slice(0, 300)); }
    if (typeof salSync === "function") {   // salus.gs: 23 °C de la 07:00 în ziua sosirii, 21 °C după plecare, geamuri uitate
      try { salSync(ctx); } catch (e) { ciStepError(ctx, "termostate", String(e && e.message || e).slice(0, 300)); }
    }
    if (typeof finMonthly === "function") {   // fin-telegram.gs: facturile lunare (rândurile galbene) + lista celor lipsă pe 5
      try { finMonthly(); } catch (e) { ciStepError(ctx, "cheltuieli", String(e && e.message || e).slice(0, 300)); }
    }
    if (typeof finSyncStays === "function") {   // finante.gs: sejururile intră în „A13 – Sejururi și cheltuieli” în ziua sosirii
      try { finSyncStays(ctx); } catch (e) { ciStepError(ctx, "evidență sejururi", String(e && e.message || e).slice(0, 300)); }
    }
    if (typeof socSync === "function") {   // postari.gs: amintirile pentru TikTok, Programat → Publicat, nopțile promise
      try { socSync(ctx); } catch (e) { ciStepError(ctx, "postări", String(e && e.message || e).slice(0, 300)); }
    }
    ciSave(ctx);
    try { ciTransientDone(ctx); } catch (e) { console.log("Erori de moment: " + (e && e.message || e)); }
    PropertiesService.getScriptProperties().setProperty("CI_LAST_RUN", String(ctx.now));   // pentru panou.gs
    console.log("Rezervări: " + ctx.active.rows.length + ", anulate: " + ctx.cancelled.rows.length +
                ", evenimente noi: " + ctx.events.length);
  } finally {
    lock.releaseLock();
  }
}

// O singură dată: creează foile, lista din coloana Status a solicitărilor, eticheta Gmail și declanșatorul
// de 10 minute (cel vechi, dacă există, se înlocuiește), apoi face prima sincronizare.
function checkinInstall() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  ciEnsureSheet(ss, CI_SHEET, CI_HEADERS);
  ciEnsureSheet(ss, CI_SHEET_CANCELLED, CI_CANCELLED_HEADERS);
  ciEnsureSheet(ss, CI_SHEET_LOG, CI_LOG_HEADERS);
  ciSetStatusDropdown(ss);
  if (!GmailApp.getUserLabelByName(CI_GMAIL_LABEL)) GmailApp.createLabel(CI_GMAIL_LABEL);
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "checkinSync") ScriptApp.deleteTrigger(t);
  });
  ScriptApp.newTrigger("checkinSync").timeBased().everyMinutes(10).create();
  if (!PropertiesService.getScriptProperties().getProperty(CI_ICS_PROPERTY)) {
    console.warn("Lipsește " + CI_ICS_PROPERTY + " în Script Properties: datele de plecare Booking nu se pot completa.");
  }
  checkinSync();
}

// Oprește sincronizarea automată (foile rămân neatinse).
function checkinUninstall() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === "checkinSync") ScriptApp.deleteTrigger(t);
  });
}

// Diagnostic, rulat manual din editor: ce vede scriptul în calendarul iCal Booking (doar datele, fără link).
function checkinVerificaCalendar() {
  var url = PropertiesService.getScriptProperties().getProperty(CI_ICS_PROPERTY);
  if (!url) { console.warn("Lipsește " + CI_ICS_PROPERTY + " în Script Properties."); return; }
  var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
  var text = res.getContentText();
  var events = ciParseIcs(text);
  console.log("HTTP " + res.getResponseCode() + ", " + text.length + " caractere, " + events.length + " evenimente: " +
              events.map(function (e) { return e.start + " → " + e.end; }).join(", "));
  if (!events.length) console.log("Începutul răspunsului: " + text.slice(0, 300));
}

// Test real (cu datele proprietarului): o rezervare de test cu sosirea azi și plecarea mâine, pe e-mailul tău.
// Primești linkul spre fișă; după ce o completezi, scriptul pune codul pe yală (azi 16:00 – mâine 11:00) și ți-l
// trimite. La final: checkinStergeTest (șterge codul de pe yală și rândul de test).
function checkinTestRezervare() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error("O altă rulare e în curs; încearcă peste un minut.");
  try {
    var ctx = ciOpen();
    var nr = "TEST-" + ctx.today.replace(/-/g, "");
    if (!ciFind(ctx.active, nr)) {
      var row = ciNewRow();
      row["Nr. rezervare"] = nr;
      row["Sursă"] = "Test";
      row["Check-in"] = ctx.today;
      row["Check-out"] = ciAddDays(ctx.today, 1);
      row["Nopți"] = 1;
      row["E-mail"] = Session.getEffectiveUser().getEmail();
      row["Stare"] = CI_STATE_OK;
      row["Note"] = "Rezervare de test: se șterge cu checkinStergeTest";
      ciTouch(row);
      ctx.active.rows.push(row);
      ciLog(ctx, "Rezervare de test", nr, row["Check-in"] + " → " + row["Check-out"]);
    }
    ciSave(ctx);
  } finally {
    lock.releaseLock();
  }
  checkinSync();
}

// Încheie testul: șterge de pe yală codul rezervărilor de test și scoate rândurile lor din „Rezervări”.
function checkinStergeTest() {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error("O altă rulare e în curs; încearcă peste un minut.");
  try {
    var ctx = ciOpen();
    ctx.active.rows.filter(function (r) { return r["Sursă"] === "Test"; }).forEach(function (r) {
      ciDeleteCodeNow(ctx, r, "test încheiat");
      if (ciCodeId(r) && !r["Cod șters"]) return;   // codul n-a putut fi șters: rândul rămâne, ca să reîncerc
      ciRemove(ctx.active, r);
      ciLog(ctx, "Rezervare de test ștearsă", r["Nr. rezervare"], "");
    });
    ciSave(ctx);
  } finally {
    lock.releaseLock();
  }
}

// Îți trimite câte un exemplu din e-mailurile pentru oaspeți (fișa + codul), cu un oaspete fictiv, ca să le vezi pe telefon.
function checkinTrimiteExemple() {
  var today = Utilities.formatDate(new Date(), CI_TZ, "yyyy-MM-dd");
  var r = { "Nr. rezervare": "EXEMPLU", "Sursă": "Test", "Nume": "Andrei Popescu",
            "Check-in": ciAddDays(today, 1), "Check-out": ciAddDays(today, 4) };
  var owner = Session.getEffectiveUser().getEmail(), range = rangeShort(r["Check-in"], r["Check-out"]);
  MailApp.sendEmail(owner, "[EXEMPLU] Completează fișa de cazare · sosire " + range, ciFormText(r),
                    { name: BRAND, htmlBody: ciFormHtml(r) });
  MailApp.sendEmail(owner, "[EXEMPLU] Codul de acces · " + BRAND + " · " + range, ciCodeText(r, "123456"),
                    { name: BRAND, htmlBody: ciCodeHtml(r, "123456") });
}

/* ============================== BOOKING: E-MAILURI ============================== */

function ciProcessBookingEmails(ctx) {
  var threads = GmailApp.search(CI_BOOKING_QUERY, 0, 100);
  var messages = [];
  threads.forEach(function (t) {
    t.getMessages().forEach(function (m) {
      if (ctx.processed.indexOf(m.getId()) < 0) messages.push(m);
    });
  });
  // În ordinea sosirii: o rezervare nouă se citește înaintea anulării ei.
  messages.sort(function (a, b) { return a.getDate() - b.getDate(); });
  messages.forEach(function (m) {
    ciHandleBookingMessage(ctx, m);
    ctx.processedNew.push(m.getId());
  });
  ctx.threadsToLabel = ctx.threadsToLabel.concat(threads);
}

function ciHandleBookingMessage(ctx, m) {
  var subject = String(m.getSubject() || "");
  if (subject.normalize) subject = subject.normalize("NFC"); // lipsește în motorul vechi (Rhino) al proiectului
  var info = ciParseBookingSubject(subject);
  if (!info) {
    // Alt tip de e-mail Booking despre o rezervare (de ex. o modificare): rezervarea e marcată de verificat.
    var nr = (subject.match(/\((\d{6,})\s*,/) || [])[1] || "";
    var row = nr && ciFind(ctx.active, nr);
    if (row) {
      row["Stare"] = CI_STATE_CHECK;
      ciAddNote(row, "E-mail Booking: " + subject);
      ciTouch(row);
    }
    ciLog(ctx, "E-mail Booking necunoscut", nr, subject);
    return;
  }
  var body = String(m.getPlainBody() || "");
  if (info.type === "new") ciBookingNew(ctx, info, body);
  else ciBookingCancelled(ctx, info, body, m.getDate());
}

// „Booking.com - Rezervare nouă! (6131205469, miercuri, 28 octombrie 2026)” → {type, nr, checkin: "2026-10-28"}
function ciParseBookingSubject(subject) {
  var m = subject.match(/Rezervare\s+(nou|anulat)\S*\s*\(\s*(\d+)\s*,\s*[^,()]*,\s*(\d{1,2})\s+(\S+)\s+(\d{4})\s*\)/i);
  if (!m) return null;
  var month = CI_LUNI.indexOf(m[4].toLowerCase());
  if (month < 0) return null;
  return {
    type: m[1].toLowerCase() === "nou" ? "new" : "cancelled",
    nr: m[2],
    checkin: m[5] + "-" + ciPad(month + 1) + "-" + ciPad(m[3])
  };
}

function ciBookingNew(ctx, info, body) {
  if (ciFind(ctx.active, info.nr) || ciFind(ctx.cancelled, info.nr)) return;
  if (info.checkin < ctx.today) {
    ciLog(ctx, "Ignorată (sosire trecută)", info.nr, "Booking, sosire " + info.checkin);
    return;
  }
  var row = ciNewRow();
  row["Nr. rezervare"] = info.nr;
  row["Sursă"] = "Booking";
  row["Check-in"] = info.checkin;
  row["Stare"] = CI_STATE_NO_CHECKOUT;
  row["Link"] = ciExtranetLink(body, info.nr);
  ciTouch(row);
  ctx.active.rows.push(row);
  ciLog(ctx, "Rezervare nouă", info.nr, "Booking, sosire " + info.checkin);
}

function ciBookingCancelled(ctx, info, body, cancelledAt) {
  var name = ((body.match(/pentru\s+(.+?)\s+a fost anulat/) || [])[1] || "").trim();
  var row = ciFind(ctx.active, info.nr);
  if (row) {
    ciRemove(ctx.active, row);
    ciDeleteCodeNow(ctx, row, "anulare Booking");
  } else {
    if (ciFind(ctx.cancelled, info.nr)) return;
    if (info.checkin < ctx.today) {
      ciLog(ctx, "Ignorată (sosire trecută)", info.nr, "anulare Booking, sosire " + info.checkin);
      return;
    }
    row = ciNewRow();
    row["Nr. rezervare"] = info.nr;
    row["Sursă"] = "Booking";
    row["Check-in"] = info.checkin;
    row["Link"] = ciExtranetLink(body, info.nr);
  }
  if (name && !row["Nume"]) row["Nume"] = name;
  row["Stare"] = CI_STATE_CANCELLED;
  row["Anulată la"] = cancelledAt;
  ciTouch(row);
  ctx.cancelled.rows.push(row);
  ciLog(ctx, "Rezervare anulată", info.nr, "Booking, sosire " + info.checkin);
  ciCancelAlert(row, "pe Booking");
}

// La fiecare anulare: te anunț și îți spun ce nopți să deblochezi, dacă le-ai blocat manual pe alte platforme.
function ciCancelAlert(row, where) {
  var ci = row["Check-in"], co = row["Check-out"];
  var nights = /^\d{4}-\d{2}-\d{2}$/.test(co) ? ci + " – " + ciAddDays(co, -1) : "începând cu " + ci;
  var others = ["Booking", "Airbnb", "Travelminit"].filter(function (p) { return p !== row["Sursă"]; });
  ciAlertOwner("Rezervare anulată " + where + ": " + row["Nr. rezervare"] + " (" + ci + (co ? " → " + co : "") + ")",
    "Rezervarea " + row["Nr. rezervare"] + (row["Nume"] ? " (" + row["Nume"] + ")" : "") + " a fost anulată " + where + ".\n" +
    "Am mutat-o în foaia „Anulate”" + (row["Cod șters"] ? " și am șters codul de pe yală" : "") + ".\n\n" +
    "Dacă ai blocat manual nopțile " + nights + " pe " + others.slice(0, -1).join(", ") + " sau " + others[others.length - 1] +
    ", deblochează-le acum; altfel rămân închise peste tot.");
}

function ciExtranetLink(body, nr) {
  var m = body.match(/https:\/\/admin\.booking\.com\/\S*res_id=\d+\S*/);
  if (m) return m[0].replace(/[).,;]+$/, "");
  return "https://admin.booking.com/hotel/hoteladmin/extranet_ng/manage/booking.html?res_id=" + nr +
         "&hotel_id=" + CI_BOOKING_HOTEL_ID + "&lang=ro";
}

/* ============================== AIRBNB: E-MAILURI ============================== */

// Confirmarea (X-Template BOOKING_CONFIRMATION_TO_HOST; înainte de 2026 „…reservation_host_confirmation”) are tot:
// numele (în subiect), sosirea și plecarea cu orele, oaspeții, codul HM… și linkul conversației (hosting/thread/<id>).
// Anularea (X-Template CANCELLATIONS_…): „Anulată: rezervarea HM… din perioada 24–28 aug. 2026”.
// Alt e-mail Airbnb cu codul unei rezervări din foaie în SUBIECT (de ex. o modificare) → rezervarea devine „De verificat”.
// Mementourile („Memento despre rezervare: …”) au codul doar în corp și se ignoră.
function ciProcessAirbnbEmails(ctx) {
  var threads = GmailApp.search(CI_AIRBNB_QUERY, 0, 50);
  var messages = [];
  threads.forEach(function (t) {
    t.getMessages().forEach(function (m) {
      if (ctx.processed.indexOf(m.getId()) < 0) messages.push(m);
    });
  });
  messages.sort(function (a, b) { return a.getDate() - b.getDate(); });   // confirmarea înaintea anulării ei
  messages.forEach(function (m) {
    ciHandleAirbnbMessage(ctx, m);
    ctx.processedNew.push(m.getId());
  });
  ctx.threadsToLabel = ctx.threadsToLabel.concat(threads);
}

function ciHandleAirbnbMessage(ctx, m) {
  var subject = ciNfc(String(m.getSubject() || "")).replace(/\s+/g, " ").trim();
  var template = "";
  try { template = String(m.getHeader("X-Template") || ""); } catch (e) {}
  var body = ciAirbnbText(m.getPlainBody());
  var subjectCode = (subject.match(CI_AIRBNB_CODE_RE) || [])[1] || "";
  var when = m.getDate();

  if (/BOOKING_CONFIRMATION|reservation_host_confirmation/i.test(template) || /^(Rezervare confirmat|Reservation confirmed)/i.test(subject)) {
    var info = ciParseAirbnbConfirmation(subject, body, when);
    if (!info.code || !info.checkin) { ciLog(ctx, "E-mail Airbnb necitit", info.code, subject.slice(0, 120)); return; }
    ciAirbnbNew(ctx, info);
    return;
  }
  if (/CANCEL/i.test(template) || /^(Anulat|Canceled|Cancelled)/i.test(subject)) {
    var code = subjectCode || (body.match(CI_AIRBNB_CODE_RE) || [])[1] || "";
    if (code) ciAirbnbCancelled(ctx, code, subject, body, when);
    return;
  }
  if (subjectCode) {
    var row = ciFind(ctx.active, subjectCode);
    if (row) {
      row["Stare"] = CI_STATE_CHECK;
      ciAddNote(row, "E-mail Airbnb: " + subject);
      ciTouch(row);
      ciLog(ctx, "E-mail Airbnb necunoscut", subjectCode, subject);
    }
  }
}

// Corpul text al e-mailurilor Airbnb: fără caracterele invizibile din antet și cu spațiile strânse (coloanele
// „Check-in   Check-out” sunt despărțite de zeci de spații).
function ciAirbnbText(s) {
  return ciNfc(String(s || "")).replace(/\r/g, "").replace(/[­͏​-‏⁠﻿]/g, "")
    .replace(/[ \t ]+/g, " ").split("\n").map(function (l) { return l.trim(); }).join("\n");
}

function ciNfc(s) { return s.normalize ? s.normalize("NFC") : s; }   // lipsește în motorul vechi (Rhino) al proiectului

// „Rezervare confirmată: Popescu Ion sosește pe 28 nov.” + corpul (în ordinea din e-mail: data și ora sosirii, apoi ale
// plecării) → { code, name, checkin, checkout, inHour, outHour, guests, thread }. Datele din e-mail n-au anul:
// se ia anul e-mailului (sau următorul, dacă data ar ieși în trecut).
function ciParseAirbnbConfirmation(subject, body, received) {
  var name = ((subject.match(/:\s*(.+?)\s+(sosește|soseste|arrives)\b/i) || [])[1] || "").trim();
  var lines = body.split("\n").filter(function (l) { return l; });
  var start = -1;
  for (var i = 0; i < lines.length; i++) if (/^Check-?in\b/i.test(lines[i])) { start = i; break; }
  var dates = [], hours = [], guests = "";
  if (start >= 0) {
    for (var j = start + 1; j < lines.length && j < start + 15; j++) {
      var l = lines[j];
      if (/^(OASPE[ȚT]I|Oaspe[țt]i|GUESTS?)$/i.test(l)) { guests = lines[j + 1] || ""; break; }
      dates = dates.concat(ciAirbnbDayMonths(l));
      var t, re = /\b(\d{1,2}):(\d{2})\b/g;
      while ((t = re.exec(l))) hours.push(ciPad(t[1]) + ":" + t[2]);
    }
  }
  var ref = Utilities.formatDate(received || new Date(), CI_TZ, "yyyy-MM-dd");
  var checkin = dates[0] ? ciAirbnbIso(dates[0], ref) : "";
  var checkout = dates[1] && checkin ? ciAirbnbIso(dates[1], checkin) : "";
  var thread = (body.match(/hosting\/thread\/(\d+)/) || [])[1] || "";
  var code = (body.match(/COD DE CONFIRMARE\s*\n?\s*(HM[A-Z0-9]{8})/i) || body.match(CI_AIRBNB_CODE_RE) || [])[1] || "";
  return {
    code: code, name: name, checkin: checkin, checkout: checkout && checkout > checkin ? checkout : "",
    inHour: hours[0] || "", outHour: hours[1] || "",
    guests: guests.replace(/,\s*/g, " + ").replace(/\s+/g, " ").trim(),
    thread: thread
  };
}

// Toate datele „28 nov.” / „1 dec.” (sau „Nov 28”) dintr-un rând → [{ day, month }].
function ciAirbnbDayMonths(line) {
  var out = [], m, re = /(\d{1,2})\s+([A-Za-zĂÂÎȘȚăâîșț]{3,})\.?|\b([A-Za-z]{3,})\.?\s+(\d{1,2})\b/g;
  while ((m = re.exec(line))) {
    var day = m[1] || m[4], mon = CI_LUNI_SCURT[String(m[2] || m[3]).toLowerCase().slice(0, 3)];
    if (mon && +day >= 1 && +day <= 31) out.push({ day: +day, month: mon, year: 0 });
  }
  return out;
}

// { day, month, year? } → „AAAA-LL-ZZ”; fără an: anul datei de referință, sau următorul dacă ar ieși înaintea ei.
function ciAirbnbIso(d, refIso) {
  var y = d.year || +refIso.slice(0, 4);
  var iso = y + "-" + ciPad(d.month) + "-" + ciPad(d.day);
  if (!d.year && iso < ciAddDays(refIso, -2)) iso = (y + 1) + "-" + ciPad(d.month) + "-" + ciPad(d.day);
  return iso;
}

// „din perioada 24–28 aug. 2026” / „28 nov. – 1 dec. 2026” / „30 dec. 2026 – 2 ian. 2027” → { checkin, checkout }.
function ciParseAirbnbRange(text, received) {
  var m = String(text).match(/(\d{1,2})\s*(?:([A-Za-zĂÂÎȘȚăâîșț]{3,})\.?\s*(\d{4})?)?\s*[–—-]\s*(\d{1,2})\s+([A-Za-zĂÂÎȘȚăâîșț]{3,})\.?\s*(\d{4})?/);
  if (!m) return { checkin: "", checkout: "" };
  var m2 = CI_LUNI_SCURT[m[5].toLowerCase().slice(0, 3)], m1 = m[2] ? CI_LUNI_SCURT[m[2].toLowerCase().slice(0, 3)] : m2;
  if (!m1 || !m2) return { checkin: "", checkout: "" };
  var ref = Utilities.formatDate(received || new Date(), CI_TZ, "yyyy-MM-dd");
  var y2 = m[6] ? +m[6] : 0, y1 = m[3] ? +m[3] : (y2 && m1 > m2 ? y2 - 1 : y2);
  // Anularea poate veni după sejur: cu anul scris în subiect se ia anul acela; altfel cel al e-mailului.
  var checkin = y1 ? y1 + "-" + ciPad(m1) + "-" + ciPad(m[1]) : ciAirbnbIso({ day: +m[1], month: m1 }, ref);
  var checkout = y2 ? y2 + "-" + ciPad(m2) + "-" + ciPad(m[4]) : ciAirbnbIso({ day: +m[4], month: m2 }, checkin);
  return { checkin: checkin, checkout: checkout > checkin ? checkout : "" };
}

function ciAirbnbLink(code, thread) {
  return thread ? CI_AIRBNB_HOST + "/hosting/thread/" + thread : CI_AIRBNB_HOST + "/hosting/reservations/details/" + code;
}

function ciAirbnbNew(ctx, info) {
  if (ciFind(ctx.cancelled, info.code)) return;
  var row = ciFind(ctx.active, info.code), fresh = !row;
  if (fresh) {
    if (info.checkin < ctx.today) return;   // e-mail vechi (sejur trecut): nimic de făcut
    row = ciNewRow();
    row["Nr. rezervare"] = info.code;
    row["Sursă"] = "Airbnb";
    row["Check-in"] = info.checkin;
    row["Check-out"] = info.checkout;
    row["Stare"] = info.checkout ? CI_STATE_OK : CI_STATE_NO_CHECKOUT_AIRBNB;
    ctx.active.rows.push(row);
  }
  // Rândul poate exista deja din calendarul Airbnb (fără nume): completez doar ce lipsește.
  if (!row["Check-in"]) row["Check-in"] = info.checkin;
  if (!row["Check-out"] && info.checkout) row["Check-out"] = info.checkout;
  row["Nopți"] = ciNights(row["Check-in"], row["Check-out"]) || row["Nopți"];
  if (!row["Nume"] && info.name) row["Nume"] = info.name;
  if (!row["Oaspeți"] && info.guests) row["Oaspeți"] = info.guests;
  if (info.thread || !row["Link"]) row["Link"] = ciAirbnbLink(info.code, info.thread);
  if (info.outHour && info.outHour !== ciPad(CI_CHECKOUT_HOUR) + ":00") ciAddNote(row, "Check-out Airbnb: " + info.outHour);
  ciTouch(row);
  if (fresh) {
    ciLog(ctx, "Rezervare nouă", info.code, "Airbnb, " + (info.name ? info.name + ", " : "") + "sosire " + info.checkin +
          (info.checkout ? ", plecare " + info.checkout : "") + (info.guests ? ", " + info.guests : ""));
  }
}

function ciAirbnbCancelled(ctx, code, subject, body, when) {
  var name = ((body.match(/oaspetele (?:tău|tau) (.+?) a (?:trebuit să anuleze|anulat)/i) || [])[1] || "").trim();
  var row = ciFind(ctx.active, code);
  if (row) {
    ciRemove(ctx.active, row);
    ciDeleteCodeNow(ctx, row, "anulare Airbnb");
  } else {
    if (ciFind(ctx.cancelled, code)) return;
    var range = ciParseAirbnbRange(subject, when);
    if (!range.checkin) range = ciParseAirbnbRange(body, when);
    if (!range.checkin || range.checkin < ctx.today) return;   // anulare veche sau de necitit: nu e treaba noastră
    row = ciNewRow();
    row["Nr. rezervare"] = code;
    row["Sursă"] = "Airbnb";
    row["Check-in"] = range.checkin;
    row["Check-out"] = range.checkout;
    row["Nopți"] = ciNights(range.checkin, range.checkout);
    row["Link"] = ciAirbnbLink(code, "");
  }
  if (name && !row["Nume"]) row["Nume"] = name;
  row["Stare"] = CI_STATE_CANCELLED;
  row["Anulată la"] = when;
  ciTouch(row);
  ctx.cancelled.rows.push(row);
  ciLog(ctx, "Rezervare anulată", code, "Airbnb, sosire " + row["Check-in"]);
  ciCancelAlert(row, "pe Airbnb");
}

/* ============================== AIRBNB: CALENDAR (iCal) ============================== */

// Calendarul Airbnb (ICS_AIRBNB, citit de calendar.gs, cache 10 min): evenimentele „Reserved” au codul HM… .
//   1. O rezervare din calendar care lipsește din foaie (e-mailul a întârziat sau s-a pierdut) se adaugă, fără nume.
//   2. Rezervările Airbnb din foaie care n-au început: datele se aliniază la calendar; dacă nu mai apar, devin
//      „De verificat” (nu se anulează nimic automat; anularea vine prin e-mail).
// Calendar lipsă / căzut sau fără coduri (format vechi) → nu trag nicio concluzie.
function ciCheckAirbnbCalendar(ctx) {
  if (typeof calPlatformEvents !== "function") return;
  var st = calPlatformEvents(false).Airbnb;
  if (!st || !st.ok) return;
  var reserved = (st.events || []).filter(function (e) { return /reserved/i.test(e.summary || ""); });
  if (reserved.length && !reserved.some(function (e) { return e.code; })) return;

  reserved.forEach(function (e) {
    if (!e.code || e.start < ctx.today || ciFind(ctx.active, e.code) || ciFind(ctx.cancelled, e.code)) return;
    var row = ciNewRow();
    row["Nr. rezervare"] = e.code;
    row["Sursă"] = "Airbnb";
    row["Check-in"] = e.start;
    row["Check-out"] = e.end;
    row["Nopți"] = ciNights(e.start, e.end);
    row["Stare"] = CI_STATE_OK;
    row["Link"] = ciAirbnbLink(e.code, "");
    ciTouch(row);
    ctx.active.rows.push(row);
    ciLog(ctx, "Rezervare nouă", e.code, "Airbnb (din calendar), sosire " + e.start + ", plecare " + e.end);
  });

  ctx.active.rows.forEach(function (r) {
    if (r["Sursă"] !== "Airbnb" || r["Stare"] === CI_STATE_CANCELLED) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r["Check-in"]) || r["Check-in"] <= ctx.today) return;   // sejur început: nu mai verific
    var nr = String(r["Nr. rezervare"]);
    var ev = reserved.filter(function (e) { return e.code === nr; })[0];
    if (ev) {
      if (ev.start !== r["Check-in"] || ev.end !== r["Check-out"]) {
        ciLog(ctx, "Date modificate", nr, "Airbnb: " + r["Check-in"] + " → " + (r["Check-out"] || "?") + " devine " + ev.start + " → " + ev.end);
        r["Check-in"] = ev.start;
        r["Check-out"] = ev.end;
        r["Nopți"] = ciNights(ev.start, ev.end);
        ciTouch(r);
      }
      // „De verificat” pus de un e-mail Airbnb necunoscut rămâne până îl schimbi tu în foaie.
      if (r["Stare"] === CI_STATE_MISSING_AIRBNB || r["Stare"] === CI_STATE_NO_CHECKOUT_AIRBNB) { r["Stare"] = CI_STATE_OK; ciTouch(r); }
    } else if (r["Stare"] !== CI_STATE_MISSING_AIRBNB && r["Stare"] !== CI_STATE_CHECK) {
      r["Stare"] = CI_STATE_MISSING_AIRBNB;
      ciTouch(r);
      ciLog(ctx, "Lipsește din calendarul Airbnb", nr, r["Check-in"] + " → " + r["Check-out"]);
    }
  });
}

/* ============================== AIRBNB: ADRESA DE RĂSPUNS A OASPETELUI ============================== */

// Mesajele oaspeților (express@airbnb.com, X-Template homes_messaging/new_message) au Reply-To
// „"Prenume (Airbnb)" <…36 caractere…@reply.airbnb.com>” și linkul conversației (hosting/thread/<id>), același ca în
// e-mailul de confirmare. Adresa se scrie în „E-mail Airbnb” pe rezervarea cu același link (rezervare Airbnb neanulată,
// neîncheiată); fără link potrivit: după datele din subiect, dacă o singură rezervare are acele date. Mesajele cu o
// adresă deja cunoscută se sar repede (fără citirea corpului). Ultimul mesaj câștigă (dacă Airbnb schimbă adresa).
function ciProcessAirbnbMessages(ctx) {
  var rows = ctx.active.rows.filter(function (r) {
    return r["Sursă"] === "Airbnb" && r["Stare"] !== CI_STATE_CANCELLED &&
           (!/^\d{4}-\d{2}-\d{2}$/.test(r["Check-out"]) || r["Check-out"] >= ctx.today);
  });
  if (!rows.length) return;
  var known = {};
  rows.forEach(function (r) { var a = ciAirbnbReply(r); if (a) known[a] = true; });
  var messages = [];
  GmailApp.search(CI_AIRBNB_MSG_QUERY, 0, 30).forEach(function (t) {
    t.getMessages().forEach(function (m) { messages.push(m); });
  });
  messages.sort(function (a, b) { return a.getDate() - b.getDate(); });
  // Airbnb dă fiecărui mesaj ALTĂ adresă de răspuns: contează doar cel mai nou mesaj al fiecărei conversații
  // (altfel adresa „se schimbă” la fiecare rulare între mesajele vechi — găsit 27.11.2026).
  var newest = {};
  messages.forEach(function (m) {
    if (!ciReplyAddress(m.getReplyTo())) return;
    var th = (String(m.getPlainBody() || "").match(/hosting\/thread\/(\d+)/) || [])[1] || ("subj:" + m.getSubject());
    newest[th] = m;
  });
  messages = Object.keys(newest).map(function (k) { return newest[k]; })
    .sort(function (a, b) { return a.getDate() - b.getDate(); });
  messages.forEach(function (m) {
    var addr = ciReplyAddress(m.getReplyTo());
    if (!addr || known[addr]) return;
    var thread = (String(m.getPlainBody() || "").match(/hosting\/thread\/(\d+)/) || [])[1] || "";
    var row = null;
    if (thread) row = rows.filter(function (r) { return ciAirbnbThreadId(r) === thread; })[0] || null;
    if (!row) {
      var range = ciParseAirbnbRange(ciNfc(String(m.getSubject() || "")), m.getDate());
      var cands = range.checkin ? rows.filter(function (r) {
        return r["Check-in"] === range.checkin && (!range.checkout || r["Check-out"] === range.checkout);
      }) : [];
      // o rezervare cu altă conversație nu primește adresa (poate fi o solicitare a altcuiva pentru aceleași date)
      if (cands.length === 1 && !(thread && ciAirbnbThreadId(cands[0]))) row = cands[0];
    }
    if (!row) return;
    var prev = ciAirbnbReply(row);
    row[CI_AIRBNB_EMAIL] = addr;
    if (thread && !ciAirbnbThreadId(row)) row["Link"] = ciAirbnbLink(row["Nr. rezervare"], thread);
    ciTouch(row);
    known[addr] = true;
    ciLog(ctx, prev ? "Adresă Airbnb schimbată" : "Adresă Airbnb găsită", row["Nr. rezervare"],
          "din mesajul oaspetelui (" + ciClock(m.getDate().getTime()) + "): fișa, codul și mesajele de la 13:00 / 16:00 pleacă de acum direct în conversația Airbnb");
  });
}

// „"Ion (Airbnb)" <abc…@reply.airbnb.com>” → „abc…@reply.airbnb.com” („” dacă nu e o adresă de răspuns Airbnb).
function ciReplyAddress(s) {
  s = String(s || "");
  var a = ((s.match(/<([^>]+)>/) || [])[1] || s).trim().toLowerCase();
  return CI_AIRBNB_REPLY_RE.test(a) ? a : "";
}

// Adresa de răspuns Airbnb din rând, doar dacă e validă („” altfel).
function ciAirbnbReply(r) {
  if (r["Sursă"] !== "Airbnb") return "";
  var v = String(r[CI_AIRBNB_EMAIL] || "").trim().toLowerCase();
  return CI_AIRBNB_REPLY_RE.test(v) ? v : "";
}

// Adresa pe care trimit acum: „” și când trimiterea automată e oprită (Script Property CI_AIRBNB_REPLY_SEND = "0").
function ciAirbnbReplyTo(r) {
  var a = ciAirbnbReply(r);
  return a && PropertiesService.getScriptProperties().getProperty(CI_AIRBNB_SEND_PROPERTY) !== "0" ? a : "";
}

function ciAirbnbThreadId(r) { return (String(r["Link"] || "").match(/\/hosting\/thread\/(\d+)$/) || [])[1] || ""; }

// Trimite un mesaj TEXT în conversația Airbnb (pe adresa de răspuns) și îl marchează în „Alerte” (flag). La primul
// mesaj trimis vreodată așa, te rog o dată să verifici în conversație că a apărut (nu s-a putut testa dinainte).
// noLog: apelantul scrie el în Jurnal (codul). → true în mod test (a plecat doar la proprietar).
function ciAirbnbSend(ctx, r, flag, subject, text, what, noLog) {
  var reply = ciAirbnbReplyTo(r);
  var test = ciMailGuestText(reply, subject, text);
  if (flag) ciMarkOnce(r, flag);
  if (!noLog) ciLog(ctx, what, r["Nr. rezervare"], test ? "MOD TEST: la proprietar" : "în conversația Airbnb");
  var props = PropertiesService.getScriptProperties();
  if (!test && !props.getProperty(CI_AIRBNB_FIRST_PROPERTY)) {
    props.setProperty(CI_AIRBNB_FIRST_PROPERTY, String(ctx.now));
    ciAlertOnce(r, "airbnb-verifica", "Verifică: primul mesaj trimis automat în conversația Airbnb",
      "Am trimis „" + what + "” pe adresa de răspuns Airbnb a oaspetelui " + (r["Nume"] || r["Nr. rezervare"]) +
      ", de pe Gmail-ul contului. E primul mesaj trimis așa: deschide conversația și verifică că a apărut (ca mesaj de la tine). " +
      "Dacă nu apare în câteva minute, scrie-i tu oaspetelui și spune-mi, ca să opresc trimiterea automată " +
      "(Script Property " + CI_AIRBNB_SEND_PROPERTY + " = 0).");
  }
  return test;
}

// Fără adresa de răspuns Airbnb (oaspetele n-a scris încă): codul a plecat pe e-mailul din fișă, iar tu primești o dată
// textul gata de lipit în conversația Airbnb (și la „De făcut” în panou).
function ciAirbnbCodePaste(r, code) {
  var t = ciSplitRoEn(ciBookingCodeText(r, code, true));
  ciAlertOnce(r, "airbnb-cod-lipit", "Cod de trimis și în Airbnb: " + (r["Nume"] || r["Nr. rezervare"]),
    "Codul " + code + "# (" + ciWindowLabel(r) + ") e pe yală" +
    (r["E-mail"] ? " și a plecat pe e-mailul din fișă (" + r["E-mail"] + ")" : ", dar nu am e-mailul oaspetelui") + ". " +
    "Oaspetele n-a scris încă în conversația Airbnb, deci nu i-l pot trimite eu acolo: lipește-i tu mesajul de mai jos, " +
    "ca să-l aibă și în aplicația Airbnb.\n\n— RO —\n" + t[0] + "\n\n— EN —\n" + t[1]);
}

// Textele „RO\n----------\nEN” (ciBookingFormText / ciBookingCodeText) → [RO, EN] pentru blocurile de copiat.
function ciSplitRoEn(text) {
  var parts = String(text).split("\n" + CI_TEXT_SEPARATOR + "\n");
  return [String(parts[0] || "").replace(/^\s+|\s+$/g, ""), String(parts[1] || "").replace(/^\s+|\s+$/g, "")];
}

/* ============================== BOOKING: CALENDAR (iCal) ============================== */

// Completează data plecării și verifică rezervările Booking viitoare față de calendarul iCal Booking.
// O rezervare care nu mai apare în calendar NU se anulează automat: e doar marcată „De verificat”.
// Un sejur început apare în exportul Booking cu începutul mutat zilnic (28.10 → 29.10 → …), iar din seara dinaintea
// plecării nu mai apare deloc (văzut la 6131205469, 28.10–04.11.2026) → după sosire se caută după plecare și lipsa nu
// se mai semnalează; „De verificat” rămâne doar pentru sejururile care nu au început.
function ciCheckBookingCalendar(ctx) {
  var rows = ctx.active.rows.filter(function (r) {
    return r["Sursă"] === "Booking" && (!r["Check-out"] || r["Check-out"] > ctx.today);
  });
  if (!rows.length) return;
  var url = PropertiesService.getScriptProperties().getProperty(CI_ICS_PROPERTY);
  if (!url) return;
  var events;
  try {
    var res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
    if (res.getResponseCode() !== 200) throw new Error("HTTP " + res.getResponseCode());
    events = ciParseIcs(res.getContentText());
  } catch (e) {
    ciLog(ctx, "Eroare calendar Booking", "", String(e && e.message || e).slice(0, 200));
    return;
  }
  rows.forEach(function (r) {
    var nr = r["Nr. rezervare"];
    var started = r["Check-in"] <= ctx.today;
    var ev = events.filter(function (e) { return e.start === r["Check-in"]; })[0];
    if (!ev && started && r["Check-out"]) {
      // restul sejurului început: evenimentul care începe după sosire și înainte de plecare (nu următoarea rezervare)
      ev = events.filter(function (e) { return e.start > r["Check-in"] && e.start < r["Check-out"]; })[0];
    }
    if (!ev && started && r["Check-out"]) return;
    if (ev) {
      if (r["Check-out"] !== ev.end) {
        if (r["Check-out"]) ciLog(ctx, "Plecare modificată", nr, r["Check-out"] + " → " + ev.end);
        else ciLog(ctx, "Plecare din calendar", nr, r["Check-in"] + " → " + ev.end);
        r["Check-out"] = ev.end;
        r["Nopți"] = ciNights(r["Check-in"], ev.end);
        ciTouch(r);
      }
      if (r["Stare"] !== CI_STATE_OK && r["Stare"] !== CI_STATE_CHECK) { r["Stare"] = CI_STATE_OK; ciTouch(r); }
    } else {
      var state = r["Check-out"] ? CI_STATE_MISSING_ICAL : CI_STATE_NO_CHECKOUT;
      if (r["Stare"] !== state) {
        if (state === CI_STATE_MISSING_ICAL) ciLog(ctx, "Lipsește din calendarul Booking", nr, r["Check-in"] + " → " + r["Check-out"]);
        r["Stare"] = state;
        ciTouch(r);
      }
    }
  });
}

// Evenimentele din iCal ca {start, end} în format AAAA-LL-ZZ (end = ziua plecării, exclusiv).
function ciParseIcs(text) {
  var lines = String(text).split(/\r\n|\n|\r/), unfolded = [];
  lines.forEach(function (line) {
    if ((line.charAt(0) === " " || line.charAt(0) === "\t") && unfolded.length) unfolded[unfolded.length - 1] += line.slice(1);
    else unfolded.push(line);
  });
  var events = [], cur = null;
  unfolded.forEach(function (line) {
    if (line.indexOf("BEGIN:VEVENT") === 0) { cur = {}; return; }
    if (line.indexOf("END:VEVENT") === 0) {
      if (cur && cur.start && !cur.cancelled) {
        events.push({ start: cur.start, end: cur.end && cur.end > cur.start ? cur.end : ciAddDays(cur.start, 1) });
      }
      cur = null;
      return;
    }
    if (!cur) return;
    if (line.indexOf("DTSTART") === 0) cur.start = ciIcsDate(line);
    else if (line.indexOf("DTEND") === 0) cur.end = ciIcsDate(line);
    else if (line.indexOf("STATUS:CANCELLED") === 0) cur.cancelled = true;
  });
  return events;
}

function ciIcsDate(line) {
  var m = line.split(":").pop().trim().match(/^(\d{4})(\d{2})(\d{2})/);
  return m ? m[1] + "-" + m[2] + "-" + m[3] : null;
}

/* ============================== SITE: SOLICITĂRI ============================== */

// Foaia „Solicitări” e sursa pentru rezervările de pe site: Status „Confirmată” → rândul e în „Rezervări”
// (datele se actualizează dacă le corectezi în „Solicitări”), Status „Anulată” → rândul trece în „Anulate”.
function ciSyncSiteRequests(ctx) {
  var sh = ctx.ss.getSheetByName(CI_REQUESTS_SHEET);
  if (!sh || sh.getLastRow() < 2) return;
  var values = sh.getRange(1, 1, sh.getLastRow(), sh.getLastColumn()).getValues();
  var col = ciHeaderIndex(values[0]);
  if (col["Status"] == null || col["Primită la"] == null) return;
  function get(row, h) { return col[h] == null ? "" : row[col[h]]; }

  for (var i = 1; i < values.length; i++) {
    var v = values[i];
    var status = String(get(v, "Status") || "").trim().toLowerCase();
    var confirmed = /^(confirm|plătit|platit)/.test(status);
    var cancelled = /^anulat/.test(status);
    var received = get(v, "Primită la");
    if ((!confirmed && !cancelled) || !ciIsDate(received)) continue;

    var id = "SITE-" + Utilities.formatDate(received, CI_TZ, "yyyyMMdd-HHmmss");
    var data = {
      name: String(get(v, "Nume") || "").trim(),
      phone: ciPhone(get(v, "Telefon")),
      email: String(get(v, "Email") || "").trim(),
      checkin: ciIso(get(v, "Check-in")),
      checkout: ciIso(get(v, "Check-out")),
      guests: ciGuests(get(v, "Adulți"), get(v, "Copii"))
    };
    if (!/^\d{4}-\d{2}-\d{2}$/.test(data.checkin) || !/^\d{4}-\d{2}-\d{2}$/.test(data.checkout)) continue;

    var act = ciFind(ctx.active, id), canc = ciFind(ctx.cancelled, id);
    if (confirmed) {
      if (!act && canc) {
        ciRemove(ctx.cancelled, canc);
        act = canc;
        act["Anulată la"] = "";
        act["Stare"] = CI_STATE_OK;
        ciTouch(act);
        ctx.active.rows.push(act);
        ciLog(ctx, "Rezervare reconfirmată", id, "site, " + data.checkin + " → " + data.checkout);
      }
      if (!act) {
        if (data.checkout < ctx.today) continue;
        act = ciNewRow();
        act["Nr. rezervare"] = id;
        act["Sursă"] = "Site";
        act["Stare"] = CI_STATE_OK;
        ctx.active.rows.push(act);
        ciLog(ctx, "Rezervare confirmată", id, "site, " + data.checkin + " → " + data.checkout);
      }
      ciApplySiteData(ctx, act, data);
    } else if (act) {
      ciRemove(ctx.active, act);
      act["Stare"] = CI_STATE_CANCELLED;
      act["Anulată la"] = new Date();
      ciTouch(act);
      ctx.cancelled.rows.push(act);
      ciLog(ctx, "Rezervare anulată", id, "site, " + act["Check-in"] + " → " + act["Check-out"]);
      ciDeleteCodeNow(ctx, act, "anulare pe site");
      ciCancelAlert(act, "pe site");
    }
    // „Anulată” pentru o solicitare care n-a fost confirmată niciodată = solicitare refuzată: nu se trece nicăieri.
  }
}

function ciApplySiteData(ctx, row, d) {
  var wasDates = row["Check-in"] && (row["Check-in"] + " → " + row["Check-out"]);
  var next = {
    "Nume": d.name, "Telefon": d.phone, "E-mail": d.email, "Check-in": d.checkin, "Check-out": d.checkout,
    "Nopți": ciNights(d.checkin, d.checkout), "Oaspeți": d.guests
  };
  var changed = false;
  Object.keys(next).forEach(function (h) {
    if (row[h] !== next[h]) { row[h] = next[h]; changed = true; }
  });
  if (!changed) return;
  var nowDates = d.checkin + " → " + d.checkout;
  if (wasDates && wasDates !== nowDates) ciLog(ctx, "Date modificate", row["Nr. rezervare"], wasDates + " devine " + nowDates);
  ciTouch(row);
}

// Pune lista Nouă / De verificat / … / Confirmată / Anulată pe coloana Status din „Solicitări”
// (valorile scrise de rezervari.gs rămân valide; se poate scrie și altceva).
function ciSetStatusDropdown(ss) {
  var sh = ss.getSheetByName(CI_REQUESTS_SHEET);
  if (!sh || sh.getLastColumn() < 1) return;
  var col = ciHeaderIndex(sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0])["Status"];
  if (col == null || sh.getMaxRows() < 2) return;
  var rule = SpreadsheetApp.newDataValidation().requireValueInList(CI_REQUEST_STATUSES, true)
    .setAllowInvalid(true).build();
  sh.getRange(2, col + 1, sh.getMaxRows() - 1, 1).setDataValidation(rule);
}

/* ============================== SOSIRE: FIȘĂ, COD, MESAJE (Faza 2) ============================== */

// Pașii sosirii. Fiecare e separat: o eroare (ex. gateway offline) nu oprește restul; se reîncearcă la rularea următoare.
function ciArrivals(ctx) {
  [["fișe", ciProcessForms], ["coduri", ciIssuePendingCodes], ["valabilitate", ciSyncCodeWindows],
   ["adresă Booking", ciBookingEmailReminders], ["link fișă", ciSendFormLinks], ["reminder fișă", ciArrivalReminders],
   ["cod rezervă", ciBackupCodes], ["ștergere coduri", ciDeleteExpiredCodes], ["recenzie", ciReviewRequests]]
    .forEach(function (s) {
      try { s[1](ctx); }
      catch (e) { ciStepError(ctx, s[0], String(e && e.message || e).slice(0, 300)); }
    });
}

// Aceeași eroare (ex. tokenul TTLock respins) se notează în Jurnal și ți se trimite pe e-mail cel mult o dată la 6 ore.
// Erorile de moment ale serviciilor Google (ex. „Serviciul Foi de calcul a înregistrat o eroare…”, „Adresa nu este
// disponibilă…”) trec de obicei la rularea următoare → alertă doar dacă același pas o dă la CI_TRANSIENT_RUNS rulări la rând.
var CI_TRANSIENT_RE = new RegExp([
  "Serviciul [^.\\n]{1,40}(a înregistrat o eroare|a expirat|nu este disponibil)",
  "Service [A-Za-z ]{1,30}(failed|timed out|unavailable)", "Service error",
  "Adresa nu este disponibilă", "Address unavailable", "Eroare DNS", "DNS error",
  "eroare de server", "server error occurred",
  "Eroare neașteptată la obținerea metodei", "Unexpected error while getting the method"
].join("|"), "i");
var CI_TRANSIENT_RUNS = 3;                         // 3 rulări la rând ≈ 20 de minute
var CI_TRANSIENT_GAP_MIN = 30;                     // mai rar de atât = nu mai e „la rând”, se numără din nou
var CI_TRANSIENT_PROPERTY = "CI_TRANSIENT_ERRORS"; // { pas: { first, last, count, msg } }

function ciStepError(ctx, step, msg) {
  var props = PropertiesService.getScriptProperties(), note = "";
  if (CI_TRANSIENT_RE.test(msg)) {
    ctx.transientSteps = ctx.transientSteps || {};
    if (ctx.transientSteps[step]) return;   // încă o eroare de moment în același pas și în aceeași rulare: contează o dată
    ctx.transientSteps[step] = true;
    var tr = ciTransientState(props), t = tr[step];
    if (!t || ctx.now - t.last > CI_TRANSIENT_GAP_MIN * 60000) t = { first: ctx.now, count: 0 };
    t.count++; t.last = ctx.now; t.msg = msg;
    tr[step] = t;
    props.setProperty(CI_TRANSIENT_PROPERTY, JSON.stringify(tr));
    console.log("Eroare de moment (" + step + "), rularea " + t.count + " din " + CI_TRANSIENT_RUNS + ": " + msg);
    if (t.count < CI_TRANSIENT_RUNS) return;
    note = "\n\nEroarea s-a repetat la " + t.count + " rulări la rând, din " +
      Utilities.formatDate(new Date(t.first), CI_TZ, "HH:mm") + ".";
  }
  var seen = {};
  try { seen = JSON.parse(props.getProperty("CI_LAST_ERRORS") || "{}"); } catch (e) {}
  var key = step + ": " + msg;
  if (seen[key] && ctx.now - seen[key] < 6 * 3600000) return;
  seen[key] = ctx.now;
  Object.keys(seen).forEach(function (k) { if (ctx.now - seen[k] > 86400000) delete seen[k]; });
  props.setProperty("CI_LAST_ERRORS", JSON.stringify(seen));
  ciLog(ctx, "Eroare (" + step + ")", "", msg);
  ciAlertOwner("Eroare la check-in automat (" + step + ")", msg + note + "\n\nReîncerc la fiecare 10 minute; vezi foaia „Jurnal”.");
}

function ciTransientState(props) {
  try { return JSON.parse((props || PropertiesService.getScriptProperties()).getProperty(CI_TRANSIENT_PROPERTY) || "{}") || {}; }
  catch (e) { return {}; }
}

// La finalul unei rulări complete: pașii care nu au mai dat eroare de moment o iau de la zero.
function ciTransientDone(ctx) {
  var props = PropertiesService.getScriptProperties(), tr = ciTransientState(props), changed = false;
  Object.keys(tr).forEach(function (step) {
    if (!(ctx.transientSteps && ctx.transientSteps[step])) { delete tr[step]; changed = true; }
  });
  if (changed) {
    if (Object.keys(tr).length) props.setProperty(CI_TRANSIENT_PROPERTY, JSON.stringify(tr));
    else props.deleteProperty(CI_TRANSIENT_PROPERTY);
  }
}

/* ============================== YALA: GATEWAY, BATERIE, TTLOCK ============================== */

// La fiecare rulare, din cache-ul panoului (pnLockStatus: TTLock e întrebat cel mult o dată la 15 minute).
// Gateway offline = codurile nu se mai pot pune, muta sau șterge de la distanță. O alertă pe incident (Telegram cu sunet
// + e-mail), apoi un mesaj în Jurnal / pe Telegram când trece. Incidentele în curs: Script Property CI_LOCK_HEALTH.
function ciLockHealth(ctx) {
  if (typeof pnLockStatus !== "function" || !PropertiesService.getScriptProperties().getProperty("TTLOCK_CLIENT_ID")) return;
  var st = pnLockStatus(false);
  var h = ciLockHealthState(), before = JSON.stringify(h);

  if (!st.ok) {
    // Fără răspuns de la TTLock nu știm nimic despre gateway și baterie: rămân cum erau.
    if (!h.ttlock) h.ttlock = { since: ctx.now };
    if (!h.ttlock.alerted && ctx.now - h.ttlock.since >= CI_TTLOCK_GRACE_MIN * 60000) {
      h.ttlock.alerted = ctx.now;
      ciLog(ctx, "TTLock nu răspunde", "", st.error || "");
      ciAlertOwner("Yala: TTLock nu răspunde de " + ciAgo(ctx.now - h.ttlock.since),
        "Nu pot citi yala din contul TTLock: " + (st.error || "eroare necunoscută") + ".\n" +
        "Cât durează, codurile nu se pot pune, muta sau șterge automat." + ciArrivalsSoon(ctx) +
        "\n\nVerifică dacă merge aplicația TTLock și secțiunea Sistem din panou. Reîncerc la fiecare 10 minute.");
    }
  } else {
    if (h.ttlock) {
      if (h.ttlock.alerted) ciLog(ctx, "TTLock răspunde din nou", "", "după " + ciAgo(ctx.now - h.ttlock.since));
      delete h.ttlock;
    }

    // Gateway: data citirii (st.at), nu ora rulării — aceeași citire din cache nu numără de două ori.
    if (st.gatewayOnline === false) {
      if (!h.gateway) h.gateway = { since: st.at };
      if (!h.gateway.alerted && st.at - h.gateway.since >= CI_GATEWAY_GRACE_MIN * 60000) {
        h.gateway.alerted = ctx.now;
        ciLog(ctx, "Gateway yală offline", "", "din " + ciClock(h.gateway.since));
        ciAlertOwner("Yala: gateway-ul e offline",
          "Gateway-ul yalei (cutia Wi-Fi din apartament) nu mai e conectat din " + ciClock(h.gateway.since) + ".\n" +
          "Cât e offline, codurile nu se pot pune, muta sau șterge de la distanță; codurile puse deja merg în continuare." +
          ciArrivalsSoon(ctx) +
          "\n\nCe poți face: verifică curentul și Wi-Fi-ul din apartament (repornește gateway-ul din priză). Lângă ușă, " +
          "codul se poate pune și din aplicația TTLock, prin Bluetooth. Îți scriu când revine.");
      }
    } else if (st.gatewayOnline === true && h.gateway) {
      if (h.gateway.alerted) ciLog(ctx, "Gateway yală din nou online", "", "după " + ciAgo(st.at - h.gateway.since));
      delete h.gateway;
    }

    if (st.battery != null) {
      var level = st.battery < CI_BATTERY_CRITICAL ? CI_BATTERY_CRITICAL : st.battery < CI_BATTERY_LOW ? CI_BATTERY_LOW : 0;
      if (level && (!h.battery || level < h.battery.level)) {
        h.battery = { since: h.battery ? h.battery.since : ctx.now, level: level, alerted: ctx.now };
        ciLog(ctx, "Baterie yală slabă", "", st.battery + "%");
        ciAlertOwner("Yala: baterie " + (level === CI_BATTERY_CRITICAL ? "foarte " : "") + "slabă (" + st.battery + "%)",
          "Bateria yalei a ajuns la " + st.battery + "%. Schimbă bateriile " +
          (level === CI_BATTERY_CRITICAL ? "cât mai repede" : "la următoarea vizită în apartament") +
          ", înainte să se descarce de tot (atunci ușa se mai deschide doar cu cheia mecanică)." + ciArrivalsSoon(ctx));
      } else if (h.battery && st.battery >= CI_BATTERY_OK) {
        ciLog(ctx, "Baterii yală schimbate", "", st.battery + "%");
        delete h.battery;
      }
    }
  }
  if (JSON.stringify(h) !== before) PropertiesService.getScriptProperties().setProperty(CI_LOCK_HEALTH_PROPERTY, JSON.stringify(h));
}

function ciLockHealthState() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(CI_LOCK_HEALTH_PROPERTY) || "{}"); } catch (e) { return {}; }
}

// Pentru alertele yalei: cine sosește azi sau mâine și dacă are deja codul pe yală.
function ciArrivalsSoon(ctx) {
  var tomorrow = ciAddDays(ctx.today, 1);
  var list = ctx.active.rows.filter(function (r) {
    return r["Stare"] !== CI_STATE_CANCELLED && (r["Check-in"] === ctx.today || r["Check-in"] === tomorrow);
  }).map(function (r) {
    return (r["Nume"] || r["Nr. rezervare"]) + " (" + r["Sursă"] + "), " + (r["Check-in"] === ctx.today ? "azi" : "mâine") +
           " — " + (/^\d{4,9}#/.test(String(r["Cod pe yală"] || "")) ? "codul e deja pe yală" : "codul NU e încă pus");
  });
  return list.length ? "\n\nSosiri apropiate:\n- " + list.join("\n- ") : "";
}

function ciAgo(ms) {
  var m = Math.max(0, Math.round(ms / 60000));
  return m < 120 ? m + " min" : Math.round(m / 60) + " ore";
}

function ciClock(ms) { return Utilities.formatDate(new Date(ms), CI_TZ, "dd.MM HH:mm"); }

// Fișele completate (e-mailurile fisacazare.ro): se potrivesc cu rezervarea după data sosirii.
// Prima fișă a unei rezervări pornește codul; fișele celorlalți adulți doar se notează în Jurnal.
function ciProcessForms(ctx) {
  var messages = [];
  GmailApp.search(CI_FORM_QUERY, 0, 50).forEach(function (t) {
    t.getMessages().forEach(function (m) {
      if (ctx.formsProcessed.indexOf(m.getId()) < 0) messages.push(m);
    });
  });
  messages.sort(function (a, b) { return a.getDate() - b.getDate(); });
  messages.forEach(function (m) {
    ctx.formsProcessedNew.push(m.getId());
    var f = ciParseForm(m);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(f.checkin)) { ciLog(ctx, "Fișă necitită", "", "fără dată de sosire"); return; }
    if (f.checkin < ciAddDays(ctx.today, -3)) return;   // fișă veche, dinainte de automatizare
    var row = ciMatchForm(ctx, f);
    if (!row) {
      ciLog(ctx, "Fișă fără rezervare", "", f.name + ", " + f.checkin + " → " + f.checkout);
      ciAlertOwner("Fișă de cazare fără rezervare potrivită (" + f.checkin + ")",
        "A venit o fișă de cazare pe numele " + f.name + ", cu sosirea " + f.checkin + " și plecarea " + f.checkout +
        ", dar în foaia „Rezervări” nu există o rezervare care începe atunci. Codul NU a fost pus pe yală.\n\n" +
        "Verifică data din fișă sau adaugă rezervarea în foaie: " + ctx.ss.getUrl());
      return;
    }
    var nr = row["Nr. rezervare"];
    if (row["Fișă primită"]) { ciLog(ctx, "Încă o fișă", nr, f.name); return; }
    row["Fișă primită"] = m.getDate();
    if (!row["Nume"]) row["Nume"] = f.name;
    if (!row["E-mail"]) row["E-mail"] = f.email;
    if (!row["Telefon"]) row["Telefon"] = f.phone;    // site: rămâne telefonul din rezervare; Booking / Airbnb: cel din fișă
    if (!ciLangValue(row) && !ciReviewOff(row)) {      // limba e-mailului de după sejur, din cetățenie
      var lang = ciLangFromCitizenship(f.citizenship);
      if (lang) row[CI_LANG] = lang;
    }
    ciTouch(row);
    ctx.forms[nr] = f;
    var check = row["Sursă"] === "Airbnb" ? ciCheckAirbnbPhone(row, f) : "";
    ciLog(ctx, "Fișă primită", nr, f.name + (check ? " · " + check : ""));
  });
}

// Oaspete Airbnb: ultimele 4 cifre ale telefonului din fișă vs. cele din calendarul Airbnb („Phone Number (Last 4 Digits)”).
// Nu oprește codul: codul = ultimele 6 cifre din fișă, pe care oaspetele le știe (poate fi și telefonul altui adult din
// grup), și pleacă pe e-mailul din fișă. Dacă diferă, te anunț o dată, ca să verifici că fișa e a acestui oaspete.
// → text pentru Jurnal („telefon ca în Airbnb” / „telefon diferit de Airbnb”) sau „” dacă nu am cu ce compara.
function ciCheckAirbnbPhone(row, f) {
  var nr = String(row["Nr. rezervare"]);
  var four = ciAirbnbPhone4(nr), digits = String(f.phone || "").replace(/\D/g, "");
  if (!four || digits.length < 4) return "";
  if (digits.slice(-4) === four) return "telefon ca în Airbnb";
  ciAlertOnce(row, "telefon-airbnb", "Fișă Airbnb cu alt telefon: " + (row["Nume"] || nr),
    "Fișa de cazare pentru rezervarea Airbnb " + nr + " (" + (f.name || "fără nume") + ") are un telefon terminat în " + digits.slice(-4) +
    ", iar în Airbnb rezervarea are telefonul terminat în " + four + ".\n" +
    "Poate fi telefonul altui adult din grup. Codul se pune oricum, din ultimele 6 cifre ale telefonului din fișă, și pleacă pe " +
    "e-mailul din fișă (" + (f.email || "fără e-mail") + "). Dacă fișa nu e a acestui oaspete, șterge codul din aplicația TTLock " +
    "și scrie-i oaspetelui în conversația Airbnb.");
  return "telefon diferit de Airbnb";
}

// Ultimele 4 cifre ale telefonului unui oaspete Airbnb, din calendarul iCal Airbnb (citit de calendar.gs, cache 10 min).
// „” dacă nu le știm (calendar lipsă / căzut, rezervare negăsită).
function ciAirbnbPhone4(code) {
  if (typeof calPlatformEvents !== "function") return "";
  try {
    var st = calPlatformEvents(false).Airbnb;
    if (!st || !st.ok) return "";
    var ev = (st.events || []).filter(function (e) { return e.code === code; })[0];
    return ev && /^\d{4}$/.test(String(ev.phone4 || "")) ? String(ev.phone4) : "";
  } catch (e) {
    return "";
  }
}

function ciMatchForm(ctx, f) {
  var live = ctx.active.rows.filter(function (r) { return r["Stare"] !== CI_STATE_CANCELLED; });
  var exact = live.filter(function (r) { return r["Check-in"] === f.checkin; });
  if (exact.length) return exact[0];
  // Sosire scrisă greșit cu o zi, dar plecarea se potrivește.
  return live.filter(function (r) {
    return f.checkout && r["Check-out"] === f.checkout && /^\d{4}-\d{2}-\d{2}$/.test(r["Check-in"]) &&
           Math.abs(ciUtc(r["Check-in"]) - ciUtc(f.checkin)) <= 86400000;
  })[0] || null;
}

// E-mailul fisacazare are un tabel etichetă → valoare („DATA SOSIRII / DATE OF ARRIVAL” apoi „2026-10-28”).
function ciParseForm(m) {
  var lines = ciHtmlLines(m.getBody());
  if (!lines.some(function (l) { return /^DATA SOSIRII/i.test(l); })) lines = ciHtmlLines(m.getPlainBody());
  var LABEL = /^(NUME SI PRENUME|DATA NASTERII|LOCUL NASTERII|CETATENIA|DOMICILIUL|LOCALITATEA|STRADA|Nr\.|TARA|Judet|Sector|DATA SOSIRII|DATA PLECARII|SCOPUL|ACT DE IDENTITATE|SERIA|NUMAR TELEFON|SEMNATURA|Email|INCARCA)\b/i;
  function val(re) {
    for (var i = 0; i < lines.length; i++) {
      if (!re.test(lines[i])) continue;
      var same = lines[i].split(":").slice(1).join(":").trim();     // „Etichetă: valoare” pe același rând
      if (same) return same;
      var next = lines[i + 1] || "";
      return LABEL.test(next) ? "" : next;
    }
    return "";
  }
  var owner = Session.getEffectiveUser().getEmail().toLowerCase();
  var email = val(/^Email\b/i);
  if (!/@/.test(email)) {
    email = (String(m.getTo() || "").match(/[^\s<>,;"]+@[^\s<>,;"]+/g) || [])
      .filter(function (a) { return a.toLowerCase() !== owner; })[0] || "";
  }
  return {
    name: val(/^NUME SI PRENUME/i),
    checkin: ciIso(val(/^DATA SOSIRII/i)),
    checkout: ciIso(val(/^DATA PLECARII/i)),
    phone: val(/^NUMAR TELEFON/i),
    email: email,
    citizenship: val(/^CETATENIA/i)
  };
}

function ciHtmlLines(html) {
  return String(html || "")
    .replace(/<(br|\/p|\/div|\/tr|\/td|\/th|\/li|\/h\d)\b[^>]*>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'")
    .replace(/&amp;/g, "&")
    .split("\n").map(function (l) { return l.replace(/\s+/g, " ").trim(); }).filter(function (l) { return l; });
}

// Fișă primită, cod încă nepus (prima dată sau după o eroare): ultimele 6 cifre ale telefonului, valabil
// din ziua sosirii 16:00 până în ziua plecării, la ora de check-out a rezervării (11:00 sau cea din „Note”, ciOut).
// Oaspetele primește codul doar după ce TTLock confirmă.
function ciIssuePendingCodes(ctx) {
  ctx.active.rows.forEach(function (r) {
    if (!r["Fișă primită"] || r["Cod pe yală"] || r["Stare"] === CI_STATE_CANCELLED) return;
    var nr = r["Nr. rezervare"];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r["Check-out"])) {
      ciAlertOnce(r, "fara-plecare", "Cod nepus: rezervarea " + nr + " nu are dată de plecare",
        "Fișa a sosit, dar rezervarea " + nr + " (sosire " + r["Check-in"] + ") nu are încă data plecării în foaie, deci nu știu până când să fie valabil codul.");
      return;
    }
    var end = ciOutAt(r);
    if (end <= ctx.now) return;
    var digits = String(r["Telefon"] || "").replace(/\D/g, "");
    if (digits.length < 6) {
      ciAlertOnce(r, "telefon", "Cod nepus: telefon lipsă la " + nr,
        "Fișa pentru rezervarea " + nr + " nu are un număr de telefon valid, deci nu pot face codul (ultimele 6 cifre). " +
        "Scrie telefonul în coloana „Telefon” din foaie; codul se pune la rularea următoare.");
      return;
    }
    var code = digits.slice(-6);
    var id;
    try {
      id = ttlAddCode(ttlLockId(), code, ciCodeName(r), ciAt(r["Check-in"], CI_CHECKIN_HOUR), end);
    } catch (e) {
      // -3007 = codul există deja pe yală. Dacă e chiar codul nostru (pus la o rulare a cărei salvare în foaie
      // a eșuat), îl preluăm, fără să-l retrimitem oaspetelui.
      var found = /-3007\b/.test(String(e.message || e)) ? ciFindOwnCode(r, code) : null;
      if (found) {
        r["Cod pe yală"] = code + "# · id " + found + " · " + ciWindowLabel(r);
        if (!r["Cod trimis"]) r["Cod trimis"] = new Date();
        ciTouch(r);
        ciLog(ctx, "Cod găsit deja pe yală", nr, ciWindowLabel(r));
        return;
      }
      ciLog(ctx, "Cod nepus pe yală", nr, String(e.message || e).slice(0, 200));
      ciAlertOnce(r, "ttlock", "Codul pentru " + nr + " NU a putut fi pus pe yală",
        "Eroare TTLock: " + (e.message || e) + "\n\nReîncerc la fiecare 10 minute. Dacă gateway-ul din apartament e oprit, " +
        "pornește-l sau pune codul " + code + "# manual din aplicația TTLock (" + ciWindowLabel(r) + ").");
      return;
    }
    r["Cod pe yală"] = code + "# · id " + id + " · " + ciWindowLabel(r);
    ciTouch(r);
    ciLog(ctx, "Cod pus pe yală", nr, ciWindowLabel(r));
    ciSendCode(ctx, r, code);
  });
}

// Datele rezervării (sau ora de check-out din „Note”) s-au schimbat după ce s-a pus codul: se mută valabilitatea și
// oaspetele primește codul din nou.
function ciSyncCodeWindows(ctx) {
  ctx.active.rows.forEach(function (r) {
    var id = ciCodeId(r);
    if (!id || r["Cod șters"] || String(r["Cod pe yală"]).indexOf(ciWindowLabel(r)) >= 0) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r["Check-in"]) || !/^\d{4}-\d{2}-\d{2}$/.test(r["Check-out"])) return;
    var code = String(r["Cod pe yală"]).slice(0, 6);
    var backup = / · REZERVĂ$/.test(String(r["Cod pe yală"]));   // codul de rezervă își păstrează eticheta
    try {
      ttlChangeCode(ttlLockId(), id, ciAt(r["Check-in"], CI_CHECKIN_HOUR), ciOutAt(r));
    } catch (e) {
      ciAlertOnce(r, "schimbare", "Valabilitatea codului pentru " + r["Nr. rezervare"] + " NU s-a putut muta",
        "Eroare TTLock: " + (e.message || e) + ". Modifică manual codul " + code + "# în aplicația TTLock: " + ciWindowLabel(r) + ".");
      return;
    }
    r["Cod pe yală"] = code + "# · id " + id + " · " + ciWindowLabel(r) + (backup ? " · REZERVĂ" : "");
    ciTouch(r);
    ciLog(ctx, "Valabilitate cod mutată", r["Nr. rezervare"], ciWindowLabel(r));
    ciSendCode(ctx, r, code);
  });
}

// Cu o zi înainte de sosire, de la 10:00 (sau imediat, la o rezervare de ultim moment): linkul spre fișă.
// Booking nu ne dă e-mailul oaspetelui: dacă Mircea a pus adresa Booking (…@guest.booking.com), pleacă acolo un e-mail
// TEXT (RO + EN), oricând o adaugă până la cod; altfel rămâne mesajul programat din Extranet (doar se notează).
function ciSendFormLinks(ctx) {
  ctx.active.rows.forEach(function (r) {
    if (r["Fișă primită"] || r["Stare"] === CI_STATE_CANCELLED) return;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r["Check-in"])) return;
    if (ctx.now < ciAt(ciAddDays(r["Check-in"], -1), CI_FORM_SEND_HOUR)) return;
    if (ctx.now >= (r["Check-out"] ? ciOutAt(r) : ciAt(r["Check-in"], CI_CHECKOUT_HOUR))) return;
    if (r["Sursă"] === "Booking") {
      var alias = ciBookingAlias(r);
      if (alias && !ciHasFlag(r, "alias-fisa") && !r["Cod pe yală"]) {
        var t = ciMailGuestText(alias, "Fișa de cazare · Registration form – " + BRAND + " · " +
                                rangeShort(r["Check-in"], r["Check-out"] || r["Check-in"]), ciBookingFormText(r, ctx));
        ciMarkOnce(r, "alias-fisa");
        r["Link fișă trimis"] = new Date();
        ciTouch(r);
        ciLog(ctx, "Link fișă trimis", r["Nr. rezervare"], t ? "MOD TEST: la proprietar" : "pe adresa Booking " + alias);
      } else if (!r["Link fișă trimis"]) {
        r["Link fișă trimis"] = "prin mesajul programat din Booking";
        ciTouch(r);
      }
      return;
    }
    if (r["Sursă"] === "Airbnb") {   // fișa pleacă prin mesajul programat din Airbnb („Informatii oaspeti”, cu o zi înainte, 10:00)
      // Cu adresa de răspuns a oaspetelui: încă un mesaj, direct în conversație, cu o zi înainte (sau imediat, dacă
      // oaspetele scrie mai târziu), până la cod — ca la Booking.
      if (ciAirbnbReplyTo(r) && !ciHasFlag(r, "airbnb-fisa") && !r["Cod pe yală"]) {
        ciAirbnbSend(ctx, r, "airbnb-fisa", "Fișa de cazare · Registration form – " + BRAND + " · " +
                     rangeShort(r["Check-in"], r["Check-out"] || r["Check-in"]), ciBookingFormText(r, ctx, true), "Link fișă trimis");
        r["Link fișă trimis"] = new Date();
        ciTouch(r);
      } else if (!r["Link fișă trimis"]) {
        r["Link fișă trimis"] = "prin mesajul programat din Airbnb";
        ciTouch(r);
      }
      return;
    }
    if (r["Link fișă trimis"]) return;
    if (!r["E-mail"]) {
      ciAlertOnce(r, "fara-email", "Link fișă netrimis: " + r["Nr. rezervare"] + " nu are e-mail",
        "Trimite-i oaspetelui linkul spre fișa de cazare: " + CI_FORM_PUBLIC);
      return;
    }
    var test = ciMailGuest(r["E-mail"], "Completează fișa de cazare · sosire " + rangeShort(r["Check-in"], r["Check-out"] || r["Check-in"]),
                           ciFormText(r), ciFormHtml(r));
    r["Link fișă trimis"] = new Date();
    ciTouch(r);
    ciLog(ctx, "Link fișă trimis", r["Nr. rezervare"], test ? "MOD TEST: la proprietar" : r["E-mail"]);
  });
}

// În ziua sosirii, de la 13:00: dacă fișa nu e completată, îi amintim oaspetelui s-o completeze.
// Site (avem e-mail): reminder direct oaspetelui. Booking (fără e-mail): text gata de lipit în chat, la proprietar.
// Airbnb: text gata de lipit în conversația Airbnb (butonul „Conversația Airbnb” din Telegram / panou duce acolo).
// Dacă fișa a venit, dar codul tot nu e pus (eroare TTLock), te anunț o singură dată.
function ciArrivalReminders(ctx) {
  ctx.active.rows.forEach(function (r) {
    if (r["Check-in"] !== ctx.today || r["Cod pe yală"] || r["Stare"] === CI_STATE_CANCELLED) return;
    if (ctx.now < ciAt(ctx.today, CI_REMIND_HOUR)) return;
    // Rezervare de ultim moment: oaspetele are 2 ore să completeze fișa înainte de reminder.
    if (ciIsDate(r["Link fișă trimis"]) && ctx.now < r["Link fișă trimis"].getTime() + 2 * 3600000) return;

    if (r["Fișă primită"]) {   // fișa e completă, dar codul nu s-a pus (eroare TTLock) — detaliile sunt în Jurnal
      ciAlertOnce(r, "sosire-fara-cod", "Sosire azi fără cod: " + (r["Nume"] || r["Nr. rezervare"]),
        "Rezervarea " + r["Nr. rezervare"] + " sosește azi și are fișa completată, dar codul NU e pus pe yală (vezi Jurnalul). " +
        "Reîncerc la fiecare 10 minute; dacă până la ora 16:00 tot nu reușesc, pun automat un cod de rezervă.");
      return;
    }

    if (r["Sursă"] === "Booking") {
      var alias = ciBookingAlias(r);
      if (alias && !ciHasFlag(r, "alias-reminder")) {
        var t = ciMailGuestText(alias, "Fișa de cazare · Registration form – " + BRAND,
                                ciReminderChatText("ro") + "\n\n" + ciReminderChatText("en"));
        ciMarkOnce(r, "alias-reminder");
        ciLog(ctx, "Reminder fișă trimis", r["Nr. rezervare"], t ? "MOD TEST: la proprietar" : "pe adresa Booking " + alias);
      }
      ciAlertOnce(r, "reminder-fisa",
        (alias ? "Reminder fișă trimis pe adresa Booking: " : "Reminder fișă de trimis în Booking: ") + (r["Nume"] || r["Nr. rezervare"]),
        "Rezervarea " + r["Nr. rezervare"] + " sosește azi, dar fișa de cazare nu e completată. " +
        (alias ? "Am trimis mesajul de mai jos direct pe adresa Booking a oaspetelui (" + alias + "). Verifică în Extranet că apare în conversație; dacă nu, lipește-l tu în chat. "
               : "Trimite-i oaspetelui, din chatul Booking, mesajul de mai jos. ") +
        "Dacă până la ora 16:00 tot nu o completează, pun automat pe yală un cod de rezervă" + (alias ? " și i-l trimit tot pe adresa Booking.\n\n" : " și ți-l trimit (tot de lipit în chat).\n\n") +
        "— RO —\n" + ciReminderChatText("ro") + "\n\n— EN —\n" + ciReminderChatText("en"));
      return;
    }

    if (r["Sursă"] === "Airbnb") {
      var reply = ciAirbnbReplyTo(r);
      if (reply && !ciHasFlag(r, "airbnb-reminder")) {
        ciAirbnbSend(ctx, r, "airbnb-reminder", "Fișa de cazare · Registration form – " + BRAND,
                     ciReminderChatText("ro") + "\n\n" + CI_TEXT_SEPARATOR + "\n\n" + ciReminderChatText("en"), "Reminder fișă trimis");
      }
      ciAlertOnce(r, "reminder-fisa",
        (reply ? "Reminder fișă trimis în conversația Airbnb: " : "Reminder fișă de trimis în Airbnb: ") + (r["Nume"] || r["Nr. rezervare"]),
        "Rezervarea Airbnb " + r["Nr. rezervare"] + " sosește azi, dar fișa de cazare nu e completată. " +
        (reply ? "Am trimis mesajul de mai jos direct în conversația Airbnb (pe adresa de răspuns a oaspetelui). Verifică acolo că a apărut; dacă nu, lipește-l tu. "
               : "Trimite-i oaspetelui, în conversația Airbnb, mesajul de mai jos (în limba lui). ") +
        "Dacă până la ora 16:00 tot nu o completează, pun automat pe yală un cod de rezervă" +
        (reply ? " și i-l trimit tot în conversația Airbnb.\n\n" : " și ți-l trimit, tot de lipit în conversație.\n\n") +
        "— RO —\n" + ciReminderChatText("ro") + "\n\n— EN —\n" + ciReminderChatText("en"));
      return;
    }

    if (!r["E-mail"]) {
      ciAlertOnce(r, "reminder-fisa", "Reminder fișă: " + r["Nr. rezervare"] + " nu are e-mail",
        "Rezervarea sosește azi și nu are fișa completată, dar nu am e-mailul oaspetelui. Trimite-i linkul: " + CI_FORM_PUBLIC);
      return;
    }
    if (ciHasFlag(r, "reminder-fisa")) return;
    var test = ciMailGuest(r["E-mail"], "Reminder: completează fișa de cazare · azi sosești la " + BRAND,
                           ciFormText(r), ciFormHtml(r));
    ciMarkOnce(r, "reminder-fisa");
    ciLog(ctx, "Reminder fișă trimis", r["Nr. rezervare"], test ? "MOD TEST: la proprietar" : r["E-mail"]);
  });
}

// În ziua sosirii, de la 16:00: dacă fișa tot nu a venit, pun un cod de rezervă aleator pe yală (nu știm telefonul).
// Oaspetele îl primește ca de obicei (site: e-mail; Booking: text de lipit în chat, la proprietar; Airbnb: text de lipit
// în conversația Airbnb, la proprietar). Fișa rămâne de completat.
function ciBackupCodes(ctx) {
  ctx.active.rows.forEach(function (r) {
    if (r["Check-in"] !== ctx.today || r["Cod pe yală"] || r["Fișă primită"] || r["Stare"] === CI_STATE_CANCELLED) return;
    if (ctx.now < ciAt(ctx.today, CI_CHECKIN_HOUR)) return;
    // Rezervare de ultim moment (link trimis azi): 2 ore de la trimitere înainte de codul de rezervă.
    if (ciIsDate(r["Link fișă trimis"]) && ctx.now < r["Link fișă trimis"].getTime() + 2 * 3600000) return;
    var nr = r["Nr. rezervare"];
    if (!/^\d{4}-\d{2}-\d{2}$/.test(r["Check-out"])) {
      ciAlertOnce(r, "rezerva-fara-plecare", "Cod de rezervă nepus: " + nr + " fără dată de plecare",
        "Rezervarea " + nr + " sosește azi fără fișă, dar nu are data plecării în foaie, deci nu știu până când să fie valabil codul de rezervă.");
      return;
    }
    var end = ciOutAt(r);
    if (end <= ctx.now) return;
    var lockId, code, id;
    try {
      lockId = ttlLockId();
      var used = (ttlCall("/v3/lock/listKeyboardPwd", { lockId: lockId, pageNo: 1, pageSize: 100 }).list || [])
        .map(function (c) { return String(c.keyboardPwd); });
      do { code = String(Math.floor(100000 + Math.random() * 900000)); } while (used.indexOf(code) >= 0);
      id = ttlAddCode(lockId, code, ciCodeName(r) + " rezervă", ciAt(r["Check-in"], CI_CHECKIN_HOUR), end);
    } catch (e) {
      ciLog(ctx, "Cod de rezervă nepus", nr, String(e.message || e).slice(0, 200));
      ciAlertOnce(r, "rezerva-ttlock", "Codul de rezervă pentru " + nr + " NU a putut fi pus pe yală",
        "Eroare TTLock: " + (e.message || e) + "\n\nReîncerc la fiecare 10 minute. Dacă gateway-ul e oprit, pune manual din aplicația TTLock " +
        "un cod de 6 cifre (" + ciWindowLabel(r) + ") și trimite-l oaspetelui.");
      return;
    }
    r["Cod pe yală"] = code + "# · id " + id + " · " + ciWindowLabel(r) + " · REZERVĂ";
    ciTouch(r);
    ciLog(ctx, "Cod de rezervă pus pe yală", nr, ciWindowLabel(r));
    if (r["Sursă"] === "Booking" || !r["E-mail"]) {
      var alias = ciBookingAlias(r);
      if (alias) {
        var t = ciMailGuestText(alias, "Codul de acces · Door code – " + BRAND,
                                ciBackupChatText("ro", code, r) + "\n\n" + ciBackupChatText("en", code, r));
        ciLog(ctx, "Cod de rezervă trimis", nr, t ? "MOD TEST: la proprietar" : "pe adresa Booking " + alias);
      }
      var airbnb = r["Sursă"] === "Airbnb", reply = ciAirbnbReplyTo(r);
      if (reply) {
        ciAirbnbSend(ctx, r, "airbnb-rezerva", "Codul de acces · Door code – " + BRAND,
                     ciBackupChatText("ro", code, r) + "\n\n" + CI_TEXT_SEPARATOR + "\n\n" + ciBackupChatText("en", code, r), "Cod de rezervă trimis");
      }
      ciAlertOnce(r, "rezerva-trimite",
        (alias ? "Cod de rezervă trimis pe adresa Booking: " : reply ? "Cod de rezervă trimis în conversația Airbnb: "
               : airbnb ? "Cod de rezervă de trimis în Airbnb: " : "Cod de rezervă de trimis oaspetelui: ") + (r["Nume"] || nr),
        "Fișa nu a fost completată până la ora 16:00, așa că am pus pe yală un cod de rezervă: " + code + "#  (" + ciWindowLabel(r) + ").\n" +
        (alias ? "L-am trimis direct pe adresa Booking a oaspetelui (" + alias + "). Verifică în Extranet că apare în conversație; dacă nu, lipește-i tu mesajul de mai jos."
               : reply ? "L-am trimis direct în conversația Airbnb (pe adresa de răspuns a oaspetelui). Verifică acolo că a apărut; dacă nu, lipește-i tu mesajul de mai jos."
               : r["Sursă"] === "Booking" ? "Trimite-i din chatul Booking mesajul de mai jos."
               : airbnb ? "Trimite-i oaspetelui, în conversația Airbnb, mesajul de mai jos (în limba lui)." : "Trimite-i oaspetelui mesajul de mai jos.") + "\n\n" +
        "— RO —\n" + ciBackupChatText("ro", code, r) + "\n\n— EN —\n" + ciBackupChatText("en", code, r));
      r["Cod trimis"] = new Date();
      ciTouch(r);
      return;
    }
    ciSendCode(ctx, r, code);
  });
}

// Reminder de lipit în chatul Booking (fișa necompletată).
function ciReminderChatText(lang) {
  if (lang === "en") {
    return "Hello! To receive your door code for apartment A13, please complete the registration form (mandatory): " + CI_FORM_PUBLIC +
      " The code is sent to the e-mail you enter there, a few minutes after you submit the form, and works from 4:00 pm today. Thank you!";
  }
  return "Bună ziua! Pentru a primi codul de acces la ușa apartamentului A13, vă rugăm să completați fișa de cazare (obligatorie): " + CI_FORM_PUBLIC +
    " Codul vă vine pe e-mailul trecut în fișă, la câteva minute după completare, și funcționează de la ora 16:00. Mulțumim!";
}

// Codul de rezervă (fișa tot necompletată la ora 16:00): de lipit în chatul Booking sau trimis pe adresa Booking.
// Oaspeții confundau yala cu cutiuța cu cifru de lângă ușă (4 cifre, cheia de rezervă) → se spune explicit.
function ciBackupChatText(lang, code, r) {
  if (lang === "en") {
    return "Hello! The access code for apartment A13 is " + code + "#. Touch the keypad of the electronic lock on the apartment door with your finger " +
      "so the digits light up, then enter the 6 digits and #. Do not enter it on the small key box next to the door (that one is for emergencies only). " +
      "The code works from 4:00 pm today until " + (r ? ciOutLabelEn(r) : "11:00 am") + " on departure day. Please still complete the registration form (mandatory): " + CI_FORM_PUBLIC;
  }
  return "Bună ziua! Codul de acces în apartamentul A13 este " + code + "#. Atingeți cu degetul tastatura yalei electronice de pe ușa apartamentului, " +
    "ca să se aprindă cifrele, apoi tastați cele 6 cifre și #. Nu îl introduceți în cutiuța cu cifru de lângă ușă (aceea e doar pentru urgențe). " +
    "Codul funcționează de la ora 16:00 azi până la ora " + (r ? ciOutLabel(r) : "11:00") + " în ziua plecării. Vă rugăm totuși să completați fișa de cazare (obligatorie): " + CI_FORM_PUBLIC;
}

// Cu 2 zile înainte de sosire, de la 09:00: dacă rezervarea Booking nu are încă adresa Booking, te anunț o dată
// (Telegram + e-mail), ca mesajul cu fișa să poată pleca a doua zi la 10:00.
function ciBookingEmailReminders(ctx) {
  ctx.active.rows.forEach(function (r) {
    if (!ciNeedsBookingEmail(ctx, r)) return;
    var cin = r["Check-in"], nr = r["Nr. rezervare"];
    var when = cin === ctx.today ? "azi" : cin === ciAddDays(ctx.today, 1) ? "mâine" : weekday(cin) + ", " + longDate(cin);
    ciAlertOnce(r, "alias-lipsa", "Adaugă adresa Booking: " + nr + " (sosire " + cin.slice(8, 10) + "." + cin.slice(5, 7) + ")",
      "Rezervarea Booking " + nr + " sosește " + when + ". Ca mesajul cu fișa de cazare să plece automat " +
      (cin > ciAddDays(ctx.today, 1) ? "cu o zi înainte, la 10:00," : "cât mai repede") + " pe adresa Booking a oaspetelui, adaug-o: " +
      "lipește-o aici, în chatul botului, sau în panou, pe cardul rezervării. O găsești în Extranet (rezervarea → e-mail) sau în Pulse, " +
      "de forma nume.123456@guest.booking.com. Fără ea rămâne doar mesajul programat din dimineața sosirii.");
  });
}

// Rezervare Booking care ar avea nevoie acum de adresa Booking: fără adresă, fișă și cod, de la 2 zile înainte de
// sosire (09:00) până în ziua sosirii la 16:00. Aceeași regulă pentru amintire, panou și culoarea din foaie.
function ciNeedsBookingEmail(ctx, r) {
  if (r["Sursă"] !== "Booking" || r["Stare"] === CI_STATE_CANCELLED) return false;
  if (ciBookingAlias(r) || r["Fișă primită"] || r["Cod pe yală"]) return false;
  var cin = r["Check-in"];
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cin) || cin < ctx.today) return false;
  return ctx.now >= ciAt(ciAddDays(cin, -CI_ALIAS_REMIND_DAYS), CI_ALIAS_REMIND_HOUR) && ctx.now < ciAt(cin, CI_CHECKIN_HOUR);
}

// Adresa Booking din rând, doar dacă e validă („” altfel).
function ciBookingAlias(r) {
  var v = String(r[CI_BOOKING_EMAIL] || "").trim().toLowerCase();
  return CI_BOOKING_EMAIL_RE.test(v) ? v : "";
}

// Pune adresa Booking a unei rezervări (din panou sau din Telegram). Scrie doar celula, sub lacătul scriptului, ca
// sincronizarea automată să nu o suprascrie. După ce a plecat mesajul cu fișa, adresa se mai schimbă doar din foaie.
function ciSetBookingEmail(nr, email, via) {
  email = String(email || "").trim().toLowerCase();
  nr = String(nr || "").trim();
  if (!CI_BOOKING_EMAIL_RE.test(email)) throw new Error("Adresa trebuie să fie de forma nume.123456@guest.booking.com.");
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error("Sincronizarea automată rulează chiar acum. Încearcă din nou peste un minut.");
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = ciEnsureSheet(ss, CI_SHEET, CI_HEADERS);
    var header = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
    var values = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, header.length).getValues() : [];
    var at = -1, row = {};
    values.forEach(function (v, i) { if (String(v[header.indexOf("Nr. rezervare")]).trim() === nr) at = i; });
    if (at < 0) throw new Error("Nu găsesc rezervarea " + nr + " în foaia „Rezervări”.");
    header.forEach(function (h, k) { row[h] = ciNormCell(h, values[at][k]); });
    var today = Utilities.formatDate(new Date(), CI_TZ, "yyyy-MM-dd");
    if (row["Sursă"] !== "Booking") throw new Error("Rezervarea " + nr + " nu e de pe Booking.");
    if (row["Stare"] === CI_STATE_CANCELLED) throw new Error("Rezervarea " + nr + " e anulată.");
    if (/^\d{4}-\d{2}-\d{2}$/.test(row["Check-out"]) && row["Check-out"] < today) throw new Error("Sejurul " + nr + " s-a încheiat.");
    var prev = ciBookingAlias(row);
    if (prev && prev !== email && ciHasFlag(row, "alias-fisa")) {
      throw new Error("Mesajul cu fișa a plecat deja pe " + prev + ". Adresa se mai poate schimba doar din foaia „Rezervări”.");
    }
    if (prev !== email) {
      sh.getRange(at + 2, header.indexOf(CI_BOOKING_EMAIL) + 1).setValue(email);
      var ctx = { ss: ss, events: [] };
      ciLog(ctx, prev ? "Adresă Booking schimbată" : "Adresă Booking adăugată", nr, email + " (din " + via + ")");
      ciAppendLog(ctx);
      SpreadsheetApp.flush();
    }
    return { nr: nr, checkin: row["Check-in"], checkout: row["Check-out"], email: email, changed: prev !== email };
  } finally {
    lock.releaseLock();
  }
}

// Rezervările Booking viitoare (sau de azi) fără adresă Booking, în ordinea sosirii (pentru Telegram).
function ciBookingEmailCandidates() {
  var today = Utilities.formatDate(new Date(), CI_TZ, "yyyy-MM-dd");
  return ciLoadTable(SpreadsheetApp.getActiveSpreadsheet(), CI_SHEET, CI_HEADERS).rows.filter(function (r) {
    return r["Sursă"] === "Booking" && r["Stare"] !== CI_STATE_CANCELLED && !ciBookingAlias(r) &&
           /^\d{4}-\d{2}-\d{2}$/.test(r["Check-in"]) && r["Check-in"] >= today;
  }).sort(function (a, b) { return String(a["Check-in"]).localeCompare(String(b["Check-in"])); });
}

// În ziua plecării, de la 12:00 (sau la o oră după un check-out mai târziu): codul se șterge de pe yală.
function ciDeleteExpiredCodes(ctx) {
  ctx.active.rows.forEach(function (r) {
    if (!ciCodeId(r) || r["Cod șters"] || !/^\d{4}-\d{2}-\d{2}$/.test(r["Check-out"])) return;
    if (ctx.now < ciDeleteAt(r)) return;
    ciDeleteCodeNow(ctx, r, "după plecare");
  });
}

// Șterge codul rezervării de pe yală (plecare sau anulare). O eroare nu oprește restul: te anunț și reîncerc.
function ciDeleteCodeNow(ctx, r, reason) {
  var id = ciCodeId(r);
  if (!id || r["Cod șters"]) return;
  try {
    ttlDeleteCode(ttlLockId(), id);
  } catch (e) {
    ciLog(ctx, "Cod neșters", r["Nr. rezervare"], String(e.message || e).slice(0, 200));
    ciAlertOnce(r, "stergere", "Codul pentru " + r["Nr. rezervare"] + " NU s-a putut șterge de pe yală",
      "Eroare TTLock: " + (e.message || e) + " (" + reason + "). Reîncerc la fiecare 10 minute; îl poți șterge și din aplicația TTLock: " +
      String(r["Cod pe yală"]).slice(0, 7) + ".");
    return;
  }
  r["Cod șters"] = new Date();
  ciTouch(r);
  ciLog(ctx, "Cod șters de pe yală", r["Nr. rezervare"], reason);
}

function ciCodeId(r) { return (String(r["Cod pe yală"] || "").match(/id (\d+)/) || [])[1] || ""; }

// keyboardPwdId-ul codului `code` de pe yală, dacă are exact numele pe care l-ar pune scriptul pentru rezervarea r
// (adică l-am pus noi); altfel null. Dacă valabilitatea diferă, o mută pe cea a rezervării.
function ciFindOwnCode(r, code) {
  var lockId = ttlLockId();
  var hit = (ttlCall("/v3/lock/listKeyboardPwd", { lockId: lockId, pageNo: 1, pageSize: 100 }).list || [])
    .filter(function (c) { return String(c.keyboardPwd) === code && String(c.keyboardPwdName || "") === ciCodeName(r); })[0];
  if (!hit) return null;
  var start = ciAt(r["Check-in"], CI_CHECKIN_HOUR), end = ciOutAt(r);
  if (Number(hit.startDate) !== start || Number(hit.endDate) !== end) ttlChangeCode(lockId, hit.keyboardPwdId, start, end);
  return String(hit.keyboardPwdId);
}

function ciCodeName(r) {
  return ("A13 " + (r["Nume"] || r["Nr. rezervare"]) + " " + r["Check-in"].slice(8, 10) + "." + r["Check-in"].slice(5, 7)).slice(0, 40);
}

// „28.10 16:00 – 04.11 11:00” (ora plecării = a rezervării, ciOut)
function ciWindowLabel(r) {
  function d(iso) { return iso.slice(8, 10) + "." + iso.slice(5, 7); }
  return d(r["Check-in"]) + " " + ciPad(CI_CHECKIN_HOUR) + ":00 – " + d(r["Check-out"]) + " " + ciOutLabel(r);
}

// Ora de plecare a rezervării → { h, m }. Implicit CI_CHECKOUT_HOUR (11:00). Altă oră se scrie în „Note”, ca parte
// separată (despărțită cu „;”): „Check-out Airbnb: 12:00” (o pune ciAirbnbNew din e-mailul Airbnb) sau „Check-out: 13:00”
// (check-out târziu aprobat, scris de mână). Contează ultima; ore acceptate 06:00–20:59. Codul de pe yală, ștergerea lui
// și textele pentru oaspete folosesc ora aceasta; o schimbare după ce codul e pus mută valabilitatea (ciSyncCodeWindows).
function ciOut(r) {
  var out = { h: CI_CHECKOUT_HOUR, m: 0 };
  String(r && r["Note"] || "").split(";").forEach(function (part) {
    var m = part.match(/^\s*check-?out(?:\s+airbnb)?\s*:\s*(\d{1,2})[:.](\d{2})\s*$/i);
    if (m && +m[1] >= 6 && +m[1] <= 20 && +m[2] < 60) out = { h: +m[1], m: +m[2] };
  });
  return out;
}

function ciOutLabel(r) { var o = ciOut(r); return ciPad(o.h) + ":" + ciPad(o.m); }            // „11:00”

// „11:00 am” / „12:00 pm” / „1:30 pm” (textele în engleză)
function ciOutLabelEn(r) {
  var o = ciOut(r), h = o.h % 12 || 12;
  return h + ":" + ciPad(o.m) + (o.h < 12 ? " am" : " pm");
}

// Momentul plecării (ms): ziua de check-out, la ora rezervării. Rezervare fără dată de plecare → NaN.
function ciOutAt(r) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r["Check-out"] || ""))) return NaN;
  var o = ciOut(r);
  return ciAt(r["Check-out"], o.h) + o.m * 60000;
}

// Când se șterge codul: la CI_DELETE_HOUR în ziua plecării sau la o oră după check-out, dacă acesta e mai târziu.
function ciDeleteAt(r) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(r["Check-out"] || ""))) return NaN;
  return Math.max(ciAt(r["Check-out"], CI_DELETE_HOUR), ciOutAt(r) + 3600000);
}

// Momentul (ms) pentru ziua iso la ora dată, ora României (vară +3, iarnă +2).
function ciAt(iso, hour) {
  var p = iso.split("-");
  var z = Utilities.formatDate(new Date(Date.UTC(+p[0], +p[1] - 1, +p[2], 12)), CI_TZ, "Z");  // „+0300”
  var offMin = (z.charAt(0) === "-" ? -1 : 1) * (Number(z.substr(1, 2)) * 60 + Number(z.substr(3, 2)));
  return Date.UTC(+p[0], +p[1] - 1, +p[2], hour) - offMin * 60000;
}

// Fișa cu datele sejurului deja completate (doar datele: nume/telefon/e-mail nu se pun în link).
function ciFormLink(r) {
  var v = {};
  if (r["Check-in"]) v.date_2 = r["Check-in"];
  if (r["Check-out"]) v.date_3 = r["Check-out"];
  return CI_FORM_EMBED + "&defaultValues=" + encodeURIComponent(JSON.stringify(v));
}

/* ---------- e-mailuri ---------- */

function ciTestMode() { return PropertiesService.getScriptProperties().getProperty(CI_TEST_MODE_PROPERTY) !== "0"; }

// E-mail pentru oaspete. În mod test (implicit) pleacă doar la proprietar, cu destinatarul real în subiect.
function ciMailGuest(to, subject, text, html) {
  var owner = Session.getEffectiveUser().getEmail();
  if (ciTestMode()) {
    MailApp.sendEmail(owner, "[TEST → " + to + "] " + subject,
      "MOD TEST: acest e-mail ar fi plecat la " + to + ".\n\n" + text,
      { name: BRAND + " (test)", htmlBody: html.replace(/(<body[^>]*>)/i, "$1" + ciTestBanner(to)) });
    return true;
  }
  MailApp.sendEmail(to, subject, text, { name: BRAND, replyTo: owner, htmlBody: html });
  return false;
}

function ciAlertOwner(subject, text) {
  if (typeof tgAlert === "function") tgAlert(subject, text);   // telegram.gs: întâi pe telefon (nu aruncă erori)
  MailApp.sendEmail(Session.getEffectiveUser().getEmail(), "[Check-in A13] " + subject, text, { name: "Check-in " + BRAND });
}

// Alertă o singură dată pe rezervare și tip (coloana „Alerte”). La Airbnb se adaugă linkul conversației (în Telegram
// devine butonul „Conversația Airbnb”).
function ciAlertOnce(r, key, subject, text) {
  if (ciHasFlag(r, key)) return;
  ciAlertOwner(subject, text + "\n\nRezervarea: " + r["Nr. rezervare"] + " (" + r["Sursă"] + "), " + r["Check-in"] + " → " + r["Check-out"] +
               ciAirbnbThreadLine(r));
  ciMarkOnce(r, key);
}

// „\nConversația Airbnb: https://www.airbnb.com.ro/hosting/thread/…” pentru o rezervare Airbnb cu linkul conversației; altfel „”.
function ciAirbnbThreadLine(r) {
  var link = String(r["Link"] || "");
  return r["Sursă"] === "Airbnb" && /^https:\/\/www\.airbnb\.[a-z.]+\/hosting\/thread\/\d+$/.test(link) ? "\nConversația Airbnb: " + link : "";
}

// Coloana „Alerte” ține ce s-a trimis deja (alerte și reminder-e), ca să nu se repete la fiecare rulare.
function ciHasFlag(r, key) {
  return (";" + String(r["Alerte"] || "") + ";").indexOf(";" + key + ";") >= 0;
}

// Marchează o acțiune ca făcută o singură dată pe rezervare. Întoarce true la prima dată, false dacă era deja marcată.
function ciMarkOnce(r, key) {
  if (ciHasFlag(r, key)) return false;
  r["Alerte"] = r["Alerte"] ? r["Alerte"] + ";" + key : key;
  ciTouch(r);
  return true;
}

// Codul pleacă pe e-mailul din fișă (cu design) și, la Booking, și ca text pe adresa Booking (apare în conversația
// din Extranet), ca oaspetele să-l primească sigur. Airbnb: copia text pleacă în conversația Airbnb, pe adresa de
// răspuns a oaspetelui; dacă oaspetele n-a scris încă (fără adresă), primești textul gata de lipit în conversație.
function ciSendCode(ctx, r, code) {
  var alias = r["Sursă"] === "Booking" ? ciBookingAlias(r) : "";
  var airbnb = r["Sursă"] === "Airbnb", reply = ciAirbnbReplyTo(r);
  if (!r["E-mail"] && !alias && !reply) {
    if (airbnb) { ciAirbnbCodePaste(r, code); return; }
    ciAlertOnce(r, "cod-fara-email", "Cod pus, dar fără e-mail: " + r["Nr. rezervare"],
      "Codul " + code + "# e pe yală (" + ciWindowLabel(r) + "), dar nu am adresa de e-mail a oaspetelui. Trimite-i-l tu.");
    return;
  }
  var subject = "Codul de acces · " + BRAND + " · " + rangeShort(r["Check-in"], r["Check-out"]);
  var test = false, to = [];
  if (r["E-mail"]) {
    test = ciMailGuest(r["E-mail"], subject, ciCodeText(r, code), ciCodeHtml(r, code));
    to.push(r["E-mail"]);
  }
  if (alias) {
    test = ciMailGuestText(alias, "Codul de acces · Door code – " + BRAND + " · " + rangeShort(r["Check-in"], r["Check-out"]),
                           ciBookingCodeText(r, code)) || test;
    to.push("adresa Booking " + alias);
  }
  if (reply) {
    test = ciAirbnbSend(ctx, r, "airbnb-cod", "Codul de acces · Door code – " + BRAND + " · " + rangeShort(r["Check-in"], r["Check-out"]),
                        ciBookingCodeText(r, code, true), "Cod trimis", true) || test;
    to.push("conversația Airbnb");
  }
  if (airbnb && !reply) ciAirbnbCodePaste(r, code);
  else if (!test) ciAlertOwner("Cod trimis: " + (r["Nume"] || r["Nr. rezervare"]),
    "Codul " + code + "# (" + ciWindowLabel(r) + ") a fost pus pe yală și trimis la " + to.join(" și pe ") + ".");
  r["Cod trimis"] = new Date();
  ciTouch(r);
  ciLog(ctx, "Cod trimis", r["Nr. rezervare"], test ? "MOD TEST: la proprietar" : to.join(" + "));
}

// E-mail TEXT pentru oaspete (adresa Booking: fără design, ca un mesaj Booking). În mod test pleacă la proprietar.
function ciMailGuestText(to, subject, text) {
  var owner = Session.getEffectiveUser().getEmail();
  if (ciTestMode()) {
    MailApp.sendEmail(owner, "[TEST → " + to + "] " + subject,
      "MOD TEST: acest e-mail (text simplu) ar fi plecat la " + to + ".\n\n" + text, { name: BRAND + " (test)" });
    return true;
  }
  MailApp.sendEmail(to, subject, text, { name: BRAND, replyTo: owner });
  return false;
}

function ciTestBanner(to) {
  return '<div style="background:#fff6d9;border-bottom:3px solid #febb02;padding:12px 16px;font-family:Arial,sans-serif;font-size:14px;color:#7a5800;">' +
         '<strong>MOD TEST</strong> — în mod normal, acest e-mail ar fi plecat la <strong>' + esc(to) + '</strong>.</div>';
}

// „vineri, 23 octombrie 2026, ora 16:00, până sâmbătă, 24 octombrie 2026, ora 11:00” (ora plecării = a rezervării)
function ciStayLine(r) {
  return weekday(r["Check-in"]) + ", " + longDate(r["Check-in"]) + ", ora " + ciPad(CI_CHECKIN_HOUR) + ":00, până " +
         weekday(r["Check-out"]) + ", " + longDate(r["Check-out"]) + ", ora " + ciOutLabel(r);
}

// Butonul principal: pe toată lățimea, text centrat.
function ciButtonFull(href, label, bg, color) {
  return (
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:6px 0 8px;"><tr>' +
      '<td align="center" bgcolor="' + bg + '" style="background:' + bg + ';border-radius:10px;">' +
        '<a href="' + href + '" target="_blank" style="display:block;padding:15px 18px;font-family:' + FONT + ';font-size:16px;line-height:22px;' +
          'font-weight:700;color:' + color + ';text-align:center;text-decoration:none;border-radius:10px;">' + label + '</a>' +
      '</td></tr></table>'
  );
}

// Butoanele de contact: aceeași lățime, centrate, unul sub altul (la fel pe orice telefon), text pe un rând.
function ciContactButtons() {
  function btn(href, label, bg, color, border) {
    return (
      '<tr><td align="center" style="padding:0 0 10px;">' +
        '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:320px;"><tr>' +
          '<td align="center" bgcolor="' + bg + '" style="background:' + bg + ';border-radius:8px;' + (border ? 'border:1px solid ' + border + ';' : '') + '">' +
            '<a href="' + href + '" target="_blank" style="display:block;padding:13px 12px;font-family:' + FONT + ';font-size:15px;line-height:20px;' +
              'font-weight:700;color:' + color + ';text-align:center;white-space:nowrap;text-decoration:none;border-radius:8px;">' + label + '</a>' +
          '</td></tr></table>' +
      '</td></tr>'
    );
  }
  return (
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">' +
      btn(WHATSAPP_URL, "Scrie-ne pe WhatsApp", C.blueMid, C.white) +
      btn("tel:" + PHONE_TEL, "Sună: " + PHONE_DISPLAY, C.white, C.blueDark, C.blueDark) +
    '</table>'
  );
}

// „Apartamentul A13 Travel Concept din complexul Silver Mountain”
var CI_PLACE_HTML = "<strong>Apartamentul A13 Travel Concept</strong> din complexul <strong>Silver Mountain</strong>";
var CI_PLACE_TEXT = "Apartamentul A13 Travel Concept din complexul Silver Mountain";

function ciFormText(r) {
  return "Bună ziua" + (r["Nume"] ? ", " + firstName(r["Nume"]) : "") + "!\n\n" +
    "Sosirea la " + CI_PLACE_TEXT + " (Poiana Brașov) este " + weekday(r["Check-in"]) + ", " + longDate(r["Check-in"]) + ", după ora 16:00.\n\n" +
    "Vă rugăm să completați fișa de anunțare a sosirii (obligatorie, HG 237/2001); datele sejurului sunt deja completate:\n" +
    ciFormLink(r) + "\n\n" +
    "Imediat după completare primiți pe e-mail codul de acces al ușii și ghidul apartamentului.\n" +
    "Fiecare adult completează câte o fișă; pentru ceilalți: " + CI_FORM_PUBLIC + "\n\n" +
    "Întrebări? " + PHONE_DISPLAY + " · WhatsApp: " + WHATSAPP_URL + "\n\nCu drag,\nEchipa " + BRAND + "\n";
}

function ciFormHtml(r) {
  var link = ciFormLink(r);
  var inner =
    headerBar("Fișa de cazare") +
    bodyOpen() +
      eyebrow("Sosirea ta") +
      h1("Te așteptăm" + (r["Nume"] ? ", " + esc(firstName(r["Nume"])) : "") + "!") +
      p("Sosirea la " + CI_PLACE_HTML + " este <strong>" + esc(weekday(r["Check-in"])) + ", " +
        esc(longDate(r["Check-in"])) + "</strong>, după ora 16:00.") +
      p("Te rugăm să completezi <strong>fișa de anunțare a sosirii</strong> (obligatorie prin HG 237/2001). " +
        "Durează două minute, iar datele sejurului sunt deja completate.") +
      ciButtonFull(link, "Completează fișa de cazare", C.blueMid, C.white) +
      spacer(14) +
      noteBox("<strong style=\"color:" + C.blueDark + ";\">Imediat după completare</strong> primești pe e-mail codul de acces al ușii și ghidul apartamentului. " +
              "Fiecare adult completează câte o fișă: pentru ceilalți, folosiți " +
              '<a href="' + CI_FORM_PUBLIC + '" target="_blank" style="color:' + C.blueMid + ';text-decoration:underline;">fișa goală</a>.') +
      divider() +
      p("<strong style=\"color:" + C.blueDark + ";\">Ai întrebări?</strong> Răspunde la acest e-mail sau contactează-ne:", "margin-bottom:16px;text-align:center;") +
      ciContactButtons() +
      spacer(6) +
      p("Cu drag,<br><strong style=\"color:" + C.blueDark + ";\">Echipa " + esc(BRAND) + "</strong>", "margin:14px 0 0;") +
    bodyClose() +
    footer("Complex Silver Mountain · Poiana Brașov<br>Travel Concept International SRL · CUI RO15288158 · " +
           '<a href="mailto:travel@travelconcept.ro" style="color:' + C.headerSub + ';">travel@travelconcept.ro</a>');
  return layout("Completează fișa de cazare; după completare primești codul de acces al ușii.", inner);
}

function ciCodeText(r, code) {
  return "Bine ați venit" + (r["Nume"] ? ", " + firstName(r["Nume"]) : "") + "!\n\n" +
    "Codul de acces pentru ușa de la " + CI_PLACE_TEXT + ": " + code + "#\n" +
    "Cum intrați: atingeți cu degetul tastatura yalei electronice de pe ușa apartamentului (cifrele se aprind), tastați cele 6 cifre, apoi #.\n" +
    "Atenție: lângă ușă există și o cutiuță mică cu cifru de 4 cifre. Codul NU se introduce acolo: în ea e doar o cheie de rezervă pentru urgențe.\n" +
    "Valabil din " + ciStayLine(r) + ". După ora " + ciOutLabel(r) + ", în ziua plecării, codul nu mai funcționează.\n\n" +
    "Adresa: " + CI_ADDRESS + ". Intrarea în complex este liberă; ușa apartamentului A13 este pe holul de la etajul 1.\n" +
    "Traseu: " + CI_MAPS_URL + "\n\n" +
    "Ghidul apartamentului (Wi-Fi, parcare, aparate, recomandări în zonă): " + CI_GUIDE_URL + "\n\n" +
    "Întrebări? " + PHONE_DISPLAY + " · WhatsApp: " + WHATSAPP_URL + "\n\nVă dorim un sejur minunat!\nEchipa " + BRAND + "\n";
}

function ciCodeHtml(r, code) {
  var inner =
    headerBar("Check-in") +
    bodyOpen() +
      eyebrow("Codul de acces") +
      h1("Bine ai venit" + (r["Nume"] ? ", " + esc(firstName(r["Nume"])) : "") + "!") +
      p("Mulțumim pentru fișa de cazare. Acesta este codul pentru ușa de la " + CI_PLACE_HTML + ":") +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 14px;"><tr>' +
        '<td align="center" bgcolor="' + C.blueDark + '" style="background:' + C.blueDark + ';border-radius:12px;padding:22px 12px;' +
          'font-family:' + FONT + ';font-size:40px;line-height:46px;font-weight:800;letter-spacing:8px;color:' + C.white + ';">' + esc(code) + '#</td>' +
      '</tr></table>' +
      p("Atinge cu degetul tastatura <strong>yalei electronice</strong> de pe ușa apartamentului: cifrele se aprind. " +
        "Tastează cele 6 cifre, apoi <strong>#</strong>. Codul funcționează din " + esc(ciStayLine(r)) + ".") +
      warnBox("<strong>Atenție:</strong> lângă ușă există și o cutiuță mică cu cifru de 4 cifre. Codul tău <strong>nu</strong> se " +
              "introduce acolo: în ea e doar o cheie de rezervă pentru urgențe, iar cifrul ți-l dăm la telefon, dacă e nevoie.") +
      warnBox("<strong>La plecare:</strong> check-out până la ora " + ciOutLabel(r) + ". După această oră codul nu mai deschide ușa.") +
      sectionTitle("Cum ajungi") +
      p(esc(CI_ADDRESS) + ". Intrarea în complex este liberă; ușa apartamentului A13 este pe holul de la <strong>etajul 1</strong>.") +
      ciButtonFull(CI_MAPS_URL, "Deschide traseul în Google Maps", C.blueMid, C.white) +
      spacer(22) +
      sectionTitle("Ghidul apartamentului") +
      p("Wi-Fi, parcare, cum funcționează aparatele și recomandări în zonă — totul în ghid:") +
      ciButtonFull(CI_GUIDE_URL, "Deschide ghidul apartamentului", C.yellow, C.blueDark) +
      divider() +
      p("<strong style=\"color:" + C.blueDark + ";\">Ai nevoie de ajutor?</strong> Suntem la un mesaj distanță:", "margin-bottom:16px;text-align:center;") +
      ciContactButtons() +
      spacer(6) +
      p("Îți dorim un sejur minunat!<br><strong style=\"color:" + C.blueDark + ";\">Echipa " + esc(BRAND) + "</strong>", "margin:14px 0 0;") +
    bodyClose() +
    footer("Complex Silver Mountain · Poiana Brașov<br>Travel Concept International SRL · CUI RO15288158 · " +
           '<a href="mailto:travel@travelconcept.ro" style="color:' + C.headerSub + ';">travel@travelconcept.ro</a>');
  return layout("Codul de acces al ușii și ghidul apartamentului · valabil " + ciWindowLabel(r) + ".", inner);
}

/* ---------- mesajele TEXT pe adresa Booking (RO + EN; doar linkurile aprobate în Extranet) ---------- */

var CI_EN_DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
var CI_EN_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September",
                    "October", "November", "December"];
var CI_PHONE_INTL = "+40 744 332 234";
var CI_TEXT_SEPARATOR = "----------";

// „sâmbătă, 28 noiembrie” / „Saturday, 28 November” (+ anul, la cerere)
function ciRoDayMonth(iso, year) {
  var d = parseDay(iso);
  return weekday(iso) + ", " + d.getUTCDate() + " " + LUNI[d.getUTCMonth()] + (year ? " " + d.getUTCFullYear() : "");
}
function ciEnDayMonth(iso, year) {
  var d = parseDay(iso);
  return CI_EN_DAYS[d.getUTCDay()] + ", " + d.getUTCDate() + " " + CI_EN_MONTHS[d.getUTCMonth()] + (year ? " " + d.getUTCFullYear() : "");
}

// Cu o zi înainte de sosire: fișa și ghidul. airbnb = varianta pentru conversația Airbnb: fără numărul de telefon
// (Airbnb îl ascunde în mesaje), cu „scrieți-ne aici, în conversația Airbnb”.
function ciBookingFormText(r, ctx, airbnb) {
  var cin = r["Check-in"], tomorrow = cin === ciAddDays(ctx.today, 1), today = cin === ctx.today;
  var name = r["Nume"] ? firstName(String(r["Nume"])) : "";
  return [
    "Bună ziua" + (name ? ", " + name : "") + ",",
    "",
    "Vă așteptăm " + (tomorrow ? "mâine, " : today ? "astăzi, " : "") + ciRoDayMonth(cin, true) +
      ", la Apartamentul A13 Travel Concept din complexul Silver Mountain, Poiana Brașov. Check-in de la ora 16:00.",
    "",
    "1. Fișa de cazare (obligatorie)",
    "Vă rugăm să o completați înainte de a porni la drum, câte una pentru fiecare adult:",
    CI_FORM_PUBLIC,
    "Treceți corect adresa de e-mail și numărul de telefon: la câteva minute după completare vă trimitem automat, pe acel e-mail, " +
      "codul personal de acces. Codul are 6 cifre și se introduce pe yala electronică de pe ușa apartamentului (nu în cutiuța cu cifru " +
      "de lângă ușă). Funcționează " + (tomorrow ? "de mâine" : today ? "de azi" : "din ziua sosirii") +
      ", de la ora 16:00, până în ziua plecării, la ora " + ciOutLabel(r) + ".",
    "",
    "2. Ghidul apartamentului (sosire, parcare, Wi-Fi, reguli):",
    CI_GUIDE_URL,
    "",
    airbnb ? "Pentru orice întrebare, scrieți-ne aici, în conversația Airbnb (răspundem între 08:00 și 22:00)."
           : "Pentru orice întrebare: " + CI_PHONE_INTL + " (telefon / WhatsApp), între 08:00 și 22:00.",
    "",
    "Drum bun!",
    "Echipa " + BRAND,
    "",
    CI_TEXT_SEPARATOR,
    "",
    "Hello" + (name ? " " + name : "") + ",",
    "",
    "We look forward to welcoming you " + (tomorrow ? "tomorrow, " : today ? "today, " : "on ") + ciEnDayMonth(cin, true) +
      ", at Apartment A13 Travel Concept in the Silver Mountain complex, Poiana Brașov. Check-in from 4:00 pm.",
    "",
    "1. Registration form (required)",
    "Please fill it in before you set off, one for each adult:",
    CI_FORM_PUBLIC,
    "Please enter your e-mail address and phone number correctly: a few minutes after you submit the form, your personal access " +
      "code is sent automatically to that e-mail. The code has 6 digits and is entered on the electronic lock on the apartment door " +
      "(not on the small key box next to the door). It works " +
      (tomorrow ? "from 4:00 pm tomorrow" : today ? "from 4:00 pm today" : "from 4:00 pm on your arrival day") +
      " until " + ciOutLabelEn(r) + " on your departure day.",
    "",
    "2. Apartment guide (arrival, parking, Wi-Fi, house rules):",
    CI_GUIDE_URL,
    "",
    airbnb ? "Any questions? Just write to us here, in the Airbnb conversation (8 am – 10 pm)."
           : "Any questions: " + CI_PHONE_INTL + " (phone / WhatsApp), 8 am – 10 pm.",
    "",
    "Have a safe trip!",
    "The " + BRAND + " team"
  ].join("\n");
}

// După fișă: copia codului (pe e-mailul din fișă pleacă și varianta cu design). airbnb = fără numărul de telefon.
function ciBookingCodeText(r, code, airbnb) {
  var cin = r["Check-in"], cout = r["Check-out"], both = !!r["E-mail"];
  return [
    "Bună ziua,",
    "",
    "Mulțumim pentru fișa de cazare. Codul de acces în apartamentul A13 este:",
    "",
    code + "#",
    "",
    "Cum intrați:",
    "1. Apartamentul A13 este la etajul 1, în Corpul A al complexului Silver Mountain.",
    "2. Atingeți cu degetul tastatura yalei electronice de pe ușa apartamentului: cifrele se aprind.",
    "3. Tastați cele 6 cifre ale codului, apoi #. Ușa se descuie.",
    "",
    "Atenție: lângă ușă există și o cutiuță mică cu cifru de 4 cifre. Codul de mai sus NU se introduce acolo. În cutiuță este doar " +
      "o cheie de rezervă pentru urgențe, iar cifrul ei vi-l dăm la telefon, dacă e nevoie.",
    "",
    "Codul funcționează de " + ciRoDayMonth(cin) + ", ora 16:00, până " + ciRoDayMonth(cout) + ", ora " + ciOutLabel(r) + ". Ușa se încuie singură când o închideți.",
    "Adresa: " + CI_ADDRESS + ".",
    "Ghidul apartamentului: " + CI_GUIDE_URL,
    (both ? "Același cod l-am trimis și pe adresa de e-mail din fișă. " : "") +
      (airbnb ? "Pentru orice problemă, scrieți-ne aici, în conversația Airbnb." : "Pentru orice problemă: " + CI_PHONE_INTL + " (telefon / WhatsApp)."),
    "",
    CI_TEXT_SEPARATOR,
    "",
    "Hello,",
    "",
    "Thank you for the registration form. The access code for apartment A13 is:",
    "",
    code + "#",
    "",
    "How to get in:",
    "1. Apartment A13 is on the 1st floor of Building A in the Silver Mountain complex.",
    "2. Touch the keypad of the electronic lock on the apartment door with your finger: the digits light up.",
    "3. Enter the 6 digits of the code, then press #. The door unlocks.",
    "",
    "Please note: next to the door there is also a small key box with a 4-digit combination. Do NOT enter the code above there. " +
      "The box only holds a spare key for emergencies, and we will give you its combination by phone if needed.",
    "",
    "The code works from " + ciEnDayMonth(cin) + ", 4:00 pm until " + ciEnDayMonth(cout) + ", " + ciOutLabelEn(r) + ". The door locks automatically when you close it.",
    "Address: " + CI_ADDRESS + ".",
    "Apartment guide: " + CI_GUIDE_URL,
    (both ? "We have also sent the same code to the e-mail address in your form. " : "") +
      (airbnb ? "If anything goes wrong, just write to us here, in the Airbnb conversation." : "If anything goes wrong: " + CI_PHONE_INTL + " (phone / WhatsApp).")
  ].join("\n");
}

/* ============================== DUPĂ SEJUR: MULȚUMIRE + RECENZIE GOOGLE ============================== */

// La 7 zile după plecare, la 10:00, oaspeții de pe site și de pe Booking primesc UN SINGUR e-mail de mulțumire, cu butonul
// spre recenzia Google. Adresa = cea din rezervarea de pe site sau din fișa de cazare; niciodată adresa Booking
// (…@guest.booking.com — Booking trimite singur invitația lui) și niciodată oaspeții Airbnb / Travelminit (nu sunt în foaie;
// Airbnb interzice să le cerem recenzii în altă parte). Cu o zi înainte, la 10:00, vine pe Telegram (fără sunet) anunțul
// cu butoanele „Nu trimite”, limba și „Vezi e-mailul”. Google interzice să cerem recenzii doar oaspeților mulțumiți:
// „Nu trimite” e pentru cazuri speciale (o problemă nerezolvată, o adresă greșită), nu pentru a alege cine scrie recenzii.
// Coloana „Limba”: RO / EN (din cetățenia din fișă, altfel după prefixul telefonului; se poate schimba de mână) sau
// „Nu trimite”. Marcaje în „Alerte”: recenzie-anunt:<ms> (anunțul a plecat), recenzie:<ms> (e-mailul a plecat).
// Oprit pentru toți: Script Property CI_REVIEW_ENABLED = 0.
var CI_LANG = "Limba";
var CI_LANG_OFF = "Nu trimite";
var CI_LANG_VALUES = ["RO", "EN", CI_LANG_OFF];
var CI_REVIEW_DAYS = 7;          // zile după plecare
var CI_REVIEW_HOUR = 10;         // ora trimiterii (anunțul pe Telegram: cu o zi înainte, la aceeași oră)
var CI_REVIEW_LAST_HOUR = 20;    // seara târziu / noaptea nu pleacă (rămâne pentru a doua zi, de la 10:00)
var CI_REVIEW_GAP_H = 18;        // între anunț și trimitere: cel puțin 18 ore (timp pentru „Nu trimite”)
var CI_REVIEW_MAX_DAYS = 21;     // la 3 săptămâni după plecare nu se mai trimite nimic
var CI_REVIEW_SOURCES = ["Site", "Booking"];
var CI_REVIEW_ENABLED_PROPERTY = "CI_REVIEW_ENABLED";
// Linkul Umami „Recenzii Google - e-mail” (302 spre pagina de recenzie Google): numără clicurile din e-mail.
var CI_REVIEW_URL = "https://cloud.umami.is/q/afnp2u9GG";   // → https://g.page/r/CckJdjX1QN4cEBM/review (NU se șterge din Umami)
var CI_REVIEW_IMG = "https://a13.travelconcept.ro/hero-apartament.jpg";   // livingul iarna (poza de sus de pe site)
var CI_REVIEW_LOGO = "https://a13.travelconcept.ro/icon-192.png";        // logoul „13” (PNG: Gmail/Outlook nu arată SVG)
var CI_REVIEW_RING = "#ffffff";                                           // conturul logoului din antet (același albastru)
var CI_PRIVACY_URL = "https://a13.travelconcept.ro/confidentialitate.html";

function ciReviewRequests(ctx) {
  if (!ciReviewEnabled()) return;
  var hour = Number(Utilities.formatDate(new Date(ctx.now), CI_TZ, "HH"));
  ctx.active.rows.forEach(function (r) {
    if (!ciReviewEligible(r) || ciFlagTime(r, "recenzie") >= 0) return;
    var t = ciReviewTimes(r);
    if (ctx.now < t.notice || ctx.now >= t.expire) return;
    var to = ciReviewEmail(r);
    if (!to || ciReviewOff(r)) return;
    if (!ciLangValue(r)) {   // limba încă necunoscută: după telefon (se vede și se poate schimba în foaie)
      r[CI_LANG] = ciLangFromPhone(r["Telefon"]) || "RO";
      ciTouch(r);
    }
    var noticed = ciFlagTime(r, "recenzie-anunt");
    if (noticed < 0) {
      ciReviewNotice(ctx, r, to, ciReviewWhen(t, ctx.now));
      ciMarkOnce(r, "recenzie-anunt:" + ctx.now);
      return;
    }
    if (ctx.now < ciReviewWhen(t, noticed) || hour < CI_REVIEW_HOUR || hour >= CI_REVIEW_LAST_HOUR) return;
    var lang = ciReviewLang(r);
    var test = ciMailGuest(to, ciReviewSubject(lang), ciReviewText(r, lang), ciReviewHtml(r, lang));
    ciMarkOnce(r, "recenzie:" + ctx.now);
    ciLog(ctx, "E-mail recenzie trimis", r["Nr. rezervare"], (test ? "MOD TEST: la proprietar, pentru " : "") + to + " · " + lang.toUpperCase());
  });
}

function ciReviewEnabled() {
  return PropertiesService.getScriptProperties().getProperty(CI_REVIEW_ENABLED_PROPERTY) !== "0";
}

function ciReviewEligible(r) {
  return CI_REVIEW_SOURCES.indexOf(String(r["Sursă"] || "")) >= 0 && r["Stare"] !== CI_STATE_CANCELLED &&
         /^\d{4}-\d{2}-\d{2}$/.test(String(r["Check-out"] || "")) && /^\d{4}-\d{2}-\d{2}$/.test(String(r["Check-in"] || ""));
}

// { notice: anunțul (cu o zi înainte), send: trimiterea, expire: după asta nu mai pleacă nimic } — ms, ora României.
function ciReviewTimes(r) {
  var cout = r["Check-out"];
  return {
    notice: ciAt(ciAddDays(cout, CI_REVIEW_DAYS - 1), CI_REVIEW_HOUR),
    send: ciAt(ciAddDays(cout, CI_REVIEW_DAYS), CI_REVIEW_HOUR),
    expire: ciAt(ciAddDays(cout, CI_REVIEW_MAX_DAYS), CI_REVIEW_HOUR)
  };
}

// Când pleacă e-mailul, dacă anunțul a plecat la momentul noticed: nu înainte de ziua a 7-a, la 10:00, cel puțin
// 18 ore după anunț și doar între 10:00 și 20:00 (altfel a doua zi, la 10:00).
function ciReviewWhen(t, noticed) {
  var at = Math.max(t.send, noticed + CI_REVIEW_GAP_H * 3600000);
  var iso = Utilities.formatDate(new Date(at), CI_TZ, "yyyy-MM-dd"), h = Number(Utilities.formatDate(new Date(at), CI_TZ, "HH"));
  if (h < CI_REVIEW_HOUR) return ciAt(iso, CI_REVIEW_HOUR);
  if (h >= CI_REVIEW_LAST_HOUR) return ciAt(ciAddDays(iso, 1), CI_REVIEW_HOUR);
  return at;
}

// Adresa pe care pleacă e-mailul („” dacă nu e una bună): cea din rezervare / fișă, niciodată adresa Booking.
function ciReviewEmail(r) {
  var e = String(r["E-mail"] || "").trim();
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[a-z]{2,}$/i.test(e) || /@guest\.booking\.com$/i.test(e)) return "";
  return e;
}

function ciLangValue(r) {
  var v = String(r[CI_LANG] || "").trim().toUpperCase();
  return v === "RO" || v === "EN" ? v : "";
}

function ciReviewOff(r) { return String(r[CI_LANG] || "").trim().toLowerCase() === CI_LANG_OFF.toLowerCase(); }

function ciReviewLang(r) { return (ciLangValue(r) || ciLangFromPhone(r["Telefon"]) || "RO").toLowerCase(); }

// Cetățenia din fișa de cazare → RO (România, Republica Moldova) / EN (restul) / „” (necompletată).
function ciLangFromCitizenship(s) {
  s = String(s || "").trim();
  if (!s) return "";
  return /rom|moldov|^(ro|md|rou|mda)$/i.test(s) ? "RO" : "EN";
}

// Prefixul telefonului → RO (+40, +373, număr românesc fără prefix) / EN (alt prefix) / „” (fără telefon).
function ciLangFromPhone(p) {
  var d = String(p || "").replace(/[^\d+]/g, "");
  if (!d) return "";
  if (/^(\+|00)/.test(d)) return /^(\+|00)(40|373)/.test(d) ? "RO" : "EN";
  if (/^0\d{9}$/.test(d) || /^40\d{9}$/.test(d) || /^7\d{8}$/.test(d)) return "RO";
  return "";
}

// Momentul (ms) scris în „Alerte” ca key:<ms>; -1 dacă nu există.
function ciFlagTime(r, key) {
  var parts = String(r["Alerte"] || "").split(";");
  for (var i = 0; i < parts.length; i++) {
    if (parts[i].indexOf(key + ":") === 0) return Number(parts[i].slice(key.length + 1)) || 0;
  }
  return -1;
}

/* ---------- anunțul pe Telegram + butoanele ---------- */

function ciReviewNotice(ctx, r, to, when) {
  var nr = r["Nr. rezervare"], lang = ciReviewLang(r);
  var html = ciReviewNoticeHtml(r, to, lang, when, "planned");
  var sent = false;
  if (typeof tgReady === "function" && tgReady()) {
    try {
      tgApi("sendMessage", { chat_id: PropertiesService.getScriptProperties().getProperty(TG_CHAT_PROPERTY), text: html,
                             parse_mode: "HTML", disable_web_page_preview: true, disable_notification: true,
                             reply_markup: { inline_keyboard: ciReviewKeyboard(nr, lang, "planned") } });
      sent = true;
    } catch (e) {
      console.warn("Telegram (anunț recenzie): " + (typeof tgClean === "function" ? tgClean(e) : e));
    }
  }
  if (!sent) {   // fără Telegram: anunțul vine pe e-mail; oprirea se face din foaie
    MailApp.sendEmail(Session.getEffectiveUser().getEmail(), "[Check-in A13] E-mail de recenzie programat: " + nr,
      ciReviewNoticePlain(r, to, lang, when) + "\n\nCa să NU plece, scrie „" + CI_LANG_OFF + "” în coloana „" + CI_LANG +
      "” a rezervării, în foaia „" + CI_SHEET + "”: " + ctx.ss.getUrl(), { name: "Check-in " + BRAND });
  }
  ciLog(ctx, "E-mail recenzie programat", nr, to + " · " + lang.toUpperCase() + " · " + ciClock(when));
}

// state: planned / off / sent
function ciReviewNoticeHtml(r, to, lang, when, state) {
  var who = [r["Nume"], r["Sursă"], ciShortRange(r) + " (" + ciNightsLabel(r) + ")"].filter(function (x) { return x; });
  var head = state === "off" ? "⛔ <b>Nu se trimite</b> e-mailul de mulțumire + recenzie Google"
           : state === "sent" ? "⭐ <b>A plecat</b> e-mailul de mulțumire + recenzie Google"
           : "✉\ufe0f <b>E-mail de mulțumire + recenzie Google</b>\nPleacă <b>" + tgEsc(ciReviewWhenLabel(when)) + "</b>";
  var out = head + "\n" + tgEsc(who.join(" · ")) + "\nCătre: <code>" + tgEsc(to) + "</code> · " + (lang === "en" ? "în engleză" : "în română");
  if (state === "planned") {
    out += "\n\nApasă „Nu trimite” doar într-un caz special (o problemă nerezolvată, o adresă greșită): " +
           "Google nu permite să le cerem recenzii doar oaspeților mulțumiți.";
  }
  return out;
}

function ciReviewNoticePlain(r, to, lang, when) {
  return "Pleacă " + ciReviewWhenLabel(when) + " e-mailul de mulțumire + recenzie Google către " + to +
         " (" + (lang === "en" ? "în engleză" : "în română") + "), pentru rezervarea " + r["Nr. rezervare"] + " (" + r["Sursă"] + ", " +
         r["Check-in"] + " → " + r["Check-out"] + ").";
}

function ciReviewKeyboard(nr, lang, state) {
  if (state === "sent") return [];
  if (state === "off") return [[{ text: "Trimite totuși", callback_data: "rv:y:" + nr }]];
  return [[{ text: "Nu trimite", callback_data: "rv:n:" + nr },
           lang === "en" ? { text: "În română", callback_data: "rv:r:" + nr } : { text: "În engleză", callback_data: "rv:e:" + nr }],
          [{ text: "Vezi e-mailul", callback_data: "rv:p:" + nr }]];
}

// „mâine, marți 10 noiembrie, la 10:00” / „azi, la 15:20” / „joi 12 noiembrie, la 10:00”
function ciReviewWhenLabel(ms) {
  var iso = Utilities.formatDate(new Date(ms), CI_TZ, "yyyy-MM-dd"), hm = Utilities.formatDate(new Date(ms), CI_TZ, "HH:mm");
  var today = Utilities.formatDate(new Date(), CI_TZ, "yyyy-MM-dd");
  var day = weekday(iso) + " " + parseDay(iso).getUTCDate() + " " + LUNI[parseDay(iso).getUTCMonth()];
  var pre = iso === today ? "azi" : iso === ciAddDays(today, 1) ? "mâine, " + day : day;
  return pre + ", la " + hm;
}

function ciShortRange(r) { return r["Check-in"].slice(8, 10) + "." + r["Check-in"].slice(5, 7) + " → " + r["Check-out"].slice(8, 10) + "." + r["Check-out"].slice(5, 7); }

function ciNightsLabel(r) {
  var n = ciReviewNights(r);
  return n + (n === 1 ? " noapte" : " nopți");
}

// Din finTgCallback (fin-telegram.gs), butoanele „rv:<acțiune>:<nr. rezervare>”.
function ciReviewTgCallback(cb, parts) {
  var chatId = cb.message && cb.message.chat && cb.message.chat.id, msgId = cb.message && cb.message.message_id;
  var act = { n: "off", y: "on", e: "en", r: "ro", p: "preview" }[parts[0]] || "";
  var res;
  try {
    res = ciReviewAction(parts.slice(1).join(":"), act, "Telegram");
  } catch (e) {
    finTgAnswer(cb.id, String(e && e.message || e).slice(0, 190));
    return;
  }
  finTgAnswer(cb.id, res.toast);
  if (act !== "preview" && chatId && msgId) {
    try { finTgEdit(chatId, msgId, res.html, res.keyboard); } catch (e) {}
  }
}

// Acțiunile din Telegram: off („Nu trimite”), on („Trimite totuși”), ro / en (limba), preview (îți trimite e-mailul).
// Scrie doar celula „Limba”, sub lacătul scriptului (ca sincronizarea automată să nu o suprascrie).
function ciReviewAction(nr, act, via) {
  if (["off", "on", "ro", "en", "preview"].indexOf(act) < 0) throw new Error("Acțiune necunoscută.");
  nr = String(nr || "").trim();
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error("Sincronizarea automată rulează chiar acum. Încearcă din nou peste un minut.");
  try {
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    var sh = ciEnsureSheet(ss, CI_SHEET, CI_HEADERS);
    var header = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
    var values = sh.getLastRow() > 1 ? sh.getRange(2, 1, sh.getLastRow() - 1, header.length).getValues() : [];
    var at = -1, row = {};
    values.forEach(function (v, i) { if (String(v[header.indexOf("Nr. rezervare")]).trim() === nr) at = i; });
    if (at < 0) throw new Error("Nu găsesc rezervarea " + nr + " în foaia „Rezervări”.");
    header.forEach(function (h, k) { row[h] = ciNormCell(h, values[at][k]); });
    if (!ciReviewEligible(row)) throw new Error("Rezervarea " + nr + " nu primește e-mailul (anulată sau fără date).");
    var to = ciReviewEmail(row);
    if (!to) throw new Error("Rezervarea " + nr + " nu are o adresă de e-mail bună.");
    var sentAt = ciFlagTime(row, "recenzie"), t = ciReviewTimes(row), noticed = ciFlagTime(row, "recenzie-anunt");
    var when = ciReviewWhen(t, noticed >= 0 ? noticed : t.notice);

    if (act === "preview") {
      var lang = ciReviewLang(row);
      MailApp.sendEmail(Session.getEffectiveUser().getEmail(), "[PREVIZUALIZARE → " + to + "] " + ciReviewSubject(lang),
        "Previzualizare: așa arată e-mailul care pleacă la " + to + ".\n\n" + ciReviewText(row, lang),
        { name: BRAND + " (previzualizare)", htmlBody: ciReviewHtml(row, lang).replace(/(<body[^>]*>)/i, "$1" + ciPreviewBanner(to)) });
      return { toast: "Ți-am trimis e-mailul pe Gmail, ca previzualizare." };
    }
    if (sentAt >= 0) throw new Error("E-mailul a plecat deja, " + ciClock(sentAt) + ".");
    if (ciReviewExpired(t)) throw new Error("A trecut termenul: e-mailul nu se mai trimite pentru acest sejur.");

    var cur = ciReviewOff(row) ? CI_LANG_OFF : ciLangValue(row);
    var val = act === "off" ? CI_LANG_OFF : act === "ro" ? "RO" : act === "en" ? "EN" : (ciLangFromPhone(row["Telefon"]) || "RO");
    if (act === "on" && !ciReviewOff(row)) val = cur || val;
    if (val !== cur) {
      sh.getRange(at + 2, header.indexOf(CI_LANG) + 1).setValue(val);
      row[CI_LANG] = val;
      var ctx = { ss: ss, events: [] };
      ciLog(ctx, act === "off" ? "E-mail recenzie oprit" : act === "on" ? "E-mail recenzie pornit" : "E-mail recenzie: limba " + val,
            nr, "din " + via);
      ciAppendLog(ctx);
      SpreadsheetApp.flush();
    }
    var off = ciReviewOff(row), lang2 = ciReviewLang(row), state = off ? "off" : "planned";
    return {
      toast: off ? "Nu se trimite." : act === "on" ? "Pleacă " + ciReviewWhenLabel(when) + "." : "Limba: " + (lang2 === "en" ? "engleză" : "română") + ".",
      html: ciReviewNoticeHtml(row, to, lang2, when, state),
      keyboard: ciReviewKeyboard(nr, lang2, state)
    };
  } finally {
    lock.releaseLock();
  }
}

function ciReviewExpired(t) { return new Date().getTime() >= t.expire; }

function ciPreviewBanner(to) {
  return '<div style="background:#fff6d9;border-bottom:3px solid #febb02;padding:12px 16px;font-family:Arial,sans-serif;font-size:14px;color:#7a5800;">' +
         '<strong>PREVIZUALIZARE</strong> — acesta e e-mailul care pleacă la <strong>' + esc(to) + '</strong>.</div>';
}

// Pentru panou (pnStay): starea e-mailului la un sejur încheiat, sau null.
function ciReviewPanel(ctx, r) {
  if (!ciReviewEligible(r) || r["Check-out"] > ctx.today) return null;
  var sent = ciFlagTime(r, "recenzie"), noticed = ciFlagTime(r, "recenzie-anunt"), t = ciReviewTimes(r);
  var lang = ciLangValue(r) || ciLangFromPhone(r["Telefon"]) || "RO";
  if (sent >= 0) return { st: "sent", at: sent, lang: lang };
  if (ctx.now >= t.expire) return noticed >= 0 ? { st: "expired" } : null;
  if (!ciReviewEnabled()) return { st: "disabled" };
  if (ciReviewOff(r)) return { st: "off" };
  if (!ciReviewEmail(r)) return { st: "noemail" };
  return { st: "planned", at: ciReviewWhen(t, noticed >= 0 ? noticed : t.notice), lang: lang };
}

/* ---------- e-mailul ---------- */

var CI_REVIEW_T = {
  ro: {
    subject: "Mulțumim! Cum a fost sejurul la Silver Mountain?",
    preheader: "Un minut din timpul tău îi ajută pe alți călători să ne găsească.",
    header: "După sejur",
    eyebrow: "Mulțumim",
    h1: "Mulțumim că ai fost oaspetele nostru!",
    intro: "Sperăm că zilele petrecute la " + "<strong>Apartamentul A13 Travel Concept</strong> din complexul <strong>Silver Mountain</strong>" +
           " au fost exact cum ți le-ai dorit: liniște, aer de munte și timp pentru cei dragi.",
    stay: function (range, nights) { return "Sejurul tău · " + range + " · " + nights + (nights === 1 ? "\u00a0noapte" : "\u00a0nopți"); },
    cardTitle: "Ne ajuți cu un minut?",
    cardText: "Suntem o cazare mică, administrată direct de noi, iar recenziile oaspeților sunt felul în care alți călători ne găsesc. " +
              "Ne-ar ajuta mult să spui pe Google, sincer, cum a fost sejurul tău.",
    button: "Scrie o recenzie pe Google",
    small: "Durează aproximativ un minut · ai nevoie doar de un cont Google",
    reply: "Ceva nu a fost cum trebuia sau ai o idee pentru noi? <strong>Răspunde direct la acest e-mail</strong> — citim fiecare mesaj și ne ajută să fim mai buni.",
    bye: "Te așteptăm cu drag în Poiana Brașov!",
    team: "Echipa A13 Travel Concept",
    signPlace: "Silver Mountain · Poiana Brașov",
    footerPlace: "Complex Silver Mountain · Poiana Brașov",
    once: "Îți scriem o singură dată după sejur, fără oferte sau newslettere.",
    privacy: "Politica de confidențialitate",
    imgAlt: "Living luminos cu șemineu și ieșire la balcon în apartamentul A13 Travel Concept, Silver Mountain, Poiana Brașov"
  },
  en: {
    subject: "Thank you! How was your stay at Silver Mountain?",
    preheader: "One minute of your time helps other travellers find us.",
    header: "After your stay",
    eyebrow: "Thank you",
    h1: "Thank you for staying with us!",
    intro: "We hope your days at <strong>Apartment A13 Travel Concept</strong> in the <strong>Silver Mountain</strong> complex" +
           " were everything you wished for: peace and quiet, mountain air and time with the people you love.",
    stay: function (range, nights) { return "Your stay · " + range + " · " + nights + (nights === 1 ? "\u00a0night" : "\u00a0nights"); },
    cardTitle: "Could you spare a minute?",
    cardText: "We are a small, owner-run apartment, and guest reviews are how other travellers find us. " +
              "It would mean a lot if you shared on Google, honestly, how your stay was.",
    button: "Write a review on Google",
    small: "It takes about a minute · you only need a Google account",
    reply: "Was something not quite right, or do you have an idea for us? <strong>Just reply to this email</strong> — we read every message and it helps us improve.",
    bye: "We hope to welcome you back to Poiana Brașov!",
    team: "The A13 Travel Concept team",
    signPlace: "Silver Mountain · Poiana Brașov, Romania",
    footerPlace: "Silver Mountain complex · Poiana Brașov, Romania",
    once: "We write to you only once after your stay — no offers, no newsletters.",
    privacy: "Privacy policy",
    imgAlt: "Bright living room with a fireplace and balcony access in Apartment A13 Travel Concept, Silver Mountain, Poiana Brașov"
  }
};

// „28 octombrie – 4 noiembrie 2026” / „28 October – 4 November 2026” (fără rupturi între zi, lună și an)
function ciReviewRange(r, lang) {
  var a = parseDay(r["Check-in"]), b = parseDay(r["Check-out"]);
  var months = lang === "en" ? CI_EN_MONTHS : LUNI;
  var left = a.getUTCDate() + "\u00a0" + months[a.getUTCMonth()] + (a.getUTCFullYear() !== b.getUTCFullYear() ? "\u00a0" + a.getUTCFullYear() : "");
  return left + " – " + b.getUTCDate() + "\u00a0" + months[b.getUTCMonth()] + "\u00a0" + b.getUTCFullYear();
}

function ciReviewNights(r) { return Math.round((ciUtc(r["Check-out"]) - ciUtc(r["Check-in"])) / 86400000); }

function ciReviewSubject(lang) { return CI_REVIEW_T[lang === "en" ? "en" : "ro"].subject; }

// Logoul ca imagine; dacă imaginile sunt blocate, apare „13” galben pe albastru (textul alternativ).
function ciReviewLogo(size, radius) {
  return '<img src="' + CI_REVIEW_LOGO + '" width="' + size + '" height="' + size + '" alt="13" ' +
    'style="display:block;width:' + size + 'px;height:' + size + 'px;border:0;outline:none;border-radius:' + radius + 'px;' +
    'background:' + C.blueDark + ';font-family:' + FONT + ';font-size:' + Math.round(size * 0.42) + 'px;line-height:' + size + 'px;' +
    'font-weight:800;color:' + C.yellow + ';text-align:center;">';
}

// Antetul: ca headerBar (rezervari.gs), dar cu logoul apartamentului în locul insignei „A13”.
function ciReviewHeader(rightLabel) {
  return (
    '<tr><td bgcolor="' + C.blueDark + '" style="background:' + C.blueDark + ';border-radius:12px 12px 0 0;padding:16px 28px;" class="px">' +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>' +
        '<td valign="middle" width="48" style="width:48px;">' +
          '<table role="presentation" cellpadding="0" cellspacing="0" border="0"><tr>' +
            '<td bgcolor="' + CI_REVIEW_RING + '" style="background:' + CI_REVIEW_RING + ';border-radius:12px;padding:2px;">' + ciReviewLogo(44, 10) + '</td>' +
          '</tr></table>' +
        '</td>' +
        '<td valign="middle" style="padding-left:14px;font-family:' + FONT + ';">' +
          '<div style="font-size:16px;line-height:20px;font-weight:800;color:' + C.white + ';letter-spacing:.2px;">' + esc(BRAND) + '</div>' +
          '<div style="font-size:12px;line-height:16px;color:' + C.headerSub + ';margin-top:2px;">Silver Mountain · Poiana Brașov</div>' +
        '</td>' +
        (rightLabel
          ? '<td valign="middle" align="right" style="font-family:' + FONT + ';font-size:12px;line-height:16px;color:' + C.headerSub + ';white-space:nowrap;">' + esc(rightLabel) + '</td>'
          : '') +
      '</tr></table>' +
    '</td></tr>'
  );
}

// Semnătura de la final: logoul + echipa + locul.
function ciReviewSignature(t) {
  return (
    '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:22px 0 0;"><tr>' +
      '<td valign="middle" width="56" style="width:56px;">' + ciReviewLogo(56, 13) + '</td>' +
      '<td valign="middle" style="padding-left:14px;font-family:' + FONT + ';">' +
        '<div style="font-size:15px;line-height:20px;font-weight:800;color:' + C.blueDark + ';">' + esc(t.team) + '</div>' +
        '<div style="font-size:13px;line-height:18px;color:' + C.gray + ';margin-top:2px;">' + esc(t.signPlace) + '</div>' +
      '</td>' +
    '</tr></table>'
  );
}

function ciReviewHtml(r, lang) {
  lang = lang === "en" ? "en" : "ro";
  var t = CI_REVIEW_T[lang];
  var inner =
    ciReviewHeader(t.header) +
    '<tr><td style="padding:0;line-height:0;font-size:0;" bgcolor="' + C.blueDark + '">' +
      '<img src="' + CI_REVIEW_IMG + '" width="600" alt="' + esc(t.imgAlt) + '" ' +
      'style="display:block;width:100%;max-width:600px;height:auto;border:0;outline:none;">' +
    '</td></tr>' +
    bodyOpen() +
      eyebrow(t.eyebrow) +
      h1(esc(t.h1)) +
      p(t.intro) +
      '<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:2px 0 26px;"><tr>' +
        '<td bgcolor="' + C.bg + '" style="background:' + C.bg + ';border-radius:16px;padding:7px 14px;font-size:13px;line-height:18px;color:' + C.gray + ';">' +
          esc(t.stay(ciReviewRange(r, lang), ciReviewNights(r))) +
        '</td></tr></table>' +
      '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" bgcolor="' + C.blueTint + '" style="background:' + C.blueTint + ';border-radius:14px;">' +
        '<tr><td align="center" style="padding:28px 26px 22px;font-family:' + FONT + ';">' +
          '<div style="font-size:21px;line-height:28px;font-weight:800;color:' + C.blueDark + ';margin:0 0 10px;">' + esc(t.cardTitle) + '</div>' +
          '<div style="font-size:15px;line-height:24px;color:' + C.ink + ';margin:0 0 18px;">' + esc(t.cardText) + '</div>' +
          ciButtonFull(CI_REVIEW_URL, esc(t.button), C.yellow, C.blueDark) +
          '<div style="font-size:12px;line-height:18px;color:' + C.gray + ';margin-top:6px;">' + esc(t.small) + '</div>' +
        '</td></tr>' +
      '</table>' +
      divider() +
      p(t.reply, "color:" + C.gray + ";font-size:14px;line-height:22px;") +
      p(esc(t.bye), "margin:18px 0 0;") +
      ciReviewSignature(t) +
    bodyClose() +
    footer(esc(t.footerPlace) + "<br>Travel Concept International SRL · CUI RO15288158 · " +
           '<a href="mailto:travel@travelconcept.ro" style="color:' + C.headerSub + ';">travel@travelconcept.ro</a><br>' +
           '<span style="display:block;margin-top:10px;">' + esc(t.once) + ' <a href="' + CI_PRIVACY_URL + '" style="color:' + C.headerSub + ';text-decoration:underline;">' +
           esc(t.privacy) + '</a></span>');
  return layout(t.preheader, inner).replace('<html lang="ro"', '<html lang="' + lang + '"');
}

function ciReviewText(r, lang) {
  lang = lang === "en" ? "en" : "ro";
  var t = CI_REVIEW_T[lang];
  function plain(s) { return String(s).replace(/<[^>]+>/g, "").replace(/\u00a0/g, " "); }
  return [
    t.h1, "",
    plain(t.intro), "",
    plain(t.stay(ciReviewRange(r, lang), ciReviewNights(r))), "",
    t.cardTitle,
    t.cardText,
    t.button + ": " + CI_REVIEW_URL, "",
    plain(t.reply), "",
    t.bye,
    t.team, "",
    "--",
    t.once + " " + t.privacy + ": " + CI_PRIVACY_URL
  ].join("\n");
}

// Îți trimite e-mailul în ambele limbi (sejur fictiv), ca să-l vezi pe telefon / în Gmail.
function checkinRecenzieExemple() {
  var today = Utilities.formatDate(new Date(), CI_TZ, "yyyy-MM-dd");
  var r = { "Nr. rezervare": "EXEMPLU", "Sursă": "Booking", "Check-in": ciAddDays(today, -14), "Check-out": ciAddDays(today, -7) };
  var owner = Session.getEffectiveUser().getEmail();
  ["ro", "en"].forEach(function (lang) {
    MailApp.sendEmail(owner, "[EXEMPLU " + lang.toUpperCase() + "] " + ciReviewSubject(lang), ciReviewText(r, lang),
                      { name: BRAND, htmlBody: ciReviewHtml(r, lang) });
  });
}

// Doar citire: ce sejururi primesc e-mailul și când (în log-ul de execuție). Nu trimite nimic.
function checkinRecenzieVerifica() {
  var ss = SpreadsheetApp.getActiveSpreadsheet(), now = new Date().getTime();
  var ctx = { now: now, today: Utilities.formatDate(new Date(now), CI_TZ, "yyyy-MM-dd") };
  var rows = ciLoadTable(ss, CI_SHEET, CI_HEADERS).rows;
  console.log("E-mailul de recenzie: " + (ciReviewEnabled() ? "pornit" : "OPRIT (" + CI_REVIEW_ENABLED_PROPERTY + " = 0)") +
              ", mod " + (ciTestMode() ? "TEST (pleacă la proprietar)" : "real"));
  rows.forEach(function (r) {
    if (!ciReviewEligible(r)) return;
    var t = ciReviewTimes(r), info = ciReviewPanel(ctx, r);
    var st = info ? info.st + (info.at ? " " + ciClock(info.at) : "") : (now < t.notice ? "după plecare: anunț " + ciClock(t.notice) : "—");
    console.log(r["Nr. rezervare"] + " · " + r["Sursă"] + " · " + r["Check-in"] + " → " + r["Check-out"] + " · " +
                (ciReviewEmail(r) ? "e-mail da" : "fără e-mail") + " · limba " + (ciLangValue(r) || (ciReviewOff(r) ? CI_LANG_OFF : "?")) + " · " + st);
  });
}

// Coloana „Limba”: listă RO / EN / Nu trimite + o notă pe antet.
function ciPrepareLangColumn(sh, col) {
  var rule = SpreadsheetApp.newDataValidation().requireValueInList(CI_LANG_VALUES, true).setAllowInvalid(false)
    .setHelpText("Limba e-mailului de mulțumire de după sejur (RO / EN) sau „" + CI_LANG_OFF + "”.").build();
  sh.getRange(2, col, Math.max(sh.getMaxRows() - 1, 1), 1).setDataValidation(rule);
  sh.getRange(1, col).setNote("Limba e-mailului de mulțumire + recenzie Google, care pleacă la 7 zile după plecare, la 10:00 " +
    "(din cetățenia din fișă, altfel după telefon). „" + CI_LANG_OFF + "” = nu pleacă. Cu o zi înainte vine anunțul pe Telegram.");
}

/* ============================== FOI: CITIRE / SCRIERE ============================== */

function ciOpen() {
  var ss = SpreadsheetApp.getActiveSpreadsheet();
  var props = PropertiesService.getScriptProperties();
  var processed = [], formsProcessed = [];
  try { processed = JSON.parse(props.getProperty(CI_PROCESSED_PROPERTY) || "[]"); } catch (e) {}
  try { formsProcessed = JSON.parse(props.getProperty(CI_FORMS_PROCESSED_PROPERTY) || "[]"); } catch (e) {}
  return {
    ss: ss,
    now: new Date().getTime(),
    today: Utilities.formatDate(new Date(), CI_TZ, "yyyy-MM-dd"),
    active: ciLoadTable(ss, CI_SHEET, CI_HEADERS),
    cancelled: ciLoadTable(ss, CI_SHEET_CANCELLED, CI_CANCELLED_HEADERS),
    processed: processed,
    processedNew: [],
    threadsToLabel: [],
    formsProcessed: formsProcessed,
    formsProcessedNew: [],
    forms: {},          // nr. rezervare → ultima fișă citită la rularea asta
    events: []
  };
}

function ciEnsureSheet(ss, name, headers) {
  var sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight("bold");
    sh.setFrozenRows(1);
    if (name === CI_SHEET) {
      ciPrepareBookingEmailColumn(sh, headers.indexOf(CI_BOOKING_EMAIL) + 1);
      ciPrepareLangColumn(sh, headers.indexOf(CI_LANG) + 1);
    }
    return sh;
  }
  // Foaie mai veche sau cu coloane adăugate de mână: un antet care lipsește se pune imediat după cel dinaintea lui
  // din listă (o coloană nouă, cu datele mutate la dreapta), altfel la final. Scripturile citesc foaia după antete.
  var hdr = sh.getLastColumn() ? sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String) : [];
  headers.forEach(function (h, i) {
    if (hdr.indexOf(h) >= 0) return;
    var at = i > 0 ? hdr.indexOf(headers[i - 1]) : -1;
    if (at >= 0 && at < hdr.length - 1) {
      sh.insertColumnAfter(at + 1);
      // Coloana nouă moștenește formatul și VALIDAREA coloanei din stânga (așa a primit „E-mail Airbnb” regula
      // „@guest.booking.com” și salvarea s-a blocat pe 27.11.2026) → se scot.
      sh.getRange(2, at + 2, Math.max(sh.getMaxRows() - 1, 1), 1).clearDataValidations().clearNote();
      hdr.splice(at + 1, 0, h);
    } else {
      hdr.push(h);
    }
    sh.getRange(1, hdr.indexOf(h) + 1).setValue(h).setFontWeight("bold");
    if (name === CI_SHEET && h === CI_BOOKING_EMAIL) ciPrepareBookingEmailColumn(sh, hdr.indexOf(h) + 1);
    if (name === CI_SHEET && h === CI_LANG) ciPrepareLangColumn(sh, hdr.indexOf(h) + 1);
  });
  return sh;
}

// Coloana „E-mail Booking”: acceptă doar adrese …@guest.booking.com (scrise de mână) + o notă pe antet.
function ciPrepareBookingEmailColumn(sh, col) {
  var rule = SpreadsheetApp.newDataValidation().requireTextContains("@guest.booking.com").setAllowInvalid(false)
    .setHelpText("Lipește adresa Booking a oaspetelui, de forma nume.123456@guest.booking.com (Extranet → rezervarea, sau Pulse).").build();
  sh.getRange(2, col, Math.max(sh.getMaxRows() - 1, 1), 1).setDataValidation(rule);
  sh.getRange(1, col).setNote("Adresa Booking a oaspetelui (Extranet → rezervarea → e-mail, sau Pulse). Cu o zi înainte de sosire, " +
    "la 10:00, pleacă aici mesajul text cu fișa de cazare, apoi copia codului. Se poate pune și din panou sau lipind-o în chatul botului Telegram. " +
    "Galben = lipsește la o sosire apropiată.");
}

// Rulată manual, dacă e nevoie: pune din nou validarea și nota pe coloana „E-mail Booking”.
function checkinColoanaBooking() {
  var sh = ciEnsureSheet(SpreadsheetApp.getActiveSpreadsheet(), CI_SHEET, CI_HEADERS);
  var col = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String).indexOf(CI_BOOKING_EMAIL) + 1;
  ciPrepareBookingEmailColumn(sh, col);
  console.log("Coloana „" + CI_BOOKING_EMAIL + "” e coloana " + col + " din foaia „" + CI_SHEET + "”.");
}

// Citește foaia ca listă de obiecte {antet: valoare}. Coloanele adăugate de mână se păstrează la rescriere.
function ciLoadTable(ss, name, headers) {
  var sh = ciEnsureSheet(ss, name, headers);
  var header = sh.getRange(1, 1, 1, sh.getLastColumn()).getValues()[0].map(String);
  if (name === CI_SHEET) ciFixValidations(sh, header);
  var rows = [];
  if (sh.getLastRow() > 1) {
    sh.getRange(2, 1, sh.getLastRow() - 1, header.length).getValues().forEach(function (v) {
      if (v.every(function (x) { return x === "" || x == null; })) return;
      var row = {};
      header.forEach(function (h, i) { row[h] = ciNormCell(h, v[i]); });
      rows.push(row);
    });
  }
  return { sheet: sh, header: header, rows: rows, snapshot: JSON.stringify(rows) };
}

// În „Rezervări” doar „E-mail Booking” și „Limba” au validare. Una ajunsă pe altă coloană (moștenită la inserarea
// unei coloane sau extinsă de mână) ar bloca salvarea întregii foi → se scoate.
function ciFixValidations(sh, header) {
  if (sh.getMaxRows() < 2) return;
  var dv = sh.getRange(2, 1, 1, header.length).getDataValidations()[0];
  header.forEach(function (h, i) {
    if (!dv[i] || h === CI_BOOKING_EMAIL || h === CI_LANG) return;
    sh.getRange(2, i + 1, sh.getMaxRows() - 1, 1).clearDataValidations();
    console.warn("Validare scoasă de pe coloana „" + h + "” din „" + sh.getName() + "”.");
  });
}

function ciNormCell(h, v) {
  if (v === "" || v == null) return "";
  if (h === "Check-in" || h === "Check-out") return ciIso(v);
  if (h === "Nr. rezervare" || h === "Telefon") return String(v).trim();
  if (h === CI_BOOKING_EMAIL) return String(v).trim().toLowerCase();
  if (ciIsDate(v)) return v;
  return typeof v === "string" ? v.trim() : v;
}

function ciSave(ctx) {
  ctx.active.rows.sort(function (a, b) {
    var x = a["Check-in"] || "9999", y = b["Check-in"] || "9999";
    return x < y ? -1 : x > y ? 1 : String(a["Nr. rezervare"]).localeCompare(String(b["Nr. rezervare"]));
  });
  [ctx.active, ctx.cancelled].forEach(function (t) {
    if (JSON.stringify(t.rows) !== t.snapshot) ciWriteTable(t);
  });
  if (ctx.events.length) ciAppendLog(ctx);
  if (ctx.processedNew.length) {
    PropertiesService.getScriptProperties().setProperty(CI_PROCESSED_PROPERTY,
      JSON.stringify(ctx.processed.concat(ctx.processedNew).slice(-CI_PROCESSED_MAX)));
  }
  if (ctx.threadsToLabel.length) {
    var label = GmailApp.getUserLabelByName(CI_GMAIL_LABEL) || GmailApp.createLabel(CI_GMAIL_LABEL);
    ctx.threadsToLabel.forEach(function (t) { t.addLabel(label); });
  }
  if (ctx.formsProcessedNew.length) {
    PropertiesService.getScriptProperties().setProperty(CI_FORMS_PROCESSED_PROPERTY,
      JSON.stringify(ctx.formsProcessed.concat(ctx.formsProcessedNew).slice(-CI_PROCESSED_MAX)));
  }
  try { ciPaintBookingEmails(ctx); } catch (e) { console.warn("Culoarea coloanei „" + CI_BOOKING_EMAIL + "”: " + e); }
}

function ciWriteTable(t) {
  var sh = t.sheet, width = t.header.length;
  // „E-mail Booking” o scrie doar Mircea (de mână, din panou sau din Telegram): se ia valoarea din foaie de chiar acum,
  // ca o adresă lipită în cele câteva secunde cât rulează sincronizarea să nu fie suprascrisă.
  var manual = ciManualColumn(sh, t.header, CI_BOOKING_EMAIL);
  var manualLang = ciManualColumn(sh, t.header, CI_LANG);   // „Limba” scrisă de mână între timp (doar dacă nu e goală)
  var values = t.rows.map(function (r) {
    var nr = String(r["Nr. rezervare"]);
    if (manual && manual.hasOwnProperty(nr)) r[CI_BOOKING_EMAIL] = manual[nr];
    if (manualLang && manualLang[nr]) r[CI_LANG] = manualLang[nr];
    return t.header.map(function (h) { return ciCell(h, r[h]); });
  });
  // Întâi se scriu rândurile noi, abia apoi se golesc cele rămase dedesubt: dacă scrierea eșuează (ex. o validare
  // care respinge o valoare), rândurile vechi rămân în foaie, în loc să fie șterse înainte (pierdere din 27.11.2026).
  if (values.length) sh.getRange(2, 1, values.length, width).setValues(values);
  var extra = sh.getLastRow() - 1 - values.length;
  if (extra > 0) sh.getRange(2 + values.length, 1, extra, width).clearContent();
}

// { nr. rezervare: valoarea din coloana col } citite acum din foaie (null dacă foaia nu are coloana).
function ciManualColumn(sh, header, col) {
  var c = header.indexOf(col), n = header.indexOf("Nr. rezervare");
  if (c < 0 || n < 0 || sh.getLastRow() < 2) return c < 0 ? null : {};
  var out = {};
  sh.getRange(2, 1, sh.getLastRow() - 1, header.length).getValues().forEach(function (v) {
    var nr = String(v[n] == null ? "" : v[n]).trim();
    if (nr) out[nr] = ciNormCell(col, v[c]);
  });
  return out;
}

// Culoarea celulelor „E-mail Booking” din „Rezervări”: galben = lipsește la o sosire apropiată, roșu = adresă greșită.
// Se scrie doar când se schimbă ceva.
function ciPaintBookingEmails(ctx) {
  var t = ctx.active, sh = t.sheet, c = t.header.indexOf(CI_BOOKING_EMAIL), n = t.header.indexOf("Nr. rezervare");
  if (c < 0 || n < 0 || sh.getLastRow() < 2) return;
  var byNr = {};
  t.rows.forEach(function (r) { byNr[String(r["Nr. rezervare"])] = r; });
  var rows = sh.getLastRow() - 1, range = sh.getRange(2, c + 1, rows, 1);
  var nrs = sh.getRange(2, n + 1, rows, 1).getValues(), mails = range.getValues();
  var want = nrs.map(function (v, i) {
    var r = byNr[String(v[0] == null ? "" : v[0]).trim()];
    var mail = String(mails[i][0] || "").trim();
    if (mail && !CI_BOOKING_EMAIL_RE.test(mail.toLowerCase())) return ["#f4cccc"];
    return [r && ciNeedsBookingEmail(ctx, r) ? "#fff2cc" : "#ffffff"];
  });
  var have = range.getBackgrounds();
  var same = want.every(function (w, i) { return String(have[i][0]).toLowerCase() === w[0]; });
  if (!same) range.setBackgrounds(want);
}

// Datele, telefonul și numărul rezervării se scriu ca text ("'"), altfel Sheets le transformă
// (0726… → 726…, 2026-10-28 → dată în formatul local). Textul care începe cu =, +, -, @ nu devine formulă.
function ciCell(h, v) {
  if (v === "" || v == null) return "";
  if (typeof v === "string" && (CI_TEXT_COLS.indexOf(h) >= 0 || /^[=+\-@]/.test(v))) return "'" + v;
  return v;
}

function ciAppendLog(ctx) {
  var sh = ciEnsureSheet(ctx.ss, CI_SHEET_LOG, CI_LOG_HEADERS);
  var rows = ctx.events.map(function (e) {
    return [e[0], ciCell("", e[1]), ciCell("Nr. rezervare", e[2]), ciCell("", e[3])];
  });
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, CI_LOG_HEADERS.length).setValues(rows);
  var extra = sh.getLastRow() - 1 - CI_LOG_MAX_ROWS;
  if (extra > 0) sh.deleteRows(2, extra);
  if (typeof tgEvents === "function") tgEvents(ctx.events);   // telegram.gs
}

function ciLog(ctx, event, nr, details) {
  ctx.events.push([new Date(), event, nr || "", details || ""]);
  console.log(event + (nr ? " " + nr : "") + (details ? ": " + details : ""));
}

/* ============================== MĂRUNȚIȘURI ============================== */

function ciNewRow() {
  var row = {};
  CI_CANCELLED_HEADERS.forEach(function (h) { row[h] = ""; });
  return row;
}

function ciFind(table, nr) {
  return table.rows.filter(function (r) { return String(r["Nr. rezervare"]) === String(nr); })[0] || null;
}

function ciRemove(table, row) {
  var i = table.rows.indexOf(row);
  if (i >= 0) table.rows.splice(i, 1);
}

function ciTouch(row) { row["Actualizat"] = new Date(); }

function ciAddNote(row, note) {
  var cur = String(row["Note"] || "");
  if (cur.indexOf(note) < 0) row["Note"] = cur ? cur + "; " + note : note;
}

function ciHeaderIndex(header) {
  var col = {};
  header.forEach(function (h, i) { col[String(h).trim()] = i; });
  return col;
}

// Dată din Sheet (obiect Date sau text AAAA-LL-ZZ / ZZ.LL.AAAA) → „AAAA-LL-ZZ”. Alt text rămâne neschimbat.
function ciIso(v) {
  if (ciIsDate(v)) return isNaN(v.getTime()) ? "" : Utilities.formatDate(v, CI_TZ, "yyyy-MM-dd");
  var s = String(v == null ? "" : v).trim(), m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})$/))) return m[1] + "-" + ciPad(m[2]) + "-" + ciPad(m[3]);
  if ((m = s.match(/^(\d{1,2})[.\/](\d{1,2})[.\/](\d{4})$/))) return m[3] + "-" + ciPad(m[2]) + "-" + ciPad(m[1]);
  return s;
}

function ciIsDate(v) { return Object.prototype.toString.call(v) === "[object Date]"; }

// Telefon salvat ca număr de o versiune veche a foii (0726… → 726…): se pune la loc 0-ul.
function ciPhone(v) {
  var s = String(v == null ? "" : v).trim();
  return typeof v === "number" && /^7\d{8}$/.test(s) ? "0" + s : s;
}

function ciGuests(adults, children) {
  var a = Number(adults) || 0, c = Number(children) || 0;
  if (!a && !c) return "";
  var s = a + (a === 1 ? " adult" : " adulți");
  if (c) s += " + " + c + (c === 1 ? " copil" : " copii");
  return s;
}

function ciNights(a, b) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a) || !/^\d{4}-\d{2}-\d{2}$/.test(b)) return "";
  return Math.round((ciUtc(b) - ciUtc(a)) / 86400000);
}

function ciAddDays(iso, n) {
  return new Date(ciUtc(iso) + n * 86400000).toISOString().slice(0, 10);
}

function ciUtc(iso) {
  var p = iso.split("-");
  return Date.UTC(+p[0], +p[1] - 1, +p[2]);
}

function ciPad(n) { return ("0" + n).slice(-2); }
