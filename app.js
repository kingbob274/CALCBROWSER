
"use strict";

// ============================================
// CALCBROWSER HOST - WORKING CDC SERIAL CLIENT
// ============================================

const $ = id => document.getElementById(id);

const DEFAULT_RELAY =
    "https://calcbrowser-relay.kingbob6188.workers.dev";

let port = null;
let reader = null;
let readTask = null;
let connected = false;
let stopping = false;
let currentPage = null;

function log(message) {
    const line = `[${new Date().toLocaleTimeString()}] ${message}`;
    const area = $("log");

    if (area) {
        area.textContent += line + "\n";
        area.scrollTop = area.scrollHeight;
    }

    console.log(line);
}

function status(message) {
    if ($("usb-status")) $("usb-status").textContent = message;
}

function pageStatus(message) {
    if ($("page-status")) $("page-status").textContent = message;
}

function updateConnectionUI() {
    if ($("connect-usb")) $("connect-usb").disabled = connected;
    if ($("disconnect-usb")) $("disconnect-usb").disabled = !connected;

    if ($("send-test-message")) {
        $("send-test-message").disabled = !connected;
    }

    if ($("send-page-to-calculator")) {
        $("send-page-to-calculator").disabled =
            !connected || !currentPage;
    }
}

function showReceived(text) {
    let output = $("serial-received");

    if (!output) {
        output = document.createElement("pre");
        output.id = "serial-received";
        output.style.cssText =
            "white-space:pre-wrap;overflow-wrap:anywhere;" +
            "padding:10px;border:1px solid #888;margin-top:10px;";

        ($("log")?.parentElement || document.body).appendChild(output);
    }

    output.textContent += text;
}

function bytesToHex(bytes) {
    return Array.from(bytes)
        .map(b => b.toString(16).padStart(2, "0"))
        .join(" ").toUpperCase();
}

// ============================================
// USB CONNECTION
// ============================================

async function connectUsb() {
    if (!("serial" in navigator)) {
        status("Web Serial unavailable. Use Chrome or Edge over HTTPS.");
        log("ERROR: Web Serial is unavailable.");
        return;
    }

    try {
        status("Choose the calculator's serial port...");
        log("Opening serial port selector.");

        port = await navigator.serial.requestPort();

        await port.open({
            baudRate: 115200,
            dataBits: 8,
            stopBits: 1,
            parity: "none",
            flowControl: "none"
        });

        if (!port.readable || !port.writable) {
            throw new Error("The selected port has no readable or writable stream.");
        }

        connected = true;
        stopping = false;

        updateConnectionUI();

        let info = {};
        try {
            info = port.getInfo();
        } catch {}

        if ($("usb-name")) {
            $("usb-name").textContent =
                info.usbVendorId
                    ? `USB device ${info.usbVendorId}:${info.usbProductId}`
                    : "Serial device connected";
        }

        status("Connected. Listening for calculator data.");
        log("Serial connection opened at 115200 baud.");

        readTask = readSerialLoop();

    } catch (error) {
        log("CONNECT ERROR: " + error.message);

        if (port) {
            try {
                await port.close();
            } catch {}
        }

        port = null;
        connected = false;
        updateConnectionUI();
        status("Connection failed or cancelled.");
    }
}

async function readSerialLoop() {
    if (!port || !port.readable) return;

    try {
        reader = port.readable.getReader();
        log("Calculator receive listener started.");

        while (!stopping) {
            const result = await reader.read();

            if (result.done) break;

            if (result.value && result.value.length) {
                const text = new TextDecoder().decode(result.value);

                showReceived(text);
                log(
                    "RX " + result.value.length +
                    " bytes: " + bytesToHex(result.value)
                );
            }
        }

    } catch (error) {
        if (!stopping) {
            log("RECEIVE ERROR: " + error.message);
        }
    } finally {
        try {
            reader?.releaseLock();
        } catch {}

        reader = null;
    }
}

async function disconnectUsb() {
    stopping = true;

    try {
        if (reader) await reader.cancel();
    } catch {}

    try {
        if (readTask) await readTask;
    } catch {}

    try {
        if (port) await port.close();
    } catch (error) {
        log("Close note: " + error.message);
    }

    port = null;
    reader = null;
    readTask = null;
    connected = false;

    updateConnectionUI();

    if ($("usb-name")) $("usb-name").textContent = "—";

    status("Disconnected.");
    log("Calculator disconnected.");
}

// ============================================
// SEND DATA
// ============================================

async function sendBytes(bytes) {
    if (!connected || !port || !port.writable) {
        log("SEND ERROR: Connect the calculator first.");
        return false;
    }

    let writer = null;

    try {
        writer = port.writable.getWriter();

        await writer.write(bytes);

        log(
            "TX " + bytes.length +
            " bytes: " + bytesToHex(bytes)
        );

        return true;

    } catch (error) {
        log("SEND ERROR: " + error.message);
        return false;

    } finally {
        try {
            writer?.releaseLock();
        } catch {}
    }
}

// This matches the calculator's current C parser:
// TEXT: starts receiving
// LINKS: ends receiving

async function sendPacket(title, url, text, links) {
    const packet =
        "CALCBROWSER-PAGE/1\n" +
        "TITLE:" + title + "\n" +
        "URL:" + url + "\n" +
        "TEXT:\n" +
        text + "\n" +
        "LINKS:\n" +
        links + "\n" +
        "END\n";

    const bytes = new TextEncoder().encode(packet);

    log("Sending webpage packet...");
    log("Packet size: " + bytes.length + " bytes.");

    return await sendBytes(bytes);
}

async function sendTestMessage() {
    log("Sending receiver-compatible test packet.");

    const success = await sendPacket(
        "CALCBROWSER TEST",
        "local://test",
        "HELLO FROM CALCBROWSER!\n" +
        "If you can read this, USB reception works.",
        ""
    );

    if (success) {
        log("Test packet written. Check the calculator.");
    }
}

async function sendPageToCalculator() {
    if (!currentPage) {
        log("No webpage loaded yet.");
        return;
    }

    const success = await sendPacket(
        currentPage.title,
        currentPage.url,
        currentPage.text,
        currentPage.links
    );

    if (success) {
        log("Page transfer finished on host.");
        log("Check calculator for its received-page message.");
    }
}

// ============================================
// INTERNET / WEBPAGE FETCHING
// ============================================

async function fetchPage(url) {
    const relay =
        $("relay-url")?.value.trim() || DEFAULT_RELAY;

    if ($("relay-url") && !$("relay-url").value.trim()) {
        $("relay-url").value = DEFAULT_RELAY;
    }

    try {
        pageStatus("Loading webpage...");
        log("Fetching: " + url);

        const response = await fetch(
            relay + "?url=" + encodeURIComponent(url)
        );

        if (!response.ok) {
            throw new Error("Relay returned HTTP " + response.status);
        }

        const data = await response.json();

        if (typeof data.text !== "string") {
            throw new Error("Relay response did not contain page text.");
        }

        const links = Array.isArray(data.links)
            ? data.links.map(link => {
                if (typeof link === "string") return link;

                return (link.title || "Link") +
                    " — " + (link.url || "");
            }).join("\n")
            : "";

        currentPage = {
            title: data.title || url,
            url,
            text: data.text,
            links
        };

        if ($("page-title")) {
            $("page-title").textContent = currentPage.title;
        }

        if ($("page-text")) {
            $("page-text").textContent = currentPage.text;
        }

        if ($("page-links")) {
            $("page-links").textContent = links;
        }

        pageStatus("Page loaded successfully.");
        log("Webpage loaded on host.");

        updateConnectionUI();

    } catch (error) {
        pageStatus("Page loading failed.");
        log("PAGE ERROR: " + error.message);
    }
}

// ============================================
// INTERFACE SETUP
// ============================================

function addSendButtons() {
    if (!$("send-test-message")) {
        const anchor =
            $("disconnect-usb")?.parentElement ||
            $("connect-usb")?.parentElement;

        if (anchor) {
            const button = document.createElement("button");
            button.id = "send-test-message";
            button.textContent = "Send receiver test";
            button.type = "button";
            button.addEventListener("click", sendTestMessage);
            anchor.appendChild(button);
        }
    }

    if (!$("send-page-to-calculator")) {
        const anchor = $("page-text")?.parentElement;

        if (anchor) {
            const button = document.createElement("button");
            button.id = "send-page-to-calculator";
            button.textContent = "Send page to calculator";
            button.type = "button";
            button.addEventListener("click", sendPageToCalculator);
            anchor.appendChild(button);
        }
    }
}

function setup() {
    addSendButtons();

    $("connect-usb")?.addEventListener("click", connectUsb);
    $("disconnect-usb")?.addEventListener("click", disconnectUsb);

    $("search-form")?.addEventListener("submit", event => {
        event.preventDefault();

        const query = $("query")?.value.trim();

        if (query) {
            fetchPage(
                "https://www.google.com/search?q=" +
                encodeURIComponent(query)
            );
        }
    });

    $("open-google")?.addEventListener("click", () => {
        fetchPage("https://www.google.com");
    });

    $("save-relay")?.addEventListener("click", () => {
        if ($("relay-url") && !$("relay-url").value.trim()) {
            $("relay-url").value = DEFAULT_RELAY;
        }

        log("Relay URL configured.");
    });

    $("clear-log")?.addEventListener("click", () => {
        if ($("log")) $("log").textContent = "";
    });

    $("copy-page")?.addEventListener("click", async () => {
        try {
            await navigator.clipboard.writeText(
                $("page-text")?.textContent || ""
            );
            log("Page text copied.");
        } catch (error) {
            log("Copy error: " + error.message);
        }
    });

    $("download-page")?.addEventListener("click", () => {
        const content = $("page-text")?.textContent || "";
        const blob = new Blob([content], { type: "text/plain" });
        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");

        link.href = url;
        link.download = "calculator-page.txt";
        link.click();

        URL.revokeObjectURL(url);
    });

    if ($("usb-support")) {
        $("usb-support").textContent =
            "Web Serial available: " + ("serial" in navigator);
    }

    if ($("relay-url") && !$("relay-url").value.trim()) {
        $("relay-url").value = DEFAULT_RELAY;
    }

    if ($("connect-usb")) {
        $("connect-usb").textContent = "Connect Calculator";
    }

    updateConnectionUI();

    status(
        "Ready. Connect the calculator to begin."
    );

    log("CALCBROWSER HOST ready.");
    log("Web Serial: " + ("serial" in navigator));
    log("Relay: " + DEFAULT_RELAY);
}

window.CALCBROWSER = {
    connect: connectUsb,
    disconnect: disconnectUsb,
    sendTest: sendTestMessage,
    sendPage: sendPageToCalculator,
    fetchPage
};

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", setup);
} else {
    setup();
}
