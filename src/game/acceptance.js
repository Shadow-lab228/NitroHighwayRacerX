/**
 * PH.1H founder acceptance checklist (development only).
 *
 * Opens from the physics panel ("Acceptance checklist") or with &accept=1.
 * Every criterion starts as "Not tested": nothing is ever marked as passed
 * automatically. Ratings and notes are kept in this browser only
 * (localStorage) and leave it only when the founder exports them. The export
 * contains the ratings, the notes, the device description typed by the
 * founder, non-personal browser facts and, when available, the latest NVDE
 * diagnostics and benchmark result.
 */
export const ACCEPTANCE_VERSION = 'ph1h-acceptance-1';
export const STORAGE_KEY = 'nhrx_ph1h_acceptance';

export const CRITERIA = Object.freeze([
  ['authenticity', 'Overall physical authenticity'],
  ['weight', 'Vehicle weight'],
  ['steering', 'Steering'],
  ['acceleration', 'Acceleration'],
  ['braking', 'Braking'],
  ['suspension', 'Suspension'],
  ['ramps', 'Ramp behaviour'],
  ['airborne', 'Airborne dynamics'],
  ['landings', 'Landings'],
  ['collisions', 'Collisions'],
  ['camera', 'Camera movement'],
  ['spatial', 'Spatial realism'],
  ['visuals', 'Visual preservation'],
  ['desktopPerf', 'Desktop performance'],
  ['mobilePerf', 'Mobile performance'],
  ['touch', 'Touch controls'],
  ['weather', 'Weather interaction'],
  ['enjoyment', 'Overall gameplay enjoyment'],
].map(([id, label]) => Object.freeze({ id, label })));

export const RATINGS = Object.freeze(['not-tested', 'accepted', 'needs-work', 'rejected']);
const RATING_LABEL = { 'not-tested': 'Not tested', accepted: 'Accept', 'needs-work': 'Needs work', rejected: 'Reject' };

export function emptySheet() {
  return {
    version: ACCEPTANCE_VERSION,
    device: '',
    problems: '',
    items: Object.fromEntries(CRITERIA.map((c) => [c.id, { rating: 'not-tested', note: '' }])),
    updatedAt: null,
  };
}

/** Accept only known ids, ratings and bounded strings from storage. */
export function sanitizeSheet(raw) {
  const s = emptySheet();
  if (!raw || typeof raw !== 'object') return s;
  if (typeof raw.device === 'string') s.device = raw.device.slice(0, 200);
  if (typeof raw.problems === 'string') s.problems = raw.problems.slice(0, 4000);
  for (const c of CRITERIA) {
    const it = raw.items?.[c.id];
    if (!it) continue;
    if (RATINGS.includes(it.rating)) s.items[c.id].rating = it.rating;
    if (typeof it.note === 'string') s.items[c.id].note = it.note.slice(0, 500);
  }
  if (typeof raw.updatedAt === 'string') s.updatedAt = raw.updatedAt.slice(0, 40);
  return s;
}

/** Counts per rating; the phase is only accepted when every item is "accepted". */
export function tally(sheet) {
  const t = { 'not-tested': 0, accepted: 0, 'needs-work': 0, rejected: 0 };
  for (const c of CRITERIA) t[sheet.items[c.id].rating] += 1;
  return { ...t, allAccepted: t.accepted === CRITERIA.length };
}

export function loadSheet(storage = globalThis.localStorage) {
  try {
    return sanitizeSheet(JSON.parse(storage?.getItem(STORAGE_KEY) || 'null'));
  } catch {
    return emptySheet();
  }
}

export function saveSheet(sheet, storage = globalThis.localStorage) {
  try {
    sheet.updatedAt = new Date().toISOString();
    storage?.setItem(STORAGE_KEY, JSON.stringify(sheet));
  } catch {
    /* storage unavailable (private mode): keep in memory */
  }
}

export function buildExport(sheet, context = {}) {
  return {
    kind: 'nhrx-ph1h-acceptance',
    version: ACCEPTANCE_VERSION,
    exportedAt: new Date().toISOString(),
    physicsMode: context.mode ?? null,
    rulesetId: context.rulesetId ?? null,
    quality: context.quality ?? null,
    weather: context.weather ?? null,
    sheet,
    tally: tally(sheet),
    environment: context.environment ?? null,
    diagnostics: context.diagnostics ?? null,
    benchmark: globalThis.__NHRX_BENCH__?.result ?? null,
  };
}

/**
 * Open the checklist overlay. ctx(): returns { mode, rulesetId, quality,
 * weather, environment, diagnostics } at export time.
 */
export function openAcceptance(ctx = () => ({}), doc = globalThis.document) {
  const existing = doc.getElementById('acceptanceChecklist');
  if (existing) {
    existing.style.display = 'flex';
    return existing;
  }
  const sheet = loadSheet();
  const wrap = doc.createElement('div');
  wrap.id = 'acceptanceChecklist';
  wrap.setAttribute('role', 'dialog');
  wrap.setAttribute('aria-label', 'PH.1H acceptance checklist');
  wrap.style.cssText = 'position:fixed;inset:0;z-index:100002;display:flex;align-items:flex-start;justify-content:center;padding:12px;background:rgba(2,6,23,0.72);overflow:auto;font:14px/1.45 system-ui,-apple-system,Segoe UI,sans-serif;color:#e2e8f0';
  const box = doc.createElement('div');
  box.style.cssText = 'width:100%;max-width:720px;background:#0f172a;border:1px solid #334155;border-radius:12px;padding:16px';
  wrap.appendChild(box);
  const h = doc.createElement('h2');
  h.textContent = 'PH.1H acceptance checklist';
  h.style.cssText = 'margin:0 0 4px;font-size:20px';
  const intro = doc.createElement('p');
  intro.textContent = 'Rate each part after trying it. Nothing is marked as accepted for you. Your answers stay in this browser until you export them.';
  intro.style.cssText = 'margin:0 0 12px;color:#94a3b8';
  box.append(h, intro);

  const inputStyle = 'width:100%;font:15px system-ui;padding:8px;border-radius:7px;border:1px solid #475569;background:#020617;color:#e2e8f0;box-sizing:border-box';
  const devLabel = doc.createElement('label');
  devLabel.textContent = 'Device and browser (for example "M5 Max MacBook Pro, Safari 19")';
  devLabel.style.cssText = 'display:block;margin:0 0 4px;font-weight:600';
  const dev = doc.createElement('input');
  dev.id = 'acceptDevice';
  dev.value = sheet.device;
  dev.maxLength = 200;
  dev.style.cssText = inputStyle;
  box.append(devLabel, dev);

  const summary = doc.createElement('p');
  summary.style.cssText = 'margin:12px 0;font-weight:600';
  const refresh = () => {
    const t = tally(sheet);
    summary.textContent = `${t.accepted} accepted · ${t['needs-work']} need work · ${t.rejected} rejected · ${t['not-tested']} not tested`;
  };
  box.appendChild(summary);

  const list = doc.createElement('div');
  for (const c of CRITERIA) {
    const row = doc.createElement('div');
    row.style.cssText = 'display:grid;grid-template-columns:minmax(0,1fr);gap:6px;padding:10px 0;border-top:1px solid #1e293b';
    const name = doc.createElement('div');
    name.textContent = c.label;
    name.style.fontWeight = '600';
    const opts = doc.createElement('div');
    opts.style.cssText = 'display:flex;flex-wrap:wrap;gap:6px';
    const buttons = [];
    const paint = () => {
      for (const b of buttons) {
        const on = sheet.items[c.id].rating === b.dataset.rating;
        b.setAttribute('aria-pressed', String(on));
        b.style.background = on ? (b.dataset.rating === 'accepted' ? '#166534' : b.dataset.rating === 'rejected' ? '#991b1b' : b.dataset.rating === 'needs-work' ? '#92400e' : '#334155') : '#020617';
      }
    };
    for (const r of RATINGS) {
      const b = doc.createElement('button');
      b.type = 'button';
      b.dataset.rating = r;
      b.textContent = RATING_LABEL[r];
      b.style.cssText = 'min-height:44px;padding:6px 12px;border-radius:7px;border:1px solid #475569;color:#e2e8f0;font:600 13px system-ui;cursor:pointer';
      b.addEventListener('click', () => {
        sheet.items[c.id].rating = r;
        saveSheet(sheet);
        paint();
        refresh();
      });
      buttons.push(b);
      opts.appendChild(b);
    }
    const note = doc.createElement('input');
    note.id = `acceptNote_${c.id}`;
    note.placeholder = 'Notes (optional)';
    note.maxLength = 500;
    note.value = sheet.items[c.id].note;
    note.style.cssText = inputStyle;
    note.addEventListener('input', () => {
      sheet.items[c.id].note = note.value;
      saveSheet(sheet);
    });
    paint();
    row.append(name, opts, note);
    list.appendChild(row);
  }
  box.appendChild(list);

  const probLabel = doc.createElement('label');
  probLabel.textContent = 'Problems seen (what happened, where, how to repeat it)';
  probLabel.style.cssText = 'display:block;margin:12px 0 4px;font-weight:600';
  const prob = doc.createElement('textarea');
  prob.id = 'acceptProblems';
  prob.rows = 4;
  prob.maxLength = 4000;
  prob.value = sheet.problems;
  prob.style.cssText = inputStyle;
  box.append(probLabel, prob);
  dev.addEventListener('input', () => {
    sheet.device = dev.value;
    saveSheet(sheet);
  });
  prob.addEventListener('input', () => {
    sheet.problems = prob.value;
    saveSheet(sheet);
  });

  const out = doc.createElement('textarea');
  out.readOnly = true;
  out.rows = 6;
  out.style.cssText = `${inputStyle};display:none;margin-top:10px;font:12px ui-monospace,Menlo,monospace`;
  const row = doc.createElement('div');
  row.style.cssText = 'display:flex;flex-wrap:wrap;gap:8px;margin-top:12px';
  const mk = (label, fn) => {
    const b = doc.createElement('button');
    b.type = 'button';
    b.textContent = label;
    b.style.cssText = 'min-height:44px;padding:8px 14px;border-radius:8px;border:1px solid #38bdf8;background:#0c4a6e;color:#e0f2fe;font:600 14px system-ui;cursor:pointer';
    b.addEventListener('click', fn);
    row.appendChild(b);
    return b;
  };
  const json = () => JSON.stringify(buildExport(sheet, ctx()), null, 2);
  mk('Download report', () => {
    const blob = new Blob([json()], { type: 'application/json' });
    const a = doc.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `nhrx-ph1h-acceptance-${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
    doc.body.appendChild(a);
    a.click();
    setTimeout(() => {
      URL.revokeObjectURL(a.href);
      a.remove();
    }, 0);
  });
  const copyBtn = mk('Copy report', async () => {
    const text = json();
    try {
      await navigator.clipboard.writeText(text);
      copyBtn.textContent = 'Copied';
    } catch {
      out.value = text;
      out.style.display = 'block';
      out.select();
      copyBtn.textContent = 'Select the text below to copy';
    }
  });
  mk('Close', () => {
    wrap.style.display = 'none';
  });
  box.append(row, out);
  refresh();
  // Keys typed into the checklist must not drive the car.
  wrap.addEventListener('keydown', (e) => e.stopPropagation());
  wrap.addEventListener('keyup', (e) => e.stopPropagation());
  doc.body.appendChild(wrap);
  return wrap;
}
