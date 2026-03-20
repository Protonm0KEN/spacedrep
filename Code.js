// ============================================================
//  SPACEDREP v8.0 - Code.gs
//
//  BREAKING CHANGE (auto-migrated):
//    - Chapter unique key is now "BookTag::Chapter Name"
//    - Same chapter name can now exist in multiple books
//    - Existing data is auto-migrated on first load — safe
//
//  NEW: Tasks tab — groups, standalone tasks, toggle/delete/edit
//
//  HOW TO APPLY:
//    1. Replace ALL of Code.gs with this → Save (Ctrl+S)
//    2. Deploy > Manage deployments > Edit (pencil) >
//       Version: New version > Deploy
//    3. Hard refresh web app: Cmd+Shift+R / Ctrl+Shift+R
// ============================================================

var REVIEWS_PER    = 6;
var MAX_REVIEWS    = 8;
var BONUS_GAP_DAYS = 14;
var MAX_PER_DAY    = 6;
var BASE_OFFSETS   = [0, 1, 3, 7, 14, 30];
var LONG_OFFSETS   = [0, 1, 7, 21, 60, 180];
var YEAR_OFFSETS   = [0, 3, 14, 60, 180, 365];
var LIFE_OFFSETS     = [0, 7, 30, 180, 365, 730];
var PLAYLIST_2_OFFSETS = [0, 180];            // 2 reviews: now + 6 months
var PLAYLIST_3_OFFSETS = [0, 90, 270];        // 3 reviews: now + 3m + 9m
var PLAYLIST_4_OFFSETS = [0, 60, 180, 365];   // 4 reviews: now + 2m + 6m + 1yr        // Standard: 30 days
var LONG_OFFSETS   = [0, 1, 7, 21, 60, 180];      // Long-term: 6 months
var YEAR_OFFSETS   = [0, 3, 14, 60, 180, 365];     // Annual: 1 year
var LIFE_OFFSETS     = [0, 7, 30, 180, 365, 730];
var PLAYLIST_2_OFFSETS = [0, 180];            // 2 reviews: now + 6 months
var PLAYLIST_3_OFFSETS = [0, 90, 270];        // 3 reviews: now + 3m + 9m
var PLAYLIST_4_OFFSETS = [0, 60, 180, 365];   // 4 reviews: now + 2m + 6m + 1yr    // Lifetime: 2 years
var STORE_KEY      = "sr_v5";
var CAL_NAME       = "SpacedRep";

// ── KEY HELPERS ──────────────────────────────────────────────
// Internal unique key: "BookTag::Display Name"
// e.g. "DM::1.1 Propositional Logic" or "CA::1 Chapter"

function makeChapterKey(bookTag, name) {
  return (bookTag || "General") + "::" + name;
}
function keyToTag(key)  { return key.split("::")[0]; }
function keyToName(key) { return key.split("::").slice(1).join("::"); }

// ── WEB APP ENTRY ────────────────────────────────────────────
function doGet() {
  return HtmlService
    .createHtmlOutputFromFile("Page")
    .setTitle("SpacedRep")
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

// ── AUTO-MIGRATION ───────────────────────────────────────────
// Runs once. Converts old keys ("Chapter Name") to new keys
// ("BookTag::Chapter Name"). Safe to call multiple times.
function migrateStoreIfNeeded(store) {
  var migrated = false;
  var oldChapterKeys = objKeys(store.chapters).filter(function(k) {
    return k.indexOf("::") === -1;
  });
  if (!oldChapterKeys.length) return false;

  oldChapterKeys.forEach(function(oldKey) {
    var ch     = store.chapters[oldKey];
    var tag    = ch.bookTag || "General";
    var newKey = makeChapterKey(tag, oldKey);
    if (store.chapters[newKey]) return; // already migrated
    store.chapters[newKey] = ch;
    delete store.chapters[oldKey];

    // Update all events that reference the old name
    objKeys(store.events).forEach(function(evId) {
      if (store.events[evId].name === oldKey) {
        store.events[evId].name = newKey;
      }
    });
    migrated = true;
  });

  if (migrated) saveStore(store);
  return migrated;
}

// ── OVERDUE FIX + CALENDAR SYNC ──────────────────────────────
function fixOverdueAndSync(store, cal, today) {
  var changed = false;

  objKeys(store.chapters).forEach(function(chKey) {
    var chEvIds = objKeys(store.events).filter(function(id) {
      return store.events[id].name === chKey;
    });

    chEvIds.forEach(function(id) {
      var m = store.events[id];
      if (!m.done && m.dateStr < today) {
        m.dateStr = today; m.calNeedsSync = true; changed = true;
      }
    });

    var pendingIds = chEvIds.filter(function(id) { return !store.events[id].done; });
    if (pendingIds.length < 2) return;
    pendingIds.sort(function(a, b) {
      return store.events[a].reviewNum - store.events[b].reviewNum;
    });
    var prevDate = store.events[pendingIds[0]].dateStr;
    for (var i = 1; i < pendingIds.length; i++) {
      var m = store.events[pendingIds[i]];
      if (m.dateStr <= prevDate) {
        m.dateStr = addDays(prevDate, 1); m.calNeedsSync = true; changed = true;
      }
      prevDate = m.dateStr;
    }
  });

  if (!changed) return;

  var evIds = objKeys(store.events);
  for (var i = 0; i < evIds.length; i++) {
    var evId = evIds[i];
    var m = store.events[evId];
    if (m.done || !m.calNeedsSync) continue;
    var ch  = store.chapters[m.name] || {};
    var tag = keyToTag(m.name);
    var nm  = keyToName(m.name);
    try {
      var calEv = cal.getEventById(evId);
      if (calEv) calEv.deleteEvent();
    } catch(e) {}
    try {
      var newId = createCalEvent(
        cal, nm, m.reviewNum, m.dateStr, 0,
        ch.offsets || BASE_OFFSETS.slice(), tag,
        m.wasMissed || false, m.isBonus || false
      );
      m.calNeedsSync = false;
      store.events[newId] = m;
      delete store.events[evId];
    } catch(e) {
      Logger.log("fixOverdueAndSync create failed: " + e);
    }
  }

  saveStore(store);
}

function purgeOrphanCalEvents(store, cal, today) {
  try {
    var start = new Date();
    var end   = new Date(); end.setDate(end.getDate() + 120);
    var evs   = cal.getEvents(start, end);
    for (var i = 0; i < evs.length; i++) {
      if (!store.events[evs[i].getId()]) evs[i].deleteEvent();
    }
  } catch(e) { Logger.log("purgeOrphan error: " + e); }
}

// ── API ──────────────────────────────────────────────────────

// ── FAST STORE-ONLY DATE FIX ─────────────────────────────────
// Fix dates in memory only — no saveStore during page load.
// Overdue events show as today in the UI. Store persists next rating action.
function fixDatesInStore(store, today) {
  var hasOverdue = objKeys(store.events).some(function(id) {
    var m = store.events[id]; return !m.done && m.dateStr < today;
  });
  if (!hasOverdue) return;

  objKeys(store.events).forEach(function(id) {
    var m = store.events[id];
    if (!m.done && m.dateStr < today) { m.dateStr = today; m.calDirty = true; }
  });

  // Fix chapter ordering in memory (no save)
  objKeys(store.chapters).forEach(function(chKey) {
    var pending = objKeys(store.events).filter(function(id) {
      return store.events[id].name === chKey && !store.events[id].done;
    });
    if (pending.length < 2) return;
    pending.sort(function(a,b) { return store.events[a].reviewNum - store.events[b].reviewNum; });
    var prev = store.events[pending[0]].dateStr;
    for (var i = 1; i < pending.length; i++) {
      var m = store.events[pending[i]];
      if (m.dateStr <= prev) { m.dateStr = addDays(prev, 1); }
      prev = m.dateStr;
    }
  });
  // No saveStore here — keeps page load fast
}

function api_getState() {
  var store = loadStore();
  var today = todayStr();
  // NO calendar calls — store only
  migrateStoreIfNeeded(store);
  fixDatesInStore(store, today);
  var evList = objValues(store.events);

  var books = {};
  objKeys(store.chapters).forEach(function(chKey) {
    var ch  = store.chapters[chKey];
    var tag = keyToTag(chKey);
    var nm  = keyToName(chKey);
    if (!books[tag]) books[tag] = { tag: tag, chapters: [], totalSlots: 0, doneSlots: 0 };
    var chEvs = evList.filter(function(e) { return e.name === chKey; });
    var done  = chEvs.filter(function(e) { return e.done && e.rating !== "skip"; }).length;
    var skip  = chEvs.filter(function(e) { return e.done && e.rating === "skip"; }).length;
    var pend  = chEvs.filter(function(e) { return !e.done; });
    pend.sort(function(a,b) { return a.dateStr < b.dateStr ? -1 : 1; });
    books[tag].totalSlots += chEvs.length;
    books[tag].doneSlots  += done;
    books[tag].chapters.push({
      key:       chKey,
      name:      nm,
      bookTag:   tag,
      done:      done,
      skip:      skip,
      remaining: pend.length,
      nextDate:  pend.length > 0 ? pend[0].dateStr : null,
      total:     chEvs.length,
      maxReviews: ch.maxReviews || REVIEWS_PER
    });
  });

  // Only lowest pending reviewNum per chapter, only today
  var pendingByChapter = {};
  evList.forEach(function(e) {
    if (e.done || e.dateStr !== today) return;
    var cur = pendingByChapter[e.name];
    if (!cur || e.reviewNum < cur.reviewNum) pendingByChapter[e.name] = e;
  });

  var todaySessions = objKeys(pendingByChapter).map(function(chKey) {
    var e   = pendingByChapter[chKey];
    var tag = keyToTag(chKey);
    var nm  = keyToName(chKey);
    return {
      chapterKey: chKey,
      name:       nm,
      reviewNum:  e.reviewNum,
      bookTag:    tag,
      isBonus:    e.reviewNum > REVIEWS_PER,
      wasMissed:  e.wasMissed || false
    };
  });
  todaySessions.sort(function(a,b) { return a.reviewNum - b.reviewNum; });

  var total    = evList.length;
  var done     = evList.filter(function(e) { return e.done && e.rating !== "skip"; }).length;
  var bookTags = [];
  objKeys(store.chapters).forEach(function(k) {
    var t = keyToTag(k);
    if (bookTags.indexOf(t) === -1) bookTags.push(t);
  });

  var latestRatings = {};
  objKeys(store.chapters).forEach(function(chKey) {
    var doneEvs = evList.filter(function(e) {
      return e.name === chKey && e.done && e.rating && e.rating !== "skip";
    });
    if (!doneEvs.length) return;
    doneEvs.sort(function(a,b) { return b.reviewNum - a.reviewNum; });
    latestRatings[chKey] = {
      chapterKey: chKey,
      name:       keyToName(chKey),
      bookTag:    keyToTag(chKey),
      rating:     doneEvs[0].rating,
      reviewNum:  doneEvs[0].reviewNum
    };
  });

  return {
    today:         today,
    total:         total,
    done:          done,
    pct:           total > 0 ? Math.round(done / total * 100) : 0,
    books:         objValues(books),
    todaySessions: todaySessions,
    latestRatings: objValues(latestRatings),
    bookTags:      bookTags
  };
}

function api_addChapters(bookTag, chaptersText, startDelay, scheduleMode) {
  bookTag      = (bookTag && bookTag.trim().length > 0) ? bookTag.trim() : "General";
  startDelay   = (typeof startDelay === "number" && startDelay >= 0) ? Math.round(startDelay) : 0;
  scheduleMode = scheduleMode || { type: "standard" };

  var names = chaptersText.split("\n")
    .map(function(n) { return n.trim(); })
    .filter(function(n) { return n.length > 0; });
  if (!names.length) return { ok: false, msg: "No chapter names provided." };

  var cal   = getOrCreateCalendar();
  var store = loadStore();
  migrateStoreIfNeeded(store);
  var today         = todayStr();
  var dayLoad       = buildDayLoad(store, null);
  var existingCount = objKeys(store.chapters).length;
  var newOnes       = names.filter(function(n) {
    return !store.chapters[makeChapterKey(bookTag, n)];
  });
  var added = 0, skipped = 0;

  names.forEach(function(name) {
    var chKey = makeChapterKey(bookTag, name);
    if (store.chapters[chKey]) { skipped++; return; }
    var offsets      = getOffsets(scheduleMode, today, startDelay + newOnes.indexOf(name));
    var chapterIndex = existingCount + added;
    var introDay     = newOnes.indexOf(name);
    store.chapters[chKey] = {
      addedDate: today, offsets: offsets,
      chapterIndex: chapterIndex, introDay: introDay,
      bookTag: bookTag, maxReviews: REVIEWS_PER
    };
    offsets.forEach(function(offset, ri) {
      var desired = addDays(today, startDelay + introDay + offset);
      var actual  = findAvailableDate(desired, dayLoad, 14, today);
      dayLoad[actual] = (dayLoad[actual] || 0) + 1;
      var evId = createCalEvent(cal, name, ri + 1, actual, dayLoad[actual] - 1, offsets, bookTag);
      store.events[evId] = {
        name: chKey, reviewNum: ri + 1, dateStr: actual,
        done: false, rating: null, adjusted: false,
        chapterIndex: chapterIndex, wasMissed: false
      };
    });
    added++;
  });

  saveStore(store);
  return { ok: true, msg: "Added " + added + " chapter(s). Skipped " + skipped + " (already tracked in [" + bookTag + "])." };
}

function api_rateSession(chapterKey, reviewNum, rating) {
  var valid = ["easy", "hard", "miss", "skip"];
  if (valid.indexOf(rating) === -1) return { ok: false, msg: "Invalid rating: " + rating };

  var cal   = getOrCreateCalendar();
  var store = loadStore();
  migrateStoreIfNeeded(store);
  var today = todayStr();

  var evId = null;
  objKeys(store.events).forEach(function(id) {
    var m = store.events[id];
    if (m.name === chapterKey && m.reviewNum === reviewNum && !m.done) evId = id;
  });
  if (!evId) return { ok: false, msg: "Session not found: " + chapterKey + " review " + reviewNum };

  var meta    = store.events[evId];
  var ch      = store.chapters[chapterKey] || {};
  var tag     = keyToTag(chapterKey);
  var dispName = keyToName(chapterKey);

  if (rating === "skip") {
    var tomorrow   = addDays(today, 1);
    var skipLoad   = buildDayLoad(store, evId);
    var skipActual = findAvailableDate(tomorrow, skipLoad, 5, tomorrow);
    try { var se = cal.getEventById(evId); if (se) se.deleteEvent(); } catch(x) {}
    try {
      var newSkipId = createCalEvent(cal, dispName, reviewNum, skipActual, 0,
                       ch.offsets || BASE_OFFSETS.slice(), tag);
      store.events[newSkipId] = {
        name: chapterKey, reviewNum: reviewNum, dateStr: skipActual,
        done: false, rating: null, adjusted: true,
        chapterIndex: meta.chapterIndex, wasMissed: meta.wasMissed || false
      };
      delete store.events[evId];
    } catch(x) { meta.dateStr = skipActual; meta.adjusted = true; }
    saveStore(store);
    return { ok: true, msg: "Skipped. Retry: " + skipActual };
  }

  if (rating === "miss") {
    var missMin    = addDays(today, 2);
    var missLoad   = buildDayLoad(store, evId);
    var missActual = findAvailableDate(missMin, missLoad, 5, missMin);
    try { var me = cal.getEventById(evId); if (me) me.deleteEvent(); } catch(x) {}
    try {
      var newMissId = createCalEvent(cal, dispName, reviewNum, missActual, 0,
                       ch.offsets || BASE_OFFSETS.slice(), tag, true);
      store.events[newMissId] = {
        name: chapterKey, reviewNum: reviewNum, dateStr: missActual,
        done: false, rating: null, adjusted: true,
        chapterIndex: meta.chapterIndex, wasMissed: true
      };
      delete store.events[evId];
    } catch(x) { meta.dateStr = missActual; meta.wasMissed = true; meta.adjusted = true; }
    saveStore(store);
    return { ok: true, msg: "Missed. Retry: " + missActual + " (no % yet)" };
  }

  if (rating === "hard") {
    meta.done = true; meta.rating = "hard";
    var bh = maybeAddBonusReview(cal, store, chapterKey, reviewNum, today);
    saveStore(store);
    return { ok: true, msg: "Marked Hard." + (bh ? " Bonus review scheduled!" : "") };
  }

  // easy
  meta.done = true; meta.rating = "easy";
  var shift   = 2;
  var dayLoad = buildDayLoad(store, null);
  var futureIds = objKeys(store.events).filter(function(id) {
    var m = store.events[id];
    return !m.done && m.name === chapterKey && m.reviewNum > reviewNum;
  });
  futureIds.sort(function(a,b) {
    return store.events[a].reviewNum - store.events[b].reviewNum;
  });
  var shifted = 0;
  futureIds.forEach(function(fId) {
    var fm      = store.events[fId];
    var desired = addDays(fm.dateStr, shift);
    var actual  = findAvailableDate(desired, dayLoad, 3, today);
    dayLoad[fm.dateStr] = Math.max(0, (dayLoad[fm.dateStr] || 1) - 1);
    dayLoad[actual]     = (dayLoad[actual] || 0) + 1;
    var fTag = keyToTag(fm.name);
    var fNm  = keyToName(fm.name);
    var fCh  = store.chapters[fm.name] || {};
    var calUpdated = false;
    try {
      var fCalEv = cal.getEventById(fId);
      if (fCalEv) {
        fCalEv.deleteEvent();
        var newEvId = createCalEvent(cal, fNm, fm.reviewNum, actual,
          dayLoad[actual] - 1, fCh.offsets || BASE_OFFSETS.slice(), fTag);
        var nm2 = {};
        objKeys(fm).forEach(function(k) { nm2[k] = fm[k]; });
        nm2.dateStr = actual; nm2.adjusted = true;
        store.events[newEvId] = nm2;
        delete store.events[fId];
        calUpdated = true;
      }
    } catch(e) {}
    if (!calUpdated) { store.events[fId].dateStr = actual; store.events[fId].adjusted = true; }
    shifted++;
  });
  var be = maybeAddBonusReview(cal, store, chapterKey, reviewNum, today);
  saveStore(store);
  return { ok: true, msg: "Easy! Shifted " + shifted + " future review(s)." + (be ? " Bonus scheduled!" : "") };
}

function maybeAddBonusReview(cal, store, chapterKey, completedReviewNum, today) {
  var ch = store.chapters[chapterKey];
  if (!ch) return false;
  var currentMax = ch.maxReviews || REVIEWS_PER;
  if (currentMax >= MAX_REVIEWS || completedReviewNum < currentMax) return false;
  var anyMissed = objKeys(store.events).some(function(id) {
    return store.events[id].name === chapterKey && store.events[id].wasMissed;
  });
  if (!anyMissed) return false;
  var bonusNum    = currentMax + 1;
  var bonusDate   = addDays(today, BONUS_GAP_DAYS);
  var dayLoad     = buildDayLoad(store, null);
  var bonusActual = findAvailableDate(bonusDate, dayLoad, 4, today);
  var tag = keyToTag(chapterKey);
  var nm  = keyToName(chapterKey);
  try {
    var bonusId = createCalEvent(cal, nm, bonusNum, bonusActual, 0,
                  ch.offsets || BASE_OFFSETS.slice(), tag, false, true);
    store.events[bonusId] = {
      name: chapterKey, reviewNum: bonusNum, dateStr: bonusActual,
      done: false, rating: null, adjusted: false,
      chapterIndex: ch.chapterIndex, wasMissed: false, isBonus: true
    };
    ch.maxReviews = bonusNum;
    return true;
  } catch(e) { return false; }
}

function api_deleteChapter(chapterKey) {
  var cal   = getOrCreateCalendar();
  var store = loadStore();
  migrateStoreIfNeeded(store);
  if (!store.chapters[chapterKey]) return { ok: false, msg: "Chapter not found." };
  var deleted = 0;
  objKeys(store.events).forEach(function(evId) {
    if (store.events[evId].name !== chapterKey) return;
    if (!store.events[evId].done) {
      try { var e = cal.getEventById(evId); if (e) e.deleteEvent(); } catch(x) {}
    }
    delete store.events[evId]; deleted++;
  });
  delete store.chapters[chapterKey];
  saveStore(store);
  return { ok: true, msg: "Deleted " + deleted + " events for: " + keyToName(chapterKey) };
}

function api_renameChapter(chapterKey, newName) {
  newName = (newName || "").trim();
  if (!newName) return { ok: false, msg: "New name is required." };
  var cal   = getOrCreateCalendar();
  var store = loadStore();
  migrateStoreIfNeeded(store);
  if (!store.chapters[chapterKey]) return { ok: false, msg: "Not found: " + chapterKey };
  var tag      = keyToTag(chapterKey);
  var newKey   = makeChapterKey(tag, newName);
  if (store.chapters[newKey]) return { ok: false, msg: "Already exists: " + newName + " in [" + tag + "]" };
  store.chapters[newKey] = store.chapters[chapterKey];
  delete store.chapters[chapterKey];
  var updated = 0;
  objKeys(store.events).forEach(function(evId) {
    var m = store.events[evId];
    if (m.name !== chapterKey) return;
    m.name = newKey;
    if (!m.done) {
      try {
        var ev = cal.getEventById(evId);
        if (ev) {
          ev.setTitle(makeEventTitle(newName, m.reviewNum, tag));
          ev.setDescription(makeEventDesc(newName, m.reviewNum,
            store.chapters[newKey].offsets, tag));
        }
      } catch(x) {}
    }
    updated++;
  });
  saveStore(store);
  return { ok: true, msg: "Renamed to: " + newName + ". Updated " + updated + " events." };
}

function api_processNow() {
  processAndReschedule();
  var store = loadStore();
  purgeOrphanCalEvents(store, getOrCreateCalendar(), todayStr());
  return { ok: true, msg: "Done! Tags processed and events rescheduled." };
}

function api_archiveCompleted() {
  var store    = loadStore();
  migrateStoreIfNeeded(store);
  var archived = 0;
  objKeys(store.chapters).forEach(function(chKey) {
    var evs     = objValues(store.events).filter(function(m) { return m.name === chKey; });
    var allDone = evs.length > 0 && evs.every(function(m) { return m.done; });
    if (!allDone) return;
    delete store.chapters[chKey];
    objKeys(store.events).forEach(function(id) {
      if (store.events[id].name === chKey) delete store.events[id];
    });
    archived++;
  });
  saveStore(store);
  return { ok: true, msg: "Archived " + archived + " completed chapter(s)." };
}

function api_resetAll() {
  var cal = getOrCreateCalendar();
  cal.getEvents(new Date("2020-01-01"), new Date("2040-01-01"))
     .forEach(function(e) { e.deleteEvent(); });
  PropertiesService.getUserProperties().deleteProperty(STORE_KEY);
  return { ok: true, msg: "All data and events cleared." };
}

// ── ALGORITHM ────────────────────────────────────────────────

function getOffsets(mode, today, baseOffset) {
  if (!mode || mode.type === "standard") return BASE_OFFSETS.slice();
  if (mode.type === "longterm")          return LONG_OFFSETS.slice();
  if (mode.type === "annual")            return YEAR_OFFSETS.slice();
  if (mode.type === "lifetime")          return LIFE_OFFSETS.slice();
  if (mode.type === "playlist2")         return PLAYLIST_2_OFFSETS.slice();
  if (mode.type === "playlist3")         return PLAYLIST_3_OFFSETS.slice();
  if (mode.type === "playlist4")         return PLAYLIST_4_OFFSETS.slice();
  if (mode.type === "interval") {
    var n = Math.max(1, Math.round(mode.days || 3));
    var out = [];
    for (var i = 0; i < REVIEWS_PER; i++) out.push(i * n);
    return out;
  }
  if (mode.type === "range") {
    var r = Math.max(2, Math.min(MAX_REVIEWS, Math.round(mode.reviews || REVIEWS_PER)));
    var endDate   = mode.endDate || addDays(today, 30);
    var startDate = addDays(today, baseOffset || 0);
    var p1 = startDate.split("-"), p2 = endDate.split("-");
    var a  = new Date(+p1[0],+p1[1]-1,+p1[2],12,0,0);
    var b  = new Date(+p2[0],+p2[1]-1,+p2[2],12,0,0);
    var totalDays = Math.max(r-1, Math.round((b-a)/86400000));
    var gap = Math.floor(totalDays / (r-1));
    var out = [];
    for (var i = 0; i < r; i++) out.push(i===0 ? 0 : Math.min(i*gap, totalDays));
    return out;
  }
  return BASE_OFFSETS.slice();
}

function scaleOffsets(availableDays) {
  if (availableDays <= 0) availableDays = 1;
  var maxBase = BASE_OFFSETS[BASE_OFFSETS.length - 1];
  if (availableDays >= maxBase) return BASE_OFFSETS.slice();
  var scale = availableDays / maxBase;
  var seen  = [], out = [];
  for (var i = 0; i < BASE_OFFSETS.length; i++) {
    var val = Math.round(BASE_OFFSETS[i] * scale);
    while (seen.indexOf(val) !== -1 && val <= availableDays) val++;
    val = Math.min(val, availableDays);
    seen.push(val); out.push(val);
    if (out.length === REVIEWS_PER) break;
  }
  while (out.length < REVIEWS_PER) {
    var nv = out[out.length - 1] + 1;
    while (seen.indexOf(nv) !== -1) nv++;
    seen.push(nv);
    out.push(Math.min(nv, availableDays));
  }
  return out;
}

function buildDayLoad(store, excludeEvId) {
  var load = {};
  objKeys(store.events).forEach(function(evId) {
    var m = store.events[evId];
    if (m.done || (excludeEvId && evId === excludeEvId)) return;
    load[m.dateStr] = (load[m.dateStr] || 0) + 1;
  });
  return load;
}

function findAvailableDate(desiredDate, dayLoad, maxShift, minDate) {
  maxShift = maxShift || 4;
  minDate  = minDate  || todayStr();
  for (var delta = 0; delta <= maxShift; delta++) {
    var candidate = addDays(desiredDate, delta);
    if (candidate >= minDate && (dayLoad[candidate] || 0) < MAX_PER_DAY) return candidate;
  }
  for (var d = 1; d <= maxShift; d++) {
    var bwd = addDays(desiredDate, -d);
    if (bwd >= minDate && (dayLoad[bwd] || 0) < MAX_PER_DAY) return bwd;
  }
  return desiredDate >= minDate ? desiredDate : minDate;
}

// ── CALENDAR ─────────────────────────────────────────────────

function getOrCreateCalendar() {
  var existing = CalendarApp.getCalendarsByName(CAL_NAME);
  if (existing.length > 0) return existing[0];
  var cal = CalendarApp.createCalendar(CAL_NAME);
  cal.setColor(CalendarApp.Color.TEAL);
  return cal;
}

function reviewLabel(n) {
  var icons = ["\u2460","\u2461","\u2462","\u2463","\u2464","\u2465","\u2466","\u2467","\u2468"];
  return icons[n - 1] || ("#" + n);
}

function eventColor(reviewNum) {
  var colors = [
    CalendarApp.EventColor.GREEN,  CalendarApp.EventColor.CYAN,
    CalendarApp.EventColor.BLUE,   CalendarApp.EventColor.MAUVE,
    CalendarApp.EventColor.YELLOW, CalendarApp.EventColor.RED,
    CalendarApp.EventColor.RED,    CalendarApp.EventColor.RED
  ];
  return colors[Math.min(reviewNum - 1, colors.length - 1)];
}

function makeEventTitle(name, reviewNum, bookTag, isMissed, isBonus) {
  var tag    = (bookTag && bookTag !== "General") ? "[" + bookTag + "] " : "";
  var prefix = isMissed ? "[RETRY] " : (isBonus ? "[BONUS] " : "");
  return tag + reviewLabel(reviewNum) + " " + prefix + name;
}

function makeEventDesc(name, reviewNum, offsets, bookTag, isMissed, isBonus) {
  var bookLine = (bookTag && bookTag !== "General") ? "\nBook: " + bookTag : "";
  var typeNote = isMissed ? "\nThis is a RETRY — you missed this review before."
               : isBonus  ? "\nThis is a BONUS review — auto-added because you had misses."
               : "";
  return [
    "Chapter: " + name + bookLine + typeNote,
    "Review " + reviewNum + " | Tag this event title OR use the app buttons:",
    "",
    "[E] Easy   - knew it well      (+2 days)",
    "[H] Hard   - needed effort     (unchanged)",
    "[M] Missed - forgot it         (retry in 2 days, no %)",
    "[S] Skip   - did not study     (retry tomorrow, no %)",
    "",
    "Nightly 9pm trigger handles rescheduling automatically."
  ].join("\n");
}

function createCalEvent(cal, name, reviewNum, dateStr, slotIndex, offsets, bookTag, isMissed, isBonus) {
  var p    = dateStr.split("-");
  var date = new Date(parseInt(p[0]), parseInt(p[1]) - 1, parseInt(p[2]), 12, 0, 0);
  var ev   = cal.createAllDayEvent(
    makeEventTitle(name, reviewNum, bookTag, isMissed, isBonus),
    date,
    { description: makeEventDesc(name, reviewNum, offsets, bookTag, isMissed, isBonus) }
  );
  ev.setColor(eventColor(reviewNum));
  ev.addPopupReminder(0);
  return ev.getId();
}

// ── DATE HELPERS ─────────────────────────────────────────────

function dateOnly(d) {
  return Utilities.formatDate(d, Session.getScriptTimeZone(), "yyyy-MM-dd");
}
function todayStr() { return dateOnly(new Date()); }
function addDays(dateStr, n) {
  var p = dateStr.split("-");
  var d = new Date(parseInt(p[0]), parseInt(p[1]) - 1, parseInt(p[2]), 12, 0, 0);
  d.setDate(d.getDate() + n);
  return dateOnly(d);
}
function daysBetween(dateA, dateB) {
  var p1 = dateA.split("-"), p2 = dateB.split("-");
  var a  = new Date(parseInt(p1[0]), parseInt(p1[1]) - 1, parseInt(p1[2]), 12, 0, 0);
  var b  = new Date(parseInt(p2[0]), parseInt(p2[1]) - 1, parseInt(p2[2]), 12, 0, 0);
  return Math.round((b - a) / 86400000);
}

// ── STORAGE (chunked — splits events across multiple keys) ────
// chapters stored in STORE_KEY, events split into STORE_KEY_ev0, _ev1 etc.
var CHUNK_SIZE = 7500;

function loadStore() {
  var props = PropertiesService.getUserProperties();
  var base  = props.getProperty(STORE_KEY);
  if (!base) return { chapters: {}, events: {} };
  var store;
  try { store = JSON.parse(base); } catch(e) { return { chapters: {}, events: {} }; }
  if (store._chunked) {
    store.events = {};
    for (var i = 0; i < store._chunks; i++) {
      var raw = props.getProperty(STORE_KEY + "_ev" + i);
      if (!raw) continue;
      try {
        var chunk = JSON.parse(raw);
        Object.keys(chunk).forEach(function(k) { store.events[k] = chunk[k]; });
      } catch(e) {}
    }
    delete store._chunked; delete store._chunks;
  }
  return store;
}

function saveStore(store) {
  var props  = PropertiesService.getUserProperties();
  var evKeys = Object.keys(store.events || {});
  var chunks = [], cur = {}, curSize = 0;
  evKeys.forEach(function(k) {
    var s = k.length + JSON.stringify(store.events[k]).length + 4;
    if (curSize + s > CHUNK_SIZE && Object.keys(cur).length > 0) {
      chunks.push(cur); cur = {}; curSize = 0;
    }
    cur[k] = store.events[k]; curSize += s;
  });
  if (Object.keys(cur).length > 0) chunks.push(cur);

  var base = { chapters: store.chapters, _chunked: true, _chunks: chunks.length };
  props.setProperty(STORE_KEY, JSON.stringify(base));
  chunks.forEach(function(chunk, i) {
    props.setProperty(STORE_KEY + "_ev" + i, JSON.stringify(chunk));
  });
  for (var i = chunks.length; i < 10; i++) props.deleteProperty(STORE_KEY + "_ev" + i);
}
function objKeys(obj)   { return Object.keys(obj || {}); }
function objValues(obj) { return Object.keys(obj || {}).map(function(k) { return obj[k]; }); }

// ── NIGHTLY PROCESSOR ────────────────────────────────────────

function processAndReschedule() {
  var cal      = getOrCreateCalendar();
  var store    = loadStore();
  migrateStoreIfNeeded(store);
  var today    = todayStr();
  var tomorrow = addDays(today, 1);
  var rated    = 0, shifted = 0, skips = 0, misses = 0;

  objKeys(store.events).forEach(function(evId) {
    var meta = store.events[evId];
    if (meta.done) return;
    var calEv = null;
    try { calEv = cal.getEventById(evId); } catch(e) {}
    if (!calEv) return;

    var title  = calEv.getTitle();
    var rating = null;
    if      (title.indexOf("[E]") !== -1) rating = "easy";
    else if (title.indexOf("[H]") !== -1) rating = "hard";
    else if (title.indexOf("[M]") !== -1) rating = "miss";
    else if (title.indexOf("[S]") !== -1) rating = "skip";
    if (!rating) return;
    rated++;

    var chKey = meta.name;
    var ch    = store.chapters[chKey] || {};
    var tag   = keyToTag(chKey);
    var nm    = keyToName(chKey);

    if (rating === "miss") {
      meta.wasMissed = true;
      var missMin    = addDays(today, 2);
      var missLoad   = buildDayLoad(store, null);
      var missActual = findAvailableDate(missMin, missLoad, 3, missMin);
      calEv.deleteEvent();
      var newMissId  = createCalEvent(cal, nm, meta.reviewNum, missActual, 0,
                       ch.offsets || BASE_OFFSETS.slice(), tag, true);
      store.events[newMissId] = {
        name: chKey, reviewNum: meta.reviewNum, dateStr: missActual,
        done: false, rating: null, adjusted: true,
        chapterIndex: meta.chapterIndex, wasMissed: true
      };
      delete store.events[evId]; misses++; return;
    }

    if (rating === "skip") {
      var skipLoad   = buildDayLoad(store, null);
      var skipActual = findAvailableDate(tomorrow, skipLoad, 3, tomorrow);
      calEv.deleteEvent();
      var newEvId    = createCalEvent(cal, nm, meta.reviewNum, skipActual, 0,
                       ch.offsets || BASE_OFFSETS.slice(), tag);
      store.events[newEvId] = {
        name: chKey, reviewNum: meta.reviewNum, dateStr: skipActual,
        done: false, rating: null, adjusted: true,
        chapterIndex: meta.chapterIndex, wasMissed: meta.wasMissed || false
      };
      delete store.events[evId]; skips++; return;
    }

    if (rating === "hard") {
      meta.done = true; meta.rating = "hard";
      maybeAddBonusReview(cal, store, chKey, meta.reviewNum, today);
      return;
    }

    meta.done = true; meta.rating = "easy";
    var shift     = 2;
    var dayLoad   = buildDayLoad(store, null);
    var futureIds = objKeys(store.events).filter(function(id) {
      var m = store.events[id];
      return !m.done && m.name === chKey && m.reviewNum > meta.reviewNum;
    });
    futureIds.sort(function(a,b) {
      return store.events[a].reviewNum - store.events[b].reviewNum;
    });
    futureIds.forEach(function(fId) {
      var fm = store.events[fId];
      var fCalEv = null;
      try { fCalEv = cal.getEventById(fId); } catch(e) {}
      if (!fCalEv) return;
      var desired = addDays(fm.dateStr, shift);
      if (desired < today) desired = today;
      var actual  = findAvailableDate(desired, dayLoad, 3, today);
      dayLoad[fm.dateStr] = Math.max(0, (dayLoad[fm.dateStr] || 1) - 1);
      dayLoad[actual]     = (dayLoad[actual] || 0) + 1;
      var fCh  = store.chapters[fm.name] || {};
      var fTag = keyToTag(fm.name);
      var fNm  = keyToName(fm.name);
      fCalEv.deleteEvent();
      var newId = createCalEvent(cal, fNm, fm.reviewNum, actual,
                  dayLoad[actual] - 1, fCh.offsets || BASE_OFFSETS.slice(), fTag);
      var nmObj = {};
      objKeys(fm).forEach(function(k) { nmObj[k] = fm[k]; });
      nmObj.dateStr = actual; nmObj.adjusted = true;
      store.events[newId] = nmObj;
      delete store.events[fId]; shifted++;
    });
    maybeAddBonusReview(cal, store, chKey, meta.reviewNum, today);
  });

  saveStore(store);
  Logger.log("Processed: rated=" + rated + " shifted=" + shifted + " skips=" + skips + " misses=" + misses);
}

// SAFE resumable regeneration.
// Does NOT delete first. Finds what is MISSING and creates only that.
// Safe to run multiple times — skips chapters that already have correct events.
// Run from Apps Script editor: select regenerateUpcoming, click Run.
function regenerateUpcoming() {
  var cal   = getOrCreateCalendar();
  var store = loadStore();
  migrateStoreIfNeeded(store);
  var today   = todayStr();
  var created = 0, skipped = 0;

  // Build day load + book load from existing pending events
  var dayLoad  = {};  // date -> total count
  var bookLoad = {};  // date -> { bookTag -> count }
  objKeys(store.events).forEach(function(id) {
    var m = store.events[id];
    if (m.done) return;
    dayLoad[m.dateStr] = (dayLoad[m.dateStr] || 0) + 1;
    var t = keyToTag(m.name);
    if (!bookLoad[m.dateStr]) bookLoad[m.dateStr] = {};
    bookLoad[m.dateStr][t] = (bookLoad[m.dateStr][t] || 0) + 1;
  });

  objKeys(store.chapters).forEach(function(chKey) {
    var ch  = store.chapters[chKey];
    var tag = keyToTag(chKey);
    var nm  = keyToName(chKey);
    var offsets   = ch.offsets || BASE_OFFSETS.slice();
    var maxRev    = ch.maxReviews || REVIEWS_PER;
    var addedDate = ch.addedDate || today;
    var introDay  = ch.introDay  || 0;

    // Find which reviewNums already exist (done OR pending) for this chapter
    var existingNums = {};
    objKeys(store.events).forEach(function(id) {
      var m = store.events[id];
      if (m.name === chKey) existingNums[m.reviewNum] = true;
    });

    // Create only the missing ones
    for (var ri = 0; ri < maxRev; ri++) {
      var revNum = ri + 1;
      if (existingNums[revNum]) { skipped++; continue; } // already exists

      var offset  = offsets[ri] !== undefined ? offsets[ri] : (ri * 7);
      var desired = addDays(addedDate, introDay + offset);
      if (desired < today) desired = today;

      // Find slot with room AND good book diversity (interleaving)
      var actual = findInterleavedDate(desired, dayLoad, bookLoad, tag, 14);
      dayLoad[actual]  = (dayLoad[actual]  || 0) + 1;
      if (!bookLoad[actual]) bookLoad[actual] = {};
      bookLoad[actual][tag] = (bookLoad[actual][tag] || 0) + 1;

      try {
        var evId = createCalEvent(cal, nm, revNum, actual, 0, offsets, tag,
                   false, revNum > REVIEWS_PER);
        store.events[evId] = {
          name: chKey, reviewNum: revNum, dateStr: actual,
          done: false, rating: null, calDirty: false,
          chapterIndex: ch.chapterIndex || 0, wasMissed: false,
          isBonus: revNum > REVIEWS_PER
        };
        created++;
        // Save every 20 events to preserve progress if timeout hits
        if (created % 20 === 0) saveStore(store);
      } catch(e) {
        Logger.log("Failed: " + nm + " rev " + revNum + ": " + e);
      }
    }
  });

  saveStore(store);
  Logger.log("regenerateUpcoming done. created=" + created + " skipped=" + skipped);
}


// Finds the best date enforcing book balance per day.
// Rule: no single book can exceed 40% of a day's total events.
// E.g. day with 10 events → max 4 from any one book.
// Searches forward from desired date, picks earliest day where:
//   1. Total < maxPerDay (hard cap = 8)
//   2. This book's count < 40% of (total + 1)
function findInterleavedDate(desired, dayLoad, bookLoad, tag, maxShift) {
  maxShift = maxShift || 14;
  var maxDay = 8;

  for (var d = 0; d <= maxShift; d++) {
    var c        = addDays(desired, d);
    var total    = dayLoad[c] || 0;
    if (total >= maxDay) continue;
    var sameBook = (bookLoad[c] && bookLoad[c][tag]) ? bookLoad[c][tag] : 0;
    var newTotal = total + 1;
    // Allow this slot if same-book share stays under 40%
    if (sameBook / newTotal < 0.33) return c;
  }
  // Fallback: if no perfectly balanced day found in window,
  // just pick the least-concentrated day
  var best = desired, bestRatio = Infinity;
  for (var d2 = 0; d2 <= maxShift; d2++) {
    var c2    = addDays(desired, d2);
    var tot   = dayLoad[c2] || 0;
    if (tot >= maxDay) continue;
    var same  = (bookLoad[c2] && bookLoad[c2][tag]) ? bookLoad[c2][tag] : 0;
    var ratio = same / (tot + 1);
    if (ratio < bestRatio) { bestRatio = ratio; best = c2; }
  }
  return best;
}

// ── FIX DUPLICATES ───────────────────────────────────────────
// Run from Apps Script editor: select fixDuplicates, click Run.
// Fast — only calls getEventById on duplicate entries, not all events.
// Safe to run multiple times.
function fixDuplicates() {
  var cal   = getOrCreateCalendar();
  var store = loadStore();
  migrateStoreIfNeeded(store);
  var today = todayStr();

  // Step 1: Find duplicate store entries (same chapterKey+reviewNum, multiple IDs)
  var seen     = {};  // "chapterKey::reviewNum" -> best evId
  var toDelete = []; // evIds to remove

  objKeys(store.events).forEach(function(id) {
    var m = store.events[id];
    if (m.done) return;
    var k = m.name + "::" + m.reviewNum;
    if (!seen[k]) { seen[k] = id; return; }
    // Duplicate — keep the one with the later dateStr (most recently generated)
    var keptId = seen[k];
    if (m.dateStr >= store.events[keptId].dateStr) {
      toDelete.push(keptId);
      seen[k] = id;
    } else {
      toDelete.push(id);
    }
  });

  // Delete duplicate store entries + their calendar events
  var storeDupes = 0;
  toDelete.forEach(function(id) {
    try { var e = cal.getEventById(id); if (e) e.deleteEvent(); } catch(x) {}
    delete store.events[id];
    storeDupes++;
  });
  if (storeDupes) saveStore(store);
  Logger.log("Store dupes removed: " + storeDupes);

  // Step 2: Scan calendar for next 60 days, delete events not in store
  // (orphans left by old regenerateUpcoming runs)
  var start   = new Date();
  var end     = new Date(); end.setDate(end.getDate() + 60);
  var calEvs  = cal.getEvents(start, end);
  var orphans = 0, calDupes = 0;
  var titleDaySeen = {};

  calEvs.forEach(function(ev) {
    var evId  = ev.getId();
    var title = ev.getTitle();
    var date  = Utilities.formatDate(ev.getAllDayStartDate(),
                Session.getScriptTimeZone(), "yyyy-MM-dd");
    var tdKey = title + "::" + date;

    // Orphan: in calendar but not in store
    if (!store.events[evId]) {
      try { ev.deleteEvent(); orphans++; } catch(e) {}
      return;
    }
    // Duplicate title+date: keep first, delete rest
    if (titleDaySeen[tdKey]) {
      try { ev.deleteEvent(); calDupes++; } catch(e) {}
    } else {
      titleDaySeen[tdKey] = evId;
    }
  });

  Logger.log("Orphans deleted: " + orphans);
  Logger.log("Calendar dupes deleted: " + calDupes);
  Logger.log("fixDuplicates done. storeDupes=" + storeDupes +
             " orphans=" + orphans + " calDupes=" + calDupes);
}

// ── BALANCE DAYS ─────────────────────────────────────────────
// Redistributes ALL pending events (including today) so each day
// has roughly the same number of reviews.
// Sparse end days (below 50% of target) get merged into previous days.
// Run from Apps Script editor: select balanceDays, click Run.
// daysLimit: how many days from today to balance (default 35)
// Example: balanceDays(30) or balanceDays(40)
// To change: edit the number in balanceDaysNow() below
function balanceDays(daysLimit) {
  daysLimit = daysLimit || 35;
  var cal      = getOrCreateCalendar();
  var store    = loadStore();
  migrateStoreIfNeeded(store);
  var today    = todayStr();
  var limitEnd = addDays(today, daysLimit);

  // Collect ALL pending events from today up to daysLimit
  var allIds = objKeys(store.events).filter(function(id) {
    var m = store.events[id];
    return !m.done && m.dateStr >= today && m.dateStr <= limitEnd;
  });

  if (!allIds.length) { Logger.log("balanceDays: nothing to balance."); return; }

  // Sort by current date then reviewNum
  allIds.sort(function(a, b) {
    var ma = store.events[a], mb = store.events[b];
    if (ma.dateStr !== mb.dateStr) return ma.dateStr < mb.dateStr ? -1 : 1;
    return ma.reviewNum - mb.reviewNum;
  });

  // Calculate target per day
  var totalEvents = allIds.length;
  var firstDate   = store.events[allIds[0]].dateStr;
  var lastDate    = store.events[allIds[allIds.length-1]].dateStr;
  var p1 = firstDate.split("-"), p2 = lastDate.split("-");
  var d1 = new Date(+p1[0],+p1[1]-1,+p1[2],12,0,0);
  var d2 = new Date(+p2[0],+p2[1]-1,+p2[2],12,0,0);
  var totalDays   = Math.max(1, Math.round((d2-d1)/86400000) + 1);
  var targetPerDay = Math.min(8, Math.max(3, Math.ceil(totalEvents / totalDays)));
  var sparseThreshold = Math.floor(targetPerDay * 0.7); // days below this get merged
  Logger.log("balanceDays: " + totalEvents + " events, " + totalDays + " days, target=" +
             targetPerDay + ", sparseThreshold=" + sparseThreshold);

  // Build load maps
  var dayLoad  = {};
  var bookLoad = {};

  function assignEvent(id, date) {
    var m  = store.events[id];
    var tag = keyToTag(m.name);
    dayLoad[date]  = (dayLoad[date] || 0) + 1;
    if (!bookLoad[date]) bookLoad[date] = {};
    bookLoad[date][tag] = (bookLoad[date][tag] || 0) + 1;
    if (m.dateStr !== date) {
      m.dateStr  = date;
      m.calDirty = false;
      try {
        var ev = cal.getEventById(id);
        if (ev) {
          var p = date.split("-");
          ev.setAllDayDate(new Date(+p[0],+p[1]-1,+p[2],12,0,0));
        } else { m.calDirty = true; }
      } catch(e) { m.calDirty = true; }
    }
  }

  function findBestDate(fromDate, tag) {
    // Pass 1: find day under target WITH good book balance
    for (var d = 0; d < daysWindow; d++) {
      var c     = addDays(today, d);
      var total = dayLoad[c] || 0;
      if (total >= targetPerDay) continue;
      var same  = (bookLoad[c] && bookLoad[c][tag]) ? bookLoad[c][tag] : 0;
      if (same / (total + 1) < 0.33) return c;
    }
    // Pass 2: ignore book balance, just find least loaded day
    var best = today, minL = Infinity;
    for (var d2 = 0; d2 < daysWindow; d2++) {
      var c2 = addDays(today, d2);
      var l  = dayLoad[c2] || 0;
      if (l < minL) { minL = l; best = c2; }
    }
    return best;
  }

  // Assign all events
  var moved = 0;
  allIds.forEach(function(id) {
    var m    = store.events[id];
    var tag  = keyToTag(m.name);
    var best = findBestDate(m.dateStr, tag);
    var old  = m.dateStr;
    assignEvent(id, best);
    if (m.dateStr !== old) moved++;
    if (moved > 0 && moved % 30 === 0) saveStore(store);
  });

  // Merge sparse end days: find days with fewer than sparseThreshold events
  // and pull their events forward to the nearest non-full day
  var dateSet = {};
  objKeys(store.events).forEach(function(id) {
    var m = store.events[id];
    if (!m.done && m.dateStr >= today) dateSet[m.dateStr] = true;
  });
  var allDates = Object.keys(dateSet).sort();
  // Merge sparse days forward — pull events from thin days into nearest fuller day
  // Scan forward: if a day is sparse, move its events to the next day with room
  for (var di = 0; di < allDates.length; di++) {
    var date  = allDates[di];
    if (!date) continue;
    var count = dayLoad[date] || 0;
    if (count === 0 || count >= sparseThreshold) continue;
    // This day is sparse — move its events to the next populated day
    var sparseIds = objKeys(store.events).filter(function(id) {
      return !store.events[id].done && store.events[id].dateStr === date;
    });
    sparseIds.forEach(function(id) {
      var tag  = keyToTag(store.events[id].name);
      // Find next day that has room (start from next day)
      var nextDay = addDays(date, 1);
      var best = findBestDate(nextDay, tag);
      // Only move if destination isn't already over target
      if ((dayLoad[best] || 0) < targetPerDay) {
        dayLoad[date] = Math.max(0, (dayLoad[date] || 1) - 1);
        assignEvent(id, best);
      }
    });
  }

  saveStore(store);
  Logger.log("balanceDays done. moved=" + moved + "/" + totalEvents + " within " + daysLimit + " days");
}

// ← Change the number here to balance different windows:
function balanceDaysNow() { balanceDays(35); }

// ── SCHEDULE SNAPSHOTS ───────────────────────────────────────
// saveSnapshot()   — saves current event dates as a named snapshot
// listSnapshots()  — logs all saved snapshots with their names/dates
// restoreSnapshot(name) — restores a previously saved snapshot
//
// Snapshots stored in PropertiesService under "sr_snap_<name>"
// Each snapshot = { name, savedAt, events: { evId: dateStr } }

var SNAP_PREFIX = "sr_snap_";

function saveSnapshot(name) {
  name = (name || "snapshot_" + todayStr()).trim().replace(/[^a-zA-Z0-9_\-]/g, "_");
  var store    = loadStore();
  var snapshot = { name: name, savedAt: todayStr(), events: {} };

  objKeys(store.events).forEach(function(id) {
    var m = store.events[id];
    if (!m.done) snapshot.events[id] = m.dateStr;
  });

  var json = JSON.stringify(snapshot);
  if (json.length > 9000) {
    Logger.log("ERROR: Snapshot too large (" + json.length + " bytes). Archive completed chapters first.");
    return;
  }
  PropertiesService.getUserProperties().setProperty(SNAP_PREFIX + name, json);
  Logger.log("Snapshot saved: '" + name + "' (" + Object.keys(snapshot.events).length + " events)");
}

function listSnapshots() {
  var props = PropertiesService.getUserProperties().getProperties();
  var found = 0;
  Object.keys(props).forEach(function(k) {
    if (k.indexOf(SNAP_PREFIX) !== 0) return;
    try {
      var s = JSON.parse(props[k]);
      Logger.log("Snapshot: '" + s.name + "' | saved: " + s.savedAt +
                 " | events: " + Object.keys(s.events).length);
      found++;
    } catch(e) {}
  });
  if (!found) Logger.log("No snapshots found.");
}

function deleteSnapshot(name) {
  name = (name || "").trim();
  if (!name) { Logger.log("Provide a name."); return; }
  PropertiesService.getUserProperties().deleteProperty(SNAP_PREFIX + name);
  Logger.log("Snapshot deleted: '" + name + "'");
}

function restoreSnapshot(name) {
  name = (name || "").trim();
  if (!name) { Logger.log("Provide snapshot name. Use listSnapshots() to see available."); return; }

  var raw = PropertiesService.getUserProperties().getProperty(SNAP_PREFIX + name);
  if (!raw) { Logger.log("Snapshot not found: '" + name + "'"); return; }

  var snapshot = JSON.parse(raw);
  var cal      = getOrCreateCalendar();
  var store    = loadStore();
  var today    = todayStr();
  var moved    = 0, missing = 0;

  Object.keys(snapshot.events).forEach(function(evId) {
    var targetDate = snapshot.events[evId];
    var m          = store.events[evId];
    if (!m || m.done) return; // skip done or missing events

    if (m.dateStr === targetDate) return; // already correct

    m.dateStr  = targetDate;
    m.calDirty = false;

    // Move calendar event in-place
    try {
      var ev = cal.getEventById(evId);
      if (ev) {
        var p = targetDate.split("-");
        ev.setAllDayDate(new Date(+p[0], +p[1]-1, +p[2], 12, 0, 0));
        moved++;
      } else { m.calDirty = true; missing++; }
    } catch(e) { m.calDirty = true; missing++; }
  });

  saveStore(store);
  Logger.log("Snapshot '" + name + "' restored. moved=" + moved + " missing=" + missing);
}

// Convenience wrappers — change the name string to whatever you want:
function saveSnapshotNow()    { saveSnapshot("my_schedule_" + todayStr()); }
function restoreSnapshotNow() { restoreSnapshot("my_schedule_2026-03-14"); } // change date

// ── FIX REVIEW ORDER ─────────────────────────────────────────
// Ensures reviews within each chapter are in correct sequence:
// review 1 < review 2 < review 3 ... (no review 3 before review 2)
// Also ensures minimum gap between reviews matches original offsets.
// Run from Apps Script editor: select fixReviewOrder, click Run.
function fixReviewOrder() {
  var cal   = getOrCreateCalendar();
  var store = loadStore();
  migrateStoreIfNeeded(store);
  var today = todayStr();
  var fixed = 0;

  objKeys(store.chapters).forEach(function(chKey) {
    var ch        = store.chapters[chKey];
    var offsets   = ch.offsets || BASE_OFFSETS.slice();
    var addedDate = ch.addedDate || today;
    var introDay  = ch.introDay  || 0;

    // Get all pending events for this chapter, sorted by reviewNum
    var pending = objKeys(store.events)
      .filter(function(id) {
        return store.events[id].name === chKey && !store.events[id].done;
      })
      .sort(function(a, b) {
        return store.events[a].reviewNum - store.events[b].reviewNum;
      });

    if (pending.length < 2) return;

    // Calculate ideal dates based on original offsets
    // But anchor to today if original date already passed
    var idealDates = pending.map(function(id) {
      var m      = store.events[id];
      var ri     = m.reviewNum - 1;
      var offset = offsets[ri] !== undefined ? offsets[ri] : (ri * 7);
      var ideal  = addDays(addedDate, introDay + offset);
      return ideal < today ? today : ideal;
    });

    // Enforce strict ordering: each review must be >= 1 day after previous
    // and as close to ideal as possible
    var assignedDates = [];
    for (var i = 0; i < pending.length; i++) {
      var ideal = idealDates[i];
      var minDate = i === 0 ? today : addDays(assignedDates[i-1], 1);
      var assigned = ideal < minDate ? minDate : ideal;
      assignedDates.push(assigned);
    }

    // Apply if anything changed
    for (var j = 0; j < pending.length; j++) {
      var id = pending[j];
      var m  = store.events[id];
      if (m.dateStr === assignedDates[j]) continue;
      var oldDate    = m.dateStr;
      m.dateStr      = assignedDates[j];
      m.calDirty     = false;
      // Move in calendar
      try {
        var ev = cal.getEventById(id);
        if (ev) {
          var p = assignedDates[j].split("-");
          ev.setAllDayDate(new Date(+p[0], +p[1]-1, +p[2], 12, 0, 0));
        } else { m.calDirty = true; }
      } catch(e) { m.calDirty = true; }
      fixed++;
    }
  });

  saveStore(store);
  Logger.log("fixReviewOrder done. fixed=" + fixed + " events.");
}

// ── COMPRESS SCHEDULE ────────────────────────────────────────
// Pulls ALL pending events into a window of N days from today.
// Target: ~10 events per day, max 12, book-balanced (40% cap).
// Run from Apps Script editor: select compressSchedule, click Run.
function compressSchedule(daysWindow) {
  daysWindow = daysWindow || 35;
  var cal     = getOrCreateCalendar();
  var store   = loadStore();
  migrateStoreIfNeeded(store);
  var today   = todayStr();
  var endDate = addDays(today, daysWindow - 1);
  var maxPerDay = 12;

  // ALL pending events regardless of current date
  var allIds = objKeys(store.events).filter(function(id) {
    return !store.events[id].done;
  });

  if (!allIds.length) { Logger.log("Nothing to compress."); return; }

  var total = allIds.length;
  var target = Math.min(maxPerDay, Math.ceil(total / daysWindow));
  Logger.log("compressSchedule: " + total + " events into " + daysWindow +
             " days, target=" + target + "/day");

  // Sort by reviewNum first (lower reviews earlier), then by chapterIndex
  allIds.sort(function(a, b) {
    var ma = store.events[a], mb = store.events[b];
    if (ma.reviewNum !== mb.reviewNum) return ma.reviewNum - mb.reviewNum;
    return (ma.chapterIndex||0) - (mb.chapterIndex||0);
  });

  var dayLoad  = {};
  var bookLoad = {};
  var moved    = 0;

  allIds.forEach(function(id) {
    var m   = store.events[id];
    var tag = keyToTag(m.name);

    // Find best day in window with room + book balance
    var best = null;
    for (var d = 0; d < daysWindow; d++) {
      var c     = addDays(today, d);
      var total = dayLoad[c] || 0;
      if (total >= maxPerDay) continue;
      var same  = (bookLoad[c] && bookLoad[c][tag]) ? bookLoad[c][tag] : 0;
      if (same / (total + 1) < 0.33) { best = c; break; }
    }
    // Fallback: least loaded day in window
    if (!best) {
      var minL = Infinity;
      for (var d2 = 0; d2 < daysWindow; d2++) {
        var c2 = addDays(today, d2);
        if ((dayLoad[c2]||0) < minL) { minL = dayLoad[c2]||0; best = c2; }
      }
    }
    if (!best) best = today;

    dayLoad[best]  = (dayLoad[best] || 0) + 1;
    if (!bookLoad[best]) bookLoad[best] = {};
    bookLoad[best][tag] = (bookLoad[best][tag] || 0) + 1;

    if (m.dateStr !== best) {
      m.dateStr  = best;
      m.calDirty = false;
      try {
        var ev = cal.getEventById(id);
        if (ev) {
          var p = best.split("-");
          ev.setAllDayDate(new Date(+p[0],+p[1]-1,+p[2],12,0,0));
        } else { m.calDirty = true; }
      } catch(e) { m.calDirty = true; }
      moved++;
    }

    if (moved % 30 === 0 && moved > 0) saveStore(store);
  });

  saveStore(store);
  Logger.log("compressSchedule done. moved=" + moved + "/" + total);
}

// ── CUSTOMIZE HERE ───────────────────────────────────────────
// Option A: compress into N days (events per day calculated automatically)
function compressScheduleNow() { compressSchedule(35); }

// Option B: compress with fixed N events per day (days calculated automatically)
// e.g. compressScheduleByLoad(10) = 10 events/day, as many days as needed
function compressScheduleByLoad(eventsPerDay) {
  eventsPerDay = eventsPerDay || 10;
  var store = loadStore();
  var total = objKeys(store.events).filter(function(id) {
    return !store.events[id].done;
  }).length;
  var daysNeeded = Math.ceil(total / eventsPerDay);
  Logger.log("compressScheduleByLoad: " + total + " events / " +
             eventsPerDay + " per day = " + daysNeeded + " days");
  compressSchedule(daysNeeded);
}

// ← Run one of these:
// compressScheduleNow()        — fit everything into 35 days
// compressScheduleByLoad(10)   — 10 events/day, however many days needed
// compressScheduleByLoad(8)    — 8 events/day
// compressSchedule(45)         — fit into 45 days

// ── LEARNING TASKS ───────────────────────────────────────────
// Scheduled one-time tasks (e.g. "Watch video 1") that appear in
// Today's Sessions and are balanced across days like spaced rep events.
var LEARN_KEY = "sr_learn_v1";

function loadLearn() {
  var raw = PropertiesService.getUserProperties().getProperty(LEARN_KEY);
  if (!raw) return { tasks: [] };
  try { return JSON.parse(raw); } catch(e) { return { tasks: [] }; }
}
function saveLearn(ls) {
  PropertiesService.getUserProperties().setProperty(LEARN_KEY, JSON.stringify(ls));
}

function api_getLearnTasks() {
  return loadLearn();
}

// Add one or more learning tasks with optional date
// tasks: [{text, date}] or single {text, date}
function api_addLearnTasks(tasksArr, defaultDate) {
  if (!Array.isArray(tasksArr)) tasksArr = [tasksArr];
  var ls      = loadLearn();
  var today   = todayStr();
  var added   = 0;
  tasksArr.forEach(function(t) {
    var text = (t.text || t || "").trim();
    if (!text) return;
    ls.tasks.push({
      id:      genId(),
      text:    text,
      date:    t.date || defaultDate || today,
      done:    false,
      addedAt: today
    });
    added++;
  });
  saveLearn(ls);
  return { ok: true, added: added };
}

function api_toggleLearnTask(taskId) {
  var ls = loadLearn();
  for (var i = 0; i < ls.tasks.length; i++) {
    if (ls.tasks[i].id === taskId) {
      ls.tasks[i].done = !ls.tasks[i].done;
      saveLearn(ls); return { ok: true, done: ls.tasks[i].done };
    }
  }
  return { ok: false };
}

function api_editLearnTask(taskId, newText, newDate) {
  var ls = loadLearn();
  for (var i = 0; i < ls.tasks.length; i++) {
    if (ls.tasks[i].id === taskId) {
      if (newText) ls.tasks[i].text = newText.trim();
      if (newDate !== undefined) ls.tasks[i].date = newDate;
      saveLearn(ls); return { ok: true };
    }
  }
  return { ok: false };
}

function api_deleteLearnTask(taskId) {
  var ls = loadLearn();
  ls.tasks = ls.tasks.filter(function(t) { return t.id !== taskId; });
  saveLearn(ls); return { ok: true };
}


// ── LEARNING TASKS ───────────────────────────────────────────
// Scheduled one-time tasks that appear in Today's Sessions.
var LEARN_KEY = "sr_learn_v1";

function loadLearn() {
  var raw = PropertiesService.getUserProperties().getProperty(LEARN_KEY);
  if (!raw) return { tasks: [] };
  try { return JSON.parse(raw); } catch(e) { return { tasks: [] }; }
}
function saveLearn(ls) {
  PropertiesService.getUserProperties().setProperty(LEARN_KEY, JSON.stringify(ls));
}

function api_getLearnTasks() { return loadLearn(); }

function api_addLearnTasks(tasksArr, defaultDate) {
  if (!Array.isArray(tasksArr)) tasksArr = [tasksArr];
  var ls = loadLearn(), today = todayStr(), added = 0;
  tasksArr.forEach(function(t) {
    var text = (t.text || t || "").trim();
    if (!text) return;
    ls.tasks.push({ id: genId(), text: text, date: t.date || defaultDate || today, done: false, addedAt: today });
    added++;
  });
  saveLearn(ls);
  return { ok: true, added: added };
}

function api_toggleLearnTask(taskId) {
  var ls = loadLearn();
  for (var i = 0; i < ls.tasks.length; i++) {
    if (ls.tasks[i].id === taskId) {
      ls.tasks[i].done = !ls.tasks[i].done;
      saveLearn(ls); return { ok: true, done: ls.tasks[i].done };
    }
  }
  return { ok: false };
}

function api_editLearnTask(taskId, newText, newDate) {
  var ls = loadLearn();
  for (var i = 0; i < ls.tasks.length; i++) {
    if (ls.tasks[i].id === taskId) {
      if (newText) ls.tasks[i].text = newText.trim();
      if (newDate !== undefined) ls.tasks[i].date = newDate;
      saveLearn(ls); return { ok: true };
    }
  }
  return { ok: false };
}

function api_deleteLearnTask(taskId) {
  var ls = loadLearn();
  ls.tasks = ls.tasks.filter(function(t) { return t.id !== taskId; });
  saveLearn(ls); return { ok: true };
}

// Bulk-add learning tasks spread across days
function api_addLearnTasksBulk(tasksText, startDate, daysWindow) {
  var names = (tasksText || "").split("\n").map(function(n) { return n.trim(); }).filter(Boolean);
  if (!names.length) return { ok: false, msg: "No tasks provided." };
  startDate  = startDate  || todayStr();
  daysWindow = daysWindow || 7;
  var store = loadStore(), ls = loadLearn(), today = todayStr();
  var dayLoad = {};
  objKeys(store.events).forEach(function(id) {
    var m = store.events[id];
    if (!m.done && m.dateStr >= today) dayLoad[m.dateStr] = (dayLoad[m.dateStr] || 0) + 1;
  });
  ls.tasks.forEach(function(t) {
    if (!t.done && t.date >= today) dayLoad[t.date] = (dayLoad[t.date] || 0) + 1;
  });
  var added = 0;
  names.forEach(function(text) {
    var best = startDate, minLoad = Infinity;
    for (var d = 0; d < daysWindow; d++) {
      var c = addDays(startDate, d), l = dayLoad[c] || 0;
      if (l < minLoad) { minLoad = l; best = c; }
    }
    dayLoad[best] = (dayLoad[best] || 0) + 1;
    ls.tasks.push({ id: genId(), text: text, date: best, done: false, addedAt: today });
    added++;
  });
  saveLearn(ls);
  return { ok: true, msg: "Added " + added + " task(s) across " + daysWindow + " days." };
}


// ── DELETE PLAYLIST ───────────────────────────────────────────
// Deletes all chapters, events and task groups for a playlist/book tag
// groupTitle: optional — also delete task groups matching this title
function api_deletePlaylist(bookTag, groupTitle) {
  bookTag = (bookTag || "").trim();
  if (!bookTag) return { ok: false, msg: "No book tag provided." };

  var cal   = getOrCreateCalendar();
  var store = loadStore();
  migrateStoreIfNeeded(store);

  var chKeys = objKeys(store.chapters).filter(function(k) {
    return keyToTag(k) === bookTag;
  });

  var evDeleted = 0;
  chKeys.forEach(function(chKey) {
    objKeys(store.events).forEach(function(evId) {
      if (store.events[evId].name !== chKey) return;
      if (!store.events[evId].done) {
        try { var e = cal.getEventById(evId); if (e) e.deleteEvent(); } catch(x) {}
      }
      delete store.events[evId]; evDeleted++;
    });
    delete store.chapters[chKey];
  });
  if (chKeys.length) saveStore(store);

  // Delete matching task groups
  var ts = loadTasks(); var groupsDeleted = 0;
  objKeys(ts.groups).forEach(function(gid) {
    var g = ts.groups[gid];
    var matchTag   = g.title && g.title.toLowerCase().indexOf(bookTag.toLowerCase()) !== -1;
    var matchTitle = groupTitle && g.title && g.title.toLowerCase().indexOf(groupTitle.toLowerCase()) !== -1;
    if (matchTag || matchTitle) { delete ts.groups[gid]; groupsDeleted++; }
  });
  if (groupsDeleted) saveTasks(ts);

  return {
    ok: true,
    msg: "Deleted [" + bookTag + "]: " + chKeys.length + " chapters, " +
         evDeleted + " events, " + groupsDeleted + " task group(s)."
  };
}


// ── DELETE PLAYLIST ───────────────────────────────────────────
// Deletes all chapters + events for a bookTag AND matching task groups
function api_deletePlaylist(bookTag) {
  return api_deleteBook(bookTag);
}

// ── DELETE PLAYLIST ───────────────────────────────────────────
// Deletes all chapters/events for a book tag AND all task groups
// whose title starts with the given group name prefix.
function api_deletePlaylist(bookTag, groupTitlePrefix) {
  bookTag          = (bookTag || "").trim();
  groupTitlePrefix = (groupTitlePrefix || bookTag).trim().toLowerCase();

  var result = { chaptersDeleted: 0, eventsDeleted: 0, groupsDeleted: 0 };

  // Delete spaced rep chapters + events
  if (bookTag) {
    var cal   = getOrCreateCalendar();
    var store = loadStore();
    migrateStoreIfNeeded(store);
    var chKeys = objKeys(store.chapters).filter(function(k) { return keyToTag(k) === bookTag; });
    chKeys.forEach(function(chKey) {
      objKeys(store.events).forEach(function(evId) {
        if (store.events[evId].name !== chKey) return;
        if (!store.events[evId].done) {
          try { var e = cal.getEventById(evId); if (e) e.deleteEvent(); } catch(x) {}
        }
        delete store.events[evId]; result.eventsDeleted++;
      });
      delete store.chapters[chKey]; result.chaptersDeleted++;
    });
    if (chKeys.length) saveStore(store);
  }

  // Delete matching task groups
  var ts = loadTasks();
  objKeys(ts.groups).forEach(function(gid) {
    var g = ts.groups[gid];
    if (g.title && g.title.toLowerCase().indexOf(groupTitlePrefix) !== -1) {
      delete ts.groups[gid]; result.groupsDeleted++;
    }
  });
  if (result.groupsDeleted) saveTasks(ts);

  return {
    ok: true,
    msg: "Deleted " + result.chaptersDeleted + " chapters, " +
         result.eventsDeleted + " events, " + result.groupsDeleted + " task group(s)."
  };
}


// ── DELETE PLAYLIST ───────────────────────────────────────────
// Deletes all chapters + events imported from a specific playlist,
// plus the associated task groups.
function api_deletePlaylist(playlistId) {
  playlistId = (playlistId || "").trim();
  if (!playlistId) return { ok: false, msg: "No playlist ID." };

  var cal   = getOrCreateCalendar();
  var store = loadStore();
  migrateStoreIfNeeded(store);

  // Find chapters from this playlist
  var chKeys = objKeys(store.chapters).filter(function(k) {
    var ch = store.chapters[k];
    return ch.playlistId === playlistId;
  });

  if (!chKeys.length) return { ok: false, msg: "No chapters found for this playlist." };

  var evDeleted = 0;
  chKeys.forEach(function(chKey) {
    objKeys(store.events).forEach(function(evId) {
      if (store.events[evId].name !== chKey) return;
      if (!store.events[evId].done) {
        try { var e = cal.getEventById(evId); if (e) e.deleteEvent(); } catch(x) {}
      }
      delete store.events[evId]; evDeleted++;
    });
    delete store.chapters[chKey];
  });
  saveStore(store);

  // Delete task groups whose title matches playlist
  var ts = loadTasks();
  var groupsDeleted = 0;
  objKeys(ts.groups).forEach(function(gid) {
    var g = ts.groups[gid];
    if (g.playlistId === playlistId) {
      delete ts.groups[gid]; groupsDeleted++;
    }
  });
  if (groupsDeleted) saveTasks(ts);

  return {
    ok: true,
    msg: "Deleted playlist: " + chKeys.length + " chapters, " + evDeleted + " events, " + groupsDeleted + " task groups."
  };
}


// ── DELETE PLAYLIST ───────────────────────────────────────────
// Deletes all chapters + events for a playlist group name,
// plus the matching task groups.
function api_deletePlaylist(groupName) {
  groupName = (groupName || "").trim();
  if (!groupName) return { ok: false, msg: "No playlist name provided." };

  var cal   = getOrCreateCalendar();
  var store = loadStore();
  migrateStoreIfNeeded(store);

  // Find chapters that belong to this playlist
  var chKeys = objKeys(store.chapters).filter(function(k) {
    var ch = store.chapters[k];
    return ch.playlistGroup === groupName || keyToTag(k) + " Playlist" === groupName ||
           groupName.indexOf(keyToTag(k)) === 0;
  });

  var evDeleted = 0;
  chKeys.forEach(function(chKey) {
    objKeys(store.events).forEach(function(evId) {
      if (store.events[evId].name !== chKey) return;
      if (!store.events[evId].done) {
        try { var e = cal.getEventById(evId); if (e) e.deleteEvent(); } catch(x) {}
      }
      delete store.events[evId]; evDeleted++;
    });
    delete store.chapters[chKey];
  });
  if (chKeys.length) saveStore(store);

  // Delete task groups whose title starts with groupName
  var ts = loadTasks(); var groupsDeleted = 0;
  objKeys(ts.groups).forEach(function(gid) {
    var t = ts.groups[gid].title || "";
    // Match "Playlist Name", "Playlist Name (1)", "Playlist Name (2)" etc.
    if (t === groupName || t.indexOf(groupName + " (") === 0) {
      delete ts.groups[gid]; groupsDeleted++;
    }
  });
  if (groupsDeleted) saveTasks(ts);

  return {
    ok: true,
    msg: "Deleted playlist: " + chKeys.length + " chapters, " +
         evDeleted + " events, " + groupsDeleted + " task group(s)."
  };
}


// ── DELETE PLAYLIST ───────────────────────────────────────────
// Deletes all spaced rep chapters + events for a specific book tag
// AND all task groups whose title contains the playlist name.
function api_deletePlaylist(bookTag, groupTitle) {
  bookTag    = (bookTag    || "").trim();
  groupTitle = (groupTitle || "").trim();

  var cal   = getOrCreateCalendar();
  var store = loadStore();
  migrateStoreIfNeeded(store);
  var evDeleted = 0, chDeleted = 0;

  if (bookTag) {
    var chKeys = objKeys(store.chapters).filter(function(k) {
      return keyToTag(k) === bookTag;
    });
    chKeys.forEach(function(chKey) {
      objKeys(store.events).forEach(function(evId) {
        if (store.events[evId].name !== chKey) return;
        if (!store.events[evId].done) {
          try { var e = cal.getEventById(evId); if (e) e.deleteEvent(); } catch(x) {}
        }
        delete store.events[evId]; evDeleted++;
      });
      delete store.chapters[chKey]; chDeleted++;
    });
    saveStore(store);
  }

  // Delete matching task groups
  var ts = loadTasks();
  var groupsDeleted = 0;
  objKeys(ts.groups).forEach(function(gid) {
    var g = ts.groups[gid];
    var titleMatch = groupTitle && g.title && g.title.toLowerCase().indexOf(groupTitle.toLowerCase()) !== -1;
    var bookMatch  = bookTag    && g.title && g.title.toLowerCase().indexOf(bookTag.toLowerCase())    !== -1;
    if (titleMatch || bookMatch) { delete ts.groups[gid]; groupsDeleted++; }
  });
  if (groupsDeleted) saveTasks(ts);

  return {
    ok: true,
    msg: "Deleted " + chDeleted + " chapters, " + evDeleted + " events, " + groupsDeleted + " task group(s)."
  };
}


// ── DELETE PLAYLIST ───────────────────────────────────────────
// Deletes all SR chapters + calendar events for a given book tag
// AND removes all task groups matching the playlist title prefix.
function api_deletePlaylist(bookTag, playlistTitle) {
  bookTag       = (bookTag       || "").trim();
  playlistTitle = (playlistTitle || "").trim();
  if (!bookTag && !playlistTitle) return { ok: false, msg: "Provide bookTag or playlistTitle." };

  var cal   = getOrCreateCalendar();
  var store = loadStore();
  migrateStoreIfNeeded(store);

  // Delete SR chapters matching bookTag
  var chKeys = bookTag
    ? objKeys(store.chapters).filter(function(k) { return keyToTag(k) === bookTag; })
    : [];
  var evDeleted = 0;
  chKeys.forEach(function(chKey) {
    objKeys(store.events).forEach(function(evId) {
      if (store.events[evId].name !== chKey) return;
      if (!store.events[evId].done) {
        try { var e = cal.getEventById(evId); if (e) e.deleteEvent(); } catch(x) {}
      }
      delete store.events[evId]; evDeleted++;
    });
    delete store.chapters[chKey];
  });
  if (chKeys.length) saveStore(store);

  // Delete matching task groups
  var ts = loadTasks();
  var groupsDeleted = 0;
  var searchTerm = (playlistTitle || bookTag).toLowerCase();
  objKeys(ts.groups).forEach(function(gid) {
    var g = ts.groups[gid];
    if (g.title && g.title.toLowerCase().indexOf(searchTerm) !== -1) {
      delete ts.groups[gid]; groupsDeleted++;
    }
  });
  if (groupsDeleted) saveTasks(ts);

  return {
    ok: true,
    msg: "Deleted: " + chKeys.length + " chapters, " + evDeleted + " events, " + groupsDeleted + " task group(s)."
  };
}


// ── SYNC DIRTY CAL EVENTS ─────────────────────────────────────
// Creates calendar events for all store entries with calDirty=true.
// Called after playlist import. Also runnable from editor if it times out.
function syncDirtyCalEvents() {
  var cal   = getOrCreateCalendar();
  var store = loadStore();
  var synced = 0;
  objKeys(store.events).forEach(function(evId) {
    var m = store.events[evId];
    if (m.done || !m.calDirty) return;
    var ch  = store.chapters[m.name] || {};
    var tag = keyToTag(m.name), nm = keyToName(m.name);
    try {
      var newId = createCalEvent(cal, nm, m.reviewNum, m.dateStr, 0,
                  ch.offsets || BASE_OFFSETS.slice(), tag, false, false);
      m.calDirty = false;
      store.events[newId] = m;
      delete store.events[evId];
      synced++;
    } catch(e) {}
    if (synced % 30 === 0 && synced > 0) saveStore(store);
  });
  saveStore(store);
  Logger.log("syncDirtyCalEvents: synced " + synced + " events.");
  return synced;
}

// Run this from Apps Script editor if playlist calendar sync timed out
function runPlaylistSync() { syncDirtyCalEvents(); }

// ── DELETE PLAYLIST ───────────────────────────────────────────
// Deletes all SR chapters + calendar events for a bookTag,
// AND all task groups whose title contains the bookTag.
function api_deletePlaylist(bookTag) {
  return api_deleteBook(bookTag); // reuses deleteBook logic
}


// ── DELETE PLAYLIST ───────────────────────────────────────────
// Deletes all chapters + calendar events for a book tag AND
// removes associated task groups by matching title.
function api_deletePlaylist(bookTag, groupIds) {
  bookTag  = (bookTag || "").trim();
  groupIds = groupIds || [];

  var result = { ok: true, chapters: 0, events: 0, groups: 0 };

  // Delete spaced rep chapters + events
  if (bookTag) {
    var cal   = getOrCreateCalendar();
    var store = loadStore();
    migrateStoreIfNeeded(store);
    var chKeys = objKeys(store.chapters).filter(function(k) { return keyToTag(k) === bookTag; });
    chKeys.forEach(function(chKey) {
      objKeys(store.events).forEach(function(evId) {
        if (store.events[evId].name !== chKey) return;
        if (!store.events[evId].done) {
          try { var e = cal.getEventById(evId); if (e) e.deleteEvent(); } catch(x) {}
        }
        delete store.events[evId]; result.events++;
      });
      delete store.chapters[chKey]; result.chapters++;
    });
    saveStore(store);
  }

  // Delete specific task groups by ID
  if (groupIds.length) {
    var ts = loadTasks();
    groupIds.forEach(function(gid) {
      if (ts.groups[gid]) { delete ts.groups[gid]; result.groups++; }
    });
    saveTasks(ts);
  }

  result.msg = "Deleted " + result.chapters + " chapters, " + result.events +
               " events, " + result.groups + " task group(s).";
  return result;
}

function installDailyTrigger() {
  ScriptApp.getProjectTriggers()
    .filter(function(t) { return t.getHandlerFunction() === "processAndReschedule"; })
    .forEach(function(t) { ScriptApp.deleteTrigger(t); });
  ScriptApp.newTrigger("processAndReschedule").timeBased().everyDays(1).atHour(21).create();
  Logger.log("Daily trigger installed at 9pm.");
}

// ── TASKS STORE ──────────────────────────────────────────────
var TASKS_KEY = "sr_tasks_v1";

function loadTasks() {
  var raw = PropertiesService.getUserProperties().getProperty(TASKS_KEY);
  if (!raw) return { groups: {}, tasks: [] };
  try { return JSON.parse(raw); } catch(e) { return { groups: {}, tasks: [] }; }
}

function saveTasks(ts) {
  var json = JSON.stringify(ts);
  if (json.length > 9000) Logger.log("WARNING: Tasks store " + json.length + " bytes.");
  PropertiesService.getUserProperties().setProperty(TASKS_KEY, json);
}

function genId() {
  return "id_" + new Date().getTime() + "_" + Math.floor(Math.random() * 10000);
}

// ── TASKS API ────────────────────────────────────────────────

function api_getTasks() {
  return loadTasks();
}

function api_addGroup(title) {
  title = (title || "").trim();
  if (!title) return { ok: false, msg: "Title required." };
  var ts = loadTasks();
  var id = genId();
  ts.groups[id] = { id: id, title: title, createdAt: todayStr(), tasks: [] };
  saveTasks(ts);
  return { ok: true, id: id };
}

function api_renameGroup(groupId, newTitle) {
  newTitle = (newTitle || "").trim();
  if (!newTitle) return { ok: false, msg: "Title required." };
  var ts = loadTasks();
  if (!ts.groups[groupId]) return { ok: false, msg: "Group not found." };
  ts.groups[groupId].title = newTitle;
  saveTasks(ts);
  return { ok: true };
}

function api_deleteGroup(groupId) {
  var ts = loadTasks();
  if (!ts.groups[groupId]) return { ok: false, msg: "Group not found." };
  delete ts.groups[groupId];
  saveTasks(ts);
  return { ok: true };
}

function api_addTask(text, groupId, dueDate) {
  text = (text || "").trim();
  if (!text) return { ok: false, msg: "Task text required." };
  var ts   = loadTasks();
  var task = { id: genId(), text: text, done: false, createdAt: todayStr() };
  if (dueDate) task.dueDate = dueDate;
  if (groupId && ts.groups[groupId]) {
    ts.groups[groupId].tasks.push(task);
  } else {
    ts.tasks.push(task);
  }
  saveTasks(ts);
  return { ok: true, id: task.id };
}

function api_toggleTask(taskId, groupId) {
  var ts = loadTasks();
  if (groupId && ts.groups[groupId]) {
    var arr = ts.groups[groupId].tasks;
    for (var i = 0; i < arr.length; i++) {
      if (arr[i].id === taskId) { arr[i].done = !arr[i].done; saveTasks(ts); return { ok: true, done: arr[i].done }; }
    }
  } else {
    for (var j = 0; j < ts.tasks.length; j++) {
      if (ts.tasks[j].id === taskId) { ts.tasks[j].done = !ts.tasks[j].done; saveTasks(ts); return { ok: true, done: ts.tasks[j].done }; }
    }
  }
  return { ok: false, msg: "Task not found." };
}

function api_deleteTask(taskId, groupId) {
  var ts = loadTasks();
  if (groupId && ts.groups[groupId]) {
    ts.groups[groupId].tasks = ts.groups[groupId].tasks.filter(function(t) { return t.id !== taskId; });
  } else {
    ts.tasks = ts.tasks.filter(function(t) { return t.id !== taskId; });
  }
  saveTasks(ts);
  return { ok: true };
}

function api_editTask(taskId, groupId, newText, newDueDate) {
  newText = (newText || "").trim();
  if (!newText) return { ok: false, msg: "Text required." };
  var ts = loadTasks();
  function applyEdit(t) {
    t.text = newText;
    if (newDueDate !== undefined) {
      if (newDueDate) t.dueDate = newDueDate; else delete t.dueDate;
    }
  }
  if (groupId && ts.groups[groupId]) {
    var arr = ts.groups[groupId].tasks;
    for (var i = 0; i < arr.length; i++) {
      if (arr[i].id === taskId) { applyEdit(arr[i]); saveTasks(ts); return { ok: true }; }
    }
  } else {
    for (var j = 0; j < ts.tasks.length; j++) {
      if (ts.tasks[j].id === taskId) { applyEdit(ts.tasks[j]); saveTasks(ts); return { ok: true }; }
    }
  }
  return { ok: false, msg: "Task not found." };
}

function api_reorderGroup(groupId, fromIndex, toIndex) {
  var ts = loadTasks();
  if (!ts.groups[groupId]) return { ok: false };
  var arr = ts.groups[groupId].tasks;
  if (fromIndex < 0 || fromIndex >= arr.length || toIndex < 0 || toIndex >= arr.length) return { ok: false };
  var item = arr.splice(fromIndex, 1)[0];
  arr.splice(toIndex, 0, item);
  saveTasks(ts);
  return { ok: true };
}

// ── YOUTUBE PLAYLIST IMPORT ───────────────────────────────────
function api_importYouTubePlaylist(playlistUrl, bookTag, addSpacedRep, startDelay, srMode) {
  bookTag    = (bookTag || "").trim() || "General";
  startDelay = (typeof startDelay === "number") ? Math.round(startDelay) : 0;
  srMode     = srMode || "playlist3";

  var playlistId = extractPlaylistId(playlistUrl);
  if (!playlistId) return { ok: false, msg: "Could not find playlist ID in URL." };

  var playlistTitle = "";
  try {
    var plRes = YouTube.Playlists.list("snippet", { id: playlistId });
    if (plRes.items && plRes.items.length > 0) playlistTitle = plRes.items[0].snippet.title;
  } catch(e) {
    return { ok: false, msg: "YouTube API error: " + e };
  }

  var videos = [], pageToken = "";
  do {
    var params = { playlistId: playlistId, maxResults: 50 };
    if (pageToken) params.pageToken = pageToken;
    try {
      var res = YouTube.PlaylistItems.list("snippet", params);
      (res.items || []).forEach(function(item) {
        var t = item.snippet.title;
        if (t && t !== "Deleted video" && t !== "Private video")
          videos.push({ title: t, position: item.snippet.position + 1 });
      });
      pageToken = res.nextPageToken || "";
    } catch(e) { break; }
  } while (pageToken);

  if (!videos.length) return { ok: false, msg: "No videos found in playlist." };

  var groupName = playlistTitle || (bookTag + " Playlist");

  // Add task groups (split into chunks of 50)
  var ts = loadTasks();
  var CHUNK = 50;
  for (var ci = 0; ci < videos.length; ci += CHUNK) {
    var chunk  = videos.slice(ci, ci + CHUNK);
    var gId    = genId();
    var suffix = videos.length > CHUNK ? " (" + (Math.floor(ci/CHUNK)+1) + ")" : "";
    ts.groups[gId] = {
      id: gId, title: groupName + suffix,
      playlistId: playlistId, bookTag: bookTag,  // store for deletion later
      tasks: chunk.map(function(v) {
        return { id: genId(), text: v.position + ". " + v.title, done: false };
      })
    };
  }
  saveTasks(ts);

  var srAdded = 0;
  if (addSpacedRep) {
    var store = loadStore();
    migrateStoreIfNeeded(store);
    var today   = todayStr();
    var minDate = addDays(today, startDelay > 0 ? startDelay : 1);
    var dayLoad = buildDayLoad(store, null);
    var existingCount = objKeys(store.chapters).length;
    var offsets = getOffsets({ type: srMode }, today, 0);

    // Store chapters ONLY — no calendar calls (avoids timeout)
    // User runs regenerateUpcoming afterwards to create calendar events
    videos.forEach(function(v, idx) {
      var name  = v.position + ". " + v.title;
      var chKey = makeChapterKey(bookTag, name);
      if (store.chapters[chKey]) return;
      var chIdx = existingCount + srAdded;
      store.chapters[chKey] = {
        addedDate: minDate, offsets: offsets, chapterIndex: chIdx,
        introDay: idx, bookTag: bookTag, maxReviews: offsets.length,
        playlistId: playlistId  // store for deletion later
      };
      // Add store entries with fake IDs — regenerateUpcoming creates real calendar events
      offsets.forEach(function(offset, ri) {
        var fakeId = "pending_" + genId();
        store.events[fakeId] = {
          name: chKey, reviewNum: ri + 1,
          dateStr: addDays(minDate, idx + offset),
          done: false, rating: null, calDirty: true,
          chapterIndex: chIdx, wasMissed: false
        };
      });
      srAdded++;
      if (srAdded % 10 === 0) saveStore(store);
    });
    saveStore(store);
  }

  return {
    ok: true,
    msg: "Imported " + videos.length + " videos from \"" + groupName + "\"." +
         (addSpacedRep ? " Added " + srAdded + " chapters. Run regenerateUpcoming from Apps Script editor to create calendar events." : "")
  };
}

// Delete all chapters + calendar events + task groups for a playlist
function api_deletePlaylist(playlistId) {
  playlistId = (playlistId || "").trim();
  if (!playlistId) return { ok: false, msg: "No playlist ID." };

  var cal   = getOrCreateCalendar();
  var store = loadStore();
  migrateStoreIfNeeded(store);

  // Delete chapters whose playlistId matches
  var chKeys = objKeys(store.chapters).filter(function(k) {
    return store.chapters[k].playlistId === playlistId;
  });
  var evDeleted = 0;
  chKeys.forEach(function(chKey) {
    objKeys(store.events).forEach(function(evId) {
      if (store.events[evId].name !== chKey) return;
      if (!store.events[evId].done) {
        try { var e = cal.getEventById(evId); if (e) e.deleteEvent(); } catch(x) {}
      }
      delete store.events[evId]; evDeleted++;
    });
    delete store.chapters[chKey];
  });
  if (chKeys.length) saveStore(store);

  // Delete task groups for this playlist
  var ts = loadTasks();
  var groupsDeleted = 0;
  objKeys(ts.groups).forEach(function(gid) {
    if (ts.groups[gid].playlistId === playlistId) {
      delete ts.groups[gid]; groupsDeleted++;
    }
  });
  if (groupsDeleted) saveTasks(ts);

  return {
    ok: true,
    msg: "Deleted playlist: " + chKeys.length + " chapters, " + evDeleted + " events, " + groupsDeleted + " task group(s)."
  };
}


function extractPlaylistId(url) {
  if (!url) return null;
  var match = url.match(/[?&]list=([a-zA-Z0-9_-]+)/);
  return match ? match[1] : null;
}

// ── DELETE ENTIRE BOOK ────────────────────────────────────────
function api_deleteBook(bookTag) {
  bookTag = (bookTag || "").trim();
  if (!bookTag) return { ok: false, msg: "No book tag provided." };
  var cal   = getOrCreateCalendar();
  var store = loadStore();
  migrateStoreIfNeeded(store);
  var chKeys = objKeys(store.chapters).filter(function(k) { return keyToTag(k) === bookTag; });
  if (!chKeys.length) return { ok: false, msg: "No chapters found for: " + bookTag };
  var evDeleted = 0;
  chKeys.forEach(function(chKey) {
    objKeys(store.events).forEach(function(evId) {
      if (store.events[evId].name !== chKey) return;
      if (!store.events[evId].done) { try { var e=cal.getEventById(evId); if(e)e.deleteEvent(); } catch(x){} }
      delete store.events[evId]; evDeleted++;
    });
    delete store.chapters[chKey];
  });
  saveStore(store);
  var ts = loadTasks(); var groupsDeleted = 0;
  objKeys(ts.groups).forEach(function(gid) {
    if (ts.groups[gid].title && ts.groups[gid].title.toLowerCase().indexOf(bookTag.toLowerCase()) !== -1) {
      delete ts.groups[gid]; groupsDeleted++;
    }
  });
  if (groupsDeleted) saveTasks(ts);
  return { ok: true, msg: "Deleted [" + bookTag + "]: " + chKeys.length + " chapters, " + evDeleted + " events, " + groupsDeleted + " task group(s)." };
}  var srAdded = 0;
  if (addSpacedRep) {
    var store = loadStore();
    migrateStoreIfNeeded(store);
    var today   = todayStr();
    var minDate = addDays(today, startDelay > 0 ? startDelay : 1);
    var existingCount = objKeys(store.chapters).length;
    // NO calendar calls — store only with calDirty=true
    // User runs regenerateUpcoming from editor to create calendar events
    videos.forEach(function(v, idx) {
      var name  = v.position + ". " + v.title;
      var chKey = makeChapterKey(bookTag, name);
      if (store.chapters[chKey]) return;
      var offsets = getOffsets({ type: srMode || "playlist3" }, today, idx);
      var chIdx   = existingCount + srAdded;
      store.chapters[chKey] = {
        addedDate: minDate, offsets: offsets, chapterIndex: chIdx,
        introDay: idx, bookTag: bookTag, maxReviews: offsets.length
      };
      offsets.forEach(function(offset, ri) {
        var fakeId = "pending_" + genId();
        store.events[fakeId] = {
          name: chKey, reviewNum: ri + 1,
          dateStr: addDays(minDate, idx + offset),
          done: false, rating: null, calDirty: true,
          chapterIndex: chIdx, wasMissed: false
        };
      });
      srAdded++;
      if (srAdded % 50 === 0) saveStore(store);
    });
    saveStore(store);
  }