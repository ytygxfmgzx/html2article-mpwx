const FETCH_TIMEOUT = 15000;

// 配置点击扩展图标时直接打开右侧常驻边栏，防止选文件或切窗时关闭丢状态
function enableSidePanelOnActionClick() {
    if (chrome.sidePanel && typeof chrome.sidePanel.setPanelBehavior === 'function') {
        chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch((err) => {
            console.warn('[html2article] setPanelBehavior failed:', err?.message || err);
        });
    }
}

enableSidePanelOnActionClick();
chrome.runtime.onInstalled.addListener(enableSidePanelOnActionClick);
chrome.runtime.onStartup.addListener(enableSidePanelOnActionClick);

// 分块将二进制转换为 base64，避免大图参数过长触发调用栈溢出
function arrayBufferToBase64(buffer) {
    const bytes = new Uint8Array(buffer);
    let binary = '';
    const chunkSize = 8192;
    for (let i = 0; i < bytes.length; i += chunkSize) {
        const chunk = bytes.subarray(i, i + chunkSize);
        binary += String.fromCharCode.apply(null, chunk);
    }
    return btoa(binary);
}

// 清洗响应头 MIME，必要时按 URL 扩展名兜底推断
function normalizeMimeType(rawHeader, url) {
    const cleaned = (rawHeader || '').split(';')[0].trim().toLowerCase();
    if (cleaned && cleaned.startsWith('image/')) {
        return cleaned === 'image/jpg' ? 'image/jpeg' : cleaned;
    }

    const cleanUrl = (url || '').split('#')[0].split('?')[0].toLowerCase();
    if (cleanUrl.endsWith('.png')) return 'image/png';
    if (cleanUrl.endsWith('.jpg') || cleanUrl.endsWith('.jpeg')) return 'image/jpeg';
    if (cleanUrl.endsWith('.gif')) return 'image/gif';
    if (cleanUrl.endsWith('.webp')) return 'image/webp';
    if (cleanUrl.endsWith('.svg')) return 'image/svg+xml';
    if (cleanUrl.endsWith('.avif')) return 'image/avif';
    if (cleanUrl.endsWith('.bmp')) return 'image/bmp';

    return cleaned || 'image/png';
}

async function fetchImage(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT);

    try {
        console.log('[html2article] background fetching:', url);
        const resp = await fetch(url, { signal: controller.signal });
        clearTimeout(timer);

        const rawType = resp.headers.get('Content-Type') || '';
        console.log('[html2article] background fetch status:', resp.status, 'type:', rawType);

        if (!resp.ok) {
            return { success: false, error: `HTTP ${resp.status}` };
        }

        const mimeType = normalizeMimeType(rawType, url);
        if (!mimeType.startsWith('image/')) {
            return { success: false, error: `非图片类型: ${mimeType}` };
        }

        const buffer = await resp.arrayBuffer();
        if (buffer.byteLength === 0) {
            return { success: false, error: '图片内容为空' };
        }

        const base64 = arrayBufferToBase64(buffer);
        const dataUrl = `data:${mimeType};base64,${base64}`;
        console.log('[html2article] background fetch OK, size:', buffer.byteLength, 'bytes');

        return { success: true, dataUrl, mimeType };
    } catch (err) {
        clearTimeout(timer);
        const msg = err.name === 'AbortError' ? '下载超时' : (err.message || '下载失败');
        console.log('[html2article] background fetch FAILED:', url, msg);
        return { success: false, error: msg };
    }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || msg.type !== 'fetchImage') return;
    fetchImage(msg.url).then(sendResponse);
    return true;
});
