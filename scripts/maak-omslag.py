#!/usr/bin/env python3
"""Maakt het omslagbeeld (social card) van docs/omslag.html.

De pagina verwijst naar de schermafbeelding en het logo, dus serveer de projectmap:

    python3 -m http.server 8138 --directory . &
    python3 scripts/maak-omslag.py http://127.0.0.1:8138/docs/omslag.html docs/img/omslag.png
"""
import os
import subprocess
import sys
import time

sys.path.insert(0, '/home/hermes/tools')
from browser import start  # noqa: E402

BREEDTE, HOOGTE = 1600, 840

url = sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8138/docs/omslag.html'
uit = sys.argv[2] if len(sys.argv) > 2 else 'docs/img/omslag.png'

b, poort, profiel, proc = start(breedte=BREEDTE, hoogte=HOOGTE)
try:
    b.call('Emulation.setDeviceMetricsOverride', width=BREEDTE, height=HOOGTE,
           deviceScaleFactor=1, mobile=False)
    b.call('Page.navigate', url=url)
    time.sleep(3.5)
    klaar = b.js("document.readyState === 'complete' && [...document.images].every(i => i.complete)")
    if not klaar:
        time.sleep(2.5)
    os.makedirs(os.path.dirname(os.path.abspath(uit)), exist_ok=True)
    b.schermafbeelding(uit)
    print(f'{uit} geschreven ({os.path.getsize(uit) // 1024} kB)')
finally:
    try:
        proc.terminate()
    except Exception:
        pass
    subprocess.run(['rm', '-rf', profiel], check=False)
