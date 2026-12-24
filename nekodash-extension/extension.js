// NekoDash v1.1.0 — Copyright (c) 2026 Wandry Nunes (Wandry03) (https://github.com/Wandry03/NekoDash)
const Clutter = imports.gi.Clutter;
const Cinnamon = imports.gi.Cinnamon;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const ByteArray = imports.byteArray;
const Main = imports.ui.main;

const HOTKEY_ID = "nekodash-toggle";
const HOTKEY = "<Super><Shift>d";
const DESKLET_UUID = "nekodash-deskelet";
const PANEL_OUTER_WIDTH = 798;

let _panel = null;
let _panelController = null;
let _chromeAdded = false;
let _keyHandler = 0;
let _isOpen = false;
let _textFocusActive = false;
let _panelWidth = PANEL_OUTER_WIDTH;

let _cmdMonitor = null;
let _cmdMonitorSig = 0;
let _lastCmdId = "";
let _wakeProc = null;

function _configDir() {
    return GLib.build_filenamev([GLib.get_home_dir(), ".config", "nekodash-ai"]);
}

function _cacheDir() {
    return GLib.build_filenamev([GLib.get_home_dir(), ".cache", "nekodash-ai"]);
}

function _wakeEnabledPath() {
    return GLib.build_filenamev([_configDir(), "wake_enabled"]);
}

function _wakePidPath() {
    let xdg = GLib.getenv("XDG_RUNTIME_DIR");
    if (xdg) {
        return GLib.build_filenamev([xdg, "nekodash-ai", "wake_daemon.pid"]);
    }
    return GLib.build_filenamev([_cacheDir(), "wake_daemon.pid"]);
}

function _cmdFilePath() {
    return GLib.build_filenamev([_cacheDir(), "cmd.json"]);
}

function _deskletPath() {
    return GLib.build_filenamev([GLib.get_user_data_dir(), "cinnamon", "desklets", DESKLET_UUID]);
}

function _errorLogPath() {
    return GLib.build_filenamev([_cacheDir(), "errors.log"]);
}

function _logExtError(context, err) {
    global.logError("[nekodash] " + context + ": " + err);
    try {
        GLib.mkdir_with_parents(_cacheDir(), 0o700);
        let f = Gio.File.new_for_path(_errorLogPath());
        let out = f.append_to(Gio.FileCreateFlags.NONE, null);
        let ts = new Date().toISOString().replace("T", " ").slice(0, 19);
        let line = "[" + ts + "] [EXTENSION] " + context + " | " + String(err) + "\n";
        out.write_all(ByteArray.fromString(line), null);
        out.close(null);
    } catch (e) {}
}

function _isWakeEnabled() {
    try {
        let path = _wakeEnabledPath();
        if (!GLib.file_test(path, GLib.FileTest.EXISTS)) return false;
        let [ok, bytes] = GLib.file_get_contents(path);
        return ok && ByteArray.toString(bytes).trim() === "1";
    } catch (e) {
        return false;
    }
}

function _startWakeDaemon() {
    if (_wakeProc) return;
    let baseDir = _deskletPath();
    let daemonPath = GLib.build_filenamev([baseDir, "ai-worker", "wake_daemon.py"]);
    if (!GLib.file_test(daemonPath, GLib.FileTest.EXISTS)) return;
    let venvPy = GLib.build_filenamev([baseDir, "ai-worker", ".venv", "bin", "python"]);
    let pyBin = GLib.file_test(venvPy, GLib.FileTest.IS_EXECUTABLE) ? venvPy : "python3";

    try {
        let proc = Gio.Subprocess.new(
            [pyBin, daemonPath],
            Gio.SubprocessFlags.STDERR_SILENCE | Gio.SubprocessFlags.STDOUT_SILENCE
        );
        _wakeProc = proc;
        proc.wait_async(null, (p, result) => {
            try { p.wait_finish(result); } catch (e) {}
            if (_wakeProc === p) _wakeProc = null;
        });
    } catch (e) {
        _logExtError("Falha ao iniciar wake_daemon", e);
        _wakeProc = null;
    }
}

function _stopWakeDaemon() {
    if (_wakeProc) {
        try { _wakeProc.send_signal(15); } catch (e) {}
        _wakeProc = null;
    }
    try {
        let pidPath = _wakePidPath();
        if (GLib.file_test(pidPath, GLib.FileTest.EXISTS)) {
            let [ok, bytes] = GLib.file_get_contents(pidPath);
            if (ok) {
                let pid = parseInt(ByteArray.toString(bytes).trim(), 10);
                if (pid > 1) {
                    Gio.Subprocess.new(["kill", "-TERM", String(pid)], Gio.SubprocessFlags.STDERR_SILENCE);
                }
            }
        }
    } catch (e) {}
}

function _setWakeEnabled(enabled) {
    let val = enabled ? "1\n" : "0\n";
    try {
        GLib.mkdir_with_parents(_configDir(), 0o700);
        GLib.file_set_contents(_wakeEnabledPath(), val);
    } catch (e) {
        _logExtError("Erro ao salvar wake_enabled", e);
    }
    if (enabled) _startWakeDaemon();
    else _stopWakeDaemon();
    return !!enabled;
}

function _seedLastCmdId() {
    try {
        let path = _cmdFilePath();
        if (!GLib.file_test(path, GLib.FileTest.EXISTS)) return;
        let [ok, bytes] = GLib.file_get_contents(path);
        if (!ok || !bytes) return;
        let parsed = JSON.parse(ByteArray.toString(bytes).trim());
        if (parsed) {
            _lastCmdId = String(parsed.id || parsed.ts || "");
        }
    } catch (e) {}
}

function _handleCmdFile() {
    try {
        let path = _cmdFilePath();
        if (!GLib.file_test(path, GLib.FileTest.EXISTS)) return;
        let [ok, bytes] = GLib.file_get_contents(path);
        if (!ok || !bytes) return;
        let parsed = JSON.parse(ByteArray.toString(bytes).trim());
        if (!parsed || !parsed.action) return;
        // Deduplica por UUID único (100% imune a saltos de relógio NTP após reiniciar o PC!)
        let cmdId = String(parsed.id || parsed.ts || "");
        if (!cmdId || cmdId === _lastCmdId) return;
        _lastCmdId = cmdId;

        if (parsed.action === "wake") {
            openPanel("Chrono");
        } else if (parsed.action === "sleep" || parsed.action === "close") {
            closePanel();
        }
    } catch (e) {}
}

function _startCmdMonitor() {
    if (_cmdMonitor) return;
    try {
        let dirPath = _cacheDir();
        GLib.mkdir_with_parents(dirPath, 0o700);
        let dir = Gio.File.new_for_path(dirPath);
        _cmdMonitor = dir.monitor_directory(Gio.FileMonitorFlags.NONE, null);
        _cmdMonitorSig = _cmdMonitor.connect("changed", (monitor, file, otherFile, eventType) => {
            let name = file ? file.get_basename() : "";
            let otherName = otherFile ? otherFile.get_basename() : "";
            if (name !== "cmd.json" && otherName !== "cmd.json") return;
            if (eventType === Gio.FileMonitorEvent.CHANGED ||
                eventType === Gio.FileMonitorEvent.CREATED ||
                eventType === Gio.FileMonitorEvent.CHANGES_DONE_HINT ||
                eventType === Gio.FileMonitorEvent.MOVED_IN ||
                eventType === Gio.FileMonitorEvent.RENAMED) {
                _handleCmdFile();
            }
        });
    } catch (e) {
        _logExtError("Erro no monitor de comandos", e);
    }
}

function _stopCmdMonitor() {
    if (_cmdMonitor) {
        try {
            if (_cmdMonitorSig) _cmdMonitor.disconnect(_cmdMonitorSig);
            _cmdMonitor.cancel();
        } catch (e) {}
    }
    _cmdMonitor = null;
    _cmdMonitorSig = 0;
}

function _setStageTextFocus(active) {
    if (_textFocusActive === !!active) return;
    _textFocusActive = !!active;
    try {
        global.set_stage_input_mode(
            _textFocusActive ? Cinnamon.StageInputMode.FOCUSED : Cinnamon.StageInputMode.NORMAL
        );
    } catch (e) {}
}

function init(metadata) {}

function enable() {
    _seedLastCmdId();
    Main.keybindingManager.addHotKey(HOTKEY_ID, HOTKEY, () => togglePanel());
    _keyHandler = global.stage.connect("key-press-event", (stage, event) => {
        if (!_isOpen || !_panel) return Clutter.EVENT_PROPAGATE;
        let sym = event.get_key_symbol();
        if (sym === Clutter.KEY_Escape) {
            closePanel();
            return Clutter.EVENT_STOP;
        }
        if (_panelController && _panelController.handleKeyPress && _panelController.handleKeyPress(sym)) {
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });
    _startCmdMonitor();
    if (_isWakeEnabled()) {
        // Pequeno atraso no login para garantir PipeWire pronto antes do wake_daemon
        GLib.timeout_add(GLib.PRIORITY_DEFAULT, 1200, () => {
            if (_isWakeEnabled()) _startWakeDaemon();
            return GLib.SOURCE_REMOVE;
        });
    }
}

function togglePanel() {
    if (_isOpen) closePanel();
    else openPanel();
}

function _loadDeskletModule() {
    let deskletsDir = GLib.build_filenamev([
        GLib.get_user_data_dir(),
        "cinnamon",
        "desklets"
    ]);
    if (imports.searchPath.indexOf(deskletsDir) === -1) {
        imports.searchPath.unshift(deskletsDir);
    }
    return imports[DESKLET_UUID].desklet;
}

function _ensurePanel() {
    if (_panel && _panelController) return true;
    try {
        let panelModule = _loadDeskletModule();
        let deskletPath = _deskletPath();
        _panelController = panelModule.createPanel(closePanel, deskletPath);
        if (_panelController._setFocusCallback) {
            _panelController._setFocusCallback(_setStageTextFocus);
        }
        if (_panelController._setWakeApi) {
            _panelController._setWakeApi({
                isEnabled: _isWakeEnabled,
                setEnabled: _setWakeEnabled
            });
        }
        _panel = _panelController._root;
        _panelWidth = panelModule.PANEL_OUTER_WIDTH || PANEL_OUTER_WIDTH;
        _panel.reactive = false;
        _panel.can_focus = true;
        _panel.hide();
        Main.layoutManager.addChrome(_panel, {
            affectsInputRegion: true,
            affectsStruts: false,
            visibleInFullscreen: true
        });
        _chromeAdded = true;
        return true;
    } catch (e) {
        global.logError("[nekodash] Erro ao criar painel: " + e);
        _panel = null;
        _panelController = null;
        _chromeAdded = false;
        return false;
    }
}

function _positionPanel() {
    let monitor = Main.layoutManager.primaryMonitor;
    if (!monitor || !_panel) return;
    let x = Math.round(monitor.x + (monitor.width - _panelWidth) / 2);
    let y = Math.round(monitor.y + Math.max(24, monitor.height * 0.08));
    _panel.set_position(x, y);
}

function openPanel(targetPage) {
    if (_isOpen) {
        if (targetPage && _panelController && _panelController.openPage) {
            _panelController.openPage(targetPage);
        }
        return;
    }
    if (!_ensurePanel()) return;

    _isOpen = true;
    _panel.remove_all_transitions();
    _positionPanel();
    _panel.opacity = 0;
    _panel.translation_y = -12;
    _panel.reactive = true;
    _panel.show();

    try {
        let parent = _panel.get_parent();
        if (parent) parent.set_child_above_sibling(_panel, null);
    } catch (e) {}

    if (_panelController && _panelController.onOpen) {
        _panelController.onOpen(targetPage || null);
    }

    _panel.ease({
        opacity: 255,
        translation_y: 0,
        duration: 190,
        mode: Clutter.AnimationMode.EASE_OUT_CUBIC
    });
    global.stage.set_key_focus(_panel);
}

function closePanel() {
    if (!_isOpen || !_panel) return;
    _isOpen = false;
    _setStageTextFocus(false);
    _panel.remove_all_transitions();
    _panel.reactive = false;

    if (_panelController && _panelController.onClose) {
        _panelController.onClose();
    }

    let panelRef = _panel;
    panelRef.ease({
        opacity: 0,
        translation_y: -10,
        duration: 140,
        mode: Clutter.AnimationMode.EASE_IN_CUBIC,
        onComplete: () => {
            if (!_isOpen && panelRef === _panel) {
                panelRef.hide();
            }
        }
    });
}

function disable() {
    _isOpen = false;
    _setStageTextFocus(false);
    _stopCmdMonitor();
    _stopWakeDaemon();
    Main.keybindingManager.removeHotKey(HOTKEY_ID);
    if (_keyHandler) {
        global.stage.disconnect(_keyHandler);
        _keyHandler = 0;
    }
    if (_panelController) {
        try { _panelController.on_desklet_removed(); } catch (e) {}
    }
    if (_panel) {
        try { _panel.remove_all_transitions(); } catch (e) {}
        if (_chromeAdded) {
            try { Main.layoutManager.removeChrome(_panel); } catch (e) {}
        }
        try { _panel.destroy(); } catch (e) {}
    }
    _panel = null;
    _panelController = null;
    _chromeAdded = false;
}
