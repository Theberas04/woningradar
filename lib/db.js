'use strict';
// Database voor WoningRadar. Eén bestand, geen externe afhankelijkheden (node:sqlite).

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const SCHEMA = `
CREATE TABLE IF NOT EXISTS woningen (
  id            INTEGER PRIMARY KEY,
  url           TEXT NOT NULL UNIQUE,
  straat        TEXT,
  huisnr        TEXT,
  postcode      TEXT,
  pc4           TEXT,
  plaats        TEXT,
  gemeente      TEXT,
  lat           REAL,
  lon           REAL,
  prijs         INTEGER,
  prijs_label   TEXT,
  market_label  TEXT,
  ml_prijs      INTEGER,
  m2            INTEGER,
  perceel       INTEGER,
  kamers        INTEGER,
  bouwjaar      INTEGER,
  energie       TEXT,
  object_type   TEXT,
  status        TEXT,
  makelaar      TEXT,
  office_id     INTEGER,
  img           TEXT,
  fotos         INTEGER,
  foto_ok       INTEGER,
  rijtijd       INTEGER,
  rijtijd_bron  TEXT,
  park          INTEGER NOT NULL DEFAULT 0,
  park_reden    TEXT,
  weg           INTEGER NOT NULL DEFAULT 0,
  gemist        INTEGER NOT NULL DEFAULT 0,
  eerst_gezien  TEXT,
  laatst_gezien TEXT,
  prijs_eerder  INTEGER,
  prijs_historie TEXT,
  updated_at    INTEGER
);
CREATE INDEX IF NOT EXISTS ix_w_prijs     ON woningen(prijs);
CREATE INDEX IF NOT EXISTS ix_w_pc4       ON woningen(pc4);
CREATE INDEX IF NOT EXISTS ix_w_plaats    ON woningen(plaats);
CREATE INDEX IF NOT EXISTS ix_w_rijtijd   ON woningen(rijtijd);
CREATE INDEX IF NOT EXISTS ix_w_eerst     ON woningen(eerst_gezien);
CREATE INDEX IF NOT EXISTS ix_w_weg       ON woningen(weg);

CREATE TABLE IF NOT EXISTS sessies (
  token   TEXT PRIMARY KEY,
  tot     INTEGER NOT NULL,
  wanneer TEXT
);

CREATE TABLE IF NOT EXISTS instellingen (
  sleutel TEXT PRIMARY KEY,
  waarde  TEXT
);

CREATE TABLE IF NOT EXISTS filters (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  naam        TEXT NOT NULL,
  json        TEXT NOT NULL,
  notificeren INTEGER NOT NULL DEFAULT 0,
  laatst_melding TEXT,
  wanneer     TEXT
);

CREATE TABLE IF NOT EXISTS favorieten (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  woning_id INTEGER NOT NULL UNIQUE,
  notitie   TEXT,
  wanneer   TEXT
);

CREATE TABLE IF NOT EXISTS runs (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  wanneer   TEXT,
  geduurd   INTEGER,
  postcodes INTEGER,
  gevonden  INTEGER,
  nieuw     INTEGER,
  verslag   TEXT
);

CREATE TABLE IF NOT EXISTS prijzen (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  woning_id INTEGER NOT NULL,
  prijs     INTEGER,
  wanneer   TEXT
);
CREATE INDEX IF NOT EXISTS ix_p_woning ON prijzen(woning_id);

-- Bod en traject per woning: wat je geboden hebt, wat er terugkwam, wanneer je ging kijken.
CREATE TABLE IF NOT EXISTS biedingen (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  woning_id INTEGER NOT NULL,
  soort     TEXT NOT NULL,          -- bod | tegenbod | reactie | bezichtiging | notitie
  bedrag    INTEGER,
  datum     TEXT,
  tekst     TEXT,
  wanneer   TEXT
);
CREATE INDEX IF NOT EXISTS ix_b_woning ON biedingen(woning_id);

-- Accounts. Zonder gebruikers werkt de app met het oude beheerderswachtwoord.
CREATE TABLE IF NOT EXISTS gebruikers (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  naam     TEXT NOT NULL UNIQUE,
  hash     TEXT NOT NULL,
  rol      TEXT NOT NULL DEFAULT 'kijker',   -- beheerder | kijker
  wanneer  TEXT,
  laatst   TEXT
);

-- Zelfgetekende zoekgebieden op de kaart (veelhoek, [[lat,lon], ...]).
CREATE TABLE IF NOT EXISTS gebieden (
  id      INTEGER PRIMARY KEY AUTOINCREMENT,
  naam    TEXT NOT NULL,
  punten  TEXT NOT NULL,
  wanneer TEXT
);

-- Web-push: abonnementen van browsers die meldingen willen ontvangen.
CREATE TABLE IF NOT EXISTS push_abonnementen (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  eindpunt       TEXT NOT NULL UNIQUE,
  p256dh         TEXT,
  auth           TEXT,
  gebruikers_id  INTEGER,
  wanneer        TEXT
);

-- Buurtgegevens per postcodegebied (OpenStreetMap), met bewaartermijn.
CREATE TABLE IF NOT EXISTS buurt_cache (
  pc4     TEXT PRIMARY KEY,
  json    TEXT,
  wanneer TEXT
);

-- Meldingen die de app zelf heeft opgemerkt (prijsdalingen, nieuwe woningen).
CREATE TABLE IF NOT EXISTS meldingen (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  soort     TEXT NOT NULL,     -- prijsdaling | nieuw | systeem
  woning_id INTEGER,
  tekst     TEXT,
  bedrag    INTEGER,
  wanneer   TEXT,
  gelezen   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS ix_m_wanneer ON meldingen(wanneer);

-- Per postcodegebied: wat de vorige ronde opleverde. Stuurt de gerichte verversing.
CREATE TABLE IF NOT EXISTS pc4_ronde (
  pc4        TEXT PRIMARY KEY,
  plaats     TEXT,
  plaats_slug TEXT,
  laatst     TEXT,
  gevonden   INTEGER NOT NULL DEFAULT 0,
  nieuw      INTEGER NOT NULL DEFAULT 0,
  wijziging  INTEGER NOT NULL DEFAULT 0,
  leeg       INTEGER NOT NULL DEFAULT 0,
  mislukt    INTEGER NOT NULL DEFAULT 0
);
`;

// Kolommen die later zijn toegevoegd, op een database die al bestaat.
const KOLOMMEN = [
  ['woningen', 'foto_ok', 'INTEGER'],
  ['woningen', 'gemist', 'INTEGER NOT NULL DEFAULT 0'],
  ['woningen', 'bron', "TEXT NOT NULL DEFAULT 'huispedia'"],
  ['woningen', 'foto_lokaal', 'INTEGER NOT NULL DEFAULT 0'],
  ['sessies', 'gebruiker_id', 'INTEGER'],
  ['favorieten', 'gebruiker_id', 'INTEGER'],
  ['meldingen', 'bedrag', 'INTEGER']
];

function migreer(db) {
  for (const [tabel, kolom, soort] of KOLOMMEN) {
    const bestaat = db.prepare(`PRAGMA table_info(${tabel})`).all().some((k) => k.name === kolom);
    if (!bestaat) db.exec(`ALTER TABLE ${tabel} ADD COLUMN ${kolom} ${soort}`);
  }
}

function open(dbPad) {
  if (dbPad !== ':memory:') fs.mkdirSync(path.dirname(dbPad), { recursive: true });
  const db = new DatabaseSync(dbPad);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SCHEMA);
  migreer(db);
  return db;
}

// ---- instellingen: sleutel/waarde -------------------------------------------

function instelling(db, sleutel, standaard = null) {
  const rij = db.prepare('SELECT waarde FROM instellingen WHERE sleutel = ?').get(sleutel);
  return rij ? rij.waarde : standaard;
}

function zetInstelling(db, sleutel, waarde) {
  db.prepare(
    'INSERT INTO instellingen (sleutel, waarde) VALUES (?, ?) ' +
    'ON CONFLICT(sleutel) DO UPDATE SET waarde = excluded.waarde'
  ).run(sleutel, waarde === null || waarde === undefined ? null : String(waarde));
}

function alleInstellingen(db) {
  const uit = {};
  for (const r of db.prepare('SELECT sleutel, waarde FROM instellingen').all()) uit[r.sleutel] = r.waarde;
  return uit;
}

module.exports = { open, instelling, zetInstelling, alleInstellingen, SCHEMA };
