
"use strict";

// ==========================================
// CALCBROWSER HOST
// Web Serial + webpage conversion + transfer
// ==========================================

const $ = id => document.getElementById(id);

let serialPort = null;
let serialReader = null;
let serialWriter = null;
let keepReading = false;
let connected = false;
let currentPage = null;

// ------------------------------------------
// LOGGING AND STATUS
// ------------------------------------------

function log(message) {
    const area = $("log");
    const line = `[${new Date().toLocaleTimeString()}] ${message}`;

    if (area) {
        area.textContent += line + "\n";
        area.scrollTop = area.scrollHeight;
    }

    console.log(line);
}

function setUsbStatus(message) {
    if ($("usb-status")) $("usb-status").textContent = message;
}

function setPageStatus(message) {
    if ($("page-status")) $("page-status").textContent = message;
}

function setConnectionUI(value) {
    connected = value;

    if ($("connect-usb")) $("connect-usb").disabled = value;
    if ($("disconnect-usb")) $("disconnect-usb").disabled = !value;
    if ($("send-page-to-calculator"))
        $("send-page-to-calculator").disabled = !value || !currentPage;

    if ($("send-test-message"))
        $("send-test-message").disabled = !value;

    setUsbStatus(value ? "Connected." : "Disconnected.");
}

// ------------------------------------------
// USB SERIAL CONNECTION
// ------------------------------------------

async function connectUsb() {
    if (!("serial" in navigator)) {
        setUsbStatus("Web Serial unavailable. Use Chrome or Edge.");
        log("Web Serial is unavailable.");
        return;
    }

    try {
        serialPort = await navigator.serial.requestPort();

        await serialPort.open({
            baudRate: 115200,
            dataBits: 8,
            stopBits: 1,
            parity: "none",
            flowControl: "none"
        });

        if (!serialPort.readable || !serialPort.writable) {
            throw new Error("Serial port has no readable/writable stream.");
        }

        serialWriter = serialPort.writable.getWriter();

        keepReading = true;
        setConnectionUI(true);

        log("USB serial connection opened.");
        log("Listening for calculator data.");

        readSerialLoop();

    } catch (error) {
        log("CONNECT ERROR: " + error.message);

        serialPort = null;
        serialWriter = null;
        setConnectionUI(false);
    }
}

async function readSerialLoop() {
    if (!serialPort || !serialPort.readable) return;

    serialReader = serialPort.readable.getReader();

    try {
        while (keepReading) {
            const result = await serialReader.read();

            if (result.done) break;

            if (result.value) {
                const text = new TextDecoder().decode(result.value);
                log("CALCULATOR RX: " + text);
            }
        }
    } catch (error) {
        if (keepReading) {
            log("READ ERROR: " + error.message);
        }
    } finally {
        try {
            serialReader.releaseLock();
        } catch {}

        serialReader = null;
    }
}

async function disconnectUsb() {
    keepReading = false;

    try {
        if (serialReader) await serialReader.cancel();
    } catch {}

    try {
        if (serialWriter) serialWriter.releaseLock();
    } catch {}

    serialReader = null;
    serialWriter = null;

    try {
        if (serialPort) await serialPort.close();
    } catch (error) {
        log("CLOSE NOTE: " + error.message);
    }

    serialPort = null;
    setConnectionUI(false);

    log("Disconnected.");
}

// ------------------------------------------
// SEND TEST MESSAGE
// ------------------------------------------

async function sendTestMessage() {
    if (!serialWriter || !connected) {
        log("Connect calculator first.");
        return;
    }

    try {
        await serialWriter.write(
            new TextEncoder().encode("HELLO CALCBROWSER\r\n")
        );

        log("Test message transmitted.");
    } catch (error) {
        log("TEST ERROR: " + error.message);
    }
}

// ------------------------------------------
// WEBPAGE CONVERSION SERVICE
// ------------------------------------------

async function fetchPage(url) {
    const relay = $("relay-url")?.value.trim();

    if (!relay) {
        setPageStatus("Enter a service URL.");
        return;
    }

    try {
        setPageStatus("Loading webpage...");
        log("Fetching: " + url);

        const endpoint = relay.replace(/\/+$/, "") +
            "?url=" + encodeURIComponent(url);

        const response = await fetch(endpoint);

        if (!response.ok) {
            throw new Error("HTTP " + response.status);
        }

        const data = await response.json();

        if (typeof data.text !== "string") {
            throw new Error("Page text missing from response.");
        }

        currentPage = {
            title: String(data.title || url),
            url: String(data.url || url),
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
            $("page-links").value = currentPage.links.map(link => {
                if (typeof link === "string") return link;
                return `${link.title || link.text || "Link"} | ${link.url || ""}`;
            }).join("\n");
        }

        if ($("copy-page")) $("copy-page").disabled = false;
        if ($("download-page")) $("download-page").disabled = false;

        if ($("send-page-to-calculator")) {
            $("send-page-to-calculator").disabled = !connected;
        }

        setPageStatus("Webpage loaded successfully.");
        log("Webpage loaded successfully.");

    } catch (error) {
        setPageStatus("Page loading failed.");
        log("PAGE ERROR: " + error.message);
    }
}

// ------------------------------------------
// SEND WEBPAGE TO CALCULATOR
// Uses the packet format expected by main.c
// ------------------------------------------

async function sendPageToCalculator() {
    if (!connected || !serialWriter) {
        log("Connect calculator before sending.");
        return;
    }

    if (!currentPage) {
        log("No webpage loaded.");
        return;
    }

    const content = currentPage.text
        .replace(/\r/g, "")
        .trim();

    if (!content) {
        log("Webpage has no text.");
        return;
    }

    // Keep individual lines below the calculator's
    // 256-character line buffer.
    const wrappedText = content
        .split("\n")
        .flatMap(line => {
            const chunks = [];

            while (line.length > 200) {
                chunks.push(line.slice(0, 200));
                line = line.slice(200);
            }

            chunks.push(line);
            return chunks;
        })
        .join("\r\n");

    const packet = [
        "CALCBROWSER-PAGE/1",
        "TITLE:" + currentPage.title,
        "URL:" + currentPage.url,
        "TEXT:",
        wrappedText,
        "LINKS:",
        "END",
        ""
    ].join("\r\n");

    try {
        const bytes = new TextEncoder().encode(packet);

        log("Sending webpage packet: " + bytes.length + " bytes.");

        const chunkSize = 128;

        for (let i = 0; i < bytes.length; i += chunkSize) {
            const chunk = bytes.slice(i, i + chunkSize);
            await serialWriter.write(chunk);
        }

        log("Transfer finished.");
        log("Waiting for calculator confirmation.");

    } catch (error) {
        log("TRANSFER ERROR: " + error.message);
    }
}

// ------------------------------------------
// INTERFACE SETUP
// ------------------------------------------

function addExtraButtons() {
    const connectButton = $("connect-usb");
    const disconnectButton = $("disconnect-usb");

    if (connectButton) {
        connectButton.textContent = "Connect Calculator";
    }

    if (disconnectButton) {
        disconnectButton.textContent = "Disconnect";
        disconnectButton.disabled = true;
    }

    if (! $("send-test-message")) {
        const anchor = disconnectButton?.parentElement ||
            connectButton?.parentElement;

        if (anchor) {
            const button = document.createElement("button");

            button.id = "send-test-message";
            button.textContent = "Send HELLO test";
            button.disabled = true;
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
            button.disabled = true;
            button.addEventListener("click", sendPageToCalculator);

            anchor.appendChild(button);
        }
    }
}

// ------------------------------------------
// INITIALIZATION
// ------------------------------------------

function setup() {
    addExtraButtons();

    $("connect-usb")?.addEventListener("click", connectUsb);
    $("disconnect-usb")?.addEventListener("click", disconnectUsb);

    $("search-form")?.addEventListener("submit", event => {
        event.preventDefault();

        const query = $("query")?.value.trim();

        if (!query) return;

        let url;

        if (/^https?:\/\//i.test(query)) {
            url = query;
        } else if (/^[\w.-]+\.[a-z]{2,}(\/.*)?$/i.test(query)) {
            url = "https://" + query;
        } else {
            url = "https://www.google.com/search?q=" +
                encodeURIComponent(query);
        }

        fetchPage(url);
    });

    $("open-google")?.addEventListener("click", () => {
        fetchPage("https://www.google.com");
    });

    $("save-relay")?.addEventListener("click", () => {
        log("Relay service configured.");
    });

    $("copy-page")?.addEventListener("click", async () => {
        try {
            await navigator.clipboard.writeText(
                $("page-text")?.value || ""
            );

            log("Page text copied.");
        } catch (error) {
            log("COPY ERROR: " + error.message);
        }
    });

    $("download-page")?.addEventListener("click", () => {
        const content = $("page-text")?.value || "";
        const blob = new Blob([content], {
            type: "text/plain"
        });

        const url = URL.createObjectURL(blob);
        const link = document.createElement("a");

        link.href = url;
        link.download = "calculator-page.txt";
        link.click();

        URL.revokeObjectURL(url);
        log("Page download started.");
    });

    $("clear-log")?.addEventListener("click", () => {
        if ($("log")) $("log").textContent = "";
    });

    if ($("usb-support")) {
        $("usb-support").textContent =
            "Web Serial available: " + ("serial" in navigator);
    }

    setConnectionUI(false);

    log("CALCBROWSER HOST ready.");

    if ("serial" in navigator) {
        log("Web Serial available.");
    } else {
        log("Web Serial unavailable. Use Chrome or Edge.");
    }

    log("Relay service configured.");
}

window.CALCBROWSER = {
    connect: connectUsb,
    disconnect: disconnectUsb,
    sendTest: sendTestMessage,
    sendPage: sendPageToCalculator,
    fetchPage: fetchPage
};

if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", setup);
} else {
    setup();
}
