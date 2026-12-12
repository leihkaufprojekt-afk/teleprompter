#!/bin/bash
# Doppelklick startet den Teleprompter im Browser.
# Aufnahmen landen automatisch im Ordner TELEPROMPTER/Aufnahmen.
cd "$(dirname "$0")"
python3 server.py --open
