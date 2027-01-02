// Datenbank: SQLite über das eingebaute Node-Modul node:sqlite (keine Fremdpakete).
// Alle Tabellen sind relational, mit Fremdschlüsseln und eindeutigen Schlüsseln.
import { DatabaseSync } from 'node:sqlite';

// Konten, deren Zugangsdaten aus einer anderen Gesellschaft stammen können (Altbestand, Migration 41): keine bekannte Gesellschaft, oder das Protokoll
// nennt sie in einer Filiale, die heute einer anderen Gesellschaft gehört oder selbst einmal gewechselt hat, oder als Gesellschafts-Admin woanders.
// Jeder Weg aus einer Gesellschaft heraus steht im unveränderlichen Protokoll (Rollen, POS-Abgleich, Gesellschafts-Admin, Filialwechsel).
// Erst alle Spuren in einem Durchgang sammeln (das Protokoll kann groß sein), dann auswerten.
const FOREIGN_LOGIN = `CREATE TEMP TABLE spur_41 (user_id INTEGER NOT NULL, branch_id INTEGER NOT NULL);
  INSERT INTO spur_41 SELECT DISTINCT CAST(entity_id AS INTEGER), branch_id FROM audit_log WHERE entity = 'user' AND entity_id IS NOT NULL AND branch_id IS NOT NULL;
  INSERT INTO spur_41 SELECT json_extract(payload, '$.user_id'), branch_id FROM audit_log WHERE action = 'registration_approved' AND branch_id IS NOT NULL AND json_extract(payload, '$.user_id') IS NOT NULL;
  INSERT INTO spur_41 SELECT CAST(a.entity_id AS INTEGER), CAST(json_extract(j.value, '$.branch_id') AS INTEGER) FROM audit_log a, json_each(CASE WHEN json_type(a.payload, '$.memberships') = 'array' THEN json_extract(a.payload, '$.memberships') ELSE '[]' END) j WHERE a.entity = 'user' AND a.action = 'create' AND a.entity_id IS NOT NULL AND json_extract(j.value, '$.branch_id') IS NOT NULL;
  INSERT INTO spur_41 SELECT json_extract(j.value, '$.id'), json_extract(j.value, '$.branch') FROM audit_log a, json_each(a.payload, '$.role_changes') j WHERE a.action = 'pos_staff_sync' AND json_extract(j.value, '$.id') IS NOT NULL AND json_extract(j.value, '$.branch') IS NOT NULL;
  INSERT INTO spur_41 SELECT user_id, branch_id FROM memberships;
  CREATE TEMP TABLE gewechselt_41 AS SELECT DISTINCT CAST(entity_id AS INTEGER) AS branch_id FROM audit_log WHERE action = 'branch_company' AND json_extract(payload, '$.from') <> json_extract(payload, '$.to');
  CREATE TEMP TABLE konten_41 AS SELECT id AS user_id FROM users WHERE is_admin = 0 AND home_company_id IS NULL
    UNION SELECT u.id FROM spur_41 x JOIN users u ON u.id = x.user_id JOIN branches b ON b.id = x.branch_id WHERE u.is_admin = 0 AND (b.company_id <> u.home_company_id OR b.id IN (SELECT branch_id FROM gewechselt_41))
    UNION SELECT u.id FROM audit_log a JOIN users u ON u.id = json_extract(a.payload, '$.user_id') WHERE a.action = 'company_admin_add' AND u.is_admin = 0 AND CAST(a.entity_id AS INTEGER) <> u.home_company_id`;

// Ergänzung (Migration 42): Spuren, die 41 nicht ausgewertet hat. Bis dahin wurde das Recht als Gesellschafts-Admin vor dem Protokolleintrag
// gespeichert, das Protokoll kann dort also eine Lücke haben. Darum zählt jede Spur einer anderen Gesellschaft, und ein Konto ohne belegte Herkunft
// gilt als unbekannt: Entfernung als Gesellschafts-Admin, eigene Handlungen in einer fremden Filiale oder Gesellschaft, frühere Kassen-Verknüpfung,
// Code/Konto/Zurücksetzen durch eine Leitung, die heute zu einer anderen Gesellschaft gehört, ohne Rolle angelegt, kein Nachweis der Anlage.
const FOREIGN_LOGIN_GAPS = `CREATE TEMP TABLE firma_42 (user_id INTEGER NOT NULL, company_id INTEGER NOT NULL);
  INSERT INTO firma_42 SELECT json_extract(payload, '$.user_id'), entity_id FROM audit_log WHERE action IN ('company_admin_add','company_admin_remove') AND entity_id IS NOT NULL AND json_extract(payload, '$.user_id') IS NOT NULL;
  INSERT INTO firma_42 SELECT DISTINCT a.actor_id, b.company_id FROM audit_log a JOIN branches b ON b.id = a.branch_id WHERE a.actor_id IS NOT NULL;
  INSERT INTO firma_42 SELECT DISTINCT actor_id, entity_id FROM audit_log WHERE entity = 'company' AND actor_id IS NOT NULL AND entity_id IS NOT NULL;
  INSERT INTO firma_42 SELECT entity_id, json_extract(payload, '$.company_id') FROM audit_log WHERE action = 'pos_staff_unlink' AND entity_id IS NOT NULL AND json_extract(payload, '$.company_id') IS NOT NULL;
  INSERT INTO firma_42 SELECT id, pos_company_id FROM users WHERE pos_company_id IS NOT NULL;
  INSERT INTO firma_42 SELECT x.user_id, c.home_company_id FROM (SELECT user_id, created_by AS von FROM invites UNION SELECT id, created_by FROM users
    UNION SELECT entity_id, actor_id FROM audit_log WHERE action = 'reset_password' AND entity = 'user' AND entity_id IS NOT NULL) x
    JOIN users c ON c.id = x.von WHERE c.is_admin = 0 AND c.home_company_id IS NOT NULL;
  CREATE TEMP TABLE belegt_42 AS SELECT entity_id AS user_id FROM audit_log WHERE entity = 'user' AND entity_id IS NOT NULL AND (action = 'create_account' OR (action = 'create' AND json_array_length(payload, '$.memberships') > 0))
    UNION SELECT json_extract(payload, '$.user_id') FROM audit_log WHERE action = 'registration_approved' AND json_extract(payload, '$.user_id') IS NOT NULL
    UNION SELECT id FROM users WHERE pos_company_id = home_company_id;
  CREATE TEMP TABLE konten_42 AS SELECT u.id AS user_id FROM users u WHERE u.is_admin = 0 AND (EXISTS (SELECT 1 FROM firma_42 f WHERE f.user_id = u.id AND f.company_id IS NOT u.home_company_id) OR u.id NOT IN (SELECT user_id FROM belegt_42))`;

const MIGRATIONS = [
  // 1: Grundschema
  `
  CREATE TABLE branches (
    id INTEGER PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    name TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE users (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE COLLATE NOCASE,
    display_name TEXT NOT NULL,
    password_hash TEXT,
    is_admin INTEGER NOT NULL DEFAULT 0,
    lang TEXT NOT NULL DEFAULT 'de',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE memberships (
    user_id INTEGER NOT NULL REFERENCES users(id),
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    role TEXT NOT NULL CHECK (role IN ('manager','trainer','employee')),
    PRIMARY KEY (user_id, branch_id, role)
  );
  CREATE TABLE sessions (
    token_hash TEXT PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE media (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    storage_key TEXT NOT NULL UNIQUE,
    mime TEXT NOT NULL,
    size INTEGER NOT NULL,
    purpose TEXT NOT NULL,
    purged_at TEXT,                      -- gesetzt, wenn Datei nach Aufbewahrungsfrist gelöscht wurde
    uploaded_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  -- Anleitungen (SOP) mit Versionen. Nur freigegebene Versionen sehen Mitarbeiter.
  CREATE TABLE sops (
    id INTEGER PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    category TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT 'book',
    -- 'pending' = fachlich/hersteller-seitig noch nicht geprüft -> Hinweis "Entwurf – nicht zur Anwendung"
    safety_review TEXT NOT NULL DEFAULT 'pending' CHECK (safety_review IN ('pending','verified','not_required'))
  );
  CREATE TABLE sop_versions (
    id INTEGER PRIMARY KEY,
    sop_id INTEGER NOT NULL REFERENCES sops(id),
    version_no INTEGER NOT NULL CHECK (version_no > 0),
    status TEXT NOT NULL CHECK (status IN ('draft','approved','archived')),
    content TEXT NOT NULL,               -- JSON: { de: {title, steps:[{text, icon}]}, ar: ..., en: ..., tr: ... }
    reviewed_langs TEXT NOT NULL DEFAULT 'de', -- Sprachen, deren Übersetzung fachlich geprüft ist
    created_by INTEGER REFERENCES users(id),
    approved_by INTEGER REFERENCES users(id),
    approved_at TEXT,
    UNIQUE (sop_id, version_no),
    CHECK (status <> 'approved' OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
  );
  CREATE TABLE courses (
    id INTEGER PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    icon TEXT NOT NULL DEFAULT 'school',
    safety_critical INTEGER NOT NULL DEFAULT 0,   -- 1 = praktische Freigabe durch Trainer zwingend
    pass_percent INTEGER NOT NULL DEFAULT 100 CHECK (pass_percent BETWEEN 1 AND 100),
    content TEXT NOT NULL,              -- JSON je Sprache: {title, intro, steps:[{text, icon}], questions:[{q, options:[...], correct, icon?}]}
    reviewed_langs TEXT NOT NULL DEFAULT 'de',
    version INTEGER NOT NULL DEFAULT 1,
    active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE course_progress (
    user_id INTEGER NOT NULL REFERENCES users(id),
    course_id INTEGER NOT NULL REFERENCES courses(id),
    course_version INTEGER NOT NULL,
    lang TEXT NOT NULL,
    steps_done INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY (user_id, course_id)
  );
  CREATE TABLE exam_attempts (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    course_id INTEGER NOT NULL REFERENCES courses(id),
    course_version INTEGER NOT NULL,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    lang TEXT NOT NULL,
    score INTEGER NOT NULL,
    total INTEGER NOT NULL,
    passed INTEGER NOT NULL,
    answers TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE practical_signoffs (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    course_id INTEGER NOT NULL REFERENCES courses(id),
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    signed_by INTEGER NOT NULL REFERENCES users(id),
    note TEXT,
    signed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (user_id, course_id, branch_id),
    CHECK (user_id <> signed_by)
  );
  -- Aufgabenvorlagen je Filiale und Schicht. shift: open = Öffnung/Frühschicht, run = laufender Betrieb, close = Schließung/Spätschicht
  CREATE TABLE task_templates (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    shift TEXT NOT NULL CHECK (shift IN ('open','run','close')),
    position INTEGER NOT NULL,
    category TEXT NOT NULL DEFAULT 'routine' CHECK (category IN ('routine','hygiene','cleaning','haccp','equipment','goods','pest','maintenance','safety')),
    frequency TEXT NOT NULL DEFAULT 'daily' CHECK (frequency IN ('daily','weekly','monthly')),
    weekdays TEXT NOT NULL DEFAULT '1234567',   -- ISO-Wochentage 1=Mo ... 7=So (bei daily/weekly)
    month_day INTEGER CHECK (month_day IS NULL OR month_day BETWEEN 1 AND 28),
    icon TEXT NOT NULL DEFAULT 'check',
    title TEXT NOT NULL,                        -- JSON je Sprache
    hint TEXT NOT NULL DEFAULT '{}',            -- JSON je Sprache, ein kurzer Satz
    requires_photo INTEGER NOT NULL DEFAULT 0,
    measure_unit TEXT,                          -- z. B. '°C' -> Messwert erforderlich
    limit_min REAL,                             -- nur aus freigegebenem HACCP-Plan, sonst NULL
    limit_max REAL,
    limit_source TEXT,
    sop_id INTEGER REFERENCES sops(id),
    required_course_id INTEGER REFERENCES courses(id),
    active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE task_occurrences (
    id INTEGER PRIMARY KEY,
    template_id INTEGER NOT NULL REFERENCES task_templates(id),
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    shift TEXT NOT NULL,
    work_date TEXT NOT NULL,
    position INTEGER NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','problem','rework','approved')),
    completed_by INTEGER REFERENCES users(id),
    completed_at TEXT,
    measured_value REAL,
    note TEXT,
    UNIQUE (template_id, work_date)               -- verhindert doppelte Aufgaben
  );
  CREATE TABLE task_evidence (
    id INTEGER PRIMARY KEY,
    occurrence_id INTEGER NOT NULL REFERENCES task_occurrences(id),
    media_id INTEGER NOT NULL REFERENCES media(id),
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE problems (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    occurrence_id INTEGER REFERENCES task_occurrences(id),
    source TEXT NOT NULL DEFAULT 'employee' CHECK (source IN ('employee','limit','oil','goods')),
    description TEXT NOT NULL,
    media_id INTEGER REFERENCES media(id),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','rework','resolved')),
    reported_by INTEGER NOT NULL REFERENCES users(id),
    reported_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    manager_note TEXT,
    resolved_by INTEGER REFERENCES users(id),
    resolved_at TEXT
  );
  CREATE TABLE shift_approvals (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    work_date TEXT NOT NULL,
    shift TEXT NOT NULL,
    approved_by INTEGER NOT NULL REFERENCES users(id),
    note TEXT,
    approved_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (branch_id, work_date, shift)
  );
  CREATE TABLE notifications (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    kind TEXT NOT NULL,
    message TEXT NOT NULL,
    ref TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    read_at TEXT
  );
  -- Warenwirtschaft
  CREATE TABLE items (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    unit TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Ware',
    metro_article_no TEXT UNIQUE,
    needs_temperature INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE item_codes (
    code TEXT PRIMARY KEY,                       -- normalisiert (GTIN 14-stellig)
    item_id INTEGER NOT NULL REFERENCES items(id),
    kind TEXT NOT NULL CHECK (kind IN ('gtin','metro_article','other'))
  );
  CREATE TABLE stock_settings (
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    item_id INTEGER NOT NULL REFERENCES items(id),
    min_qty REAL NOT NULL DEFAULT 0 CHECK (min_qty >= 0),
    PRIMARY KEY (branch_id, item_id)
  );
  CREATE TABLE receipt_documents (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    supplier TEXT NOT NULL DEFAULT 'METRO',
    receipt_no TEXT NOT NULL,
    media_id INTEGER REFERENCES media(id),
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (branch_id, supplier, receipt_no)      -- Dubletten verhindern
  );
  CREATE TABLE goods_receipts (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    item_id INTEGER NOT NULL REFERENCES items(id),
    document_id INTEGER REFERENCES receipt_documents(id),
    scanned_code TEXT,
    quantity REAL NOT NULL CHECK (quantity > 0),
    unit TEXT NOT NULL,
    batch TEXT,
    best_before TEXT,
    temperature REAL,
    condition_ok INTEGER NOT NULL,
    decision TEXT NOT NULL CHECK (decision IN ('accepted','rejected')),
    reject_reason TEXT,
    media_id INTEGER REFERENCES media(id),
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE stock_movements (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    item_id INTEGER NOT NULL REFERENCES items(id),
    qty_delta REAL NOT NULL CHECK (qty_delta <> 0),
    type TEXT NOT NULL CHECK (type IN ('receipt','consumption','waste','count')),
    receipt_id INTEGER REFERENCES goods_receipts(id),
    note TEXT,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE unknown_codes (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    code TEXT NOT NULL,
    kind TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','assigned')),
    assigned_item_id INTEGER REFERENCES items(id),
    seen_by INTEGER NOT NULL REFERENCES users(id),
    seen_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (branch_id, code)
  );
  -- Ölmanager
  CREATE TABLE fryers (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    name TEXT NOT NULL,
    manufacturer TEXT,
    model TEXT,
    model_verified INTEGER NOT NULL DEFAULT 0,
    oil_product TEXT,
    tpm_limit REAL,          -- nur aus Herstellerangabe / freigegebenem HACCP-Plan; NULL = nicht festgelegt
    tpm_warn REAL,
    limit_source TEXT,
    course_id INTEGER REFERENCES courses(id),
    UNIQUE (branch_id, name)
  );
  CREATE TABLE oil_events (
    id INTEGER PRIMARY KEY,
    fryer_id INTEGER NOT NULL REFERENCES fryers(id),
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    type TEXT NOT NULL CHECK (type IN ('tpm','filter','change')),
    tpm REAL CHECK (tpm IS NULL OR (tpm >= 0 AND tpm <= 100)),
    media_id INTEGER NOT NULL REFERENCES media(id),
    note TEXT,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE audit_log (
    id INTEGER PRIMARY KEY,
    actor_id INTEGER REFERENCES users(id),
    branch_id INTEGER REFERENCES branches(id),
    action TEXT NOT NULL,
    entity TEXT NOT NULL,
    entity_id INTEGER,
    payload TEXT NOT NULL DEFAULT '{}',
    at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX idx_occ_branch_date ON task_occurrences(branch_id, work_date, shift);
  CREATE INDEX idx_mov_item ON stock_movements(branch_id, item_id);
  CREATE INDEX idx_audit_branch ON audit_log(branch_id, at);
  CREATE INDEX idx_oil_fryer ON oil_events(fryer_id, created_at);
  -- Audit-Protokoll ist nur anfügbar
  CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log ist unveränderlich'); END;
  CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_log BEGIN SELECT RAISE(ABORT, 'audit_log ist unveränderlich'); END;
  `,
  // 2: Stationen, Stationscheck, Stufen, Positionsplan, Haltezeit-Timer
  `
  -- Rolle "shift_lead" (Schichtführer) ergänzen: Tabelle neu anlegen, Daten übernehmen
  CREATE TABLE memberships_new (
    user_id INTEGER NOT NULL REFERENCES users(id),
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    role TEXT NOT NULL CHECK (role IN ('manager','shift_lead','trainer','employee')),
    PRIMARY KEY (user_id, branch_id, role)
  );
  INSERT INTO memberships_new SELECT user_id, branch_id, role FROM memberships;
  DROP TABLE memberships;
  ALTER TABLE memberships_new RENAME TO memberships;

  CREATE TABLE stations (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    code TEXT NOT NULL,
    name TEXT NOT NULL,                 -- JSON je Sprache
    icon TEXT NOT NULL DEFAULT 'prep',
    position INTEGER NOT NULL,
    sop_id INTEGER REFERENCES sops(id),
    course_id INTEGER REFERENCES courses(id),   -- Voraussetzung vor dem Stationscheck
    pass_percent INTEGER NOT NULL DEFAULT 100 CHECK (pass_percent BETWEEN 1 AND 100),
    active INTEGER NOT NULL DEFAULT 1,
    UNIQUE (branch_id, code)
  );
  CREATE TABLE observation_items (
    id INTEGER PRIMARY KEY,
    station_id INTEGER NOT NULL REFERENCES stations(id),
    position INTEGER NOT NULL,
    text TEXT NOT NULL,                 -- JSON je Sprache
    critical INTEGER NOT NULL DEFAULT 0, -- kritischer Punkt: muss immer erfüllt sein
    active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE observations (
    id INTEGER PRIMARY KEY,
    station_id INTEGER NOT NULL REFERENCES stations(id),
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    observer_id INTEGER NOT NULL REFERENCES users(id),
    results TEXT NOT NULL,              -- JSON [{item_id, ok}]
    score INTEGER NOT NULL,
    total INTEGER NOT NULL,
    critical_failed INTEGER NOT NULL,
    passed INTEGER NOT NULL,
    note TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    CHECK (user_id <> observer_id)
  );
  CREATE TABLE station_certifications (
    user_id INTEGER NOT NULL REFERENCES users(id),
    station_id INTEGER NOT NULL REFERENCES stations(id),
    observation_id INTEGER NOT NULL REFERENCES observations(id),
    certified_by INTEGER NOT NULL REFERENCES users(id),
    certified_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY (user_id, station_id),
    CHECK (user_id <> certified_by)
  );
  CREATE TABLE position_plans (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    work_date TEXT NOT NULL,
    shift TEXT NOT NULL CHECK (shift IN ('open','run','close')),
    created_by INTEGER NOT NULL REFERENCES users(id),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (branch_id, work_date, shift)
  );
  CREATE TABLE position_assignments (
    plan_id INTEGER NOT NULL REFERENCES position_plans(id),
    station_id INTEGER NOT NULL REFERENCES stations(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    training INTEGER NOT NULL DEFAULT 0, -- 1 = in Einarbeitung, nur mit freigegebener Person an derselben Station
    PRIMARY KEY (plan_id, station_id, user_id)
  );
  CREATE TABLE products (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    name TEXT NOT NULL,                 -- JSON je Sprache
    icon TEXT NOT NULL DEFAULT 'prep',
    station_id INTEGER REFERENCES stations(id),
    hold_minutes INTEGER CHECK (hold_minutes IS NULL OR hold_minutes BETWEEN 1 AND 720),   -- Haltezeit
    cook_seconds INTEGER CHECK (cook_seconds IS NULL OR cook_seconds BETWEEN 10 AND 7200), -- Garzeit/Programmzeit
    value_source TEXT,                  -- Pflicht, sobald ein Wert gesetzt ist
    active INTEGER NOT NULL DEFAULT 1,
    CHECK ((hold_minutes IS NULL AND cook_seconds IS NULL) OR value_source IS NOT NULL)
  );
  CREATE TABLE timers (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    product_id INTEGER NOT NULL REFERENCES products(id),
    kind TEXT NOT NULL CHECK (kind IN ('hold','cook')),
    started_by INTEGER NOT NULL REFERENCES users(id),
    started_at TEXT NOT NULL,
    ends_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'running' CHECK (status IN ('running','done','discarded')),
    ended_by INTEGER REFERENCES users(id),
    ended_at TEXT
  );
  CREATE INDEX idx_timers_branch ON timers(branch_id, status);
  -- Aufgaben nach Station strukturieren (NULL = Allgemein)
  ALTER TABLE task_templates ADD COLUMN station_id INTEGER REFERENCES stations(id);
  CREATE INDEX idx_obs_user ON observations(user_id, station_id);
  `,

  // 3: Wöchentliche Inventur, Erinnerungen, Rollen für Aufgaben, Gültigkeit von Schulungen
  `
  ALTER TABLE task_templates ADD COLUMN role TEXT NOT NULL DEFAULT 'all' CHECK (role IN ('all','shift_lead'));
  ALTER TABLE task_templates ADD COLUMN link TEXT CHECK (link IS NULL OR link IN ('inventory'));
  ALTER TABLE courses ADD COLUMN valid_months INTEGER CHECK (valid_months IS NULL OR valid_months BETWEEN 1 AND 60);
  ALTER TABLE courses ADD COLUMN required INTEGER NOT NULL DEFAULT 1;
  CREATE TABLE branch_settings (
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    PRIMARY KEY (branch_id, key)
  );
  CREATE TABLE inventory_counts (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    week TEXT NOT NULL,                    -- ISO-Woche, z. B. 2026-W48
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted')),
    started_by INTEGER NOT NULL REFERENCES users(id),
    started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    submitted_by INTEGER REFERENCES users(id),
    submitted_at TEXT,
    UNIQUE (branch_id, week)
  );
  CREATE TABLE inventory_lines (
    count_id INTEGER NOT NULL REFERENCES inventory_counts(id),
    item_id INTEGER NOT NULL REFERENCES items(id),
    counted REAL NOT NULL CHECK (counted >= 0),
    expected REAL,                          -- Soll-Bestand beim Abschluss
    counted_by INTEGER NOT NULL REFERENCES users(id),
    PRIMARY KEY (count_id, item_id)
  );
  -- Erinnerungen nur einmal je Anlass erzeugen
  CREATE UNIQUE INDEX idx_notif_remind ON notifications(branch_id, ref) WHERE ref LIKE 'remind:%';
  `,

  // 4: Tägliche Inventur (Früh/Spät mit Frist), Schädlingskontrolle, Handbuch-Einarbeitungsbestätigung
  `
  ALTER TABLE task_templates ADD COLUMN action TEXT;   -- verknüpfter Ablauf: inventory, daily_early, daily_late, pest_check
  UPDATE task_templates SET action = link WHERE link IS NOT NULL;
  ALTER TABLE items ADD COLUMN daily_count INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE items ADD COLUMN meat INTEGER NOT NULL DEFAULT 0;
  CREATE TABLE daily_counts (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    work_date TEXT NOT NULL,
    shift TEXT NOT NULL CHECK (shift IN ('early','late')),
    deadline TEXT NOT NULL,                 -- HH:MM (Ortszeit Berlin) zum Zeitpunkt der Abgabe
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted')),
    submitted_by INTEGER REFERENCES users(id),
    submitted_at TEXT,
    on_time INTEGER,
    note TEXT,
    UNIQUE (branch_id, work_date, shift)
  );
  CREATE TABLE daily_count_lines (
    count_id INTEGER NOT NULL REFERENCES daily_counts(id),
    item_id INTEGER NOT NULL REFERENCES items(id),
    counted REAL NOT NULL CHECK (counted >= 0),
    marinated REAL CHECK (marinated IS NULL OR marinated >= 0),   -- Fleisch: davon mariniert
    unusable REAL CHECK (unusable IS NULL OR unusable >= 0),      -- nicht verwendbare Ware
    counted_by INTEGER NOT NULL REFERENCES users(id),
    PRIMARY KEY (count_id, item_id)
  );
  CREATE TABLE pest_checks (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    infestation INTEGER NOT NULL,
    exterminator_needed INTEGER NOT NULL,
    remarks TEXT,
    media_id INTEGER REFERENCES media(id),
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    CHECK (infestation = 0 OR media_id IS NOT NULL)
  );
  CREATE TABLE pest_check_areas (
    check_id INTEGER NOT NULL REFERENCES pest_checks(id),
    area TEXT NOT NULL,
    finding INTEGER NOT NULL,              -- 1 = Befall/Spuren
    note TEXT,
    measure TEXT,
    done INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (check_id, area)
  );
  CREATE TABLE onboarding_confirmations (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    handbook_version INTEGER NOT NULL,
    areas TEXT NOT NULL,                    -- JSON: eingewiesene Bereiche
    trainer_id INTEGER NOT NULL REFERENCES users(id),
    trainer_confirmed_at TEXT NOT NULL,
    employee_confirmed_at TEXT,
    UNIQUE (user_id, branch_id, handbook_version),
    CHECK (user_id <> trainer_id)
  );
  `,

  // 5: Marinaden-Protokoll mit fester, versionierter Rezeptur
  `
  CREATE TABLE marinades (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE,
    active INTEGER NOT NULL DEFAULT 1,
    current_version INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE marinade_versions (
    marinade_id INTEGER NOT NULL REFERENCES marinades(id),
    version INTEGER NOT NULL,
    ingredients TEXT NOT NULL,             -- JSON [{name, per_kg, unit}] je kg Fleisch
    allergens TEXT,                         -- Text laut betrieblicher Allergenliste
    tolerance_percent REAL CHECK (tolerance_percent IS NULL OR (tolerance_percent >= 0 AND tolerance_percent <= 50)),
    use_within_hours INTEGER CHECK (use_within_hours IS NULL OR use_within_hours BETWEEN 1 AND 336),
    use_source TEXT,                        -- Pflicht, wenn use_within_hours gesetzt (z. B. HACCP-Plan)
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY (marinade_id, version),
    CHECK (use_within_hours IS NULL OR use_source IS NOT NULL)
  );
  CREATE TABLE marinade_batches (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    marinade_id INTEGER NOT NULL REFERENCES marinades(id),
    recipe_version INTEGER NOT NULL,
    meat_item_id INTEGER NOT NULL REFERENCES items(id),
    meat_kg REAL NOT NULL CHECK (meat_kg > 0),
    ingredients TEXT NOT NULL,             -- JSON [{name, unit, target, actual}]
    deviations INTEGER NOT NULL DEFAULT 0,
    batch_code TEXT NOT NULL UNIQUE,
    use_by TEXT,
    remaining_kg REAL,
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','used','discarded')),
    discard_reason TEXT,
    note TEXT,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    closed_by INTEGER REFERENCES users(id),
    closed_at TEXT
  );
  CREATE INDEX idx_batches_branch ON marinade_batches(branch_id, status);
  `,

  // 6: Ölwechsel-Intervall, gesperrte Fritteuse, Messwert-Import; Reinigung/Intervall-Aufgaben; persönliche Aufgabenverteilung
  `
  -- oil_events neu: Foto beim Wechsel optional, neue Typen (topup), Grund/Menge/Temperatur, Quelle (manuell/Import)
  CREATE TABLE oil_events_new (
    id INTEGER PRIMARY KEY,
    fryer_id INTEGER NOT NULL REFERENCES fryers(id),
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    type TEXT NOT NULL CHECK (type IN ('tpm','filter','topup','change')),
    tpm REAL CHECK (tpm IS NULL OR (tpm >= 0 AND tpm <= 100)),
    temperature REAL CHECK (temperature IS NULL OR (temperature >= -20 AND temperature <= 300)),
    quality_ok INTEGER,                     -- tägliche Prüfung: 1 zulässig, 0 unzulässig
    reason TEXT CHECK (reason IS NULL OR reason IN ('planned','early','quality')),
    quantity_l REAL CHECK (quantity_l IS NULL OR quantity_l > 0),
    media_id INTEGER REFERENCES media(id),
    note TEXT,
    source TEXT NOT NULL DEFAULT 'manual' CHECK (source IN ('manual','import','test')),
    measured_at TEXT,                       -- Zeitpunkt laut Gerät (Import)
    device_serial TEXT,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  INSERT INTO oil_events_new (id, fryer_id, branch_id, type, tpm, media_id, note, created_by, created_at)
    SELECT id, fryer_id, branch_id, type, tpm, media_id, note, created_by, created_at FROM oil_events;
  DROP TABLE oil_events;
  ALTER TABLE oil_events_new RENAME TO oil_events;
  CREATE INDEX idx_oil_fryer ON oil_events(fryer_id, created_at);
  CREATE UNIQUE INDEX idx_oil_import_dup ON oil_events(fryer_id, measured_at, type) WHERE measured_at IS NOT NULL;
  ALTER TABLE fryers ADD COLUMN change_interval_days INTEGER CHECK (change_interval_days IS NULL OR change_interval_days BETWEEN 1 AND 60);
  ALTER TABLE fryers ADD COLUMN blocked INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE fryers ADD COLUMN blocked_reason TEXT;
  ALTER TABLE fryers ADD COLUMN device_serial TEXT;

  -- Aufgaben: Intervall (ab letzter Erledigung), Übertrag überfälliger Aufgaben, Fritteuse, Reinigungsmittel
  ALTER TABLE task_templates ADD COLUMN interval_days INTEGER CHECK (interval_days IS NULL OR interval_days BETWEEN 1 AND 365);
  ALTER TABLE task_templates ADD COLUMN carry_over INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE task_templates ADD COLUMN fryer_id INTEGER REFERENCES fryers(id);
  ALTER TABLE task_templates ADD COLUMN cleaning_agent TEXT;
  -- Persönliche Zuweisung und "in Arbeit"
  ALTER TABLE task_occurrences ADD COLUMN assigned_to INTEGER REFERENCES users(id);
  ALTER TABLE task_occurrences ADD COLUMN assignment_mode TEXT CHECK (assignment_mode IS NULL OR assignment_mode IN ('auto','manual'));
  ALTER TABLE task_occurrences ADD COLUMN started_by INTEGER REFERENCES users(id);
  ALTER TABLE task_occurrences ADD COLUMN started_at TEXT;
  CREATE INDEX idx_occ_assigned ON task_occurrences(assigned_to, status);
  -- Anwesenheit je Schicht (keine Zeiterfassung: nur "eingeteilt/abwesend" für die Aufgabenverteilung)
  CREATE TABLE shift_presence (
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    work_date TEXT NOT NULL,
    shift TEXT NOT NULL CHECK (shift IN ('open','run','close')),
    user_id INTEGER NOT NULL REFERENCES users(id),
    status TEXT NOT NULL DEFAULT 'present' CHECK (status IN ('present','absent')),
    source TEXT NOT NULL CHECK (source IN ('self','manager','plan')),
    updated_by INTEGER NOT NULL REFERENCES users(id),
    updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY (branch_id, work_date, shift, user_id)
  );
  -- Reinigung "nach Benutzung" (ereignisbasiert, beliebig oft am Tag)
  CREATE TABLE cleaning_logs (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    area TEXT NOT NULL,
    media_id INTEGER REFERENCES media(id),
    note TEXT,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  `,
  // 7: Persönliche Zugänge (Einladung, Erstpasswort, Zurücksetzen, Deaktivieren) und Nachweise (§43 IfSG, METRO-Hygieneschulung)
  `
  ALTER TABLE users ADD COLUMN must_change_password INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE users ADD COLUMN created_by INTEGER REFERENCES users(id);
  CREATE TABLE invites (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    code_hash TEXT NOT NULL UNIQUE,
    purpose TEXT NOT NULL CHECK (purpose IN ('invite','reset')),
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    expires_at TEXT NOT NULL,
    used_at TEXT
  );
  CREATE TABLE certificates (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    type TEXT NOT NULL CHECK (type IN ('ifsg43','metro_hygiene','ifsg_followup','other')),
    issued_on TEXT,
    valid_until TEXT,
    media_id INTEGER REFERENCES media(id),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
    note TEXT,
    uploaded_by INTEGER NOT NULL REFERENCES users(id),
    uploaded_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    reviewed_by INTEGER REFERENCES users(id),
    reviewed_at TEXT,
    review_note TEXT,
    CHECK (type = 'ifsg_followup' OR media_id IS NOT NULL)
  );
  CREATE INDEX idx_cert_user ON certificates(user_id, type);
  `,
  // 8: Schulungsbereiche (10 Bereiche × 3 Stufen), Fragenpool mit Sicherheitsfragen, Prüfungsversuche mit Zufallsreihenfolge,
  //    praktische Freigabe, Zertifikate. Inhalte und Fragen pflegt der Betreiber.
  `
  CREATE TABLE train_areas (
    id INTEGER PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    icon TEXT NOT NULL DEFAULT 'school',
    position INTEGER NOT NULL,
    title TEXT NOT NULL,                 -- JSON je Sprache
    stations TEXT NOT NULL DEFAULT '',   -- Stations-Codes (Komma), für die der Bereich Voraussetzung ist
    active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE train_modules (
    id INTEGER PRIMARY KEY,
    area_id INTEGER NOT NULL REFERENCES train_areas(id),
    level INTEGER NOT NULL CHECK (level BETWEEN 1 AND 3),
    content TEXT NOT NULL,               -- JSON je Sprache: {steps:[text]}
    video_url TEXT CHECK (video_url IS NULL OR video_url LIKE 'https://%'),
    open_points TEXT NOT NULL DEFAULT '[]',
    practical_required INTEGER NOT NULL DEFAULT 1,
    reviewed_langs TEXT NOT NULL DEFAULT 'de',
    version INTEGER NOT NULL DEFAULT 1,
    updated_by INTEGER REFERENCES users(id),
    updated_at TEXT,
    UNIQUE (area_id, level)
  );
  CREATE TABLE train_questions (
    id INTEGER PRIMARY KEY,
    module_id INTEGER NOT NULL REFERENCES train_modules(id),
    position INTEGER NOT NULL,
    safety INTEGER NOT NULL DEFAULT 0,   -- Sicherheits-/Hygienefrage: muss richtig sein
    content TEXT NOT NULL,               -- JSON je Sprache: {q, options:[richtig, falsch...], explain}
    status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','open','archived')),
    updated_by INTEGER REFERENCES users(id),
    updated_at TEXT
  );
  CREATE INDEX idx_tq_module ON train_questions(module_id, status);
  CREATE TABLE train_attempts (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    module_id INTEGER NOT NULL REFERENCES train_modules(id),
    module_version INTEGER NOT NULL,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    lang TEXT NOT NULL,
    plan TEXT NOT NULL,                  -- JSON: [{q: id, order: [Antwort-Indizes]}]
    started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    submitted_at TEXT,
    answers TEXT,
    score INTEGER,
    total INTEGER,
    safety_ok INTEGER,
    passed INTEGER
  );
  CREATE INDEX idx_ta_user ON train_attempts(user_id, module_id);
  CREATE TABLE train_signoffs (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    module_id INTEGER NOT NULL REFERENCES train_modules(id),
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    signed_by INTEGER NOT NULL REFERENCES users(id),
    note TEXT,
    signed_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (user_id, module_id, branch_id),
    CHECK (user_id <> signed_by)
  );
  CREATE TABLE train_certificates (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    module_id INTEGER NOT NULL REFERENCES train_modules(id),
    module_version INTEGER NOT NULL,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    attempt_id INTEGER NOT NULL REFERENCES train_attempts(id),
    code TEXT NOT NULL UNIQUE,
    issued_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (user_id, module_id, branch_id)
  );
  `,
  // 9: Mitgelieferte Fragen bekommen einen festen Schlüssel, damit neue Fragen auch in bestehende Datenbanken kommen,
  //    ohne vom Betreiber gelöschte oder geänderte Fragen wieder einzuspielen.
  `
  ALTER TABLE train_questions ADD COLUMN seed_key TEXT;
  UPDATE train_questions SET seed_key = (SELECT a.code || ':' || m.level || ':' || (train_questions.position - 1)
    FROM train_modules m JOIN train_areas a ON a.id = m.area_id WHERE m.id = train_questions.module_id) WHERE updated_by IS NULL;
  CREATE UNIQUE INDEX idx_tq_seed ON train_questions(seed_key) WHERE seed_key IS NOT NULL;
  `,
  // 10: Zählrhythmus je Artikel – Saucen und Marinaden nur noch in der Wocheninventur, nicht mehr täglich.
  `
  UPDATE items SET daily_count = 0 WHERE daily_count = 1 AND category IN ('Sauce','Marinade');
  `,
  // 11: Periodische Bestands-Kontrolllisten (keine Warenwirtschaft), persönliche Erinnerungen an Mitarbeiter.
  `
  CREATE TABLE control_lists (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    schedule TEXT NOT NULL CHECK (schedule IN ('daily','weekly','interval')),
    weekday INTEGER CHECK (weekday IS NULL OR weekday BETWEEN 1 AND 7),
    interval_days INTEGER CHECK (interval_days IS NULL OR interval_days BETWEEN 2 AND 60),
    start_date TEXT,
    due_times TEXT NOT NULL,                 -- HH:MM[,HH:MM] Ortszeit Berlin
    photo_required INTEGER NOT NULL DEFAULT 0,
    marinated INTEGER NOT NULL DEFAULT 0,    -- zusätzlich Kühltemperatur und Marinierzeit je Position
    role TEXT NOT NULL DEFAULT 'all' CHECK (role IN ('all','shift_lead')),
    active INTEGER NOT NULL DEFAULT 1,
    position INTEGER NOT NULL DEFAULT 0,
    UNIQUE (branch_id, code)
  );
  CREATE TABLE control_items (
    id INTEGER PRIMARY KEY,
    list_id INTEGER NOT NULL REFERENCES control_lists(id),
    name TEXT NOT NULL,
    unit TEXT NOT NULL,
    min_qty REAL CHECK (min_qty IS NULL OR min_qty >= 0),   -- NULL = Mindestwert offen
    position INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE control_runs (
    id INTEGER PRIMARY KEY,
    list_id INTEGER NOT NULL REFERENCES control_lists(id),
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    due_date TEXT NOT NULL,
    slot INTEGER NOT NULL DEFAULT 0,
    due_time TEXT NOT NULL,
    due_at TEXT NOT NULL,                    -- UTC
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','done','rework')),
    assigned_to INTEGER REFERENCES users(id),
    assignment_mode TEXT CHECK (assignment_mode IS NULL OR assignment_mode IN ('auto','manager')),
    completed_by INTEGER REFERENCES users(id),
    completed_at TEXT,
    on_time INTEGER,
    temperature REAL,
    media_id INTEGER REFERENCES media(id),
    note TEXT,
    reviewed_by INTEGER REFERENCES users(id),
    reviewed_at TEXT,
    review_note TEXT,
    UNIQUE (list_id, due_date, slot)
  );
  CREATE INDEX idx_ctl_runs ON control_runs(branch_id, due_date, status);
  CREATE TABLE control_run_lines (
    run_id INTEGER NOT NULL REFERENCES control_runs(id),
    item_id INTEGER NOT NULL REFERENCES control_items(id),
    qty REAL NOT NULL CHECK (qty >= 0),
    reorder INTEGER,                         -- 1 = unter Mindestwert, 0 = ok, NULL = Mindestwert offen
    marinated_at TEXT,
    use_by TEXT,
    PRIMARY KEY (run_id, item_id)
  );
  ALTER TABLE notifications ADD COLUMN user_id INTEGER REFERENCES users(id);
  ALTER TABLE notifications ADD COLUMN audience TEXT NOT NULL DEFAULT 'manager';
  `,
  // 12: Einheiten vom Betreiber bestätigt (27.11.): Marinade in Tüten, Panade (Mehl) in kg, Bacon/Sucuk in Packungen à 500 g.
  `
  UPDATE control_items SET unit = 'Tüten' WHERE unit = 'offen' AND name IN ('Milde Marinade','Pikante Marinade');
  UPDATE control_items SET name = 'Panda Panade (Mehl)' WHERE name = 'Panda Panade';
  UPDATE control_items SET unit = 'Packungen (500 g)' WHERE unit = 'offen' AND name IN ('Bacon','Sucuk');
  `,
  // 13: Temperatur-Alarm bei der Kontrolle des marinierten Fleisches (Höchstwert +4 °C für Geflügelfleischzubereitungen, DIN 10508).
  `
  ALTER TABLE control_runs ADD COLUMN temp_alarm INTEGER NOT NULL DEFAULT 0;
  `,
  // 14: Produktdaten je Artikel (Lieferant, zeitkritisch, Gebinde, Artikelnummer, dringende Schwelle, Zielbestand, Bildfeld),
  //     Bestandsalarme mit Bestätigung, einfache Nachbestellungen mit (Teil-)Lieferung – ohne Preise, ohne automatische Bestellung.
  `
  ALTER TABLE control_items ADD COLUMN supplier TEXT;
  ALTER TABLE control_items ADD COLUMN critical INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE control_items ADD COLUMN urgent_below REAL CHECK (urgent_below IS NULL OR urgent_below >= 0);
  ALTER TABLE control_items ADD COLUMN target_qty REAL CHECK (target_qty IS NULL OR target_qty >= 0);
  ALTER TABLE control_items ADD COLUMN article_no TEXT;
  ALTER TABLE control_items ADD COLUMN pack_info TEXT;
  ALTER TABLE control_items ADD COLUMN image_media_id INTEGER REFERENCES media(id);
  ALTER TABLE control_items ADD COLUMN storage_hint TEXT;
  CREATE TABLE stock_alerts (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    item_id INTEGER NOT NULL REFERENCES control_items(id),
    run_id INTEGER REFERENCES control_runs(id),
    level TEXT NOT NULL CHECK (level IN ('below','urgent','zero')),
    qty REAL NOT NULL,
    min_qty REAL,
    shortfall REAL,
    reported_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','acknowledged','resolved')),
    ack_by INTEGER REFERENCES users(id),
    ack_at TEXT,
    resolved_at TEXT
  );
  CREATE INDEX idx_alerts_open ON stock_alerts(branch_id, status);
  CREATE TABLE stock_orders (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    item_id INTEGER NOT NULL REFERENCES control_items(id),
    supplier TEXT,
    qty_ordered REAL NOT NULL CHECK (qty_ordered > 0),
    unit TEXT NOT NULL,
    ordered_on TEXT NOT NULL,
    expected_on TEXT,
    ordered_by INTEGER NOT NULL REFERENCES users(id),
    status TEXT NOT NULL DEFAULT 'ordered' CHECK (status IN ('ordered','partial','received','cancelled')),
    qty_received REAL NOT NULL DEFAULT 0,
    note TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE stock_order_receipts (
    id INTEGER PRIMARY KEY,
    order_id INTEGER NOT NULL REFERENCES stock_orders(id),
    qty REAL NOT NULL CHECK (qty > 0),
    stock_after REAL NOT NULL CHECK (stock_after >= 0),
    received_by INTEGER NOT NULL REFERENCES users(id),
    received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    note TEXT
  );
  `,
  // 15: Einarbeitungs-Freigabe und täglicher Hygiene-Check (Antworten werden nach Aufbewahrungsfrist gelöscht).
  `
  CREATE TABLE work_releases (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    released_by INTEGER NOT NULL REFERENCES users(id),
    released_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    prior_activity INTEGER NOT NULL DEFAULT 0,
    note TEXT,
    revoked_at TEXT,
    UNIQUE (user_id, branch_id),
    CHECK (user_id <> released_by)
  );
  CREATE TABLE hygiene_checks (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    work_date TEXT NOT NULL,
    shift TEXT NOT NULL CHECK (shift IN ('open','run','close')),
    answers TEXT,                              -- JSON Ja/Nein; nach Aufbewahrungsfrist NULL
    all_ok INTEGER NOT NULL,
    review_status TEXT NOT NULL DEFAULT 'none' CHECK (review_status IN ('none','pending','cleared','blocked')),
    reviewed_by INTEGER REFERENCES users(id),
    reviewed_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (branch_id, user_id, work_date, shift)
  );
  `,
  // 16: Reinigungsmittel-Stamm – fachliche Angaben nur aus Etikett/Sicherheitsdatenblatt, sichtbar erst nach Freigabe.
  `
  CREATE TABLE cleaning_products (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    manufacturer TEXT,
    product_url TEXT CHECK (product_url IS NULL OR product_url LIKE 'https://%'),
    article_no TEXT,
    application TEXT,
    dosage TEXT,
    contact_time TEXT,
    ppe TEXT,
    material_notes TEXT,
    sds_url TEXT CHECK (sds_url IS NULL OR sds_url LIKE 'https://%'),
    sop_code TEXT,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved')),
    approved_by INTEGER REFERENCES users(id),
    approved_at TEXT,
    CHECK (status <> 'approved' OR (dosage IS NOT NULL AND contact_time IS NOT NULL AND ppe IS NOT NULL AND application IS NOT NULL AND sds_url IS NOT NULL))
  );
  `,
  // 17: Fahrer & Fahrzeuge – persönliche Fahrzeugkontrolle je Schicht, Sperre bei Sicherheitsmangel, dokumentierte Führerscheinkontrolle (ohne Kopie/Nummer).
  `
  CREATE TABLE vehicles (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    label TEXT NOT NULL,
    plate TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    blocked INTEGER NOT NULL DEFAULT 0,
    blocked_reason TEXT,
    blocked_at TEXT,
    blocked_check_id INTEGER,
    unblocked_by INTEGER REFERENCES users(id),
    unblocked_at TEXT,
    unblock_note TEXT
  );
  CREATE TABLE driver_profiles (
    user_id INTEGER NOT NULL REFERENCES users(id),
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    active INTEGER NOT NULL DEFAULT 1,
    licence_class TEXT,
    licence_checked_on TEXT,
    licence_checked_by INTEGER REFERENCES users(id),
    licence_note TEXT,
    PRIMARY KEY (user_id, branch_id)
  );
  CREATE TABLE vehicle_checks (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    vehicle_id INTEGER NOT NULL REFERENCES vehicles(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    work_date TEXT NOT NULL,
    shift TEXT NOT NULL CHECK (shift IN ('early','late')),
    kind TEXT NOT NULL CHECK (kind IN ('start','end')),
    answers TEXT NOT NULL,
    fuel_level TEXT,
    fuel_media_id INTEGER REFERENCES media(id),
    interior_media_id INTEGER REFERENCES media(id),
    safety_defect INTEGER NOT NULL DEFAULT 0,
    note TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (vehicle_id, work_date, shift, kind)
  );
  CREATE INDEX idx_vehicle_checks_day ON vehicle_checks (branch_id, work_date);
  `,
  // 18: Strukturierte Allergenkennzeichnung der Marinaden-Rezeptur (14 Hauptallergene nach LMIV Anhang II)
  `
  ALTER TABLE marinade_versions ADD COLUMN allergen_codes TEXT;
  `,
  // 19: ForHuman-Operationskalender Reinigung – Farbzone der Utensilien, Verknüpfung mit freigegebenem Reinigungsmittel,
  //     Schlüssel für nachträglich ergänzte Standard-Vorlagen, Produktfoto der Reinigungsmittel
  `
  ALTER TABLE task_templates ADD COLUMN seed_key TEXT;
  ALTER TABLE task_templates ADD COLUMN zone TEXT;
  ALTER TABLE task_templates ADD COLUMN cleaning_product_id INTEGER REFERENCES cleaning_products(id);
  CREATE UNIQUE INDEX ux_task_templates_seed ON task_templates (branch_id, seed_key) WHERE seed_key IS NOT NULL;
  ALTER TABLE cleaning_products ADD COLUMN image_media_id INTEGER REFERENCES media(id);
  `,
  // 20: Tagesbericht (versioniert) und zentrales Störungsmanagement
  `
  CREATE TABLE daily_reports (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    work_date TEXT NOT NULL,
    version INTEGER NOT NULL,
    generated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    generated_by INTEGER REFERENCES users(id),   -- NULL = automatisch
    reason TEXT,
    data TEXT NOT NULL,
    UNIQUE (branch_id, work_date, version)
  );
  ALTER TABLE problems ADD COLUMN category TEXT;
  ALTER TABLE problems ADD COLUMN priority TEXT NOT NULL DEFAULT 'normal';
  ALTER TABLE problems ADD COLUMN assigned_to INTEGER REFERENCES users(id);
  ALTER TABLE problems ADD COLUMN due_at TEXT;
  ALTER TABLE problems ADD COLUMN verified_by INTEGER REFERENCES users(id);
  ALTER TABLE problems ADD COLUMN verified_at TEXT;
  CREATE TABLE problem_events (
    id INTEGER PRIMARY KEY,
    problem_id INTEGER NOT NULL REFERENCES problems(id),
    actor INTEGER REFERENCES users(id),
    action TEXT NOT NULL,
    note TEXT,
    target_user INTEGER REFERENCES users(id),   -- wessen Arbeit nachgearbeitet werden muss (für Nachschulung)
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX idx_problem_events ON problem_events (problem_id);
  CREATE TABLE retrainings (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    area_code TEXT,
    module_id INTEGER REFERENCES train_modules(id),
    reason TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('auto','manager')),
    safety INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'proposed' CHECK (status IN ('proposed','open','done','dismissed')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    created_by INTEGER REFERENCES users(id),
    reviewed_by INTEGER REFERENCES users(id),
    reviewed_at TEXT,
    review_note TEXT,
    done_at TEXT
  );
  `,
  // 21: Warenverlust mit manuell gepflegten Einkaufspreisen (je Filiale, mit Gültigkeit) und Ölpreis je Filiale
  `
  CREATE TABLE item_prices (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    item_id INTEGER NOT NULL REFERENCES items(id),
    price_cents INTEGER NOT NULL CHECK (price_cents >= 0),   -- je Einheit des Artikels
    valid_from TEXT NOT NULL,
    note TEXT,
    set_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX idx_item_prices ON item_prices (branch_id, item_id, valid_from);
  CREATE TABLE waste_entries (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    item_id INTEGER REFERENCES items(id),
    item_name TEXT NOT NULL,
    qty REAL NOT NULL CHECK (qty > 0),
    unit TEXT NOT NULL,
    reason TEXT NOT NULL CHECK (reason IN ('expired','spoiled','overproduction','dropped','quality','returned','cooling_failure','other')),
    media_id INTEGER REFERENCES media(id),
    note TEXT,
    price_cents INTEGER,                    -- Preis zum Zeitpunkt (NULL = unbekannt, nicht 0)
    value_cents INTEGER,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX idx_waste ON waste_entries (branch_id, created_at);
  CREATE TABLE oil_prices (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    price_cents_per_l INTEGER NOT NULL CHECK (price_cents_per_l >= 0),
    valid_from TEXT NOT NULL,
    note TEXT,
    set_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  `,
  // 22: Wartungsmanager (Geräte je Filiale, Defekte mit Sperre, Wartung/Reparatur mit Dienstleister und Kosten, Prüfpläne)
  //     und Vorher/Nachher-Pflichtfoto für Aufgaben (z. B. Fettfilter)
  `
  CREATE TABLE devices (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('fryer','cooling','freezer','hood','ventilation','oven','grill','dishwasher','ice','coffee','other')),
    manufacturer TEXT,
    model TEXT,
    serial TEXT,
    location TEXT,
    provider TEXT,
    fryer_id INTEGER REFERENCES fryers(id),
    active INTEGER NOT NULL DEFAULT 1,
    blocked INTEGER NOT NULL DEFAULT 0,
    blocked_reason TEXT,
    blocked_at TEXT,
    blocked_event_id INTEGER,
    next_service_on TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE maintenance_events (
    id INTEGER PRIMARY KEY,
    device_id INTEGER NOT NULL REFERENCES devices(id),
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    type TEXT NOT NULL CHECK (type IN ('defect','service','repair','inspection','unblock')),
    description TEXT NOT NULL,
    safety INTEGER NOT NULL DEFAULT 0,
    media_id INTEGER REFERENCES media(id),
    provider TEXT,
    cost_cents INTEGER CHECK (cost_cents IS NULL OR cost_cents >= 0),
    done_on TEXT,
    plan_id INTEGER,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX idx_maint_device ON maintenance_events (device_id, created_at);
  CREATE TABLE device_plans (
    id INTEGER PRIMARY KEY,
    device_id INTEGER NOT NULL REFERENCES devices(id),
    title TEXT NOT NULL,
    interval_months INTEGER NOT NULL CHECK (interval_months BETWEEN 1 AND 60),
    specialist INTEGER NOT NULL DEFAULT 0,
    source TEXT,
    last_done_on TEXT,
    active INTEGER NOT NULL DEFAULT 1
  );
  ALTER TABLE task_templates ADD COLUMN photo_pair INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE task_evidence ADD COLUMN kind TEXT;
  `,
  // 23: Interne Inspektion, Schädlings-Kontrollstellen, Warensperre (HACCP), Produktqualität
  `
  CREATE TABLE inspection_items (
    id INTEGER PRIMARY KEY,
    area TEXT NOT NULL CHECK (area IN ('hygiene','product','cleaning','service','organisation','vehicles')),
    text TEXT NOT NULL,
    critical INTEGER NOT NULL DEFAULT 0,
    position INTEGER NOT NULL DEFAULT 0,
    active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE inspections (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    inspector INTEGER NOT NULL REFERENCES users(id),
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','done')),
    followup_of INTEGER REFERENCES inspections(id),
    score REAL,
    critical_fails INTEGER,
    area_scores TEXT,
    started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    finished_at TEXT
  );
  CREATE TABLE inspection_answers (
    inspection_id INTEGER NOT NULL REFERENCES inspections(id),
    item_id INTEGER NOT NULL REFERENCES inspection_items(id),
    result TEXT NOT NULL CHECK (result IN ('ok','fail','na')),
    note TEXT,
    media_id INTEGER REFERENCES media(id),
    problem_id INTEGER REFERENCES problems(id),
    PRIMARY KEY (inspection_id, item_id)
  );
  ALTER TABLE problems ADD COLUMN inspection_id INTEGER REFERENCES inspections(id);
  CREATE TABLE pest_points (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    code TEXT NOT NULL,
    location TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('bait','trap','monitor','uv','other')),
    active INTEGER NOT NULL DEFAULT 1,
    UNIQUE (branch_id, code)
  );
  CREATE TABLE pest_point_checks (
    id INTEGER PRIMARY KEY,
    point_id INTEGER NOT NULL REFERENCES pest_points(id),
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    result TEXT NOT NULL CHECK (result IN ('ok','activity','damaged','missing')),
    media_id INTEGER REFERENCES media(id),
    note TEXT,
    problem_id INTEGER REFERENCES problems(id),
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE pest_actions (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    kind TEXT NOT NULL CHECK (kind IN ('measure','provider_visit')),
    description TEXT NOT NULL,
    provider TEXT,
    media_id INTEGER REFERENCES media(id),
    done_on TEXT NOT NULL,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE holds (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    item_id INTEGER REFERENCES items(id),
    item_name TEXT NOT NULL,
    qty REAL,
    unit TEXT,
    reason TEXT NOT NULL,
    source TEXT NOT NULL CHECK (source IN ('temperature','goods','inspection','quality','manual')),
    occurrence_id INTEGER REFERENCES task_occurrences(id),
    media_id INTEGER REFERENCES media(id),
    status TEXT NOT NULL DEFAULT 'blocked' CHECK (status IN ('blocked','released','disposed')),
    correction TEXT,
    decided_by INTEGER REFERENCES users(id),
    decided_at TEXT,
    waste_id INTEGER REFERENCES waste_entries(id),
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE TABLE product_standards (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,
    category TEXT NOT NULL CHECK (category IN ('chicken','fries','burger','wrap','sauce','drink','packaging','other')),
    image_media_id INTEGER REFERENCES media(id),
    portion TEXT,
    criteria TEXT,
    source TEXT,
    status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved')),
    approved_by INTEGER REFERENCES users(id),
    approved_at TEXT
  );
  CREATE TABLE quality_checks (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    standard_id INTEGER NOT NULL REFERENCES product_standards(id),
    result TEXT NOT NULL CHECK (result IN ('ok','deviation')),
    deviation TEXT,
    correction TEXT,
    media_id INTEGER REFERENCES media(id),
    problem_id INTEGER REFERENCES problems(id),
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  `,
  // 24: Zielgruppe je Schulungsbereich (all = Pflicht für alle, lead/admin/driver = nur diese Rolle)
  `ALTER TABLE train_areas ADD COLUMN audience TEXT NOT NULL DEFAULT 'all';`,
  // 25: Medienverwaltung (Foto/Video mit Titel, Quelle, Freigabe, Vorgänger), Pflicht-Checkliste je Aufgabe, gerätegenaue Anleitungen
  `ALTER TABLE media ADD COLUMN title TEXT;
   ALTER TABLE media ADD COLUMN source TEXT;
   ALTER TABLE media ADD COLUMN lib_status TEXT CHECK (lib_status IN ('draft','approved','rejected'));
   ALTER TABLE media ADD COLUMN reviewed_by INTEGER REFERENCES users(id);
   ALTER TABLE media ADD COLUMN reviewed_at TEXT;
   ALTER TABLE media ADD COLUMN review_note TEXT;
   ALTER TABLE media ADD COLUMN replaces_id INTEGER REFERENCES media(id);
   UPDATE media SET lib_status = 'draft' WHERE purpose = 'sop';
   ALTER TABLE task_occurrences ADD COLUMN checklist TEXT;
   ALTER TABLE fryers ADD COLUMN fryer_type TEXT CHECK (fryer_type IN ('pressure','open'));
   ALTER TABLE sops ADD COLUMN applies_to TEXT;`,
  // 26: Aufgabe ↔ Schulungslektion (Akademie-Stufe) direkt verknüpfen
  `ALTER TABLE task_templates ADD COLUMN train_module_id INTEGER REFERENCES train_modules(id);`,
  // 27: Material je Aufgabe (Tücher, Bürsten …) und Bezugsquelle der Reinigungsmittel (z. B. METRO)
  `CREATE TABLE materials (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL,                 -- JSON je Sprache, de Pflicht
    note TEXT NOT NULL DEFAULT '{}',    -- JSON je Sprache, kurzer Hinweis
    kind TEXT NOT NULL DEFAULT 'other' CHECK (kind IN ('cloth','brush','bucket','sponge','scraper','gloves','bottle','other')),
    color TEXT,
    zone TEXT,
    image_media_id INTEGER REFERENCES media(id),
    article_no TEXT,
    supplier TEXT,
    active INTEGER NOT NULL DEFAULT 1
  );
  CREATE TABLE template_materials (
    template_id INTEGER NOT NULL REFERENCES task_templates(id),
    material_id INTEGER NOT NULL REFERENCES materials(id),
    PRIMARY KEY (template_id, material_id)
  );
  ALTER TABLE cleaning_products ADD COLUMN supplier TEXT;`,
  // 28: Inhaltsfreigabe je Stufe, 100 % Lernpflicht vor der Prüfung, kumulative Abschlussprüfung mit Gesamtzertifikat
  `ALTER TABLE train_modules ADD COLUMN content_status TEXT NOT NULL DEFAULT 'draft' CHECK (content_status IN ('draft','approved'));
  ALTER TABLE train_modules ADD COLUMN content_approved_by INTEGER REFERENCES users(id);
  ALTER TABLE train_modules ADD COLUMN content_approved_at TEXT;
  CREATE TABLE train_learning (
    user_id INTEGER NOT NULL REFERENCES users(id),
    module_id INTEGER NOT NULL REFERENCES train_modules(id),
    module_version INTEGER NOT NULL,
    learned_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY (user_id, module_id)
  );
  CREATE TABLE train_final_attempts (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    lang TEXT NOT NULL DEFAULT 'de',
    plan TEXT NOT NULL,
    started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    submitted_at TEXT, answers TEXT, score INTEGER, total INTEGER, safety_ok INTEGER, passed INTEGER
  );
  CREATE TABLE train_final_certificates (
    id INTEGER PRIMARY KEY,
    user_id INTEGER NOT NULL REFERENCES users(id),
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    attempt_id INTEGER NOT NULL REFERENCES train_final_attempts(id),
    code TEXT NOT NULL UNIQUE,
    issued_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    UNIQUE (user_id, branch_id)
  );`,
  // 29: Lieferanten (Kontakt, Kundennummer) je Filiale; EAN und Reichweite je Artikel
  `CREATE TABLE suppliers (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    name TEXT NOT NULL,
    email TEXT, phone TEXT, customer_no TEXT, order_note TEXT,
    active INTEGER NOT NULL DEFAULT 1,
    UNIQUE (branch_id, name)
  );
  ALTER TABLE control_items ADD COLUMN ean TEXT;
  ALTER TABLE control_items ADD COLUMN cover_days INTEGER CHECK (cover_days IS NULL OR cover_days BETWEEN 1 AND 60);`,
  // 30: Lernfortschritt je einzelnem Lernschritt (statt pauschal „alles gelernt“), je Inhaltsversion
  `CREATE TABLE train_step_progress (
    user_id INTEGER NOT NULL REFERENCES users(id),
    module_id INTEGER NOT NULL REFERENCES train_modules(id),
    module_version INTEGER NOT NULL,
    step_index INTEGER NOT NULL,
    done_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY (user_id, module_id, module_version, step_index)
  );`,
  // 31: Self-service registration and one-time email verification.
  `CREATE TABLE staff_registrations (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    display_name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    lang TEXT NOT NULL CHECK (lang IN ('de','ar','en','tr')),
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    verify_hash TEXT UNIQUE,
    verify_expires TEXT,
    verified_at TEXT,
    reviewed_by INTEGER REFERENCES users(id),
    reviewed_at TEXT,
    employee_no TEXT UNIQUE COLLATE NOCASE,
    branch_id INTEGER REFERENCES branches(id),
    role TEXT,
    user_id INTEGER UNIQUE REFERENCES users(id),
    delivery_state TEXT CHECK (delivery_state IN ('sending','sent','failed')),
    delivery_version INTEGER NOT NULL DEFAULT 0,
    delivered_at TEXT
  );
  CREATE TABLE registration_rate (
    key TEXT PRIMARY KEY,
    window_start TEXT NOT NULL,
    count INTEGER NOT NULL
  );`,
  // 32: Persönliche externe METRO-Schulungszuweisungen, isoliert von §43 und internen Prüfungen.
  `CREATE TABLE metro_assignments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    assigned_by INTEGER NOT NULL REFERENCES users(id),
    assigned_on TEXT NOT NULL,
    due_on TEXT NOT NULL,
    renewal_months INTEGER NOT NULL CHECK(renewal_months BETWEEN 1 AND 36),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    cancelled_at TEXT,
    cancelled_by INTEGER REFERENCES users(id)
  );
  CREATE UNIQUE INDEX idx_metro_active ON metro_assignments(branch_id,user_id) WHERE cancelled_at IS NULL;`,
  // 33: Strict photo evidence, separate review and rework rounds.
  `CREATE TABLE photo_control_runs (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    occurrence_id INTEGER REFERENCES task_occurrences(id),
    pest_point_id INTEGER REFERENCES pest_points(id),
    work_date TEXT NOT NULL,
    owner_id INTEGER NOT NULL REFERENCES users(id),
    round INTEGER NOT NULL DEFAULT 1,
    slots TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'open' CHECK(status IN ('open','pending','rework','approved')),
    finding TEXT,
    submitted_at TEXT,
    reviewed_by INTEGER REFERENCES users(id),
    reviewed_at TEXT,
    review_note TEXT,
    CHECK((occurrence_id IS NULL) != (pest_point_id IS NULL))
  );
  CREATE UNIQUE INDEX photo_run_task ON photo_control_runs(occurrence_id) WHERE occurrence_id IS NOT NULL;
  CREATE UNIQUE INDEX photo_run_pest ON photo_control_runs(pest_point_id,work_date) WHERE pest_point_id IS NOT NULL;
  CREATE TABLE photo_control_evidence (
    run_id INTEGER NOT NULL REFERENCES photo_control_runs(id),
    round INTEGER NOT NULL,
    slot INTEGER NOT NULL,
    media_id INTEGER NOT NULL UNIQUE REFERENCES media(id),
    digest TEXT NOT NULL,
    quality TEXT NOT NULL,
    ai_result TEXT,
    ai_checked_at TEXT,
    PRIMARY KEY(run_id,round,slot)
  );
  CREATE INDEX photo_control_digest ON photo_control_evidence(digest);
  CREATE TABLE photo_control_reviews (
    id INTEGER PRIMARY KEY,
    run_id INTEGER NOT NULL REFERENCES photo_control_runs(id),
    round INTEGER NOT NULL,
    reviewer_id INTEGER NOT NULL REFERENCES users(id),
    decision TEXT NOT NULL,
    note TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );`,
  // Gesellschaften (Franchise-Trennung, Hauptauftrag #20 Abschnitt 2): Ebene über der Filiale.
  // Jede Filiale gehört genau einer Gesellschaft. Ein Konto darf nur in Filialen EINER Gesellschaft Rollen haben
  // (wer in zwei Gesellschaften arbeitet, bekommt zwei Konten – wie im POS). Der Betreiber (is_admin) steht darüber.
  `CREATE TABLE companies (
    id INTEGER PRIMARY KEY,
    name TEXT NOT NULL UNIQUE COLLATE NOCASE,
    kind TEXT NOT NULL DEFAULT 'own' CHECK (kind IN ('own','franchise')),
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  INSERT INTO companies (id, name) VALUES (1, 'Gesellschaft 1');
  ALTER TABLE branches ADD COLUMN company_id INTEGER NOT NULL DEFAULT 1 REFERENCES companies(id);
  CREATE TABLE company_admins (
    company_id INTEGER NOT NULL REFERENCES companies(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    created_by INTEGER REFERENCES users(id),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    PRIMARY KEY (company_id, user_id)
  );
  CREATE TRIGGER memberships_one_company BEFORE INSERT ON memberships
  WHEN EXISTS (SELECT 1 FROM memberships m JOIN branches b ON b.id = m.branch_id
               WHERE m.user_id = NEW.user_id AND b.company_id <> (SELECT company_id FROM branches WHERE id = NEW.branch_id))
    OR EXISTS (SELECT 1 FROM company_admins a WHERE a.user_id = NEW.user_id AND a.company_id <> (SELECT company_id FROM branches WHERE id = NEW.branch_id))
  BEGIN SELECT RAISE(ABORT, 'company_mismatch'); END;
  CREATE TRIGGER company_admins_one_company BEFORE INSERT ON company_admins
  WHEN EXISTS (SELECT 1 FROM memberships m JOIN branches b ON b.id = m.branch_id WHERE m.user_id = NEW.user_id AND b.company_id <> NEW.company_id)
    OR EXISTS (SELECT 1 FROM company_admins a WHERE a.user_id = NEW.user_id AND a.company_id <> NEW.company_id)
  BEGIN SELECT RAISE(ABORT, 'company_mismatch'); END;
  CREATE TRIGGER memberships_one_company_upd BEFORE UPDATE OF user_id, branch_id ON memberships
  WHEN EXISTS (SELECT 1 FROM memberships m JOIN branches b ON b.id = m.branch_id
               WHERE m.user_id = NEW.user_id AND m.rowid <> OLD.rowid AND b.company_id <> (SELECT company_id FROM branches WHERE id = NEW.branch_id))
    OR EXISTS (SELECT 1 FROM company_admins a WHERE a.user_id = NEW.user_id AND a.company_id <> (SELECT company_id FROM branches WHERE id = NEW.branch_id))
  BEGIN SELECT RAISE(ABORT, 'company_mismatch'); END;
  CREATE TRIGGER company_admins_one_company_upd BEFORE UPDATE OF user_id, company_id ON company_admins
  WHEN EXISTS (SELECT 1 FROM memberships m JOIN branches b ON b.id = m.branch_id WHERE m.user_id = NEW.user_id AND b.company_id <> NEW.company_id)
    OR EXISTS (SELECT 1 FROM company_admins a WHERE a.user_id = NEW.user_id AND a.rowid <> OLD.rowid AND a.company_id <> NEW.company_id)
  BEGIN SELECT RAISE(ABORT, 'company_mismatch'); END;
  CREATE TRIGGER branches_company_move BEFORE UPDATE OF company_id ON branches
  WHEN NEW.company_id <> OLD.company_id AND (
    EXISTS (SELECT 1 FROM memberships m JOIN memberships o ON o.user_id = m.user_id AND o.branch_id <> m.branch_id JOIN branches ob ON ob.id = o.branch_id WHERE m.branch_id = OLD.id AND ob.company_id <> NEW.company_id)
    OR EXISTS (SELECT 1 FROM memberships m JOIN company_admins a ON a.user_id = m.user_id WHERE m.branch_id = OLD.id AND a.company_id <> NEW.company_id))
  BEGIN SELECT RAISE(ABORT, 'company_mismatch'); END;`,
  // POS-Anbindung Schritt 1–3 (Hauptauftrag #20 Abschnitt 1): Verbindung je Gesellschaft, Filial- und Mitarbeiter-Zuordnung.
  // Bewusst KEINE Arbeitszeit-, Lohn- oder Kontaktfelder – das POS liefert sie nicht und die Academy speichert sie nicht.
  `CREATE TABLE pos_connections (
    company_id INTEGER PRIMARY KEY REFERENCES companies(id),
    base_url TEXT NOT NULL,
    key_enc TEXT,
    enabled INTEGER NOT NULL DEFAULT 0,
    role_map TEXT NOT NULL DEFAULT '{}',
    last_ok_at TEXT, last_error TEXT, last_sync_at TEXT,
    updated_by INTEGER REFERENCES users(id),
    updated_at TEXT NOT NULL
  );
  ALTER TABLE branches ADD COLUMN pos_store_id INTEGER;
  CREATE UNIQUE INDEX branches_pos_store ON branches(company_id, pos_store_id) WHERE pos_store_id IS NOT NULL;
  ALTER TABLE users ADD COLUMN pos_company_id INTEGER REFERENCES companies(id);
  ALTER TABLE users ADD COLUMN pos_staff_ref TEXT;
  ALTER TABLE users ADD COLUMN pos_deactivated_at TEXT;
  CREATE UNIQUE INDEX users_pos_ref ON users(pos_company_id, pos_staff_ref) WHERE pos_staff_ref IS NOT NULL;`,  // POS-Anbindung Schritt 4–7: Schichtplan (Soll, Lesekopie), Lagerbestand (Lesekopie), Zählvorschläge (Ausgang), Schulungsstand (Zeitpunkt).
  // Keine Ist-Arbeitszeiten, keine Pausen, keine Preise, keine Lieferanten – das POS liefert sie nicht und hier gibt es dafür keine Spalte.
  `CREATE TABLE pos_shifts (
    id INTEGER PRIMARY KEY,
    company_id INTEGER NOT NULL REFERENCES companies(id),
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    starts_at TEXT NOT NULL,
    ends_at TEXT NOT NULL,
    position TEXT,
    fetched_at TEXT NOT NULL
  );
  CREATE INDEX pos_shifts_branch ON pos_shifts(branch_id, starts_at);
  CREATE TABLE pos_stock (
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    pos_item_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    kind TEXT,
    unit TEXT NOT NULL,
    quantity INTEGER NOT NULL,
    counted INTEGER NOT NULL,
    stock_version INTEGER NOT NULL,
    min_quantity INTEGER,
    on_order INTEGER NOT NULL DEFAULT 0,
    reorder_quantity INTEGER NOT NULL DEFAULT 0,
    fetched_at TEXT NOT NULL,
    PRIMARY KEY (branch_id, pos_item_id)
  );
  CREATE TABLE pos_count_proposals (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    external_id TEXT NOT NULL UNIQUE,
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','sent','rejected')),
    pos_id INTEGER,
    error TEXT,
    created_by INTEGER NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL,
    sent_at TEXT
  );
  ALTER TABLE pos_connections ADD COLUMN last_training_at TEXT;`,
  // POS-Lesekopien gehören zur Gesellschaft, zur POS-Filiale und zur verknüpften Person. Ändert sich eines davon, verschwinden sie in derselben
  // Transaktion (Trigger – gilt für jeden Weg, auch künftige): Gesellschaftswechsel oder neue POS-Zuordnung der Filiale, abgeschaltete oder
  // umgezogene Verbindung, gesperrte oder entknüpfte Person. Zählvorschläge tragen die Gesellschaft und sind nur für sie sichtbar.
  `ALTER TABLE pos_count_proposals ADD COLUMN company_id INTEGER REFERENCES companies(id);
  UPDATE pos_count_proposals SET company_id = (SELECT company_id FROM branches WHERE id = pos_count_proposals.branch_id);
  CREATE TRIGGER pos_copies_branch AFTER UPDATE OF company_id, pos_store_id ON branches
  WHEN OLD.company_id IS NOT NEW.company_id OR OLD.pos_store_id IS NOT NEW.pos_store_id
  BEGIN DELETE FROM pos_shifts WHERE branch_id = OLD.id; DELETE FROM pos_stock WHERE branch_id = OLD.id; END;
  CREATE TRIGGER pos_copies_connection AFTER UPDATE OF enabled, base_url, key_enc ON pos_connections
  WHEN NEW.enabled = 0 OR OLD.base_url IS NOT NEW.base_url OR NEW.key_enc IS NULL
  BEGIN DELETE FROM pos_shifts WHERE company_id = OLD.company_id; DELETE FROM pos_stock WHERE branch_id IN (SELECT id FROM branches WHERE company_id = OLD.company_id); END;
  CREATE TRIGGER pos_copies_user AFTER UPDATE OF active, pos_staff_ref, pos_company_id ON users
  WHEN NEW.active = 0 OR NEW.pos_staff_ref IS NULL OR OLD.pos_company_id IS NOT NEW.pos_company_id OR OLD.pos_staff_ref IS NOT NEW.pos_staff_ref
  BEGIN DELETE FROM pos_shifts WHERE user_id = OLD.id; END;`,
  // ForHuman Zentrale: Kopplung je Gesellschaft (Einmal-Code nur als Fingerabdruck), benutzte Token-Nummern, eigenes Schlüsselpaar für KI-Aufrufe
  `CREATE TABLE control_couplings (
    company_id INTEGER PRIMARY KEY REFERENCES companies(id),
    control_org TEXT NOT NULL,
    control_company TEXT NOT NULL UNIQUE,
    paired_at TEXT NOT NULL
  );
  CREATE TABLE control_pairing_codes (
    company_id INTEGER PRIMARY KEY REFERENCES companies(id),
    code_hash TEXT NOT NULL UNIQUE,
    expires_at TEXT NOT NULL,
    created_by INTEGER NOT NULL REFERENCES users(id)
  );
  CREATE TABLE control_jti (jti TEXT PRIMARY KEY, at TEXT NOT NULL);
  CREATE TABLE control_identity (id INTEGER PRIMARY KEY CHECK (id = 1), public_key TEXT NOT NULL, private_key_enc TEXT NOT NULL);
  -- bezahlte oder unklare KI-Versuche je Foto
  ALTER TABLE photo_control_evidence ADD COLUMN ai_tries INTEGER NOT NULL DEFAULT 0;`,
  // Automatischer POS-Abgleich, Tagesinventur mit Artikeln des POS, Kontolöschung nach Frist
  `ALTER TABLE pos_connections ADD COLUMN auto_sync INTEGER NOT NULL DEFAULT 1;
  ALTER TABLE pos_connections ADD COLUMN auto_at TEXT;
  ALTER TABLE pos_connections ADD COLUMN auto_note TEXT;
  ALTER TABLE pos_connections ADD COLUMN training_hash TEXT;
  ALTER TABLE pos_connections ADD COLUMN daily_items TEXT NOT NULL DEFAULT '[]'; -- Artikelnummern des POS, die täglich gezählt werden
  CREATE TABLE daily_count_pos_lines (
    count_id INTEGER NOT NULL REFERENCES daily_counts(id),
    pos_item_id INTEGER NOT NULL,
    name TEXT NOT NULL,
    unit TEXT NOT NULL,
    counted INTEGER NOT NULL CHECK (counted >= 0),
    unusable INTEGER CHECK (unusable IS NULL OR unusable >= 0),
    stock_version INTEGER NOT NULL,
    counted_by INTEGER NOT NULL REFERENCES users(id),
    PRIMARY KEY (count_id, pos_item_id)
  );
  ALTER TABLE users ADD COLUMN deactivated_at TEXT;
  ALTER TABLE users ADD COLUMN deleted_at TEXT;
  -- Nachweise gelöschter Konten (Belehrungen, Hygieneschulung, Führerscheinprüfung): eigene Aufbewahrungsfrist, nur für den Betreiber sichtbar
  CREATE TABLE retained_records (
    user_id INTEGER PRIMARY KEY REFERENCES users(id),
    holder_name TEXT NOT NULL,
    locked_at TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  -- Dateien, die noch physisch gelöscht werden müssen
  CREATE TABLE file_deletions (
    storage_key TEXT PRIMARY KEY,
    media_id INTEGER REFERENCES media(id),
    tries INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    last_try_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  ALTER TABLE users ADD COLUMN pos_lock_exempt INTEGER NOT NULL DEFAULT 0; -- von der Zentrale trotz Fehlen im POS freigegeben
  ALTER TABLE pos_count_proposals ADD COLUMN tried_at TEXT;
  ALTER TABLE pos_connections ADD COLUMN daily_meat TEXT NOT NULL DEFAULT '{}'; -- Artikel des POS → Fleischartikel der Academy (für die Fleisch-Auswertung)
  ALTER TABLE daily_count_pos_lines ADD COLUMN meat_item_id INTEGER REFERENCES items(id);
  ALTER TABLE daily_count_pos_lines ADD COLUMN marinated INTEGER CHECK (marinated IS NULL OR marinated >= 0);
  ALTER TABLE problem_events ADD COLUMN assigned_user INTEGER REFERENCES users(id); -- neue verantwortliche Person (Name nie im Text)
  ALTER TABLE daily_counts ADD COLUMN kept_on_time INTEGER; -- war vor dem Neu-Öffnen schon pünktlich abgegeben
  ALTER TABLE daily_counts ADD COLUMN pos_result TEXT; -- Ausgang der Übergabe an die Kasse
  UPDATE users SET deactivated_at = COALESCE(pos_deactivated_at, strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE active = 0;
  CREATE TRIGGER users_deactivated AFTER UPDATE OF active ON users WHEN OLD.active IS NOT NEW.active
  BEGIN UPDATE users SET deactivated_at = CASE WHEN NEW.active = 0 THEN strftime('%Y-%m-%dT%H:%M:%fZ','now') END WHERE id = NEW.id; END;
  -- Ein gelöschtes Konto kommt nie zurück
  CREATE TRIGGER users_deleted_stays BEFORE UPDATE OF active ON users WHEN OLD.deleted_at IS NOT NULL AND NEW.active <> 0
  BEGIN SELECT RAISE(ABORT, 'account_deleted'); END;`,
  // Gesellschaftswechsel eines Kontos und Umstellungen der POS-Verbindung: in der Datenbank erkannt, gilt für jeden Weg (auch künftige)
  `ALTER TABLE users ADD COLUMN home_company_id INTEGER REFERENCES companies(id); -- letzte Gesellschaft des Kontos, bleibt auch ohne Rolle stehen
  UPDATE users SET home_company_id = COALESCE((SELECT b.company_id FROM memberships m JOIN branches b ON b.id = m.branch_id WHERE m.user_id = users.id LIMIT 1),
    (SELECT a.company_id FROM company_admins a WHERE a.user_id = users.id LIMIT 1), pos_company_id);
  -- Altbestand: Codes, die jemand aus einer anderen (oder nicht erkennbaren) Gesellschaft erzeugt hat, verfallen; ebenso Anmeldungen ohne Gesellschaft
  UPDATE invites SET used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE used_at IS NULL AND created_by NOT IN (SELECT id FROM users WHERE is_admin = 1)
    AND NOT EXISTS (SELECT 1 FROM users t JOIN users c ON c.home_company_id = t.home_company_id WHERE t.id = invites.user_id AND c.id = invites.created_by);
  DELETE FROM sessions WHERE user_id IN (SELECT id FROM users WHERE home_company_id IS NULL AND is_admin = 0);
  -- Kommt ein Konto in eine andere Gesellschaft, verfallen offene Einladungs-/Reset-Codes, Anmeldungen und das Passwort in derselben Transaktion:
  -- Die alte Leitung könnte es selbst gesetzt haben. Die neue Gesellschaft gibt einen neuen Code aus. Betreiberkonten bleiben angemeldet
  CREATE TRIGGER home_membership AFTER INSERT ON memberships
  WHEN (SELECT home_company_id FROM users WHERE id = NEW.user_id) IS NOT (SELECT company_id FROM branches WHERE id = NEW.branch_id)
  BEGIN
    UPDATE invites SET used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE user_id = NEW.user_id AND used_at IS NULL AND (SELECT home_company_id FROM users WHERE id = NEW.user_id) IS NOT NULL;
    DELETE FROM sessions WHERE user_id = NEW.user_id AND (SELECT home_company_id FROM users WHERE id = NEW.user_id) IS NOT NULL AND (SELECT is_admin FROM users WHERE id = NEW.user_id) = 0;
    UPDATE users SET password_hash = NULL WHERE id = NEW.user_id AND home_company_id IS NOT NULL AND is_admin = 0;
    UPDATE users SET home_company_id = (SELECT company_id FROM branches WHERE id = NEW.branch_id) WHERE id = NEW.user_id;
  END;
  CREATE TRIGGER home_company_admin AFTER INSERT ON company_admins
  WHEN (SELECT home_company_id FROM users WHERE id = NEW.user_id) IS NOT NEW.company_id
  BEGIN
    UPDATE invites SET used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE user_id = NEW.user_id AND used_at IS NULL AND (SELECT home_company_id FROM users WHERE id = NEW.user_id) IS NOT NULL;
    DELETE FROM sessions WHERE user_id = NEW.user_id AND (SELECT home_company_id FROM users WHERE id = NEW.user_id) IS NOT NULL AND (SELECT is_admin FROM users WHERE id = NEW.user_id) = 0;
    UPDATE users SET password_hash = NULL WHERE id = NEW.user_id AND home_company_id IS NOT NULL AND is_admin = 0;
    UPDATE users SET home_company_id = NEW.company_id WHERE id = NEW.user_id;
  END;
  CREATE TRIGGER home_branch_move AFTER UPDATE OF company_id ON branches WHEN OLD.company_id IS NOT NEW.company_id
  BEGIN
    UPDATE invites SET used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE used_at IS NULL AND user_id IN (SELECT user_id FROM memberships WHERE branch_id = NEW.id);
    DELETE FROM sessions WHERE user_id IN (SELECT m.user_id FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.branch_id = NEW.id AND u.is_admin = 0);
    UPDATE users SET password_hash = NULL WHERE is_admin = 0 AND id IN (SELECT user_id FROM memberships WHERE branch_id = NEW.id);
    UPDATE users SET home_company_id = NEW.company_id WHERE id IN (SELECT user_id FROM memberships WHERE branch_id = NEW.id);
  END;
  -- Zuordnungsstand zur Kasse: zählt bei jeder Umstellung hoch und kehrt nie zurück (auch nicht beim Zurückkoppeln)
  ALTER TABLE branches ADD COLUMN pos_rev INTEGER NOT NULL DEFAULT 0;
  ALTER TABLE pos_count_proposals ADD COLUMN pos_rev INTEGER NOT NULL DEFAULT 0;
  CREATE TRIGGER pos_rev_branch AFTER UPDATE OF company_id, pos_store_id ON branches
  WHEN OLD.company_id IS NOT NEW.company_id OR OLD.pos_store_id IS NOT NEW.pos_store_id
  BEGIN UPDATE branches SET pos_rev = pos_rev + 1 WHERE id = OLD.id; END;
  CREATE TRIGGER pos_rev_connection AFTER UPDATE OF base_url, key_enc ON pos_connections
  WHEN OLD.base_url IS NOT NEW.base_url OR OLD.key_enc IS NOT NEW.key_enc
  BEGIN
    UPDATE branches SET pos_rev = pos_rev + 1 WHERE company_id = OLD.company_id;
    DELETE FROM pos_shifts WHERE company_id = OLD.company_id; -- Lesekopien könnten von einer anderen Kasse stammen
    DELETE FROM pos_stock WHERE branch_id IN (SELECT id FROM branches WHERE company_id = OLD.company_id);
  END;
  CREATE TRIGGER pos_rev_connection_new AFTER INSERT ON pos_connections
  BEGIN UPDATE branches SET pos_rev = pos_rev + 1 WHERE company_id = NEW.company_id; END;`,
  // Altbestand: Wer vor Migration 40 die Gesellschaft verlassen oder gewechselt hat, könnte noch ein Passwort der alten Leitung haben.
  // Einmalig entwerten (Passwort, Anmeldungen, alle offenen Codes); der Betreiber gibt einen neuen Code aus. Konten, die ab jetzt neu angelegt
  // werden, sind nicht betroffen. Eigener Schritt statt Änderung an 40, damit er auch auf Datenbanken läuft, die 40 schon haben.
  `${FOREIGN_LOGIN};
  UPDATE invites SET used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE used_at IS NULL AND user_id IN (SELECT user_id FROM konten_41);
  DELETE FROM sessions WHERE user_id IN (SELECT user_id FROM konten_41);
  UPDATE users SET password_hash = NULL WHERE password_hash IS NOT NULL AND id IN (SELECT user_id FROM konten_41);
  DROP TABLE temp.spur_41; DROP TABLE temp.gewechselt_41; DROP TABLE temp.konten_41;`,
  // Zweite Runde zum Altbestand, als eigener Schritt: läuft auch auf Datenbanken, die 41 schon haben
  `${FOREIGN_LOGIN_GAPS};
  UPDATE invites SET used_at = strftime('%Y-%m-%dT%H:%M:%fZ','now') WHERE used_at IS NULL AND user_id IN (SELECT user_id FROM konten_42);
  DELETE FROM sessions WHERE user_id IN (SELECT user_id FROM konten_42);
  UPDATE users SET password_hash = NULL WHERE password_hash IS NOT NULL AND id IN (SELECT user_id FROM konten_42);
  DROP TABLE temp.firma_42; DROP TABLE temp.belegt_42; DROP TABLE temp.konten_42;`,
  // 43: Urlaubsanträge (Paket A1)
  `CREATE TABLE vacation_requests (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    from_date TEXT NOT NULL,
    to_date TEXT NOT NULL CHECK (to_date >= from_date),
    note TEXT,
    status TEXT NOT NULL DEFAULT 'requested' CHECK (status IN ('requested','approved','rejected','withdrawn','cancelled')),
    decision_note TEXT,
    decided_by INTEGER REFERENCES users(id),
    decided_at TEXT,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    CHECK (decided_by IS NULL OR decided_by <> user_id)
  );
  CREATE INDEX vacation_user ON vacation_requests(user_id, from_date);
  CREATE INDEX vacation_branch ON vacation_requests(branch_id, status, from_date);`,
  // 44: eigene Zeiterfassung und Schichtplanung für Filialen ohne Kasse (Paket A4)
  `CREATE TABLE academy_shifts (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    starts_at TEXT NOT NULL,
    ends_at TEXT NOT NULL CHECK (ends_at > starts_at),
    position TEXT,
    published INTEGER NOT NULL DEFAULT 0 CHECK (published IN (0,1)),
    updated_by INTEGER NOT NULL REFERENCES users(id),
    updated_at TEXT NOT NULL
  );
  CREATE INDEX academy_shifts_branch ON academy_shifts(branch_id, starts_at);
  CREATE INDEX academy_shifts_user ON academy_shifts(user_id, starts_at);
  CREATE TABLE time_entries (
    id INTEGER PRIMARY KEY,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    started_at TEXT NOT NULL,
    ended_at TEXT CHECK (ended_at IS NULL OR ended_at >= started_at),
    break_minutes INTEGER CHECK (break_minutes IS NULL OR break_minutes >= 0), -- von der Leitung eingetragen; sonst gelten die gestempelten Pausen
    source TEXT NOT NULL CHECK (source IN ('stamp','manual')),
    state TEXT NOT NULL CHECK (state IN ('open','closed','unclear','void')),
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
    CHECK (state <> 'closed' OR ended_at IS NOT NULL)
  );
  CREATE UNIQUE INDEX time_one_open ON time_entries(user_id) WHERE state = 'open';
  CREATE INDEX time_branch ON time_entries(branch_id, started_at);
  CREATE INDEX time_user ON time_entries(user_id, started_at);
  CREATE TABLE time_breaks (
    id INTEGER PRIMARY KEY,
    entry_id INTEGER NOT NULL REFERENCES time_entries(id),
    started_at TEXT NOT NULL,
    ended_at TEXT
  );
  CREATE UNIQUE INDEX time_one_break ON time_breaks(entry_id) WHERE ended_at IS NULL;
  CREATE INDEX time_breaks_entry ON time_breaks(entry_id);
  CREATE TABLE time_changes (
    id INTEGER PRIMARY KEY,
    entry_id INTEGER NOT NULL REFERENCES time_entries(id),
    changed_by INTEGER NOT NULL REFERENCES users(id),
    changed_by_name TEXT NOT NULL, -- Name zum Zeitpunkt der Änderung: bleibt auch nach der Löschung des Kontos zuordenbar
    reason TEXT NOT NULL,
    before TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX time_changes_entry ON time_changes(entry_id);
  -- Name gelöschter Konten, nur bei ihren Arbeitszeiten
  CREATE TABLE time_holders (user_id INTEGER PRIMARY KEY REFERENCES users(id), holder_name TEXT NOT NULL, kept_at TEXT NOT NULL);
  CREATE TRIGGER time_changes_fix BEFORE UPDATE ON time_changes BEGIN SELECT RAISE(ABORT, 'Änderungsverlauf ist unveränderlich'); END;
  CREATE TRIGGER time_changes_keep BEFORE DELETE ON time_changes BEGIN SELECT RAISE(ABORT, 'Änderungsverlauf ist unveränderlich'); END;
  CREATE TRIGGER time_entries_keep BEFORE DELETE ON time_entries BEGIN SELECT RAISE(ABORT, 'Arbeitszeiten sind unveränderlich gespeichert'); END;
  -- Übernimmt die Kasse den Dienstplan oder schließt die Filiale, werden kommende eigene Schichten wieder Entwurf: Endet das später, gilt nichts Altes ungeprüft
  CREATE TRIGGER academy_shifts_pos_new AFTER INSERT ON pos_connections WHEN NEW.enabled = 1 BEGIN
    UPDATE academy_shifts SET published = 0 WHERE published = 1 AND starts_at > strftime('%Y-%m-%dT%H:%M:%fZ','now') AND branch_id IN (SELECT id FROM branches WHERE company_id = NEW.company_id AND pos_store_id IS NOT NULL); END;
  CREATE TRIGGER academy_shifts_pos_on AFTER UPDATE OF enabled ON pos_connections WHEN NEW.enabled = 1 BEGIN
    UPDATE academy_shifts SET published = 0 WHERE published = 1 AND starts_at > strftime('%Y-%m-%dT%H:%M:%fZ','now') AND branch_id IN (SELECT id FROM branches WHERE company_id = NEW.company_id AND pos_store_id IS NOT NULL); END;
  CREATE TRIGGER academy_shifts_pos_store AFTER UPDATE OF pos_store_id ON branches WHEN NEW.pos_store_id IS NOT NULL AND EXISTS (SELECT 1 FROM pos_connections p WHERE p.company_id = NEW.company_id AND p.enabled = 1) BEGIN
    UPDATE academy_shifts SET published = 0 WHERE published = 1 AND starts_at > strftime('%Y-%m-%dT%H:%M:%fZ','now') AND branch_id = NEW.id; END;
  CREATE TRIGGER academy_shifts_closed AFTER UPDATE OF active ON branches WHEN NEW.active = 0 BEGIN
    UPDATE academy_shifts SET published = 0 WHERE published = 1 AND starts_at > strftime('%Y-%m-%dT%H:%M:%fZ','now') AND branch_id = NEW.id; END;`,
  // 45: Beschwerden (Paket A5)
  `ALTER TABLE users ADD COLUMN login_epoch INTEGER NOT NULL DEFAULT 0; -- zählt, wie oft jemand anderes einen Code für dieses Konto erzeugt hat
  CREATE TRIGGER login_epoch_invite AFTER INSERT ON invites WHEN NEW.created_by <> NEW.user_id
  BEGIN
    UPDATE users SET login_epoch = login_epoch + 1 WHERE id = NEW.user_id;
    DELETE FROM notifications WHERE kind = 'complaint' AND user_id = NEW.user_id; -- verriete sonst, dass es eine Beschwerde gibt
  END;
  CREATE TABLE complaints (
    id INTEGER PRIMARY KEY,
    ref TEXT NOT NULL UNIQUE, -- zufällige Kennung für Adresse und Schnittstelle: fortlaufende Nummern verrieten fremde Beschwerden
    author_epoch INTEGER NOT NULL,
    orphan_told INTEGER NOT NULL DEFAULT 0,
    branch_id INTEGER NOT NULL REFERENCES branches(id),
    user_id INTEGER NOT NULL REFERENCES users(id),
    category TEXT NOT NULL CHECK (category IN ('work','team','lead','pay','safety','other')),
    level TEXT NOT NULL CHECK (level IN ('branch','company','operator')), -- wer lesen darf
    status TEXT NOT NULL CHECK (status IN ('open','in_progress','closed')),
    seen_at TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX complaints_user ON complaints(user_id);
  CREATE INDEX complaints_branch ON complaints(branch_id, status);
  -- Leserkreis, beim Senden festgeschrieben
  CREATE TABLE complaint_readers (complaint_id INTEGER NOT NULL REFERENCES complaints(id), user_id INTEGER NOT NULL REFERENCES users(id), epoch INTEGER NOT NULL, PRIMARY KEY (complaint_id, user_id)) WITHOUT ROWID;
  CREATE INDEX complaint_readers_user ON complaint_readers(user_id);
  CREATE TABLE complaint_messages (
    id INTEGER PRIMARY KEY,
    complaint_id INTEGER NOT NULL REFERENCES complaints(id),
    author_id INTEGER NOT NULL REFERENCES users(id),
    kind TEXT NOT NULL CHECK (kind IN ('text','closed','raised')),
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
  );
  CREATE INDEX complaint_messages_thread ON complaint_messages(complaint_id);
  CREATE TRIGGER complaint_messages_fix BEFORE UPDATE ON complaint_messages BEGIN SELECT RAISE(ABORT, 'Nachrichten sind unveränderlich'); END;`,
];

/** upTo nur für Tests: Datenbank auf einem älteren Stand anlegen */
export function openDb(file = ':memory:', { upTo = MIGRATIONS.length } = {}) {
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 30000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;');
  db.exec('CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)');
  const row = db.prepare('SELECT version FROM schema_version').get();
  let version = row ? row.version : 0;
  if (!row) db.prepare('INSERT INTO schema_version (version) SELECT 0 WHERE NOT EXISTS (SELECT 1 FROM schema_version)').run();
  // SQLite verlangt für Umbauten an gefüllten Tabellen ausgeschaltete Fremdschlüssel (nur außerhalb einer Transaktion möglich).
  // Dafür wird jeder Schritt vor dem Festschreiben geprüft; bei einer verletzten Verknüpfung wird er zurückgenommen und der Start bricht ab.
  if (version < upTo) db.exec('PRAGMA foreign_keys = OFF');
  try {
    for (let i = version; i < upTo; i++) {
      tx(db, () => {
        if (db.prepare('SELECT version FROM schema_version').get().version > i) return; // ein zweiter Prozess war schneller
        db.exec(MIGRATIONS[i]);
        if (db.prepare('PRAGMA foreign_key_check').get()) throw new Error(`Migration ${i + 1}: Verknüpfung verletzt, nichts geändert`);
        db.prepare('UPDATE schema_version SET version = ?').run(i + 1);
      });
    }
  } catch (e) { db.close(); throw e; }
  db.exec('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000');
  return db;
}

export function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export function audit(db, { actor, branch, action, entity, id = null, payload = {} }) {
  db.prepare('INSERT INTO audit_log (actor_id, branch_id, action, entity, entity_id, payload) VALUES (?,?,?,?,?,?)')
    .run(actor ?? null, branch ?? null, action, entity, id, JSON.stringify(payload));
}
