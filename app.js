
"use strict";

/* =========================================
   CALCBROWSER HOST
   TI-84 Plus CE / WebUSB
   Vendor: 0451
   Product: E008
   ========================================= */

const $ = id => document.getElementById(id);

const CONFIG = {
    vendorId: 0x0451,
    productId: 0xE008,
    interfaceNumber: 0,
    relay: "https://calcbrowser-relay.kingbob6188.workers.dev",
    bufferRequest: new Uint8Array([
        0x00, 0x00, 0x00, 0x04,
        0x01, 0x00, 0x00, 0x04, 0x00
    ])
};

let device = null;
let usbEndpoints = {
    input: null,
    output: null
};

let usbConnected = false;
let interfaceClaimed = false;
let bufferNegotiationAttempted = false;
let lastUSBResponse = null;
let currentPage = null;

// =========================================
// LOGGING
// =========================================

function log(message) {
    const area = $("log");
    const time = new Date().toLocaleTimeString();
    const line = `[${time}] ${message}`;

    console.log(line);

    if (area) {
        area.textContent += line + "\n";
        area.scrollTop = area.scrollHeight;
    }
}

function setUSBStatus(message) {
    if ($("usb-status")) {
        $("usb-status").textContent = message;
    }
}

function setPageStatus(message) {
    if ($("page-status")) {
        $("page-status").textContent = message;
    }
}

function toHex(bytes) {
    return Array.from(bytes)
        .map(value => value.toString(16).padStart(2, "0"))
        .join(" ")
        .toUpperCase();
}

function read32BE(bytes, offset = 0) {
    return (
        bytes[offset] * 0x1000000 +
        bytes[offset + 1] * 0x10000 +
        bytes[offset + 2] * 0x100 +
        bytes[offset + 3]
    );
}

// =========================================
// USB SUPPORT
// =========================================

function checkUSB() {
    if (!navigator.usb) {
        if ($("usb-support")) {
            $("usb-support").textContent =
                "WebUSB unavailable. Use Chrome or Edge over HTTPS.";
        }

        log("ERROR: WebUSB unavailable.");
        return false;
    }

    if ($("usb-support")) {
        $("usb-support").textContent =
            "WebUSB detected. TI-84 Plus CE supported.";
    }

    log("WebUSB detected.");
    return true;
}

// =========================================
// USB DEVICE INFORMATION
// =========================================

function showDeviceInformation() {
    if (!device) return;

    const lines = [];

    lines.push("DEVICE INFORMATION");
    lines.push("------------------");
    lines.push("Product: " + (device.productName || "Unknown"));
    lines.push("Manufacturer: " + (device.manufacturerName || "Unknown"));
    lines.push("Vendor ID: 0x" + device.vendorId.toString(16).toUpperCase());
    lines.push("Product ID: 0x" + device.productId.toString(16).toUpperCase());
    lines.push("Opened: " + device.opened);

    if (device.configuration) {
        lines.push("");
        lines.push("CONFIGURATION");

        for (const iface of device.configuration.interfaces) {
            lines.push("");
            lines.push("Interface: " + iface.interfaceNumber);
            lines.push("Claimed: " + iface.claimed);

            for (const alt of iface.alternates) {
                lines.push("Alternate setting: " + alt.alternateSetting);

                for (const endpoint of alt.endpoints) {
                    lines.push(
                        "Endpoint " + endpoint.endpointNumber +
                        " | " + endpoint.direction +
                        " | " + endpoint.type +
                        " | Max packet: " + endpoint.packetSize
                    );
                }
            }
        }
    }

    if ($("usb-details")) {
        $("usb-details").textContent = lines.join("\n");
    }
}

// =========================================
// FIND USB ENDPOINTS
// =========================================

function findBulkEndpoints() {
    if (!device || !device.configuration) {
        throw new Error("USB configuration unavailable.");
    }

    const iface = device.configuration.interfaces.find(
        item => item.interfaceNumber === CONFIG.interfaceNumber
    );

    if (!iface) {
        throw new Error(
            "USB interface " + CONFIG.interfaceNumber + " not found."
        );
    }

    const alternate = iface.alternates.find(alt =>
        alt.endpoints.some(ep => ep.type === "bulk")
    );

    if (!alternate) {
        throw new Error("No bulk USB endpoints found.");
    }

    if (alternate.alternateSetting !== iface.alternate.alternateSetting) {
        throw new Error(
            "The required USB alternate setting is not active."
        );
    }

    const input = alternate.endpoints.find(
        ep => ep.type === "bulk" && ep.direction === "in"
    );

    const output = alternate.endpoints.find(
        ep => ep.type === "bulk" && ep.direction === "out"
    );

    if (!input || !output) {
        throw new Error(
            "Could not find both bulk IN and bulk OUT endpoints."
        );
    }

    usbEndpoints.input = input;
    usbEndpoints.output = output;

    log("Bulk IN endpoint: " + input.endpointNumber);
    log("Bulk OUT endpoint: " + output.endpointNumber);
    log("IN packet size: " + input.packetSize);
    log("OUT packet size: " + output.packetSize);
}

// =========================================
// CLAIM INTERFACE
// =========================================

async function prepareUSB() {
    if (!device.opened) {
        await device.open();
    }

    if (!device.configuration) {
        await device.selectConfiguration(1);
    }

    showDeviceInformation();

    if (!interfaceClaimed) {
        await device.claimInterface(CONFIG.interfaceNumber);
        interfaceClaimed = true;
        log("USB interface " + CONFIG.interfaceNumber + " claimed.");
    }

    findBulkEndpoints();

    usbConnected = true;

    if ($("usb-name")) {
        $("usb-name").textContent =
            device.productName || "TI-84 Plus CE";
    }

    if ($("disconnect-usb")) {
        $("disconnect-usb").disabled = false;
    }

    setUSBStatus("USB connected.");
    showDeviceInformation();
}

// =========================================
// USB SEND
// =========================================

async function usbSend(bytes) {
    if (!device || !device.opened || !usbConnected) {
        throw new Error("Calculator is not connected.");
    }

    if (!usbEndpoints.output) {
        throw new Error("Bulk OUT endpoint unavailable.");
    }

    const result = await device.transferOut(
        usbEndpoints.output.endpointNumber,
        bytes
    );

    log("USB OUT status: " + result.status);

    if (result.status !== "ok") {
        throw new Error("USB OUT failed: " + result.status);
    }

    log("USB OUT bytes: " + toHex(bytes));

    return result;
}

// =========================================
// USB RECEIVE — WITH 5 SECOND TIMEOUT
// =========================================

async function usbReceive(length = 64) {
    if (!device || !device.opened || !usbConnected) {
        throw new Error("Calculator is not connected.");
    }

    if (!usbEndpoints.input) {
        throw new Error("Bulk IN endpoint unavailable.");
    }

    const endpoint = usbEndpoints.input.endpointNumber;

    log("Waiting for USB IN endpoint " + endpoint + "...");

    let timeoutId = null;

    try {
        const result = await Promise.race([
            device.transferIn(endpoint, length),
            new Promise((_, reject) => {
                timeoutId = setTimeout(() => {
                    reject(new Error("USB IN timed out after 5000ms."));
                }, 5000);
            })
        ]);

        if (timeoutId !== null) {
            clearTimeout(timeoutId);
            timeoutId = null;
        }

        log("USB IN status: " + result.status);

        if (result.status !== "ok") {
            throw new Error("USB IN failed: " + result.status);
        }

        if (!result.data) {
            throw new Error("USB returned no data buffer.");
        }

        const bytes = new Uint8Array(
            result.data.buffer,
            result.data.byteOffset,
            result.data.byteLength
        );

        lastUSBResponse = bytes;

        log("USB RAW RESPONSE (" + bytes.length + " bytes):");
        log(toHex(bytes));

        if (bytes.length >= 4) {
            log("First four bytes interpreted as length: " +
                read32BE(bytes));
        }

        return bytes;

    } catch (error) {
        if (timeoutId !== null) {
            clearTimeout(timeoutId);
        }

        log("USB RECEIVE ERROR: " + error.message);

        if (error.message.includes("timed out")) {
            log("The timed-out USB read may still be pending in the browser.");
            log("Do not immediately retry. Disconnect the calculator, reconnect it, and try again.");
        }

        throw error;
    }
}

// =========================================
// BUFFER NEGOTIATION
// =========================================

async function negotiateBuffer() {
    log("Starting buffer negotiation...");

    bufferNegotiationAttempted = true;

    log("Sending buffer request:");
    log(toHex(CONFIG.bufferRequest));

    await usbSend(CONFIG.bufferRequest);

    log("Waiting for calculator response...");

    try {
        const response = await usbReceive(64);

        if (response.length === 0) {
            log("No response bytes received.");
            setUSBStatus("Connected; no buffer response.");
            return;
        }

        log(
            "Received " + response.length +
            " response bytes. Raw packet saved for inspection."
        );

        if (response.length < 9) {
            log(
                "SHORT RESPONSE: This may be a partial or short USB packet. " +
                "Not treating it as a confirmed protocol response."
            );

            setUSBStatus(
                "USB connected; short response received."
            );

            return;
        }

        log(
            "Response captured. Protocol interpretation still needs verification."
        );

        setUSBStatus(
            "USB connected; response captured."
        );

    } catch (error) {
        log("BUFFER RESPONSE ERROR: " + error.message);

        setUSBStatus(
            "USB connected; response read needs investigation."
        );
    }
}

// =========================================
// CONNECT
// =========================================

async function connectUSB(selectedDevice = null) {
    if (!checkUSB()) return;

    try {
        if (device && device.opened) {
            await disconnectUSB();
        }

        setUSBStatus("Opening calculator connection...");

        if (selectedDevice) {
            device = selectedDevice;
        } else {
            log("Opening TI-84 Plus CE USB selector...");

            device = await navigator.usb.requestDevice({
                filters: [{
                    vendorId: CONFIG.vendorId,
                    productId: CONFIG.productId
                }]
            });
        }

        log("Selected: " + (device.productName || "TI calculator"));

        await prepareUSB();

        log("USB device opened and interface ready.");

        await negotiateBuffer();

    } catch (error) {
        log("USB CONNECTION ERROR: " + error.message);

        setUSBStatus("Connection error: " + error.message);

        if (device && device.opened) {
            log("Keeping the device open if possible for diagnostics.");
        }
    }
}

// =========================================
// RECONNECT REMEMBERED DEVICE
// =========================================

async function reconnectRememberedDevice() {
    if (!navigator.usb) return;

    try {
        const devices = await navigator.usb.getDevices();

        const calculator = devices.find(item =>
            item.vendorId === CONFIG.vendorId &&
            item.productId === CONFIG.productId
        );

        if (calculator) {
            log("Previously authorized calculator detected.");
            await connectUSB(calculator);
        } else {
            log("No previously authorized calculator found.");
            log("Click Connect calculator to choose a device.");
        }
    } catch (error) {
        log("AUTO-RECONNECT NOTE: " + error.message);
    }
}

// =========================================
// DISCONNECT
// =========================================

async function disconnectUSB() {
    const oldDevice = device;

    usbConnected = false;
    interfaceClaimed = false;
    bufferNegotiationAttempted = false;
    usbEndpoints = { input: null, output: null };

    device = null;

    try {
        if (oldDevice && oldDevice.opened) {
            if (oldDevice.configuration) {
                try {
                    await oldDevice.releaseInterface(
                        CONFIG.interfaceNumber
                    );
                } catch {}
            }

            await oldDevice.close();
        }
    } catch (error) {
        log("Disconnect note: " + error.message);
    }

    if ($("usb-name")) {
        $("usb-name").textContent = "—";
    }

    if ($("disconnect-usb")) {
        $("disconnect-usb").disabled = true;
    }

    if ($("usb-details")) {
        $("usb-details").textContent = "No device selected.";
    }

    setUSBStatus("Not connected.");

    log("USB disconnected.");
}

// =========================================
// USB HOT-PLUG EVENTS
// =========================================

if (navigator.usb) {
    navigator.usb.addEventListener("disconnect", event => {
        if (device && event.device === device) {
            log("Calculator USB cable disconnected.");

            device = null;
            usbConnected = false;
            interfaceClaimed = false;
            usbEndpoints = { input: null, output: null };

            setUSBStatus("Calculator disconnected.");

            if ($("usb-name")) {
                $("usb-name").textContent = "—";
            }

            if ($("disconnect-usb")) {
                $("disconnect-usb").disabled = true;
            }
        }
    });

    navigator.usb.addEventListener("connect", event => {
        if (
            event.device.vendorId === CONFIG.vendorId &&
            event.device.productId === CONFIG.productId
        ) {
            log("TI-84 Plus CE USB device detected.");
            log("Click Connect calculator to establish the session.");
        }
    });
}

// =========================================
// RELAY CONFIGURATION
// =========================================

function loadRelay() {
    let saved = "";

    try {
        saved = localStorage.getItem("calcbrowser_relay") || "";
    } catch {}

    if ($("relay-url")) {
        $("relay-url").value = saved || CONFIG.relay;
    }

    if ($("relay-status")) {
        $("relay-status").textContent = saved
            ? "Saved service URL: " + saved
            : "Default service loaded. Click Use service.";
    }
}

function saveRelay() {
    const value = $("relay-url")?.value.trim();

    if (!value) {
        log("RELAY ERROR: Enter a service URL.");
        return;
    }

    try {
        const url = new URL(value);

        if (url.protocol !== "https:") {
            throw new Error("HTTPS is required.");
        }

        localStorage.setItem("calcbrowser_relay", url.href);

        $("relay-status").textContent =
            "Service URL configured: " + url.href;

        log("Page-conversion service configured.");

    } catch (error) {
        $("relay-status").textContent = "Invalid service URL.";
        log("RELAY ERROR: " + error.message);
    }
}

// =========================================
// PAGE PACKET
// =========================================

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

    return packet;
}

// =========================================
// FETCH PAGE
// =========================================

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

        if ($("copy-page")) $("copy-page").disabled = false;
        if ($("download-page")) $("download-page").disabled = false;
        if ($("copy-packet")) $("copy-packet").disabled = false;

        setPageStatus("Page loaded successfully.");

        log("Page title: " + currentPage.title);
        log("Received " + currentPage.text.length + " characters.");
        log("Packet preview generated.");

    } catch (error) {
        setPageStatus("Page loading failed.");
        log("PAGE ERROR: " + error.message);
    }
}

// =========================================
// SEARCH
// =========================================

function getSearchURL(query) {
    try {
        const url = new URL(query);

        if (url.protocol === "https:" || url.protocol === "http:") {
            return url.href;
        }
    } catch {}

    return "https://www.google.com/search?q=" +
        encodeURIComponent(query);
}

// =========================================
// COPY AND DOWNLOAD
// =========================================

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

// =========================================
// UI SETUP
// =========================================

function setup() {
    $("connect-usb")?.addEventListener("click", () => {
        connectUSB();
    });

    $("disconnect-usb")?.addEventListener("click", () => {
        disconnectUSB();
    });

    const connectButton = $("connect-usb");

    if (connectButton && !$("reconnect-usb")) {
        const reconnectButton = document.createElement("button");

        reconnectButton.id = "reconnect-usb";
        reconnectButton.type = "button";
        reconnectButton.textContent = "Reconnect remembered calculator";

        reconnectButton.addEventListener("click", () => {
            reconnectRememberedDevice();
        });

        connectButton.insertAdjacentElement(
            "afterend",
            reconnectButton
        );
    }

    $("save-relay")?.addEventListener("click", saveRelay);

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
        copyText($("page-text")?.value || "", "Page text");
    });

    $("copy-packet")?.addEventListener("click", () => {
        copyText($("packet")?.value || "", "Packet");
    });

    $("download-page")?.addEventListener("click", () => {
        downloadText(
            "calcbrowser-page.txt",
            $("page-text")?.value || ""
        );
    });

    $("clear-log")?.addEventListener("click", () => {
        if ($("log")) $("log").textContent = "";
    });

    if ($("disconnect-usb")) {
        $("disconnect-usb").disabled = true;
    }

    if ($("copy-page")) $("copy-page").disabled = true;
    if ($("copy-packet")) $("copy-packet").disabled = true;
    if ($("download-page")) $("download-page").disabled = true;

    loadRelay();
    checkUSB();

    log("CALCBROWSER HOST ready.");
    log("USB mode: WebUSB.");
    log("Waiting for calculator connection.");

    reconnectRememberedDevice();
}

// =========================================
// START
// =========================================

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", setup);
} else {
    setup();
}
