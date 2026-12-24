/*
  Odium Audition Plugin - Adobe Audition ExtendScript köprüsü

  Eski ExtendScript motoruyla (ES3) uyumlu yazıldı: let/const, Array.indexOf,
  JSON garantisi yok. Tüm fonksiyonlar AU_result(...) JSON metni döndürür:
    { ok: bool, message: string, code?: string, extra?: object }

  Audition 26 ile gerçek oturumda doğrulanan davranışlar:
  - app.activeDocument = x  sessizce yok sayılır; odak için doc.activate() kullanılır.
  - app.openDocument(...) WAV açınca aktif belge o WAV olur; işlem sonunda session'a dönülmeli.
  - clip.startTime / clip.duration SAMPLE cinsindendir.
  - Komut adları: File.Save, View.MultitrackEditor, Multitrack.MixdownAllToNewFile ...
  - doc.exportDocument(path, MultitrackExportParameter{copyReferencedDocuments:true})
    session'ı referans verdiği tüm medyayla birlikte göreli yollarla kopyalar.
*/

var AU_ORIGINAL_TRACK = "ORIGINAL_REF";

function AU_hasNativeJSON() {
  return (typeof JSON !== "undefined" && JSON && typeof JSON.parse === "function");
}

function AU_parseJson(jsonText) {
  try {
    if (AU_hasNativeJSON()) return JSON.parse(jsonText);
    return eval("(" + jsonText + ")");
  } catch (e) {
    return null;
  }
}

function AU_escapeJsonString(value) {
  var s = String(value);
  s = s.replace(/\\/g, "\\\\");
  s = s.replace(/\"/g, "\\\"");
  s = s.replace(/\r/g, "\\r");
  s = s.replace(/\n/g, "\\n");
  s = s.replace(/\t/g, "\\t");
  // Clip adındaki görünmez denetim karakterleri JSON'u bozar ve panel yanıtı okuyamaz.
  s = s.replace(/[\x00-\x1f]/g, " ");
  return s;
}

function AU_str(value) { return "\"" + AU_escapeJsonString(value) + "\""; }

function AU_result(ok, message, extraJson, code) {
  var out = "{\"ok\":" + (ok ? "true" : "false") + ",\"message\":" + AU_str(message);
  if (code) out += ",\"code\":" + AU_str(code);
  if (extraJson) out += ",\"extra\":" + extraJson;
  return out + "}";
}

function AU_hostPing() {
  return AU_result(true, "host.jsx yüklendi ve çalışıyor.");
}

/* ------------------------------------------------------------------ */
/*  Session bulma / odaklama                                            */
/* ------------------------------------------------------------------ */

function AU_isMultitrack(doc) {
  try { return !!(doc && doc.audioTracks); } catch (e) { return false; }
}

function AU_pathValue(value) {
  try {
    if (!value) return "";
    if (value.fsName) return String(value.fsName);
    if (value.fullName) return String(value.fullName);
    var text = String(value);
    return (text === "undefined" || text === "null") ? "" : text;
  } catch (e) { return ""; }
}

function AU_documentPath(doc) {
  var p = "";
  try { p = AU_pathValue(doc.path); } catch (e1) {}
  try { if (!p) p = AU_pathValue(doc.fullName); } catch (e2) {}
  try { if (!p) p = AU_pathValue(doc.file); } catch (e3) {}
  return p;
}

function AU_normPath(p) {
  return String(p || "").replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
}

function AU_sameDoc(a, b) {
  try { return a && b && String(a.id) === String(b.id); } catch (e) { return false; }
}

function AU_listSessions() {
  var list = [];
  try {
    for (var i = 0; i < app.documents.length; i++) {
      var d = app.documents[i];
      if (AU_isMultitrack(d)) list.push(d);
    }
  } catch (e) {}
  return list;
}

// Hedef multitrack session'ı bulur. Aktif belge WAV olsa bile (kullanıcı clip'e çift
// tıklamış olabilir) doğru session'ı seçer. wantPath verilirse o yoldaki session tercih edilir.
// preferActive: kullanıcı Audition'da başka bir session'a geçtiyse onu seç (panel yenilemesi).
function AU_findSession(wantPath, preferActive) {
  var active = null;
  try { active = app.activeDocument; } catch (e) {}
  var sessions = AU_listSessions();
  var want = AU_normPath(wantPath);
  var i;
  if (preferActive && AU_isMultitrack(active)) return { doc: active, count: sessions.length };
  if (want) {
    for (i = 0; i < sessions.length; i++) {
      if (AU_normPath(AU_documentPath(sessions[i])) === want) return { doc: sessions[i], count: sessions.length };
    }
  }
  if (AU_isMultitrack(active)) return { doc: active, count: sessions.length };
  if (sessions.length === 1) return { doc: sessions[0], count: 1 };
  if (sessions.length > 1) {
    var names = [];
    for (i = 0; i < sessions.length; i++) names.push(String(sessions[i].displayName));
    return { error: "Birden çok session açık (" + names.join(", ") + "). Çalışmak istediğin session'a Audition'da tıkla ve tekrar dene.", code: "AMBIGUOUS_SESSION" };
  }
  return { error: "Audition'da açık bir Multitrack session yok. File > New > Multitrack Session ile oluştur ya da mevcut session'ını aç.", code: "NO_SESSION" };
}

// Session'ı öne getirir ve aktif belge gerçekten o olana kadar kısa süre bekler.
function AU_focusSession(doc) {
  try { doc.activate(); } catch (e) {}
  var waited = 0;
  while (waited < 3000) {
    var a = null;
    try { a = app.activeDocument; } catch (e2) {}
    if (AU_isMultitrack(a) && AU_sameDoc(a, doc)) return true;
    if (waited === 600) { try { app.invokeCommand("View.MultitrackEditor"); } catch (e3) {} }
    $.sleep(100);
    waited += 100;
  }
  return false;
}

function AU_sampleRate(doc) {
  var sr = 48000;
  try { if (doc.sampleRate) sr = Number(doc.sampleRate); } catch (e) {}
  return sr > 0 ? sr : 48000;
}

function AU_trackClipCount(track) {
  try { return track.audioClips ? track.audioClips.length : 0; } catch (e) { return 0; }
}

function AU_sessionJson(doc, sessionCount) {
  var tracks = [];
  try {
    for (var i = 0; i < doc.audioTracks.length; i++) {
      var tr = doc.audioTracks[i];
      var nm = "";
      try { nm = String(tr.name); } catch (e) {}
      var muted = false;
      try { muted = !!tr.mute; } catch (e2) {}
      tracks.push("{\"index\":" + i + ",\"name\":" + AU_str(nm) + ",\"clipCount\":" + AU_trackClipCount(tr) + ",\"mute\":" + (muted ? "true" : "false") + "}");
    }
  } catch (e3) {}
  var dirty = false;
  try { dirty = !!doc.dirty; } catch (e4) {}
  return "{\"id\":" + AU_str(doc.id) + ",\"name\":" + AU_str(doc.displayName) +
    ",\"path\":" + AU_str(AU_documentPath(doc)) + ",\"sampleRate\":" + AU_sampleRate(doc) +
    ",\"dirty\":" + (dirty ? "true" : "false") + ",\"sessionCount\":" + (sessionCount || 1) +
    ",\"tracks\":[" + tracks.join(",") + "]}";
}

/* Açık session hakkında bilgi (panel başlığında gösterilir). payload: { sessionPath?, preferActive? } */
function AU_getSessionInfo(payloadJson) {
  try {
    var payload = AU_parseJson(payloadJson || "{}") || {};
    var found = AU_findSession(payload.sessionPath, !!payload.preferActive);
    if (found.error) return AU_result(false, found.error, null, found.code);
    return AU_result(true, String(found.doc.displayName), AU_sessionJson(found.doc, found.count));
  } catch (e) {
    return AU_result(false, "AU_getSessionInfo hata: " + e.toString());
  }
}

/* Eski panel sürümleri için: aktif session yolunu döndürür. */
function AU_getSessionPath(payloadJson) {
  try {
    var payload = AU_parseJson(payloadJson || "{}") || {};
    var found = AU_findSession(payload.sessionPath);
    if (found.error) return AU_result(false, found.error, null, found.code);
    var p = AU_documentPath(found.doc);
    return AU_result(true, p, "{\"path\":" + AU_str(p) + ",\"displayName\":" + AU_str(found.doc.displayName) + "}");
  } catch (e) {
    return AU_result(false, "AU_getSessionPath hata: " + e.toString());
  }
}

/* ------------------------------------------------------------------ */
/*  Clip yerleştirme                                                    */
/* ------------------------------------------------------------------ */

function AU_openSource(filePath) {
  var p = null;
  try { p = new DocumentOpenParameter(filePath); } catch (e1) { return null; }
  var doc = null;
  try { doc = app.openDocument(p); } catch (e2) { return null; }
  return doc;
}

function AU_findTrackByName(doc, name) {
  try {
    for (var i = 0; i < doc.audioTracks.length; i++) {
      if (String(doc.audioTracks[i].name) === name) return { track: doc.audioTracks[i], index: i };
    }
  } catch (e) {}
  return null;
}

// Hedef track'i seçer: önce isimle, sonra boş bir track'i adlandırarak.
function AU_pickTrack(doc, name, usedIdx, add) {
  var ats = doc.audioTracks;
  var i;
  for (i = 0; i < ats.length; i++) {
    try { if (String(ats[i].name) === name) { usedIdx[i] = true; return { track: ats[i], index: i }; } } catch (e) {}
  }
  for (i = 0; i < ats.length; i++) {
    if (usedIdx[i]) continue;
    if (AU_trackClipCount(ats[i]) === 0) {
      usedIdx[i] = true;
      try { ats[i].name = name; } catch (e2) {}
      add && add("'" + name + "' için boş track " + (i + 1) + " kullanıldı.");
      return { track: ats[i], index: i };
    }
  }
  return null;
}

/* payload: { sessionPath?, trackOrder:[..], clips:[{trackName,startSeconds,sourcePath,clipName,lineId}],
             refuseIfTrackHasClips?: "ORIGINAL_REF",
             trackIndexes?: {ORIGINAL_REF: 0} }
   Panel uzun listeyi gruplar halinde yollar (Audition tek çağrıda dakikalarca kilitlenmesin);
   ilk grubun döndürdüğü trackIndexes sonraki gruplarda aynı track'i garanti eder. */
function AU_placeClips(payloadJson) {
  var lines = [];
  function add(s) { lines.push(s); }
  try {
    var payload = AU_parseJson(payloadJson);
    if (!payload) return AU_result(false, "Yerleştirme verisi okunamadı.");
    var clips = payload.clips || [];
    if (!clips.length) return AU_result(false, "Yerleştirilecek clip yok.");

    var found = AU_findSession(payload.sessionPath);
    if (found.error) return AU_result(false, found.error, null, found.code);
    var doc = found.doc;
    AU_focusSession(doc);

    if (payload.refuseIfTrackHasClips) {
      var existing = AU_findTrackByName(doc, payload.refuseIfTrackHasClips);
      var existingCount = existing ? AU_trackClipCount(existing.track) : 0;
      if (existingCount > 0) {
        return AU_result(false, "'" + payload.refuseIfTrackHasClips + "' track'inde zaten " + existingCount + " clip var.",
          "{\"existingClips\":" + existingCount + ",\"trackIndex\":" + existing.index + "}", "TRACK_NOT_EMPTY");
      }
    }

    var sampleRate = AU_sampleRate(doc);
    var trackOrder = payload.trackOrder || [];
    var trackMap = {};
    var usedIdx = {};
    var fixedIdx = payload.trackIndexes || {};
    var indexJson = [];
    for (var ti = 0; ti < trackOrder.length; ti++) {
      var fixed = fixedIdx[trackOrder[ti]];
      var picked = (typeof fixed === "number" && fixed < doc.audioTracks.length)
        ? { track: doc.audioTracks[fixed], index: fixed }
        : AU_pickTrack(doc, trackOrder[ti], usedIdx, add);
      var tr = picked ? picked.track : null;
      if (picked) indexJson.push(AU_str(trackOrder[ti]) + ":" + picked.index);
      if (!tr) return AU_result(false, "Boş track bulunamadı: '" + trackOrder[ti] + "' için session'a boş bir track ekleyip tekrar dene.", null, "NO_FREE_TRACK");
      trackMap[trackOrder[ti]] = tr;
    }

    var placed = 0, failed = 0, stuck = 0;
    var failures = [];
    for (var ci = 0; ci < clips.length; ci++) {
      var c = clips[ci];
      var track = trackMap[c.trackName];
      if (!track) { failed++; failures.push((c.lineId || ci) + ": track yok"); continue; }
      var srcDoc = AU_openSource(c.sourcePath);
      if (!srcDoc) { failed++; failures.push((c.clipName || c.sourcePath) + ": dosya açılamadı"); continue; }
      var clip = null;
      try { clip = track.audioClips.add(srcDoc); } catch (eAdd) { failed++; failures.push((c.clipName || c.lineId) + ": " + eAdd); continue; }
      if (!clip) {
        try { var coll = track.audioClips; if (coll && coll.length) clip = coll[coll.length - 1]; } catch (e3) {}
      }
      if (!clip) { failed++; failures.push((c.clipName || c.lineId) + ": clip alınamadı"); continue; }
      var want = Math.round(Number(c.startSeconds) * sampleRate);
      try { clip.startTime = want; } catch (ePos) {}
      var got = null;
      try { got = Number(clip.startTime); } catch (eGot) {}
      if (got === null || Math.abs(got - want) > Math.max(1, Math.round(sampleRate * 0.001))) stuck++;
      try { if (c.clipName) clip.name = c.clipName; } catch (eName) {}
      placed++;
    }

    // openDocument her WAV'ı aktif yaptı: kullanıcıyı session'ına geri götür.
    var refocused = AU_focusSession(doc);
    add("Yerleştirilen " + placed + ", başarısız " + failed + ", konumu tutmayan " + stuck + ".");
    var failureJson = [];
    for (var fi = 0; fi < failures.length && fi < 10; fi++) { add("  " + failures[fi]); failureJson.push(AU_str(failures[fi])); }
    var extra = "{\"placed\":" + placed + ",\"failed\":" + failed + ",\"failures\":[" + failureJson.join(",") + "],\"trackIndexes\":{" + indexJson.join(",") + "}" + ",\"positionMismatch\":" + stuck +
      ",\"refocused\":" + (refocused ? "true" : "false") + ",\"session\":" + AU_sessionJson(doc, found.count) + "}";
    return AU_result(placed > 0 && failed === 0, lines.join("\n"), extra, placed > 0 ? (failed ? "PARTIAL" : "") : "NONE_PLACED");
  } catch (e) {
    return AU_result(false, "AU_placeClips hata: " + e.toString() + "\n" + lines.join("\n"));
  }
}

/* ------------------------------------------------------------------ */
/*  Clip okuma                                                          */
/* ------------------------------------------------------------------ */

function AU_clipFilePath(clip) {
  function looksPath(v) {
    var s = String(v || "");
    return s && s !== "undefined" && s !== "null" && (s.indexOf("\\") >= 0 || s.indexOf("/") >= 0);
  }
  var p = "";
  try { if (clip.link && clip.link.path && looksPath(clip.link.path)) p = String(clip.link.path); } catch (e1) {}
  try { if (!p && clip.file) { var f = clip.file; var v = (f && f.fsName) ? f.fsName : f; if (looksPath(v)) p = String(v); } } catch (e2) {}
  try { if (!p && clip.path && looksPath(clip.path)) p = String(clip.path); } catch (e3) {}
  return p;
}

/* payload: { sessionPath?, trackIndex?, trackName?, auto?: true }
   auto: kayıt track'ini kendisi bulur (ORIGINAL_REF dışındaki, clip içeren ilk track). */
function AU_readTakeClips(payloadJson) {
  try {
    var payload = AU_parseJson(payloadJson || "{}") || {};
    var found = AU_findSession(payload.sessionPath);
    if (found.error) return AU_result(false, found.error, null, found.code);
    var doc = found.doc;
    var ats = doc.audioTracks;
    var sampleRate = AU_sampleRate(doc);

    var track = null, resolvedIndex = -1;
    if (typeof payload.trackName === "string" && payload.trackName) {
      var byName = AU_findTrackByName(doc, payload.trackName);
      if (byName) { track = byName.track; resolvedIndex = byName.index; }
    }
    if (!track && payload.auto) {
      for (var ai = 0; ai < ats.length; ai++) {
        var nm = "";
        try { nm = String(ats[ai].name); } catch (en) {}
        if (nm === AU_ORIGINAL_TRACK) continue;
        if (AU_trackClipCount(ats[ai]) > 0) { track = ats[ai]; resolvedIndex = ai; break; }
      }
    }
    if (!track) {
      var ti = (typeof payload.trackIndex === "number") ? payload.trackIndex : 1;
      if (ats.length <= ti) return AU_result(false, "Track " + (ti + 1) + " yok (session'da " + ats.length + " track var).", null, "NO_TRACK");
      track = ats[ti];
      resolvedIndex = ti;
    }
    var trackName = "";
    try { trackName = String(track.name); } catch (e) {}

    var coll = track.audioClips;
    var n = coll ? coll.length : 0;
    var items = [];
    for (var i = 0; i < n; i++) {
      var clip = coll[i];
      var startSamples = 0, durSamples = 0, name = "", filePath = "";
      try { startSamples = Number(clip.startTime); } catch (e1) {}
      try { durSamples = Number(clip.duration); } catch (e2) {}
      try { name = String(clip.name); } catch (e3) {}
      try { filePath = AU_clipFilePath(clip); } catch (e4) {}
      if (!(startSamples >= 0)) startSamples = 0;
      if (!(durSamples >= 0)) durSamples = 0;
      items.push("{\"name\":" + AU_str(name) + ",\"startSeconds\":" + Number((startSamples / sampleRate).toFixed(3)) +
        ",\"durationSeconds\":" + Number((durSamples / sampleRate).toFixed(3)) + ",\"startSamples\":" + startSamples +
        ",\"durationSamples\":" + durSamples + ",\"filePath\":" + AU_str(filePath) + "}");
    }
    var extra = "{\"trackIndex\":" + resolvedIndex + ",\"trackName\":" + AU_str(trackName) + ",\"sampleRate\":" + sampleRate +
      ",\"clipCount\":" + n + ",\"clips\":[" + items.join(",") + "],\"session\":" + AU_sessionJson(doc, found.count) + "}";
    return AU_result(true, "Track " + (resolvedIndex + 1) + " ('" + trackName + "'): " + n + " clip", extra);
  } catch (e) {
    return AU_result(false, "AU_readTakeClips hata: " + e.toString());
  }
}

/* ------------------------------------------------------------------ */
/*  Kaydetme / dışa aktarma / açma                                      */
/* ------------------------------------------------------------------ */

/* payload: { sessionPath? }  - Hedef session'ı kaydeder (aktif belge WAV olsa bile). */
function AU_saveSession(payloadJson) {
  try {
    var payload = AU_parseJson(payloadJson || "{}") || {};
    var found = AU_findSession(payload.sessionPath);
    if (found.error) return AU_result(false, found.error, null, found.code);
    var doc = found.doc;
    var path = AU_documentPath(doc);
    if (!path) return AU_result(false, "Session henüz diske kaydedilmemiş. Audition'da File > Save As ile bir kez kaydet.", null, "UNSAVED");

    function dirtyNow() { try { return !!doc.dirty; } catch (e) { return false; } }
    var wasDirty = dirtyNow();
    var method = "zaten kayıtlı";
    if (wasDirty) {
      AU_focusSession(doc);
      try { doc.saveDocument(new MultitrackSaveParameter()); method = "saveDocument"; } catch (e1) {}
      var waited = 0;
      while (dirtyNow() && waited < 5000) { $.sleep(200); waited += 200; }
      if (dirtyNow()) {
        // Yedek yol: aktif belge kesin olarak session iken File.Save
        if (AU_focusSession(doc)) {
          try { app.invokeCommand("File.Save"); method = "File.Save"; } catch (e2) {}
          waited = 0;
          while (dirtyNow() && waited < 20000) { $.sleep(250); waited += 250; }
        }
      }
    }
    if (dirtyNow()) return AU_result(false, "Session kaydedilemedi. Audition'da Ctrl+S ile kaydedip tekrar dene.", null, "SAVE_FAILED");
    return AU_result(true, "Session kaydedildi (" + method + ").",
      "{\"path\":" + AU_str(path) + ",\"wasDirty\":" + (wasDirty ? "true" : "false") + ",\"session\":" + AU_sessionJson(doc, found.count) + "}");
  } catch (e) {
    return AU_result(false, "AU_saveSession hata: " + e.toString());
  }
}

/* payload: { sessionPath?, targetPath }  - Session'ı referans verdiği tüm medyayla kopyalar. */
function AU_exportSessionCopy(payloadJson) {
  try {
    var payload = AU_parseJson(payloadJson || "{}") || {};
    if (!payload.targetPath) return AU_result(false, "Hedef yol verilmedi.");
    var found = AU_findSession(payload.sessionPath);
    if (found.error) return AU_result(false, found.error, null, found.code);
    var doc = found.doc;
    var target = new File(payload.targetPath);
    if (target.parent && !target.parent.exists) target.parent.create();
    var param = new MultitrackExportParameter();
    param.copyReferencedDocuments = true;
    try { param.includeMetadata = true; } catch (e0) {}
    doc.exportDocument(payload.targetPath, param);
    var waited = 0;
    target = new File(payload.targetPath);
    while (!target.exists && waited < 30000) { $.sleep(250); waited += 250; target = new File(payload.targetPath); }
    AU_focusSession(doc);
    if (!target.exists) return AU_result(false, "Audition session kopyasını yazmadı: " + payload.targetPath, null, "EXPORT_FAILED");
    return AU_result(true, "Session medyasıyla birlikte kopyalandı.", "{\"path\":" + AU_str(target.fsName) + "}");
  } catch (e) {
    return AU_result(false, "AU_exportSessionCopy hata: " + e.toString());
  }
}

/* payload: { path }  - .sesx'i açar (zaten açıksa öne getirir). */
function AU_openSession(payloadJson) {
  try {
    var payload = AU_parseJson(payloadJson || "{}") || {};
    if (!payload.path) return AU_result(false, "Session yolu verilmedi.");
    var want = AU_normPath(payload.path);
    var sessions = AU_listSessions();
    var doc = null;
    for (var i = 0; i < sessions.length; i++) {
      if (AU_normPath(AU_documentPath(sessions[i])) === want) { doc = sessions[i]; break; }
    }
    var opened = false;
    if (!doc) {
      var f = new File(payload.path);
      if (!f.exists) return AU_result(false, "Session dosyası bulunamadı: " + payload.path, null, "NOT_FOUND");
      try { doc = app.openDocument(new DocumentOpenParameter(f.fsName)); } catch (eo) {}
      if (!doc || !AU_isMultitrack(doc)) {
        sessions = AU_listSessions();
        for (var j = 0; j < sessions.length; j++) {
          if (AU_normPath(AU_documentPath(sessions[j])) === want) { doc = sessions[j]; break; }
        }
      }
      opened = !!doc;
    }
    if (!doc) return AU_result(false, "Audition session'ı açamadı: " + payload.path, null, "OPEN_FAILED");
    AU_focusSession(doc);
    return AU_result(true, opened ? "Session açıldı." : "Session zaten açıktı.", AU_sessionJson(doc, AU_listSessions().length));
  } catch (e) {
    return AU_result(false, "AU_openSession hata: " + e.toString());
  }
}

/* ------------------------------------------------------------------ */
/*  Otomatik mixdown (üç adımlı, Audition'ı bloklamadan)                */
/*   1) AU_mixdownStart  : seçili track'leri susturur, mixdown'u başlatır */
/*   2) AU_mixdownPoll   : yeni mixdown belgesi hazır mı?                 */
/*   3) AU_mixdownFinish : diske yazar, kapatır, susturmaları geri alır   */
/* ------------------------------------------------------------------ */

var AU_mixdownState = null;

function AU_docIds() {
  var ids = {};
  try { for (var i = 0; i < app.documents.length; i++) ids[String(app.documents[i].id)] = true; } catch (e) {}
  return ids;
}

function AU_restoreMutes(doc, restore) {
  if (!doc || !restore) return;
  for (var i = 0; i < restore.length; i++) {
    try { doc.audioTracks[restore[i].index].mute = restore[i].mute; } catch (e) {}
  }
}

/* payload: { sessionPath?, muteTrackNames:["ORIGINAL_REF"] } */
function AU_mixdownStart(payloadJson) {
  try {
    var payload = AU_parseJson(payloadJson || "{}") || {};
    var found = AU_findSession(payload.sessionPath);
    if (found.error) return AU_result(false, found.error, null, found.code);
    var doc = found.doc;
    // Önceki mixdown yarım kaldıysa (panel kapandı) susturulan track'leri önce eski haline getir.
    if (AU_mixdownState) AU_mixdownFinish("{\"cancel\":true}");
    if (!AU_focusSession(doc)) return AU_result(false, "Session öne getirilemedi; Audition'da session'a tıklayıp tekrar dene.", null, "FOCUS_FAILED");

    var restore = [];
    var names = payload.muteTrackNames || [];
    for (var i = 0; i < doc.audioTracks.length; i++) {
      var tr = doc.audioTracks[i];
      var nm = "";
      try { nm = String(tr.name); } catch (e) {}
      for (var k = 0; k < names.length; k++) {
        if (nm === names[k]) {
          var was = false;
          try { was = !!tr.mute; } catch (e2) {}
          restore.push({ index: i, mute: was });
          try { tr.mute = true; } catch (e3) {}
        }
      }
    }
    // Susturulmamış ve clip içeren track yoksa Audition mixdown üretmez (sessizce hiçbir şey yapmaz).
    var audible = 0;
    for (var ai = 0; ai < doc.audioTracks.length; ai++) {
      var at = doc.audioTracks[ai];
      var atMuted = false;
      try { atMuted = !!at.mute; } catch (eM) {}
      if (!atMuted && AU_trackClipCount(at) > 0) audible++;
    }
    if (!audible) {
      AU_restoreMutes(doc, restore);
      return AU_result(false, "Mixdown'a girecek ses yok: kayıt track'i susturulmuş (M) ya da boş. Kayıt track'inin mute'unu kapatıp tekrar dene.", null, "NOTHING_TO_MIX");
    }
    var before = AU_docIds();
    AU_mixdownState = { sessionId: String(doc.id), before: before, restore: restore, startedAt: (new Date()).getTime(), lastDuration: -1, stableCount: 0 };
    if (!app.isCommandEnabled("Multitrack.MixdownAllToNewFile")) {
      AU_restoreMutes(doc, restore);
      AU_mixdownState = null;
      return AU_result(false, "Audition mixdown komutunu şu an çalıştırmıyor (session boş olabilir).", null, "MIXDOWN_DISABLED");
    }
    app.invokeCommand("Multitrack.MixdownAllToNewFile");
    return AU_result(true, "Mixdown başladı.", "{\"muted\":" + restore.length + "}");
  } catch (e) {
    return AU_result(false, "AU_mixdownStart hata: " + e.toString());
  }
}

function AU_findMixdownDoc() {
  if (!AU_mixdownState) return null;
  try {
    for (var i = app.documents.length - 1; i >= 0; i--) {
      var d = app.documents[i];
      if (AU_mixdownState.before[String(d.id)]) continue;
      if (AU_isMultitrack(d)) continue;
      return d;
    }
  } catch (e) {}
  return null;
}

function AU_mixdownPoll() {
  try {
    if (!AU_mixdownState) return AU_result(false, "Devam eden mixdown yok.", null, "NO_MIXDOWN");
    var d = AU_findMixdownDoc();
    var elapsed = (new Date()).getTime() - AU_mixdownState.startedAt;
    if (!d) return AU_result(true, "bekleniyor", "{\"ready\":false,\"found\":false,\"elapsedMs\":" + elapsed + "}");
    var dur = -1;
    try { dur = Number(d.duration); } catch (e) {}
    if (dur > 0 && dur === AU_mixdownState.lastDuration) AU_mixdownState.stableCount++;
    else AU_mixdownState.stableCount = 0;
    AU_mixdownState.lastDuration = dur;
    var ready = dur > 0 && AU_mixdownState.stableCount >= 2;
    return AU_result(true, ready ? "hazır" : "işleniyor",
      "{\"ready\":" + (ready ? "true" : "false") + ",\"found\":true,\"durationSamples\":" + dur + ",\"sampleRate\":" + AU_sampleRate(d) + ",\"elapsedMs\":" + elapsed + "}");
  } catch (e) {
    return AU_result(false, "AU_mixdownPoll hata: " + e.toString());
  }
}

/* payload: { outPath, cancel? } */
function AU_mixdownFinish(payloadJson) {
  var state = AU_mixdownState;
  var session = null;
  try {
    var payload = AU_parseJson(payloadJson || "{}") || {};
    if (!state) return AU_result(false, "Devam eden mixdown yok.", null, "NO_MIXDOWN");
    var sessions = AU_listSessions();
    for (var i = 0; i < sessions.length; i++) if (String(sessions[i].id) === state.sessionId) session = sessions[i];
    var d = AU_findMixdownDoc();
    if (payload.cancel || !payload.outPath) {
      if (d) { try { d.closeDocument(); } catch (ec) {} }
      AU_restoreMutes(session, state.restore);
      AU_mixdownState = null;
      if (session) AU_focusSession(session);
      return AU_result(true, "Mixdown iptal edildi.");
    }
    if (!d) return AU_result(false, "Mixdown belgesi bulunamadı.", null, "NO_MIXDOWN_DOC");
    var outFile = new File(payload.outPath);
    if (outFile.parent && !outFile.parent.exists) outFile.parent.create();
    var durationSamples = -1, sr = 48000;
    try { durationSamples = Number(d.duration); } catch (e1) {}
    sr = AU_sampleRate(d);
    d.saveAs(payload.outPath, false);
    var waited = 0;
    outFile = new File(payload.outPath);
    while (!outFile.exists && waited < 60000) { $.sleep(250); waited += 250; outFile = new File(payload.outPath); }
    try { d.closeDocument(); } catch (eClose) {}
    AU_restoreMutes(session, state.restore);
    AU_mixdownState = null;
    if (session) AU_focusSession(session);
    if (!outFile.exists) return AU_result(false, "Mixdown diske yazılamadı: " + payload.outPath, null, "WRITE_FAILED");
    return AU_result(true, "Mixdown kaydedildi.", "{\"path\":" + AU_str(outFile.fsName) + ",\"durationSamples\":" + durationSamples + ",\"sampleRate\":" + sr + "}");
  } catch (e) {
    try { if (state) AU_restoreMutes(session, state.restore); } catch (e2) {}
    AU_mixdownState = null;
    return AU_result(false, "AU_mixdownFinish hata: " + e.toString());
  }
}

/* ------------------------------------------------------------------ */
/*  Tanılama (Gelişmiş panel)                                           */
/* ------------------------------------------------------------------ */

function AU_reflectList(obj, which) {
  var out = [];
  try {
    var list = which === "methods" ? obj.reflect.methods : obj.reflect.properties;
    for (var i = 0; i < list.length; i++) {
      var nm = String(list[i].name);
      if (nm.charAt(0) !== "_") out.push(nm);
    }
  } catch (e) {}
  return out.length ? out.join(", ") : "(yok)";
}

function AU_probeApi() {
  var lines = [];
  try { lines.push("Audition " + app.version + " / build " + app.buildNumber); } catch (e) {}
  try { lines.push("ExtendScript " + $.version); } catch (e1) {}
  try { lines.push("Açık belge: " + app.documents.length + " / session: " + AU_listSessions().length); } catch (e2) {}
  try {
    var a = app.activeDocument;
    lines.push("Aktif belge: " + (a ? a.displayName : "yok") + " (multitrack: " + AU_isMultitrack(a) + ")");
    if (a) lines.push("Aktif belge metotları: " + AU_reflectList(a, "methods"));
  } catch (e3) {}
  var cmds = ["File.Save", "View.MultitrackEditor", "Multitrack.MixdownAllToNewFile", "File.Export.Session"];
  for (var i = 0; i < cmds.length; i++) {
    var en = "?";
    try { en = app.isCommandEnabled(cmds[i]); } catch (e4) {}
    lines.push("Komut " + cmds[i] + ": " + en);
  }
  return AU_result(true, lines.join("\n"));
}
