/* Calendar feed reconciliation and native bridge coordination. */
(function (root) {
  'use strict';
  const C = typeof module !== 'undefined' && module.exports ? require('./core.js') : root.Core;
  const key = e => JSON.stringify([e.uid, e.occurrence || '']);
  const fields = C.CALENDAR_FIELDS;
  const entryFields = [...fields, 'includeNotice'];
  const recurrenceWarning = 'Some calendar events use unsupported recurrence rules.';

  const archiveIds = state => new Set(state.classes.filter(c => c.archivedAt).map(c => c.id));
  const pendingEntries = state => [...(state.calendarUnmatched || []), ...(state.calendarSkipped || [])];
  const sourceOf = item => item.calendar || item.calendarOrigin;

  function archivedMatch(state, title) {
    return C.matchCalendarClass(title, state.classes.filter(c => c.archivedAt), true);
  }

  function pendingIsArchived(state, entry, ids, feed = state.calendars?.find(f => f.id === entry.feedId)) {
    return ids.has(feed?.classId) || ids.has(entry.classId) ||
      (!entry.classId && !C.calendarClass(state.classes, feed || entry, entry.title) && !!archivedMatch(state, entry.title));
  }

  function pausedFeed(state, feed, ids) {
    return feed.classId ? ids.has(feed.classId) : !C.activeClasses(state).length;
  }

  function occurrenceDays(occurrence) {
    if (!occurrence) return [];
    const written = occurrence.slice(0, 10);
    if (!occurrence.endsWith('Z')) return [written];
    const date = new Date(occurrence);
    if (isNaN(date)) return [written];
    const local = [date.getFullYear(), date.getMonth() + 1, date.getDate()]
      .map((value, i) => String(value).padStart(i ? 2 : 4, '0')).join('-');
    return [written, local];
  }

  // File imports identify timed occurrences more precisely than subscriptions.
  function sameOccurrence(a, b) {
    if (!a.start && !b.start) return key(a) === key(b);
    if (a.start && b.start) return key(a) === key(b);
    const [file, feed] = a.start ? [a, b] : [b, a];
    if (file.feedOccurrence !== undefined) return file.feedOccurrence === (feed.occurrence || '');
    if (feed.sourceStart && file.occurrence === feed.sourceStart) return true;
    if (!feed.occurrence) return file.occurrence === file.start;
    return occurrenceDays(file.occurrence).includes(feed.occurrence);
  }

  function archivedOccurrences(state, ids) {
    if (!ids.size) return () => false;
    const sources = new Map();
    function add(source) {
      if (!source?.uid) return;
      if (!sources.has(source.uid)) sources.set(source.uid, []);
      sources.get(source.uid).push(source);
    }
    for (const item of state.items) {
      if (!ids.has(item.classId)) continue;
      add(sourceOf(item));
      add(item.calendarImport);
    }
    for (const entry of pendingEntries(state)) {
      if (pendingIsArchived(state, entry, ids)) add(entry.calendarImport || entry);
    }
    return event => (sources.get(event.uid) || []).some(source => sameOccurrence(source, event));
  }

  function editedFields(item) {
    return new Set([...(item.calendar.edited || []),
      ...fields.filter(field => field !== 'type' && item[field] !== item.calendar.original[field])]);
  }

  function importedItem(event, classId, assigned = false) {
    const original = { classId, type: event.type, title: event.title, date: event.date, link: event.link || '' };
    const item = Object.assign({ id: C.uid(), done: false }, original);
    if (event.feedId) {
      item.calendar = { feedId: event.feedId, uid: event.uid, occurrence: event.occurrence || '', original };
      if (assigned) item.calendar.edited = ['classId'];
      if (event.includeNotice) item.calendar.includeNotice = true;
    }
    if (event.calendarImport) item.calendarImport = event.calendarImport;
    return item;
  }

  function reconcile(state, feed, events, unsupported = new Set()) {
    const ids = archiveIds(state);
    if (ids.has(feed.classId)) return;
    const sameFeed = e => e.feedId === feed.id;
    const canReconcile = e => sameFeed(e) && !unsupported.has(e.uid) && !pendingIsArchived(state, e, ids, feed);
    const ownedByArchive = archivedOccurrences(state, ids);
    const existing = new Map();
    const seen = new Set((state.calendarTombstones || []).filter(sameFeed).map(key));
    for (const item of state.items) {
      if (item.calendarOrigin && sameFeed(item.calendarOrigin)) seen.add(key(item.calendarOrigin));
      if (ids.has(item.classId) || !item.calendar || !sameFeed(item.calendar)) continue;
      const k = key(item.calendar);
      if (!existing.has(k) || item.done || editedFields(item).size) existing.set(k, item);
    }
    const allowedNotices = new Set((state.calendarUnmatched || []).filter(e => sameFeed(e) && e.includeNotice).map(key));
    const kept = new Set();
    const unmatched = [], skipped = [];
    for (const event of events) {
      const k = key(event);
      if (seen.has(k) || unsupported.has(event.uid) || ownedByArchive(event)) continue;
      seen.add(k);
      const item = existing.get(k);
      const edited = item ? editedFields(item) : new Set();
      const owner = item && C.activeClass(state, item.classId);
      const classes = owner && !feed.classId ? [owner, ...state.classes.filter(c => c !== owner)] : state.classes;
      const classId = C.calendarClass(classes, feed, event.title) || owner?.id;
      if (!classId && archivedMatch(state, event.title)) continue;
      const type = event.type || C.calendarType(event);
      const incoming = { classId, type: type === 'skip' ? 'lecture' : type, title: event.title, date: event.date, link: event.link || '' };
      const entry = Object.assign({ feedId: feed.id, uid: event.uid, occurrence: event.occurrence || '' }, incoming);
      const keepNotice = allowedNotices.has(k) || (item && (item.calendar.includeNotice || item.done || edited.size > 0));
      if (type === 'skip' && !keepNotice) {
        entry.classId = classId || '';
        skipped.push(entry);
        continue;
      }
      if (type === 'skip' || allowedNotices.has(k) || (item && item.calendar.includeNotice)) entry.includeNotice = true;
      if (!classId) {
        delete entry.classId;
        unmatched.push(entry);
      } else if (item) {
        // Retain the previous type if a locally changed item becomes a notice.
        if (type === 'skip') incoming.type = item.calendar.original.type;
        for (const field of fields) if (!edited.has(field)) item[field] = incoming[field];
        if (edited.size) item.calendar.edited = Array.from(edited);
        item.calendar.original = incoming;
        if (entry.includeNotice) item.calendar.includeNotice = true;
        kept.add(item);
      } else {
        const added = importedItem(entry, classId);
        state.items.push(added);
        kept.add(added);
      }
    }
    state.items = state.items.filter(item => {
      if (ids.has(item.classId) || !item.calendar || !sameFeed(item.calendar) || unsupported.has(item.calendar.uid) ||
          ownedByArchive(item.calendar) || kept.has(item)) return true;
      if (item.done || item.calendar.includeNotice || editedFields(item).size) {
        if (!seen.has(key(item.calendar))) {
          const { feedId, uid, occurrence } = item.calendar;
          item.calendarOrigin = { feedId, uid, occurrence };
        }
        delete item.calendar;
        return true;
      }
      return false;
    });
    function replaceEntries(entries, incoming) {
      const previous = entries.filter(canReconcile);
      if (previous.length === incoming.length && previous.every((entry, i) =>
        key(entry) === key(incoming[i]) && entryFields.every(f => entry[f] === incoming[i][f]))) return entries;
      return entries.filter(e => !canReconcile(e)).concat(incoming);
    }
    state.calendarUnmatched = replaceEntries(state.calendarUnmatched || [], unmatched);
    state.calendarSkipped = replaceEntries(state.calendarSkipped || [], skipped);
  }

  function assign(state, classId) {
    if (!C.activeClass(state, classId)) throw new Error('Choose a class.');
    const ids = archiveIds(state);
    const ownedByArchive = archivedOccurrences(state, ids);
    state.calendarUnmatched = (state.calendarUnmatched || []).filter(event => {
      if (pendingIsArchived(state, event, ids) || ownedByArchive(event.calendarImport || event)) return true;
      state.items.push(importedItem(event, classId, true));
      return false;
    });
  }

  function importNotice(state, feedId, uid, occurrence) {
    const skipped = state.calendarSkipped;
    const index = typeof feedId === 'object' ? skipped.indexOf(feedId) :
      skipped.findIndex(e => e.feedId === feedId && e.uid === uid && e.occurrence === occurrence);
    if (index < 0) return;
    const event = skipped[index];
    const ids = archiveIds(state);
    if (pendingIsArchived(state, event, ids) || archivedOccurrences(state, ids)(event.calendarImport || event)) return;
    skipped.splice(index, 1);
    const feed = state.calendars.find(f => f.id === event.feedId) || event;
    const classId = C.calendarClass(state.classes, feed, event.title);
    event.includeNotice = true;
    if (classId) state.items.push(importedItem(event, classId));
    else { delete event.classId; state.calendarUnmatched.push(event); }
  }

  const detailsKey = (classId, title, start) => JSON.stringify([classId, title, start]);

  function importEvents(state, events, selectedClass) {
    const summary = { added: 0, alreadyPresent: 0, unmatched: 0, skipped: 0 };
    const identities = new Set(), details = new Set(), withoutUID = new Set();
    const legacy = new Map();
    const selected = { classId: selectedClass };
    const ids = archiveIds(state);
    const ownedByArchive = archivedOccurrences(state, ids);
    const archivedDetails = new Set();
    const tombstones = new Map();
    for (const source of state.calendarTombstones || []) {
      if (!tombstones.has(source.uid)) tombstones.set(source.uid, []);
      tombstones.get(source.uid).push(source);
    }
    function remember(source, assignedClass) {
      if (source.uid) identities.add(key(source));
      const classes = !source.classId && assignedClass ? ['', assignedClass] : [source.classId];
      for (const classId of classes) {
        const matches = detailsKey(classId, source.title, source.start);
        details.add(matches);
        if (!source.uid) withoutUID.add(matches);
      }
    }
    for (const entry of [...state.items, ...state.calendarUnmatched, ...state.calendarSkipped]) {
      if (entry.feedId || entry.calendar || entry.calendarOrigin) continue;
      if (entry.calendarImport) {
        remember(entry.calendarImport, entry.classId);
        if (ids.has(entry.classId) && !entry.calendarImport.uid) {
          archivedDetails.add(JSON.stringify([entry.calendarImport.title, entry.calendarImport.start]));
        }
      } else {
        // Older file imports only stored the display date. Use each legacy row at most once.
        const k = detailsKey(entry.classId || '', entry.title, entry.date);
        if (!legacy.has(k)) legacy.set(k, []);
        legacy.get(k).push(entry);
      }
    }
    for (const event of events) {
      const { uid, title, date, start, occurrence } = event;
      const classId = C.calendarClass(state.classes, selected, title) || '';
      const source = { uid, occurrence, classId, title, start, feedOccurrence: event.feedOccurrence };
      const matching = detailsKey(classId, title, start);
      const archivedClass = archivedMatch(state, title);
      const previousClass = archivedClass || archivedMatch(state, C.activeClass(state, classId)?.name);
      const legacyArchived = previousClass && legacy.has(detailsKey(previousClass, title, date));
      if (ownedByArchive(source) || archivedDetails.has(JSON.stringify([title, start])) || legacyArchived ||
          (tombstones.get(uid) || []).some(deleted => sameOccurrence(deleted, source)) ||
          (uid ? identities.has(key(source)) || withoutUID.has(matching) : details.has(matching))) {
        summary.alreadyPresent++;
        continue;
      }
      if (!classId && (archivedClass || ids.has(selectedClass))) {
        summary.skipped++;
        continue;
      }

      const candidates = legacy.get(detailsKey(classId, title, date));
      const previous = candidates?.findIndex(entry => (event.type !== 'skip' || entry.feedId === '') &&
        (!entry.uid || !uid || entry.uid === uid)) ?? -1;
      if (previous >= 0) {
        const [entry] = candidates.splice(previous, 1);
        entry.calendarImport = source;
        remember(source);
        summary.alreadyPresent++;
        continue;
      }

      const entry = { feedId: '', uid, occurrence, title, date, link: event.link,
        type: event.type === 'skip' ? 'lecture' : event.type, calendarImport: source };
      if (event.type === 'skip') {
        state.calendarSkipped.push({ ...entry, classId });
        summary.skipped++;
      } else if (!classId) {
        state.calendarUnmatched.push(entry);
        summary.unmatched++;
      } else {
        state.items.push(importedItem(entry, classId));
        summary.added++;
      }
      remember(source);
    }
    return summary;
  }

  function calendarURL(raw) {
    const value = String(raw || '').trim();
    if (!/^(?:https|webcal):\/\//i.test(value)) throw new Error('Enter an HTTPS or webcal URL.');
    if (!/^(?:https|webcal):\/\/[^/?#]+/i.test(value) || /[\s\\\u0000-\u001f\u007f]/.test(value)) {
      throw new Error('Invalid calendar URL.');
    }
    let url;
    try { url = new URL(value.replace(/^webcal:/i, 'https:')); }
    catch (_) { throw new Error('Invalid calendar URL.'); }
    if (!url.hostname) throw new Error('Invalid calendar URL.');
    if (url.username || url.password) throw new Error('Remove credentials from the URL.');
    url.hash = '';
    if (url.href.length > 2000) throw new Error('Calendar URL is too long.');
    return url.href;
  }

  function createController(api) {
    const syncing = new WeakMap();
    const errors = new WeakMap();
    const adding = new Set();
    let revision = 0;
    const state = () => api.state();
    const refresh = () => { if (root.App && root.App.refreshCalendars) root.App.refreshCalendars(); };
    const change = (label, apply) => {
      const before = api.snapshot();
      const result = apply(state());
      api.changed(before, label);
      refresh();
      return result;
    };
    function parseEvents(text, options) {
      const unsupported = new Set();
      return { events: C.parseICS(text, true, unsupported, options), unsupported };
    }
    async function fetchEvents(url) {
      const result = await api.call('calendarFetch', { url });
      if (result && result.error) throw new Error(result.error);
      return parseEvents(result && result.text, { sync: true });
    }
    async function sync(id) {
      const feed = state().calendars.find(f => f.id === id);
      if (!feed || api.isPaused?.() || pausedFeed(state(), feed, archiveIds(state())) || syncing.get(feed)?.revision === revision) return;
      const request = { revision };
      const current = () => request.revision === revision && state().calendars.includes(feed) && !api.isPaused?.();
      syncing.set(feed, request);
      errors.delete(feed);
      refresh();
      try {
        const { events, unsupported } = await fetchEvents(calendarURL(feed.url));
        if (!current()) return;
        if (api.finishEditing) await api.finishEditing();
        if (!current() || pausedFeed(state(), feed, archiveIds(state()))) return;
        const before = api.snapshot();
        reconcile(state(), feed, events, unsupported);
        const changedItems = api.snapshot() !== before;
        if (unsupported.size) errors.set(feed, recurrenceWarning);
        if (changedItems || !unsupported.size) feed.lastSynced = new Date().toISOString();
        if (changedItems) api.changed(before, 'Sync Calendar');
        else if (!unsupported.size && api.persist) api.persist();
      } catch (error) {
        if (current()) errors.set(feed, error.message || 'Calendar sync failed.');
      } finally {
        if (syncing.get(feed) === request) syncing.delete(feed);
        refresh();
      }
    }
    async function syncAll() {
      const started = revision;
      for (const feed of state().calendars.slice()) {
        if (started !== revision || api.isPaused?.()) break;
        if (state().calendars.includes(feed)) await sync(feed.id);
      }
    }
    return {
      invalidate() { revision++; },
      list() {
        const ids = archiveIds(state());
        const ownedByArchive = archivedOccurrences(state(), ids);
        const visible = e => !pendingIsArchived(state(), e, ids) && !ownedByArchive(e.calendarImport || e);
        return {
          feeds: state().calendars.map(feed => ({ ...feed, error: errors.get(feed),
            paused: pausedFeed(state(), feed, ids), syncing: syncing.get(feed)?.revision === revision })),
          unmatched: state().calendarUnmatched.filter(visible).length,
          skipped: state().calendarSkipped.filter(visible),
        };
      },
      async add(raw, classId) {
        const url = calendarURL(raw);
        const feeds = state().calendars;
        const duplicate = feeds.some(feed => {
          try { return calendarURL(feed.url) === url; } catch (_) { return false; }
        });
        if (duplicate || adding.has(url)) throw new Error('Calendar already added.');
        adding.add(url);
        const started = revision;
        try {
          const { events, unsupported } = await fetchEvents(url);
          if (state().calendars !== feeds) throw new Error('Calendar list changed. Try again.');
          if (started !== revision || api.isPaused?.()) return;
          if (classId && !C.activeClass(state(), classId)) throw new Error('Choose a class.');
          const feed = { id: C.uid(), url, classId: classId || '', lastSynced: new Date().toISOString() };
          if (unsupported.size) errors.set(feed, recurrenceWarning);
          change('Add Calendar', state => {
            state.calendars.push(feed);
            reconcile(state, feed, events, unsupported);
          });
        } finally {
          adding.delete(url);
        }
      },
      sync,
      syncAll,
      remove(id) {
        const index = state().calendars.findIndex(f => f.id === id);
        if (index < 0) return;
        change('Remove Calendar', state => {
          state.calendars.splice(index, 1);
          state.calendarUnmatched = state.calendarUnmatched.filter(e => e.feedId !== id);
          state.calendarSkipped = state.calendarSkipped.filter(e => e.feedId !== id);
          state.calendarTombstones = (state.calendarTombstones || []).filter(e => e.feedId !== id);
          // Keep imported items as ordinary items after unsubscribing.
          for (const item of state.items) {
            if (!C.activeClass(state, item.classId)) continue;
            if (item.calendar?.feedId === id) delete item.calendar;
            if (item.calendarOrigin?.feedId === id) delete item.calendarOrigin;
          }
        });
      },
      assign(classId) { change('Assign Calendar', state => assign(state, classId)); },
      importNotice(feedId, uid, occurrence) {
        change('Import Calendar Notice', state => importNotice(state, feedId, uid, occurrence));
      },
      async importFile(classId) {
        const feeds = state().calendars;
        const started = revision;
        const file = await api.call('calendarImport');
        if (!file) return;
        if (started !== revision || api.isPaused?.()) return;
        if (file.error) throw new Error(file.error);
        const { events, unsupported } = parseEvents(file.text, { fileImport: true });
        if (state().calendars !== feeds) throw new Error('Calendar list changed. Try again.');
        if (classId && !C.activeClass(state(), classId)) throw new Error('Choose a class.');
        const summary = change('Import Calendar', state => importEvents(state, events, classId));
        return { ...summary, warning: unsupported.size ? recurrenceWarning : '' };
      },
    };
  }

  function start(api) {
    const controller = createController(api);
    root.CalendarUIHooks = controller;
    controller.syncAll();
    setInterval(controller.syncAll, 6 * 60 * 60 * 1000);
  }

  const Calendar = { reconcile, assign, editItem: C.editItem, calendarURL, createController, start };
  if (typeof module !== 'undefined' && module.exports) module.exports = Calendar;
  else root.Calendar = Calendar;
})(typeof globalThis !== 'undefined' ? globalThis : this);
