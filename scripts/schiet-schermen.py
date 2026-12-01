#!/usr/bin/env python3
"""Maakt de schermafbeeldingen voor docs/img/ van een draaiende WoningRadar.

    python3 scripts/schiet-schermen.py http://127.0.0.1:8137

Zet de app eerst klaar met data (de radar haalt die zelf op). Er wordt niets
nagebewerkt: wat je ziet is wat de app toont.
"""
import json
import os
import sys
import time
import urllib.request

sys.path.insert(0, '/home/hermes/tools')
from browser import start  # noqa: E402

BASE = (sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8137').rstrip('/')
DOEL = os.path.join(os.path.dirname(os.path.dirname(os.path.abspath(__file__))), 'docs', 'img')
WACHTWOORD = os.environ.get('DEMO_WACHTWOORD', 'demonstratiewachtwoord')
os.makedirs(DOEL, exist_ok=True)


def post(pad, lichaam, koekje=None):
    koppen = {'content-type': 'application/json'}
    if koekje:
        koppen['cookie'] = koekje
    vraag = urllib.request.Request(BASE + pad, data=json.dumps(lichaam).encode(),
                                   headers=koppen, method='POST')
    try:
        with urllib.request.urlopen(vraag, timeout=20) as r:
            return r.status, dict(r.headers), r.read().decode()
    except urllib.error.HTTPError as e:
        return e.code, dict(e.headers), e.read().decode()


def zet_beheerder():
    """Zet een wachtwoord en geef het sessiekoekje terug (buiten de browser om)."""
    code, koppen, _ = post('/api/beheer/wachtwoord', {'nieuw': WACHTWOORD})
    if code != 200:
        code, koppen, _ = post('/api/beheer/inloggen', {'wachtwoord': WACHTWOORD})
    if code != 200:
        raise SystemExit(f'beheerder instellen lukte niet ({code})')
    return koppen.get('set-cookie', '').split(';')[0]


def meet(b, naam):
    uit = b.js("""(() => {
      const doc = document.documentElement;
      const kaarten = document.querySelectorAll('.woning').length;
      const beelden = Array.from(document.images);
      return JSON.stringify({
        breedte: doc.clientWidth,
        overloop: doc.scrollWidth - doc.clientWidth,
        kaarten: kaarten,
        legeBeelden: beelden.filter(i => !i.naturalWidth).length,
        titel: document.title
      });
    })()""")
    print(f'   {naam}: {uit}')
    return json.loads(uit)


def schiet(b, naam):
    pad = os.path.join(DOEL, naam)
    b.schermafbeelding(pad)
    print(f'   -> {naam} ({os.path.getsize(pad) // 1024} kB)')


def fotofilter(b):
    """Zet 'alleen woningen met foto' aan, zodat de plaatjes geen lege vakken tonen."""
    b.js("(() => { const c = document.querySelector('[data-filter=\"alleen_met_foto\"]'); if (c) c.checked = true; return true; })()")
    b.js("document.getElementById('knop-toepassen').click()")
    wacht_op(b, "document.querySelectorAll('.woning').length > 0", 30)
    time.sleep(3)


def wacht_op(b, uitdrukking, seconden=25):
    for _ in range(int(seconden * 4)):
        if b.js(uitdrukking):
            return True
        time.sleep(0.25)
    return False


b, poort, profiel, proc = start(breedte=1440, hoogte=900)
try:
    b.call('Page.navigate', url=BASE + '/')
    if not wacht_op(b, "document.querySelectorAll('.woning').length > 0", 40):
        raise SystemExit('de woningenlijst kwam niet in beeld')
    fotofilter(b)   # anders tonen de plaatjes lege vakken waar de bron geen foto meer heeft
    print('bureaublad 1440x900')
    meet(b, 'woningen')
    schiet(b, 'woningen.png')

    b.js("document.getElementById('knop-meer-filters').click()")
    time.sleep(1.2)
    meet(b, 'filters')
    schiet(b, 'filters.png')
    b.js("document.getElementById('knop-meer-filters').click()")
    time.sleep(0.6)

    # Vergelijken: drie woningen aanvinken en naast elkaar zetten.
    b.js('''(() => {
      const v = [...document.querySelectorAll('.vergelijk-hulp input')].slice(0, 3);
      v.forEach((c) => { c.checked = true; c.dispatchEvent(new Event('change', { bubbles: true })); });
      return true;
    })()''')
    time.sleep(1)
    b.js("document.querySelector('#vergelijk-balk .knop').click()")
    time.sleep(2.5)
    meet(b, 'vergelijk')
    schiet(b, 'vergelijk.png')
    b.js("document.getElementById('modal-sluit').click()")
    time.sleep(0.8)

    b.js("document.querySelector('.woning .voet a:nth-of-type(2)').click()")
    if wacht_op(b, "document.getElementById('modal').className.indexOf('aan') >= 0", 15):
        time.sleep(2.2)
        meet(b, 'detail')
        schiet(b, 'detail.png')
    b.js("document.getElementById('modal').className = 'modal'")
    time.sleep(0.8)

    b.js("[...document.querySelectorAll('nav.tabs button')].find(x => x.dataset.tab === 'kaart').click()")
    time.sleep(9)
    print('kaart')
    meet(b, 'kaart')
    schiet(b, 'kaart.png')

    b.js("document.getElementById('knop-warmte').click()")
    time.sleep(4)
    print('kaart met warmtebeeld')
    meet(b, 'kaart-warmte')
    schiet(b, 'kaart-warmte.png')

    # Beheer: inloggen buiten de browser om en het koekje in de browser zetten.
    koekje = zet_beheerder()
    naam, waarde = koekje.split('=', 1)
    b.call('Network.setCookie', name=naam, value=waarde, domain='127.0.0.1', path='/')
    b.call('Page.navigate', url=BASE + '/')
    wacht_op(b, "document.querySelectorAll('.woning').length > 0", 40)
    fotofilter(b)
    b.js("[...document.querySelectorAll('nav.tabs button')].find(x => x.dataset.tab === 'beheer').click()")
    time.sleep(3)
    print('beheer')
    meet(b, 'beheer')
    schiet(b, 'beheer.png')

    # Telefoonbreedte
    print('telefoon 390x844')
    b.call('Emulation.setDeviceMetricsOverride', width=390, height=844, deviceScaleFactor=2, mobile=True)
    b.call('Page.navigate', url=BASE + '/')
    wacht_op(b, "document.querySelectorAll('.woning').length > 0", 40)
    fotofilter(b)
    meet(b, 'woningen-telefoon')
    schiet(b, 'woningen-telefoon.png')

    b.js("[...document.querySelectorAll('nav.tabs button')].find(x => x.dataset.tab === 'kaart').click()")
    time.sleep(9)
    meet(b, 'kaart-telefoon')
    schiet(b, 'kaart-telefoon.png')
finally:
    try:
        proc.terminate()
    except Exception:
        pass
print('klaar')
