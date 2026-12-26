// NekoDash v1.1.0 — Copyright (c) 2026 Wandry Nunes (Wandry03) (https://github.com/Wandry03/NekoDash)
const Desklet = imports.ui.desklet;
const St = imports.gi.St;
const Clutter = imports.gi.Clutter;
const GLib = imports.gi.GLib;
const Gio = imports.gi.Gio;
const Gdk = imports.gi.Gdk;
const GdkPixbuf = imports.gi.GdkPixbuf;
const Pango = imports.gi.Pango;
const Cairo = imports.cairo;
const ByteArray = imports.byteArray;

var SHELL_INNER_W = 760;
var SHELL_PAD = 18;
var PANEL_OUTER_WIDTH = SHELL_INNER_W + SHELL_PAD * 2 + 2;

const REFRESH_MS = 2500;
const WEATHER_REFRESH_MS = 30 * 60 * 1000;
const WEATHER_RETRY_MS = 30 * 1000;
const WEATHER_CONFIG = {
    city: "São Paulo, SP",
    latitude: -23.5505,
    longitude: -46.6333,
    timezone: "America/Sao_Paulo"
};
const DISK_REFRESH_MS = 5 * 60 * 1000;
const MEDIA_REFRESH_MS = 4000;
const WAVE_FRAME_MS = 80;
const WAVE_PHASE_STEP = 0.25;
const NET_HISTORY_MAX = 24;
const BODY_HEIGHT = 408;
const GAP = 12;

const THEME = {
    shellBg: "rgba(12, 12, 13, 0.98)",
    shellBorder: "rgba(255, 255, 255, 0.06)",
    cardBg: "#181819",
    pillBg: "#2c2c30",
    controlBg: "#343438",
    accent: "#d8d8dc",
    textPrimary: "#e8e8ec",
    textSecondary: "#9a9aa0",
    textMuted: "#54545a",
    divider: "#2a2a2e",
    track: "#36363c",
    onAccent: "#141416",
    rgb: {
        cardBg: [0.094, 0.094, 0.098],
        scallopBg: [0.04, 0.04, 0.045],
        pillBg: [0.173, 0.173, 0.188],
        accent: [0.847, 0.847, 0.863],
        textPrimary: [0.910, 0.910, 0.925],
        textSecondary: [0.604, 0.604, 0.627],
        track: [0.212, 0.212, 0.235],
        onAccent: [0.078, 0.078, 0.086],
        blush: [0.86, 0.68, 0.72]
    }
};

const PAGES = ["Dashboard", "Mídia", "Desempenho", "Chrono"];
const AI_ANIM_FRAME_MS = 60;
const AI_MAX_MESSAGES = 30;
const AI_SPRITE_NAMES = [
    "idle", "blink", "idle_fidget", "listening", "thinking",
    "talk_half", "talk_open", "working_1", "working_2",
    "happy", "proud", "curious", "surprised", "alert"
];
const MEDIA_SEP = "@@MI@@";
const MEDIA_EMPTY = { title: "", artist: "", album: "", status: "", position: 0, duration: 0, artUrl: "", player: "" };

const DATA_CACHE = {
    weather: null, weatherAt: 0, weatherAttemptAt: 0, weatherVersion: 0, weatherLoading: false,
    disk: null, diskAt: 0, diskLoading: false,
    media: Object.assign({}, MEDIA_EMPTY), mediaAt: 0, mediaLoading: false,
    coverUrl: "", coverLocalPath: "", coverSmall: null, coverLarge: null,
    scallopSurfSmall: null, scallopSurfLarge: null,
    avatarPixbuf: undefined,
    netHistoryRx: [], netHistoryTx: [],
    activePanel: null
};

// ─────────────────────────────────────────────────────────────────────────────
// Helpers de sistema e formatação
// ─────────────────────────────────────────────────────────────────────────────

function readText(path) {
    try {
        let [ok, bytes] = GLib.file_get_contents(path);
        return ok ? ByteArray.toString(bytes) : "";
    } catch (e) {
        return "";
    }
}

function runAsync(argv, callback) {
    try {
        let process = Gio.Subprocess.new(argv, Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
        process.communicate_utf8_async(null, null, (proc, result) => {
            let output = "";
            try {
                let [ok, stdout] = proc.communicate_utf8_finish(result);
                if (ok && stdout) output = stdout.trim();
            } catch (e) {}
            callback(output);
        });
    } catch (e) {
        callback("");
    }
}

function cpuSnapshot() {
    let line = readText("/proc/stat").split("\n")[0] || "";
    let fields = line.trim().split(/\s+/).slice(1).map(Number);
    if (fields.length < 4) return { total: 0, idle: 0 };
    return { total: fields.reduce((sum, n) => sum + (n || 0), 0), idle: (fields[3] || 0) + (fields[4] || 0) };
}

function cpuPercent(previous) {
    let current = cpuSnapshot();
    if (!previous || current.total <= previous.total) return { value: 0, next: current };
    let all = current.total - previous.total;
    return { value: Math.max(0, Math.min(100, Math.round(100 * (all - (current.idle - previous.idle)) / all))), next: current };
}

function memoryStats() {
    let text = readText("/proc/meminfo");
    let total = Number((text.match(/^MemTotal:\s+(\d+)/m) || [0, 0])[1]);
    let available = Number((text.match(/^MemAvailable:\s+(\d+)/m) || [0, 0])[1]);
    let used = Math.max(0, total - available);
    return { percent: total ? Math.round(100 * used / total) : 0, used: used, total: total };
}

function parseDiskStats(output) {
    let lines = (output || "").split("\n");
    if (lines.length < 2) return { percent: 0, used: "—", total: "—", valid: false };
    let parts = lines[1].trim().split(/\s+/);
    let total = Number(parts[1]) || 0;
    let used = Number(parts[2]) || 0;
    let pct = Number((parts[4] || "0").replace("%", "")) || 0;
    return { percent: pct, used: formatBytes(used * 1024), total: formatBytes(total * 1024), valid: total > 0 };
}

function playerCommand(command) {
    try {
        let process = Gio.Subprocess.new(["playerctl", command], Gio.SubprocessFlags.STDERR_SILENCE);
        process.wait_async(null, (proc, result) => { try { proc.wait_finish(result); } catch (e) {} });
    } catch (e) {}
}

function networkSnapshot() {
    let lines = readText("/proc/net/dev").split("\n").slice(2);
    let rx = 0, tx = 0;
    for (let i = 0; i < lines.length; i++) {
        let parts = lines[i].trim().split(/\s+/);
        let iface = (parts[0] || "").replace(":", "");
        if (iface && iface !== "lo") {
            rx += Number(parts[1]) || 0;
            tx += Number(parts[9]) || 0;
        }
    }
    return { rx: rx, tx: tx };
}

function formatBytes(bytes) {
    if (!bytes || bytes < 0) return "0 B";
    let units = ["B", "KB", "MB", "GB", "TB"], i = 0;
    while (bytes >= 1024 && i < units.length - 1) { bytes /= 1024; i++; }
    return bytes.toFixed(i > 1 ? 1 : 0) + " " + units[i];
}

function formatTime(seconds) {
    seconds = Math.max(0, Math.floor(seconds || 0));
    return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

function capitalize(str) {
    return str ? str.charAt(0).toUpperCase() + str.slice(1) : "";
}

function desktopSessionName() {
    let desk = GLib.getenv("XDG_CURRENT_DESKTOP") || "Cinnamon";
    return desk.replace(/^X-/i, "").split(":")[0].trim() || "Cinnamon";
}

function uptimeText() {
    let seconds = Number((readText("/proc/uptime").split(" ")[0])) || 0;
    let days = Math.floor(seconds / 86400);
    let hours = Math.floor((seconds % 86400) / 3600);
    let minutes = Math.floor((seconds % 3600) / 60);
    return days > 0
        ? "ligado há " + days + "d " + hours + "h " + minutes + "min"
        : "ligado há " + hours + "h " + minutes + "min";
}

function loadAvgText() {
    let part = readText("/proc/loadavg").trim().split(/\s+/)[0];
    return part ? "Carga " + part : "Ativo";
}

function kernelVersion() {
    let rel = readText("/proc/sys/kernel/osrelease").trim();
    return rel ? rel.split("-")[0] : "Linux";
}

function scaleCoverPixbuf(path, size) {
    let pb = GdkPixbuf.Pixbuf.new_from_file(path);
    let pw = pb.get_width();
    let ph = pb.get_height();
    if (!pw || !ph) return null;
    if (pw === size && ph === size) return pb;
    let scale = Math.max(size / pw, size / ph);
    let sw = Math.max(size, Math.round(pw * scale));
    let sh = Math.max(size, Math.round(ph * scale));
    let scaled = pb.scale_simple(sw, sh, GdkPixbuf.InterpType.BILINEAR);
    let ox = Math.max(0, Math.floor((sw - size) / 2));
    let oy = Math.max(0, Math.floor((sh - size) / 2));
    return scaled.new_subpixbuf(ox, oy, Math.min(size, sw - ox), Math.min(size, sh - oy));
}

function loadAvatarPixbuf() {
    if (DATA_CACHE.avatarPixbuf !== undefined) return DATA_CACHE.avatarPixbuf;
    let home = GLib.get_home_dir();
    let user = GLib.get_user_name();
    let candidates = [
        GLib.build_filenamev([home, ".face"]),
        GLib.build_filenamev([home, ".face.icon"]),
        "/var/lib/AccountsService/icons/" + user
    ];
    for (let i = 0; i < candidates.length; i++) {
        let p = candidates[i];
        if (GLib.file_test(p, GLib.FileTest.EXISTS)) {
            try {
                DATA_CACHE.avatarPixbuf = scaleCoverPixbuf(p, 76);
                return DATA_CACHE.avatarPixbuf;
            } catch (e) {}
        }
    }
    DATA_CACHE.avatarPixbuf = null;
    return null;
}

function weatherDescription(code) {
    if (code === 0) return "Céu limpo";
    if (code === 1) return "Quase limpo";
    if (code === 2) return "Parc. nublado";
    if (code === 3) return "Nublado";
    if (code === 45 || code === 48) return "Neblina";
    if (code >= 51 && code <= 67) return "Chuva";
    if (code >= 71 && code <= 77) return "Neve";
    if (code >= 80 && code <= 82) return "Pancadas";
    if (code >= 95) return "Trovoadas";
    return "Variável";
}

function weatherKind(code, isDay) {
    if (code === 0) return isDay ? "sun" : "moon";
    if (code === 1 || code === 2) return isDay ? "partly" : "cloud";
    if (code === 3) return "cloud";
    if (code === 45 || code === 48) return "fog";
    if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) return "rain";
    if (code >= 71 && code <= 77) return "snow";
    if (code >= 95) return "storm";
    return "cloud";
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers de UI (zero set_style no hover para não travar o St)
// ─────────────────────────────────────────────────────────────────────────────

function label(text, size, color, weight, opts) {
    opts = opts || {};
    let actor = new St.Label({ text: String(text) });
    let style = "font-size: " + (size || 12) + "px; color: " + (color || THEME.textPrimary) + ";";
    if (weight) style += " font-weight: " + weight + ";";
    if (opts.align) style += " text-align: " + opts.align + ";";
    if (opts.width) style += " width: " + opts.width + "px;";
    actor.set_style(style);
    if (opts.ellipsize && actor.clutter_text) {
        actor.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        actor.clutter_text.set_line_wrap(false);
    }
    return actor;
}

function box(vertical, style) {
    let actor = new St.BoxLayout({ vertical: !!vertical });
    if (style) actor.set_style(style);
    return actor;
}

function exactCard(outerW, outerH, pad, radius, bg, extra) {
    let innerW = Math.max(0, outerW - pad * 2);
    let innerH = Math.max(0, outerH - pad * 2);
    return box(true,
        "width: " + innerW + "px; height: " + innerH + "px;" +
        " padding: " + pad + "px;" +
        " border-radius: " + (radius !== undefined ? radius : 22) + "px;" +
        " background-color: " + (bg || THEME.cardBg) + ";" +
        (extra || "")
    );
}

function drawingArea(width, height, drawFn) {
    let area = new St.DrawingArea({ width: width, height: height });
    area.set_size(width, height);
    area.connect("repaint", (actor) => {
        let cr = actor.get_context();
        try {
            let [w, h] = actor.get_surface_size();
            drawFn(cr, w, h);
        } catch (e) {}
        cr.$dispose();
    });
    return area;
}

function attachHoverOpacity(actor, normalOpacity, hoverOpacity) {
    actor._baseOpacity = normalOpacity;
    actor.opacity = normalOpacity;
    actor.connect("enter-event", () => {
        actor.opacity = hoverOpacity;
        return Clutter.EVENT_PROPAGATE;
    });
    actor.connect("leave-event", () => {
        actor.opacity = actor._baseOpacity;
        return Clutter.EVENT_PROPAGATE;
    });
}

function iconButton(outerW, outerH, radius, bg, drawIconFn, callback, baseOpacity) {
    let btn = new St.Button({ reactive: true, can_focus: false });
    btn.set_style("width: " + outerW + "px; height: " + outerH + "px; border-radius: " + radius + "px; background-color: " + bg + "; padding: 0; border: 0;");
    let area = drawingArea(outerW, outerH, drawIconFn);
    btn.set_child(area);
    attachHoverOpacity(btn, baseOpacity !== undefined ? baseOpacity : 225, 255);
    btn.connect("clicked", callback);
    return { button: btn, area: area };
}

// ─────────────────────────────────────────────────────────────────────────────
// Gráficos vetoriais leves em Cairo
// ─────────────────────────────────────────────────────────────────────────────

function setColor(cr, rgb, alpha) {
    cr.setSourceRGBA(rgb[0], rgb[1], rgb[2], alpha !== undefined ? alpha : 1.0);
}

function roundedRect(cr, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    cr.newSubPath();
    cr.arc(x + w - r, y + r, r, -Math.PI / 2, 0);
    cr.arc(x + w - r, y + h - r, r, 0, Math.PI / 2);
    cr.arc(x + r, y + h - r, r, Math.PI / 2, Math.PI);
    cr.arc(x + r, y + r, r, Math.PI, 3 * Math.PI / 2);
    cr.closePath();
}

function traceScallop(cr, cx, cy, baseR, amp, lobes) {
    let steps = 72;
    cr.newPath();
    for (let i = 0; i <= steps; i++) {
        let a = (i / steps) * Math.PI * 2;
        let r = baseR + amp * Math.cos(lobes * a);
        let x = cx + Math.cos(a) * r;
        let y = cy + Math.sin(a) * r;
        if (i === 0) cr.moveTo(x, y);
        else cr.lineTo(x, y);
    }
    cr.closePath();
}

function drawCloudPath(cr, cx, cy, s) {
    cr.newPath();
    cr.moveTo(cx - 18 * s, cy + 14 * s);
    cr.lineTo(cx + 19 * s, cy + 14 * s);
    cr.curveTo(cx + 31 * s, cy + 14 * s, cx + 32 * s, cy - 3 * s, cx + 20 * s, cy - 5 * s);
    cr.curveTo(cx + 20 * s, cy - 19 * s, cx + 1 * s, cy - 24 * s, cx - 6 * s, cy - 12 * s);
    cr.curveTo(cx - 15 * s, cy - 16 * s, cx - 24 * s, cy - 9 * s, cx - 22 * s, cy - 1 * s);
    cr.curveTo(cx - 31 * s, cy + 1 * s, cx - 30 * s, cy + 14 * s, cx - 18 * s, cy + 14 * s);
    cr.closePath();
}

function drawTabIcon(cr, w, h, name, active) {
    setColor(cr, active ? THEME.rgb.textPrimary : THEME.rgb.textSecondary, 1);
    cr.setLineWidth(1.6);
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setLineJoin(Cairo.LineJoin.ROUND);
    let cx = w / 2, cy = h / 2;

    if (name === "Dashboard") {
        roundedRect(cr, cx - 6.5, cy - 6.5, 5.2, 5.2, 1.3); cr.fill();
        roundedRect(cr, cx + 1.3, cy - 6.5, 5.2, 7.6, 1.3); cr.fill();
        roundedRect(cr, cx - 6.5, cy + 1.0, 5.2, 5.5, 1.3); cr.fill();
        roundedRect(cr, cx + 1.3, cy + 3.2, 5.2, 3.3, 1.1); cr.fill();
    } else if (name === "Mídia") {
        cr.newPath();
        cr.moveTo(cx - 7, cy - 4.5); cr.lineTo(cx + 1, cy - 4.5);
        cr.moveTo(cx - 7, cy - 0.5); cr.lineTo(cx + 1, cy - 0.5);
        cr.moveTo(cx - 7, cy + 3.5); cr.lineTo(cx - 1.5, cy + 3.5);
        cr.moveTo(cx + 3.8, cy + 3.5); cr.lineTo(cx + 3.8, cy - 5); cr.lineTo(cx + 7.2, cy - 3.6);
        cr.stroke();
        cr.newPath();
        cr.arc(cx + 2.0, cy + 3.8, 2.0, 0, Math.PI * 2);
        cr.fill();
    } else if (name === "Desempenho") {
        cr.newPath();
        cr.arc(cx, cy + 2.5, 6.8, Math.PI * 0.92, Math.PI * 2.08);
        cr.stroke();
        cr.newPath();
        cr.moveTo(cx, cy + 2.5);
        cr.lineTo(cx + 3.4, cy - 2.3);
        cr.stroke();
        cr.newPath();
        cr.arc(cx, cy + 2.5, 1.3, 0, Math.PI * 2);
        cr.fill();
    } else {
        // Ícone Chrono (estrela 4 pontas + faísca)
        cr.newPath();
        cr.moveTo(cx, cy - 7.0);
        cr.curveTo(cx, cy - 1.5, cx + 1.5, cy, cx + 6.6, cy);
        cr.curveTo(cx + 1.5, cy, cx, cy + 1.5, cx, cy + 7.0);
        cr.curveTo(cx, cy + 1.5, cx - 1.5, cy, cx - 6.6, cy);
        cr.curveTo(cx - 1.5, cy, cx, cy - 1.5, cx, cy - 7.0);
        cr.closePath();
        cr.stroke();
        cr.newPath();
        cr.arc(cx + 5.8, cy - 5.2, 1.3, 0, Math.PI * 2);
        cr.fill();
    }
}

function drawWeatherIcon(cr, w, h, kind, strokeWidth) {
    let s = Math.min(w, h) / 64;
    let cx = w / 2, cy = h / 2;
    setColor(cr, THEME.rgb.textPrimary, 0.95);
    cr.setLineWidth(strokeWidth || Math.max(1.8, 2.3 * s));
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setLineJoin(Cairo.LineJoin.ROUND);

    if (kind === "sun") {
        cr.newPath();
        cr.arc(cx, cy, 11 * s, 0, Math.PI * 2);
        cr.stroke();
        cr.newPath();
        for (let i = 0; i < 8; i++) {
            let a = (i * Math.PI) / 4;
            cr.moveTo(cx + Math.cos(a) * 16.5 * s, cy + Math.sin(a) * 16.5 * s);
            cr.lineTo(cx + Math.cos(a) * 23 * s, cy + Math.sin(a) * 23 * s);
        }
        cr.stroke();
    } else if (kind === "moon") {
        cr.newPath();
        cr.arc(cx - 2 * s, cy, 16 * s, 0.55, Math.PI * 2 - 0.8);
        cr.arcNegative(cx + 8 * s, cy - 5 * s, 13 * s, -2.05, 1.35);
        cr.closePath();
        cr.stroke();
    } else if (kind === "partly") {
        let sx = cx + 8 * s, sy = cy - 7 * s;
        cr.newPath();
        cr.arc(sx, sy, 10 * s, -Math.PI * 0.92, Math.PI * 0.35);
        cr.stroke();
        cr.newPath();
        for (let i = 0; i < 7; i++) {
            let a = -Math.PI * 0.95 + i * 0.62;
            cr.moveTo(sx + Math.cos(a) * 14.5 * s, sy + Math.sin(a) * 14.5 * s);
            cr.lineTo(sx + Math.cos(a) * 19.5 * s, sy + Math.sin(a) * 19.5 * s);
        }
        cr.stroke();
        drawCloudPath(cr, cx - 4 * s, cy + 8 * s, 0.60 * s);
        setColor(cr, THEME.rgb.cardBg, 1);
        cr.fillPreserve();
        setColor(cr, THEME.rgb.textPrimary, 0.95);
        cr.stroke();
    } else if (kind === "rain") {
        drawCloudPath(cr, cx, cy - 4 * s, 0.64 * s);
        cr.stroke();
        cr.newPath();
        [-10, 0, 10].forEach((ox) => {
            cr.moveTo(cx + ox * s, cy + 12 * s);
            cr.lineTo(cx + (ox - 4) * s, cy + 21 * s);
        });
        cr.stroke();
    } else if (kind === "snow") {
        drawCloudPath(cr, cx, cy - 5 * s, 0.64 * s);
        cr.stroke();
        [-9, 0, 9].forEach((ox) => {
            cr.newPath();
            cr.arc(cx + ox * s, cy + 15 * s, 2 * s, 0, Math.PI * 2);
            cr.fill();
        });
    } else if (kind === "storm") {
        drawCloudPath(cr, cx, cy - 6 * s, 0.64 * s);
        cr.stroke();
        cr.newPath();
        cr.moveTo(cx + 2 * s, cy + 8 * s);
        cr.lineTo(cx - 5 * s, cy + 17 * s);
        cr.lineTo(cx + 1 * s, cy + 17 * s);
        cr.lineTo(cx - 3 * s, cy + 26 * s);
        cr.stroke();
    } else if (kind === "fog") {
        cr.newPath();
        [-10, 0, 10].forEach((oy, idx) => {
            let half = idx === 1 ? 20 : 15;
            cr.moveTo(cx - half * s, cy + oy * s);
            cr.lineTo(cx + half * s, cy + oy * s);
        });
        cr.stroke();
    } else {
        drawCloudPath(cr, cx, cy + 2 * s, 0.68 * s);
        cr.stroke();
    }
}

function drawAvatarBadges(cr, w, h, avatarPixbuf) {
    let cx = w / 2, cy = h / 2;
    let r = 38;

    cr.save();
    cr.newPath();
    cr.arc(cx, cy, r, 0, Math.PI * 2);
    cr.clip();
    if (avatarPixbuf) {
        Gdk.cairo_set_source_pixbuf(cr, avatarPixbuf, cx - r, cy - r);
        cr.paint();
    } else {
        setColor(cr, [0.16, 0.16, 0.18], 1);
        cr.paint();
        setColor(cr, [0.24, 0.24, 0.27], 1);
        cr.newPath(); cr.arc(cx + 16, cy - 18, 34, 0, Math.PI * 2); cr.fill();
        setColor(cr, THEME.rgb.accent, 0.85);
        cr.newPath(); cr.arc(cx, cy - 8, 12.5, 0, Math.PI * 2); cr.fill();
        cr.newPath(); cr.arc(cx, cy + 32, 24, Math.PI * 1.12, Math.PI * 1.88); cr.fill();
    }
    cr.restore();

    setColor(cr, THEME.rgb.textPrimary, 0.12);
    cr.setLineWidth(1.2);
    cr.newPath(); cr.arc(cx, cy, r, 0, Math.PI * 2); cr.stroke();

    // Badge distro (Mint "M")
    let b1x = cx - 29, b1y = cy - 22, br = 14;
    setColor(cr, THEME.rgb.cardBg, 1);
    cr.newPath(); cr.arc(b1x, b1y, br + 2.5, 0, Math.PI * 2); cr.fill();
    setColor(cr, THEME.rgb.pillBg, 1);
    cr.newPath(); cr.arc(b1x, b1y, br, 0, Math.PI * 2); cr.fill();
    setColor(cr, THEME.rgb.accent, 1);
    cr.setLineWidth(1.8);
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setLineJoin(Cairo.LineJoin.ROUND);
    cr.newPath();
    cr.moveTo(b1x - 6.0, b1y - 4.0);
    cr.lineTo(b1x - 6.0, b1y + 2.0);
    cr.arcNegative(b1x - 2.0, b1y + 2.0, 4.0, Math.PI, Math.PI / 2);
    cr.lineTo(b1x + 2.0, b1y + 6.0);
    cr.arcNegative(b1x + 2.0, b1y + 2.0, 4.0, Math.PI / 2, 0);
    cr.lineTo(b1x + 6.0, b1y - 1.5);
    cr.stroke();
    cr.newPath();
    cr.moveTo(b1x - 2.0, b1y + 1.5); cr.lineTo(b1x - 2.0, b1y - 3.0);
    cr.moveTo(b1x + 2.2, b1y + 1.5); cr.lineTo(b1x + 2.2, b1y - 3.0);
    cr.stroke();

    // Badge uptime claro
    let b2x = cx + 24, b2y = cy + 28, b2r = 13.5;
    setColor(cr, THEME.rgb.cardBg, 1);
    cr.newPath(); cr.arc(b2x, b2y, b2r + 2.8, 0, Math.PI * 2); cr.fill();
    setColor(cr, THEME.rgb.accent, 1);
    cr.newPath(); cr.arc(b2x, b2y, b2r, 0, Math.PI * 2); cr.fill();
    setColor(cr, THEME.rgb.onAccent, 1);
    cr.setLineWidth(1.7);
    cr.newPath(); cr.arc(b2x - 1.5, b2y + 0.5, 5.2, 0, Math.PI * 2); cr.stroke();
    cr.newPath();
    cr.moveTo(b2x - 1.5, b2y - 2.3); cr.lineTo(b2x - 1.5, b2y + 0.8); cr.lineTo(b2x + 0.8, b2y + 2.0);
    cr.moveTo(b2x + 6.2, b2y + 4.8); cr.lineTo(b2x + 6.2, b2y - 3.6);
    cr.moveTo(b2x + 3.9, b2y - 1.5); cr.lineTo(b2x + 6.2, b2y - 3.8); cr.lineTo(b2x + 8.5, b2y - 1.5);
    cr.stroke();
}

function drawScallopDayBadge(cr, w, h) {
    let r = Math.min(w, h) * 0.42;
    traceScallop(cr, w / 2, h / 2, r, r * 0.11, 10);
    setColor(cr, THEME.rgb.accent, 1);
    cr.fill();
}

function drawGaugeIcon(cr, cx, cy, kind) {
    setColor(cr, THEME.rgb.textPrimary, 0.92);
    cr.setLineWidth(1.7);
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setLineJoin(Cairo.LineJoin.ROUND);

    if (kind === "cpu") {
        roundedRect(cr, cx - 6.5, cy - 6.5, 13, 13, 2); cr.stroke();
        roundedRect(cr, cx - 2.8, cy - 2.8, 5.6, 5.6, 0.9); cr.fill();
        cr.newPath();
        [-3.5, 0, 3.5].forEach((p) => {
            cr.moveTo(cx + p, cy - 6.5); cr.lineTo(cx + p, cy - 9.3);
            cr.moveTo(cx + p, cy + 6.5); cr.lineTo(cx + p, cy + 9.3);
            cr.moveTo(cx - 6.5, cy + p); cr.lineTo(cx - 9.3, cy + p);
            cr.moveTo(cx + 6.5, cy + p); cr.lineTo(cx + 9.3, cy + p);
        });
        cr.stroke();
    } else if (kind === "ram") {
        roundedRect(cr, cx - 9.5, cy - 5.8, 19, 10.1, 1.8); cr.stroke();
        cr.newPath();
        [-4.5, 0, 4.5].forEach((d) => {
            cr.moveTo(cx + d, cy - 3.2); cr.lineTo(cx + d, cy + 1.5);
        });
        [-6, -2, 2, 6].forEach((d) => {
            cr.moveTo(cx + d, cy + 4.3); cr.lineTo(cx + d, cy + 7.0);
        });
        cr.stroke();
    } else {
        roundedRect(cr, cx - 6.8, cy - 8.8, 13.6, 17.6, 2.2); cr.stroke();
        cr.newPath(); cr.arc(cx, cy - 2.2, 3.5, 0, Math.PI * 2); cr.stroke();
        cr.newPath(); cr.arc(cx, cy - 2.2, 1.1, 0, Math.PI * 2); cr.fill();
        cr.newPath(); cr.moveTo(cx - 3.6, cy + 4.8); cr.lineTo(cx + 3.6, cy + 4.8); cr.stroke();
    }
}

function drawCircularGauge(cr, w, h, percent, kind, hideIcon, large) {
    let cx = w / 2, cy = h / 2;
    let r = Math.min(w, h) / 2 - (large ? 9 : 6);
    let pct = Math.max(0, Math.min(100, percent || 0));
    let start = -Math.PI / 2;
    let gap = large ? 0.14 : 0.22;
    let fullSweep = Math.PI * 2;
    let activeSweep = (pct / 100) * fullSweep;

    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setLineWidth(large ? 7.5 : 4.6);

    if (pct <= 1) {
        setColor(cr, THEME.rgb.track, 1);
        cr.newPath(); cr.arc(cx, cy, r, start + 0.12, start + fullSweep - 0.12); cr.stroke();
    } else if (pct >= 99) {
        setColor(cr, THEME.rgb.accent, 1);
        cr.newPath(); cr.arc(cx, cy, r, 0, fullSweep); cr.stroke();
    } else {
        setColor(cr, THEME.rgb.accent, 1);
        cr.newPath(); cr.arc(cx, cy, r, start, start + activeSweep); cr.stroke();
        let remStart = start + activeSweep + gap;
        let remEnd = start + fullSweep - gap;
        if (remEnd > remStart) {
            setColor(cr, THEME.rgb.track, 1);
            cr.newPath(); cr.arc(cx, cy, r, remStart, remEnd); cr.stroke();
        }
    }

    if (!hideIcon && !large) {
        setColor(cr, THEME.rgb.pillBg, 0.72);
        cr.newPath(); cr.arc(cx, cy, r - 9, 0, Math.PI * 2); cr.fill();
        drawGaugeIcon(cr, cx, cy, kind);
    }
}

function drawControlIcon(cr, w, h, kind) {
    let cx = w / 2, cy = h / 2;
    let isPlayPause = kind === "play" || kind === "pause";
    setColor(cr, isPlayPause ? THEME.rgb.onAccent : THEME.rgb.textPrimary, 1);
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setLineJoin(Cairo.LineJoin.ROUND);

    if (kind === "prev") {
        roundedRect(cr, cx - 5.5, cy - 5.5, 2.0, 11, 0.9); cr.fill();
        cr.newPath();
        cr.moveTo(cx + 5.2, cy - 5.5); cr.lineTo(cx - 2.4, cy); cr.lineTo(cx + 5.2, cy + 5.5);
        cr.closePath(); cr.fill();
    } else if (kind === "next") {
        roundedRect(cr, cx + 3.5, cy - 5.5, 2.0, 11, 0.9); cr.fill();
        cr.newPath();
        cr.moveTo(cx - 5.2, cy - 5.5); cr.lineTo(cx + 2.4, cy); cr.lineTo(cx - 5.2, cy + 5.5);
        cr.closePath(); cr.fill();
    } else if (kind === "pause") {
        roundedRect(cr, cx - 4.8, cy - 6, 3.3, 12, 1.3); cr.fill();
        roundedRect(cr, cx + 1.5, cy - 6, 3.3, 12, 1.3); cr.fill();
    } else if (kind === "play") {
        cr.newPath();
        cr.moveTo(cx - 4.2, cy - 6.2); cr.lineTo(cx + 6.0, cy); cr.lineTo(cx - 4.2, cy + 6.2);
        cr.closePath(); cr.fill();
    } else if (kind === "chev-left") {
        cr.setLineWidth(1.9);
        cr.newPath(); cr.moveTo(cx + 2.5, cy - 4.5); cr.lineTo(cx - 2.5, cy); cr.lineTo(cx + 2.5, cy + 4.5); cr.stroke();
    } else if (kind === "chev-right") {
        cr.setLineWidth(1.9);
        cr.newPath(); cr.moveTo(cx - 2.5, cy - 4.5); cr.lineTo(cx + 2.5, cy); cr.lineTo(cx - 2.5, cy + 4.5); cr.stroke();
    } else if (kind === "close") {
        cr.setLineWidth(1.6);
        cr.newPath();
        cr.moveTo(cx - 4, cy - 4); cr.lineTo(cx + 4, cy + 4);
        cr.moveTo(cx + 4, cy - 4); cr.lineTo(cx - 4, cy + 4);
        cr.stroke();
    }
}

function bakeScallopCoverSurface(w, h, coverPixbuf, large) {
    let surf = new Cairo.ImageSurface(Cairo.Format.ARGB32, w, h);
    let cr = new Cairo.Context(surf);
    try {
        let cx = w / 2, cy = h / 2 + (large ? 6 : 10);
        traceScallop(cr, cx, cy, large ? 86 : 60, large ? 5.2 : 3.8, 12);
        setColor(cr, THEME.rgb.scallopBg, 1);
        cr.fill();

        let artSize = large ? 114 : 80;
        let ax = cx - artSize / 2, ay = cy - artSize / 2;
        cr.save();
        roundedRect(cr, ax, ay, artSize, artSize, large ? 10 : 7);
        cr.clip();
        if (coverPixbuf) {
            Gdk.cairo_set_source_pixbuf(cr, coverPixbuf, ax, ay);
            cr.paint();
        } else {
            setColor(cr, [0.14, 0.14, 0.16], 1);
            cr.paint();
            setColor(cr, THEME.rgb.accent, 0.72);
            cr.setLineWidth(large ? 3.2 : 2.5);
            cr.setLineCap(Cairo.LineCap.ROUND);
            cr.setLineJoin(Cairo.LineJoin.ROUND);
            let ns = large ? 1.35 : 0.95;
            cr.newPath();
            cr.moveTo(cx - 8 * ns, cy + 12 * ns);
            cr.lineTo(cx - 8 * ns, cy - 12 * ns);
            cr.lineTo(cx + 10 * ns, cy - 16 * ns);
            cr.lineTo(cx + 10 * ns, cy + 8 * ns);
            cr.stroke();
            cr.newPath(); cr.arc(cx - 13 * ns, cy + 12 * ns, 5.2 * ns, 0, Math.PI * 2); cr.fill();
            cr.newPath(); cr.arc(cx + 5 * ns, cy + 8 * ns, 5.2 * ns, 0, Math.PI * 2); cr.fill();
        }
        cr.restore();
    } catch (e) {}
    cr.$dispose();
    return surf;
}

function getScallopCoverSurface(w, h, coverPixbuf, large) {
    let key = large ? "scallopSurfLarge" : "scallopSurfSmall";
    if (!DATA_CACHE[key]) {
        DATA_CACHE[key] = bakeScallopCoverSurface(w, h, coverPixbuf, large);
    }
    return DATA_CACHE[key];
}

function invalidateScallopSurfaces() {
    DATA_CACHE.scallopSurfSmall = null;
    DATA_CACHE.scallopSurfLarge = null;
}

function drawScallopAlbumArt(cr, w, h, progress, coverPixbuf, large, wavePhase, isPlaying) {
    let cx = w / 2, cy = h / 2 + (large ? 6 : 10);
    let arcR = large ? 106 : 77;
    let startA = (160 * Math.PI) / 180;
    let endA = (380 * Math.PI) / 180;
    let sweep = endA - startA;
    let p = Math.max(0, Math.min(1, progress || 0));
    let activeEnd = startA + sweep * p;

    // Blit rápido da capa + moldura recortada pré-renderizada em superfície Cairo
    let cached = getScallopCoverSurface(w, h, coverPixbuf, large);
    cr.setSourceSurface(cached, 0, 0);
    cr.paint();

    cr.setLineCap(Cairo.LineCap.ROUND);
    let trackStart = p > 0.02 ? activeEnd + 0.09 : startA;
    if (trackStart < endA) {
        setColor(cr, THEME.rgb.track, 1);
        cr.setLineWidth(large ? 4.8 : 3.8);
        cr.newPath(); cr.arc(cx, cy, arcR, trackStart, endA); cr.stroke();
    }

    if (p > 0.015) {
        setColor(cr, THEME.rgb.accent, 1);
        cr.setLineWidth(large ? 5.0 : 4.2);
        cr.newPath();
        if (isPlaying) {
            let waveAmp = large ? 4.0 : 3.4;
            let waves = large ? 9 : 7;
            let steps = Math.max(18, Math.round(56 * p));
            let phase = wavePhase || 0;
            for (let i = 0; i <= steps; i++) {
                let t = (i / steps) * p;
                let a = startA + sweep * t;
                let r = arcR + waveAmp * Math.sin(t * waves * Math.PI * 2 - phase);
                let x = cx + Math.cos(a) * r;
                let y = cy + Math.sin(a) * r;
                if (i === 0) cr.moveTo(x, y);
                else cr.lineTo(x, y);
            }
        } else {
            cr.arc(cx, cy, arcR, startA, activeEnd);
        }
        cr.stroke();
    }
}

function drawWavyLinearProgress(cr, w, h, progress, wavePhase, isPlaying) {
    let cy = h / 2, pad = 4;
    let usable = Math.max(10, w - pad * 2);
    let p = Math.max(0, Math.min(1, progress || 0));
    let px = pad + usable * p;

    cr.setLineCap(Cairo.LineCap.ROUND);
    if (px + 6 < w - pad) {
        setColor(cr, THEME.rgb.track, 1);
        cr.setLineWidth(3.6);
        cr.newPath(); cr.moveTo(px + 6, cy); cr.lineTo(w - pad, cy); cr.stroke();
    }
    if (p > 0.01) {
        setColor(cr, THEME.rgb.accent, 1);
        cr.setLineWidth(3.8);
        cr.newPath();
        if (isPlaying) {
            let steps = Math.max(16, Math.round(usable * p / 3));
            let phase = wavePhase || 0;
            for (let i = 0; i <= steps; i++) {
                let x = pad + (px - pad) * (i / steps);
                let y = cy + Math.sin((x - pad) * 0.24 - phase) * 3.2;
                if (i === 0) cr.moveTo(x, y);
                else cr.lineTo(x, y);
            }
        } else {
            cr.moveTo(pad, cy);
            cr.lineTo(px, cy);
        }
        cr.stroke();
    }
    setColor(cr, THEME.rgb.accent, 1);
    roundedRect(cr, px - 2, cy - 8, 4, 16, 2);
    cr.fill();
}

function loadBongoGif(assetDir) {
    if (!assetDir) {
        let userData = GLib.get_user_data_dir();
        let candidates = [
            GLib.build_filenamev([userData, "cinnamon", "desklets", "nekodash-deskelet"])
        ];
        for (let i = 0; i < candidates.length; i++) {
            let p = GLib.build_filenamev([candidates[i], "assets", "bongo-cat.gif"]);
            if (GLib.file_test(p, GLib.FileTest.EXISTS)) {
                assetDir = candidates[i];
                break;
            }
        }
    }
    if (!assetDir) return null;
    let gifPath = GLib.build_filenamev([assetDir, "assets", "bongo-cat.gif"]);
    if (!GLib.file_test(gifPath, GLib.FileTest.EXISTS)) return null;
    try {
        let anim = GdkPixbuf.PixbufAnimation.new_from_file(gifPath);
        let iter = anim.get_iter(null);
        return { anim: anim, iter: iter, width: anim.get_width(), height: anim.get_height() };
    } catch (e) {
        return null;
    }
}

function drawBongoFrame(cr, w, h, gifState, playing) {
    if (gifState && gifState.iter) {
        try {
            let pb = gifState.iter.get_pixbuf();
            if (pb) {
                let pw = pb.get_width();
                let ph = pb.get_height();
                if (pw > 0 && ph > 0) {
                    let scale = Math.min(w / pw, h / ph);
                    let dw = pw * scale;
                    let dh = ph * scale;
                    let dx = (w - dw) / 2;
                    let dy = h - dh;
                    cr.save();
                    cr.translate(dx, dy);
                    cr.scale(scale, scale);
                    Gdk.cairo_set_source_pixbuf(cr, pb, 0, 0);
                    cr.paint();
                    cr.restore();
                    return;
                }
            }
        } catch (e) {}
    }
    drawBongoCat(cr, w, h, playing);
}

function drawBongoCat(cr, w, h, playing) {
    let s = Math.min(w / 140, h / 74);
    cr.save();
    cr.translate(w / 2 + 2, h - 4);
    cr.rotate(0.08);
    cr.scale(s, s);
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setLineJoin(Cairo.LineJoin.ROUND);

    cr.newPath();
    cr.moveTo(-54, 0);
    cr.curveTo(-46, -24, -30, -34, -24, -38);
    cr.lineTo(-19, -56);
    cr.lineTo(-4, -44);
    cr.curveTo(6, -47, 16, -46, 23, -43);
    cr.lineTo(39, -52);
    cr.lineTo(38, -32);
    cr.curveTo(48, -18, 52, -4, 52, 4);
    cr.lineTo(-54, 0);
    cr.closePath();
    setColor(cr, [0.95, 0.95, 0.96], 1);
    cr.fillPreserve();
    setColor(cr, THEME.rgb.onAccent, 1);
    cr.setLineWidth(2.6);
    cr.stroke();

    cr.newPath(); cr.arc(-6, -27, 2.5, 0, Math.PI * 2); cr.fill();
    cr.newPath(); cr.arc(16, -24, 2.5, 0, Math.PI * 2); cr.fill();
    cr.setLineWidth(2.1);
    cr.newPath(); cr.arc(2.5, -22.5, 3.6, 0.1, Math.PI - 0.1); cr.stroke();
    cr.newPath(); cr.arc(9.5, -21.5, 3.6, 0.1, Math.PI - 0.1); cr.stroke();

    if (playing) {
        cr.newPath(); cr.arc(28, -9, 9.0, 0, Math.PI * 2);
        setColor(cr, [0.95, 0.95, 0.96], 1); cr.fillPreserve();
        setColor(cr, THEME.rgb.onAccent, 1); cr.setLineWidth(2.2); cr.stroke();
        setColor(cr, THEME.rgb.blush, 1);
        cr.newPath(); cr.arc(28, -8, 3.2, 0, Math.PI * 2); cr.fill();
    }

    setColor(cr, THEME.rgb.onAccent, 1);
    cr.setLineWidth(2.2);
    cr.newPath(); cr.moveTo(-56, 0); cr.lineTo(54, 4); cr.stroke();
    cr.restore();
}

function drawSparkline(cr, w, h, rxHist, txHist) {
    let pad = 6;
    let maxVal = 1024;
    for (let i = 0; i < rxHist.length; i++) if (rxHist[i] > maxVal) maxVal = rxHist[i];
    for (let i = 0; i < txHist.length; i++) if (txHist[i] > maxVal) maxVal = txHist[i];

    function strokeSeries(series, rgb, alpha, fillAlpha) {
        if (!series || series.length < 2) return;
        let stepX = (w - pad * 2) / (NET_HISTORY_MAX - 1);
        let offset = (NET_HISTORY_MAX - series.length) * stepX;

        if (fillAlpha > 0) {
            cr.newPath();
            cr.moveTo(pad + offset, h - pad);
            for (let i = 0; i < series.length; i++) {
                let x = pad + offset + i * stepX;
                let y = h - pad - (Math.min(series[i], maxVal) / maxVal) * (h - pad * 2);
                cr.lineTo(x, y);
            }
            cr.lineTo(pad + offset + (series.length - 1) * stepX, h - pad);
            cr.closePath();
            setColor(cr, rgb, fillAlpha);
            cr.fill();
        }
        cr.newPath();
        for (let i = 0; i < series.length; i++) {
            let x = pad + offset + i * stepX;
            let y = h - pad - (Math.min(series[i], maxVal) / maxVal) * (h - pad * 2);
            if (i === 0) cr.moveTo(x, y);
            else cr.lineTo(x, y);
        }
        setColor(cr, rgb, alpha);
        cr.setLineWidth(1.8);
        cr.setLineJoin(Cairo.LineJoin.ROUND);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.stroke();
    }

    setColor(cr, THEME.rgb.track, 0.7);
    cr.setLineWidth(1);
    cr.newPath(); cr.moveTo(pad, h - pad); cr.lineTo(w - pad, h - pad); cr.stroke();
    strokeSeries(txHist, THEME.rgb.textSecondary, 0.65, 0.08);
    strokeSeries(rxHist, THEME.rgb.accent, 0.95, 0.16);
}

// ─────────────────────────────────────────────────────────────────────────────
// Chrono — Avatar PNGTuber + Animação Procedural em Cairo + Ondas de Voz
// ─────────────────────────────────────────────────────────────────────────────

function loadChronoSprites(assetDir) {
    let sprites = {};
    if (!assetDir) return sprites;
    let dir = GLib.build_filenamev([assetDir, "assets", "ai-avatar"]);
    if (!GLib.file_test(dir, GLib.FileTest.IS_DIR)) return sprites;
    for (let i = 0; i < AI_SPRITE_NAMES.length; i++) {
        let name = AI_SPRITE_NAMES[i];
        let p = GLib.build_filenamev([dir, name + ".png"]);
        if (GLib.file_test(p, GLib.FileTest.EXISTS)) {
            try {
                sprites[name] = scaleCoverPixbuf(p, 204);
            } catch (e) {}
        }
    }
    return sprites;
}

function selectChronoSprite(sprites, state, mood, rms, isBlinking, isFidgeting, phase) {
    if (!sprites || !sprites.idle) return null;
    if (state === "acting") {
        let frame = Math.floor(phase * 2.2) % 2 === 0 ? "working_1" : "working_2";
        return sprites[frame] || sprites.working_1 || sprites.thinking || sprites.idle;
    }
    if (state === "thinking" || state === "transcribing" || state === "booting") {
        return sprites.thinking || sprites.idle;
    }
    if (state === "listening") {
        return isBlinking ? (sprites.blink || sprites.listening || sprites.idle) : (sprites.listening || sprites.idle);
    }
    if (state === "error") {
        return sprites.alert || sprites.idle;
    }
    if (state === "speaking") {
        if (rms > 0.24 && sprites.talk_open) return sprites.talk_open;
        if (rms > 0.07 && sprites.talk_half) return sprites.talk_half;
        if (isBlinking && sprites.blink) return sprites.blink;
        return sprites[mood] || sprites.idle;
    }
    if (isBlinking && sprites.blink) return sprites.blink;
    if (isFidgeting && sprites.idle_fidget) return sprites.idle_fidget;
    if (mood && mood !== "neutral" && sprites[mood]) return sprites[mood];
    return sprites.idle;
}

function drawChronoAvatar(cr, w, h, st) {
    let cx = w / 2;
    let cy = h / 2 + 2;
    let phase = st.phase || 0;
    let rms = st.smoothRms || 0;
    let state = st.state || "offline";
    let mood = st.mood || "neutral";
    let now = Date.now();
    let isBlinking = now < (st.blinkUntil || 0);
    let isFidgeting = state === "idle" && now < (st.fidgetUntil || 0);

    // Respiração suave + bounce sutil durante a fala
    let breathe = state === "offline" ? 0 : Math.sin(phase * 0.9) * 2.4;
    let talkBounce = state === "speaking" ? -rms * 4.8 : 0;
    let isActiveAudio = state === "listening" || state === "speaking";
    let isBusy = state === "thinking" || state === "transcribing" || state === "acting" || state === "booting";

    // Medalhão arquitetônico monocromático no estilo Caelestia/NekoDash
    let stageR = 78;
    let ringR = stageR + (isActiveAudio ? rms * 3.5 : 0);

    // Fundo circular rebaixado (dá profundidade sem brilho neon)
    cr.newPath();
    cr.arc(cx, cy, stageR, 0, Math.PI * 2);
    setColor(cr, [0.068, 0.068, 0.075], 0.86);
    cr.fill();

    // Halo interno super sutil (apenas na paleta alabastro/grafite)
    if (isActiveAudio && rms > 0.03) {
        cr.newPath();
        cr.arc(cx, cy, stageR - 2, 0, Math.PI * 2);
        setColor(cr, THEME.rgb.accent, Math.min(0.11, rms * 0.14));
        cr.fill();
    }

    // Anel fino externo reativo
    let ringColor = state === "error" ? [0.85, 0.44, 0.46] : THEME.rgb.accent;
    let ringAlpha = state === "offline" ? 0.08 : (isActiveAudio ? 0.18 + rms * 0.28 : 0.14);
    cr.newPath();
    cr.arc(cx, cy, ringR, 0, Math.PI * 2);
    setColor(cr, ringColor, ringAlpha);
    cr.setLineWidth(1.2);
    cr.stroke();

    // Arco orbital minimalista quando estiver pensando/transcrevendo/executando
    if (isBusy) {
        let arcStart = (phase * 0.85) % (Math.PI * 2);
        cr.newPath();
        cr.arc(cx, cy, stageR + 1.5, arcStart, arcStart + Math.PI * 0.45);
        setColor(cr, THEME.rgb.accent, 0.72);
        cr.setLineWidth(1.8);
        cr.setLineCap(Cairo.LineCap.ROUND);
        cr.stroke();
    }

    // Se houver sprites PNG em assets/ai-avatar/, usa o motor PNGTuber
    let sprite = selectChronoSprite(st.sprites, state, mood, rms, isBlinking, isFidgeting, phase);
    if (sprite) {
        let pw = sprite.get_width();
        let ph = sprite.get_height();
        let scale = Math.min((w - 10) / pw, (h - 10) / ph);
        let sy = state === "speaking" ? scale * (1 + rms * 0.022) : scale;
        let sx = state === "speaking" ? scale * (1 - rms * 0.011) : scale;
        cr.save();
        cr.translate(cx, cy + breathe + talkBounce);
        if (isFidgeting) cr.rotate(Math.sin(phase * 1.5) * 0.038);
        else if (state === "thinking" || state === "transcribing") cr.rotate(Math.sin(phase * 1.1) * 0.024);
        else if (state === "speaking") cr.rotate(Math.sin(phase * 2.0) * rms * 0.018);
        cr.scale(sx, sy);
        Gdk.cairo_set_source_pixbuf(cr, sprite, -pw / 2, -ph / 2);
        cr.paint();
        cr.restore();
    } else {
        // Avatar placeholder expressivo em Cairo (Chrono minimalista na paleta do NekoDash)
        cr.save();
        cr.translate(cx, cy + breathe + talkBounce);
        if (isFidgeting) cr.rotate(Math.sin(phase * 1.6) * 0.05);
        else if (state === "speaking") cr.rotate(Math.sin(phase * 2.2) * rms * 0.04);

        cr.setLineJoin(Cairo.LineJoin.ROUND);
        cr.setLineCap(Cairo.LineCap.ROUND);
        [-1, 1].forEach((dir) => {
            cr.newPath();
            cr.moveTo(dir * 22, -46);
            cr.lineTo(dir * 52, -74);
            cr.lineTo(dir * 54, -26);
            cr.closePath();
            setColor(cr, [0.16, 0.16, 0.19], 1);
            cr.fillPreserve();
            setColor(cr, THEME.rgb.accent, 0.75);
            cr.setLineWidth(2.2);
            cr.stroke();

            cr.newPath();
            cr.moveTo(dir * 30, -45);
            cr.lineTo(dir * 46, -61);
            cr.lineTo(dir * 47, -34);
            cr.closePath();
            setColor(cr, THEME.rgb.accent, 0.25);
            cr.fill();
        });

        cr.newPath();
        cr.arc(0, 0, 56, 0, Math.PI * 2);
        setColor(cr, [0.14, 0.14, 0.16], 1);
        cr.fillPreserve();
        setColor(cr, THEME.rgb.accent, state === "offline" ? 0.35 : 0.85);
        cr.setLineWidth(2.4);
        cr.stroke();

        roundedRect(cr, -42, -26, 84, 52, 22);
        setColor(cr, [0.08, 0.08, 0.10], 1);
        cr.fill();

        let lookX = isFidgeting ? Math.sin(phase * 1.5) * 6 : (state === "thinking" ? 4 : 0);
        let lookY = state === "thinking" ? -4 : 0;
        let eyeColor = state === "error" ? [0.95, 0.48, 0.50] : THEME.rgb.accent;
        setColor(cr, eyeColor, state === "offline" ? 0.35 : 0.96);
        cr.setLineWidth(3.0);

        [-19, 19].forEach((ex) => {
            let x = ex + lookX;
            let y = -6 + lookY;
            if (state === "offline" || isBlinking) {
                cr.newPath();
                cr.moveTo(x - 8, y);
                cr.lineTo(x + 8, y);
                cr.stroke();
            } else if (mood === "happy" || mood === "proud") {
                cr.newPath();
                cr.arc(x, y + 3, 8, Math.PI * 1.15, Math.PI * 1.85);
                cr.stroke();
            } else if (mood === "surprised") {
                cr.newPath();
                cr.arc(x, y, 7.5, 0, Math.PI * 2);
                cr.stroke();
                cr.newPath();
                cr.arc(x, y, 2.5, 0, Math.PI * 2);
                cr.fill();
            } else if (state === "acting") {
                roundedRect(cr, x - 7, y - 3, 14, 6, 3);
                cr.fill();
            } else {
                cr.save();
                cr.translate(x, y);
                cr.scale(1, mood === "curious" && ex > 0 ? 1.2 : 1.0);
                cr.newPath();
                cr.arc(0, 0, 6.2, 0, Math.PI * 2);
                cr.fill();
                setColor(cr, [0.08, 0.08, 0.10], 1);
                cr.newPath();
                cr.arc(2.0, -2.0, 1.8, 0, Math.PI * 2);
                cr.fill();
                cr.restore();
                setColor(cr, eyeColor, 0.96);
            }
        });

        if (mood === "happy" || mood === "proud" || state === "speaking") {
            setColor(cr, THEME.rgb.blush, 0.35);
            cr.newPath(); cr.arc(-30, 8, 5, 0, Math.PI * 2); cr.fill();
            cr.newPath(); cr.arc(30, 8, 5, 0, Math.PI * 2); cr.fill();
        }

        setColor(cr, eyeColor, 0.92);
        cr.setLineWidth(2.3);
        if (state === "speaking" && rms > 0.06) {
            let openH = Math.max(3, Math.min(13, rms * 18));
            let openW = Math.max(9, Math.min(18, 10 + rms * 10));
            roundedRect(cr, -openW / 2, 10 - openH * 0.25, openW, openH, openH / 2);
            cr.fill();
        } else if (mood === "happy" || mood === "proud") {
            cr.newPath();
            cr.arc(0, 11, 7.5, 0.18 * Math.PI, 0.82 * Math.PI);
            cr.stroke();
        } else if (mood === "curious" || state === "thinking") {
            cr.newPath();
            cr.arc(2, 14, 3.2, 0, Math.PI * 2);
            cr.stroke();
        } else if (state === "error" || mood === "alert") {
            cr.newPath();
            cr.arc(0, 19, 6.5, Math.PI * 1.18, Math.PI * 1.82);
            cr.stroke();
        } else {
            cr.newPath();
            cr.moveTo(-6, 13);
            cr.curveTo(-2, 16.5, 2, 16.5, 6, 13);
            cr.stroke();
        }

        if (state === "acting") {
            let alt = Math.sin(phase * 9.0) > 0 ? 1 : -1;
            setColor(cr, THEME.rgb.accent, 0.9);
            roundedRect(cr, -34, 46, 68, 8, 4);
            cr.fill();
            setColor(cr, [0.92, 0.92, 0.95], 1);
            cr.newPath(); cr.arc(-18, 42 + alt * 4, 8, 0, Math.PI * 2); cr.fill();
            cr.newPath(); cr.arc(18, 42 - alt * 4, 8, 0, Math.PI * 2); cr.fill();
        }

        cr.restore();
    }

    // Overlays procedurais animados em Cairo (trabalhando, pensando e brilhos)
    if (state === "acting") {
        for (let i = 0; i < 4; i++) {
            let t = ((phase * 0.65 + i * 0.27) % 1.0);
            let px = cx - 26 + i * 17 + Math.sin(phase * 2.0 + i) * 2.5;
            let py = cy + 80 - t * 22;
            let alpha = Math.sin(t * Math.PI) * 0.76;
            setColor(cr, [0.88, 0.94, 1.0], alpha);
            roundedRect(cr, px - 2.4, py - 1.2, 4.8, 2.4, 1.2);
            cr.fill();
        }
    } else if (state === "thinking" || state === "transcribing" || state === "booting") {
        // Balãozinho de pensamento limpo com 3 pontinhos animados
        let bx = cx + 44;
        let by = cy - 72;
        let bw = 38;
        let bh = 20;
        // Duas bolinhas pequenas conectando ao avatar
        setColor(cr, [0.11, 0.11, 0.13], 0.95);
        cr.newPath(); cr.arc(bx + 1, by + bh + 9, 2.2, 0, Math.PI * 2); cr.fill();
        cr.newPath(); cr.arc(bx + 6, by + bh + 4, 3.2, 0, Math.PI * 2); cr.fill();
        setColor(cr, THEME.rgb.accent, 0.34);
        cr.setLineWidth(1.0);
        cr.newPath(); cr.arc(bx + 1, by + bh + 9, 2.2, 0, Math.PI * 2); cr.stroke();
        cr.newPath(); cr.arc(bx + 6, by + bh + 4, 3.2, 0, Math.PI * 2); cr.stroke();

        // Cápsula do balãozinho
        roundedRect(cr, bx, by, bw, bh, 10);
        setColor(cr, [0.11, 0.11, 0.13], 0.96);
        cr.fillPreserve();
        setColor(cr, THEME.rgb.accent, 0.36);
        cr.setLineWidth(1.1);
        cr.stroke();

        // 3 pontinhos quicando em onda suave
        for (let i = 0; i < 3; i++) {
            let wave = Math.sin(phase * 3.4 - i * 0.95);
            let dy = wave * 2.6;
            let alpha = 0.55 + 0.45 * (0.5 + 0.5 * wave);
            setColor(cr, [0.88, 0.91, 0.98], alpha);
            cr.newPath();
            cr.arc(bx + 10 + i * 9, by + bh / 2 + dy, 2.3, 0, Math.PI * 2);
            cr.fill();
        }
    }

    // Brilhos cintilantes (estrelinhas 4 pontas) nos estados felizes / orgulhosos ou fidget pronto
    if (state !== "offline" && state !== "error" && !isBusy && (mood === "happy" || mood === "proud" || isFidgeting)) {
        let stars = [
            [cx - 64, cy - 50, 6.0, 0.0],
            [cx + 66, cy - 34, 4.8, 1.7],
            [cx - 56, cy - 18, 3.6, 3.1]
        ];
        stars.forEach((pt) => {
            let px = pt[0], py = pt[1], r = pt[2], offset = pt[3];
            let sp = 0.45 + 0.55 * Math.sin(phase * 3.2 + offset);
            let sr = r * (0.82 + 0.25 * sp);
            setColor(cr, [0.97, 0.90, 0.64], sp * 0.92);
            cr.newPath();
            cr.moveTo(px, py - sr); cr.lineTo(px + sr * 0.28, py - sr * 0.28);
            cr.lineTo(px + sr, py); cr.lineTo(px + sr * 0.28, py + sr * 0.28);
            cr.lineTo(px, py + sr); cr.lineTo(px - sr * 0.28, py + sr * 0.28);
            cr.lineTo(px - sr, py); cr.lineTo(px - sr * 0.28, py - sr * 0.28);
            cr.closePath();
            cr.fill();
        });
    }
}

function drawAudioWave(cr, w, h, rms, phase, state) {
    let bars = 19;
    let barW = 2.4;
    let gap = 4.6;
    let totalW = bars * barW + (bars - 1) * gap;
    let startX = (w - totalW) / 2;
    let cy = h / 2;
    let active = state === "listening" || state === "speaking";
    let busy = state === "thinking" || state === "transcribing" || state === "acting" || state === "booting";

    for (let i = 0; i < bars; i++) {
        let centerDist = 1 - Math.abs(i - (bars - 1) / 2) / ((bars - 1) / 2);
        let env = 0.35 + 0.65 * centerDist * centerDist;
        let amp = 3;
        let color = THEME.rgb.track;
        let alpha = 0.65;

        if (active) {
            amp = Math.max(3, (3.5 + (h - 6) * Math.min(1, rms * 1.45) * env) * (0.62 + 0.38 * Math.abs(Math.sin(phase * 3.4 + i * 0.65))));
            color = THEME.rgb.accent;
            alpha = 0.92;
        } else if (busy) {
            let ripple = 0.5 + 0.5 * Math.sin(phase * 2.6 - i * 0.45);
            amp = 3 + ripple * 6.5 * env;
            color = THEME.rgb.textSecondary;
            alpha = 0.52 + ripple * 0.28;
        }
        setColor(cr, color, alpha);
        roundedRect(cr, startX + i * (barW + gap), cy - amp / 2, barW, amp, barW / 2);
        cr.fill();
    }
}

function drawMicIcon(cr, w, h, active) {
    let cx = w / 2, cy = h / 2;
    setColor(cr, active ? THEME.rgb.onAccent : THEME.rgb.textPrimary, 1);
    cr.setLineWidth(1.65);
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setLineJoin(Cairo.LineJoin.ROUND);
    if (active) {
        roundedRect(cr, cx - 4.5, cy - 4.5, 9, 9, 2.0);
        cr.fill();
    } else {
        roundedRect(cr, cx - 3.0, cy - 6.8, 6.0, 9.4, 3.0);
        cr.stroke();
        cr.newPath();
        cr.arc(cx, cy - 0.6, 5.5, 0.12 * Math.PI, 0.88 * Math.PI);
        cr.stroke();
        cr.newPath();
        cr.moveTo(cx, cy + 4.9); cr.lineTo(cx, cy + 7.4);
        cr.moveTo(cx - 3.0, cy + 7.4); cr.lineTo(cx + 3.0, cy + 7.4);
        cr.stroke();
    }
}

function drawSendIcon(cr, w, h) {
    let cx = w / 2, cy = h / 2;
    setColor(cr, THEME.rgb.onAccent, 1);
    cr.setLineWidth(1.85);
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setLineJoin(Cairo.LineJoin.ROUND);
    cr.newPath();
    cr.moveTo(cx, cy + 4.8);
    cr.lineTo(cx, cy - 4.5);
    cr.moveTo(cx - 4.0, cy - 0.8);
    cr.lineTo(cx, cy - 4.8);
    cr.lineTo(cx + 4.0, cy - 0.8);
    cr.stroke();
}

function drawNewChatIcon(cr, w, h) {
    let cx = w / 2, cy = h / 2;
    setColor(cr, THEME.rgb.textSecondary, 0.95);
    cr.setLineWidth(1.55);
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setLineJoin(Cairo.LineJoin.ROUND);
    cr.newPath();
    cr.arc(cx, cy, 5.2, -Math.PI * 0.72, Math.PI * 0.82);
    cr.stroke();
    cr.newPath();
    cr.moveTo(cx - 5.8, cy - 4.4);
    cr.lineTo(cx - 3.4, cy - 4.2);
    cr.lineTo(cx - 3.6, cy - 1.8);
    cr.stroke();
}

function drawActionIcon(cr, w, h) {
    let cx = w / 2, cy = h / 2;
    setColor(cr, THEME.rgb.textSecondary, 0.85);
    cr.setLineWidth(1.4);
    cr.setLineCap(Cairo.LineCap.ROUND);
    cr.setLineJoin(Cairo.LineJoin.ROUND);
    cr.newPath();
    cr.moveTo(cx - 3.2, cy - 3.2);
    cr.lineTo(cx - 3.2, cy + 1.2);
    cr.lineTo(cx + 3.0, cy + 1.2);
    cr.moveTo(cx + 1.0, cy - 0.8);
    cr.lineTo(cx + 3.2, cy + 1.2);
    cr.lineTo(cx + 1.0, cy + 3.2);
    cr.stroke();
}

// ─────────────────────────────────────────────────────────────────────────────
// Desklet / Painel Principal (abas persistentes + páginas lazy + dirty check)
// ─────────────────────────────────────────────────────────────────────────────

function MintIsland(metadata, orientation, panelHeight, instanceId) {
    this._init(metadata, orientation, panelHeight, instanceId);
}

MintIsland.prototype = {
    __proto__: Desklet.Desklet.prototype,

    _init: function(metadata, orientation, panelHeight, instanceId) {
        Desklet.Desklet.prototype._init.call(this, metadata, orientation, panelHeight, instanceId);
        this._setupPanel(null, metadata ? metadata.path : null);
        this.setContent(this._root);
    },

    _setupPanel: function(closeHandler, assetDir) {
        let now = new Date();
        this._closeHandler = closeHandler || null;
        this._assetDir = assetDir || null;
        this._bongoGif = loadBongoGif(this._assetDir);
        this._catTimer = 0;
        this._page = "Dashboard";
        this._pages = {};
        this._tabViews = {};
        this._calYear = now.getFullYear();
        this._calMonth = now.getMonth();
        this._calViews = null;

        this._cpu = null;
        this._cpuValue = 0;
        this._mem = memoryStats();
        this._network = null;
        this._netRate = { rx: 0, tx: 0 };
        this._weather = DATA_CACHE.weather;
        this._media = DATA_CACHE.media;
        this._mediaFetchedAt = DATA_CACHE.mediaAt || 0;
        this._mediaRequest = 0;
        this._mediaSoonTimer = 0;
        this._waveTimer = 0;
        this._wavePhase = 0;
        this._timer = 0;
        this._disk = DATA_CACHE.disk || { percent: 0, used: "—", total: "—", valid: false };
        this._gaugeHover = { cpu: false, ram: false, disk: false };
        this._removed = false;
        this._paused = false;

        this._last = {
            hour: "", minute: "", uptime: "",
            cpu: -1, ram: -1, disk: -1,
            rx: -1, tx: -1,
            mediaKey: "", mediaProgBucket: -1, mediaPosSec: -1,
            weatherVersion: -1
        };

        this._gaugeViews = [];
        this._metricTexts = [];
        this._networkViews = null;
        this._mediaViews = [];
        this._weatherCardViews = null;
        this._clockViews = null;
        this._uptimeViews = [];

        // Estado da Chrono (só inicializa ao entrar na aba Chrono)
        this._aiProc = null;
        this._aiStdin = null;
        this._aiStdout = null;
        this._aiState = "offline";
        this._aiMood = "neutral";
        this._aiRms = 0;
        this._aiSmoothRms = 0;
        this._aiRmsSource = "";
        this._aiPhase = 0;
        this._aiBlinkUntil = 0;
        this._aiNextBlinkAt = Date.now() + 2600;
        this._aiFidgetUntil = 0;
        this._aiNextFidgetAt = Date.now() + 7500;
        this._aiAnimTimer = 0;
        this._aiSprites = null;
        this._aiViews = null;
        this._aiMsgCount = 0;
        this._aiFocusCallback = null;
        this._wakeApi = null;
        this._wakeEnabled = false;
        this._aiModelShort = "Sonnet 5.5";
        this._aiModelReason = "";
        this._aiModelFull = "Claude Sonnet 5.5 (Low)";

        DATA_CACHE.activePanel = this;

        this._root = box(true,
            "width: " + SHELL_INNER_W + "px;" +
            " padding: " + SHELL_PAD + "px;" +
            " border-radius: 28px;" +
            " background-color: " + THEME.shellBg + ";" +
            " color: " + THEME.textPrimary + ";" +
            " spacing: 14px;" +
            " border: 1px solid " + THEME.shellBorder + ";"
        );

        // Barra de abas persistente (nunca é destruída ao trocar de aba)
        this._tabBar = this._buildTabBar();
        this._root.add_child(this._tabBar);

        this._pageContainer = box(true, "width: " + SHELL_INNER_W + "px; height: " + BODY_HEIGHT + "px;");
        this._root.add_child(this._pageContainer);

        this._updateStats(true);
        this._switchPage("Dashboard", true);

        if (this._media.artUrl) this._fetchCover(this._media.artUrl);
        this._fetchWeather(false);
        this._fetchDisk();
        this._fetchMedia(false);
        this._schedule();
    },

    _buildTabBar: function() {
        let barStack = box(true, "width: " + SHELL_INNER_W + "px; spacing: 0;");
        let tabRow = box(false, "width: " + SHELL_INNER_W + "px; spacing: 0;");

        // 4 abas iguais + botão fechar compacto em linha (sem sobreposição!)
        let closeW = this._closeHandler ? 32 : 0;
        let tabW = Math.floor((SHELL_INNER_W - closeW) / PAGES.length);

        PAGES.forEach((name) => {
            let active = this._page === name;
            let btn = new St.Button({ reactive: true, can_focus: false });
            btn.set_style("width: " + tabW + "px; padding: 4px 0 0 0; background-color: transparent; border: 0;");

            let col = box(true, "spacing: 4px;");
            col.set_x_align(Clutter.ActorAlign.CENTER);

            let icon = drawingArea(20, 18, (cr, w, h) => drawTabIcon(cr, w, h, name, this._page === name));
            icon.set_x_align(Clutter.ActorAlign.CENTER);
            col.add_child(icon);

            let lbl = label(name, 11, active ? THEME.textPrimary : THEME.textSecondary, active ? "bold" : "normal");
            lbl.set_x_align(Clutter.ActorAlign.CENTER);
            col.add_child(lbl);

            let spacer = new St.Widget({ height: 5 });
            col.add_child(spacer);

            let indicator = new St.Widget({ width: 68, height: 3 });
            indicator.set_x_align(Clutter.ActorAlign.CENTER);
            indicator.set_pivot_point(0.5, 0.5);
            indicator.set_style("border-radius: 2px; background-color: " + THEME.accent + ";");
            indicator.opacity = active ? 255 : 0;
            indicator.scale_x = active ? 1 : 0.35;
            col.add_child(indicator);

            btn.set_child(col);
            attachHoverOpacity(btn, active ? 255 : 205, 255);
            btn.connect("clicked", () => {
                if (this._page !== name) this._switchPage(name, false);
            });

            this._tabViews[name] = { button: btn, icon: icon, label: lbl, indicator: indicator };
            tabRow.add_child(btn);
        });

        if (this._closeHandler) {
            let closeSlot = new St.Bin({ width: closeW, height: 48, x_align: St.Align.END, y_align: St.Align.START });
            let closeBtn = iconButton(26, 26, 13, "transparent", (cr, w, h) => {
                drawControlIcon(cr, w, h, "close");
            }, () => this._closeHandler(), 165);
            closeSlot.set_child(closeBtn.button);
            tabRow.add_child(closeSlot);
        }

        barStack.add_child(tabRow);
        let hairline = new St.Widget({ width: SHELL_INNER_W, height: 1 });
        hairline.set_style("background-color: " + THEME.divider + ";");
        barStack.add_child(hairline);
        return barStack;
    },

    _setCloseHandler: function(handler) {
        this._closeHandler = handler;
        if (!this._tabBar) return;
        let oldBar = this._tabBar;
        this._tabViews = {};
        this._tabBar = this._buildTabBar();
        this._root.replace_child(oldBar, this._tabBar);
        oldBar.destroy();
    },

    _switchPage: function(name, force) {
        let prev = this._page;
        this._page = name;

        // Atualiza apenas as duas abas que mudaram (animação GPU leve)
        if (this._tabViews[prev] && prev !== name) {
            let tv = this._tabViews[prev];
            tv.indicator.remove_all_transitions();
            tv.indicator.ease({
                opacity: 0,
                scale_x: 0.35,
                duration: 140,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC
            });
            tv.button._baseOpacity = 205;
            tv.button.opacity = 205;
            tv.label.set_style("font-size: 11px; color: " + THEME.textSecondary + "; font-weight: normal;");
            tv.icon.queue_repaint();
        }
        if (this._tabViews[name]) {
            let tv = this._tabViews[name];
            tv.indicator.remove_all_transitions();
            if (!force && prev !== name) {
                tv.indicator.ease({
                    opacity: 255,
                    scale_x: 1,
                    duration: 210,
                    mode: Clutter.AnimationMode.EASE_OUT_CUBIC
                });
            } else {
                tv.indicator.opacity = 255;
                tv.indicator.scale_x = 1;
            }
            tv.button._baseOpacity = 255;
            tv.button.opacity = 255;
            tv.label.set_style("font-size: 11px; color: " + THEME.textPrimary + "; font-weight: bold;");
            tv.icon.queue_repaint();
        }

        // Esconde página anterior limpando transições pendentes
        Object.keys(this._pages).forEach((k) => {
            if (k !== name) {
                this._pages[k].remove_all_transitions();
                this._pages[k].hide();
                this._pages[k].opacity = 255;
                this._pages[k].translation_x = 0;
            }
        });

        if (prev === "Chrono" && name !== "Chrono") {
            this._onLeaveChronoTab();
        }

        // Cria página sob demanda uma única vez
        if (!this._pages[name]) {
            let actor;
            if (name === "Mídia") actor = this._buildMediaPage();
            else if (name === "Desempenho") actor = this._buildPerformancePage();
            else if (name === "Chrono") actor = this._buildChronoPage();
            else actor = this._buildDashboardPage();
            this._pages[name] = actor;
            this._pageContainer.add_child(actor);
        }

        let targetPage = this._pages[name];
        targetPage.remove_all_transitions();
        targetPage.show();

        // Sincroniza dados antes do fade-in para já aparecer preenchido
        if (force || name === "Dashboard" || name === "Desempenho") {
            this._refreshMetricViews(true);
            this._refreshClockAndUptime(true);
        }
        if (name === "Desempenho") this._refreshNetworkViews(true);
        if (name === "Dashboard" || name === "Mídia") this._refreshMediaViews(true);
        if (name === "Dashboard") this._refreshWeatherViews(true);
        if (name === "Chrono") this._onEnterChronoTab();

        if (!force && prev !== name) {
            let dir = PAGES.indexOf(name) >= PAGES.indexOf(prev) ? 1 : -1;
            targetPage.opacity = 0;
            targetPage.translation_x = dir * 18;
            targetPage.ease({
                opacity: 255,
                translation_x: 0,
                duration: 210,
                mode: Clutter.AnimationMode.EASE_OUT_CUBIC
            });
        } else {
            targetPage.opacity = 255;
            targetPage.translation_x = 0;
        }
        if (name === "Mídia" && !force) this._fetchMedia(true);
        this._syncWaveAnimation();
    },

    // ─────────────────────────────────────────────────────────────────────────
    // Coleta de dados e cache
    // ─────────────────────────────────────────────────────────────────────────

    _updateStats: function(force) {
        let result = cpuPercent(this._cpu);
        this._cpu = result.next;
        this._cpuValue = result.value;
        this._mem = memoryStats();

        let currentNetwork = networkSnapshot();
        if (this._network) {
            let dt = REFRESH_MS / 1000;
            this._netRate = {
                rx: Math.max(0, currentNetwork.rx - this._network.rx) / dt,
                tx: Math.max(0, currentNetwork.tx - this._network.tx) / dt
            };
            DATA_CACHE.netHistoryRx.push(this._netRate.rx);
            DATA_CACHE.netHistoryTx.push(this._netRate.tx);
            if (DATA_CACHE.netHistoryRx.length > NET_HISTORY_MAX) DATA_CACHE.netHistoryRx.shift();
            if (DATA_CACHE.netHistoryTx.length > NET_HISTORY_MAX) DATA_CACHE.netHistoryTx.shift();
        }
        this._network = currentNetwork;

        if (!force) {
            if (this._page === "Dashboard" || this._page === "Desempenho") {
                this._refreshMetricViews(false);
            }
            if (this._page === "Desempenho") {
                this._refreshNetworkViews(false);
            }
            if (this._page === "Dashboard" || this._page === "Desempenho") {
                this._refreshClockAndUptime(false);
            }
        }
    },

    _fetchDisk: function() {
        if (DATA_CACHE.diskLoading) return;
        if (DATA_CACHE.disk && DATA_CACHE.disk.valid && Date.now() - DATA_CACHE.diskAt < DISK_REFRESH_MS) {
            this._disk = DATA_CACHE.disk;
            return;
        }
        DATA_CACHE.diskLoading = true;
        runAsync(["df", "-Pk", "/"], (output) => {
            DATA_CACHE.diskLoading = false;
            DATA_CACHE.disk = parseDiskStats(output);
            DATA_CACHE.diskAt = Date.now();
            let active = DATA_CACHE.activePanel;
            if (active && !active._removed) {
                active._disk = DATA_CACHE.disk;
                if (!active._paused && (active._page === "Dashboard" || active._page === "Desempenho")) {
                    active._refreshMetricViews(false);
                }
            }
        });
    },

    _fetchMedia: function(force) {
        if (DATA_CACHE.mediaLoading) return;
        if (!force && DATA_CACHE.mediaAt && Date.now() - DATA_CACHE.mediaAt < MEDIA_REFRESH_MS) {
            this._media = DATA_CACHE.media;
            return;
        }
        DATA_CACHE.mediaLoading = true;
        let request = ++this._mediaRequest;
        let format = [
            "{{playerName}}", "{{status}}", "{{title}}", "{{artist}}",
            "{{album}}", "{{mpris:length}}", "{{position}}", "{{mpris:artUrl}}"
        ].join(MEDIA_SEP);

        runAsync(["playerctl", "metadata", "--format", format], (output) => {
            DATA_CACHE.mediaLoading = false;
            if (request !== this._mediaRequest) return;
            let fields = output ? output.split(MEDIA_SEP) : [];
            let media = fields.length >= 8 ? {
                player: fields[0] || "",
                status: fields[1] || "",
                title: fields[2] || "",
                artist: fields[3] || "",
                album: fields[4] || "",
                duration: (Number(fields[5]) || 0) / 1000000,
                position: (Number(fields[6]) || 0) / 1000000,
                artUrl: fields.slice(7).join(MEDIA_SEP) || ""
            } : Object.assign({}, MEDIA_EMPTY);

            DATA_CACHE.media = media;
            DATA_CACHE.mediaAt = Date.now();
            let active = DATA_CACHE.activePanel;
            if (active && !active._removed) {
                active._media = media;
                active._mediaFetchedAt = DATA_CACHE.mediaAt;
                if (media.artUrl) {
                    active._fetchCover(media.artUrl);
                } else if (DATA_CACHE.coverUrl || DATA_CACHE.coverSmall) {
                    DATA_CACHE.coverUrl = "";
                    DATA_CACHE.coverLocalPath = "";
                    DATA_CACHE.coverSmall = null;
                    DATA_CACHE.coverLarge = null;
                    invalidateScallopSurfaces();
                }
                if (!active._paused && (active._page === "Dashboard" || active._page === "Mídia")) {
                    active._refreshMediaViews(false);
                }
                active._syncWaveAnimation();
            }
        });
    },

    _loadCoverPixbufs: function(path) {
        try {
            if (!path || !GLib.file_test(path, GLib.FileTest.EXISTS)) {
                DATA_CACHE.coverSmall = null;
                DATA_CACHE.coverLarge = null;
                invalidateScallopSurfaces();
                return false;
            }
            DATA_CACHE.coverSmall = scaleCoverPixbuf(path, 80);
            DATA_CACHE.coverLarge = scaleCoverPixbuf(path, 114);
            invalidateScallopSurfaces();
            return true;
        } catch (e) {
            DATA_CACHE.coverSmall = null;
            DATA_CACHE.coverLarge = null;
            invalidateScallopSurfaces();
            return false;
        }
    },

    _fetchCover: function(url) {
        if (!url) return;
        if (url === DATA_CACHE.coverUrl && DATA_CACHE.coverSmall) return;

        if (url.startsWith("file://")) {
            DATA_CACHE.coverUrl = url;
            try {
                let path = Gio.File.new_for_uri(url).get_path();
                DATA_CACHE.coverLocalPath = path || "";
                this._loadCoverPixbufs(DATA_CACHE.coverLocalPath);
                this._last.mediaKey = "";
                if (!this._removed && (this._page === "Dashboard" || this._page === "Mídia")) {
                    this._refreshMediaViews(true);
                }
            } catch (e) {
                DATA_CACHE.coverUrl = "";
                DATA_CACHE.coverSmall = null;
                DATA_CACHE.coverLarge = null;
            }
            return;
        }

        if (!url.startsWith("https://") && !url.startsWith("http://")) return;
        DATA_CACHE.coverUrl = url;
        let tmpPath = GLib.build_filenamev([GLib.get_tmp_dir(), "nekodash-cover.img"]);
        try {
            let proc = Gio.Subprocess.new(
                ["curl", "--fail", "--silent", "--location", "--max-time", "8", "--output", tmpPath, url],
                Gio.SubprocessFlags.STDERR_SILENCE
            );
            proc.wait_check_async(null, (p, result) => {
                try {
                    p.wait_check_finish(result);
                } catch (e) {
                    if (DATA_CACHE.coverUrl === url) DATA_CACHE.coverUrl = "";
                    return;
                }
                if (DATA_CACHE.coverUrl !== url) return;
                DATA_CACHE.coverLocalPath = tmpPath;
                this._loadCoverPixbufs(tmpPath);
                let active = DATA_CACHE.activePanel;
                if (active && !active._removed) {
                    active._last.mediaKey = "";
                    if (active._page === "Dashboard" || active._page === "Mídia") {
                        active._refreshMediaViews(true);
                    }
                }
            });
        } catch (e) {
            if (DATA_CACHE.coverUrl === url) DATA_CACHE.coverUrl = "";
        }
    },

    _fetchWeather: function(force) {
        if (DATA_CACHE.weatherLoading) return;
        if (!force && this._weather && Date.now() - DATA_CACHE.weatherAt < WEATHER_REFRESH_MS) return;
        DATA_CACHE.weatherAttemptAt = Date.now();
        let url = "https://api.open-meteo.com/v1/forecast" +
            "?latitude=" + WEATHER_CONFIG.latitude +
            "&longitude=" + WEATHER_CONFIG.longitude +
            "&current=temperature_2m,apparent_temperature,relative_humidity_2m,weather_code,wind_speed_10m,is_day" +
            "&daily=weather_code,temperature_2m_max,temperature_2m_min" +
            "&forecast_days=5" +
            "&timezone=" + encodeURIComponent(WEATHER_CONFIG.timezone);
        try {
            DATA_CACHE.weatherLoading = true;
            let proc = Gio.Subprocess.new(
                ["curl", "--fail", "--silent", "--show-error", "--max-time", "8", url],
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
            );
            proc.communicate_utf8_async(null, null, (p, result) => {
                DATA_CACHE.weatherLoading = false;
                try {
                    let [ok, stdout] = p.communicate_utf8_finish(result);
                    if (ok && stdout) {
                        let parsed = JSON.parse(stdout);
                        if (parsed && parsed.current) {
                            DATA_CACHE.weather = parsed;
                            DATA_CACHE.weatherAt = Date.now();
                            DATA_CACHE.weatherVersion++;
                        }
                    }
                } catch (e) {}
                let active = DATA_CACHE.activePanel;
                if (active && !active._removed) {
                    active._weather = DATA_CACHE.weather;
                    if (!active._paused && active._page === "Dashboard") {
                        active._refreshWeatherViews(false);
                    }
                }
            });
        } catch (e) {
            DATA_CACHE.weatherLoading = false;
        }
    },

    // ─────────────────────────────────────────────────────────────────────────
    // Página 1: Dashboard
    // ─────────────────────────────────────────────────────────────────────────

    _buildDashboardPage: function() {
        let body = box(false, "width: " + SHELL_INNER_W + "px; height: " + BODY_HEIGHT + "px; spacing: " + GAP + "px;");
        let left = box(true, "width: 528px; height: " + BODY_HEIGHT + "px; spacing: " + GAP + "px;");

        let topRow = box(false, "width: 528px; height: 124px; spacing: " + GAP + "px;");
        topRow.add_child(this._dashboardWeatherCard(212, 124));
        topRow.add_child(this._dashboardSessionCard(304, 124));
        left.add_child(topRow);

        let bottomRow = box(false, "width: 528px; height: 272px; spacing: " + GAP + "px;");
        bottomRow.add_child(this._dashboardClockCard(90, 272));
        bottomRow.add_child(this._dashboardCalendarCard(322, 272));
        bottomRow.add_child(this._dashboardGaugesCard(92, 272));
        left.add_child(bottomRow);

        body.add_child(left);
        body.add_child(this._dashboardPlayerCard(220, BODY_HEIGHT));
        return body;
    },

    _dashboardWeatherCard: function(w, h) {
        let c = exactCard(w, h, 14, 22, THEME.cardBg);
        let row = box(false, "spacing: 12px;");
        row.set_y_align(Clutter.ActorAlign.CENTER);
        row.set_x_align(Clutter.ActorAlign.CENTER);

        let iconArea = drawingArea(60, 60, (cr, aw, ah) => {
            let now = this._weather && this._weather.current;
            drawWeatherIcon(cr, aw, ah, now ? weatherKind(now.weather_code, now.is_day) : "partly", 2.3);
        });
        row.add_child(iconArea);

        let info = box(true, "width: 108px; spacing: 2px;");
        info.set_y_align(Clutter.ActorAlign.CENTER);
        let tempLabel = label("—°C", 25, THEME.textPrimary, "bold");
        let descLabel = label("Carregando…", 11, THEME.textSecondary, "normal", { width: 108, ellipsize: true });
        info.add_child(tempLabel);
        info.add_child(descLabel);
        row.add_child(info);

        let bin = new St.Bin({ width: w - 28, height: h - 28, x_align: St.Align.MIDDLE, y_align: St.Align.MIDDLE });
        bin.set_child(row);
        c.add_child(bin);

        this._weatherCardViews = { iconArea: iconArea, temperature: tempLabel, description: descLabel };
        return c;
    },

    _dashboardSessionCard: function(w, h) {
        let c = exactCard(w, h, 14, 22, THEME.cardBg);
        let row = box(false, "spacing: 12px;");
        row.set_y_align(Clutter.ActorAlign.CENTER);

        let avatarPixbuf = loadAvatarPixbuf();
        row.add_child(drawingArea(92, 92, (cr, aw, ah) => drawAvatarBadges(cr, aw, ah, avatarPixbuf)));

        let info = box(true, "width: 168px; spacing: 10px;");
        info.set_y_align(Clutter.ActorAlign.CENTER);

        let sessionPill = box(false, "padding: 6px 12px; border-radius: 13px; background-color: " + THEME.pillBg + "; spacing: 7px;");
        sessionPill.set_x_align(Clutter.ActorAlign.START);
        let pillIcon = drawingArea(12, 12, (cr) => {
            setColor(cr, THEME.rgb.textSecondary, 1);
            cr.setLineWidth(1.4);
            roundedRect(cr, 2.2, 5.2, 7.6, 5.6, 1.5); cr.stroke();
            cr.newPath(); cr.arc(6, 5.0, 2.3, Math.PI, 0); cr.stroke();
        });
        pillIcon.set_y_align(Clutter.ActorAlign.CENTER);
        sessionPill.add_child(pillIcon);
        let sessionName = label(desktopSessionName(), 12, THEME.textPrimary, "bold", { ellipsize: true });
        sessionName.set_y_align(Clutter.ActorAlign.CENTER);
        sessionPill.add_child(sessionName);
        info.add_child(sessionPill);

        let upLabel = label(uptimeText(), 12, "#c6c6cc", "normal", { width: 168, ellipsize: true });
        info.add_child(upLabel);
        this._uptimeViews.push(upLabel);

        row.add_child(info);
        let bin = new St.Bin({ width: w - 28, height: h - 28, x_align: St.Align.MIDDLE, y_align: St.Align.MIDDLE });
        bin.set_child(row);
        c.add_child(bin);
        return c;
    },

    _dashboardClockCard: function(w, h) {
        let now = new Date();
        let c = exactCard(w, h, 8, 22, THEME.cardBg);
        let stack = box(true, "spacing: 8px;");
        stack.set_x_align(Clutter.ActorAlign.CENTER);
        stack.set_y_align(Clutter.ActorAlign.CENTER);

        let hourLbl = label(String(now.getHours()).padStart(2, "0"), 30, THEME.accent, "bold");
        hourLbl.set_x_align(Clutter.ActorAlign.CENTER);
        let dots = drawingArea(34, 12, (cr, dw, dh) => {
            setColor(cr, THEME.rgb.accent, 0.92);
            [-9, 0, 9].forEach((dx) => {
                cr.newPath(); cr.arc(dw / 2 + dx, dh / 2, 2.3, 0, Math.PI * 2); cr.fill();
            });
        });
        dots.set_x_align(Clutter.ActorAlign.CENTER);
        let minLbl = label(String(now.getMinutes()).padStart(2, "0"), 30, THEME.accent, "bold");
        minLbl.set_x_align(Clutter.ActorAlign.CENTER);

        stack.add_child(hourLbl);
        stack.add_child(dots);
        stack.add_child(minLbl);

        let bin = new St.Bin({ width: w - 16, height: h - 16, x_align: St.Align.MIDDLE, y_align: St.Align.MIDDLE });
        bin.set_child(stack);
        c.add_child(bin);
        this._clockViews = { hour: hourLbl, minute: minLbl };
        return c;
    },

    _dashboardCalendarCard: function(w, h) {
        let pad = 14, innerW = w - pad * 2, cellW = 42;
        let c = exactCard(w, h, pad, 22, THEME.cardBg, "spacing: 6px;");

        let header = box(false, "width: " + innerW + "px; height: 26px;");
        let prevBtn = iconButton(28, 24, 12, "transparent", (cr, bw, bh) => drawControlIcon(cr, bw, bh, "chev-left"), () => {
            this._calMonth--;
            if (this._calMonth < 0) { this._calMonth = 11; this._calYear--; }
            this._updateCalendar();
        }, 185);
        let titleLbl = label("", 13, THEME.textPrimary, "bold", { align: "center", width: innerW - 56 });
        titleLbl.set_y_align(Clutter.ActorAlign.CENTER);
        let nextBtn = iconButton(28, 24, 12, "transparent", (cr, bw, bh) => drawControlIcon(cr, bw, bh, "chev-right"), () => {
            this._calMonth++;
            if (this._calMonth > 11) { this._calMonth = 0; this._calYear++; }
            this._updateCalendar();
        }, 185);
        header.add_child(prevBtn.button);
        header.add_child(titleLbl);
        header.add_child(nextBtn.button);
        c.add_child(header);

        let weekdays = ["dom.", "seg.", "ter.", "qua.", "qui.", "sex.", "sáb."];
        let weekRow = box(false, "width: " + innerW + "px; height: 22px; spacing: 0;");
        weekdays.forEach((d) => {
            let lbl = label(d, 10, "#c8c8ce", "bold", { align: "center", width: cellW });
            lbl.set_y_align(Clutter.ActorAlign.CENTER);
            weekRow.add_child(lbl);
        });
        c.add_child(weekRow);

        // 42 células persistentes atualizadas in-place (troca de mês instantânea!)
        let cells = [];
        let grid = box(true, "width: " + innerW + "px; spacing: 0;");
        for (let row = 0; row < 6; row++) {
            let rBox = box(false, "width: " + innerW + "px; height: 30px; spacing: 0;");
            for (let col = 0; col < 7; col++) {
                let slot = new St.Widget({ layout_manager: new Clutter.BinLayout(), width: cellW, height: 30 });
                let badge = drawingArea(30, 30, (cr, bw, bh) => drawScallopDayBadge(cr, bw, bh));
                badge.set_x_align(Clutter.ActorAlign.CENTER);
                badge.set_y_align(Clutter.ActorAlign.CENTER);
                badge.hide();

                let dayLbl = label("", 11, "#d8d8de", "bold", { align: "center" });
                dayLbl.set_x_align(Clutter.ActorAlign.CENTER);
                dayLbl.set_y_align(Clutter.ActorAlign.CENTER);

                slot.add_child(badge);
                slot.add_child(dayLbl);
                rBox.add_child(slot);
                cells.push({ badge: badge, label: dayLbl, state: "" });
            }
            grid.add_child(rBox);
        }
        c.add_child(grid);
        this._calViews = { title: titleLbl, cells: cells };
        this._updateCalendar();
        return c;
    },

    _updateCalendar: function() {
        if (!this._calViews) return;
        let today = new Date();
        let displayDate = new Date(this._calYear, this._calMonth, 1);
        let monthTitle = capitalize(displayDate.toLocaleDateString("pt-BR", { month: "long", year: "numeric" }).replace(" de ", " "));
        this._calViews.title.set_text(monthTitle);

        let firstDay = displayDate.getDay();
        let daysInMonth = new Date(this._calYear, this._calMonth + 1, 0).getDate();
        let daysInPrev = new Date(this._calYear, this._calMonth, 0).getDate();

        for (let i = 0; i < 42; i++) {
            let idx = i - firstDay + 1;
            let dayNum, inCurrent;
            if (idx < 1) { dayNum = daysInPrev + idx; inCurrent = false; }
            else if (idx > daysInMonth) { dayNum = idx - daysInMonth; inCurrent = false; }
            else { dayNum = idx; inCurrent = true; }

            let isToday = inCurrent &&
                this._calYear === today.getFullYear() &&
                this._calMonth === today.getMonth() &&
                dayNum === today.getDate();

            let cell = this._calViews.cells[i];
            cell.label.set_text(String(dayNum));
            let nextState = isToday ? "today" : inCurrent ? "cur" : "dim";
            if (cell.state !== nextState) {
                cell.state = nextState;
                if (isToday) {
                    cell.badge.show();
                    cell.label.set_style("font-size: 11px; color: " + THEME.onAccent + "; font-weight: bold; text-align: center;");
                } else if (inCurrent) {
                    cell.badge.hide();
                    cell.label.set_style("font-size: 11px; color: #d8d8de; font-weight: bold; text-align: center;");
                } else {
                    cell.badge.hide();
                    cell.label.set_style("font-size: 11px; color: " + THEME.textMuted + "; font-weight: normal; text-align: center;");
                }
            }
        }
    },

    _dashboardGaugesCard: function(w, h) {
        let c = exactCard(w, h, 8, 22, THEME.cardBg);
        let stack = box(true, "spacing: 10px;");
        stack.set_x_align(Clutter.ActorAlign.CENTER);
        stack.set_y_align(Clutter.ActorAlign.CENTER);

        ["cpu", "ram", "disk"].forEach((kind) => {
            let stackItem = new St.Widget({ layout_manager: new Clutter.BinLayout(), width: 74, height: 74, reactive: true });
            let area = drawingArea(74, 74, (cr, aw, ah) => {
                drawCircularGauge(cr, aw, ah, this._getMetricPercent(kind), kind, this._gaugeHover[kind], false);
            });
            let pctLbl = label(Math.round(this._getMetricPercent(kind)) + "%", 12, THEME.textPrimary, "bold", { align: "center" });
            pctLbl.set_x_align(Clutter.ActorAlign.CENTER);
            pctLbl.set_y_align(Clutter.ActorAlign.CENTER);
            pctLbl.hide();

            stackItem.add_child(area);
            stackItem.add_child(pctLbl);
            stackItem.connect("enter-event", () => {
                this._gaugeHover[kind] = true;
                pctLbl.set_text(Math.round(this._getMetricPercent(kind)) + "%");
                pctLbl.show();
                area.queue_repaint();
                return Clutter.EVENT_PROPAGATE;
            });
            stackItem.connect("leave-event", () => {
                this._gaugeHover[kind] = false;
                pctLbl.hide();
                area.queue_repaint();
                return Clutter.EVENT_PROPAGATE;
            });
            stack.add_child(stackItem);
            this._gaugeViews.push({ kind: kind, area: area, page: "Dashboard" });
            this._metricTexts.push({ kind: kind, label: pctLbl, isPercentOnly: true, page: "Dashboard" });
        });

        let bin = new St.Bin({ width: w - 16, height: h - 16, x_align: St.Align.MIDDLE, y_align: St.Align.MIDDLE });
        bin.set_child(stack);
        c.add_child(bin);
        return c;
    },

    _dashboardPlayerCard: function(w, h) {
        let pad = 14, innerW = w - pad * 2;
        let c = exactCard(w, h, pad, 22, THEME.cardBg, "spacing: 4px;");

        let artArea = drawingArea(innerW, 166, (cr, aw, ah) => {
            let pos = this._currentMediaPosition();
            let p = this._media.duration ? pos / this._media.duration : 0;
            drawScallopAlbumArt(cr, aw, ah, p, DATA_CACHE.coverSmall, false, this._wavePhase, this._media.status === "Playing");
        });
        c.add_child(artArea);

        let meta = box(true, "width: " + innerW + "px; spacing: 2px; padding-top: 4px;");
        let titleLbl = label("", 13, THEME.textPrimary, "bold", { align: "center", width: innerW, ellipsize: true });
        let artistLbl = label("", 11, "#7c7c84", "normal", { align: "center", width: innerW, ellipsize: true });
        let albumLbl = label("", 11, "#c2c2c8", "normal", { align: "center", width: innerW, ellipsize: true });
        meta.add_child(titleLbl);
        meta.add_child(artistLbl);
        meta.add_child(albumLbl);
        c.add_child(meta);

        let controls = box(false, "spacing: 8px; padding-top: 10px;");
        controls.set_x_align(Clutter.ActorAlign.CENTER);
        let prev = iconButton(38, 38, 19, THEME.controlBg, (cr, bw, bh) => drawControlIcon(cr, bw, bh, "prev"), () => {
            playerCommand("previous"); this._refreshMediaSoon();
        }, 225);
        let play = iconButton(58, 38, 15, THEME.accent, (cr, bw, bh) => drawControlIcon(cr, bw, bh, this._media.status === "Playing" ? "pause" : "play"), () => {
            playerCommand("play-pause"); this._refreshMediaSoon();
        }, 240);
        let next = iconButton(38, 38, 19, THEME.controlBg, (cr, bw, bh) => drawControlIcon(cr, bw, bh, "next"), () => {
            playerCommand("next"); this._refreshMediaSoon();
        }, 225);
        controls.add_child(prev.button);
        controls.add_child(play.button);
        controls.add_child(next.button);
        c.add_child(controls);

        let catArea = drawingArea(innerW, 82, (cr, cw, ch) => {
            drawBongoFrame(cr, cw, ch, this._bongoGif, this._media.status === "Playing");
        });
        c.add_child(catArea);

        this._mediaViews.push({
            page: "Dashboard", artArea: artArea, catArea: catArea,
            title: titleLbl, artist: artistLbl, album: albumLbl, playArea: play.area
        });
        return c;
    },

    // ─────────────────────────────────────────────────────────────────────────
    // Página 2: Mídia
    // ─────────────────────────────────────────────────────────────────────────

    _buildMediaPage: function() {
        let body = box(false, "width: " + SHELL_INNER_W + "px; height: " + BODY_HEIGHT + "px; spacing: " + GAP + "px;");

        let artCard = exactCard(310, BODY_HEIGHT, 18, 22, THEME.cardBg);
        let artArea = drawingArea(274, 280, (cr, aw, ah) => {
            let pos = this._currentMediaPosition();
            let p = this._media.duration ? pos / this._media.duration : 0;
            drawScallopAlbumArt(cr, aw, ah, p, DATA_CACHE.coverLarge, true, this._wavePhase, this._media.status === "Playing");
        });
        let artBin = new St.Bin({ width: 274, height: BODY_HEIGHT - 36, x_align: St.Align.MIDDLE, y_align: St.Align.MIDDLE });
        artBin.set_child(artArea);
        artCard.add_child(artBin);

        let infoW = 438, pad = 26, innerW = infoW - pad * 2;
        let infoCard = exactCard(infoW, BODY_HEIGHT, pad, 22, THEME.cardBg, "spacing: 14px;");

        let sourcePill = box(false, "padding: 5px 12px; border-radius: 12px; background-color: " + THEME.pillBg + ";");
        sourcePill.set_x_align(Clutter.ActorAlign.START);
        let sourceLbl = label("MPRIS", 10, THEME.textSecondary, "bold");
        sourcePill.add_child(sourceLbl);
        infoCard.add_child(sourcePill);

        let textStack = box(true, "spacing: 5px; padding-top: 8px;");
        let titleLbl = label("", 22, THEME.textPrimary, "bold", { width: innerW, ellipsize: true });
        let artistLbl = label("", 14, THEME.textSecondary, "normal", { width: innerW, ellipsize: true });
        let albumLbl = label("", 12, THEME.textMuted, "normal", { width: innerW, ellipsize: true });
        textStack.add_child(titleLbl);
        textStack.add_child(artistLbl);
        textStack.add_child(albumLbl);
        infoCard.add_child(textStack);

        let progArea = drawingArea(innerW, 24, (cr, pw, ph) => {
            let pos = this._currentMediaPosition();
            let p = this._media.duration ? pos / this._media.duration : 0;
            drawWavyLinearProgress(cr, pw, ph, p, this._wavePhase, this._media.status === "Playing");
        });
        infoCard.add_child(progArea);

        let timeRow = box(false, "width: " + innerW + "px;");
        let posLbl = label("0:00", 11, THEME.textSecondary, "bold", { width: Math.floor(innerW / 2) });
        let durLbl = label("0:00", 11, THEME.textMuted, "normal", { align: "right", width: Math.floor(innerW / 2) });
        timeRow.add_child(posLbl);
        timeRow.add_child(durLbl);
        infoCard.add_child(timeRow);

        let controls = box(false, "spacing: 14px; padding-top: 12px;");
        controls.set_x_align(Clutter.ActorAlign.CENTER);
        let prev = iconButton(46, 46, 23, THEME.controlBg, (cr, bw, bh) => drawControlIcon(cr, bw, bh, "prev"), () => {
            playerCommand("previous"); this._refreshMediaSoon();
        }, 225);
        let play = iconButton(76, 46, 18, THEME.accent, (cr, bw, bh) => drawControlIcon(cr, bw, bh, this._media.status === "Playing" ? "pause" : "play"), () => {
            playerCommand("play-pause"); this._refreshMediaSoon();
        }, 240);
        let next = iconButton(46, 46, 23, THEME.controlBg, (cr, bw, bh) => drawControlIcon(cr, bw, bh, "next"), () => {
            playerCommand("next"); this._refreshMediaSoon();
        }, 225);
        controls.add_child(prev.button);
        controls.add_child(play.button);
        controls.add_child(next.button);
        infoCard.add_child(controls);

        let catArea = drawingArea(innerW, 74, (cr, cw, ch) => {
            drawBongoFrame(cr, cw, ch, this._bongoGif, this._media.status === "Playing");
        });
        infoCard.add_child(catArea);

        body.add_child(artCard);
        body.add_child(infoCard);

        this._mediaViews.push({
            page: "Mídia", artArea: artArea, progArea: progArea, catArea: catArea,
            source: sourceLbl, title: titleLbl, artist: artistLbl, album: albumLbl,
            pos: posLbl, dur: durLbl, playArea: play.area
        });
        return body;
    },

    // ─────────────────────────────────────────────────────────────────────────
    // Página 3: Desempenho
    // ─────────────────────────────────────────────────────────────────────────

    _buildPerformancePage: function() {
        let body = box(true, "width: " + SHELL_INNER_W + "px; height: " + BODY_HEIGHT + "px; spacing: " + GAP + "px;");
        let topRow = box(false, "width: " + SHELL_INNER_W + "px; height: 256px; spacing: " + GAP + "px;");
        let specs = [
            { kind: "cpu", title: "PROCESSADOR", width: 245 },
            { kind: "ram", title: "MEMÓRIA", width: 246 },
            { kind: "disk", title: "DISCO  ·  /", width: 245 }
        ];
        specs.forEach((s) => {
            let c = exactCard(s.width, 256, 18, 22, THEME.cardBg, "spacing: 10px;");
            c.add_child(label(s.title, 10, THEME.textSecondary, "bold", { align: "center", width: s.width - 36 }));

            let gaugeStack = new St.Widget({ layout_manager: new Clutter.BinLayout(), width: 146, height: 146 });
            gaugeStack.set_x_align(Clutter.ActorAlign.CENTER);
            let gauge = drawingArea(146, 146, (cr, gw, gh) => {
                drawCircularGauge(cr, gw, gh, this._getMetricPercent(s.kind), s.kind, true, true);
            });
            let centerCol = box(true, "spacing: 2px;");
            centerCol.set_x_align(Clutter.ActorAlign.CENTER);
            centerCol.set_y_align(Clutter.ActorAlign.CENTER);
            let pctBig = label("0%", 26, THEME.textPrimary, "bold", { align: "center" });
            pctBig.set_x_align(Clutter.ActorAlign.CENTER);
            let subKind = label(s.kind === "cpu" ? "CPU" : s.kind === "ram" ? "RAM" : "DISCO", 10, THEME.textSecondary, "bold", { align: "center" });
            subKind.set_x_align(Clutter.ActorAlign.CENTER);
            centerCol.add_child(pctBig);
            centerCol.add_child(subKind);
            gaugeStack.add_child(gauge);
            gaugeStack.add_child(centerCol);
            c.add_child(gaugeStack);

            let detailLbl = label("", 11, "#c4c4ca", "normal", { align: "center", width: s.width - 36, ellipsize: true });
            c.add_child(detailLbl);

            this._gaugeViews.push({ kind: s.kind, area: gauge, page: "Desempenho" });
            this._metricTexts.push({ kind: s.kind, label: pctBig, isPercentOnly: true, page: "Desempenho" });
            this._metricTexts.push({ kind: s.kind, label: detailLbl, page: "Desempenho" });
            topRow.add_child(c);
        });
        body.add_child(topRow);

        let bottomRow = box(false, "width: " + SHELL_INNER_W + "px; height: 140px; spacing: " + GAP + "px;");
        let netCard = exactCard(468, 140, 18, 22, THEME.cardBg, "spacing: 6px;");
        let netTop = box(false, "width: 432px;");
        netTop.add_child(label("REDE EM TEMPO REAL", 10, THEME.textSecondary, "bold", { width: 170 }));
        let rxLbl = label("↓  0 B/s", 12, THEME.textPrimary, "bold", { align: "right", width: 130 });
        let txLbl = label("↑  0 B/s", 12, THEME.textSecondary, "bold", { align: "right", width: 130 });
        netTop.add_child(rxLbl);
        netTop.add_child(txLbl);
        netCard.add_child(netTop);
        let sparkArea = drawingArea(432, 74, (cr, sw, sh) => drawSparkline(cr, sw, sh, DATA_CACHE.netHistoryRx, DATA_CACHE.netHistoryTx));
        netCard.add_child(sparkArea);
        this._networkViews = { rx: rxLbl, tx: txLbl, spark: sparkArea };

        let sysCard = exactCard(280, 140, 18, 22, THEME.cardBg, "spacing: 8px;");
        sysCard.add_child(label("SISTEMA", 10, THEME.textSecondary, "bold"));
        sysCard.add_child(label(desktopSessionName() + " · Linux Mint", 15, THEME.textPrimary, "bold", { width: 244, ellipsize: true }));
        let upLbl = label(uptimeText(), 12, "#c6c6cc", "normal", { width: 244, ellipsize: true });
        this._uptimeViews.push(upLbl);
        sysCard.add_child(upLbl);
        sysCard.add_child(label("Kernel " + kernelVersion() + "  ·  " + GLib.get_host_name(), 11, THEME.textMuted, "normal", { width: 244, ellipsize: true }));

        bottomRow.add_child(netCard);
        bottomRow.add_child(sysCard);
        body.add_child(bottomRow);
        return body;
    },

    // ─────────────────────────────────────────────────────────────────────────
    // Página 4: Chrono (Assistente de Voz + Avatar PNGTuber/Cairo)
    // ─────────────────────────────────────────────────────────────────────────

    _resolveAssetDir: function() {
        if (this._assetDir && GLib.file_test(this._assetDir, GLib.FileTest.IS_DIR)) {
            return this._assetDir;
        }
        let fallback = GLib.build_filenamev([GLib.get_user_data_dir(), "cinnamon", "desklets", "nekodash-deskelet"]);
        return fallback;
    },

    _buildChronoPage: function() {
        if (!this._aiSprites) {
            this._aiSprites = loadChronoSprites(this._resolveAssetDir());
        }

        let body = box(false, "width: " + SHELL_INNER_W + "px; height: " + BODY_HEIGHT + "px; spacing: " + GAP + "px;");

        // ── Coluna esquerda (246×408, pad 16 → inner 214×376) ──
        let leftW = 246;
        let leftPad = 16;
        let leftInner = leftW - leftPad * 2;
        let avatarCard = exactCard(leftW, BODY_HEIGHT, leftPad, 22, THEME.cardBg, "spacing: 0px;");

        // Linha superior alinhada ao header da direita (28px)
        let statusBar = new St.Bin({ width: leftInner, height: 28, x_align: St.Align.MIDDLE, y_align: St.Align.MIDDLE });
        let statusPill = box(false, "padding: 3px 10px; border-radius: 11px; background-color: #202024; border: 1px solid rgba(255,255,255,0.05); spacing: 6px;");
        statusPill.set_y_align(Clutter.ActorAlign.CENTER);
        let dot = new St.Widget({ width: 6, height: 6 });
        dot.set_y_align(Clutter.ActorAlign.CENTER);
        dot.set_style("border-radius: 3px; background-color: " + THEME.textMuted + ";");
        let statusLbl = label("INICIANDO", 10, THEME.textSecondary, "bold");
        statusLbl.set_y_align(Clutter.ActorAlign.CENTER);
        statusPill.add_child(dot);
        statusPill.add_child(statusLbl);
        statusBar.set_child(statusPill);
        avatarCard.add_child(statusBar);

        avatarCard.add_child(new St.Widget({ width: 1, height: 6 }));

        // Palco do avatar (214×214)
        let avatarArea = drawingArea(leftInner, 214, (cr, aw, ah) => {
            drawChronoAvatar(cr, aw, ah, {
                state: this._aiState,
                mood: this._aiMood,
                smoothRms: this._aiSmoothRms,
                phase: this._aiPhase,
                blinkUntil: this._aiBlinkUntil,
                fidgetUntil: this._aiFidgetUntil,
                sprites: this._aiSprites
            });
        });
        avatarArea.set_x_align(Clutter.ActorAlign.CENTER);
        avatarCard.add_child(avatarArea);

        avatarCard.add_child(new St.Widget({ width: 1, height: 8 }));

        // Equalizador monocromático minimalista (214×26)
        let waveArea = drawingArea(leftInner, 26, (cr, ww, wh) => {
            drawAudioWave(cr, ww, wh, this._aiSmoothRms, this._aiPhase, this._aiState);
        });
        waveArea.set_x_align(Clutter.ActorAlign.CENTER);
        avatarCard.add_child(waveArea);

        avatarCard.add_child(new St.Widget({ width: 1, height: 6 }));

        // Micro-dica discreta (16px)
        let hintLbl = label("Espaço falar · Esc fechar", 10, THEME.textMuted, "normal", { align: "center", width: leftInner, ellipsize: true });
        avatarCard.add_child(hintLbl);

        // Espaçador flexível alinha o botão inferior exatamente na mesma linha do composer da direita!
        avatarCard.add_child(new St.Widget({ y_expand: true }));

        // Botão de voz (exatamente 176×38px externos, content-box respeitado)
        let micBtn = new St.Button({ reactive: true, can_focus: false });
        micBtn.set_x_align(Clutter.ActorAlign.CENTER);
        micBtn.set_style("width: 174px; height: 36px; border-radius: 19px; background-color: #26262a; border: 1px solid rgba(255,255,255,0.07); padding: 0;");
        let micRow = box(false, "spacing: 7px;");
        micRow.set_x_align(Clutter.ActorAlign.CENTER);
        micRow.set_y_align(Clutter.ActorAlign.CENTER);
        let micIcon = drawingArea(16, 16, (cr, iw, ih) => {
            let active = this._aiState === "listening" || this._aiState === "speaking" || this._aiState === "thinking" || this._aiState === "transcribing" || this._aiState === "acting" || this._aiState === "draining";
            drawMicIcon(cr, iw, ih, active);
        });
        let micText = label("Ouvir", 12, THEME.textPrimary, "bold");
        micRow.add_child(micIcon);
        micRow.add_child(micText);
        micBtn.set_child(micRow);
        attachHoverOpacity(micBtn, 232, 255);
        micBtn.connect("clicked", () => this._toggleChronoMic());
        avatarCard.add_child(micBtn);

        // ── Coluna direita (502×408, pad 16 → inner 470×376) ──
        let rightW = SHELL_INNER_W - leftW - GAP;
        let rightPad = 16;
        let rightInner = rightW - rightPad * 2;
        let chatCard = exactCard(rightW, BODY_HEIGHT, rightPad, 22, THEME.cardBg, "spacing: 0px;");

        // Header (470×28px exatos)
        let topBar = box(false, "width: " + rightInner + "px; height: 28px; spacing: 8px;");
        let titleLbl = label("CHRONO", 11, THEME.textPrimary, "bold");
        titleLbl.set_y_align(Clutter.ActorAlign.CENTER);

        let vSep = new St.Widget({ width: 1, height: 12 });
        vSep.set_y_align(Clutter.ActorAlign.CENTER);
        vSep.set_style("background-color: #2c2c32;");

        // Badge monocromático do modelo ativo (sem emojis genéricos)
        let modelPill = box(false, "padding: 2px 9px; border-radius: 9px; background-color: #222226; border: 1px solid rgba(255,255,255,0.06);");
        modelPill.set_y_align(Clutter.ActorAlign.CENTER);
        let modelLbl = label("Sonnet 5.5", 10, THEME.textSecondary, "bold", { ellipsize: true });
        modelPill.add_child(modelLbl);

        let spacer = new St.Widget({ x_expand: true });

        // Toggle monocromático NekoDash para "Chrono, acorde / dormir"
        let wakeBtn = new St.Button({ reactive: true, can_focus: false });
        wakeBtn.set_y_align(Clutter.ActorAlign.CENTER);
        wakeBtn.set_style("padding: 3px 9px; border-radius: 13px; background-color: #222226; border: 1px solid rgba(255,255,255,0.06);");
        let wakeRow = box(false, "spacing: 6px;");
        wakeRow.set_y_align(Clutter.ActorAlign.CENTER);
        let wakeSwitch = drawingArea(22, 12, (cr, sw, sh) => {
            let on = !!this._wakeEnabled;
            roundedRect(cr, 0.5, 0.5, sw - 1, sh - 1, (sh - 1) / 2);
            setColor(cr, on ? THEME.rgb.accent : THEME.rgb.track, on ? 0.95 : 1.0);
            cr.fill();
            let kx = on ? sw - 6 : 6;
            cr.newPath();
            cr.arc(kx, sh / 2, 3.8, 0, Math.PI * 2);
            setColor(cr, on ? THEME.rgb.onAccent : THEME.rgb.textSecondary, 1.0);
            cr.fill();
        });
        wakeSwitch.set_y_align(Clutter.ActorAlign.CENTER);
        let wakeLbl = label("Acordar", 10, THEME.textSecondary, "bold");
        wakeLbl.set_y_align(Clutter.ActorAlign.CENTER);
        wakeRow.add_child(wakeSwitch);
        wakeRow.add_child(wakeLbl);
        wakeBtn.set_child(wakeRow);
        attachHoverOpacity(wakeBtn, 224, 255);
        wakeBtn.connect("clicked", () => this._toggleWakeWord());

        // Botão circular vetorial para nova conversa (28×28)
        let newBtnObj = iconButton(28, 28, 14, "#242428", drawNewChatIcon, () => this._resetChronoSession(), 216);

        topBar.add_child(titleLbl);
        topBar.add_child(vSep);
        topBar.add_child(modelPill);
        topBar.add_child(spacer);
        topBar.add_child(wakeBtn);
        topBar.add_child(newBtnObj.button);
        chatCard.add_child(topBar);

        chatCard.add_child(new St.Widget({ width: 1, height: 9 }));

        // Hairline arquitetônica separando header e conversa (1px)
        let hDiv = new St.Widget({ width: rightInner, height: 1 });
        hDiv.set_style("background-color: #242428;");
        chatCard.add_child(hDiv);

        chatCard.add_child(new St.Widget({ width: 1, height: 8 }));

        // Feed editorial de mensagens (470×282px exatos)
        let scroll = new St.ScrollView({
            width: rightInner,
            height: 282,
            hscrollbar_policy: GtkPolicyNever(),
            vscrollbar_policy: GtkPolicyAutomatic()
        });
        scroll.set_style("width: " + rightInner + "px; height: 282px;");
        try {
            let vbar = scroll.get_vscroll_bar();
            if (vbar) vbar.set_style("width: 5px; padding: 0; margin: 0;");
        } catch (e) {}

        // content-box: 452 + padding(10+2) = 464px (deixa 6px livres para a scrollbar sem cortar bolhas!)
        let msgList = box(true, "width: " + (rightInner - 18) + "px; spacing: 8px; padding: 4px 10px 8px 2px;");
        scroll.add_actor(msgList);
        chatCard.add_child(scroll);

        chatCard.add_child(new St.Widget({ width: 1, height: 10 }));

        // Composer unificado pixel-perfect:
        // content-box: width (450) + padL (14) + padR (4) + border (2) = 470px EXATOS!
        //              height (28) + padT (4) + padB (4) + border (2) = 38px EXATOS!
        let composerInnerW = rightInner - 20;
        let composerBox = box(false,
            "width: " + composerInnerW + "px; height: 28px;" +
            " padding: 4px 4px 4px 14px; spacing: 8px;" +
            " border-radius: 19px; background-color: #222226;" +
            " border: 1px solid rgba(255,255,255,0.07);"
        );

        let entry = new St.Entry({
            hint_text: "Mensagem para a Chrono…",
            can_focus: true,
            reactive: true
        });
        entry.set_y_align(Clutter.ActorAlign.CENTER);
        // 414 + 8 (spacing) + 28 (sendBtn) = 450px EXATOS!
        entry.set_style(
            "width: " + (composerInnerW - 36) + "px; padding: 0; border: 0;" +
            " background-color: transparent; box-shadow: none;" +
            " color: " + THEME.textPrimary + "; font-size: 12px;"
        );
        entry.connect("button-press-event", () => {
            if (this._aiFocusCallback) this._aiFocusCallback(true);
            global.stage.set_key_focus(entry.clutter_text);
            return Clutter.EVENT_PROPAGATE;
        });
        entry.clutter_text.connect("activate", () => {
            this._submitChronoText();
        });

        let sendBtnObj = iconButton(28, 28, 14, THEME.accent, drawSendIcon, () => this._submitChronoText(), 235);
        sendBtnObj.button.set_y_align(Clutter.ActorAlign.CENTER);

        composerBox.add_child(entry);
        composerBox.add_child(sendBtnObj.button);
        chatCard.add_child(composerBox);

        body.add_child(avatarCard);
        body.add_child(chatCard);

        this._aiViews = {
            avatarArea: avatarArea,
            waveArea: waveArea,
            statusLbl: statusLbl,
            hintLbl: hintLbl,
            micBtn: micBtn,
            micIcon: micIcon,
            micText: micText,
            dot: dot,
            modelPill: modelPill,
            modelLbl: modelLbl,
            wakeBtn: wakeBtn,
            wakeSwitch: wakeSwitch,
            wakeLbl: wakeLbl,
            scroll: scroll,
            msgList: msgList,
            entry: entry,
            rightInner: rightInner
        };

        this._syncWakeToggleUi();
        this._syncModelPillUi();
        this._appendChronoNotice("Chrono pronta sob demanda. Fale livremente ou digite abaixo.");
        return body;
    },

    _setFocusCallback: function(cb) {
        this._aiFocusCallback = cb || null;
    },

    _setWakeApi: function(api) {
        this._wakeApi = api || null;
        this._wakeEnabled = !!(this._wakeApi && this._wakeApi.isEnabled && this._wakeApi.isEnabled());
        this._syncWakeToggleUi();
    },

    _toggleWakeWord: function() {
        let next = !this._wakeEnabled;
        if (this._wakeApi && this._wakeApi.setEnabled) {
            this._wakeEnabled = !!this._wakeApi.setEnabled(next);
        } else {
            this._wakeEnabled = next;
        }
        this._syncWakeToggleUi();
        this._appendChronoNotice(
            this._wakeEnabled
                ? 'Modo "Chrono, acorde / dormir" ligado.'
                : 'Modo "Chrono, acorde / dormir" desligado (0 MB em segundo plano).'
        );
    },

    _syncWakeToggleUi: function() {
        if (!this._aiViews || !this._aiViews.wakeBtn) return;
        let on = !!this._wakeEnabled;
        this._aiViews.wakeBtn.set_style(
            "padding: 3px 9px; border-radius: 13px; border: 1px solid " +
            (on ? "rgba(255,255,255,0.12)" : "rgba(255,255,255,0.05)") + ";" +
            " background-color: " + (on ? "#2b2b30" : "#202024") + ";"
        );
        this._aiViews.wakeLbl.set_style(
            "font-size: 10px; font-weight: bold; color: " + (on ? THEME.textPrimary : THEME.textSecondary) + ";"
        );
        this._aiViews.wakeSwitch.queue_repaint();
        if (this._aiViews.hintLbl) {
            this._aiViews.hintLbl.set_text(on ? "Chrono, acorde · dormir" : "Espaço falar · Esc fechar");
        }
    },

    openPage: function(name) {
        if (!name || PAGES.indexOf(name) === -1) return;
        if (this._page !== name) {
            this._switchPage(name, false);
        } else if (name === "Chrono") {
            this._onEnterChronoTab();
        }
    },

    _onEnterChronoTab: function() {
        if (this._aiProc) {
            // Reconecta se ainda estava encerrando uma tarefa anterior (`draining`)
            this._sendChronoCmd({ cmd: "cancel_drain" });
            if (this._aiState === "idle" || this._aiState === "draining") {
                this._sendChronoCmd({ cmd: "start_listen" });
            }
        } else {
            this._startChronoWorker();
        }
        this._syncChronoAnim();
        this._updateChronoStatusUi();
    },

    _onLeaveChronoTab: function() {
        if (this._aiFocusCallback) this._aiFocusCallback(false);
        this._stopChronoAnim();
        this._drainChronoWorker();
    },

    _startChronoWorker: function() {
        if (this._aiProc) return;
        let baseDir = this._resolveAssetDir();
        let workerPath = GLib.build_filenamev([baseDir, "ai-worker", "worker.py"]);
        if (!GLib.file_test(workerPath, GLib.FileTest.EXISTS)) {
            this._aiState = "error";
            this._updateChronoStatusUi();
            this._appendChronoNotice("Worker não encontrado em " + workerPath);
            return;
        }
        let venvPy = GLib.build_filenamev([baseDir, "ai-worker", ".venv", "bin", "python"]);
        let pyBin = GLib.file_test(venvPy, GLib.FileTest.IS_EXECUTABLE) ? venvPy : "python3";

        try {
            this._aiState = "booting";
            this._updateChronoStatusUi();
            let proc = Gio.Subprocess.new(
                [pyBin, workerPath],
                Gio.SubprocessFlags.STDIN_PIPE | Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE
            );
            this._aiProc = proc;
            this._aiStdin = proc.get_stdin_pipe();
            this._aiStdout = new Gio.DataInputStream({ base_stream: proc.get_stdout_pipe() });
            this._readChronoNextLine(proc, this._aiStdout);

            proc.wait_async(null, (p, result) => {
                try { p.wait_finish(result); } catch (e) {}
                if (this._aiProc === p) {
                    this._aiProc = null;
                    this._aiStdin = null;
                    this._aiStdout = null;
                    this._aiState = "offline";
                    this._aiRms = 0;
                    this._aiSmoothRms = 0;
                    this._stopChronoAnim();
                    this._updateChronoStatusUi();
                }
            });
        } catch (e) {
            this._aiProc = null;
            this._aiState = "error";
            this._updateChronoStatusUi();
            this._appendChronoNotice("Falha ao iniciar Chrono: " + e);
        }
    },

    _readChronoNextLine: function(proc, stream) {
        if (!stream || this._removed) return;
        stream.read_line_async(GLib.PRIORITY_DEFAULT, null, (s, result) => {
            let line = null;
            try {
                let [bytes] = s.read_line_finish(result);
                if (bytes === null) return;
                line = ByteArray.toString(bytes).trim();
            } catch (e) {
                return;
            }
            if (line && this._aiProc === proc) {
                try {
                    this._handleChronoEvent(JSON.parse(line));
                } catch (e) {}
            }
            if (this._aiProc === proc && !this._removed) {
                this._readChronoNextLine(proc, stream);
            }
        });
    },

    _sendChronoCmd: function(obj) {
        if (!this._aiStdin) return;
        try {
            let data = ByteArray.fromString(JSON.stringify(obj) + "\n");
            this._aiStdin.write_all(data, null);
            this._aiStdin.flush(null);
        } catch (e) {}
    },

    _drainChronoWorker: function() {
        if (!this._aiProc) return;
        this._sendChronoCmd({ cmd: "drain_and_shutdown" });
    },

    _syncModelPillUi: function() {
        if (!this._aiViews || !this._aiViews.modelLbl || !this._aiViews.modelPill) return;
        let name = this._aiModelShort || "Sonnet 5.5";
        let low = (this._aiModelFull || name).toLowerCase();
        let bg = "#222226";
        let border = "rgba(255,255,255,0.06)";
        let fg = THEME.textSecondary;
        if (low.indexOf("sonnet") !== -1 || low.indexOf("opus") !== -1 || low.indexOf("claude") !== -1) {
            bg = "#2a2a30";
            border = "rgba(216,216,220,0.16)";
            fg = THEME.textPrimary;
        } else if (low.indexOf("carbon") !== -1 || low.indexOf("neon") !== -1) {
            bg = "#28282e";
            border = "rgba(216,216,220,0.14)";
            fg = THEME.textPrimary;
        } else if (low.indexOf("local") !== -1) {
            bg = "#202024";
            border = "rgba(255,255,255,0.08)";
            fg = THEME.accent;
        }
        let suffix = (this._aiModelReason && this._aiModelReason !== "pronto" && this._aiModelReason !== "rápido" && this._aiModelReason !== "fixo" && this._aiModelReason !== "padrão")
            ? " · " + this._aiModelReason
            : "";
        this._aiViews.modelPill.set_style("padding: 2px 9px; border-radius: 9px; background-color: " + bg + "; border: 1px solid " + border + ";");
        this._aiViews.modelLbl.set_style("font-size: 10px; font-weight: bold; color: " + fg + ";");
        this._aiViews.modelLbl.set_text(name + suffix);
    },

    _handleChronoEvent: function(ev) {
        if (!ev || !ev.event) return;
        if (ev.event === "state") {
            let prev = this._aiState;
            this._aiState = ev.state || "idle";
            if (this._aiState !== "listening" && this._aiState !== "speaking") {
                this._aiRms = 0;
            }
            if (this._aiState === "idle" && prev !== "idle") {
                // Mostra a animação de pronta (fidget + brilhos) logo após pausar
                this._aiNextFidgetAt = Date.now() + 1800 + Math.random() * 1000;
            }
            this._updateChronoStatusUi();
            this._syncChronoAnim();
        } else if (ev.event === "model") {
            this._aiModelFull = ev.model || "";
            this._aiModelShort = ev.short || ev.model || "Auto";
            this._aiModelReason = ev.reason || "";
            this._syncModelPillUi();
        } else if (ev.event === "level") {
            this._aiRms = Math.max(0, Math.min(1, Number(ev.rms) || 0));
            this._aiRmsSource = ev.source || "";
        } else if (ev.event === "mood") {
            this._aiMood = ev.mood || "neutral";
            if (this._aiViews && !this._paused && this._page === "Chrono") {
                this._aiViews.avatarArea.queue_repaint();
            }
        } else if (ev.event === "transcript") {
            this._appendChronoMessage(ev.role === "user" ? "user" : "assistant", ev.text || "");
        } else if (ev.event === "action") {
            this._appendChronoAction(ev.summary || "Executando ação…");
        } else if (ev.event === "error") {
            this._appendChronoNotice(ev.message || "Erro desconhecido");
        }
    },

    _toggleChronoMic: function() {
        if (!this._aiProc) {
            this._startChronoWorker();
            return;
        }
        if (this._aiState === "listening") {
            this._sendChronoCmd({ cmd: "stop_listen" });
        } else if (this._aiState === "speaking" || this._aiState === "thinking" || this._aiState === "acting") {
            this._sendChronoCmd({ cmd: "cancel_turn" });
        } else {
            this._sendChronoCmd({ cmd: "start_listen" });
        }
    },

    _submitChronoText: function() {
        if (!this._aiViews || !this._aiViews.entry) return;
        let text = (this._aiViews.entry.get_text() || "").trim();
        if (!text) return;
        this._aiViews.entry.set_text("");
        if (!this._aiProc) this._startChronoWorker();
        this._sendChronoCmd({ cmd: "send_text", text: text });
    },

    _resetChronoSession: function() {
        if (this._aiViews && this._aiViews.msgList) {
            this._aiViews.msgList.destroy_all_children();
            this._aiMsgCount = 0;
        }
        this._aiMood = "happy";
        this._appendChronoNotice("Nova conversa iniciada (memória do seu perfil mantida).");
        if (this._aiProc) this._sendChronoCmd({ cmd: "new_session" });
    },

    _trimChronoMessages: function() {
        if (!this._aiViews || !this._aiViews.msgList) return;
        let children = this._aiViews.msgList.get_children();
        while (children.length > AI_MAX_MESSAGES) {
            children[0].destroy();
            children = this._aiViews.msgList.get_children();
        }
        this._aiMsgCount = children.length;
    },

    _scrollChronoBottom: function() {
        if (!this._aiViews || !this._aiViews.scroll) return;
        GLib.idle_add(GLib.PRIORITY_DEFAULT_IDLE, () => {
            if (!this._aiViews || !this._aiViews.scroll || this._removed) return GLib.SOURCE_REMOVE;
            try {
                let adj = this._aiViews.scroll.get_vscroll_bar().get_adjustment();
                if (adj) adj.set_value(adj.upper);
            } catch (e) {}
            return GLib.SOURCE_REMOVE;
        });
    },

    _appendChronoMessage: function(role, text) {
        if (!this._aiViews || !this._aiViews.msgList || !text) return;
        let isUser = role === "user";
        let listW = this._aiViews.rightInner - 22;
        let maxW = Math.floor(listW * (isUser ? 0.76 : 0.84));
        let row = box(true, "width: " + listW + "px;");
        let bubbleStyle = isUser
            ? ("padding: 8px 13px; border-radius: 15px; background-color: #2c2c32; max-width: " + maxW + "px;")
            : ("padding: 9px 13px; border-radius: 15px; background-color: #1f1f23; border: 1px solid rgba(255,255,255,0.055); max-width: " + maxW + "px;");
        let bubble = box(true, bubbleStyle);
        bubble.set_x_align(isUser ? Clutter.ActorAlign.END : Clutter.ActorAlign.START);

        let bodyLbl = new St.Label({ text: String(text) });
        bodyLbl.set_style("font-size: 12px; color: " + (isUser ? "#f0f0f5" : THEME.textPrimary) + ";");
        if (bodyLbl.clutter_text) {
            bodyLbl.clutter_text.set_line_wrap(true);
            bodyLbl.clutter_text.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR);
            bodyLbl.clutter_text.set_ellipsize(Pango.EllipsizeMode.NONE);
        }
        bubble.add_child(bodyLbl);
        row.add_child(bubble);
        this._aiViews.msgList.add_child(row);
        this._trimChronoMessages();
        this._scrollChronoBottom();
    },

    _appendChronoAction: function(summary) {
        if (!this._aiViews || !this._aiViews.msgList) return;
        let pill = box(false,
            "padding: 4px 10px; border-radius: 9px; spacing: 6px;" +
            " background-color: rgba(255,255,255,0.035); border: 1px solid rgba(255,255,255,0.05);"
        );
        pill.set_x_align(Clutter.ActorAlign.START);
        let icon = drawingArea(12, 12, drawActionIcon);
        icon.set_y_align(Clutter.ActorAlign.CENTER);
        let lbl = label(summary, 10, THEME.textSecondary, "normal");
        lbl.set_y_align(Clutter.ActorAlign.CENTER);
        pill.add_child(icon);
        pill.add_child(lbl);
        this._aiViews.msgList.add_child(pill);
        this._trimChronoMessages();
        this._scrollChronoBottom();
    },

    _appendChronoNotice: function(text) {
        if (!this._aiViews || !this._aiViews.msgList) return;
        let lbl = new St.Label({ text: String(text) });
        lbl.set_style("font-size: 10px; color: #686870; padding: 2px 4px;");
        if (lbl.clutter_text) {
            lbl.clutter_text.set_line_wrap(true);
            lbl.clutter_text.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR);
            lbl.clutter_text.set_ellipsize(Pango.EllipsizeMode.NONE);
        }
        this._aiViews.msgList.add_child(lbl);
        this._trimChronoMessages();
        this._scrollChronoBottom();
    },

    _updateChronoStatusUi: function() {
        if (!this._aiViews) return;
        let v = this._aiViews;
        let s = this._aiState;
        let map = {
            offline:      { text: "DESLIGADA",     dot: THEME.textMuted, btn: "Ativar",       active: false },
            booting:      { text: "INICIANDO",     dot: THEME.textSecondary, btn: "Aguarde…", active: false },
            idle:         { text: "PRONTA",        dot: THEME.accent,    btn: "Ouvir",        active: false },
            listening:    { text: "OUVINDO",       dot: "#e8e8ec",       btn: "Pausar",       active: true  },
            transcribing: { text: "ENTENDENDO",    dot: THEME.accent,    btn: "Cancelar",     active: true  },
            thinking:     { text: "PENSANDO",      dot: THEME.accent,    btn: "Cancelar",     active: true  },
            acting:       { text: "EXECUTANDO",    dot: "#e8e8ec",       btn: "Cancelar",     active: true  },
            speaking:     { text: "FALANDO",       dot: "#e8e8ec",       btn: "Interromper",  active: true  },
            draining:     { text: "FINALIZANDO",   dot: THEME.textSecondary, btn: "Cancelar", active: true  },
            error:        { text: "ATENÇÃO",       dot: "#d97378",       btn: "Tentar",       active: false }
        };
        let info = map[s] || map.idle;
        v.statusLbl.set_text(info.text);
        v.statusLbl.set_style("font-size: 10px; font-weight: bold; color: " + (info.active ? THEME.textPrimary : THEME.textSecondary) + ";");
        v.dot.set_style("border-radius: 3px; background-color: " + info.dot + ";");
        v.micText.set_text(info.btn);
        if (info.active) {
            v.micBtn.set_style(
                "width: 176px; height: 38px; border-radius: 19px; border: 0; padding: 0;" +
                " background-color: " + THEME.accent + ";"
            );
        } else {
            v.micBtn.set_style(
                "width: 174px; height: 36px; border-radius: 19px; border: 1px solid rgba(255,255,255,0.07); padding: 0;" +
                " background-color: #26262a;"
            );
        }
        v.micText.set_style("font-size: 12px; font-weight: bold; color: " + (info.active ? THEME.onAccent : THEME.textPrimary) + ";");
        v.micIcon.queue_repaint();
        v.avatarArea.queue_repaint();
        v.waveArea.queue_repaint();
    },

    _syncChronoAnim: function() {
        let shouldRun = !this._removed && !this._paused && this._page === "Chrono" && this._aiState !== "offline";
        if (shouldRun && !this._aiAnimTimer) {
            this._aiAnimTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, AI_ANIM_FRAME_MS, () => {
                if (this._removed || this._paused || this._page !== "Chrono" || this._aiState === "offline") {
                    this._aiAnimTimer = 0;
                    return GLib.SOURCE_REMOVE;
                }
                let now = Date.now();
                this._aiPhase = (this._aiPhase + 0.14) % (Math.PI * 200);
                // Suaviza RMS para lip-sync fluido sem tremedeira
                this._aiSmoothRms = this._aiSmoothRms * 0.45 + this._aiRms * 0.55;

                // Piscar aleatório natural
                if (now >= this._aiNextBlinkAt) {
                    this._aiBlinkUntil = now + 125;
                    let doubleBlink = Math.random() < 0.22;
                    this._aiNextBlinkAt = now + (doubleBlink ? 260 : (2400 + Math.random() * 2800));
                }
                // Fidgets naturais enquanto ociosa (pronta / sem ouvir)
                if (this._aiState === "idle" && now >= this._aiNextFidgetAt) {
                    this._aiFidgetUntil = now + 2200;
                    this._aiNextFidgetAt = now + 4800 + Math.random() * 2800;
                }

                if (this._aiViews) {
                    this._aiViews.avatarArea.queue_repaint();
                    this._aiViews.waveArea.queue_repaint();
                }
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!shouldRun && this._aiAnimTimer) {
            this._stopChronoAnim();
        }
    },

    _stopChronoAnim: function() {
        if (this._aiAnimTimer) {
            GLib.source_remove(this._aiAnimTimer);
            this._aiAnimTimer = 0;
        }
    },

    handleKeyPress: function(symbol) {
        if (this._page !== "Chrono") return false;
        if (this._aiViews && this._aiViews.entry) {
            let focus = global.stage.get_key_focus();
            if (focus === this._aiViews.entry || focus === this._aiViews.entry.clutter_text) {
                return false;
            }
        }
        if (symbol === Clutter.KEY_space) {
            this._toggleChronoMic();
            return true;
        }
        return false;
    },

    // ─────────────────────────────────────────────────────────────────────────
    // Atualizações incrementais com dirty-check
    // ─────────────────────────────────────────────────────────────────────────

    _getMetricPercent: function(kind) {
        if (kind === "cpu") return this._cpuValue || 0;
        if (kind === "ram") return this._mem ? this._mem.percent : 0;
        return this._disk.percent || 0;
    },

    _refreshClockAndUptime: function(force) {
        let now = new Date();
        let h = String(now.getHours()).padStart(2, "0");
        let m = String(now.getMinutes()).padStart(2, "0");
        if (this._clockViews && (force || h !== this._last.hour || m !== this._last.minute)) {
            this._last.hour = h;
            this._last.minute = m;
            this._clockViews.hour.set_text(h);
            this._clockViews.minute.set_text(m);
        }
        if (this._uptimeViews && this._uptimeViews.length) {
            let up = uptimeText();
            if (force || up !== this._last.uptime) {
                this._last.uptime = up;
                this._uptimeViews.forEach((lbl) => lbl.set_text(up));
            }
        }
    },

    _refreshMetricViews: function(force) {
        let cpu = Math.round(this._cpuValue || 0);
        let ram = Math.round(this._mem ? this._mem.percent : 0);
        let disk = Math.round(this._disk.percent || 0);
        let changed = {
            cpu: force || cpu !== this._last.cpu,
            ram: force || ram !== this._last.ram,
            disk: force || disk !== this._last.disk
        };
        this._last.cpu = cpu;
        this._last.ram = ram;
        this._last.disk = disk;

        this._gaugeViews.forEach((g) => {
            if (g.page === this._page && changed[g.kind]) g.area.queue_repaint();
        });
        this._metricTexts.forEach((entry) => {
            if (entry.page !== this._page) return;
            if (!force && !changed[entry.kind] && entry.kind !== "cpu") return;
            if (entry.isPercentOnly) {
                entry.label.set_text(Math.round(this._getMetricPercent(entry.kind)) + "%");
            } else if (entry.kind === "cpu") {
                entry.label.set_text(loadAvgText());
            } else if (entry.kind === "ram") {
                entry.label.set_text(formatBytes(this._mem.used * 1024) + " / " + formatBytes(this._mem.total * 1024));
            } else {
                entry.label.set_text(this._disk.used + " / " + this._disk.total);
            }
        });
    },

    _refreshNetworkViews: function(force) {
        if (!this._networkViews) return;
        let rx = Math.round(this._netRate.rx);
        let tx = Math.round(this._netRate.tx);
        if (!force && rx === this._last.rx && tx === this._last.tx) return;
        this._last.rx = rx;
        this._last.tx = tx;
        this._networkViews.rx.set_text("↓  " + formatBytes(rx) + "/s");
        this._networkViews.tx.set_text("↑  " + formatBytes(tx) + "/s");
        this._networkViews.spark.queue_repaint();
    },

    _currentMediaPosition: function() {
        let m = this._media || MEDIA_EMPTY;
        if (!m.duration) return m.position || 0;
        if (m.status !== "Playing" || !this._mediaFetchedAt) {
            return Math.max(0, Math.min(m.duration, m.position || 0));
        }
        let elapsed = Math.max(0, (Date.now() - this._mediaFetchedAt) / 1000);
        return Math.max(0, Math.min(m.duration, (m.position || 0) + elapsed));
    },

    _syncWaveAnimation: function() {
        let shouldRun = !this._removed &&
            !this._paused &&
            this._media &&
            this._media.status === "Playing" &&
            (this._page === "Dashboard" || this._page === "Mídia");

        if (shouldRun && !this._waveTimer) {
            this._waveTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, WAVE_FRAME_MS, () => {
                if (this._removed || this._paused || !this._media || this._media.status !== "Playing" ||
                    (this._page !== "Dashboard" && this._page !== "Mídia")) {
                    this._waveTimer = 0;
                    return GLib.SOURCE_REMOVE;
                }
                this._wavePhase = (this._wavePhase + WAVE_PHASE_STEP) % (Math.PI * 2);
                let pos = this._currentMediaPosition();
                let posSec = Math.floor(pos);
                let updateSec = posSec !== this._last.mediaPosSec;
                if (updateSec) this._last.mediaPosSec = posSec;

                for (let i = 0; i < this._mediaViews.length; i++) {
                    let v = this._mediaViews[i];
                    if (v.page !== this._page) continue;
                    if (v.artArea) v.artArea.queue_repaint();
                    if (v.progArea) v.progArea.queue_repaint();
                    if (updateSec && v.pos) v.pos.set_text(formatTime(pos));
                }
                return GLib.SOURCE_CONTINUE;
            });
        } else if (!shouldRun && this._waveTimer) {
            GLib.source_remove(this._waveTimer);
            this._waveTimer = 0;
        }
        this._syncCatAnimation();
    },

    _syncCatAnimation: function() {
        let gif = this._bongoGif;
        if (!gif || !gif.anim || gif.anim.is_static_image()) return;

        let shouldRun = !this._removed &&
            !this._paused &&
            this._media &&
            this._media.status === "Playing" &&
            (this._page === "Dashboard" || this._page === "Mídia");

        if (shouldRun && !this._catTimer) {
            let nextDelay = () => {
                let d = 120;
                try {
                    let raw = gif.iter.get_delay_time();
                    if (raw > 0) d = Math.max(60, Math.min(500, raw + 5));
                } catch (e) {}
                return d;
            };
            let tick = () => {
                this._catTimer = 0;
                if (this._removed || this._paused || !this._media || this._media.status !== "Playing" ||
                    (this._page !== "Dashboard" && this._page !== "Mídia")) {
                    return GLib.SOURCE_REMOVE;
                }
                let changed = false;
                try {
                    changed = gif.iter.advance(null);
                } catch (e) {
                    return GLib.SOURCE_REMOVE;
                }
                if (changed) {
                    for (let i = 0; i < this._mediaViews.length; i++) {
                        let v = this._mediaViews[i];
                        if (v.page === this._page && v.catArea) v.catArea.queue_repaint();
                    }
                }
                this._catTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, nextDelay(), tick);
                return GLib.SOURCE_REMOVE;
            };
            this._catTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, nextDelay(), tick);
        } else if (!shouldRun && this._catTimer) {
            GLib.source_remove(this._catTimer);
            this._catTimer = 0;
            try { gif.iter = gif.anim.get_iter(null); } catch (e) {}
            for (let i = 0; i < this._mediaViews.length; i++) {
                let v = this._mediaViews[i];
                if (v.page === this._page && v.catArea) v.catArea.queue_repaint();
            }
        }
    },

    _refreshMediaViews: function(force) {
        if (!this._mediaViews.length) return;
        let m = this._media || MEDIA_EMPTY;
        let pos = this._currentMediaPosition();
        let key = [m.title, m.artist, m.album, m.status, m.player, DATA_CACHE.coverUrl].join("\0");
        let prog = m.duration ? pos / m.duration : 0;
        let progBucket = Math.round(prog * 200); // só repinta a cada ~0.5%

        let metaChanged = force || key !== this._last.mediaKey;
        let progChanged = force || progBucket !== this._last.mediaProgBucket;
        if (!metaChanged && !progChanged) return;
        this._last.mediaKey = key;
        this._last.mediaProgBucket = progBucket;
        this._last.mediaPosSec = Math.floor(pos);

        this._mediaViews.forEach((v) => {
            if (v.page !== this._page) return;
            if (metaChanged) {
                if (v.title) v.title.set_text(m.title || "Nada tocando");
                if (v.artist) v.artist.set_text(m.artist || "Spotify / player MPRIS");
                if (v.album) v.album.set_text(m.album || (m.player ? capitalize(m.player) : "Sem faixa ativa"));
                if (v.source) v.source.set_text(m.player ? m.player.toUpperCase() : "MPRIS");
                if (v.dur) v.dur.set_text(formatTime(m.duration));
                if (v.playArea) v.playArea.queue_repaint();
                if (v.catArea) v.catArea.queue_repaint();
            }
            if (progChanged || metaChanged) {
                if (v.pos) v.pos.set_text(formatTime(pos));
                if (v.artArea) v.artArea.queue_repaint();
                if (v.progArea) v.progArea.queue_repaint();
            }
        });
    },

    _refreshWeatherViews: function(force) {
        if (!force && DATA_CACHE.weatherVersion === this._last.weatherVersion) return;
        this._last.weatherVersion = DATA_CACHE.weatherVersion;
        let now = this._weather && this._weather.current;

        if (this._weatherCardViews && (force || this._page === "Dashboard")) {
            let wc = this._weatherCardViews;
            wc.temperature.set_text(now ? Math.round(now.temperature_2m) + "°C" : "—°C");
            wc.description.set_text(now ? weatherDescription(now.weather_code) : "Carregando…");
            wc.iconArea.queue_repaint();
        }
    },

    _refreshMediaSoon: function() {
        if (this._mediaSoonTimer) GLib.source_remove(this._mediaSoonTimer);
        this._mediaSoonTimer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            this._mediaSoonTimer = 0;
            if (!this._removed && !this._paused) this._fetchMedia(true);
            return GLib.SOURCE_REMOVE;
        });
    },

    _schedule: function() {
        if (this._timer || this._removed || this._paused) return;
        this._timer = GLib.timeout_add(GLib.PRIORITY_DEFAULT, REFRESH_MS, () => {
            this._timer = 0;
            if (this._removed || this._paused) return GLib.SOURCE_REMOVE;
            let now = Date.now();
            this._updateStats(false);
            this._fetchMedia(false);
            if (now - DATA_CACHE.diskAt >= DISK_REFRESH_MS) this._fetchDisk();
            if (DATA_CACHE.weather) {
                if (now - DATA_CACHE.weatherAt >= WEATHER_REFRESH_MS) this._fetchWeather(true);
            } else if (now - DATA_CACHE.weatherAttemptAt >= WEATHER_RETRY_MS) {
                this._fetchWeather(true);
            }
            this._schedule();
            return GLib.SOURCE_REMOVE;
        });
    },

    onClose: function() {
        this._paused = true;
        if (this._timer) { GLib.source_remove(this._timer); this._timer = 0; }
        if (this._mediaSoonTimer) { GLib.source_remove(this._mediaSoonTimer); this._mediaSoonTimer = 0; }
        if (this._waveTimer) { GLib.source_remove(this._waveTimer); this._waveTimer = 0; }
        if (this._catTimer) { GLib.source_remove(this._catTimer); this._catTimer = 0; }
        this._stopChronoAnim();
        this._drainChronoWorker();
    },

    onOpen: function(targetPage) {
        if (this._removed) return;
        this._paused = false;
        DATA_CACHE.activePanel = this;
        this._updateStats(true);
        this._refreshMetricViews(true);
        this._refreshClockAndUptime(true);
        this._refreshNetworkViews(true);
        this._refreshMediaViews(true);
        this._refreshWeatherViews(true);
        if (targetPage && PAGES.indexOf(targetPage) !== -1 && this._page !== targetPage) {
            this._switchPage(targetPage, true);
        } else {
            if (this._page === "Dashboard" && this._calViews) this._updateCalendar();
            if (this._page === "Chrono") this._onEnterChronoTab();
        }
        this._fetchMedia(true);
        this._fetchDisk();
        this._fetchWeather(false);
        this._schedule();
        this._syncWaveAnimation();
    },

    on_desklet_removed: function() {
        this._removed = true;
        this.onClose();
        invalidateScallopSurfaces();
        if (DATA_CACHE.activePanel === this) DATA_CACHE.activePanel = null;
    }
};

function GtkPolicyNever() {
    try { return imports.gi.Gtk.PolicyType.NEVER; } catch (e) { return 2; }
}

function GtkPolicyAutomatic() {
    try { return imports.gi.Gtk.PolicyType.AUTOMATIC; } catch (e) { return 1; }
}

function main(metadata, orientation, panelHeight, instanceId) {
    return new MintIsland(metadata, orientation, panelHeight, instanceId);
}

function createPanel(closeHandler, assetDir) {
    let panel = Object.create(MintIsland.prototype);
    panel._setupPanel(closeHandler, assetDir);
    return panel;
}
