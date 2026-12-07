@echo off
rem Starts the AI Companion server and opens it in the browser. Keep this window open while you use the app.
cd /d "%~dp0..\.."
where node >nul 2>nul || (echo Node.js is not installed. Get it from https://nodejs.org & pause & exit /b 1)
if not exist ".env" (
  echo No .env file yet. Copying .env.example to .env - open it and add your OPENAI_API_KEY.
  copy ".env.example" ".env" >nul
)
start "" http://localhost:8787
node server\server.js
echo.
echo The server stopped. Press any key to close this window.
pause >nul
