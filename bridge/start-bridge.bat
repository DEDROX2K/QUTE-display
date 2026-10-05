@echo off
cd /d "%~dp0"
python -m pip install --quiet -r requirements.txt
node server.js
pause
