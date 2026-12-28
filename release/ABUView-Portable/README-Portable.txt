ABUView Meter Manager v1.10.0 - Portable Windows Edition
=========================================================

No Node.js installation, npm install, or internet connection is required.

Requirements
------------
- Windows 10 or Windows 11 (64-bit)
- Default web browser (Edge, Chrome, Firefox, etc.)

How to Start
------------
1. Extract the entire ABUView-Portable.zip archive to any folder.
   (Paths with spaces or Arabic/Unicode characters are supported.)
2. Double-click Start-ABUView.bat inside the ABUView-Portable folder.
3. ABUView starts using the bundled Node.js runtime and opens automatically
   in your default browser at: http://localhost:3000

If ABUView is already running, Start-ABUView.bat opens the existing instance
instead of starting a duplicate server.

How to Stop
-----------
- Double-click Stop-ABUView.bat inside the ABUView-Portable folder.
- Only ABUView's own Node.js process and any child bridge workers it spawned
  are stopped. Unrelated Node.js applications are never touched.

Using a Different Port
----------------------
If port 3000 is already used by another program on your PC, open Command Prompt
in this folder and run:
    set PORT=3050
    Start-ABUView.bat

To stop that custom-port instance:
    set PORT=3050
    Stop-ABUView.bat

Notes
-----
- Configuration files are saved locally in the data\ folder.
- Passwords are never saved to disk (memory-only per session).
- Startup logs and runtime PID state are stored in the runtime\ folder.
- For TCP/IP / VPN meters, ensure Windows Firewall allows outbound connections
  to your meter's IP address and DLMS port (typically 4059).
- For Optical Sonda USB probes, connect the probe before scanning COM ports.
  The included bridge\ PowerShell scripts support Windows COM ports directly.

Folder Contents
---------------
- Start-ABUView.bat   Starts the app using the bundled Node.js runtime
- Stop-ABUView.bat    Stops only this ABUView instance cleanly
- server.mjs          Compiled production backend server
- dist\               Built production web frontend
- nodejs\             Bundled Node.js v22.14.0 (Windows x64) runtime
- node_modules\       Minimal production runtime dependencies (express)
- bridge\             Windows COM port PowerShell bridge scripts
- launcher\           Unicode-safe startup and shutdown helper scripts
- data\               Local configuration JSON files (no passwords)
- runtime\            PID tracking and startup/error logs
