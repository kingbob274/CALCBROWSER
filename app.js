
(() => {
    "use strict";

    const $ = id => document.getElementById(id);

    const DEFAULT_RELAY =
        "https://calcbrowser-relay.kingbob6188.workers.dev";

    const state = {
        port: null,
        connected: false,
        page: null,
        relay: DEFAULT_RELAY
    };

    let sendButton = null;

    // ------------------------------
    // LOGGING
    // ------------------------------

    function log(message) {
        const area = $("log");

        if (!area) return;

        const stamp = new Date().toLocaleTimeString();

        area.textContent +=
            `\n[${stamp}] ${message}`;

        area.scrollTop = area.scrollHeight;
    }

    function setUsbStatus(message) {
        $("usb-status").textContent = message;
    }

    function setPageStatus(message) {
        $("page-status").textContent = message;
    }

    // ------------------------------
    // URL HANDLING
    // ------------------------------

    function normalizeUrl(value) {
        const input = value.trim();

        if (!input) {
            throw new Error("Enter a search or URL.");
        }

        if (/^https?:\/\//i.test(input)) {
            return input;
        }

        if (/^[\w.-]+\.[a-z]{2,}(\/.*)?$/i.test(input)) {
            return "https://" + input;
        }

        return (
            "https://www.google.com/search?q=" +
            encodeURIComponent(input)
        );
    }

    // ------------------------------
    // RELAY SERVICE
    // ------------------------------

    function saveRelay() {
        const value = $("relay-url").value.trim();

        state.relay = value
            ? value.replace(/\/+$/, "")
            : DEFAULT_RELAY;

        $("relay-status").textContent =
            "Service address saved.";

        log("Relay service: " + state.relay);
    }

    async function fetchPage(target) {
        if (!state.relay) {
            throw new Error("No page service configured.");
        }

        setPageStatus("Loading webpage...");
        $("relay-status").textContent = "Requesting page...";

        log("Fetching: " + target);

        const endpoint = new URL(state.relay);

        endpoint.searchParams.set("url", target);

        const response = await fetch(endpoint.toString());

        if (!response.ok) {
            throw new Error(
                "Page service returned HTTP " + response.status
            );
        }

        const data = await response.json();

        if (!data || typeof data.text !== "string") {
            throw new Error("Invalid webpage response.");
        }

        state.page = {
            title: String(data.title || target),
            url: String(data.url || target),
            text: data.text,
            links: Array.isArray(data.links)
                ? data.links.map(link => ({
                    text: String(link.text || "Link"),
                    url: String(link.url || "")
                }))
                : []
        };

        $("page-title").value = state.page.title;
        $("page-text").value = state.page.text;

        $("page-links").value =
            state.page.links
                .map(link => `${link.text}\n${link.url}`)
                .join("\n\n");

        $("copy-page").disabled = false;
        $("download-page").disabled = false;

        updatePacket();

        $("relay-status").textContent = "Connected";
        setPageStatus(
            "Loaded " + state.page.url +
            " (" + state.page.text.length + " characters)"
        );

        log("Webpage loaded successfully.");
    }

    // ------------------------------
    // PACKET GENERATION
    // ------------------------------

    function updatePacket() {
        if (!state.page) {
            $("packet").value = "";
            $("copy-packet").disabled = true;

            if (sendButton) {
                sendButton.disabled = true;
            }

            return;
        }

        const title = state.page.title;
        const url = state.page.url;

        const text = state.page.text
            .replace(/\r/g, "")
            .slice(0, 6000);

        const links = state.page.links
            .slice(0, 30)
            .map(link => `${link.text} | ${link.url}`)
            .join("\n");

        const packet = [
            "CALCBROWSER-PAGE/1",
            "TITLE:" + title,
            "URL:" + url,
            "TEXT:",
            text,
            "LINKS:",
            links,
            "END"
        ].join("\n");

        $("packet").value = packet;

        $("copy-packet").disabled = false;

        if (sendButton) {
            sendButton.disabled = !state.connected;
        }
    }

    // ------------------------------
    // USB SERIAL CONNECTION
    // ------------------------------

    async function connectCalculator() {
        if (!("serial" in navigator)) {
            throw new Error(
                "Web Serial is unavailable. Use Chrome or Edge over HTTPS or localhost."
            );
        }

        if (state.connected) {
            return;
        }

        setUsbStatus("Select calculator...");

        log("Opening calculator serial selector.");

        state.port = await navigator.serial.requestPort();

        await state.port.open({
            baudRate: 115200
        });

        state.connected = true;

        setUsbStatus("Connected");
        $("usb-name").textContent = "TI-84 Plus CE";

        $("disconnect-usb").disabled = false;

        if (sendButton) {
            sendButton.disabled = !state.page;
        }

        log("USB serial connection opened.");
    }

    async function disconnectCalculator() {
        if (state.port) {
            await state.port.close();
        }

        state.port = null;
        state.connected = false;

        setUsbStatus("Not connected");

        $("usb-name").textContent = "—";
        $("disconnect-usb").disabled = true;

        if (sendButton) {
            sendButton.disabled = true;
        }

        log("Calculator disconnected.");
    }

    // ------------------------------
    // SEND WEBPAGE
    // ------------------------------

    async function sendPageToCalculator() {
        if (!state.connected || !state.port) {
            throw new Error("Connect the calculator first.");
        }

        if (!state.page) {
            throw new Error("Fetch a webpage first.");
        }

        const packet = $("packet").value;

        if (!packet) {
            throw new Error("No webpage packet available.");
        }

        const bytes = new TextEncoder().encode(packet);

        const writer = state.port.writable.getWriter();

        setPageStatus("Sending webpage...");
        log("Sending " + bytes.length + " bytes.");

        try {
            const chunkSize = 128;

            for (
                let position = 0;
                position < bytes.length;
                position += chunkSize
            ) {
                const chunk = bytes.slice(
                    position,
                    position + chunkSize
                );

                await writer.write(chunk);
            }

            setPageStatus("Webpage sent to calculator.");

            log("Transfer finished.");
        } finally {
            writer.releaseLock();
        }
    }

    // ------------------------------
    // PAGE CONTROLS
    // ------------------------------

    $("search-form").addEventListener("submit", event => {
        event.preventDefault();

        let target;

        try {
            target = normalizeUrl($("query").value);
        } catch (error) {
            alert(error.message);
            return;
        }

        fetchPage(target).catch(error => {
            setPageStatus(error.message);
            $("relay-status").textContent = "Error";

            log("Page error: " + error.message);
        });
    });

    $("open-google").addEventListener("click", () => {
        window.open(
            "https://www.google.com",
            "_blank",
            "noopener"
        );
    });

    // ------------------------------
    // CONNECTION CONTROLS
    // ------------------------------

    $("connect-usb").addEventListener("click", () => {
        connectCalculator().catch(error => {
            setUsbStatus("Connection failed");

            log("Connection error: " + error.message);

            alert(error.message);
        });
    });

    $("disconnect-usb").addEventListener("click", () => {
        disconnectCalculator().catch(error => {
            log("Disconnect error: " + error.message);
        });
    });

    // ------------------------------
    // RELAY CONTROLS
    // ------------------------------

    $("save-relay").addEventListener("click", saveRelay);

    // ------------------------------
    // COPY CONTROLS
    // ------------------------------

    $("copy-page").addEventListener("click", async () => {
        await navigator.clipboard.writeText(
            $("page-text").value
        );

        log("Page text copied.");
    });

    $("copy-packet").addEventListener("click", async () => {
        await navigator.clipboard.writeText(
            $("packet").value
        );

        log("Packet copied.");
    });

    // ------------------------------
    // DOWNLOAD PAGE
    // ------------------------------

    $("download-page").addEventListener("click", () => {
        if (!state.page) return;

        const blob = new Blob(
            [JSON.stringify(state.page, null, 2)],
            { type: "application/json" }
        );

        const url = URL.createObjectURL(blob);

        const link = document.createElement("a");

        link.href = url;
        link.download = "calc-browser-page.json";

        link.click();

        URL.revokeObjectURL(url);

        log("Page data downloaded.");
    });

    // ------------------------------
    // SEND BUTTON
    // ------------------------------

    sendButton = document.createElement("button");

    sendButton.id = "send-page";
    sendButton.textContent = "Send page to calculator";
    sendButton.disabled = true;

    $("packet").insertAdjacentElement(
        "beforebegin",
        sendButton
    );

    sendButton.addEventListener("click", () => {
        sendPageToCalculator().catch(error => {
            log("Transfer error: " + error.message);
            alert(error.message);
        });
    });

    // ------------------------------
    // DIAGNOSTICS
    // ------------------------------

    $("clear-log").addEventListener("click", () => {
        $("log").textContent = "Log cleared.";
    });

    $("usb-support").textContent =
        "Web Serial " +
        ("serial" in navigator ? "available" : "unavailable");

    // ------------------------------
    // STARTUP
    // ------------------------------

    $("relay-url").value = DEFAULT_RELAY;

    state.relay = DEFAULT_RELAY;

    $("disconnect-usb").disabled = true;
    $("copy-page").disabled = true;
    $("download-page").disabled = true;
    $("copy-packet").disabled = true;

    setUsbStatus("Not connected");

    log("CALCBROWSER HOST ready.");
    log("Web Serial mode selected.");
    log("Relay service configured.");
})();
