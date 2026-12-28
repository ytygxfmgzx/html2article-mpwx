// ── SVG 图标 ──

const COPY_ICON_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>';
const CHECK_ICON_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>';
const MD_IMAGE_ICON_SVG = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>';
const RETRY_ICON_SVG = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="23 4 23 10 17 10"/><path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"/></svg>';
const THUMB_PLACEHOLDER_SVG = '<svg class="image-thumb-placeholder" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><circle cx="8.5" cy="8.5" r="1.5"/><polyline points="21 15 16 10 5 21"/></svg>';

const SESSION_KEY = 'html2article_session_v12';
const MAX_PERSIST_HTML_CHARS = 2 * 1024 * 1024;
const MAX_PERSIST_KEY_CHARS = 200 * 1024;
const MAX_PERSIST_MAP_CHARS = 3 * 1024 * 1024;
const UPLOAD_INTERVAL_MS = 150;
const RETRY_BACKOFF_MS = 400;

function sleep(ms) {
    return new Promise(resolve => setTimeout(resolve, ms));
}

// ── 主逻辑 ──

document.addEventListener('DOMContentLoaded', () => {
    const htmlInput = document.getElementById('htmlInput');
    const insertModeGroup = document.getElementById('insertModeGroup');
    const uploadHint = document.getElementById('uploadHint');
    const localUploadRow = document.getElementById('localUploadRow');
    const uploadFolderBtn = document.getElementById('uploadFolderBtn');
    const uploadFilesBtn = document.getElementById('uploadFilesBtn');
    const injectBtn = document.getElementById('injectBtn');
    const copyRichBtn = document.getElementById('copyRichBtn');
    const clearBtn = document.getElementById('clearBtn');
    const progressEl = document.getElementById('progress');
    const progressText = document.getElementById('progressText');
    const imageActionArea = document.getElementById('imageActionArea');
    const imageStatus = document.getElementById('imageStatus');
    const retryAllBtn = document.getElementById('retryAllBtn');
    const batchToolbar = document.getElementById('batchToolbar');
    const replaceInputBtn = document.getElementById('replaceInputBtn');
    const copyReplacedHtmlBtn = document.getElementById('copyReplacedHtmlBtn');
    const batchCopyFormat = document.getElementById('batchCopyFormat');
    const copyAllLinksBtn = document.getElementById('copyAllLinksBtn');
    const imageList = document.getElementById('imageList');
    const toastEl = document.getElementById('toast');
    const imageLightbox = document.getElementById('imageLightbox');
    const lightboxImg = document.getElementById('lightboxImg');
    const lightboxTitle = document.getElementById('lightboxTitle');
    const lightboxDims = document.getElementById('lightboxDims');
    const lightboxCopyBtn = document.getElementById('lightboxCopyBtn');
    const lightboxCloseBtn = document.getElementById('lightboxCloseBtn');

    let toastTimer = null;
    let persistTimer = null;
    let activeLightboxCdnUrl = '';

    // 核心状态机
    let currentRunId = 0;
    let isProgrammaticInputUpdate = false;
    let isUploading = false;
    let injected = false;
    let insertMode = 'prepend';
    let copyFormat = 'urls';
    let rawHtml = '';
    let processedHtml = '';
    let classified = null;
    let uploadedUrlMap = new Map();
    let uploadedErrorMap = new Map();
    let uploadedFailed = new Set();
    let pendingSet = new Set();
    let localFileMap = new Map();
    let previewDataUrlMap = new Map();

    // ── 基础提示工具 ──

    function showToast(msg, type = 'success', duration = 3000) {
        toastEl.textContent = msg;
        toastEl.className = type;
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { toastEl.className = ''; }, duration);
    }

    function showProgress(text) {
        progressEl.style.display = 'block';
        progressText.innerHTML = '';
        const spinner = document.createElement('span');
        spinner.className = 'progress-spinner';
        progressText.appendChild(spinner);
        progressText.appendChild(document.createTextNode(text));
    }

    function hideProgress() {
        progressEl.style.display = 'none';
    }

    function flashButtonSuccess(btn, label, restoreText) {
        if (!btn) return;
        const original = restoreText !== undefined ? restoreText : btn.textContent;
        btn.textContent = label;
        btn.classList.add('btn-success-soft');
        setTimeout(() => {
            btn.textContent = original;
            btn.classList.remove('btn-success-soft');
        }, 1600);
    }

    function copyTextWithFeedback(text, onOk, onErr) {
        if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
            navigator.clipboard.writeText(text).then(onOk).catch(() => fallbackCopyText(text, onOk, onErr));
        } else {
            fallbackCopyText(text, onOk, onErr);
        }
    }

    function fallbackCopyText(text, onOk, onErr) {
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.position = 'fixed';
            ta.style.left = '-9999px';
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            ta.remove();
            if (ok) onOk();
            else onErr();
        } catch {
            onErr();
        }
    }

    function copyIconButton(text, buttonEl, restoreIcon = COPY_ICON_SVG, tip = '已复制链接') {
        copyTextWithFeedback(
            text,
            () => {
                buttonEl.innerHTML = CHECK_ICON_SVG;
                buttonEl.classList.add('copied');
                showToast(tip);
                setTimeout(() => {
                    buttonEl.innerHTML = restoreIcon;
                    buttonEl.classList.remove('copied');
                }, 1800);
            },
            () => showToast('复制失败', 'error')
        );
    }

    // 复制带行内样式与图片的富文本到系统剪贴板，供手动 Ctrl+V 兜底粘贴
    async function copyRichHtmlToClipboard(html) {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const plainText = (doc.body.innerText || doc.body.textContent || '').trim();

        if (navigator.clipboard && typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard.write === 'function') {
            try {
                const htmlBlob = new Blob([html], { type: 'text/html' });
                const textBlob = new Blob([plainText || ' '], { type: 'text/plain' });
                await navigator.clipboard.write([
                    new ClipboardItem({ 'text/html': htmlBlob, 'text/plain': textBlob })
                ]);
                return true;
            } catch (err) {
                console.warn('[html2article] ClipboardItem write failed, fallback execCommand:', err?.message || err);
            }
        }

        // 降级：离屏 contenteditable 选区复制
        let tempDiv = null;
        try {
            tempDiv = document.createElement('div');
            tempDiv.setAttribute('contenteditable', 'true');
            tempDiv.style.position = 'fixed';
            tempDiv.style.left = '-9999px';
            tempDiv.style.top = '0';
            tempDiv.style.opacity = '0';
            tempDiv.innerHTML = html;
            document.body.appendChild(tempDiv);

            const range = document.createRange();
            range.selectNodeContents(tempDiv);
            const sel = window.getSelection();
            sel.removeAllRanges();
            sel.addRange(range);
            const ok = document.execCommand('copy');
            sel.removeAllRanges();
            return ok;
        } catch {
            return false;
        } finally {
            if (tempDiv) tempDiv.remove();
        }
    }

    // ── 会话持久化（避免选文件或重开边栏时丢进度） ──

    function scheduleSaveSession() {
        if (!chrome.storage || !chrome.storage.session) return;
        clearTimeout(persistTimer);
        persistTimer = setTimeout(saveSessionNow, 260);
    }

    function saveSessionNow() {
        if (!chrome.storage || !chrome.storage.session) return;
        const persistableEntries = [];
        let totalMapChars = 0;

        for (const [k, v] of uploadedUrlMap.entries()) {
            if (k.length > MAX_PERSIST_KEY_CHARS) continue;
            if (totalMapChars + k.length + v.length > MAX_PERSIST_MAP_CHARS) break;
            persistableEntries.push([k, v]);
            totalMapChars += k.length + v.length;
        }

        const payload = {
            insertMode,
            copyFormat,
            rawHtml: rawHtml.length <= MAX_PERSIST_HTML_CHARS ? rawHtml : '',
            uploadedEntries: persistableEntries,
            injected
        };

        chrome.storage.session.set({ [SESSION_KEY]: payload }).catch((err) => {
            console.warn('[html2article] session save failed:', err?.message || err);
        });
    }

    function clearSessionNow() {
        if (!chrome.storage || !chrome.storage.session) return;
        clearTimeout(persistTimer);
        chrome.storage.session.remove(SESSION_KEY).catch(() => {});
    }

    async function restoreSession() {
        if (!chrome.storage || !chrome.storage.session) return;
        try {
            const data = await chrome.storage.session.get(SESSION_KEY);
            const saved = data && data[SESSION_KEY];
            if (!saved) return;

            if (saved.insertMode && ['prepend', 'append', 'replace'].includes(saved.insertMode)) {
                insertMode = saved.insertMode;
                syncInsertModeUI();
            }
            if (saved.copyFormat && ['urls', 'mapping', 'markdown', 'json'].includes(saved.copyFormat)) {
                copyFormat = saved.copyFormat;
                batchCopyFormat.value = copyFormat;
            }

            if (saved.rawHtml && typeof saved.rawHtml === 'string' && saved.rawHtml.trim()) {
                isProgrammaticInputUpdate = true;
                htmlInput.value = saved.rawHtml;
                isProgrammaticInputUpdate = false;

                rawHtml = saved.rawHtml;
                processedHtml = convertStylesToInline(rawHtml);
                classified = classifyImages(processedHtml);
                injected = Boolean(saved.injected);

                if (Array.isArray(saved.uploadedEntries)) {
                    uploadedUrlMap = new Map();
                    for (const entry of saved.uploadedEntries) {
                        if (Array.isArray(entry) && entry.length === 2 && isValidHttpUrl(entry[1])) {
                            uploadedUrlMap.set(entry[0], entry[1]);
                        }
                    }
                }

                updateImageActionUI();
                updateActionButtons();
            }
        } catch (err) {
            console.warn('[html2article] session restore failed:', err?.message || err);
        }
    }

    // ── 状态重置与 UI 同步 ──

    function resetState() {
        currentRunId++;
        isUploading = false;
        injected = false;
        rawHtml = '';
        processedHtml = '';
        classified = null;
        uploadedUrlMap = new Map();
        uploadedErrorMap = new Map();
        uploadedFailed = new Set();
        pendingSet = new Set();
        localFileMap = new Map();
        previewDataUrlMap = new Map();
        closeLightbox();
        imageActionArea.style.display = 'block';
        imageStatus.textContent = '粘贴含图片的 HTML 后自动识别上传';
        retryAllBtn.style.display = 'none';
        batchToolbar.style.display = 'flex';
        replaceInputBtn.disabled = true;
        copyReplacedHtmlBtn.disabled = true;
        copyAllLinksBtn.disabled = true;
        imageList.innerHTML = '';
        hideProgress();
        updateActionButtons();
    }

    function resolveThumbnailSrc(item, cdnUrl) {
        if (!item) return '';
        if (item.type === 'dataUrl') {
            return item.originalSrc || '';
        }
        if (item.type === 'local') {
            const localData = localFileMap.get(item.filename);
            if (localData && localData.dataUrl) return localData.dataUrl;
            return isValidHttpUrl(cdnUrl) ? cdnUrl : '';
        }
        if (item.type === 'remote') {
            const cached = previewDataUrlMap.get(item.originalSrc);
            if (cached) return cached;
            if (isValidHttpUrl(cdnUrl)) return cdnUrl;
            return isValidHttpUrl(item.originalSrc) ? item.originalSrc : '';
        }
        if (item.type === 'skip') {
            return isValidHttpUrl(item.originalSrc) ? item.originalSrc : '';
        }
        return '';
    }

    function openLightbox({ src, label, cdnUrl }) {
        if (!src || !imageLightbox) return;
        activeLightboxCdnUrl = isValidHttpUrl(cdnUrl) ? cdnUrl : '';
        lightboxTitle.textContent = label || '图片预览';
        lightboxTitle.title = activeLightboxCdnUrl || label || '';
        lightboxDims.textContent = '加载中...';
        lightboxCopyBtn.style.display = activeLightboxCdnUrl ? 'inline-flex' : 'none';
        lightboxCopyBtn.textContent = '复制链接';

        lightboxImg.onload = () => {
            if (lightboxImg.naturalWidth > 0 && lightboxImg.naturalHeight > 0) {
                lightboxDims.textContent = `${lightboxImg.naturalWidth} × ${lightboxImg.naturalHeight}`;
            } else {
                lightboxDims.textContent = '';
            }
        };
        lightboxImg.onerror = () => {
            lightboxDims.textContent = '预览加载失败';
        };
        lightboxImg.src = src;
        imageLightbox.classList.add('open');
    }

    function closeLightbox() {
        if (!imageLightbox) return;
        imageLightbox.classList.remove('open');
        lightboxImg.removeAttribute('src');
        lightboxDims.textContent = '';
        activeLightboxCdnUrl = '';
    }

    lightboxCloseBtn.addEventListener('click', closeLightbox);
    imageLightbox.addEventListener('click', (e) => {
        if (e.target === imageLightbox) closeLightbox();
    });
    lightboxCopyBtn.addEventListener('click', () => {
        if (!activeLightboxCdnUrl) return;
        copyTextWithFeedback(
            activeLightboxCdnUrl,
            () => {
                flashButtonSuccess(lightboxCopyBtn, '已复制', '复制链接');
                showToast('已复制微信链接');
            },
            () => showToast('复制失败', 'error')
        );
    });
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape' && imageLightbox.classList.contains('open')) {
            closeLightbox();
        }
    });

    function syncInsertModeUI() {
        insertModeGroup.querySelectorAll('.seg-btn').forEach(btn => {
            btn.classList.toggle('active', btn.dataset.mode === insertMode);
        });
    }

    function hasLocalImages() {
        return Boolean(classified && classified.local.length > 0);
    }

    function getRemainingLocalImages() {
        if (!classified) return [];
        return classified.local.filter(img => !uploadedUrlMap.has(img.originalSrc));
    }

    function getOrderedUploadedItems() {
        if (!classified) return [];
        const all = [
            ...(classified.orderedUploadItems || []),
            ...(classified.skip || [])
        ].sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));

        const items = [];
        for (const item of all) {
            if (item.type === 'skip') {
                if (isValidHttpUrl(item.originalSrc)) {
                    items.push({
                        label: item.label,
                        filename: item.filename,
                        originalSrc: item.originalSrc,
                        type: 'skip',
                        cdnUrl: item.originalSrc
                    });
                }
                continue;
            }
            const cdnUrl = uploadedUrlMap.get(item.originalSrc);
            if (isValidHttpUrl(cdnUrl)) {
                items.push({
                    label: item.label,
                    filename: item.filename,
                    originalSrc: item.originalSrc,
                    type: item.type,
                    cdnUrl
                });
            }
        }
        return items;
    }

    function buildFinalHtml({ removeFailed = false, forInput = false } = {}) {
        const source = forInput ? rawHtml : processedHtml;
        if (!source) return '';
        return replaceImageUrls(source, uploadedUrlMap, uploadedFailed, {
            removeFailed,
            setDataSrc: !forInput,
            preserveDocument: forInput
        });
    }

    function updateActionButtons() {
        const hasContent = Boolean(processedHtml);
        const remainingLocal = getRemainingLocalImages();
        const showLocalControls = hasContent && remainingLocal.length > 0;

        uploadHint.style.display = showLocalControls ? 'flex' : 'none';
        localUploadRow.style.display = showLocalControls ? 'flex' : 'none';

        injectBtn.disabled = !hasContent || isUploading;
        copyRichBtn.disabled = !hasContent;
        clearBtn.style.display = hasContent ? 'inline-flex' : 'none';

        if (!hasContent) {
            injectBtn.textContent = '注入到正文';
            return;
        }

        if (isUploading) {
            injectBtn.textContent = '上传中...';
            return;
        }

        if (remainingLocal.length > 0) {
            injectBtn.textContent = uploadedUrlMap.size > 0 ? '先注入已就绪内容' : '忽略未上传图并注入';
        } else {
            injectBtn.textContent = injected ? '再次注入到正文' : '注入到正文';
        }
    }

    function updateImageActionUI() {
        // 图片处理卡片与 3 组批量按钮常驻显示，无内容或无可用链接时置灰禁用
        imageActionArea.style.display = 'block';
        batchToolbar.style.display = 'flex';
        imageList.innerHTML = '';

        const uploadItems = classified ? (classified.orderedUploadItems || []) : [];
        const skipItems = classified ? (classified.skip || []) : [];
        const allItems = [...uploadItems, ...skipItems].sort((a, b) => (a.orderIndex ?? 0) - (b.orderIndex ?? 0));

        if (!processedHtml) {
            imageStatus.textContent = '粘贴含图片的 HTML 后自动识别上传';
            retryAllBtn.style.display = 'none';
            replaceInputBtn.disabled = true;
            copyReplacedHtmlBtn.disabled = true;
            copyAllLinksBtn.disabled = true;
            return;
        }

        if (allItems.length === 0) {
            imageStatus.textContent = '当前 HTML 未检测到 <img> 图片标签';
            retryAllBtn.style.display = 'none';
            replaceInputBtn.disabled = true;
            copyReplacedHtmlBtn.disabled = false;
            copyAllLinksBtn.disabled = true;
            return;
        }

        let matchedCount = 0;
        let failedCount = 0;
        let skipCount = 0;

        for (const item of allItems) {
            const isSkip = item.type === 'skip';
            const cdnUrl = isSkip ? item.originalSrc : uploadedUrlMap.get(item.originalSrc);
            const isFailed = !isSkip && uploadedFailed.has(item.originalSrc);
            const isPending = !isSkip && pendingSet.has(item.originalSrc);
            const errMsg = !isSkip ? (uploadedErrorMap.get(item.originalSrc) || '') : '';

            let status = 'missing';
            if (isSkip) {
                status = 'matched';
                skipCount++;
            } else if (cdnUrl) {
                status = 'matched';
                matchedCount++;
            } else if (isPending) {
                status = 'pending';
            } else if (isFailed) {
                status = 'failed';
                failedCount++;
            } else if (item.type === 'local') {
                status = 'missing';
            }

            const row = document.createElement('div');
            row.className = 'image-list-item';

            // 左侧统一 38×38 实时缩略图槽位，加载失败或待选文件时回退占位图标
            const thumbBox = document.createElement('div');
            thumbBox.className = 'image-thumb';
            const thumbSrc = resolveThumbnailSrc(item, cdnUrl);
            if (thumbSrc) {
                const thumbImg = document.createElement('img');
                thumbImg.referrerPolicy = 'no-referrer';
                thumbImg.loading = 'lazy';
                thumbImg.decoding = 'async';
                thumbImg.alt = item.label;
                thumbImg.src = thumbSrc;

                thumbBox.classList.add('zoomable');
                thumbBox.title = '点击查看大图';
                thumbImg.addEventListener('error', () => {
                    thumbBox.classList.remove('zoomable');
                    thumbBox.title = '缩略图加载失败';
                    thumbBox.innerHTML = THUMB_PLACEHOLDER_SVG;
                });
                thumbBox.addEventListener('click', () => {
                    if (!thumbBox.classList.contains('zoomable')) return;
                    openLightbox({ src: thumbSrc, label: item.label, cdnUrl });
                });
                thumbBox.appendChild(thumbImg);
            } else {
                thumbBox.title = item.type === 'local' ? '选择本地文件后可预览' : '暂无预览';
                thumbBox.innerHTML = THUMB_PLACEHOLDER_SVG;
            }
            row.appendChild(thumbBox);

            const meta = document.createElement('div');
            meta.className = 'image-meta';

            const nameLine = document.createElement('div');
            nameLine.className = 'image-name-line';

            const nameSpan = document.createElement('span');
            nameSpan.className = `image-name ${status}`;
            nameSpan.textContent = item.label;
            nameSpan.title = cdnUrl || item.originalSrc;
            nameLine.appendChild(nameSpan);

            if (isSkip) {
                const originBadge = document.createElement('span');
                originBadge.className = 'status-badge badge-skip';
                originBadge.textContent = '微信原链';
                nameLine.appendChild(originBadge);
            }

            if (item.count > 1) {
                const dupBadge = document.createElement('span');
                dupBadge.className = 'dup-badge';
                dupBadge.textContent = `x${item.count}`;
                dupBadge.title = `正文中重复出现 ${item.count} 次，只上传 1 次`;
                nameLine.appendChild(dupBadge);
            }

            meta.appendChild(nameLine);

            if (status === 'failed' && errMsg) {
                const errSpan = document.createElement('div');
                errSpan.className = 'error-reason';
                errSpan.textContent = errMsg;
                errSpan.title = errMsg;
                meta.appendChild(errSpan);
            }

            row.appendChild(meta);

            if (status === 'matched' && cdnUrl) {
                const copyBtn = document.createElement('button');
                copyBtn.type = 'button';
                copyBtn.className = 'copy-btn';
                copyBtn.title = '复制微信链接';
                copyBtn.innerHTML = COPY_ICON_SVG;
                copyBtn.addEventListener('click', () => copyIconButton(cdnUrl, copyBtn, COPY_ICON_SVG, '已复制链接'));
                row.appendChild(copyBtn);

                const mdBtn = document.createElement('button');
                mdBtn.type = 'button';
                mdBtn.className = 'copy-btn';
                mdBtn.title = '复制 Markdown 图片';
                mdBtn.innerHTML = MD_IMAGE_ICON_SVG;
                mdBtn.addEventListener('click', () => {
                    const mdImage = `![${item.label}](${cdnUrl})`;
                    copyIconButton(mdImage, mdBtn, MD_IMAGE_ICON_SVG, '已复制 Markdown');
                });
                row.appendChild(mdBtn);
            } else if (status === 'pending') {
                const badge = document.createElement('span');
                badge.className = 'status-badge badge-pending';
                badge.textContent = '上传中';
                row.appendChild(badge);
            } else if (status === 'failed') {
                const retryBtn = document.createElement('button');
                retryBtn.type = 'button';
                retryBtn.className = 'copy-btn';
                retryBtn.title = '重试上传';
                retryBtn.innerHTML = RETRY_ICON_SVG;
                retryBtn.addEventListener('click', () => retrySingleImage(item));
                row.appendChild(retryBtn);
            } else {
                const badge = document.createElement('span');
                badge.className = 'status-badge badge-missing';
                badge.textContent = '待上传';
                row.appendChild(badge);
            }

            imageList.appendChild(row);
        }

        const total = allItems.length;
        const readyTotal = matchedCount + skipCount;
        imageStatus.innerHTML = '';
        imageStatus.appendChild(document.createTextNode(`共 ${total} 张图片，已就绪 ${readyTotal} 张`));
        if (skipCount > 0) {
            imageStatus.appendChild(document.createTextNode(`，含 ${skipCount} 张原链`));
        }
        if (failedCount > 0) {
            const failSpan = document.createElement('span');
            failSpan.className = 'failed-count';
            failSpan.textContent = `，失败 ${failedCount} 张`;
            imageStatus.appendChild(failSpan);
        }

        retryAllBtn.style.display = (failedCount > 0 && !isUploading) ? 'inline-flex' : 'none';
        replaceInputBtn.disabled = uploadedUrlMap.size === 0;
        copyReplacedHtmlBtn.disabled = !processedHtml;
        copyAllLinksBtn.disabled = readyTotal === 0;
    }

    // ── 动态查找当前微信编辑器标签页（避免长期缓存 tabId） ──

    async function getActiveWeChatTab(silent = false) {
        try {
            const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
            const tab = tabs && tabs[0];
            if (!tab || !tab.url || !tab.url.includes('mp.weixin.qq.com')) {
                if (!silent) showToast('请先切换到微信公众号编辑器页面', 'error');
                return null;
            }
            return tab;
        } catch {
            if (!silent) showToast('无法读取当前标签页信息', 'error');
            return null;
        }
    }

    // ── 单图上传（含预检转码、一次退避重试与防重入校验） ──

    async function uploadSingleDataUrl(tabId, rawDataUrl, rawMimeType, runId) {
        const normalized = await normalizeImageForWeChat(rawDataUrl, rawMimeType);
        if (runId !== currentRunId) return { aborted: true };

        let lastResult = await uploadImageToWeChatCDN(tabId, normalized.dataUrl, normalized.mimeType);
        if (runId !== currentRunId) return { aborted: true };

        if (!lastResult.ok) {
            await sleep(RETRY_BACKOFF_MS);
            if (runId !== currentRunId) return { aborted: true };
            lastResult = await uploadImageToWeChatCDN(tabId, normalized.dataUrl, normalized.mimeType);
        }

        return lastResult;
    }

    async function uploadOneItem(item, tabId, runId) {
        pendingSet.add(item.originalSrc);
        uploadedFailed.delete(item.originalSrc);
        uploadedErrorMap.delete(item.originalSrc);
        updateImageActionUI();

        let sourceDataUrl = '';
        let sourceMime = item.mimeType || 'image/png';

        if (item.type === 'remote') {
            const fetched = await fetchImageViaBackground(item.originalSrc);
            if (runId !== currentRunId) return;
            if (!fetched.success) {
                pendingSet.delete(item.originalSrc);
                uploadedFailed.add(item.originalSrc);
                uploadedErrorMap.set(item.originalSrc, fetched.error || '远程下载失败');
                updateImageActionUI();
                return;
            }
            sourceDataUrl = fetched.dataUrl;
            sourceMime = fetched.mimeType || sourceMime;
            // 仅缓存在内存中用于侧边栏实时缩略图，不写入 session 存储
            if (sourceDataUrl) {
                previewDataUrlMap.set(item.originalSrc, sourceDataUrl);
            }
        } else if (item.type === 'dataUrl') {
            sourceDataUrl = item.originalSrc;
            sourceMime = item.mimeType || sourceMime;
        } else if (item.type === 'local') {
            const localData = localFileMap.get(item.filename);
            if (!localData || !localData.dataUrl) {
                pendingSet.delete(item.originalSrc);
                uploadedFailed.add(item.originalSrc);
                uploadedErrorMap.set(item.originalSrc, '未找到对应本地文件');
                updateImageActionUI();
                return;
            }
            sourceDataUrl = localData.dataUrl;
            sourceMime = localData.mimeType || sourceMime;
        }

        const result = await uploadSingleDataUrl(tabId, sourceDataUrl, sourceMime, runId);
        if (runId !== currentRunId || result.aborted) return;

        pendingSet.delete(item.originalSrc);
        if (result.ok && result.cdnUrl) {
            uploadedUrlMap.set(item.originalSrc, result.cdnUrl);
            uploadedFailed.delete(item.originalSrc);
            uploadedErrorMap.delete(item.originalSrc);
        } else {
            uploadedFailed.add(item.originalSrc);
            uploadedErrorMap.set(item.originalSrc, result.error || '上传失败');
        }
        updateImageActionUI();
        updateActionButtons();
        scheduleSaveSession();
    }

    async function processUploadQueue(items, runId) {
        if (!items || items.length === 0) return;

        const tab = await getActiveWeChatTab(false);
        if (!tab || runId !== currentRunId) {
            for (const item of items) {
                uploadedFailed.add(item.originalSrc);
                uploadedErrorMap.set(item.originalSrc, '请在微信公众号编辑页重试');
            }
            updateImageActionUI();
            updateActionButtons();
            return;
        }

        isUploading = true;
        updateActionButtons();

        for (let i = 0; i < items.length; i++) {
            if (runId !== currentRunId) break;
            const item = items[i];
            showProgress(`正在上传 ${i + 1}/${items.length}：${item.label}`);
            await uploadOneItem(item, tab.id, runId);
            if (i < items.length - 1 && runId === currentRunId) {
                await sleep(UPLOAD_INTERVAL_MS);
            }
        }

        if (runId !== currentRunId) return;
        isUploading = false;
        hideProgress();
        updateImageActionUI();
        updateActionButtons();
        saveSessionNow();

        const failCount = items.filter(it => uploadedFailed.has(it.originalSrc)).length;
        if (failCount > 0) {
            showToast(`${failCount} 张图片上传失败，可点击重试`, 'error');
        } else {
            showToast(`${items.length} 张图片已全部上传成功`);
        }
    }

    async function retrySingleImage(item) {
        if (isUploading) return;
        if (item.type === 'local' && !localFileMap.has(item.filename)) {
            showToast('请先重新选择包含该本地图片的文件夹或文件', 'error');
            return;
        }
        const runId = currentRunId;
        await processUploadQueue([item], runId);
    }

    // ── 事件绑定：输入 HTML ──

    htmlInput.addEventListener('input', () => {
        if (isProgrammaticInputUpdate) return;

        const val = htmlInput.value.trim();
        if (!val) {
            resetState();
            clearSessionNow();
            return;
        }

        resetState();
        rawHtml = htmlInput.value;
        processedHtml = convertStylesToInline(rawHtml);
        classified = classifyImages(processedHtml);

        const autoItems = [...classified.remote, ...classified.dataUrl]
            .sort((a, b) => a.orderIndex - b.orderIndex);

        updateImageActionUI();
        updateActionButtons();
        scheduleSaveSession();

        if (autoItems.length > 0) {
            const runId = currentRunId;
            processUploadQueue(autoItems, runId);
        }
    });

    htmlInput.addEventListener('keydown', e => {
        if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            if (!injectBtn.disabled) injectBtn.click();
        }
    });

    // ── 事件绑定：插入位置切换 ──

    insertModeGroup.addEventListener('click', (e) => {
        const btn = e.target.closest('.seg-btn');
        if (!btn) return;
        const mode = btn.dataset.mode;
        if (!['prepend', 'append', 'replace'].includes(mode)) return;
        insertMode = mode;
        syncInsertModeUI();
        scheduleSaveSession();
    });

    batchCopyFormat.addEventListener('change', () => {
        copyFormat = batchCopyFormat.value;
        scheduleSaveSession();
    });

    // ── 事件绑定：批量工具栏（三件套全齐） ──

    replaceInputBtn.addEventListener('click', () => {
        if (uploadedUrlMap.size === 0 || !rawHtml) return;
        const stats = replaceImageUrlsWithStats(rawHtml, uploadedUrlMap, uploadedFailed, {
            removeFailed: false,
            setDataSrc: false,
            preserveDocument: true
        });
        if (stats.replacedCount === 0) {
            showToast('输入框中已无待替换的图片链接', 'info');
            return;
        }

        isProgrammaticInputUpdate = true;
        htmlInput.value = stats.html;
        rawHtml = stats.html;
        processedHtml = convertStylesToInline(rawHtml);
        isProgrammaticInputUpdate = false;

        scheduleSaveSession();
        flashButtonSuccess(replaceInputBtn, `已替换 ${stats.replacedCount} 处`, '替换输入框链接');
        showToast(`已替换输入框中的 ${stats.replacedCount} 处图片链接`);
    });

    copyReplacedHtmlBtn.addEventListener('click', () => {
        if (!processedHtml) return;
        const finalHtml = buildFinalHtml({ removeFailed: false, forInput: false });
        copyTextWithFeedback(
            finalHtml,
            () => {
                flashButtonSuccess(copyReplacedHtmlBtn, '已复制 HTML', '复制替换后 HTML');
                showToast('已复制替换链接并内联样式后的 HTML');
            },
            () => showToast('复制失败', 'error')
        );
    });

    copyAllLinksBtn.addEventListener('click', () => {
        const items = getOrderedUploadedItems();
        if (items.length === 0) {
            showToast('暂无可复制的已上传链接', 'info');
            return;
        }
        const formatted = formatBatchLinks(items, batchCopyFormat.value);
        copyTextWithFeedback(
            formatted,
            () => {
                flashButtonSuccess(copyAllLinksBtn, `已复制 ${items.length} 条`, '复制全部链接');
                showToast(`已复制 ${items.length} 条链接`);
            },
            () => showToast('复制失败', 'error')
        );
    });

    // ── 事件绑定：本地图片双入口上传 ──

    function openFilePicker({ folder = false } = {}) {
        return new Promise((resolve) => {
            const input = document.createElement('input');
            input.type = 'file';
            if (folder) {
                input.webkitdirectory = true;
            } else {
                input.multiple = true;
            }
            input.accept = 'image/*';
            input.onchange = () => resolve(Array.from(input.files || []));
            input.oncancel = () => resolve([]);
            input.click();
        });
    }

    async function handleUploadLocal({ folder = false } = {}) {
        if (isUploading || !classified || classified.local.length === 0) return;

        const files = await openFilePicker({ folder });
        if (!files || files.length === 0) return;

        const targetFilenames = new Set(classified.local.map(img => img.filename));
        const matchedFiles = files.filter(f => targetFilenames.has(f.name));
        if (matchedFiles.length === 0) {
            showToast('所选内容中没有与 HTML 匹配的图片文件名', 'error');
            return;
        }

        showProgress(`正在读取 ${matchedFiles.length} 张本地图片...`);
        const readList = await Promise.all(matchedFiles.map(readFileAsDataUrl));
        for (const item of readList) {
            if (item && item.dataUrl && item.name) {
                localFileMap.set(item.name, item);
            }
        }
        hideProgress();

        const queue = classified.local.filter(img =>
            !uploadedUrlMap.has(img.originalSrc) && localFileMap.has(img.filename)
        );
        if (queue.length === 0) {
            showToast('匹配的本地图片都已上传完成', 'info');
            return;
        }

        await processUploadQueue(queue, currentRunId);
    }

    uploadFolderBtn.addEventListener('click', () => handleUploadLocal({ folder: true }));
    uploadFilesBtn.addEventListener('click', () => handleUploadLocal({ folder: false }));

    retryAllBtn.addEventListener('click', async () => {
        if (isUploading || !classified) return;
        const failedItems = classified.orderedUploadItems.filter(it => uploadedFailed.has(it.originalSrc));
        if (failedItems.length === 0) return;
        const runnable = failedItems.filter(it => it.type !== 'local' || localFileMap.has(it.filename));
        if (runnable.length === 0) {
            showToast('失败项为本地图片，请先重新选择对应文件', 'error');
            return;
        }
        await processUploadQueue(runnable, currentRunId);
    });

    // ── 事件绑定：复制富文本、注入正文与清空 ──

    copyRichBtn.addEventListener('click', async () => {
        if (!processedHtml) return;
        const finalHtml = buildFinalHtml({ removeFailed: false, forInput: false });
        const ok = await copyRichHtmlToClipboard(finalHtml);
        if (ok) {
            flashButtonSuccess(copyRichBtn, '已复制富文本', '复制富文本');
            showToast('已写入富文本剪贴板，可在正文区直接按 Ctrl+V');
        } else {
            showToast('复制富文本失败，请重试', 'error');
        }
    });

    injectBtn.addEventListener('click', async () => {
        if (!processedHtml || isUploading) return;

        const tab = await getActiveWeChatTab(false);
        if (!tab) return;

        // 未勾选删除失败项时保留原标签；只有本地未选择文件的待传图在用户主动忽略注入时移除
        const remainingLocal = getRemainingLocalImages();
        let effectiveFailed = uploadedFailed;
        let removeFailed = false;
        if (remainingLocal.length > 0) {
            effectiveFailed = new Set([...uploadedFailed, ...remainingLocal.map(it => it.originalSrc)]);
            removeFailed = true;
        }

        const finalHtml = replaceImageUrls(processedHtml, uploadedUrlMap, effectiveFailed, {
            removeFailed,
            setDataSrc: true,
            preserveDocument: false
        });

        injectBtn.disabled = true;
        injectBtn.textContent = '正在注入...';

        chrome.scripting.executeScript({
            target: { tabId: tab.id },
            world: 'MAIN',
            func: injectHTMLToWeChat,
            args: [finalHtml, insertMode]
        }, async (results) => {
            injectBtn.disabled = false;

            if (chrome.runtime.lastError) {
                updateActionButtons();
                showToast('注入失败：' + chrome.runtime.lastError.message, 'error');
                return;
            }

            const res = results && results[0] && results[0].result;
            if (res && res.ok) {
                injected = true;
                updateActionButtons();
                saveSessionNow();

                const methodLabel = res.method === 'dom_retry'
                    ? '已自动重试并成功注入正文'
                    : '已成功注入正文';
                const uploaded = uploadedUrlMap.size;
                const failNote = uploadedFailed.size > 0 ? `，另有 ${uploadedFailed.size} 张失败` : '';
                if (uploaded > 0) {
                    showToast(`${methodLabel}，含 ${uploaded} 张已传图片${failNote}`, uploadedFailed.size > 0 ? 'info' : 'success');
                } else {
                    showToast(methodLabel);
                }
                return;
            }

            updateActionButtons();

            // 若编辑器拦截了自动注入，自动将富文本写入系统剪贴板供直接 Ctrl+V
            if (res && res.fallbackClipboard) {
                const copied = await copyRichHtmlToClipboard(finalHtml);
                if (copied) {
                    showToast('编辑器拦截自动注入，已复制富文本，请在正文按 Ctrl+V 粘贴', 'info', 4800);
                } else {
                    showToast(res.error || '注入未生效，请点击「复制富文本」后手动粘贴', 'error', 4200);
                }
            } else {
                showToast((res && res.error) || '未找到正文编辑器，请先点击正文区域', 'error', 3800);
            }
        });
    });

    clearBtn.addEventListener('click', () => {
        isProgrammaticInputUpdate = true;
        htmlInput.value = '';
        isProgrammaticInputUpdate = false;
        resetState();
        clearSessionNow();
    });

    // 启动时恢复上次会话
    restoreSession();
});

// ── 注入微信页面 MAIN 上下文：上传图片到微信素材 CDN ──

function uploadImageInPageContext(dataUrl, mimeType) {
    return new Promise((resolve) => {
        try {
            // 多源读取微信登录态参数，兼容新版与旧版公众号页面结构
            const sources = [
                window.wx && window.wx.data,
                window.wx && window.wx.commonData && window.wx.commonData.data,
                window.cgiData
            ].filter(Boolean);

            const pick = (key) => {
                for (const s of sources) {
                    if (s[key] !== undefined && s[key] !== null && String(s[key]) !== '') {
                        return String(s[key]);
                    }
                }
                return '';
            };

            let token = pick('t') || pick('token');
            if (!token) {
                const match = window.location.search.match(/[?&]token=([^&]+)/);
                if (match) token = decodeURIComponent(match[1]);
            }
            if (!token) {
                resolve({ ok: false, error: '未检测到公众号登录 token，请确认已打开图文编辑页' });
                return;
            }

            const ticket = pick('ticket');
            const ticketId = pick('ticket_id');
            const svrTime = pick('svr_time');

            // 兼容 base64 与非 base64 data URL
            const commaIdx = dataUrl.indexOf(',');
            if (commaIdx === -1) {
                resolve({ ok: false, error: '图片 data URL 格式无效' });
                return;
            }
            const header = dataUrl.slice(5, commaIdx);
            const payload = dataUrl.slice(commaIdx + 1);
            const isBase64 = /;base64/i.test(header);
            let finalMime = (mimeType || header.split(';')[0] || 'image/png').split(';')[0].trim().toLowerCase();
            if (finalMime === 'image/jpg') finalMime = 'image/jpeg';

            let blob;
            if (isBase64) {
                const cleanPayload = payload.replace(/\s+/g, '');
                const byteString = atob(cleanPayload);
                const ab = new ArrayBuffer(byteString.length);
                const ia = new Uint8Array(ab);
                for (let i = 0; i < byteString.length; i++) ia[i] = byteString.charCodeAt(i);
                blob = new Blob([ab], { type: finalMime });
            } else {
                blob = new Blob([decodeURIComponent(payload)], { type: finalMime });
            }

            const extMap = {
                'image/jpeg': 'jpg',
                'image/png': 'png',
                'image/gif': 'gif',
                'image/webp': 'webp',
                'image/bmp': 'bmp',
                'image/svg+xml': 'svg'
            };
            const ext = extMap[finalMime] || 'png';
            const fileName = `upload_${Date.now()}.${ext}`;
            const file = new File([blob], fileName, { type: finalMime });

            const fd = new FormData();
            fd.append('id', 'WU_FILE_0');
            fd.append('name', file.name);
            fd.append('type', finalMime);
            fd.append('lastModifiedDate', new Date().toString());
            fd.append('size', String(file.size));
            fd.append('file', file);

            const params = new URLSearchParams({
                action: 'upload_material',
                f: 'json',
                scene: '8',
                writetype: 'doublewrite',
                groupid: '1',
                token,
                lang: 'zh_CN',
                seq: String(Date.now()),
                t: String(Math.random())
            });
            if (ticketId) params.set('ticket_id', ticketId);
            if (ticket) params.set('ticket', ticket);
            if (svrTime) params.set('svr_time', svrTime);

            const xhr = new XMLHttpRequest();
            xhr.open('POST', '/cgi-bin/filetransfer?' + params.toString());
            xhr.timeout = 30000;
            xhr.onload = function () {
                if (xhr.status < 200 || xhr.status >= 300) {
                    resolve({ ok: false, error: `HTTP ${xhr.status}` });
                    return;
                }
                try {
                    const resp = JSON.parse(xhr.responseText);
                    const ret = resp && resp.base_resp ? resp.base_resp.ret : undefined;
                    const errMsg = resp && resp.base_resp ? (resp.base_resp.err_msg || '') : '';
                    const cdnUrl = typeof resp.cdn_url === 'string' ? resp.cdn_url.trim() : '';

                    // 严格要求 cdn_url 为合法 http/https 链接，绝不把纯数字 content ID 当图片地址
                    if (ret === 0 && /^https?:\/\/.+/i.test(cdnUrl)) {
                        resolve({ ok: true, cdnUrl });
                    } else if (ret === 0) {
                        resolve({ ok: false, error: '接口未返回有效 cdn_url' });
                    } else {
                        const detail = errMsg ? `(${ret}: ${errMsg})` : `(${ret})`;
                        resolve({ ok: false, error: `微信接口拒绝 ${detail}` });
                    }
                } catch (e) {
                    resolve({ ok: false, error: '响应解析失败' });
                }
            };
            xhr.onerror = function () {
                resolve({ ok: false, error: '网络请求失败' });
            };
            xhr.ontimeout = function () {
                resolve({ ok: false, error: '上传超时' });
            };
            xhr.send(fd);
        } catch (e) {
            resolve({ ok: false, error: e.message || '上传异常' });
        }
    });
}

// ── 注入微信页面 MAIN 上下文：原生 DOM 无损注入 + 留存复检与自动重试 ──

function injectHTMLToWeChat(code, mode = 'prepend') {
    const sleepMs = (ms) => new Promise(r => setTimeout(r, ms));

    const isMetaField = (el) => {
        const id = (el.id || '').toLowerCase();
        const cls = (typeof el.className === 'string') ? el.className.toLowerCase() : '';
        const ph = (el.getAttribute('placeholder') || el.getAttribute('data-placeholder') || el.getAttribute('aria-label') || '').toLowerCase();
        return id.includes('title') || cls.includes('title') || ph.includes('标题')
            || id.includes('author') || cls.includes('author') || ph.includes('作者')
            || id.includes('digest') || cls.includes('digest') || ph.includes('摘要');
    };

    const isVisible = (el) => {
        if (!el) return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
    };

    const pickLargest = (list) => list.reduce((max, el) => {
        const maxRect = max.getBoundingClientRect();
        const elRect = el.getBoundingClientRect();
        return (elRect.width * elRect.height) > (maxRect.width * maxRect.height) ? el : max;
    });

    const searchDocForEditor = (doc, win) => {
        const editables = Array.from(doc.querySelectorAll('[contenteditable="true"]'))
            .filter(el => !isMetaField(el) && isVisible(el));

        // 1. 优先匹配 ProseMirror 正文容器（多个时先选占位符含"正文"，再选面积最大）
        const pmList = editables.filter(el => el.classList && el.classList.contains('ProseMirror'));
        if (pmList.length > 0) {
            const pmByPh = pmList.find(el => {
                const ph = (el.getAttribute('placeholder') || el.getAttribute('data-placeholder') || '');
                return ph.includes('正文');
            });
            return { editor: pmByPh || pickLargest(pmList), doc, win, isProseMirror: true };
        }

        // 2. 匹配占位符明确含"正文"的容器
        const byPh = editables.find(el => {
            const ph = (el.getAttribute('placeholder') || el.getAttribute('data-placeholder') || '');
            return ph.includes('正文');
        });
        if (byPh) return { editor: byPh, doc, win, isProseMirror: false };

        // 3. 匹配常见编辑器类名或 ID
        const byHint = editables.find(el => {
            const id = (el.id || '').toLowerCase();
            const cls = (typeof el.className === 'string') ? el.className.toLowerCase() : '';
            return id.includes('body') || id.includes('content')
                || cls.includes('edui-body') || cls.includes('body-container')
                || cls.includes('editor_content');
        });
        if (byHint) return { editor: byHint, doc, win, isProseMirror: false };

        // 4. 兜底取面积最大的可见非标题/非摘要可编辑区域
        if (editables.length > 0) {
            return { editor: pickLargest(editables), doc, win, isProseMirror: false };
        }

        return null;
    };

    const findWeChatEditor = () => {
        const direct = searchDocForEditor(document, window);
        if (direct && direct.isProseMirror) return direct;

        // 检索同源 iframe（兼容旧版 UEditor）
        const iframes = Array.from(document.querySelectorAll('iframe'));
        for (const frame of iframes) {
            try {
                const fDoc = frame.contentDocument;
                const fWin = frame.contentWindow;
                if (!fDoc || !fWin) continue;
                const inFrame = searchDocForEditor(fDoc, fWin);
                if (inFrame) return inFrame;
                if (fDoc.body && fDoc.body.getAttribute('contenteditable') === 'true' && isVisible(frame)) {
                    return {
                        editor: fDoc.body,
                        doc: fDoc,
                        win: fWin,
                        isProseMirror: Boolean(fDoc.body.classList?.contains('ProseMirror'))
                    };
                }
            } catch {
                // 跨域 iframe 跳过
            }
        }

        return direct;
    };

    const found = findWeChatEditor();
    if (!found || !found.editor) {
        return { ok: false, fallbackClipboard: false, error: '未找到正文编辑器，请先点击一次公众号正文区域后再试' };
    }

    const { editor, doc: targetDoc, win: targetWin } = found;

    // 清洗内容：完整保留内联 <svg>、SMIL 动画及微信视频号等自定义标签
    const wrapper = targetDoc.createElement('div');
    wrapper.innerHTML = code;

    wrapper.querySelectorAll('[style]').forEach(el => {
        if (el.tagName.toLowerCase() === 'svg' || el.closest('svg')) return;
        el.style.removeProperty('text-indent');
    });

    wrapper.querySelectorAll('p, div, span, li').forEach(el => {
        if (el.closest('svg')) return;
        if (el.firstChild && el.firstChild.nodeType === Node.TEXT_NODE) {
            el.firstChild.textContent = el.firstChild.textContent.replace(/^[\s\u3000\xa0]+/, '');
        }
    });

    wrapper.querySelectorAll('img').forEach(img => {
        const src = img.getAttribute('src') || '';
        if (src.includes('mmbiz.qpic.cn') && !img.getAttribute('data-src')) {
            img.setAttribute('data-src', src);
        }
    });

    const preparedHtml = wrapper.innerHTML;
    const plainText = (wrapper.innerText || wrapper.textContent || '').trim();

    // 生成留存核验指纹
    const expectedImgUrls = Array.from(wrapper.querySelectorAll('img'))
        .map(img => img.getAttribute('src') || '')
        .filter(src => src.includes('mmbiz.qpic.cn'))
        .slice(0, 5);
    const expectedSvgCount = wrapper.querySelectorAll('svg').length;
    const expectedCustomTagCount = wrapper.querySelectorAll('mp-common-videosnap, mpvideosnap, iframe').length;
    const normalizedPlain = plainText.replace(/\s+/g, '');
    const sampleText = normalizedPlain.length >= 6 ? normalizedPlain.slice(0, 12) : normalizedPlain;

    const getSnapshot = () => {
        const svgCount = editor.querySelectorAll('svg').length;
        const customTagCount = editor.querySelectorAll('mp-common-videosnap, mpvideosnap, iframe').length;
        const imgSrcs = Array.from(editor.querySelectorAll('img'))
            .map(img => img.getAttribute('src') || img.getAttribute('data-src') || '');
        const text = (editor.innerText || editor.textContent || '').replace(/\s+/g, '');
        return { svgCount, customTagCount, imgSrcs, textLen: text.length, text };
    };

    const before = getSnapshot();

    const verifyPersisted = () => {
        const after = getSnapshot();
        if (expectedImgUrls.length > 0) {
            const hasNewImg = expectedImgUrls.some(url => {
                const key = url.split('?')[0];
                return after.imgSrcs.some(s => s.includes(key));
            });
            if (hasNewImg) return true;
        }
        if (expectedSvgCount > 0 && (after.svgCount > before.svgCount || (mode === 'replace' && after.svgCount >= expectedSvgCount))) {
            return true;
        }
        if (expectedCustomTagCount > 0 && (after.customTagCount > before.customTagCount || (mode === 'replace' && after.customTagCount >= expectedCustomTagCount))) {
            return true;
        }
        if (sampleText.length >= 4 && after.text.includes(sampleText)) {
            if (mode === 'replace') return true;
            if (after.textLen >= before.textLen + Math.min(4, sampleText.length)) return true;
            if (before.text.includes(sampleText)) return true;
        }
        if (after.textLen > before.textLen + 2) return true;
        return false;
    };

    // 使用与 v1.1 一致的原生 DOM 注入路径，避免 paste/execCommand 破坏 SVG 与视频号插入状态
    const applyDomInsert = () => {
        try {
            targetWin.focus();
            editor.focus();
        } catch {
            // 聚焦失败时继续执行插入
        }

        if (mode === 'replace') {
            editor.innerHTML = preparedHtml;
        } else if (mode === 'append') {
            editor.insertAdjacentHTML('beforeend', preparedHtml);
        } else {
            editor.insertAdjacentHTML('afterbegin', preparedHtml);
        }

        editor.dispatchEvent(new Event('input', { bubbles: true }));
    };

    return (async () => {
        // 第 1 次原生 DOM 注入 + 180ms 留存复检
        try {
            applyDomInsert();
            await sleepMs(180);
            if (verifyPersisted()) {
                return { ok: true, method: 'dom' };
            }
        } catch {
            // 继续重试
        }

        // 若空白编辑器首次聚焦重绘冲掉了内容，等待 100ms 后自动重试 1 次
        try {
            try {
                targetWin.focus();
                editor.focus();
            } catch {
                // 忽略聚焦异常
            }
            await sleepMs(100);
            applyDomInsert();
            await sleepMs(180);
            if (verifyPersisted()) {
                return { ok: true, method: 'dom_retry' };
            }
        } catch {
            // 转剪贴板兜底
        }

        // 两次均未留存，绝不调用会打乱 SVG 的 execCommand，改为诚实回报并走富文本剪贴板兜底
        return {
            ok: false,
            fallbackClipboard: true,
            error: '正文注入未生效，已为你复制富文本'
        };
    })();
}
