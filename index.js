"use strict";

const {
    Plugin,
    Setting,
    Dialog,
    showMessage,
    openTab,
    fetchSyncPost,
    insertContent,
    getActiveTab,
    getActiveEditor,
} = require("siyuan");

const TAB_TYPE = "pdf-annotations";
const TOPBAR_ID = "pdf-annotations-topbar";
const ICON_ID = "iconPdfAnnotations";

const escapeHtml = (value) => String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    "\"": "&quot;",
    "'": "&#39;",
}[char]));

const pdfName = (path) => {
    const parts = String(path || "").split("/");
    return parts[parts.length - 1] || path;
};

class PdfAnnotations extends Plugin {
    constructor(options) {
        super(options);
        this.pdfs = [];
        this.annotations = [];
        this.pdfSignature = "";
        this.colorSignature = "";
        this.modeSignature = "";
        this.filter = {
            pdf: "all",
            color: "all",
            mode: "all",
            query: "",
        };
        this.view = null;
        this.ui = null;
        this.loading = false;
        this.refreshTimer = null;
        this.searchTimer = null;
        this.setting = undefined;
        this.settings = {
            targetDocID: "",
            autoCapture: true,
        };
        this.knownIds = new Set();
        this.seedReady = false;
        this.observer = null;
        this.pendingCaptureIds = new Set();
        this.captureTimer = null;
        this.captureQueue = [];
        this.capturing = false;
        this.warnedNoTarget = false;
        this.onWsMain = (event) => {
            const cmd = event && event.detail ? event.detail.cmd : "";
            if (!cmd || !["transactions", "mount", "closeBox", "removeBox"].includes(cmd)) {
                return;
            }
            if (!this.view) {
                return;
            }
            if (this.refreshTimer) {
                clearTimeout(this.refreshTimer);
            }
            this.refreshTimer = setTimeout(() => {
                this.refreshTimer = null;
                void this.refresh(false);
            }, 600);
        };
    }

    async onload() {
        this.addIcons(`<symbol id="${ICON_ID}" viewBox="0 0 32 32">
<path d="M8 3h11l7 7v17a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>
<path d="M19 3v7h7" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"/>
<path d="M10 19h12M10 23h8" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
<path d="M9 14h6v4H9z" fill="currentColor" opacity="0.35"/>
</symbol>`);

        await this.loadSettings();
        void this.seedKnownAnnotations();
        this.startAnnotationObserver();

        this.addTab({
            type: TAB_TYPE,
            init: (custom) => {
                this.view = custom;
                if (!custom || !custom.element) {
                    return;
                }
                this.mount(custom.element);
                void this.refresh(true);
            },
            destroy: () => {
                this.view = null;
                this.ui = null;
            },
            update: () => {
                if (this.ui) {
                    this.render();
                }
            },
        });

        this.addTopBar({
            id: TOPBAR_ID,
            icon: ICON_ID,
            title: this.t("openAnnotations", "Open PDF Annotations"),
            position: "right",
            callback: () => this.openAnnotationsTab(),
        });

        this.addCommand({
            langKey: "openAnnotations",
            execute: () => this.openAnnotationsTab(),
        });
        this.addCommand({
            langKey: "openSettings",
            execute: () => this.openSetting(),
        });

        this.eventBus.on("ws-main", this.onWsMain);
    }

    onunload() {
        this.eventBus.off("ws-main", this.onWsMain);
        if (this.observer) {
            this.observer.disconnect();
            this.observer = null;
        }
        if (this.refreshTimer) {
            clearTimeout(this.refreshTimer);
            this.refreshTimer = null;
        }
        if (this.searchTimer) {
            clearTimeout(this.searchTimer);
            this.searchTimer = null;
        }
        if (this.captureTimer) {
            clearTimeout(this.captureTimer);
            this.captureTimer = null;
        }
        this.setting?.close();
        this.removeTopBar(TOPBAR_ID);
    }

    t(key, fallback) {
        const value = this.i18n ? this.i18n[key] : "";
        return typeof value === "string" && value ? value : fallback;
    }

    async loadSettings() {
        try {
            const raw = await this.loadData("settings.json");
            if (raw && typeof raw === "object" && !Array.isArray(raw)) {
                this.settings = {
                    targetDocID: typeof raw.targetDocID === "string" ? raw.targetDocID : "",
                    autoCapture: raw.autoCapture !== false,
                };
            }
        } catch (error) {
            console.warn("[pdf-annotations] load settings failed", error);
        }
    }

    openSetting() {
        this.buildSetting();
        super.openSetting();
    }

    buildSetting() {
        const targetInput = document.createElement("input");
        targetInput.className = "b3-text-field fn__block";
        targetInput.value = this.settings.targetDocID;
        targetInput.placeholder = this.t("targetDocPlaceholder", "Target document ID");

        const currentButton = document.createElement("button");
        currentButton.type = "button";
        currentButton.className = "b3-button b3-button--outline";
        currentButton.textContent = this.t("useCurrentDoc", "Use current document");
        currentButton.addEventListener("click", () => {
            const editor = getActiveEditor();
            const id = editor && editor.protyle && editor.protyle.block ? editor.protyle.block.rootID : "";
            if (id) {
                targetInput.value = id;
            } else {
                showMessage(this.t("noActiveDoc", "Open a document first"), 6000, "error");
            }
        });

        const targetWrap = document.createElement("div");
        targetWrap.className = "fn__flex";
        targetWrap.append(targetInput, currentButton);

        const autoInput = document.createElement("input");
        autoInput.type = "checkbox";
        autoInput.className = "b3-switch fn__flex-center";
        autoInput.checked = this.settings.autoCapture;

        this.setting?.close();
        this.setting = new Setting({
            confirmCallback: async () => {
                this.settings.targetDocID = targetInput.value.trim();
                this.settings.autoCapture = autoInput.checked;
                try {
                    await this.saveData("settings.json", this.settings);
                } catch (error) {
                    showMessage((error && error.msg) || this.t("saveFailed", "Failed to save settings"), 6000, "error");
                    return false;
                }
                this.warnedNoTarget = false;
                return true;
            },
        });
        this.setting.addItem({
            title: this.t("targetDoc", "Target document"),
            description: this.t("targetDocTip", "New annotations are appended to this document."),
            actionElement: targetWrap,
        });
        this.setting.addItem({
            title: this.t("autoCapture", "Auto capture new annotations"),
            description: this.t("autoCaptureTip", "Ask for a note when a new PDF annotation is created."),
            actionElement: autoInput,
        });
    }

    async seedKnownAnnotations() {
        try {
            const pdfs = await this.scanPdfs();
            const annotations = await this.readAnnotations(pdfs);
            for (const annotation of annotations) {
                this.knownIds.add(annotation.id);
            }
        } catch (error) {
            console.warn("[pdf-annotations] seed annotations failed", error);
        } finally {
            this.seedReady = true;
        }
    }

    startAnnotationObserver() {
        if (this.observer || typeof MutationObserver === "undefined") {
            return;
        }
        this.observer = new MutationObserver((mutations) => {
            if (!this.seedReady || !this.settings.autoCapture) {
                return;
            }
            const ids = [];
            for (const mutation of mutations) {
                for (const node of mutation.addedNodes) {
                    if (!(node instanceof Element)) {
                        continue;
                    }
                    if (node.matches(".pdf__rect[data-node-id]")) {
                        const id = node.getAttribute("data-node-id");
                        if (id) {
                            ids.push(id);
                        }
                    }
                    node.querySelectorAll?.(".pdf__rect[data-node-id]").forEach((element) => {
                        const id = element.getAttribute("data-node-id");
                        if (id) {
                            ids.push(id);
                        }
                    });
                }
            }
            if (ids.length === 0) {
                return;
            }
            for (const id of ids) {
                if (!this.knownIds.has(id) && !this.pendingCaptureIds.has(id)) {
                    this.pendingCaptureIds.add(id);
                }
            }
            if (this.pendingCaptureIds.size === 0) {
                return;
            }
            if (this.captureTimer) {
                clearTimeout(this.captureTimer);
            }
            this.captureTimer = setTimeout(() => {
                this.captureTimer = null;
                this.enqueuePendingCaptures();
            }, 700);
        });
        this.observer.observe(document.body, {childList: true, subtree: true});
    }

    enqueuePendingCaptures() {
        for (const id of this.pendingCaptureIds) {
            this.captureQueue.push(id);
        }
        this.pendingCaptureIds.clear();
        void this.processCaptureQueue();
    }

    async processCaptureQueue() {
        if (this.capturing) {
            return;
        }
        this.capturing = true;
        while (this.captureQueue.length > 0) {
            const id = this.captureQueue.shift();
            try {
                await this.captureNewAnnotation(id);
            } catch (error) {
                console.warn("[pdf-annotations] capture failed", error);
            }
        }
        this.capturing = false;
    }

    async captureNewAnnotation(id) {
        if (this.knownIds.has(id) || !this.settings.autoCapture) {
            return;
        }

        let pdfPath = "";
        const activeTab = getActiveTab();
        const model = activeTab && activeTab.model;
        if (model && typeof model.path === "string" && /\.pdf(?:\?|$)/i.test(model.path)) {
            pdfPath = model.path.split("?")[0];
        }

        let annotation = pdfPath ? await this.resolveAnnotation(pdfPath, id, 1) : null;
        if (!annotation) {
            const fallbackPath = await this.findPdfPathForAnnotation(id);
            if (fallbackPath) {
                pdfPath = fallbackPath;
                annotation = await this.resolveAnnotation(pdfPath, id, 2);
            }
        }
        if (!annotation) {
            this.knownIds.add(id);
            return;
        }
        this.knownIds.add(id);

        if (!this.settings.targetDocID) {
            if (!this.warnedNoTarget) {
                this.warnedNoTarget = true;
                showMessage(this.t("noTargetDoc", "Set a target document in PDF annotation settings first."), 6000, "error");
            }
            return;
        }
        await this.promptCapture(annotation);
    }

    async findPdfPathForAnnotation(id) {
        const pdfs = await this.scanPdfs();
        for (const pdf of pdfs) {
            const response = await fetchSyncPost("/api/asset/getFileAnnotation", {
                path: `${pdf.path}.sya`,
            });
            if (response.code !== 0 || !response.data || !response.data.data) {
                continue;
            }
            try {
                const config = JSON.parse(response.data.data);
                if (config && Object.prototype.hasOwnProperty.call(config, id)) {
                    return pdf.path;
                }
            } catch (error) {
                // ignore malformed sidecar
            }
        }
        return "";
    }

    async resolveAnnotation(pdfPath, id, retries) {
        for (let attempt = 0; attempt < retries; attempt++) {
            const response = await fetchSyncPost("/api/asset/getFileAnnotation", {
                path: `${pdfPath}.sya`,
            });
            if (response.code === 0 && response.data && response.data.data) {
                try {
                    const config = JSON.parse(response.data.data);
                    const annotation = config ? config[id] : undefined;
                    if (annotation) {
                        const pages = Array.isArray(annotation.pages) ? annotation.pages : [];
                        const pageIndex = typeof annotation.page === "number"
                            ? annotation.page
                            : (pages[0] && typeof pages[0].index === "number" ? pages[0].index : 0);
                        return {
                            id,
                            pdfPath,
                            pdfName: pdfName(pdfPath),
                            page: pageIndex + 1,
                            color: String(annotation.color || ""),
                            mode: String(annotation.mode || annotation.type || "text"),
                            type: String(annotation.type || ""),
                            content: String(annotation.content || "").trim(),
                        };
                    }
                } catch (error) {
                    // ignore malformed sidecar
                }
            }
            if (attempt < retries - 1) {
                await new Promise((resolve) => setTimeout(resolve, 450));
            }
        }
        return null;
    }

    promptCapture(annotation) {
        return new Promise((resolve) => {
            let settled = false;
            const finish = () => {
                if (!settled) {
                    settled = true;
                    resolve();
                }
            };

            const dialog = new Dialog({
                title: this.t("captureTitle", "New PDF annotation"),
                width: "min(560px, 92vw)",
                content: `<div class="b3-dialog__content" data-role="capture"></div>`,
                destroyCallback: finish,
            });
            const container = dialog.element.querySelector('[data-role="capture"]');
            if (!container) {
                dialog.destroy();
                return;
            }

            const quote = document.createElement("blockquote");
            quote.className = "pdf-annotations-capture__quote";
            quote.textContent = annotation.content || this.t("noText", "(no text annotation)");
            container.append(quote);

            const label = document.createElement("div");
            label.className = "pdf-annotations-capture__label";
            label.textContent = this.t("noteLabel", "Note");
            container.append(label);

            const textarea = document.createElement("textarea");
            textarea.className = "b3-text-field fn__block pdf-annotations-capture__textarea";
            textarea.placeholder = this.t("notePlaceholder", "Write a note for this annotation…");
            textarea.rows = 4;
            container.append(textarea);

            const actions = document.createElement("div");
            actions.className = "b3-dialog__action pdf-annotations-capture__actions";

            const skip = document.createElement("button");
            skip.type = "button";
            skip.className = "b3-button b3-button--cancel";
            skip.textContent = this.t("skip", "Skip");
            skip.addEventListener("click", () => dialog.destroy());
            actions.append(skip);

            const insertOnly = document.createElement("button");
            insertOnly.type = "button";
            insertOnly.className = "b3-button b3-button--outline";
            insertOnly.textContent = this.t("insertOnly", "Insert without note");
            insertOnly.addEventListener("click", () => {
                void insert(false);
            });
            actions.append(insertOnly);

            const insertWithNote = document.createElement("button");
            insertWithNote.type = "button";
            insertWithNote.className = "b3-button b3-button--text";
            insertWithNote.textContent = this.t("insertWithNote", "Insert with note");
            insertWithNote.addEventListener("click", () => {
                void insert(true);
            });
            actions.append(insertWithNote);
            container.append(actions);

            const insert = async (withNote) => {
                insertOnly.disabled = true;
                insertWithNote.disabled = true;
                try {
                    const note = withNote ? textarea.value.trim() : "";
                    const ok = await this.appendToTarget(this.annotationMarkdown(annotation, note));
                    if (ok) {
                        showMessage(this.t("inserted", "Annotation inserted"), 3000);
                        dialog.destroy();
                    }
                } finally {
                    if (insertOnly.isConnected) {
                        insertOnly.disabled = false;
                        insertWithNote.disabled = false;
                    }
                }
            };

            textarea.addEventListener("keydown", (event) => {
                if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                    event.preventDefault();
                    void insert(true);
                }
            });
            textarea.focus();
        });
    }

    async appendToTarget(markdown) {
        if (!this.settings.targetDocID) {
            showMessage(this.t("noTargetDoc", "Set a target document first."), 6000, "error");
            return false;
        }
        try {
            const response = await fetchSyncPost("/api/block/appendBlock", {
                parentID: this.settings.targetDocID,
                dataType: "markdown",
                data: markdown,
            });
            if (response.code !== 0) {
                showMessage(response.msg || this.t("insertFailed", "Failed to insert annotation."), 6000, "error");
                return false;
            }
            return true;
        } catch (error) {
            showMessage((error && error.msg) || this.t("insertFailed", "Failed to insert annotation."), 6000, "error");
            return false;
        }
    }

    openAnnotationsTab() {
        try {
            const opened = this.getOpenedTab();
            const existing = opened && opened[TAB_TYPE] ? opened[TAB_TYPE][0] : undefined;
            if (existing && existing.tab && existing.tab.parent && existing.tab.headElement) {
                existing.tab.parent.switchTab(existing.tab.headElement);
                return;
            }
            openTab({
                app: this.app,
                custom: {
                    id: this.name + TAB_TYPE,
                    title: this.t("tabTitle", "PDF Annotations"),
                    icon: ICON_ID,
                },
                openNewTab: false,
            });
        } catch (error) {
            showMessage((error && error.msg) || this.t("openFailed", "Failed to open PDF Annotations"), 6000, "error");
        }
    }

    mount(element) {
        element.replaceChildren();
        element.classList.add("pdf-annotations");

        element.innerHTML = `
<div class="pdf-annotations__toolbar">
  <input class="b3-text-field pdf-annotations__search" data-role="search"
         placeholder="${escapeHtml(this.t("searchPlaceholder", "Search annotations"))}">
  <select class="b3-select pdf-annotations__select" data-role="pdf">
    <option value="all">${escapeHtml(this.t("allPdfs", "All PDFs"))}</option>
  </select>
  <select class="b3-select pdf-annotations__select" data-role="color">
    <option value="all">${escapeHtml(this.t("allColors", "All colors"))}</option>
  </select>
  <select class="b3-select pdf-annotations__select" data-role="mode">
    <option value="all">${escapeHtml(this.t("allModes", "All types"))}</option>
  </select>
  <button type="button" class="b3-button b3-button--outline" data-role="refresh">${escapeHtml(this.t("refresh", "Refresh"))}</button>
</div>
<div class="pdf-annotations__stats" data-role="stats"></div>
<div class="pdf-annotations__list" data-role="list"></div>`;

        this.ui = {
            search: element.querySelector('[data-role="search"]'),
            pdf: element.querySelector('[data-role="pdf"]'),
            color: element.querySelector('[data-role="color"]'),
            mode: element.querySelector('[data-role="mode"]'),
            refresh: element.querySelector('[data-role="refresh"]'),
            stats: element.querySelector('[data-role="stats"]'),
            list: element.querySelector('[data-role="list"]'),
        };

        this.ui.search.addEventListener("input", () => {
            if (this.searchTimer) {
                clearTimeout(this.searchTimer);
            }
            this.searchTimer = setTimeout(() => {
                this.searchTimer = null;
                this.filter.query = this.ui.search.value.trim();
                this.render();
            }, 150);
        });
        this.ui.pdf.addEventListener("change", () => {
            this.filter.pdf = this.ui.pdf.value;
            this.render();
        });
        this.ui.color.addEventListener("change", () => {
            this.filter.color = this.ui.color.value;
            this.render();
        });
        this.ui.mode.addEventListener("change", () => {
            this.filter.mode = this.ui.mode.value;
            this.render();
        });
        this.ui.refresh.addEventListener("click", () => {
            void this.refresh(true);
        });

        this.render();
    }

    render() {
        if (!this.ui) {
            return;
        }
        this.renderPdfOptions();
        this.renderColorOptions();
        this.renderModeOptions();
        this.renderStats();
        this.renderList();
    }

    renderPdfOptions() {
        if (!this.ui) {
            return;
        }
        const signature = this.pdfs.map((pdf) => pdf.path).join("|");
        if (signature === this.pdfSignature) {
            return;
        }
        this.pdfSignature = signature;
        const select = this.ui.pdf;
        select.replaceChildren();
        const all = document.createElement("option");
        all.value = "all";
        all.textContent = this.t("allPdfs", "All PDFs");
        select.append(all);
        for (const pdf of this.pdfs) {
            const option = document.createElement("option");
            option.value = pdf.path;
            option.textContent = pdf.name;
            select.append(option);
        }
        if (!Array.from(select.options).some((option) => option.value === this.filter.pdf)) {
            this.filter.pdf = "all";
        }
        select.value = this.filter.pdf;
    }

    renderColorOptions() {
        if (!this.ui) {
            return;
        }
        const colors = Array.from(new Set(this.annotations.map((annotation) => annotation.color).filter(Boolean))).sort();
        const signature = colors.join("|");
        if (signature === this.colorSignature) {
            return;
        }
        this.colorSignature = signature;
        const select = this.ui.color;
        select.replaceChildren();
        const all = document.createElement("option");
        all.value = "all";
        all.textContent = this.t("allColors", "All colors");
        select.append(all);
        for (const color of colors) {
            const option = document.createElement("option");
            option.value = color;
            option.textContent = color;
            select.append(option);
        }
        if (!Array.from(select.options).some((option) => option.value === this.filter.color)) {
            this.filter.color = "all";
        }
        select.value = this.filter.color;
    }

    renderModeOptions() {
        if (!this.ui) {
            return;
        }
        const modes = Array.from(new Set(this.annotations.map((annotation) => annotation.mode).filter(Boolean))).sort();
        const signature = modes.join("|");
        if (signature === this.modeSignature) {
            return;
        }
        this.modeSignature = signature;
        const select = this.ui.mode;
        select.replaceChildren();
        const all = document.createElement("option");
        all.value = "all";
        all.textContent = this.t("allModes", "All types");
        select.append(all);
        for (const mode of modes) {
            const option = document.createElement("option");
            option.value = mode;
            option.textContent = this.modeLabel(mode);
            select.append(option);
        }
        if (!Array.from(select.options).some((option) => option.value === this.filter.mode)) {
            this.filter.mode = "all";
        }
        select.value = this.filter.mode;
    }

    modeLabel(mode) {
        if (mode === "text") {
            return this.t("modeText", "Text");
        }
        if (mode === "rect") {
            return this.t("modeRect", "Rectangle");
        }
        return mode || this.t("modeOther", "Other");
    }

    filteredAnnotations() {
        const query = this.filter.query.toLocaleLowerCase();
        let list = this.annotations.slice();
        if (this.filter.pdf !== "all") {
            list = list.filter((annotation) => annotation.pdfPath === this.filter.pdf);
        }
        if (this.filter.color !== "all") {
            list = list.filter((annotation) => annotation.color === this.filter.color);
        }
        if (this.filter.mode !== "all") {
            list = list.filter((annotation) => annotation.mode === this.filter.mode);
        }
        if (query) {
            list = list.filter((annotation) => {
                const haystack = [
                    annotation.content,
                    annotation.pdfName,
                    annotation.pdfPath,
                    annotation.mode,
                    annotation.color,
                ].join(" ").toLocaleLowerCase();
                return haystack.includes(query);
            });
        }
        return list;
    }

    renderStats() {
        if (!this.ui) {
            return;
        }
        const visible = this.filteredAnnotations().length;
        const stats = [
            [this.t("pdfs", "PDFs"), this.pdfs.length],
            [this.t("annotations", "Annotations"), this.annotations.length],
            [this.t("showing", "Showing"), visible],
        ];
        const fragment = document.createDocumentFragment();
        for (const [label, value] of stats) {
            const item = document.createElement("span");
            item.className = "pdf-annotations__stat";
            item.textContent = `${label}: ${value}`;
            fragment.append(item);
        }
        this.ui.stats.replaceChildren(fragment);
    }

    renderList() {
        if (!this.ui) {
            return;
        }
        const list = this.filteredAnnotations();
        const container = this.ui.list;
        container.replaceChildren();

        if (this.loading && this.annotations.length === 0) {
            const loading = document.createElement("div");
            loading.className = "pdf-annotations__empty";
            loading.textContent = this.t("loading", "Scanning PDF annotations…");
            container.append(loading);
            return;
        }

        if (list.length === 0) {
            const empty = document.createElement("div");
            empty.className = "pdf-annotations__empty";
            empty.textContent = this.t("empty", "No PDF annotations found. Add highlights in a PDF first.");
            container.append(empty);
            return;
        }

        const fragment = document.createDocumentFragment();
        for (const annotation of list) {
            const row = document.createElement("div");
            row.className = "pdf-annotations__row";

            const swatch = document.createElement("span");
            swatch.className = "pdf-annotations__swatch";
            swatch.style.backgroundColor = annotation.color || "var(--b3-theme-primary)";
            row.append(swatch);

            const main = document.createElement("div");
            main.className = "pdf-annotations__main";
            main.title = annotation.content || `${annotation.pdfName} p.${annotation.page}`;
            main.addEventListener("click", () => this.openPdf(annotation));

            const text = document.createElement("div");
            text.className = "pdf-annotations__text";
            text.textContent = annotation.content || this.t("noText", "(no text annotation)");
            main.append(text);

            const meta = document.createElement("div");
            meta.className = "pdf-annotations__meta";
            const pdf = document.createElement("span");
            pdf.className = "pdf-annotations__badge";
            pdf.textContent = annotation.pdfName;
            meta.append(pdf);
            const page = document.createElement("span");
            page.className = "pdf-annotations__badge";
            page.textContent = `${this.t("page", "Page")} ${annotation.page}`;
            meta.append(page);
            const mode = document.createElement("span");
            mode.className = "pdf-annotations__badge";
            mode.textContent = this.modeLabel(annotation.mode);
            meta.append(mode);
            main.append(meta);
            row.append(main);

            const actions = document.createElement("div");
            actions.className = "pdf-annotations__actions";

            const note = document.createElement("button");
            note.type = "button";
            note.className = "b3-button b3-button--text pdf-annotations__action";
            note.textContent = this.t("note", "Note");
            note.addEventListener("click", (event) => {
                event.stopPropagation();
                void this.promptCapture(annotation);
            });
            actions.append(note);

            const copy = document.createElement("button");
            copy.type = "button";
            copy.className = "b3-button b3-button--text pdf-annotations__action";
            copy.textContent = this.t("copy", "Copy");
            copy.addEventListener("click", (event) => {
                event.stopPropagation();
                void this.copyAnnotation(annotation);
            });
            actions.append(copy);

            const insert = document.createElement("button");
            insert.type = "button";
            insert.className = "b3-button b3-button--text pdf-annotations__action";
            insert.textContent = this.t("insert", "Insert");
            insert.addEventListener("click", (event) => {
                event.stopPropagation();
                this.insertAnnotation(annotation);
            });
            actions.append(insert);

            const open = document.createElement("button");
            open.type = "button";
            open.className = "b3-button b3-button--text pdf-annotations__action";
            open.textContent = this.t("open", "Open");
            open.addEventListener("click", (event) => {
                event.stopPropagation();
                this.openPdf(annotation);
            });
            actions.append(open);

            row.append(actions);
            fragment.append(row);
        }
        container.append(fragment);
    }

    annotationMarkdown(annotation, note = "") {
        const ref = `<<${annotation.pdfPath}/${annotation.id}>>`;
        const parts = [];
        if (annotation.content) {
            parts.push(`> ${annotation.content.replace(/\n/g, "\n> ")}`);
        }
        if (note) {
            parts.push(note);
        }
        if (parts.length === 0) {
            return ref;
        }
        return `${parts.join("\n\n")}\n\n${ref}`;
    }

    async copyAnnotation(annotation) {
        const markdown = this.annotationMarkdown(annotation);
        try {
            await navigator.clipboard.writeText(markdown);
            showMessage(this.t("copied", "Annotation copied"), 3000);
        } catch (error) {
            try {
                const textarea = document.createElement("textarea");
                textarea.value = markdown;
                textarea.style.position = "fixed";
                textarea.style.opacity = "0";
                document.body.append(textarea);
                textarea.select();
                document.execCommand("copy");
                textarea.remove();
                showMessage(this.t("copied", "Annotation copied"), 3000);
            } catch (fallbackError) {
                showMessage(this.t("copyFailed", "Failed to copy annotation"), 6000, "error");
            }
        }
    }

    insertAnnotation(annotation) {
        try {
            const result = insertContent({
                data: this.annotationMarkdown(annotation),
                dataType: "markdown",
            });
            if (result.status === "inserted") {
                showMessage(this.t("inserted", "Annotation inserted"), 3000);
            } else {
                showMessage(this.t("insertFailed", "No editable document is active"), 6000, "error");
            }
        } catch (error) {
            showMessage((error && error.msg) || this.t("insertFailed", "No editable document is active"), 6000, "error");
        }
    }

    openPdf(annotation) {
        try {
            openTab({
                app: this.app,
                pdf: {
                    path: annotation.pdfPath,
                    page: annotation.page,
                    id: annotation.id,
                },
            });
        } catch (error) {
            showMessage((error && error.msg) || this.t("openFailed", "Failed to open PDF"), 6000, "error");
        }
    }

    async scanPdfs() {
        const pdfs = [];
        const queue = [{dir: "/data/assets", depth: 0}];
        const seenDirs = new Set();

        while (queue.length > 0 && pdfs.length < 500) {
            const current = queue.shift();
            if (!current || seenDirs.has(current.dir) || current.depth > 4) {
                continue;
            }
            seenDirs.add(current.dir);

            let response;
            try {
                response = await fetchSyncPost("/api/file/readDir", {path: current.dir});
            } catch (error) {
                continue;
            }
            if (response.code !== 0 || !Array.isArray(response.data)) {
                continue;
            }

            for (const entry of response.data) {
                if (!entry || !entry.name) {
                    continue;
                }
                const fullPath = `${current.dir}/${entry.name}`;
                if (entry.isDir) {
                    if (!entry.isSymlink) {
                        queue.push({dir: fullPath, depth: current.depth + 1});
                    }
                } else if (/\.pdf$/i.test(entry.name)) {
                    pdfs.push({
                        path: fullPath.replace(/^\/data\//, ""),
                        name: entry.name,
                    });
                }
            }
        }

        pdfs.sort((a, b) => a.name.localeCompare(b.name));
        return pdfs;
    }

    async readAnnotations(pdfs) {
        const annotations = [];
        const limit = 5000;

        for (let index = 0; index < pdfs.length && annotations.length < limit; index += 5) {
            const batch = pdfs.slice(index, index + 5);
            const responses = await Promise.all(batch.map(async (pdf) => {
                try {
                    const response = await fetchSyncPost("/api/asset/getFileAnnotation", {
                        path: `${pdf.path}.sya`,
                    });
                    return {pdf, response};
                } catch (error) {
                    return {pdf, response: null};
                }
            }));

            for (const {pdf, response} of responses) {
                if (!response || response.code !== 0 || !response.data || !response.data.data) {
                    continue;
                }
                let config;
                try {
                    config = JSON.parse(response.data.data);
                } catch (error) {
                    continue;
                }
                if (!config || typeof config !== "object") {
                    continue;
                }
                for (const [id, annotation] of Object.entries(config)) {
                    if (annotations.length >= limit || !annotation || typeof annotation !== "object") {
                        break;
                    }
                    const pages = Array.isArray(annotation.pages) ? annotation.pages : [];
                    const pageIndex = typeof annotation.page === "number"
                        ? annotation.page
                        : (pages[0] && typeof pages[0].index === "number" ? pages[0].index : 0);
                    annotations.push({
                        id,
                        pdfPath: pdf.path,
                        pdfName: pdf.name,
                        page: pageIndex + 1,
                        color: String(annotation.color || ""),
                        mode: String(annotation.mode || annotation.type || "text"),
                        type: String(annotation.type || ""),
                        content: String(annotation.content || "").trim(),
                    });
                }
            }
        }

        annotations.sort((a, b) => a.pdfName.localeCompare(b.pdfName)
            || a.page - b.page
            || a.id.localeCompare(b.id));
        return annotations;
    }

    async refresh(showLoading) {
        if (this.loading) {
            return;
        }
        this.loading = true;
        if (showLoading && this.ui) {
            this.ui.refresh.disabled = true;
        }

        try {
            this.pdfs = await this.scanPdfs();
            this.annotations = await this.readAnnotations(this.pdfs);
            this.pdfSignature = "";
            this.colorSignature = "";
            this.modeSignature = "";
            this.render();
        } catch (error) {
            showMessage((error && error.msg) || this.t("loadFailed", "Failed to scan PDF annotations"), 6000, "error");
        } finally {
            this.loading = false;
            if (this.ui) {
                this.ui.refresh.disabled = false;
                this.render();
            }
        }
    }
}

module.exports = PdfAnnotations;
