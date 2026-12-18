
"use strict";

// ==========================================
// CALCBROWSER HOST
// ==========================================

const $ = id => document.getElementById(id);

let serialPort = null;
let serialReader = null;
let serialWriter = null;

let connected = false;
let keepReading = false;
let receiveBuffer = "";

let relayURL = "";
let currentPage = null;

// ==========================================
// LOGGING
// ==========================================

function log(message) {
    const area = $("log");

    const line =
        "[" + new Date().toLocaleTimeString() + "] " +
        message;

    area.textContent += line + "\n";
    area.scrollTop = area.scrollHeight;

    console.log(line);
}

function setUSBStatus(message) {
    $("usb-status").textContent = message;
}

function setPageStatus(message) {
    $("page-status").textContent = message;
}

// ==========================================
// CONNECTION UI
// ==========================================

function updateConnectionUI() {
    $("connect-usb").disabled = connected;
    $("disconnect-usb").disabled = !connected;

    $("send-page-to-calculator").disabled =
        !connected || !currentPage;
}

function setConnected(value) {
    connected = value;

    if (value) {
        setUSBStatus("CDC serial connected.");
    } else {
        setUSBStatus("Disconnected.");
        $("usb-name").textContent = "—";
    }

    updateConnectionUI();
}

// ==========================================
// USB CONNECTION
// ==========================================

async function connectUSB() {
    if (!("serial" in navigator)) {
        setUSBStatus("Web Serial unavailable.");

        log("Web Serial is not supported.");
        log("Use Chrome or Edge on HTTPS or localhost.");

        return;
    }

    try {
        log("Opening USB device selector...");

        serialPort = await navigator.serial.requestPort();

        const info = serialPort.getInfo();

        $("usb-name").textContent =
            "VID: " + (info.usbVendorId ?? "Unknown") +
            " | PID: " + (info.usbProductId ?? "Unknown");

        $("usb-details").textContent =
            "Vendor ID: " + (info.usbVendorId ?? "Unknown") + "\n" +
            "Product ID: " + (info.usbProductId ?? "Unknown") + "\n" +
            "Transport: Web Serial / CDC\n" +
            "Baud rate: 115200";

        await serialPort.open({
            baudRate: 115200,
            dataBits: 8,
            stopBits: 1,
            parity: "none",
            flowControl: "none"
        });

        if (!serialPort.readable || !serialPort.writable) {
            throw new Error("Port does not provide readable and writable streams.");
        }

        serialWriter = serialPort.writable.getWriter();

        keepReading = true;
        setConnected(true);

        log("Serial port opened.");
        log("Listening for calculator commands.");

        readUSB();

    } catch (error) {
        log("USB CONNECTION ERROR: " + error.message);

        try {
            if (serialPort && serialPort.readable && !serialReader) {
                await serialPort.close();
            }
        } catch {}

        serialPort = null;
        serialWriter = null;

        setConnected(false);
    }
}

// ==========================================
// USB RECEIVER
// ==========================================

async function readUSB() {
    if (!serialPort || !serialPort.readable) return;

    serialReader = serialPort.readable.getReader();

    const decoder = new TextDecoder();

    try {
        while (keepReading) {
            const result = await serialReader.read();

            if (result.done) break;

            if (!result.value) continue;

            receiveBuffer += decoder.decode(
                result.value,
                { stream: true }
            );

            let newlineIndex;

            while (
                (newlineIndex = receiveBuffer.indexOf("\n")) !== -1
            ) {
                let line = receiveBuffer.slice(0, newlineIndex);

                receiveBuffer = receiveBuffer.slice(newlineIndex + 1);

                line = line.replace(/\r$/, "");

                if (line.length > 0) {
                    await handleCalculatorCommand(line);
                }
            }
        }
    } catch (error) {
        if (keepReading) {
            log("USB READ ERROR: " + error.message);
        }
    } finally {
        try {
            serialReader.releaseLock();
        } catch {}

        serialReader = null;
    }
}

// ==========================================
// CALCULATOR COMMANDS
// ==========================================

async function handleCalculatorCommand(line) {
    log("CALCULATOR -> HOST: " + line);

    const separator = line.indexOf("\t");

    let command;
    let argument = "";

    if (separator >= 0) {
        command = line.slice(0, separator).trim().toUpperCase();
        argument = line.slice(separator + 1).trim();
    } else {
        const space = line.indexOf(" ");

        if (space >= 0) {
            command = line.slice(0, space).trim().toUpperCase();
            argument = line.slice(space + 1).trim();
        } else {
            command = line.trim().toUpperCase();
        }
    }

    if (command === "PING") {
        await sendLine("PONG");
        return;
    }

    if (command === "SEARCH") {
        if (!argument) {
            await sendLine("ERROR\tEMPTY SEARCH");
            return;
        }

        const url =
            "https://www.google.com/search?q=" +
            encodeURIComponent(argument);

        log("Google search requested: " + argument);

        await fetchPage(url, true);
        return;
    }

    if (command === "OPEN") {
        if (!argument) {
            await sendLine("ERROR\tEMPTY URL");
            return;
        }

        let url;

        try {
            url = new URL(argument).href;
        } catch {
            await sendLine("ERROR\tINVALID URL");
            return;
        }

        log("Page requested: " + url);

        await fetchPage(url, true);
        return;
    }

    log("Unknown command: " + command);

    await sendLine("ERROR\tUNKNOWN COMMAND");
}

// ==========================================
// USB TRANSMITTER
// ==========================================

async function sendLine(message) {
    if (!connected || !serialWriter) {
        log("SEND ERROR: Calculator is not connected.");
        return false;
    }

    try {
        const bytes = new TextEncoder().encode(message + "\n");

        await serialWriter.write(bytes);

        log("HOST -> CALCULATOR: " + message);

        return true;
    } catch (error) {
        log("USB WRITE ERROR: " + error.message);
        return false;
    }
}

// ==========================================
// PAGE TEXT PREPARATION
// ==========================================

function cleanText(value) {
    return String(value ?? "")
        .replace(/\r/g, " ")
        .replace(/\n/g, " ")
        .replace(/\t/g, " ")
        .replace(/[^\x20-\x7E]/g, "?")
        .replace(/\s+/g, " ")
        .trim();
}

function makePageLines(text, maxLength = 90) {
    const words = String(text)
        .replace(/\r/g, " ")
        .replace(/\n/g, " ")
        .split(/\s+/);

    const lines = [];
    let current = "";

    for (const word of words) {
        const cleanWord = cleanText(word);

        if (!cleanWord) continue;

        if (cleanWord.length > maxLength) {
            if (current) {
                lines.push(current);
                current = "";
            }

            for (let i = 0; i < cleanWord.length; i += maxLength) {
                lines.push(cleanWord.slice(i, i + maxLength));
            }

            continue;
        }

        const candidate =
            current ? current + " " + cleanWord : cleanWord;

        if (candidate.length > maxLength) {
            lines.push(current);
            current = cleanWord;
        } else {
            current = candidate;
        }
    }

    if (current) {
        lines.push(current);
    }

    return lines;
}

// ==========================================
// PACKET PREVIEW
// ==========================================

function buildPacket(title, text) {
    const lines = [
        "BEGIN",
        "TITLE\t" + cleanText(title),
        ...makePageLines(text).map(line => "LINE\t" + line),
        "END"
    ];

    return lines.join("\n");
}

function updatePacket() {
    if (!currentPage) {
        $("packet").value = "";
        $("copy-packet").disabled = true;
        return;
    }

    $("packet").value = buildPacket(
        currentPage.title,
        currentPage.text
    );

    $("copy-packet").disabled = false;
}

// ==========================================
// SEND PAGE TO CALCULATOR
// ==========================================

async function sendPageToCalculator() {
    if (!connected || !serialWriter) {
        log("Cannot send page: calculator is disconnected.");
        return;
    }

    if (!currentPage) {
        log("No webpage is loaded.");
        return;
    }

    log("Starting page transfer...");

    const title = cleanText(currentPage.title);
    const lines = makePageLines(currentPage.text);

    if (!await sendLine("BEGIN")) return;
    if (!await sendLine("TITLE\t" + title)) return;

    for (const line of lines) {
        if (!await sendLine("LINE\t" + line)) {
            log("Page transfer stopped.");
            return;
        }
    }

    if (!await sendLine("END")) return;

    log("All page messages written to the USB stream.");
    log("Calculator must confirm receipt after parsing the data.");
}

// ==========================================
// PAGE FETCHING
// ==========================================

function buildRelayRequest(url) {
    const separator = relayURL.includes("?") ? "&" : "?";

    return relayURL +
        separator +
        "url=" +
        encodeURIComponent(url);
}

async function fetchPage(url, sendToCalculator = false) {
    if (!relayURL) {
        setPageStatus("Configure the page service first.");

        log("PAGE ERROR: No service URL configured.");

        if (sendToCalculator) {
            await sendLine("ERROR\tNO SERVICE URL");
        }

        return;
    }

    try {
        setPageStatus("Loading webpage...");

        log("Fetching: " + url);

        const response = await fetch(buildRelayRequest(url));

        if (!response.ok) {
            throw new Error("HTTP " + response.status);
        }

        const data = await response.json();

        if (typeof data.text !== "string") {
            throw new Error("Service response is missing its text field.");
        }

        const title = data.title || url;
        const text = data.text;

        currentPage = {
            title,
            text,
            url,
            links: Array.isArray(data.links) ? data.links : []
        };

        $("page-title").value = title;
        $("page-text").value = text;

        $("page-links").value = currentPage.links.map(link => {
            if (typeof link === "string") return link;

            return (link.title || "Link") +
                " — " + (link.url || "");
        }).join("\n");

        $("copy-page").disabled = false;
        $("download-page").disabled = false;

        updatePacket();
        updateConnectionUI();

        setPageStatus("Page loaded on host.");

        log("Page title: " + title);
        log("Page text length: " + text.length + " characters.");

        if (sendToCalculator) {
            await sendPageToCalculator();
        }
    } catch (error) {
        setPageStatus("Page loading failed.");

        log("PAGE ERROR: " + error.message);

        if (sendToCalculator) {
            await sendLine("ERROR\tPAGE FETCH FAILED");
        }
    }
}

// ==========================================
// SEARCH / OPEN
// ==========================================

$("search-form").addEventListener("submit", async event => {
    event.preventDefault();

    const query = $("query").value.trim();

    if (!query) return;

    let url;

    try {
        url = new URL(query).href;
    } catch {
        url =
            "https://www.google.com/search?q=" +
            encodeURIComponent(query);
    }

    await fetchPage(url, false);
});

$("open-google").addEventListener("click", async () => {
    await fetchPage("https://www.google.com", false);
});

// ==========================================
// SERVICE CONFIGURATION
// ==========================================

$("save-relay").addEventListener("click", () => {
    const value = $("relay-url").value.trim();

    if (!value) {
        $("relay-status").textContent = "Enter a service URL.";
        return;
    }

    try {
        const parsed = new URL(value);

        if (!["https:", "http:"].includes(parsed.protocol)) {
            throw new Error("Use an HTTP or HTTPS URL.");
        }

        relayURL = parsed.href;

        $("relay-status").textContent =
            "Service URL configured: " + relayURL;

        log("Page-conversion service configured.");
    } catch (error) {
        $("relay-status").textContent =
            "Invalid URL: " + error.message;
    }
});

// ==========================================
// COPY / DOWNLOAD
// ==========================================

async function copyText(text, description) {
    try {
        await navigator.clipboard.writeText(text);
        log(description + " copied.");
    } catch (error) {
        log("COPY ERROR: " + error.message);
    }
}

$("copy-page").addEventListener("click", () => {
    copyText($("page-text").value, "Page text");
});

$("copy-packet").addEventListener("click", () => {
    copyText($("packet").value, "Calculator packet");
});

$("download-page").addEventListener("click", () => {
    if (!currentPage) return;

    const blob = new Blob(
        [buildPacket(currentPage.title, currentPage.text)],
        { type: "text/plain;charset=utf-8" }
    );

    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");

    link.href = url;
    link.download = "calcbrowser-page.txt";
    link.click();

    URL.revokeObjectURL(url);

    log("Page packet download started.");
});

// ==========================================
// MANUAL PAGE SEND BUTTON
// ==========================================

const sendButton = document.createElement("button");

sendButton.id = "send-page-to-calculator";
sendButton.textContent = "Send page to calculator";
sendButton.disabled = true;
sendButton.addEventListener("click", sendPageToCalculator);

$("packet").insertAdjacentElement("afterend", sendButton);

// ==========================================
// DISCONNECT
// ==========================================

async function disconnectUSB() {
    keepReading = false;

    try {
        if (serialReader) {
            await serialReader.cancel();
        }
    } catch {}

    try {
        if (serialWriter) {
            serialWriter.releaseLock();
        }
    } catch {}

    serialReader = null;
    serialWriter = null;

    try {
        if (serialPort) {
            await serialPort.close();
        }
    } catch (error) {
        log("USB CLOSE NOTE: " + error.message);
    }

    serialPort = null;
    receiveBuffer = "";

    setConnected(false);

    $("usb-details").textContent = "No device selected.";

    log("USB disconnected.");
}

// ==========================================
// DIAGNOSTICS
// ==========================================

$("clear-log").addEventListener("click", () => {
    $("log").textContent = "";
});

$("connect-usb").addEventListener("click", connectUSB);
$("disconnect-usb").addEventListener("click", disconnectUSB);

// ==========================================
// STARTUP
// ==========================================

if ("serial" in navigator) {
    $("usb-support").textContent =
        "Web Serial available in this browser.";

    log("CALCBROWSER HOST ready.");
    log("Web Serial detected.");
    log("Waiting for calculator connection.");
} else {
    $("usb-support").textContent =
        "Web Serial unavailable. Use Chrome or Edge on HTTPS or localhost.";

    log("WARNING: Web Serial is unavailable.");
    log("Use Chrome or Edge on HTTPS or localhost.");
}

updateConnectionUI();
