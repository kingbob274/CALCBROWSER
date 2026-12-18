
"use strict";

// ==========================================
// CALCBROWSER HOST
// TI-84 Plus CE - WebUSB
// USB ID: 0451:E008
// Interface: 0
// Bulk OUT: 2
// Bulk IN: 1
// ==========================================

const $ = id => document.getElementById(id);

let device = null;
let connected = false;
let interfaceClaimed = false;
let bufferSize = 0;
let currentPage = null;

const DEFAULT_RELAY =
    "https://calcbrowser-relay.kingbob6188.workers.dev";

// ==========================================
// LOGGING
// ==========================================

function log(message) {
    const area = $("log");
    const time = new Date().toLocaleTimeString();

    if (area) {
        area.textContent += `[${time}] ${message}\n`;
        area.scrollTop = area.scrollHeight;
    }

    console.log("[CALCBROWSER]", message);
}

function setUsbStatus(message) {
    if ($("usb-status")) {
        $("usb-status").textContent = message;
    }
}

function setPageStatus(message) {
    if ($("page-status")) {
        $("page-status").textContent = message;
    }
}

function hex(bytes) {
    return Array.from(bytes)
        .map(b => b.toString(16).padStart(2, "0"))
        .join(" ").toUpperCase();
}

function read32(bytes, offset) {
    return (
        bytes[offset] * 0x1000000 +
        bytes[offset + 1] * 0x10000 +
        bytes[offset + 2] * 0x100 +
        bytes[offset + 3]
    );
}

// ==========================================
// USB DIAGNOSTICS
// ==========================================

function showUsbDiagnostics() {
    if (!device || !device.configuration) {
        if ($("usb-details")) {
            $("usb-details").textContent =
                "No USB configuration available.";
        }
        return;
    }

    const lines = [];

    lines.push("Product: " + device.productName);
    lines.push("Vendor ID: 0x" +
        device.vendorId.toString(16).toUpperCase());
    lines.push("Product ID: 0x" +
        device.productId.toString(16).toUpperCase());

    lines.push("");
    lines.push("Configuration: " +
        device.configuration.configurationValue);

    for (const iface of device.configuration.interfaces) {
        lines.push("");
        lines.push("Interface: " + iface.interfaceNumber);
        lines.push("Claimed: " + iface.claimed);

        for (const alt of iface.alternates) {
            lines.push("Alternate setting: " +
                alt.alternateSetting);

            for (const ep of alt.endpoints) {
                lines.push(
                    "Endpoint " + ep.endpointNumber +
                    " | " + ep.direction +
                    " | " + ep.type +
                    " | " + ep.packetSize + " bytes"
                );
            }
        }
    }

    if ($("usb-details")) {
        $("usb-details").textContent = lines.join("\n");
    }
}

// ==========================================
// USB RAW PACKETS
// ==========================================

async function sendRawPacket(bytes) {
    if (!device || !device.opened) {
        throw new Error("USB device is not open.");
    }

    const result = await device.transferOut(2, bytes);

    if (result.status !== "ok") {
        throw new Error(
            "USB send failed: " + result.status
        );
    }

    log("USB OUT: " + hex(bytes));
}

async function receiveRawPacket() {
    if (!device || !device.opened) {
        throw new Error("USB device is not open.");
    }

    const result = await device.transferIn(1, 64);

    if (result.status !== "ok" || !result.data) {
        throw new Error("USB receive failed.");
    }

    const bytes = new Uint8Array(
        result.data.buffer,
        result.data.byteOffset,
        result.data.byteLength
    );

    if (bytes.length < 5) {
        throw new Error("USB packet is too short.");
    }

    const declaredLength = read32(bytes, 0);
    const packetType = bytes[4];

    if (bytes.length < declaredLength + 5) {
        throw new Error(
            "Incomplete USB packet. Expected " +
            (declaredLength + 5) +
            " bytes, received " + bytes.length
        );
    }

    log("USB IN: " + hex(bytes));

    return {
        bytes,
        length: declaredLength,
        type: packetType,
        payload: bytes.slice(5, 5 + declaredLength)
    };
}

// ==========================================
// BUFFER NEGOTIATION
// ==========================================

async function negotiateBuffer() {
    log("Starting buffer negotiation...");

    const request = new Uint8Array([
        0x00, 0x00, 0x00, 0x04,
        0x01, 0x00, 0x00, 0x04, 0x00
    ]);

    log("Sending buffer request: " + hex(request));

    await sendRawPacket(request);

    log("Waiting for calculator response...");

    const response = await receiveRawPacket();

    if (response.type !== 2 || response.length !== 4) {
        throw new Error(
            "Unexpected buffer response. Type: " +
            response.type +
            ", length: " + response.length
        );
    }

    bufferSize = read32(response.payload, 0);

    if (!bufferSize || bufferSize > 65536) {
        throw new Error(
            "Invalid buffer size: " + bufferSize
        );
    }

    log("Buffer negotiation successful.");
    log("Allocated buffer: " + bufferSize + " bytes.");

    return bufferSize;
}

// ==========================================
// CONNECT USB
// ==========================================

async function connectUsb() {
    if (!navigator.usb) {
        setUsbStatus("WebUSB unavailable.");
        log("ERROR: WebUSB is not supported by this browser.");
        return;
    }

    try {
        if (device && device.opened) {
            await disconnectUsb();
        }

        setUsbStatus("Waiting for calculator...");
        log("Opening TI-84 Plus CE USB selector...");

        device = await navigator.usb.requestDevice({
            filters: [{
                vendorId: 0x0451,
                productId: 0xE008
            }]
        });

        log("Selected: " +
            (device.productName || "TI-84 Plus CE"));

        await device.open();
        log("USB device opened.");

        if (!device.configuration) {
            await device.selectConfiguration(1);
            log("USB configuration selected.");
        }

        showUsbDiagnostics();

        await device.claimInterface(0);
        interfaceClaimed = true;

        log("USB interface 0 claimed.");

        if ($("usb-name")) {
            $("usb-name").textContent =
                device.productName || "TI-84 Plus CE";
        }

        connected = true;

        if ($("disconnect-usb")) {
            $("disconnect-usb").disabled = false;
        }

        setUsbStatus("USB connected. Negotiating buffer...");

        showUsbDiagnostics();

        const size = await negotiateBuffer();

        setUsbStatus(
            "USB connected. Buffer: " + size + " bytes."
        );

        log("USB connection and buffer negotiation completed.");

        log(
            "Page transfer is not enabled yet; " +
            "the remaining TI protocol must be implemented."
        );

    } catch (error) {
        log("USB CONNECTION ERROR: " + error.message);

        setUsbStatus("Connection failed: " + error.message);

        await disconnectUsb();
    }
}

// ==========================================
// DISCONNECT USB
// ==========================================

async function disconnectUsb() {
    try {
        if (device && device.opened) {
            if (interfaceClaimed) {
                await device.releaseInterface(0);
                interfaceClaimed = false;
            }

            await device.close();
        }
    } catch (error) {
        log("USB disconnect note: " + error.message);
    }

    device = null;
    connected = false;
    bufferSize = 0;

    if ($("usb-name")) {
        $("usb-name").textContent = "—";
    }

    if ($("disconnect-usb")) {
        $("disconnect-usb").disabled = true;
    }

    if ($("usb-details")) {
        $("usb-details").textContent = "No device selected.";
    }

    setUsbStatus("Not connected.");

    log("USB disconnected.");
}

// ==========================================
// RELAY CONFIGURATION
// ==========================================

function loadRelay() {
    let saved = "";

    try {
        saved = localStorage.getItem("calcbrowser_relay") || "";
    } catch {}

    if ($("relay-url")) {
        $("relay-url").value = saved || DEFAULT_RELAY;
    }

    if ($("relay-status")) {
        $("relay-status").textContent = saved
            ? "Saved service URL: " + saved
            : "Default service loaded. Click Use service.";
    }
}

function saveRelay() {
    const input = $("relay-url");

    if (!input) return;

    const value = input.value.trim();

    try {
        const parsed = new URL(value);

        if (parsed.protocol !== "https:") {
            throw new Error("HTTPS is required.");
        }

        localStorage.setItem("calcbrowser_relay", value);

        $("relay-status").textContent =
            "Service URL configured: " + value;

        log("Page-conversion service configured.");

    } catch (error) {
        $("relay-status").textContent =
            "Invalid service URL.";

        log("RELAY ERROR: " + error.message);
    }
}

// ==========================================
// PAGE PACKET PREVIEW
// ==========================================

function makePagePacket(page) {
    const title = (page.title || "Untitled")
        .replace(/[\r\n\t]/g, " ")
        .slice(0, 100);

    const source = (page.text || "")
        .replace(/[^\x20-\x7E]/g, " ")
        .replace(/\s+/g, " ")
        .trim();

    const lines = [];

    for (let i = 0; i < source.length; i += 90) {
        lines.push(source.slice(i, i + 90));
    }

    const packet = [
        "BEGIN",
        "TITLE\t" + title,
        ...lines.map(line => "LINE\t" + line),
        "END"
    ].join("\n");

    if ($("packet")) {
        $("packet").value = packet;
    }

    if ($("copy-packet")) {
        $("copy-packet").disabled = false;
    }

    return packet;
}

// ==========================================
// FETCH WEBPAGE
// ==========================================

async function fetchPage(url) {
    const relay = $("relay-url")?.value.trim();

    if (!relay) {
        setPageStatus("Enter a relay URL first.");
        return;
    }

    try {
        const relayURL = new URL(relay);

        relayURL.searchParams.set("url", url);

        setPageStatus("Fetching page...");

        log("Fetching: " + url);

        const response = await fetch(relayURL.href);

        if (!response.ok) {
            throw new Error("HTTP " + response.status);
        }

        const data = await response.json();

        if (data.error) {
            throw new Error(data.error);
        }

        if (typeof data.text !== "string") {
            throw new Error("Invalid relay response.");
        }

        currentPage = {
            title: data.title || url,
            text: data.text,
            links: Array.isArray(data.links) ? data.links : []
        };

        if ($("page-title")) {
            $("page-title").value = currentPage.title;
        }

        if ($("page-text")) {
            $("page-text").value = currentPage.text;
        }

        if ($("page-links")) {
            $("page-links").value =
                currentPage.links.map(link =>
                    typeof link === "string"
                        ? link
                        : `${link.title} — ${link.url}`
                ).join("\n");
        }

        makePagePacket(currentPage);

        if ($("copy-page")) {
            $("copy-page").disabled = false;
        }

        if ($("download-page")) {
            $("download-page").disabled = false;
        }

        setPageStatus("Page loaded successfully.");

        log("Page title: " + currentPage.title);
        log("Received " + currentPage.text.length + " characters.");

    } catch (error) {
        setPageStatus("Page loading failed.");

        log("PAGE ERROR: " + error.message);
    }
}

// ==========================================
// SEARCH / OPEN
// ==========================================

function getSearchURL(query) {
    try {
        const parsed = new URL(query);

        if (
            parsed.protocol === "https:" ||
            parsed.protocol === "http:"
        ) {
            return parsed.href;
        }
    } catch {}

    return "https://www.google.com/search?q=" +
        encodeURIComponent(query);
}

// ==========================================
// COPY / DOWNLOAD
// ==========================================

async function copyText(value, label) {
    try {
        await navigator.clipboard.writeText(value);
        log(label + " copied.");
    } catch (error) {
        log("COPY ERROR: " + error.message);
    }
}

function downloadText(filename, content) {
    const blob = new Blob([content], {
        type: "text/plain;charset=utf-8"
    });

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download = filename;
    link.click();

    URL.revokeObjectURL(url);

    log("Download started: " + filename);
}

// ==========================================
// INTERFACE SETUP
// ==========================================

function setup() {
    $("connect-usb")?.addEventListener(
        "click",
        connectUsb
    );

    $("disconnect-usb")?.addEventListener(
        "click",
        disconnectUsb
    );

    $("save-relay")?.addEventListener(
        "click",
        saveRelay
    );

    $("search-form")?.addEventListener("submit", event => {
        event.preventDefault();

        const query = $("query")?.value.trim();

        if (query) {
            fetchPage(getSearchURL(query));
        }
    });

    $("open-google")?.addEventListener("click", () => {
        fetchPage("https://www.google.com");
    });

    $("copy-page")?.addEventListener("click", () => {
        copyText(
            $("page-text")?.value || "",
            "Page text"
        );
    });

    $("copy-packet")?.addEventListener("click", () => {
        copyText(
            $("packet")?.value || "",
            "Calculator packet"
        );
    });

    $("download-page")?.addEventListener("click", () => {
        downloadText(
            "calcbrowser-page.txt",
            $("page-text")?.value || ""
        );
    });

    $("clear-log")?.addEventListener("click", () => {
        if ($("log")) {
            $("log").textContent = "";
        }
    });

    if ($("usb-support")) {
        $("usb-support").textContent = navigator.usb
            ? "WebUSB detected. TI-84 Plus CE supported device filter ready."
            : "WebUSB unavailable. Use a supported Chromium browser.";
    }

    loadRelay();

    log("CALCBROWSER HOST ready.");
    log("USB mode: WebUSB.");
    log("Waiting for calculator connection.");
}

// ==========================================
// START
// ==========================================

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", setup);
} else {
    setup();
}
