// ============================================================
//  Database.gs  —  SpacedRep Google Sheets database layer
//
//  HOW THIS WORKS:
//  Each function talks to one sheet (table) in the spreadsheet.
//  The sheet ID is set once in DB_ID below.
//
//  CORE PATTERN used everywhere:
//    1. Open sheet
//    2. Read all rows into a 2D array
//    3. Find the row you want (loop + match)
//    4. Read / update / delete that row
//    5. Return plain JS objects (never raw arrays)
//
//  You never need to touch the Sheets UI to use this —
//  just call these functions from Code.gs.
// ============================================================

// ── CONFIGURATION ────────────────────────────────────────────
// Paste your Google Sheet ID here (from the URL):
// https://docs.google.com/spreadsheets/d/  YOUR_ID_HERE  /edit
var DB_ID = "1L1EhTtO91ryxzAV4pgG9Pu1dLR-OcodZYeEOuhowIso";

// Sheet (table) names — must match exactly what you named the tabs
var SHEET = {
  BOOKS:    "Books",
  CHAPTERS: "Chapters",
  EVENTS:   "Events",
  SESSIONS: "Sessions",
  STATS:    "Stats"
};

// ── INTERNAL HELPERS ─────────────────────────────────────────

// Opens the spreadsheet once and caches it for the current execution.
// SpreadsheetApp.openById() is slow (network call) so we only do it once.
var _ss = null;
function getSpreadsheet() {
  if (!_ss) _ss = SpreadsheetApp.openById(DB_ID);
  return _ss;
}

// Gets a sheet by name. Throws a clear error if the sheet doesn't exist.
function getSheet(name) {
  var sheet = getSpreadsheet().getSheetByName(name);
  if (!sheet) throw new Error("Sheet not found: " + name + ". Did you create all 5 tabs?");
  return sheet;
}

// Converts a sheet's data into an array of plain objects.
// Row 1 = headers. Each subsequent row becomes { header: value, ... }.
//
// Example output for Chapters sheet:
// [
//   { chapterName: "1.1 Propositional Logic", bookTag: "DM", addedDate: "2026-03-07", ... },
//   { chapterName: "1.2 Applications", bookTag: "DM", ... }
// ]
function sheetToObjects(sheet) {
  var data = sheet.getDataRange().getValues();
  if (data.length < 2) return []; // only headers, no data rows

  var headers = data[0];
  var objects = [];

  for (var i = 1; i < data.length; i++) {
    var row = data[i];
    // Skip completely empty rows (can happen if rows were deleted)
    if (row.every(function(cell) { return cell === "" || cell === null; })) continue;

    var obj = {};
    for (var j = 0; j < headers.length; j++) {
      var val = row[j];
      // Convert string "true"/"false" back to boolean
      if (val === "true")  val = true;
      if (val === "false") val = false;
      // Convert JSON strings back to arrays/objects (e.g. offsets column)
      if (typeof val === "string" && (val[0] === "[" || val[0] === "{")) {
        try { val = JSON.parse(val); } catch(e) { /* keep as string */ }
      }
      obj[headers[j]] = val;
    }
    obj._rowIndex = i + 1; // 1-based row number in the sheet (for updates/deletes)
    objects.push(obj);
  }

  return objects;
}

// Converts a plain object to an array of values in the correct column order.
// headers = the first row of the sheet (column names)
function objectToRow(obj, headers) {
  return headers.map(function(h) {
    var val = obj[h];
    if (val === undefined || val === null) return "";
    // Arrays and objects need to be stored as JSON strings
    if (typeof val === "object") return JSON.stringify(val);
    return val;
  });
}

// Gets the header row of a sheet as an array.
function getHeaders(sheet) {
  return sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
}

// ── BOOKS TABLE ──────────────────────────────────────────────
//
// Schema:
//   bookTag     - short identifier, e.g. "DM"  (unique key)
//   bookName    - full name, e.g. "Discrete Mathematics"
//   subject     - category, e.g. "Mathematics"
//   color       - hex color for UI, e.g. "#1a73e8"
//   createdDate - "YYYY-MM-DD"
//   description - optional notes about the book

function db_getAllBooks() {
  return sheetToObjects(getSheet(SHEET.BOOKS));
}

function db_getBook(bookTag) {
  var books = db_getAllBooks();
  for (var i = 0; i < books.length; i++) {
    if (books[i].bookTag === bookTag) return books[i];
  }
  return null;
}

function db_addBook(bookTag, bookName, subject, color, description) {
  // Check for duplicate
  if (db_getBook(bookTag)) {
    throw new Error("Book tag already exists: " + bookTag);
  }
  var sheet   = getSheet(SHEET.BOOKS);
  var headers = getHeaders(sheet);
  var obj = {
    bookTag:     bookTag,
    bookName:    bookName || bookTag,
    subject:     subject  || "General",
    color:       color    || "#1a73e8",
    createdDate: todayStr(),
    description: description || ""
  };
  sheet.appendRow(objectToRow(obj, headers));
  Logger.log("Book added: " + bookTag);
  return obj;
}

function db_updateBook(bookTag, updates) {
  var sheet   = getSheet(SHEET.BOOKS);
  var headers = getHeaders(sheet);
  var books   = sheetToObjects(sheet);

  for (var i = 0; i < books.length; i++) {
    if (books[i].bookTag !== bookTag) continue;
    // Merge updates into existing object
    var updated = books[i];
    Object.keys(updates).forEach(function(k) { updated[k] = updates[k]; });
    // Write updated row back
    var row = objectToRow(updated, headers);
    sheet.getRange(updated._rowIndex, 1, 1, row.length).setValues([row]);
    return updated;
  }
  throw new Error("Book not found: " + bookTag);
}

function db_deleteBook(bookTag) {
  var sheet = getSheet(SHEET.BOOKS);
  var books = sheetToObjects(sheet);
  for (var i = books.length - 1; i >= 0; i--) {
    if (books[i].bookTag === bookTag) {
      sheet.deleteRow(books[i]._rowIndex);
      Logger.log("Book deleted: " + bookTag);
      return true;
    }
  }
  return false;
}

// ── CHAPTERS TABLE ───────────────────────────────────────────
//
// Schema:
//   chapterName  - full name, e.g. "1.1 Propositional Logic" (unique key)
//   bookTag      - which book this belongs to
//   addedDate    - "YYYY-MM-DD" when you added this chapter
//   chapterIndex - integer, used for interleaving order
//   introDay     - stagger offset (0 = first chapter, 1 = second, etc.)
//   offsets      - JSON array of review day offsets, e.g. [0,1,3,7,14,30]

function db_getAllChapters() {
  return sheetToObjects(getSheet(SHEET.CHAPTERS));
}

function db_getChaptersByBook(bookTag) {
  return db_getAllChapters().filter(function(ch) {
    return ch.bookTag === bookTag;
  });
}

function db_getChapter(chapterName) {
  var chapters = db_getAllChapters();
  for (var i = 0; i < chapters.length; i++) {
    if (chapters[i].chapterName === chapterName) return chapters[i];
  }
  return null;
}

function db_addChapter(chapterName, bookTag, chapterIndex, introDay, offsets) {
  if (db_getChapter(chapterName)) {
    throw new Error("Chapter already exists: " + chapterName);
  }
  var sheet   = getSheet(SHEET.CHAPTERS);
  var headers = getHeaders(sheet);
  var obj = {
    chapterName:  chapterName,
    bookTag:      bookTag,
    addedDate:    todayStr(),
    chapterIndex: chapterIndex,
    introDay:     introDay,
    offsets:      offsets  // stored as JSON string automatically by objectToRow
  };
  sheet.appendRow(objectToRow(obj, headers));
  return obj;
}

function db_updateChapter(chapterName, updates) {
  var sheet    = getSheet(SHEET.CHAPTERS);
  var headers  = getHeaders(sheet);
  var chapters = sheetToObjects(sheet);

  for (var i = 0; i < chapters.length; i++) {
    if (chapters[i].chapterName !== chapterName) continue;
    var updated = chapters[i];
    Object.keys(updates).forEach(function(k) { updated[k] = updates[k]; });
    var row = objectToRow(updated, headers);
    sheet.getRange(updated._rowIndex, 1, 1, row.length).setValues([row]);
    return updated;
  }
  throw new Error("Chapter not found: " + chapterName);
}

function db_deleteChapter(chapterName) {
  var sheet    = getSheet(SHEET.CHAPTERS);
  var chapters = sheetToObjects(sheet);
  // Delete from bottom up to preserve row indices
  for (var i = chapters.length - 1; i >= 0; i--) {
    if (chapters[i].chapterName === chapterName) {
      sheet.deleteRow(chapters[i]._rowIndex);
      return true;
    }
  }
  return false;
}

function db_renameChapter(oldName, newName) {
  // Check new name doesn't already exist
  if (db_getChapter(newName)) throw new Error("Already exists: " + newName);

  // 1. Update Chapters table
  db_updateChapter(oldName, { chapterName: newName });

  // 2. Update all Events that reference this chapter name
  var evSheet  = getSheet(SHEET.EVENTS);
  var evHeaders = getHeaders(evSheet);
  var events   = sheetToObjects(evSheet);
  var nameCol  = evHeaders.indexOf("chapterName") + 1; // 1-based column index

  events.forEach(function(ev) {
    if (ev.chapterName === oldName) {
      // Update just the chapterName cell — faster than rewriting whole row
      evSheet.getRange(ev._rowIndex, nameCol).setValue(newName);
    }
  });

  // 3. Update Sessions table too
  var sessSheet   = getSheet(SHEET.SESSIONS);
  var sessHeaders = getHeaders(sessSheet);
  var sessions    = sheetToObjects(sessSheet);
  var sessNameCol = sessHeaders.indexOf("chapterName") + 1;

  sessions.forEach(function(s) {
    if (s.chapterName === oldName) {
      sessSheet.getRange(s._rowIndex, sessNameCol).setValue(newName);
    }
  });

  Logger.log("Renamed: " + oldName + " -> " + newName);
}

// ── EVENTS TABLE ─────────────────────────────────────────────
//
// Schema:
//   eventId     - Google Calendar event ID (unique key)
//   chapterName - which chapter this review is for
//   bookTag     - denormalized for fast queries
//   reviewNum   - 1 through 6
//   dateStr     - "YYYY-MM-DD" scheduled date
//   done        - true / false
//   rating      - null | "easy" | "hard" | "miss" | "skip"
//   adjusted    - true if date was shifted by feedback
//   chapterIndex - for interleaving sort

function db_getAllEvents() {
  return sheetToObjects(getSheet(SHEET.EVENTS));
}

function db_getEventsByChapter(chapterName) {
  return db_getAllEvents().filter(function(e) {
    return e.chapterName === chapterName;
  });
}

function db_getPendingEvents() {
  return db_getAllEvents().filter(function(e) { return !e.done; });
}

function db_getTodayEvents() {
  var today = todayStr();
  return db_getAllEvents().filter(function(e) {
    return !e.done && e.dateStr === today;
  });
}

function db_addEvent(eventId, chapterName, bookTag, reviewNum, dateStr, chapterIndex) {
  var sheet   = getSheet(SHEET.EVENTS);
  var headers = getHeaders(sheet);
  var obj = {
    eventId:      eventId,
    chapterName:  chapterName,
    bookTag:      bookTag,
    reviewNum:    reviewNum,
    dateStr:      dateStr,
    done:         false,
    rating:       "",
    adjusted:     false,
    chapterIndex: chapterIndex
  };
  sheet.appendRow(objectToRow(obj, headers));
  return obj;
}

function db_updateEvent(eventId, updates) {
  var sheet   = getSheet(SHEET.EVENTS);
  var headers = getHeaders(sheet);
  var events  = sheetToObjects(sheet);

  for (var i = 0; i < events.length; i++) {
    if (events[i].eventId !== eventId) continue;
    var updated = events[i];
    Object.keys(updates).forEach(function(k) { updated[k] = updates[k]; });
    var row = objectToRow(updated, headers);
    sheet.getRange(updated._rowIndex, 1, 1, row.length).setValues([row]);
    return updated;
  }
  throw new Error("Event not found: " + eventId);
}

function db_deleteEvent(eventId) {
  var sheet  = getSheet(SHEET.EVENTS);
  var events = sheetToObjects(sheet);
  // Traverse in reverse to safely delete without shifting indices
  for (var i = events.length - 1; i >= 0; i--) {
    if (events[i].eventId === eventId) {
      sheet.deleteRow(events[i]._rowIndex);
      return true;
    }
  }
  return false;
}

function db_deleteEventsByChapter(chapterName) {
  var sheet  = getSheet(SHEET.EVENTS);
  var events = sheetToObjects(sheet);
  var deleted = 0;
  // IMPORTANT: reverse order so row indices stay valid as we delete
  for (var i = events.length - 1; i >= 0; i--) {
    if (events[i].chapterName === chapterName) {
      sheet.deleteRow(events[i]._rowIndex);
      deleted++;
    }
  }
  return deleted;
}

// Replaces an old event ID with a new one (used when rescheduling deletes
// the old Calendar event and creates a new one with a different ID)
function db_replaceEvent(oldEventId, newEventId, newDateStr) {
  db_updateEvent(oldEventId, {
    eventId:  newEventId,
    dateStr:  newDateStr,
    adjusted: true
  });
  // Rename the key — easier to just delete old and it's already updated above
  // Actually: we updated the row in place, so no rename needed.
  // The eventId column value is now newEventId.
}

// ── SESSIONS TABLE (history log) ─────────────────────────────
//
// One row written every time a review is rated.
// This is append-only — we never delete session history.
// Used for: forgetting curve, streak calculation, analytics.
//
// Schema:
//   date        - "YYYY-MM-DD" when the session happened
//   chapterName - which chapter was reviewed
//   bookTag     - which book
//   reviewNum   - which review number (1-6)
//   rating      - "easy" | "hard" | "miss" | "skip"
//   timestamp   - full ISO timestamp for precise ordering

function db_logSession(chapterName, bookTag, reviewNum, rating) {
  var sheet   = getSheet(SHEET.SESSIONS);
  var headers = getHeaders(sheet);
  var now     = new Date();
  var obj = {
    date:        todayStr(),
    chapterName: chapterName,
    bookTag:     bookTag,
    reviewNum:   reviewNum,
    rating:      rating,
    timestamp:   now.toISOString()
  };
  sheet.appendRow(objectToRow(obj, headers));
}

function db_getSessionHistory(daysBack) {
  // Returns sessions from the last N days, sorted newest first
  daysBack     = daysBack || 30;
  var cutoff   = addDays(todayStr(), -daysBack);
  var sessions = sheetToObjects(getSheet(SHEET.SESSIONS));
  return sessions
    .filter(function(s) { return s.date >= cutoff; })
    .sort(function(a,b) { return b.timestamp < a.timestamp ? -1 : 1; });
}

function db_getStreak() {
  // Count how many consecutive days ending today had at least one rated session
  var sessions = sheetToObjects(getSheet(SHEET.SESSIONS));
  if (!sessions.length) return 0;

  // Get unique dates that had non-skip sessions
  var studiedDays = {};
  sessions.forEach(function(s) {
    if (s.rating !== "skip") studiedDays[s.date] = true;
  });

  var streak  = 0;
  var current = todayStr();

  // Walk backwards from today
  while (studiedDays[current]) {
    streak++;
    current = addDays(current, -1);
  }

  return streak;
}

// ── STATS TABLE ──────────────────────────────────────────────
//
// One row per day — a snapshot of progress.
// Written by processAndReschedule() each night.
// Used for: trend charts, forgetting curve overlay.

function db_recordDailyStats() {
  var events  = db_getAllEvents();
  var total   = events.length;
  var done    = events.filter(function(e) { return e.done && e.rating !== "skip"; }).length;
  var pending = events.filter(function(e) { return !e.done; }).length;
  var skipped = events.filter(function(e) { return e.done && e.rating === "skip"; }).length;
  var streak  = db_getStreak();
  var today   = todayStr();

  var sheet   = getSheet(SHEET.STATS);
  var headers = getHeaders(sheet);

  // Check if today's row already exists and update it instead of duplicating
  var stats = sheetToObjects(sheet);
  for (var i = 0; i < stats.length; i++) {
    if (stats[i].date === today) {
      var row = objectToRow({ date: today, streak: streak, totalDone: done, totalPending: pending, totalSkipped: skipped }, headers);
      sheet.getRange(stats[i]._rowIndex, 1, 1, row.length).setValues([row]);
      return;
    }
  }
  // No row for today yet — append
  sheet.appendRow(objectToRow({
    date:         today,
    streak:       streak,
    totalDone:    done,
    totalPending: pending,
    totalSkipped: skipped
  }, headers));
}

function db_getStatsHistory(daysBack) {
  daysBack   = daysBack || 30;
  var cutoff = addDays(todayStr(), -daysBack);
  var stats  = sheetToObjects(getSheet(SHEET.STATS));
  return stats
    .filter(function(s) { return s.date >= cutoff; })
    .sort(function(a,b) { return a.date < b.date ? -1 : 1; });
}

// ── MIGRATION: PropertiesService → Sheets ────────────────────
//
// Run this ONCE to move your existing data from the old storage
// into the new Google Sheets database.
// After running, verify the data in the Sheet, then update Code.gs
// to use db_ functions instead of loadStore()/saveStore().

function migrateFromProperties() {
  var OLD_KEY = "sr_v5";
  var raw     = PropertiesService.getUserProperties().getProperty(OLD_KEY);

  if (!raw) {
    Logger.log("No existing data found in PropertiesService. Starting fresh.");
    return;
  }

  var store = JSON.parse(raw);
  var migChapters = 0, migEvents = 0;

  // Migrate chapters
  var chapters = store.chapters || {};
  Object.keys(chapters).forEach(function(name) {
    var ch = chapters[name];
    try {
      // Auto-create book entry if it doesn't exist
      var bookTag = ch.bookTag || "General";
      if (!db_getBook(bookTag)) {
        db_addBook(bookTag, bookTag, "General", "#1a73e8", "Migrated from old storage");
      }
      db_addChapter(name, bookTag, ch.chapterIndex || 0, ch.introDay || 0, ch.offsets || [0,1,3,7,14,30]);
      migChapters++;
    } catch(e) {
      Logger.log("Chapter skip (already exists?): " + name + " — " + e.message);
    }
  });

  // Migrate events
  var events = store.events || {};
  Object.keys(events).forEach(function(evId) {
    var ev = events[evId];
    try {
      db_addEvent(evId, ev.name, (chapters[ev.name] || {}).bookTag || "General",
                  ev.reviewNum, ev.dateStr, ev.chapterIndex || 0);
      if (ev.done) {
        db_updateEvent(evId, { done: true, rating: ev.rating || "", adjusted: ev.adjusted || false });
        if (ev.rating && ev.rating !== "skip") {
          db_logSession(ev.name, (chapters[ev.name] || {}).bookTag || "General", ev.reviewNum, ev.rating);
        }
      }
      migEvents++;
    } catch(e) {
      Logger.log("Event skip: " + evId + " — " + e.message);
    }
  });

  Logger.log("Migration complete: " + migChapters + " chapters, " + migEvents + " events.");
  Logger.log("Your data is now in Google Sheets. Verify it, then you can clear PropertiesService.");
  Logger.log("To clear old storage run: PropertiesService.getUserProperties().deleteProperty('" + OLD_KEY + "')");
}