const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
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
let _panelWidth = PANEL_OUTER_WIDTH;

function init(metadata) {}

function enable() {
    Main.keybindingManager.addHotKey(HOTKEY_ID, HOTKEY, togglePanel);
    _keyHandler = global.stage.connect("key-press-event", (stage, event) => {
        if (!_isOpen || !_panel) return Clutter.EVENT_PROPAGATE;
        if (event.get_key_symbol() === Clutter.KEY_Escape) {
            closePanel();
            return Clutter.EVENT_STOP;
        }
        return Clutter.EVENT_PROPAGATE;
    });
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
        let deskletPath = GLib.build_filenamev([GLib.get_user_data_dir(), "cinnamon", "desklets", DESKLET_UUID]);
        _panelController = panelModule.createPanel(closePanel, deskletPath);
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

function openPanel() {
    if (_isOpen) return;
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
        _panelController.onOpen();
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
