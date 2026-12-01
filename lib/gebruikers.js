'use strict';
// Meerdere gebruikers naast elkaar. Zonder gebruikers in de tabel blijft het oude
// beheerderswachtwoord werken; zodra er één account is, geldt de rolverdeling.
//
//   beheerder  mag alles: instellingen, verversen, gebruikers, andermans gegevens opruimen
//   kijker     mag zoeken, favorieten en biedingen bijhouden, en de kaart gebruiken

const beheer = require('./beheer');

const ROLLEN = ['beheerder', 'kijker'];

function schoonNaam(naam) {
  return String(naam || '').trim().replace(/\s+/g, ' ').slice(0, 40);
}

function lijst(db) {
  return db.prepare(
    `SELECT u.id, u.naam, u.rol, u.wanneer, u.laatst,
            (SELECT COUNT(*) FROM favorieten f WHERE f.gebruiker_id = u.id) AS favorieten
       FROM gebruikers u ORDER BY u.rol, u.naam`
  ).all();
}

function heeftGebruikers(db) {
  return db.prepare('SELECT COUNT(*) AS n FROM gebruikers').get().n > 0;
}

function zoekOpNaam(db, naam) {
  return db.prepare('SELECT * FROM gebruikers WHERE lower(naam) = lower(?)').get(schoonNaam(naam)) || null;
}

function voegToe(db, { naam, wachtwoord, rol = 'kijker' }) {
  const schoon = schoonNaam(naam);
  if (schoon.length < 2) throw new Error('Kies een naam van minimaal 2 tekens.');
  if (!beheer.sterkGenoeg(wachtwoord)) throw new Error('Kies een wachtwoord van minimaal 8 tekens.');
  if (!ROLLEN.includes(rol)) throw new Error('Onbekende rol.');
  if (zoekOpNaam(db, schoon)) throw new Error('Die naam bestaat al.');
  db.prepare('INSERT INTO gebruikers (naam, hash, rol, wanneer) VALUES (?,?,?,?)')
    .run(schoon, beheer.hashWachtwoord(wachtwoord), rol, new Date().toISOString());
  return { ok: true };
}

function wijzig(db, id, { wachtwoord, rol, naam }) {
  const rij = db.prepare('SELECT * FROM gebruikers WHERE id = ?').get(Number(id));
  if (!rij) throw new Error('Die gebruiker bestaat niet.');
  if (rol !== undefined && !ROLLEN.includes(rol)) throw new Error('Onbekende rol.');
  if (naam !== undefined) {
    const schoon = schoonNaam(naam);
    if (schoon.length < 2) throw new Error('Kies een naam van minimaal 2 tekens.');
    const ander = zoekOpNaam(db, schoon);
    if (ander && ander.id !== rij.id) throw new Error('Die naam bestaat al.');
    db.prepare('UPDATE gebruikers SET naam = ? WHERE id = ?').run(schoon, rij.id);
  }
  if (wachtwoord) {
    if (!beheer.sterkGenoeg(wachtwoord)) throw new Error('Kies een wachtwoord van minimaal 8 tekens.');
    db.prepare('UPDATE gebruikers SET hash = ? WHERE id = ?')
      .run(beheer.hashWachtwoord(wachtwoord), rij.id);
    db.prepare('DELETE FROM sessies WHERE gebruiker_id = ?').run(rij.id);
  }
  if (rol !== undefined) db.prepare('UPDATE gebruikers SET rol = ? WHERE id = ?').run(rol, rij.id);
  return { ok: true };
}

function verwijder(db, id) {
  const rij = db.prepare('SELECT id, rol FROM gebruikers WHERE id = ?').get(Number(id));
  if (!rij) return { ok: true };
  const beheerders = db.prepare("SELECT COUNT(*) AS n FROM gebruikers WHERE rol = 'beheerder'").get().n;
  if (rij.rol === 'beheerder' && beheerders <= 1) {
    throw new Error('Er moet minstens één beheerder blijven bestaan.');
  }
  db.prepare('DELETE FROM gebruikers WHERE id = ?').run(rij.id);
  db.prepare('DELETE FROM sessies WHERE gebruiker_id = ?').run(rij.id);
  return { ok: true };
}

function inloggen(db, naam, wachtwoord) {
  const rij = zoekOpNaam(db, naam);
  if (!rij) return null;
  if (!beheer.controleer(String(wachtwoord || ''), rij.hash)) return null;
  db.prepare('UPDATE gebruikers SET laatst = ? WHERE id = ?').run(new Date().toISOString(), rij.id);
  return { id: rij.id, naam: rij.naam, rol: rij.rol };
}

module.exports = { ROLLEN, lijst, heeftGebruikers, zoekOpNaam, voegToe, wijzig, verwijder, inloggen };
